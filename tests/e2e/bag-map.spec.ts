import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { authSchema, getAuthDb, closeAuthDb, createUser, setGrant, changePassword } from '@plant/auth-core';
import { getBagDb, closeBagDb, bagSchema } from '@plant/bag-core';
import {
  equipmentCodes,
  formatPercent,
  getEquipment,
  equipmentPositions,
  positionKey,
  type Identity,
} from '@plant/contracts';

const origin = process.env.PUBLIC_ORIGIN!;
const email = `map-${randomUUID()}@example.test`;
const password = 'Map-browser-test-password-2026';
let userId: string;
test.beforeAll(async () => {
  const [bootstrap] = await getAuthDb()
    .select()
    .from(authSchema.user)
    .where(eq(authSchema.user.email, process.env.BOOTSTRAP_EMAIL!));
  if (!bootstrap) throw Error('Bootstrap is required');
  const actor = { ...bootstrap, mustChangePassword: false, grants: [] } as Identity;
  const temporary = 'Map-temporary-password-2026';
  const user = await createUser(actor, { email, password: temporary, name: 'Map browser', position: 'Test' });
  userId = user.id;
  await setGrant(actor, userId, { appId: 'bag-filter', role: 'admin', equipment: [...equipmentCodes] });
  await changePassword({ ...actor, id: userId, email, name: 'Map browser' }, temporary, password);
});
test.afterAll(async () => {
  try {
    if (userId) {
      const batches = await getBagDb()
        .select({ id: bagSchema.batches.id })
        .from(bagSchema.batches)
        .where(eq(bagSchema.batches.actorId, userId));
      if (batches.length)
        await getBagDb().transaction(async (tx) => {
          const ids = batches.map((b) => b.id);
          await tx.delete(bagSchema.bagAudit).where(inArray(bagSchema.bagAudit.batchId, ids));
          await tx.delete(bagSchema.installations).where(inArray(bagSchema.installations.batchId, ids));
          await tx.delete(bagSchema.batches).where(inArray(bagSchema.batches.id, ids));
        });
    }
    if (userId)
      await getAuthDb().transaction(async (tx) => {
        await tx.delete(authSchema.session).where(eq(authSchema.session.userId, userId));
        await tx.delete(authSchema.account).where(eq(authSchema.account.userId, userId));
        await tx.delete(authSchema.grants).where(eq(authSchema.grants.userId, userId));
        await tx.delete(authSchema.user).where(eq(authSchema.user.id, userId));
      });
  } finally {
    await closeAuthDb();
    await closeBagDb();
  }
});

async function login(page: Page) {
  const response = await page.request.post('/auth/api/sign-in/email', {
    headers: { origin },
    data: { email, password },
  });
  expect(response.status()).toBe(200);
  await page.emulateMedia({ reducedMotion: 'reduce' });
}

const layouts = [
  {
    codes: ['561-BF1', '562-BF1'],
    perSide: 12,
    rows: 17,
    top: ['1', '12'],
    bottom: ['24', '13'],
    columns: 'HGFEDCBA',
  },
  {
    codes: ['421-BF1', '422-BF1'],
    perSide: 15,
    rows: 17,
    top: ['1A', '15A'],
    bottom: ['1B', '15B'],
    columns: 'ABCDEFGH',
  },
  {
    codes: ['L61-BF1', 'L62-BF1'],
    perSide: 8,
    rows: 16,
    top: ['1', '8'],
    bottom: ['16', '9'],
    columns: 'ABCDEFGH',
  },
];

