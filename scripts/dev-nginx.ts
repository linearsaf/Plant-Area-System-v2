// Dev Nginx Strangler toggle helper used by scripts/dev.ts.
// Production infra/nginx/default.conf.template now routes the 7 Phase 3.3 endpoints directly to
// plant_worker_upstream by default; DEV_RUST_DIRECT_ROUTES=off strips those blocks for dev A/B checks.

export function devRustDirectRoutesEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = env.DEV_RUST_DIRECT_ROUTES?.trim().toLowerCase();
  if (!raw || raw === 'on') return true;
  if (raw === 'off') return false;
  throw Error('DEV_RUST_DIRECT_ROUTES harus on atau off.');
}

function removeOnce(source: string, block: string, label: string): string {
  const idx = source.indexOf(block);
  if (idx === -1) {
    throw Error(`Blok template Nginx tidak ditemukan: ${label}`);
  }
  return source.slice(0, idx) + source.slice(idx + block.length);
}

const PLANT_WORKER_UPSTREAM_BLOCK = `upstream plant_worker_upstream {
    zone plant_worker_backend 64k;
    server plant-worker:8080 resolve;
}
`;

const CAS_DIRECT_BLOCKS = `    location = /compressed-air/api/trends {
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
`;

const BAG_DIRECT_BLOCKS = `    location = /bag-filter/api/dashboard {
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
`;

const BAG_NESTED_STATE_BLOCK = `        location ~ ^/bag-filter/api/equipment/[^/]+/state$ {
            auth_request /_verify_bag;
            error_page 401 = @api_unauthorized;
            error_page 403 = @api_forbidden;
            error_page 500 502 504 = @api_unavailable;
            include /etc/nginx/plant-proxy.conf;
            proxy_pass http://plant_worker_upstream;
        }
`;

const PORTAL_SEARCH_BLOCK = `    location = /api/search {
        auth_request /_verify_portal;
        error_page 401 = @api_unauthorized;
        error_page 403 = @api_forbidden;
        error_page 500 502 504 = @api_unavailable;
        include /etc/nginx/plant-proxy.conf;
        proxy_pass http://plant_worker_upstream;
    }
`;

export function applyDevDirectRoutes(template: string, enabled: boolean): string {
  const normalized = template.replace(/\r\n/g, '\n');
  if (enabled) return normalized;
  let out = removeOnce(normalized, PLANT_WORKER_UPSTREAM_BLOCK, 'upstream plant_worker_upstream');
  out = removeOnce(out, CAS_DIRECT_BLOCKS, 'compressed-air direct routes');
  out = removeOnce(out, BAG_DIRECT_BLOCKS, 'bag-filter direct routes');
  out = removeOnce(out, BAG_NESTED_STATE_BLOCK, 'bag-filter nested equipment state route');
  out = removeOnce(out, PORTAL_SEARCH_BLOCK, 'location = /api/search');
  return out;
}
