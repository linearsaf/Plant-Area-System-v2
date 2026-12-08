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
  casTrendScopes,
  daysBetween,
  meanWithCoverage,
  meterIntervals,
  weightedUtilization,
  wibDate,
  wibDayRange,
  type CasAreaDefinition,
  type CasMean,
  type CasMetric,
  type CasTrendScope,
  type Identity,
  type MeterInterval,
} from '@plant/contracts';
import { asOfDate } from './inspection';
import {
  appliesOn,
  latestReadings,
  unitsDuring,
  verifiedReadings,
  type Unit,
  type VerifiedReading,
} from './observations';
import { equipment, meterEvents, thresholds } from './schema';
import { dateParam, db, isUuid, requireArea, requireCas } from './support';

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
  utilization: number | null;
  flagged: MeterInterval[];
};
const meterEvent = (m: typeof meterEvents.$inferSelect) => ({
  at: m.occurredAt,
  before: m.meterBefore === null ? null : Number(m.meterBefore),
  after: Number(m.meterAfter),
});
const groupBy = (rows: VerifiedReading[]) => {
  const map = new Map<string, VerifiedReading[]>();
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
    utilization: null,
    flagged: [],
  });
  const result = new Map<string, Daily>(units.map((u) => [u.id, blank()]));
  const byUnit = groupBy(await verifiedReadings(ids, from, to));
  const field = casMetrics[metric].field;
  if (metric !== 'running_hours') {
    for (const [unitId, rows] of byUnit)
      for (const r of rows) {
        const i = index.get(r.businessDate);
        if (i !== undefined && r[field] !== null) result.get(unitId)!.values[i] = Number(r[field]);
      }
    return result;
  }
  const [prior, events] = await Promise.all([
    latestReadings(ids, { before: from }, 1),
    ids.length
      ? db()
          .select()
          .from(meterEvents)
          .where(and(inArray(meterEvents.equipmentId, ids), lte(meterEvents.occurredAt, wibDayRange(to).end)))
      : Promise.resolve([]),
  ]);
  for (const u of units) {
    const points = [...(prior.get(u.id) ?? []), ...(byUnit.get(u.id) ?? [])]
      .filter((r) => r.runningHours !== null)
      .map((r) => ({ at: r.measuredAt, value: Number(r.runningHours) }));
    const intervals = meterIntervals(
      points,
      events.filter((e) => e.equipmentId === u.id).map(meterEvent),
    ).filter((iv) => index.has(wibDate(iv.to)));
    const row = result.get(u.id)!;
    // Kelompokkan sekali per tanggal akhir: filter per tanggal × interval terlalu berat untuk 366 hari (uji beban PR3).
    const ending = new Map<string, MeterInterval[]>();
    for (const iv of intervals) {
      const day = wibDate(iv.to);
      if (!iv.flagged) ending.get(day)?.push(iv) ?? ending.set(day, [iv]);
    }
    dates.forEach((d, i) => {
      const ok = ending.get(d) ?? [];
      const hours = ok.reduce((n, iv) => n + iv.hours, 0);
      row.values[i] = hours > 0 ? ok.reduce((n, iv) => n + iv.increment, 0) / (hours / 24) : null;
      row.estimated[i] = ok.some((iv) => iv.estimated);
    });
    row.utilization = weightedUtilization(intervals);
    row.flagged = intervals.filter((iv) => iv.flagged);
  }
  return result;
}

/** Garis minimum PV per tanggal (bertangga saat versi threshold berganti); scope equipment menang. */
async function minimumLine(vessel: Unit, dates: string[]) {
  const rows = await db()
    .select()
    .from(thresholds)
    .where(
      and(
        eq(thresholds.parameter, 'pv_min_bar'),
        or(
          and(eq(thresholds.scopeType, 'area'), eq(thresholds.scopeId, vessel.areaId)),
          and(eq(thresholds.scopeType, 'equipment'), eq(thresholds.scopeId, vessel.id)),
        ),
      ),
    )
    .orderBy(desc(thresholds.effectiveFrom));
  return dates.map((d) => {
    const at = asOfDate(d);
    const pick = (type: string) => rows.find((r) => r.scopeType === type && r.effectiveFrom <= at);
    const row = pick('equipment') ?? pick('area');
    return row ? Number(row.value) : null;
  });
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
export async function trendSeries(actor: Identity, params: URLSearchParams) {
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
      utilization: d.utilization,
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
          ? meanWithCoverage(group.map((u) => data.get(u.id)!.utilization)).value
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
  const vessel = pressure ? (focus ?? members[0]) : null;
  const shown = focus ? [focus] : members;
  return {
    ...base,
    equipmentId: focus?.id ?? null,
    notApplicable: false,
    series,
    reference: vessel ? { label: 'Minimum PV', values: await minimumLine(vessel, dates) } : null,
    /** Interval meter negatif tanpa meter event: ditandai, tidak ikut rata-rata (CAS-CX-003). */
    flagged: shown.flatMap((u) =>
      data.get(u.id)!.flagged.map((iv) => ({
        equipmentId: u.id,
        sec: u.displaySec,
        from: iv.from,
        to: iv.to,
        increment: iv.increment,
      })),
    ),
    units: members.map((u) => ({ id: u.id, sec: u.displaySec })),
  };
}
export type TrendResult = Awaited<ReturnType<typeof trendSeries>>;
