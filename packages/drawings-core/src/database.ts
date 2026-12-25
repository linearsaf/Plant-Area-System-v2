import { postgresDatabase } from '@plant/pg-legacy/postgres';
import * as schema from './postgres-schema';
const drawings = postgresDatabase(
  'DRAWINGS_DATABASE_URL',
  'drawings.pool.error',
  '__plantDrawingsPgPool',
  schema,
);
export const getDrawingsDb = drawings.getDb;
export const getDrawingsPool = drawings.getPool;
export const closeDrawingsDb = drawings.close;
