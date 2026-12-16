import type { PgTable } from 'drizzle-orm/pg-core';
import pg from 'pg';
import * as auth from '../packages/auth-core/src/postgres-schema';
import * as bag from '../packages/bag-core/src/postgres-schema';
import * as consumables from '../packages/consumables-core/src/postgres-schema';
import * as drawings from '../packages/drawings-core/src/postgres-schema';
import * as cas from '../packages/compressed-air-core/src/schema';

type Database = {
  name: string;
  core: string;
  tables: PgTable[];
};

export const postgresOnlyTables = new Set(['search_outbox', 'search_settings', 'preview_warm_jobs']);

export function isPostgresOnlyTable(name: string): boolean {
  return postgresOnlyTables.has(name);
}

// Load parents before children. The application has no physical foreign keys in Drawing.
export const databases: readonly Database[] = [
  {
    name: 'plant_auth',
    core: 'auth-core',
    tables: [
      auth.user,
      auth.applications,
      auth.session,
      auth.account,
      auth.grants,
      auth.verification,
      auth.audit,
      auth.loginAttempts,
      auth.dataMigrations,
      auth.searchSettings,
    ],
  },
  {
    name: 'plant_bag_filter',
    core: 'bag-core',
    tables: [
      bag.equipmentTable,
      bag.coordinates,
      bag.batches,
      bag.installations,
      bag.batchCancellations,
      bag.bagAudit,
      bag.dataMigrations,
    ],
  },
  {
    name: 'plant_consumables',
    core: 'consumables-core',
    tables: [
      consumables.materials,
      consumables.locations,
      consumables.inventory,
      consumables.documents,
      consumables.documentSequences,
      consumables.movements,
      consumables.idempotency,
      consumables.audit,
      consumables.imports,
      consumables.searchOutbox,
    ],
  },
  {
    name: 'plant_drawings',
    core: 'drawings-core',
    tables: Object.values(drawings),
  },
  {
    name: 'plant_compressed_air',
    core: 'compressed-air-core',
    tables: [
      cas.areas,
      cas.equipment,
      cas.thresholds,
      cas.importBatches,
      cas.sessions,
      cas.revisions,
      cas.breakdowns,
      cas.readings,
      cas.breakdownUpdates,
      cas.relationships,
      cas.watchlist,
      cas.watchlistUpdates,
      cas.meterEvents,
      cas.importRows,
      cas.idempotency,
      cas.audit,
    ],
  },
];

export class CutoverError extends Error {}

export function endpoint(variable: string, protocols: readonly string[]) {
  let url: URL;
  try {
    url = new URL(process.env[variable] || '');
  } catch {
    throw new CutoverError(variable + ' wajib berisi URL database.');
  }
  if (!url.hostname || !protocols.includes(url.protocol))
    throw new CutoverError('Protokol atau host tidak valid pada ' + variable + '.');
  return url;
}

export function postgresClient(base: URL, database: string) {
  const url = new URL(base);
  url.pathname = '/' + database;
  return new pg.Client({
    connectionString: url.toString(),
    connectionTimeoutMillis: 15_000,
    application_name: 'plant-postgres-cutover',
  });
}

export async function takeCutoverLock(client: pg.Client) {
  const { rows } = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock(71845392) AS locked');
  if (!rows[0]?.locked) throw new CutoverError('Baseline atau transfer lain sedang berjalan.');
}

export function reportFailure(event: string, stage: string, error: unknown) {
  const code =
    error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined;
  console.error(
    JSON.stringify({ event, stage, code, reason: error instanceof CutoverError ? error.message : undefined }),
  );
  process.exitCode = 1;
}
