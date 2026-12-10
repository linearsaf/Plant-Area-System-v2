import type pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { createPostgresPool } from '@plant/server/postgres';
import * as schema from './schema';
const development = process.env.NODE_ENV === 'development';
const cache = globalThis as typeof globalThis & { __plantCompressedAirPgPool?: pg.Pool };
let pool = development ? cache.__plantCompressedAirPgPool : undefined;
let db: ReturnType<typeof create> | undefined;
function create(p: pg.Pool) {
  return drizzle({ client: p, schema });
}
export function getCompressedAirPool() {
  getCompressedAirDb();
  return pool!;
}
export function getCompressedAirDb() {
  if (!db) {
    pool ??= createPostgresPool('COMPRESSED_AIR_DATABASE_URL', 'compressed-air.pool.error');
    if (development) cache.__plantCompressedAirPgPool = pool;
    db = create(pool);
  }
  return db;
}
export async function closeCompressedAirDb() {
  await pool?.end();
  if (cache.__plantCompressedAirPgPool === pool) delete cache.__plantCompressedAirPgPool;
  pool = undefined;
  db = undefined;
}
