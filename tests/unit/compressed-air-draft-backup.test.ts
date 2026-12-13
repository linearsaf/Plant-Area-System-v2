import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyCasValues } from '@plant/contracts';
import {
  backupKey,
  clearBackup,
  pendingBackup,
  readBackup,
  writeBackup,
} from '../../apps/compressed-air/app/inspection/[area]/draft-backup';

function memory() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  };
}

test('local inspection backup is offered only when newer and different from the server draft (D-03)', () => {
  const store = memory();
  const key = backupKey('u1', 'jetty-process', '2026-12-09');
  assert.notEqual(key, backupKey('u2', 'jetty-process', '2026-12-09'), 'per user on shared devices');
  const values = { ...emptyCasValues(), pressureBar: '6.2' };
  const at = Date.parse('2026-12-09T02:00:00Z');
  assert.equal(writeBackup(store, key, values, at), true);
  assert.deepEqual(readBackup(store, key)?.values, values);

  assert.equal(pendingBackup(store, key, { values: null, updatedAt: null }, at)?.values.pressureBar, '6.2');
  assert.equal(
    pendingBackup(store, key, { values: null, updatedAt: '2026-12-09T03:00:00Z' }, at),
    null,
    'server draft saved later wins, backup is dropped',
  );
  assert.equal(readBackup(store, key), null);

  writeBackup(store, key, values, at);
  assert.equal(pendingBackup(store, key, { values, updatedAt: null }, at), null, 'identical to server');

  const old = backupKey('u1', 'rmp-process', '2026-11-01');
  writeBackup(store, old, values, at - 15 * 86_400_000);
  writeBackup(store, key, values, at);
  pendingBackup(store, key, { values: null, updatedAt: null }, at);
  assert.equal(readBackup(store, old), null, 'backups older than 14 days are pruned');

  clearBackup(store, key);
  assert.equal(readBackup(store, key), null);
  store.setItem(key, '{not json');
  assert.equal(readBackup(store, key), null, 'corrupt entries are ignored');
});

test('a blocked browser store cannot report that the inspection draft was saved locally', () => {
  const store = memory();
  store.setItem = () => {
    throw new Error('Storage is blocked');
  };
  assert.equal(writeBackup(store, 'draft', emptyCasValues()), false);
  assert.equal(writeBackup(null, 'draft', emptyCasValues()), false);
  assert.equal(pendingBackup(null, 'draft', { values: null, updatedAt: null }), null);
});
