import test from 'node:test';
import assert from 'node:assert/strict';
import { R22_ROOM_ID } from '../../packages/consumables-core/src/room';
import { toMaterialSearchDoc, toStockDocumentSearchDoc } from '../../packages/consumables-core/src/search';

test('toMaterialSearchDoc omits volatile quantity and sets inventory flags', () => {
  const doc = toMaterialSearchDoc({
    id: 'mat-1',
    mmid: '10045678',
    commonName: 'Bearing 6205',
    aliases: 'Laher 6205',
    description: 'DEEP GROOVE BALL BEARING',
    category: 'Mechanical',
    rack: 'A1-02',
    active: true,
    critical: true,
    inventoryActive: true,
    inStock: true,
  });
  assert.equal('quantity' in doc, false);
  assert.equal(doc.inStock, true);
  assert.equal(doc.inventoryActive, true);
  assert.equal(doc.mmid, '10045678');

  const stockDoc = toStockDocumentSearchDoc({
    id: 'doc-1',
    number: 'R22-CON-2026-000001',
    type: 'consume',
    locationId: R22_ROOM_ID,
    hec: '561-BF1',
    wo: 'WO-100',
    reservationNo: '',
    costCenter: '',
    requesterName: 'Budi',
    actorName: 'Kasir',
    note: 'Ganti bearing',
    lineCount: 2,
    createdAt: new Date('2026-12-15T01:00:00.000Z'),
  });
  assert.equal(stockDoc.createdAtMs, Date.parse('2026-12-15T01:00:00.000Z'));
  assert.equal(stockDoc.locationId, '00000000-0000-4000-8000-000000000022');
});