test('active ages, compact detail workspace, inset selection and one recording action', async ({ page }) => {
  test.setTimeout(120000);
  await login(page);
  await page.goto('/bag-filter/equipment/422-bf1');
  const updatedBadge = page.getByRole('main').locator('[data-equipment-updated]');
  await expect(updatedBadge).toHaveText('Belum ada pembaruan');
  const kpi = page.getByRole('main').locator('[data-kpi="active-age"]');
  await expect(kpi.locator('[data-age-range]')).toHaveText('Belum tercatat');
  await expect(kpi).toContainText('Belum ada pemasangan tercatat');
  const annual = page.getByRole('main').locator('[data-kpi="replacements"]');
  const year = new Date(Date.now() + 7 * 3600000).getUTCFullYear();
  await expect(annual).toContainText(`Penggantian bag ${year}`);
  await expect(annual.locator('[data-replacement-total]')).toHaveText('0 bag');
  await expect(annual.locator('[data-previous-replacements]')).toContainText(`${year - 1}: 0 bag`);
  await expect(page.getByRole('button', { name: 'Catat penggantian', exact: true })).toHaveCount(0);
  const now = Date.now(),
    day = 86400000;
  const positions = [
    { side: 'A', compartment: 1, column: 1, row: 17 },
    { side: 'B', compartment: 15, column: 8, row: 1 },
  ];
  async function batch(items: typeof positions, days: number) {
    const response = await page.request.post('/bag-filter/api/equipment/422-BF1/batches', {
      headers: { origin, 'Idempotency-Key': randomUUID() },
      data: {
        equipmentCode: '422-BF1',
        positions: items,
        installedAt: new Date(now - days * day).toISOString(),
        reason: `Age UI ${userId}`,
        brand: 'Filtras',
      },
    });
    expect(response.status(), await response.text()).toBe(201);
  }
  await batch(positions, 1678);
  // Replacing a very old bag must remove its former installation from the KPI.
  await batch([positions[1]], 7 + 86370 / 86400);
  await batch(
    [
      { side: 'A', compartment: 2, column: 1, row: 17 },
      { side: 'B', compartment: 14, column: 8, row: 1 },
    ],
    (now - Date.parse(`${year - 1}-07-01T00:00:00+07:00`)) / day,
  );
  await page.clock.install({ time: new Date(now) });
  await page.reload();
  const state = await (await page.request.get('/bag-filter/api/equipment/422-BF1/state')).json();
  await expect(updatedBadge.locator('time')).toHaveAttribute('datetime', state.updatedAt);
  await expect(updatedBadge).toHaveText(
    `Diperbarui ${new Date(state.updatedAt).toLocaleDateString('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    })}`,
  );
  await expect(kpi.locator('[data-age-range]')).toHaveText('7–1.678 hari');
  await expect(kpi).toContainText('1 bag ≥1.260 hari');
  const latestYear = new Date(now - (7 + 86370 / 86400) * day + 7 * 3600000).getUTCFullYear();
  await expect(annual.locator('[data-replacement-total]')).toHaveText(`${latestYear === year ? 1 : 0} bag`);
  await expect(annual.locator('[data-previous-replacements]')).toContainText(
    `${year - 1}: ${latestYear === year - 1 ? 3 : 2} bag`,
  );
  const legend = page.locator('.age-buckets button').first();
  await legend.click();
  await expect(legend).toHaveAttribute('aria-pressed', 'true');
  await expect(kpi.locator('[data-age-range]')).toHaveText('7–1.678 hari');
  await legend.click();
  await page.clock.fastForward(60000);
  await expect(kpi.locator('[data-age-range]')).toHaveText('8–1.678 hari');
  await page.clock.resume();
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      localStorage.setItem('plant-ui-theme', value);
      dispatchEvent(
        new StorageEvent('storage', { key: 'plant-ui-theme', newValue: value, storageArea: localStorage }),
      );
    }, theme);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [320, 390, 1280, 1440, 1920]) {
      await page.setViewportSize({ width, height: 1000 });
      await expect(page.getByRole('main').locator('.heading')).toHaveCSS(
        'flex-direction',
        width < 768 ? 'column' : 'row',
      );
      if (width === 320 || width === 1440)
        await page
          .getByRole('main')
          .locator('.heading')
          .screenshot({
            path: `test-results/equipment-updated-${theme}-${width}.png`,
          });
      await expect(page.locator('.equipment-stat-meta').first()).toHaveCSS('display', 'flex');
      await expect(page.locator('.equipment-stat-meta').first()).toHaveCSS('column-gap', '12px');
      const workspace = await page.locator('.equipment-workspace').boundingBox();
      const stats = await page.locator('.equipment-stats .stat').evaluateAll((items) =>
        items.map((item) => {
          const rect = item.getBoundingClientRect();
          return { top: rect.top, height: rect.height, overflow: item.scrollWidth > item.clientWidth };
        }),
      );
      expect(stats.every((s) => !s.overflow)).toBe(true);
      if (width >= 1280) {
        expect(
          Math.max(...stats.map((s) => s.height)) - Math.min(...stats.map((s) => s.height)),
        ).toBeLessThan(1);
        expect(Math.max(...stats.map((s) => s.top)) - Math.min(...stats.map((s) => s.top))).toBeLessThan(1);
      }
      const grid = await page.locator('#bag-detail').boundingBox();
      const context = await page.locator('.bag-context').boundingBox();
      if (workspace!.width >= 960) {
        expect(grid!.width).toBe(520);
        expect(context!.x).toBeGreaterThan(grid!.x + grid!.width);
        expect(Math.abs(context!.y - grid!.y)).toBeLessThan(1);
      } else {
        expect(grid!.width).toBeLessThanOrEqual(520);
        expect(context!.y).toBeGreaterThanOrEqual(grid!.y + grid!.height);
      }
      await expect(page.locator('.overview-title[aria-current="true"]')).toHaveCount(1);
      const cell = page.locator('.overview-cell').first();
      const before = await cell.boundingBox();
      await cell.click();
      const after = await cell.boundingBox();
      expect(after!.width).toBe(before!.width);
      expect(after!.height).toBe(before!.height);
      const style = await cell.evaluate((el) => ({
        shadow: getComputedStyle(el).boxShadow,
        transform: getComputedStyle(el).transform,
      }));
      expect(style.shadow).toContain('inset');
      expect(style.transform).toBe('none');
      await expect(page.getByRole('button', { name: 'Catat penggantian', exact: true })).toHaveCount(1);
      await page
        .locator('.selection-bar')
        .getByRole('button', { name: 'Catat penggantian', exact: true })
        .click();
      await expect(page.locator('.selection-bar')).toBeHidden();
      await page.keyboard.press('Escape');
      await expect(page.locator('[data-sheet-trigger]')).toBeFocused();
      await page.getByRole('button', { name: 'Pilih banyak', exact: true }).click();
      await expect(page.locator('.selection-bar')).toBeHidden();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('button', { name: 'Pilih banyak', exact: true })).toBeFocused();
      await expect(page.locator('.selection-bar strong')).toHaveText('1 posisi dipilih');
      await page.locator('#bag-detail').scrollIntoViewIfNeeded();
      if (width >= 1280) await page.evaluate(() => scrollTo(0, 0));
      await page.screenshot({
        path: `test-results/equipment-workspace-${theme}-${width}.png`,
        fullPage: width >= 1280,
      });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.locator('.selection-bar').getByRole('button', { name: 'Hapus semua pilihan' }).click();
    }
  }
  const coordinate = page
    .locator('#work-history .coordinate-links button')
    .filter({ hasText: '15B H1' })
    .first();
  await coordinate.click();
  await expect(page.locator('.overview-title[aria-current="true"]')).toHaveText('Komp. 15B');
  await expect(page.locator('#position-history')).toContainText('Komp. 15B H1');
  await page.getByRole('button', { name: /≥ 1260 hari/ }).click();
  await expect(kpi.locator('[data-age-range]')).toHaveText('8–1.678 hari');
});

