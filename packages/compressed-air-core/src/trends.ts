// Trend lima keluarga grafik & heatmap margin PV via plant-worker (PRD §10, CAS-TR-001..007, fail-closed).
import { eq } from 'drizzle-orm';
import {
  AppError,
  CAS_MAX_RANGE_DAYS,
  casArea,
  casAreaScope,
  casMetricIds,
  casMetrics,
  casTrendScopes,
  daysBetween,
  wibDate,
  wibDayRange,
  type CasAreaDefinition,
  type CasMetric,
  type CasTrendScope,
  type Identity,
} from '@plant/contracts';
import type { Unit } from './observations';
import { equipment } from './schema';
import { dateParam, db, isUuid, requireArea, requireCas } from './support';
import {
  fetchPressureMarginsViaWorker,
  fetchTrendsViaWorker,
  type WorkerEnv,
  type WorkerPressureMargins,
  type WorkerTrendResult,
  type WorkerTrendSeries,
} from './worker';

const DAY = 86_400_000;
/** Rentang laporan: bawaan 30 hari terakhir, maksimal 366 hari (asumsi A-08), tidak melewati hari ini. */
export function dateRange(params: URLSearchParams, days = 30) {
  const today = wibDate();
  const to = params.get('to') ? dateParam(params.get('to'), 'Tanggal akhir') : today;
  const from = params.get('from')
    ? dateParam(params.get('from'), 'Tanggal awal')
    : wibDate(wibDayRange(to).start.getTime() - (days - 1) * DAY);
  if (to > today) throw new AppError(400, 'Tanggal akhir belum berjalan.');
  if (from > to) throw new AppError(400, 'Tanggal awal harus sebelum tanggal akhir.');
  if (daysBetween(from, to) + 1 > CAS_MAX_RANGE_DAYS)
    throw new AppError(413, `Rentang maksimal ${CAS_MAX_RANGE_DAYS} hari. Persempit filter tanggal.`);
  return { from, to };
}

export type TrendSeries = WorkerTrendSeries;
export type TrendResult = WorkerTrendResult;
export type PressureMargins = WorkerPressureMargins;

/**
 * Deret trend untuk scope `plant`, `area`, `unit`, atau `units` — dihitung oleh `plant-worker`.
 */
export async function trendSeries(
  actor: Identity,
  params: URLSearchParams,
  env: WorkerEnv = process.env,
): Promise<TrendResult> {
  requireCas(actor);
  const metric = params.get('metric') as CasMetric;
  if (!casMetricIds.includes(metric)) throw new AppError(400, 'Metric trend tidak dikenal.');
  const scope = (params.get('scope') ?? 'plant') as CasTrendScope;
  if (!casTrendScopes.includes(scope)) throw new AppError(400, 'Scope trend tidak dikenal.');
  const def = casMetrics[metric];
  const pressure = metric === 'pressure';
  if (pressure && scope === 'plant')
    throw new AppError(400, 'Tekanan PV tidak dirata-rata lintas area; pilih area atau unit.');
  const { from, to } = dateRange(params);

  let area: CasAreaDefinition | null = null;
  let focus: Unit | null = null;
  if (scope === 'unit') {
    const id = params.get('equipmentId') ?? '';
    const [unit] = isUuid(id) ? await db().select().from(equipment).where(eq(equipment.id, id)) : [];
    if (!unit) throw new AppError(404, 'Aset tidak ditemukan.');
    requireArea(actor, unit.areaId, 'Aset');
    if (unit.kind !== def.kind) throw new AppError(400, `${def.label} tidak berlaku untuk aset ini.`);
    focus = unit;
    area = casArea(unit.areaId)!;
  } else if (scope !== 'plant') {
    const areaId = params.get('areaId') ?? '';
    requireArea(actor, areaId);
    area = casArea(areaId) ?? null;
    if (!area) throw new AppError(404, 'Area tidak ditemukan.');
  }

  return fetchTrendsViaWorker(
    {
      metric,
      scope,
      from,
      to,
      allowedAreas: casAreaScope(actor),
      areaId: area?.id ?? null,
      equipmentId: focus?.id ?? null,
    },
    env,
  );
}

/**
 * Heatmap margin PV (CAS-PV-004, asumsi A-11) — dihitung oleh `plant-worker`.
 */
export async function pressureMargins(
  actor: Identity,
  params: URLSearchParams,
  env: WorkerEnv = process.env,
): Promise<PressureMargins> {
  requireCas(actor);
  const { from, to } = dateRange(params);
  const scope = casAreaScope(actor);
  return fetchPressureMarginsViaWorker({ from, to, allowedAreas: scope }, env);
}
