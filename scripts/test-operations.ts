import { execFile, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { readdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { request } from '@playwright/test';
import { databases } from './postgres-databases';

if (process.env.TEST_DATABASE !== '1' || process.env.PUBLIC_ORIGIN !== 'https://localhost:8443')
  throw Error('Only the isolated test deployment may be used.');
const run = promisify(execFile);
const compose = ['compose', '--env-file', '.test-runtime/stack.env'];
const source = [...compose, '-p', 'plant-v2-test', '-f', 'compose.yaml', '-f', '.test-runtime/compose.yaml'];
// Uses the base file only. PostgreSQL has no published port and owns a fresh project volume.
const restore = [
  ...compose,
  '-p',
  'plant-v2-test-restore-' + randomBytes(5).toString('hex'),
  '-f',
  'compose.yaml',
];
const docker = (args: string[]) => run('docker', args, { maxBuffer: 2_000_000 });
const delay = () => new Promise((r) => setTimeout(r, 1000));
// Exit code 1 only means a referenced object is missing or differs; the JSON report is still printed.
async function reconcile(project: string[]) {
  const { stdout } = await docker([
    ...project,
    'run',
    '--rm',
    '--no-deps',
    'drawings-ops',
    'ops',
    'drawings',
    'reconcile',
    '--hash',
  ]).catch((error: { stdout?: string }) => {
    if (!error.stdout?.includes('"drawings.reconcile"')) throw error;
    return { stdout: error.stdout };
  });
  const report = JSON.parse(stdout.slice(stdout.indexOf('{')));
  for (const list of [
    'missing',
    'sizeMismatch',
    'hashMismatch',
    'orphanedObjectsRemaining',
    'unknownObjects',
  ])
    report[list].sort();
  return report;
}

function fingerprint(project: string[]) {
  const query = String.raw`
SELECT format(
  'SELECT %L,count(*),md5(coalesce(string_agg(value,chr(10) ORDER BY value COLLATE "C"),'''')) FROM (SELECT to_jsonb(row)::text AS value FROM %I.%I row) t',
  schemaname || '.' || tablename, schemaname, tablename
)
FROM pg_tables WHERE schemaname IN ('public', 'drizzle') ORDER BY schemaname, tablename
\gexec
`;
  return databases.flatMap(({ name }) =>
    execFileSync(
      'docker',
      [
        ...project,
        'exec',
        '-T',
        'postgres',
        'psql',
        '-X',
        '-v',
        'ON_ERROR_STOP=1',
        '-U',
        'postgres',
        '-d',
        name,
        '-At',
      ],
      {
        encoding: 'utf8',
        input:
          query +
          (name === 'plant_bag_filter' ? 'SELECT last_value, is_called FROM installations_id_seq;\n' : ''),
      },
    )
      .trim()
      .split('\n'),
  );
}

const servicePaths = {
  'bag-filter': '/bag-filter/health/ready',
  consumables: '/consumables/health/ready',
  drawings: '/drawings/health/ready',
  'compressed-air': '/compressed-air/health/ready',
  portal: '/health/ready',
};
async function readiness(status: 200 | 503) {
  await Promise.all([
    ...Object.entries(servicePaths).map(([service, path]) =>
      docker([
        ...source,
        'exec',
        '-T',
        service,
        'node',
        '-e',
        `fetch(${JSON.stringify('http://127.0.0.1:3000' + path)}, { signal: AbortSignal.timeout(22_000) })
          .then(r => { if (r.status !== ${status}) throw Error('Unexpected readiness: ' + r.status) })
          .catch(e => { console.error(e.message); process.exitCode = 1 })`,
      ]),
    ),
    docker([
      ...source,
      'exec',
      '-T',
      'bag-filter',
      'node',
      '-e',
      `fetch('http://plant-worker:8080/health/ready', { signal: AbortSignal.timeout(22_000) })
        .then(r => { if (r.status !== ${status}) throw Error('Unexpected plant-worker readiness: ' + r.status) })
        .catch(e => { console.error(e.message); process.exitCode = 1 })`,
    ]),
  ]);
}

const client = await request.newContext({ baseURL: process.env.PUBLIC_ORIGIN, ignoreHTTPSErrors: true });
let restoreStarted = false;
try {
  const before = fingerprint(source);
  assert.equal(before.length, 63, '57 domain tables, five migration journals, and the Bag identity');
  assert.ok(
    before.some((entry) => entry.startsWith('public.preview_warm_jobs|')),
    'the drawing preview queue must be included in the database fingerprint',
  );
  const countFiles = async () =>
    (
      await docker([...source, 'exec', '-T', 'plant-worker', 'sh', '-c', 'find /data/drawings -type f | wc -l'])
    ).stdout.trim();
  const filesBefore = await countFiles();
  await docker([...source, 'stop', 'postgres']);
  try {
    await readiness(503);
  } finally {
    await docker([
      ...source,
      'up',
      '-d',
      '--no-deps',
      '--wait',
      '--wait-timeout',
      '90',
      '--force-recreate',
      'postgres',
    ]);
  }
  await readiness(200);
  assert.deepEqual(fingerprint(source), before);
  assert.equal(await countFiles(), filesBefore);
  console.log(
    JSON.stringify({
      event: 'test.restart_persistence',
      result: 'passed',
      drawingFiles: Number(filesBefore),
    }),
  );

  await docker([...source, 'stop', 'plant-worker']);
  try {
    for (const path of [
      '/',
      '/bag-filter',
      '/bag-filter/api/dashboard',
      '/bag-filter/api/equipment',
      '/consumables',
      '/consumables/api/inventory',
      '/drawings',
      '/drawings/api/me',
      '/compressed-air',
      '/compressed-air/api/me',
      '/api/admin/users',
      '/api/search',
    ]) {
      const response = await client.get(path, { maxRedirects: 0 });
      assert.equal(response.status(), 503, `${path} must fail closed`);
    }
  } finally {
    await docker([...source, 'start', 'plant-worker']);
  }
  for (let i = 0; i < 60; i++) {
    if ((await client.get('/', { maxRedirects: 0 })).status() === 303) break;
    if (i === 59) throw Error('HTTPS gateway did not recover after plant-worker restarted');
    await delay();
  }
  console.log(JSON.stringify({ event: 'test.auth_unavailable', result: 'passed' }));

  for (const [service, url, status] of [
    ['bag-filter', 'http://plant-worker:8080/bag-filter/api/equipment', 401],
    ['consumables', 'http://plant-worker:8080/consumables/api/inventory', 401],
    ['drawings', 'http://plant-worker:8080/drawings/api/me', 401],
    ['bag-filter', 'http://plant-worker:8080/auth/internal/session', 403],
  ] as const) {
    const script = `fetch(${JSON.stringify(url)}, {headers:{'x-user-role':'admin','x-user-id':'forged'}}).then(r=>{if(r.status!==${status})process.exit(1)})`;
    await docker([...source, 'exec', '-T', service, 'node', '-e', script]);
  }
  console.log(JSON.stringify({ event: 'test.direct_service_guards', result: 'passed' }));

  const output = (await docker([...source, 'run', '--rm', '--no-deps', '-e', 'RUN_ONCE=true', 'backup']))
    .stdout;
  const complete = output.split(/\r?\n/).find((line) => line.startsWith('{"event":"backup.complete"'));
  assert.ok(complete);
  const { file } = JSON.parse(complete);
  assert.match(file, /^plant-pg-\d{8}T\d{6}Z\.tar$/);
  assert.ok((await readdir('backups')).includes(file));
  // Compute the comparison after the earlier HTTPS probes, before any new writes.
  const atBackup = fingerprint(source);
  // Integration tests leave rows whose objects lived in a temporary folder, so compare with the source.
  const filesAtBackup = await reconcile(source);

  restoreStarted = true;
  await docker([...restore, 'up', '-d', '--wait', '--wait-timeout', '90', 'postgres']);
  await docker([...restore, '--profile', 'restore', 'run', '--rm', '--no-deps', 'restore', file]);
  assert.deepEqual(fingerprint(restore), atBackup);
  const files = await reconcile(restore);
  assert.ok(files.hashChecked && files.ok > 0);
  assert.deepEqual(files, filesAtBackup);
  await assert.rejects(
    docker([...restore, '--profile', 'restore', 'run', '--rm', '--no-deps', 'restore', file]),
    /tujuan harus kosong/,
  );
  assert.deepEqual(fingerprint(restore), atBackup);
  console.log(
    JSON.stringify({ event: 'test.backup_restore', result: 'passed', checksCompared: atBackup.length, file }),
  );
} finally {
  try {
    if (restoreStarted) await docker([...restore, 'down', '--volumes']);
  } finally {
    await client.dispose();
  }
}
