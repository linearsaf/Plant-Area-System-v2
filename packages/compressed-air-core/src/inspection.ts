// Daily Inspection: roster per tanggal, draft, submit atomik dan koreksi (PRD §5–§8).
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  AppError,
  applicableFields,
  canCas,
  canCasArea,
  casArea,
  casAreaScope,
  casDecimal,
  casValuesSchema,
  classifyPressure,
  effectiveStatus,
  validateInspection,
  wibDate,
  wibDayRange,
  type CasAreaDefinition,
  type CasEntry,
  type CasEquipmentKind,
  type CasRosterItem,
  type CasValues,
  type Identity,
} from '@plant/contracts';
import { latestReadings, limitsResolver } from './observations';
import { breakdowns, breakdownUpdates, equipment, readings, revisions, sessions, thresholds } from './schema';
import {
  dateParam,
  db,
  idempotent,
  isDuplicate,
  isUuid,
  iso,
  lockCasAreas,
  parse,
  requireArea,
  requireCas,
  versionConflict,
  writeAudit,
  type Db,
  type Tx,
} from './support';

type Q = Db | Tx;
type Unit = typeof equipment.$inferSelect;
type Event = typeof breakdowns.$inferSelect;

/** Aset aktif area pada tanggal itu (retired dikeluarkan mulai `retired_on`). */
export async function rosterOn(q: Q, areaId: string, date: string) {
  return q
    .select()
    .from(equipment)
    .where(
      and(
        eq(equipment.areaId, areaId),
        lte(equipment.effectiveFrom, date),
        or(isNull(equipment.retiredOn), gt(equipment.retiredOn, date)),
      ),
    )
    .orderBy(asc(equipment.sortOrder));
}

/** Event aktif pada waktu `at`: start ≤ at < end (atau end terbuka) — PRD CAS-BD-005. */
export function activeAt(at: Date) {
  return and(lte(breakdowns.startedAt, at), or(isNull(breakdowns.endedAt), gt(breakdowns.endedAt, at)));
}
async function eventsAt(q: Q, unitIds: string[], at: Date, lock = false) {
  if (!unitIds.length) return [] as Event[];
  const query = q
    .select()
    .from(breakdowns)
    .where(and(inArray(breakdowns.equipmentId, unitIds), activeAt(at)));
  return lock ? query.for('update') : query;
}

/** Minimum PV per area yang berlaku pada waktu `at`. */
export async function pvMinimums(q: Q, areaIds: string[], at: Date) {
  const result = new Map<string, string>();
  if (!areaIds.length) return result;
  const rows = await q
    .select({ scopeId: thresholds.scopeId, value: thresholds.value })
    .from(thresholds)
    .where(
      and(
        eq(thresholds.scopeType, 'area'),
        inArray(thresholds.scopeId, areaIds),
        eq(thresholds.parameter, 'pv_min_bar'),
        lte(thresholds.effectiveFrom, at),
      ),
    )
    .orderBy(desc(thresholds.effectiveFrom));
  for (const r of rows) if (!result.has(r.scopeId)) result.set(r.scopeId, casDecimal(r.value)!);
  return result;
}

const today = (now = Date.now()) => wibDate(now);
/** Batas waktu "as-of" untuk tanggal: sekarang untuk hari ini, akhir hari untuk tanggal lampau. */
export function asOfDate(date: string, now = new Date()) {
  const { end } = wibDayRange(date);
  return end.getTime() > now.getTime() ? now : new Date(end.getTime() - 1);
}
function requireEditableDate(actor: Identity, date: string, now = Date.now()) {
  const current = today(now);
  if (date > current) throw new AppError(400, 'Tanggal inspeksi belum berjalan.');
  if (date < current && !canCas(actor, 'correct'))
    throw new AppError(403, 'Inspector hanya dapat mengisi inspeksi untuk hari ini.');
}
const draftOwned = (row: { ownerName: string }) =>
  new AppError(409, `Draft area ini sedang diisi oleh ${row.ownerName}.`, 'DRAFT_OWNED');
const sessionSubmitted = () =>
  new AppError(409, 'Inspeksi area ini sudah dikirim untuk tanggal tersebut.', 'SESSION_SUBMITTED');

function resolveArea(actor: Identity, areaId: string): CasAreaDefinition {
  requireArea(actor, areaId);
  const area = casArea(areaId);
  if (!area) throw new AppError(404, 'Area tidak ditemukan.');
  return area;
}

