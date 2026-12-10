import type pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { createPostgresPool } from '@plant/server/postgres';
import * as schema from './postgres-schema';
// Next development recompiles modules; sockets must survive those module instances.
const development = process.env.NODE_ENV === 'development';
const cache = globalThis as typeof globalThis & {
  __plantAuthPool?: pg.Pool;
  __plantAuthAdapterPool?: pg.Pool;
};
let pool = development ? cache.__plantAuthPool : undefined;
let db: ReturnType<typeof createDatabase> | undefined;
let adapterPool = development ? cache.__plantAuthAdapterPool : undefined;
let adapterDb: ReturnType<typeof createDatabase> | undefined;
function createDatabase(p: pg.Pool) {
  return drizzle({ client: p, schema });
}
export function getAuthPool() {
  getAuthDb();
  return pool!;
}
export function getAuthDb() {
  if (!db) {
    pool ??= createPostgresPool('AUTH_DATABASE_URL', 'auth.pool.error');
    if (development) cache.__plantAuthPool = pool;
    db = createDatabase(pool);
  }
  return db;
}
// Login holds a management transaction for its limiter while Better Auth owns
// its session transaction. A separate pool prevents nested pool exhaustion.
export function getAuthAdapterDb() {
  if (!adapterDb) {
    adapterPool ??= createPostgresPool('AUTH_DATABASE_URL', 'auth.pool.error');
    if (development) cache.__plantAuthAdapterPool = adapterPool;
    adapterDb = createDatabase(adapterPool);
  }
  return adapterDb;
}
export async function closeAuthDb() {
  await Promise.all([pool?.end(), adapterPool?.end()]);
  if (cache.__plantAuthPool === pool) delete cache.__plantAuthPool;
  if (cache.__plantAuthAdapterPool === adapterPool) delete cache.__plantAuthAdapterPool;
  pool = undefined;
  db = undefined;
  adapterPool = undefined;
  adapterDb = undefined;
}
