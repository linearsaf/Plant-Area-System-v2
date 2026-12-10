import type pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { createPostgresPool } from '@plant/server/postgres';
import * as schema from './postgres-schema';
const development = process.env.NODE_ENV === 'development';
const cache = globalThis as typeof globalThis & { __plantBagPgPool?: pg.Pool };
let pool = development ? cache.__plantBagPgPool : undefined;
let db: ReturnType<typeof createDatabase> | undefined;
function createDatabase(p: pg.Pool) {
  return drizzle({ client: p, schema });
}
export function getBagPool() {
  getBagDb();
  return pool!;
}
export function getBagDb() {
  if (!db) {
    pool ??= createPostgresPool('BAG_DATABASE_URL', 'bag.pool.error');
    if (development) cache.__plantBagPgPool = pool;
    db = createDatabase(pool);
  }
  return db;
}
// PostgreSQL timestamptz includes the offset even in raw Drizzle result rows.
export const dateString = (value: Date | string) => new Date(value).toISOString();
export async function closeBagDb() {
  await pool?.end();
  if (cache.__plantBagPgPool === pool) delete cache.__plantBagPgPool;
  pool = undefined;
  db = undefined;
}
