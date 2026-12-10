import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { hashPassword } from 'better-auth/crypto';
import { drizzle } from 'drizzle-orm/mysql2';
import { migrate } from 'drizzle-orm/mysql2/migrator';
import mysql from 'mysql2/promise';
import {
  authYoloBrowseTable,
  authYoloUpdateTableRow,
  closeAuthDb,
  createUser,
  identityForCookie,
  login,
} from '@plant/auth-core';
import {
  activity,
  auditHistory,
  bagYoloBrowseTable,
  batchHistory,
  cancelReplacement,
  canonicalReplacement,
  closeBagDb,
  createReplacement,
  dashboard,
  encodeCursor,
  portalSummary,
  positionHistory,
  seedEquipment,
  snapshot,
} from '@plant/bag-core';
import { equipmentPositions, getEquipment, positionLabel, wibYear, type Identity } from '@plant/contracts';
import { closeCompressedAirDb, compressedAirDatabaseReady } from '@plant/compressed-air-core';
import { closeConsumablesDb } from '@plant/consumables-core';
import {
  closeDrawingsDb,
  createDrawing,
  createRequest,
  drawingsDashboard,
  drawingsDatabaseReady,
  listDrawings,
} from '@plant/drawings-core';
import { buildAuth } from '../packages/auth-core/src/auth';
import * as mysqlAuthSchema from '../packages/auth-core/src/schema';
import { verifiedReadings } from '../packages/compressed-air-core/src/observations';
import { databases, postgresClient } from './postgres-databases';
import { checkR22Runtime, seedR22Fixture } from './test-postgres-r22';

