import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertPortalAdmin,
  domainReindexPayloads,
  parseReindexTarget,
} from '../../apps/portal/app/api/admin/search/helpers';

test('assertPortalAdmin rejects non-admin and parseReindexTarget validates index whitelist', () => {
  assert.throws(
    () =>
      assertPortalAdmin({
        id: 'u-1',
        name: 'A',
        email: 'a@b.c',
        position: 'Staff',
        portalAdmin: false,
        mustChangePassword: false,
        grants: [],
      }),
    (err: { status?: number }) => err.status === 403,
  );
  assert.equal(parseReindexTarget({ target: 'drawings' }), 'drawings');
  assert.equal(parseReindexTarget({}), 'all');
  assert.throws(
    () => parseReindexTarget({ target: 'users' }),
    (err: { status?: number }) => err.status === 400,
  );
  assert.deepEqual(domainReindexPayloads('consumables_materials'), {
    consumables: 'materials',
    drawings: null,
  });
});
