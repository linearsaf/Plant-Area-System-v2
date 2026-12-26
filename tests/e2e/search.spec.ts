import { expect, request as requests, test, type APIRequestContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import {
  cleanupE2eConsumablesByActors,
  cleanupE2eConsumablesByMmids,
  cleanupE2eUsers,
  createE2eUser,
  resetE2eSearchSettingsSql,
  signInAsBootstrapAdmin,
} from './helpers/fixture-client';

const origin = process.env.PUBLIC_ORIGIN!;
const suffix = randomUUID().slice(0, 6).toUpperCase();
const adminEmail = `search-admin-${suffix}@example.test`;
const viewerEmail = `search-viewer-${suffix}@example.test`;
const password = 'Search-e2e-password-2026';

let adminUserId = '';
let viewerUserId = '';
const mmid = `E2E-SRCH-${suffix}`;

async function login(page: Page, email: string) {
  await page.goto('/auth/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: /^Masuk/ }).click();
  await page.waitForURL((u) => u.pathname === '/');
  await page.waitForLoadState('networkidle');
}

test.beforeAll(async () => {
  const adminCtx = await signInAsBootstrapAdmin(origin);
  try {
    const adminUser = await createE2eUser(
      adminCtx,
      {
        name: `Search Admin ${suffix}`,
        email: adminEmail,
        password,
        portalAdmin: true,
        grants: [{ appId: 'consumables', role: 'admin' }],
      },
      origin,
    );
    adminUserId = adminUser.id;

    const viewerUser = await createE2eUser(
      adminCtx,
      {
        name: `Search Viewer ${suffix}`,
        email: viewerEmail,
        password,
        portalAdmin: false,
        grants: [
          { appId: 'consumables', role: 'viewer' },
          { appId: 'drawings', role: 'viewer' },
        ],
      },
      origin,
    );
    viewerUserId = viewerUser.id;
  } finally {
    await adminCtx.dispose();
  }

  const userApi = await requests.newContext({ baseURL: origin, ignoreHTTPSErrors: true });
  try {
    const signRes = await userApi.post('/auth/api/sign-in/email', {
      headers: { origin },
      data: { email: adminEmail, password },
    });
    expect(signRes.ok(), await signRes.text()).toBeTruthy();
    const matRes = await userApi.post('/consumables/api/materials', {
      headers: { origin, 'Idempotency-Key': randomUUID() },
      data: {
        mmid,
        description: `Solenoid Brass Valve ${suffix}`,
        commonName: 'Katup Brass',
        aliases: 'brass solenoid',
        unit: 'EA',
        category: 'Mechanical',
        mrpType: 'PD',
        critical: false,
        packSize: '1.000000',
        active: true,
      },
    });
    expect(matRes.ok(), await matRes.text()).toBeTruthy();
  } finally {
    await userApi.dispose();
  }
});

test.afterAll(async () => {
  const userIds = [adminUserId, viewerUserId].filter(Boolean);
  resetE2eSearchSettingsSql();
  cleanupE2eConsumablesByMmids([mmid]);
  cleanupE2eConsumablesByActors(userIds);
  cleanupE2eUsers(userIds);
});

test('Admin Search Settings tab, reindex, sandbox, RBAC 403, global Ctrl+K, and mobile layout', async ({
  page,
  request,
}) => {
  test.setTimeout(120000);
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  // 1. PortalAdmin manages /admin?tab=search
  await login(page, adminEmail);
  await page.goto('/admin?tab=search');

  const tabBtn = page.getByRole('button', { name: 'Pencarian', exact: true });
  await expect(tabBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(
    page
      .getByRole('region', { name: 'Status indeks Meilisearch' })
      .getByText('Consumables · Master Material'),
  ).toBeVisible();

  // Trigger reindex via dialog
  await page.getByRole('button', { name: 'Reindex semua indeks' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Mulai reindex' }).click();
  await expect(page.getByText(/Reindex selesai:/)).toBeVisible();

  // Edit typo tolerance / max hits or add synonym group & save
  await page.getByPlaceholder('Contoh: bearing, laher, laker').fill(`kopling${suffix}, clutch${suffix}`);
  await page.getByRole('button', { name: /Tambah sinonim/i }).click();
  await expect(page.getByText(new RegExp(`kopling${suffix}`, 'i')).first()).toBeVisible();
  await page.getByRole('button', { name: 'Simpan pengaturan' }).click();
  await expect(page.getByText(/Pengaturan pencarian disimpan/i)).toBeVisible();

  await page.reload();
  await expect(page.getByText(new RegExp(`kopling${suffix}`, 'i')).first()).toBeVisible();

  // Run Search Sandbox
  const sandboxSection = page.getByLabel('Uji pencarian langsung');
  await sandboxSection.getByRole('textbox').fill(suffix);
  await sandboxSection.getByRole('button', { name: 'Uji pencarian' }).click();
  await expect(sandboxSection.getByText(new RegExp(`E2E-SRCH-${suffix}`)).first()).toBeVisible();

  // Reset defaults
  await page.getByRole('button', { name: 'Pulihkan bawaan' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Pulihkan bawaan' }).click();
  await expect(page.getByText(/dipulihkan ke bawaan/i)).toBeVisible();

  // 2. Global quick search Ctrl+K with Search Tips & Scope Chip
  await page.goto('/');
  await page.getByRole('button', { name: 'Pencarian cepat' }).first().click();
  const cmdDialog = page.getByRole('dialog', { name: 'Pencarian cepat' });
  await expect(cmdDialog.getByText('Tips pencarian')).toBeVisible();
  await expect(cmdDialog.locator('.command-tip', { hasText: 'material:' })).toBeVisible();
  await expect(cmdDialog.locator('.command-tip', { hasText: 'halaman:' })).toBeVisible();
  await expect(cmdDialog.locator('.command-tips')).not.toContainText(/drawing:|request:|equipment:/i);

  const cmdInput = cmdDialog.getByRole('textbox', { name: 'Cari di aplikasi Anda' });
  // Typing alias + trailing space activates Scope Chip
  await cmdInput.fill('mat: ');
  await expect(cmdDialog.locator('.command-scope-chip')).toContainText('Material');
  await expect(cmdInput).toHaveValue('');
  await expect(cmdDialog.getByRole('button', { name: 'Hapus kata kunci' })).toBeHidden();
  await expect(cmdDialog.getByText('Mencari khusus di Material')).toBeVisible();

  await cmdInput.fill(`E2E-SRCH-${suffix}`);
  await expect(cmdDialog.getByText('Master material (belum di R22)')).toBeVisible();
  const masterHit = cmdDialog.getByRole('link', { name: new RegExp(`E2E-SRCH-${suffix}`) }).first();
  await expect(masterHit).toBeVisible();
  await expect(masterHit).toHaveAttribute(
    'href',
    new RegExp('/consumables/manage\\?tab=materials&material='),
  );

  // Scoped no-results offers "Cari di semua modul" preserving query
  const missingMat = `NO-MAT-${suffix}`;
  await cmdInput.fill(missingMat);
  await expect(cmdDialog.getByText(`Tidak ada hasil di Material untuk “${missingMat}”`)).toBeVisible();
  await cmdDialog.getByRole('button', { name: 'Cari di semua modul' }).click();
  await expect(cmdDialog.locator('.command-scope-chip')).toHaveCount(0);
  await expect(cmdInput).toHaveValue(missingMat);

  // Clear text, re-activate via click, remove via Backspace
  await cmdDialog.getByRole('button', { name: 'Hapus kata kunci' }).click();
  await expect(cmdDialog.getByText('Tips pencarian')).toBeVisible();
  await cmdDialog.locator('.command-tip', { hasText: 'material:' }).click();
  await expect(cmdDialog.locator('.command-scope-chip')).toContainText('Material');
  await page.keyboard.press('Backspace');
  await expect(cmdDialog.locator('.command-scope-chip')).toHaveCount(0);
  await expect(cmdDialog.getByText('Tips pencarian')).toBeVisible();
  await page.keyboard.press('Escape');

  // 3. Mobile responsiveness check (390x844, 40px button minimum per repo standard)
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/admin?tab=search');
  await expect(page.getByRole('button', { name: 'Simpan pengaturan' })).toBeVisible();
  const metrics = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    saveHeight:
      Array.from(document.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('Simpan pengaturan'))
        ?.getBoundingClientRect().height ?? 0,
  }));
  expect(metrics.overflow).toBeLessThanOrEqual(2);
  expect(metrics.saveHeight).toBeGreaterThanOrEqual(40);

  // 4. Non-PortalAdmin gets 403 on search admin APIs
  const viewerCtx: APIRequestContext = await requests.newContext({
    baseURL: origin,
    ignoreHTTPSErrors: true,
  });
  const signInRes = await viewerCtx.post('/auth/api/sign-in/email', {
    headers: { origin },
    data: { email: viewerEmail, password },
  });
  expect(signInRes.ok()).toBeTruthy();

  expect((await viewerCtx.get('/api/admin/search/status')).status()).toBe(403);
  expect(
    (
      await viewerCtx.put('/api/admin/search/settings', {
        headers: { origin },
        data: { expectedVersion: 0, config: {} },
      })
    ).status(),
  ).toBe(403);
  const globalRes = await viewerCtx.get(`/api/search?q=${encodeURIComponent(`E2E-SRCH-${suffix}`)}`);
  expect(globalRes.status()).toBe(200);
  const scopedViewerRes = await viewerCtx.get(
    `/api/search?q=${encodeURIComponent(`E2E-SRCH-${suffix}`)}&scope=material`,
  );
  expect(scopedViewerRes.status()).toBe(200);
  const scopedViewerBody = await scopedViewerRes.json();
  expect(scopedViewerBody.materials).toEqual([]);
  expect(scopedViewerBody.masterMaterials).toEqual([]);
  await viewerCtx.dispose();

  expect(pageErrors).toEqual([]);
});

test('quick search keeps the full Drawing links when the API only counts returned hits', async ({ page }) => {
  await login(page, viewerEmail);
  await page.route('**/api/search?**', async (route) => {
    const scope = new URL(route.request().url()).searchParams.get('scope');
    await route.fulfill({
      json: {
        engine: 'meilisearch',
        drawings: scope === 'drawing' ? [{ id: 'fixture-drawing', number: 'DWG-001' }] : [],
        requests: scope === 'request' ? [{ id: 'fixture-request', number: 'DRQ-001', hac: '561-BF1' }] : [],
        materials: scope ? [] : [{ id: 'fixture-stock', mmid: 'TEST-R22', description: 'Inspection stock' }],
        drawingsUnavailable: !scope,
        totals: { drawings: scope === 'drawing' ? 1 : 0, requests: scope === 'request' ? 1 : 0 },
      },
    });
  });

  const openSearch = page.getByRole('button', { name: 'Pencarian cepat' }).first();
  const dialog = page.getByRole('dialog', { name: 'Pencarian cepat' });
  const input = dialog.getByRole('textbox', { name: 'Cari di aplikasi Anda' });
  for (const [prefix, label, href] of [
    ['drawing:', 'Lihat semua hasil di Drawing Library', '/drawings/library?q=inspection'],
    ['request:', 'Lihat semua hasil di Drawing Request', '/drawings/requests?q=inspection'],
  ]) {
    await openSearch.click();
    await input.fill(prefix + ' ');
    await input.fill('inspection');
    await expect(dialog.getByRole('link', { name: label })).toHaveAttribute('href', href);
    await page.keyboard.press('Escape');
  }

  await openSearch.click();
  await input.fill('inspection stock');
  await expect(dialog.getByRole('link', { name: /TEST-R22/ })).toBeVisible();
  await expect(dialog.getByText('Sebagian hasil tidak dapat dimuat. Coba lagi.')).toBeVisible();
});
