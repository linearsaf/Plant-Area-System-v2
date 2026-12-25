import { randomUUID } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import {
  AppError,
  bagBrands,
  browseWorkbenchTable,
  deleteWorkbenchRows,
  isYoloAdmin,
  listWorkbenchTables,
  updateWorkbenchRow,
  validateInstallationDate,
  type BagBrand,
  type Identity,
  type YoloImpactPreview,
  type YoloTableSpec,
  type YoloUtilityMeta,
  type YoloUtilityResult,
} from '@plant/contracts';
import { postgresWorkbenchExecutor } from '@plant/pg-legacy/postgres';
import { getBagDb } from './database';
import { bagAudit, batchCancellations, batches, installations } from './postgres-schema';

export function requireBagYolo(actor: Identity) {
  if (!actor.yoloAdmin || !isYoloAdmin(actor, process.env.YOLO_ADMIN_EMAILS)) {
    throw new AppError(403, 'Akses YOLO-MODE hanya untuk developer yang terdaftar di YOLO_ADMIN_EMAILS.');
  }
}

function normalizeBatchIds(raw: unknown, max = 50): string[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > max) {
    throw new AppError(400, `Pilih 1 sampai ${max} batch.`);
  }
  return Array.from(
    new Set(
      raw.map((id) => {
        if (typeof id !== 'string' || !id.trim() || id.length > 36) {
          throw new AppError(400, 'ID batch tidak valid.');
        }
        return id.trim();
      }),
    ),
  );
}

export async function yoloPreviewDeleteBatches(actor: Identity, rawIds: unknown): Promise<YoloImpactPreview> {
  requireBagYolo(actor);
  const ids = normalizeBatchIds(rawIds);
  const db = getBagDb();
  const batchRows = await db.select().from(batches).where(inArray(batches.id, ids));
  if (batchRows.length !== ids.length) throw new AppError(404, 'Sebagian batch tidak ditemukan.');

  const [instCount] = await db
    .select({ cnt: sql<number>`COUNT(*)` })
    .from(installations)
    .where(inArray(installations.batchId, ids));
  const [cancelCount] = await db
    .select({ cnt: sql<number>`COUNT(*)` })
    .from(batchCancellations)
    .where(inArray(batchCancellations.batchId, ids));

  const equipmentSet = Array.from(new Set(batchRows.map((b) => b.equipmentCode)));
  const totalInst = Number(instCount?.cnt ?? 0);
  const totalCancel = Number(cancelCount?.cnt ?? 0);

  return {
    targetCount: batchRows.length,
    summary: `Menghapus permanen ${batchRows.length} batch penggantian bag dan mengembalikan peta bag ke pemasangan sebelumnya.`,
    impacts: [
      `${batchRows.length} batch pada equipment ${equipmentSet.join(', ')}`,
      `${totalInst} baris koordinat pemasangan (installations)`,
      ...(totalCancel ? [`${totalCancel} catatan pembatalan (batch_cancellations)`] : []),
    ],
    heavyCascade: batchRows.length >= 2 || totalInst > 0,
  };
}

export async function yoloDeleteBatches(actor: Identity, rawIds: unknown, cancelledOnly = false) {
  requireBagYolo(actor);
  const ids = normalizeBatchIds(rawIds);
  return getBagDb().transaction(async (tx) => {
    let batchRows = await tx
      .select()
      .from(batches)
      .where(inArray(batches.id, ids))
      .orderBy(batches.id)
      .for('update');
    if (cancelledOnly) {
      const cancelled = await tx
        .select({ id: batchCancellations.batchId })
        .from(batchCancellations)
        .where(inArray(batchCancellations.batchId, ids))
        .for('update');
      const cancelledIds = new Set(cancelled.map((c) => c.id));
      batchRows = batchRows.filter((row) => cancelledIds.has(row.id));
      if (!batchRows.length) return { deletedCount: 0, deletedInstallations: 0 };
    } else if (batchRows.length !== ids.length) throw new AppError(404, 'Sebagian batch tidak ditemukan.');
    const lockedIds = batchRows.map((row) => row.id);

    const instRows = await tx
      .select({ id: installations.id, batchId: installations.batchId })
      .from(installations)
      .where(inArray(installations.batchId, lockedIds))
      .for('update');

    await tx.delete(batchCancellations).where(inArray(batchCancellations.batchId, lockedIds));
    await tx.delete(installations).where(inArray(installations.batchId, lockedIds));
    await tx.delete(batches).where(inArray(batches.id, lockedIds));

    const now = new Date();
    for (const b of batchRows) {
      await tx.insert(bagAudit).values({
        id: randomUUID(),
        batchId: null,
        equipmentCode: b.equipmentCode,
        actorId: actor.id,
        actorName: actor.name,
        action: 'yolo.batch.deleted',
        details: JSON.stringify({
          deletedBatchId: b.id,
          count: b.positionCount,
          wo: b.wo,
          brand: b.brand,
          reason: b.reason,
          installedAt: b.installedAt.toISOString(),
          snapshot: b,
        }),
        createdAt: now,
      });
    }
    return { deletedCount: batchRows.length, deletedInstallations: instRows.length };
  });
}

