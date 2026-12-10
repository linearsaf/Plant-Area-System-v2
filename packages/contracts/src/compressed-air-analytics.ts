import { z } from 'zod';
import { casNumber, wibDate, wibDayRange, type CasEquipmentKind } from './compressed-air';

// Compressed Air Supply fase 4 (PRD §9–§11): availability, analitik trend, threshold, temuan Watchlist.
// Murni dan deterministik: server menghitung, unit test memakai contoh PRD apa adanya.

// ---------- Availability (PRD §9.2) ----------

export type CasUnitState = 'load' | 'unload' | 'standby' | 'breakdown' | 'unknown';
export type CasAvailability = { available: number; total: number; percent: number | null };

/** Status kompresor pada tanggal terpilih: breakdown aktif as-of menang; tanpa bacaan tanggal itu = Unknown. */
export function casUnitState(
  readingStatus: string | null | undefined,
  activeBreakdown: boolean,
): CasUnitState {
  if (activeBreakdown) return 'breakdown';
  return readingStatus === 'load' ||
    readingStatus === 'unload' ||
    readingStatus === 'standby' ||
    readingStatus === 'breakdown'
    ? readingStatus
    : 'unknown';
}
/** 100 × (Load + Standby) / kompresor yang berlaku; denominator 0 = N/A (null). */
export function casAvailability(states: readonly string[]): CasAvailability {
  const available = states.filter((s) => s === 'load' || s === 'standby').length;
  return {
    available,
    total: states.length,
    percent: states.length ? (available / states.length) * 100 : null,
  };
}
/** Availability plant dari jumlah hitungan, bukan rata-rata persen area (CAS-DS-001). */
export function casPlantAvailability(areas: readonly CasAvailability[]): CasAvailability {
  const available = areas.reduce((n, a) => n + a.available, 0),
    total = areas.reduce((n, a) => n + a.total, 0);
  return { available, total, percent: total ? (available / total) * 100 : null };
}

// ---------- Rata-rata dan coverage (PRD §10.2) ----------

export type CasMean = { value: number | null; valid: number; applicable: number };
/**
 * Rata-rata aritmetika nilai valid; null dilewati (bukan 0), nol dan negatif dipertahankan.
 * Dipakai untuk rata-rata harian (nilai = unit yang berlaku) dan mean periode (nilai = rata-rata harian).
 */
export function meanWithCoverage(values: readonly (number | null | undefined)[]): CasMean {
  const valid = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  return {
    value: valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : null,
    valid: valid.length,
    applicable: values.length,
  };
}

// ---------- Hour meter (PRD §10.2, CAS-CX-003) ----------

export type MeterReading = { at: string | Date | number; value: number };
/** Bukti reset/penggantian/overhaul: meter sesudah menjadi baseline baru; meter sebelum opsional. */
export type MeterEvent = { at: string | Date; before?: number | null; after: number };
export type MeterInterval = {
  from: string;
  to: string;
  increment: number;
  hours: number;
  /** Increment ÷ jam berlalu × 100; null bila ditandai. Bukan loading rate kompresor. */
  utilization: number | null;
  /** Laju per hari (increment ÷ hari berlalu); null bila ditandai. */
  perDay: number | null;
  /** Interval melewati lebih dari satu tanggal WIB: nilai harian adalah estimasi rata-rata. */
  estimated: boolean;
  /** Increment negatif tanpa bukti meter event: ditandai, tidak di-clamp, tidak ikut rata-rata. */
  flagged: boolean;
};
const ms = (at: string | Date | number) => (typeof at === 'number' ? at : new Date(at).getTime());
const HOUR = 3_600_000;
/** Nomor hari WIB (UTC+7, tanpa DST); selisihnya = selisih tanggal WIB tanpa membentuk string tanggal. */
const wibDay = (at: number) => Math.floor((at + 7 * HOUR) / (24 * HOUR));

export type MeterSegment = Omit<MeterInterval, 'from' | 'to'> & { from: number; to: number };
function interval(fromAt: number, toAt: number, from: number, to: number): MeterSegment | null {
  const hours = (toAt - fromAt) / HOUR;
  if (!(hours > 0)) return null;
  const increment = to - from,
    flagged = increment < 0;
  return {
    from: fromAt,
    to: toAt,
    increment,
    hours,
    utilization: flagged ? null : (increment / hours) * 100,
    perDay: flagged ? null : increment / (hours / 24),
    estimated: wibDay(toAt) - wibDay(fromAt) > 1,
    flagged,
  };
}
/**
 * Peringatan lunak saat mengisi hour meter kumulatif (audit F-02): lebih kecil dari bacaan sebelumnya,
 * atau naik lebih dari jam yang berlalu (+1 jam toleransi resolusi meter). Tidak memblokir kirim;
 * reset atau ganti meter dicatat lewat meter event.
 */
