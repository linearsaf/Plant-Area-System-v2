import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppError } from '@plant/contracts';
import {
  bagRustAnalyticsEnabled,
  fetchBagDashboardViaWorker,
  fetchBagPortalSummaryViaWorker,
  fetchBagSnapshotViaWorker,
  plantWorkerBaseUrl,
} from '@plant/bag-core';

const env = {
  PLANT_WORKER_URL: 'http://plant-worker:8080/',
  SERVICE_TOKEN: 'test-token-with-sufficient-length-32chars',
};

test('bagRustAnalyticsEnabled and plantWorkerBaseUrl parse env and kill-switch', () => {
  assert.equal(plantWorkerBaseUrl({}), null);
  assert.equal(plantWorkerBaseUrl({ PLANT_WORKER_URL: 'ftp://bad' }), null);
  assert.equal(plantWorkerBaseUrl(env), 'http://plant-worker:8080');
  assert.equal(bagRustAnalyticsEnabled({}), true);
  assert.equal(bagRustAnalyticsEnabled({ BAG_RUST_ANALYTICS: 'on' }), true);
  assert.equal(bagRustAnalyticsEnabled({ BAG_RUST_ANALYTICS: 'off' }), false);
  assert.equal(bagRustAnalyticsEnabled({ BAG_RUST_ANALYTICS: 'false' }), false);
});

test('fetchBagSnapshotViaWorker sends request, handles 404, and maps 503 for fallback', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (input, init) => {
      assert.equal(input, 'http://plant-worker:8080/internal/bag-filter/snapshot');
      assert.equal((init?.headers as Record<string, string>)['x-plant-service-token'], env.SERVICE_TOKEN);
      assert.deepEqual(JSON.parse(String(init?.body)), { code: '561-BF1', nowMs: 1_800_000_000_000 });
      return Response.json({ equipment: { code: '561-BF1' }, positions: [], recorded: 0, total: 3264 });
    };
    const snap = await fetchBagSnapshotViaWorker({ code: '561-BF1', nowMs: 1_800_000_000_000 }, env);
    assert.equal(snap.recorded, 0);

    globalThis.fetch = async () => Response.json({ error: 'Equipment tidak ditemukan.' }, { status: 404 });
    await assert.rejects(
      () => fetchBagSnapshotViaWorker({ code: 'BAD' }, env),
      (err: unknown) => err instanceof AppError && err.status === 404,
    );

    globalThis.fetch = async () =>
      Response.json({ error: 'DB unavailable', code: 'BAG_DB_UNAVAILABLE' }, { status: 503 });
    await assert.rejects(
      () => fetchBagSnapshotViaWorker({ code: '561-BF1' }, env),
      (err: unknown) => err instanceof AppError && err.status === 503 && err.code === 'WORKER_UNAVAILABLE',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchBagDashboardViaWorker and fetchBagPortalSummaryViaWorker forward DTOs and validate errors', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (input, init) => {
      if (input === 'http://plant-worker:8080/internal/bag-filter/dashboard') {
        assert.deepEqual(JSON.parse(String(init?.body)), {
          codes: ['561-BF1'],
          year: 2026,
          nowMs: 1_800_000_000_000,
        });
        return Response.json({ year: 2026, total: 3264, installed: 10 });
      }
      assert.equal(input, 'http://plant-worker:8080/internal/bag-filter/portal-summary');
      assert.deepEqual(JSON.parse(String(init?.body)), {
        codes: ['561-BF1'],
        readOnly: true,
        nowMs: 1_800_000_000_000,
      });
      return Response.json({ appId: 'bag-filter', headline: { value: 10, total: 3264 } });
    };

    const dash = await fetchBagDashboardViaWorker(
      { codes: ['561-BF1'], year: 2026, nowMs: 1_800_000_000_000 },
      env,
    );
    assert.equal(dash.total, 3264);

    const summary = await fetchBagPortalSummaryViaWorker(
      { codes: ['561-BF1'], readOnly: true, nowMs: 1_800_000_000_000 },
      env,
    );
    assert.equal(summary.appId, 'bag-filter');

    globalThis.fetch = async () => Response.json({ error: 'Tahun tidak valid.' }, { status: 400 });
    await assert.rejects(
      () => fetchBagDashboardViaWorker({ codes: ['561-BF1'], year: 1999 }, env),
      (err: unknown) => err instanceof AppError && err.status === 400,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
