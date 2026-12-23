import { test, expect, request as requests, type APIRequestContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { getConsumablesDb, closeConsumablesDb } from '@plant/consumables-core';
import * as s from '@plant/consumables-core/schema';
import {
  createUser,
  updateUserAccess,
  setAppGrant,
  setGrant,
  setApplicationStatus,
  changePassword,
  closeAuthDb,
  getAuthDb,
  authSchema,
} from '@plant/auth-core';
import { canManageApplicationStatus, isYoloAdmin, parseYoloAdmins, type Identity } from '@plant/contracts';
const suffix = randomUUID().slice(0, 8),
  email = `r22-browser-${suffix}@example.test`,
  password = 'R22-browser-password-2026',
  temporary = 'R22-temporary-password-2026';
const admin: Identity = {
  id: randomUUID(),
  name: 'R22 Browser',
  email,
  position: '',
  portalAdmin: true,
  mustChangePassword: false,
  grants: [],
};
let client: APIRequestContext, userId: string, materialId: string;
const mmid = 'R22-BROWSER-' + suffix,
  roleUsers: string[] = [],
  materials: string[] = [];
async function post(c: APIRequestContext, path: string, data: unknown, key?: string) {
  return c.post(path, {
    data,
    headers: { origin: process.env.PUBLIC_ORIGIN!, ...(key ? { 'Idempotency-Key': key } : {}) },
  });
}
async function save(path: string, data: unknown, key?: string) {
  const r = await post(client, path, data, key);
  expect(r.ok(), await r.text()).toBeTruthy();
  return r.json();
}
async function login(page: Page) {
  await page.goto('/auth/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: /^Masuk/ }).click();
  await page.waitForURL((u) => u.pathname === '/');
}
test.beforeAll(async () => {
  userId = (await createUser(admin, { name: admin.name, email, password: temporary })).id;
  await updateUserAccess(admin, userId, { active: true, portalAdmin: true });
  await setAppGrant(admin, userId, 'consumables', { appId: 'consumables', role: 'admin' });
  await setGrant(admin, userId, { appId: 'bag-filter', role: 'viewer', equipment: ['L61-BF1'] });
  await changePassword({ ...admin, id: userId }, temporary, password);
  await closeAuthDb();
  client = await requests.newContext({ baseURL: process.env.PUBLIC_ORIGIN, ignoreHTTPSErrors: true });
  expect((await post(client, '/auth/api/sign-in/email', { email, password })).ok()).toBeTruthy();
  const generatedMaterialId = (
    await save('/consumables/api/materials', {
      mmid,
      description: 'Browser synthetic SAP',
      commonName: 'Browser baut',
      aliases: 'bolt, fastener',
      unit: 'PCS',
      sapUnit: 'SET',
      packSize: '50',
      category: 'Synthetic',
      decimalAllowed: false,
    })
  ).id;
  // Reproduce pre-existing development IDs through the real browser/API workflow.
  materialId = 'mat-' + suffix;
  await getConsumablesDb()
    .update(s.materials)
    .set({ id: materialId })
    .where(eq(s.materials.id, generatedMaterialId));
  materials.push(materialId);
  await save('/consumables/api/inventory', { materialId });
});
test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
});
test.afterAll(async () => {
  const ids = [userId, ...roleUsers].filter(Boolean);
  try {
    await getConsumablesDb().transaction(async (tx) => {
      if (ids.length) {
        await tx.delete(s.idempotency).where(inArray(s.idempotency.actorId, ids));
        await tx.delete(s.audit).where(inArray(s.audit.actorId, ids));
      }
      if (materials.length) {
        await tx.delete(s.movements).where(inArray(s.movements.materialId, materials));
        await tx.delete(s.inventory).where(inArray(s.inventory.materialId, materials));
        await tx.delete(s.materials).where(inArray(s.materials.id, materials));
      }
      if (ids.length) await tx.delete(s.documents).where(inArray(s.documents.actorId, ids));
    });
    if (ids.length)
      await getAuthDb().transaction(async (tx) => {
        await tx.delete(authSchema.session).where(inArray(authSchema.session.userId, ids));
        await tx.delete(authSchema.account).where(inArray(authSchema.account.userId, ids));
        await tx.delete(authSchema.grants).where(inArray(authSchema.grants.userId, ids));
        await tx.delete(authSchema.user).where(inArray(authSchema.user.id, ids));
        await tx.delete(authSchema.audit).where(inArray(authSchema.audit.actorId, [admin.id, ...ids]));
      });
  } finally {
    await client?.dispose();
    await Promise.all([closeAuthDb(), closeConsumablesDb()]);
  }
});
test('single R22 stock: opening, persistent Consume/Return carts, print, correction and cross-app SSO', async ({
  page,
}) => {
  test.setTimeout(150000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await login(page);
  await expect(page.getByRole('link', { name: 'Buka Consumable Room', exact: true })).toBeVisible();
  await page.goto('/consumables/manage');
  await expect(page.getByRole('button', { name: 'Stok & saldo awal', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.getByRole('searchbox', { name: 'Cari stok R22' }).fill(mmid);
  await page.locator('.stock-table-row').filter({ hasText: mmid }).click();
  const openSheet = page.getByRole('dialog', { name: new RegExp(mmid) });
  await expect(openSheet).toBeVisible();
  await openSheet.getByLabel('Jumlah fisik', { exact: true }).fill('10');
  await openSheet.getByLabel('Alasan / keterangan hitung fisik').fill('Browser count');
  await openSheet.getByRole('button', { name: 'Simpan saldo awal', exact: true }).click();
  await page.getByRole('button', { name: 'Simpan Saldo awal', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Saldo awal tersimpan');
  // Location-scoped drafts are not mixed into the new cart.
  await page.evaluate(
    ({ userId }) =>
      sessionStorage.setItem(
        `r22-cart:${userId}:consume:legacy-location`,
        JSON.stringify({ hec: '999-OLD', lines: [] }),
      ),
    { userId },
  );
  await page.goto('/consumables/consume');
  await expect(page.getByRole('switch', { name: 'Catat untuk pengguna lain', exact: true })).toBeChecked();
  await page.getByLabel('Nama peminta', { exact: true }).fill('Operator Lapangan');
  await page.getByLabel('HAC/SAC / Lokasi fungsional').fill('tq.452-bu1');
  await page.getByRole('combobox', { name: /Cari material/ }).fill(mmid);
  const modal = page.getByRole('dialog', { name: 'Tambah jumlah material' });
  await expect(modal).toBeVisible();
  await modal.getByLabel('Jumlah (PCS)', { exact: true }).fill('3');
  await page.screenshot({ path: '.test-runtime/r22-quantity-modal-1440.png', fullPage: true });
  await modal.getByRole('button', { name: 'Tambah ke keranjang' }).click();
  await expect(modal).toBeHidden();
  await page.getByLabel('Nomor WO (opsional)').fill('R22-BROWSER-WO');
  await expect
    .poll(() =>
      page.evaluate(
        (key) => JSON.parse(sessionStorage.getItem(key) || '{}').wo,
        `r22-cart:${userId}:consume`,
      ),
    )
    .toBe('R22-BROWSER-WO');
  await page.reload();
  await expect(page.getByLabel('HAC/SAC / Lokasi fungsional')).toHaveValue('452-BU1');
  await expect(page.locator('.r22-cart-table')).toContainText(mmid);
  const themeToggle = page.getByRole('button', { name: 'Tema gelap', exact: true });
  if ((await themeToggle.getAttribute('aria-pressed')) !== 'true') await themeToggle.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByLabel('Nomor WO (opsional)')).toHaveValue('R22-BROWSER-WO');
  await page.screenshot({ path: '.test-runtime/r22-consume-1440.png', fullPage: true });
  // Inline cart validation blocks confirmation modal when edited quantity exceeds available stock.
  const qtyInput = page.locator('.r22-cart-row').first().locator('input');
  await qtyInput.fill('999');
  await page.getByRole('button', { name: /Simpan order/ }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(qtyInput).toHaveAttribute('aria-invalid', 'true');
  await qtyInput.fill('3');
  await expect(qtyInput).toHaveAttribute('aria-invalid', 'false');
  await page.getByRole('button', { name: /Simpan order/ }).click();
  const confirmDialog = page.getByRole('dialog', { name: 'Konfirmasi Consume Order', exact: true });
  await expect(confirmDialog).toContainText('HAC/SAC 452-BU1');
  await expect(confirmDialog).toContainText(mmid);
  await confirmDialog.getByRole('button', { name: 'Finalisasi Pemakaian', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Consume Order tersimpan');
  await expect(page.locator('.r22-success')).toContainText('HAC/SAC 452-BU1');
  await page.getByRole('link', { name: 'Buka bukti transaksi' }).click();
  // The receipt is a full page load; React may briefly keep a hidden streamed copy, so target the visible one.
  const receipt = page.locator('.r22-receipt').visible();
  await expect(receipt).toContainText('452-BU1');
  await expect(receipt.locator('dt')).toContainText(['HAC/SAC / Lokasi fungsional']);
  await expect(receipt.locator('dt').filter({ hasText: /^Lokasi$/ })).toHaveCount(0);
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.shell:not(.shell-skeleton) .sidebar').visible()).toHaveCount(0);
  await page.screenshot({ path: '.test-runtime/r22-receipt-print.png', fullPage: true });
  await page.pdf({ path: '.test-runtime/r22-consume-print.pdf', format: 'A4' });
  await page.emulateMedia({ media: 'screen' });
  await page.goto(`/consumables/return?material=${materialId}`);
  await expect(modal).toBeVisible();
  await modal.getByLabel('Jumlah (PCS)', { exact: true }).fill('2');
  await modal.getByRole('button', { name: 'Tambah ke keranjang' }).click();
  await expect(modal).toBeHidden();
  await page.getByLabel('HAC/SAC / Lokasi fungsional').fill('452-BU1');
  await page.getByRole('button', { name: /Simpan order/ }).click();
  await page.getByRole('button', { name: 'Finalisasi Pengembalian', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Return Order tersimpan');
  expect((await (await client.get('/consumables/api/materials/' + materialId)).json()).stock.quantity).toBe(
    '9.000000',
  );
  await page.goto('/consumables/history');
  await page.getByRole('searchbox', { name: 'Cari dokumen' }).fill('R22-BROWSER-WO');
  await page
    .locator('.r22-documents-list .stock-table-row')
    .filter({ hasText: 'R22-BROWSER-WO' })
    .first()
    .click();
  await expect(page.getByRole('dialog')).toContainText('R22-BROWSER-WO');
  await expect(page.getByRole('dialog').locator('dt')).toContainText(['HAC/SAC']);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.goto('/consumables/manage');
  await page.getByRole('searchbox', { name: 'Cari stok R22' }).fill(mmid);
  await page.locator('.stock-table-row').filter({ hasText: mmid }).click();
  const editSheet = page.getByRole('dialog', { name: new RegExp(mmid) });
  await expect(editSheet).toBeVisible();
  await editSheet.getByRole('tab', { name: 'Koreksi saldo', exact: true }).click();
  await editSheet.getByLabel('Jumlah fisik', { exact: true }).fill('8');
  await expect(editSheet.locator('.stock-preview')).toContainText('-1 PCS');
  await editSheet.getByLabel('Alasan / keterangan hitung fisik').fill('Recount');
  await editSheet.getByRole('button', { name: 'Simpan koreksi', exact: true }).click();
  await page.getByRole('button', { name: 'Simpan Koreksi', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Koreksi tersimpan');
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => localStorage.setItem('plant-ui-theme', t), theme);
    await page.goto('/consumables/stock');
    await page.getByRole('searchbox', { name: 'Cari stok R22' }).fill(mmid);
    await expect(page.locator('.stock-table-row').filter({ hasText: mmid })).toContainText('8');
    await page.screenshot({ path: `.test-runtime/r22-stock-${theme}-1440.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ['', '/stock', '/consume', '/return', '/picklist', '/history', '/manage', '/audit']) {
    await page.goto('/consumables' + path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      path,
    ).toBeTruthy();
  }
  await page.screenshot({ path: '.test-runtime/r22-mobile-390.png', fullPage: true });
  await page.goto('/bag-filter/equipment/l61-bf1');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('L61');
  await page.goto('/');
  expect(page.url()).not.toContain('/auth/login');
  expect(errors).toEqual([]);
});
test('20-line SAP picklist, retry and K3 auto enrollment use the single room', async ({ page }) => {
  test.setTimeout(150000);
  const lines = [];
  for (let i = 0; i < 20; i++) {
    const id = (
      await save('/consumables/api/materials', {
        mmid: `PICK-${suffix}-${i}`,
        description: `Synthetic picklist ${i}`,
        commonName: `Baut ${i}`,
        unit: 'PCS',
        sapUnit: 'SET',
        packSize: '2',
        category: 'Synthetic',
      })
    ).id;
    materials.push(id);
    lines.push({ materialId: id, sapQuantity: '3', materialVersion: 1 });
  }
  await page.context().addCookies((await client.storageState()).cookies);
  await page.goto('/consumables/picklist');
  // Add all lines through the accessible catalog search, preserving real API responses.
  await expect(page.getByLabel('Nomor reservasi')).toHaveCount(0);
  await expect(page.getByLabel(/Nomor equipment/)).toHaveCount(0);
  await page.getByLabel('Nomor WO', { exact: true }).fill('WO-' + suffix);
  for (let i = 0; i < 20; i++) {
    await page.getByRole('combobox', { name: /Cari material/ }).fill(`PICK-${suffix}-${i}`);
    await expect(page.locator('[data-r22-quantity]')).toHaveCount(i + 1);
    await page.locator('[data-r22-quantity]').nth(i).fill('3');
  }
  await page.reload();
  await expect(page.locator('[data-r22-quantity]')).toHaveCount(20);
  await page.screenshot({ path: '.test-runtime/r22-picklist-1440.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
  await page.screenshot({ path: '.test-runtime/r22-picklist-390.png', fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  const costCenter = page.getByRole('combobox', { name: /^Cost Center\b/ });
  await expect(costCenter).toHaveAttribute('aria-required', 'true');
  await page.getByRole('button', { name: /Terima Picklist/ }).click();
  await expect(costCenter).toBeFocused();
  await expect(page.locator('.r22-picklist .notice[role="alert"]')).toHaveText('Cost Center wajib diisi.');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await costCenter.click();
  await page.getByRole('textbox', { name: 'Cari opsi' }).fill('40420');
  await page.getByRole('option', { name: /40420 · TQ2-Clinker Production/ }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: /Terima Picklist/ }).click();
  await page.getByRole('button', { name: 'Terima ke Stok R22', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Penerimaan Picklist tersimpan');
  const idempotency = randomUUID(),
    body = { wo: 'WO-' + suffix, costCenter: '40420', lines };
  const { costCenter: _, ...missingCostCenter } = body;
  for (const invalid of [missingCostCenter, { ...body, costCenter: '   ' }]) {
    const rejected = await post(client, '/consumables/api/picklist-receipts', invalid, idempotency);
    expect(rejected.status()).toBe(400);
  }
  const first = await save('/consumables/api/picklist-receipts', body, idempotency),
    second = await save('/consumables/api/picklist-receipts', body, idempotency);
  expect(first.document.id).toBe(second.document.id);
  expect(first.document.costCenter).toBe('40420');
  expect(second.replayed).toBeTruthy();
  const d = await (await client.get('/consumables/api/materials/' + lines[0].materialId)).json();
  expect(d.stock.quantity).toBe('12.000000');
  expect(d.stock.rack).toBe('');
  expect(d.stock.initialized).toBe(true);
});
test('gateway, four roles, role-only grant, rejected location fields, revocation and disabled apps', async ({
  request,
}) => {
  test.setTimeout(120000);
  const d = await (await client.get('/consumables/api/materials/' + materialId)).json();
  if (!d.stock.initialized)
    await save(
      '/consumables/api/opening-balances',
      { materialId, quantity: '10', reason: 'Role count', expectedVersion: 1 },
      randomUUID(),
    );
  for (const path of [
    '/consumables/internal/locations',
    '/consumables/%69nternal/locations',
    '/_verify_consumables',
    '/consumables/health/ready',
  ])
    expect((await request.get(path)).status()).toBe(404);
  expect(
    (
      await request.get('/consumables/api/inventory', {
        headers: { 'x-user-role': 'admin', 'x-user-id': userId, 'x-plant-service-token': 'forged' },
      })
    ).status(),
  ).toBe(401);
  expect((await client.get('/consumables/api/locations')).status()).toBe(410);
  expect((await client.get('/consumables/api/locations/' + randomUUID())).status()).toBe(410);
  expect((await client.get('/api/admin/applications/consumables/locations')).status()).toBe(404);
  for (const role of ['viewer', 'operator', 'storekeeper', 'admin'] as const) {
    const userEmail = `r22-${role}-${randomUUID()}@example.test`,
      id = (await save('/api/admin/users', { name: 'R22 ' + role, email: userEmail, password: temporary }))
        .id;
    roleUsers.push(id);
    await save(`/api/admin/users/${id}/grants/consumables`, { grant: { appId: 'consumables', role } });
    const c = await requests.newContext({ baseURL: process.env.PUBLIC_ORIGIN, ignoreHTTPSErrors: true });
    try {
      expect((await post(c, '/auth/api/sign-in/email', { email: userEmail, password: temporary })).status()).toBe(200);
      expect(
        (await post(c, '/auth/manage/password', { currentPassword: temporary, newPassword: password })).status(),
      ).toBe(200);
      expect((await post(c, '/auth/api/sign-in/email', { email: userEmail, password })).status()).toBe(200);
      expect((await c.get('/consumables/api/inventory?locationId=' + randomUUID())).status()).toBe(400);
      expect((await c.get('/consumables/api/audit')).status()).toBe(role === 'admin' ? 200 : 403);
      expect((await (await c.get('/consumables/api/materials/' + materialId)).json()).stock.inventoryId).toBe(
        d.stock.inventoryId,
      );
      const body = { hec: '452-BU1', lines: [{ materialId, quantity: '1' }] };
      expect(
        (
          await post(
            c,
            '/consumables/api/consume-orders',
            { ...body, locationId: randomUUID() },
            randomUUID(),
          )
        ).status(),
      ).toBe(role === 'viewer' ? 403 : 400);
      const consume = await post(c, '/consumables/api/consume-orders', body, randomUUID());
      expect(consume.status()).toBe(role === 'viewer' ? 403 : 201);
      if (role !== 'viewer') expect((await consume.json()).document.actorId).toBe(id);
      const ret = await post(c, '/consumables/api/return-orders', body, randomUUID());
      expect(ret.status()).toBe(role === 'viewer' ? 403 : 201);
      expect(
        (
          await post(
            c,
            '/consumables/api/picklist-receipts',
            {
              reservationNo: 'ROLE',
              wo: 'ROLE',
              costCenter: '40420',
              lines: [{ materialId, quantity: '1' }],
            },
            randomUUID(),
          )
        ).status(),
      ).toBe(['storekeeper', 'admin'].includes(role) ? 201 : 403);
      expect((await post(c, '/consumables/api/receipts', {}, randomUUID())).status()).toBe(410);
      await save(`/api/admin/users/${id}/grants/consumables`, { grant: null });
      expect((await c.get('/consumables/api/inventory')).status()).toBe(403);
    } finally {
      await c.dispose();
    }
  }
  if (
    canManageApplicationStatus(admin, {
      yoloAdminEmails: process.env.YOLO_ADMIN_EMAILS,
      allowPortalAdmin: process.env.ALLOW_PORTAL_ADMIN_APP_STATUS,
    })
  ) {
    await save('/api/admin/applications/consumables', { status: 'disabled' });
    try {
      // YOLO admin bypasses disabled status across all apps; non-YOLO portalAdmin receives 403.
      const expectedStatus = isYoloAdmin(admin, process.env.YOLO_ADMIN_EMAILS) ? 200 : 403;
      expect((await client.get('/consumables/api/inventory')).status()).toBe(expectedStatus);
    } finally {
      await save('/api/admin/applications/consumables', { status: 'active' });
    }
  } else {
    expect((await post(client, '/api/admin/applications/consumables', { status: 'disabled' })).status()).toBe(
      403,
    );
    const configured = parseYoloAdmins(process.env.YOLO_ADMIN_EMAILS)[0];
    if (configured) {
      const appActor = { ...admin, email: configured };
      await setApplicationStatus(appActor, 'consumables', 'disabled');
      try {
        expect((await client.get('/consumables/api/inventory')).status()).toBe(403);
      } finally {
        await setApplicationStatus(appActor, 'consumables', 'active');
      }
    }
  }
});

test('Simpan order accepts a persisted non-UUID material alongside a new UUID material', async ({
  page,
  context,
}) => {
  const newMaterial = await save('/consumables/api/materials', {
    mmid: 'R22-UUID-' + suffix,
    description: 'UUID regression material',
    unit: 'PCS',
    category: 'Synthetic',
    decimalAllowed: false,
  });
  materials.push(newMaterial.id);
  await save('/consumables/api/inventory', { materialId: newMaterial.id });
  const ids = [materialId, newMaterial.id],
    before: string[] = [];
  for (const id of ids) {
    let detail = await (await client.get('/consumables/api/materials/' + id)).json();
    if (!detail.stock.initialized) {
      await save(
        '/consumables/api/opening-balances',
        { materialId: id, quantity: '150', reason: 'Identifier regression', expectedVersion: 1 },
        randomUUID(),
      );
      detail = await (await client.get('/consumables/api/materials/' + id)).json();
    }
    before.push(detail.stock.quantity);
  }
  await context.addCookies((await client.storageState()).cookies);
  for (const id of ids) {
    await page.goto('/consumables/consume?material=' + encodeURIComponent(id));
    const dialog = page.getByRole('dialog', { name: 'Tambah jumlah material' });
    await dialog.getByLabel('Jumlah (PCS)', { exact: true }).fill('1');
    await dialog.getByRole('button', { name: 'Tambah ke keranjang' }).click();
    await expect(dialog).toBeHidden();
  }
  await page.getByLabel('HAC/SAC / Lokasi fungsional').fill('361-CV1');
  await page.getByLabel('Nomor WO (opsional)').fill('32141');
  await page.getByLabel('Keterangan / deskripsi pekerjaan (opsional)').fill('Ganti bearing');
  await page.getByLabel('Nama peminta', { exact: true }).fill('Teknisi Lapangan');
  await expect(page.locator('.r22-cart-table .r22-cart-row')).toHaveCount(2);
  await page.getByRole('button', { name: 'Simpan order', exact: true }).click();
  const response = page.waitForResponse(
    (r) => r.url().endsWith('/consumables/api/consume-orders') && r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Finalisasi Pemakaian', exact: true }).click();
  const saved = await response;
  expect(saved.status(), await saved.text()).toBe(201);
  await expect(page.getByRole('status')).toContainText('Consume Order tersimpan');
  const result = await saved.json();
  expect(result.lines.map((l: { materialId: string }) => l.materialId).sort()).toEqual([...ids].sort());
  for (const [i, id] of ids.entries()) {
    const detail = await (await client.get('/consumables/api/materials/' + id)).json();
    expect(detail.stock.quantity).toBe((Number(before[i]) - 1).toFixed(6));
  }
});
