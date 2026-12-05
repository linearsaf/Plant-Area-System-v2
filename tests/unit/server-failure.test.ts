import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppError } from '@plant/contracts';
import { failure } from '@plant/server';

test('failure() hides technical AppError text and keeps status and code', async (t) => {
  t.mock.method(console, 'error', () => {});
  const response = failure(AppError.technical(400, 'Idempotency-Key wajib.', 'IDEMPOTENCY_KEY'));
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.error, 'Permintaan belum dapat diproses. Coba lagi.');
  assert.equal(body.code, 'IDEMPOTENCY_KEY');
  assert.match(body.requestId, /^[0-9a-f-]{36}$/);
});

test('failure() passes user-facing AppError text through', async () => {
  const response = failure(new AppError(400, 'Nama minimal 2 karakter.'));
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: 'Nama minimal 2 karakter.', code: 'REQUEST_FAILED' });
});
