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

test('production Nginx template uses Phase 5 method-split maps and dev off routes back to Next.js', async () => {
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
  const phase5And6abSnippets = [
    'map $request_method $bag_api_upstream',
    'map $request_method $cas_api_upstream',
    'proxy_pass http://$bag_api_upstream;',
    'proxy_pass http://$cas_api_upstream;',
    'location ^~ /consumables/api/ {',
    'location = /drawings/api/uploads {',
    'location ^~ /drawings/api/ {',
    'location = /api/search',
    'location ^~ /api/admin/search/',
  ];
  const nodePreservedSnippets = [
    'location ^~ /bag-filter/api/yolo/',
    'location ^~ /consumables/api/yolo/',
    'location ^~ /drawings/api/yolo/',
    'location ^~ /compressed-air/api/imports/',
  ];

  const enabled = applyDevDirectRoutes(base, true);
  assert.ok(!enabled.includes('upstream auth_upstream'), 'auth_upstream must be retired in Phase 4');
  assert.ok(
    !enabled.includes('$consumables_api_upstream'),
    'Phase 6A routes all non-YOLO /consumables/api/ methods directly to plant_worker_upstream',
  );
  assert.ok(
    !enabled.includes('$drawings_api_upstream'),
    'Phase 6B routes all non-YOLO /drawings/api/ methods directly to plant_worker_upstream',
  );
  for (const snippet of [...phase4AuthSnippets, ...phase5And6abSnippets, ...nodePreservedSnippets]) {
    assert.ok(enabled.includes(snippet), `missing production route: ${snippet}`);
  }

  const disabled = applyDevDirectRoutes(base, false);
  for (const snippet of [...phase4AuthSnippets, ...nodePreservedSnippets]) {
    assert.ok(disabled.includes(snippet), `route must stay preserved when disabled: ${snippet}`);
  }
  assert.ok(!disabled.includes('GET plant_worker_upstream;'), 'GET method map should revert when disabled');
  assert.ok(!disabled.includes('location = /api/search'), '/api/search should revert when disabled');
  assert.ok(
    !disabled.includes('location ^~ /api/admin/search/'),
    '/api/admin/search/ should revert when disabled',
  );
  assert.ok(disabled.includes('location ^~ /bag-filter/api/ {'));
  assert.ok(disabled.includes('location ^~ /compressed-air/api/ {'));
  assert.ok(disabled.includes('location ^~ /consumables/api/ {'));
  assert.ok(
    disabled.includes(
      'location ^~ /consumables/api/ {\n        auth_request /_verify_consumables;\n        error_page 401 = @api_unauthorized;\n        error_page 403 = @api_forbidden;\n        error_page 500 502 504 = @api_unavailable;\n        include /etc/nginx/plant-proxy.conf;\n        proxy_pass http://consumables_upstream;\n    }',
    ),
    '/consumables/api/ should revert to consumables_upstream when disabled',
  );
  assert.ok(
    disabled.includes(
      'location ^~ /drawings/api/ {\n        auth_request /_verify_drawings;\n        error_page 401 = @api_unauthorized;\n        error_page 403 = @api_forbidden;\n        error_page 500 502 504 = @api_unavailable;\n        include /etc/nginx/plant-drawings-headers.conf;\n        include /etc/nginx/plant-proxy.conf;\n        proxy_pass http://drawings_upstream;\n    }',
    ),
    '/drawings/api/ should revert to drawings_upstream when disabled',
  );
  assert.ok(disabled.includes('location ^~ /api/ {'));
});
