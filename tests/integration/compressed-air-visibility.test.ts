// Fase 4 Visibility: Dashboard as-of, scope, Watchlist, threshold, relasi, trend running hours, export.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import {
  addWatchUpdate,
  areaDetail,
  closeCompressedAirDb,
  closeWatch,
  compressedAirPortalSummary,
  compressedAirPortalTrend,
  createMeterEvent,
  createEquipment,
  createThreshold,
  createWatch,
  endRelationship,
  equipmentDetail,
  exportWorkbook,
  getCompressedAirPool,
  historyReadings,
  inspectionContext,
  linkDryer,
  listEquipment,
  listThresholds,
  plantDashboard,
  retireEquipment,
  submitInspection,
  trendSeries,
  updateEquipment,
  watchDetail,
  watchlistView,
} from '@plant/compressed-air-core';
import {
  AppError,
  wibDate,
  type CasAreaId,
  type CasEntry,
  type CasRole,
  type Identity,
} from '@plant/contracts';
if (
  process.env.TEST_DATABASE !== '1' ||
  !process.env.COMPRESSED_AIR_DATABASE_URL?.includes('127.0.0.1:13306/plant_compressed_air')
)
  throw Error('Isolated database required.');

const person = (role: CasRole, areas: CasAreaId[] | 'all' = 'all'): Identity => ({
  id: randomUUID(),
  name: `${role} ${randomUUID().slice(0, 4)}`,
  email: `${role}@example.test`,
  position: '',
  portalAdmin: false,
  mustChangePassword: false,
  grants: [{ appId: 'compressed-air', role, areas }],
});
const u = {
  viewer: person('viewer'),
  inspector: person('inspector'),
  scoped: person('inspector', ['rmk1-process']),
  admin: person('admin'),
};
const key = () => randomUUID();
const rejects = (status: number, code?: string) => (e: unknown) =>
  e instanceof AppError && e.status === status && (!code || e.code === code);
const today = wibDate();
const daysAgo = (n: number) => wibDate(Date.now() - n * 86_400_000);
const at = (date: string, hour = 10) =>
  new Date(`${date}T${String(hour).padStart(2, '0')}:00:00+07:00`).toISOString();
const params = (p: Record<string, string>) => new URLSearchParams(p);
const pool = () => getCompressedAirPool();
async function count(sql: string, values: unknown[] = []) {
  const {
    rows: [row],
  } = await pool().query<{ n: string }>(sql, values);
  return Number(row.n);
}

type Context = Awaited<ReturnType<typeof inspectionContext>>;
/** Admin mengirim inspeksi lengkap (boleh tanggal lampau); `entries` per SEC menimpa bawaan Standby/No Load. */
async function inspect(
  area: CasAreaId,
  date: string,
  entries: Record<string, CasEntry> = {},
  pressure = '7.2',
) {
  const ctx: Context = await inspectionContext(u.admin, area, date);
  const values: Record<string, CasEntry> = {};
  for (const item of ctx.roster) {
    if (item.kind === 'vessel' || item.activeBreakdown) continue;
    const entry = entries[item.sec];
    // Kompresor Load/Unload wajib membawa suhu dan running hours.
    const operating = item.kind === 'compressor' && (entry?.status === 'load' || entry?.status === 'unload');
    values[item.id] = {
      status: item.kind === 'compressor' ? 'standby' : 'no-load',
      condensate: 'normal',
      ...(operating ? { elementOutletC: '85', outputC: '90', runningHours: '1000' } : {}),
      ...entry,
    };
  }
  const result = await submitInspection(
    u.admin,
    area,
    date,
    {
      expectedVersion: null,
      values: {
        pressureBar: pressure,
        line: ctx.area.line ? { rawMill: 'run', coolingTower: 'stop', flow: '120' } : null,
        measuredAt: date === today ? null : at(date),
        entries: values,
      },
    },
    key(),
  );
  assert.equal(result.status, 201);
  return ctx;
}
const secs = (ctx: Context, kind: string) => ctx.roster.filter((r) => r.kind === kind);

