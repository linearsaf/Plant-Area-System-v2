import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  addBreakdownUpdate,
  breakdownDetail,
  closeCompressedAirDb,
  compressedAirAudit,
  compressedAirPortalSummary,
  correctInspection,
  getCompressedAirPool,
  inspectionContext,
  listBreakdowns,
  saveDraft,
  sessionRevisions,
  submitInspection,
} from '@plant/compressed-air-core';
import {
  AppError,
  wibDate,
  type CasAreaId,
  type CasEntry,
  type CasRole,
  type CasValues,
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
  inspector2: person('inspector'),
  scoped: person('inspector', ['rmk1-process']),
  admin: person('admin'),
};
const key = () => randomUUID();
const rejects = (status: number, code?: string) => (e: unknown) =>
  e instanceof AppError && e.status === status && (!code || e.code === code);
const today = wibDate();
const daysAgo = (n: number) => wibDate(Date.now() - n * 86_400_000);
/** 10:00 WIB on a business date. */
const at = (date: string, hour = 10) =>
  new Date(`${date}T${String(hour).padStart(2, '0')}:00:00+07:00`).toISOString();

type Context = Awaited<ReturnType<typeof inspectionContext>>;
/** Smallest complete inspection: PV, RMK context, compressors Standby and dryers No Load. */
function complete(ctx: Context, overrides: Record<string, CasEntry> = {}, measuredAt?: string): CasValues {
  const entries: Record<string, CasEntry> = {};
  for (const item of ctx.roster) {
    if (item.kind === 'vessel' || item.activeBreakdown) continue;
    entries[item.id] = { status: item.kind === 'compressor' ? 'standby' : 'no-load', condensate: 'normal' };
  }
  return {
    pressureBar: '7.2',
    line: ctx.area.line ? { rawMill: 'run', coolingTower: 'run', flow: '120' } : null,
    measuredAt: measuredAt ?? null,
    entries: { ...entries, ...overrides },
  };
}
const unit = (ctx: Context, sec: string) => ctx.roster.find((r) => r.sec === sec)!;

before(async () => {
  // Disposable test database: start from an empty transaction history; seeded master data stays.
  const pool = getCompressedAirPool();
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
    await pool.query(`DELETE FROM \`${table}\``);
});
after(async () => {
  await closeCompressedAirDb();
});

test('seeded roster matches the PRD inventory (UAT-07, UAT-09)', async () => {
  const rmk1 = await inspectionContext(u.admin, 'rmk1-process', today);
  const count = (kind: string) => rmk1.roster.filter((r) => r.kind === kind).length;
  assert.deepEqual([count('compressor'), count('dryer'), count('vessel')], [8, 8, 1]);
  assert.equal(rmk1.area.line, 1);
  assert.equal(rmk1.minimumBar, '6.5');
  const d36 = await inspectionContext(u.admin, 'rmk2-non-process', today);
  assert.deepEqual(
    ['compressor', 'dryer', 'vessel'].map((k) => d36.roster.filter((r) => r.kind === k).length),
    [3, 0, 1],
  );
  assert.equal(d36.minimumBar, '8.5');
  assert.equal(d36.area.line, null);
  assert.match(d36.reference.label, /Referensi tanpa tanggal/);
  const [[{ total, unique }]] = (await getCompressedAirPool().query(
    'SELECT COUNT(*) AS total, COUNT(DISTINCT sec) AS `unique` FROM cas_equipment WHERE retired_on IS NULL',
  )) as unknown as [[{ total: number; unique: number }]];
  assert.equal(Number(total), 78);
  assert.equal(Number(unique), 78);
});

