import { postgresDatabase } from '@plant/server/postgres';
import * as schema from './postgres-schema';
const management = postgresDatabase('AUTH_DATABASE_URL', 'auth.pool.error', '__plantAuthPool', schema);
// Login holds a management transaction for its limiter while Better Auth owns
// its session transaction. A separate pool prevents nested pool exhaustion.
const adapter = postgresDatabase('AUTH_DATABASE_URL', 'auth.pool.error', '__plantAuthAdapterPool', schema);
export const getAuthDb = management.getDb;
export const getAuthPool = management.getPool;
export const getAuthAdapterDb = adapter.getDb;
export async function closeAuthDb() {
  await Promise.all([management.close(), adapter.close()]);
}
