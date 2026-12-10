import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import {
  appDirectory,
  createUser,
  setAppGrant,
  setGrant,
  updateUserAccess,
  getAuthDb,
  authSchema,
  closeAuthDb,
} from '@plant/auth-core';
import { AppError, drawingsRoles, type Identity } from '@plant/contracts';
if (process.env.TEST_DATABASE !== '1' || !process.env.AUTH_DATABASE_URL?.includes('127.0.0.1:13306'))
  throw Error('Integration tests require the isolated test database on localhost:13306.');
const actor: Identity = {
  id: randomUUID(),
  name: 'Drawings access test',
  email: 'drawings-access@example.test',
  position: '',
  portalAdmin: true,
  mustChangePassword: false,
  grants: [],
};
const fixtureUser = (name: string) =>
  createUser(actor, { name, email: randomUUID() + '@example.test', password: 'temporary-drawing-password' });

test('drawings grants are role-only, reject scope fields and revoke independently', async () => {
  const { id } = await fixtureUser('Drawings fixture');
  await setGrant(actor, id, { appId: 'bag-filter', role: 'viewer', equipment: ['561-BF1'] });
  await setAppGrant(actor, id, 'consumables', { appId: 'consumables', role: 'viewer' });
  const read = () => getAuthDb().select().from(authSchema.grants).where(eq(authSchema.grants.userId, id));
  for (const role of drawingsRoles) {
    await setAppGrant(actor, id, 'drawings', { appId: 'drawings', role });
    const grant = (await read()).find((g) => g.appId === 'drawings')!;
    assert.equal(grant.role, role);
    assert.equal(grant.scope, null);
    assert.equal(grant.equipment, '[]');
  }
  for (const invalid of [
    { appId: 'drawings', role: 'operator' },
    { appId: 'drawings', role: 'admin', equipment: ['561-BF1'] },
    { appId: 'consumables', role: 'admin' },
    'admin',
  ])
    await assert.rejects(
      setAppGrant(actor, id, 'drawings', invalid),
      (e) => e instanceof AppError && e.status === 400,
    );
  assert.equal((await read()).find((g) => g.appId === 'drawings')!.role, 'admin');
  await setAppGrant(actor, id, 'drawings', null);
  assert.deepEqual((await read()).map((g) => g.appId).sort(), ['bag-filter', 'consumables']);
});

test('directory lists active drawings users with role filter and omits email', async () => {
  const leader = await fixtureUser('Directory leader'),
    approver = await fixtureUser('Directory approver'),
    inactive = await fixtureUser('Directory inactive'),
    consumer = await fixtureUser('Directory consumer only');
  await setAppGrant(actor, leader.id, 'drawings', { appId: 'drawings', role: 'leader' });
  await setAppGrant(actor, approver.id, 'drawings', { appId: 'drawings', role: 'approver' });
  await setAppGrant(actor, inactive.id, 'drawings', { appId: 'drawings', role: 'approver' });
  await setAppGrant(actor, consumer.id, 'consumables', { appId: 'consumables', role: 'viewer' });
  await updateUserAccess(actor, inactive.id, { active: false, portalAdmin: false });
  const all = await appDirectory('drawings');
  const ids = new Set(all.map((p) => p.id));
  assert.ok(ids.has(leader.id) && ids.has(approver.id));
  assert.ok(!ids.has(inactive.id) && !ids.has(consumer.id));
  for (const p of all) assert.deepEqual(Object.keys(p).sort(), ['id', 'name', 'position', 'role']);
  await assert.rejects(appDirectory('consumables'), (e) => e instanceof AppError && e.status === 400);
});

after(async () => {
  await closeAuthDb();
});
