// Fase 5: impor data lama (UAT-02/45/46) dan matriks keamanan mutasi (CAS-NF-001).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import {
  addBreakdownUpdate,
  addWatchUpdate,
  closeCompressedAirDb,
  closeWatch,
  commitImport,
  compressedAirDiscovery,
  correctInspection,
  createEquipment,
  createMeterEvent,
  createThreshold,
  createWatch,
  discardDraft,
  discardImport,
  endRelationship,
  getCompressedAirPool,
  historyReadings,
  importDetail,
  inspectionContext,
  linkDryer,
  listBreakdowns,
  listImports,
  retireEquipment,
  rollbackImport,
  saveDraft,
  stageImport,
  submitInspection,
  trendSeries,
  updateEquipment,
  watchDetail,
} from '@plant/compressed-air-core';
import { AppError, type CasAreaId, type CasEntry, type CasRole, type Identity } from '@plant/contracts';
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
  scopedAdmin: person('admin', ['rmk1-process']),
  admin: person('admin'),
};
const key = () => randomUUID();
const rejects = (status: number, code?: string) => (e: unknown) =>
  e instanceof AppError && e.status === status && (!code || e.code === code);
const pool = () => getCompressedAirPool();
async function count(sql: string, values: unknown[] = []) {
  const [[row]] = (await pool().query(sql, values)) as unknown as [[{ n: number }]];
  return Number(row.n);
}
const fixture = readFileSync(new URL('../fixtures/cas-legacy-sample.csv', import.meta.url));
const upload = (bytes: Buffer = fixture, filename = 'cas-legacy-sample.csv') => ({
  filename,
  content: bytes.toString('base64'),
});
let ids: Record<string, string> = {};

async function inspect(area: CasAreaId, date: string, entries: Record<string, CasEntry> = {}) {
  const ctx = await inspectionContext(u.admin, area, date);
  const values: Record<string, CasEntry> = {};
  for (const item of ctx.roster) {
    if (item.kind === 'vessel' || item.activeBreakdown) continue;
    values[item.id] = {
      status: item.kind === 'compressor' ? 'standby' : 'no-load',
      condensate: 'normal',
      ...entries[item.sec],
    };
  }
  return submitInspection(
    u.admin,
    area,
    date,
    {
      expectedVersion: null,
      values: {
        pressureBar: '7.2',
        line: ctx.area.line ? { rawMill: 'run', coolingTower: 'stop', flow: '120' } : null,
        measuredAt: new Date(`${date}T10:00:00+07:00`).toISOString(),
        entries: values,
      },
    },
    key(),
  );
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
    await pool().query(`DELETE FROM \`${table}\``);
  const [rows] = (await pool().query('SELECT id, sec FROM cas_equipment')) as unknown as [
    { id: string; sec: string }[],
  ];
  ids = Object.fromEntries(rows.map((r) => [r.sec, r.id]));
});
after(async () => {
  await closeCompressedAirDb();
});