/** Isi file dari XLSX (zip): cukup central directory + deflate, tanpa dependensi tambahan. */
function unzip(buf: Buffer) {
  const files = new Map<string, string>();
  let eocd = buf.length - 22;
  while (buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = buf.readUInt16LE(eocd + 10); n > 0; n--) {
    const method = buf.readUInt16LE(p + 10),
      size = buf.readUInt32LE(p + 20),
      nameLen = buf.readUInt16LE(p + 28),
      skip = nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32),
      local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    files.set(name, (method === 8 ? inflateRawSync(data) : data).toString('utf8'));
    p += 46 + skip;
  }
  return files;
}

before(async () => {
  for (const table of [
    'cas_import_rows',
    'cas_import_batches',
    'cas_watchlist_updates',
    'cas_watchlist',
    'cas_meter_events',
    'cas_relationships',
    'cas_breakdown_updates',
    'cas_readings',
    'cas_session_revisions',
    'cas_breakdowns',
    'cas_sessions',
    'cas_idempotency',
    'cas_audit',
  ])
    await pool().query(`DELETE FROM "${table}"`);
  // Threshold seed PRD (created_by 'system') tetap; versi dari tes sebelumnya dibuang.
  await pool().query("DELETE FROM cas_thresholds WHERE created_by_id <> 'system'");
});
after(async () => {
  await closeCompressedAirDb();
});

const A = 'rmk2-non-process' as const; // 3 kompresor, tanpa air dryer, minimum PV 8.5 bar
const yesterday = daysAgo(1);

test('dashboard is as-of the selected date and sums availability from counts (UAT-31..33)', async () => {
  const ctx = await inspect(A, yesterday, {}, '7.2');
  const [c0, c1, c2] = secs(ctx, 'compressor');
  const B = 'rmk1-non-process' as const;
  const ctxB = await inspectionContext(u.admin, B, yesterday);
  const [b0, b1, b2] = secs(ctxB, 'compressor');
  await inspect(B, yesterday, {
    [b0.sec]: { status: 'load', condensate: 'normal', remarks: '=HYPERLINK("http://x","klik")' },
    [b1.sec]: { status: 'unload', condensate: 'normal' },
    [b2.sec]: {
      status: 'breakdown',
      breakdown: { reason: 'Motor trip', pic: 'Mekanik A', startedAt: at(yesterday, 9) },
    },
  });

  const past = await plantDashboard(u.admin, yesterday);
  const a = past.areas.find((x) => x.id === A)!;
  assert.deepEqual(a.availability, { available: 3, total: 3, percent: 100 });
  assert.deepEqual(
    [c0, c1, c2].map((c) => a.compressors.find((x) => x.id === c.id)!.state),
    ['standby', 'standby', 'standby'],
  );
  const b = past.areas.find((x) => x.id === B)!;
  assert.equal(b.availability.available, 1);
  assert.equal(b.availability.total, 3);
  assert.equal(b.compressors.find((x) => x.id === b2.id)!.state, 'breakdown');
  // Plant = jumlah hitungan, bukan rata-rata persen area (UAT-31).
  const sum = past.areas.reduce((n, x) => n + x.availability.available, 0),
    total = past.areas.reduce((n, x) => n + x.availability.total, 0);
  assert.deepEqual(past.totals.availability, { available: sum, total, percent: (sum / total) * 100 });
  assert.equal(past.totals.coverage.submitted, 2);
  assert.equal(a.pressure?.reading?.current, true);
  assert.equal(a.pressure?.reading?.low, true);
  assert.equal(a.pressure?.reading?.margin, -1.3);

  // Hari ini tanpa inspeksi: Unknown + bacaan terakhir kemarin; breakdown tetap aktif (UAT-33).
  const now = await plantDashboard(u.admin, today);
  const bNow = now.areas.find((x) => x.id === B)!;
  const first = bNow.compressors.find((x) => x.id === b0.id)!;
  assert.equal(first.state, 'unknown');
  assert.equal(first.current, false);
  assert.equal(first.last?.date, yesterday);
  assert.equal(bNow.compressors.find((x) => x.id === b2.id)!.state, 'breakdown');
  assert.deepEqual(bNow.availability, { available: 0, total: 3, percent: 0 });
  assert.equal(now.areas.find((x) => x.id === A)!.pressure?.reading?.current, false);
  assert.equal(now.totals.breakdowns.compressor, 1);
  // Drill-down sama dengan kartu Dashboard.
  const detail = await areaDetail(u.admin, B, today);
  assert.deepEqual(
    detail.compressors.map((c) => c.state),
    bNow.compressors.map((c) => c.state),
  );
  const summary = await compressedAirPortalSummary(u.admin);
  assert.equal(summary.headline.label, 'Availability kompresor hari ini');
  assert.equal(summary.headline.total, now.totals.availability.total);
  const briefing = await compressedAirPortalSummary(u.admin, undefined, true);
  assert.equal(briefing.activity.weeks.length, 0);
  assert.equal(briefing.health.total, now.areas.length);
  assert.equal(
    briefing.health.metrics.find((m) => m.label === 'Unknown')?.value,
    now.areas.flatMap((a) => a.compressors).filter((c) => c.state === 'unknown').length,
  );
  const trend = await compressedAirPortalTrend(u.scoped);
  assert.equal(trend.dates.length, 14);
  assert.equal(trend.unit, 'area');
  assert.ok(trend.series[0].values.every((v) => v !== null && v >= 0 && v <= trend.capacity!));
});