test('area scope and roles are enforced on the server (UAT-04)', async () => {
  await assert.rejects(inspectionContext(u.scoped, 'rmk2-process', today), rejects(404));
  await inspectionContext(u.scoped, 'rmk1-process', today);
  await assert.rejects(
    saveDraft(u.viewer, 'rmk1-process', today, {
      expectedVersion: null,
      values: { pressureBar: '7', entries: {} },
    }),
    rejects(403),
  );
  // Inspector cannot backfill a past date; Admin can.
  await assert.rejects(
    saveDraft(u.inspector, 'fmd1-process', daysAgo(3), {
      expectedVersion: null,
      values: { pressureBar: '7', entries: {} },
    }),
    rejects(403),
  );
  const summary = await compressedAirPortalSummary(u.scoped);
  assert.ok(summary.headline);
});

test('drafts resume, stay owned, and use optimistic versions (UAT-10)', async () => {
  const area = 'fmd1-process';
  const first = await saveDraft(u.inspector, area, today, {
    expectedVersion: null,
    values: { pressureBar: '7.1', entries: {} },
  });
  assert.equal(first.created, true);
  // A second tab asking to create returns the existing draft instead of overwriting it.
  const again = await saveDraft(u.inspector, area, today, {
    expectedVersion: null,
    values: { pressureBar: '9', entries: {} },
  });
  assert.equal(again.created, false);
  assert.equal(again.values?.pressureBar, '7.1');
  await assert.rejects(
    saveDraft(u.inspector2, area, today, {
      expectedVersion: null,
      values: { pressureBar: '7', entries: {} },
    }),
    rejects(409, 'DRAFT_OWNED'),
  );
  const next = await saveDraft(u.inspector, area, today, {
    expectedVersion: 1,
    values: { pressureBar: '7.3', entries: {} },
  });
  assert.equal(next.session.version, 2);
  await assert.rejects(
    saveDraft(u.inspector, area, today, { expectedVersion: 1, values: { pressureBar: '7.4', entries: {} } }),
    rejects(409, 'VERSION_CONFLICT'),
  );
  const ctx = await inspectionContext(u.inspector, area, today);
  assert.equal(ctx.session?.status, 'draft');
  assert.equal(ctx.session?.values?.pressureBar, '7.3');
  assert.equal(ctx.permissions.edit, true);
  assert.equal((await inspectionContext(u.inspector2, area, today)).permissions.edit, false);
});

test('an empty PV blocks submit (UAT-11)', async () => {
  const ctx = await inspectionContext(u.inspector, 'rmp-process', today);
  await assert.rejects(
    submitInspection(
      u.inspector,
      'rmp-process',
      today,
      { expectedVersion: null, values: { ...complete(ctx), pressureBar: '' } },
      key(),
    ),
    rejects(400, 'INSPECTION_INVALID'),
  );
  // A zero reading is a real value, not an empty one.
  const zero = await submitInspection(
    u.inspector,
    'rmp-process',
    today,
    { expectedVersion: null, values: { ...complete(ctx), pressureBar: '0' } },
    key(),
  );
  assert.equal(zero.status, 201);
  const stored = await inspectionContext(u.viewer, 'rmp-process', today);
  assert.equal(stored.session?.values?.pressureBar, '0');
});

test('submit is atomic and a retry never duplicates sessions or events (UAT-12, CAS-DI-004)', async () => {
  const area = 'rmk1-process';
  const ctx = await inspectionContext(u.inspector, area, today);
  const cx = unit(ctx, 'D31-CX1');
  const values = complete(ctx, {
    [cx.id]: { status: 'breakdown', breakdown: { reason: 'Motor trip', pic: 'Mekanik A' } },
  });
  const body = { expectedVersion: null, values };
  const k = key();
  await assert.rejects(
    submitInspection(u.inspector, area, today, body, k, {
      afterEvents: async () => {
        throw new Error('injected failure');
      },
    }),
    /injected failure/,
  );
  const afterFailure = await inspectionContext(u.inspector, area, today);
  assert.equal(afterFailure.session, null);
  assert.equal(unit(afterFailure, 'D31-CX1').activeBreakdown, null);

  const ok = await submitInspection(u.inspector, area, today, body, k);
  assert.equal(ok.status, 201);
  assert.equal(ok.replayed, false);
  assert.equal(ok.body.opened.length, 1);
  const replay = await submitInspection(u.inspector, area, today, body, k);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.body, ok.body);
  // A different key after submit is refused instead of creating a second session.
  await assert.rejects(submitInspection(u.inspector, area, today, body, key()), rejects(409));
  const list = await listBreakdowns(u.viewer, new URLSearchParams({ status: 'active', area }));
  assert.equal(list.items.length, 1);
  const [[{ n }]] = (await getCompressedAirPool().query(
    "SELECT COUNT(*) AS n FROM cas_sessions s JOIN cas_session_revisions r ON r.session_id=s.id WHERE s.area_id='rmk1-process'",
  )) as unknown as [[{ n: number }]];
  assert.equal(Number(n), 1);
});