const toRoster = (units: Unit[], events: Event[]): CasRosterItem[] => {
  const byUnit = new Map(events.map((e) => [e.equipmentId, e]));
  return units.map((u) => {
    const e = byUnit.get(u.id);
    return {
      id: u.id,
      sec: u.displaySec,
      kind: u.kind as CasEquipmentKind,
      activeBreakdown: e ? { id: e.id, startedAt: e.startedAt.toISOString() } : null,
    };
  });
};

// ---------- Baca ----------

/** Ringkasan sepuluh area (dalam scope) untuk satu tanggal: sesi, PV, breakdown aktif, roster. */
export async function areasOverview(actor: Identity, dateInput: string | null) {
  requireCas(actor);
  const date = dateInput ? dateParam(dateInput) : today();
  const scope = casAreaScope(actor);
  const at = asOfDate(date);
  const [rows, units, events, minimums, pv] = await Promise.all([
    db()
      .select()
      .from(sessions)
      .where(and(eq(sessions.businessDate, date), inArray(sessions.areaId, scope))),
    db()
      .select({ areaId: equipment.areaId, kind: equipment.kind, n: sql<number>`COUNT(*)` })
      .from(equipment)
      .where(
        and(
          inArray(equipment.areaId, scope),
          lte(equipment.effectiveFrom, date),
          or(isNull(equipment.retiredOn), gt(equipment.retiredOn, date)),
        ),
      )
      .groupBy(equipment.areaId, equipment.kind),
    db()
      .select({ areaId: breakdowns.areaId, n: sql<number>`COUNT(*)` })
      .from(breakdowns)
      .where(and(inArray(breakdowns.areaId, scope), activeAt(at)))
      .groupBy(breakdowns.areaId),
    pvMinimums(db(), scope, at),
    db()
      .select({ areaId: sessions.areaId, value: readings.pressureBar, measuredAt: readings.measuredAt })
      .from(readings)
      .innerJoin(
        sessions,
        and(eq(readings.sessionId, sessions.id), eq(readings.revision, sessions.currentRevision)),
      )
      .where(
        and(
          eq(sessions.businessDate, date),
          eq(sessions.status, 'submitted'),
          inArray(sessions.areaId, scope),
          eq(readings.kind, 'vessel'),
        ),
      ),
  ]);
  return {
    date,
    today: today(),
    areas: scope.map((id) => {
      const area = casArea(id)!;
      const s = rows.find((r) => r.areaId === id);
      const reading = pv.find((r) => r.areaId === id);
      const minimum = minimums.get(id) ?? null;
      const count = (kind: string) => Number(units.find((u) => u.areaId === id && u.kind === kind)?.n ?? 0);
      const value = casDecimal(reading?.value);
      return {
        id,
        label: area.label,
        line: area.line,
        counts: { compressor: count('compressor'), dryer: count('dryer'), vessel: count('vessel') },
        session: s
          ? {
              id: s.id,
              status: s.status,
              ownerName: s.ownerName,
              updatedAt: s.updatedAt.toISOString(),
              submittedAt: iso(s.submittedAt),
            }
          : null,
        pressure:
          value !== null && reading
            ? {
                value,
                measuredAt: reading.measuredAt.toISOString(),
                low: minimum !== null && classifyPressure(value, minimum) === 'low',
              }
            : null,
        minimumBar: minimum,
        activeBreakdowns: Number(events.find((e) => e.areaId === id)?.n ?? 0),
      };
    }),
  };
}

/** Nilai yang tersimpan pada revisi, dalam bentuk isian form. */
async function revisionValues(q: Q, sessionId: string, revision: number) {
  const [rev] = await q
    .select()
    .from(revisions)
    .where(and(eq(revisions.sessionId, sessionId), eq(revisions.revision, revision)));
  const rows = await q
    .select()
    .from(readings)
    .where(and(eq(readings.sessionId, sessionId), eq(readings.revision, revision)));
  const eventIds = rows.map((r) => r.breakdownId).filter((v): v is string => !!v);
  const events = eventIds.length
    ? await q.select().from(breakdowns).where(inArray(breakdowns.id, eventIds))
    : [];
  const values: CasValues = {
    pressureBar: casDecimal(rows.find((r) => r.kind === 'vessel')?.pressureBar) ?? '',
    line:
      rev && (rev.rawMill || rev.coolingTower || rev.flow !== null)
        ? {
            rawMill: rev.rawMill as 'run' | 'stop' | null,
            coolingTower: rev.coolingTower as 'run' | 'stop' | null,
            flow: casDecimal(rev.flow),
          }
        : null,
    measuredAt: iso(rev?.measuredAt),
    entries: {},
  };
  for (const r of rows) {
    if (r.kind === 'vessel') continue;
    const e = events.find((v) => v.id === r.breakdownId);
    const entry: CasEntry = {
      status: r.status,
      elementOutletC: casDecimal(r.elementOutletC),
      outputC: casDecimal(r.outputC),
      runningHours: casDecimal(r.runningHours),
      pdpC: casDecimal(r.pdpC),
      inletC: casDecimal(r.inletC),
      outletC: casDecimal(r.outletC),
      condensate: r.condensate,
      remarks: r.remarks,
    };
    if (e && r.status === 'breakdown' && e.openedSessionId === sessionId)
      entry.breakdown = {
        reason: e.reason,
        pic: e.pic,
        action: e.action,
        startedAt: e.startedAt.toISOString(),
      };
    if (e && r.status !== 'breakdown')
      entry.resolution = {
        action: e.resolutionAction,
        resolvedBy: e.resolvedBy,
        resolvedAt: iso(e.endedAt),
      };
    values.entries[r.equipmentId] = entry;
  }
  return {
    values,
    readings: rows,
    revision: rev ?? null,
  };
}