test('area scope applies to every visibility endpoint (UAT-34)', async () => {
  const ctx = await inspectionContext(u.admin, A, yesterday);
  const unit = secs(ctx, 'compressor')[0];
  await assert.rejects(areaDetail(u.scoped, A, today), rejects(404));
  await assert.rejects(equipmentDetail(u.scoped, unit.id, today), rejects(404));
  await assert.rejects(
    trendSeries(u.scoped, params({ metric: 'output_c', scope: 'area', areaId: A })),
    rejects(404),
  );
  await assert.rejects(
    createWatch(u.scoped, { equipmentId: unit.id, parameter: 'other', finding: 'x', pic: 'y' }, key()),
    rejects(404),
  );
  const dash = await plantDashboard(u.scoped, yesterday);
  assert.deepEqual(
    dash.areas.map((a) => a.id),
    ['rmk1-process'],
  );
  assert.equal((await watchlistView(u.scoped, params({ date: today }))).breakdowns.length, 0);
  const history = await historyReadings(u.scoped, params({ from: yesterday, to: yesterday }));
  assert.equal(history.total, 0);
  await assert.rejects(historyReadings(u.scoped, params({ areaId: A })), rejects(404));
  const file = await exportWorkbook(u.scoped, 'inspections', params({ from: yesterday, to: yesterday }));
  assert.ok(![...unzip(file.body).values()].some((x) => x.includes('RMK2')), 'export follows the area grant');
});

test('dryers are related only when configured (UAT-55)', async () => {
  const ctx = await inspectionContext(u.admin, 'rmk1-process', today);
  const [cx] = secs(ctx, 'compressor');
  const [ay1, ay2] = secs(ctx, 'dryer');
  assert.deepEqual((await equipmentDetail(u.admin, cx.id, today)).related, []);
  await assert.rejects(
    linkDryer(u.inspector, cx.id, { dryerId: ay1.id, effectiveFrom: daysAgo(5) }),
    rejects(403),
  );
  const other = secs(await inspectionContext(u.admin, 'rmk2-process', today), 'dryer')[0];
  await assert.rejects(
    linkDryer(u.admin, cx.id, { dryerId: other.id, effectiveFrom: daysAgo(5) }),
    rejects(400),
  );
  const link = await linkDryer(u.admin, cx.id, { dryerId: ay1.id, effectiveFrom: daysAgo(5) });
  await linkDryer(u.admin, cx.id, { dryerId: ay2.id, effectiveFrom: daysAgo(5) });
  await assert.rejects(
    linkDryer(u.admin, cx.id, { dryerId: ay1.id, effectiveFrom: daysAgo(4) }),
    rejects(409),
  );
  assert.deepEqual(
    (await equipmentDetail(u.admin, cx.id, today)).related.map((r) => r.sec).sort(),
    [ay1.sec, ay2.sec].sort(),
  );
  assert.deepEqual(
    (await equipmentDetail(u.admin, ay1.id, today)).related.map((r) => r.sec),
    [cx.sec],
  );
  // Sebelum tanggal mulai relasi, aset terkait tidak ditampilkan.
  assert.deepEqual((await equipmentDetail(u.admin, cx.id, daysAgo(6))).related, []);
  await assert.rejects(endRelationship(u.admin, link.relationship.id, { endedOn: daysAgo(5) }), rejects(400));
  await endRelationship(u.admin, link.relationship.id, { endedOn: today });
  assert.deepEqual(
    (await equipmentDetail(u.admin, cx.id, today)).related.map((r) => r.sec),
    [ay2.sec],
  );
  assert.equal(await count("SELECT COUNT(*) AS n FROM cas_audit WHERE action LIKE 'relationship.%'"), 3);
});