test('breakdown opens, carries forward, records progress and is solved as-of dates (UAT-25..29)', async () => {
  const area = 'rmk2-process';
  const [d1, d2, d3] = [daysAgo(3), daysAgo(2), daysAgo(1)];
  const c1 = await inspectionContext(u.admin, area, d1);
  const cx = unit(c1, 'D35-CX2');
  const opened = await submitInspection(
    u.admin,
    area,
    d1,
    {
      expectedVersion: null,
      values: complete(
        c1,
        {
          [cx.id]: {
            status: 'breakdown',
            runningHours: '15000',
            breakdown: {
              reason: 'Kebocoran oli',
              pic: 'Mekanik B',
              action: 'Ganti seal',
              startedAt: at(d1, 8),
            },
          },
        },
        at(d1),
      ),
    },
    key(),
  );
  const eventId = opened.body.opened[0];
  assert.ok(eventId);

  // Day 2: the event carries forward and counts as complete without new readings.
  const c2 = await inspectionContext(u.admin, area, d2);
  assert.equal(unit(c2, 'D35-CX2').activeBreakdown?.id, eventId);
  const carried = await submitInspection(
    u.admin,
    area,
    d2,
    { expectedVersion: null, values: complete(c2, {}, at(d2)) },
    key(),
  );
  assert.equal(carried.body.carried, 1);
  assert.equal(carried.body.opened.length, 0);

  const progress = await addBreakdownUpdate(
    u.inspector,
    eventId,
    { note: 'Seal dipesan', pic: 'Gudang' },
    key(),
  );
  assert.equal(progress.status, 201);
  await assert.rejects(addBreakdownUpdate(u.viewer, eventId, { note: 'x' }, key()), rejects(403));

  // Day 3: Solved with resolution details, then a new operating status.
  const c3 = await inspectionContext(u.admin, area, d3);
  assert.equal(unit(c3, 'D35-CX2').activeBreakdown?.latestUpdate?.note, 'Seal dipesan');
  await assert.rejects(
    submitInspection(
      u.admin,
      area,
      d3,
      {
        expectedVersion: null,
        values: complete(c3, { [cx.id]: { resolve: true, status: 'breakdown' } }, at(d3)),
      },
      key(),
    ),
    rejects(400, 'INSPECTION_INVALID'),
  );
  const solved = await submitInspection(
    u.admin,
    area,
    d3,
    {
      expectedVersion: null,
      values: complete(
        c3,
        {
          [cx.id]: {
            resolve: true,
            status: 'standby',
            condensate: 'normal',
            resolution: { action: 'Seal diganti', resolvedBy: 'Mekanik B', resolvedAt: at(d3, 9) },
          },
        },
        at(d3),
      ),
    },
    key(),
  );
  assert.deepEqual(solved.body.solved, [eventId]);

  const detail = await breakdownDetail(u.viewer, eventId);
  assert.equal(detail.status, 'solved');
  assert.equal(detail.endedAt, at(d3, 9));
  assert.equal(detail.updates.length, 1);
  await assert.rejects(
    addBreakdownUpdate(u.inspector, eventId, { note: 'late' }, key()),
    rejects(409, 'BREAKDOWN_SOLVED'),
  );
  assert.equal(
    (await listBreakdowns(u.viewer, new URLSearchParams({ status: 'active', area }))).items.length,
    0,
  );
  assert.equal(
    (await listBreakdowns(u.viewer, new URLSearchParams({ status: 'solved', area }))).items.length,
    1,
  );
  // As-of: the event is active on day 2 and gone today.
  assert.equal(unit(await inspectionContext(u.viewer, area, d2), 'D35-CX2').activeBreakdown?.id, eventId);
  assert.equal(unit(await inspectionContext(u.viewer, area, today), 'D35-CX2').activeBreakdown, null);
});

