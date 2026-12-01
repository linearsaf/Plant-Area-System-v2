import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import {
  saveMaterial,
  saveInventory,
  postMovement,
  materialDetail,
  reconcile,
  closeConsumablesDb,
  getConsumablesDb,
  consumablesSchema,
} from '@plant/consumables-core';
import { importR22Manual } from '../../packages/consumables-core/src/r22-manual-import';
import { AppError, type Identity } from '@plant/contracts';

if (
  process.env.TEST_DATABASE !== '1' ||
  !process.env.CONSUMABLES_DATABASE_URL?.includes('127.0.0.1:13306/plant_consumables')
)
  throw Error('Disposable MySQL only.');

const actor: Identity = {
  id: randomUUID(),
  name: 'R22 manual import test',
  email: 'r22-manual-import@example.test',
  position: '',
  portalAdmin: false,
  mustChangePassword: false,
  grants: [{ appId: 'consumables', role: 'admin' }],
};

const header = 'mmid,description,unit,quantity,sap_unit,pack_size,aliases,reason\n';

test('R22 manual import handles new masters, unlocked unit updates, uncounted rows, existing inventory skip, and idempotent replay', async () => {
  const s = randomUUID().slice(0, 8);
  const existingUnlockedMmid = `M-MAN-UPD-${s}`;
  const existingInvMmid = `M-MAN-SKIP-${s}`;
  const newInitMmid = `M-MAN-NEW-${s}`;
  const newZeroMmid = `M-MAN-ZERO-${s}`;
  const newBlankMmid = `M-MAN-BLANK-${s}`;

  const unlockedId = (
    await saveMaterial(actor, {
      mmid: existingUnlockedMmid,
      description: 'Kawat Las SAP BOX',
      unit: 'BOX',
      sapUnit: 'BOX',
      decimalAllowed: false,
    })
  ).id;

  const existingInvMatId = (
    await saveMaterial(actor, {
      mmid: existingInvMmid,
      description: 'Sudah Ada Di Stok R22',
      unit: 'PCS',
      sapUnit: 'PCS',
      decimalAllowed: false,
    })
  ).id;
  await saveInventory(actor, { materialId: existingInvMatId });
  await postMovement(
    actor,
    'opening',
    { materialId: existingInvMatId, quantity: '99', reason: 'Existing live stock', expectedVersion: 1 },
    randomUUID(),
  );

  const csv =
    header +
    `${existingUnlockedMmid},Kawat Las SAP BOX,KG,45,,,,\n` +
    `${existingInvMmid},Sudah Ada Di Stok R22,EA,10,,,,\n` +
    `${newInitMmid},Material Baru Positif,EA,12,,,"kode lama 99",\n` +
    `${newZeroMmid},Material Baru Nol,SET,0,,,,\n` +
    `${newBlankMmid},Material Baru Kosong,EA,,,,,\n`;

  const dry = await importR22Manual(csv, false);
  assert.equal(dry.applied, false);
  assert.equal(dry.count, 5);
  assert.equal(dry.materialsCreated, 3);
  assert.equal(dry.materialsUnitUpdated, 1);
  assert.equal(dry.inventoryInitialized, 3);
  assert.equal(dry.inventoryUncounted, 1);
  assert.equal(dry.skippedExistingInventory, 1);
  assert.equal((await materialDetail(actor, unlockedId)).stock, null);

  const applied = await importR22Manual(csv, true);
  assert.equal(applied.applied, true);
  assert.equal(applied.replayed, false);
  assert.equal(applied.materialsCreated, 3);
  assert.equal(applied.materialsUnitUpdated, 1);
  assert.equal(applied.inventoryInitialized, 3);
  assert.equal(applied.inventoryUncounted, 1);
  assert.equal(applied.skippedExistingInventory, 1);

  const unlockedAfter = await materialDetail(actor, unlockedId);
  assert.equal(unlockedAfter.material.unit, 'KG');
  assert.equal(unlockedAfter.material.sapUnit, 'BOX');
  assert.equal(unlockedAfter.material.conversionReviewed, false);
  assert.equal(unlockedAfter.material.decimalAllowed, true);
  assert.equal(unlockedAfter.stock?.quantity, '45.000000');
  assert.equal(unlockedAfter.stock?.initialized, true);

  const skippedAfter = await materialDetail(actor, existingInvMatId);
  assert.equal(skippedAfter.material.unit, 'PCS');
  assert.equal(skippedAfter.stock?.quantity, '99.000000');

  const db = getConsumablesDb();
  const [blankMat] = await db
    .select()
    .from(consumablesSchema.materials)
    .where(eq(consumablesSchema.materials.mmid, newBlankMmid));
  assert.ok(blankMat);
  const blankDetail = await materialDetail(actor, blankMat.id);
  assert.equal(blankDetail.stock?.initialized, false);
  assert.equal(blankDetail.stock?.quantity, '0.000000');

  const replay = await importR22Manual(csv, true);
  assert.equal(replay.replayed, true);
  assert.equal(replay.applied, false);

  assert.deepEqual((await reconcile(actor)).items, []);

  const inactiveMmid = `M-MAN-INACTIVE-${s}`;
  const inactiveId = (
    await saveMaterial(actor, {
      mmid: inactiveMmid,
      description: 'Nonaktif sebelum impor',
      unit: 'EA',
      sapUnit: 'EA',
      decimalAllowed: false,
    })
  ).id;
  await saveMaterial(
    actor,
    {
      mmid: inactiveMmid,
      description: 'Nonaktif sebelum impor',
      unit: 'EA',
      sapUnit: 'EA',
      active: false,
      version: 1,
    },
    inactiveId,
  );
  const [newInitMat] = await db
    .select()
    .from(consumablesSchema.materials)
    .where(eq(consumablesSchema.materials.mmid, newInitMmid));
  assert.equal(newInitMat?.aliases, 'kode lama 99');

  await assert.rejects(
    importR22Manual(header + `${inactiveMmid},Nonaktif sebelum impor,EA,5,,,,\n`, false),
    (e) => e instanceof AppError && e.status === 409,
  );
});

after(closeConsumablesDb);
