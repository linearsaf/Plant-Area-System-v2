import { z } from 'zod';
import type { Identity } from './index';

// Compressed Air Supply (PRD docs/COMPRESSED-AIR-PRD.md). Fungsi di sini murni dan dipakai
// bersama oleh Auth (verify dan grant), aplikasi /compressed-air, core dan UI shell.

export const casAreaIds = [
  'rmk1-process',
  'rmk1-non-process',
  'rmk2-process',
  'rmk2-non-process',
  'fmd1-process',
  'fmd2-process',
  'rmp-process',
  'jetty-process',
  'raw-silo-talavera',
  'cement-silo-talavera',
] as const;
export type CasAreaId = (typeof casAreaIds)[number];
export const isCasAreaId = (value: unknown): value is CasAreaId =>
  typeof value === 'string' && (casAreaIds as readonly string[]).includes(value);

export type CasAreaDefinition = {
  id: CasAreaId;
  label: string;
  prefix: string;
  vessel: string;
  compressors: string[];
  dryers: string[];
  /** Raw Mill / Cooling Tower line (RMK1 atau RMK2 Process); null untuk area lain. */
  line: 1 | 2 | null;
  /** Minimum PV yang dikonfirmasi PRD §6 (bar); di-seed sebagai threshold. */
  minimumBar: string;
  /** Bacaan referensi tanpa tanggal dari PRD §6; bukan bacaan inspeksi. */
  referenceBar: string;
};
const tags = (prefix: string, kind: string, from: number, to: number, pad = 1) =>
  Array.from({ length: to - from + 1 }, (_, i) => `${prefix}-${kind}${String(from + i).padStart(pad, '0')}`);

/** Sepuluh area PRD §4. D31 dan D33 dipakai bersama beberapa area; prefix bukan kunci area. */
export const casAreas: readonly CasAreaDefinition[] = [
  {
    id: 'rmk1-process',
    label: 'RMK1 Process',
    prefix: 'D31',
    vessel: 'D31-PV1',
    compressors: tags('D31', 'CX', 1, 8),
    dryers: tags('D31', 'AY', 1, 8),
    line: 1,
    minimumBar: '6.5',
    referenceBar: '7.0',
  },
  {
    id: 'rmk1-non-process',
    label: 'RMK1 Non-Process (KILN1)',
    prefix: 'D32',
    vessel: 'D32-PV1',
    compressors: tags('D32', 'CX', 1, 3),
    dryers: [],
    line: null,
    minimumBar: '8.5',
    referenceBar: '8.3',
  },
  {
    id: 'rmk2-process',
    label: 'RMK2 Process',
    prefix: 'D35',
    vessel: 'D35-PV1',
    compressors: tags('D35', 'CX', 1, 8),
    dryers: tags('D35', 'AY', 1, 8),
    line: 2,
    minimumBar: '6.5',
    referenceBar: '7.2',
  },
  {
    id: 'rmk2-non-process',
    label: 'RMK2 Non-Process (KILN2)',
    prefix: 'D36',
    vessel: 'D36-PV1',
    compressors: tags('D36', 'CX', 1, 3),
    dryers: [],
    line: null,
    minimumBar: '8.5',
    referenceBar: '8.7',
  },
  {
    id: 'fmd1-process',
    label: 'FMD1 Process (FM1)',
    prefix: 'D33',
    vessel: 'D33-PV1',
    compressors: tags('D33', 'CX', 1, 3),
    dryers: tags('D33', 'AY', 1, 3),
    line: null,
    minimumBar: '6.5',
    referenceBar: '7.2',
  },
  {
    id: 'fmd2-process',
    label: 'FMD2 Process (FM2)',
    prefix: 'D37',
    vessel: 'D37-PV1',
    compressors: tags('D37', 'CX', 1, 3),
    dryers: tags('D37', 'AY', 1, 3),
    line: null,
    minimumBar: '6.5',
    referenceBar: '7.1',
  },
  {
    id: 'rmp-process',
    label: 'RMP Process (Crusher)',
    prefix: 'D34',
    vessel: 'D34-PV1',
    compressors: tags('D34', 'CX', 1, 2),
    dryers: tags('D34', 'AY', 1, 2),
    line: null,
    minimumBar: '6.5',
    referenceBar: '7.5',
  },
  {
    id: 'jetty-process',
    label: 'Jetty Proses',
    prefix: 'D38',
    vessel: 'D38-PV1',
    compressors: [...tags('D38', 'CX', 1, 2), ...tags('D38', 'CP', 3, 4)],
    dryers: tags('D38', 'AY', 1, 2),
    line: null,
    minimumBar: '6.5',
    referenceBar: '7.2',
  },
  {
    id: 'raw-silo-talavera',
    label: 'Raw Silo Talavera',
    prefix: 'D31',
    vessel: 'D31-PV10',
    compressors: tags('D31', 'CX', 9, 10, 2),
    dryers: tags('D31', 'AY', 9, 10, 2),
    line: null,
    minimumBar: '6.5',
    referenceBar: '7.9',
  },
  {
    id: 'cement-silo-talavera',
    label: 'Cement Silo Talavera',
    prefix: 'D33',
    vessel: 'D33-PV10',
    compressors: tags('D33', 'CX', 4, 5, 2),
    dryers: tags('D33', 'AY', 4, 5, 2),
    line: null,
    minimumBar: '6.5',
    referenceBar: '7.7',
  },
];
export const casArea = (id: string) => casAreas.find((a) => a.id === id);
/** Tag SEC dinormalisasi untuk keunikan; tampilan tetap memakai ejaan asli (nol di depan dipertahankan). */
export const normalizeSec = (value: string) => value.trim().toUpperCase().replace(/\s+/g, '');

