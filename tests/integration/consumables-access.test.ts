import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { eq, and } from 'drizzle-orm';
import { createUser, setAppGrant, setGrant, getAuthDb, authSchema, closeAuthDb } from '@plant/auth-core';
import { AppError, type Identity } from '@plant/contracts';
if (process.env.TEST_DATABASE !== '1' || !process.env.AUTH_DATABASE_URL?.includes('127.0.0.1:13306'))
  throw Error('Integration tests require the isolated test database on localhost:13306.');
const actor: Identity = {
  id: randomUUID(),
  name: 'Access test',
  email: 'access@example.test',
  position: '',
  portalAdmin: true,
  mustChangePassword: false,
  grants: [],
};
test('role-only grants preserve Bag Filter, reject location fields and revoke independently', async () => {
  const { id } = await createUser(actor, {
    name: 'Access fixture',
    email: randomUUID() + '@example.test',
    password: 'temporary-stock-password',
  });
  await setGrant(actor, id, { appId: 'bag-filter', role: 'viewer', equipment: ['561-BF1'] });
  const read = () => getAuthDb().select().from(authSchema.grants).where(eq(authSchema.grants.userId, id));
  for (const role of ['viewer', 'operator', 'storekeeper', 'admin']) {
    await setAppGrant(actor, id, 'consumables', { appId: 'consumables', role });
    assert.equal((await read()).find((g) => g.appId === 'consumables')!.scope, null);
  }
  await assert.rejects(
    setAppGrant(actor, id, 'consumables', { appId: 'consumables', role: 'viewer', locationIds: [] }),
    (e) => e instanceof AppError && e.status === 400,
  );
  assert.equal((await read()).find((g) => g.appId === 'consumables')!.role, 'admin');
  await setAppGrant(actor, id, 'consumables', null);
  assert.deepEqual(
    (await read()).map((g) => g.appId),
    ['bag-filter'],
  );
});
after(async () => {
  await closeAuthDb();
});