test('all six maps keep uniform square cells and aligned labels at seven widths in both themes', async ({
  page,
}) => {
  test.setTimeout(180000);
  await login(page);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  for (const theme of ['light', 'dark']) {
    await page.addInitScript((value) => localStorage.setItem('plant-ui-theme', value), theme);
    for (const layout of layouts)
      for (const code of layout.codes) {
        await page.goto(`/bag-filter/equipment/${code.toLowerCase()}`);
        const capacity = page.getByRole('main').locator('[data-kpi="capacity"]');
        await expect(capacity).toContainText(
          `${(layout.perSide * 2 * layout.rows * 8).toLocaleString('id-ID')} bag total`,
        );
        await expect(capacity).toContainText(`${layout.rows * 8} bag/kompartemen`);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await expect(page.locator('.overview-cell')).toHaveCount(layout.perSide * 2 * layout.rows * 8);
        const bands = page.locator('.overview-band');
        for (const [index, labels] of [layout.top, layout.bottom].entries()) {
          const band = bands.nth(index);
          await expect(band.locator('.overview-title').first()).toHaveAttribute(
            'aria-label',
            `Buka detail kompartemen ${labels[0]}`,
          );
          await expect(band.locator('.overview-title').last()).toHaveAttribute(
            'aria-label',
            `Buka detail kompartemen ${labels[1]}`,
          );
          const compartment = band.locator('.overview-compartment').first();
          expect((await compartment.locator('.overview-labels').innerText()).replace(/\s/g, '')).toBe(
            layout.columns,
          );
          await expect(compartment.locator('.overview-row-number').first()).toHaveText(
            String(index === 0 ? layout.rows : 1),
          );
          await expect(compartment.locator('.overview-row-number').last()).toHaveText(
            String(index === 0 ? 1 : layout.rows),
          );
          await expect(band.locator('.overview-stiffener')).toHaveCount(layout.perSide);
        }
        for (const width of [320, 390, 768, 1024, 1440, 1920, 2552]) {
          await page.setViewportSize({ width, height: 1000 });
          const narrow = await page.locator('.overview-map').evaluate((el) => el.clientWidth < 960);
          await expect(page.locator('.overview-scroll-tools')).toBeVisible({ visible: narrow });
          const compartment = bands.first().locator('.overview-compartment').first();
          if (narrow) {
            await expect(compartment).toHaveCSS('width', '140px');
            await expect(compartment.locator('.overview-row-number').first()).toHaveCSS('font-size', '10px');
            await expect(compartment.locator('.overview-labels')).toHaveCSS('font-size', '9px');
            await expect(compartment.locator('.overview-title')).toHaveCSS('font-size', '10px');
            await expect(compartment.locator('.overview-title-full')).toBeVisible();
          }
          const gridIssues = await page.locator('.overview-compartment').evaluateAll((compartments) => {
            const issues: string[] = [];
            for (const [index, compartment] of compartments.entries()) {
              const rows = Array.from(compartment.querySelectorAll<HTMLElement>('.overview-line'));
              const reference = Array.from(rows[0].querySelectorAll('.overview-cell')).map((cell) =>
                cell.getBoundingClientRect(),
              );
              const gaps: number[] = [];
              let previous: DOMRect | undefined;
              for (const row of rows) {
                const cells = Array.from(row.querySelectorAll('.overview-cell')).map((cell) =>
                  cell.getBoundingClientRect(),
                );
                for (const [column, cell] of cells.entries()) {
                  const expected = reference[column];
                  if (
                    Math.abs(cell.width - expected.width) > 0.05 ||
                    Math.abs(cell.height - expected.height) > 0.05 ||
                    Math.abs(cell.left - expected.left) > 0.05 ||
                    Math.abs(cell.width - cell.height) > 0.05
                  )
                    issues.push(
                      `Compartment ${index}, row ${row.firstElementChild!.textContent}, column ${column}: unequal cell geometry`,
                    );
                }
                if (previous)
                  gaps.push(cells[0].top - previous.bottom - parseFloat(getComputedStyle(row).marginTop));
                previous = cells[0];
              }
              if (Math.max(...gaps) - Math.min(...gaps) > 0.05)
                issues.push(`Compartment ${index}: inconsistent vertical spacing`);
              const labels = Array.from(compartment.querySelector('.overview-labels')!.children).slice(1);
              for (const [column, label] of labels.entries()) {
                const box = label.getBoundingClientRect(),
                  expected = reference[column];
                if (Math.abs(box.left + box.width / 2 - expected.left - expected.width / 2) > 0.05)
                  issues.push(`Compartment ${index}, column ${column}: column label is misaligned`);
              }
            }
            return issues;
          });
          expect(gridIssues, `${code} ${width} ${theme}`).toEqual([]);
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            `${code} ${width} ${theme}`,
          ).toBe(true);
          await page.locator('.overview-viewport').evaluate((el) => {
            el.scrollLeft = el.scrollWidth;
          });
          const geometry = await page.locator('.overview-viewport').evaluate((el) => {
            const viewport = el.getBoundingClientRect();
            const bands = Array.from(el.querySelectorAll('.overview-band'));
            const last = bands.map((b) => b.lastElementChild!.getBoundingClientRect());
            return {
              overflow: el.scrollWidth > el.clientWidth + 1,
              aligned: Math.abs(last[0].left - last[1].left) < 1,
              reachable: last.every((r) => r.right <= viewport.right + 1 && r.left >= viewport.left - 1),
            };
          });
          expect(geometry.aligned).toBe(true);
          expect(geometry.reachable).toBe(true);
          expect(geometry.overflow).toBe(narrow);
          if (narrow) {
            await expect(
              page.getByRole('button', { name: 'Kompartemen berikutnya', exact: true }),
            ).toBeDisabled();
            await expect(
              page.getByRole('button', { name: 'Kompartemen sebelumnya', exact: true }),
            ).toBeEnabled();
          }
          await page.locator('.overview-viewport').evaluate((el) => {
            el.scrollLeft = 0;
          });
          if (width <= 390) {
            expect(
              await page.locator('.equipment-stats').evaluate((el) => {
                const cards = Array.from(el.children).map((c) => c.getBoundingClientRect());
                return cards.every(
                  (r, i) => r.left === cards[0].left && (i === 0 || r.top >= cards[i - 1].bottom),
                );
              }),
            ).toBe(true);
            const cell = await page.locator('.bag-cell').first().boundingBox();
            expect(cell!.width).toBeGreaterThanOrEqual(38);
            expect(cell!.height).toBeGreaterThanOrEqual(38);
          }
          if ([390, 1440, 1920, 2552].includes(width))
            await page
              .locator('.overview-panel')
              .screenshot({ path: `test-results/map-${code}-${theme}-${width}.png` });
        }
      }
  }
  expect(errors).toEqual([]);
});