// ---------- Role, grant dan izin ----------

export const casRoles = ['viewer', 'inspector', 'admin'] as const;
export type CasRole = (typeof casRoles)[number];
export const isCasRole = (value: unknown): value is CasRole =>
  typeof value === 'string' && (casRoles as readonly string[]).includes(value);
/** `areas: 'all'` berarti semua area, termasuk area yang ditambahkan nanti. */
export type CompressedAirGrant = { appId: 'compressed-air'; role: CasRole; areas: CasAreaId[] | 'all' };

export const casRoleLabels: Record<CasRole, string> = {
  viewer: 'Viewer',
  inspector: 'Inspector',
  admin: 'Admin',
};
export const casRoleDescriptions: Record<CasRole, string> = {
  viewer: 'Membaca inspeksi, breakdown, dan riwayat pada area yang diberikan.',
  inspector: 'Mengisi Daily Inspection, melaporkan dan menyelesaikan breakdown, serta menambah progres.',
  admin: 'Seluruh hak Inspector, ditambah koreksi inspeksi, master aset, dan audit.',
};

export type CasAction = 'read' | 'inspect' | 'progress' | 'watch' | 'correct' | 'manage' | 'audit';
const casPermissions: Record<CasAction, readonly CasRole[]> = {
  read: ['viewer', 'inspector', 'admin'],
  inspect: ['inspector', 'admin'],
  progress: ['inspector', 'admin'],
  // Watchlist manual: Inspector dan Admin (asumsi A-06).
  watch: ['inspector', 'admin'],
  correct: ['admin'],
  manage: ['admin'],
  audit: ['admin'],
};

export function casGrant(identity: Identity): CompressedAirGrant | null {
  if (identity.mustChangePassword) return null;
  const grant = identity.grants.find((g) => g.appId === 'compressed-air');
  return grant && isCasRole(grant.role) ? grant : null;
}
export const casRole = (identity: Identity) => casGrant(identity)?.role ?? null;
export function canCas(identity: Identity, action: CasAction) {
  const role = casRole(identity);
  return !!role && Object.hasOwn(casPermissions, action) && casPermissions[action].includes(role);
}
/** Area yang boleh dilihat dan diubah identitas; kosong bila tanpa akses. */
export function casAreaScope(identity: Identity): CasAreaId[] {
  const grant = casGrant(identity);
  if (!grant) return [];
  return grant.areas === 'all' ? [...casAreaIds] : casAreaIds.filter((id) => grant.areas.includes(id));
}
export const canCasArea = (identity: Identity, areaId: string) =>
  (casAreaScope(identity) as string[]).includes(areaId);

