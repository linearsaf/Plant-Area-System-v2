// Master aset CX/CP, AY dan PV (PRD §4, CAS-EM-001..003). Aset tidak dihapus, hanya di-retire.
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gt, gte, inArray, isNull, lt, max, ne, or, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  AppError,
  casArea,
  casAreaScope,
  casDecimal,
  casEquipmentKinds,
  casMeterEventSchema,
  casRelationshipCreateSchema,
  casRelationshipEndSchema,
  casThresholdCreateSchema,
  casThresholdParameters,
  isCasAreaId,
  normalizeSec,
  wibDate,
  wibDayRange,
  type CasThresholdParameter,
  type Identity,
} from '@plant/contracts';
import { appliesOn } from './observations';
import { breakdowns, equipment, meterEvents, readings, relationships, sessions, thresholds } from './schema';
import {
  dateParam,
  db,
  isDuplicate,
  isUuid,
  lockCasAreas,
  pastTime,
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

async function requireVesselWindow(tx: Tx, areaId: string, from: string, until: string | null, id?: string) {
  const [overlap] = await tx
    .select({ id: equipment.id })
    .from(equipment)
    .where(
      and(
        eq(equipment.areaId, areaId),
        eq(equipment.kind, 'vessel'),
        or(isNull(equipment.retiredOn), gt(equipment.retiredOn, from)),
        until ? lt(equipment.effectiveFrom, until) : undefined,
        id ? ne(equipment.id, id) : undefined,
      ),
    )
    .limit(1);
  if (overlap)
    throw new AppError(
      409,
      'Tanggal berlaku pressure vessel bertumpang tindih dengan aset lain di area ini.',
      'VESSEL_OVERLAP',
    );
}

async function protectReadingDates(tx: Tx, equipmentId: string, outside: SQL) {
  const [reading] = await tx
    .select({ id: readings.id })
    .from(readings)
    .innerJoin(sessions, eq(sessions.id, readings.sessionId))
    .where(and(eq(readings.equipmentId, equipmentId), eq(sessions.status, 'submitted'), outside))
    .limit(1);
  if (reading)
    throw new AppError(
      409,
      'Perubahan tanggal akan mengeluarkan bacaan inspeksi yang sudah terkirim dari riwayat aset.',
      'EQUIPMENT_READING_DATES',
    );
}

/** Mengubah metadata aset; audit menyimpan nilai sebelum dan sesudah (CAS-PM-002). */
export async function updateEquipment(actor: Identity, id: string, input: unknown) {
  requireCas(actor, 'manage');
  const body = parse(updateSchema, input);
  dateParam(body.effectiveFrom, 'Tanggal berlaku');
  const { areaId } = await unitInScope(actor, id);
  return db().transaction(async (tx) => {
    await lockCasAreas(tx, [areaId]);
    const row = await lockUnit(actor, tx, id, body.expectedVersion);
    const { expectedVersion: _, ...patch } = body;
    if (row.retiredOn && patch.effectiveFrom >= row.retiredOn)
      throw new AppError(400, 'Tanggal berlaku harus sebelum tanggal retire.');
    if (patch.effectiveFrom > row.effectiveFrom)
      await protectReadingDates(tx, id, lt(sessions.businessDate, patch.effectiveFrom));
    if (row.kind === 'vessel' && patch.effectiveFrom !== row.effectiveFrom)
      await requireVesselWindow(tx, areaId, patch.effectiveFrom, row.retiredOn, id);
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
  dateParam(body.effectiveFrom, 'Tanggal berlaku');
  return db().transaction(async (tx) => {
    await lockCasAreas(tx, [body.areaId]);
    if (kind === 'vessel') await requireVesselWindow(tx, body.areaId, body.effectiveFrom, null);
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
  dateParam(body.retiredOn, 'Tanggal retire');
  const { areaId } = await unitInScope(actor, id);
  return db().transaction(async (tx) => {
    await lockCasAreas(tx, [areaId]);
    const row = await lockUnit(actor, tx, id, body.expectedVersion);
    if (row.retiredOn) throw new AppError(409, 'Aset sudah retired.');
    if (body.retiredOn <= row.effectiveFrom)
      throw new AppError(400, 'Tanggal retire harus setelah tanggal berlaku.');
    if (body.retiredOn > wibDate(Date.now() + 366 * 86_400_000))
      throw new AppError(400, 'Tanggal retire terlalu jauh di masa depan.');
    await protectReadingDates(tx, id, gte(sessions.businessDate, body.retiredOn));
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

// ---------- Threshold (asumsi A-03/A-10): append-only, versi baru dengan tanggal berlaku ----------

type Threshold = typeof thresholds.$inferSelect;
const thresholdView = (t: Threshold, label: string, areaId: string, current: boolean) => ({
  id: t.id,
  scopeType: t.scopeType as 'area' | 'equipment',
  scopeId: t.scopeId,
  scopeLabel: label,
  areaId,
  parameter: t.parameter as CasThresholdParameter,
  value: String(Number(t.value)),
  unit: t.unit,
  effectiveFrom: wibDate(t.effectiveFrom),
  approvedBy: t.approvedBy,
  current,
  scheduled: t.effectiveFrom.getTime() > Date.now(),
});

/** Semua versi threshold dalam scope, terbaru dulu; `current` = versi yang berlaku sekarang. */
export async function listThresholds(actor: Identity, params: URLSearchParams) {
  requireCas(actor);
  const area = params.get('area');
  if (area) requireArea(actor, area);
  const areas = area ? [area] : casAreaScope(actor);
  const units = await db().select().from(equipment).where(inArray(equipment.areaId, areas));
  const rows = await db()
    .select()
    .from(thresholds)
    .where(
      or(
        and(eq(thresholds.scopeType, 'area'), inArray(thresholds.scopeId, areas)),
        units.length
          ? and(
              eq(thresholds.scopeType, 'equipment'),
              inArray(
                thresholds.scopeId,
                units.map((u) => u.id),
              ),
            )
          : undefined,
      ),
    )
    .orderBy(
      asc(thresholds.scopeType),
      asc(thresholds.scopeId),
      asc(thresholds.parameter),
      desc(thresholds.effectiveFrom),
    );
  const now = new Date();
  const seen = new Set<string>();
  return {
    items: rows.map((t) => {
      const key = `${t.scopeType}:${t.scopeId}:${t.parameter}`;
      const current = t.effectiveFrom <= now && !seen.has(key);
      if (t.effectiveFrom <= now) seen.add(key);
      const unit = t.scopeType === 'equipment' ? units.find((u) => u.id === t.scopeId) : undefined;
      return unit
        ? thresholdView(t, unit.displaySec, unit.areaId, current)
        : thresholdView(t, casArea(t.scopeId)?.label ?? t.scopeId, t.scopeId, current);
    }),
  };
}

/** Versi threshold baru; versi lama tetap tersimpan dan tanggal berlaku harus setelah versi terakhir. */
export async function createThreshold(actor: Identity, input: unknown) {
  requireCas(actor, 'manage');
  const body = parse(casThresholdCreateSchema, input);
  const p = casThresholdParameters[body.parameter];
  let label: string, areaId: string;
  if (body.scopeType === 'area') {
    requireArea(actor, body.scopeId);
    const def = casArea(body.scopeId);
    if (!def) throw new AppError(404, 'Area tidak ditemukan.');
    if (p.kind === 'dryer' && !def.dryers.length)
      throw new AppError(400, 'Area ini tidak memiliki air dryer.');
    label = def.label;
    areaId = def.id;
  } else {
    const [unit] = isUuid(body.scopeId)
      ? await db().select().from(equipment).where(eq(equipment.id, body.scopeId))
      : [];
    if (!unit) throw new AppError(404, 'Aset tidak ditemukan.');
    requireArea(actor, unit.areaId, 'Aset');
    if (unit.kind !== p.kind) throw new AppError(400, 'Parameter tidak berlaku untuk jenis aset ini.');
    label = unit.displaySec;
    areaId = unit.areaId;
  }
  const value = casDecimal(body.value);
  if (value === null) throw new AppError(400, 'Nilai threshold tidak valid.');
  const effectiveFrom = wibDayRange(body.effectiveFrom).start;
  return db().transaction(async (tx) => {
    const [latest] = await tx
      .select()
      .from(thresholds)
      .where(
        and(
          eq(thresholds.scopeType, body.scopeType),
          eq(thresholds.scopeId, body.scopeId),
          eq(thresholds.parameter, body.parameter),
        ),
      )
      .orderBy(desc(thresholds.effectiveFrom))
      .limit(1)
      .for('update');
    if (latest && latest.effectiveFrom >= effectiveFrom)
      throw new AppError(
        409,
        `Tanggal berlaku harus setelah versi terakhir (${wibDate(latest.effectiveFrom)}).`,
        'THRESHOLD_ORDER',
      );
    const row: Threshold = {
      id: randomUUID(),
      scopeType: body.scopeType,
      scopeId: body.scopeId,
      parameter: body.parameter,
      value,
      unit: p.unit,
      effectiveFrom,
      approvedBy: body.approvedBy,
      createdById: actor.id,
      createdAt: new Date(),
    };
    await tx.insert(thresholds).values(row);
    await writeAudit(tx, actor, 'threshold.created', 'threshold', row.id, areaId, {
      scope: label,
      parameter: row.parameter,
      before: latest
        ? { value: String(Number(latest.value)), effectiveFrom: wibDate(latest.effectiveFrom) }
        : null,
      after: { value, effectiveFrom: body.effectiveFrom, approvedBy: row.approvedBy },
    });
    return { threshold: thresholdView(row, label, areaId, row.effectiveFrom <= new Date()) };
  });
}

// ---------- Relasi CX ↔ AY (CAS-EM-002, asumsi A-09: tanpa pasangan bawaan) ----------

type Relationship = typeof relationships.$inferSelect;
const relationshipView = (r: Relationship) => ({
  id: r.id,
  compressorId: r.compressorId,
  dryerId: r.dryerId,
  effectiveFrom: r.effectiveFrom,
  endedOn: r.endedOn,
  createdByName: r.createdByName,
});

async function unitInScope(actor: Identity, id: string) {
  const [unit] = isUuid(id) ? await db().select().from(equipment).where(eq(equipment.id, id)) : [];
  if (!unit) throw new AppError(404, 'Aset tidak ditemukan.');
  requireArea(actor, unit.areaId, 'Aset');
  return unit;
}

/** Menghubungkan kompresor dengan air dryer di area yang sama; satu kompresor boleh punya beberapa dryer. */
export async function linkDryer(actor: Identity, compressorId: string, input: unknown) {
  requireCas(actor, 'manage');
  const body = parse(casRelationshipCreateSchema, input);
  const [compressor, dryer] = [
    await unitInScope(actor, compressorId),
    await unitInScope(actor, body.dryerId),
  ];
  if (compressor.kind !== 'compressor' || dryer.kind !== 'dryer')
    throw new AppError(400, 'Relasi hanya antara kompresor dan air dryer.');
  if (compressor.areaId !== dryer.areaId)
    throw new AppError(400, 'Air dryer harus berada di area yang sama.');
  if (!appliesOn(compressor, body.effectiveFrom) || !appliesOn(dryer, body.effectiveFrom))
    throw new AppError(400, 'Kedua aset harus berlaku pada tanggal mulai relasi.');
  return db().transaction(async (tx) => {
    const row: Relationship = {
      id: randomUUID(),
      compressorId: compressor.id,
      dryerId: dryer.id,
      effectiveFrom: body.effectiveFrom,
      endedOn: null,
      activeKey: `${compressor.id}:${dryer.id}`,
      createdById: actor.id,
      createdByName: actor.name,
      createdAt: new Date(),
    };
    try {
      await tx.insert(relationships).values(row);
    } catch (e) {
      if (isDuplicate(e, 'cas_relationships_active_uq'))
        throw new AppError(409, `${compressor.displaySec} sudah terhubung dengan ${dryer.displaySec}.`);
      throw e;
    }
    await writeAudit(tx, actor, 'relationship.created', 'relationship', row.id, compressor.areaId, {
      compressor: compressor.displaySec,
      dryer: dryer.displaySec,
      effectiveFrom: row.effectiveFrom,
    });
    return { relationship: relationshipView(row) };
  });
}

/** Mengakhiri relasi; riwayat tetap tersimpan. */
export async function endRelationship(actor: Identity, id: string, input: unknown) {
  requireCas(actor, 'manage');
  const body = parse(casRelationshipEndSchema, input);
  return db().transaction(async (tx) => {
    const [row] = isUuid(id)
      ? await tx.select().from(relationships).where(eq(relationships.id, id)).for('update')
      : [];
    if (!row) throw new AppError(404, 'Relasi tidak ditemukan.');
    const [compressor] = await tx.select().from(equipment).where(eq(equipment.id, row.compressorId));
    requireArea(actor, compressor.areaId, 'Relasi');
    if (row.endedOn) throw new AppError(409, 'Relasi sudah diakhiri.');
    if (body.endedOn <= row.effectiveFrom)
      throw new AppError(400, 'Tanggal akhir harus setelah tanggal mulai relasi.');
    await tx
      .update(relationships)
      .set({ endedOn: body.endedOn, activeKey: null })
      .where(eq(relationships.id, row.id));
    await writeAudit(tx, actor, 'relationship.ended', 'relationship', row.id, compressor.areaId, {
      compressor: compressor.displaySec,
      endedOn: body.endedOn,
    });
    return { relationship: relationshipView({ ...row, endedOn: body.endedOn, activeKey: null }) };
  });
}

// ---------- Meter event (CAS-CX-003) ----------

/** Bukti reset/penggantian/overhaul hour meter; meter sesudah menjadi baseline interval berikutnya. */
export async function createMeterEvent(actor: Identity, equipmentId: string, input: unknown) {
  requireCas(actor, 'manage');
  const body = parse(casMeterEventSchema, input);
  const unit = await unitInScope(actor, equipmentId);
  if (unit.kind !== 'compressor') throw new AppError(400, 'Meter event hanya untuk kompresor.');
  const occurredAt = pastTime(body.occurredAt, 'Waktu kejadian');
  const after = casDecimal(body.meterAfter);
  const before = body.meterBefore ? casDecimal(body.meterBefore) : null;
  if (after === null || Number(after) < 0) throw new AppError(400, 'Meter sesudah tidak valid.');
  if (body.meterBefore && (before === null || Number(before) < 0))
    throw new AppError(400, 'Meter sebelum tidak valid.');
  return db().transaction(async (tx) => {
    const row = {
      id: randomUUID(),
      equipmentId: unit.id,
      type: body.type,
      occurredAt,
      meterBefore: before,
      meterAfter: after,
      notes: body.notes,
      createdById: actor.id,
      createdByName: actor.name,
      createdAt: new Date(),
    };
    await tx.insert(meterEvents).values(row);
    await writeAudit(tx, actor, 'meter_event.created', 'meter_event', row.id, unit.areaId, {
      sec: unit.displaySec,
      type: row.type,
      occurredAt: occurredAt.toISOString(),
      meterBefore: before,
      meterAfter: after,
      notes: row.notes,
    });
    return {
      meterEvent: {
        id: row.id,
        type: row.type,
        occurredAt: occurredAt.toISOString(),
        meterBefore: before,
        meterAfter: after,
        notes: row.notes,
        createdByName: row.createdByName,
      },
    };
  });
}
export type ThresholdList = Awaited<ReturnType<typeof listThresholds>>;
