// Drawing Database end-to-end (PRD §11) against the isolated test deployment only.
// Covers access, the full approval path with stamp, legacy Final Drawing for Viewer, requests,
// file headers/CSP through the HTTPS gateway, and the UI in light/dark at 390 and 1440 px.
import { test, expect, request as requests, type APIRequestContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { PDFDocument, StandardFonts, degrees } from '@cantoo/pdf-lib';
import sharp from 'sharp';
import { createUser, setAppGrant, changePassword, updateUserAccess, closeAuthDb } from '@plant/auth-core';
import type { DrawingsRole, Identity } from '@plant/contracts';

const origin = process.env.PUBLIC_ORIGIN!;
const suffix = randomUUID().slice(0, 8);
const password = 'Drawings-e2e-password-2026';
type Person = { id: string; email: string; role: DrawingsRole; api: APIRequestContext };
const people: Partial<
  Record<'admin' | 'viewer' | 'drafter' | 'leader' | 'approver' | 'head' | 'outsider', Person>
> = {};
const operator: Identity = {
  id: randomUUID(),
  name: 'Drawings E2E',
  email: `drawings-e2e-${suffix}@example.test`,
  position: '',
  portalAdmin: true,
  mustChangePassword: false,
  grants: [],
};
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
async function pdf(label: string, rotate = 0, pageCount = 1, size: [number, number] = [1191, 842]) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let n = 1; n <= pageCount; n++) {
    const page = doc.addPage(size);
    page.drawText(`${label} PUMP-HOUSE ${n}`, { x: 80, y: 700, size: 36, font });
    if (rotate) page.setRotation(degrees(rotate));
  }
  return Buffer.from(await doc.save());
}
async function signIn(email: string) {
  const api = await requests.newContext({ baseURL: origin, ignoreHTTPSErrors: true });
  const r = await api.post('/auth/api/sign-in/email', { headers: { origin }, data: { email, password } });
  expect(r.ok(), await r.text()).toBeTruthy();
  return api;
}
const post = (api: APIRequestContext, path: string, data: unknown, key = randomUUID()) =>
  api.post('/drawings/api/' + path, { headers: { origin, 'Idempotency-Key': key }, data });
const json = async (api: APIRequestContext, path: string) => (await api.get('/drawings/api/' + path)).json();
const version = async (api: APIRequestContext, id: string) =>
  (await json(api, `drawings/${id}`)).version as number;