/** Validasi bentuk area pada grant (Portal admin). */
export function validCasGrantAreas(value: unknown): value is CasAreaId[] | 'all' {
  if (value === 'all') return true;
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(isCasAreaId) &&
    new Set(value).size === value.length
  );
}

export type CasNavItem = { key: string; label: string; href: string };
const navigation: { key: string; label: string; path: string; action: CasAction }[] = [
  { key: 'dashboard', label: 'Dashboard', path: '', action: 'read' },
  { key: 'inspection', label: 'Daily Inspection', path: '/inspection', action: 'read' },
  { key: 'breakdowns', label: 'Breakdown', path: '/breakdowns', action: 'read' },
  { key: 'watchlist', label: 'Watchlist', path: '/watchlist', action: 'read' },
  { key: 'history', label: 'History', path: '/history', action: 'read' },
  { key: 'master', label: 'Master aset', path: '/master', action: 'manage' },
  { key: 'imports', label: 'Impor data', path: '/imports', action: 'manage' },
  { key: 'audit', label: 'Audit', path: '/audit', action: 'audit' },
];
/** Kelompok aksi untuk filter halaman Audit (audit UX AU-01); prefix = awalan kode aksi. */
export const casAuditGroups = {
  inspection: { label: 'Inspeksi dan koreksi', prefixes: ['inspection.'] },
  breakdown: { label: 'Breakdown', prefixes: ['breakdown.'] },
  watch: { label: 'Watchlist', prefixes: ['watch.'] },
  master: {
    label: 'Master aset dan threshold',
    prefixes: ['equipment.', 'relationship.', 'meter_event.', 'threshold.'],
  },
  import: { label: 'Impor data', prefixes: ['import.'] },
  export: { label: 'Export', prefixes: ['export.'] },
  denied: { label: 'Mutasi ditolak', prefixes: ['mutation.denied'] },
} as const;
export type CasAuditGroup = keyof typeof casAuditGroups;
export function casNavigation(identity: Identity): CasNavItem[] {
  return navigation
    .filter((n) => canCas(identity, n.action))
    .map(({ key, label, path }) => ({ key, label, href: '/compressed-air' + path }));
}

// ---------- Status dan nilai inspeksi ----------

export const casEquipmentKinds = ['compressor', 'dryer', 'vessel'] as const;
export type CasEquipmentKind = (typeof casEquipmentKinds)[number];
export const casKindLabels: Record<CasEquipmentKind, string> = {
  compressor: 'Kompresor',
  dryer: 'Air dryer',
  vessel: 'Pressure vessel',
};
export const compressorStatuses = ['load', 'unload', 'standby', 'breakdown'] as const;
export type CompressorStatus = (typeof compressorStatuses)[number];
export const dryerStatuses = ['load', 'no-load', 'breakdown'] as const;
export type DryerStatus = (typeof dryerStatuses)[number];
export type CasStatus = CompressorStatus | DryerStatus;
export const condensateValues = ['normal', 'abnormal', 'na'] as const;
export type Condensate = (typeof condensateValues)[number];
export const casStatusLabels: Record<CasStatus, string> = {
  load: 'Load',
  unload: 'Unload',
  standby: 'Standby',
  'no-load': 'No Load',
  breakdown: 'Breakdown',
};
export const condensateLabels: Record<Condensate, string> = {
  normal: 'Normal',
  abnormal: 'Abnormal',
  na: 'N/A',
};
export const statusesFor = (kind: CasEquipmentKind): readonly CasStatus[] =>
  kind === 'compressor' ? compressorStatuses : kind === 'dryer' ? dryerStatuses : [];

