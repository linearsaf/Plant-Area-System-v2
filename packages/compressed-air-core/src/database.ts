import mysql from 'mysql2/promise';
import { drizzle } from 'drizzle-orm/mysql2';
import * as schema from './schema';
const development = process.env.NODE_ENV === 'development';
const cache = globalThis as typeof globalThis & { __plantCompressedAirPool?: mysql.Pool };
let pool = development ? cache.__plantCompressedAirPool : undefined;
let db: ReturnType<typeof create> | undefined;
function create(p: mysql.Pool) {
  return drizzle(p, { schema, mode: 'default' });
}
export function getCompressedAirPool() {
  getCompressedAirDb();
  return pool!;
}
export function getCompressedAirDb() {
  if (!db) {
    if (!process.env.COMPRESSED_AIR_DATABASE_URL) throw Error('COMPRESSED_AIR_DATABASE_URL diperlukan.');
    pool ??= mysql.createPool({
      uri: process.env.COMPRESSED_AIR_DATABASE_URL,
      timezone: 'Z',
      connectionLimit: 10,
      ...(development ? { maxIdle: 2, idleTimeout: 60_000 } : {}),
    });
    if (development) cache.__plantCompressedAirPool = pool;
    db = create(pool);
  }
  return db;
}
export async function closeCompressedAirDb() {
  await pool?.end();
  if (cache.__plantCompressedAirPool === pool) delete cache.__plantCompressedAirPool;
  pool = undefined;
  db = undefined;
}
