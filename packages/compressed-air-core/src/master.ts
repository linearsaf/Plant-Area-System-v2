// Master aset CX/CP, AY dan PV (PRD §4, CAS-EM-001..003). Aset tidak dihapus, hanya di-retire.
import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, isNull, max } from 'drizzle-orm';
import { z } from 'zod';
import {
  AppError,
  casArea,
  casAreaScope,
  casEquipmentKinds,
  isCasAreaId,
  normalizeSec,
  wibDate,
  type Identity,
} from '@plant/contracts';
import { breakdowns, equipment } from './schema';
import {
  db,
  isDuplicate,
  isUuid,
  parse,
  requireArea,
  requireCas,
  versionConflict,
  writeAudit,
  type Tx,
} from './support';

type Unit = typeof equipment.$inferSelect;
export const equipmentView = (u: Unit) => ({
  id: u.id,
  areaId: u.areaId,
  areaLabel: casArea(u.areaId)?.label ?? u.areaId,
  sec: u.displaySec,
  kind: u.kind,
  name: u.name,
  manufacturer: u.manufacturer,
  model: u.model,
  serial: u.serial,
  installedOn: u.installedOn,
  commissionedOn: u.commissionedOn,
  specs: u.specs,
  hostAssetId: u.hostAssetId,
  effectiveFrom: u.effectiveFrom,
  retiredOn: u.retiredOn,
  version: u.version,
});

/** Daftar aset dalam scope, termasuk yang sudah retired (riwayat tetap terlihat). */
export async function listEquipment(actor: Identity, params: URLSearchParams) {
  requireCas(actor);
  const scope = casAreaScope(actor);
  const area = params.get('area');
  if (area && (!isCasAreaId(area) || !scope.includes(area))) throw new AppError(404, 'Area tidak ditemukan.');
  const rows = await db()
    .select()
    .from(equipment)
    .where(inArray(equipment.areaId, area ? [area] : scope))
    .orderBy(asc(equipment.sortOrder));
  return { items: rows.map(equipmentView) };
}

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => v || null);
const optionalDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Tanggal harus YYYY-MM-DD.')
  .nullable()
  .optional()
  .transform((v) => v || null);
const metadata = {
  name: optionalText(120),
  manufacturer: optionalText(120),
  model: optionalText(120),
  serial: optionalText(120),
  installedOn: optionalDate,
  commissionedOn: optionalDate,
  specs: optionalText(2000),
  hostAssetId: optionalText(64),
};
const updateSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Tanggal berlaku harus YYYY-MM-DD.'),
    ...metadata,
  })
  .strict();
const createSchema = z
  .object({
    areaId: z.string(),
    sec: z
      .string()
      .trim()
      .regex(
        /^[A-Za-z0-9]{2,6}-(CX|CP|AY|PV)\d{1,3}$/i,
        'Format SEC harus seperti D31-CX1, D38-CP3 atau D31-PV10.',
      ),
    effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Tanggal berlaku harus YYYY-MM-DD.'),
    ...metadata,
  })
  .strict();
const retireSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    retiredOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Tanggal retire harus YYYY-MM-DD.'),
  })
  .strict();

const kindOf = (sec: string) => {
  const type = /-(CX|CP|AY|PV)\d/i.exec(sec)![1].toUpperCase();
  return type === 'AY' ? 'dryer' : type === 'PV' ? 'vessel' : 'compressor';
};

async function lockUnit(actor: Identity, tx: Tx, id: string, version: number) {
  if (!isUuid(id)) throw new AppError(404, 'Aset tidak ditemukan.');
  const [row] = await tx.select().from(equipment).where(eq(equipment.id, id)).for('update');
  if (!row) throw new AppError(404, 'Aset tidak ditemukan.');
  requireArea(actor, row.areaId, 'Aset');
  if (row.version !== version) throw versionConflict();
  return row;
}

