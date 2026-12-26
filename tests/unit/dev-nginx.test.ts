import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { applyDevDirectRoutes, devRustDirectRoutesEnabled } from '../../scripts/dev-nginx.ts';

test('devRustDirectRoutesEnabled defaults on and rejects retired off mode in Phase 6D', () => {
  assert.equal(devRustDirectRoutesEnabled({}), true);
  assert.equal(devRustDirectRoutesEnabled({ DEV_RUST_DIRECT_ROUTES: 'on' }), true);
  assert.throws(() => devRustDirectRoutesEnabled({ DEV_RUST_DIRECT_ROUTES: 'off' }));
  assert.throws(() => devRustDirectRoutesEnabled({ DEV_RUST_DIRECT_ROUTES: 'invalid' }));
});

test('production Nginx template routes 100% of APIs including YOLO and Portal APIs to plant-worker', async () => {
  const base = await readFile('infra/nginx/default.conf.template', 'utf8');
  const rendered = applyDevDirectRoutes(base, true);
  assert.throws(() => applyDevDirectRoutes(base, false));

  assert.ok(!rendered.includes('upstream auth_upstream'), 'auth_upstream must remain retired');
  for (const retired of [
    '$bag_api_upstream',
    '$cas_api_upstream',
    '$consumables_api_upstream',
    '$drawings_api_upstream',
    'location ^~ /bag-filter/api/yolo/',
    'location ^~ /consumables/api/yolo/',
    'location ^~ /drawings/api/yolo/',
  ]) {
    assert.ok(!rendered.includes(retired), `Phase 6D must remove retired route/map: ${retired}`);
  }

  for (const required of [
    'upstream plant_worker_upstream',
    'server plant-worker:8080 resolve;',
    'proxy_pass http://plant_worker_upstream/auth/internal/verify;',
    'location ^~ /auth/api/',
    'location ^~ /auth/manage/',
    'location ^~ /bag-filter/api/ {\n        auth_request /_verify_bag;\n        error_page 401 = @api_unauthorized;\n        error_page 403 = @api_forbidden;\n        error_page 500 502 504 = @api_unavailable;\n        include /etc/nginx/plant-proxy.conf;\n        proxy_pass http://plant_worker_upstream;\n    }',
    'location ^~ /consumables/api/ {\n        auth_request /_verify_consumables;\n        error_page 401 = @api_unauthorized;\n        error_page 403 = @api_forbidden;\n        error_page 500 502 504 = @api_unavailable;\n        include /etc/nginx/plant-proxy.conf;\n        proxy_pass http://plant_worker_upstream;\n    }',
    'location = /drawings/api/uploads {',
    'location ^~ /drawings/api/ {\n        auth_request /_verify_drawings;\n        error_page 401 = @api_unauthorized;\n        error_page 403 = @api_forbidden;\n        error_page 500 502 504 = @api_unavailable;\n        include /etc/nginx/plant-drawings-headers.conf;\n        include /etc/nginx/plant-proxy.conf;\n        proxy_pass http://plant_worker_upstream;\n    }',
    'location = /compressed-air/api/imports {',
    'location ^~ /compressed-air/api/ {\n        auth_request /_verify_compressed-air;\n        error_page 401 = @api_unauthorized;\n        error_page 403 = @api_forbidden;\n        error_page 500 502 504 = @api_unavailable;\n        include /etc/nginx/plant-proxy.conf;\n        proxy_pass http://plant_worker_upstream;\n    }',
    'location ^~ /api/admin/search/ {',
    'location ^~ /api/ {\n        auth_request /_verify_portal;\n        error_page 401 = @api_unauthorized;\n        error_page 403 = @api_forbidden;\n        error_page 500 502 504 = @api_unavailable;\n        include /etc/nginx/plant-proxy.conf;\n        proxy_pass http://plant_worker_upstream;\n    }',
  ]) {
    assert.ok(rendered.includes(required), `missing required Phase 6D route: ${required}`);
  }

  for (const path of ['/bag-filter/api/dashboard', '/consumables/api/inventory', '/api/search']) {
    assert.ok(
      rendered.includes(
        `location = ${path} {\n        error_page 502 504 = @api_unavailable;\n        include /etc/nginx/plant-proxy.conf;\n        proxy_pass http://plant_worker_upstream;\n    }`,
      ),
      `${path} must authorize in plant-worker without a gateway auth subrequest`,
    );
  }
});
