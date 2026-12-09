// Impor export Google Form lama "Utilitas Kompresor dan Dryer" (PRD CAS-MI-001/002). Modul murni:
// membaca CSV lalu menyusun rencana impor terhadap master dan kondisi DB yang dimuat `imports.ts`.
import {
  AppError,
  applicableFields,
  casAreas,
  casNumber,
  casRanges,
  normalizeSec,
  parseCsv,
  wibDate,
  wibDayRange,
  type CasEquipmentKind,
} from '@plant/contracts';

export const UNRECORDED = 'Tidak tercatat (impor)';

/** Header dicocokkan tanpa satuan dan tanda: `°` di export lama sudah rusak menjadi U+FFFD. */
export const headerKey = (h: string) =>
  h
    .replace(/\([^)]*\)/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9.]/g, '');

const COLUMNS: Record<string, string> = {
  timestamp: 'timestamp',
  date: 'date',
  kompresor: 'sec',
  statuskompressor: 'status',
  statuskompresor: 'status',
  tempelementoutletkompresor: 'elementOutletC',
  outputcx: 'outputC',
  runninghour: 'runningHours',
  runninghours: 'runningHours',
  condensate: 'condensate',
  statusdryer: 'dryerStatus',
  pdp: 'pdpC',
  pipainlet: 'inletC',
  pipaoutlet: 'outletC',
  responsibilitybreakdown: 'pic',
  reasonbreakdown: 'reason',
  actionperbaikan: 'action',
  'flowcoolingtowertq.1': 'flow1',
  'rawmilltq.1': 'rawMill1',
  'coolingtowertq.1': 'coolingTower1',
  'flowcoolingtowertq.2': 'flow2',
  'rawmilltq.2': 'rawMill2',
  'coolingtowertq.2': 'coolingTower2',
  ...Object.fromEntries(casAreas.map((a) => ['pressure' + headerKey(a.vessel), 'pv:' + a.vessel])),
};
const REQUIRED = { date: 'Date', sec: 'Kompresor', status: 'Status Kompressor' };

const lookup = (map: Record<string, string>, value: string | null) =>
  value === null ? undefined : map[value.toLowerCase().replace(/\s+/g, ' ')];
const COMPRESSOR: Record<string, string> = {
  load: 'load',
  unload: 'unload',
  standby: 'standby',
  breakdown: 'breakdown',
};
const DRYER: Record<string, string> = { load: 'load', 'no load': 'no-load', breakdown: 'breakdown' };
const CONDENSATE: Record<string, string> = { normal: 'normal', abnormal: 'abnormal', 'n/a': 'na' };
const RUN: Record<string, string> = { run: 'run', stop: 'stop' };

type LineValues = { flow: string | null; rawMill: string | null; coolingTower: string | null };
export type LegacyRow = {
  /** Nomor baris di sheet (header = baris 1). */
  rowNo: number;
  date: string | null;
  measuredAt: Date | null;
  sec: string | null;
  status: string | null;
  compressor: {
    elementOutletC: string | null;
    outputC: string | null;
    runningHours: string | null;
    condensate: string | null;
  };
  dryer: { status: string; pdpC: string | null; inletC: string | null; outletC: string | null } | null;
  breakdown: { reason: string | null; pic: string | null; action: string | null };
  lines: Partial<Record<1 | 2, LineValues>>;
  /** Tekanan per tag PV (ejaan `casAreas`). */
  pressures: Record<string, string>;
  /** Isi baris tanpa Timestamp, untuk mengenali baris ganda yang identik. */
  fingerprint: string;
  /** Galat yang membuat baris dikarantina. */
  errors: string[];
  /** Peringatan: nilai yang tidak diimpor atau jam yang diperkirakan. */
  warnings: string[];
  raw: Record<string, string>;
};

