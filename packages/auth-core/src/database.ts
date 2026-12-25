import { postgresDatabase } from '@plant/pg-legacy/postgres';
import * as schema from './postgres-schema';
const management = postgresDatabase('AUTH_DATABASE_URL', 'auth.pool.error', '__plantAuthPool', schema);
export const getAuthDb = management.getDb;
export const getAuthPool = management.getPool;
export async function closeAuthDb() {
  await management.close();
}
