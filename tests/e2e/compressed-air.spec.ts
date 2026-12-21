// Compressed Air Supply end-to-end (PRD CAS v2.1, PR1) against the isolated test deployment only.
// Covers access through the gateway, the sidebar entry, one Daily Inspection with a LOW PV and a
// new breakdown, the breakdown list, and the inspection page in light/dark at 390 and 1440 px.
import {
  test,
  expect,
  request as requests,
  type APIRequestContext,
  type Locator,
  type Page,
} from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createUser, setAppGrant, changePassword, closeAuthDb } from '@plant/auth-core';
import { wibDate, type CasRole, type Identity } from '@plant/contracts';

const origin = process.env.PUBLIC_ORIGIN!;
const suffix = randomUUID().slice(0, 8);
const password = 'Compressed-air-e2e-password-2026';
type Person = { id: string; email: string; api: APIRequestContext };
const people: Partial<Record<'inspector' | 'viewer' | 'admin' | 'outsider', Person>> = {};
const operator: Identity = {
  id: randomUUID(),
  name: 'Compressed Air E2E',
  email: `cas-e2e-${suffix}@example.test`,
  position: '',
  portalAdmin: true,
  mustChangePassword: false,
  grants: [],
};
const today = wibDate();
// Small areas without a Raw Mill context; the first one without a session today is used.
const candidates = ['rmk2-non-process', 'rmk1-non-process'] as const;
let area: (typeof candidates)[number];

async function signIn(email: string) {
  const api = await requests.newContext({ baseURL: origin, ignoreHTTPSErrors: true });
  const r = await api.post('/auth/api/sign-in/email', { headers: { origin }, data: { email, password } });
  expect(r.ok(), await r.text()).toBeTruthy();
  return api;
}
async function login(page: Page, person: Person, theme: 'light' | 'dark' = 'light') {
  await page.addInitScript((t) => localStorage.setItem('plant-ui-theme', t), theme);
  await page.goto('/auth/login');
  await page.getByLabel('Email').fill(person.email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: /^Masuk/ }).click();
  const home =
    person.id === people.inspector?.id || person.id === people.outsider?.id ? '/' : '/compressed-air';
  await page.waitForURL((u) => u.pathname === home);
  await page.waitForLoadState('networkidle');
}
// The Select menu is a modal <dialog> until its close animation ends; typing earlier is lost.
async function pick(option: Locator) {
  await option.click();
  await expect(option).toBeHidden();
}
/** Status dan condensate di form inspeksi adalah grup radio satu ketukan. */
async function choose(scope: ReturnType<Page['getByRole']>, name: string, option: string) {
  await scope
    .getByRole('group', { name, exact: true })
    .getByRole('radio', { name: option, exact: true })
    .check();
}

test.beforeAll(async () => {
  const temporary = 'Compressed-air-temporary-2026';
  const roles: [keyof typeof people, CasRole | null][] = [
    ['inspector', 'inspector'],
    ['viewer', 'viewer'],
    ['admin', 'admin'],
    ['outsider', null],
  ];
  for (const [key, role] of roles) {
    const email = `cas-${key}-${suffix}@example.test`;
    const { id } = await createUser(operator, { name: `E2E ${key} ${suffix}`, email, password: temporary });
    if (role)
      await setAppGrant(operator, id, 'compressed-air', { appId: 'compressed-air', role, areas: 'all' });
    // The sidebar shows only granted apps; the inspector also sees Drawing Control to check the order.
    if (key === 'inspector')
      await setAppGrant(operator, id, 'drawings', { appId: 'drawings', role: 'viewer' });
    await changePassword({ ...operator, id }, temporary, password);
    people[key] = { id, email, api: await signIn(email) };
  }
  await closeAuthDb();
  for (const id of candidates) {
    const r = await people.viewer!.api.get(`/compressed-air/api/inspections/${id}/${today}`);
    expect(r.status()).toBe(200);
    if ((await r.json()).session === null) {
      area = id;
      break;
    }
  }
  expect(area, 'Every candidate area already has a session today; reset the test data.').toBeTruthy();
});
test.afterAll(async () => {
  for (const p of Object.values(people)) await p?.api.dispose();
});

test('access: no grant is 403, forged headers are 401, internal paths are closed, viewer cannot write', async () => {
  const outsider = people.outsider!.api;
  expect((await outsider.get('/compressed-air/inspection', { maxRedirects: 0 })).status()).toBe(403);
  expect((await outsider.get('/compressed-air/api/me')).status()).toBe(403);
  const anonymous = await requests.newContext({ baseURL: origin, ignoreHTTPSErrors: true });
  expect(
    (
      await anonymous.get('/compressed-air/api/me', {
        headers: { 'x-user-id': 'forged', 'x-user-role': 'admin' },
      })
    ).status(),
  ).toBe(401);
  expect((await anonymous.get('/compressed-air', { maxRedirects: 0 })).status()).toBe(303);
  for (const closed of ['/compressed-air/internal/x', '/compressed-air/health/ready'])
    expect((await anonymous.get(closed, { maxRedirects: 0 })).status(), closed).toBe(404);
  await anonymous.dispose();
  const draft = await people.viewer!.api.post(`/compressed-air/api/inspections/${area}/${today}/draft`, {
    headers: { origin },
    data: { expectedVersion: null, values: { pressureBar: '8', entries: {} } },
  });
  expect(draft.status()).toBe(403);
});

