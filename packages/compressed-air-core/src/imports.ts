// Impor data Google Sheets lama (PRD CAS-MI-001/002): staging, preview, commit dan rollback dengan lineage.
// Rencana impor (`legacy-import.ts`) selalu dihitung ulang terhadap kondisi DB saat preview dan commit.
import { createHash, randomUUID } from 'node:crypto';
import {
  and,
  desc,
  eq,
  getTableColumns,
  gt,
  gte,
  inArray,
  isNull,
  ne,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { z } from 'zod';
import { AppError, casAreaIds, casAreaScope, wibDate, wibDayRange, type Identity } from '@plant/contracts';
import {
  planLegacyImport,
  readLegacyCsv,
  type LegacyContext,
  type LegacyPlan,
  type LegacyRow,
} from './legacy-import';
import {
  breakdowns,
  breakdownUpdates,
  equipment,
  importBatches,
  importRows,
  readings,
  relationships,
  revisions,
  sessions,
  watchlist,
} from './schema';
import {
  db,
  isDuplicate,
  iso,
  isUuid,
  lockCasAreas,
  parse,
  requireCas,
  versionConflict,
  writeAudit,
  type Db,
  type Tx,
} from './support';
import { parseExcelViaWorker, parsedSheetToCsv, plantWorkerBaseUrl } from './worker';

type Q = Db | Tx;
type Batch = typeof importBatches.$inferSelect;
const MAX_BYTES = 5 * 1024 * 1024;
const CHUNK = 500;

/** Impor menyentuh semua area: hanya Admin dengan scope seluruh area. */
function requireImporter(actor: Identity) {
  requireCas(actor, 'manage');
  if (casAreaScope(actor).length !== casAreaIds.length)
    throw new AppError(403, 'Impor data lama memerlukan akses Admin untuk semua area.');
}

async function loadContext(q: Q, rows: LegacyRow[]): Promise<LegacyContext> {
  const dates = rows
    .map((r) => r.date)
    .filter((d): d is string => !!d)
    .sort();
  const from = dates[0] ?? wibDate();
  const units = await q
    .select({
      id: equipment.id,
      sec: equipment.sec,
      displaySec: equipment.displaySec,
      kind: equipment.kind,
      areaId: equipment.areaId,
      effectiveFrom: equipment.effectiveFrom,
      retiredOn: equipment.retiredOn,
    })
    .from(equipment);
  const links = await q
    .select({
      compressorId: relationships.compressorId,
      dryerId: relationships.dryerId,
      effectiveFrom: relationships.effectiveFrom,
      endedOn: relationships.endedOn,
    })
    .from(relationships);
  const live = await q
    .select({ areaId: sessions.areaId, date: sessions.businessDate })
    .from(sessions)
    .where(gte(sessions.businessDate, from));
  const events = await q
    .select({
      equipmentId: breakdowns.equipmentId,
      startedAt: breakdowns.startedAt,
      endedAt: breakdowns.endedAt,
    })
    .from(breakdowns)
    .where(or(isNull(breakdowns.endedAt), gt(breakdowns.endedAt, wibDayRange(from).start)));
  return { today: wibDate(), units, links, sessions: live, events };
}
async function planFor(q: Q, content: string) {
  const { rows, unknownColumns } = readLegacyCsv(content);
  return { rows, unknownColumns, plan: planLegacyImport(rows, await loadContext(q, rows)) };
}

const previewOf = (plan: LegacyPlan, unknownColumns: string[]) => ({
  summary: plan.summary,
  unknownColumns,
  reconciliation: plan.reconciliation,
  // Urut nomor baris sumber agar admin mudah mencocokkan ke Sheets.
  quarantine: [...plan.quarantine].sort((a, b) => a.rowNos[0] - b.rowNos[0]),
  events: plan.runs.map((r) => ({
    sec: r.sec,
    areaId: r.areaId,
    startedAt: r.startedAt.toISOString(),
    endedAt: iso(r.endedAt),
    reason: r.reason,
    pic: r.pic,
  })),
});
type Preview = ReturnType<typeof previewOf>;
const batchView = (b: Omit<Batch, 'content'>) => ({
  id: b.id,
  filename: b.filename,
  sha256: b.sha256,
  status: b.status as 'staged' | 'committed' | 'rolled_back' | 'discarded',
  summary: (JSON.parse(b.summary) as Preview).summary,
  reason: b.reason,
  createdByName: b.createdByName,
  createdAt: b.createdAt.toISOString(),
  committedAt: iso(b.committedAt),
  closedAt: iso(b.closedAt),
  version: b.version,
});
const rowValues = (
  batchId: string,
  plan: LegacyPlan,
  rows: LegacyRow[],
  sessionIds = new Map<string, string>(),
) =>
  plan.rows.map((o, i) => ({
    id: randomUUID(),
    batchId,
    rowNo: o.rowNo,
    raw: JSON.stringify(rows[i].raw),
    disposition: o.disposition,
    issues: JSON.stringify(o.issues),
    equipmentId: o.equipmentId,
    businessDate: o.date,
    sessionId: o.session ? (sessionIds.get(o.session) ?? null) : null,
  }));
async function insertChunks<T>(insert: (chunk: T[]) => Promise<unknown>, values: T[]) {
  for (let i = 0; i < values.length; i += CHUNK) await insert(values.slice(i, i + CHUNK));
}

export async function listImports(actor: Identity) {
  requireImporter(actor);
  const { content: _content, ...columns } = getTableColumns(importBatches);
  const rows = await db()
    .select(columns)
    .from(importBatches)
    .orderBy(desc(importBatches.createdAt))
    .limit(50);
  return { batches: rows.map(batchView) };
}

async function findBatch(q: Q, id: string, lock = false) {
  if (!isUuid(id)) throw new AppError(404, 'Batch impor tidak ditemukan.');
  const query = q.select().from(importBatches).where(eq(importBatches.id, id));
  const [row] = await (lock ? query.for('update') : query);
  if (!row) throw new AppError(404, 'Batch impor tidak ditemukan.');
  return row;
}

/** Detail batch: preview dihitung ulang selama staged; sesudahnya hasil yang tersimpan saat commit. */
export async function importDetail(actor: Identity, id: string) {
  requireImporter(actor);
  const batch = await findBatch(db(), id);
  if (batch.status === 'staged') {
    const { plan, unknownColumns } = await planFor(db(), batch.content);
    return {
      batch: batchView(batch),
      preview: previewOf(plan, unknownColumns),
      rows: plan.rows
        .filter((r) => r.issues.length)
        .map(({ rowNo, disposition, issues }) => ({ rowNo, disposition, issues })),
    };
  }
  const rows = await db()
    .select({ rowNo: importRows.rowNo, disposition: importRows.disposition, issues: importRows.issues })
    .from(importRows)
    .where(and(eq(importRows.batchId, id), ne(importRows.disposition, 'ready')))
    .orderBy(importRows.rowNo);
  return {
    batch: batchView(batch),
    preview: JSON.parse(batch.summary) as Preview,
    rows: rows.map((r) => ({ ...r, issues: JSON.parse(r.issues) as string[] })),
  };
}

const stageSchema = z
  .object({
    filename: z.string().trim().min(1, 'Nama file wajib diisi.').max(200),
    /** Isi file dalam base64 supaya encoding diperiksa di server. */
    content: z
      .string()
      .min(1, 'File kosong.')
      .max(Math.ceil(MAX_BYTES / 3) * 4 + 4),
  })
  .strict();

const XLSX_MAGIC = Buffer.from('PK\x03\x04', 'latin1');
const XLS_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

/** Unggah CSV atau Excel (.xlsx/.xls): validasi ukuran & isi, simpan batch `staged` beserta preview-nya. */
export async function stageImport(actor: Identity, input: unknown) {
  requireImporter(actor);
  const body = parse(stageSchema, input);
  const bytes = Buffer.from(body.content, 'base64');
  if (!bytes.length) throw new AppError(400, 'File kosong.', 'IMPORT_INVALID');
  if (bytes.length > MAX_BYTES) throw new AppError(400, 'Ukuran file maksimal 5 MB.', 'IMPORT_INVALID');
  const isSpreadsheet =
    bytes.subarray(0, 4).equals(XLSX_MAGIC) || bytes.subarray(0, 8).equals(XLS_MAGIC);
  let content: string;
  if (isSpreadsheet) {
    if (!plantWorkerBaseUrl() || !process.env.SERVICE_TOKEN) {
      throw new AppError(
        400,
        'File Excel (.xlsx/.xls) memerlukan layanan plant-worker. Di Google Sheets pilih File → Download → CSV, lalu unggah file itu.',
        'IMPORT_INVALID',
      );
    }
    const parsed = await parseExcelViaWorker(bytes, body.filename);
    content = parsedSheetToCsv(parsed);
  } else {
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new AppError(400, 'File harus CSV UTF-8 atau Excel (.xlsx/.xls).', 'IMPORT_INVALID');
    }
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const { rows, unknownColumns, plan } = await planFor(db(), content);
  const id = randomUUID(),
    now = new Date();
  try {
    await db().transaction(async (tx) => {
      await tx.insert(importBatches).values({
        id,
        filename: body.filename,
        sha256,
        activeHash: sha256,
        content,
        status: 'staged',
        summary: JSON.stringify(previewOf(plan, unknownColumns)),
        createdById: actor.id,
        createdByName: actor.name,
        createdAt: now,
        version: 1,
        updatedAt: now,
      });
      await insertChunks((c) => tx.insert(importRows).values(c), rowValues(id, plan, rows));
      await writeAudit(tx, actor, 'import.staged', 'import', id, null, {
        filename: body.filename,
        sha256,
        ...plan.summary,
      });
    });
  } catch (e) {
    if (isDuplicate(e, 'cas_import_batches_hash_uq'))
      throw new AppError(
        409,
        'File yang sama sudah diunggah dan belum di-rollback atau dibuang.',
        'IMPORT_DUPLICATE',
      );
    throw e;
  }
  return importDetail(actor, id);
}

const versionSchema = z.object({ expectedVersion: z.number().int().positive() }).strict();
const closeSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    reason: z.string().trim().min(5, 'Alasan minimal 5 karakter.').max(500),
  })
  .strict();