test('legacy import stages, previews, commits and feeds dashboards (UAT-02/45/46)', async () => {
  // Dryer masuk hanya lewat relasi yang dikonfigurasi (UAT-02); D34-CX1 sengaja tanpa relasi.
  for (const [cx, ay] of [
    ['D31-CX1', 'D31-AY1'],
    ['D31-CX2', 'D31-AY2'],
  ])
    await linkDryer(u.admin, ids[cx], { dryerId: ids[ay], effectiveFrom: '2026-01-01' });
  // Sesi live tidak pernah ditimpa.
  assert.equal((await inspect('rmk1-non-process', '2026-11-03')).status, 201);

  await assert.rejects(stageImport(u.scopedAdmin, upload()), rejects(403));
  await assert.rejects(stageImport(u.inspector, upload()), rejects(403));
  await assert.rejects(stageImport(u.admin, upload(Buffer.from('PK\x03\x04xlsx'))), rejects(400));
  await assert.rejects(
    stageImport(u.admin, upload(Buffer.from([0x44, 0x61, 0x74, 0x65, 0xff]))),
    rejects(400, 'IMPORT_INVALID'),
  );

  const staged = await stageImport(u.admin, upload());
  const s = staged.preview.summary;
  assert.equal(staged.batch.status, 'staged');
  assert.deepEqual(
    [s.rows, s.quarantined, s.merged, s.sessions, s.events, s.openEvents],
    [15, 6, 1, 6, 3, 1],
  );
  const reasons = staged.preview.quarantine.map((q) => `${q.part}:${q.sec}:${q.reason}`).join('\n');
  assert.match(reasons, /baris:D37-CX4:Tag D37-CX4 tidak ada di master/);
  assert.match(reasons, /baris:D32-CX1:Area sudah punya inspeksi live/);
  assert.match(reasons, /dryer:D34-CX1:.*tepat satu relasi/);
  assert.match(reasons, /pv:D33-PV1:Tekanan D33-PV1 berbeda/);
  await assert.rejects(stageImport(u.admin, upload()), rejects(409, 'IMPORT_DUPLICATE'));
  assert.equal((await listImports(u.admin)).batches.length, 1);
  await assert.rejects(
    commitImport(u.admin, staged.batch.id, { expectedVersion: staged.batch.version + 1 }),
    rejects(409, 'VERSION_CONFLICT'),
  );

  const committed = await commitImport(u.admin, staged.batch.id, { expectedVersion: 1 });
  assert.deepEqual([committed.sessions, committed.events], [6, 3]);
  assert.equal(
    await count('SELECT COUNT(*) AS n FROM cas_sessions WHERE import_batch_id = ?', [committed.id]),
    6,
  );
  assert.equal(
    await count(
      "SELECT COUNT(*) AS n FROM cas_sessions WHERE area_id = 'rmk1-non-process' AND import_batch_id IS NULL",
    ),
    1,
  );
  assert.equal(
    await count('SELECT COUNT(*) AS n FROM cas_import_rows WHERE batch_id = ? AND session_id IS NOT NULL', [
      committed.id,
    ]),
    8,
  );
  const detail = await importDetail(u.admin, committed.id);
  assert.equal(detail.batch.status, 'committed');
  assert.ok(detail.rows.some((r) => r.rowNo === 4 && r.disposition === 'quarantined'));

  // Breakdown: run tertutup bertanda perkiraan, run terbuka tetap aktif (UAT-46).
  const events = await listBreakdowns(u.viewer, new URLSearchParams({ status: 'all' }));
  const cx1 = events.items.find((e) => e.sec === 'D31-CX1')!;
  const cx2 = events.items.find((e) => e.sec === 'D31-CX2')!;
  assert.deepEqual([cx1.status, cx1.imported, cx1.endEstimated], ['active', true, false]);
  assert.deepEqual([cx2.status, cx2.endEstimated, cx2.reason], ['solved', true, 'Motor trip']);
  assert.ok(events.items.some((e) => e.sec === 'D31-AY2' && e.endEstimated));

  // Data impor dipakai trend dan History seperti data live (UAT-45).
  const pv = await trendSeries(
    u.viewer,
    new URLSearchParams({
      metric: 'pressure',
      scope: 'unit',
      equipmentId: ids['D31-PV1'],
      from: '2026-11-01',
      to: '2026-11-30',
    }),
  );
  assert.equal(pv.series[0].values[pv.dates.indexOf('2026-11-03')], 7.1);
  assert.equal(pv.series[0].values[pv.dates.indexOf('2026-11-10')], 7);
  const history = await historyReadings(
    u.viewer,
    new URLSearchParams({ from: '2026-11-01', to: '2026-11-30', equipmentId: ids['D31-AY1'] }),
  );
  assert.ok(history.items.some((r) => r.pdpC === '-100' && r.inletC === null));

  // Rollback bersih; hash bebas diunggah ulang.
  await assert.rejects(
    rollbackImport(u.admin, committed.id, { expectedVersion: 2, reason: 'x' }),
    rejects(400),
  );
  const removed = await rollbackImport(u.admin, committed.id, { expectedVersion: 2, reason: 'Uji rollback' });
  assert.equal(removed.sessions, 6);
  assert.equal(await count('SELECT COUNT(*) AS n FROM cas_sessions WHERE import_batch_id IS NOT NULL'), 0);
  assert.equal(await count('SELECT COUNT(*) AS n FROM cas_breakdowns'), 0);
  assert.equal(await count("SELECT COUNT(*) AS n FROM cas_sessions WHERE area_id = 'rmk1-non-process'"), 1);
  assert.equal((await importDetail(u.admin, committed.id)).batch.status, 'rolled_back');

  // Unggah ulang, buang, unggah lagi, commit; lalu inspeksi live meneruskan breakdown impor.
  const again = await stageImport(u.admin, upload());
  await discardImport(u.admin, again.batch.id, { expectedVersion: 1, reason: 'Salah file' });
  const third = await stageImport(u.admin, upload());
  const live = await commitImport(u.admin, third.batch.id, { expectedVersion: 1 });
  assert.equal((await inspect('rmk1-process', '2026-11-24')).body.carried, 1);
  await assert.rejects(
    rollbackImport(u.admin, live.id, { expectedVersion: 2, reason: 'Uji dependensi' }),
    rejects(409, 'IMPORT_DEPENDENT'),
  );
  assert.equal(await count('SELECT COUNT(*) AS n FROM cas_sessions WHERE import_batch_id = ?', [live.id]), 6);
  const audit = await count("SELECT COUNT(*) AS n FROM cas_audit WHERE target_type = 'import'");
  assert.equal(audit, 7, 'staged ×3, committed ×2, rolled_back, discarded');
});

