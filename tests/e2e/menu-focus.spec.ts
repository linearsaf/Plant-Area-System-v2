import { test, expect, request, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { equipmentCodes } from '@plant/contracts';
import { cleanupE2eUsers, createE2eUser, signInAsBootstrapAdmin } from './helpers/fixture-client';

const email = `menu-anchor-${randomUUID()}@example.test`,
  password = randomUUID() + randomUUID();
const actorName = 'Operator Menu Uji';
let userId: string, client: APIRequestContext;

test.beforeAll(async () => {
  const origin = process.env.PUBLIC_ORIGIN!;
  const adminCtx = await signInAsBootstrapAdmin(origin);
  try {
    userId = (
      await createE2eUser(
        adminCtx,
        {
          email,
          password,
          name: actorName,
          grants: [
            { appId: 'bag-filter', role: 'admin', equipment: [...equipmentCodes] },
            { appId: 'consumables', role: 'admin' },
          ],
        },
        origin,
      )
    ).id;
  } finally {
    await adminCtx.dispose();
  }
  client = await request.newContext({ baseURL: origin, ignoreHTTPSErrors: true });
  const result = await client.post('/auth/api/sign-in/email', {
    headers: { origin },
    data: { email, password },
  });
  expect(result.ok()).toBeTruthy();
});

test.afterAll(async () => {
  try {
    if (userId) cleanupE2eUsers([userId]);
  } finally {
    await client?.dispose();
  }
});

test('account menu separates pointer and keyboard focus in light at 1280px', async ({
  page,
  browserName,
}) => {
  await page.context().addCookies((await client.storageState()).cookies);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('plant-ui-theme', 'light'));
  await page.goto('/');
  const trigger = page.getByRole('button', { name: 'Menu akun', exact: true }),
    menu = page.getByRole('dialog', { name: actorName, exact: true }),
    first = menu.getByRole('link', { name: 'Profil saya', exact: true }),
    second = menu.getByRole('link', { name: 'Ganti password', exact: true });
  await expect(trigger).toBeEnabled();
  await trigger.click();
  await expect(menu).toBeVisible();
  await expect(first).toHaveCSS('outline-style', 'none');
  expect(await menu.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await menu.screenshot({ path: `.test-runtime/menu-${browserName}-light-1280-pointer.png` });

  await page.keyboard.press('Home');
  await expect(first).toBeFocused();
  await expect(first).toHaveCSS('outline-style', 'solid');
  await expect(first).toHaveCSS('outline-offset', '-2px');
  await page.keyboard.press('ArrowDown');
  await expect(second).toBeFocused();
  await expect(second).toHaveCSS('outline-style', 'solid');
  await menu.screenshot({ path: `.test-runtime/menu-${browserName}-light-1280-keyboard.png` });
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();

  // A pointer reopen after keyboard dismissal must clear the previous keyboard mode.
  await trigger.click();
  await expect(first).toHaveCSS('outline-style', 'none');
  await page.mouse.click(1, 1);
  await expect(menu).toBeHidden();
  await trigger.dispatchEvent('click', { detail: 0 });
  await expect(menu).toHaveAttribute('data-focus-input', 'keyboard');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  // A titled menu opens on its close button; Home then reaches the first item with a ring.
  await trigger.press('Enter');
  await expect(menu).toHaveAttribute('data-focus-input', 'keyboard');
  expect(await menu.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Home');
  await expect(first).toBeFocused();
  await expect(first).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
});

async function measureMenu(
  page: Page,
  trigger: Locator,
  menu: Locator,
  placement: 'bottom' | 'bottom-end' | 'right',
) {
  if (placement === 'right') await trigger.hover();
  else await trigger.click();
  await expect(menu).toBeVisible();
  const triggerBox = (await trigger.boundingBox())!;
  const menuBox = (await menu.boundingBox())!;
  const { clientWidth, clientHeight, originX, originY } = await menu.evaluate((el) => {
    const rawOrigin = getComputedStyle(el).getPropertyValue('--anchor-origin').trim() || '0px 0px';
    const [ox, oy] = rawOrigin.split(/\s+/).map((v) => Number.parseFloat(v) || 0);
    return {
      clientWidth: document.documentElement.clientWidth,
      clientHeight: document.documentElement.clientHeight,
      originX: ox,
      originY: oy,
    };
  });

  // Menu completely within clientWidth - 8 and clientHeight - 8
  expect(menuBox.x).toBeGreaterThanOrEqual(8 - 1);
  expect(menuBox.y).toBeGreaterThanOrEqual(8 - 1);
  expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(clientWidth - 8 + 1);
  expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(clientHeight - 8 + 1);

  if (placement === 'right') {
    expect(menuBox.x).toBeGreaterThanOrEqual(triggerBox.x + triggerBox.width + 8 - 1);
    const absOriginY = menuBox.y + originY;
    expect(absOriginY).toBeGreaterThanOrEqual(triggerBox.y - 1);
    expect(absOriginY).toBeLessThanOrEqual(triggerBox.y + triggerBox.height + 1);
  } else {
    // Vertical distance to trigger = 8 px
    expect(Math.abs(menuBox.y - (triggerBox.y + triggerBox.height) - 8)).toBeLessThanOrEqual(1);
    // Transform origin inside trigger box
    const absOriginX = menuBox.x + originX;
    expect(absOriginX).toBeGreaterThanOrEqual(triggerBox.x - 1);
    expect(absOriginX).toBeLessThanOrEqual(triggerBox.x + triggerBox.width + 1);

    if (placement === 'bottom-end') {
      const unclampedLeft = triggerBox.x + triggerBox.width - menuBox.width;
      const clamped = unclampedLeft < 8 || unclampedLeft + menuBox.width > clientWidth - 8;
      if (!clamped) {
        expect(Math.abs(menuBox.x + menuBox.width - (triggerBox.x + triggerBox.width))).toBeLessThanOrEqual(
          1,
        );
      }
    } else {
      const unclampedLeft = triggerBox.x;
      const clamped = unclampedLeft < 8 || unclampedLeft + menuBox.width > clientWidth - 8;
      if (!clamped) {
        expect(Math.abs(menuBox.x - triggerBox.x)).toBeLessThanOrEqual(1);
      }
    }
  }

  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  return menuBox;
}

test('header menus, select, and sidebar flyout anchor accurately at 1024px (overlay scrollbar)', async ({
  page,
}) => {
  await page.context().addCookies((await client.storageState()).cookies);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto('/bag-filter');

  // 1. Notification panel (bottom-end)
  const activityBox = await measureMenu(
    page,
    page.getByRole('button', { name: 'Notifikasi', exact: true }),
    page.getByRole('dialog', { name: 'Notifikasi', exact: true }),
    'bottom-end',
  );

  // 2. Account menu (bottom-end)
  const accountBox = await measureMenu(
    page,
    page.getByRole('button', { name: 'Menu akun', exact: true }),
    page.getByRole('dialog', { name: actorName, exact: true }),
    'bottom-end',
  );

  // Activity and Account menus do not open at the same x coordinate
  expect(activityBox.x).not.toBe(accountBox.x);

  // 3. Select dropdown (bottom)
  await measureMenu(
    page,
    page.getByRole('combobox', { name: 'Tahun grafik', exact: true }),
    page.getByRole('dialog', { name: 'Tahun grafik', exact: true }),
    'bottom',
  );

  // 4. Sidebar flyout (right)
  const flyoutTrigger = page.locator('.sidebar a.app-flyout-trigger[data-app="bag-filter"]');
  if (!(await flyoutTrigger.isVisible())) {
    await page.getByRole('button', { name: 'Ciutkan sidebar', exact: true }).click();
  }
  await expect(flyoutTrigger).toBeVisible();
  await measureMenu(
    page,
    flyoutTrigger,
    page.getByRole('dialog', { name: 'Bag Filter', exact: true }),
    'right',
  );
});