async function recordedRoster(q: Q, rows: (typeof readings.$inferSelect)[]) {
  if (!rows.length) return [];
  return q
    .select()
    .from(equipment)
    .where(
      inArray(
        equipment.id,
        rows.map((row) => row.equipmentId),
      ),
    )
    .orderBy(asc(equipment.sortOrder));
}

/** Konteks form Daily Inspection satu area dan tanggal (CAS-DI-001). */
export async function inspectionContext(actor: Identity, areaId: string, dateInput: string) {
  requireCas(actor);
  const area = resolveArea(actor, areaId);
  const date = dateParam(dateInput);
  const at = asOfDate(date);
  const [session] = await db()
    .select()
    .from(sessions)
    .where(and(eq(sessions.areaId, areaId), eq(sessions.businessDate, date)));
  const stored =
    session?.status === 'submitted' && session.currentRevision
      ? await revisionValues(db(), session.id, session.currentRevision)
      : null;
  const units = stored ? await recordedRoster(db(), stored.readings) : await rosterOn(db(), areaId, date);
  const events = await eventsAt(
    db(),
    units.map((u) => u.id),
    at,
  );
  const updates = events.length
    ? await db()
        .select()
        .from(breakdownUpdates)
        .where(
          inArray(
            breakdownUpdates.breakdownId,
            events.map((e) => e.id),
          ),
        )
        .orderBy(desc(breakdownUpdates.createdAt))
    : [];
  const minimum = (await pvMinimums(db(), [areaId], at)).get(areaId) ?? null;
  const measured = units.filter((u) => u.kind !== 'vessel');
  const [prior, resolve] = await Promise.all([
    latestReadings(
      measured.map((u) => u.id),
      { before: date },
      1,
    ),
    limitsResolver(measured),
  ]);
  const vessel = units.find((u) => u.kind === 'vessel');
  const [previous] = vessel
    ? await db()
        .select({ value: readings.pressureBar, date: sessions.businessDate, measuredAt: readings.measuredAt })
        .from(readings)
        .innerJoin(
          sessions,
          and(eq(readings.sessionId, sessions.id), eq(readings.revision, sessions.currentRevision)),
        )
        .where(
          and(
            eq(readings.equipmentId, vessel.id),
            eq(sessions.status, 'submitted'),
            sql`${sessions.businessDate} < ${date}`,
          ),
        )
        .orderBy(desc(sessions.businessDate))
        .limit(1)
    : [];
  const current = today();
  const dateAllowed = date === current || (date < current && canCas(actor, 'correct'));
  const ownDraft = !session || (session.status === 'draft' && session.ownerId === actor.id);
  return {
    area: { id: area.id, label: area.label, line: area.line },
    date,
    today: current,
    minimumBar: minimum,
    reference: { bar: area.referenceBar, label: 'Referensi tanpa tanggal (PRD), bukan bacaan inspeksi' },
    previousPressure: previous
      ? {
          value: casDecimal(previous.value),
          date: previous.date,
          measuredAt: previous.measuredAt.toISOString(),
        }
      : null,
    roster: units.map((u) => {
      const e = events.find((v) => v.equipmentId === u.id);
      const latest = e ? updates.find((x) => x.breakdownId === e.id) : undefined;
      const last = prior.get(u.id)?.[0];
      return {
        id: u.id,
        sec: u.displaySec,
        kind: u.kind as CasEquipmentKind,
        /** Bacaan terverifikasi sebelum tanggal ini dan threshold yang berlaku, untuk pembanding di form (F-02). */
        previous: last
          ? {
              date: last.businessDate,
              measuredAt: last.measuredAt.toISOString(),
              status: last.status,
              elementOutletC: last.elementOutletC,
              outputC: last.outputC,
              runningHours: last.runningHours,
              pdpC: last.pdpC,
              inletC: last.inletC,
              outletC: last.outletC,
            }
          : null,
        limits: u.kind === 'vessel' ? {} : resolve(u, date),
        activeBreakdown: e
          ? {
              id: e.id,
              startedAt: e.startedAt.toISOString(),
              reason: e.reason,
              pic: e.pic,
              action: e.action,
              latestUpdate: latest
                ? { note: latest.note, pic: latest.pic, createdAt: latest.createdAt.toISOString() }
                : null,
            }
          : null,
      };
    }),
    session: session
      ? {
          id: session.id,
          status: session.status as 'draft' | 'submitted',
          version: session.version,
          ownerId: session.ownerId,
          ownerName: session.ownerName,
          updatedAt: session.updatedAt.toISOString(),
          submittedAt: iso(session.submittedAt),
          revision: session.currentRevision,
          imported: session.importBatchId !== null,
          submittedByName: stored?.revision?.submittedByName ?? null,
          correctionReason: stored?.revision?.reason ?? null,
          values: stored ? stored.values : session.draft ? (JSON.parse(session.draft) as CasValues) : null,
        }
      : null,
    permissions: {
      edit: canCas(actor, 'inspect') && dateAllowed && ownDraft,
      correct: canCas(actor, 'correct') && session?.status === 'submitted',
    },
  };
}