function parseUpdateBatchInput(body: unknown): {
  installedAt?: string;
  wo?: string;
  brand?: BagBrand | null;
  reason?: string;
} {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'Isian batch tidak valid.');
  }
  const raw = body as Record<string, unknown>;
  const allowedKeys = new Set(['installedAt', 'wo', 'brand', 'reason']);
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) throw new AppError(400, `Field tidak dikenal: ${key}`);
  }
  const out: { installedAt?: string; wo?: string; brand?: BagBrand | null; reason?: string } = {};
  if ('installedAt' in raw) {
    if (typeof raw.installedAt !== 'string' || !validateInstallationDate(raw.installedAt)) {
      throw new AppError(400, 'Tanggal pemasangan harus sejak 2000 dan tidak melebihi waktu sekarang.');
    }
    out.installedAt = raw.installedAt;
  }
  if ('wo' in raw) {
    if (typeof raw.wo !== 'string' || raw.wo.trim().length > 100) {
      throw new AppError(400, 'WO maksimal 100 karakter.');
    }
    out.wo = raw.wo.trim();
  }
  if ('brand' in raw) {
    if (
      raw.brand !== null &&
      (typeof raw.brand !== 'string' || !(bagBrands as readonly string[]).includes(raw.brand))
    ) {
      throw new AppError(400, 'Brand tidak valid.');
    }
    out.brand = raw.brand as BagBrand | null;
  }
  if ('reason' in raw) {
    if (typeof raw.reason !== 'string' || raw.reason.trim().length < 1 || raw.reason.trim().length > 500) {
      throw new AppError(400, 'Alasan harus 1–500 karakter.');
    }
    out.reason = raw.reason.trim();
  }
  return out;
}

export async function yoloUpdateBatch(actor: Identity, id: string, body: unknown) {
  requireBagYolo(actor);
  if (!id || id.length > 36) throw new AppError(400, 'ID batch tidak valid.');
  const data = parseUpdateBatchInput(body);
  if (Object.keys(data).length === 0) throw new AppError(400, 'Tidak ada field yang diubah.');

  return getBagDb().transaction(async (tx) => {
    const [b] = await tx.select().from(batches).where(eq(batches.id, id)).for('update');
    if (!b) throw new AppError(404, 'Batch tidak ditemukan.');

    const nextInstalledAt = data.installedAt ? new Date(data.installedAt) : b.installedAt;
    const patch: Partial<typeof batches.$inferInsert> = {
      installedAt: nextInstalledAt,
      wo: data.wo !== undefined ? data.wo : b.wo,
      brand: data.brand !== undefined ? data.brand : b.brand,
      reason: data.reason !== undefined ? data.reason : b.reason,
    };

    await tx.update(batches).set(patch).where(eq(batches.id, id));
    if (data.installedAt) {
      await tx
        .update(installations)
        .set({ installedAt: nextInstalledAt })
        .where(eq(installations.batchId, id));
    }

    await tx.insert(bagAudit).values({
      id: randomUUID(),
      batchId: b.id,
      equipmentCode: b.equipmentCode,
      actorId: actor.id,
      actorName: actor.name,
      action: 'yolo.batch.updated',
      details: JSON.stringify({
        count: b.positionCount,
        wo: patch.wo,
        brand: patch.brand,
        reason: patch.reason,
        before: {
          installedAt: b.installedAt.toISOString(),
          wo: b.wo,
          brand: b.brand,
          reason: b.reason,
        },
        after: {
          installedAt: nextInstalledAt.toISOString(),
          wo: patch.wo,
          brand: patch.brand,
          reason: patch.reason,
        },
      }),
      createdAt: new Date(),
    });
    return { ok: true, id };
  });
}

