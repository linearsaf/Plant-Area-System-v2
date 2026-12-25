import { postgresDatabase } from '@plant/pg-legacy/postgres';
import * as schema from './postgres-schema';
const bag = postgresDatabase('BAG_DATABASE_URL', 'bag.pool.error', '__plantBagPgPool', schema);
export const getBagDb = bag.getDb;
export const getBagPool = bag.getPool;
export const closeBagDb = bag.close;
// PostgreSQL timestamptz includes the offset even in raw Drizzle result rows.
export const dateString = (value: Date | string) => new Date(value).toISOString();