test('watchlist items reject open duplicates and keep notes after closing (UAT-41/42)', async () => {
  const ctx = await inspectionContext(u.admin, A, today);
  const cx = secs(ctx, 'compressor')[0];
  const before = (await plantDashboard(u.admin, yesterday)).totals.availability;
  const body = {
    equipmentId: cx.id,
    parameter: 'output_c',
    finding: 'Output tinggi',
    pic: 'Mekanik B',
    startedAt: at(yesterday),
  };
  await assert.rejects(createWatch(u.viewer, body, key()), rejects(403));
  await assert.rejects(createWatch(u.inspector, { ...body, parameter: 'pdp_c' }, key()), rejects(400));
  const k = key();
  const created = await createWatch(u.inspector, body, k);
  assert.equal(created.status, 201);
  const replay = await createWatch(u.inspector, body, k);
  assert.equal(replay.replayed, true);
  assert.equal(replay.body.item.id, created.body.item.id);
  await assert.rejects(
    createWatch(u.inspector, { ...body, finding: '  OUTPUT   tinggi ' }, key()),
    rejects(409, 'WATCH_DUPLICATE'),
  );
  const id = created.body.item.id;
  const updated = await addWatchUpdate(
    u.inspector,
    id,
    { note: 'Dipantau tiap shift', condition: '98 °C', expectedVersion: 1 },
    key(),
  );
  assert.equal(updated.body.item.version, 2);
  assert.equal(updated.body.item.condition, '98 °C');
  await assert.rejects(
    addWatchUpdate(u.inspector, id, { note: 'basi', expectedVersion: 1 }, key()),
    rejects(409, 'VERSION_CONFLICT'),
  );
  const closed = await closeWatch(u.admin, id, { reason: 'Normal kembali', expectedVersion: 2 }, key());
  assert.equal(closed.body.item.status, 'closed');
  assert.ok((await plantDashboard(u.viewer, yesterday)).watchItems.some((item) => item.id === id));
  assert.ok(!(await plantDashboard(u.viewer, today)).watchItems.some((item) => item.id === id));
  const historical = await watchlistView(u.viewer, params({ date: yesterday, status: 'open' }));
  const historicalItem = historical.items.find((item) => item.id === id)!;
  assert.deepEqual(
    [historicalItem.status, historicalItem.closedAt, historicalItem.lastUpdateAt],
    ['open', null, null],
  );
  const closedBefore = await watchlistView(u.viewer, params({ date: yesterday, status: 'closed' }));
  assert.ok(!closedBefore.items.some((item) => item.id === id));
  const detail = await watchDetail(u.viewer, id);
  assert.equal(detail.updates.length, 1);
  assert.equal(detail.item.closeReason, 'Normal kembali');
  await assert.rejects(
    addWatchUpdate(u.inspector, id, { note: 'lagi', expectedVersion: 3 }, key()),
    rejects(409, 'WATCH_CLOSED'),
  );
  // Setelah ditutup, temuan yang sama boleh dicatat lagi.
  assert.equal((await createWatch(u.inspector, body, key())).status, 201);
  assert.deepEqual((await plantDashboard(u.admin, yesterday)).totals.availability, before);
  const view = await watchlistView(u.viewer, params({ date: today, status: 'all' }));
  assert.equal(view.items.length, 2);
  assert.ok(view.items.find((i) => i.id === id)?.lastUpdateAt, 'last monitoring note is exposed (W-01)');
  assert.equal(view.canWatch, false);
  assert.equal(await count("SELECT COUNT(*) AS n FROM cas_audit WHERE target_type = 'watchlist'"), 4);
});