const context = execFileSync('docker', ['context', 'show'], { encoding: 'utf8' }).trim();
const contextInfo = JSON.parse(execFileSync('docker', ['context', 'inspect', context], { encoding: 'utf8' }));
if (!/^(npipe|unix):\/\//.test(contextInfo[0]?.Endpoints.docker.Host))
  throw new Error('Jalankan uji sintetis dengan Docker Engine lokal.');
if (process.env.DOCKER_HOST || process.env.DOCKER_CONTEXT)
  throw new Error('Hapus override Docker sebelum menjalankan uji sintetis.');

function docker(args: string[], env = process.env) {
  return execFileSync('docker', ['--context', context, ...args], { encoding: 'utf8', env }).trim();
}

const runId = randomBytes(8).toString('hex');
const password = randomBytes(24).toString('hex');
const migratorPassword = randomBytes(24).toString('hex');
const runtimePassword = randomBytes(24).toString('hex');
const names: string[] = [];
const fixturePassword = 'synthetic-postgres-fixture';
const fixtureOrigin = 'http://localhost';
const fixtureEquipment = getEquipment('421-BF1')!;
const fixturePositions = equipmentPositions(fixtureEquipment).slice(0, 500);
const migratedBatch = {
  equipmentCode: fixtureEquipment.code,
  positions: fixturePositions.slice(0, 251),
  installedAt: '2026-11-30T17:00:00.123Z',
  reason: 'Café 100%_ fixture',
  wo: '',
};
process.env.PUBLIC_ORIGIN = fixtureOrigin;
process.env.ALLOW_INSECURE_LOCAL_HTTP = 'true';
process.env.AUTH_SECRET = randomBytes(32).toString('hex');
process.env.NODE_ENV = 'test';
const pgClients: ReturnType<typeof postgresClient>[] = [];

function container(
  engine: string,
  image: string,
  port: number,
  data: string,
  extra: string[],
  options: string[] = [],
) {
  const name = 'plant-pg-transfer-' + engine + '-' + runId;
  docker(
    [
      'run',
      '--detach',
      '--rm',
      '--name',
      name,
      '--label',
      'plant.pg-transfer=' + runId,
      '--publish',
      '127.0.0.1::' + port,
      '--tmpfs',
      data + ':rw,size=768m',
      '--cpus',
      '1',
      '--memory',
      '1024m',
      '--env',
      'MYSQL_ROOT_PASSWORD',
      '--env',
      'MYSQL_ROOT_HOST',
      '--env',
      'POSTGRES_PASSWORD',
      ...options,
      image,
      ...extra,
    ],
    {
      ...process.env,
      MYSQL_ROOT_PASSWORD: password,
      MYSQL_ROOT_HOST: '%',
      POSTGRES_PASSWORD: password,
      PLANT_POSTGRES_MIGRATION_PASSWORD: migratorPassword,
      AUTH_DB_PASSWORD: runtimePassword,
      BAG_DB_PASSWORD: runtimePassword,
      CONSUMABLES_DB_PASSWORD: runtimePassword,
      DRAWINGS_DB_PASSWORD: runtimePassword,
      COMPRESSED_AIR_DB_PASSWORD: runtimePassword,
    },
  );
  names.push(name);
  const address = docker(['port', name, port + '/tcp']);
  assert.match(address, /^127\.0\.0\.1:\d+$/);
  return address;
}

async function waitReady(connect: () => Promise<void>) {
  const deadline = Date.now() + 90_000;
  for (;;) {
    try {
      await connect();
      return;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await setTimeout(500);
    }
  }
}

const casSessionId = '00000000-0000-4000-8000-00000000ca51';
async function seedCasFixture(source: mysql.Connection) {
  const at = '2026-11-30 17:00:00.123';
  await source.query(
    "INSERT INTO plant_compressed_air.cas_sessions (id,area_id,business_date,status,owner_id,owner_name,current_revision,version,created_at,updated_at,submitted_at) VALUES (?,'rmk1-process','2026-12-01','submitted','user-fixture','Fixture',1,1,?,?,?)",
    [casSessionId, at, at, at],
  );
  await source.query(
    "INSERT INTO plant_compressed_air.cas_session_revisions (id,session_id,revision,measured_at,submitted_at,submitted_by_id,submitted_by_name) VALUES (UUID(),?,1,?,?,'user-fixture','Fixture')",
    [casSessionId, at, at],
  );
  await source.query(
    "INSERT INTO plant_compressed_air.cas_readings (id,session_id,revision,equipment_id,kind,status,pdp_c,measured_at) SELECT UUID(),?,1,id,'dryer','load',-12.345,? FROM plant_compressed_air.cas_equipment WHERE sec='D31-AY1'",
    [casSessionId, at],
  );
}

function command(file: string, env: NodeJS.ProcessEnv, args: string[] = []) {
  return execFileSync(process.execPath, ['--import', 'tsx', file, ...args], {
    encoding: 'utf8',
    env,
    timeout: 90_000,
  });
}

async function signIn(auth: ReturnType<typeof buildAuth>) {
  const response = await auth.handler(
    new Request(fixtureOrigin + '/auth/api/sign-in/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', origin: fixtureOrigin },
      body: JSON.stringify({ email: 'cafe@example.test', password: fixturePassword }),
    }),
  );
  assert.equal(response.status, 200);
  const cookies = response.headers.getSetCookie().map((cookie) => cookie.split(';', 1)[0]);
  assert.ok(cookies.length);
  return cookies.join('; ');
}