export function meterPlausibility(
  previous: { value: number; at: string | Date } | null,
  current: { value: number | null; at: string | Date },
): { kind: 'lower' | 'faster'; increment: number; hours: number } | null {
  if (!previous || current.value === null) return null;
  const increment = current.value - previous.value;
  const hours = (new Date(current.at).getTime() - new Date(previous.at).getTime()) / 3_600_000;
  if (increment < 0) return { kind: 'lower', increment, hours };
  if (hours >= 0 && increment > hours + 1) return { kind: 'faster', increment, hours };
  return null;
}
/** Bacaan dan meter event sama-sama bisa menjadi batas interval yang terukur. */
export function meterSegments(readings: readonly MeterReading[], events: readonly MeterEvent[] = []) {
  const points = [
    ...events.map((event) => ({ at: ms(event.at), before: event.before, after: event.after })),
    ...readings.map((reading) => ({ at: ms(reading.at), before: reading.value, after: reading.value })),
  ].sort((a, b) => a.at - b.at);
  const result: MeterSegment[] = [];
  for (let i = 1; i < points.length; i++) {
    const previous = points[i - 1];
    const current = points[i];
    if (current.before == null) continue;
    const segment = interval(previous.at, current.at, previous.after, current.before);
    if (segment) result.push(segment);
  }
  return result;
}
export function meterIntervals(
  readings: readonly MeterReading[],
  events: readonly MeterEvent[] = [],
): MeterInterval[] {
  return meterSegments(readings, events).map((segment) => ({
    ...segment,
    from: new Date(segment.from).toISOString(),
    to: new Date(segment.to).toISOString(),
  }));
}
/** Utilisasi periode tertimbang jam berlalu dari interval yang tidak ditandai (CAS-TR-006). */
export function weightedUtilization(
  intervals: readonly Pick<MeterInterval, 'flagged' | 'hours' | 'increment'>[],
): number | null {
  const ok = intervals.filter((i) => !i.flagged);
  const hours = ok.reduce((n, i) => n + i.hours, 0);
  return hours > 0 ? (ok.reduce((n, i) => n + i.increment, 0) / hours) * 100 : null;
}

// ---------- Tanggal ----------

const DAY = 86_400_000;
export function daysBetween(from: string, to: string) {
  return Math.round((wibDayRange(to).start.getTime() - wibDayRange(from).start.getTime()) / DAY);
}
/** Tanggal WIB inklusif `from`..`to`. */
export function casDateRange(from: string, to: string): string[] {
  const n = daysBetween(from, to);
  const start = wibDayRange(from).start.getTime();
  return Array.from({ length: Math.max(0, n + 1) }, (_, i) => wibDate(start + i * DAY));
}
export const CAS_MAX_RANGE_DAYS = 366;

// ---------- Metric trend (PRD §10.1) ----------

export const casMetrics = {
  running_hours: { label: 'Running hours', unit: 'j/hari', kind: 'compressor', field: 'runningHours' },
  output_c: { label: 'Suhu Output CX', unit: '°C', kind: 'compressor', field: 'outputC' },
  outlet_c: { label: 'Suhu outlet air dryer', unit: '°C', kind: 'dryer', field: 'outletC' },
  pdp_c: { label: 'PDP', unit: '°C', kind: 'dryer', field: 'pdpC' },
  pressure: { label: 'Tekanan PV', unit: 'bar', kind: 'vessel', field: 'pressureBar' },
} as const satisfies Record<string, { label: string; unit: string; kind: CasEquipmentKind; field: string }>;
export type CasMetric = keyof typeof casMetrics;
export const casMetricIds = Object.keys(casMetrics) as CasMetric[];
export const casTrendScopes = ['plant', 'area', 'unit', 'units'] as const;
export type CasTrendScope = (typeof casTrendScopes)[number];

// ---------- Threshold (PRD §11, CAS-WL-003) ----------

