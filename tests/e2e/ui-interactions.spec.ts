import { test, expect, request, type Page, type Locator, type APIRequestContext } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import {
  createUser,
  setGrant,
  setAppGrant,
  changePassword,
  getAuthDb,
  closeAuthDb,
  authSchema,
} from '@plant/auth-core';
import { equipmentCodes, type Identity } from '@plant/contracts';

const email = `interactions-${randomUUID()}@example.test`,
  password = randomUUID() + randomUUID();
const actor: Identity = {
  id: randomUUID(),
  email,
  name: 'Interaction audit',
  position: '',
  portalAdmin: true,
  mustChangePassword: false,
  grants: [],
};
let userId: string, client: APIRequestContext;
test.beforeAll(async () => {
  const temporary = randomUUID();
  userId = (await createUser(actor, { email, password: temporary, name: actor.name })).id;
  await setGrant(actor, userId, { appId: 'bag-filter', role: 'admin', equipment: [...equipmentCodes] });
  await setAppGrant(actor, userId, 'consumables', { appId: 'consumables', role: 'admin' });
  await setAppGrant(actor, userId, 'drawings', { appId: 'drawings', role: 'approver' });
  await changePassword({ ...actor, id: userId }, temporary, password);
  client = await request.newContext({ baseURL: process.env.PUBLIC_ORIGIN, ignoreHTTPSErrors: true });
  const result = await client.post('/auth/api/sign-in/email', {
    headers: { origin: process.env.PUBLIC_ORIGIN! },
    data: { email, password },
  });
  expect(result.ok()).toBeTruthy();
});
test.afterAll(async () => {
  try {
    if (userId)
      await getAuthDb().transaction(async (tx) => {
        await tx.delete(authSchema.session).where(eq(authSchema.session.userId, userId));
        await tx.delete(authSchema.grants).where(eq(authSchema.grants.userId, userId));
        await tx.delete(authSchema.account).where(eq(authSchema.account.userId, userId));
        await tx.delete(authSchema.user).where(eq(authSchema.user.id, userId));
        await tx.delete(authSchema.audit).where(eq(authSchema.audit.actorId, userId));
        await tx.delete(authSchema.audit).where(eq(authSchema.audit.actorId, actor.id));
      });
  } finally {
    await client?.dispose();
    await closeAuthDb();
  }
});
async function start(page: Page, theme = 'light') {
  await page.context().addCookies((await client.storageState()).cookies);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript((value) => localStorage.setItem('plant-ui-theme', value), theme);
}

