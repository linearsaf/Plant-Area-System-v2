import { postgresDatabase } from '@plant/pg-legacy/postgres';
import * as schema from './postgres-schema';
const consumables = postgresDatabase(
  'CONSUMABLES_DATABASE_URL',
  'consumables.pool.error',
  '__plantConsumablesPgPool',
  schema,
);
export const getConsumablesDb = consumables.getDb;
export const getConsumablesPool = consumables.getPool;
export const closeConsumablesDb = consumables.close;
