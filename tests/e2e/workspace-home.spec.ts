import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import {
  authSchema,
  changePassword,
  closeAuthDb,
  createUser,
  getAuthDb,
  setAppGrant,
  updateUserAccess,
} from '@plant/auth-core';
import type { Grant, Identity } from '@plant/contracts';

const origin = process.env.PUBLIC_ORIGIN!;
const suffix = randomUUID().slice(0, 8);
const temporary = `Home-temporary-${suffix}`;
const password = `Home-password-${suffix}`;
const actor: Identity = {
  id: randomUUID(),
  name: 'Workspace home E2E',
  email: `workspace-home-${suffix}@example.test`,
  position: '',
  portalAdmin: true,
  mustChangePassword: false,
  grants: [],
};

const singleModules: { grant: Grant; label: string; deepLink: string; placeholder: RegExp }[] = [
  {
    grant: { appId: 'bag-filter', role: 'viewer', equipment: ['L61-BF1'] },
    label: 'Bag Filter',
    deepLink: '/bag-filter/equipment/l61-bf1',
    placeholder: /kode equipment/,
  },
  {
    grant: { appId: 'consumables', role: 'viewer' },
    label: 'Consumable Room',
    deepLink: '/consumables/history',
    placeholder: /MMID material/,
  },
  {
    grant: { appId: 'drawings', role: 'drafter' },
    label: 'Drawing Control',
    deepLink: '/drawings/tasks',
    placeholder: /nomor drawing/,
  },
  {
    grant: { appId: 'compressed-air', role: 'viewer', areas: ['rmk1-non-process'] },
    label: 'Compressed Air Supply',
    deepLink: '/compressed-air/areas/rmk1-non-process',
    placeholder: /kode SEC/,
  },
];
const users = new Map<string, { id: string; email: string }>();

test.beforeAll(async () => {
  const cases = [
    ...singleModules.map(({ grant }) => ({ key: grant.appId, grants: [grant], portalAdmin: false })),
    { key: 'multi', grants: [singleModules[0].grant, singleModules[2].grant], portalAdmin: false },
    { key: 'system-admin', grants: [singleModules[1].grant], portalAdmin: true },
    { key: 'zero', grants: [], portalAdmin: false },
    { key: 'temporary-drawing', grants: [singleModules[2].grant], portalAdmin: false },
  ];
  for (const scenario of cases) {
    const email = `home-${scenario.key}-${suffix}@example.test`;
    const user = await createUser(actor, { name: `Home ${scenario.key}`, email, password: temporary });
    users.set(scenario.key, { id: user.id, email });
    for (const grant of scenario.grants) await setAppGrant(actor, user.id, grant.appId, grant);
    if (scenario.portalAdmin) await updateUserAccess(actor, user.id, { active: true, portalAdmin: true });
    if (scenario.key !== 'temporary-drawing') {
      await changePassword({ ...actor, id: user.id }, temporary, password);
    }
  }
  await closeAuthDb();
});

test.afterAll(async () => {
  const ids = [...users.values()].map(({ id }) => id);
  try {
    if (ids.length) {
      await getAuthDb().transaction(async (tx) => {
        await tx.delete(authSchema.session).where(inArray(authSchema.session.userId, ids));
        await tx.delete(authSchema.account).where(inArray(authSchema.account.userId, ids));
        await tx.delete(authSchema.grants).where(inArray(authSchema.grants.userId, ids));
        await tx.delete(authSchema.audit).where(inArray(authSchema.audit.actorId, [...ids, actor.id]));
        await tx.delete(authSchema.user).where(inArray(authSchema.user.id, ids));
      });
    }
  } finally {
    await closeAuthDb();
  }
});

async function signIn(page: Page, key: string, credential = password) {
  const { email } = users.get(key)!;
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(credential);
  await page.getByRole('button', { name: /^Masuk/ }).click();
}

async function searchPortalHome(page: Page, visible: boolean) {
  const dialog = page.getByRole('dialog', { name: 'Pencarian cepat' });
  const input = dialog.getByRole('textbox', { name: 'Cari di aplikasi Anda' });
  await input.fill('Beranda');
  const result = dialog.getByRole('link', { name: 'Beranda', exact: true });
  if (visible) await expect(result).toHaveAttribute('href', '/');
  else await expect(result).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
}

