// Dev Nginx Strangler toggle helper used by scripts/dev.ts.
// Production infra/nginx/default.conf.template routes Phase 4 auth (/auth/api, /auth/manage, /_verify_*)
// and all Phase 5 direct read/search routes to plant_worker_upstream; DEV_RUST_DIRECT_ROUTES=off keeps
// plant_worker_upstream (required for Auth) and routes the Phase 5 domain read & search APIs back to
// Next.js upstreams for dev A/B parity checks.

export function devRustDirectRoutesEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const raw = env.DEV_RUST_DIRECT_ROUTES?.trim().toLowerCase();
  if (!raw || raw === 'on') return true;
  if (raw === 'off') return false;
  throw Error('DEV_RUST_DIRECT_ROUTES harus on atau off.');
}

function replaceOnce(source: string, target: string, replacement: string, label: string): string {
  const idx = source.indexOf(target);
  if (idx === -1) {
    throw Error(`Blok template Nginx tidak ditemukan: ${label}`);
  }
  return source.slice(0, idx) + replacement + source.slice(idx + target.length);
}

const METHOD_MAPS_ON = `map $request_method $bag_api_upstream {
    GET plant_worker_upstream;
    HEAD plant_worker_upstream;
    default bag_upstream;
}
map $request_method $cas_api_upstream {
    GET plant_worker_upstream;
    HEAD plant_worker_upstream;
    default compressed_air_upstream;
}`;

const METHOD_MAPS_OFF = `map $request_method $bag_api_upstream {
    default bag_upstream;
}
map $request_method $cas_api_upstream {
    default compressed_air_upstream;
}`;

const CONSUMABLES_API_ON = `    location ^~ /consumables/api/ {
        auth_request /_verify_consumables;
        error_page 401 = @api_unauthorized;
        error_page 403 = @api_forbidden;
        error_page 500 502 504 = @api_unavailable;
        include /etc/nginx/plant-proxy.conf;
        proxy_pass http://plant_worker_upstream;
    }`;

const CONSUMABLES_API_OFF = `    location ^~ /consumables/api/ {
        auth_request /_verify_consumables;
        error_page 401 = @api_unauthorized;
        error_page 403 = @api_forbidden;
        error_page 500 502 504 = @api_unavailable;
        include /etc/nginx/plant-proxy.conf;
        proxy_pass http://consumables_upstream;
    }`;

const DRAWINGS_UPLOADS_EQ_ON = `        # Stream the body to plant-worker; upload timeout matches host Nginx (120s).
        proxy_request_buffering off;
        proxy_pass http://plant_worker_upstream;
    }`;

const DRAWINGS_UPLOADS_EQ_OFF = `        # Stream the body to plant-worker; upload timeout matches host Nginx (120s).
        proxy_request_buffering off;
        proxy_pass http://drawings_upstream;
    }`;

const DRAWINGS_SUB_ROUTES_ON = `    location ^~ /drawings/api/uploads/ {
        auth_request /_verify_drawings;
        error_page 401 = @api_unauthorized;
        error_page 403 = @api_forbidden;
        error_page 500 502 504 = @api_unavailable;
        include /etc/nginx/plant-drawings-headers.conf;
        include /etc/nginx/plant-proxy.conf;
        proxy_pass http://plant_worker_upstream;
    }
    location ^~ /drawings/api/attachments/ {
        auth_request /_verify_drawings;
        error_page 401 = @api_unauthorized;
        error_page 403 = @api_forbidden;
        error_page 500 502 504 = @api_unavailable;
        include /etc/nginx/plant-drawings-headers.conf;
        include /etc/nginx/plant-proxy.conf;
        proxy_pass http://plant_worker_upstream;
    }
    location ^~ /drawings/api/revisions/ {
        auth_request /_verify_drawings;
        error_page 401 = @api_unauthorized;
        error_page 403 = @api_forbidden;
        error_page 500 502 504 = @api_unavailable;
        include /etc/nginx/plant-drawings-headers.conf;
        include /etc/nginx/plant-proxy.conf;
        proxy_read_timeout 120s;
        proxy_pass http://plant_worker_upstream;
    }`;