test('touch panning, keyboard and detail navigation preserve deliberate bag selections', async ({
  page,
  context,
}) => {
  await login(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/bag-filter/equipment/422-bf1');
  const viewport = page.getByRole('region', { name: 'Peta seluruh kompartemen 422-BF1', exact: true });
  const previous = page.getByRole('button', { name: 'Kompartemen sebelumnya', exact: true });
  const next = page.getByRole('button', { name: 'Kompartemen berikutnya', exact: true });
  await expect(previous).toBeDisabled();
  await next.click();
  await expect.poll(() => viewport.evaluate((el) => el.scrollLeft)).toBe(150);
  await previous.click();
  await expect.poll(() => viewport.evaluate((el) => el.scrollLeft)).toBe(0);

  await page.locator('.overview-matrix').first().scrollIntoViewIfNeeded();
  const cell = await page.locator('.overview-cell').nth(7).boundingBox();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  const x = cell!.x + cell!.width / 2,
    y = cell!.y + cell!.height / 2;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= 6; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - i * 18, y }] });
    await page.waitForTimeout(30);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(() => viewport.evaluate((el) => el.scrollLeft)).toBeGreaterThan(20);
  await expect(page.locator('.overview-cell[aria-pressed="true"]')).toHaveCount(0);
  await expect(page.locator('.selection-bar')).toHaveCount(0);

  // A vertical touch on the same canvas must still move the page.
  const originScroll = await page.evaluate(() => scrollY);
  const box = await viewport.boundingBox();
  const touchY = Math.max(120, box!.y + 120);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 180, y: touchY }] });
  for (let i = 1; i <= 6; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: 180, y: touchY - i * 15 }],
    });
    await page.waitForTimeout(30);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(originScroll);
  await expect(page.locator('.overview-cell[aria-pressed="true"]')).toHaveCount(0);
  await cdp.detach();

  await page.getByRole('button', { name: 'Buka detail kompartemen 2A', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Detail Komp. 2A', exact: true })).toBeVisible();

  await viewport.focus();
  await page.keyboard.press('Home');
  await expect.poll(() => viewport.evaluate((el) => el.scrollLeft)).toBe(0);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => viewport.evaluate((el) => el.scrollLeft)).toBe(150);
  await page.keyboard.press('Home');
  const first = page.locator('.overview-cell').first();
  const color = await first.evaluate((el) => getComputedStyle(el).backgroundColor);
  const fill = await first.evaluate((el) => el.style.background);
  await first.click();
  await expect(first).toHaveCSS('background-color', color);
  await expect(page.locator('.selection-bar strong')).toHaveText('1 posisi dipilih');
  await next.click();
  const position = await viewport.evaluate((el) => el.scrollLeft);
  await page.locator('.age-buckets button').first().click();
  await expect(first).toHaveCSS('background-color', color);
  const themeToggle = page.getByRole('button', { name: 'Tema gelap', exact: true });
  if ((await themeToggle.getAttribute('aria-pressed')) !== 'true') await themeToggle.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await viewport.evaluate((el) => el.scrollLeft)).toBe(position);
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  // Empty bags intentionally use a different neutral in dark mode; their data fill stays intact.
  expect(await first.evaluate((el) => el.style.background)).toBe(fill);
  await viewport.focus();
  await page.keyboard.press('End');
  await expect(next).toBeDisabled();
  await page.getByRole('button', { name: 'Buka detail kompartemen 15B', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Detail Komp. 15B', exact: true })).toBeVisible();
  await expect(page.locator('.selection-bar strong')).toHaveText('1 posisi dipilih');
  await page.locator('.bag-cell').first().click();
  await expect(page.locator('.selection-bar strong')).toHaveText('2 posisi dipilih');
  await page.goto('/bag-filter/equipment/l61-bf1');
  await expect
    .poll(() =>
      page
        .getByRole('region', { name: 'Peta seluruh kompartemen L61-BF1', exact: true })
        .evaluate((el) => el.scrollLeft),
    )
    .toBe(0);
});

