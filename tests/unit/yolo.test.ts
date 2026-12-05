import { authWorkbenchTables } from '@plant/auth-core';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AppError,
  browseWorkbenchTable,
  canManageApplicationStatus,
  canManageYoloTarget,
  deleteWorkbenchRows,
  isYoloAdmin,
  isYoloEmail,
  listWorkbenchTables,
  parseYesNoFlag,
  optionalYoloFlag,
  workbenchTransaction,
  parseYoloAdmins,
  requiresTypedYoloConfirmation,
  translateWorkbenchMysqlError,
  updateWorkbenchRow,
  type YoloSqlExecutor,
  type YoloTableSpec,
} from '@plant/contracts';

const specs: readonly YoloTableSpec[] = [
  {
    name: 'users',
    label: 'Users',
    primaryKey: ['id'],
    defaultSort: { column: 'created_at', dir: 'DESC' },
    searchColumns: ['id', 'email', 'name'],
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'email', type: 'string', nullable: false, maxLength: 254 },
      { name: 'name', type: 'string', nullable: false, maxLength: 100 },
      { name: 'secret_hash', type: 'text', nullable: true, masked: true, readOnly: true },
      { name: 'active', type: 'boolean', nullable: false },
      { name: 'attempts', type: 'number', nullable: false },
      { name: 'qty', type: 'decimal', nullable: true },
      { name: 'number_active', type: 'string', nullable: true, generated: true, readOnly: true },
      { name: 'created_at', type: 'datetime', nullable: false },
      { name: 'due_date', type: 'date', nullable: true },
      { name: 'meta', type: 'json', nullable: true },
    ],
  },
  {
    name: 'app_grants',
    label: 'Grants',
    primaryKey: ['user_id', 'app_id'],
    defaultSort: { column: 'user_id', dir: 'ASC' },
    searchColumns: ['user_id', 'app_id'],
    columns: [
      { name: 'user_id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'app_id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'role', type: 'string', nullable: false, maxLength: 16 },
    ],
  },
  {
    name: 'data_migrations',
    label: 'Migrations',
    primaryKey: ['id'],
    defaultSort: { column: 'id', dir: 'ASC' },
    searchColumns: ['id'],
    readOnly: true,
    columns: [{ name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true }],
  },
];

