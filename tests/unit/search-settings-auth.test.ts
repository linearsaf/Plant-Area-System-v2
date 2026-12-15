import test from 'node:test';
import assert from 'node:assert/strict';
import { isPostgresOnlyTable } from '../../scripts/postgres-databases';
import { searchSettings } from '../../packages/auth-core/src/postgres-schema';

test('search_settings table exists in auth schema and is marked postgres-only for transfer', () => {
  assert.ok(searchSettings);
  assert.equal(isPostgresOnlyTable('search_settings'), true);
  assert.equal(isPostgresOnlyTable('search_outbox'), true);
  assert.equal(isPostgresOnlyTable('users'), false);
});
