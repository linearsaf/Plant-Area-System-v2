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

test('production Nginx template routes all 7 Phase 3.3 endpoints to plant_worker_upstream and dev off strips them', async () => {
  const base = await readFile('infra/nginx/default.conf.template', 'utf8');
  const phase4AuthSnippets = [
    'upstream plant_worker_upstream',
    'server plant-worker:8080 resolve;',
    'proxy_pass http://plant_worker_upstream/auth/internal/verify;',
    'location = /auth/login',
    'location = /auth/change-password',
    'location ^~ /auth/api/',
    'location ^~ /auth/manage/',
  ];
  const directSnippets = [
    'location = /api/search',
    'location = /bag-filter/api/dashboard',
    'location = /bag-filter/api/portal-summary',
    'location ~ ^/bag-filter/api/equipment/[^/]+/state$',
    'location = /compressed-air/api/trends',
    'location = /compressed-air/api/pressure-margins',
    'location ^~ /compressed-air/api/export/',
  ];

  const enabled = applyDevDirectRoutes(base, true);
  assert.ok(!enabled.includes('upstream auth_upstream'), 'auth_upstream must be retired in Phase 4');
  for (const snippet of [...phase4AuthSnippets, ...directSnippets]) {
    assert.ok(enabled.includes(snippet), `missing production route: ${snippet}`);
  }
  assert.ok(enabled.includes('location ^~ /bag-filter/api/ {'), 'keeps ^~ modifier on /bag-filter/api/');
  const nestedIdx = enabled.indexOf('location ~ ^/bag-filter/api/equipment/[^/]+/state$');
  const outerIdx = enabled.indexOf('location ^~ /bag-filter/api/ {');
  assert.ok(outerIdx > -1 && nestedIdx > outerIdx);

  const disabled = applyDevDirectRoutes(base, false);
  for (const snippet of phase4AuthSnippets) {
    assert.ok(disabled.includes(snippet), `Phase 4 auth route must stay enabled: ${snippet}`);
  }
  for (const snippet of directSnippets) {
    assert.ok(!disabled.includes(snippet), `route should be stripped when disabled: ${snippet}`);
  }
  assert.ok(disabled.includes('location ^~ /bag-filter/api/ {'));
  assert.ok(disabled.includes('location ^~ /compressed-air/api/ {'));
  assert.ok(disabled.includes('location ^~ /api/ {'));
});