test('touch selects without tooltips and the existing history preserves mouse, keyboard, scrolling and viewer access', async ({
  page,
  context,
}) => {
  test.setTimeout(180000);
  await login(page);
  const installedAt = new Date(Date.now() - 674 * 86400000).toISOString();
  const response = await page.request.post('/bag-filter/api/equipment/421-BF1/batches', {
    headers: { origin, 'Idempotency-Key': randomUUID() },
    data: {
      equipmentCode: '421-BF1',
      positions: [{ side: 'A', compartment: 1, column: 1, row: 17 }],
      installedAt,
      reason: `Touch info ${userId}`,
      brand: 'Filtras',
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  async function tap(cell: ReturnType<Page['locator']>) {
    await cell.scrollIntoViewIfNeeded();
    const r = await cell.boundingBox();
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: r!.x + r!.width / 2, y: r!.y + r!.height / 2 }],
    });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  const first = page.getByRole('main').locator('.bag-cell').first();
  const second = page.getByRole('main').locator('.bag-cell').nth(1);
  const tooltip = page.getByRole('tooltip');
  const panel = page.getByRole('main').locator('#position-history');
  for (const theme of ['light', 'dark']) {
    await page.addInitScript((value) => localStorage.setItem('plant-ui-theme', value), theme);
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const historyReady = page.waitForResponse((res) => res.url().includes('/421-BF1/batches') && res.ok());
      await page.goto('/bag-filter/equipment/421-bf1');
      await historyReady;
      await expect(page.getByRole('button', { name: 'Lihat info', exact: true })).toHaveCount(0);
      await first.scrollIntoViewIfNeeded();
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      );
      await page.mouse.move(0, 0);
      await first.hover();
      await expect(tooltip).toContainText('674 hari');
      await expect(tooltip).toContainText('Filtras');
      const before = await first.boundingBox();
      await tap(first);
      await expect(first).toHaveAttribute('aria-pressed', 'true');
      await page.waitForTimeout(600); // Covers the 500 ms hover delay and focus produced by a native tap.
      await expect(tooltip).toHaveCount(0);
      await expect(panel.getByRole('heading')).toHaveText('Komp. 1A A17');
      await expect(panel).toContainText('674 hari');
      expect((await first.boundingBox())!.y).toBeCloseTo(before!.y, 1);
      await tap(second);
      await expect(page.locator('.selection-bar strong')).toHaveText('2 posisi dipilih');
      await tap(first);
      await expect(first).toHaveAttribute('aria-pressed', 'false');
      await expect(page.locator('.selection-bar strong')).toHaveText('1 posisi dipilih');
      await expect(panel).toContainText('Filtras');
      await expect(page.getByRole('dialog', { name: /Info bag/ })).toHaveCount(0);
      await second.focus();
      await page.keyboard.press('ArrowLeft');
      await expect(first).toBeFocused();
      await expect(tooltip).toContainText('674 hari');
      await page.keyboard.press('Escape');
      await expect(tooltip).toHaveCount(0);
      await page.keyboard.press('Space');
      await expect(first).toHaveAttribute('aria-pressed', 'true');
      await tap(second);
      await expect(tooltip).toHaveCount(0);
      await expect(page.locator('.selection-bar strong')).toHaveText('1 posisi dipilih');
      if (width === 390) {
        const scroll = page.locator('.bag-grid-scroll');
        await scroll.evaluate((el) => {
          el.scrollLeft = 0;
        });
        const box = await scroll.boundingBox();
        const x = box!.x + box!.width - 35,
          y = Math.max(100, box!.y + 90);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        for (let i = 1; i <= 6; i++) {
          await cdp.send('Input.dispatchTouchEvent', {
            type: 'touchMove',
            touchPoints: [{ x: x - i * 18, y }],
          });
          await page.waitForTimeout(20);
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await expect.poll(() => scroll.evaluate((el) => el.scrollLeft)).toBeGreaterThan(20);
        await expect(page.locator('.selection-bar strong')).toHaveText('1 posisi dipilih');
        const beforeY = await page.evaluate(() => scrollY);
        const r = await scroll.boundingBox();
        const touchY = Math.max(150, r!.y + 120);
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchStart',
          touchPoints: [{ x: 180, y: touchY }],
        });
        for (let i = 1; i <= 6; i++) {
          await cdp.send('Input.dispatchTouchEvent', {
            type: 'touchMove',
            touchPoints: [{ x: 180, y: touchY - i * 16 }],
          });
          await page.waitForTimeout(20);
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(beforeY);
        await expect(page.locator('.selection-bar strong')).toHaveText('1 posisi dipilih');
        await expect(tooltip).toHaveCount(0);
      }
      await tap(first);
      await expect(panel).toContainText('Filtras');
      await page.locator('#bag-detail').screenshot({ path: `test-results/touch-grid-${theme}-${width}.png` });
      await panel.screenshot({ path: `test-results/touch-coordinate-history-${theme}-${width}.png` });
    }
  }
  await page.setViewportSize({ width: 320, height: 844 });
  for (const code of equipmentCodes) {
    await page.goto(`/bag-filter/equipment/${code.toLowerCase()}`);
    await tap(first);
    await expect(first).toHaveAttribute('aria-pressed', 'true');
    await expect(panel.getByRole('heading')).not.toHaveText('Pilih satu posisi');
    await expect(tooltip).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  const [bootstrap] = await getAuthDb()
    .select()
    .from(authSchema.user)
    .where(eq(authSchema.user.email, process.env.BOOTSTRAP_EMAIL!));
  const actor = { ...bootstrap, mustChangePassword: false, grants: [] } as Identity;
  try {
    await setGrant(actor, userId, { appId: 'bag-filter', role: 'viewer', equipment: [...equipmentCodes] });
    await page.goto('/bag-filter/equipment/421-bf1');
    await tap(first);
    await expect(page.locator('.selection-bar')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Pilih banyak', exact: true })).toHaveCount(0);
    await expect(panel.getByRole('heading')).toHaveText('Komp. 1A A17');
    await expect(panel).toContainText('Filtras');
    await expect(page.getByRole('button', { name: 'Lihat info', exact: true })).toHaveCount(0);
  } finally {
    await setGrant(actor, userId, { appId: 'bag-filter', role: 'admin', equipment: [...equipmentCodes] });
    await cdp.detach();
  }
});

