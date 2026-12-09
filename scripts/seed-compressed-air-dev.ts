// Dummy data Compressed Air Supply untuk menyusun UI/UX Dashboard, trend, History, Breakdown dan Watchlist
// di plant-v2-dev. Deterministik (seed tetap): N hari inspeksi untuk seluruh aset master, dengan pola
// musiman, unit yang memburuk melewati threshold, hari terlewat, koreksi revisi, breakdown aktif/selesai,
// Watchlist dan satu overhaul hour meter. Master aset dan area tidak diubah; threshold hanya ditambah bila belum ada.
//
//   node --env-file=.deploy/dev/host.env --import tsx scripts/seed-compressed-air-dev.ts [--reset]
//
// --reset menghapus seluruh transaksi CAS (sesi, bacaan, breakdown, Watchlist, relasi, meter, audit) dulu.
import { createHash, randomUUID } from 'node:crypto';
import { closeCompressedAirDb, getCompressedAirPool } from '@plant/compressed-air-core';
import { casAreas, normalizeFinding, wibDate } from '@plant/contracts';

const url = process.env.COMPRESSED_AIR_DATABASE_URL ?? '';
if (!url.includes('127.0.0.1:14306/plant_compressed_air'))
  throw Error('Seed dummy hanya untuk plant-v2-dev (127.0.0.1:14306/plant_compressed_air).');

const DAYS = Number(process.env.CAS_SEED_DAYS || 180);
const reset = process.argv.includes('--reset');
const pool = getCompressedAirPool();
const transactional = [
  'cas_readings',
  'cas_session_revisions',
  'cas_breakdown_updates',
  'cas_breakdowns',
  'cas_sessions',
  'cas_watchlist_updates',
  'cas_watchlist',
  'cas_meter_events',
  'cas_relationships',
  'cas_idempotency',
  'cas_audit',
];

// mulberry32: hasil sama setiap kali dijalankan, jadi tampilan UI bisa dibandingkan antar-iterasi.
let state = 0x5eed_ca5;
const random = () => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const between = (min: number, max: number) => min + random() * (max - min);
const noise = (spread: number) => (random() + random() + random() - 1.5) * spread;
const pick = <T>(items: T[]) => items[Math.floor(random() * items.length)];
const fixed = (n: number) => n.toFixed(1);

const inspectors = ['Andi Saputra', 'Budi Hartono', 'Rina Wulandari', 'Dedi Kurniawan'];
const actor = { id: '00000000-0000-4000-8000-00000000ca5d', name: 'Seed Dummy CAS' };
const inspectorId = (name: string) =>
  `00000000-0000-4000-8000-${createHash('sha1').update(name).digest('hex').slice(0, 12)}`;

type Unit = { id: string; areaId: string; kind: 'compressor' | 'dryer' | 'vessel'; sec: string };
type Breakdown = {
  id: string;
  unit: Unit;
  start: number;
  end: number | null;
  reason: string;
  action: string;
};

const today = wibDate();
const dates = Array.from({ length: DAYS }, (_, i) => wibDate(Date.now() - (DAYS - 1 - i) * 86_400_000));
const atWib = (day: number, hour: number, minute = 0) =>
  new Date(`${dates[day]}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+07:00`);

async function insert(table: string, columns: string[], rows: unknown[][]) {
  for (let i = 0; i < rows.length; i += 2000)
    await pool.query(`INSERT INTO \`${table}\` (${columns.join(', ')}) VALUES ?`, [rows.slice(i, i + 2000)]);
}

