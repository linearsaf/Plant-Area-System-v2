import { readFile } from 'node:fs/promises';
import type { Client } from 'pg';
import { CutoverError } from './postgres-databases';

export async function seedCasMaster(client: Client) {
  await client.query(await readFile('packages/compressed-air-core/postgres-seed.sql', 'utf8'));
}

export async function initializeCasCatalog(client: Client) {
  const {
    rows: [existing],
  } = await client.query(
    "SELECT EXISTS (SELECT FROM data_migrations WHERE id = 'compressed-air-v1') OR EXISTS (SELECT FROM applications WHERE id = 'compressed-air' AND status <> 'planned') AS registered",
  );
  if (existing.registered) {
    throw new CutoverError(
      'Auth sudah merekam CAS. Pulihkan snapshot MySQL yang memuat plant_compressed_air.',
    );
  }
  await client.query(`
    INSERT INTO applications (id, name, status, path)
    VALUES ('compressed-air', 'Compressed Air Supply', 'active', '/compressed-air')
    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, status = EXCLUDED.status, path = EXCLUDED.path
  `);
  await client.query(`
    WITH bootstrap AS (
      SELECT u.id, u.name FROM users u
      WHERE u.active AND u.portal_admin AND EXISTS (
        SELECT FROM auth_audit a WHERE a.target_id = u.id AND a.action = 'bootstrap.created'
      )
    ), granted AS (
      INSERT INTO app_grants (user_id, app_id, role, equipment, scope)
      SELECT id, 'compressed-air', 'admin', '[]', '"all"' FROM bootstrap
      ON CONFLICT DO NOTHING
      RETURNING user_id
    )
    INSERT INTO auth_audit (id, actor_id, actor_name, action, target_id, details, created_at)
    SELECT gen_random_uuid()::text, b.id, b.name, 'compressed-air.bootstrap_granted', b.id, '{}', now()
    FROM bootstrap b JOIN granted g ON g.user_id = b.id
  `);
  await client.query("INSERT INTO data_migrations (id, completed_at) VALUES ('compressed-air-v1', now())");
}
