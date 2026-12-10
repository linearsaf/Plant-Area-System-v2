import pg from 'pg';
if (process.env.TEST_DATABASE !== '1') throw Error('Only the isolated test deployment may be reset.');
for (const [key, tables] of [
  [
    'BAG_MIGRATION_DATABASE_URL',
    ['bag_audit', 'batch_cancellations', 'installations', 'replacement_batches'],
  ],
  [
    'AUTH_MIGRATION_DATABASE_URL',
    ['auth_audit', 'app_grants', 'sessions', 'accounts', 'verifications', 'login_attempts', 'users'],
  ],
] as const) {
  const url = new URL(process.env[key] || '');
  if (url.protocol !== 'postgresql:' || url.host !== '127.0.0.1:13306' || !url.pathname.startsWith('/plant_'))
    throw Error('Refusing a non-test database.');
  const db = new pg.Client({ connectionString: url.toString() });
  await db.connect();
  try {
    await db.query('BEGIN');
    for (const table of tables) await db.query(`DELETE FROM "${table}"`);
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    await db.end();
  }
}
console.log('Isolated test transactions and accounts cleared; catalog and coordinates retained.');