test('import corrections preserve individual timestamps and serialize with rollback', async () => {
  const area = 'rmk1-non-process';
  for (const day of ['11', '12']) {
    const date = `2026-10-${day}`;
    const csv = [
      'Timestamp,Date,Kompresor,Status Kompressor,Condensate,Pressure D32-PV1 (bar)',
      `${day}/10/2026 08:00:00,${day}/10/2026,D32-CX1,Standby,Normal,8.2`,
      `${day}/10/2026 11:00:00,${day}/10/2026,D32-CX2,Standby,Normal,8.2`,
    ].join('\n');
    const staged = await stageImport(u.admin, upload(Buffer.from(csv)));
    const batch = await commitImport(u.admin, staged.batch.id, { expectedVersion: 1 });
    const ctx = await inspectionContext(u.admin, area, date);
    const session = ctx.session!;
    assert.deepEqual(
      ctx.roster.map((unit) => unit.sec),
      ['D32-CX1', 'D32-CX2', 'D32-PV1'],
    );
    const correction = () =>
      correctInspection(
        u.admin,
        session.id,
        {
          expectedVersion: session.version,
          reason: 'Koreksi tekanan PV',
          values: { ...session.values!, pressureBar: '8.3' },
        },
        key(),
      );
    const rollback = () => rollbackImport(u.admin, batch.id, { expectedVersion: 2, reason: 'Uji rollback' });
    const history = () =>
      historyReadings(u.viewer, new URLSearchParams({ from: date, to: date, areaId: area }));
    const before = (await history()).items.map((r) => [r.sec, r.measuredAt]).sort();
    assert.equal(new Set(before.map((r) => r[1])).size, 2);
    if (day === '11') {
      await correction();
      const revised = (await history()).items;
      assert.deepEqual(revised.map((r) => [r.sec, r.measuredAt]).sort(), before);
      assert.ok(revised.every((r) => r.revision === 2));
      await assert.rejects(rollback(), rejects(409, 'IMPORT_DEPENDENT'));
    } else {
      const [edited, removed] = await Promise.allSettled([correction(), rollback()]);
      if (edited.status === 'fulfilled') {
        assert.ok(removed.status === 'rejected' && rejects(409, 'IMPORT_DEPENDENT')(removed.reason));
        assert.ok((await history()).items.some((r) => r.revision === 2));
      } else {
        assert.ok(rejects(404)(edited.reason));
        assert.equal(removed.status, 'fulfilled');
        assert.equal((await history()).items.length, 0);
      }
    }
  }
});