test('YOLO allowlist & typed confirmation helpers', () => {
  assert.deepEqual(parseYoloAdmins('*, all, invalid, Dev@Example.TEST, dev@example.test'), [
    'dev@example.test',
  ]);
  assert.equal(
    isYoloAdmin(
      { email: 'dev@example.test', portalAdmin: true, mustChangePassword: false },
      'dev@example.test',
    ),
    true,
  );
  assert.equal(
    isYoloAdmin({ email: 'dev@example.test', portalAdmin: true, mustChangePassword: false }, '*'),
    false,
  );
  assert.equal(requiresTypedYoloConfirmation({ count: 1, heavyCascade: false, isAudit: false }), false);
  assert.equal(requiresTypedYoloConfirmation({ count: 2 }), true);
  assert.equal(requiresTypedYoloConfirmation({ count: 1, heavyCascade: true }), true);
  assert.equal(requiresTypedYoloConfirmation({ count: 1, isAudit: true }), true);

  const allow = 'me@linearsaf.com, backup@linearsaf.com';
  assert.equal(isYoloEmail('ME@linearsaf.com', allow), true);
  assert.equal(isYoloEmail('bagus.dwi@sig.id', allow), false);
  assert.equal(isYoloEmail('me@linearsaf.com', ''), false);
  assert.equal(isYoloEmail('me@linearsaf.com', '*'), false);

  const otherAdmin = { email: 'bagus.dwi@sig.id', portalAdmin: true, mustChangePassword: false };
  const yoloActor = { email: 'me@linearsaf.com', portalAdmin: true, mustChangePassword: false };
  const yoloPendingPwd = { email: 'me@linearsaf.com', portalAdmin: true, mustChangePassword: true };
  const yoloNonAdmin = { email: 'me@linearsaf.com', portalAdmin: false, mustChangePassword: false };

  // Non-YOLO portalAdmin cannot create/reset/edit a YOLO_ADMIN_EMAILS account
  assert.equal(canManageYoloTarget(otherAdmin, 'ME@linearsaf.com', allow), false);
  assert.equal(canManageYoloTarget(otherAdmin, 'backup@linearsaf.com', allow), false);
  // Non-YOLO portalAdmin CAN manage normal users and other non-YOLO portalAdmins
  assert.equal(canManageYoloTarget(otherAdmin, 'user@sig.id', allow), true);
  assert.equal(canManageYoloTarget(otherAdmin, 'other.admin@sig.id', allow), true);
  // Active YOLO admin CAN manage self and other YOLO accounts
  assert.equal(canManageYoloTarget(yoloActor, 'me@linearsaf.com', allow), true);
  assert.equal(canManageYoloTarget(yoloActor, 'backup@linearsaf.com', allow), true);
  // Pending password change or non-portalAdmin cannot manage protected YOLO targets
  assert.equal(canManageYoloTarget(yoloPendingPwd, 'me@linearsaf.com', allow), false);
  assert.equal(canManageYoloTarget(yoloNonAdmin, 'me@linearsaf.com', allow), false);
  // Empty/wildcard allowlist protects nobody (fail-closed)
  assert.equal(canManageYoloTarget(otherAdmin, 'me@linearsaf.com', ''), true);
  assert.equal(canManageYoloTarget(otherAdmin, 'me@linearsaf.com', '*'), true);

  // parseYesNoFlag is fail-closed (yes|no)
  assert.equal(parseYesNoFlag('yes'), true);
  assert.equal(parseYesNoFlag(' YES '), true);
  assert.equal(parseYesNoFlag('no'), false);
  assert.equal(parseYesNoFlag(''), false);
  assert.equal(parseYesNoFlag(undefined), false);
  assert.equal(parseYesNoFlag('true'), false);
  assert.equal(parseYesNoFlag('*'), false);

  // canManageApplicationStatus obeys ALLOW_PORTAL_ADMIN_APP_STATUS=yes|no
  assert.equal(
    canManageApplicationStatus(otherAdmin, { yoloAdminEmails: allow, allowPortalAdmin: 'no' }),
    false,
  );
  assert.equal(
    canManageApplicationStatus(otherAdmin, { yoloAdminEmails: allow, allowPortalAdmin: '' }),
    false,
  );
  assert.equal(
    canManageApplicationStatus(otherAdmin, { yoloAdminEmails: '', allowPortalAdmin: 'yes' }),
    true,
  );
  assert.equal(
    canManageApplicationStatus(yoloActor, { yoloAdminEmails: allow, allowPortalAdmin: 'no' }),
    true,
  );
  assert.equal(
    canManageApplicationStatus(yoloPendingPwd, { yoloAdminEmails: allow, allowPortalAdmin: 'yes' }),
    false,
  );
  assert.equal(
    canManageApplicationStatus(yoloNonAdmin, { yoloAdminEmails: allow, allowPortalAdmin: 'yes' }),
    false,
  );
});

test('browseWorkbenchTable escapes LIKE wildcards and masks sensitive columns', async () => {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const exec: YoloSqlExecutor = {
    async query<T>(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      if (sql.startsWith('SELECT COUNT(*)')) return [{ cnt: 1 }] as T[];
      return [
        {
          id: 'u1',
          email: 'a_b%c@example.test',
          name: 'Tester',
          secret_hash: '$scrypt$secret',
          active: 1,
          attempts: 0,
          qty: '10.000000',
          number_active: 'DWG-1',
          created_at: new Date('2026-12-01T00:00:00.000Z'),
          due_date: null,
          meta: '{"ok":true}',
        },
      ] as T[];
    },
    async execute() {
      return { affectedRows: 0 };
    },
  };

  const tables = await listWorkbenchTables(specs, exec);
  assert.equal(tables.length, 3);
  assert.equal(tables[2].readOnly, true);

  const page = await browseWorkbenchTable(specs, exec, 'users', { q: '50%_off\\', page: 1, pageSize: 25 });
  assert.equal(page.total, 1);
  assert.equal(page.rows[0].secret_hash, '••••••••');
  assert.equal(page.rows[0].active, true);
  assert.equal(page.rows[0].created_at, '2026-12-01T00:00:00.000Z');
  const countCall = calls.find((c) => c.sql.includes('LIKE ?'));
  assert.ok(countCall);
  assert.equal(countCall.params[0], '%50\\%\\_off\\\\%');
});

