import { postgresDatabase } from '@plant/pg-legacy/postgres';
import * as schema from './schema';
const cas = postgresDatabase(
  'COMPRESSED_AIR_DATABASE_URL',
  'compressed-air.pool.error',
  '__plantCompressedAirPgPool',
  schema,
);
export const getCompressedAirDb = cas.getDb;
export const getCompressedAirPool = cas.getPool;
export const closeCompressedAirDb = cas.close;