test('thresholds are versioned and classify findings without creating records (UAT-05/43/57)', async () => {
  const C = 'fmd1-process' as const;
  const d = daysAgo(2);
  const ctx = await inspectionContext(u.admin, C, d);
  const cx = secs(ctx, 'compressor')[0];
  await inspect(C, d, { [cx.sec]: { status: 'load', condensate: 'normal', outputC: '105' } });
  const findings = async () =>
    (await watchlistView(u.admin, params({ date: d, areaId: C }))).findings.filter(
      (f) => f.parameter === 'output_c',
    );
  assert.equal((await findings()).length, 0, 'no threshold, no classification');

  const version = (value: string, effectiveFrom: string) => ({
    scopeType: 'area',
    scopeId: C,
    parameter: 'output_c_max',
    value,
    effectiveFrom,
    approvedBy: 'Kasie Utilities',
  });
  await assert.rejects(createThreshold(u.inspector, version('100', daysAgo(10))), rejects(403));
  await assert.rejects(
    createThreshold(u.admin, {
      ...version('5', daysAgo(10)),
      parameter: 'pdp_c_max',
      scopeId: 'rmk2-non-process',
    }),
    rejects(400),
  );
  await createThreshold(u.admin, version('100', daysAgo(10)));
  await assert.rejects(
    createThreshold(u.admin, version('110', daysAgo(10))),
    rejects(409, 'THRESHOLD_ORDER'),
  );
  await createThreshold(u.admin, version('95', yesterday));
  const list = (await listThresholds(u.viewer, params({ area: C }))).items.filter(
    (t) => t.parameter === 'output_c_max',
  );
  assert.deepEqual(
    list.map((t) => [t.value, t.current]),
    [
      ['95', true],
      ['100', false],
    ],
  );
  const watchRows = await count('SELECT COUNT(*) AS n FROM cas_watchlist');
  const found = await findings();
  assert.equal(found.length, 1);
  assert.equal(found[0].limit, '100', 'the version in force on that date applies');
  // Bacaan lama dinilai dengan versi threshold pada tanggal bacaannya, bukan versi terbaru (audit X-02).
  const history = await historyReadings(u.admin, params({ areaId: C, from: d, to: d }));
  assert.deepEqual(history.items.find((i) => i.equipmentId === cx.id)?.over, [
    { field: 'outputC', limit: 100 },
  ]);
  const asset = await equipmentDetail(u.admin, cx.id, today);
  assert.deepEqual(asset.readings.find((r) => r.date === d)?.over, [{ field: 'outputC', limit: 100 }]);
  assert.equal('pv_min_bar' in asset.limits, false, 'only thresholds for this equipment kind (E-01)');
  const next = (await inspectionContext(u.admin, C, yesterday)).roster.find((r) => r.id === cx.id)!;
  assert.equal(Number(next.previous?.outputC), 105, 'form shows the previous verified reading (F-02)');
  assert.equal(next.limits.output_c_max, '95');
  assert.equal(found[0].registeredId, null);
  assert.equal(
    await count('SELECT COUNT(*) AS n FROM cas_watchlist'),
    watchRows,
    'findings are never stored (UAT-57)',
  );
  const { rows } = await pool().query<{ details: string }>(
    "SELECT details FROM cas_audit WHERE action = 'threshold.created' ORDER BY created_at",
  );
  assert.equal(JSON.parse(rows[0].details).before, null);
  assert.equal(JSON.parse(rows[1].details).before.value, '100');
});