// ---------- Draft ----------

const draftSchema = z
  .object({ expectedVersion: z.number().int().positive().nullable(), values: casValuesSchema })
  .strict();

/**
 * Menyimpan draft di server (CAS-DI-002). Draft tidak mengubah dashboard atau event.
 * `expectedVersion: null` membuat draft; bila draft milik sendiri sudah ada, draft itu dikembalikan
 * apa adanya agar dua tab tidak saling menimpa.
 */
export async function saveDraft(actor: Identity, areaId: string, dateInput: string, input: unknown) {
  requireCas(actor, 'inspect');
  resolveArea(actor, areaId);
  const date = dateParam(dateInput);
  requireEditableDate(actor, date);
  const body = parse(draftSchema, input);
  const draft = JSON.stringify(body.values);
  if (draft.length > 60_000) throw new AppError(400, 'Draft terlalu besar.');
  const attempt = () =>
    db().transaction(async (tx) => {
      const now = new Date();
      const [row] = await tx
        .select()
        .from(sessions)
        .where(and(eq(sessions.areaId, areaId), eq(sessions.businessDate, date)))
        .for('update');
      if (row?.status === 'submitted') throw sessionSubmitted();
      if (row && row.ownerId !== actor.id) throw draftOwned(row);
      if (!row) {
        if (body.expectedVersion !== null) throw versionConflict();
        const id = randomUUID();
        await tx.insert(sessions).values({
          id,
          areaId,
          businessDate: date,
          status: 'draft',
          ownerId: actor.id,
          ownerName: actor.name,
          draft,
          version: 1,
          createdAt: now,
          updatedAt: now,
        });
        return { session: { id, status: 'draft', version: 1, updatedAt: now.toISOString() }, created: true };
      }
      if (body.expectedVersion === null)
        return {
          session: {
            id: row.id,
            status: 'draft',
            version: row.version,
            updatedAt: row.updatedAt.toISOString(),
          },
          created: false,
          values: row.draft ? (JSON.parse(row.draft) as CasValues) : null,
        };
      if (row.version !== body.expectedVersion) throw versionConflict();
      await tx
        .update(sessions)
        .set({ draft, version: row.version + 1, updatedAt: now })
        .where(eq(sessions.id, row.id));
      return {
        session: { id: row.id, status: 'draft', version: row.version + 1, updatedAt: now.toISOString() },
        created: false,
      };
    });
  try {
    return await attempt();
  } catch (e) {
    // Dua permintaan membuat draft bersamaan: yang kalah membaca draft pemenang.
    if (isDuplicate(e, 'cas_sessions_area_date_uq')) return attempt();
    throw e;
  }
}

