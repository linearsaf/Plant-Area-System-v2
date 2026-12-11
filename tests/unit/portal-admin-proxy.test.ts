import { test } from 'node:test';
import assert from 'node:assert/strict';
import { POST } from '../../apps/portal/app/api/admin/[...path]/route';

// A request without Origin stops at verifyOrigin (403) right after the allowlist, before any network call.
const post = async (path: string) => {
  const response = await POST(new Request(`https://plant.test/api/admin/${path}`, { method: 'POST' }), {
    params: Promise.resolve({ path: path.split('/') }),
  });
  return { status: response.status, body: (await response.json()) as { error?: string } };
};

test('admin proxy lets every app status toggle through and rejects unknown apps', async (t) => {
  t.mock.method(console, 'error', () => {});
  for (const app of ['bag-filter', 'consumables', 'drawings', 'compressed-air']) {
    const { status, body } = await post(`applications/${app}`);
    assert.notEqual(status, 404, app);
    assert.notEqual(body.error, 'Endpoint tidak tersedia.', app);
  }
  for (const path of [
    'applications/unknown-app',
    'applications/compressed-air/extra',
    'applications/COMPRESSED-AIR',
  ]) {
    const { status, body } = await post(path);
    assert.equal(status, 404, path);
    assert.equal(body.error, 'Endpoint tidak tersedia.', path);
  }
});
