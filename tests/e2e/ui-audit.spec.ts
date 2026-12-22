import { test, expect, request, type APIRequestContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import {
  createUser,
  setGrant,
  setAppGrant,
  changePassword,
  closeAuthDb,
  getAuthDb,
  authSchema,
} from '@plant/auth-core';
import { closeConsumablesDb, getConsumablesDb } from '@plant/consumables-core';
import * as s from '@plant/consumables-core/schema';
import { type Identity, type InventoryItem } from '@plant/contracts';
import { emptyCart, cartKey } from '../../packages/ui/src/r22-cart';
test.use({ video: { mode: 'on', size: { width: 375, height: 812 } } });
const email = `audit-${randomUUID()}@example.test`,
  password = randomUUID() + randomUUID();
const actor: Identity = {
  id: randomUUID(),
  email,
  name: 'Audit browser',
  position: '',
  portalAdmin: true,
  mustChangePassword: false,
  grants: [],
};
let client: APIRequestContext, userId: string;
const materials: string[] = [];
let inventory: InventoryItem[];
async function save(path: string, data: unknown) {
  const r = await client.post(path, {
    data,
    headers: { origin: process.env.PUBLIC_ORIGIN!, 'Idempotency-Key': randomUUID() },
  });
  expect(r.ok(), await r.text()).toBeTruthy();
  return r.json();
}
test.beforeAll(async () => {
  const temporary = randomUUID();
  userId = (await createUser(actor, { email, password: temporary, name: actor.name })).id;
  await setGrant(actor, userId, { appId: 'bag-filter', role: 'viewer', equipment: ['L61-BF1'] });
  await setAppGrant(actor, userId, 'consumables', { appId: 'consumables', role: 'admin' });
  await changePassword({ ...actor, id: userId }, temporary, password);
  client = await request.newContext({ baseURL: process.env.PUBLIC_ORIGIN, ignoreHTTPSErrors: true });
  await save('/auth/api/sign-in/email', { email, password });
  for (let i = 0; i < 2; i++) {
    const m = await save('/consumables/api/materials', {
      mmid: `UI-AUDIT-${userId}-${i}`,
      description: `Material uji ${i}`,
      commonName: `Material ${i}`,
      unit: 'PCS',
      sapUnit: 'PCS',
      category: 'Uji UI',
      decimalAllowed: false,
    });
    materials.push(m.id);
    await save('/consumables/api/inventory', { materialId: m.id, rack: `A-${i}` });
    await save('/consumables/api/opening-balances', {
      materialId: m.id,
      quantity: '100',
      reason: 'Data sintetis audit UI',
      expectedVersion: 1,
    });
  }
  inventory = (
    await (
      await client.get('/consumables/api/inventory?q=' + encodeURIComponent(`UI-AUDIT-${userId}`))
    ).json()
  ).items;
});
test.afterAll(async () => {
  try {
    if (materials.length)
      await getConsumablesDb().transaction(async (tx) => {
        await tx.delete(s.idempotency).where(eq(s.idempotency.actorId, userId));
        await tx.delete(s.audit).where(eq(s.audit.actorId, userId));
        await tx.delete(s.movements).where(inArray(s.movements.materialId, materials));
        await tx.delete(s.inventory).where(inArray(s.inventory.materialId, materials));
        await tx.delete(s.materials).where(inArray(s.materials.id, materials));
        await tx.delete(s.audit).where(eq(s.audit.actorId, userId));
        await tx.delete(s.idempotency).where(eq(s.idempotency.actorId, userId));
      });
    if (userId)
      await getAuthDb().transaction(async (tx) => {
        await tx.delete(authSchema.session).where(eq(authSchema.session.userId, userId));
        await tx.delete(authSchema.grants).where(eq(authSchema.grants.userId, userId));
        await tx.delete(authSchema.account).where(eq(authSchema.account.userId, userId));
        await tx.delete(authSchema.user).where(eq(authSchema.user.id, userId));
        await tx.delete(authSchema.audit).where(inArray(authSchema.audit.actorId, [userId, actor.id]));
      });
  } finally {
    await client?.dispose();
    await Promise.all([closeAuthDb(), closeConsumablesDb()]);
  }
});
async function start(page: Page, motion: 'reduce' | 'no-preference' = 'reduce') {
  await page.context().addCookies((await client.storageState()).cookies);
  await page.emulateMedia({ reducedMotion: motion });
  await page.addInitScript(() => localStorage.setItem('plant-ui-theme', 'light'));
}
test('portal uses operational summaries and fetches only the selected trend', async ({ page }) => {
  await start(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  const trendRequests: string[] = [];
  const summaryRequests: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/api/portal-summary')) summaryRequests.push(path);
    if (path.endsWith('/api/portal-trend')) trendRequests.push(path);
  });
  await page.goto('/');
  await expect(page.locator('.application-summary')).toHaveCount(2);
  await expect(page.getByRole('region', { name: 'Perlu tindakan sekarang' })).toBeVisible();
  await expect(page.locator('.portal-triage-toggle')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#portal-triage-details')).toHaveAttribute('aria-hidden', 'true');
  await expect(page.locator('.portal-alert-row:visible')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Kesehatan modul' })).toBeVisible();
  await expect(page.locator('.portal-hub .hero-chart-card')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Buka Bag Filter', exact: true })).toBeVisible();
  await expect(page.getByText('Hanya lihat', { exact: true })).toBeVisible();
  await expect(page.locator('.portal-quick-actions')).toContainText('Cari Material');
  await expect(page.locator('.portal-quick-actions')).toContainText('Consume Order');
  await expect(page.getByRole('heading', { name: 'Quick Access' })).toBeVisible();
  await page
    .locator('.portal-quick-actions')
    .getByRole('button', { name: /Cari Material/ })
    .click();
  const cmdDialog = page.getByRole('dialog', { name: 'Pencarian cepat' });
  await expect(cmdDialog.locator('.command-scope-chip')).toContainText('Material');
  await page.keyboard.press('Escape');
  await expect(cmdDialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'Muat ulang semua modul' })).toHaveCount(0);
  await expect(page.locator('.portal-date-slot')).toContainText(/\d{4}/);
  await expect(page.locator('.portal-trends .line-chart')).toBeVisible();
  expect(trendRequests).toEqual(['/bag-filter/api/portal-trend']);
  expect(summaryRequests.sort()).toEqual([
    '/bag-filter/api/portal-summary',
    '/consumables/api/portal-summary',
  ]);
  const trend = page.getByRole('region', { name: 'Tren operasional' });
  await trend.getByRole('button', { name: 'Consumable Room', exact: true }).click();
  await expect(trend.getByText('Total Picklist', { exact: true })).toBeVisible();
  expect(trendRequests).toEqual(['/bag-filter/api/portal-trend', '/consumables/api/portal-trend']);
  await trend.getByRole('button', { name: 'Bag Filter', exact: true }).click();
  await expect(trend.getByRole('group', { name: 'Unit Bag Filter' })).toBeVisible();
  expect(trendRequests).toHaveLength(2);
  const range = trend.getByRole('combobox', { name: 'Rentang waktu' });
  await expect(range).toHaveText('12 bulan');
  await range.click();
  await Promise.all([
    page.waitForRequest((request) => {
      const url = new URL(request.url());
      return url.pathname.endsWith('/api/portal-trend') && url.searchParams.get('range') === '6';
    }),
    page.getByRole('option', { name: '6 bulan', exact: true }).click(),
  ]);
  await expect(range).toHaveText('6 bulan');
  const cards = await page
    .locator('.application-summary')
    .evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top));
  expect(Math.abs(cards[0] - cards[1])).toBeLessThan(1);
});