test('one compartment selector covers both sides without search and keeps selection across six equipment', async ({
  page,
}) => {
  test.setTimeout(180000);
  await login(page);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  for (const theme of ['light', 'dark']) {
    await page.addInitScript((value) => localStorage.setItem('plant-ui-theme', value), theme);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const code of equipmentCodes) {
        const eq = getEquipment(code)!;
        const labels = eq.sides.flatMap((s) =>
          [...s.labels].sort((a, b) => a.localeCompare(b, 'id', { numeric: true })),
        );
        await page.goto(`/bag-filter/equipment/${code.toLowerCase()}`);
        await expect(page.getByRole('combobox', { name: 'Sisi', exact: true })).toHaveCount(0);
        await page.locator('.bag-cell').first().click();
        const trigger = page.getByRole('combobox', { name: 'Kompartemen', exact: true });
        await trigger.click();
        const menu = page.getByRole('dialog', { name: 'Kompartemen', exact: true });
        await expect(menu.getByRole('textbox')).toHaveCount(0);
        await expect(menu.getByRole('option')).toHaveText(labels.map((label) => `Komp. ${label}`));
        await expect(menu.getByRole('option', { selected: true })).toBeFocused();
        await page.keyboard.press('End');
        await expect(menu.getByRole('option').last()).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(menu).toBeHidden();
        await expect(trigger).toBeFocused();
        await expect(
          page.getByRole('heading', { name: `Detail Komp. ${labels.at(-1)}`, exact: true }),
        ).toBeVisible();
        await expect(page.locator('.overview-title[aria-current="true"]')).toHaveText(
          `Komp. ${labels.at(-1)}`,
        );
        await expect(page.locator('.bag-grid .row-number').first()).toHaveText('1');
        await expect(page.locator('.selection-bar strong')).toHaveText('1 posisi dipilih');
        await page.locator('.bag-cell').first().click();
        await expect(page.locator('.selection-bar strong')).toHaveText('2 posisi dipilih');
        await trigger.click();
        await expect(menu.getByRole('option').last()).toBeFocused();
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: 'Pilih banyak', exact: true }).click();
        const sheet = page.getByRole('dialog', { name: 'Pilih banyak bag', exact: true });
        await sheet.getByRole('button', { name: 'Area bag', exact: true }).click();
        await expect(sheet.getByRole('combobox', { name: 'Sisi area', exact: true })).toHaveCount(0);
        const area = sheet.getByRole('combobox', { name: 'Kompartemen area', exact: true });
        await expect(area).toHaveText(`Komp. ${labels.at(-1)}`);
        await area.click();
        const areaMenu = page.getByRole('dialog', { name: 'Kompartemen area', exact: true });
        await expect(areaMenu.getByRole('textbox')).toHaveCount(0);
        await expect(areaMenu.getByRole('option')).toHaveCount(eq.compartments);
        await areaMenu.getByRole('option', { name: `Komp. ${labels[0]}`, exact: true }).click();
        await expect(sheet.locator('[data-preview="total"]')).toHaveText(String(eq.bagsPerCompartment + 1));
        for (const name of ['Kolom dari', 'Kolom sampai', 'Baris dari', 'Baris sampai']) {
          await sheet.getByRole('combobox', { name, exact: true }).click();
          const options = page.getByRole('dialog', { name, exact: true });
          await expect(options.getByRole('textbox')).toHaveCount(0);
          await expect(options.getByRole('option', { selected: true })).toBeFocused();
          await page.keyboard.press('Escape');
          await expect(sheet).toBeVisible();
        }
        await sheet.screenshot({ path: `test-results/compartment-select-${code}-${theme}-${width}.png` });
        await sheet.getByRole('button', { name: 'Tambahkan pilihan', exact: true }).click();
        await expect(page.locator('.selection-bar strong')).toHaveText(
          `${eq.bagsPerCompartment + 1} posisi dipilih`,
        );
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      }
    }
  }
  expect(errors).toEqual([]);
});

