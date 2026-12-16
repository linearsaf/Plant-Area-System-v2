// Trend lima keluarga grafik (PRD §10, CAS-TR-001..007): deret harian per unit, rata-rata area dan plant.
import { and, desc, eq, inArray, lte, or } from 'drizzle-orm';
import {
  AppError,
  CAS_MAX_RANGE_DAYS,
  casArea,
  casAreaScope,
  casDateRange,
  casMetricIds,
  casMetrics,
  casThresholdParameterIds,
  casThresholdParameters,
  casTrendScopes,
  daysBetween,
  meanWithCoverage,
  meterSegments,
  weightedUtilization,
  wibDate,
  wibDayRange,
  type CasAreaDefinition,
  type CasMean,
  type CasMetric,
  type CasThresholdParameter,
  type CasTrendScope,
  type Identity,
  type MeterSegment,
} from '@plant/contracts';
import { asOfDate } from './inspection';
import { appliesOn, latestReadings, unitsDuring, verifiedTrendPoints, type Unit } from './observations';
import { equipment, meterEvents, thresholds } from './schema';
import { dateParam, db, isUuid, requireArea, requireCas } from './support';
import {
  casRustAnalyticsEnabled,
  fetchPressureMarginsViaWorker,
  fetchTrendsViaWorker,
  plantWorkerBaseUrl,
  type WorkerEnv,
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

type Daily = {
  values: (number | null)[];
  estimated: boolean[];
  intervals: MeterSegment[];
};
const meterEvent = (m: typeof meterEvents.$inferSelect) => ({
  at: m.occurredAt,
  before: m.meterBefore === null ? null : Number(m.meterBefore),
  after: Number(m.meterAfter),
});
const groupByUnit = <T extends { equipmentId: string }>(rows: T[]) => {
  const map = new Map<string, T[]>();
  for (const r of rows) map.get(r.equipmentId)?.push(r) ?? map.set(r.equipmentId, [r]);
  return map;
};

/**
 * Nilai harian per unit. Suhu/PDP/PV: bacaan terverifikasi tanggal itu. Running hours: laju per hari dari
 * interval meter yang berakhir pada tanggal itu; bacaan sebelum `from` ikut agar interval pertama utuh.
 */
async function dailyValues(metric: CasMetric, units: Unit[], from: string, to: string, dates: string[]) {
  const ids = units.map((u) => u.id);
  const index = new Map(dates.map((d, i) => [d, i]));
  const blank = (): Daily => ({
    values: dates.map(() => null),
    estimated: dates.map(() => false),
    intervals: [],
  });
  const result = new Map<string, Daily>(units.map((u) => [u.id, blank()]));
  const byUnit = groupByUnit(await verifiedTrendPoints(metric, ids, from, to));
  if (metric !== 'running_hours') {
    for (const [unitId, rows] of byUnit)
      for (const r of rows) {
        const i = index.get(r.businessDate);
        if (i !== undefined) result.get(unitId)!.values[i] = Number(r.value);
      }
    return result;
  }
  const [prior, events] = await Promise.all([
    latestReadings(ids, { before: from, hasRunningHours: true }, 1),
    ids.length
      ? db()
          .select()
          .from(meterEvents)
          .where(and(inArray(meterEvents.equipmentId, ids), lte(meterEvents.occurredAt, wibDayRange(to).end)))
      : Promise.resolve([]),
  ]);
  for (const u of units) {
    const points = [
      ...(prior.get(u.id) ?? []).map((r) => ({ at: r.measuredAt, value: Number(r.runningHours) })),
      ...(byUnit.get(u.id) ?? []).map((r) => ({ at: r.measuredAtMs, value: Number(r.value) })),
    ];
    const row = result.get(u.id)!;
    const increments = new Float64Array(dates.length);
    const hours = new Float64Array(dates.length);
    for (const segment of meterSegments(
      points,
      events.filter((e) => e.equipmentId === u.id).map(meterEvent),
    )) {
      const i = index.get(wibDate(segment.to));
      if (i === undefined) continue;
      row.intervals.push(segment);
      if (!segment.flagged) {
        increments[i] += segment.increment;
        hours[i] += segment.hours;
        row.estimated[i] ||= segment.estimated;
      }
    }
    dates.forEach((_, i) => {
      row.values[i] = hours[i] > 0 ? increments[i] / (hours[i] / 24) : null;
    });
  }
  return result;
}

/** Garis threshold per unit per tanggal (bertangga saat versi threshold berganti); scope equipment menang. */
async function thresholdLines(parameter: CasThresholdParameter, units: Unit[], dates: string[]) {
  if (!units.length) return new Map<string, (number | null)[]>();
  const rows = await db()
    .select()
    .from(thresholds)
    .where(
      and(
        eq(thresholds.parameter, parameter),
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
  const ats = dates.map((d) => asOfDate(d));
  return new Map(
    units.map((u) => [
      u.id,
      ats.map((at) => {
        const pick = (type: string, id: string) =>
          rows.find((r) => r.scopeType === type && r.scopeId === id && r.effectiveFrom <= at);
        const row = pick('equipment', u.id) ?? pick('area', u.areaId);
        return row ? Number(row.value) : null;
      }),
    ]),
  );
}
/** Garis referensi trend: satu garis bila semua unit yang ditampilkan berbagi threshold yang sama (CAS-WL-003). */
async function referenceLine(metric: CasMetric, units: Unit[], dates: string[]) {
  const parameter = casThresholdParameterIds.find(
    (p) => casThresholdParameters[p].field === casMetrics[metric].field,
  );
  if (!parameter) return null;
  const lines = [...(await thresholdLines(parameter, units, dates)).values()];
  const [first] = lines;
  if (!first?.some((v) => v !== null) || lines.some((l) => l.join() !== first.join())) return null;
  return {
    label: parameter === 'pv_min_bar' ? 'Minimum PV' : casThresholdParameters[parameter].label,
    values: first,
  };
}

export type TrendSeries = {
  id: string;
  label: string;
  role: 'unit' | 'area' | 'plant';
  values: (number | null)[];
  estimated: boolean[];
  /** Unit valid / unit berlaku per tanggal; hanya untuk rata-rata. */
  coverage: { valid: number; applicable: number }[] | null;
  /** Rata-rata periode = rata-rata nilai harian yang ada; `valid`/`applicable` dalam hari. */
  period: CasMean;
  /** Running hours: utilisasi meter (increment ÷ jam berlalu), bukan loading rate. */
  utilization: number | null;
};

/**
 * Deret trend untuk scope `plant` (rata-rata plant), `area` (rata-rata area + plant), `unit`
 * (unit + area + plant) atau `units` (tiap unit area + rata-rata area). Rata-rata berbobot per
 * equipment (asumsi A-11); PV tidak dirata-rata dan dibandingkan dengan minimumnya sendiri.
 */
export async function trendSeries(
  actor: Identity,
  params: URLSearchParams,
  env: WorkerEnv = process.env,
) {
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
  const dates = casDateRange(from, to);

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

  if (casRustAnalyticsEnabled(env) && plantWorkerBaseUrl(env) && env.SERVICE_TOKEN) {
    try {
      return (await fetchTrendsViaWorker(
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
      )) as typeof fallbackResult;
    } catch (err) {
      if (!(err instanceof AppError) || err.status !== 503) throw err;
      console.warn(
        JSON.stringify({
          event: 'cas.trends.worker_fallback',
          code: err.code,
          reason: err.message,
        }),
      );
    }
  }

  const withPlant = !pressure && scope !== 'units';
  const loaded = (await unitsDuring(withPlant ? casAreaScope(actor) : [area!.id], from, to)).filter(
    (u) => u.kind === def.kind,
  );
  const units = focus && !loaded.some((u) => u.id === focus.id) ? [...loaded, focus] : loaded;
  const members = area ? units.filter((u) => u.areaId === area.id) : units;
  const base = { metric, label: def.label, unit: def.unit, scope, from, to, dates, areaId: area?.id ?? null };
  if (!members.length)
    return {
      ...base,
      equipmentId: focus?.id ?? null,
      notApplicable: true,
      series: [],
      reference: null,
      flagged: [],
      units: [],
    };

  const data = await dailyValues(metric, units, from, to, dates);
  const unitSeries = (u: Unit): TrendSeries => {
    const d = data.get(u.id)!;
    return {
      id: u.id,
      label: u.displaySec,
      role: 'unit',
      values: d.values,
      estimated: d.estimated,
      coverage: null,
      period: meanWithCoverage(d.values.filter((_, i) => appliesOn(u, dates[i]))),
      utilization: weightedUtilization(d.intervals),
    };
  };
  const meanSeries = (id: string, label: string, role: 'area' | 'plant', group: Unit[]): TrendSeries => {
    const daily = dates.map((date, i) =>
      meanWithCoverage(group.filter((u) => appliesOn(u, date)).map((u) => data.get(u.id)!.values[i])),
    );
    return {
      id,
      label,
      role,
      values: daily.map((m) => m.value),
      estimated: dates.map((_, i) => group.some((u) => data.get(u.id)!.estimated[i])),
      coverage: daily.map(({ valid, applicable }) => ({ valid, applicable })),
      period: meanWithCoverage(daily.filter((m) => m.applicable).map((m) => m.value)),
      utilization:
        metric === 'running_hours'
          ? weightedUtilization(group.flatMap((u) => data.get(u.id)!.intervals))
          : null,
    };
  };
  const plant = () => meanSeries('plant', 'Rata-rata plant', 'plant', units);
  const areaMean = () => meanSeries(`area:${area!.id}`, `Rata-rata ${area!.label}`, 'area', members);

  const series: TrendSeries[] = pressure
    ? (focus ? [focus] : members).map(unitSeries)
    : scope === 'plant'
      ? [plant()]
      : scope === 'area'
        ? [areaMean(), plant()]
        : scope === 'unit'
          ? [unitSeries(focus!), areaMean(), plant()]
          : [...members.map(unitSeries), areaMean()];
  const shown = focus ? [focus] : members;
  // PV tetap memakai minimum vessel area itu sendiri; rata-rata plant tidak punya satu batas (lintas area).
  const lined = pressure ? [focus ?? members[0]] : scope === 'plant' ? [] : shown;
  const fallbackResult = {
    ...base,
    equipmentId: focus?.id ?? null,
    notApplicable: false,
    series,
    reference: await referenceLine(metric, lined, dates),
    /** Interval meter negatif tanpa meter event: ditandai, tidak ikut rata-rata (CAS-CX-003). */
    flagged: shown.flatMap((u) =>
      data
        .get(u.id)!
        .intervals.filter((iv) => iv.flagged)
        .map((iv) => ({
          equipmentId: u.id,
          sec: u.displaySec,
          from: new Date(iv.from).toISOString(),
          to: new Date(iv.to).toISOString(),
          increment: iv.increment,
        })),
    ),
    units: members.map((u) => ({ id: u.id, sec: u.displaySec })),
  };
  return fallbackResult;
}
export type TrendResult = Awaited<ReturnType<typeof trendSeries>>;

/**
 * Heatmap margin PV (CAS-PV-004, asumsi A-11): tekanan harian tiap vessel dalam cakupan beserta minimumnya
 * sendiri. Tidak ada rata-rata lintas area; margin dihitung per sel di klien (tekanan − minimum).
 */
export async function pressureMargins(
  actor: Identity,
  params: URLSearchParams,
  env: WorkerEnv = process.env,
) {
  requireCas(actor);
  const { from, to } = dateRange(params);
  const dates = casDateRange(from, to);
  const scope = casAreaScope(actor);

  if (casRustAnalyticsEnabled(env) && plantWorkerBaseUrl(env) && env.SERVICE_TOKEN) {
    try {
      return await fetchPressureMarginsViaWorker({ from, to, allowedAreas: scope }, env);
    } catch (err) {
      if (!(err instanceof AppError) || err.status !== 503) throw err;
      console.warn(
        JSON.stringify({
          event: 'cas.pressure_margins.worker_fallback',
          code: err.code,
          reason: err.message,
        }),
      );
    }
  }

  const vessels = (await unitsDuring(scope, from, to))
    .filter((u) => u.kind === 'vessel')
    .sort((a, b) => scope.findIndex((id) => id === a.areaId) - scope.findIndex((id) => id === b.areaId));
  const [data, minimum] = await Promise.all([
    dailyValues('pressure', vessels, from, to, dates),
    thresholdLines('pv_min_bar', vessels, dates),
  ]);
  return {
    from,
    to,
    dates,
    rows: vessels.map((u) => ({
      areaId: u.areaId,
      label: casArea(u.areaId)?.label ?? u.areaId,
      equipmentId: u.id,
      sec: u.displaySec,
      values: data.get(u.id)!.values,
      minimum: minimum.get(u.id)!,
    })),
  };
}
export type PressureMargins = Awaited<ReturnType<typeof pressureMargins>>;