test('updateWorkbenchRow enforces allowlist, readOnly, masked, generated, and type coercion', async () => {
  const execCalls: Array<{ sql: string; params: unknown[] }> = [];
  const exec: YoloSqlExecutor = {
    async query<T>() {
      return [
        {
          id: 'u1',
          email: 'new@example.test',
          name: 'Updated',
          secret_hash: 'raw',
          active: 0,
          attempts: 3,
          qty: null,
          number_active: 'DWG-1',
          created_at: new Date('2026-12-01T01:02:03.000Z'),
          due_date: '2026-12-31',
          meta: '{"a":1}',
        },
      ] as T[];
    },
    async execute(sql: string, params: unknown[] = []) {
      execCalls.push({ sql, params });
      return { affectedRows: 1 };
    },
  };

  await assert.rejects(
    updateWorkbenchRow(specs, exec, 'unknown_table', { key: { id: '1' }, patch: { x: 'y' } }),
    (e: unknown) => e instanceof AppError && e.status === 404,
  );
  await assert.rejects(
    updateWorkbenchRow(specs, exec, 'data_migrations', { key: { id: 'm1' }, patch: { id: 'm2' } }),
    (e: unknown) => e instanceof AppError && e.status === 403,
  );
  await assert.rejects(
    updateWorkbenchRow(specs, exec, 'users', { key: { id: 'u1' }, patch: { secret_hash: 'abc' } }),
    (e: unknown) => e instanceof AppError && e.status === 400,
  );
  await assert.rejects(
    updateWorkbenchRow(specs, exec, 'users', { key: { id: 'u1' }, patch: { number_active: 'X' } }),
    (e: unknown) => e instanceof AppError && e.status === 400,
  );
  await assert.rejects(
    updateWorkbenchRow(specs, exec, 'users', { key: { id: 'u1' }, patch: { due_date: 'not-a-date' } }),
    (e: unknown) => e instanceof AppError && e.status === 400,
  );

  const updated = await updateWorkbenchRow(specs, exec, 'users', {
    key: { id: 'u1' },
    patch: {
      email: 'new@example.test',
      active: false,
      attempts: 3,
      qty: null,
      created_at: '2026-12-01T01:02:03.000Z',
      due_date: '2026-12-31',
      meta: '{"a":1}',
    },
  });
  assert.equal(updated.updated, true);
  assert.equal(updated.row.secret_hash, '••••••••');
  assert.equal(execCalls.length, 1);
  assert.ok(execCalls[0].sql.startsWith('UPDATE `users` SET'));
  assert.deepEqual(execCalls[0].params, [
    'new@example.test',
    0,
    3,
    null,
    '2026-12-01 01:02:03.000',
    '2026-12-31',
    '{"a":1}',
    'u1',
  ]);
});