test('a partial import without vessel readings can be corrected without inventing data', async () => {
  const csv = Buffer.from(
    'Date,Kompresor,Status Kompressor,Flow Cooling Tower TQ.1\n14/10/2026,D31-CX1,Standby,900\n',
  );
  const staged = await stageImport(u.admin, upload(csv));
  await commitImport(u.admin, staged.batch.id, { expectedVersion: 1 });
  const context = () => inspectionContext(u.admin, 'rmk1-process', '2026-10-14');
  const ctx = await context();
  const session = ctx.session!;
  assert.deepEqual(
    ctx.roster.map((unit) => unit.sec),
    ['D31-CX1'],
  );
  assert.equal(session.values?.line?.flow, '900');
  const values = { ...session.values!, line: { ...session.values!.line, flow: '950' } };
  await correctInspection(
    u.admin,
    session.id,
    { expectedVersion: 1, reason: 'Koreksi nilai flow', values },
    key(),
  );
  const corrected = (await context()).session!;
  assert.equal(corrected.values?.line?.flow, '950');
  assert.equal(corrected.values?.pressureBar, '');
  assert.equal(corrected.values?.entries[ids['D31-CX1']].condensate, null);
});

test('an import does not wait on an unrelated area lock during commit or rollback', async () => {
  const staged = await stageImport(
    u.admin,
    upload(Buffer.from('Date,Kompresor,Status Kompressor\n15/10/2026,D32-CX1,Standby\n')),
  );
  const connection = await pool().getConnection();
  const timer = new AbortController();
  try {
    await connection.beginTransaction();
    await connection.execute('SELECT id FROM cas_areas WHERE id = ? FOR UPDATE', ['jetty-process']);
    const deadline = setTimeout(4000, null, { signal: timer.signal }).then(() => {
      throw Error('Import waited on the unrelated Jetty area lock');
    });
    await Promise.race([
      deadline,
      (async () => {
        const batch = await commitImport(u.admin, staged.batch.id, { expectedVersion: 1 });
        const result = await rollbackImport(u.admin, batch.id, {
          expectedVersion: 2,
          reason: 'Uji area terpisah',
        });
        assert.equal(result.sessions, 1);
      })(),
    ]);
  } finally {
    timer.abort();
    await connection.rollback();
    connection.release();
  }
});

test('a Watchlist source and import rollback cannot leave a dangling reading reference', async () => {
  const csv = Buffer.from('Date,Kompresor,Status Kompressor\n13/10/2026,D32-CX1,Standby\n');
  const staged = await stageImport(u.admin, upload(csv));
  const batch = await commitImport(u.admin, staged.batch.id, { expectedVersion: 1 });
  const readings = () =>
    historyReadings(u.viewer, new URLSearchParams({ from: '2026-10-13', to: '2026-10-13' }));
  const [source] = (await readings()).items;
  const body = {
    equipmentId: source.equipmentId,
    parameter: 'output_c',
    finding: 'Verifikasi sumber',
    pic: 'A',
    sourceRef: source.id,
  };
  await assert.rejects(
    createWatch(u.inspector, { ...body, equipmentId: ids['D32-CX2'] }, key()),
    rejects(404),
  );
  const [watch, removed] = await Promise.allSettled([
    createWatch(u.inspector, body, key()),
    rollbackImport(u.admin, batch.id, { expectedVersion: 2, reason: 'Uji rollback' }),
  ]);
  if (watch.status === 'fulfilled') {
    assert.ok(removed.status === 'rejected' && rejects(409, 'IMPORT_DEPENDENT')(removed.reason));
    assert.equal((await readings()).items[0].id, source.id);
  } else {
    assert.ok(rejects(404)(watch.reason));
    assert.equal(removed.status, 'fulfilled');
    assert.deepEqual((await readings()).items, []);
  }
});

