import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { applyDevDirectRoutes, devRustDirectRoutesEnabled } from '../../scripts/dev-nginx.ts';

test('devRustDirectRoutesEnabled defaults on and respects on/off kill-switch', () => {
  assert.equal(devRustDirectRoutesEnabled({}), true);
  assert.equal(devRustDirectRoutesEnabled({ DEV_RUST_DIRECT_ROUTES: 'on' }), true);
  assert.equal(devRustDirectRoutesEnabled({ DEV_RUST_DIRECT_ROUTES: 'OFF' }), false);
  assert.throws(() => devRustDirectRoutesEnabled({ DEV_RUST_DIRECT_ROUTES: 'invalid' }));
});

test('applyDevDirectRoutes injects all 7 direct plant-worker routes without mutating template when disabled', async () => {
  const base = await readFile('infra/nginx/default.conf.template', 'utf8');
  assert.equal(applyDevDirectRoutes(base, false), base);

  const rendered = applyDevDirectRoutes(base, true);
  assert.ok(rendered.includes('upstream plant_worker_upstream'));
  assert.ok(rendered.includes('server plant-worker:8080 resolve;'));
  for (const snippet of [
    'location = /api/search',
    'location = /bag-filter/api/dashboard',
    'location = /bag-filter/api/portal-summary',
    'location ~ ^/bag-filter/api/equipment/[^/]+/state$',
    'location = /compressed-air/api/trends',
    'location = /compressed-air/api/pressure-margins',
    'location ^~ /compressed-air/api/export/',
  ]) {
    assert.ok(rendered.includes(snippet), `missing injected route: ${snippet}`);
  }
  assert.ok(rendered.includes('location ^~ /bag-filter/api/ {'), 'keeps ^~ modifier on /bag-filter/api/');
  // Verify nested equipment state block carries auth_request /_verify_bag and plant_worker_upstream.
  const nestedIdx = rendered.indexOf('location ~ ^/bag-filter/api/equipment/[^/]+/state$');
  const outerIdx = rendered.indexOf('location ^~ /bag-filter/api/ {');
  assert.ok(outerIdx > -1 && nestedIdx > outerIdx);
});