async function seed(source: mysql.Connection) {
  const time = '2026-11-30 17:00:00.123';
  await source.query(
    'INSERT INTO plant_auth.users (id,name,email,created_at,updated_at,portal_admin,must_change_password) VALUES (?,?,?,?,?,1,0)',
    ['user-fixture', 'Café', 'cafe@example.test', time, time],
  );
  await source.query(
    'INSERT INTO plant_auth.accounts (id,account_id,provider_id,user_id,password,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    [
      'account-fixture',
      'user-fixture',
      'credential',
      'user-fixture',
      await hashPassword(fixturePassword),
      time,
      time,
    ],
  );
  await source.query(
    "INSERT INTO plant_auth.applications (id,name,status,path) VALUES ('drawings','Drawing Control','active','/drawings')",
  );
  await source.query(
    "INSERT INTO plant_auth.app_grants (user_id,app_id,role,equipment,scope) VALUES ('user-fixture','drawings','admin','[]',NULL)",
  );

  await source.query('INSERT INTO plant_bag_filter.equipment (code,per_side) VALUES (?,?)', [
    fixtureEquipment.code,
    fixtureEquipment.perSide,
  ]);
  await source.query(
    'INSERT INTO plant_bag_filter.coordinates (equipment_code,side,compartment,col,row_no) VALUES ?',
    [migratedBatch.positions.map((p) => [fixtureEquipment.code, p.side, p.compartment, p.column, p.row])],
  );
  await source.query(
    'INSERT INTO plant_bag_filter.replacement_batches (id,equipment_code,actor_id,actor_name,installed_at,reason,wo,created_at,idempotency_key,request_hash,position_count) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    [
      'batch-fixture',
      fixtureEquipment.code,
      'user-fixture',
      'Café',
      time,
      migratedBatch.reason,
      migratedBatch.wo,
      time,
      'idem-fixture',
      createHash('sha256')
        .update(JSON.stringify(canonicalReplacement(migratedBatch)))
        .digest('hex'),
      251,
    ],
  );
  await source.query(
    'INSERT INTO plant_bag_filter.installations (id,batch_id,equipment_code,side,compartment,col,row_no,installed_at) VALUES ?',
    [
      migratedBatch.positions.map((p, i) => [
        (9_007_199_254_740_993n + BigInt(i)).toString(),
        'batch-fixture',
        fixtureEquipment.code,
        p.side,
        p.compartment,
        p.column,
        p.row,
        time,
      ]),
    ],
  );
  await source.query('ALTER TABLE plant_bag_filter.installations AUTO_INCREMENT = 9007199254741999');
  await source.query(
    'INSERT INTO plant_bag_filter.bag_audit (id,equipment_code,actor_id,actor_name,action,details,created_at) VALUES (?,?,?,?,?,?,?)',
    ['audit-fixture', fixtureEquipment.code, 'user-fixture', 'Café', 'fixture', '{"test":true}', time],
  );

  await seedR22Fixture(source);
  await source.query(
    'INSERT INTO plant_drawings.drawings (id,number,title,hac,description,owner_id,owner_name,uploader_id,uploader_name,source,current_revision_id,work_status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    [
      'drawing-fixture',
      'DR-Café-01',
      'Café – léngkap',
      'C',
      'fixture\nbaris dua',
      'user-fixture',
      'Café',
      'user-fixture',
      'Café',
      'standard',
      'revision-fixture',
      'check_rejected',
      time,
      time,
    ],
  );
  await source.query(
    'INSERT INTO plant_drawings.drawing_revisions (id,drawing_id,revision_no,status,created_by_id,created_by_name,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    ['revision-fixture', 'drawing-fixture', '0', 'check_rejected', 'user-fixture', 'Café', time, time],
  );
  await source.query('INSERT INTO plant_drawings.drawing_sequences (kind,year,`last_value`) VALUES (?,?,?)', [
    'request',
    wibYear(),
    42,
  ]);
}

async function checkDrawingsRuntime(actor: Identity) {
  await drawingsDatabaseReady();
  const library = await listDrawings(
    actor,
    new URLSearchParams('tab=wip&q=cafe&from=2026-12-01&to=2026-12-01'),
  );
  assert.equal(library.items.length, 1);
  assert.equal(library.items[0].number, 'DR-Café-01');
  assert.equal(library.items[0].updatedAt, '2026-11-30T17:00:00.123Z');
  assert.equal((await drawingsDashboard(actor, undefined, null)).rejected, 1);

  const drawing = { number: 'DR-fixture-race', title: 'Drawing sintetis', hac: 'QA' };
  await assert.rejects(createDrawing(actor, { ...drawing, number: 'dr-cafe-01' }, 'draw-duplicate'), {
    status: 409,
    code: 'DUPLICATE_NUMBER',
  });
  const [first, retry] = await Promise.all([
    createDrawing(actor, drawing, 'draw-concurrent'),
    createDrawing(actor, drawing, 'draw-concurrent'),
  ]);
  assert.deepEqual(first.body, retry.body);
  assert.notEqual(first.replayed, retry.replayed);
  await assert.rejects(createDrawing(actor, { ...drawing, title: 'Berbeda' }, 'draw-concurrent'), {
    status: 409,
    code: 'IDEMPOTENCY_CONFLICT',
  });

  const request = { hac: 'QA', description: 'Fixture migrasi', purpose: 'Verifikasi sekuens' };
  const next = await Promise.all([
    createRequest(actor, request, 'request-concurrent-1'),
    createRequest(actor, request, 'request-concurrent-2'),
  ]);
  assert.deepEqual(next.map(({ body }) => body.number).sort(), [
    `DRQ-${wibYear()}-000043`,
    `DRQ-${wibYear()}-000044`,
  ]);
}

