// Uji end-to-end alur lengkap Drawing Control pada lingkungan plant-v2-dev (https://localhost:9443):
//   1. Provisioning 5 akun pilot: Requestor (viewer), Drafter, Draft Leader, Approver L1, Final Approver (Head)
//   2. Requestor membuat Drawing Request baru + mengisi form + unggah foto lapangan
//   3. Draft Leader meninjau request & menugaskan ke Drafter
//   4. Drafter menerima assignment, melengkapi form drawing, unggah PDF, simpan draft, dan kirim ke Check
//   5. Draft Leader meninjau drawing (Check) & menetapkan Approver L1 + Final Approver (Head)
//   6. Approver L1 menyetujui Approval L1
//   7. Final Approver (Head) menyetujui Final Approval -> Drawing rilis (Completed) + stamp halaman 1
//   8. Verifikasi Requestor: request ditutup ("Drawing terbit"), notifikasi masuk, Final Drawing tampil di Library,
//      file PDF issued bertanda stamp dapat diunduh & valid, 0 CSP/pageerror.
//
// Jalankan:
//   pnpm drawings:test-workflow-dev -- --files-dir "<folder foto & PDF>" --keep-password
// Alternatif untuk --files-dir: DRAWINGS_WORKFLOW_TEST_DIR.
// Untuk --keep-password, berikan password akun pilot lewat PILOT_PASSWORD.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { PDFDocument } from '@cantoo/pdf-lib';
import pg from 'pg';
import {
  changePassword,
  closeAuthDb,
  createUser,
  listUsers,
  resetPassword,
  setAppGrant,
  updateUserAccess,
  updateUserProfile,
} from '@plant/auth-core';
import type { DrawingsRole, Identity } from '@plant/contracts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);

const ORIGIN = process.env.PUBLIC_ORIGIN ?? '';
const AUTH_DB_URL = process.env.AUTH_DATABASE_URL ?? '';
const DRAWINGS_DB_URL = process.env.DRAWINGS_DATABASE_URL ?? '';
const KEEP_PASSWORD = process.argv.includes('--keep-password');
const PILOT_PASSWORD = process.env.PILOT_PASSWORD || (KEEP_PASSWORD ? '' : `Pilot-${randomUUID()}`);
const OUTPUT_DIR = resolve(root, '.deploy/dev/verification/drawings-workflow');

function assertDevEnvironment() {
  if (ORIGIN !== 'https://localhost:9443') {
    throw new Error(`Script ini khusus plant-v2-dev (https://localhost:9443). PUBLIC_ORIGIN=${ORIGIN}`);
  }
  if (!AUTH_DB_URL.includes('127.0.0.1:14306/plant_auth')) {
    throw new Error('AUTH_DATABASE_URL harus menuju PostgreSQL dev (127.0.0.1:14306/plant_auth).');
  }
  if (!DRAWINGS_DB_URL.includes('127.0.0.1:14306/plant_drawings')) {
    throw new Error('DRAWINGS_DATABASE_URL harus menuju PostgreSQL dev (127.0.0.1:14306/plant_drawings).');
  }
  if (process.env.TEST_DATABASE === '1') {
    throw new Error('Jangan jalankan script dev ini terhadap stack uji TEST_DATABASE=1.');
  }
}

function parseArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx === -1) return undefined;
  return process.argv[idx + 1];
}

type PilotKey = 'requestor' | 'drafter' | 'leader' | 'approver1' | 'head';

interface PilotSpec {
  key: PilotKey;
  email: string;
  name: string;
  position: string;
  role: DrawingsRole;
}

interface PilotUser extends PilotSpec {
  id: string;
  password: string;
  created: boolean;
}

const PILOT_SPECS: PilotSpec[] = [
  {
    key: 'requestor',
    email: 'pilot-requestor@tq-cmms.test',
    name: 'Pilot Requestor',
    position: 'Pilot Requestor (Viewer)',
    role: 'viewer',
  },
  {
    key: 'drafter',
    email: 'pilot-drafter@tq-cmms.test',
    name: 'Pilot Drafter',
    position: 'Pilot Drafter',
    role: 'drafter',
  },
  {
    key: 'leader',
    email: 'pilot-leader@tq-cmms.test',
    name: 'Pilot Draft Leader',
    position: 'Pilot Draft Leader',
    role: 'leader',
  },
  {
    key: 'approver1',
    email: 'pilot-approver1@tq-cmms.test',
    name: 'Pilot Approver L1',
    position: 'Pilot Approver Level 1',
    role: 'approver',
  },
  {
    key: 'head',
    email: 'pilot-head@tq-cmms.test',
    name: 'Pilot Final Approver',
    position: 'Pilot Head (Final Approver)',
    role: 'head',
  },
];