test('notification center keeps active work, app history and read status independent', async ({ page }) => {
  await start(page, 'dark');
  await page.setViewportSize({ width: 375, height: 812 });
  const createdAt = '2026-12-10T11:36:00.000Z';
  const earlierDay = '2026-12-03T08:59:00.000Z';
  const notices = [1, 2].map((index) => ({
    id: randomUUID(),
    kind: 'approval.assigned',
    title: `Review Drawing ${index}`,
    body: 'Technical Check',
    href: '/drawings/tasks',
    read: false,
    createdAt,
  }));
  const writes: unknown[] = [];
  const sources: string[] = [];
  let failNextActionable = false;
  let queueOnly = false;
  await page.route('**/drawings/api/notifications/actionable*', (route) => {
    const summary = new URL(route.request().url()).searchParams.get('summary');
    if (failNextActionable && !summary) {
      failNextActionable = false;
      return route.fulfill({ status: 503 });
    }
    return route.fulfill({
      json: {
        taskCount: queueOnly ? 1 : 2,
        unread: queueOnly ? 0 : notices.filter((n) => !n.read).length,
        ...(summary ? {} : { items: queueOnly ? [] : notices }),
      },
    });
  });
  await page.route('**/drawings/api/notifications/read', (route) => {
    const body = route.request().postDataJSON();
    writes.push(body);
    if (writes.length === 1) return route.fulfill({ status: 503 });
    notices[0].read = true;
    return route.fulfill({ json: { updated: 1 } });
  });
  let consumablesAttempts = 0;
  await page.route('**/*/api/activity*', (route) => {
    const url = new URL(route.request().url());
    const source = url.pathname.split('/')[1];
    sources.push(source);
    if (source === 'consumables' && consumablesAttempts++ === 0) return route.fulfill({ status: 503 });
    const cursor = url.searchParams.get('cursor');
    const items =
      source === 'bag-filter'
        ? [
            {
              id: cursor ? 'previous' : 'latest',
              wo: cursor ? 'WO-LAMA' : 'WO-BARU',
              equipmentCode: 'L61-BF1',
              positionCount: 1,
              actorName: cursor ? 'bagus ef' : 'Bagus Dwi',
              createdAt: cursor ? earlierDay : createdAt,
            },
          ]
        : [];
    return route.fulfill({
      json: { items, nextCursor: source === 'bag-filter' && !cursor ? 'older' : null },
    });
  });

  await page.goto('/bag-filter');
  const bell = page.getByRole('button', { name: 'Notifikasi', exact: true });
  const badge = bell.locator('.notification-badge');
  await expect(badge).toHaveText('2');
  await bell.click();
  const panel = page.getByRole('dialog', { name: 'Notifikasi', exact: true });
  const filters = panel.getByRole('group', { name: 'Filter aplikasi' });
  const chip = (name: string) => filters.getByRole('button', { name, exact: true });
  const actions = panel.getByRole('tab', { name: 'Perlu tindakan' });
  const history = panel.getByRole('tab', { name: 'Aktivitas', exact: true });
  await expect(actions).toHaveAttribute('aria-selected', 'true');
  await expect(actions.locator('.notification-tab-count')).toHaveText('2');
  await expect(chip('Semua')).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByText('Review Drawing 1')).toBeVisible();
  await chip('Consumable').click();
  await expect(chip('Consumable')).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByText('Tidak ada tindak lanjut di aplikasi ini.')).toBeVisible();
  expect(sources).toEqual([]);
  expect(writes).toEqual([]);

  await actions.press('ArrowRight');
  await expect(history).toBeFocused();
  await expect(actions.locator('.notification-tab-count')).toHaveText('2');
  await expect(chip('Bag Filter')).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.locator('.notification-date-heading')).toHaveText(['10 Des 2026']);
  await expect(panel.getByText(/WO-BARU/)).toBeVisible();
  expect(new Set(sources)).toEqual(new Set(['bag-filter']));
  await chip('Semua').click();
  await expect(panel.getByRole('alert')).toContainText('Consumable Room R22 belum dapat dimuat');
  await expect(panel.getByText(/WO-BARU/)).toBeVisible();
  await panel.getByRole('button', { name: 'Coba lagi' }).click();
  await expect(panel.getByRole('alert')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Muat aktivitas sebelumnya' }).click();
  await expect(panel.locator('.notification-date-heading')).toHaveText(['10 Des 2026', '3 Des 2026']);
  await expect(panel.getByText(/WO-LAMA/)).toBeVisible();
  await expect(panel.getByText(/Bagus Ef/)).toBeVisible();
  await expect(badge).toHaveText('2');
  expect(writes).toEqual([]);

  await actions.click();
  await expect(chip('Consumable')).toHaveAttribute('aria-pressed', 'true');
  await chip('Semua').click();
  const first = panel.getByRole('listitem').filter({ hasText: 'Review Drawing 1' });
  await first.getByRole('button', { name: 'Tandai dibaca' }).click();
  await expect(first.getByRole('alert')).toBeVisible();
  await expect(badge).toHaveText('2');
  await first.getByRole('button', { name: 'Tandai dibaca' }).click();
  await expect(badge).toHaveText('1');
  await expect(actions.locator('.notification-tab-count')).toHaveText('1');
  await expect(first.getByRole('link', { name: 'Tinjau revisi' })).toBeFocused();
  await expect(first).not.toContainText('Belum dibaca');
  expect(writes).toEqual([{ ids: [notices[0].id] }, { ids: [notices[0].id] }]);
  await page.keyboard.press('Escape');
  await expect(bell).toBeFocused();
  failNextActionable = true;
  await page.setViewportSize({ width: 320, height: 640 });
  await bell.click();
  await expect(actions).toHaveAttribute('aria-selected', 'true');
  await expect(chip('Semua')).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByRole('alert')).toContainText('Menampilkan hasil dari');
  await expect(panel.getByText('Review Drawing 1')).toBeVisible();
  await panel.getByRole('button', { name: 'Coba lagi' }).click();
  await expect(panel.getByRole('alert')).toHaveCount(0);
  expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);

  let taskTitle = 'Drawing dalam antrean';
  await page.route('**/drawings/api/tasks/overview', (route) =>
    route.fulfill({
      json: {
        items: [
          {
            kind: 'approval_l1',
            key: 'task-checker',
            drawingId: '00000000-0000-4000-8000-000000000001',
            revisionId: '00000000-0000-4000-9000-000000000001',
            requestId: null,
            number: 'FIXTURE-01',
            title: taskTitle,
            revisionNo: '0',
            status: 'waiting_approval_1',
            statusLabel: 'Menunggu Technical Check',
            tone: 'waiting',
            owner: 'Drafter',
            updatedAt: createdAt,
            href: '/drawings/library',
          },
        ],
        completed: { month: 0, week: 0 },
        waiting: [],
        waitingTotal: 0,
        directoryUnavailable: false,
        requestsTruncated: false,
      },
    }),
  );
  queueOnly = true;
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await bell.click();
  const taskLink = panel.getByRole('link', { name: /Tugas saya/ });
  await expect(taskLink).toContainText('1 tugas menunggu tindakan');
  await expect(actions.locator('.notification-tab-count')).toHaveText('1');
  await expect(badge).toHaveCount(0);
  await taskLink.click();
  await expect(page).toHaveURL(/\/drawings\/tasks$/);
  await expect(page.getByText(taskTitle, { exact: true })).toBeVisible();

  taskTitle = 'Drawing baru dalam antrean';
  await bell.click();
  await expect(taskLink).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(page.getByText(taskTitle, { exact: true })).toBeVisible();
});