/** Membuang draft milik sendiri; tidak menyentuh data terkirim. */
export async function discardDraft(actor: Identity, areaId: string, dateInput: string, input: unknown) {
  requireCas(actor, 'inspect');
  resolveArea(actor, areaId);
  const date = dateParam(dateInput);
  const body = parse(z.object({ expectedVersion: z.number().int().positive() }).strict(), input);
  await db().transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(sessions)
      .where(and(eq(sessions.areaId, areaId), eq(sessions.businessDate, date)))
      .for('update');
    if (!row) return;
    if (row.status === 'submitted') throw sessionSubmitted();
    if (row.ownerId !== actor.id) throw draftOwned(row);
    if (row.version !== body.expectedVersion) throw versionConflict();
    await tx.delete(sessions).where(eq(sessions.id, row.id));
  });
  return { ok: true };
}

// ---------- Submit ----------

const submitSchema = z
  .object({ expectedVersion: z.number().int().positive().nullable(), values: casValuesSchema })
  .strict();
const trimmed = (v: string | null | undefined) => (typeof v === 'string' && v.trim() ? v.trim() : null);

function parseTime(value: string | null | undefined, label: string) {
  const time = new Date(value ?? '');
  if (!Number.isFinite(time.getTime())) throw new AppError(400, `${label} tidak valid.`);
  return time;
}
/** Waktu inspeksi: sekarang untuk hari ini; wajib diisi (dalam tanggal itu) untuk tanggal lampau. */
function measuredAtFor(value: string | null | undefined, date: string, now: Date) {
  const { start, end } = wibDayRange(date);
  if (!value) {
    if (end.getTime() > now.getTime()) return now;
    throw new AppError(400, 'Waktu inspeksi wajib diisi untuk tanggal lampau.');
  }
  const time = parseTime(value, 'Waktu inspeksi');
  if (time < start || time >= end)
    throw new AppError(400, 'Waktu inspeksi harus berada pada tanggal inspeksi.');
  if (time.getTime() > now.getTime() + 60_000) throw new AppError(400, 'Waktu inspeksi belum berjalan.');
  return time;
}

function readingRow(
  sessionId: string,
  revision: number,
  unit: Pick<Unit, 'id' | 'kind'>,
  status: string | null,
  entry: CasEntry,
  measuredAt: Date,
  breakdownId: string | null,
  pressureBar: string | null = null,
) {
  const keep = new Set<string>(applicableFields(unit.kind as CasEquipmentKind, status));
  const pick = (k: keyof CasEntry & string) => (keep.has(k) ? casDecimal(entry[k] as string | null) : null);
  return {
    id: randomUUID(),
    sessionId,
    revision,
    equipmentId: unit.id,
    kind: unit.kind,
    status,
    pressureBar,
    elementOutletC: pick('elementOutletC'),
    outputC: pick('outputC'),
    runningHours: pick('runningHours'),
    pdpC: pick('pdpC'),
    inletC: pick('inletC'),
    outletC: pick('outletC'),
    condensate: keep.has('condensate') ? (entry.condensate ?? null) : null,
    remarks: trimmed(entry.remarks),
    breakdownId,
    measuredAt,
  };
}

export type SubmitHooks = {
  /** Seam untuk integration test (CAS-DI-004): dipanggil setelah event dibuka/ditutup. */
  afterEvents?: (tx: Tx) => Promise<void>;
};

/**
 * Submit atomik (CAS-DI-004): validasi roster, nilai, event dan izin, lalu simpan revisi, bacaan,
 * perubahan breakdown dan audit dalam satu transaksi. Retry dengan Idempotency-Key yang sama tidak
 * membuat sesi atau event ganda.
 */
