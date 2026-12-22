import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from '@cantoo/pdf-lib';
import { eq } from 'drizzle-orm';
import {
  actionableNotifications,
  checkRevision,
  closeDrawingsDb,
  createDrawing,
  createLegacyDrawing,
  createRequest,
  createRevision,
  decideApproval,
  drafterDecision,
  drawingDetail,
  drawingsDiscovery,
  drawingsSchema,
  getDrawingsDb,
  hacSuggestions,
  listDrawings,
  listMasters,
  listNotifications,
  listTasks,
  markNotificationsRead,
  requestDetail,
  reviewRequest,
  revisionFile,
  stageUpload,
  submitRevision,
  updateApprovalPlan,
  updateDrawing,
  voidDrawing,
  type DirectoryPerson,
} from '@plant/drawings-core';
import { AppError, type DrawingsRole, type Identity } from '@plant/contracts';
if (
  process.env.TEST_DATABASE !== '1' ||
  !process.env.DRAWINGS_DATABASE_URL?.includes('127.0.0.1:13306/plant_drawings')
)
  throw Error('Isolated database required.');

let dir: string, discipline: string;
const person = (role: DrawingsRole, name: string = role): Identity => ({
  id: randomUUID(),
  name: `${name} ${randomUUID().slice(0, 4)}`,
  email: `${name}@example.test`,
  position: '',
  portalAdmin: false,
  mustChangePassword: false,
  grants: [{ appId: 'drawings', role }],
});
const u = {
  viewer: person('viewer'),
  drafter: person('drafter'),
  drafter2: person('drafter', 'drafter2'),
  leader: person('leader'),
  approver: person('approver'),
  head: person('head'),
  admin: person('admin'),
};
const people: DirectoryPerson[] = Object.values(u).map((p) => ({
  id: p.id,
  name: p.name,
  position: '',
  role: (p.grants[0] as { role: string }).role,
}));
const directory = async () => people;
const key = () => randomUUID();
const rejects = (status: number, code?: string) => (e: unknown) =>
  e instanceof AppError && e.status === status && (!code || e.code === code);

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'drawings-flow-'));
  process.env.DRAWINGS_STORAGE_DRIVER = 'fs';
  process.env.DRAWINGS_STORAGE_PATH = join(dir, 'store');
  discipline = (await listMasters()).disciplines.find((d) => d.active)!.id;
});
after(async () => {
  await closeDrawingsDb();
  await rm(dir, { recursive: true, force: true });
});
async function stagedPdf(owner: Identity) {
  const doc = await PDFDocument.create();
  doc.addPage([842, 595]);
  const bytes = await doc.save();
  const path = join(dir, randomUUID());
  await writeFile(path, bytes);
  const staged = await stageUpload(owner, 'pdf', 'x.pdf', 'application/pdf', {
    path,
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    head: Buffer.from(bytes.subarray(0, 64)),
  });
  return staged.fileId;
}
const v = async (id: string) => (await drawingDetail(u.admin, id)).version;
async function draft(owner = u.drafter) {
  const r = await createDrawing(
    owner,
    {
      number: `IT-${randomUUID().slice(0, 8)}`,
      title: 'IT',
      hac: 'H',
      disciplineId: discipline,
      fileId: await stagedPdf(owner),
    },
    key(),
  );
  return r.body as { id: string; revisionId: string };
}
async function release(d: { id: string; revisionId: string }, withL2 = false) {
  await submitRevision(
    d.id === '' ? u.drafter : await ownerOf(d.id),
    d.revisionId,
    { expectedVersion: await v(d.id) },
    key(),
  );
  await checkRevision(
    u.leader,
    d.revisionId,
    {
      expectedVersion: await v(d.id),
      decision: 'approve',
      approverL1Id: u.approver.id,
      approverL2Id: withL2 ? u.head.id : null,
    },
    key(),
    directory,
  );
  await decideApproval(
    u.approver,
    1,
    d.revisionId,
    { expectedVersion: await v(d.id), decision: 'approve' },
    key(),
  );
  if (withL2)
    await decideApproval(
      u.head,
      2,
      d.revisionId,
      { expectedVersion: await v(d.id), decision: 'approve' },
      key(),
    );
}
async function ownerOf(id: string) {
  const ownerId = (await drawingDetail(u.admin, id)).owner.id;
  return Object.values(u).find((p) => p.id === ownerId)!;
}

