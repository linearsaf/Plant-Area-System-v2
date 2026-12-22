import test from 'node:test';
import assert from 'node:assert/strict';
import { isPostgresOnlyTable } from '../../scripts/postgres-databases';
import { searchSettings } from '../../packages/auth-core/src/postgres-schema';

test('search_settings, search_outbox, and preview_warm_jobs are marked postgres-only for transfer', () => {
  assert.ok(searchSettings);
  assert.equal(isPostgresOnlyTable('search_settings'), true);
  assert.equal(isPostgresOnlyTable('search_outbox'), true);
  assert.equal(isPostgresOnlyTable('preview_warm_jobs'), true);
  assert.equal(isPostgresOnlyTable('users'), false);
});