const blank = (v: string | undefined) => {
  const t = (v ?? '').trim();
  return t === '' || t === '-' ? null : t;
};
const DMY = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
function dmy(value: string | null) {
  const m = value ? DMY.exec(value) : null;
  if (!m) return null;
  const date = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  try {
    wibDayRange(date);
  } catch {
    return null;
  }
  if (m[4] === undefined) return { date, at: null };
  const at = new Date(`${date}T${m[4].padStart(2, '0')}:${m[5]}:${m[6] ?? '00'}+07:00`);
  return { date, at: Number.isFinite(at.getTime()) ? at : null };
}

/**
 * Baca CSV export (Google Sheets → Unduh → CSV). Satu baris = satu kompresor pada satu tanggal.
 * `-` dan kosong menjadi null, tidak pernah 0; nilai di luar `casRanges` dibuang dengan peringatan.
 */
export function readLegacyCsv(text: string) {
  let records: Record<string, string>[];
  try {
    records = parseCsv(text);
  } catch (e) {
    throw new AppError(400, (e as Error).message, 'IMPORT_INVALID');
  }
  if (!records.length) throw new AppError(400, 'File tidak berisi baris data.', 'IMPORT_INVALID');
  const headers = Object.keys(records[0]);
  const field = new Map<string, string>();
  const unknownColumns: string[] = [];
  for (const h of headers) {
    const f = COLUMNS[headerKey(h)];
    if (f && ![...field.values()].includes(f)) field.set(h, f);
    else if (records.some((r) => blank(r[h]) !== null)) unknownColumns.push(h);
  }
  const missing = Object.entries(REQUIRED)
    .filter(([f]) => ![...field.values()].includes(f))
    .map(([, label]) => label);
  if (missing.length)
    throw new AppError(400, `Kolom wajib tidak ditemukan: ${missing.join(', ')}.`, 'IMPORT_INVALID');

  const rows = records.map((record, i): LegacyRow => {
    const v: Record<string, string | null> = {};
    for (const [h, f] of field) v[f] = blank(record[h]);
    const errors: string[] = [],
      warnings: string[] = [];
    const measure = (key: string, label: string, [min, max]: readonly [number, number]) => {
      const raw = v[key] ?? null;
      if (raw === null) return null;
      const n = casNumber(raw);
      if (n !== null && n >= min && n <= max) return String(n);
      warnings.push(`${label} "${raw}" bukan angka atau di luar ${min}–${max}; tidak diimpor.`);
      return null;
    };
    const choice = (key: string, label: string, map: Record<string, string>) => {
      const raw = v[key] ?? null;
      const value = lookup(map, raw);
      if (raw !== null && !value) warnings.push(`${label} "${raw}" tidak dikenal; tidak diimpor.`);
      return value ?? null;
    };
    const clip = (key: string, max: number) => v[key]?.slice(0, max) ?? null;
    const t = casRanges.temperature;

    const date = dmy(v.date)?.date ?? null;
    if (!date) errors.push(`Tanggal "${v.date ?? ''}" harus berformat dd/mm/yyyy.`);
    let measuredAt: Date | null = null;
    if (date) {
      const stamp = dmy(v.timestamp ?? null)?.at;
      if (stamp && wibDate(stamp) === date) measuredAt = stamp;
      else {
        measuredAt = new Date(`${date}T12:00:00+07:00`);
        warnings.push('Jam tidak tercatat (Timestamp kosong atau beda tanggal); dipakai 12.00 WIB.');
      }
    }
    const sec = v.sec ? normalizeSec(v.sec) : null;
    if (!sec) errors.push('Kolom Kompresor kosong.');
    const status = lookup(COMPRESSOR, v.status) ?? null;
    if (!status) errors.push(`Status kompresor "${v.status ?? ''}" tidak dikenal.`);

    const dryerStatus = choice('dryerStatus', 'Status dryer', DRYER);
    const lines: LegacyRow['lines'] = {};
    for (const n of [1, 2] as const) {
      const line = {
        flow: measure(`flow${n}`, `Flow Cooling Tower TQ.${n}`, casRanges.flow),
        rawMill: choice(`rawMill${n}`, `Raw Mill TQ.${n}`, RUN),
        coolingTower: choice(`coolingTower${n}`, `Cooling Tower TQ.${n}`, RUN),
      };
      if (line.flow !== null || line.rawMill || line.coolingTower) lines[n] = line;
    }
    const pressures: Record<string, string> = {};
    for (const a of casAreas) {
      const bar = measure('pv:' + a.vessel, `Tekanan ${a.vessel}`, casRanges.pressureBar);
      if (bar !== null) pressures[a.vessel] = bar;
    }
    return {
      rowNo: i + 2,
      date,
      measuredAt,
      sec,
      status,
      compressor: {
        elementOutletC: measure('elementOutletC', 'Element Outlet', t),
        outputC: measure('outputC', 'Output CX', t),
        runningHours: measure('runningHours', 'Running hour', casRanges.runningHours),
        condensate: choice('condensate', 'Condensate', CONDENSATE),
      },
      dryer: dryerStatus
        ? {
            status: dryerStatus,
            pdpC: measure('pdpC', 'PDP', t),
            inletC: measure('inletC', 'Pipa inlet', t),
            outletC: measure('outletC', 'Pipa outlet', t),
          }
        : null,
      breakdown: { reason: clip('reason', 500), pic: clip('pic', 100), action: clip('action', 500) },
      lines,
      pressures,
      fingerprint: JSON.stringify(
        Object.entries(record)
          .filter(([h]) => field.get(h) !== 'timestamp')
          .map(([, x]) => x.trim()),
      ),
      errors,
      warnings,
      raw: record,
    };
  });
  return { rows, unknownColumns };
}

