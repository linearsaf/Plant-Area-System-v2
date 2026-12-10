import { seedCasMaster } from './postgres-cas';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { seedEquipment } from '@plant/bag-core';
import { appCatalog } from '@plant/contracts';
import * as bagSchema from '../packages/bag-core/src/postgres-schema';
import { applications } from '../packages/auth-core/src/postgres-schema';
import { locations } from '../packages/consumables-core/src/postgres-schema';
import { R22_ROOM_ID } from '../packages/consumables-core/src/room';
import { disciplines } from '../packages/drawings-core/src/postgres-schema';
import { databases, endpoint, postgresClient, reportFailure, takeCutoverLock } from './postgres-databases';

async function seedEmptyInstallation(clients: Map<string, ReturnType<typeof postgresClient>>) {
  const auth = drizzle(clients.get('plant_auth')!);
  if ((await auth.select({ id: applications.id }).from(applications).limit(1)).length) return;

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
  // Publish the catalog last so a failed setup can retry the full seed.
  await auth.insert(applications).values(
    appCatalog.map((app) => ({
      id: app.id,
      name: app.name,
      status: app.status,
      path: 'path' in app ? app.path : null,
    })),
  );
  console.log(JSON.stringify({ event: 'postgres.seed.complete' }));
}

let stage = 'config';
const clients = new Map<string, ReturnType<typeof postgresClient>>();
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
    await seedEmptyInstallation(clients);
  }
} catch (error) {
  reportFailure('postgres.baseline.failed', stage, error);
} finally {
  await Promise.allSettled(Array.from(clients.values(), (client) => client.end()));
}