async function discoverTestFiles(dirPath: string) {
  const info = await stat(dirPath).catch(() => null);
  if (!info?.isDirectory()) {
    throw new Error(`Folder file pengujian tidak ditemukan: ${dirPath}`);
  }
  const entries = (await readdir(dirPath)).sort();
  const images: string[] = [];
  const pdfs: string[] = [];
  for (const name of entries) {
    const full = join(dirPath, name);
    const st = await stat(full);
    if (!st.isFile()) continue;
    const ext = extname(name).toLowerCase();
    if (['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) images.push(full);
    else if (ext === '.pdf') pdfs.push(full);
  }
  if (!images.length) throw new Error(`Tidak ada file foto (jpg/png/webp) di ${dirPath}`);
  if (!pdfs.length) throw new Error(`Tidak ada file PDF drawing di ${dirPath}`);
  return { images, pdf: pdfs[0] };
}

async function provisionPilotUsers(): Promise<Record<PilotKey, PilotUser>> {
  const operator: Identity = {
    id: '00000000-0000-4000-8000-00000000d001',
    name: 'Drawing Workflow Pilot Setup',
    email: 'pilot-setup@tq-cmms.test',
    position: 'Dev Pilot Script',
    portalAdmin: true,
    mustChangePassword: false,
    grants: [],
  };

  const existing = await listUsers(operator);
  const byEmail = new Map(existing.map((u) => [u.email.toLowerCase(), u]));
  const result = {} as Record<PilotKey, PilotUser>;

  for (const spec of PILOT_SPECS) {
    const found = byEmail.get(spec.email.toLowerCase());
    const tempPassword = `Tmp-${randomUUID()}`;
    let id: string;
    let created = false;

    if (!found) {
      const res = await createUser(operator, {
        email: spec.email,
        name: spec.name,
        position: spec.position,
        password: tempPassword,
      });
      id = res.id;
      created = true;
      await changePassword(
        { ...operator, id, email: spec.email, name: spec.name },
        tempPassword,
        PILOT_PASSWORD,
      );
    } else {
      id = found.id;
      if (!found.active || found.portalAdmin) {
        await updateUserAccess(operator, id, { active: true, portalAdmin: false });
      }
      if (found.name !== spec.name || found.position !== spec.position) {
        await updateUserProfile(operator, id, { name: spec.name, position: spec.position });
      }
      if (found.mustChangePassword && KEEP_PASSWORD)
        throw new Error(`Akun pilot ${spec.email} wajib mengganti password sebelum pengujian.`);
      if (!KEEP_PASSWORD) {
        await resetPassword(operator, id, tempPassword);
        await changePassword(
          { ...operator, id, email: spec.email, name: spec.name },
          tempPassword,
          PILOT_PASSWORD,
        );
      }
    }

    await setAppGrant(operator, id, 'drawings', { appId: 'drawings', role: spec.role });
    result[spec.key] = { ...spec, id, password: PILOT_PASSWORD, created };
  }

  return result;
}

async function pickDrawingNumber(pool: pg.Pool, baseNumber: string): Promise<string> {
  const { rows } = await pool.query<{ number: string }>(
    'SELECT number FROM drawings WHERE number = $1 AND voided_at IS NULL',
    [baseNumber],
  );
  if (rows.length === 0) return baseNumber;
  const suffix = randomUUID().slice(0, 4).toUpperCase();
  return `${baseNumber}-${suffix}`;
}

interface ActorSession {
  user: PilotUser;
  context: BrowserContext;
  page: Page;
  errors: string[];
}

async function loginActor(browser: Browser, user: PilotUser): Promise<ActorSession> {
  const context = await browser.newContext({
    baseURL: ORIGIN,
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 960 },
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (/Content Security Policy|Refused to/i.test(msg.text())) {
      errors.push(`[${user.key} CSP] ${msg.text()}`);
    }
  });
  page.on('pageerror', (err) => {
    errors.push(`[${user.key} pageerror] ${err.message}`);
  });

  await page.addInitScript(() => localStorage.setItem('plant-ui-theme', 'light'));
  await page.goto('/auth/login');
  await page.getByLabel('Email', { exact: true }).fill(user.email);
  await page.getByLabel('Password', { exact: true }).fill(user.password);
  await page.getByRole('button', { name: /^Masuk/ }).click();
  await page.waitForURL((u) => u.pathname === '/', { timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  return { user, context, page, errors };
}

async function chooseSelect(page: Page, label: string | RegExp, optionPattern: string | RegExp) {
  const trigger = page
    .getByRole('combobox', { name: label })
    .or(page.locator('label').filter({ hasText: label }).getByRole('combobox'))
    .first();
  await trigger.waitFor({ state: 'visible', timeout: 15_000 });
  await trigger.click();
  const option = page.getByRole('option', { name: optionPattern }).first();
  await option.waitFor({ state: 'visible', timeout: 15_000 });
  await option.click();
  await page.waitForFunction(() => !document.querySelector('dialog[open]'), { timeout: 5_000 });
}

async function waitPdfCanvas(page: Page) {
  await page.locator('.pdfViewer .page canvas').first().waitFor({ state: 'visible', timeout: 45_000 });
  await page.waitForFunction(
    () => {
      const c = document.querySelector<HTMLCanvasElement>('.pdfViewer .page canvas');
      return !!c && c.width > 0 && c.height > 0;
    },
    { timeout: 30_000 },
  );
}

async function snap(page: Page, filename: string) {
  await page.screenshot({ path: join(OUTPUT_DIR, filename), fullPage: true, caret: 'initial' });
}

async function dragStamp(page: Page) {
  const badge = page.locator('.stamp-overlay-box[data-editable]');
  await badge.scrollIntoViewIfNeeded();
  const before = await badge.getAttribute('style');
  const box = await badge.boundingBox();
  assert.ok(box, 'Posisi QR stamp harus terlihat.');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 18, y - 12, { steps: 6 });
  await page.mouse.up();
  assert.notEqual(await badge.getAttribute('style'), before, 'Drag harus mengubah posisi badge.');
}

async function releaseNextRevision(
  drawingId: string,
  pdfPath: string,
  { drafter, leader, approver }: Record<string, Page>,
) {
  const version = async () =>
    (await (await drafter.request.get(`/drawings/api/drawings/${drawingId}`)).json()).version;
  const post = async (actor: Page, path: string, data: object) => {
    const response = await actor.request.post('/drawings/api/' + path, {
      headers: { origin: ORIGIN, 'Idempotency-Key': randomUUID() },
      data,
    });
    assert.ok(response.ok(), `${path}: ${response.status()} ${await response.text()}`);
    return response.json();
  };
  const next = await post(drafter, `drawings/${drawingId}/revisions`, { expectedVersion: await version() });
  assert.equal(next.revisionNo, '1');
  const upload = await drafter.request.post('/drawings/api/uploads?kind=pdf', {
    headers: { origin: ORIGIN, 'Content-Type': 'application/pdf', 'X-File-Name': 'pilot-rev-1.pdf' },
    data: await readFile(pdfPath),
  });
  assert.equal(upload.status(), 201, await upload.text());
  const update = await drafter.request.patch(`/drawings/api/drawings/${drawingId}`, {
    headers: { origin: ORIGIN },
    data: { expectedVersion: await version(), fileId: (await upload.json()).fileId },
  });
  assert.ok(update.ok(), await update.text());
  await post(drafter, `revisions/${next.id}/submit`, { expectedVersion: await version() });
  const candidate = await leader.request.get(`/drawings/api/people?for=approver-l1&revision=${next.id}`);
  assert.ok(candidate.ok(), await candidate.text());
  const people = (await candidate.json()).people as { id: string; name: string }[];
  const l1 = people.find(
    (person) => person.name === PILOT_SPECS.find((pilot) => pilot.key === 'approver1')!.name,
  );
  assert.ok(l1);
  await post(leader, `revisions/${next.id}/check`, {
    expectedVersion: await version(),
    decision: 'approve',
    approverL1Id: l1.id,
  });
  await post(approver, `revisions/${next.id}/approve-l1`, {
    expectedVersion: await version(),
    decision: 'approve',
  });
}

async function main() {
  assertDevEnvironment();
  await mkdir(OUTPUT_DIR, { recursive: true });

  const filesDir = parseArg('--files-dir') || process.env.DRAWINGS_WORKFLOW_TEST_DIR;
  if (!filesDir)
    throw new Error('Atur --files-dir atau DRAWINGS_WORKFLOW_TEST_DIR untuk PDF dan foto pengujian.');
  if (!PILOT_PASSWORD) throw new Error('Atur PILOT_PASSWORD untuk menjalankan --keep-password.');
  const testFiles = await discoverTestFiles(filesDir);
  console.log('[1/8] File pengujian ditemukan:', {
    dir: filesDir,
    photoCount: testFiles.images.length,
    photos: testFiles.images.map((p) => p.split(/[\\/]/).pop()),
    pdf: testFiles.pdf.split(/[\\/]/).pop(),
  });

  const pilots = await provisionPilotUsers();
  await closeAuthDb();
  console.log('[2/8] 5 user pilot siap di plant_auth (plant-v2-dev):');
  for (const p of Object.values(pilots)) {
    console.log(
      `  - ${p.role.padEnd(8)} | ${p.email.padEnd(32)} | ${p.name} (${p.created ? 'baru' : 'diperbarui'})`,
    );
  }

  const drawingsPool = new pg.Pool({ connectionString: DRAWINGS_DB_URL });
  const drawingNumber = await pickDrawingNumber(drawingsPool, 'TQ-361-GB1-S1PC-01');

  const browser = await chromium
    .launch({ headless: true })
    .catch(() => chromium.launch({ channel: 'chrome', headless: true }));

  const sessions: ActorSession[] = [];
  const stepLog: Array<{ step: string; actor: string; status: string; detail: Record<string, unknown> }> = [];

  try {
    // ── STAGE 1: Requestor membuat Drawing Request + isi form + unggah foto ──
    const requestor = await loginActor(browser, pilots.requestor);
    sessions.push(requestor);

    await requestor.page.goto('/drawings/requests/new');
    await requestor.page.getByLabel('HAC/SAC').fill('361-GB1');
    await requestor.page
      .getByLabel('Description')
      .fill('Permintaan drawing baru komponen 361-GB1 (S1.P.C. 01 Rev 0) berdasarkan foto lapangan.');
    await requestor.page
      .getByLabel('Keperluan')
      .fill('Pilot pengujian alur kerja Drawing Control end-to-end di lingkungan dev.');

    const photoInput = requestor.page.locator('input[type="file"]');
    await photoInput.waitFor({ state: 'attached' });
    await requestor.page.waitForFunction(() => {
      const el = document.querySelector<HTMLInputElement>('input[type="file"]');
      return !!el && !el.disabled;
    });
    await photoInput.setInputFiles(testFiles.images);

    // Tunggu seluruh foto selesai dikompres & diunggah ke staged (thumbnail muncul di .attachment-list)
    await requestor.page.waitForFunction(
      (expected) => document.querySelectorAll('.attachment-list img').length === expected,
      testFiles.images.length,
      { timeout: 60_000 },
    );

    await requestor.page.getByRole('button', { name: 'Kirim request' }).click();
    await requestor.page.waitForURL(/\/drawings\/requests\/[0-9a-f-]{36}$/, { timeout: 25_000 });
    const requestId = requestor.page.url().split('/').pop()!;
    await requestor.page
      .locator('.drawing-status[data-status="pending_review"]')
      .waitFor({ state: 'visible' });
    await requestor.page.waitForFunction(
      (expected) => {
        const imgs = [...document.querySelectorAll<HTMLImageElement>('.attachment-list img')];
        return imgs.length === expected && imgs.every((i) => i.complete && i.naturalWidth > 0);
      },
      testFiles.images.length,
      { timeout: 30_000 },
    );

    const requestDetailRes = await requestor.page.request.get(`/drawings/api/requests/${requestId}`);
    assert.equal(requestDetailRes.status(), 200);
    const reqData = await requestDetailRes.json();
    const requestNumber = String(reqData.number);
    assert.match(requestNumber, /^DRQ-\d{4}-\d{6}$/);
    assert.equal(reqData.images.length, testFiles.images.length);
    await snap(requestor.page, '01-requestor-request-submitted.png');
    stepLog.push({
      step: '1. Requestor submit request + foto',
      actor: pilots.requestor.email,
      status: reqData.status,
      detail: { requestId, requestNumber, hac: reqData.hac, uploadedPhotos: reqData.images.length },
    });
    console.log(`[3/8] Requestor selesai: ${requestNumber} (${reqData.images.length} foto terunggah)`);

    // ── STAGE 2: Draft Leader review request -> teruskan ke Drafter ──
    const leader = await loginActor(browser, pilots.leader);
    sessions.push(leader);

    await leader.page.goto('/drawings/tasks');
    const reviewGroup = leader.page.locator('section[aria-label="Request menunggu review"]');
    await reviewGroup.waitFor({ state: 'visible', timeout: 15_000 });
    await reviewGroup.getByRole('link', { name: new RegExp(requestNumber) }).click();
    await leader.page.waitForURL(new RegExp(`/drawings/requests/${requestId}$`), { timeout: 15_000 });
    await leader.page.waitForLoadState('networkidle');

    await chooseSelect(leader.page, 'Tugaskan ke Drafter', new RegExp(pilots.drafter.name));
    await leader.page
      .getByLabel(/Catatan/)
      .fill('Review Draft Leader OK. Request diteruskan ke Pilot Drafter untuk pembuatan drawing 361-GB1.');
    await leader.page.getByRole('button', { name: 'Tugaskan', exact: true }).click();
    await leader.page.getByRole('dialog').getByRole('button', { name: 'Tugaskan', exact: true }).click();
    await leader.page
      .locator('.drawing-status[data-status="waiting_drafter_acceptance"]')
      .waitFor({ state: 'visible', timeout: 20_000 });
    await snap(leader.page, '02-leader-request-assigned.png');
    stepLog.push({
      step: '2. Draft Leader review & assign ke Drafter',
      actor: pilots.leader.email,
      status: 'waiting_drafter_acceptance',
      detail: { requestNumber, assignedDrafter: pilots.drafter.name },
    });
    console.log(`[4/8] Draft Leader selesai: ${requestNumber} ditugaskan ke ${pilots.drafter.name}`);

    // ── STAGE 3: Drafter terima request, lengkapi form, upload PDF, submit ke Check ──
    const drafter = await loginActor(browser, pilots.drafter);
    sessions.push(drafter);

    await drafter.page.goto('/drawings/tasks');
    const assignedGroup = drafter.page.locator('section[aria-label="Request ditugaskan"]');
    await assignedGroup.waitFor({ state: 'visible', timeout: 15_000 });
    await assignedGroup.getByRole('link', { name: new RegExp(requestNumber) }).click();
    await drafter.page.waitForURL(new RegExp(`/drawings/requests/${requestId}$`), { timeout: 15_000 });
    // Pastikan foto referensi dari Requestor bisa dilihat Drafter
    await drafter.page.waitForFunction(
      (expected) => document.querySelectorAll('.attachment-list img').length === expected,
      testFiles.images.length,
    );

    await drafter.page.getByRole('button', { name: 'Terima dan buat draft', exact: true }).click();
    await drafter.page.getByRole('dialog').getByRole('button', { name: 'Terima', exact: true }).click();
    await drafter.page.waitForURL(/\/drawings\/library\/[0-9a-f-]{36}\/edit$/, { timeout: 25_000 });
    const drawingId = drafter.page.url().match(/\/library\/([0-9a-f-]{36})\/edit$/)![1];

    await drafter.page.getByLabel('Drawing Number').fill(drawingNumber);
    await drafter.page.getByLabel('Drawing Name').fill('361-GB1 General Assembly S1.P.C. 01');
    const currentHac = await drafter.page.getByLabel('HAC/SAC', { exact: true }).inputValue();
    assert.equal(currentHac, '361-GB1');
    await chooseSelect(drafter.page, /Discipline/, /^Mechanical$/);
    await drafter.page.getByLabel('Revision Number').fill('0');
    await drafter.page
      .getByLabel('Change Note')
      .fill(`Pembuatan drawing baru dari ${requestNumber} (pilot workflow test).`);

    // Upload file PDF drawing
    const pdfInput = drafter.page.locator('input[type="file"]');
    await drafter.page.waitForFunction(() => {
      const el = document.querySelector<HTMLInputElement>('input[type="file"]');
      return !!el && !el.disabled;
    });
    const autoPlacement = drafter.page.waitForResponse((r) =>
      /\/uploads\/[^/]+\/stamp-slot\?scale=md$/.test(r.url()),
    );
    await pdfInput.setInputFiles(testFiles.pdf);
    await drafter.page.locator('.upload-meta').waitFor({ state: 'visible', timeout: 60_000 });
    await waitPdfCanvas(drafter.page);
    const auto = await autoPlacement;
    assert.equal(auto.status(), 200);
    assert.equal((await auto.json()).source, 'auto');
    await drafter.page.locator('.stamp-overlay-box[data-editable]').waitFor({ state: 'visible' });
    await snap(drafter.page, '03a-drafter-saran-posisi.png');
    await chooseSelect(drafter.page, 'Ukuran QR stamp', /^Besar$/);
    await dragStamp(drafter.page);
    const uploadMetaText = await drafter.page.locator('.upload-meta').innerText();
    await snap(drafter.page, '03-drafter-form-pdf-uploaded.png');

    await drafter.page.getByRole('button', { name: 'Simpan perubahan', exact: true }).click();
    await drafter.page.waitForURL(new RegExp(`/drawings/library/${drawingId}$`), { timeout: 25_000 });
    await waitPdfCanvas(drafter.page);

    await drafter.page.getByRole('button', { name: /^Kirim Rev .+ ke Check$/ }).click();
    await drafter.page
      .getByRole('dialog')
      .getByRole('button', { name: 'Kirim ke Check', exact: true })
      .click();
    await drafter.page
      .locator('.drawing-status[data-status="waiting_check"]')
      .first()
      .waitFor({ state: 'visible', timeout: 25_000 });
    await snap(drafter.page, '04-drafter-submitted-to-check.png');
    stepLog.push({
      step: '3. Drafter terima request, upload PDF & submit Check',
      actor: pilots.drafter.email,
      status: 'waiting_check',
      detail: { drawingId, drawingNumber, uploadMeta: uploadMetaText.replace(/\s+/g, ' ').trim() },
    });
    console.log(`[5/8] Drafter selesai: ${drawingNumber} diunggah & dikirim ke Check`);

    // ── STAGE 4: Draft Leader review drawing (Check) & set Approval Plan (L1 + Head) ──
    await leader.page.goto('/drawings/tasks');
    const checkGroup = leader.page.locator('section[aria-label="Menunggu Check"]');
    await checkGroup.waitFor({ state: 'visible', timeout: 15_000 });
    await checkGroup.getByRole('link', { name: new RegExp(drawingNumber) }).click();
    await leader.page.waitForURL(new RegExp(`/drawings/library/${drawingId}`), { timeout: 15_000 });
    if (!leader.page.url().endsWith('/review')) {
      await leader.page.getByRole('link', { name: 'Check', exact: true }).click();
      await leader.page.waitForURL(new RegExp(`/drawings/library/${drawingId}/review$`), { timeout: 15_000 });
    }
    await waitPdfCanvas(leader.page);
    await leader.page.waitForLoadState('networkidle');
    await chooseSelect(leader.page, 'Ukuran QR stamp', /^Sedang$/);
    await dragStamp(leader.page);
    const findSlot = leader.page.waitForResponse((r) =>
      /\/revisions\/[^/]+\/stamp-slot\?scale=md$/.test(r.url()),
    );
    await leader.page.getByRole('button', { name: 'Cari ruang kosong' }).click();
    const lockedSlot = await (await findSlot).json();
    await leader.page.waitForFunction(() =>
      Array.from(document.querySelectorAll('button')).some(
        (button) => button.textContent === 'Cari ruang kosong' && !button.disabled,
      ),
    );
    await snap(leader.page, '05a-leader-posisi-qr.png');

    await chooseSelect(leader.page, 'Approver L1 (wajib)', new RegExp(pilots.approver1.name));
    await chooseSelect(leader.page, 'Final Approval (opsional)', new RegExp(pilots.head.name));
    await leader.page
      .getByLabel(/Catatan/)
      .fill('Check Draft Leader OK: dimensi, notasi, dan title block sesuai standar.');
    await leader.page.getByRole('button', { name: 'Setujui Check', exact: true }).click();
    await leader.page.getByRole('dialog').getByRole('button', { name: 'Setujui', exact: true }).click();
    await leader.page.waitForURL(new RegExp(`/drawings/library/${drawingId}$`), { timeout: 25_000 });
    await leader.page
      .locator('.drawing-status[data-status="waiting_approval_1"]')
      .first()
      .waitFor({ state: 'visible', timeout: 20_000 });
    await snap(leader.page, '05-leader-check-approved.png');
    stepLog.push({
      step: '4. Draft Leader Check disetujui + Approval Plan',
      actor: pilots.leader.email,
      status: 'waiting_approval_1',
      detail: { approverL1: pilots.approver1.name, approverL2: pilots.head.name },
    });
    console.log(
      `[6/8] Draft Leader Check OK -> diteruskan ke ${pilots.approver1.name} & ${pilots.head.name}`,
    );

    // ── STAGE 5: Approver Level 1 menyetujui Approval L1 ──
    const approver1 = await loginActor(browser, pilots.approver1);
    sessions.push(approver1);

    await approver1.page.goto('/drawings/tasks');
    const l1Group = approver1.page.locator('section[aria-label="Approval L1"]');
    await l1Group.waitFor({ state: 'visible', timeout: 15_000 });
    await l1Group.getByRole('link', { name: new RegExp(drawingNumber) }).click();
    await approver1.page.waitForURL(new RegExp(`/drawings/library/${drawingId}`), { timeout: 15_000 });
    if (!approver1.page.url().endsWith('/review')) {
      await approver1.page.getByRole('link', { name: 'Approval L1', exact: true }).click();
      await approver1.page.waitForURL(new RegExp(`/drawings/library/${drawingId}/review$`), {
        timeout: 15_000,
      });
    }
    await waitPdfCanvas(approver1.page);
    await approver1.page.locator('.stamp-overlay-box:not([data-editable])').waitFor({ state: 'visible' });

    await approver1.page.getByLabel(/Catatan/).fill('Approval Level 1 disetujui.');
    await approver1.page.getByRole('button', { name: 'Setujui Approval L1', exact: true }).click();
    await approver1.page.getByRole('dialog').getByRole('button', { name: 'Setujui', exact: true }).click();
    await approver1.page.waitForURL(new RegExp(`/drawings/library/${drawingId}$`), { timeout: 25_000 });
    await approver1.page
      .locator('.drawing-status[data-status="waiting_approval_2"]')
      .first()
      .waitFor({ state: 'visible', timeout: 20_000 });
    await snap(approver1.page, '06-approver-l1-approved.png');
    stepLog.push({
      step: '5. Approver L1 approve',
      actor: pilots.approver1.email,
      status: 'waiting_approval_2',
      detail: { drawingNumber },
    });
    console.log(`[7/8] Approver L1 disetujui -> menunggu Final Approval (${pilots.head.name})`);

    // ── STAGE 6: Approver Final (Head) menyetujui Final Approval -> Drawing Rilis ──
    const head = await loginActor(browser, pilots.head);
    sessions.push(head);

    await head.page.goto('/drawings/tasks');
    const l2Group = head.page.locator('section[aria-label="Final Approval"]');
    await l2Group.waitFor({ state: 'visible', timeout: 15_000 });
    await l2Group.getByRole('link', { name: new RegExp(drawingNumber) }).click();
    await head.page.waitForURL(new RegExp(`/drawings/library/${drawingId}`), { timeout: 15_000 });
    if (!head.page.url().endsWith('/review')) {
      await head.page.getByRole('link', { name: 'Final Approval', exact: true }).click();
      await head.page.waitForURL(new RegExp(`/drawings/library/${drawingId}/review$`), { timeout: 15_000 });
    }
    await waitPdfCanvas(head.page);
    await head.page.locator('.stamp-overlay-box:not([data-editable])').waitFor({ state: 'visible' });

    await head.page.getByLabel(/Catatan/).fill('Final Approval disetujui. Drawing resmi dirilis.');
    await head.page.getByRole('button', { name: 'Setujui Final Approval', exact: true }).click();
    await head.page.getByRole('dialog').getByRole('button', { name: 'Setujui', exact: true }).click();
    await head.page.waitForURL(new RegExp(`/drawings/library/${drawingId}$`), { timeout: 30_000 });
    await head.page
      .locator('.drawing-status[data-status="completed"]')
      .first()
      .waitFor({ state: 'visible', timeout: 20_000 });
    await waitPdfCanvas(head.page);
    await snap(head.page, '07-head-final-approval-released.png');

    // ── STAGE 7: Verifikasi rilis akhir (Requestor, Library, Notifikasi, Stamp PDF, DB) ──
    await requestor.page.goto(`/drawings/requests/${requestId}`);
    await requestor.page
      .locator('.drawing-status[data-status="closed"]')
      .waitFor({ state: 'visible', timeout: 15_000 });
    const finalReqRes = await requestor.page.request.get(`/drawings/api/requests/${requestId}`);
    const finalReq = await finalReqRes.json();
    assert.equal(finalReq.status, 'closed');
    assert.equal(finalReq.closeReason, 'Drawing terbit');
    await snap(requestor.page, '08-requestor-request-closed.png');

    const notifRes = await requestor.page.request.get('/drawings/api/notifications');
    assert.equal(notifRes.status(), 200);
    const notifData = await notifRes.json();
    const requestDoneNotif = notifData.items.find(
      (n: { kind?: string; href?: string; title?: string; body?: string }) =>
        n.kind === 'request.completed' && (n.href?.includes(drawingId) || n.title?.includes(requestNumber)),
    );
    assert.ok(requestDoneNotif, 'Requestor harus menerima notifikasi request.completed saat drawing terbit.');

    // Requestor membuka Drawing Library -> cari drawing -> buka Final Drawing
    await requestor.page.goto('/drawings/library');
    const searched = requestor.page.waitForResponse(
      (r) =>
        r.url().includes('/drawings/api/drawings?') &&
        new URL(r.url()).searchParams.get('q') === drawingNumber,
    );
    await requestor.page.getByRole('searchbox', { name: 'Cari', exact: true }).fill(drawingNumber);
    assert.equal((await searched).ok(), true);
    await requestor.page.getByRole('link', { name: drawingNumber }).first().click();
    await requestor.page.waitForURL(new RegExp(`/drawings/library/${drawingId}$`), { timeout: 15_000 });
    await waitPdfCanvas(requestor.page);
    await requestor.page.getByRole('link', { name: 'Download' }).waitFor({ state: 'visible' });
    await requestor.page.getByRole('link', { name: 'Buka di tab baru' }).waitFor({ state: 'visible' });
    await snap(requestor.page, '09-requestor-final-drawing-library.png');

    // Unduh file Final Drawing bertanda stamp dan validasi isinya + cek DB
    const detailRes = await requestor.page.request.get(`/drawings/api/drawings/${drawingId}`);
    assert.equal(detailRes.status(), 200);
    const drawingDetail = await detailRes.json();
    assert.equal(drawingDetail.released?.status, 'completed');
    const revisionId = String(drawingDetail.released.id);

    const downloadRes = await requestor.page.request.get(
      `/drawings/api/revisions/${revisionId}/file?intent=download&disposition=attachment`,
    );
    assert.equal(downloadRes.status(), 200);
    assert.match(downloadRes.headers()['content-type'] || '', /application\/pdf/);
    assert.ok(
      (downloadRes.headers()['content-disposition'] || '').includes(`${drawingNumber}_Rev-0.pdf`),
      'Nama unduhan harus <DrawingNumber>_Rev-0.pdf',
    );
    const issuedBytes = Buffer.from(await downloadRes.body());
    const issuedPdf = await PDFDocument.load(issuedBytes);
    assert.equal(issuedPdf.getPageCount(), 1);
    const issuedSha256 = createHash('sha256').update(issuedBytes).digest('hex');
    const stampedPath = join(OUTPUT_DIR, `${drawingNumber}_Rev-0_stamped.pdf`);
    await writeFile(stampedPath, issuedBytes);

    // Verifikasi DB: working_file_id vs issued_file_id berbeda (stamp berhasil dibuat) + 3 approval_actions
    const { rows: revRows } = await drawingsPool.query<{
      id: string;
      status: string;
      verify_token: string | null;
      stamp_x: number;
      stamp_y: number;
      stamp_scale: string;
      working_file_id: string | null;
      issued_file_id: string | null;
      working_sha: string | null;
      issued_sha: string | null;
      working_size: number | null;
      issued_size: number | null;
    }>(
      `SELECT r.id, r.status, r.working_file_id, r.issued_file_id, r.verify_token, r.stamp_x, r.stamp_y, r.stamp_scale,
              wf.sha256 AS working_sha, ifile.sha256 AS issued_sha,
              wf.size AS working_size, ifile.size AS issued_size
       FROM drawing_revisions r
       LEFT JOIN drawing_files wf ON wf.id = r.working_file_id
       LEFT JOIN drawing_files ifile ON ifile.id = r.issued_file_id
       WHERE r.id = $1`,
      [revisionId],
    );
    assert.equal(revRows.length, 1);
    const revDb = revRows[0];
    assert.equal(revDb.status, 'completed');
    assert.ok(revDb.working_file_id, 'working_file_id harus ada');
    assert.ok(revDb.issued_file_id, 'issued_file_id (PDF bertanda stamp) harus dibuat saat rilis');
    assert.notEqual(revDb.working_file_id, revDb.issued_file_id);
    assert.equal(revDb.issued_sha, issuedSha256);
    assert.match(revDb.verify_token ?? '', /^[A-Za-z0-9_-]{32}$/);
    assert.equal(revDb.verify_token, drawingDetail.released.verifyToken);
    assert.deepEqual([revDb.stamp_x, revDb.stamp_y, revDb.stamp_scale], [lockedSlot.x, lockedSlot.y, 'md']);

    const { rows: actionRows } = await drawingsPool.query<{
      level: number;
      decision: string;
      actor_name: string;
      actor_role: string;
      note: string;
    }>(
      `SELECT level, decision, actor_name, actor_role, note
       FROM approval_actions
       WHERE revision_id = $1
       ORDER BY level ASC`,
      [revisionId],
    );
    assert.equal(actionRows.length, 3);
    assert.deepEqual(
      actionRows.map((a) => ({ level: a.level, decision: a.decision, role: a.actor_role })),
      [
        { level: 0, decision: 'approved', role: 'leader' },
        { level: 1, decision: 'approved', role: 'approver' },
        { level: 2, decision: 'approved', role: 'head' },
      ],
    );
    for (const a of actionRows) {
      assert.ok(a.note.length > 0, `Catatan approval level ${a.level} harus tersimpan`);
    }

    const verificationPath = '/drawings/verify/' + revDb.verify_token;
    const anonymous = await browser.newContext({
      baseURL: ORIGIN,
      ignoreHTTPSErrors: true,
      viewport: { width: 1440, height: 960 },
    });
    try {
      const verify = await anonymous.newPage();
      const requests: string[] = [];
      verify.on('request', (request) => {
        if (/\/(drawings\/api|auth\/manage)\//.test(request.url())) requests.push(request.url());
      });
      const response = await verify.goto(verificationPath);
      assert.equal(response?.status(), 200);
      assert.equal(response?.headers()['cache-control'], 'no-store');
      assert.equal(response?.headers()['referrer-policy'], 'no-referrer');
      await verify.getByRole('heading', { name: 'BERLAKU / APPROVED' }).waitFor();
      const html = await response!.text();
      for (const action of actionRows) {
        await verify.getByText(action.actor_name, { exact: false }).waitFor();
        assert.ok(!html.includes(action.note));
      }
      assert.ok(!html.includes('/drawings/api/revisions/'));
      assert.deepEqual(requests, []);
      const privatePdf = await anonymous.request.get(`/drawings/api/revisions/${revisionId}/file`, {
        maxRedirects: 0,
      });
      assert.equal(privatePdf.status(), 401);
      assert.equal((await anonymous.request.get('/drawings/verify/' + randomUUID())).status(), 404);
      await snap(verify, '10-verifikasi-publik-desktop.png');
      await verify.setViewportSize({ width: 390, height: 844 });
      await verify.emulateMedia({ reducedMotion: 'reduce' });
      await verify.getByRole('button', { name: /tema gelap/i }).click();
      await verify.locator('html[data-theme="dark"]').waitFor();
      assert.ok(await verify.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await snap(verify, '11-verifikasi-publik-mobile.png');
      await releaseNextRevision(drawingId, testFiles.pdf, {
        drafter: drafter.page,
        leader: leader.page,
        approver: approver1.page,
      });
      await verify.reload();
      await verify.getByRole('heading', { name: 'OBSOLETE / TIDAK BERLAKU' }).waitFor();
      await verify.getByText('Rev 1', { exact: true }).waitFor();
      await snap(verify, '12-verifikasi-revisi-obsolete.png');
    } finally {
      await anonymous.close();
    }

    // Pastikan tidak ada CSP violation atau uncaught pageerror di seluruh sesi
    const allErrors = sessions.flatMap((s) => s.errors);
    assert.deepEqual(allErrors, [], `Browser errors ditemukan: ${allErrors.join('; ')}`);

    stepLog.push({
      step: '6. Final Approval (Head) -> Drawing Rilis + Stamp + Request Closed',
      actor: pilots.head.email,
      status: 'completed',
      detail: {
        drawingId,
        drawingNumber,
        revisionId,
        requestStatus: finalReq.status,
        closeReason: finalReq.closeReason,
        workingSizeBytes: revDb.working_size,
        issuedSizeBytes: revDb.issued_size,
        issuedSha256: issuedSha256.slice(0, 16),
        approvalChain: actionRows.map((a) => `L${a.level}:${a.actor_name}(${a.actor_role})=${a.decision}`),
        requestorNotification: requestDoneNotif?.title ?? 'received',
        stampedPdfSaved: stampedPath,
      },
    });

    const summary = {
      event: 'drawings.workflow.dev.passed',
      origin: ORIGIN,
      drawingUrl: `${ORIGIN}/drawings/library/${drawingId}`,
      requestUrl: `${ORIGIN}/drawings/requests/${requestId}`,
      requestNumber,
      drawingNumber,
      drawingId,
      revisionId,
      originalPdfSizeBytes: (await stat(testFiles.pdf)).size,
      storedWorkingPdfSizeBytes: revDb.working_size,
      issuedStampedPdfSizeBytes: revDb.issued_size,
      photosUploaded: testFiles.images.length,
      pilots: Object.values(pilots).map((p) => ({
        role: p.role,
        email: p.email,
        name: p.name,
        position: p.position,
      })),
      steps: stepLog,
      artifactsDir: OUTPUT_DIR,
      stampedPdfPath: stampedPath,
    };

    await writeFile(join(OUTPUT_DIR, 'summary.json'), JSON.stringify(summary, null, 2));
    console.log('[8/8] SEMUA TAHAP WORKFLOW DRAWING CONTROL BERHASIL!');
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    for (const s of sessions) {
      await s.context.close().catch(() => undefined);
    }
    await browser.close();
    await drawingsPool.end();
  }
}

main().catch((err) => {
  console.error('GAGAL menjalankan test workflow Drawing Control:', err);
  process.exitCode = 1;
});