// ---------- Rencana impor ----------

export type LegacyUnit = {
  id: string;
  sec: string;
  displaySec: string;
  kind: string;
  areaId: string;
  effectiveFrom: string;
  retiredOn: string | null;
};
export type LegacyContext = {
  /** Tanggal WIB hari ini; tanggal sesudahnya ditolak. */
  today: string;
  units: LegacyUnit[];
  /** Relasi kompresor → dryer (`cas_relationships`). */
  links: { compressorId: string; dryerId: string; effectiveFrom: string; endedOn: string | null }[];
  /** Sesi live (draft atau submitted), termasuk hasil impor sebelumnya. */
  sessions: { areaId: string; date: string }[];
  /** Event breakdown yang sudah ada. */
  events: { equipmentId: string; startedAt: Date; endedAt: Date | null }[];
};
export type PlannedReading = {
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
  measuredAt: Date;
  /** Indeks ke `runs`: bacaan Breakdown dan bacaan yang menutupnya. */
  run: number | null;
};
export type PlannedSession = {
  key: string;
  areaId: string;
  date: string;
  measuredAt: Date;
  rawMill: string | null;
  coolingTower: string | null;
  flow: string | null;
  readings: PlannedReading[];
};
export type PlannedRun = {
  equipmentId: string;
  areaId: string;
  sec: string;
  startedAt: Date;
  /** Waktu bacaan non-breakdown berikutnya (perkiraan); null = masih aktif. */
  endedAt: Date | null;
  reason: string;
  pic: string;
  action: string | null;
  opened: string;
  closed: string | null;
};
export type QuarantineItem = {
  rowNos: number[];
  date: string | null;
  sec: string | null;
  part: 'baris' | 'dryer' | 'pv' | 'rmk' | 'breakdown';
  reason: string;
};
export type RowDisposition = 'ready' | 'warning' | 'quarantined' | 'merged';
export type RowOutcome = {
  rowNo: number;
  disposition: RowDisposition;
  issues: string[];
  equipmentId: string | null;
  date: string | null;
  session: string | null;
};
export type LegacyPlan = ReturnType<typeof planLegacyImport>;