export async function yoloUncancelBatch(actor: Identity, id: string) {
  requireBagYolo(actor);
  if (!id || id.length > 36) throw new AppError(400, 'ID batch tidak valid.');
  return getBagDb().transaction(async (tx) => {
    const [b] = await tx.select().from(batches).where(eq(batches.id, id)).for('update');
    if (!b) throw new AppError(404, 'Batch tidak ditemukan.');
    const [cancel] = await tx
      .select()
      .from(batchCancellations)
      .where(eq(batchCancellations.batchId, id))
      .for('update');
    if (!cancel) throw new AppError(404, 'Batch ini tidak dalam status dibatalkan.');

    await tx.delete(batchCancellations).where(eq(batchCancellations.batchId, id));
    await tx.insert(bagAudit).values({
      id: randomUUID(),
      batchId: b.id,
      equipmentCode: b.equipmentCode,
      actorId: actor.id,
      actorName: actor.name,
      action: 'yolo.batch.uncancelled',
      details: JSON.stringify({
        count: b.positionCount,
        wo: b.wo,
        brand: b.brand,
        reason: `Pembatalan dicabut oleh YOLO (alasan lama: ${cancel.reason})`,
        previousCancellation: cancel,
      }),
      createdAt: new Date(),
    });
    return { ok: true, id };
  });
}

export const bagWorkbenchTables: readonly YoloTableSpec[] = [
  {
    name: 'replacement_batches',
    label: 'Batch Penggantian (replacement_batches)',
    primaryKey: ['id'],
    defaultSort: { column: 'created_at', dir: 'DESC' },
    searchColumns: ['id', 'equipment_code', 'wo', 'brand', 'reason', 'actor_name'],
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'equipment_code', type: 'string', nullable: false, readOnly: true },
      { name: 'actor_id', type: 'string', nullable: false, maxLength: 36 },
      { name: 'actor_name', type: 'string', nullable: false, maxLength: 100 },
      { name: 'installed_at', type: 'datetime', nullable: false },
      { name: 'reason', type: 'string', nullable: false, maxLength: 500 },
      { name: 'wo', type: 'string', nullable: false, maxLength: 100 },
      { name: 'brand', type: 'string', nullable: true, maxLength: 40 },
      { name: 'position_count', type: 'number', nullable: false },
      { name: 'created_at', type: 'datetime', nullable: false },
    ],
  },
  {
    name: 'installations',
    label: 'Koordinat Terpasang (installations)',
    primaryKey: ['id'],
    defaultSort: { column: 'id', dir: 'DESC' },
    searchColumns: ['batch_id', 'equipment_code', 'side'],
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'batch_id', type: 'string', nullable: false, readOnly: true },
      { name: 'equipment_code', type: 'string', nullable: false, readOnly: true },
      { name: 'side', type: 'string', nullable: false, readOnly: true },
      { name: 'compartment', type: 'number', nullable: false, readOnly: true },
      { name: 'col', type: 'number', nullable: false, readOnly: true },
      { name: 'row_no', type: 'number', nullable: false, readOnly: true },
      { name: 'installed_at', type: 'datetime', nullable: false },
    ],
  },
  {
    name: 'batch_cancellations',
    label: 'Pembatalan Batch (batch_cancellations)',
    primaryKey: ['batch_id'],
    defaultSort: { column: 'cancelled_at', dir: 'DESC' },
    searchColumns: ['batch_id', 'reason', 'actor_name'],
    columns: [
      { name: 'batch_id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'reason', type: 'string', nullable: false, maxLength: 500 },
      { name: 'actor_id', type: 'string', nullable: false, maxLength: 36 },
      { name: 'actor_name', type: 'string', nullable: false, maxLength: 100 },
      { name: 'cancelled_at', type: 'datetime', nullable: false },
    ],
  },
  {
    name: 'bag_audit',
    label: 'Audit Bag Filter (bag_audit)',
    primaryKey: ['id'],
    defaultSort: { column: 'created_at', dir: 'DESC' },
    searchColumns: ['id', 'batch_id', 'equipment_code', 'actor_name', 'action', 'details'],
    isAudit: true,
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'batch_id', type: 'string', nullable: true, maxLength: 36 },
      { name: 'equipment_code', type: 'string', nullable: false, maxLength: 16 },
      { name: 'actor_id', type: 'string', nullable: false, maxLength: 36 },
      { name: 'actor_name', type: 'string', nullable: false, maxLength: 100 },
      { name: 'action', type: 'string', nullable: false, maxLength: 64 },
      { name: 'details', type: 'text', nullable: false },
      { name: 'created_at', type: 'datetime', nullable: false },
    ],
  },
  {
    name: 'equipment',
    label: 'Master Equipment (equipment)',
    primaryKey: ['code'],
    defaultSort: { column: 'code', dir: 'ASC' },
    searchColumns: ['code'],
    readOnly: true,
    columns: [
      { name: 'code', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'per_side', type: 'number', nullable: false, readOnly: true },
    ],
  },
  {
    name: 'coordinates',
    label: 'Peta Koordinat (coordinates)',
    primaryKey: ['equipment_code', 'side', 'compartment', 'col', 'row_no'],
    defaultSort: { column: 'equipment_code', dir: 'ASC' },
    searchColumns: ['equipment_code', 'side'],
    readOnly: true,
    columns: [
      { name: 'equipment_code', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'side', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'compartment', type: 'number', nullable: false, primaryKey: true, readOnly: true },
      { name: 'col', type: 'number', nullable: false, primaryKey: true, readOnly: true },
      { name: 'row_no', type: 'number', nullable: false, primaryKey: true, readOnly: true },
    ],
  },
  {
    name: 'data_migrations',
    label: 'Migrasi Data (data_migrations)',
    primaryKey: ['id'],
    defaultSort: { column: 'completed_at', dir: 'DESC' },
    searchColumns: ['id'],
    readOnly: true,
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'completed_at', type: 'datetime', nullable: false, readOnly: true },
    ],
  },
];

