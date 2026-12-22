import { test, expect, type Page } from '@playwright/test';

const origin = process.env.PUBLIC_ORIGIN!;

async function choose(page: Page, value: 'light' | 'dark') {
  const button = page.getByRole('button', { name: 'Tema gelap', exact: true });
  await expect(button).toBeEnabled();
  if ((await button.getAttribute('aria-pressed')) !== String(value === 'dark')) await button.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', value);
  await expect(button).toHaveAttribute('aria-pressed', String(value === 'dark'));
}

test('theme toggle, system default, cross-tab preferences, lifecycle and unavailable storage', async ({
  page,
  context,
  browser,
}) => {
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.goto('/auth/login');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  // A first visit follows the device; one press saves the opposite theme.
  const toggle = page.getByRole('button', { name: 'Tema gelap', exact: true });
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'system');
  await expect(page.getByRole('button', { name: 'Sistem', exact: true })).toHaveCount(0);
  await toggle.press('Enter');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'light');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(toggle).toBeFocused();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  const tab = await context.newPage();
  await tab.goto('/auth/login');
  await expect(tab.locator('html')).toHaveAttribute('data-theme', 'light');
  await choose(page, 'dark');
  await expect(tab.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.evaluate(() =>
    window.dispatchEvent(
      new StorageEvent('storage', { key: null, newValue: null, storageArea: sessionStorage }),
    ),
  );
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  // Without a saved choice the device setting applies again.
  await page.evaluate(() => localStorage.removeItem('plant-ui-theme'));
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'system');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.evaluate(() => {
    localStorage.setItem('plant-ui-theme', 'light');
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await tab.close();
  const blocked = await browser.newContext({
    baseURL: origin,
    ignoreHTTPSErrors: true,
    colorScheme: 'light',
    reducedMotion: 'reduce',
  });
  await blocked.addInitScript(() =>
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('Blocked', 'SecurityError');
      },
    }),
  );
  const bp = await blocked.newPage();
  await bp.goto('/auth/login');
  await choose(bp, 'dark');
  await expect(bp.locator('html')).toHaveAttribute('data-theme', 'dark');
  await bp.reload();
  await expect(bp.locator('html')).toHaveAttribute('data-theme', 'light');
  await blocked.close();
});

test('saved theme is applied before framework hydration', async ({ browser }) => {
  for (const [saved, system, expected] of [
    ['dark', 'light', 'dark'],
    ['light', 'dark', 'light'],
    ['system', 'dark', 'dark'],
  ] as const) {
    const c = await browser.newContext({ baseURL: origin, ignoreHTTPSErrors: true, colorScheme: system });
    await c.addInitScript((v) => localStorage.setItem('plant-ui-theme', v), saved);
    await c.route('**/_next/static/**/*.js', (r) => r.abort());
    const p = await c.newPage();
    await p.goto('/auth/login');
    await expect(p.locator('html')).toHaveAttribute('data-theme', expected);
    await expect(p.getByRole('button', { name: 'Tema gelap', exact: true })).toBeDisabled();
    await c.close();
  }
});
