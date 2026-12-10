import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { eq } from 'drizzle-orm';
import { appCatalog } from '@plant/contracts';
import { authSchema, closeAuthDb, getAuthDb } from '@plant/auth-core';
if (process.env.TEST_DATABASE !== '1' || !process.env.AUTH_DATABASE_URL?.includes('127.0.0.1:13306'))
  throw Error('Integration tests require the isolated test database on localhost:13306.');
after(closeAuthDb);

test('db:migrate on an existing install restores catalog names', async () => {
  const { applications } = authSchema;
  const app = appCatalog[0];
  await getAuthDb().update(applications).set({ name: 'Nama lama' }).where(eq(applications.id, app.id));

  const output = execFileSync(
    process.execPath,
    ['--import', 'tsx', 'scripts/postgres-baseline.ts', '--seed'],
    {
      encoding: 'utf8',
    },
  );

  assert.match(output, /"event":"postgres.seed.complete","firstInstall":false/);
  const [row] = await getAuthDb().select().from(applications).where(eq(applications.id, app.id));
  assert.equal(row.name, app.name);
  assert.equal((await getAuthDb().select().from(applications)).length, appCatalog.length);
});