export async function submitInspection(
  actor: Identity,
  areaId: string,
  dateInput: string,
  input: unknown,
  key: string | null,
  hooks: SubmitHooks = {},
) {
  requireCas(actor, 'inspect');
  const area = resolveArea(actor, areaId);
  const date = dateParam(dateInput);
  requireEditableDate(actor, date);
  const body = parse(submitSchema, input);
  return idempotent(actor, key, 'inspection.submit', { areaId, date, ...body }, async (tx) => {
    await lockCasAreas(tx, [areaId]);
    const now = new Date();
    const values = body.values;
    const measuredAt = measuredAtFor(values.measuredAt, date, now);
    const [row] = await tx
      .select()
      .from(sessions)
      .where(and(eq(sessions.areaId, areaId), eq(sessions.businessDate, date)))
      .for('update');
    if (row?.status === 'submitted') throw sessionSubmitted();
    if (row && row.ownerId !== actor.id) throw draftOwned(row);
    if ((row?.version ?? null) !== body.expectedVersion) throw versionConflict();
    const units = await rosterOn(tx, areaId, date);
    if (units.filter((unit) => unit.kind === 'vessel').length !== 1)
      throw new AppError(
        409,
        'Area harus memiliki tepat satu pressure vessel aktif pada tanggal inspeksi.',
        'VESSEL_ROSTER',
      );
    const unitIds = units.map((u) => u.id);
    for (const id of Object.keys(values.entries))
      if (!unitIds.includes(id))
        throw new AppError(
          400,
          'Isian berisi aset di luar roster area pada tanggal ini.',
          'INSPECTION_INVALID',
        );
    const events = await eventsAt(tx, unitIds, measuredAt, true);
    const roster = toRoster(units, events);
    const check = validateInspection(area, roster, values);
    if (check.issues.length) throw new AppError(400, check.issues[0].message, 'INSPECTION_INVALID');

    const sessionId = row?.id ?? randomUUID();
    const opened: string[] = [],
      solved: string[] = [];
    let carried = 0;
    const rows: ReturnType<typeof readingRow>[] = [];
    const pressure = casDecimal(values.pressureBar)!;
    for (const [i, unit] of units.entries()) {
      if (unit.kind === 'vessel') {
        rows.push(readingRow(sessionId, 1, unit, null, {}, measuredAt, null, pressure));
        continue;
      }
      const entry = values.entries[unit.id] ?? {};
      const event = events.find((e) => e.equipmentId === unit.id);
      const status = effectiveStatus(roster[i], entry)!;
      let breakdownId: string | null = null;
      if (event && !entry.resolve) {
        breakdownId = event.id;
        carried++;
      } else if (event) {
        if (event.endedAt)
          throw new AppError(
            409,
            `${unit.displaySec}: breakdown ini sudah Solved setelah waktu inspeksi; inspeksi lampau tidak dapat menutupnya.`,
            'BREAKDOWN_CHRONOLOGY',
          );
        const resolvedAt = parseTime(entry.resolution?.resolvedAt, `${unit.displaySec}: waktu selesai`);
        if (resolvedAt < event.startedAt || resolvedAt > measuredAt)
          throw new AppError(
            400,
            `${unit.displaySec}: waktu selesai harus antara awal breakdown dan waktu inspeksi.`,
            'INSPECTION_INVALID',
          );
        const changed = await tx
          .update(breakdowns)
          .set({
            endedAt: resolvedAt,
            activeKey: null,
            resolutionAction: trimmed(entry.resolution?.action),
            resolvedBy: trimmed(entry.resolution?.resolvedBy),
            closedSessionId: sessionId,
            closedById: actor.id,
            closedByName: actor.name,
            version: event.version + 1,
            updatedAt: now,
          })
          .where(and(eq(breakdowns.id, event.id), eq(breakdowns.version, event.version)));
        if (!affected(changed)) throw versionConflict();
        breakdownId = event.id;
        solved.push(event.id);
        await writeAudit(tx, actor, 'breakdown.solved', 'breakdown', event.id, areaId, {
          sec: unit.displaySec,
          resolvedAt: resolvedAt.toISOString(),
          newStatus: status,
        });
      }
      if (status === 'breakdown' && !event) {
        const b = entry.breakdown ?? {};
        const startedAt = b.startedAt
          ? parseTime(b.startedAt, `${unit.displaySec}: waktu mulai`)
          : measuredAt;
        if (startedAt > measuredAt)
          throw new AppError(
            400,
            `${unit.displaySec}: waktu mulai breakdown tidak boleh setelah waktu inspeksi.`,
            'INSPECTION_INVALID',
          );
        // Kronologi: event baru tidak boleh tumpang tindih dengan event lain aset yang sama.
        const [overlap] = await tx
          .select({ id: breakdowns.id })
          .from(breakdowns)
          .where(
            and(
              eq(breakdowns.equipmentId, unit.id),
              or(isNull(breakdowns.endedAt), gt(breakdowns.endedAt, startedAt)),
            ),
          )
          .limit(1);
        if (overlap)
          throw new AppError(
            409,
            `${unit.displaySec}: waktu breakdown bertabrakan dengan event lain. Muat ulang data.`,
            'BREAKDOWN_CHRONOLOGY',
          );
        const id = randomUUID();
        try {
          await tx.insert(breakdowns).values({
            id,
            equipmentId: unit.id,
            areaId,
            startedAt,
            reason: trimmed(b.reason)!,
            pic: trimmed(b.pic)!,
            action: trimmed(b.action),
            remarks: trimmed(entry.remarks),
            openedSessionId: sessionId,
            openedById: actor.id,
            openedByName: actor.name,
            activeKey: unit.id,
            version: 1,
            createdAt: now,
            updatedAt: now,
          });
        } catch (e) {
          if (isDuplicate(e, 'cas_breakdowns_active_uq'))
            throw new AppError(
              409,
              `${unit.displaySec} sudah memiliki breakdown aktif. Muat ulang data.`,
              'BREAKDOWN_ACTIVE',
            );
          throw e;
        }
        breakdownId = id;
        opened.push(id);
        await writeAudit(tx, actor, 'breakdown.opened', 'breakdown', id, areaId, {
          sec: unit.displaySec,
          startedAt: startedAt.toISOString(),
          reason: trimmed(b.reason),
          pic: trimmed(b.pic),
        });
      }
      rows.push(readingRow(sessionId, 1, unit, status, entry, measuredAt, breakdownId));
    }
    await hooks.afterEvents?.(tx);

    if (row)
      await tx
        .update(sessions)
        .set({
          status: 'submitted',
          draft: null,
          currentRevision: 1,
          version: row.version + 1,
          submittedAt: now,
          updatedAt: now,
        })
        .where(eq(sessions.id, row.id));
    else
      try {
        await tx.insert(sessions).values({
          id: sessionId,
          areaId,
          businessDate: date,
          status: 'submitted',
          ownerId: actor.id,
          ownerName: actor.name,
          currentRevision: 1,
          version: 1,
          createdAt: now,
          updatedAt: now,
          submittedAt: now,
        });
      } catch (e) {
        if (isDuplicate(e, 'cas_sessions_area_date_uq')) throw versionConflict();
        throw e;
      }
    await tx.insert(revisions).values({
      id: randomUUID(),
      sessionId,
      revision: 1,
      measuredAt,
      submittedAt: now,
      submittedById: actor.id,
      submittedByName: actor.name,
      ...lineColumns(area, values),
    });
    await tx.insert(readings).values(rows);
    const minimum = (await pvMinimums(tx, [areaId], measuredAt)).get(areaId) ?? null;
    await writeAudit(tx, actor, 'inspection.submitted', 'session', sessionId, areaId, {
      date,
      revision: 1,
      pressureBar: pressure,
      low: minimum !== null && classifyPressure(pressure, minimum) === 'low',
      opened: opened.length,
      solved: solved.length,
      carried,
    });
    return {
      status: 201,
      targetId: sessionId,
      body: {
        session: { id: sessionId, status: 'submitted', version: (row?.version ?? 0) + 1 },
        opened,
        solved,
        carried,
      },
    };
  });
}
const affected = (result: unknown) => {
  const header = Array.isArray(result) ? result[0] : result;
  return Number((header as { affectedRows?: number })?.affectedRows ?? 0);
};
function lineColumns(area: CasAreaDefinition, values: CasValues) {
  if (!area.line) return { rawMill: null, coolingTower: null, flow: null };
  return {
    rawMill: values.line?.rawMill ?? null,
    coolingTower: values.line?.coolingTower ?? null,
    flow: casDecimal(values.line?.flow),
  };
}

