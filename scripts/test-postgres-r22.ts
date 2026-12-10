import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type mysql from 'mysql2/promise';
import type pg from 'pg';
import {
  consumablesYoloRunUtility,
  createDocument,
  listDocuments,
  listInventory,
  listMovements,
  postMovement,
  reconcile,
  saveMaterial,
  searchMaterials,
  stockDashboard,
} from '@plant/consumables-core';
import { importCatalog } from '@plant/consumables-core/import';
import { importR22Manual } from '@plant/consumables-core/r22-manual-import';
import { canonicalDocumentPayload, databaseErrorCode, type Identity } from '@plant/contracts';
import { importNaming } from '../packages/consumables-core/src/naming';
import { R22_ROOM_ID } from '../packages/consumables-core/src/room';

const year = new Date(Date.now() + 7 * 3_600_000).getUTCFullYear();
const materialId = 'mat-fixture';
const inventoryId = 'inv-fixture';
const documentId = 'doc-fixture';
const historicalNumber = `R22-CO-${year}-000123`;
const historicalKey = 'r22-migrated-order';
const originalOrder = {
  hec: '452-BU1',
  wo: 'WO-R22-fixture',
  note: '',
  lines: [{ materialId, quantity: '1.000000' }],
};

export async function seedR22Fixture(source: mysql.Connection) {
  const openingTime = `${year}-03-31 16:59:59.999`;
  const documentTime = `${year}-03-31 17:00:00.000`;
  const description = 'Café 100%_ fixture';
  await source.query(
    'INSERT INTO plant_consumables.materials (id,mmid,description,common_name,unit,sap_unit,category,mrp_type,critical,created_at,updated_at,pack_size) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    [
      materialId,
      '00017',
      description,
      '',
      'kg',
      'kg',
      'fixture',
      '',
      1,
      openingTime,
      openingTime,
      '999999999999.123456',
    ],
  );
  await source.query(
    'INSERT INTO plant_consumables.inventory (id,material_id,location_id,rack,quantity,initialized,version) VALUES (?,?,?,?,?,1,7)',
    [inventoryId, materialId, R22_ROOM_ID, 'QA-RACK', '12.500001'],
  );
  await source.query(
    'INSERT INTO plant_consumables.stock_documents (id,number,type,location_id,location_name,hec,wo,channel,requester_name,actor_id,actor_name,line_count,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    [
      documentId,
      historicalNumber,
      'consume',
      R22_ROOM_ID,
      'R22',
      originalOrder.hec,
      originalOrder.wo,
      'self',
      'Café',
      'user-fixture',
      'Café',
      1,
      documentTime,
    ],
  );
  const movement = [inventoryId, materialId, R22_ROOM_ID, '00017', description, 'kg', 'R22'];
  await source.query(
    'INSERT INTO plant_consumables.stock_movements (id,document_id,line_no,inventory_id,material_id,location_id,mmid,description,unit,location_name,type,quantity,balance_after,reference,wo,job,reason,actor_id,actor_name,created_at) VALUES ?',
    [
      [
        [
          'opening-fixture',
          null,
          null,
          ...movement,
          'opening',
          '13.500001',
          '13.500001',
          '',
          '',
          '',
          'count',
          'user-fixture',
          'Café',
          openingTime,
        ],
        [
          'issue-fixture',
          documentId,
          1,
          ...movement,
          'issue',
          '-1.000000',
          '12.500001',
          '',
          originalOrder.wo,
          originalOrder.hec,
          '',
          'user-fixture',
          'Café',
          documentTime,
        ],
      ],
    ],
  );
  await source.query(
    "INSERT INTO plant_consumables.stock_document_sequences (`type`,`year`,`last_value`) VALUES ('consume',?,123)",
    [year],
  );
  const hash = createHash('sha256')
    .update(canonicalDocumentPayload({ type: 'consume', ...originalOrder, locationId: R22_ROOM_ID }))
    .digest('hex');
  await source.query(
    'INSERT INTO plant_consumables.stock_idempotency (id,actor_id,request_key,payload_hash,document_id) VALUES (?,?,?,?,?)',
    ['idem-r22-fixture', 'user-fixture', historicalKey, hash, documentId],
  );
}