async function checkBagRuntime(actor: Identity) {
  const code = fixtureEquipment.code;
  const now = Date.parse('2026-12-11T00:00:00+07:00');
  const migratedId = '9007199254740993';
  const position = fixturePositions[0];
  const migrated = await snapshot(code, now);
  assert.equal(migrated.recorded, 251);
  assert.equal(migrated.positions.find((p) => p.id === migratedId)?.installedAt, migratedBatch.installedAt);
  assert.equal((await createReplacement(actor, migratedBatch, 'idem-fixture')).replayed, true);
  assert.equal(
    (await batchHistory(code, positionLabel(position, fixtureEquipment).toLowerCase())).items[0].id,
    'batch-fixture',
  );
  assert.equal((await batchHistory(code, '2026-12-01 00:00')).items[0].id, 'batch-fixture');
  const workbench = await bagYoloBrowseTable(actor, 'installations', { q: 'batch-fixture' });
  assert.equal(workbench.rows[0].id, '9007199254741243');
  assert.equal(workbench.rows[0].installed_at, migratedBatch.installedAt);

  await seedEquipment();
  const payload = {
    equipmentCode: code,
    brand: 'Filtras',
    positions: fixturePositions,
    installedAt: '2025-12-31T17:00:00.000Z',
    reason: 'Cafe 100 extra',
    wo: 'É',
  };
  const older = await createReplacement(
    actor,
    {
      ...payload,
      installedAt: '2025-12-31T16:59:59.999Z',
      positions: [position],
      wo: '-',
    },
    'bag-before-wib',
  );
  const concurrent = await Promise.all([1, 2].map(() => createReplacement(actor, payload, 'bag-2026-wib')));
  const { batchId } = concurrent[0];
  assert.deepEqual(concurrent.map((r) => r.replayed).sort(), [false, true]);
  assert.ok(concurrent.every((r) => r.batchId === batchId && r.count === 500));
  await assert.rejects(createReplacement(actor, { ...payload, wo: 'different' }, 'bag-2026-wib'), {
    status: 409,
  });
  assert.deepEqual(
    (await batchHistory(code, '100%_')).items.map((r) => r.id),
    ['batch-fixture'],
  );
  assert.equal((await snapshot(code, now)).recorded, 500);
  const summary = await dashboard([code], 2026, now);
  assert.deepEqual(
    summary.series.map((q) => q.total),
    [500, 0, 0, 251],
  );
  assert.equal(summary.previousTotal, 1);
  assert.deepEqual(summary.woCompliance, { bags: 751, bagsWithWo: 500, batches: 2, batchesWithoutWo: 1 });
  assert.equal((await portalSummary(actor, now)).headline.value, 500);
  const history = await positionHistory(code, position, encodeCursor(migratedBatch.installedAt, migratedId));
  assert.deepEqual(
    history.items.map((r) => r.batchId),
    [batchId, older.batchId],
  );
  assert.equal(history.items[1].endedAt, payload.installedAt);
  await assert.rejects(
    positionHistory(code, position, encodeCursor(migratedBatch.installedAt, '9223372036854775808')),
    { status: 400 },
  );

  const cancelled = await Promise.all(
    [1, 2].map(() =>
      cancelReplacement(actor, code, batchId, { reason: 'Fixture rollback' }, 'bag-cancel-wib'),
    ),
  );
  assert.deepEqual(cancelled.map((r) => r.replayed).sort(), [false, true]);
  assert.equal((await snapshot(code, now)).recorded, 251);
  assert.equal(
    (await positionHistory(code, position)).items.find((r) => r.batchId === batchId)?.endedAt,
    null,
  );
  assert.ok(!(await activity([code])).some((r) => r.id === batchId));
  assert.equal(
    (await auditHistory([code])).items.filter((r) => r.action === 'bag.batch_cancelled').length,
    1,
  );
  await assert.rejects(createReplacement(actor, payload, 'bag-2026-wib'), { code: 'BATCH_CANCELLED' });
  console.log(
    JSON.stringify({
      event: 'postgres.bag.runtime.test.passed',
      migratedPositions: 251,
      replacementPositions: 500,
    }),
  );
}