test('admin correction adds an immutable revision and cannot open breakdowns (UAT-13, CAS-DI-005)', async () => {
  const area = 'jetty-process';
  const date = daysAgo(2);
  const ctx = await inspectionContext(u.admin, area, date);
  const sent = await submitInspection(
    u.admin,
    area,
    date,
    { expectedVersion: null, values: complete(ctx, {}, at(date)) },
    key(),
  );
  const sessionId = sent.body.session.id;
  await assert.rejects(
    correctInspection(
      u.inspector,
      sessionId,
      { expectedVersion: 1, reason: 'Salah ketik PV', values: complete(ctx) },
      key(),
    ),
    rejects(403),
  );
  const cx = unit(ctx, 'D38-CX1');
  await assert.rejects(
    correctInspection(
      u.admin,
      sessionId,
      {
        expectedVersion: 1,
        reason: 'Coba buka breakdown',
        values: complete(ctx, { [cx.id]: { status: 'breakdown', breakdown: { reason: 'x', pic: 'y' } } }),
      },
      key(),
    ),
    rejects(400, 'INSPECTION_INVALID'),
  );
  const fixed = await correctInspection(
    u.admin,
    sessionId,
    { expectedVersion: 1, reason: 'Salah ketik PV', values: { ...complete(ctx), pressureBar: '6.8' } },
    key(),
  );
  assert.equal(fixed.body.session.revision, 2);
  const revisions = await sessionRevisions(u.viewer, sessionId);
  assert.deepEqual(
    revisions.items.map((r) => [r.revision, r.current, r.reason]),
    [
      [1, false, null],
      [2, true, 'Salah ketik PV'],
    ],
  );
  const after = await inspectionContext(u.viewer, area, date);
  assert.equal(after.session?.values?.pressureBar, '6.8');
  assert.equal(after.session?.correctionReason, 'Salah ketik PV');
});

test('every mutation is audited (UAT-47)', async () => {
  const actions = new Set<string>();
  let cursor: string | null = null;
  do {
    const page = await compressedAirAudit(u.admin, cursor);
    for (const item of page.items) actions.add(item.action);
    cursor = page.nextCursor;
  } while (cursor);
  for (const action of [
    'inspection.submitted',
    'inspection.corrected',
    'breakdown.opened',
    'breakdown.progress',
    'breakdown.solved',
  ])
    assert.ok(actions.has(action), action);
  await assert.rejects(compressedAirAudit(u.inspector, null), rejects(403));
  // Filter (audit UX AU-01): kelompok aksi, area dan tanggal mempersempit tanpa keluar dari scope.
  const breakdownsOnly = await compressedAirAudit(u.admin, null, { group: 'breakdown' });
  assert.ok(breakdownsOnly.items.length > 0);
  assert.ok(breakdownsOnly.items.every((i) => i.action.startsWith('breakdown.')));
  const inArea = await compressedAirAudit(u.admin, null, { areaId: 'rmk1-process' });
  assert.ok(inArea.items.every((i) => i.areaId === 'rmk1-process'));
  const future = await compressedAirAudit(u.admin, null, { from: '2099-01-01', to: '2099-01-31' });
  assert.equal(future.items.length, 0);
  await assert.rejects(compressedAirAudit(u.admin, null, { group: 'x' }), rejects(400));
});
