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

test('production Nginx template routes all non-YOLO APIs to plant-worker and dev off reverts cleanly', async () => {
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
  const fullCutoverSnippets = [
    'location ^~ /bag-filter/api/ {',
    'location ^~ /consumables/api/ {',
    'location = /drawings/api/uploads {',
    'location ^~ /drawings/api/ {',
    'location = /compressed-air/api/imports {',
    'location ^~ /compressed-air/api/imports/ {',
    'location ^~ /compressed-air/api/ {',
    'location = /api/search',
    'location ^~ /api/admin/search/',
  ];
  const yoloPreservedSnippets = [
    'location ^~ /bag-filter/api/yolo/',
    'location ^~ /consumables/api/yolo/',
    'location ^~ /drawings/api/yolo/',
  ];

  const enabled = applyDevDirectRoutes(base, true);
  assert.ok(!enabled.includes('upstream auth_upstream'), 'auth_upstream must be retired in Phase 4');
  for (const retiredMap of [
    '$bag_api_upstream',
    '$cas_api_upstream',
    '$consumables_api_upstream',
    '$drawings_api_upstream',
  ]) {
    assert.ok(!enabled.includes(retiredMap), `Phase 6C must remove method-split map variable ${retiredMap}`);
  }
  for (const snippet of [...phase4AuthSnippets, ...fullCutoverSnippets, ...yoloPreservedSnippets]) {
    assert.ok(enabled.includes(snippet), `missing production route: ${snippet}`);
  }
  assert.ok(
    enabled.includes(
      'location ^~ /bag-filter/api/ {\n        auth_request /_verify_bag;\n        error_page 401 = @api_unauthorized;\n        error_page 403 = @api_forbidden;\n        error_page 500 502 504 = @api_unavailable;\n        include /etc/nginx/plant-proxy.conf;\n        proxy_pass http://plant_worker_upstream;\n    }',
    ),
    '/bag-filter/api/ must route directly to plant_worker_upstream in Phase 6C',
  );
  assert.ok(
    enabled.includes(
      'location ^~ /compressed-air/api/ {\n        auth_request /_verify_compressed-air;\n        error_page 401 = @api_unauthorized;\n        error_page 403 = @api_forbidden;\n        error_page 500 502 504 = @api_unavailable;\n        include /etc/nginx/plant-proxy.conf;\n        proxy_pass http://plant_worker_upstream;\n    }',
    ),
    '/compressed-air/api/ must route directly to plant_worker_upstream in Phase 6C',
  );

  const disabled = applyDevDirectRoutes(base, false);
  for (const snippet of [...phase4AuthSnippets, ...yoloPreservedSnippets]) {
    assert.ok(disabled.includes(snippet), `route must stay preserved when disabled: ${snippet}`);
  }
  assert.ok(!disabled.includes('location = /api/search'), '/api/search should revert when disabled');
  assert.ok(
    !disabled.includes('location ^~ /api/admin/search/'),
    '/api/admin/search/ should revert when disabled',
  );
  assert.ok(
    disabled.includes(
      'location ^~ /bag-filter/api/ {\n        auth_request /_verify_bag;\n        error_page 401 = @api_unauthorized;\n        error_page 403 = @api_forbidden;\n        error_page 500 502 504 = @api_unavailable;\n        include /etc/nginx/plant-proxy.conf;\n        proxy_pass http://bag_upstream;\n    }',
    ),
    '/bag-filter/api/ should revert to bag_upstream when disabled',
  );
  assert.ok(
    disabled.includes(
      'location ^~ /compressed-air/api/ {\n        auth_request /_verify_compressed-air;\n        error_page 401 = @api_unauthorized;\n        error_page 403 = @api_forbidden;\n        error_page 500 502 504 = @api_unavailable;\n        include /etc/nginx/plant-proxy.conf;\n        proxy_pass http://compressed_air_upstream;\n    }',
    ),
    '/compressed-air/api/ should revert to compressed_air_upstream when disabled',
  );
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
