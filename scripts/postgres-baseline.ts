import { seedCasMaster } from './postgres-cas';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { seedEquipment } from '@plant/bag-core';
import { appCatalog, equipment, equipmentPositions, getEquipment } from '@plant/contracts';
import * as bagSchema from '../packages/bag-core/src/postgres-schema';
import { applications } from '../packages/auth-core/src/postgres-schema';
import { locations } from '../packages/consumables-core/src/postgres-schema';
import { R22_ROOM_ID } from '../packages/consumables-core/src/room';
import { disciplines } from '../packages/drawings-core/src/postgres-schema';
import {
  CutoverError,
  databases,
  endpoint,
  postgresClient,
  reportFailure,
  takeCutoverLock,
} from './postgres-databases';

type Clients = Map<string, ReturnType<typeof postgresClient>>;

async function verifyBagCatalog(clients: Clients) {
  const { rows } = await clients
    .get('plant_bag_filter')!
    .query<{ code: string; perSide: number; positions: number }>(
      'SELECT e.code, e.per_side AS "perSide", (SELECT count(*) FROM coordinates c WHERE c.equipment_code = e.code)::int AS positions FROM equipment e',
    );
  const matches = rows.every((row) => {
    const configured = getEquipment(row.code);
    return configured?.perSide === row.perSide && equipmentPositions(configured).length === row.positions;
  });
  if (rows.length !== equipment.length || !matches)
    throw new CutoverError('Katalog equipment Bag Filter berbeda dari konfigurasi rilis.');
}

async function seedReferenceData(clients: Clients) {
  const auth = drizzle(clients.get('plant_auth')!);
  const installed = (await auth.select({ id: applications.id }).from(applications).limit(1)).length > 0;
  if (!installed) await seedEmptyInstallation(clients);
  await verifyBagCatalog(clients);
  // Every release adds new apps and renames; status stays an admin decision.
  await auth
    .insert(applications)
    .values(
      appCatalog.map((app) => ({
        id: app.id,
        name: app.name,
        status: app.status,
        path: 'path' in app ? app.path : null,
      })),
    )
    .onConflictDoUpdate({ target: applications.id, set: { name: sql`excluded.name` } });
  console.log(JSON.stringify({ event: 'postgres.seed.complete', firstInstall: !installed }));
}

async function seedEmptyInstallation(clients: Clients) {
  await seedEquipment(drizzle({ client: clients.get('plant_bag_filter')!, schema: bagSchema }));
  const now = new Date();
  await drizzle(clients.get('plant_consumables')!)
    .insert(locations)
    .values({ id: R22_ROOM_ID, name: 'R22', createdAt: now })
    .onConflictDoNothing();
  await drizzle(clients.get('plant_drawings')!)
    .insert(disciplines)
    .values(
      ['Mechanical', 'Piping', 'Structural', 'Electrical', 'Instrumentation', 'Civil'].map((name, index) => ({
        id: 'd15c0000-0000-4000-8000-' + String(index + 1).padStart(12, '0'),
        name,
        sortOrder: (index + 1) * 10,
        createdAt: now,
        updatedAt: now,
      })),
    )
    .onConflictDoNothing();
  const cas = clients.get('plant_compressed_air')!;
  const {
    rows: [casMaster],
  } = await cas.query('SELECT EXISTS (SELECT 1 FROM cas_areas) AS seeded');
  if (!casMaster.seeded) {
    await seedCasMaster(cas);
  }
  // The catalog is written last, so a failed first setup still counts as empty and retries the full seed.
}

let stage = 'config';
const clients: Clients = new Map();
try {
  const url = endpoint('PLANT_POSTGRES_TARGET_URL', ['postgresql:', 'postgres:']);
  for (const { name, core } of databases) {
    stage = name;
    const client = postgresClient(url, name);
    clients.set(name, client);
    await client.connect();
    await client.query('SET search_path TO public');
    if (clients.size === 1) await takeCutoverLock(client);
    await migrate(drizzle(client), { migrationsFolder: 'packages/' + core + '/postgres-migrations' });
    console.log(JSON.stringify({ event: 'postgres.baseline.ready', database: name }));
  }
  if (process.argv.includes('--seed')) {
    stage = 'seed';
    await seedReferenceData(clients);
  }
} catch (error) {
  reportFailure('postgres.baseline.failed', stage, error);
} finally {
  await Promise.allSettled(Array.from(clients.values(), (client) => client.end()));
}
