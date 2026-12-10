// Uji beban Compressed Air Supply (CAS-NF-002, UAT-52): seed ±5 tahun inspeksi harian untuk 78 aset
// (≈142k equipment-day) lalu ukur p95 API Dashboard, trend dan History dengan 25 permintaan paralel.
// Hanya untuk database sekali pakai: seluruh transaksi CAS dihapus sebelum seed.
import { randomUUID } from 'node:crypto';
import { cpus, totalmem } from 'node:os';
import {
  closeCompressedAirDb,
  getCompressedAirPool,
  historyReadings,
  plantDashboard,
  trendSeries,
} from '@plant/compressed-air-core';
import { casAreas, wibDate, type Identity } from '@plant/contracts';

import { insertCasFixtureRows } from './cas-fixture-insert';

const url = process.env.COMPRESSED_AIR_DATABASE_URL ?? '';
if (process.env.TEST_DATABASE !== '1' || !url.includes('127.0.0.1:13306/plant_compressed_air'))
  throw Error('Load test hanya untuk database sekali pakai (TEST_DATABASE=1, 127.0.0.1:13306).');

const YEARS = Number(process.env.CAS_LOAD_YEARS || 5);
const USERS = 25;
const admin: Identity = {
  id: randomUUID(),
  name: 'Load test',
  email: 'load@example.test',
  position: '',
  portalAdmin: false,
  mustChangePassword: false,
  grants: [{ appId: 'compressed-air', role: 'admin', areas: 'all' }],
};
const pool = getCompressedAirPool();
const today = wibDate();
const days = Array.from({ length: YEARS * 365 }, (_, i) =>
  wibDate(Date.now() - (YEARS * 365 - i) * 86_400_000),
);
const rand = (min: number, max: number) => (min + Math.random() * (max - min)).toFixed(1);

async function seed() {
  for (const table of [
    'cas_readings',
    'cas_session_revisions',
    'cas_breakdowns',
    'cas_sessions',
    'cas_audit',
  ])
    await pool.query(`DELETE FROM "${table}"`);
  const { rows: units } = await pool.query<{ id: string; areaId: string; kind: string }>(
    'SELECT id, area_id AS "areaId", kind FROM cas_equipment',
  );
  const hours = new Map(units.map((u) => [u.id, 1000]));
  let sessions: unknown[][] = [],
    revisions: unknown[][] = [],
    readings: unknown[][] = [];
  const flush = async (force = false) => {
    if (!force && readings.length < 5000) return;
    if (sessions.length)
      await insertCasFixtureRows(
        pool,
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
    if (revisions.length)
      await insertCasFixtureRows(
        pool,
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
        ],
        revisions,
      );
    if (readings.length)
      await insertCasFixtureRows(
        pool,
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
          'measured_at',
        ],
        readings,
      );
    sessions = [];
    revisions = [];
    readings = [];
  };
  for (const date of days)
    for (const area of casAreas) {
      const id = randomUUID(),
        at = new Date(`${date}T08:00:00+07:00`);
      sessions.push([id, area.id, date, 'submitted', admin.id, admin.name, 1, 1, at, at, at]);
      const line = area.line ? ['run', 'stop', rand(800, 1200)] : [null, null, null];
      revisions.push([randomUUID(), id, 1, at, at, admin.id, admin.name, ...line]);
      for (const u of units.filter((x) => x.areaId === area.id)) {
        const r = hours.get(u.id)! + 20;
        hours.set(u.id, r);
        const v =
          u.kind === 'vessel'
            ? [null, rand(6.4, 7.8), null, null, null, null, null, null, null]
            : u.kind === 'compressor'
              ? ['load', null, rand(80, 95), rand(85, 100), String(r), null, null, null, 'normal']
              : ['load', null, null, null, null, rand(2, 6), rand(35, 45), rand(30, 40), 'normal'];
        readings.push([randomUUID(), id, 1, u.id, u.kind, ...v, at]);
      }
      await flush();
    }
  await flush(true);
  const {
    rows: [row],
  } = await pool.query<{ n: string }>('SELECT COUNT(*) AS n FROM cas_readings');
  return { units: units.length, days: days.length, readings: Number(row.n) };
}

async function measure(name: string, run: () => Promise<unknown>) {
  await run(); // pemanasan: cache query plan dan koneksi pool
  const times: number[] = [];
  await Promise.all(
    Array.from({ length: USERS }, async () => {
      const start = performance.now();
      await run();
      times.push(performance.now() - start);
    }),
  );
  times.sort((a, b) => a - b);
  const pick = (p: number) => Math.round(times[Math.ceil(p * times.length) - 1]);
  return { name, p50: pick(0.5), p95: pick(0.95), max: pick(1) };
}

try {
  const started = performance.now();
  // CAS_LOAD_SKIP_SEED=1: ukur ulang data yang sudah di-seed (mis. setelah memperbaiki kueri).
  const seeded = process.env.CAS_LOAD_SKIP_SEED === '1' ? { reused: true } : await seed();
  console.log(
    JSON.stringify({
      event: 'cas.load.seeded',
      ...seeded,
      seconds: Math.round((performance.now() - started) / 1000),
    }),
  );
  const {
    rows: [cx1],
  } = await pool.query<{ id: string }>("SELECT id FROM cas_equipment WHERE sec = 'D31-CX1'");
  const from = (n: number) => wibDate(Date.now() - n * 86_400_000);
  const trend = (p: Record<string, string>) => () =>
    trendSeries(admin, new URLSearchParams({ to: today, ...p }));
  const results = [
    await measure('dashboard', () => plantDashboard(admin, null)),
    await measure('trend plant 30 hari', trend({ metric: 'output_c', scope: 'plant', from: from(30) })),
    await measure('trend plant 366 hari', trend({ metric: 'output_c', scope: 'plant', from: from(365) })),
    await measure(
      'trend area 366 hari',
      trend({ metric: 'output_c', scope: 'area', areaId: 'rmk1-process', from: from(365) }),
    ),
    await measure(
      'trend unit running hours 366 hari',
      trend({ metric: 'running_hours', scope: 'unit', equipmentId: cx1.id, from: from(365) }),
    ),
    await measure('history 30 hari', () =>
      historyReadings(admin, new URLSearchParams({ from: from(30), to: today, areaId: 'rmk1-process' })),
    ),
  ];
  const {
    rows: [version],
  } = await pool.query<{ v: string }>('SELECT VERSION() AS v');
  console.log(
    JSON.stringify({
      event: 'cas.load.result',
      environment: {
        postgres: version.v,
        node: process.version,
        cpus: cpus().length,
        memoryGb: Math.round(totalmem() / 2 ** 30),
        users: USERS,
      },
      results,
      pass: results.every((r) => r.p95 <= 2000),
    }),
  );
} finally {
  await closeCompressedAirDb();
}