/** Mengubah metadata aset; audit menyimpan nilai sebelum dan sesudah (CAS-PM-002). */
export async function updateEquipment(actor: Identity, id: string, input: unknown) {
  requireCas(actor, 'manage');
  const body = parse(updateSchema, input);
  return db().transaction(async (tx) => {
    const row = await lockUnit(actor, tx, id, body.expectedVersion);
    const { expectedVersion: _, ...patch } = body;
    if (row.retiredOn && patch.effectiveFrom >= row.retiredOn)
      throw new AppError(400, 'Tanggal berlaku harus sebelum tanggal retire.');
    const now = new Date();
    await tx
      .update(equipment)
      .set({ ...patch, version: row.version + 1, updatedAt: now })
      .where(eq(equipment.id, row.id));
    const after = { ...row, ...patch, version: row.version + 1, updatedAt: now };
    await writeAudit(tx, actor, 'equipment.updated', 'equipment', row.id, row.areaId, {
      before: equipmentView(row),
      after: equipmentView(after),
    });
    return { equipment: equipmentView(after) };
  });
}

/** Menambah aset baru ke area; SEC unik ternormalisasi, ejaan asli dipertahankan. */
export async function createEquipment(actor: Identity, input: unknown) {
  requireCas(actor, 'manage');
  const body = parse(createSchema, input);
  if (!isCasAreaId(body.areaId)) throw new AppError(404, 'Area tidak ditemukan.');
  requireArea(actor, body.areaId);
  const kind = kindOf(body.sec);
  if (!(casEquipmentKinds as readonly string[]).includes(kind))
    throw new AppError(400, 'Jenis aset tidak dikenal.');
  if (kind === 'dryer' && !casArea(body.areaId)!.dryers.length)
    throw new AppError(400, 'Area ini tidak memiliki air dryer.');
  return db().transaction(async (tx) => {
    if (kind === 'vessel') {
      const [vessel] = await tx
        .select({ id: equipment.id })
        .from(equipment)
        .where(
          and(eq(equipment.areaId, body.areaId), eq(equipment.kind, 'vessel'), isNull(equipment.retiredOn)),
        );
      if (vessel)
        throw new AppError(409, 'Area ini sudah memiliki pressure vessel aktif. Retire PV lama lebih dulu.');
    }
    const [{ top }] = await tx
      .select({ top: max(equipment.sortOrder) })
      .from(equipment)
      .where(eq(equipment.areaId, body.areaId));
    const now = new Date();
    const { areaId, sec, ...rest } = body;
    const row = {
      id: randomUUID(),
      areaId,
      sec: normalizeSec(sec),
      displaySec: sec.trim(),
      kind,
      ...rest,
      retiredOn: null,
      sortOrder: (top ?? 0) + 1,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    try {
      await tx.insert(equipment).values(row);
    } catch (e) {
      if (isDuplicate(e, 'cas_equipment_sec_uq')) throw new AppError(409, `SEC ${sec} sudah terdaftar.`);
      throw e;
    }
    await writeAudit(tx, actor, 'equipment.created', 'equipment', row.id, areaId, {
      after: equipmentView(row),
    });
    return { equipment: equipmentView(row) };
  });
}

/** Retire aset mulai tanggal tertentu; ditolak bila masih ada breakdown aktif (CAS-EM-003). */
export async function retireEquipment(actor: Identity, id: string, input: unknown) {
  requireCas(actor, 'manage');
  const body = parse(retireSchema, input);
  return db().transaction(async (tx) => {
    const row = await lockUnit(actor, tx, id, body.expectedVersion);
    if (row.retiredOn) throw new AppError(409, 'Aset sudah retired.');
    if (body.retiredOn <= row.effectiveFrom)
      throw new AppError(400, 'Tanggal retire harus setelah tanggal berlaku.');
    if (body.retiredOn > wibDate(Date.now() + 366 * 86_400_000))
      throw new AppError(400, 'Tanggal retire terlalu jauh di masa depan.');
    const [open] = await tx
      .select({ id: breakdowns.id })
      .from(breakdowns)
      .where(and(eq(breakdowns.equipmentId, row.id), isNull(breakdowns.endedAt)));
    if (open) throw new AppError(409, 'Selesaikan breakdown aktif aset ini sebelum retire.');
    const now = new Date();
    await tx
      .update(equipment)
      .set({ retiredOn: body.retiredOn, version: row.version + 1, updatedAt: now })
      .where(eq(equipment.id, row.id));
    const after = { ...row, retiredOn: body.retiredOn, version: row.version + 1 };
    await writeAudit(tx, actor, 'equipment.retired', 'equipment', row.id, row.areaId, {
      before: equipmentView(row),
      after: equipmentView(after),
    });
    return { equipment: equipmentView(after) };
  });
}