try {
  const mysqlAddress = container('mysql', 'mysql:8.4', 3306, '/var/lib/mysql', [
    '--skip-log-bin',
    '--innodb-buffer-pool-size=64M',
    '--innodb-redo-log-capacity=64M',
  ]);
  const pgAddress = container(
    'postgres',
    'postgres:18.7-alpine@sha256:4239b4eefbca93fc6c8acc998198c6fdccfdf74d1c05f4aebf882998bdc01411',
    5432,
    '/var/lib/postgresql',
    [],
    [
      '--mount',
      'type=bind,source=' +
        resolve('infra/postgres/init.sh') +
        ',target=/docker-entrypoint-initdb.d/01-plant.sh,readonly',
      '--env',
      'PLANT_POSTGRES_MIGRATION_PASSWORD',
      '--env',
      'AUTH_DB_PASSWORD',
      '--env',
      'BAG_DB_PASSWORD',
      '--env',
      'CONSUMABLES_DB_PASSWORD',
      '--env',
      'DRAWINGS_DB_PASSWORD',
      '--env',
      'COMPRESSED_AIR_DB_PASSWORD',
    ],
  );
  const sourceUrl = 'mysql://root:' + password + '@' + mysqlAddress;
  const adminUrl = new URL('postgresql://postgres:' + password + '@' + pgAddress + '/postgres');
  const targetUrl = new URL(
    'postgresql://plant_migrate:' + migratorPassword + '@' + pgAddress + '/plant_auth',
  );
  await Promise.all([
    waitReady(async () => {
      const mysqlClient = await mysql.createConnection(sourceUrl);
      await mysqlClient.end();
    }),
    waitReady(async () => {
      const client = postgresClient(adminUrl, 'postgres');
      try {
        await client.connect();
        await client.query('SELECT 1');
      } finally {
        await client.end();
      }
    }),
  ]);
  const source = await mysql.createConnection(sourceUrl);
  try {
    for (const { name, core } of databases) {
      await source.query('CREATE DATABASE ' + name + ' CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci');
      const schemaClient = await mysql.createConnection(sourceUrl + '/' + name);
      try {
        await migrate(drizzle(schemaClient), { migrationsFolder: 'packages/' + core + '/migrations' });
      } finally {
        await schemaClient.end();
      }
    }
    await seed(source);
    await seedCasFixture(source);
  } finally {
    await source.end();
  }

  const sourceAuthClient = await mysql.createConnection({ uri: sourceUrl + '/plant_auth', timezone: 'Z' });
  let cookie: string;
  try {
    const auth = buildAuth(() =>
      drizzleAdapter(drizzle(sourceAuthClient), {
        provider: 'mysql',
        schema: mysqlAuthSchema,
        transaction: true,
      }),
    );
    cookie = await signIn(auth);
  } finally {
    await sourceAuthClient.end();
  }

  const dump = execFileSync(
    'docker',
    [
      '--context',
      context,
      'exec',
      names[0],
      'sh',
      '-ec',
      'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysqldump -uroot --single-transaction --no-tablespaces --set-gtid-purged=OFF --tz-utc --databases "$@"',
      'dump',
      ...databases.map(({ name }) => name),
    ],
    { maxBuffer: 4 * 1024 * 1024 },
  );
  const restoredAddress = container('restore', 'mysql:8.4', 3306, '/var/lib/mysql', [
    '--skip-log-bin',
    '--innodb-buffer-pool-size=64M',
    '--innodb-redo-log-capacity=64M',
  ]);
  const restoredUrl = 'mysql://root:' + password + '@' + restoredAddress;
  await waitReady(async () => {
    const client = await mysql.createConnection(restoredUrl);
    await client.end();
  });
  execFileSync(
    'docker',
    [
      '--context',
      context,
      'exec',
      '-i',
      names.at(-1)!,
      'sh',
      '-ec',
      'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot',
    ],
    { input: dump },
  );

  const env = {
    ...process.env,
    PLANT_MYSQL_SOURCE_URL: restoredUrl,
    PLANT_POSTGRES_TARGET_URL: targetUrl.toString(),
  };
  console.log(command('scripts/postgres-baseline.ts', env).trim());
  command('scripts/postgres-baseline.ts', env); // Running the journal again is safe.
  const verify = async (name: string) => {
    const client = postgresClient(targetUrl, name);
    pgClients.push(client);
    await client.connect();
    return client;
  };
  const [auth, bag, stock, draw, cas] = await Promise.all(databases.map(({ name }) => verify(name)));

  assert.throws(
    () => command('scripts/postgres-transfer.ts', env, ['--initialize-cas']),
    /CAS ditemukan pada sumber/,
  );
  await draw.query('ALTER TABLE drawings ADD CHECK (char_length(title) < 4)');
  assert.throws(() => command('scripts/postgres-transfer.ts', env), /23514/);
  for (const [index, client] of [auth, bag, stock, draw, cas].entries()) {
    const table = ['users', 'installations', 'materials', 'drawings', 'cas_areas'][index];
    assert.equal((await client.query('SELECT count(*) AS n FROM ' + table)).rows[0].n, '0');
  }
  const {
    rows: [check],
  } = await draw.query(
    "SELECT conname FROM pg_constraint WHERE contype = 'c' AND conrelid = 'drawings'::regclass",
  );
  assert.equal(check.conname, 'drawings_title_check');
  await draw.query('ALTER TABLE drawings DROP CONSTRAINT drawings_title_check');

  const report = JSON.parse(command('scripts/postgres-transfer.ts', env).trim());
  assert.equal(report.event, 'postgres.transfer.complete');
  assert.equal(report.tables.length, 53);
  assert.equal(report.casSource, 'transferred');
  assert.equal(report.installationIdentityNext, '9007199254741999');
  assert.throws(() => command('scripts/postgres-transfer.ts', env), /Target harus kosong/);
  assert.equal((await auth.query('SELECT count(*) AS n FROM sessions')).rows[0].n, '1');
  const runtimeUrl = new URL(targetUrl);
  runtimeUrl.username = 'plant_auth';
  runtimeUrl.password = runtimePassword;
  const authRuntime = postgresClient(runtimeUrl, 'plant_auth');
  const casRuntimeUrl = new URL(targetUrl);
  casRuntimeUrl.pathname = '/plant_compressed_air';
  casRuntimeUrl.username = 'plant_compressed_air';
  casRuntimeUrl.password = runtimePassword;
  process.env.COMPRESSED_AIR_DATABASE_URL = casRuntimeUrl.toString();
  await compressedAirDatabaseReady();
  assert.equal((await cas.query('SELECT count(*) AS n FROM cas_areas')).rows[0].n, '10');
  const {
    rows: [dryer],
  } = await cas.query<{ id: string }>("SELECT id FROM cas_equipment WHERE sec='D31-AY1'");
  const [reading] = await verifiedReadings([dryer.id], '2026-12-01', '2026-12-01');
  assert.equal(reading.sessionId, casSessionId);
  assert.equal(reading.pdpC, '-12.345');
  assert.equal(reading.inletC, null);
  assert.equal(reading.measuredAt.toISOString(), '2026-11-30T17:00:00.123Z');
  assert.ok(
    report.tables.some(
      (row: { database: string; table: string; rows: number }) =>
        row.database === 'plant_compressed_air' && row.table === 'cas_equipment' && row.rows > 0,
    ),
  );

  const crossDatabase = postgresClient(runtimeUrl, 'plant_drawings');
  pgClients.push(authRuntime, crossDatabase);
  await authRuntime.connect();
  await assert.rejects(crossDatabase.connect(), { code: '42501' });
  await assert.rejects(authRuntime.query('CREATE TABLE unauthorized (id integer)'), { code: '42501' });
  process.env.AUTH_DATABASE_URL = runtimeUrl.toString();
  delete process.env.YOLO_ADMIN_EMAILS;
  const identity = await identityForCookie(cookie);
  assert.equal(identity.id, 'user-fixture');
  assert.deepEqual(identity.grants, [{ appId: 'drawings', role: 'admin' }]);

  const attemptLogin = (password: string) =>
    login(
      new Request(fixtureOrigin + '/auth/api/sign-in/email', {
        method: 'POST',
        headers: { origin: fixtureOrigin },
      }),
      {
        email: 'cafe@example.test',
        password,
      },
    );
  const failed = await Promise.all([
    attemptLogin('incorrect-fixture-password'),
    attemptLogin('incorrect-fixture-password'),
  ]);
  assert.deepEqual(
    failed.map((response) => response.status),
    [401, 401],
  );
  assert.equal((await auth.query('SELECT attempts FROM login_attempts')).rows[0].attempts, 2);
  const signedIn = await attemptLogin(fixturePassword);
  assert.equal(signedIn.status, 200);
  assert.deepEqual(await signedIn.json(), { ok: true });
  assert.equal((await auth.query('SELECT count(*) AS n FROM login_attempts')).rows[0].n, '0');
  assert.equal((await auth.query('SELECT count(*) AS n FROM sessions')).rows[0].n, '2');

  process.env.YOLO_ADMIN_EMAILS = 'cafe@example.test';
  const operator = await identityForCookie(cookie);
  assert.equal(operator.yoloAdmin, true);
  const users = await authYoloBrowseTable(operator, 'users', { q: 'cafe' });
  assert.equal(users.total, 1);
  assert.equal(users.rows[0].name, 'Café');
  const updated = await authYoloUpdateTableRow(operator, 'users', {
    key: { id: identity.id },
    patch: { position: 'QA PostgreSQL', email_verified: true },
  });
  assert.equal(updated.row.email_verified, true);
  assert.equal((await identityForCookie(cookie)).position, 'QA PostgreSQL');
  await assert.rejects(
    createUser(identity, { email: 'CAFE@example.test', name: 'Duplicate User', password: fixturePassword }),
    { status: 409 },
  );
  assert.equal(
    (await stock.query('SELECT pack_size FROM materials')).rows[0].pack_size,
    '999999999999.123456',
  );
  assert.equal((await bag.query('SELECT count(*) AS n FROM installations')).rows[0].n, '251');
  assert.equal((await bag.query('SELECT batch_id FROM bag_audit')).rows[0].batch_id, null);
  assert.equal(
    (await bag.query("SELECT nextval(pg_get_serial_sequence('public.installations','id')) AS id")).rows[0].id,
    '9007199254741999',
  );
  assert.equal((await draw.query('SELECT number_active FROM drawings')).rows[0].number_active, 'DR-Café-01');
  const bagRuntimeUrl = new URL(targetUrl);
  bagRuntimeUrl.pathname = '/plant_bag_filter';
  bagRuntimeUrl.username = 'plant_bag';
  bagRuntimeUrl.password = runtimePassword;
  process.env.BAG_DATABASE_URL = bagRuntimeUrl.toString();
  await checkBagRuntime(operator);
  const stockRuntimeUrl = new URL(targetUrl);
  stockRuntimeUrl.pathname = '/plant_consumables';
  stockRuntimeUrl.username = 'plant_consumables';
  stockRuntimeUrl.password = runtimePassword;
  process.env.CONSUMABLES_DATABASE_URL = stockRuntimeUrl.toString();
  await checkR22Runtime(operator, stock);
  const drawingsRuntimeUrl = new URL(targetUrl);
  drawingsRuntimeUrl.pathname = '/plant_drawings';
  drawingsRuntimeUrl.username = 'plant_drawings';
  drawingsRuntimeUrl.password = runtimePassword;
  process.env.DRAWINGS_DATABASE_URL = drawingsRuntimeUrl.toString();
  await checkDrawingsRuntime(operator);
  console.log(
    JSON.stringify({
      event: 'postgres.transfer.test.passed',
      tables: report.tables.length,
      installations: 251,
    }),
  );
} finally {
  await Promise.allSettled([
    closeAuthDb(),
    closeBagDb(),
    closeCompressedAirDb(),
    closeConsumablesDb(),
    closeDrawingsDb(),
    ...pgClients.map((client) => client.end()),
  ]);
  const owned = new Set(
    docker(['ps', '-a', '--filter', 'label=plant.pg-transfer=' + runId, '--format', '{{.Names}}']).split(
      /\r?\n/,
    ),
  );
  for (const name of names.reverse()) {
    if (owned.has(name)) docker(['stop', name]);
  }
}