const DRAWINGS_SUB_ROUTES_OFF = `    location ^~ /drawings/api/uploads/ {
        auth_request /_verify_drawings;
        error_page 401 = @api_unauthorized;
        error_page 403 = @api_forbidden;
        error_page 500 502 504 = @api_unavailable;
        include /etc/nginx/plant-drawings-headers.conf;
        include /etc/nginx/plant-proxy.conf;
        proxy_pass http://drawings_upstream;
    }
    location ^~ /drawings/api/attachments/ {
        auth_request /_verify_drawings;
        error_page 401 = @api_unauthorized;
        error_page 403 = @api_forbidden;
        error_page 500 502 504 = @api_unavailable;
        include /etc/nginx/plant-drawings-headers.conf;
        include /etc/nginx/plant-proxy.conf;
        proxy_pass http://drawings_upstream;
    }
    location ^~ /drawings/api/revisions/ {
        auth_request /_verify_drawings;
        error_page 401 = @api_unauthorized;
        error_page 403 = @api_forbidden;
        error_page 500 502 504 = @api_unavailable;
        include /etc/nginx/plant-drawings-headers.conf;
        include /etc/nginx/plant-proxy.conf;
        proxy_read_timeout 120s;
        proxy_pass http://drawings_upstream;
    }`;

const DRAWINGS_API_ON = `    location ^~ /drawings/api/ {
        auth_request /_verify_drawings;
        error_page 401 = @api_unauthorized;
        error_page 403 = @api_forbidden;
        error_page 500 502 504 = @api_unavailable;
        include /etc/nginx/plant-drawings-headers.conf;
        include /etc/nginx/plant-proxy.conf;
        proxy_pass http://plant_worker_upstream;
    }`;

const DRAWINGS_API_OFF = `    location ^~ /drawings/api/ {
        auth_request /_verify_drawings;
        error_page 401 = @api_unauthorized;
        error_page 403 = @api_forbidden;
        error_page 500 502 504 = @api_unavailable;
        include /etc/nginx/plant-drawings-headers.conf;
        include /etc/nginx/plant-proxy.conf;
        proxy_pass http://drawings_upstream;
    }`;

const PORTAL_SEARCH_BLOCKS = `    location = /api/search {
        auth_request /_verify_portal;
        error_page 401 = @api_unauthorized;
        error_page 403 = @api_forbidden;
        error_page 500 502 504 = @api_unavailable;
        include /etc/nginx/plant-proxy.conf;
        proxy_pass http://plant_worker_upstream;
    }
    location ^~ /api/admin/search/ {
        auth_request /_verify_portal;
        error_page 401 = @api_unauthorized;
        error_page 403 = @api_forbidden;
        error_page 500 502 504 = @api_unavailable;
        include /etc/nginx/plant-proxy.conf;
        proxy_read_timeout 120s;
        proxy_pass http://plant_worker_upstream;
    }
`;

export function applyDevDirectRoutes(template: string, enabled: boolean): string {
  const normalized = template.replace(/\r\n/g, '\n');
  if (enabled) return normalized;
  let out = replaceOnce(normalized, METHOD_MAPS_ON, METHOD_MAPS_OFF, 'Phase 5/6A/6B method-split maps');
  out = replaceOnce(out, CONSUMABLES_API_ON, CONSUMABLES_API_OFF, 'Phase 6A consumables API block');
  out = replaceOnce(out, DRAWINGS_UPLOADS_EQ_ON, DRAWINGS_UPLOADS_EQ_OFF, 'Phase 6B drawings upload block');
  out = replaceOnce(
    out,
    DRAWINGS_SUB_ROUTES_ON,
    DRAWINGS_SUB_ROUTES_OFF,
    'Phase 6B drawings binary/revisions blocks',
  );
  out = replaceOnce(out, DRAWINGS_API_ON, DRAWINGS_API_OFF, 'Phase 6B drawings API block');
  out = replaceOnce(out, PORTAL_SEARCH_BLOCKS, '', 'portal search & admin search blocks');
  return out;
}