test('map adapts to sidebar width and orientation changes without stale scroll controls', async ({
  page,
}) => {
  await login(page);
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.addInitScript(() => localStorage.setItem('plant-sidebar', 'expanded'));
  await page.goto('/bag-filter/equipment/421-bf1');
  const viewport = page.locator('.overview-viewport');
  await expect(page.locator('.overview-scroll-tools')).toBeVisible();
  await viewport.focus();
  await page.keyboard.press('End');
  await expect(page.getByRole('button', { name: 'Kompartemen berikutnya', exact: true })).toBeDisabled();
  await page.keyboard.press('Control+b');
  await expect(page.locator('.shell:visible')).toHaveAttribute('data-sidebar', 'collapsed');
  await expect(page.locator('.overview-scroll-tools')).toBeHidden();
  await expect.poll(() => viewport.evaluate((el) => el.scrollLeft)).toBe(0);
  await page.keyboard.press('Control+b');
  await expect(page.locator('.overview-scroll-tools')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Kompartemen berikutnya', exact: true })).toBeEnabled();
  for (const width of [390, 844, 390, 1440]) {
    await page.setViewportSize({ width, height: width === 844 ? 390 : 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(page.locator('.overview-scroll-tools')).toBeVisible({ visible: width < 1440 });
  }
});

test('210-day age spectrum keeps seven categories, exact filters and matching dashboard distribution', async ({
  page,
}) => {
  test.setTimeout(120000);
  await login(page);
  const code = 'L62-BF1',
    config = getEquipment(code)!;
  const state = await (await page.request.get(`/bag-filter/api/equipment/${code}/state`)).json();
  const occupied = new Set(state.positions.map(positionKey));
  const available = equipmentPositions(config).filter((p) => !occupied.has(positionKey(p)));
  const side = available[0].side,
    compartment = available[0].compartment;
  const positions = available.filter((p) => p.side === side && p.compartment === compartment).slice(0, 14);
  expect(positions).toHaveLength(14);
  const ages = [
    0,
    209 * 24 + 23,
    210 * 24,
    419 * 24 + 23,
    420 * 24,
    629 * 24 + 23,
    630 * 24,
    839 * 24 + 23,
    840 * 24,
    1049 * 24 + 23,
    1050 * 24,
    1259 * 24 + 23,
    1260 * 24,
    1678 * 24,
  ];
  const labels = [
    '0–209 hari',
    '210–419 hari',
    '420–629 hari',
    '630–839 hari',
    '840–1049 hari',
    '1050–1259 hari',
    '≥ 1260 hari',
  ];
  const colors = [
    'rgb(143, 203, 47)',
    'rgb(189, 214, 46)',
    'rgb(235, 213, 47)',
    'rgb(247, 179, 43)',
    'rgb(244, 134, 42)',
    'rgb(230, 90, 42)',
    'rgb(207, 46, 46)',
  ];
  const now = Date.now();
  for (const [index, hours] of ages.entries()) {
    const response = await page.request.post(`/bag-filter/api/equipment/${code}/batches`, {
      headers: { origin, 'Idempotency-Key': randomUUID() },
      data: {
        equipmentCode: code,
        positions: [positions[index]],
        installedAt: new Date(now - hours * 3600000).toISOString(),
        brand: 'Filtras',
        reason: '210-day browser fixture',
      },
    });
    expect(response.status()).toBe(201);
  }
  await page.goto('/bag-filter/equipment/l62-bf1');
  if (side !== 'Timur' || compartment !== 1) {
    const label = config.sides.find((s) => s.name === side)!.labels[compartment - 1];
    await page.getByRole('combobox', { name: 'Kompartemen', exact: true }).click();
    await page.getByRole('option', { name: `Komp. ${label}`, exact: true }).click();
  }
  for (const [index, label] of labels.entries()) {
    const filter = page.locator('.age-buckets').getByRole('button', { name: label, exact: true });
    await expect(filter).toHaveText(index === labels.length - 1 ? label : label.replace(' hari', ''));
    await filter.click();
    await expect(filter).toHaveAttribute('aria-pressed', 'true');
    for (const [positionIndex, position] of positions.entries()) {
      // React may still hold a hidden streamed copy of the page right after load; assert on the one users see.
      const cell = page.locator(`.bag-grid [data-position-key="${positionKey(position)}"]`).visible();
      await expect(cell).toHaveCSS('opacity', Math.floor(positionIndex / 2) === index ? '1' : '0.25');
      if (positionIndex < 12) await expect(cell).not.toHaveClass(/is-old/);
      else await expect(cell).toHaveClass(/is-old/);
      if (positionIndex === index * 2) await expect(cell).toHaveCSS('background-color', colors[index]);
    }
    await filter.click();
  }
  // Deep link dari Ringkasan: kompartemen tujuan terbuka dan bucket 1.050–1.259 aktif.
  const deepLabel = config.sides.find((s) => s.name === side)!.labels[compartment - 1];
  await page.goto(`/bag-filter/equipment/l62-bf1?compartment=${encodeURIComponent(deepLabel)}&age=1050`);
  await expect(
    page.locator('.age-buckets').getByRole('button', { name: labels[5], exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  for (const [positionIndex, position] of positions.entries())
    await expect(
      page.locator(`.bag-grid [data-position-key="${positionKey(position)}"]`).visible(),
    ).toHaveCSS('opacity', Math.floor(positionIndex / 2) === 5 ? '1' : '0.25');
  for (const theme of ['light', 'dark'])
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.evaluate((value) => {
        localStorage.setItem('plant-ui-theme', value);
        dispatchEvent(
          new StorageEvent('storage', { key: 'plant-ui-theme', newValue: value, storageArea: localStorage }),
        );
      }, theme);
      await page
        .locator('.age-legend')
        .screenshot({ path: `test-results/age-spectrum-${theme}-${width}.png` });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      for (const label of labels)
        await expect(
          page.locator('.age-buckets').getByRole('button', { name: label, exact: true }),
        ).toBeVisible();
    }
  await page.goto('/bag-filter');
  const distribution = page.locator('.distribution-legend').visible();
  for (const [index, label] of labels.entries())
    await expect(
      distribution.getByText(index === labels.length - 1 ? label : label.replace(' hari', ''), {
        exact: true,
      }),
    ).toBeVisible();
  const card = page.locator('.equipment-card').visible().filter({ hasText: code });
  await expect(card).toContainText('bag ≥ 1.260 hari');
  await expect(card.locator('.distribution-bar-mini')).toBeVisible();
  await expect(page.getByText('Skala 0–1.260+ hari')).toHaveCount(0);
});

const summaryFixture = (healthy = false) => {
  const year = new Date(Date.now() + 7 * 3600000).getUTCFullYear();
  const units = [
    ['561-BF1', 3264, 2600, 300, 50],
    ['562-BF1', 3264, 3213, 1200, 0],
    ['421-BF1', 4080, 4080, 900, 40],
    ['422-BF1', 4080, 4080, 794, 30],
    ['L61-BF1', 2048, 2048, 0, 25],
    ['L62-BF1', 2048, 1629, 900, 40],
  ] as const;
  return {
    serverTime: new Date().toISOString(),
    year,
    currentYear: year,
    total: 18784,
    installed: healthy ? 18784 : 17650,
    neverInstalled: healthy ? 0 : 1134,
    older1260: healthy ? 0 : 4094,
    older900: 0,
    distribution: healthy ? [18784, 0, 0, 0, 0, 0, 0] : [1666, 3905, 926, 1388, 5486, 185, 4094],
    perEquipment: units.map(([code, total, installed, older1260, warning]) => ({
      code,
      total,
      installed: healthy ? total : installed,
      older900: 0,
      older1260: healthy ? 0 : older1260,
      distribution: healthy
        ? [total, 0, 0, 0, 0, 0, 0]
        : [installed - older1260 - warning, 0, 0, 0, 0, warning, older1260],
    })),
    compartments: healthy
      ? []
      : [
          {
            equipmentCode: '562-BF1',
            side: 'Utara',
            compartment: 3,
            label: '3',
            installed: 136,
            older1260: 136,
            warning: 0,
            oldestInstalledAt: '2022-05-08T17:30:00Z',
          },
          {
            equipmentCode: '421-BF1',
            side: 'B',
            compartment: 2,
            label: '2B',
            installed: 136,
            older1260: 0,
            warning: 12,
            oldestInstalledAt: '2023-03-01T00:00:00Z',
          },
        ],
    woCompliance: { bags: 4019, bagsWithWo: 1000, batches: 40, batchesWithoutWo: 30 },
    priority: healthy
      ? { level: 'healthy', code: null, count: 0, installed: 0 }
      : { level: 'critical', code: 'L62-BF1', count: 900, installed: 1629 },
    series: [1, 2, 3, 4].map((quarter) => ({
      quarter,
      label: `Q${quarter}`,
      total: quarter === 1 ? 4019 : 0,
      brands: quarter === 1 ? { Filtras: 4000, 'Belum tercatat': 19 } : {},
    })),
    periodTotal: 4019,
    previousTotal: 3091,
    recent: [
      {
        id: randomUUID(),
        equipmentCode: 'L62-BF1',
        wo: '',
        reason: 'Fixture',
        brand: 'Filtras',
        actorName: 'Fixture operator',
        positionCount: 348,
        createdAt: new Date().toISOString(),
      },
      {
        id: randomUUID(),
        equipmentCode: '421-BF1',
        wo: 'WO-2026-0001',
        reason: 'Fixture',
        brand: null,
        actorName: 'Fixture operator',
        positionCount: 35,
        createdAt: new Date().toISOString(),
      },
      {
        id: randomUUID(),
        equipmentCode: '421-BF1',
        wo: '-',
        reason: 'Fixture',
        brand: 'Cipta Medya',
        actorName: 'Fixture operator',
        positionCount: 100,
        createdAt: new Date().toISOString(),
      },
    ],
  };
};

test('summary shows operational metrics, priority, WO status and a keyboard map menu', async ({ page }) => {
  await login(page);
  let healthy = false;
  await page.route('**/bag-filter/api/dashboard*', (route) =>
    route.fulfill({ json: summaryFixture(healthy) }),
  );
  await page.goto('/bag-filter');
  const banner = page.locator('.unrecorded-banner');
  await expect(banner).toContainText('1.134 posisi');
  await expect(banner.getByRole('link')).toHaveText([/561-BF1\s*664/, /L62-BF1\s*419/, /562-BF1\s*51/]);
  await expect(page.locator('.kpi-rail')).toContainText('Mendekati batas');
  await expect(page.locator('.kpi-rail a[href*="age=1050"]')).toContainText('185');
  await expect(page.locator('.wo-card')).toContainText(formatPercent((1000 / 4019) * 100));
  await expect(page.locator('.wo-card')).toContainText('30 catatan tanpa WO');
  await expect(page.locator('.gauge-card .display-md')).toHaveText(
    formatPercent(((17650 - 4094) / 17650) * 100),
  );
  await expect(page.locator('.progress-card .progress-list > a').first()).toContainText('L62-BF1');
  const critical = page.locator('.critical-compartments li a');
  await expect(critical.first()).toHaveAttribute('href', /562-bf1\?compartment=3&age=1260/);
  await expect(critical.nth(1)).toHaveAttribute('href', /421-bf1\?compartment=2B&age=1050/);
  await expect(page.locator('.chart-legend')).toContainText('Pabrikan belum diisi');
  await expect(page.locator('.chart-legend')).not.toContainText('Belum tercatat');
  await expect(critical.first().locator('.compartment-name')).toHaveText('562-BF1 · Komp. 3');
  await expect(critical.first().locator('.compartment-meta')).toContainText('Terpasang 9 Mei 2022');
  await expect(critical.first()).toContainText('136/136 kritis');
  await expect(critical.nth(1)).toContainText('12/136 mendekati');
  // Prioritas memakai urutan yang sama dengan Beban umur kritis (porsi kritis tertinggi).
  const priority = page.locator('.priority-widget');
  await expect(priority).toContainText('L62-BF1');
  await expect(priority.locator('.priority-pill')).toHaveText('Prioritas tertinggi');
  await expect(priority.getByRole('link', { name: 'Buka peta' })).toHaveAttribute('href', /age=1260/);
  await expect(page.getByRole('button', { name: 'Equipment berikutnya' })).toHaveCount(0);
  const rows = page.locator('.activity-row');
  await expect(rows.first()).toContainText('L62-BF1 · 348 bag');
  await expect(rows.first().locator('.badge')).toHaveText('Tanpa WO');
  await expect(rows.nth(1)).toContainText('WO-2026-0001');
  await expect(rows.nth(1).locator('.badge')).toHaveCount(0);
  await expect(rows.nth(1)).toContainText('Pabrikan belum diisi');
  await expect(rows.nth(2).locator('.badge')).toHaveText('Tanpa WO');
  await expect(page.locator('.equipment-card')).toHaveCount(6);
  await expect(page.locator('.equipment-card .distribution-bar-mini')).toHaveCount(6);
  expect(await page.locator('.dashboard-grid').innerText()).not.toMatch(/\d\.\d%/);

  const trigger = page.getByRole('button', { name: 'Buka peta', exact: true });
  await trigger.focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('dialog', { name: 'Buka peta equipment' });
  await expect(menu).toBeVisible();
  await expect(menu.locator('.menu-item')).toHaveCount(6);
  await expect(menu.locator('.menu-item').filter({ hasText: '562-BF1' })).toContainText('1.200 kritis');
  await expect(menu.locator('.menu-item').filter({ hasText: 'L61-BF1' }).locator('.badge')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  healthy = true;
  await page.reload();
  await expect(page.locator('.priority-widget')).toContainText('Umur bag tercatat masih di bawah ambang');
  await expect(page.locator('.unrecorded-banner')).toHaveCount(0);
  await expect(page.locator('.critical-compartments')).toContainText('Tidak ada kompartemen');
});