test('running hours trend uses meter intervals and meter events (UAT-22/35)', async () => {
  const D = 'rmk2-process' as const;
  const d8 = daysAgo(8),
    d2 = daysAgo(2),
    d1 = daysAgo(1);
  const ctx = await inspectionContext(u.admin, D, d8);
  const cx = secs(ctx, 'compressor')[0];
  const rh = (value: string): Record<string, CasEntry> => ({
    [cx.sec]: { status: 'load', condensate: 'normal', runningHours: value },
  });
  const secondCx = secs(ctx, 'compressor')[1];
  const idle = { [secondCx.sec]: { status: 'standby', runningHours: '0' } } as const;
  await inspect(D, d8, { ...rh('1000'), ...idle });
  await inspect(D, daysAgo(3));
  await inspect(D, d2, rh('1120'));
  await inspect(D, d1, { ...rh('20'), ...idle });
  const trend = () =>
    trendSeries(
      u.viewer,
      params({ metric: 'running_hours', scope: 'unit', equipmentId: cx.id, from: d8, to: d1 }),
    );
  const first = await trend();
  const series = first.series[0];
  const i2 = first.dates.indexOf(d2),
    i1 = first.dates.indexOf(d1);
  assert.equal(series.values[i2], 20);
  assert.equal(series.estimated[i2], true);
  assert.equal(series.values[i1], null, 'a negative interval is flagged, not clamped');
  assert.ok(Math.abs(series.utilization! - 83.333) < 0.01);
  assert.equal(first.flagged.length, 1);
  const narrow = await trendSeries(
    u.viewer,
    params({
      metric: 'running_hours',
      scope: 'unit',
      equipmentId: cx.id,
      from: d2,
      to: d2,
    }),
  );
  assert.deepEqual(narrow.series[0].values, [20]);
  const areaUtilization = await trendSeries(
    u.viewer,
    params({
      metric: 'running_hours',
      scope: 'area',
      areaId: D,
      from: d8,
      to: d1,
    }),
  );
  assert.ok(Math.abs(areaUtilization.series[0].utilization! - (120 / (144 + 168)) * 100) < 1e-12);

  await assert.rejects(
    createMeterEvent(u.inspector, cx.id, {
      type: 'reset',
      occurredAt: at(d1, 8),
      meterAfter: '0',
      notes: 'x',
    }),
    rejects(403),
  );
  const ay = secs(await inspectionContext(u.admin, D, d1), 'dryer')[0];
  await assert.rejects(
    createMeterEvent(u.admin, ay.id, { type: 'reset', occurredAt: at(d1, 8), meterAfter: '0', notes: 'x' }),
    rejects(400),
  );
  await createMeterEvent(u.admin, cx.id, {
    type: 'reset',
    occurredAt: at(d1, 8),
    meterBefore: '1130',
    meterAfter: '0',
    notes: 'Controller diganti, foto meter di WO',
  });
  const second = await trend();
  assert.equal(second.flagged.length, 0);
  assert.equal(second.series[0].values[i1], 30);
  // PV tidak dirata-rata lintas area; grafik area membawa garis minimum bertangga.
  await assert.rejects(trendSeries(u.viewer, params({ metric: 'pressure', scope: 'plant' })), rejects(400));
  const pv = await trendSeries(
    u.viewer,
    params({ metric: 'pressure', scope: 'area', areaId: D, from: d8, to: d1 }),
  );
  assert.equal(pv.series.length, 1);
  assert.equal(pv.reference?.values[0], 6.5);
  assert.equal(pv.series[0].values[pv.dates.indexOf(d2)], 7.2);
  // Area tanpa air dryer: metric AY tidak berlaku.
  const na = await trendSeries(u.viewer, params({ metric: 'pdp_c', scope: 'area', areaId: A }));
  assert.equal(na.notApplicable, true);
});

test('a reset day has the same running hours with or without the next inspection', async () => {
  const area = 'rmk2-process';
  const [from, reset, next] = [22, 21, 20].map(daysAgo);
  const ctx = await inspectionContext(u.admin, area, from);
  const cx = secs(ctx, 'compressor')[0];
  const reading = (runningHours: string) => ({ [cx.sec]: { status: 'load', runningHours } });
  await inspect(area, from, reading('100'));
  await inspect(area, next, reading('12'));
  await createMeterEvent(u.admin, cx.id, {
    type: 'reset',
    occurredAt: at(reset),
    meterBefore: '120',
    meterAfter: '0',
    notes: 'Ganti meter',
  });
  for (const to of [reset, next]) {
    const chart = await trendSeries(
      u.viewer,
      params({ metric: 'running_hours', scope: 'unit', equipmentId: cx.id, from: reset, to }),
    );
    assert.equal(chart.series[0].values[0], 20);
  }
});

