import type pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { createPostgresPool } from '@plant/server/postgres';
import * as schema from './postgres-schema';
const development = process.env.NODE_ENV === 'development';
const cache = globalThis as typeof globalThis & { __plantConsumablesPgPool?: pg.Pool };
let pool = development ? cache.__plantConsumablesPgPool : undefined;
let db: ReturnType<typeof create> | undefined;
function create(p: pg.Pool) {
  return drizzle({ client: p, schema });
}
export function getConsumablesPool() {
  getConsumablesDb();
  return pool!;
}
export function getConsumablesDb() {
  if (!db) {
    pool ??= createPostgresPool('CONSUMABLES_DATABASE_URL', 'consumables.pool.error');
    if (development) cache.__plantConsumablesPgPool = pool;
    db = create(pool);
  }
  return db;
}
export async function closeConsumablesDb() {
  await pool?.end();
  if (cache.__plantConsumablesPgPool === pool) delete cache.__plantConsumablesPgPool;
  pool = undefined;
  db = undefined;
}