const DECIMAL = /^-?\d{1,7}(\.\d{1,3})?$/;
/** Angka desimal dari isian (koma diterima); null bila kosong atau tidak valid. Kosong tidak pernah menjadi 0. */
export function casNumber(value: string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const text = value.trim().replace(',', '.');
  return DECIMAL.test(text) ? Number(text) : null;
}
/** Bentuk desimal kanonik untuk disimpan (`'8.30'` → `'8.3'`); null bila kosong. */
export function casDecimal(value: string | null | undefined): string | null {
  const n = casNumber(value);
  return n === null ? null : String(n);
}
const thousandths = (n: number) => Math.round(n * 1000);
/** PRD CAS-PV-002: LOW hanya bila aktual < minimum; sama dengan minimum tetap AT/ABOVE MIN. */
export function classifyPressure(actual: string | number, minimum: string | number): 'low' | 'ok' {
  const a = typeof actual === 'number' ? actual : casNumber(actual);
  const m = typeof minimum === 'number' ? minimum : casNumber(minimum);
  if (a === null || m === null) throw new Error('Tekanan tidak valid.');
  return thousandths(a) < thousandths(m) ? 'low' : 'ok';
}
/** Selisih aktual − minimum dalam bar, dibulatkan 3 desimal. */
export const pressureMargin = (actual: number, minimum: number) =>
  (thousandths(actual) - thousandths(minimum)) / 1000;

const text = (max: number) => z.string().max(max).nullable().optional();
const numeric = z.string().max(16).nullable().optional();
const line = z.enum(['run', 'stop']).nullable().optional();

/** Isian satu aset. Dipakai untuk draft (boleh belum lengkap) dan submit (divalidasi `validateInspection`). */
export const casEntrySchema = z
  .object({
    status: z.string().max(16).nullable().optional(),
    elementOutletC: numeric,
    outputC: numeric,
    runningHours: numeric,
    pdpC: numeric,
    inletC: numeric,
    outletC: numeric,
    condensate: z.string().max(8).nullable().optional(),
    remarks: text(500),
    /** Breakdown baru: alasan, PIC, tindakan/rencana dan waktu mulai (ISO, opsional). */
    breakdown: z
      .object({
        reason: text(500),
        pic: text(100),
        action: text(500),
        startedAt: z.string().max(40).nullable().optional(),
      })
      .strict()
      .nullable()
      .optional(),
    /** Untuk aset dengan breakdown aktif: `true` berarti Solved pada inspeksi ini. */
    resolve: z.boolean().optional(),
    resolution: z
      .object({
        action: text(500),
        resolvedBy: text(100),
        resolvedAt: z.string().max(40).nullable().optional(),
      })
      .strict()
      .nullable()
      .optional(),
  })
  .strict();
export type CasEntry = z.infer<typeof casEntrySchema>;
export const casValuesSchema = z
  .object({
    pressureBar: numeric,
    line: z.object({ rawMill: line, coolingTower: line, flow: numeric }).strict().nullable().optional(),
    measuredAt: z.string().max(40).nullable().optional(),
    entries: z.record(z.string().max(36), casEntrySchema),
  })
  .strict();
export type CasValues = z.infer<typeof casValuesSchema>;
export const emptyCasValues = (): CasValues => ({ pressureBar: '', line: null, entries: {} });

export type CasRosterItem = {
  id: string;
  sec: string;
  kind: CasEquipmentKind;
  /** Breakdown aktif pada tanggal sesi (carry-forward), bila ada. */
  activeBreakdown?: { id: string; startedAt: string } | null;
};
export type CasIssue = { field: string; message: string };
export type CasValidation = {
  issues: CasIssue[];
  /** Unit wajib: PV, konteks RMK (bila ada) dan setiap CX/CP dan AY. */
  required: number;
  complete: number;
};