test('portal adapts to grants, urgency, read-only, API failures and mobile order', async ({ page }) => {
  const { appCatalog } = await import('@plant/contracts');
  const catalog = appCatalog.filter((app) => app.status === 'active');
  const severity = ['danger', 'warning', 'personal'] as const;
  let fixtureGrants: { appId: string; role: 'viewer' | 'admin' }[] = [];
  let shouldFail = false;
  let allClear = false;
  const summaryRequests: string[] = [];
  const trendRequests: string[] = [];
  await start(page);
  await page.addInitScript(() => {
    const value = document.cookie.split('; ').find((cookie) => cookie.startsWith('portal-test-grants='));
    if (value)
      window.__PORTAL_TEST_FIXTURE__ = { grants: JSON.parse(decodeURIComponent(value.split('=')[1])) };
  });
  await page.route('**/api/portal-summary?*', (route) => {
    const app = catalog.find((a) => a.portalSummary === new URL(route.request().url()).pathname)!;
    summaryRequests.push(app.id);
    if (app.id === 'compressed-air' && shouldFail)
      return route.fulfill({ status: 503, json: { error: 'API sedang pemeliharaan' } });
    const count = allClear ? 0 : 2;
    const alerts = allClear
      ? []
      : severity.slice(0, 2).map((s, index) => ({
          key: `${app.id}-${s}`,
          severity: s,
          group: { key: s, label: s, unit: 'item' },
          label: `${app.name} ${s}`,
          value: count + index,
          href: app.path,
          context: 'Cakupan uji',
          actionLabel: 'Lihat detail',
        }));
    return route.fulfill({
      json: {
        appId: app.id,
        updatedAt: new Date().toISOString(),
        headline: { label: app.name, value: 8, total: 10, unit: 'item', caption: 'Data uji' },
        health: {
          label: app.name,
          value: allClear ? 10 : 8,
          total: 10,
          format: 'percent',
          caption: 'Data uji',
          ...(app.id === 'drawings'
            ? {}
            : {
                segments: [
                  { label: 'Aman', value: allClear ? 10 : 8, tone: 'accent' },
                  { label: 'Kritis', value: count, tone: 'danger' },
                ],
              }),
          metrics: [{ label: 'Risiko', value: count, tone: 'danger' }],
        },
        metrics: [],
        attention: alerts,
        activity: { unitSingular: 'item', weeks: [] },
        recent: [
          {
            id: app.id,
            title: app.id === 'drawings' ? 'Housing Bearing' : app.name,
            meta: 'DWG-123 · Rev A',
            at: new Date().toISOString(),
            href: app.path,
            ...(app.id === 'bag-filter' ? { anomaly: 'Tanpa WO', value: 4, unit: 'bag' } : {}),
          },
        ],
        ...(fixtureGrants.some((g) => g.appId === app.id && g.role === 'admin')
          ? { action: { label: `Aksi ${app.name}`, href: app.path, icon: app.icon } }
          : {}),
      },
    });
  });
  await page.route('**/api/portal-trend*', (route) => {
    trendRequests.push(new URL(route.request().url()).pathname);
    return route.fulfill({
      json: {
        dates: ['2026-11-02', '2026-11-09'],
        unit: 'item',
        series: [
          { key: 'released', label: 'Released Drawing', values: [1, 2] },
          { key: 'legacy', label: 'Legacy Drawing', values: [100, 200] },
        ],
      },
    });
  });
  const scenarios: { count: number; readonly: boolean; onlyBagAndCas?: boolean }[] = [
    { count: 4, readonly: false },
    { count: 3, readonly: false },
    { count: 2, readonly: false },
    { count: 3, readonly: true },
    { count: 2, readonly: true, onlyBagAndCas: true },
  ];
  for (const { count, readonly, onlyBagAndCas } of scenarios) {
    allClear = readonly;
    fixtureGrants = (
      onlyBagAndCas
        ? catalog.filter((app) => app.id === 'bag-filter' || app.id === 'compressed-air')
        : count === 3
          ? catalog.filter((app) => app.id !== 'drawings')
          : catalog.slice(0, count)
    ).map((app) => ({ appId: app.id, role: readonly ? 'viewer' : 'admin' }));
    const expectsPriorityFallback = Boolean(onlyBagAndCas && readonly);
    await page.context().addCookies([
      {
        name: 'portal-test-grants',
        value: encodeURIComponent(JSON.stringify(fixtureGrants)),
        url: process.env.PUBLIC_ORIGIN!,
      },
    ]);
    summaryRequests.length = 0;
    trendRequests.length = 0;
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/');
    await expect(page.locator('a.portal-app-card')).toHaveCount(count);
    await expect(page.locator('.portal-trends .line-chart')).toBeVisible();
    expect(summaryRequests.sort()).toEqual(fixtureGrants.map((g) => g.appId).sort());
    expect(trendRequests).toHaveLength(1);
    await expect(
      page.getByRole('region', { name: expectsPriorityFallback ? 'Prioritas tertinggi' : 'Quick Access' }),
    ).toBeVisible();
    await expect(page.locator('.portal-quick-actions')).toHaveCount(expectsPriorityFallback ? 0 : 1);
    await expect(page.locator('.portal-feed-filters button')).toHaveCount(count + 1);
    await expect(page.locator('.portal-trend-tabs button')).toHaveCount(count);
    if (count === 4) {
      await expect(page.locator('[data-app-id="drawings"] .progress-track')).toHaveCount(0);
      await expect(page.getByText('Tanpa WO', { exact: true })).toBeVisible();
      const triage = page.getByRole('region', { name: 'Perlu tindakan sekarang' });
      await expect(triage.locator('#portal-triage-details')).toHaveAttribute('aria-hidden', 'true');
      await expect(triage.locator('.portal-alert-row:visible')).toHaveCount(0);
      await triage.getByRole('button', { name: 'Lihat detail (8)' }).click();
      await expect(triage.locator('.portal-alert-row')).toHaveCount(6);
      await triage.getByRole('button', { name: /Lihat semua/ }).click();
      await expect(triage.locator('.portal-alert-row')).toHaveCount(8);
      await triage.getByRole('button', { name: 'Kritis 4' }).click();
      await expect(triage.locator('.portal-alert-row[data-severity="danger"]')).toHaveCount(4);
      await triage.getByRole('button', { name: 'Semua 8' }).click();
      shouldFail = true;
      await page.reload();
      const failed = page.locator('[data-app-id="compressed-air"]');
      await expect(failed.getByRole('alert')).toContainText('API sedang pemeliharaan');
      await expect(page.locator('a.portal-app-card')).toHaveCount(3);
      await expect(page.locator('.portal-trends .line-chart')).toBeVisible();
      await triage.getByRole('button', { name: 'Lihat detail (6)' }).click();
      await expect(triage.getByRole('status')).toContainText('Ringkasan sebagian');
      shouldFail = false;
      await failed.getByRole('button', { name: 'Muat ulang' }).click();
      await expect(page.locator('a.portal-app-card')).toHaveCount(4);
      const trend = page.getByRole('region', { name: 'Tren operasional' });
      await trend.getByRole('button', { name: 'Drawing Control' }).click();
      const legacyToggle = trend.getByLabel('Tampilkan Legacy Drawing');
      await expect(legacyToggle).toBeVisible();
      await expect(legacyToggle).not.toBeChecked();
      await expect(trend.locator('.portal-legacy-toggle')).toHaveCSS('flex-direction', 'row');
      await expect(trend.locator('.portal-column-chart')).toBeVisible();
      await expect(trend.getByText(/Legacy Drawing disembunyikan/)).toBeVisible();
      await legacyToggle.check();
      await expect(trend.getByText(/Legacy Drawing termasuk dalam total/)).toBeVisible();
      expect(trendRequests).toHaveLength(3);
      await triage.getByRole('button', { name: 'Tutup', exact: true }).click();
    }
    if (readonly) await expect(page.getByText('0 tindakan tertunda')).toBeVisible();
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      for (const width of [1920, 1280, 375]) {
        await page.setViewportSize({ width, height: 900 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
        if (width >= 1280) {
          const railWidth = await page
            .locator('.portal-rail')
            .evaluate((rail) => rail.getBoundingClientRect().width);
          expect(railWidth).toBe(width >= 1536 ? 360 : 300);
        }
        if (width === 375) {
          const positions = await page.evaluate(() =>
            [
              '.portal-quick-actions, .portal-priority',
              '.portal-triage',
              '.portal-trends',
              '.portal-health',
              '.portal-activity',
            ].map((selector) => document.querySelector(selector)!.getBoundingClientRect().top),
          );
          expect(positions).toEqual([...positions].sort((a, b) => a - b));
          await expect(page.locator('#portal-triage-details')).toHaveAttribute('aria-hidden', 'true');
          await expect(page.locator('.portal-triage .portal-alert-row:visible')).toHaveCount(0);
          if (!readonly) {
            await page.locator('.portal-triage-toggle').click();
            await expect(page.locator('.portal-triage .portal-alert-row')).toHaveCount(3);
            await page.locator('.portal-triage-toggle').click();
          }
        }
      }
    }
  }
});

test('filters and pagination fetch while browser timers are paused, retaining the current rows', async ({
  page,
}) => {
  await start(page);
  let hold = false,
    seen = '',
    release = () => {};
  let gate = Promise.resolve();
  await page.route('**/consumables/api/inventory?*', async (route) => {
    const url = new URL(route.request().url());
    if (hold) {
      seen = url.search;
      await gate;
    }
    await route.fulfill({
      json: { items: inventory, nextCursor: url.searchParams.has('cursor') ? null : 'next-page' },
    });
  });
  await page.goto('/consumables/stock');
  await expect(page.locator('.stock-table-row')).toHaveCount(2);
  await page.clock.install();
  await page.clock.pauseAt(new Date());
  hold = true;
  gate = new Promise((resolve) => {
    release = resolve;
  });
  await page
    .getByRole('group', { name: 'Filter kondisi stok' })
    .getByRole('button', { name: 'Tersedia', exact: true })
    .click({ force: true });
  await expect.poll(() => seen).toContain('availability=available');
  await expect(page.locator('.stock-table-row')).toHaveCount(2);
  await expect(page.locator('.stock-table')).toHaveAttribute('aria-busy', 'true');
  release();
  await page.clock.resume();
  await expect(page.locator('.stock-table')).toHaveAttribute('aria-busy', 'false');
  const nextPage = page.getByRole('button', { name: 'Berikutnya', exact: true });
  await expect(nextPage).toBeEnabled();
  seen = '';
  gate = new Promise((resolve) => {
    release = resolve;
  });
  await page.clock.pauseAt(new Date());
  await nextPage.click({ force: true });
  await expect.poll(() => seen).toContain('cursor=next-page');
  await expect(page.locator('.stock-table-row')).toHaveCount(2);
  release();
  await page.clock.resume();
});
test('material detail uses a sheet, keeps its selected row and moves with arrow keys', async ({ page }) => {
  await start(page);
  await page.route('**/consumables/api/inventory?*', (r) =>
    r.fulfill({ json: { items: inventory, nextCursor: null } }),
  );
  await page.goto('/consumables/stock');
  await page.locator('.stock-table-row').first().click();
  const sheet = page.locator('.overlay-sheet[open]');
  await expect(sheet).toContainText(inventory[0].mmid);
  await expect(page.locator('.stock-table-row.selected')).toContainText(inventory[0].mmid);
  await page.keyboard.press('ArrowDown');
  await expect(sheet).toContainText(inventory[1].mmid);
  await expect(page.locator('.stock-table-row.selected')).toContainText(inventory[1].mmid);
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
});
test('switching catalog and stock tabs never renders material data as inventory rows', async ({ page }) => {
  await start(page);
  const keyWarnings: string[] = [];
  page.on('console', (message) => {
    if (/unique.*key|same key/i.test(message.text())) keyWarnings.push(message.text());
  });
  const catalog = inventory.map(
    ({ inventoryId, rack, quantity, initialized, inventoryActive, inventoryVersion, ...material }) =>
      material,
  );
  let hold = false,
    release = () => {};
  let gate = Promise.resolve();
  await page.route('**/consumables/api/materials?*', (route) =>
    route.fulfill({ json: { items: catalog, nextCursor: null } }),
  );
  await page.route('**/consumables/api/inventory?*', async (route) => {
    if (hold) await gate;
    await route.fulfill({ json: { items: inventory, nextCursor: null } });
  });
  try {
    await page.goto('/consumables/stock');
    await expect(page.locator('.stock-table-row')).toHaveCount(2);
    await expect(page.getByRole('button', { name: 'Katalog master', exact: true })).toHaveCount(0);
    await expect(page.locator('.stock-table-row').first()).toContainText(inventory[0].mmid);
    await page.goto('/consumables/manage');
    await expect(page.locator('.stock-table-row')).toHaveCount(2);
    for (let i = 0; i < 2; i++) {
      await page.getByRole('button', { name: 'Master material', exact: true }).click();
      await expect(page.locator('.stock-table')).toHaveAttribute('aria-busy', 'false');
      await expect(page.locator('.stock-table-row')).toHaveCount(2);
      await expect(page.locator('.stock-table-head')).toContainText('SAP/MMID');
      hold = true;
      gate = new Promise((resolve) => {
        release = resolve;
      });
      await page.getByRole('button', { name: 'Stok & saldo awal', exact: true }).click();
      await expect(page.locator('.stock-table')).toHaveAttribute('aria-busy', 'true');
      await expect(page.locator('.stock-table-row')).toHaveCount(0);
      await expect(page.locator('.table-skeleton')).toBeVisible();
      release();
      hold = false;
      await expect(page.locator('.stock-table')).toHaveAttribute('aria-busy', 'false');
      await expect(page.locator('.stock-table-row')).toHaveCount(2);
      await expect(page.locator('.stock-table-row').first()).toContainText(inventory[0].mmid);
    }
    expect(keyWarnings).toEqual([]);
  } finally {
    release();
  }
});
test('pill toggle thumb contrasts with its track in both themes and checked states', async ({ page }) => {
  await start(page);
  await page.goto('/consumables/consume');
  const toggle = page.getByRole('switch', { name: 'Catat untuk pengguna lain', exact: true });
  await expect(toggle).toBeEnabled();
  await expect(toggle).toBeChecked();
  for (const theme of ['light', 'dark']) {
    const themeToggle = page.getByRole('button', { name: 'Tema gelap', exact: true });
    if ((await themeToggle.getAttribute('aria-pressed')) !== String(theme === 'dark'))
      await themeToggle.click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const checked of [false, true]) {
      await toggle.setChecked(checked);
      await toggle.blur();
      await toggle
        .locator('..')
        .screenshot({ path: `.test-runtime/toggle-${theme}-${checked ? 'on' : 'off'}.png` });
      const colors = await toggle.evaluate((el) => {
        const luminance = (color: string) =>
          (color.match(/[\d.]+/g) || [])
            .slice(0, 3)
            .map(Number)
            .map((v) => v / 255)
            .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
            .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        const track = getComputedStyle(el).backgroundColor,
          thumb = getComputedStyle(el, '::after').backgroundColor,
          a = luminance(track),
          b = luminance(thumb);
        return { track, thumb, contrast: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) };
      });
      expect(
        colors.contrast,
        `${theme}, checked=${checked}: ${JSON.stringify(colors)}`,
      ).toBeGreaterThanOrEqual(3);
    }
  }
});
test('cart undo restores only the removed row and the mobile save action stays visible', async ({ page }) => {
  await start(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.addInitScript(({ key, draft }) => sessionStorage.setItem(key, JSON.stringify(draft)), {
    key: cartKey(userId, 'consume'),
    draft: {
      ...emptyCart(),
      hec: '452-BU1',
      lines: inventory.map((material) => ({ material, quantity: '2' })),
    },
  });
  await page.goto('/consumables/consume');
  await expect(page.locator('.r22-cart-row')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Simpan order', exact: true })).toBeInViewport();
  await page.getByRole('button', { name: `Hapus ${inventory[0].mmid}`, exact: true }).click();
  await expect(page.locator('.r22-cart-row')).toHaveCount(1);
  await page.getByLabel('HAC/SAC / Lokasi fungsional').fill('451-BU2');
  await page.getByRole('button', { name: 'Urungkan', exact: true }).click();
  await expect(page.locator('.r22-cart-row')).toHaveCount(2);
  await expect(page.getByLabel('HAC/SAC / Lokasi fungsional')).toHaveValue('451-BU2');
  await expect(page.locator('.r22-cart-row').first().locator('input')).toHaveValue('2');
});
test('menu exit preserves focus, anchored origin and a visible intermediate presentation', async ({
  page,
}) => {
  await start(page, 'no-preference');
  await page.goto('/');
  const trigger = page.getByRole('button', { name: 'Notifikasi', exact: true });
  await trigger.click();
  const menu = page.getByRole('dialog', { name: 'Notifikasi', exact: true });
  await expect(menu).toBeVisible();
  await expect(menu).toHaveCSS('opacity', '1');
  expect(await menu.evaluate((el) => el.style.getPropertyValue('--anchor-origin'))).toMatch(
    /^\d+(\.\d+)?px 0px$/,
  );
  await page.keyboard.press('Escape');
  await expect(menu).toHaveAttribute('data-closing', '');
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await trigger.click();
  await expect(menu).toBeVisible();
});

test.describe('gesture regression', () => {
  test.use({
    viewport: { width: 375, height: 812 },
    hasTouch: true,
  });
  test('drawer rubber bands, reverses a drag and dismisses on a short outward flick', async ({ page }) => {
    await start(page, 'no-preference');
    await page.goto('/');
    const cdp = await page.context().newCDPSession(page);
    // Event times come from a virtual 60 Hz clock instead of CDP round trips. The drawer's release
    // velocity only looks at the last 100 ms, so on a slow runner real delivery gaps turned the
    // flick below into a slow drag and the drawer stayed open.
    let clock = 0;
    const touch = async (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number) => {
      clock = type === 'touchStart' ? Date.now() / 1000 : clock + 0.016;
      await cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: x === undefined ? [] : [{ x, y: 180, id: 1 }],
        timestamp: clock,
      });
    };
    const trigger = page.getByRole('button', { name: 'Buka navigasi', exact: true });
    await trigger.click();
    const drawer = page.getByRole('dialog', { name: 'Navigasi', exact: true });
    await expect(drawer).toBeVisible();
    await expect
      .poll(() => drawer.evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).m41))
      .toBe(0);
    // Invalid direction keeps resistance rather than hitting a hard boundary.
    await touch('touchStart', 100);
    await touch('touchMove', 170);
    await expect
      .poll(() => drawer.evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).m41))
      .toBeGreaterThan(0);
    const resisted = await drawer.evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).m41);
    expect(resisted).toBeLessThan(70);
    await touch('touchEnd');
    await expect
      .poll(() =>
        drawer.evaluate((el) => Math.abs(new DOMMatrixReadOnly(getComputedStyle(el).transform).m41)),
      )
      .toBeLessThan(1);
    // A long drag followed by a reverse release returns to its open position.
    await touch('touchStart', 240);
    for (const x of [190, 140, 90, 70, 100, 140, 170, 200]) {
      await touch('touchMove', x);
      await page.waitForTimeout(16);
    }
    await touch('touchEnd');
    await expect(drawer).toBeVisible();
    await expect
      .poll(() =>
        drawer.evaluate((el) => Math.abs(new DOMMatrixReadOnly(getComputedStyle(el).transform).m41)),
      )
      .toBeLessThan(1);
    await page.evaluate(() => {
      const samples: unknown[] = [];
      (window as any).__gestureSamples = samples;
      for (const name of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'])
        document.addEventListener(
          name,
          (e) => {
            const p = e as PointerEvent;
            samples.push({ name, x: p.clientX, time: p.timeStamp });
          },
          true,
        );
    });
    // Less than half the panel width, with sufficient outward velocity.
    await touch('touchStart', 240);
    await touch('touchMove', 225);
    await touch('touchMove', 200);
    await touch('touchEnd');
    await page.waitForTimeout(400);
    await test.info().attach('gesture-pointer-samples', {
      body: JSON.stringify(await page.evaluate(() => (window as any).__gestureSamples)),
      contentType: 'application/json',
    });
    await expect(drawer).toBeHidden();
    await expect(trigger).toBeFocused();
    await cdp.detach();
  });
});