test('deleteWorkbenchRows supports composite keys and translateWorkbenchMysqlError maps MySQL codes', async () => {
  const execCalls: Array<{ sql: string; params: unknown[] }> = [];
  const exec: YoloSqlExecutor = {
    async query<T>() {
      return [] as T[];
    },
    async execute(sql: string, params: unknown[] = []) {
      execCalls.push({ sql, params });
      return { affectedRows: 2 };
    },
  };

  await assert.rejects(
    deleteWorkbenchRows(specs, exec, 'data_migrations', { keys: [{ id: 'm1' }] }),
    (e: unknown) => e instanceof AppError && e.status === 403,
  );
  await assert.rejects(
    deleteWorkbenchRows(specs, exec, 'app_grants', { keys: [{ user_id: 'u1' }] }),
    (e: unknown) => e instanceof AppError && e.status === 400,
  );

  const res = await deleteWorkbenchRows(specs, exec, 'app_grants', {
    keys: [
      { user_id: 'u1', app_id: 'bag-filter' },
      { user_id: 'u2', app_id: 'consumables' },
    ],
  });
  assert.equal(res.deletedCount, 2);
  assert.equal(
    execCalls[0].sql,
    'DELETE FROM `app_grants` WHERE (`user_id` = ? AND `app_id` = ?) OR (`user_id` = ? AND `app_id` = ?)',
  );
  assert.deepEqual(execCalls[0].params, ['u1', 'bag-filter', 'u2', 'consumables']);

  assert.throws(
    () => translateWorkbenchMysqlError({ code: 'ER_DUP_ENTRY' }),
    (e: unknown) => e instanceof AppError && e.status === 409,
  );
  assert.throws(
    () => translateWorkbenchMysqlError({ cause: { code: 'ER_ROW_IS_REFERENCED_2' } }),
    (e: unknown) => e instanceof AppError && e.status === 409,
  );
  assert.throws(
    () => translateWorkbenchMysqlError({ code: 'ER_CHECK_CONSTRAINT_VIOLATED' }),
    (e: unknown) => e instanceof AppError && e.status === 400,
  );
});

test('dangerous switches require a JSON boolean, with omission defaulting to off', () => {
  assert.equal(optionalYoloFlag(undefined), false);
  assert.equal(optionalYoloFlag(false), false);
  assert.equal(optionalYoloFlag(true), true);
  for (const input of [null, 'false', 'true', 0, 1, [], {}])
    assert.throws(
      () => optionalYoloFlag(input),
      (e) => e instanceof AppError && e.status === 400,
    );
});

test('the generic user editor cannot change session-sensitive fields or disable the last admin', async () => {
  const exec: YoloSqlExecutor = {
    async query() {
      throw Error('unexpected read');
    },
    async execute() {
      throw Error('unexpected write');
    },
  };
  for (const patch of [
    { active: 'false' },
    { active: false },
    { portal_admin: '0' },
    { portal_admin: true },
    { email: 'new@example.test' },
  ]) {
    await assert.rejects(
      updateWorkbenchRow(authWorkbenchTables, exec, 'users', { key: { id: 'last' }, patch }),
      (e) => e instanceof AppError && e.status === 400,
    );
  }
});

test('workbench uses one connection and rolls back the change when its audit fails', async () => {
  const events: string[] = [];
  const connection = {
    async beginTransaction() {
      events.push('begin');
    },
    async commit() {
      events.push('commit');
    },
    async rollback() {
      events.push('rollback');
    },
    release() {
      events.push('release');
    },
    async query(statement: string): Promise<[unknown, unknown]> {
      events.push(statement);
      return [{ affectedRows: 1 }, []];
    },
  };
  const pool = {
    async getConnection() {
      return connection;
    },
  };
  for (const fail of [true, false]) {
    events.length = 0;
    const run = workbenchTransaction(pool, async (exec, conn) => {
      assert.equal(conn, connection);
      await exec.execute('update');
      await conn.query('audit');
      if (fail) throw Error('audit failed');
      return 1;
    });
    if (fail) await assert.rejects(run, /audit failed/);
    else assert.equal(await run, 1);
    assert.deepEqual(events, ['begin', 'update', 'audit', fail ? 'rollback' : 'commit', 'release']);
  }
});

test('writing an unchanged value still returns the masked row and missing rows return 404', async () => {
  for (const found of [true, false]) {
    let reads = 0;
    const exec: YoloSqlExecutor = {
      async execute() {
        return { affectedRows: 0 };
      },
      async query<T>() {
        reads++;
        return (found ? [{ id: 'u1', name: 'A', secret_hash: 'private' }] : []) as T[];
      },
    };
    const run = updateWorkbenchRow(specs, exec, 'users', { key: { id: 'u1' }, patch: { name: 'A' } });
    if (found) assert.equal((await run).row.secret_hash, '••••••••');
    else await assert.rejects(run, (e) => e instanceof AppError && e.status === 404);
    assert.equal(reads, 1);
  }
});
