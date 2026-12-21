import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SEARCH_INDEXES,
  buildMeiliIndexSettings,
  compileSynonymsToMeiliMap,
  createCircuitBreaker,
  createOutboxFlusher,
  decodeSearchCursor,
  defaultSearchSettings,
  drawingRequestsVisibilityFilter,
  drawingsVisibilityFilter,
  encodeSearchCursor,
  quoteMeiliString,
  readSearchConfig,
  searchSettingsSchema,
} from '@plant/search-core';

test('readSearchConfig returns null when MEILISEARCH_URL is empty', () => {
  assert.equal(readSearchConfig({ MEILISEARCH_URL: '   ', MEILISEARCH_MASTER_KEY: 'x'.repeat(16) }), null);
  assert.deepEqual(
    readSearchConfig({
      MEILISEARCH_URL: 'http://meilisearch:7700/',
      MEILISEARCH_MASTER_KEY: 'secret-key-123456',
    }),
    { url: 'http://meilisearch:7700', apiKey: 'secret-key-123456' },
  );
});

test('defaultSearchSettings keeps numeric/code typo protection and compiles bidirectional synonyms', () => {
  const cfg = defaultSearchSettings();
  const parsed = searchSettingsSchema.parse(cfg);
  const matSettings = buildMeiliIndexSettings(SEARCH_INDEXES.materials, parsed);
  assert.equal(matSettings.typoTolerance?.disableOnNumbers, true);
  assert.ok(matSettings.typoTolerance?.disableOnAttributes?.includes('mmid'));
  assert.deepEqual(matSettings.filterableAttributes, [
    'active',
    'critical',
    'category',
    'inStock',
    'inventoryActive',
  ]);
  assert.deepEqual(matSettings.sortableAttributes, ['mmid']);

  const compiled = compileSynonymsToMeiliMap([
    { terms: ['bearing', 'laher', 'laker'], bidirectional: true },
    { terms: ['bf', 'bag filter'], bidirectional: false },
  ]);
  assert.deepEqual(compiled.bearing, ['laher', 'laker']);
  assert.deepEqual(compiled.laher, ['bearing', 'laker']);
  assert.deepEqual(compiled.bf, ['bag filter']);
  assert.equal(compiled['bag filter'], undefined);
});

test('quoteMeiliString escapes quotes and backslashes; visibility filters enforce scope per role', () => {
  assert.equal(quoteMeiliString('a"b\\c'), '"a\\"b\\\\c"');
  const viewer = {
    id: 'u-1',
    name: 'Viewer "A"',
    email: 'v@example.test',
    position: 'Engineer',
    portalAdmin: false,
    mustChangePassword: false,
    grants: [{ appId: 'drawings' as const, role: 'viewer' as const }],
  };
  assert.equal(
    drawingsVisibilityFilter(viewer, { tab: 'discovery' }),
    'voided = false AND hasReleased = true',
  );
  assert.throws(() => drawingsVisibilityFilter(viewer, { tab: 'void' }));

  const drafter = { ...viewer, grants: [{ appId: 'drawings' as const, role: 'drafter' as const }] };
  assert.equal(
    drawingsVisibilityFilter(drafter, { tab: 'wip' }),
    'voided = false AND hasWip = true AND ownerId = "u-1"',
  );
  assert.equal(
    drawingRequestsVisibilityFilter(drafter, { scope: 'discovery' }),
    '(requesterId = "u-1" OR drafterId = "u-1")',
  );
});

test('circuit breaker opens after threshold and search cursor round-trips', () => {
  let now = 1000;
  const cb = createCircuitBreaker({ threshold: 3, openMs: 15_000, now: () => now });
  assert.equal(cb.canRequest(), true);
  cb.recordFailure();
  cb.recordFailure();
  assert.equal(cb.canRequest(), true);
  cb.recordFailure();
  assert.equal(cb.canRequest(), false);
  now += 15_001;
  assert.equal(cb.canRequest(), true);

  const cur = encodeSearchCursor(50);
  assert.equal(decodeSearchCursor(cur), 50);
  assert.equal(decodeSearchCursor('not-valid'), null);
});

test('scheduled outbox claim errors are logged, and flushNow still rejects or retries', async (t) => {
  const error = new Error('Database unavailable');
  const logs = t.mock.method(console, 'error', () => {});
  let attempts = 0;
  const flusher = createOutboxFlusher({
    domain: 'fixture',
    debounceMs: 1,
    intervalMs: 0,
    async claimBatch() {
      attempts++;
      if (attempts <= 2) throw error;
      return attempts === 3
        ? [{ id: 1, entityType: 'material', entityId: 'mat', op: 'upsert', attempts: 0 }]
        : [];
    },
    async processBatch() {},
    async deleteProcessed() {},
    async markFailed() {},
  });
  t.after(flusher.stop);

  flusher.scheduleFlush();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(logs.mock.callCount(), 1);
  assert.deepEqual(JSON.parse(String(logs.mock.calls[0].arguments[0])), {
    event: 'search.outbox.flush_failed',
    domain: 'fixture',
    message: 'Database unavailable',
  });
  await assert.rejects(flusher.flushNow(), error);
  assert.equal(await flusher.flushNow(), 1);
});
