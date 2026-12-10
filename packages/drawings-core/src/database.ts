import type pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { createPostgresPool } from '@plant/server/postgres';
import * as schema from './postgres-schema';
const development = process.env.NODE_ENV === 'development';
const cache = globalThis as typeof globalThis & { __plantDrawingsPgPool?: pg.Pool };
let pool = development ? cache.__plantDrawingsPgPool : undefined;
let db: ReturnType<typeof create> | undefined;
function create(p: pg.Pool) {
  return drizzle({ client: p, schema });
}
export function getDrawingsPool() {
  getDrawingsDb();
  return pool!;
}
export function getDrawingsDb() {
  if (!db) {
    pool ??= createPostgresPool('DRAWINGS_DATABASE_URL', 'drawings.pool.error');
    if (development) cache.__plantDrawingsPgPool = pool;
    db = create(pool);
  }
  return db;
}
export async function closeDrawingsDb() {
  await pool?.end();
  if (cache.__plantDrawingsPgPool === pool) delete cache.__plantDrawingsPgPool;
  pool = undefined;
  db = undefined;
}
