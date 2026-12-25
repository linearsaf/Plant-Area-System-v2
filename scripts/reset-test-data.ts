import { psqlExec } from '../tests/e2e/helpers/fixture-client.ts';

if (process.env.TEST_DATABASE !== '1') throw Error('Only the isolated test deployment may be reset.');
for (const [key, tables] of [
  [
    'BAG_MIGRATION_DATABASE_URL',
    ['bag_audit', 'batch_cancellations', 'installations', 'replacement_batches'],
  ],
  [
    'COMPRESSED_AIR_MIGRATION_DATABASE_URL',
    [
      'cas_import_rows',
      'cas_import_batches',
      'cas_watchlist_updates',
      'cas_watchlist',
      'cas_meter_events',
      'cas_relationships',
      'cas_breakdown_updates',
      'cas_readings',
      'cas_session_revisions',
      'cas_breakdowns',
      'cas_sessions',
      'cas_idempotency',
      'cas_audit',
    ],
  ],
  [
    'AUTH_MIGRATION_DATABASE_URL',
    ['auth_audit', 'app_grants', 'sessions', 'accounts', 'verifications', 'login_attempts', 'users'],
  ],
] as const) {
  const url = new URL(process.env[key] || '');
  if (url.protocol !== 'postgresql:' || url.host !== '127.0.0.1:13306' || !url.pathname.startsWith('/plant_'))
    throw Error('Refusing a non-test database.');
  const database = url.pathname.slice(1);
  const statements = ['BEGIN;', ...tables.map((table) => `DELETE FROM "${table}";`), 'COMMIT;'].join('\n');
  psqlExec(database, statements);
}
console.log('Isolated test transactions and accounts cleared; catalog and coordinates retained.');