export const bagYoloUtilities: readonly YoloUtilityMeta[] = [
  {
    id: 'delete-all-cancelled-batches',
    label: 'Hapus permanen seluruh batch yang sudah dibatalkan',
    description:
      'Membersihkan seluruh replacement_batches yang memiliki catatan di batch_cancellations beserta baris installations-nya.',
    destructive: true,
    requireTyped: true,
  },
];

export async function bagYoloListTables(actor: Identity) {
  requireBagYolo(actor);
  return listWorkbenchTables(bagWorkbenchTables, postgresWorkbenchExecutor(getBagDb()));
}

export async function bagYoloBrowseTable(
  actor: Identity,
  table: string,
  options: { q?: string; page?: number; pageSize?: number },
) {
  requireBagYolo(actor);
  return browseWorkbenchTable(bagWorkbenchTables, postgresWorkbenchExecutor(getBagDb()), table, options);
}

function workbenchKey(table: string, key: unknown) {
  if (table !== 'installations' || !key || typeof key !== 'object' || !('id' in key)) return key;
  if (typeof key.id !== 'number') return key;
  if (!Number.isSafeInteger(key.id) || key.id < 0)
    throw new AppError(400, 'Gunakan ID pemasangan dalam format teks.');
  return { ...key, id: String(key.id) };
}

export async function bagYoloUpdateTableRow(
  actor: Identity,
  table: string,
  input: { key: unknown; patch: unknown },
) {
  requireBagYolo(actor);
  return getBagDb().transaction(async (tx) => {
    const result = await updateWorkbenchRow(bagWorkbenchTables, postgresWorkbenchExecutor(tx), table, {
      key: workbenchKey(table, input.key),
      patch: input.patch,
    });
    await tx.insert(bagAudit).values({
      id: randomUUID(),
      batchId: null,
      equipmentCode: 'YOLO',
      actorId: actor.id,
      actorName: actor.name,
      action: 'yolo.table.updated',
      details: JSON.stringify({ table, key: input.key, patch: input.patch }),
      createdAt: new Date(),
    });
    return result;
  });
}

export async function bagYoloDeleteTableRows(actor: Identity, table: string, input: { keys: unknown }) {
  requireBagYolo(actor);
  return getBagDb().transaction(async (tx) => {
    const keys = Array.isArray(input.keys) ? input.keys.map((key) => workbenchKey(table, key)) : input.keys;
    const result = await deleteWorkbenchRows(bagWorkbenchTables, postgresWorkbenchExecutor(tx), table, {
      keys,
    });
    await tx.insert(bagAudit).values({
      id: randomUUID(),
      batchId: null,
      equipmentCode: 'YOLO',
      actorId: actor.id,
      actorName: actor.name,
      action: 'yolo.table.deleted',
      details: JSON.stringify({ table, deletedCount: result.deletedCount, keys: result.keys }),
      createdAt: new Date(),
    });
    return result;
  });
}

export async function bagYoloRunUtility(actor: Identity, utilityId: string): Promise<YoloUtilityResult> {
  requireBagYolo(actor);
  if (utilityId === 'delete-all-cancelled-batches') {
    const cancelled = await getBagDb()
      .select({ batchId: batchCancellations.batchId })
      .from(batchCancellations);
    if (!cancelled.length) {
      return { ok: true, summary: 'Tidak ada batch berstatus batal.' };
    }
    const ids = cancelled.map((c) => c.batchId);
    let totalDeleted = 0;
    let totalInst = 0;
    for (let i = 0; i < ids.length; i += 50) {
      const res = await yoloDeleteBatches(actor, ids.slice(i, i + 50), true);
      totalDeleted += res.deletedCount;
      totalInst += res.deletedInstallations;
    }
    return {
      ok: true,
      summary: `Menghapus permanen ${totalDeleted} batch batal dan ${totalInst} baris instalasi.`,
    };
  }
  throw new AppError(404, 'Utilitas tidak dikenal.');
}