function checkBatch(batch: Batch, expectedVersion: number, status: Batch['status']) {
  if (batch.version !== expectedVersion) throw versionConflict();
  if (batch.status !== status)
    throw new AppError(409, 'Status batch impor tidak mengizinkan tindakan ini.', 'IMPORT_STATE');
  return batch;
}
async function lockBatch(tx: Tx, id: string, expectedVersion: number, status: Batch['status']) {
  return checkBatch(await findBatch(tx, id, true), expectedVersion, status);
}
const closed = (batch: Batch, status: string, now: Date, reason: string | null) => ({
  status,
  activeHash: null,
  reason,
  closedAt: now,
  version: batch.version + 1,
  updatedAt: now,
});

/**
 * Commit (CAS-MI-002): rencana dihitung ulang dalam transaksi, lalu sesi submitted revisi 1, bacaan dan
 * event breakdown ditulis dengan `import_batch_id`. Data live yang muncul sejak preview ikut dihormati.
 */
export async function commitImport(actor: Identity, id: string, input: unknown) {
  requireImporter(actor);
  const body = parse(versionSchema, input);
  const staged = checkBatch(await findBatch(db(), id), body.expectedVersion, 'staged');
  const { rows, unknownColumns, plan: preview } = await planFor(db(), staged.content);
  const areaIds = new Set(preview.sessions.map((session) => session.areaId));
  try {
    return await db().transaction(async (tx) => {
      const batch = await lockBatch(tx, id, body.expectedVersion, 'staged');
      await lockCasAreas(tx, [...areaIds]);
      const plan = planLegacyImport(rows, await loadContext(tx, rows));
      if (plan.sessions.some((session) => !areaIds.has(session.areaId)))
        throw new AppError(
          409,
          'Area target impor berubah. Muat ulang preview lalu coba lagi.',
          'IMPORT_CONFLICT',
        );
      if (!plan.sessions.length)
        throw new AppError(409, 'Tidak ada data yang dapat di-commit dari file ini.', 'IMPORT_EMPTY');
      const now = new Date();
      const owner = `Impor legacy · ${batch.filename}`.slice(0, 100);
      const sessionIds = new Map(plan.sessions.map((s) => [s.key, randomUUID()]));
      const runIds = plan.runs.map(() => randomUUID());
      await insertChunks(
        (c) => tx.insert(sessions).values(c),
        plan.sessions.map((s) => ({
          id: sessionIds.get(s.key)!,
          areaId: s.areaId,
          businessDate: s.date,
          status: 'submitted',
          ownerId: actor.id,
          ownerName: owner,
          currentRevision: 1,
          version: 1,
          createdAt: now,
          updatedAt: now,
          submittedAt: now,
          importBatchId: id,
        })),
      );
      await insertChunks(
        (c) => tx.insert(revisions).values(c),
        plan.sessions.map((s) => ({
          id: randomUUID(),
          sessionId: sessionIds.get(s.key)!,
          revision: 1,
          measuredAt: s.measuredAt,
          submittedAt: now,
          submittedById: actor.id,
          submittedByName: actor.name,
          rawMill: s.rawMill,
          coolingTower: s.coolingTower,
          flow: s.flow,
        })),
      );
      await insertChunks(
        (c) => tx.insert(breakdowns).values(c),
        plan.runs.map((r, i) => ({
          id: runIds[i],
          equipmentId: r.equipmentId,
          areaId: r.areaId,
          startedAt: r.startedAt,
          endedAt: r.endedAt,
          reason: r.reason,
          pic: r.pic,
          action: r.action,
          openedSessionId: sessionIds.get(r.opened)!,
          closedSessionId: r.closed ? sessionIds.get(r.closed)! : null,
          openedById: actor.id,
          openedByName: owner,
          closedById: r.endedAt ? actor.id : null,
          closedByName: r.endedAt ? owner : null,
          activeKey: r.endedAt ? null : r.equipmentId,
          importBatchId: id,
          endEstimated: r.endedAt !== null,
          version: 1,
          createdAt: now,
          updatedAt: now,
        })),
      );
      await insertChunks(
        (c) => tx.insert(readings).values(c),
        plan.sessions.flatMap((s) =>
          s.readings.map(({ run, ...r }) => ({
            ...r,
            id: randomUUID(),
            sessionId: sessionIds.get(s.key)!,
            revision: 1,
            remarks: null,
            breakdownId: run === null ? null : runIds[run],
          })),
        ),
      );
      await tx.delete(importRows).where(eq(importRows.batchId, id));
      await insertChunks((c) => tx.insert(importRows).values(c), rowValues(id, plan, rows, sessionIds));
      await tx
        .update(importBatches)
        .set({
          status: 'committed',
          summary: JSON.stringify(previewOf(plan, unknownColumns)),
          committedAt: now,
          version: batch.version + 1,
          updatedAt: now,
        })
        .where(eq(importBatches.id, id));
      await writeAudit(tx, actor, 'import.committed', 'import', id, null, {
        filename: batch.filename,
        ...plan.summary,
      });
      return { id, ...plan.summary };
    });
  } catch (e) {
    if (isDuplicate(e, 'cas_sessions_area_date_uq') || isDuplicate(e, 'cas_breakdowns_active_uq'))
      throw new AppError(
        409,
        'Data live berubah saat commit. Muat ulang preview lalu coba lagi.',
        'IMPORT_CONFLICT',
      );
    throw e;
  }
}