test('a failed stamp request leaves Final Approval pending and the same request can retry', async (t) => {
  const d = await draft();
  await submitRevision(u.drafter, d.revisionId, { expectedVersion: await v(d.id) }, key());
  await checkRevision(
    u.leader,
    d.revisionId,
    { expectedVersion: await v(d.id), decision: 'approve', approverL1Id: u.approver.id },
    key(),
    directory,
  );
  const pending = await drawingDetail(u.admin, d.id);
  const working = await revisionFile(u.drafter, d.revisionId, 'view');
  const request = { expectedVersion: pending.version, decision: 'approve' };
  const approvalKey = key();
  const renderer = 'http://renderer.example.test';
  const savedEnv = {
    DRAWINGS_RENDERER_URL: process.env.DRAWINGS_RENDERER_URL,
    SERVICE_TOKEN: process.env.SERVICE_TOKEN,
    PUBLIC_ORIGIN: process.env.PUBLIC_ORIGIN,
  };
  t.after(() => {
    for (const [name, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  process.env.DRAWINGS_RENDERER_URL = renderer;
  process.env.SERVICE_TOKEN = 'integration-fixture';
  process.env.PUBLIC_ORIGIN = 'https://plant.example.test';
  const stampedDoc = await PDFDocument.create();
  stampedDoc.addPage([842, 595]);
  const stampedBytes = Buffer.from(await stampedDoc.save());
  const stampedSha = createHash('sha256').update(stampedBytes).digest('hex');
  let stampRequests = 0;
  const originalFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (String(input) === `${renderer}/internal/pdf/stamp`) {
      stampRequests += 1;
      if (stampRequests === 1) return new Response(null, { status: 503 });
      return new Response(stampedBytes, {
        headers: {
          'x-plant-pdf-cached': '1',
          'x-plant-pdf-sha256': stampedSha,
          'x-plant-page-count': '1',
          'x-plant-stamp-x': '0.05',
          'x-plant-stamp-y': '0.9',
          'x-plant-stamp-scale': 'md',
        },
      });
    }
    if (String(input).startsWith(`${renderer}/`)) return new Response(null, { status: 503 });
    return originalFetch(input, init);
  });

  await assert.rejects(
    decideApproval(u.approver, 1, d.revisionId, request, approvalKey),
    rejects(503, 'RENDERER_UNAVAILABLE'),
  );
  const failed = await drawingDetail(u.admin, d.id);
  assert.equal(failed.version, pending.version);
  assert.equal(failed.current?.status, 'waiting_approval_1');
  assert.equal(failed.current?.verifyToken, null);
  assert.equal(failed.released, null);
  assert.deepEqual(failed.workflow.actions, pending.workflow.actions);

  await decideApproval(u.approver, 1, d.revisionId, request, approvalKey);
  await decideApproval(u.approver, 1, d.revisionId, request, approvalKey);
  const released = await drawingDetail(u.admin, d.id);
  assert.equal(stampRequests, 2);
  assert.equal(released.released?.id, d.revisionId);
  assert.match(released.released?.verifyToken ?? '', /^[A-Za-z0-9_-]{32}$/);
  assert.equal(released.workflow.actions.length, pending.workflow.actions.length + 1);
  const issued = await revisionFile(u.viewer, d.revisionId, 'view');
  assert.notEqual(issued.file.id, working.file.id);
});

test('Approval queues the preview when the renderer has cached the Released Drawing PDF', async (t) => {
  const d = await draft();
  const renderer = 'http://renderer.example.test';
  const worker = 'http://worker.example.test';
  const testEnv = {
    DRAWINGS_RENDERER_URL: renderer,
    DRAWINGS_RUST_WARMER: 'on',
    PLANT_WORKER_URL: worker,
    SERVICE_TOKEN: 'integration-fixture',
    PUBLIC_ORIGIN: 'https://plant.example.test',
  };
  const savedEnv = { ...process.env };
  for (const [name, value] of Object.entries(testEnv)) process.env[name] = value;
  t.after(() => {
    for (const name of Object.keys(testEnv)) {
      if (savedEnv[name] === undefined) delete process.env[name];
      else process.env[name] = savedEnv[name];
    }
  });

  const pdf = await PDFDocument.create();
  pdf.addPage([842, 595]);
  const bytes = Buffer.from(await pdf.save());
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const queued: unknown[] = [];
  const fetchBeforeMock = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (String(input) === `${renderer}/internal/pdf/stamp`)
      return new Response(bytes, {
        headers: {
          'x-plant-pdf-cached': '1',
          'x-plant-pdf-sha256': sha256,
          'x-plant-page-count': '1',
          'x-plant-stamp-x': '0.05',
          'x-plant-stamp-y': '0.9',
          'x-plant-stamp-scale': 'md',
        },
      });
    if (String(input) === `${worker}/internal/jobs/preview-warm`) {
      queued.push(JSON.parse(String(init?.body)));
      return new Response(null, { status: 202 });
    }
    if (String(input).startsWith(`${renderer}/internal/documents/`) && String(input).endsWith('/pages')) {
      return Response.json({ pages: [{ widthPt: 842, heightPt: 595 }] });
    }
    if (String(input).startsWith(`${renderer}/`)) return new Response(null, { status: 503 });
    return fetchBeforeMock(input, init);
  });

  await release(d);
  const issued = await revisionFile(u.viewer, d.revisionId, 'view');
  assert.deepEqual(queued, [{ sha256, storageKey: issued.file.storageKey }]);
});