test('large browser text and accessibility media retain usable Portal, tables and long carts', async ({
  page,
}) => {
  await start(page);
  await page.addInitScript(
    ({ userId, material, blank }) => {
      const lines = Array.from({ length: 20 }, (_, i) => ({
        material: {
          ...material,
          id: `font-${i}`,
          mmid: `FONT-${i}`,
          description: `Material uji ukuran teks ${i}`,
        },
        quantity: '1',
        mode: 'base',
      }));
      for (const type of ['consume', 'picklist'])
        sessionStorage.setItem(
          `r22-cart:${userId}:${type}`,
          JSON.stringify({ ...blank, hec: '452-BU1', lines }),
        );
    },
    { userId, material: inventory[0], blank: emptyCart() },
  );
  const cdp = await page.context().newCDPSession(page);
  for (const theme of ['light', 'dark']) {
    await page.addInitScript((value) => localStorage.setItem('plant-ui-theme', value), theme);
    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      for (const path of [
        '/',
        '/consumables',
        '/consumables/stock',
        '/consumables/consume',
        '/consumables/picklist',
      ]) {
        await page.goto(path);
        await expect(page.locator('.shell:not(.shell-skeleton) h1').first()).toBeVisible();
        if (path === '/') await expect(page.locator('.application-summary')).toHaveCount(2);
        await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          `${path} at ${width}px, ${theme}`,
        ).toBeTruthy();
        if (path.endsWith('/consume') && width === 375)
          await expect(page.getByRole('button', { name: 'Simpan order', exact: true })).toBeInViewport();
      }
    }
  }
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [
      { name: 'prefers-reduced-motion', value: 'reduce' },
      { name: 'prefers-reduced-transparency', value: 'reduce' },
      { name: 'prefers-contrast', value: 'more' },
    ],
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Notifikasi', exact: true }).click();
  const menu = page.getByRole('dialog', { name: 'Notifikasi', exact: true });
  await expect(menu).toHaveCSS('backdrop-filter', 'none');
  expect(await menu.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toContain('rgba');
  const borderContrast = await menu.evaluate((el) => {
    const color = (value: string) => (value.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
    const luminance = (c: number[]) =>
      c
        .map((v) => v / 255)
        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
        .reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0);
    const style = getComputedStyle(el),
      a = luminance(color(style.borderTopColor)),
      b = luminance(color(style.backgroundColor));
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
  expect(borderContrast).toBeGreaterThanOrEqual(3);
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await page.goto('/consumables/consume');
  await page.getByRole('combobox', { name: /Cari material/ }).fill(`UI-AUDIT-${userId}`);
  const results = page.locator('.r22-search-options');
  await expect(results).toBeVisible();
  await expect(results).toHaveCSS('backdrop-filter', 'none');
  expect(await results.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toContain('rgba');

  expect(
    await page.evaluate(() =>
      [
        'prefers-reduced-motion: reduce',
        'prefers-reduced-transparency: reduce',
        'prefers-contrast: more',
      ].every((query) => matchMedia(`(${query})`).matches),
    ),
  ).toBeTruthy();
  await cdp.detach();
});

test('RSC page requests keep their grants without forwarding framework headers into auth subrequests', async ({
  page,
}) => {
  await start(page);
  for (const path of ['/', '/bag-filter', '/consumables/stock']) {
    const response = await page.request.get(path, { headers: { RSC: '1' } });
    expect(response.status(), path).toBe(200);
    expect(response.headers()['content-type'], path).toContain('text/x-component');
  }
});

test('self-hosted Inter font, basePath preload, code-text features, and sidebar S1 typography stay consistent across apps', async ({
  page,
}) => {
  await start(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  const origin = process.env.PUBLIC_ORIGIN!;
  for (const [route, prefix] of [
    ['/auth/login', '/auth/_next/'],
    ['/', '/_next/'],
    ['/bag-filter', '/bag-filter/_next/'],
    ['/consumables', '/consumables/_next/'],
  ] as const) {
    const external: string[] = [];
    const onRequest = (req: import('@playwright/test').Request) => {
      if (!req.url().startsWith(origin) && !req.url().startsWith('data:')) external.push(req.url());
    };
    page.on('request', onRequest);
    await page.goto(route);
    await page.evaluate(() => document.fonts.ready);
    page.off('request', onRequest);
    expect(external, `No external requests on ${route}`).toEqual([]);
    const fontCheck = await page.evaluate((expectedPrefix) => {
      const preloads = Array.from(document.querySelectorAll('link[rel="preload"][as="font"]')).map((l) =>
        l.getAttribute('href'),
      );
      const interLoaded = Array.from(document.fonts).some(
        (f) => f.status === 'loaded' && f.family.toLowerCase().includes('inter'),
      );
      return {
        hasPrefixPreload: preloads.some((h) => h?.startsWith(expectedPrefix)),
        interLoaded,
        fontFamily: getComputedStyle(document.documentElement).fontFamily.toLowerCase(),
      };
    }, prefix);
    expect(fontCheck.hasPrefixPreload, `Preload on ${route}`).toBe(true);
    expect(fontCheck.interLoaded, `Inter loaded on ${route}`).toBe(true);
    expect(fontCheck.fontFamily).toContain('inter');
  }
  await page.goto('/bag-filter');
  const s1 = await page.evaluate(() => {
    const topLabels = Array.from(
      document.querySelectorAll(
        '.sidebar nav > a .sidebar-label, .sidebar nav .application-link .sidebar-label',
      ),
    ).map((el) => ({
      text: el.textContent?.trim(),
      fontSize: getComputedStyle(el).fontSize,
      fontWeight: getComputedStyle(el).fontWeight,
    }));
    const treeRows = Array.from(document.querySelectorAll('.sidebar .nav-tree .nav-tree-row')).map((el) => ({
      text: el.textContent?.trim(),
      current: el.getAttribute('aria-current'),
      fontSize: getComputedStyle(el).fontSize,
      fontWeight: getComputedStyle(el).fontWeight,
    }));
    return { topLabels, treeRows };
  });
  for (const label of s1.topLabels) {
    expect(label.fontSize, `S1 top-level font-size (${label.text})`).toBe('14px');
    expect(label.fontWeight, `S1 top-level font-weight (${label.text})`).toBe('500');
  }
  for (const row of s1.treeRows) {
    expect(row.fontSize, `S1 tree-row font-size (${row.text})`).toBe('14px');
    expect(row.fontWeight, `S1 tree-row font-weight (${row.text})`).toBe(
      row.current === 'page' ? '500' : '400',
    );
  }
});
