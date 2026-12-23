import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppError } from '@plant/contracts';
import { drawingsMaxPdfMb, failure } from '@plant/server';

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

test('drawingsMaxPdfMb() validates integer bounds 1..=200 with fallback 25', () => {
  assert.equal(drawingsMaxPdfMb(undefined), 25);
  assert.equal(drawingsMaxPdfMb(''), 25);
  assert.equal(drawingsMaxPdfMb('25'), 25);
  assert.equal(drawingsMaxPdfMb('100'), 100);
  assert.equal(drawingsMaxPdfMb('1'), 1);
  assert.equal(drawingsMaxPdfMb('200'), 200);
  assert.equal(drawingsMaxPdfMb('0'), 25);
  assert.equal(drawingsMaxPdfMb('-5'), 25);
  assert.equal(drawingsMaxPdfMb('2.5'), 25);
  assert.equal(drawingsMaxPdfMb('201'), 25);
  assert.equal(drawingsMaxPdfMb('abc'), 25);
});