test('equipment dates preserve recorded history and allow only one vessel at cutover', async () => {
  const area = 'fmd2-process';
  const recordedOn = daysAgo(4);
  await inspect(area, recordedOn);
  const { items } = await listEquipment(u.admin, params({ area }));
  const compressor = items.find((item) => item.kind === 'compressor')!;
  const vessel = items.find((item) => item.kind === 'vessel')!;
  await assert.rejects(
    updateEquipment(u.admin, compressor.id, {
      expectedVersion: compressor.version,
      effectiveFrom: daysAgo(3),
    }),
    rejects(409, 'EQUIPMENT_READING_DATES'),
  );
  await assert.rejects(
    retireEquipment(u.admin, compressor.id, {
      expectedVersion: compressor.version,
      retiredOn: recordedOn,
    }),
    rejects(409, 'EQUIPMENT_READING_DATES'),
  );

  const replacements: string[] = [];
  try {
    await retireEquipment(u.admin, vessel.id, { expectedVersion: vessel.version, retiredOn: yesterday });
    await assert.rejects(inspect(area, yesterday), rejects(409, 'VESSEL_ROSTER'));
    await assert.rejects(
      createEquipment(u.admin, { areaId: area, sec: 'D37-PV98', effectiveFrom: daysAgo(2) }),
      rejects(409, 'VESSEL_OVERLAP'),
    );
    const results = await Promise.allSettled(
      ['D37-PV98', 'D37-PV99'].map((sec) =>
        createEquipment(u.admin, { areaId: area, sec, effectiveFrom: yesterday }),
      ),
    );
    for (const result of results)
      if (result.status === 'fulfilled') replacements.push(result.value.equipment.id);
    assert.equal(replacements.length, 1);
    const rejected = results.find((r) => r.status === 'rejected');
    assert.ok(rejected && rejects(409, 'VESSEL_OVERLAP')(rejected.reason));
    const now = await inspectionContext(u.admin, area, yesterday);
    assert.deepEqual(
      now.roster.filter((item) => item.kind === 'vessel').map((item) => item.id),
      replacements,
    );
    await assert.rejects(
      updateEquipment(u.admin, replacements[0], {
        expectedVersion: 1,
        effectiveFrom: daysAgo(2),
      }),
      rejects(409, 'VESSEL_OVERLAP'),
    );
  } finally {
    for (const id of replacements) await pool().query('DELETE FROM cas_equipment WHERE id = $1', [id]);
    await pool().query('UPDATE cas_equipment SET retired_on = $1, version = $2 WHERE id = $3', [
      vessel.retiredOn,
      vessel.version,
      vessel.id,
    ]);
  }
});

test('exports are typed, scoped, limited and audited (UAT-44, A-08)', async () => {
  const file = await exportWorkbook(
    u.admin,
    'inspections',
    params({ from: yesterday, to: yesterday, areaId: 'rmk1-non-process' }),
  );
  assert.equal(file.filename, `cas-inspections-${yesterday}_${yesterday}.xlsx`);
  const files = unzip(file.body);
  const data = files.get('xl/worksheets/sheet1.xml')!;
  assert.ok(!/<f[ >]/.test(data), 'no formula cells');
  assert.ok(data.includes('=HYPERLINK') || [...files.values()].some((x) => x.includes('=HYPERLINK')));
  const breakdowns = unzip(
    (await exportWorkbook(u.admin, 'breakdowns', params({ from: yesterday, to: today }))).body,
  );
  assert.ok([...breakdowns.values()].some((x) => x.includes('Motor trip')));
  await exportWorkbook(u.viewer, 'watchlist', params({ from: daysAgo(30), to: today }));
  await exportWorkbook(u.viewer, 'trend', params({ metric: 'output_c', scope: 'plant' }));
  await assert.rejects(
    exportWorkbook(u.admin, 'inspections', params({ from: daysAgo(400), to: today })),
    rejects(413),
  );
  await assert.rejects(exportWorkbook(u.admin, 'sessions', params({})), rejects(404));
  assert.equal(await count("SELECT COUNT(*) AS n FROM cas_audit WHERE action = 'export.created'"), 5);
});