test('visibility per role for drafts, Final Drawing, obsolete and void (PRD §3)', async () => {
  const d = await draft();
  await assert.rejects(drawingDetail(u.viewer, d.id), rejects(404));
  await assert.rejects(drawingDetail(u.drafter2, d.id), rejects(404));
  for (const p of [u.drafter, u.leader, u.approver, u.head, u.admin])
    assert.equal((await drawingDetail(p, d.id)).id, d.id);
  await assert.rejects(listDrawings(u.viewer, new URLSearchParams({ tab: 'wip' })), rejects(403));
  await release(d, true);
  assert.equal((await drawingDetail(u.viewer, d.id)).released?.id, d.revisionId);
  const next = (await createRevision(u.drafter, d.id, { expectedVersion: await v(d.id) }, key())).body as {
    id: string;
  };
  assert.equal(
    (await drawingDetail(u.viewer, d.id)).revisions.length,
    1,
    'viewer sees only the Final Drawing',
  );
  await assert.rejects(revisionFile(u.viewer, next.id, 'view'), rejects(404));
  await updateDrawing(u.drafter, d.id, {
    expectedVersion: await v(d.id),
    fileId: await stagedPdf(u.drafter),
  });
  await release({ id: d.id, revisionId: next.id });
  await assert.rejects(
    revisionFile(u.viewer, d.revisionId, 'view'),
    rejects(404),
    'obsolete hidden from viewer',
  );
  await assert.rejects(revisionFile(u.drafter, d.revisionId, 'download'), rejects(409));
  await voidDrawing(u.admin, d.id, { expectedVersion: await v(d.id), reason: 'uji' }, key());
  for (const p of [u.viewer, u.drafter, u.leader]) await assert.rejects(drawingDetail(p, d.id), rejects(404));
  assert.ok(await drawingDetail(u.admin, d.id));
});