async function upload(
  api: APIRequestContext,
  kind: 'pdf' | 'image',
  data: Buffer,
  name: string,
  type = kind === 'pdf' ? 'application/pdf' : 'image/png',
) {
  const r = await api.post('/drawings/api/uploads?kind=' + kind, {
    headers: {
      origin,
      'Content-Type': type,
      'X-File-Name': name,
    },
    data,
  });
  expect(r.status(), await r.text()).toBe(201);
  return (await r.json()).fileId as string;
}
async function login(page: Page, person: Person, theme: 'light' | 'dark' = 'light') {
  await page.addInitScript((t) => localStorage.setItem('plant-ui-theme', t), theme);
  await page.goto('/auth/login');
  await page.getByLabel('Email').fill(person.email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: /^Masuk/ }).click();
  const home = person.id === people.admin?.id || person.id === people.outsider?.id ? '/' : '/drawings';
  await page.waitForURL((u) => u.pathname === home);
  // Let the home page finish its summary/activity requests; WebKit reports requests cut off by the next
  // navigation as page errors, which watchCsp would count as violations.
  await page.waitForLoadState('networkidle');
}
/** True when any two toolbar controls overlap (1 px tolerance). */
function toolbarOverlaps(page: Page) {
  return page.evaluate(() => {
    const r = [...document.querySelectorAll('.pdf-toolbar :is(button, input, select, a)')].map((e) =>
      e.getBoundingClientRect(),
    );
    return r.some((a, i) =>
      r
        .slice(i + 1)
        .some(
          (b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1,
        ),
    );
  });
}
function watchCsp(page: Page) {
  const violations: string[] = [];
  page.on(
    'console',
    (m) => /Content Security Policy|Refused to/i.test(m.text()) && violations.push(m.text()),
  );
  page.on('pageerror', (e) => violations.push(e.message));
  return violations;
}

let discipline: string, legacy: { id: string; revisionId: string };

async function createViewerDrawing(bytes?: Buffer): Promise<{ id: string; revisionId: string }> {
  const api = people.leader!.api;
  const fileId = await upload(api, 'pdf', bytes ?? (await pdf('Viewer', 0, 4)), 'viewer.pdf');
  const response = await post(api, 'drawings/legacy', {
    number: `VIEW-${randomUUID().slice(0, 8)}`,
    title: 'Viewer drawing',
    hac: '421-BF1',
    disciplineId: discipline,
    revisionNo: 'A',
    ownerId: people.drafter!.id,
    legacyNote: 'Viewer test fixture',
    fileId,
  });
  expect(response.status(), await response.text()).toBe(201);
  return response.json();
}

test.beforeAll(async () => {
  const temporary = 'Drawings-temporary-2026';
  const roles: [keyof typeof people, DrawingsRole | null][] = [
    ['admin', 'admin'],
    ['viewer', 'viewer'],
    ['drafter', 'drafter'],
    ['leader', 'leader'],
    ['approver', 'approver'],
    ['head', 'head'],
    ['outsider', null],
  ];
  for (const [key, role] of roles) {
    const email = `drawings-${key}-${suffix}@example.test`;
    const { id } = await createUser(operator, { name: `E2E ${key} ${suffix}`, email, password: temporary });
    if (key === 'admin') await updateUserAccess(operator, id, { active: true, portalAdmin: true });
    if (role) await setAppGrant(operator, id, 'drawings', { appId: 'drawings', role });
    await changePassword({ ...operator, id }, temporary, password);
    people[key] = { id, email, role: role ?? 'viewer', api: await signIn(email) };
  }
  await closeAuthDb();
  const masters = await json(people.admin!.api, 'masters');
  discipline = masters.disciplines.find((d: { active: boolean }) => d.active).id;
});
test.afterAll(async () => {
  for (const p of Object.values(people)) await p?.api.dispose();
});

test('access: no grant is 403 on pages and API; forged identity headers are ignored', async () => {
  const outsider = people.outsider!.api;
  expect((await outsider.get('/drawings', { maxRedirects: 0 })).status()).toBe(403);
  expect((await outsider.get('/drawings/api/me')).status()).toBe(403);
  const anonymous = await requests.newContext({ baseURL: origin, ignoreHTTPSErrors: true });
  expect(
    (
      await anonymous.get('/drawings/api/me', { headers: { 'x-user-id': 'forged', 'x-user-role': 'admin' } })
    ).status(),
  ).toBe(401);
  expect((await anonymous.get('/drawings', { maxRedirects: 0 })).status()).toBe(303);
  for (const closed of [
    '/drawings/internal/x',
    '/drawings/health/ready',
    '/auth/internal/directory?app=drawings',
  ])
    expect((await anonymous.get(closed, { maxRedirects: 0 })).status(), closed).toBe(404);
  await anonymous.dispose();
});

test('legacy Final Drawing is visible, printable and downloadable for Viewer', async () => {
  const leader = people.leader!.api;
  const fileId = await upload(leader, 'pdf', await pdf('Legacy'), 'legacy.pdf');
  const r = await post(leader, 'drawings/legacy', {
    number: `OLD-${suffix}`,
    title: 'Legacy conveyor',
    hac: '421-BF1',
    disciplineId: discipline,
    revisionNo: 'C',
    ownerId: people.drafter!.id,
    legacyNote: 'Arsip scan',
    fileId,
  });
  expect(r.status(), await r.text()).toBe(201);
  legacy = await r.json();
  const viewer = people.viewer!.api;
  const download = await viewer.get(
    `/drawings/api/revisions/${legacy.revisionId}/file?intent=download&disposition=attachment`,
  );
  expect(download.status()).toBe(200);
  expect(download.headers()['content-disposition']).toContain(`OLD-${suffix}_Rev-C.pdf`);
  expect(download.headers()['content-encoding']).toBeUndefined();
  expect(download.headers()['cache-control']).toContain('private, no-cache, no-transform');
  const etag = download.headers()['etag'];
  expect(etag).toBeTruthy();
  const cached = await viewer.get(`/drawings/api/revisions/${legacy.revisionId}/file`, {
    headers: { 'If-None-Match': etag! },
  });
  expect(cached.status()).toBe(304);
  const outsiderCached = await people.outsider!.api.get(`/drawings/api/revisions/${legacy.revisionId}/file`, {
    headers: { 'If-None-Match': etag! },
  });
  expect(outsiderCached.status()).toBe(403);
  const ranged = await viewer.get(`/drawings/api/revisions/${legacy.revisionId}/file`, {
    headers: { Range: 'bytes=0-4' },
  });
  expect(ranged.status()).toBe(206);
  expect(await ranged.text()).toBe('%PDF-');
  expect(
    (
      await viewer.get(`/drawings/api/revisions/${legacy.revisionId}/file`, {
        headers: { Range: 'bytes=999999999-' },
      })
    ).status(),
  ).toBe(416);
  const detail = await json(viewer, `drawings/${legacy.id}`);
  expect(detail.source).toBe('legacy');
  expect(detail.workflow.actions).toHaveLength(0);
});

test('upload rejects non-PDF, SVG and oversize; gateway sends the /drawings CSP', async () => {
  const drafter = people.drafter!.api;
  const fake = await drafter.post('/drawings/api/uploads?kind=pdf', {
    headers: { origin, 'Content-Type': 'application/pdf', 'X-File-Name': 'x.pdf' },
    data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
  });
  expect(fake.status()).toBe(422);
  // Images are request/review attachments: Drafter cannot create requests (PRD matrix), so 403.
  const svgHeaders = { origin, 'Content-Type': 'image/svg+xml', 'X-File-Name': 'x.svg' };
  const denied = await drafter.post('/drawings/api/uploads?kind=image', {
    headers: svgHeaders,
    data: '<svg/>',
  });
  expect(denied.status()).toBe(403);
  // A role allowed to attach images still cannot upload SVG.
  const svg = await people.viewer!.api.post('/drawings/api/uploads?kind=image', {
    headers: svgHeaders,
    data: '<svg/>',
  });
  expect(svg.status()).toBe(415);
  const big = await drafter.post('/drawings/api/uploads?kind=pdf', {
    headers: { origin, 'Content-Type': 'application/pdf', 'X-File-Name': 'big.pdf' },
    data: Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(26 * 1024 * 1024, 32)]),
  });
  expect(big.status()).toBe(413);
  const page = await drafter.get('/drawings');
  const csp = page.headers()['content-security-policy'] ?? '';
  expect(csp).toContain("'wasm-unsafe-eval'");
  expect(csp).toContain("worker-src 'self' blob:");
  expect(page.headers()['x-frame-options']).toContain('DENY');
  expect(page.headers()['strict-transport-security']).toBeTruthy();
});