type Item = {
  unit: LegacyUnit;
  date: string;
  measuredAt: Date;
  status: string;
  values: Record<string, string | null>;
  breakdown: LegacyRow['breakdown'];
  rowNo: number;
  part: 'baris' | 'dryer';
  run: number | null;
};
const sessionKey = (areaId: string, date: string) => `${areaId}|${date}`;
function groupBy<T>(list: T[], key: (x: T) => string) {
  const map = new Map<string, T[]>();
  for (const x of list) map.get(key(x))?.push(x) ?? map.set(key(x), [x]);
  return map;
}

/**
 * Susun sesi, bacaan, event breakdown dan karantina. Data live tidak pernah ditimpa: area+tanggal yang
 * sudah punya sesi, dan run yang bertabrakan dengan event yang ada, dikarantina beserta alasannya.
 */
export function planLegacyImport(rows: LegacyRow[], ctx: LegacyContext) {
  const bySec = new Map(ctx.units.map((u) => [u.sec, u]));
  const byId = new Map(ctx.units.map((u) => [u.id, u]));
  const live = new Set(ctx.sessions.map((s) => sessionKey(s.areaId, s.date)));
  const lastLive = new Map<string, string>();
  for (const s of ctx.sessions) if ((lastLive.get(s.areaId) ?? '') < s.date) lastLive.set(s.areaId, s.date);
  const activeOn = (u: LegacyUnit, date: string) =>
    u.effectiveFrom <= date && (!u.retiredOn || u.retiredOn > date);

  const outcome = new Map(
    rows.map((r) => [
      r.rowNo,
      {
        rowNo: r.rowNo,
        disposition: 'ready' as RowDisposition,
        issues: [...r.warnings],
        equipmentId: null as string | null,
        date: r.date,
        session: null as string | null,
      },
    ]),
  );
  const quarantine: QuarantineItem[] = [];
  const reject = (
    rowNos: number[],
    reason: string,
    part: QuarantineItem['part'],
    whole: boolean,
    date: string | null,
    sec: string | null,
  ) => {
    quarantine.push({ rowNos, date, sec, part, reason });
    for (const n of rowNos) {
      const o = outcome.get(n)!;
      o.issues.push(reason);
      if (whole) o.disposition = 'quarantined';
    }
  };

  // 1. Tanggal, status, tag dan roster; area+tanggal live tidak disentuh.
  const candidates: { row: LegacyRow; unit: LegacyUnit }[] = [];
  for (const row of rows) {
    const no = [row.rowNo];
    if (row.errors.length) {
      reject(no, row.errors.join(' '), 'baris', true, row.date, row.sec);
      continue;
    }
    const unit = bySec.get(row.sec!);
    if (row.date! > ctx.today) reject(no, 'Tanggal belum berjalan.', 'baris', true, row.date, row.sec);
    else if (!unit || unit.kind !== 'compressor')
      reject(no, `Tag ${row.sec} tidak ada di master kompresor.`, 'baris', true, row.date, row.sec);
    else if (!activeOn(unit, row.date!))
      reject(
        no,
        `${unit.displaySec} tidak aktif di roster pada tanggal ini.`,
        'baris',
        true,
        row.date,
        row.sec,
      );
    else if (live.has(sessionKey(unit.areaId, row.date!)))
      reject(no, 'Area sudah punya inspeksi live pada tanggal ini.', 'baris', true, row.date, row.sec);
    else candidates.push({ row, unit });
  }

  // 2. Tag+tanggal ganda: yang identik digabung, yang berbeda dikarantina semuanya.
  const items: Item[] = [];
  for (const group of groupBy(candidates, (c) => sessionKey(c.unit.id, c.row.date!)).values()) {
    const [{ row, unit }, ...rest] = group;
    if (rest.some((c) => c.row.fingerprint !== row.fingerprint)) {
      const reason = `${unit.displaySec} tercatat ${group.length} kali pada tanggal ini dengan nilai berbeda.`;
      reject(
        group.map((c) => c.row.rowNo),
        reason,
        'baris',
        true,
        row.date,
        unit.sec,
      );
      continue;
    }
    for (const c of rest) {
      const o = outcome.get(c.row.rowNo)!;
      o.disposition = 'merged';
      o.issues.push(`Sama dengan baris ${row.rowNo}; digabung.`);
    }
    outcome.get(row.rowNo)!.equipmentId = unit.id;
    const base = { date: row.date!, measuredAt: row.measuredAt!, breakdown: row.breakdown, rowNo: row.rowNo };
    items.push({ ...base, unit, status: row.status!, values: row.compressor, part: 'baris', run: null });
    if (!row.dryer) continue;
    // 3. Data dryer tanpa tag: masuk ke dryer dari tepat satu relasi aktif kompresor itu.
    const links = ctx.links.filter(
      (l) =>
        l.compressorId === unit.id && l.effectiveFrom <= row.date! && (!l.endedOn || l.endedOn > row.date!),
    );
    const dryer = links.length === 1 ? byId.get(links[0].dryerId) : undefined;
    const { status, ...values } = row.dryer;
    let problem: string | null = null;
    if (links.length !== 1)
      problem = `Data dryer tidak diimpor: ${unit.displaySec} tidak punya tepat satu relasi dryer aktif.`;
    else if (!dryer || !activeOn(dryer, row.date!))
      problem = 'Data dryer tidak diimpor: dryer relasi tidak aktif di roster.';
    else if (live.has(sessionKey(dryer.areaId, row.date!)))
      problem = 'Data dryer tidak diimpor: area dryer sudah punya inspeksi live.';
    if (problem) reject([row.rowNo], problem, 'dryer', false, row.date, unit.sec);
    else items.push({ ...base, unit: dryer!, status, values, part: 'dryer', run: null });
  }
  // Dua kompresor yang berbagi dryer: nilai dryer harus sama.
  for (const group of groupBy(
    items.filter((i) => i.part === 'dryer'),
    (i) => sessionKey(i.unit.id, i.date),
  ).values()) {
    if (group.length < 2) continue;
    const same = group.every(
      (i) => JSON.stringify([i.status, i.values]) === JSON.stringify([group[0].status, group[0].values]),
    );
    for (const i of same ? group.slice(1) : group) items.splice(items.indexOf(i), 1);
    if (!same)
      reject(
        group.map((i) => i.rowNo),
        `Data dryer ${group[0].unit.displaySec} berbeda antar-kompresor pada tanggal ini.`,
        'dryer',
        false,
        group[0].date,
        group[0].unit.sec,
      );
  }

  // 4. Rangkaian Breakdown per unit menjadi satu event; tanggal tanpa baris tidak memutusnya.
  const runs: PlannedRun[] = [];
  for (const list of groupBy(items, (i) => i.unit.id).values()) {
    list.sort((a, b) => (a.date < b.date ? -1 : 1));
    for (let i = 0; i < list.length;) {
      if (list[i].status !== 'breakdown') {
        i++;
        continue;
      }
      let j = i;
      while (j < list.length && list[j].status === 'breakdown') j++;
      const members = list.slice(i, j),
        close = list[j] ?? null;
      const [first] = members,
        unit = first.unit;
      const startedAt = first.measuredAt,
        endedAt = close?.measuredAt ?? null;
      const clash = ctx.events.some(
        (e) =>
          e.equipmentId === unit.id &&
          startedAt < (e.endedAt ?? new Date(8.64e15)) &&
          (endedAt ?? new Date(8.64e15)) > e.startedAt,
      );
      const stale = !close && (lastLive.get(unit.areaId) ?? '') > members[members.length - 1].date;
      if (clash || stale) {
        for (const m of members) items.splice(items.indexOf(m), 1);
        const reason = clash
          ? `Breakdown ${unit.displaySec} bertabrakan dengan event yang sudah ada.`
          : `Breakdown ${unit.displaySec} masih terbuka, tetapi area sudah punya inspeksi live sesudahnya.`;
        for (const m of members)
          reject(
            [m.rowNo],
            reason,
            m.part === 'baris' ? 'breakdown' : 'dryer',
            m.part === 'baris',
            m.date,
            unit.sec,
          );
      } else {
        const firstOf = (k: keyof LegacyRow['breakdown']) =>
          members.map((m) => m.breakdown[k]).find(Boolean) ?? null;
        for (const m of close ? [...members, close] : members) m.run = runs.length;
        runs.push({
          equipmentId: unit.id,
          areaId: unit.areaId,
          sec: unit.displaySec,
          startedAt,
          endedAt,
          reason: firstOf('reason') ?? UNRECORDED,
          pic: firstOf('pic') ?? UNRECORDED,
          action: firstOf('action'),
          opened: sessionKey(unit.areaId, first.date),
          closed: close ? sessionKey(unit.areaId, close.date) : null,
        });
      }
      i = j;
    }
  }

  // 5. Tekanan PV dan konteks RMK: satu nilai per area+tanggal dari semua baris bertanggal.
  type Scalar = { value: string; rowNos: number[] };
  const collect = (
    map: Map<string, Map<string, number[]>>,
    key: string,
    value: string | null,
    rowNo: number,
  ) => {
    if (value === null) return;
    const values = map.get(key) ?? new Map<string, number[]>();
    values.get(value)?.push(rowNo) ?? values.set(value, [rowNo]);
    map.set(key, values);
  };
  const pv = new Map<string, Map<string, number[]>>(),
    line = new Map<string, Map<string, number[]>>();
  for (const row of rows) {
    if (!row.date || row.date > ctx.today) continue;
    for (const [vessel, bar] of Object.entries(row.pressures))
      collect(pv, `${vessel}|${row.date}`, bar, row.rowNo);
    for (const [n, l] of Object.entries(row.lines))
      for (const k of ['flow', 'rawMill', 'coolingTower'] as const)
        collect(line, `${n}|${row.date}|${k}`, l![k], row.rowNo);
  }
  const single = (
    values: Map<string, number[]>,
    label: string,
    part: 'pv' | 'rmk',
    date: string,
    sec: string | null,
  ): Scalar | null => {
    const rowNos = [...values.values()].flat();
    if (values.size === 1) return { value: [...values.keys()][0], rowNos };
    reject(
      rowNos,
      `${label} berbeda antar-baris (${[...values.keys()].join(' / ')}); tidak diimpor.`,
      part,
      false,
      date,
      sec,
    );
    return null;
  };

  // 6. Sesi per area+tanggal.
  const sessions = new Map<string, PlannedSession>();
  const sessionFor = (areaId: string, date: string) => {
    const key = sessionKey(areaId, date);
    let s = sessions.get(key);
    if (!s) {
      s = {
        key,
        areaId,
        date,
        measuredAt: new Date(`${date}T12:00:00+07:00`),
        rawMill: null,
        coolingTower: null,
        flow: null,
        readings: [],
      };
      sessions.set(key, s);
    }
    return s;
  };
  for (const i of items) {
    const s = sessionFor(i.unit.areaId, i.date);
    const kind = i.unit.kind as CasEquipmentKind;
    const keep = new Set<string>(applicableFields(kind, i.status));
    const value = (k: string) => (keep.has(k) ? (i.values[k] ?? null) : null);
    s.readings.push({
      equipmentId: i.unit.id,
      kind,
      status: i.status,
      pressureBar: null,
      elementOutletC: value('elementOutletC'),
      outputC: value('outputC'),
      runningHours: value('runningHours'),
      pdpC: value('pdpC'),
      inletC: value('inletC'),
      outletC: value('outletC'),
      condensate: value('condensate'),
      measuredAt: i.measuredAt,
      run: i.run,
    });
    if (i.part === 'baris') outcome.get(i.rowNo)!.session = s.key;
  }
  for (const s of sessions.values())
    s.measuredAt = new Date(Math.min(...s.readings.map((r) => r.measuredAt.getTime())));
  for (const [key, values] of line) {
    const [n, date, k] = key.split('|');
    const area = casAreas.find((a) => a.line === Number(n))!;
    const label = { flow: 'Flow Cooling Tower', rawMill: 'Raw Mill', coolingTower: 'Cooling Tower' }[k]!;
    const result = single(values, `${label} TQ.${n}`, 'rmk', date, null);
    if (!result) continue;
    if (live.has(sessionKey(area.id, date))) {
      reject(
        result.rowNos,
        `${label} TQ.${n} tidak diimpor: area sudah punya inspeksi live.`,
        'rmk',
        false,
        date,
        null,
      );
      continue;
    }
    sessionFor(area.id, date)[k as 'flow' | 'rawMill' | 'coolingTower'] = result.value;
  }
  for (const [key, values] of pv) {
    const [vessel, date] = key.split('|');
    const result = single(values, `Tekanan ${vessel}`, 'pv', date, vessel);
    if (!result) continue;
    const unit = bySec.get(normalizeSec(vessel));
    let problem: string | null = null;
    if (!unit || unit.kind !== 'vessel' || !activeOn(unit, date))
      problem = `${vessel} tidak aktif di master.`;
    else if (live.has(sessionKey(unit.areaId, date))) problem = 'area sudah punya inspeksi live.';
    if (problem) {
      reject(result.rowNos, `Tekanan ${vessel} tidak diimpor: ${problem}`, 'pv', false, date, vessel);
      continue;
    }
    const s = sessionFor(unit!.areaId, date);
    s.readings.push({
      equipmentId: unit!.id,
      kind: 'vessel',
      status: null,
      pressureBar: result.value,
      elementOutletC: null,
      outputC: null,
      runningHours: null,
      pdpC: null,
      inletC: null,
      outletC: null,
      condensate: null,
      measuredAt: s.measuredAt,
      run: null,
    });
  }

  // 7. Hasil per baris dan rekonsiliasi per tanggal.
  const rowsOut: RowOutcome[] = [...outcome.values()].map((o) => ({
    ...o,
    disposition: o.disposition === 'ready' && o.issues.length ? 'warning' : o.disposition,
  }));
  const planned = [...sessions.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
  const sourceByDate = groupBy(
    rows.filter((r) => r.date),
    (r) => r.date!,
  );
  const plansByDate = groupBy(planned, (s) => s.date);
  const runsByDate = groupBy(runs, (r) => wibDate(r.startedAt));
  const quarantineByDate = groupBy(
    rowsOut.filter((o) => o.date && o.disposition === 'quarantined'),
    (o) => o.date!,
  );
  const dates = [...sourceByDate.keys()].sort();
  const reconciliation = dates.map((date) => {
    const source = sourceByDate.get(date)!;
    const inDate = (plansByDate.get(date) ?? []).flatMap((s) => s.readings);
    const vessels = inDate.filter((r) => r.kind === 'vessel').length;
    return {
      date,
      rows: source.length,
      tags: new Set(source.map((r) => r.sec)).size,
      readings: inDate.length - vessels,
      pv: vessels,
      events: runsByDate.get(date)?.length ?? 0,
      quarantined: quarantineByDate.get(date)?.length ?? 0,
    };
  });
  const count = (d: RowDisposition) => rowsOut.filter((o) => o.disposition === d).length;
  return {
    sessions: planned,
    runs,
    quarantine,
    rows: rowsOut,
    reconciliation,
    summary: {
      rows: rows.length,
      ready: count('ready'),
      warning: count('warning'),
      quarantined: count('quarantined'),
      merged: count('merged'),
      sessions: planned.length,
      readings: planned.reduce((n, s) => n + s.readings.length, 0),
      events: runs.length,
      openEvents: runs.filter((r) => !r.endedAt).length,
    },
  };
}