test('inspector submits a Daily Inspection with a LOW PV and a new breakdown', async ({ page }) => {
  const inspector = people.inspector!;
  await login(page, inspector);
  const nav = page.getByRole('navigation', { name: 'Navigasi utama' });
  const labels = await nav.locator('.sidebar-label').allTextContents();
  expect(labels.indexOf('Compressed Air')).toBe(labels.indexOf('Drawing Control') + 1);

  await page.goto('/compressed-air/inspection');
  const context = await (await inspector.api.get(`/compressed-air/api/inspections/${area}/${today}`)).json();
  await page.getByRole('link', { name: new RegExp(context.area.label.replace(/[()]/g, '\\$&')) }).click();
  await expect(page).toHaveURL(new RegExp(`/compressed-air/inspection/${area}`));

  await page.getByLabel('Tekanan aktual').fill('8.2');
  await expect(page.getByRole('status').filter({ hasText: 'Di bawah minimum' })).toBeVisible();
  const units: { sec: string; kind: string }[] = context.roster.filter(
    (u: { kind: string }) => u.kind === 'compressor',
  );
  for (const [i, unit] of units.entries()) {
    const row = page.getByRole('group', { name: new RegExp(unit.sec) });
    if (i === 0) {
      await choose(row, 'Status', 'Breakdown');
      await row.getByLabel('Alasan / temuan').fill('Motor overheat');
      await row.getByLabel('PIC', { exact: true }).fill('Mekanik E2E');
    } else {
      await choose(row, 'Status', 'Standby');
      await choose(row, 'Condensate', 'Normal');
    }
  }
  await expect(page.getByRole('region', { name: 'Kirim inspeksi' })).toContainText(
    `${units.length + 1}/${units.length + 1}`,
  );
  await page.getByRole('button', { name: 'Tinjau dan kirim' }).click();
  const dialog = page.getByRole('dialog', { name: 'Tinjau inspeksi' });
  await expect(dialog).toContainText('1 breakdown baru');
  await dialog.getByRole('button', { name: 'Kirim inspeksi' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('region', { name: 'Status sesi' })).toContainText(/terkirim/i);
  await expect(page.getByRole('link', { name: /^(Isi .+|Kembali ke daftar)$/ })).toBeVisible();

  await page.goto('/compressed-air/breakdowns');
  const table = page.getByRole('region', { name: 'Daftar breakdown' });
  await expect(table).toContainText(units[0].sec);
  await expect(table).toContainText('Motor overheat');
});

test('Dashboard drills down to area and unit; Watchlist item and export download (PR2)', async ({ page }) => {
  const inspector = people.inspector!;
  await login(page, inspector);
  // CAS sub-links are rendered only inside the CAS app, not on the portal home.
  await page.goto('/compressed-air');
  const nav = page.getByRole('navigation', { name: 'Navigasi utama' });
  await expect(nav.getByRole('link', { name: 'Compressed Air', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  for (const name of ['Daily Inspection', 'Watchlist', 'Riwayat'])
    await expect(nav.getByRole('link', { name, exact: true }).first()).toBeAttached();
  await expect(nav.getByRole('link', { name: 'Dashboard', exact: true })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'Master aset' })).toHaveCount(0);

  const context = await (await inspector.api.get(`/compressed-air/api/inspections/${area}/${today}`)).json();
  const unit: { id: string; sec: string } = context.roster.find(
    (u: { kind: string }) => u.kind === 'compressor',
  );
  await expect(page.getByLabel('Ringkasan plant')).toBeVisible();
  await page.locator(`a[href^="/compressed-air/areas/${area}"]`).click();
  await expect(page).toHaveURL(new RegExp(`/compressed-air/areas/${area}`));
  await page
    .getByRole('region', { name: /^Daftar aset/ })
    .getByRole('link', { name: unit.sec, exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp(`/compressed-air/equipment/${unit.id}`));
  await expect(page.getByRole('heading', { level: 1, name: unit.sec, exact: true })).toBeVisible();

  await page.goto('/compressed-air/watchlist');
  await page.getByRole('button', { name: 'Tambah item' }).click();
  const sheet = page.getByRole('dialog', { name: 'Catat ke Watchlist' });
  await sheet.getByRole('combobox').first().click();
  await page.getByLabel('Cari opsi').fill(unit.sec);
  await pick(page.getByRole('option', { name: new RegExp(`^${unit.sec} `) }));
  await sheet.getByRole('combobox').nth(1).click();
  await pick(page.getByRole('option', { name: 'Lainnya', exact: true }));
  await sheet.getByLabel('Temuan').fill(`Getaran E2E ${suffix}`);
  await sheet.getByLabel('PIC', { exact: true }).fill('Mekanik E2E');
  await sheet.getByRole('button', { name: 'Simpan' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('region', { name: 'Item Watchlist' })).toContainText(`Getaran E2E ${suffix}`);

  await page.goto('/compressed-air/history');
  await page.getByRole('button', { name: 'Ekspor', exact: true }).click();
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page
      .getByRole('dialog', { name: 'Ekspor XLSX' })
      .getByRole('button', { name: 'Bacaan inspeksi' })
      .click(),
  ]);
  expect(file.suggestedFilename()).toMatch(/^cas-inspections-.+\.xlsx$/);
});

test('admin imports legacy CSV: preview, commit, rollback; denied mutations are audited (PR3)', async ({
  page,
}) => {
  const admin = people.admin!;
  const denied = await people.viewer!.api.post('/compressed-air/api/imports', {
    headers: { origin },
    data: { filename: 'x.csv', content: 'eA==' },
  });
  expect(denied.status()).toBe(403);
  await login(page, admin);
  await page.goto('/compressed-air/imports');
  await expect(page.getByRole('heading', { level: 1, name: 'Impor data' })).toBeVisible();
  await page
    .getByLabel('File CSV')
    .setInputFiles(fileURLToPath(new URL('../fixtures/cas-legacy-sample.csv', import.meta.url)));
  await page.getByRole('button', { name: 'Unggah untuk ditinjau' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'cas-legacy-sample.csv' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Data karantina' })).toContainText('D37-CX4');
  await expect(page.getByRole('region', { name: 'Event breakdown dari impor' })).toContainText('D31-CX2');
  await page.getByRole('button', { name: 'Impor data', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Konfirmasi impor data' })
    .getByRole('button', { name: 'Impor data', exact: true })
    .click();
  await expect(page.getByText('Impor data selesai.')).toBeVisible();
  // Rollback agar data impor tidak memengaruhi tes lain pada deployment uji.
  await page.getByRole('button', { name: 'Batalkan hasil impor', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Konfirmasi pembatalan impor' });
  await dialog.getByLabel('Alasan').fill('Uji E2E selesai');
  await dialog.getByRole('button', { name: 'Batalkan hasil impor', exact: true }).click();
  await expect(page.getByText('Hasil impor dibatalkan.')).toBeVisible();
  const audit = await (await admin.api.get('/compressed-air/api/audit')).json();
  expect(audit.items.map((i: { action: string }) => i.action)).toEqual(
    expect.arrayContaining(['mutation.denied', 'import.committed', 'import.rolled_back']),
  );
});

test('admin corrects a partial import using the recorded inspection roster', async ({ page }) => {
  const admin = people.admin!;
  const date = wibDate(Date.now() - 40 * 86_400_000);
  const legacyDate = date.split('-').reverse().join('/');
  const csv = `Date,Kompresor,Status Kompressor,Pressure D32-PV1 (bar)\n${legacyDate},D32-CX1,Standby,8.2\n`;
  const staged = await admin.api.post('/compressed-air/api/imports', {
    headers: { origin },
    data: { filename: 'cas-partial-correction.csv', content: Buffer.from(csv).toString('base64') },
  });
  expect(staged.status()).toBe(201);
  const { batch } = await staged.json();
  const committed = await admin.api.post(`/compressed-air/api/imports/${batch.id}/commit`, {
    headers: { origin },
    data: { expectedVersion: batch.version },
  });
  expect(committed.status()).toBe(200);
  await login(page, admin);
  await page.goto(`/compressed-air/inspection/rmk1-non-process?date=${date}`);
  await page.getByRole('button', { name: 'Koreksi inspeksi', exact: true }).click();
  await expect(page.getByText('D32-CX2', { exact: true })).toHaveCount(0);
  await page.getByLabel('Tekanan aktual').fill('8.3');
  await page.getByRole('button', { name: 'Tinjau koreksi', exact: true }).click();
  const review = page.getByRole('dialog', { name: 'Tinjau koreksi' });
  await review.getByLabel('Alasan koreksi').fill('Koreksi tekanan dari log operator');
  await review.getByRole('button', { name: 'Simpan koreksi', exact: true }).click();
  await expect(page.getByText('Koreksi tersimpan sebagai revisi baru.')).toBeVisible();
});

for (const [width, theme] of [
  [390, 'light'],
  [390, 'dark'],
  [1440, 'light'],
  [1440, 'dark'],
] as const)
  test(`UI ${width}px ${theme}: inspection board and form fit without horizontal scroll`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => /Content Security Policy|Refused to/i.test(m.text()) && errors.push(m.text()));
    await login(page, people.viewer!, theme);
    for (const path of [
      '/compressed-air',
      '/compressed-air/inspection',
      `/compressed-air/inspection/rmk1-process?date=${today}`,
      `/compressed-air/areas/rmk1-process?date=${today}`,
      '/compressed-air/watchlist',
      '/compressed-air/history',
    ]) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, path).toBeLessThanOrEqual(0);
    }
    expect(errors).toEqual([]);
  });