/**
 * Rollback: hapus sesi, revisi, bacaan dan event batch dalam satu transaksi; batch, baris staging dan audit
 * tetap. Ditolak bila data live sudah bergantung pada batch (koreksi, carry/Solved/progres, Watchlist).
 */
export async function rollbackImport(actor: Identity, id: string, input: unknown) {
  requireImporter(actor);
  const body = parse(closeSchema, input);
  // Area batch committed tidak berubah. Versi diperiksa lagi setelah batch dikunci.
  checkBatch(await findBatch(db(), id), body.expectedVersion, 'committed');
  const importedAreas = await db()
    .selectDistinct({ areaId: sessions.areaId })
    .from(sessions)
    .where(eq(sessions.importBatchId, id));
  return db().transaction(async (tx) => {
    const batch = await lockBatch(tx, id, body.expectedVersion, 'committed');
    await lockCasAreas(
      tx,
      importedAreas.map((area) => area.areaId),
    );
    const own = tx.select({ id: sessions.id }).from(sessions).where(eq(sessions.importBatchId, id));
    const events = tx.select({ id: breakdowns.id }).from(breakdowns).where(eq(breakdowns.importBatchId, id));
    const count = async (query: Promise<{ n: number }[]>) => Number((await query)[0]?.n ?? 0);
    const n = sql<number>`count(*)`;
    const dependents = {
      corrected: await count(
        tx
          .select({ n })
          .from(sessions)
          .where(and(eq(sessions.importBatchId, id), gt(sessions.currentRevision, 1))),
      ),
      events: await count(
        tx
          .select({ n })
          .from(breakdowns)
          .where(and(eq(breakdowns.importBatchId, id), gt(breakdowns.version, 1))),
      ),
      progress: await count(
        tx.select({ n }).from(breakdownUpdates).where(inArray(breakdownUpdates.breakdownId, events)),
      ),
      carried: await count(
        tx
          .select({ n })
          .from(readings)
          .where(and(inArray(readings.breakdownId, events), notInArray(readings.sessionId, own))),
      ),
      watchlist: await count(
        tx
          .select({ n })
          .from(watchlist)
          .where(
            inArray(
              watchlist.sourceRef,
              tx.select({ id: readings.id }).from(readings).where(inArray(readings.sessionId, own)),
            ),
          ),
      ),
    };
    if (Object.values(dependents).some((v) => v > 0))
      throw new AppError(
        409,
        'Rollback ditolak: data live sudah bergantung pada batch ini (koreksi, breakdown yang dilanjutkan atau diselesaikan, progres, atau Watchlist).',
        'IMPORT_DEPENDENT',
      );
    const removed = {
      readings: await count(tx.select({ n }).from(readings).where(inArray(readings.sessionId, own))),
      sessions: await count(tx.select({ n }).from(sessions).where(eq(sessions.importBatchId, id))),
      events: await count(tx.select({ n }).from(breakdowns).where(eq(breakdowns.importBatchId, id))),
    };
    await tx.delete(readings).where(inArray(readings.sessionId, own));
    await tx.delete(revisions).where(inArray(revisions.sessionId, own));
    await tx.delete(breakdowns).where(eq(breakdowns.importBatchId, id));
    await tx.delete(sessions).where(eq(sessions.importBatchId, id));
    const now = new Date();
    await tx
      .update(importBatches)
      .set(closed(batch, 'rolled_back', now, body.reason))
      .where(eq(importBatches.id, id));
    await writeAudit(tx, actor, 'import.rolled_back', 'import', id, null, {
      filename: batch.filename,
      reason: body.reason,
      ...removed,
    });
    return { id, ...removed };
  });
}

/** Buang batch yang belum di-commit; hash-nya bebas diunggah ulang. */
export async function discardImport(actor: Identity, id: string, input: unknown) {
  requireImporter(actor);
  const body = parse(closeSchema, input);
  return db().transaction(async (tx) => {
    const batch = await lockBatch(tx, id, body.expectedVersion, 'staged');
    await tx
      .update(importBatches)
      .set(closed(batch, 'discarded', new Date(), body.reason))
      .where(eq(importBatches.id, id));
    await writeAudit(tx, actor, 'import.discarded', 'import', id, null, {
      filename: batch.filename,
      reason: body.reason,
    });
    return { id };
  });
}