test('account-menu logout revokes access from Portal, Bag Filter and Consumables without sidebar session UI', async ({
  page,
}) => {
  for (const [index, path] of ['/', '/bag-filter', '/consumables'].entries()) {
    expect(
      (
        await page.request.post('/auth/api/sign-in/email', {
          headers: { origin: process.env.PUBLIC_ORIGIN! },
          data: { email, password },
        })
      ).ok(),
    ).toBeTruthy();
    await page.setViewportSize({ width: index === 1 ? 390 : 1440, height: 900 });
    await page.goto(path);
    await expect(
      page.locator('.session-card, .session-compact, .session-rail, .session-summary'),
    ).toHaveCount(0);
    await expect(page.locator('.sidebar .logout')).toHaveCount(0);
    await page.getByRole('button', { name: 'Menu akun', exact: true }).click();
    const menu = page.getByRole('dialog', { name: actor.name, exact: true });
    await expect(menu.getByRole('link', { name: 'Profil saya' })).toBeVisible();
    await menu.getByRole('button', { name: 'Keluar', exact: true }).click();
    await page.waitForURL('**/auth/login');
    expect((await page.request.get('/bag-filter/api/equipment')).status()).toBe(401);
    expect((await page.request.get('/consumables/api/inventory')).status()).toBe(401);
  }
});
async function outside(page: Page, menu: Locator) {
  const r = (await menu.boundingBox())!,
    viewport = page.viewportSize()!;
  // Choose an actual backdrop point, not a sibling inside the menu content.
  if (r.y > 1) await page.mouse.click(viewport.width / 2, r.y / 2);
  else if (r.x > 1) await page.mouse.click(r.x / 2, viewport.height / 2);
  else await page.mouse.click(viewport.width / 2, r.y + r.height + 2);
}

test('dropdown dismissal preserves values and focus at 1440px', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await start(page);
  const failures: string[] = [];
  page.on('pageerror', (error) => failures.push(error.message));
  for (const [route, name, searchable] of [
    ['/consumables', 'Tahun transaksi stok', false],
    ['/consumables/history', 'Jenis', false],
    ['/consumables/picklist', 'Cost Center', true],
    ['/bag-filter', 'Tahun grafik', false],
  ] as const) {
    await page.goto(route);
    const trigger = page.getByRole('combobox', { name, exact: true }),
      menu = page.getByRole('dialog', {
        name: name === 'Jenis' || name === 'Cost Center' ? 'Pilih opsi' : name,
        exact: true,
      });
    await expect(trigger).toBeVisible();
    const value = await trigger.textContent();
    await trigger.click();
    await expect(menu).toBeVisible();
    const search = menu.getByRole('textbox', { name: 'Cari opsi' });
    if (!searchable) await expect(search).toHaveCount(0);
    else await search.fill('404');
    await expect(menu).toBeVisible();
    await outside(page, menu);
    await expect(menu).not.toBeVisible();
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveText(value!);
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await trigger.click();
    await expect(menu).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).not.toBeVisible();
    await expect(trigger).toBeFocused();
    await trigger.click();
    await expect(menu).toBeVisible();
    const option = menu.getByRole('option').first(),
      selected = await option.textContent();
    await option.click();
    await expect(menu).not.toBeVisible();
    await expect(trigger).toHaveText(selected!);
    await trigger.click();
    await expect(menu).toBeVisible();
    const target = !searchable ? menu.getByRole('option').first() : search,
      box = (await target.boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(8, 40);
    await page.mouse.up();
    await expect(menu).toBeVisible(); // Selecting/dragging outward is not a backdrop press.
    await page.keyboard.press('Escape');
  }
  expect(failures).toEqual([]);
});

test('nested manufacturer menu dismisses without closing or losing the replacement draft', async ({
  page,
}) => {
  await start(page, 'dark');
  await page.goto('/bag-filter/equipment/L61-BF1');
  await page.locator('.bag-cell').first().click();
  await page.getByRole('button', { name: 'Catat penggantian', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Pencatatan penggantian', exact: true });
  const reason = sheet.getByPlaceholder('Contoh: bag bocor atau pemasangan awal');
  await reason.fill('Unsaved interaction-test draft');
  const brand = sheet.getByRole('combobox', { name: 'Brand/Pabrikan', exact: true });
  await brand.click();
  const menu = page.getByRole('dialog', { name: 'Brand/Pabrikan', exact: true });
  await outside(page, menu);
  await expect(menu).not.toBeVisible();
  await expect(sheet).toBeVisible();
  await expect(brand).toBeFocused();
  await expect(reason).toHaveValue('Unsaved interaction-test draft');
  await brand.click();
  await page.getByRole('option', { name: 'Filtras', exact: true }).click();
  await expect(menu).toBeHidden();
  await expect(brand).toHaveText('Filtras');
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).not.toBeVisible();
  await page.getByRole('button', { name: 'Catat penggantian', exact: true }).click();
  await expect(reason).toHaveValue('Unsaved interaction-test draft');
  await expect(brand).toHaveText('Filtras');
});
