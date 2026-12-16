import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGlobalSearchQueries } from '../../apps/portal/app/api/search/helpers';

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
