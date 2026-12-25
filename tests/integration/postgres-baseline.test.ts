import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { appCatalog } from '@plant/contracts';
import { authSchema, closeAuthDb, getAuthDb } from '@plant/auth-core';
if (process.env.TEST_DATABASE !== '1' || !process.env.AUTH_DATABASE_URL?.includes('127.0.0.1:13306'))
  throw Error('Integration tests require the isolated test database on localhost:13306.');
after(closeAuthDb);

function runMigrate(): string {
  return execFileSync(
    'docker',
    [
      'compose',
      '--env-file',
      '.test-runtime/stack.env',
      '-p',
      'plant-v2-test',
      '-f',
      'compose.yaml',
      '-f',
      '.test-runtime/compose.yaml',
      'run',
      '--rm',
      '--no-deps',
      'migrate',
    ],
    { encoding: 'utf8' },
  );
}

function parseEvents(output: string): Record<string, unknown>[] {
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

test('plant-worker migrate --seed on an existing install restores catalog names idempotently', async () => {
  const { applications } = authSchema;
  const app = appCatalog[0];
  await getAuthDb().update(applications).set({ name: 'Nama lama' }).where(eq(applications.id, app.id));

  const events = parseEvents(runMigrate());

  assert.ok(events.some((e) => e.event === 'postgres.seed.complete' && e.firstInstall === false));
  const [row] = await getAuthDb().select().from(applications).where(eq(applications.id, app.id));
  assert.equal(row.name, app.name);
  assert.equal((await getAuthDb().select().from(applications)).length, appCatalog.length);
});

test('plant-worker migrate adopts Drizzle journals into _sqlx_migrations idempotently', async () => {
  const migrationUrl = process.env.AUTH_MIGRATION_DATABASE_URL;
  assert.ok(migrationUrl, 'AUTH_MIGRATION_DATABASE_URL must be configured');
  const migrationsDir = 'packages/auth-core/postgres-migrations';
  const sqlFiles = readdirSync(migrationsDir)
    .filter((file) => file.endsWith('.sql'))
    .sort();
  assert.ok(sqlFiles.length >= 3);

  const client = new pg.Client({ connectionString: migrationUrl });
  await client.connect();
  try {
    await client.query('CREATE SCHEMA IF NOT EXISTS drizzle');
    await client.query(`
      CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (
        id SERIAL PRIMARY KEY,
        hash text NOT NULL,
        created_at bigint
      )
    `);
    await client.query('TRUNCATE drizzle.__drizzle_migrations RESTART IDENTITY');
    for (const file of sqlFiles) {
      const hash = createHash('sha256')
        .update(readFileSync(join(migrationsDir, file)))
        .digest('hex');
      await client.query('INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)', [
        hash,
        Date.now(),
      ]);
    }
    await client.query('TRUNCATE public._sqlx_migrations');

    const firstEvents = parseEvents(runMigrate());
    assert.ok(
      firstEvents.some(
        (e) =>
          e.event === 'postgres.migrate.drizzle_adopted' &&
          e.database === 'plant_auth' &&
          e.versions === sqlFiles.length,
      ),
    );
    assert.ok(firstEvents.some((e) => e.event === 'postgres.seed.complete' && e.firstInstall === false));

    const { rows: adopted } = await client.query<{ count: string }>(
      'SELECT COUNT(*) AS count FROM public._sqlx_migrations WHERE success = true',
    );
    assert.equal(Number(adopted[0].count), sqlFiles.length);

    const secondEvents = parseEvents(runMigrate());
    assert.ok(!secondEvents.some((e) => e.event === 'postgres.migrate.drizzle_adopted'));
    assert.ok(secondEvents.some((e) => e.event === 'postgres.seed.complete' && e.firstInstall === false));
  } finally {
    // Keep table count at exact baseline (no leftover drizzle schema for test-operations.ts).
    await client.query('DROP SCHEMA IF EXISTS drizzle CASCADE');
    await client.end();
  }
});