test('maker-checker at every level including Admin; assignee only', async () => {
  const mine = await draft(u.admin);
  await submitRevision(u.admin, mine.revisionId, { expectedVersion: await v(mine.id) }, key());
  await assert.rejects(
    checkRevision(
      u.admin,
      mine.revisionId,
      { expectedVersion: await v(mine.id), decision: 'approve', approverL1Id: u.approver.id },
      key(),
      directory,
    ),
    rejects(403, 'MAKER_CHECKER'),
  );
  await assert.rejects(
    checkRevision(
      u.leader,
      mine.revisionId,
      { expectedVersion: await v(mine.id), decision: 'approve', approverL1Id: u.admin.id },
      key(),
      directory,
    ),
    rejects(403, 'MAKER_CHECKER'),
  );
  await checkRevision(
    u.leader,
    mine.revisionId,
    { expectedVersion: await v(mine.id), decision: 'approve', approverL1Id: u.approver.id },
    key(),
    directory,
  );
  await assert.rejects(
    decideApproval(
      u.admin,
      1,
      mine.revisionId,
      { expectedVersion: await v(mine.id), decision: 'approve' },
      key(),
    ),
    rejects(403),
  );
});

test('concurrent decisions: exactly one succeeds; idempotent replay; legacy has no approvals', async () => {
  const d = await draft();
  await submitRevision(u.drafter, d.revisionId, { expectedVersion: await v(d.id) }, key());
  await checkRevision(
    u.leader,
    d.revisionId,
    { expectedVersion: await v(d.id), decision: 'approve', approverL1Id: u.approver.id },
    key(),
    directory,
  );
  const expectedVersion = await v(d.id);
  const results = await Promise.allSettled([
    decideApproval(u.approver, 1, d.revisionId, { expectedVersion, decision: 'approve' }, key()),
    decideApproval(u.approver, 1, d.revisionId, { expectedVersion, decision: 'reject', note: 'x' }, key()),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  const failure = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
  assert.ok(failure.reason instanceof AppError && failure.reason.status === 409);
  const k = key();
  const body = {
    number: `LG-${randomUUID().slice(0, 6)}`,
    title: 'L',
    hac: 'H',
    disciplineId: discipline,
    revisionNo: '0',
    ownerId: u.drafter.id,
    legacyNote: 'scan',
    fileId: await stagedPdf(u.leader),
  };
  const first = await createLegacyDrawing(u.leader, body, k, directory);
  const again = await createLegacyDrawing(u.leader, body, k, directory);
  assert.equal(again.replayed, true);
  assert.deepEqual(again.body, first.body);
  const legacy = await drawingDetail(u.leader, (first.body as { id: string }).id);
  assert.equal(legacy.released?.status, 'completed');
  assert.equal(legacy.workflow.actions.length, 0);
});

test('archive import records the original author as Drawn by; uploader stays owner', async () => {
  const body = async (ownerId: string) => ({
    number: `AR-${randomUUID().slice(0, 6)}`,
    title: 'Archive',
    hac: '211-XXX',
    disciplineId: discipline,
    revisionNo: '0',
    ownerId,
    legacyNote: 'Arsip Polysius.',
    fileId: await stagedPdf(u.admin),
  });
  const none = async () => [];
  const created = await createLegacyDrawing(u.admin, await body(u.admin.id), key(), none, {
    drawnByName: ' POL ',
  });
  const detail = await drawingDetail(u.viewer, (created.body as { id: string }).id);
  assert.deepEqual(detail.owner, { id: u.admin.id, name: 'POL' });
  assert.equal(detail.source, 'legacy');
  assert.equal(detail.released?.status, 'completed');
  // The archive author can never be assigned to another account or left empty.
  for (const [ownerId, drawnByName] of [
    [u.drafter.id, 'POL'],
    [u.admin.id, ' '],
    [u.admin.id, 'x'.repeat(101)],
  ])
    await assert.rejects(
      async () => createLegacyDrawing(u.admin, await body(ownerId), key(), none, { drawnByName }),
      (e) => e instanceof AppError && e.status === 400,
    );
});

test('a drawing used on several equipment is found through each HAC/SAC', async () => {
  const tag = randomUUID().slice(0, 6).toUpperCase();
  const [primary, second, third] = [`P${tag}-01`, `S${tag}-02`, `T${tag}-03`];
  const created = await createDrawing(
    u.drafter,
    {
      number: `MH-${tag}`,
      title: `Inspection cover Kühl${tag}`,
      hac: primary,
      // The primary HAC and duplicates never end up in the list of other HACs.
      otherHacs: [second, primary, second.toLowerCase(), third],
      disciplineId: discipline,
      fileId: await stagedPdf(u.drafter),
    },
    key(),
  );
  const id = (created.body as { id: string }).id;
  const detail = await drawingDetail(u.drafter, id);
  assert.equal(detail.hac, primary);
  assert.deepEqual(detail.otherHacs, [second, third]);

  const find = async (q: string) =>
    (await listDrawings(u.drafter, new URLSearchParams({ tab: 'wip', q }))).items.filter((d) => d.id === id);
  for (const q of [primary, second, third.toLowerCase(), `${tag}-03`]) {
    const [hit] = await find(q);
    assert.ok(hit, `found by ${q}`);
    assert.deepEqual(hit.otherHacs, [second, third]);
  }
  assert.equal((await find(`Z${tag}`)).length, 0);
  // Search folds accents and case like the old plant_ci collation (trigram index on a folded column).
  assert.equal((await find(`KUHL${tag}`)).length, 1);
  assert.ok(
    (await drawingsDiscovery(u.drafter, `kuhl${tag.toLowerCase()}`)).drawings.some((d) => d.id === id),
  );
  assert.ok((await drawingsDiscovery(u.drafter, third)).drawings.some((d) => d.id === id));
  assert.deepEqual((await hacSuggestions(u.drafter, `S${tag}`)).items, [second]);
  assert.deepEqual((await hacSuggestions(u.drafter, `P${tag}`)).items, [primary]);

  // Promoting an other HAC to primary removes it from the list; the list alone can be replaced.
  await updateDrawing(u.drafter, id, { expectedVersion: await v(id), hac: second });
  assert.deepEqual((await drawingDetail(u.drafter, id)).otherHacs, [third]);
  await updateDrawing(u.drafter, id, { expectedVersion: await v(id), otherHacs: [primary, third] });
  const updated = await drawingDetail(u.drafter, id);
  assert.equal(updated.hac, second);
  assert.deepEqual(updated.otherHacs, [primary, third]);
  // Sending the same list again is not a change.
  const same = await updateDrawing(u.drafter, id, {
    expectedVersion: updated.version,
    otherHacs: [primary, third],
  });
  assert.equal(same.changed, false);
  await updateDrawing(u.drafter, id, { expectedVersion: updated.version, otherHacs: [] });
  assert.deepEqual((await drawingDetail(u.drafter, id)).otherHacs, []);
  assert.equal((await find(primary)).length, 0);

  // After release the list is metadata: only an Admin correction with a reason may change it.
  const legacy = await createLegacyDrawing(
    u.leader,
    {
      number: `ML-${tag}`,
      title: 'Throttle valve',
      hac: primary,
      otherHacs: [second],
      disciplineId: discipline,
      revisionNo: '0',
      ownerId: u.leader.id,
      legacyNote: 'scan',
      fileId: await stagedPdf(u.leader),
    },
    key(),
    directory,
  );
  const legacyId = (legacy.body as { id: string }).id;
  assert.deepEqual((await drawingDetail(u.viewer, legacyId)).otherHacs, [second]);
  const released = await listDrawings(u.viewer, new URLSearchParams({ tab: 'released', q: second }));
  assert.ok(released.items.some((d) => d.id === legacyId));
  await assert.rejects(
    async () => updateDrawing(u.leader, legacyId, { expectedVersion: await v(legacyId), otherHacs: [] }),
    rejects(403),
  );
  await assert.rejects(
    async () => updateDrawing(u.admin, legacyId, { expectedVersion: await v(legacyId), otherHacs: [third] }),
    rejects(400),
  );
  await updateDrawing(u.admin, legacyId, {
    expectedVersion: await v(legacyId),
    otherHacs: [third],
    reason: 'Equipment dikoreksi.',
  });
  assert.deepEqual((await drawingDetail(u.viewer, legacyId)).otherHacs, [third]);
});

test('actionable notifications follow the current approval step and keep per-recipient read state', async () => {
  const first = person('approver', 'first-checker');
  const substitute = person('approver', 'substitute-checker');
  const final = person('head', 'final-approver');
  const owner = person('drafter', 'notification-owner');
  const directoryPeople = [
    ...people,
    { ...first, role: 'approver' },
    { ...substitute, role: 'approver' },
    { ...final, role: 'head' },
  ] satisfies DirectoryPerson[];
  const candidates = async () => directoryPeople;
  const d = await draft(owner);
  const review = `/drawings/library/${d.id}/review`;
  const items = async (actor: Identity) =>
    (await actionableNotifications(actor, directoryPeople, false)).items!;
  assert.deepEqual(await items(owner), []);
  await submitRevision(owner, d.revisionId, { expectedVersion: await v(d.id) }, key());
  await checkRevision(
    u.leader,
    d.revisionId,
    {
      expectedVersion: await v(d.id),
      decision: 'approve',
      approverL1Id: first.id,
      approverL2Id: final.id,
    },
    key(),
    candidates,
  );

  const [note] = await items(first);
  assert.equal(note.href, review);
  assert.equal(note.read, false);
  assert.deepEqual(await items(final), []);
  assert.deepEqual((await listNotifications(final, new URLSearchParams())).items, []);
  const summary = await actionableNotifications(first, directoryPeople, true);
  assert.deepEqual(summary, { unread: 1, taskCount: 1 });

  // Rows written before this release used the revision, cycle, approval level and recipient.
  await getDrawingsDb()
    .update(drawingsSchema.notifications)
    .set({ sourceKey: `revision:${d.revisionId}:c1:l1:assigned:${first.id}` })
    .where(eq(drawingsSchema.notifications.id, note.id));
  assert.equal((await items(first))[0].id, note.id);
  assert.deepEqual(await markNotificationsRead(substitute, { ids: [note.id] }), { updated: 0 });
  assert.deepEqual(await markNotificationsRead(first, { ids: [note.id] }), { updated: 1 });
  assert.deepEqual(await markNotificationsRead(first, { ids: [note.id] }), { updated: 0 });
  assert.equal((await items(first))[0].read, true);
  assert.deepEqual(await actionableNotifications(first, directoryPeople, true), { unread: 0, taskCount: 1 });

  for (const assignee of [first, substitute, first]) {
    await updateApprovalPlan(
      u.leader,
      d.revisionId,
      {
        expectedVersion: await v(d.id),
        approverL1Id: assignee.id,
      },
      candidates,
    );
    if (assignee === substitute) assert.deepEqual(await items(first), []);
    else assert.deepEqual(await items(substitute), []);
    if (assignee === first && (await items(first))[0].id === note.id)
      assert.equal((await items(first))[0].read, true);
  }
  const reassigned = await items(first);
  assert.equal(reassigned.length, 1);
  assert.notEqual(reassigned[0].id, note.id);
  assert.equal(reassigned[0].read, false);
  await assert.rejects(
    actionableNotifications({ ...first, grants: [] }, directoryPeople, false),
    rejects(403),
  );

  // Older deployments notified Approval before Technical Check finished. Preserve that history
  // while sending an unread item when the same Approval becomes actionable.
  const oldApprovalNotice = randomUUID();
  const steps = await getDrawingsDb()
    .select()
    .from(drawingsSchema.approvalSteps)
    .where(eq(drawingsSchema.approvalSteps.revisionId, d.revisionId));
  const finalStep = steps.find(({ level }) => level === 2)!;
  await getDrawingsDb()
    .insert(drawingsSchema.notifications)
    .values({
      id: oldApprovalNotice,
      recipientId: final.id,
      kind: 'approval.assigned',
      title: 'Penugasan Approval sebelumnya',
      body: '',
      href: review,
      sourceKey: `step:${finalStep.id}:c1:assigned`,
      createdAt: new Date(),
      readAt: new Date(),
    });
  const approval = { expectedVersion: await v(d.id), decision: 'approve' };
  const approvalKey = key();
  await decideApproval(first, 1, d.revisionId, approval, approvalKey);
  await decideApproval(first, 1, d.revisionId, approval, approvalKey);
  assert.deepEqual(await items(first), []);
  const [ready] = await items(final);
  assert.equal(ready.href, review);
  assert.notEqual(ready.id, oldApprovalNotice);
  assert.equal(ready.read, false);
  assert.deepEqual(await actionableNotifications(final, directoryPeople, true), { unread: 1, taskCount: 1 });
  const history = await listNotifications(final, new URLSearchParams());
  assert.equal(history.items.length, 2);
  assert.equal(history.items.find(({ id }) => id === oldApprovalNotice)?.read, true);
  await decideApproval(
    final,
    2,
    d.revisionId,
    { expectedVersion: await v(d.id), decision: 'reject', note: 'Perbaiki dimensi' },
    key(),
  );
  assert.deepEqual(await items(final), []);
  assert.equal((await items(owner))[0].kind, 'revision.rejected');
  await submitRevision(owner, d.revisionId, { expectedVersion: await v(d.id) }, key());
  assert.deepEqual(await items(owner), []);
});

test('drawing request lifecycle closes on release and on void', async () => {
  const r = (await createRequest(u.viewer, { hac: 'h', description: 'd', purpose: 'p' }, key())).body as {
    id: string;
  };
  const rv = async () => (await requestDetail(u.leader, r.id)).version;
  await reviewRequest(
    u.leader,
    r.id,
    { expectedVersion: await rv(), decision: 'assign', drafterId: u.drafter.id },
    key(),
    directory,
  );
  await assert.rejects(requestDetail(u.drafter2, r.id), rejects(404));
  const activeRequest = async () =>
    (await actionableNotifications(u.drafter, people, false)).items!.find(
      (item) => item.href === `/drawings/requests/${r.id}`,
    );
  assert.equal((await activeRequest())?.kind, 'request.assigned');
  const accepted = (
    await drafterDecision(u.drafter, r.id, { expectedVersion: await rv(), decision: 'accept' }, key())
  ).body as { drawingId: string };
  assert.equal(await activeRequest(), undefined);
  const d = await drawingDetail(u.drafter, accepted.drawingId);
  assert.equal(d.number, null);
  await assert.rejects(
    submitRevision(u.drafter, d.current!.id, { expectedVersion: d.version }, key()),
    rejects(400),
  );
  await updateDrawing(u.drafter, d.id, {
    expectedVersion: d.version,
    number: `RQ-${randomUUID().slice(0, 6)}`,
    title: 'T',
    disciplineId: discipline,
    fileId: await stagedPdf(u.drafter),
  });
  await release({ id: d.id, revisionId: d.current!.id });
  assert.equal((await requestDetail(u.viewer, r.id)).status, 'closed');
  const tasks = await listTasks(u.approver, people);
  assert.ok(Array.isArray(tasks));
});

test('simultaneous retries of the same submit replay one committed result', async () => {
  const d = await draft();
  const input = { expectedVersion: await v(d.id) };
  const token = key();
  const submit = () => submitRevision(u.drafter, d.revisionId, input, token);
  const results = await Promise.all([submit(), submit()]);
  assert.deepEqual(results.map((r) => r.replayed).sort(), [false, true]);
  assert.deepEqual(results[0].body, results[1].body);
  assert.equal(await v(d.id), input.expectedVersion + 1);
  await assert.rejects(
    submitRevision(u.drafter, d.revisionId, input, key()),
    rejects(409, 'VERSION_CONFLICT'),
  );
});