const has = (v: string | null | undefined) => typeof v === 'string' && v.trim() !== '';
/** Rentang nilai ukur yang diterima (inspeksi dan impor legacy). */
export const casRanges = {
  pressureBar: [0, 100],
  temperature: [-100, 400],
  runningHours: [0, 9_999_999],
  flow: [0, 9_999_999],
} as const;
function numberField(
  issues: CasIssue[],
  field: string,
  label: string,
  value: string | null | undefined,
  required: boolean,
  [min, max]: readonly [number, number],
) {
  if (!has(value)) {
    if (required) issues.push({ field, message: `${label} wajib diisi.` });
    return;
  }
  const n = casNumber(value);
  if (n === null) issues.push({ field, message: `${label} harus angka, maksimal 3 desimal.` });
  else if (n < min || n > max) issues.push({ field, message: `${label} harus antara ${min} dan ${max}.` });
}
function isoField(issues: CasIssue[], field: string, label: string, value: string | null | undefined) {
  if (!has(value)) return;
  if (!Number.isFinite(new Date(value!).getTime())) issues.push({ field, message: `${label} tidak valid.` });
}

/**
 * Validasi isian inspeksi sesuai matriks PRD §7 (usulan A-02). Isian yang tidak berlaku untuk status
 * diabaikan saat disimpan (lihat `normalizeEntry`), bukan ditolak.
 */
export function validateInspection(
  area: Pick<CasAreaDefinition, 'line'>,
  roster: CasRosterItem[],
  values: CasValues,
  originalImport?: CasValues | null,
): CasValidation {
  const issues: CasIssue[] = [];
  let required = 1,
    complete = 0;
  const before = () => issues.length;
  let mark = before();
  numberField(issues, 'pressureBar', 'Tekanan PV', values.pressureBar, true, casRanges.pressureBar);
  if (issues.length === mark) complete++;
  if (area.line) {
    required++;
    mark = before();
    const l = values.line ?? {};
    if (!l.rawMill)
      issues.push({ field: 'line.rawMill', message: `Status Raw Mill ${area.line} wajib dipilih.` });
    if (!l.coolingTower)
      issues.push({
        field: 'line.coolingTower',
        message: `Status Cooling Tower ${area.line} wajib dipilih.`,
      });
    numberField(issues, 'line.flow', 'Flow Cooling Tower', l.flow, true, casRanges.flow);
    if (issues.length === mark) complete++;
  }
  for (const item of roster) {
    if (item.kind === 'vessel') continue;
    required++;
    mark = before();
    entryIssues(issues, item, values.entries[item.id] ?? {});
    if (issues.length === mark) complete++;
  }
  isoField(issues, 'measuredAt', 'Waktu inspeksi', values.measuredAt);
  if (originalImport && issues.length) {
    const originalIssues = validateInspection(area, roster, originalImport).issues;
    const blank = (record: CasValues, field: string) => {
      const value = field
        .split('.')
        .reduce<unknown>(
          (part, key) =>
            part && typeof part === 'object' ? (part as Record<string, unknown>)[key] : undefined,
          record,
        );
      return value == null || (typeof value === 'string' && value.trim() === '');
    };
    const gaps = new Set(
      originalIssues.filter((issue) => blank(originalImport, issue.field)).map((issue) => issue.field),
    );
    return {
      required,
      complete,
      issues: issues.filter((issue) => !gaps.has(issue.field) || !blank(values, issue.field)),
    };
  }
  return { issues, required, complete };
}

/** Status efektif yang akan disimpan untuk aset; breakdown aktif tanpa Solved tetap Breakdown. */
export function effectiveStatus(item: CasRosterItem, entry: CasEntry): string | null {
  if (item.activeBreakdown && !entry.resolve) return 'breakdown';
  return entry.status ?? null;
}