export async function checkR22Runtime(actor: Identity, owner: pg.Client) {
  const stock = async () => (await listInventory(actor, new URLSearchParams({ materialId }))).items[0];
  assert.equal((await stock()).quantity, '12.500001');
  const found = await searchMaterials(actor, new URLSearchParams({ q: 'CAFE 100%_' }));
  assert.equal(found.items[0].inventoryId, inventoryId);
  assert.equal(found.items[0].initialized, true);
  assert.deepEqual((await reconcile(actor)).items, []);

  const dashboard = await stockDashboard(actor, year);
  assert.equal(dashboard.series[0].opening, 1);
  assert.equal(dashboard.series[1].consume, 1);
  const april = await listDocuments(
    actor,
    new URLSearchParams({ from: `${year}-04-01`, to: `${year}-04-01` }),
  );
  assert.equal(april.items[0].number, historicalNumber);
  assert.equal(april.items[0].createdAt, `${year}-03-31T17:00:00.000Z`);
  const history = await listMovements(actor, new URLSearchParams({ limit: '1' }));
  assert.equal(history.items[0].quantity, '-1.000000');
  assert.ok(history.nextCursor);
  const older = await listMovements(actor, new URLSearchParams({ limit: '1', cursor: history.nextCursor }));
  assert.equal(older.items[0].type, 'opening');
  const replay = await createDocument(actor, 'consume', originalOrder, historicalKey);
  assert.equal(replay.replayed, true);
  assert.equal(replay.document.number, historicalNumber);

  const newOrder = { ...originalOrder, lines: [{ materialId, quantity: '0.000001' }] };
  const newKey = 'r22-rollback-and-retry';
  await owner.query(
    "ALTER TABLE consumables_audit ADD CONSTRAINT test_r22_audit_failure CHECK (action <> 'document.consume')",
  );
  try {
    await assert.rejects(
      createDocument(actor, 'consume', newOrder, newKey),
      (error) => databaseErrorCode(error) === '23514',
    );
    assert.equal((await stock()).quantity, '12.500001');
    assert.deepEqual((await reconcile(actor)).items, []);
    const counter = await owner.query(
      'SELECT last_value FROM stock_document_sequences WHERE type=$1 AND year=$2',
      ['consume', year],
    );
    assert.equal(counter.rows[0].last_value, 123);
  } finally {
    await owner.query('ALTER TABLE consumables_audit DROP CONSTRAINT test_r22_audit_failure');
  }
  const attempts = await Promise.all([1, 2].map(() => createDocument(actor, 'consume', newOrder, newKey)));
  assert.deepEqual(attempts.map((value) => value.replayed).sort(), [false, true]);
  assert.ok(attempts.every((value) => value.document.number === `R22-CO-${year}-000124`));
  assert.equal(attempts[0].lines[0].balanceAfter, '12.500000');
  await assert.rejects(createDocument(actor, 'consume', originalOrder, newKey), { status: 409 });

  await createDocument(
    actor,
    'return',
    { ...newOrder, lines: [{ materialId, quantity: '0.000005' }] },
    'r22-return-test',
  );
  const correction = {
    materialId,
    quantity: '12.500004',
    reason: 'QA count',
    expectedVersion: (await stock()).inventoryVersion,
  };
  const adjusted = await postMovement(actor, 'adjustment', correction, 'r22-adjust-test');
  assert.equal(adjusted.movement.quantity, '-0.000001');
  await assert.rejects(postMovement(actor, 'adjustment', correction, 'r22-stale-adjust'), { status: 409 });

  const packed = await saveMaterial(actor, {
    mmid: 'R22-QA-PACK',
    description: 'Pack fixture',
    unit: 'PCS',
    sapUnit: 'BOX',
    packSize: '12',
    decimalAllowed: false,
  });
  const catalog = await searchMaterials(actor, new URLSearchParams({ q: 'R22-QA-PACK' }), true);
  assert.equal(catalog.items[0].inventoryId, null);
  assert.equal(catalog.items[0].quantity, '0.000000');
  const received = await createDocument(
    actor,
    'picklist',
    {
      reservationNo: 'QA-R22-1',
      wo: 'QA-WO-1',
      costCenter: '40420',
      requiredDate: `${year}-04-01`,
      lines: [{ materialId: packed.id, sapQuantity: '2' }],
    },
    'r22-picklist-test',
  );
  assert.equal(received.document.requiredDate, `${year}-04-01`);
  assert.equal(received.lines[0].sapQuantity, '2.000000');
  assert.equal(received.lines[0].quantity, '24.000000');

  const csv =
    'mmid,description,unit,quantity,sap_unit,pack_size,aliases,reason\nR22-QA-IMPORT,Manual fixture,KG,1.000001,KG,,QA,Fixture count';
  assert.equal((await importR22Manual(csv)).applied, false);
  assert.equal((await importR22Manual(csv, true)).inventoryInitialized, 1);
  assert.equal((await importR22Manual(csv, true)).replayed, true);
  const catalogJson = JSON.stringify({
    batch: 'r22-qa-catalog',
    rows: [['R22-QA-CATALOG', 'Catalog fixture', '', 'kg', '', 0, `${year}-04-01`, 0, 0, 'Fixture']],
  });
  const imported = await Promise.all([importCatalog(catalogJson, true), importCatalog(catalogJson, true)]);
  assert.deepEqual(imported.map((result) => result.replayed).sort(), [false, true]);
  const naming =
    'mmid,common_name,aliases,unit,sap_unit,pack_size,decimal_allowed\nR22-QA-CATALOG,Catalog QA,Fixture,,,,';
  assert.equal((await importNaming(naming, true)).applied, true);
  assert.equal((await importNaming(naming, true)).replayed, true);
  assert.equal((await stock()).quantity, '12.500004');
  assert.deepEqual((await reconcile(actor)).items, []);
  await consumablesYoloRunUtility(actor, 'reset-document-sequences');
  assert.equal(
    (
      await owner.query("SELECT last_value FROM stock_document_sequences WHERE type='consume' AND year=$1", [
        year,
      ])
    ).rows[0].last_value,
    124,
  );
  console.log(
    JSON.stringify({
      event: 'postgres.r22.runtime.test.passed',
      ledgerDifferences: 0,
      continuedSequence: 124,
    }),
  );
}