test('full approval path with Final Approval, reject at Check, maker-checker and stamp', async ({
  browser,
}) => {
  const { drafter, leader, approver, head, admin, viewer } = people as Required<typeof people>;
  const fileId = await upload(drafter.api, 'pdf', await pdf('Released', 90), 'released.pdf');
  const created = await post(drafter.api, 'drawings', {
    number: `DWG-${suffix}`,
    title: 'Pump house',
    hac: '561-BF1',
    disciplineId: discipline,
    fileId,
  });
  expect(created.status()).toBe(201);
  const released = (await created.json()) as { id: string; revisionId: string };
  const v = () => version(admin.api, released.id);
  const rev = released.revisionId;
  const draftUrl = '/drawings/api/revisions/' + rev + '/file';
  const inline = await drafter.api.get(draftUrl + '?disposition=attachment');
  expect(inline.status()).toBe(200);
  expect(inline.headers()['content-disposition']).toMatch(/^inline/);
  for (const intent of ['download', 'print']) {
    const ranged = await drafter.api.get(draftUrl + '?intent=' + intent, { headers: { Range: 'bytes=0-4' } });
    expect(ranged.status()).toBe(409);
  }
  expect((await post(drafter.api, `revisions/${rev}/submit`, { expectedVersion: await v() })).status()).toBe(
    200,
  );
  const image = await upload(leader.api, 'image', png, 'markup.png');
  expect(
    (
      await post(leader.api, `revisions/${rev}/check`, {
        expectedVersion: await v(),
        decision: 'reject',
        note: 'Skala',
        attachmentIds: [image],
      })
    ).status(),
  ).toBe(200);
  expect((await post(drafter.api, `revisions/${rev}/submit`, { expectedVersion: await v() })).status()).toBe(
    200,
  );
  const maker = await post(leader.api, `revisions/${rev}/check`, {
    expectedVersion: await v(),
    decision: 'approve',
    approverL1Id: drafter.id,
  });
  expect([400, 403]).toContain(maker.status());
  expect(
    (
      await post(leader.api, `revisions/${rev}/check`, {
        expectedVersion: await v(),
        decision: 'approve',
        approverL1Id: approver.id,
        approverL2Id: head.id,
        note: 'Catatan Check privat untuk uji QR',
        stampPlacement: { x: 0.25, y: 0.4, scale: 'lg' },
      })
    ).status(),
  ).toBe(200);
  const notAssignee = await post(admin.api, `revisions/${rev}/approve-l1`, {
    expectedVersion: await v(),
    decision: 'approve',
  });
  expect(notAssignee.status()).toBe(403);
  expect(
    (
      await post(approver.api, `revisions/${rev}/approve-l1`, {
        expectedVersion: await v(),
        decision: 'approve',
      })
    ).status(),
  ).toBe(200);
  const stale = await post(head.api, `revisions/${rev}/approve-l2`, {
    expectedVersion: 1,
    decision: 'approve',
  });
  expect(stale.status()).toBe(409);
  expect(
    (
      await post(head.api, `revisions/${rev}/approve-l2`, { expectedVersion: await v(), decision: 'approve' })
    ).status(),
  ).toBe(200);
  const detail = await json(viewer.api, `drawings/${released.id}`);
  expect(detail.released.status).toBe('completed');
  const printUrl = `/drawings/api/revisions/${rev}/file?intent=print`;
  expect((await viewer.api.get(printUrl)).status()).toBe(200);
  // A browser viewer's later chunks are not separate prints; a fetch from byte 0 is.
  expect((await viewer.api.get(printUrl, { headers: { Range: 'bytes=5-9' } })).status()).toBe(206);
  expect((await viewer.api.get(printUrl, { headers: { Range: 'bytes=0-' } })).status()).toBe(206);
  const timeline = await json(admin.api, `drawings/${released.id}/timeline`);
  expect(timeline.items.filter((e: { action: string }) => e.action === 'file.printed')).toHaveLength(2);
  expect((await json(drafter.api, `drawings/${released.id}`)).workflow.actions).toHaveLength(4);
  const notes = await json(drafter.api, 'notifications');
  expect(notes.items.some((n: { kind: string }) => n.kind === 'drawing.completed')).toBeTruthy();
  expect((await viewer.api.get(`/drawings/api/attachments/${image}`)).status()).toBe(404);
  expect(detail.released.stampPlacement).toEqual({ x: 0.25, y: 0.4, scale: 'lg' });
  expect(detail.released.verifyToken).toMatch(/^[A-Za-z0-9_-]{32}$/);
  const verifyPath = '/drawings/verify/' + detail.released.verifyToken;
  const anonymous = await browser.newContext({ baseURL: origin, ignoreHTTPSErrors: true });
  try {
    const verify = await anonymous.newPage();
    const internalCalls: string[] = [];
    verify.on('request', (request) => {
      if (/\/(drawings\/api|auth\/manage)\//.test(request.url())) internalCalls.push(request.url());
    });
    const response = await verify.goto(verifyPath);
    expect(response?.status()).toBe(200);
    expect(response?.headers()['cache-control']).toBe('no-store');
    expect(response?.headers()['referrer-policy']).toBe('no-referrer');
    await expect(verify.getByRole('heading', { name: 'RELEASED / BERLAKU' })).toBeVisible();
    for (const role of ['leader', 'approver', 'head'])
      await expect(verify.getByText('E2E ' + role + ' ' + suffix, { exact: false })).toBeVisible();
    const html = await response?.text();
    expect(html).not.toContain('Catatan Check privat untuk uji QR');
    expect(html).not.toContain('/drawings/api/revisions/');
    expect(internalCalls).toEqual([]);
    expect((await anonymous.request.get(draftUrl, { maxRedirects: 0 })).status()).toBe(401);
    expect((await anonymous.request.get('/drawings/verify/' + randomUUID())).status()).toBe(404);

    const next = await post(drafter.api, 'drawings/' + released.id + '/revisions', {
      expectedVersion: await v(),
    });
    expect(next.status()).toBe(201);
    const nextRev = (await next.json()).id;
    const nextFile = await upload(drafter.api, 'pdf', await pdf('Revision 1', 0, 4), 'rev-1.pdf');
    const update = await drafter.api.patch('/drawings/api/drawings/' + released.id, {
      headers: { origin },
      data: { expectedVersion: await v(), fileId: nextFile },
    });
    expect(update.status()).toBe(200);
    expect(
      (await post(drafter.api, 'revisions/' + nextRev + '/submit', { expectedVersion: await v() })).status(),
    ).toBe(200);
    expect(
      (
        await post(leader.api, 'revisions/' + nextRev + '/check', {
          expectedVersion: await v(),
          decision: 'approve',
          approverL1Id: approver.id,
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await post(approver.api, 'revisions/' + nextRev + '/approve-l1', {
          expectedVersion: await v(),
          decision: 'approve',
        })
      ).status(),
    ).toBe(200);
    await verify.reload();
    await expect(verify.getByRole('heading', { name: 'OBSOLETE / TIDAK BERLAKU' })).toBeVisible();
    await expect(verify.getByText('Rev 1', { exact: true })).toBeVisible();
  } finally {
    await anonymous.close();
  }
});

test('admin maker-checker: Admin cannot check a drawing they created', async () => {
  const admin = people.admin!.api;
  const fileId = await upload(admin, 'pdf', await pdf('Admin'), 'admin.pdf');
  const d = await (
    await post(admin, 'drawings', {
      number: `ADM-${suffix}`,
      title: 'Admin',
      hac: 'H',
      disciplineId: discipline,
      fileId,
    })
  ).json();
  await post(admin, `revisions/${d.revisionId}/submit`, { expectedVersion: await version(admin, d.id) });
  const r = await post(admin, `revisions/${d.revisionId}/check`, {
    expectedVersion: await version(admin, d.id),
    decision: 'approve',
    approverL1Id: people.approver!.id,
  });
  expect(r.status()).toBe(403);
  expect((await r.json()).code).toBe('MAKER_CHECKER');
});

test('drawing request closes when its drawing is released', async () => {
  const { viewer, leader, drafter, approver } = people as Required<typeof people>;
  const created = await post(viewer.api, 'requests', {
    hac: 'L61-BF1',
    description: 'Request E2E',
    purpose: 'Overhaul',
  });
  expect(created.status()).toBe(201);
  const { id, number } = await created.json();
  expect(number).toMatch(/^DRQ-\d{4}-\d{6}$/);
  const rv = async () => (await json(leader.api, `requests/${id}`)).version;
  expect(
    (
      await post(leader.api, `requests/${id}/review`, {
        expectedVersion: await rv(),
        decision: 'assign',
        drafterId: drafter.id,
      })
    ).status(),
  ).toBe(200);
  const accepted = await (
    await post(drafter.api, `requests/${id}/drafter-decision`, {
      expectedVersion: await rv(),
      decision: 'accept',
    })
  ).json();
  const drawingId = accepted.drawingId as string;
  const fileId = await upload(drafter.api, 'pdf', await pdf('Request'), 'request.pdf');
  const patched = await drafter.api.patch(`/drawings/api/drawings/${drawingId}`, {
    headers: { origin },
    data: {
      expectedVersion: await version(drafter.api, drawingId),
      number: `REQ-${suffix}`,
      title: 'Dari request',
      disciplineId: discipline,
      fileId,
    },
  });
  expect(patched.status(), await patched.text()).toBe(200);
  const revisionId = (await json(drafter.api, `drawings/${drawingId}`)).current.id;
  await post(drafter.api, `revisions/${revisionId}/submit`, {
    expectedVersion: await version(drafter.api, drawingId),
  });
  await post(leader.api, `revisions/${revisionId}/check`, {
    expectedVersion: await version(leader.api, drawingId),
    decision: 'approve',
    approverL1Id: approver.id,
  });
  await post(approver.api, `revisions/${revisionId}/approve-l1`, {
    expectedVersion: await version(approver.api, drawingId),
    decision: 'approve',
  });
  const request = await json(viewer.api, `requests/${id}`);
  expect(request.status).toBe('closed');
  expect(request.closeReason).toBe('Drawing terbit');
});

for (const [width, theme] of [
  [1440, 'light'],
  [390, 'dark'],
] as const)
  test(`UI ${width}px ${theme}: viewer library, detail and in-page PDF viewer without CSP violations`, async ({
    page,
  }) => {
    const violations = watchCsp(page);
    await page.setViewportSize({ width, height: 900 });
    // OS scheme opposite to the app theme: pdf_viewer.css once forced light-dark() onto the shell.
    await page.emulateMedia({ colorScheme: theme === 'light' ? 'dark' : 'light' });
    await login(page, people.viewer!, theme);
    await page.goto('/drawings/library');
    // The drawing is often already in the unfiltered list. Clicking before the debounced search
    // request finishes lets the navigation cut it off, and WebKit reports that as a page error.
    const searched = page.waitForResponse(
      (r) =>
        r.url().includes('/drawings/api/drawings?') &&
        new URL(r.url()).searchParams.get('q') === `DWG-${suffix}`,
    );
    // By role: a streamed, still-hidden copy of the page can briefly share the placeholder.
    await page.getByRole('searchbox', { name: 'Cari', exact: true }).fill(`DWG-${suffix}`);
    expect((await searched).ok()).toBe(true);
    await page
      .getByRole('link', { name: `DWG-${suffix}` })
      .first()
      .click();
    await expect(page.locator('.pdfViewer .page canvas').first()).toBeVisible({ timeout: 30000 });
    // A light revision keeps the PDF.js text layer on desktop, including narrow windows.
    await expect(page.locator('[data-viewer-mode="tile"]')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Unduh PDF' })).toBeVisible();
    // Open in new tab sits in the main toolbar row, not behind an overflow menu.
    await expect(page.getByRole('link', { name: 'Buka di tab baru' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Aksi file lain' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Jejak aktivitas' })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    // pdfjs global `.sidebar` / `:root` rules must not leak into the shell.
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    if (width > 767)
      expect(await page.evaluate(() => getComputedStyle(document.querySelector('.sidebar')!).position)).toBe(
        'sticky',
      );
    // Toolbar controls never overlap each other.
    expect(await toolbarOverlaps(page)).toBe(false);
    expect(violations).toEqual([]);
  });

test.describe('mobile touch', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  });
  test('UI mobile touch: tile viewer keeps zoom, scrolling and single-row toolbar usable', async ({
    page,
    browserName,
  }) => {
    test.skip(browserName === 'firefox', 'isMobile is not supported in Firefox.');
    const { id } = await createViewerDrawing();
    const violations = watchCsp(page);
    await login(page, people.viewer!, 'dark');
    await page.goto(`/drawings/library/${id}`);
    const frame = page.locator('.pdf-frame[data-viewer-mode="tile"]');
    await expect(frame).toBeVisible({ timeout: 30000 });
    await expect(page.locator('.pdfViewer')).toHaveCount(0);
    const preview = frame.locator('img.tile-preview').first();
    await expect(preview).toBeVisible({ timeout: 30000 });
    await expect
      .poll(() => preview.evaluate((img: HTMLImageElement) => (img.complete ? img.naturalWidth : 0)))
      .toBeGreaterThan(0);
    await expect(page.getByRole('link', { name: 'Buka di tab baru' })).toBeVisible();
    expect(await toolbarOverlaps(page)).toBe(false);
    // Page stepper stays hidden on mobile so all controls fit cleanly on a single 40 px row.
    await expect(frame.locator('.pdf-nav')).toBeHidden();
    const zoomIn = frame.getByRole('button', { name: 'Perbesar tampilan' });
    await expect(zoomIn).toHaveCSS('width', '40px');
    await expect(zoomIn).toHaveCSS('height', '40px');
    await expect(frame.locator('.tile-page[data-page="1"]')).toBeVisible();
    await zoomIn.tap();
    await expect(frame.locator('.tile-zoom-readout')).toHaveText('150%');
    await frame.locator('.tile-zoom-readout').tap();
    await expect(frame.locator('.tile-zoom-readout')).toHaveText('100%');
    // Double-tap zooms to 2.75x; the sharper level arrives as 512 px WebP tiles over the preview.
    const tile = page.waitForResponse((r) =>
      /\/pages\/1\/tile\?z=\d&x=\d+&y=\d+&v=[0-9a-f]{16}$/.test(r.url()),
    );
    const box = (await frame.locator('.tile-page').first().boundingBox())!;
    const point = { x: box.x + box.width / 2, y: box.y + Math.min(box.height, 400) / 2 };
    await page.touchscreen.tap(point.x, point.y);
    await page.waitForTimeout(80);
    await page.touchscreen.tap(point.x, point.y);
    const response = await tile;
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toBe('image/webp');
    expect(response.headers()['cache-control']).toBe('private, max-age=3600, no-transform');
    await expect(frame.locator('img.tile-cell').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    expect(await toolbarOverlaps(page)).toBe(false);
    // Fullscreen floats the bar over the sheet; a lone tap hides it and the next lone tap brings it back.
    await page.getByRole('button', { name: 'Layar penuh', exact: true }).tap();
    await expect(frame).toHaveClass(/is-(pseudo-)?fullscreen/);
    await expect(frame.locator('.pdf-toolbar')).toHaveCSS('position', 'absolute');
    const sheet = (await frame.locator('.tile-stage-scroll').boundingBox())!;
    await page.touchscreen.tap(sheet.x + sheet.width / 2, sheet.y + sheet.height / 3);
    await expect(frame).toHaveAttribute('data-chrome', 'hidden');
    await page.touchscreen.tap(sheet.x + sheet.width / 2, sheet.y + sheet.height / 3);
    await expect(frame).not.toHaveAttribute('data-chrome');
    expect(violations).toEqual([]);
  });
});

test('UI desktop: a long A0 revision uses tiles and discards distant pages during repeated jumps', async ({
  page,
}) => {
  const count = 36;
  const { revisionId } = await createViewerDrawing(await pdf('Desktop A0', 0, count, [3370, 2384]));
  const violations = watchCsp(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page, people.viewer!);
  await page.goto(`/drawings/view/${revisionId}`);
  const frame = page.locator('.pdf-frame[data-viewer-mode="tile"]');
  const stage = frame.getByRole('region', { name: /^Dokumen / });
  const input = frame.getByRole('textbox', { name: 'Nomor halaman' });
  const sheets = frame.locator('.tile-page');
  const preview = (n: number) => frame.locator(`.tile-page[data-page="${n}"] img.tile-preview`);
  await expect(preview(1)).toBeVisible({ timeout: 30000 });
  await expect(frame.locator('canvas')).toHaveCount(0);
  for (const target of [count, 5, 23, 1]) {
    await stage.hover();
    await input.fill(String(target));
    await input.press('Enter');
    await expect(input).toHaveValue(String(target));
    await expect
      .poll(() => preview(target).evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);
    expect(await sheets.count()).toBeLessThanOrEqual(8);
    await expect(preview(target === 1 ? count : 1)).toHaveCount(0);
  }
  await stage.press('+');
  await expect(frame.locator('.tile-zoom-readout')).toHaveText('150%');
  await expect(frame.locator('img.tile-cell').first()).toBeVisible({ timeout: 30000 });
  expect(await frame.locator('img.tile-cell').count()).toBeLessThanOrEqual(32);
  await stage.press('PageDown');
  await expect(input).toHaveValue('2');
  expect(await toolbarOverlaps(page)).toBe(false);
  expect(violations).toEqual([]);
});

test('tile endpoints check permission before the renderer and validate their parameters', async () => {
  const { viewer, outsider } = people as Required<typeof people>;
  const { revisionId } = await createViewerDrawing();
  const base = `/drawings/api/revisions/${revisionId}/pages`;
  const pages = await viewer.api.get(base);
  expect(pages.status(), await pages.text()).toBe(200);
  const meta = await pages.json();
  expect(meta.pageCount).toBe(4);
  expect(Number(pages.headers()['x-drawing-pdf-bytes'])).toBeGreaterThan(0);
  expect(meta.pages[0].levels).toHaveLength(4);
  expect(pages.headers()['cache-control']).toBe('private, no-cache, no-transform');
  const etag = pages.headers()['etag']!;
  expect((await viewer.api.get(base, { headers: { 'If-None-Match': etag } })).status()).toBe(304);
  expect((await outsider.api.get(base, { headers: { 'If-None-Match': etag } })).status()).toBe(403);
  const preview = await viewer.api.get(`${base}/1/preview`);
  expect(preview.status()).toBe(200);
  expect(preview.headers()['content-type']).toBe('image/webp');
  expect(
    Buffer.from(await preview.body())
      .subarray(8, 12)
      .toString('latin1'),
  ).toBe('WEBP');
  expect((await viewer.api.get(`${base}/0/preview`)).status()).toBe(400);
  expect((await viewer.api.get(`${base}/1/tile?z=9&x=0&y=0`)).status()).toBe(400);
  expect((await viewer.api.get(`${base}/1/tile?z=0&x=200&y=0`)).status()).toBe(400);
});

test('UI desktop: the floating toolbar fades when idle, also after a toolbar click, and returns on mouse move', async ({
  page,
}) => {
  const { id } = await createViewerDrawing();
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page, people.viewer!);
  await page.goto(`/drawings/library/${id}`);
  await expect(page.locator('.pdfViewer .page canvas').first()).toBeVisible({ timeout: 30000 });
  const frame = page.locator('.pdf-frame'),
    stage = (await page.locator('.pdf-stage').boundingBox())!;
  // Playwright clicks do not move the mouse first: wake a bar that may already have faded.
  await page.mouse.move(stage.x + stage.width / 2, stage.y + 100);
  await expect(frame).not.toHaveAttribute('data-toolbar-idle');
  // A mouse click leaves plain (not keyboard) focus on the button; that must not pin the bar.
  await page.getByRole('button', { name: 'Putar 90 derajat' }).click();
  await page.mouse.move(stage.x + stage.width / 2, stage.y + 100, { steps: 5 });
  await expect(frame).toHaveAttribute('data-toolbar-idle', '', { timeout: 6000 });
  // Any movement over the drawing brings it back.
  await page.mouse.move(stage.x + stage.width / 2 + 20, stage.y + 120);
  await expect(frame).not.toHaveAttribute('data-toolbar-idle');
  await expect(page.locator('.pdf-toolbar')).toHaveCSS('opacity', '1');
});

test('UI: leader review room and approver tasks badge', async ({ page }) => {
  const { drafter, leader, admin } = people as Required<typeof people>;
  const fileId = await upload(drafter.api, 'pdf', await pdf('Review'), 'review.pdf');
  const d = await (
    await post(drafter.api, 'drawings', {
      number: `RV-${suffix}`,
      title: 'Review',
      hac: 'H',
      disciplineId: discipline,
      fileId,
    })
  ).json();
  await post(drafter.api, `revisions/${d.revisionId}/submit`, {
    expectedVersion: await version(admin.api, d.id),
  });
  const violations = watchCsp(page);
  await login(page, leader);
  await page.goto('/drawings/tasks');
  await expect(page.getByRole('heading', { name: /Menunggu Draft Review/ })).toBeVisible();
  await page.goto(`/drawings/library/${d.id}/review`);
  await expect(page.locator('.pdfViewer canvas').first()).toBeVisible({ timeout: 30000 });
  await page.getByRole('button', { name: 'Tolak', exact: true }).click();
  await page.getByLabel(/Catatan/).fill('Perbaiki notasi');
  await page.getByRole('button', { name: 'Tolak Draft Review' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Tolak', exact: true }).click();
  await page.waitForURL(new RegExp(`/drawings/library/${d.id}$`));
  await expect(page.locator('.drawing-status[data-status=check_rejected]').first()).toBeVisible();
  expect(violations).toEqual([]);
});

test('request images: 10 photos are compressed to webp with thumbnails; the 11th is refused', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { viewer } = people as Required<typeof people>;
  const photos = await Promise.all(
    Array.from({ length: 11 }, async (_, i) => ({
      name: `sudut-${i + 1}.jpg`,
      mimeType: 'image/jpeg',
      buffer: await sharp({
        create: { width: 3000, height: 2000, channels: 3, background: { r: 20 * i, g: 120, b: 90 } },
      })
        .jpeg({ quality: 92 })
        .toBuffer(),
    })),
  );
  const violations = watchCsp(page);
  await login(page, viewer);
  await page.goto('/drawings/requests/new');
  await page.getByLabel('HAC/SAC').fill('L61-BF1');
  await page.getByLabel('Deskripsi').fill('Foto dari 11 sudut');
  await page.getByLabel('Keperluan').fill('Referensi drafter');
  const input = page.locator('input[type=file]');
  await input.setInputFiles(photos);
  await expect(page.getByRole('main').locator('.notice[role="alert"]')).toContainText('Maksimal 10 gambar.');
  await expect(page.locator('.attachment-list img')).toHaveCount(10, { timeout: 60000 });
  for (const src of await page
    .locator('.attachment-list img')
    .evaluateAll((els) => els.map((e) => e.getAttribute('src'))))
    expect(src).toMatch(/\?variant=thumb$/);
  await page.getByRole('button', { name: 'Kirim request' }).click();
  await page.waitForURL(/\/drawings\/requests\/[0-9a-f-]{36}$/);
  const thumbs = page.locator('.attachment-list img');
  await expect(thumbs).toHaveCount(10);
  const src = (await thumbs.first().getAttribute('src'))!;
  expect(src).toMatch(/^\/drawings\/api\/attachments\/[0-9a-f-]{36}\?variant=thumb$/);
  const full = await viewer.api.get(src.replace('?variant=thumb', ''));
  expect(full.headers()['content-type']).toBe('image/webp');
  expect(full.headers()['cache-control']).toBe('private, no-cache, no-transform');
  const meta = await sharp(Buffer.from(await full.body())).metadata();
  expect(Math.max(meta.width!, meta.height!)).toBeLessThanOrEqual(2560);
  expect(violations).toEqual([]);
});

test('If-None-Match does not bypass permission on request images', async () => {
  const { viewer, drafter } = people as Required<typeof people>;
  const image = await upload(
    viewer.api,
    'image',
    await sharp({ create: { width: 800, height: 600, channels: 3, background: '#4a7' } })
      .webp()
      .toBuffer(),
    'izin.webp',
    'image/webp',
  );
  const created = await post(viewer.api, 'requests', {
    hac: 'L61-BF1',
    description: 'Izin gambar',
    purpose: 'Uji cache',
    imageIds: [image],
  });
  expect(created.status()).toBe(201);
  const ok = await viewer.api.get(`/drawings/api/attachments/${image}?variant=thumb`);
  expect(ok.status()).toBe(200);
  const etag = ok.headers()['etag'];
  const again = await viewer.api.get(`/drawings/api/attachments/${image}?variant=thumb`, {
    headers: { 'If-None-Match': etag },
  });
  expect(again.status()).toBe(304);
  // Drafter belum ditugaskan ke request ini: ETag yang benar tetap 404.
  const denied = await drafter.api.get(`/drawings/api/attachments/${image}?variant=thumb`, {
    headers: { 'If-None-Match': etag },
  });
  expect(denied.status()).toBe(404);
});
