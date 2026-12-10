// Bacaan terverifikasi dan threshold yang berlaku: dasar Dashboard, trend, Watchlist dan export (PRD §9–§11).
// "Terverifikasi" = bacaan revisi terkini dari sesi terkirim; draft dan revisi lama tidak pernah dipakai.
import { and, desc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import {
  casHeadroom,
  casMetrics,
  casThresholdParameterIds,
  casThresholdParameters,
  wibDate,
  wibDayRange,
  type CasEquipmentKind,
  type CasMetric,
  type CasThresholdParameter,
} from '@plant/contracts';
import { equipment, readings, thresholds } from './schema';
import { db, type Db, type Tx } from './support';

type Q = Db | Tx;
export type Unit = typeof equipment.$inferSelect;

export type VerifiedReading = {
  id: string;
  equipmentId: string;
  kind: CasEquipmentKind;
  status: string | null;
  pressureBar: string | null;
  elementOutletC: string | null;
  outputC: string | null;
  runningHours: string | null;
  pdpC: string | null;
  inletC: string | null;
  outletC: string | null;
  condensate: string | null;
  remarks: string | null;
  breakdownId: string | null;
  measuredAt: Date;
  sessionId: string;
  revision: number;
  businessDate: string;
  areaId: string;
  submittedByName: string;
  rawMill: string | null;
  coolingTower: string | null;
  flow: string | null;
};

const columns = sql`r.id, r.equipment_id AS "equipmentId", r.kind, r.status, r.pressure_bar AS "pressureBar",
  r.element_outlet_c AS "elementOutletC", r.output_c AS "outputC", r.running_hours AS "runningHours", r.pdp_c AS "pdpC",
  r.inlet_c AS "inletC", r.outlet_c AS "outletC", r.condensate, r.remarks, r.breakdown_id AS "breakdownId",
  to_char(r.measured_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "measuredAt", s.id AS "sessionId", r.revision, to_char(s.business_date::timestamp, 'YYYY-MM-DD') AS "businessDate",
  s.area_id AS "areaId", v.submitted_by_name AS "submittedByName", v.raw_mill AS "rawMill", v.cooling_tower AS "coolingTower",
  v.flow`;
const joins = sql`FROM cas_readings r
  INNER JOIN cas_sessions s ON s.id = r.session_id AND r.revision = s.current_revision AND s.status = 'submitted'
  INNER JOIN cas_session_revisions v ON v.session_id = s.id AND v.revision = s.current_revision`;
const list = (values: string[]) =>
  sql.join(
    values.map((v) => sql`${v}`),
    sql`,`,
  );
// measured_at selalu jatuh pada tanggal bisnisnya (WIB). Batas measured_at ±1 hari membantu PostgreSQL memakai
// index (equipment_id, measured_at); filter business_date tetap yang menentukan hasil (uji beban PR3).
const DAY = 86_400_000;
const after = (date: string) => new Date(wibDayRange(date).start.getTime() - DAY);
const until = (date: string) => new Date(wibDayRange(date).end.getTime() + DAY);
/** Rentang awal pencarian bacaan terakhir; unit tanpa cukup bacaan di rentang ini dicari ulang tanpa batas. */
const LOOKBACK_DAYS = 31;
const decimal = (v: unknown) => (v === null || v === undefined ? null : String(Number(v)));
function shape(row: Record<string, unknown>): VerifiedReading {
  return {
    ...(row as unknown as VerifiedReading),
    revision: Number(row.revision),
    pressureBar: decimal(row.pressureBar),
    elementOutletC: decimal(row.elementOutletC),
    outputC: decimal(row.outputC),
    runningHours: decimal(row.runningHours),
    pdpC: decimal(row.pdpC),
    inletC: decimal(row.inletC),
    outletC: decimal(row.outletC),
    flow: decimal(row.flow),
    measuredAt: new Date(String(row.measuredAt)),
  };
}

const verifiedRange = (ids: string[], from: string, to: string) => sql`
  r.equipment_id IN (${list(ids)}) AND s.business_date BETWEEN ${from} AND ${to}
  AND r.measured_at >= ${after(from)} AND r.measured_at < ${until(to)}
`;

/** Bacaan terverifikasi unit-unit dengan tanggal bisnis `from`..`to` (inklusif), urut waktu ukur. */
export async function verifiedReadings(unitIds: string[], from: string, to: string, q: Q = db()) {
  if (!unitIds.length) return [];
  const { rows } = await q.execute(
    sql`SELECT ${columns} ${joins}
      WHERE ${verifiedRange(unitIds, from, to)}
      ORDER BY r.measured_at, r.id`,
  );
  return (rows as unknown as Record<string, unknown>[]).map(shape);
}

type TrendPoint = {
  equipmentId: string;
  businessDate: string;
  measuredAtMs: number;
  value: string;
};

/** Proyeksi ringkas dari revisi terverifikasi yang sama untuk deret hingga satu tahun. */
export async function verifiedTrendPoints(metric: CasMetric, unitIds: string[], from: string, to: string) {
  if (!unitIds.length) return [];
  const value = sql`r.${sql.identifier(readings[casMetrics[metric].field].name)}`;
  const { rows } = await db().execute<TrendPoint>(
    sql`SELECT r.equipment_id AS "equipmentId", s.business_date::text AS "businessDate",
      (EXTRACT(EPOCH FROM r.measured_at) * 1000)::float8 AS "measuredAtMs", ${value} AS value
      ${joins}
      WHERE ${verifiedRange(unitIds, from, to)} AND ${value} IS NOT NULL
      ORDER BY r.measured_at, r.id`,
  );
  return rows;
}

/**
 * `depth` bacaan terverifikasi terakhir per unit dengan tanggal bisnis ≤ `to` (atau < `before`).
 * Hasil per unit urut terbaru dulu; dipakai untuk status terakhir dan delta PV sebelumnya.
 */
export async function latestReadings(
  unitIds: string[],
  bound: { to?: string; before?: string; hasRunningHours?: boolean },
  depth = 1,
  q: Q = db(),
) {
  const result = new Map<string, VerifiedReading[]>();
  if (!unitIds.length) return result;
  const limit = bound.before
    ? sql`s.business_date < ${bound.before}`
    : sql`s.business_date <= ${bound.to ?? '9999-12-31'}`;
  const meterFilter = bound.hasRunningHours ? sql` AND r.running_hours IS NOT NULL` : sql``;
  // Tanggal bisnis terakhir yang boleh; window dibatasi LOOKBACK_DAYS lalu diulang tanpa batas bila kurang.
  const last = bound.before ? wibDate(wibDayRange(bound.before).start.getTime() - 1) : bound.to;
  const query = async (ids: string[], recent: boolean) => {
    const range = !last
      ? sql``
      : recent
        ? sql` AND r.measured_at >= ${new Date(after(last).getTime() - LOOKBACK_DAYS * DAY)} AND r.measured_at < ${until(last)}`
        : sql` AND r.measured_at < ${until(last)}`;
    const { rows } = await q.execute(
      sql`SELECT * FROM (SELECT ${columns},
          ROW_NUMBER() OVER (PARTITION BY r.equipment_id ORDER BY s.business_date DESC, r.measured_at DESC, r.id DESC) AS rn
          ${joins} WHERE r.equipment_id IN (${list(ids)}) AND ${limit}${meterFilter}${range}) x
        WHERE x.rn <= ${depth} ORDER BY x.rn`,
    );
    return rows as unknown as Record<string, unknown>[];
  };
  let rows = await query(unitIds, !!last);
  if (last) {
    const found = new Map<string, number>();
    for (const r of rows) found.set(String(r.equipmentId), (found.get(String(r.equipmentId)) ?? 0) + 1);
    const missing = unitIds.filter((id) => (found.get(id) ?? 0) < depth);
    if (missing.length)
      rows = [
        ...rows.filter((r) => !missing.includes(String(r.equipmentId))),
        ...(await query(missing, false)),
      ];
  }
  rows.sort((a, b) => Number(a.rn) - Number(b.rn));
  for (const row of rows) {
    const reading = shape(row);
    const bucket = result.get(reading.equipmentId) ?? [];
    bucket.push(reading);
    result.set(reading.equipmentId, bucket);
  }
  return result;
}

/** Aset yang berlaku pada tanggal (retired keluar mulai `retired_on`), dalam area tertentu. */
export async function unitsOn(areaIds: string[], date: string, q: Q = db()) {
  if (!areaIds.length) return [] as Unit[];
  return q
    .select()
    .from(equipment)
    .where(
      and(
        inArray(equipment.areaId, areaIds),
        lte(equipment.effectiveFrom, date),
        or(isNull(equipment.retiredOn), gt(equipment.retiredOn, date)),
      ),
    )
    .orderBy(equipment.areaId, equipment.sortOrder);
}
/** Aset yang berlaku pada salah satu tanggal dalam rentang. */
export async function unitsDuring(areaIds: string[], from: string, to: string, q: Q = db()) {
  if (!areaIds.length) return [] as Unit[];
  return q
    .select()
    .from(equipment)
    .where(
      and(
        inArray(equipment.areaId, areaIds),
        lte(equipment.effectiveFrom, to),
        or(isNull(equipment.retiredOn), gt(equipment.retiredOn, from)),
      ),
    )
    .orderBy(equipment.areaId, equipment.sortOrder);
}
export const appliesOn = (unit: Pick<Unit, 'effectiveFrom' | 'retiredOn'>, date: string) =>
  unit.effectiveFrom <= date && (!unit.retiredOn || unit.retiredOn > date);

export type Limits = Partial<Record<CasThresholdParameter, string>>;
/**
 * Threshold yang berlaku pada `at` per unit: versi terbaru per scope dan parameter;
 * scope equipment mengalahkan scope area (asumsi A-10).
 */
export async function limitsAt(units: Pick<Unit, 'id' | 'areaId'>[], at: Date, q: Q = db()) {
  const result = new Map<string, Limits>();
  if (!units.length) return result;
  const rows = await q
    .select()
    .from(thresholds)
    .where(
      and(
        lte(thresholds.effectiveFrom, at),
        inArray(thresholds.parameter, casThresholdParameterIds),
        or(
          and(
            eq(thresholds.scopeType, 'area'),
            inArray(thresholds.scopeId, [...new Set(units.map((u) => u.areaId))]),
          ),
          and(
            eq(thresholds.scopeType, 'equipment'),
            inArray(
              thresholds.scopeId,
              units.map((u) => u.id),
            ),
          ),
        ),
      ),
    )
    .orderBy(desc(thresholds.effectiveFrom));
  const latest = new Map<string, string>();
  for (const r of rows) {
    const key = `${r.scopeType}:${r.scopeId}:${r.parameter}`;
    if (!latest.has(key)) latest.set(key, String(Number(r.value)));
  }
  for (const u of units) {
    const limits: Limits = {};
    for (const p of casThresholdParameterIds) {
      const value = latest.get(`equipment:${u.id}:${p}`) ?? latest.get(`area:${u.areaId}:${p}`);
      if (value !== undefined) limits[p] = value;
    }
    result.set(u.id, limits);
  }
  return result;
}

/**
 * Threshold per unit untuk tanggal mana pun dari satu query: dipakai saat bacaan dari banyak tanggal
 * ditampilkan bersama (History, bacaan aset), karena versi threshold bisa berganti di tengah rentang.
 * Hanya parameter untuk jenis unit itu.
 */
export async function limitsResolver(units: Pick<Unit, 'id' | 'areaId' | 'kind'>[], q: Q = db()) {
  const rows = units.length
    ? await q
        .select()
        .from(thresholds)
        .where(
          and(
            inArray(thresholds.parameter, casThresholdParameterIds),
            or(
              and(
                eq(thresholds.scopeType, 'area'),
                inArray(thresholds.scopeId, [...new Set(units.map((u) => u.areaId))]),
              ),
              and(
                eq(thresholds.scopeType, 'equipment'),
                inArray(
                  thresholds.scopeId,
                  units.map((u) => u.id),
                ),
              ),
            ),
          ),
        )
        .orderBy(desc(thresholds.effectiveFrom))
    : [];
  return (unit: Pick<Unit, 'id' | 'areaId' | 'kind'>, date: string): Limits => {
    const at = Math.min(wibDayRange(date).end.getTime() - 1, Date.now());
    const limits: Limits = {};
    for (const p of casThresholdParameterIds) {
      if (casThresholdParameters[p].kind !== unit.kind) continue;
      const pick = (type: string, id: string) =>
        rows.find(
          (r) =>
            r.parameter === p && r.scopeType === type && r.scopeId === id && r.effectiveFrom.getTime() <= at,
        );
      const row = pick('equipment', unit.id) ?? pick('area', unit.areaId);
      if (row) limits[p] = String(Number(row.value));
    }
    return limits;
  };
}

type Measured = Partial<
  Pick<VerifiedReading, 'pressureBar' | 'outputC' | 'elementOutletC' | 'outletC' | 'pdpC'>
>;
/** Field bacaan yang melewati threshold yang berlaku, dengan nilai batasnya (sama dengan aturan temuan). */
export const overOf = (
  unit: Pick<Unit, 'id' | 'areaId' | 'kind' | 'displaySec'>,
  r: Measured,
  limits: Limits,
) =>
  casHeadroom(
    { id: unit.id, sec: unit.displaySec, kind: unit.kind as CasEquipmentKind, areaId: unit.areaId },
    { id: '', measuredAt: '', ...r },
    limits,
  )
    .filter((h) => h.margin < 0)
    .map((h) => ({ field: casThresholdParameters[h.parameter].field as string, limit: h.limit }));
