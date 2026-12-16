import test from 'node:test';
import assert from 'node:assert/strict';
import { searchOutboxInAppEnabled } from '@plant/search-core';
import { isPostgresOnlyTable } from '../../scripts/postgres-databases';
import { searchSettings } from '../../packages/auth-core/src/postgres-schema';

test('search_settings and preview_warm_jobs are marked postgres-only for transfer and outbox switch validates', () => {
  assert.ok(searchSettings);
  assert.equal(isPostgresOnlyTable('search_settings'), true);
  assert.equal(isPostgresOnlyTable('search_outbox'), true);
  assert.equal(isPostgresOnlyTable('preview_warm_jobs'), true);
  assert.equal(isPostgresOnlyTable('users'), false);

  assert.equal(searchOutboxInAppEnabled({}), true);
  assert.equal(searchOutboxInAppEnabled({ SEARCH_OUTBOX_IN_APP: 'on' }), true);
  assert.equal(searchOutboxInAppEnabled({ SEARCH_OUTBOX_IN_APP: 'OFF' }), false);
  assert.throws(() => searchOutboxInAppEnabled({ SEARCH_OUTBOX_IN_APP: 'invalid' }));
});
