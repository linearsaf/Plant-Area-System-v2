import assert from 'node:assert/strict';
import test from 'node:test';
import { parseReindexArgs } from '../../scripts/search-reindex.ts';

test('parseReindexArgs parses defaults and valid flags', () => {
  assert.deepEqual(parseReindexArgs([]), { mode: 'reindex', target: 'all' });
  assert.deepEqual(parseReindexArgs(['--target=consumables']), { mode: 'reindex', target: 'consumables' });
  assert.deepEqual(parseReindexArgs(['--target', 'drawings']), { mode: 'reindex', target: 'drawings' });
  assert.deepEqual(parseReindexArgs(['--status']), { mode: 'status', target: 'all' });
  assert.deepEqual(parseReindexArgs(['status', '--target=consumables']), {
    mode: 'status',
    target: 'consumables',
  });
});

test('parseReindexArgs rejects invalid targets and unknown flags', () => {
  assert.throws(() => parseReindexArgs(['--target=unknown']), /Target reindex tidak valid/);
  assert.throws(() => parseReindexArgs(['--bogus']), /Argumen tidak dikenali/);
});
