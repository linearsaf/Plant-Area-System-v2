// Dev-only Nginx Strangler cutover helper used by scripts/dev.ts.
// Never modifies production infra/nginx/default.conf.template; only transforms .deploy/dev/default.conf.template.

export function devRustDirectRoutesEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = env.DEV_RUST_DIRECT_ROUTES?.trim().toLowerCase();
  if (!raw || raw === 'on') return true;
  if (raw === 'off') return false;
  throw Error('DEV_RUST_DIRECT_ROUTES harus on atau off.');
}

function replaceOnce(source: string, anchor: string, replacement: string, label: string): string {
  const idx = source.indexOf(anchor);
  if (idx === -1) {
    throw Error(`Anchor template Nginx dev tidak ditemukan: ${label}`);
  }
  return source.slice(0, idx) + replacement + source.slice(idx + anchor.length);
}

const PLANT_WORKER_UPSTREAM = `upstream compressed_air_upstream {
    zone compressed_air_backend 64k;
    server compressed-air:3000 resolve;
}
upstream plant_worker_upstream {
    zone plant_worker_backend 64k;
    server plant-worker:8080 resolve;
}`;

const PORTAL_SEARCH_ROUTE = `    location = /api/search {
        auth_request /_verify_portal;
        error_page 401 = @api_unauthorized;
        error_page 403 = @api_forbidden;
        error_page 500 502 504 = @api_unavailable;
        include /etc/nginx/plant-proxy.conf;
        proxy_pass http://plant_worker_upstream;
    }
    location ^~ /api/ {`;

const BAG_DIRECT_ROUTES = `    location = /bag-filter/api/dashboard {
        auth_request /_verify_bag;
        error_page 401 = @api_unauthorized;
        error_page 403 = @api_forbidden;
        error_page 500 502 504 = @api_unavailable;
        include /etc/nginx/plant-proxy.conf;
        proxy_pass http://plant_worker_upstream;
    }
    location = /bag-filter/api/portal-summary {
        auth_request /_verify_bag;
        error_page 401 = @api_unauthorized;
        error_page 403 = @api_forbidden;
        error_page 500 502 504 = @api_unavailable;
        include /etc/nginx/plant-proxy.conf;
        proxy_pass http://plant_worker_upstream;
    }
    location ^~ /bag-filter/api/ {`;

const BAG_API_ORIGINAL_BLOCK = `    location ^~ /bag-filter/api/ {
        auth_request /_verify_bag;
        error_page 401 = @api_unauthorized;
        error_page 403 = @api_forbidden;
        error_page 500 502 504 = @api_unavailable;
        include /etc/nginx/plant-proxy.conf;
        proxy_pass http://bag_upstream;
    }`;

const BAG_API_WITH_NESTED_STATE = `    location ^~ /bag-filter/api/ {
        location ~ ^/bag-filter/api/equipment/[^/]+/state$ {
            auth_request /_verify_bag;
            error_page 401 = @api_unauthorized;
            error_page 403 = @api_forbidden;
            error_page 500 502 504 = @api_unavailable;
            include /etc/nginx/plant-proxy.conf;
            proxy_pass http://plant_worker_upstream;
        }
        auth_request /_verify_bag;
        error_page 401 = @api_unauthorized;
        error_page 403 = @api_forbidden;
        error_page 500 502 504 = @api_unavailable;
        include /etc/nginx/plant-proxy.conf;
        proxy_pass http://bag_upstream;
    }`;

const CAS_DIRECT_ROUTES = `    location = /compressed-air/api/trends {
        auth_request /_verify_compressed-air;
        error_page 401 = @api_unauthorized;
        error_page 403 = @api_forbidden;
        error_page 500 502 504 = @api_unavailable;
        include /etc/nginx/plant-proxy.conf;
        proxy_pass http://plant_worker_upstream;
    }
    location = /compressed-air/api/pressure-margins {
        auth_request /_verify_compressed-air;
        error_page 401 = @api_unauthorized;
        error_page 403 = @api_forbidden;
        error_page 500 502 504 = @api_unavailable;
        include /etc/nginx/plant-proxy.conf;
        proxy_pass http://plant_worker_upstream;
    }
    location ^~ /compressed-air/api/export/ {
        auth_request /_verify_compressed-air;
        error_page 401 = @api_unauthorized;
        error_page 403 = @api_forbidden;
        error_page 500 502 504 = @api_unavailable;
        include /etc/nginx/plant-proxy.conf;
        proxy_pass http://plant_worker_upstream;
    }
    location ^~ /compressed-air/api/ {`;

export function applyDevDirectRoutes(template: string, enabled: boolean): string {
  if (!enabled) return template;
  const normalized = template.replace(/\r\n/g, '\n');
  let out = replaceOnce(
    normalized,
    `upstream compressed_air_upstream {\n    zone compressed_air_backend 64k;\n    server compressed-air:3000 resolve;\n}`,
    PLANT_WORKER_UPSTREAM,
    'upstream compressed_air_upstream',
  );
  out = replaceOnce(out, '    location ^~ /api/ {', PORTAL_SEARCH_ROUTE, 'location ^~ /api/');
  out = replaceOnce(out, BAG_API_ORIGINAL_BLOCK, BAG_API_WITH_NESTED_STATE, 'location ^~ /bag-filter/api/ block');
  out = replaceOnce(out, '    location ^~ /bag-filter/api/ {', BAG_DIRECT_ROUTES, 'location ^~ /bag-filter/api/');
  out = replaceOnce(
    out,
    '    location ^~ /compressed-air/api/ {',
    CAS_DIRECT_ROUTES,
    'location ^~ /compressed-air/api/',
  );
  return out;
}