for (const { grant, label, deepLink, placeholder } of singleModules) {
  const home = `/${grant.appId}`;
  test(`${label}: redirect and adaptive navigation for a single module`, async ({ page }) => {
    await page.goto('/auth/login');
    await signIn(page, grant.appId);
    await expect(page).toHaveURL(`${origin}${home}`);

    const root = await page.request.get('/', { maxRedirects: 0 });
    expect(root.status()).toBe(307);
    expect(new URL(root.headers().location, origin).pathname).toBe(home);
    expect(root.headers()['cache-control']).toContain('no-store');
    expect(await root.text()).not.toContain('Ringkasan operasional');

    await page.goto('/profile');
    await expect(page).toHaveURL(`${origin}/profile`);
    await page.goto('/');
    await expect(page).toHaveURL(`${origin}${home}`);
    await page.goBack();
    await expect(page).toHaveURL(`${origin}/profile`);
    await page.goForward();
    await expect(page).toHaveURL(`${origin}${home}`);

    await page.goto(deepLink);
    await expect(page).toHaveURL(`${origin}${deepLink}`);
    const sidebar = page.getByRole('complementary', { name: 'Sidebar' });
    const nav = sidebar.getByRole('navigation', { name: 'Navigasi utama' });
    const logo = sidebar.getByRole('link', { name: `TQ-CMMS · Kembali ke ${label}` });
    await expect(nav.locator('a[href="/"]')).toHaveCount(0);
    await expect(logo).toHaveAttribute('href', home);
    await expect(page.locator('.breadcrumbs a[href="/"]')).toHaveCount(0);
    if (grant.appId === 'bag-filter') {
      await expect(
        page.getByRole('navigation', { name: 'Lokasi halaman' }).getByRole('link', { name: label }),
      ).toBeVisible();
    }

    await page.keyboard.press('Control+k');
    const dialog = page.getByRole('dialog', { name: 'Pencarian cepat' });
    await expect(dialog.getByRole('textbox')).toHaveAttribute('placeholder', placeholder);
    await expect(dialog.getByText('Mulai mengetik untuk mencari')).toBeVisible();
    await searchPortalHome(page, false);

    await page.getByRole('button', { name: 'Ciutkan sidebar', exact: true }).click();
    await expect(page.locator('.shell:visible')).toHaveAttribute('data-sidebar', 'collapsed');
    await expect(nav.locator('a[href="/"]')).toHaveCount(0);
    await expect(logo).toHaveAttribute('href', home);
    await logo.click();
    await expect(page).toHaveURL(`${origin}${home}`);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(deepLink);
    await expect(page).toHaveURL(`${origin}${deepLink}`);
    const mobileLogo = page.getByRole('banner').getByRole('link', {
      name: `TQ-CMMS · Kembali ke ${label}`,
      exact: true,
    });
    await expect(mobileLogo).toHaveAttribute('href', home);
    await page.getByRole('button', { name: 'Buka navigasi' }).click();
    const drawer = page.getByRole('dialog', { name: 'Navigasi', exact: true });
    await expect(
      drawer.getByRole('navigation', { name: 'Navigasi utama' }).locator('a[href="/"]'),
    ).toHaveCount(0);
    const drawerLogo = drawer.getByRole('link', { name: `TQ-CMMS · Kembali ke ${label}` });
    await expect(drawerLogo).toHaveAttribute('href', home);
    await drawerLogo.click();
    await expect(page).toHaveURL(`${origin}${home}`);

    await page.goto(deepLink);
    await mobileLogo.click();
    await expect(page).toHaveURL(`${origin}${home}`);
  });
}

test('unauthenticated deep link opens the requested drawing page after login', async ({ page }) => {
  await page.goto('/drawings/tasks');
  await expect(page.getByLabel('Email')).toBeVisible();
  await signIn(page, 'drawings');
  await expect(page).toHaveURL(`${origin}/drawings/tasks`);
  await expect(page.getByRole('heading', { name: 'Tugas saya', exact: true })).toBeVisible();
});

test('mandatory password change preserves the requested drawing page and query', async ({ page }) => {
  const deepLink = '/drawings/tasks?search=gear%20box&status=pending';
  await page.goto(deepLink);
  await expect(page.getByLabel('Email')).toBeVisible();
  await signIn(page, 'temporary-drawing', temporary);
  await expect(page.getByRole('heading', { name: 'Buat password Anda' })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('returnTo')).toBe(deepLink);
  await page.getByLabel('Password sementara', { exact: true }).fill(temporary);
  await page.getByLabel('Password baru', { exact: true }).fill(password);
  await page.getByLabel('Ulangi password baru', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Ganti password', exact: true }).click();
  await expect(page.getByText('Password diperbarui. Silakan masuk kembali.')).toBeVisible();
  expect(new URL(page.url()).searchParams.get('returnTo')).toBe(deepLink);
  await signIn(page, 'temporary-drawing');
  await expect(page).toHaveURL(`${origin}${deepLink}`);
  await expect(page.getByRole('heading', { name: 'Tugas saya', exact: true })).toBeVisible();
});

for (const key of ['multi', 'system-admin', 'zero']) {
  test(`${key}: retains the Portal home`, async ({ page }) => {
    await page.goto('/auth/login');
    await signIn(page, key);
    await expect(page).toHaveURL(`${origin}/`);
    await expect(page.getByRole('heading', { name: 'Ringkasan operasional' })).toBeVisible();
    await expect(
      page
        .getByRole('navigation', { name: 'Navigasi utama' })
        .getByRole('link', { name: 'Beranda', exact: true }),
    ).toBeVisible();
    await expect(page.locator('.sidebar .brand')).toHaveAttribute('href', '/');
    await page.keyboard.press('Control+k');
    await searchPortalHome(page, true);
    if (key === 'zero') {
      await expect(page.getByRole('heading', { name: 'Belum ada akses aplikasi' })).toBeVisible();
      await expect(
        page.locator('.portal-no-access').getByRole('link', { name: 'Profil saya' }),
      ).toHaveAttribute('href', '/profile');
    }
    if (key === 'system-admin') await expect(page.getByRole('link', { name: 'Kelola akses' })).toBeVisible();
    if (key === 'multi') {
      await page.goto('/bag-filter/equipment/l61-bf1');
      await expect(
        page.getByRole('navigation', { name: 'Lokasi halaman' }).getByRole('link', { name: 'Beranda' }),
      ).toHaveAttribute('href', '/');
    }
  });
}