export const casThresholdParameters = {
  pv_min_bar: {
    label: 'Minimum tekanan PV',
    unit: 'bar',
    kind: 'vessel',
    field: 'pressureBar',
    direction: 'min',
    watch: 'pressure',
  },
  output_c_max: {
    label: 'Maksimum Output CX',
    unit: '°C',
    kind: 'compressor',
    field: 'outputC',
    direction: 'max',
    watch: 'output_c',
  },
  element_outlet_c_max: {
    label: 'Maksimum Element Outlet',
    unit: '°C',
    kind: 'compressor',
    field: 'elementOutletC',
    direction: 'max',
    watch: 'element_outlet_c',
  },
  outlet_c_max: {
    label: 'Maksimum outlet air dryer',
    unit: '°C',
    kind: 'dryer',
    field: 'outletC',
    direction: 'max',
    watch: 'outlet_c',
  },
  pdp_c_max: {
    label: 'Maksimum PDP',
    unit: '°C',
    kind: 'dryer',
    field: 'pdpC',
    direction: 'max',
    watch: 'pdp_c',
  },
} as const;
export type CasThresholdParameter = keyof typeof casThresholdParameters;
export const casThresholdParameterIds = Object.keys(casThresholdParameters) as CasThresholdParameter[];
const thousandths = (n: number) => Math.round(n * 1000);
/** Minimum: abnormal bila < batas. Maksimum: abnormal bila > batas. Sama dengan batas tidak abnormal. */
export function exceedsThreshold(parameter: CasThresholdParameter, value: number, limit: number) {
  return casThresholdParameters[parameter].direction === 'min'
    ? thousandths(value) < thousandths(limit)
    : thousandths(value) > thousandths(limit);
}

// ---------- Watchlist (PRD §11) ----------

export const casWatchParameters = {
  pressure: { label: 'Tekanan PV', kinds: ['vessel'] },
  output_c: { label: 'Output CX', kinds: ['compressor'] },
  element_outlet_c: { label: 'Element Outlet', kinds: ['compressor'] },
  running_hours: { label: 'Running hours', kinds: ['compressor'] },
  outlet_c: { label: 'Outlet air dryer', kinds: ['dryer'] },
  pdp_c: { label: 'PDP', kinds: ['dryer'] },
  condensate: { label: 'Condensate', kinds: ['compressor', 'dryer'] },
  other: { label: 'Lainnya', kinds: ['compressor', 'dryer', 'vessel'] },
} as const satisfies Record<string, { label: string; kinds: readonly CasEquipmentKind[] }>;
export type CasWatchParameter = keyof typeof casWatchParameters;
export const casWatchParameterIds = Object.keys(casWatchParameters) as CasWatchParameter[];
/** Bentuk temuan untuk kunci duplikat: spasi dirapikan, huruf kecil. */
export const normalizeFinding = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();

export type CasFindingReading = {
  id: string;
  measuredAt: string;
  pressureBar?: string | null;
  outputC?: string | null;
  elementOutletC?: string | null;
  outletC?: string | null;
  pdpC?: string | null;
  condensate?: string | null;
};
export type CasFinding = {
  equipmentId: string;
  sec: string;
  areaId: string;
  parameter: CasWatchParameter;
  source: CasThresholdParameter | 'condensate';
  value: string;
  limit: string | null;
  unit: string | null;
  readingId: string;
  measuredAt: string;
};
/**
 * Temuan terhitung dari bacaan terverifikasi tanggal terpilih (bukan bacaan lama) dan threshold yang
 * berlaku. Tanpa threshold tidak ada klasifikasi suhu/PDP. Read-only: tidak pernah menjadi record Watchlist.
 */
export function casFindings(
  unit: { id: string; sec: string; kind: CasEquipmentKind; areaId: string },
  reading: CasFindingReading | null,
  limits: Partial<Record<CasThresholdParameter, string>>,
): CasFinding[] {
  if (!reading) return [];
  const result: CasFinding[] = [];
  const base = { equipmentId: unit.id, sec: unit.sec, areaId: unit.areaId, readingId: reading.id };
  for (const parameter of casThresholdParameterIds) {
    const p = casThresholdParameters[parameter];
    const limit = limits[parameter];
    if (p.kind !== unit.kind || limit === undefined) continue;
    const raw = reading[p.field];
    const value = casNumber(raw ?? null),
      bound = casNumber(limit);
    if (value === null || bound === null || !exceedsThreshold(parameter, value, bound)) continue;
    result.push({
      ...base,
      parameter: p.watch,
      source: parameter,
      value: String(value),
      limit: String(bound),
      unit: p.unit,
      measuredAt: reading.measuredAt,
    });
  }
  if (unit.kind !== 'vessel' && reading.condensate === 'abnormal')
    result.push({
      ...base,
      parameter: 'condensate',
      source: 'condensate',
      value: 'abnormal',
      limit: null,
      unit: null,
      measuredAt: reading.measuredAt,
    });
  return result;
}