// ---------- Koreksi ----------

const correctionSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    reason: z.string().trim().min(5, 'Alasan koreksi minimal 5 karakter.').max(500),
    values: casValuesSchema,
  })
  .strict();

/**
 * Koreksi historis oleh Admin (CAS-DI-005): revisi baru yang immutable, revisi lama tetap tersimpan.
 * Koreksi tidak boleh membuka, menutup atau memindahkan breakdown; waktu inspeksi tetap.
 */
export async function correctInspection(
  actor: Identity,
  sessionId: string,
  input: unknown,
  key: string | null,
) {
  requireCas(actor, 'correct');
  if (!isUuid(sessionId)) throw new AppError(404, 'Sesi tidak ditemukan.');
  const body = parse(correctionSchema, input);
  const [target] = await db()
    .select({ areaId: sessions.areaId })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (!target || !canCasArea(actor, target.areaId)) throw new AppError(404, 'Sesi tidak ditemukan.');
  return idempotent(actor, key, 'inspection.correct', { sessionId, ...body }, async (tx) => {
    await lockCasAreas(tx, [target.areaId]);
    const now = new Date();
    const [row] = await tx.select().from(sessions).where(eq(sessions.id, sessionId)).for('update');
    if (!row || !canCasArea(actor, row.areaId)) throw new AppError(404, 'Sesi tidak ditemukan.');
    if (row.status !== 'submitted' || !row.currentRevision)
      throw new AppError(409, 'Hanya inspeksi terkirim yang dapat dikoreksi.');
    if (row.version !== body.expectedVersion) throw versionConflict();
    const area = casArea(row.areaId)!;
    const before = await revisionValues(tx, row.id, row.currentRevision);
    const units = await recordedRoster(tx, before.readings);
    const original = new Map(before.readings.map((r) => [r.equipmentId, r]));
    for (const id of Object.keys(body.values.entries))
      if (!original.has(id))
        throw new AppError(400, 'Isian berisi aset di luar revisi yang dikoreksi.', 'INSPECTION_INVALID');
    // Aset yang tercatat Breakdown diperlakukan sebagai carry: tetap Breakdown dengan event yang sama.
    const roster: CasRosterItem[] = units.map((u) => {
      const r = original.get(u.id)!;
      return {
        id: u.id,
        sec: u.displaySec,
        kind: u.kind as CasEquipmentKind,
        activeBreakdown:
          r.status === 'breakdown' && r.breakdownId ? { id: r.breakdownId, startedAt: '' } : null,
      };
    });
    // Detail event (alasan, resolusi) tidak dikoreksi lewat sini; nilainya dari form diabaikan.
    const values: CasValues = {
      ...body.values,
      measuredAt: null,
      entries: Object.fromEntries(
        Object.entries(body.values.entries).map(([id, { breakdown, resolution, resolve, ...rest }]) => [
          id,
          rest,
        ]),
      ),
    };
    for (const item of roster) {
      const entry = values.entries[item.id] ?? {};
      if (!item.activeBreakdown && entry.status === 'breakdown')
        throw new AppError(
          400,
          `${item.sec}: koreksi tidak dapat membuka breakdown baru.`,
          'INSPECTION_INVALID',
        );
    }
    if (!roster.some((item) => item.kind === 'vessel') && trimmed(values.pressureBar))
      throw new AppError(400, 'Revisi ini tidak memiliki bacaan pressure vessel.', 'INSPECTION_INVALID');
    const check = validateInspection(area, roster, values, row.importBatchId ? before.values : null);
    if (check.issues.length) throw new AppError(400, check.issues[0].message, 'INSPECTION_INVALID');
    const revision = row.currentRevision + 1;
    const measuredAt = before.revision!.measuredAt;
    const pressure = casDecimal(values.pressureBar);
    const rows = units.map((u, i) => {
      const r = original.get(u.id)!;
      if (u.kind === 'vessel') return readingRow(row.id, revision, u, null, {}, r.measuredAt, null, pressure);
      const entry = values.entries[u.id] ?? {};
      return readingRow(
        row.id,
        revision,
        u,
        effectiveStatus(roster[i], entry),
        entry,
        r.measuredAt,
        r.breakdownId,
      );
    });
    await tx.insert(revisions).values({
      id: randomUUID(),
      sessionId: row.id,
      revision,
      measuredAt,
      submittedAt: now,
      submittedById: actor.id,
      submittedByName: actor.name,
      reason: body.reason,
      ...lineColumns(area, values),
    });
    if (rows.length) await tx.insert(readings).values(rows);
    await tx
      .update(sessions)
      .set({ currentRevision: revision, version: row.version + 1, updatedAt: now })
      .where(eq(sessions.id, row.id));
    await writeAudit(tx, actor, 'inspection.corrected', 'session', row.id, row.areaId, {
      date: row.businessDate,
      revision,
      reason: body.reason,
      before: before.values,
      after: { ...values, measuredAt: measuredAt.toISOString() },
    });
    return {
      status: 201,
      targetId: row.id,
      body: { session: { id: row.id, status: 'submitted', version: row.version + 1, revision } },
    };
  });
}

/** Riwayat revisi satu sesi (Admin melihat koreksi; revisi lama tidak pernah dihapus). */
export async function sessionRevisions(actor: Identity, sessionId: string) {
  requireCas(actor);
  if (!isUuid(sessionId)) throw new AppError(404, 'Sesi tidak ditemukan.');
  const [row] = await db().select().from(sessions).where(eq(sessions.id, sessionId));
  if (!row || !canCasArea(actor, row.areaId)) throw new AppError(404, 'Sesi tidak ditemukan.');
  const list = await db()
    .select()
    .from(revisions)
    .where(eq(revisions.sessionId, sessionId))
    .orderBy(asc(revisions.revision));
  return {
    items: list.map((r) => ({
      revision: r.revision,
      submittedAt: r.submittedAt.toISOString(),
      submittedByName: r.submittedByName,
      measuredAt: r.measuredAt.toISOString(),
      reason: r.reason,
      current: r.revision === row.currentRevision,
    })),
  };
}