async function seed() {
  const [[existing]] = (await pool.query('SELECT COUNT(*) AS n FROM cas_sessions')) as unknown as [
    [{ n: number }],
  ];
  if (Number(existing.n) && !reset)
    throw Error(`cas_sessions sudah berisi ${existing.n} sesi. Jalankan dengan --reset untuk menimpa.`);
  if (reset) for (const table of transactional) await pool.query(`DELETE FROM \`${table}\``);

  const [rows] = (await pool.query(
    'SELECT id, area_id AS areaId, kind, display_sec AS sec FROM cas_equipment WHERE retired_on IS NULL ORDER BY area_id, sort_order',
  )) as unknown as [Unit[]];
  const byArea = (areaId: string, kind: Unit['kind']) =>
    rows.filter((u) => u.areaId === areaId && u.kind === kind);
  const now = new Date();

  // Threshold suhu/PDP per area agar temuan dan garis batas di grafik muncul (PV minimum sudah ada).
  const limits: [string, string, string][] = [
    ['output_c_max', '100', '°C'],
    ['element_outlet_c_max', '105', '°C'],
    ['outlet_c_max', '45', '°C'],
    ['pdp_c_max', '8', '°C'],
  ];
  const [present] = (await pool.query(
    "SELECT scope_id AS scopeId, parameter FROM cas_thresholds WHERE scope_type = 'area'",
  )) as unknown as [{ scopeId: string; parameter: string }[]];
  const thresholdRows = casAreas.flatMap((area) =>
    limits
      .filter(([p]) => !present.some((t) => t.scopeId === area.id && t.parameter === p))
      .map(([p, value, unit]) => [
        randomUUID(),
        'area',
        area.id,
        p,
        value,
        unit,
        new Date(`${dates[0]}T00:00:00+07:00`),
        'Dummy dev',
        actor.id,
        now,
      ]),
  );
  await insert(
    'cas_thresholds',
    [
      'id',
      'scope_type',
      'scope_id',
      'parameter',
      'value',
      'unit',
      'effective_from',
      'approved_by',
      'created_by_id',
      'created_at',
    ],
    thresholdRows,
  );

  // Skenario yang sengaja dibuat supaya setiap komponen dashboard punya isi.
  const hot = byArea('rmk1-process', 'compressor')[1]; // Output CX naik melewati 100 °C dalam 25 hari terakhir
  const wetDryer = byArea('rmk2-process', 'dryer')[0]; // PDP naik melewati 8 °C
  const lowVessel = byArea('fmd2-process', 'vessel')[0]; // tekanan PV turun di bawah minimum 5 hari terakhir
  const overhauled = byArea('rmk2-process', 'compressor')[2]; // hour meter di-reset 60 hari lalu
  const skippedToday = new Set(['jetty-process', 'raw-silo-talavera']); // cakupan inspeksi hari ini belum lengkap

  const skipped = new Set<string>();
  for (const area of casAreas)
    for (let d = 0; d < DAYS - 1; d++) if (random() < 0.03) skipped.add(`${area.id}|${d}`);
  for (const areaId of skippedToday) skipped.add(`${areaId}|${DAYS - 1}`);
  const inspected = (areaId: string, day: number) => !skipped.has(`${areaId}|${day}`);
  const nextInspected = (areaId: string, from: number) => {
    for (let d = from; d < DAYS; d++) if (inspected(areaId, d)) return d;
    return null;
  };

  const reasons = [
    ['Trip overload motor', 'Reset overload, cek arus motor dan kabel terminal'],
    ['Kebocoran oli di separator', 'Ganti gasket separator dan tambah oli'],
    ['Temperatur tinggi, cooler kotor', 'Cleaning cooler dan cek fan'],
    ['Drain valve macet', 'Ganti auto drain valve'],
    ['Sensor tekanan error', 'Kalibrasi dan ganti transmitter'],
    ['Belt putus', 'Ganti belt dan setel tension'],
  ];
  const events: Breakdown[] = [];
  const machines = rows.filter((u) => u.kind !== 'vessel' && u !== hot && u !== wetDryer);
  const addEvent = (unit: Unit, start: number, length: number | null) => {
    const s = nextInspected(unit.areaId, start);
    if (s === null || events.some((e) => e.unit === unit && (e.end === null || e.end >= s - 2))) return;
    const end = length === null ? null : nextInspected(unit.areaId, s + length);
    const [reason, action] = pick(reasons);
    events.push({ id: randomUUID(), unit, start: s, end, reason, action });
  };
  for (let i = 0; i < 14; i++)
    addEvent(pick(machines), Math.floor(between(5, DAYS - 20)), Math.ceil(between(1, 7)));
  addEvent(byArea('rmk1-process', 'compressor')[4], DAYS - 3, null);
  addEvent(byArea('fmd1-process', 'compressor')[0], DAYS - 6, null);
  addEvent(byArea('cement-silo-talavera', 'dryer')[0], DAYS - 13, null);
  const eventOn = (unit: Unit, day: number) =>
    events.find((e) => e.unit === unit && day >= e.start && (e.end === null || day < e.end));

  const profile = new Map(
    rows.map((u, i) => [
      u.id,
      {
        offset: between(-4, 4),
        hours: Math.round(between(8000, 42000)),
        standbyUnit: u.kind === 'compressor' && i % 4 === 3,
      },
    ]),
  );
  const inspectorByArea = new Map<string, string>(
    casAreas.map((a, i) => [a.id, inspectors[i % inspectors.length]]),
  );
  const sessionId = new Map<string, string>();
  const sessions: unknown[][] = [];
  const revisions: unknown[][] = [];
  const readings: unknown[][] = [];
  const meterEvents: unknown[][] = [];

  for (let day = 0; day < DAYS; day++) {
    const season = Math.sin((2 * Math.PI * day) / 365) * 3;
    for (const [areaIndex, area] of casAreas.entries()) {
      if (!inspected(area.id, day)) continue;
      const id = randomUUID();
      sessionId.set(`${area.id}|${day}`, id);
      const at = atWib(day, 8, areaIndex * 6 + Math.floor(between(0, 5)));
      const owner = inspectorByArea.get(area.id)!;
      const corrected = day < DAYS - 1 && random() < 0.02;
      const revision = corrected ? 2 : 1;
      sessions.push([
        id,
        area.id,
        dates[day],
        'submitted',
        inspectorId(owner),
        owner,
        revision,
        revision,
        at,
        at,
        at,
      ]);
      const line = area.line
        ? [random() < 0.9 ? 'run' : 'stop', random() < 0.95 ? 'run' : 'stop', fixed(between(820, 1180))]
        : [null, null, null];
      revisions.push([randomUUID(), id, 1, at, at, inspectorId(owner), owner, ...line, null]);
      if (corrected) {
        const fixedAt = new Date(at.getTime() + 3 * 3600_000);
        revisions.push([
          randomUUID(),
          id,
          2,
          at,
          fixedAt,
          actor.id,
          'Supervisor CAS',
          ...line,
          'Koreksi salah input tekanan PV dan Output CX',
        ]);
      }

      for (const unit of rows.filter((u) => u.areaId === area.id)) {
        const p = profile.get(unit.id)!;
        const event = eventOn(unit, day);
        let values: unknown[];
        if (event) {
          values = [
            'breakdown',
            null,
            null,
            null,
            unit.kind === 'compressor' ? String(p.hours) : null,
            null,
            null,
            null,
            'na',
            event.reason,
            event.id,
          ];
        } else if (unit.kind === 'vessel') {
          const minimum = area.id.endsWith('non-process') ? 8.5 : 6.5;
          let bar = minimum + 0.6 + p.offset / 10 + noise(0.25);
          if (unit === lowVessel && day >= DAYS - 5) bar = minimum - 0.2 - (day - (DAYS - 5)) * 0.08;
          else if (random() < 0.02) bar = minimum - between(0.05, 0.3);
          values = [null, fixed(bar), null, null, null, null, null, null, null, null, null];
        } else if (unit.kind === 'compressor') {
          if (unit === overhauled && day === DAYS - 60) {
            meterEvents.push([
              randomUUID(),
              unit.id,
              'overhaul',
              atWib(day, 13),
              String(p.hours),
              '0',
              'Overhaul airend; hour meter diganti baru',
              actor.id,
              actor.name,
              now,
            ]);
            p.hours = 0;
          }
          const roll = random();
          const status = p.standbyUnit
            ? roll < 0.7
              ? 'standby'
              : 'load'
            : roll < 0.8
              ? 'load'
              : roll < 0.93
                ? 'unload'
                : 'standby';
          if (status !== 'standby') p.hours += status === 'load' ? Math.round(between(21, 24)) : 24;
          const drift = unit === hot && day >= DAYS - 25 ? (day - (DAYS - 25)) * 0.55 : 0;
          const base = status === 'unload' ? 72 : 87;
          const output = status === 'standby' ? null : base + p.offset + season + drift + noise(2);
          values = [
            status,
            null,
            output === null ? null : fixed(output + 6 + noise(1.5)),
            output === null ? null : fixed(output),
            String(p.hours),
            null,
            null,
            null,
            status === 'standby' ? 'na' : random() < 0.015 ? 'abnormal' : 'normal',
            null,
            null,
          ];
        } else {
          const status = random() < 0.85 ? 'load' : 'no-load';
          const drift = unit === wetDryer && day >= DAYS - 20 ? (day - (DAYS - 20)) * 0.3 : 0;
          values = [
            status,
            null,
            null,
            null,
            null,
            fixed(3.5 + p.offset / 3 + drift + noise(1)),
            fixed(38 + season + p.offset / 2 + noise(1.5)),
            fixed(35 + season + p.offset / 2 + noise(1.5)),
            unit === wetDryer && day >= DAYS - 4 ? 'abnormal' : random() < 0.015 ? 'abnormal' : 'normal',
            null,
            null,
          ];
        }
        readings.push([randomUUID(), id, 1, unit.id, unit.kind, ...values, at]);
        if (corrected) {
          const fixedValues = [...values];
          if (unit.kind === 'vessel' && fixedValues[1]) fixedValues[1] = fixed(Number(fixedValues[1]) + 0.1);
          if (unit.kind === 'compressor' && fixedValues[3])
            fixedValues[3] = fixed(Number(fixedValues[3]) - 0.5);
          readings.push([randomUUID(), id, 2, unit.id, unit.kind, ...fixedValues, at]);
        }
      }
    }
  }

  await insert(
    'cas_sessions',
    [
      'id',
      'area_id',
      'business_date',
      'status',
      'owner_id',
      'owner_name',
      'current_revision',
      'version',
      'created_at',
      'updated_at',
      'submitted_at',
    ],
    sessions,
  );
  await insert(
    'cas_session_revisions',
    [
      'id',
      'session_id',
      'revision',
      'measured_at',
      'submitted_at',
      'submitted_by_id',
      'submitted_by_name',
      'raw_mill',
      'cooling_tower',
      'flow',
      'reason',
    ],
    revisions,
  );
  await insert(
    'cas_readings',
    [
      'id',
      'session_id',
      'revision',
      'equipment_id',
      'kind',
      'status',
      'pressure_bar',
      'element_outlet_c',
      'output_c',
      'running_hours',
      'pdp_c',
      'inlet_c',
      'outlet_c',
      'condensate',
      'remarks',
      'breakdown_id',
      'measured_at',
    ],
    readings,
  );
  await insert(
    'cas_meter_events',
    [
      'id',
      'equipment_id',
      'type',
      'occurred_at',
      'meter_before',
      'meter_after',
      'notes',
      'created_by_id',
      'created_by_name',
      'created_at',
    ],
    meterEvents,
  );

  const updates: unknown[][] = [];
  await insert(
    'cas_breakdowns',
    [
      'id',
      'equipment_id',
      'area_id',
      'started_at',
      'ended_at',
      'reason',
      'pic',
      'action',
      'remarks',
      'resolution_action',
      'resolved_by',
      'opened_session_id',
      'closed_session_id',
      'opened_by_id',
      'opened_by_name',
      'closed_by_id',
      'closed_by_name',
      'active_key',
      'end_estimated',
      'version',
      'created_at',
      'updated_at',
    ],
    events.map((e) => {
      const owner = inspectorByArea.get(e.unit.areaId)!;
      const started = atWib(e.start, 8, 30);
      const ended = e.end === null ? null : atWib(e.end, 8, 30);
      const pic = pick(['Tim Mekanik A', 'Tim Mekanik B', 'Tim Elektrik', 'Vendor Atlas Copco']);
      updates.push([
        randomUUID(),
        e.id,
        'Unit diisolasi, menunggu pengecekan tim',
        pic,
        actor.id,
        owner,
        new Date(started.getTime() + 2 * 3600_000),
      ]);
      if (e.end === null || e.end - e.start > 2)
        updates.push([
          randomUUID(),
          e.id,
          'Sparepart sudah dipesan, estimasi tiba 2 hari',
          pic,
          actor.id,
          'Supervisor CAS',
          new Date(started.getTime() + 26 * 3600_000),
        ]);
      return [
        e.id,
        e.unit.id,
        e.unit.areaId,
        started,
        ended,
        e.reason,
        pic,
        e.action,
        null,
        ended ? e.action : null,
        ended ? pic : null,
        sessionId.get(`${e.unit.areaId}|${e.start}`),
        e.end === null ? null : sessionId.get(`${e.unit.areaId}|${e.end}`),
        inspectorId(owner),
        owner,
        ended ? inspectorId(owner) : null,
        ended ? owner : null,
        ended ? null : e.unit.id,
        false,
        ended ? 2 : 1,
        started,
        ended ?? started,
      ];
    }),
  );
  await insert(
    'cas_breakdown_updates',
    ['id', 'breakdown_id', 'note', 'pic', 'actor_id', 'actor_name', 'created_at'],
    updates,
  );

  const pairs = casAreas.flatMap((area) => {
    const dryers = byArea(area.id, 'dryer');
    return byArea(area.id, 'compressor')
      .slice(0, dryers.length)
      .map((c, i) => [
        randomUUID(),
        c.id,
        dryers[i].id,
        dates[0],
        null,
        `${c.id}:${dryers[i].id}`,
        actor.id,
        actor.name,
        now,
      ]);
  });
  await insert(
    'cas_relationships',
    [
      'id',
      'compressor_id',
      'dryer_id',
      'effective_from',
      'ended_on',
      'active_key',
      'created_by_id',
      'created_by_name',
      'created_at',
    ],
    pairs,
  );

  const watch = [
    {
      unit: hot,
      parameter: 'output_c',
      finding: 'Output CX naik bertahap mendekati 100 °C',
      day: DAYS - 12,
      open: true,
      action: 'Cleaning cooler, cek level oli dan thermostatic valve',
    },
    {
      unit: wetDryer,
      parameter: 'pdp_c',
      finding: 'PDP air dryer cenderung naik, condensate basah',
      day: DAYS - 8,
      open: true,
      action: 'Cek refrigerant dan auto drain',
    },
    {
      unit: lowVessel,
      parameter: 'pressure',
      finding: 'Tekanan PV di bawah minimum saat beban puncak',
      day: DAYS - 4,
      open: true,
      action: 'Cek kebocoran jalur distribusi',
    },
    {
      unit: byArea('rmk2-process', 'compressor')[5],
      parameter: 'element_outlet_c',
      finding: 'Element outlet fluktuatif ±6 °C',
      day: DAYS - 20,
      open: true,
      action: 'Pantau harian, cek sensor',
    },
    {
      unit: byArea('rmk1-process', 'compressor')[7],
      parameter: 'running_hours',
      finding: 'Running hours mendekati jadwal service 40.000 jam',
      day: DAYS - 45,
      open: false,
      action: 'Jadwalkan service besar',
    },
    {
      unit: byArea('fmd1-process', 'dryer')[1],
      parameter: 'condensate',
      finding: 'Condensate abnormal dua hari berturut-turut',
      day: DAYS - 70,
      open: false,
      action: 'Ganti auto drain valve',
    },
    {
      unit: byArea('rmp-process', 'compressor')[0],
      parameter: 'other',
      finding: 'Getaran motor terasa lebih kasar',
      day: DAYS - 100,
      open: false,
      action: 'Cek bearing dan alignment',
    },
  ].filter((w) => w.unit);
  const watchUpdates: unknown[][] = [];
  await insert(
    'cas_watchlist',
    [
      'id',
      'equipment_id',
      'area_id',
      'parameter',
      'finding',
      'started_at',
      'pic',
      'recommended_action',
      'current_condition',
      'status',
      'closed_at',
      'close_reason',
      'closed_by_id',
      'closed_by_name',
      'source_ref',
      'open_key',
      'created_by_id',
      'created_by_name',
      'version',
      'created_at',
      'updated_at',
    ],
    watch.map((w) => {
      const id = randomUUID();
      const started = atWib(w.day, 9);
      const closed = w.open ? null : atWib(w.day + 14, 10);
      watchUpdates.push([
        randomUUID(),
        id,
        'Dipantau pada inspeksi harian',
        'Belum ada perubahan berarti',
        actor.id,
        'Supervisor CAS',
        atWib(w.day + 2, 9),
      ]);
      const openKey = createHash('sha256')
        .update(`${w.unit.id}\0${w.parameter}\0${normalizeFinding(w.finding)}`)
        .digest('hex');
      return [
        id,
        w.unit.id,
        w.unit.areaId,
        w.parameter,
        w.finding,
        started,
        pick(['Tim Mekanik A', 'Tim Elektrik']),
        w.action,
        w.open ? 'Masih di atas pola normal' : 'Kembali normal',
        w.open ? 'open' : 'closed',
        closed,
        closed ? 'Tindakan selesai, nilai kembali normal' : null,
        closed ? actor.id : null,
        closed ? 'Supervisor CAS' : null,
        null,
        w.open ? openKey : null,
        actor.id,
        'Supervisor CAS',
        closed ? 2 : 1,
        started,
        closed ?? started,
      ];
    }),
  );
  await insert(
    'cas_watchlist_updates',
    ['id', 'watchlist_id', 'note', 'current_condition', 'actor_id', 'actor_name', 'created_at'],
    watchUpdates,
  );

  return {
    days: DAYS,
    from: dates[0],
    to: today,
    units: rows.length,
    sessions: sessions.length,
    readings: readings.length,
    breakdowns: {
      solved: events.filter((e) => e.end !== null).length,
      active: events.filter((e) => e.end === null).length,
    },
    watchlist: watch.length,
    relationships: pairs.length,
    thresholdsAdded: thresholdRows.length,
  };
}

try {
  console.log(JSON.stringify({ event: 'cas.dummy.seeded', ...(await seed()) }));
} finally {
  await closeCompressedAirDb();
}