test('mutations deny viewers and out-of-scope users; inputs stay data (CAS-NF-001)', async () => {
  const any = randomUUID();
  const mutations: [string, (actor: Identity) => Promise<unknown>][] = [
    [
      'saveDraft',
      (a) => saveDraft(a, 'rmk2-process', '2026-12-01', { expectedVersion: null, values: { entries: {} } }),
    ],
    ['discardDraft', (a) => discardDraft(a, 'rmk2-process', '2026-12-01', { expectedVersion: 1 })],
    [
      'submitInspection',
      (a) =>
        submitInspection(
          a,
          'rmk2-process',
          '2026-12-01',
          { expectedVersion: null, values: { entries: {} } },
          key(),
        ),
    ],
    [
      'correctInspection',
      (a) =>
        correctInspection(
          a,
          any,
          { expectedVersion: 1, reason: 'Koreksi uji', values: { entries: {} } },
          key(),
        ),
    ],
    ['addBreakdownUpdate', (a) => addBreakdownUpdate(a, any, { note: 'x' }, key())],
    [
      'createEquipment',
      (a) => createEquipment(a, { areaId: 'rmk2-process', sec: 'D35-CX99', effectiveFrom: '2026-01-01' }),
    ],
    ['updateEquipment', (a) => updateEquipment(a, ids['D35-CX1'], { expectedVersion: 1, name: 'x' })],
    [
      'retireEquipment',
      (a) => retireEquipment(a, ids['D35-CX1'], { expectedVersion: 1, retiredOn: '2026-12-01' }),
    ],
    [
      'createThreshold',
      (a) =>
        createThreshold(a, {
          scopeType: 'area',
          scopeId: 'rmk2-process',
          parameter: 'pv_min_bar',
          value: '6',
          effectiveFrom: '2026-12-01',
          approvedBy: 'x',
        }),
    ],
    [
      'linkDryer',
      (a) => linkDryer(a, ids['D35-CX1'], { dryerId: ids['D35-AY1'], effectiveFrom: '2026-01-01' }),
    ],
    ['endRelationship', (a) => endRelationship(a, any, { endedOn: '2026-12-01' })],
    [
      'createMeterEvent',
      (a) =>
        createMeterEvent(a, ids['D35-CX1'], {
          type: 'reset',
          occurredAt: '2026-11-01T00:00:00Z',
          meterAfter: '0',
          notes: 'x',
        }),
    ],
    [
      'createWatch',
      (a) =>
        createWatch(a, { equipmentId: ids['D35-CX1'], parameter: 'other', finding: 'x', pic: 'x' }, key()),
    ],
    ['addWatchUpdate', (a) => addWatchUpdate(a, any, { note: 'x' }, key())],
    ['closeWatch', (a) => closeWatch(a, any, { reason: 'x' }, key())],
    ['stageImport', (a) => stageImport(a, upload())],
    ['commitImport', (a) => commitImport(a, any, { expectedVersion: 1 })],
    ['rollbackImport', (a) => rollbackImport(a, any, { expectedVersion: 1, reason: 'Uji akses' })],
    ['discardImport', (a) => discardImport(a, any, { expectedVersion: 1, reason: 'Uji akses' })],
  ];
  const before = await count('SELECT COUNT(*) AS n FROM cas_audit');
  for (const [name, run] of mutations) {
    await assert.rejects(run(u.viewer), rejects(403), `viewer ${name}`);
    // Inspector ber-scope RMK1: area lain dijawab 403 (role) atau 404 (tidak terlihat), tidak pernah berhasil.
    await assert.rejects(
      run(u.scoped),
      (e: unknown) => e instanceof AppError && (e.status === 403 || e.status === 404),
      `scoped ${name}`,
    );
  }
  assert.equal(await count('SELECT COUNT(*) AS n FROM cas_audit'), before, 'denied calls write nothing');

  // Kata kunci berisi SQL tetap data: hasil kosong atau 4xx, bukan galat database.
  const injection = "' OR 1=1 --";
  assert.equal((await compressedAirDiscovery(u.viewer, injection)).equipment.length, 0);
  for (const p of [{ status: injection }, { equipmentId: injection }, { kind: injection }] as Record<
    string,
    string
  >[])
    await historyReadings(u.viewer, new URLSearchParams({ from: '2026-11-01', to: '2026-11-30', ...p })).then(
      (r) => assert.equal(r.items.length, 0),
      (e) => assert.ok(e instanceof AppError && e.status < 500, String(e)),
    );
  // Teks seperti skrip disimpan dan dikembalikan apa adanya; React yang meng-escape saat render.
  const script = '<script>alert(1)</script> =HYPERLINK("x")';
  const item = await createWatch(
    u.inspector,
    { equipmentId: ids['D35-CX1'], parameter: 'other', finding: script, pic: 'PIC' },
    key(),
  );
  assert.equal((await watchDetail(u.viewer, item.body.item.id)).item.finding, script);
});
