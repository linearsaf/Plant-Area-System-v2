import test from 'node:test';
import assert from 'node:assert/strict';
import { AppError } from '@plant/contracts';
import {
  buildGlobalSearchQueries,
  clampSearchLimit,
  parseGlobalSearchScope,
} from '../../apps/portal/app/api/search/helpers';

test('buildGlobalSearchQueries includes only indexes authorized for actor grants', () => {
  const actor = {
    id: 'u-1',
    name: 'Operator',
    email: 'op@example.test',
    position: 'Operator',
    portalAdmin: false,
    mustChangePassword: false,
    grants: [{ appId: 'consumables' as const, role: 'operator' as const }],
  };
  const queries = buildGlobalSearchQueries(actor, 'bearing');
  assert.deepEqual(
    queries.map((q) => q.indexUid),
    ['consumables_materials', 'consumables_documents'],
  );
  assert.equal(queries[1]?.filter, 'locationId = "00000000-0000-4000-8000-000000000022"');

  const drawingsViewer = {
    ...actor,
    grants: [{ appId: 'drawings' as const, role: 'viewer' as const }],
  };
  const dQueries = buildGlobalSearchQueries(drawingsViewer, '561-BF1');
  assert.deepEqual(
    dQueries.map((q) => q.indexUid),
    ['drawings', 'drawings_requests'],
  );
  assert.equal(dQueries[0]?.filter, 'voided = false AND hasReleased = true');
  assert.ok(dQueries[0]?.attributesToRetrieve?.includes('otherHacs'));
  assert.ok(dQueries[0]?.attributesToRetrieve?.includes('disciplineName'));
  assert.equal(dQueries[1]?.filter, 'requesterId = "u-1"');
  assert.ok(queries[0]?.attributesToRetrieve?.includes('aliases'));
  assert.ok(queries[0]?.attributesToRetrieve?.includes('rack'));
  assert.ok(queries[1]?.attributesToRetrieve?.includes('wo'));
  assert.ok(queries[1]?.attributesToRetrieve?.includes('reservationNo'));
});

test('buildGlobalSearchQueries respects single-index scope, limit clamping, and RBAC denial', () => {
  const full = {
    id: 'u-full',
    name: 'Full',
    email: 'full@example.test',
    position: 'Lead',
    portalAdmin: false,
    mustChangePassword: false,
    grants: [
      { appId: 'consumables' as const, role: 'operator' as const },
      { appId: 'drawings' as const, role: 'leader' as const },
    ],
  };

  const mat = buildGlobalSearchQueries(full, 'bearing', { scope: 'material' });
  assert.deepEqual(
    mat.map((q) => q.indexUid),
    ['consumables_materials'],
  );
  assert.equal(mat[0]?.filter, 'inStock = true AND inventoryActive = true');
  assert.equal(mat[0]?.limit, 15);

  const r22Admin = {
    ...full,
    grants: [{ appId: 'consumables' as const, role: 'admin' as const }],
  };
  const matAdmin = buildGlobalSearchQueries(r22Admin, 'bearing', { scope: 'material' });
  assert.deepEqual(
    matAdmin.map((q) => q.indexUid),
    ['consumables_materials', 'consumables_materials'],
  );
  assert.equal(matAdmin[0]?.filter, 'inStock = true AND inventoryActive = true');
  assert.equal(matAdmin[0]?.limit, 15);
  assert.equal(matAdmin[1]?.filter, 'inStock = false AND active = true');
  assert.equal(matAdmin[1]?.limit, 10);

  const dwg = buildGlobalSearchQueries(full, '561-BF1', { scope: 'drawing', limit: 99 });
  assert.deepEqual(
    dwg.map((q) => q.indexUid),
    ['drawings'],
  );
  assert.equal(dwg[0]?.limit, 15);

  const req = buildGlobalSearchQueries(full, 'DRQ', { scope: 'request', limit: 12 });
  assert.deepEqual(
    req.map((q) => q.indexUid),
    ['drawings_requests'],
  );
  assert.equal(req[0]?.limit, 12);

  const consumablesOnly = {
    ...full,
    grants: [{ appId: 'consumables' as const, role: 'viewer' as const }],
  };
  assert.deepEqual(buildGlobalSearchQueries(consumablesOnly, '561-BF1', { scope: 'drawing' }), []);
  assert.deepEqual(buildGlobalSearchQueries(consumablesOnly, 'DRQ', { scope: 'request' }), []);

  assert.equal(parseGlobalSearchScope(null), undefined);
  assert.equal(parseGlobalSearchScope('  '), undefined);
  assert.equal(parseGlobalSearchScope('Drawing'), 'drawing');
  assert.equal(parseGlobalSearchScope('request'), 'request');
  assert.equal(parseGlobalSearchScope('material'), 'material');
  assert.throws(
    () => parseGlobalSearchScope('invalid'),
    (e) => e instanceof AppError && e.status === 400,
  );
  assert.equal(clampSearchLimit('0', 15), 1);
  assert.equal(clampSearchLimit('200', 15), 15);
  assert.equal(clampSearchLimit('bad', 15), 15);
});