function entryIssues(issues: CasIssue[], item: CasRosterItem, entry: CasEntry) {
  const f = (name: string) => `entries.${item.id}.${name}`;
  const label = item.sec;
  if (item.activeBreakdown) {
    // Carry-forward: tanpa Solved, aset dihitung lengkap tanpa bacaan baru (CAS-BD-002).
    if (!entry.resolve) return;
    const r = entry.resolution ?? {};
    if (!has(r.action))
      issues.push({ field: f('resolution.action'), message: `${label}: tindakan perbaikan wajib diisi.` });
    if (!has(r.resolvedBy))
      issues.push({ field: f('resolution.resolvedBy'), message: `${label}: penanggung jawab wajib diisi.` });
    if (!has(r.resolvedAt))
      issues.push({ field: f('resolution.resolvedAt'), message: `${label}: waktu selesai wajib diisi.` });
    else isoField(issues, f('resolution.resolvedAt'), `${label}: waktu selesai`, r.resolvedAt);
    if (entry.status === 'breakdown') {
      issues.push({ field: f('status'), message: `${label}: pilih status operasi baru setelah Solved.` });
      return;
    }
  }
  const status = entry.status;
  if (!status || !statusesFor(item.kind).includes(status as CasStatus)) {
    issues.push({ field: f('status'), message: `${label}: status wajib dipilih.` });
    return;
  }
  if (status === 'breakdown') {
    const b = entry.breakdown ?? {};
    if (!has(b.reason))
      issues.push({ field: f('breakdown.reason'), message: `${label}: alasan breakdown wajib diisi.` });
    if (!has(b.pic)) issues.push({ field: f('breakdown.pic'), message: `${label}: PIC wajib diisi.` });
    isoField(issues, f('breakdown.startedAt'), `${label}: waktu mulai`, b.startedAt);
    numberField(
      issues,
      f('runningHours'),
      `${label}: running hours`,
      entry.runningHours,
      false,
      casRanges.runningHours,
    );
    condensateField(issues, f('condensate'), label, entry.condensate, false);
    return;
  }
  const t = casRanges.temperature;
  if (item.kind === 'compressor') {
    const operating = status === 'load' || status === 'unload';
    numberField(issues, f('elementOutletC'), `${label}: Element Outlet`, entry.elementOutletC, operating, t);
    numberField(issues, f('outputC'), `${label}: Output CX`, entry.outputC, operating, t);
    numberField(
      issues,
      f('runningHours'),
      `${label}: running hours`,
      entry.runningHours,
      operating,
      casRanges.runningHours,
    );
  } else {
    const operating = status === 'load';
    numberField(issues, f('pdpC'), `${label}: PDP`, entry.pdpC, operating, t);
    numberField(issues, f('inletC'), `${label}: inlet`, entry.inletC, operating, t);
    numberField(issues, f('outletC'), `${label}: outlet`, entry.outletC, operating, t);
  }
  condensateField(issues, f('condensate'), label, entry.condensate, true);
}
function condensateField(
  issues: CasIssue[],
  field: string,
  label: string,
  value: string | null | undefined,
  required: boolean,
) {
  if (!value) {
    if (required) issues.push({ field, message: `${label}: condensate wajib dipilih.` });
    return;
  }
  if (!(condensateValues as readonly string[]).includes(value))
    issues.push({ field, message: `${label}: condensate tidak valid.` });
}

/** Field ukur yang berlaku untuk jenis dan status; field lain dibuang saat submit. */
export function applicableFields(kind: CasEquipmentKind, status: string | null) {
  if (status === 'breakdown') return ['runningHours', 'condensate'] as const;
  if (kind === 'compressor') return ['elementOutletC', 'outputC', 'runningHours', 'condensate'] as const;
  if (kind === 'dryer') return ['pdpC', 'inletC', 'outletC', 'condensate'] as const;
  return [] as const;
}

// ---------- Tanggal bisnis WIB ----------

const WIB_MS = 7 * 3_600_000;
/** Tanggal bisnis WIB `YYYY-MM-DD` dari waktu UTC (PRD CAS-AU-002). */
export const wibDate = (at: Date | number | string = Date.now()) =>
  new Date(new Date(at).getTime() + WIB_MS).toISOString().slice(0, 10);
/** Rentang UTC [awal, akhir) satu tanggal WIB. */
export function wibDayRange(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Tanggal harus YYYY-MM-DD.');
  const start = new Date(`${date}T00:00:00+07:00`);
  if (!Number.isFinite(start.getTime()) || wibDate(start) !== date) throw new Error('Tanggal tidak valid.');
  return { start, end: new Date(start.getTime() + 86_400_000) };
}