export type CasHeadroom = {
  equipmentId: string;
  sec: string;
  areaId: string;
  parameter: CasThresholdParameter;
  value: number;
  limit: number;
  unit: string;
  /** Jarak ke batas dalam satuan parameter: positif = masih di dalam batas, negatif = melewati batas. */
  margin: number;
};
/**
 * Jarak bacaan tanggal terpilih ke setiap threshold yang berlaku (dashboard "Jarak ke batas").
 * Dihitung dalam seperseribu seperti `exceedsThreshold`, jadi margin < 0 tepat bila temuan muncul.
 */
export function casHeadroom(
  unit: { id: string; sec: string; kind: CasEquipmentKind; areaId: string },
  reading: CasFindingReading | null,
  limits: Partial<Record<CasThresholdParameter, string>>,
): CasHeadroom[] {
  if (!reading) return [];
  return casThresholdParameterIds.flatMap((parameter) => {
    const p = casThresholdParameters[parameter];
    const value = casNumber(reading[p.field] ?? null),
      limit = casNumber(limits[parameter] ?? null);
    if (p.kind !== unit.kind || value === null || limit === null) return [];
    const [over, under] = p.direction === 'min' ? [value, limit] : [limit, value];
    return [
      {
        equipmentId: unit.id,
        sec: unit.sec,
        areaId: unit.areaId,
        parameter,
        value,
        limit,
        unit: p.unit,
        margin: (thousandths(over) - thousandths(under)) / 1000,
      },
    ];
  });
}

// ---------- Skema input fase 4 ----------

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Tanggal harus YYYY-MM-DD.');
const isoTime = z.string().max(40);
const id = z.string().max(36);
const decimalText = z.string().max(16);
const version = z.number().int().nonnegative();

export const casWatchCreateSchema = z
  .object({
    equipmentId: id,
    parameter: z.enum(casWatchParameterIds as [CasWatchParameter, ...CasWatchParameter[]]),
    finding: z.string().trim().min(1, 'Temuan wajib diisi.').max(500),
    startedAt: isoTime.nullable().optional(),
    pic: z.string().trim().min(1, 'PIC wajib diisi.').max(100),
    recommendedAction: z.string().trim().max(500).nullable().optional(),
    condition: z.string().trim().max(500).nullable().optional(),
    sourceRef: id.nullable().optional(),
  })
  .strict();
export const casWatchUpdateSchema = z
  .object({
    note: z.string().trim().min(1, 'Catatan wajib diisi.').max(1000),
    condition: z.string().trim().max(500).nullable().optional(),
    expectedVersion: version,
  })
  .strict();
export const casWatchCloseSchema = z
  .object({
    reason: z.string().trim().min(1, 'Alasan penutupan wajib diisi.').max(500),
    closedAt: isoTime.nullable().optional(),
    expectedVersion: version,
  })
  .strict();
export const casThresholdCreateSchema = z
  .object({
    scopeType: z.enum(['area', 'equipment']),
    scopeId: id,
    parameter: z.enum(casThresholdParameterIds as [CasThresholdParameter, ...CasThresholdParameter[]]),
    value: decimalText,
    effectiveFrom: date,
    approvedBy: z.string().trim().min(1, 'Pemberi persetujuan wajib diisi.').max(100),
  })
  .strict();
export const casRelationshipCreateSchema = z.object({ dryerId: id, effectiveFrom: date }).strict();
export const casRelationshipEndSchema = z.object({ endedOn: date }).strict();
export const casMeterEventTypes = ['reset', 'replacement', 'overhaul'] as const;
export type CasMeterEventType = (typeof casMeterEventTypes)[number];
export const casMeterEventLabels: Record<CasMeterEventType, string> = {
  reset: 'Reset meter',
  replacement: 'Penggantian meter',
  overhaul: 'Overhaul',
};
export const casMeterEventSchema = z
  .object({
    type: z.enum(casMeterEventTypes),
    occurredAt: isoTime,
    meterBefore: decimalText.nullable().optional(),
    meterAfter: decimalText,
    notes: z.string().trim().min(1, 'Bukti atau catatan wajib diisi.').max(500),
  })
  .strict();
export const casExportKinds = ['inspections', 'breakdowns', 'trend', 'watchlist'] as const;
export type CasExportKind = (typeof casExportKinds)[number];
