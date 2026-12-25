// Local-only development runtime. Never uses the frozen .test-runtime deployment.
import { randomBytes } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { access, chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyDevDirectRoutes, devRustDirectRoutesEnabled } from './dev-nginx';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
const directory = '.deploy/dev';
const project = 'plant-v2-dev';
const origin = 'https://localhost:9443';
const apps = ['portal', 'bag-filter', 'consumables', 'drawings', 'compressed-air'];
const cores = [
  'auth-core',
  'bag-core',
  'consumables-core',
  'drawings-core',
  'compressed-air-core',
  'search-core',
  'contracts',
  'server',
  'ui',
];
const databases = [
  ['AUTH', 'plant_auth', 'plant_auth'],
  ['BAG', 'plant_bag_filter', 'plant_bag'],
  ['CONSUMABLES', 'plant_consumables', 'plant_consumables'],
  ['DRAWINGS', 'plant_drawings', 'plant_drawings'],
  ['COMPRESSED_AIR', 'plant_compressed_air', 'plant_compressed_air'],
] as const;
const secrets = [
  'POSTGRES_PASSWORD',
  'PLANT_POSTGRES_MIGRATION_PASSWORD',
  'PLANT_POSTGRES_BACKUP_PASSWORD',
  'AUTH_DB_PASSWORD',
  'BAG_DB_PASSWORD',
  'CONSUMABLES_DB_PASSWORD',
  'DRAWINGS_DB_PASSWORD',
  'COMPRESSED_AIR_DB_PASSWORD',
  'SERVICE_TOKEN',
  'MEILISEARCH_MASTER_KEY',
];
const render = (data: Record<string, string>) =>
  Object.entries(data)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n') + '\n';
const databaseUrls = (values: Record<string, string>) => ({
  ...Object.fromEntries(
    databases.map(([key, database, user]) => [
      `${key}_DATABASE_URL`,
      `postgresql://${user}:${values[`${key}_DB_PASSWORD`]}@127.0.0.1:14306/${database}`,
    ]),
  ),
  PLANT_POSTGRES_TARGET_URL: `postgresql://plant_migrate:${values.PLANT_POSTGRES_MIGRATION_PASSWORD}@127.0.0.1:14306/plant_auth`,
});
const run = promisify(execFile);
const command = process.argv[2] || 'status';
async function exists(path: string) {
  return access(path).then(
    () => true,
    () => false,
  );
}
async function docker(args: string[]) {
  return run('docker', args, { maxBuffer: 1_000_000, cwd: root });
}
async function localEngine() {
  const endpoint = JSON.parse(
    (await docker(['context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}'])).stdout,
  );
  if (typeof endpoint !== 'string' || !/^(npipe:|unix:)/.test(endpoint))
    throw Error('Gunakan Docker context lokal melalui named pipe/unix socket; remote engine ditolak.');
  if (process.env.DOCKER_HOST || process.env.DOCKER_CONTEXT)
    throw Error('Hapus override DOCKER_HOST/DOCKER_CONTEXT agar target context dapat diperiksa.');
}
function compose(args: string[]) {
  return [
    'compose',
    '--env-file',
    `${directory}/stack.env`,
    '-p',
    project,
    '-f',
    'compose.yaml',
    '-f',
    `${directory}/compose.yaml`,
    ...args,
  ];
}
async function execute(args: string[]) {
  // Logs are intentionally kept to normal process output; no interpolated config/env is printed.
  await new Promise<void>((resolve, reject) => {
    const child = spawn('docker', args, { cwd: root, stdio: 'inherit' });
    child.once('error', reject);
    child.once('close', (code) => (code === 0 ? resolve() : reject(Error('Perintah Docker gagal.'))));
  });
}
async function profile() {
  const marker = JSON.parse(await readFile(`${directory}/profile.json`, 'utf8'));
  if (
    marker.kind !== 'plant-local-development' ||
    marker.database !== 'postgresql' ||
    marker.project !== project ||
    marker.origin !== origin
  )
    throw Error('Profil development tidak sesuai; tidak akan menyentuh deployment existing.');
  if (await exists(`${directory}/REAL-DATA-PRESENT.json`))
    throw Error('Development ini ditandai berisi data nyata.');
  const values = Object.fromEntries(
    (await readFile(`${directory}/stack.env`, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((line) => {
        const at = line.indexOf('=');
        return [line.slice(0, at), line.slice(at + 1)];
      }),
  );
  if (values.PUBLIC_ORIGIN !== origin || values.RELEASE_TAG !== 'dev' || values.TEST_DATABASE !== '0')
    throw Error('Environment development tidak sesuai profil.');
  for (const key of secrets)
    if (!/^[a-f0-9]{64}$/.test(values[key] || '')) throw Error('Credential development tidak valid.');
  return values;
}
// Adds secrets introduced after an environment was created (Drawing Database, CAS). Existing
// values, users and volumes are never changed; only missing keys are appended.
async function extendEnvironment() {
  const marker = JSON.parse(await readFile(`${directory}/profile.json`, 'utf8'));
  if (
    marker.kind !== 'plant-local-development' ||
    marker.database !== 'postgresql' ||
    marker.project !== project ||
    marker.origin !== origin
  )
    throw Error('Profil development tidak sesuai; tidak akan menyentuh deployment existing.');
  const stackPath = `${directory}/stack.env`,
    hostPath = `${directory}/host.env`;
  const has = (text: string, key: string) => new RegExp(`^${key}=`, 'm').test(text);
  let stack = await readFile(stackPath, 'utf8');
  let stackChanged = false;
  if (!has(stack, 'DRAWINGS_DB_PASSWORD')) {
    stack += (stack.endsWith('\n') ? '' : '\n') + `DRAWINGS_DB_PASSWORD=${randomBytes(32).toString('hex')}\n`;
    stackChanged = true;
  }
  if (!has(stack, 'COMPRESSED_AIR_DB_PASSWORD')) {
    stack +=
      (stack.endsWith('\n') ? '' : '\n') + `COMPRESSED_AIR_DB_PASSWORD=${randomBytes(32).toString('hex')}\n`;
    stackChanged = true;
  }
  if (!has(stack, 'YOLO_ADMIN_EMAILS')) {
    stack += (stack.endsWith('\n') ? '' : '\n') + `YOLO_ADMIN_EMAILS=developer@example.test\n`;
    stackChanged = true;
  }
  if (!has(stack, 'ALLOW_PORTAL_ADMIN_APP_STATUS')) {
    stack += (stack.endsWith('\n') ? '' : '\n') + `ALLOW_PORTAL_ADMIN_APP_STATUS=no\n`;
    stackChanged = true;
  }
  if (!has(stack, 'MEILISEARCH_MASTER_KEY')) {
    stack +=
      (stack.endsWith('\n') ? '' : '\n') + `MEILISEARCH_MASTER_KEY=${randomBytes(32).toString('hex')}\n`;
    stackChanged = true;
  }
  if (stackChanged) await writeFile(stackPath, stack, { mode: 0o600 });
  if (!(await exists(hostPath))) return;
  const values: Record<string, string> = Object.fromEntries(
    stack
      .trim()
      .split(/\r?\n/)
      .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
  );
  let host = await readFile(hostPath, 'utf8');
  const additions = Object.entries({
    DRAWINGS_DB_PASSWORD: values.DRAWINGS_DB_PASSWORD,
    COMPRESSED_AIR_DB_PASSWORD: values.COMPRESSED_AIR_DB_PASSWORD,
    MEILISEARCH_MASTER_KEY: values.MEILISEARCH_MASTER_KEY,
    MEILISEARCH_URL: 'http://127.0.0.1:17700',
    YOLO_ADMIN_EMAILS: values.YOLO_ADMIN_EMAILS || 'developer@example.test',
    ALLOW_PORTAL_ADMIN_APP_STATUS: values.ALLOW_PORTAL_ADMIN_APP_STATUS || 'no',
    ...databaseUrls(values),
  }).filter(([key]) => !has(host, key));
  if (additions.length) {
    host += (host.endsWith('\n') ? '' : '\n') + render(Object.fromEntries(additions));
    await writeFile(hostPath, host, { mode: 0o600 });
  }
}
async function verifyConfig() {
  await extendEnvironment();
  await profile();
  const config = JSON.parse((await docker(compose(['config', '--format', 'json']))).stdout);
  if (config.name !== project || config.volumes?.['postgres-data']?.name !== `${project}_postgres-data`)
    throw Error('Namespace/volume development tidak sesuai.');
  for (const [name, service] of Object.entries(config.services) as [
    string,
    {
      ports?: { host_ip?: string; published?: string }[];
      volumes?: { type: string; source: string; target: string }[];
    },
  ][]) {
    for (const port of service.ports || []) {
      if (
        port.host_ip !== '127.0.0.1' ||
        !['9080', '9443', '14306', '17700'].includes(String(port.published))
      )
        throw Error('Port development tidak terbatas pada loopback yang disetujui.');
    }
    for (const mount of service.volumes || []) {
      if (mount.source.includes('.test-runtime') || mount.source.includes('plant-v2-test'))
        throw Error('Mount sumber migrasi ditolak.');
      if (name === 'postgres' && mount.type === 'volume' && mount.source !== 'postgres-data')
        throw Error('Volume database tidak sesuai.');
    }
  }
}
async function setup() {
  await localEngine();
  if (!(await exists(`${directory}/profile.json`))) {
    if (await exists(directory)) throw Error('Direktori development tanpa profil ditemukan; periksa manual.');
    const existing = (
      await docker([
        'ps',
        '-a',
        '--filter',
        `label=com.docker.compose.project=${project}`,
        '--format',
        '{{.ID}}',
      ])
    ).stdout.trim();
    const volume = (
      await docker([
        'volume',
        'ls',
        '--filter',
        `name=^${project}_(mysql|postgres)-data$`,
        '--format',
        '{{.Name}}',
      ])
    ).stdout.trim();
    if (existing || volume)
      throw Error('Resource development sudah ada tanpa konfigurasi; tidak akan diambil alih.');
    await mkdir(`${directory}/certs`, { recursive: true, mode: 0o700 });
    const values: Record<string, string> = {
      PUBLIC_ORIGIN: origin,
      RELEASE_TAG: 'dev',
      HTTP_PORT: '9080',
      HTTPS_PORT: '9443',
      TEST_DATABASE: '0',
      DATA_PROFILE: 'development',
      BOOTSTRAP_EMAIL: 'developer@example.test',
      BOOTSTRAP_NAME: 'Developer',
      BOOTSTRAP_PASSWORD: randomBytes(24).toString('hex'),
      YOLO_ADMIN_EMAILS: 'developer@example.test',
      ALLOW_PORTAL_ADMIN_APP_STATUS: 'no',
    };
    for (const key of secrets) values[key] = randomBytes(32).toString('hex');
    await writeFile(`${directory}/stack.env`, render(values), { flag: 'wx', mode: 0o600 });
    const host = {
      ...values,
      MEILISEARCH_URL: 'http://127.0.0.1:17700',
      ...databaseUrls(values),
    };
    await writeFile(`${directory}/host.env`, render(host), { flag: 'wx', mode: 0o600 });
    await writeFile(
      `${directory}/profile.json`,
      JSON.stringify({ kind: 'plant-local-development', database: 'postgresql', project, origin }, null, 2) +
        '\n',
      { flag: 'wx', mode: 0o600 },
    );
  }
  await extendEnvironment();
  const stackValues = await profile();
  const directRoutes = devRustDirectRoutesEnabled({
    DEV_RUST_DIRECT_ROUTES: process.env.DEV_RUST_DIRECT_ROUTES ?? stackValues.DEV_RUST_DIRECT_ROUTES,
  });
  // These generated files derive from production routing; only dev-specific behavior differs.
  let template = await readFile('infra/nginx/default.conf.template', 'utf8');
  template = "map $http_upgrade $dev_connection_upgrade { default upgrade; '' ''; }\n" + template;
  const developmentHeaders = (text: string) =>
    text
      .replace("script-src 'self' 'unsafe-inline'", "script-src 'self' 'unsafe-inline' 'unsafe-eval'")
      .replace("connect-src 'self'", "connect-src 'self' wss://localhost:9443")
      .replace(/^.*add_header Strict-Transport-Security.*\r?\n/m, '');
  template = developmentHeaders(template).replace('proxy_read_timeout 30s;', 'proxy_read_timeout 120s;');
  template = applyDevDirectRoutes(template, directRoutes);
  await writeFile(`${directory}/default.conf.template`, template, { mode: 0o600 });
  await writeFile(
    `${directory}/drawings-headers.conf`,
    developmentHeaders(await readFile('infra/nginx/drawings-headers.conf', 'utf8')),
    { mode: 0o600 },
  );
  // Dev containers mount apps/*/public read-only, so PDF.js assets are copied on the host.
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, ['scripts/copy-pdfjs-assets.mjs'], { cwd: root, stdio: 'inherit' });
    child.once('error', reject);
    child.once('close', (code) => (code === 0 ? resolve() : reject(Error('Salin aset PDF.js gagal.'))));
  });
  const proxy = (await readFile('infra/nginx/proxy.conf', 'utf8')).replace(
    'proxy_set_header Connection "";',
    'proxy_set_header Upgrade $http_upgrade;\nproxy_set_header Connection $dev_connection_upgrade;',
  );
  await writeFile(`${directory}/proxy.conf`, proxy, { mode: 0o600 });
  const common = [
    ...cores.map((core) => `      - ./packages/${core}/src:/workspace/packages/${core}/src:ro`),
    '      - ./packages/ui/assets:/workspace/packages/ui/assets:ro',
  ].join('\n');
  const services = apps
    .map(
      (app) => `  ${app}:
    image: plant-tools:dev
    working_dir: /workspace/apps/${app}
    command: [exec, next, dev, --webpack, --hostname, 0.0.0.0, --port, '3000']
    environment:
      NODE_ENV: development
      WATCHPACK_POLLING: 'true'
      NEXT_TELEMETRY_DISABLED: '1'
    healthcheck:
      start_period: 90s
    volumes:
      - ./apps/${app}/app:/workspace/apps/${app}/app:ro
      - ./apps/${app}/public:/workspace/apps/${app}/public:ro
      - ./apps/${app}/next.config.ts:/workspace/apps/${app}/next.config.ts:ro
${common}
`,
    )
    .join('');
  const override = `# Generated by scripts/dev.ts; credential files are preserved on setup rerun.
services:
  postgres:
    ports: !override ['127.0.0.1:14306:5432']
    networks: [private, dev-host]
  meilisearch:
    ports: !override ['127.0.0.1:17700:7700']
    networks: [private, dev-host]
${services}  nginx:
    ports: !override ['127.0.0.1:9080:80', '127.0.0.1:9443:443']
    volumes:
      - ./.deploy/dev/default.conf.template:/etc/nginx/templates/default.conf.template:ro
      - ./.deploy/dev/proxy.conf:/etc/nginx/plant-proxy.conf:ro
      - ./.deploy/dev/drawings-headers.conf:/etc/nginx/plant-drawings-headers.conf:ro
      - ./.deploy/dev/certs:/etc/nginx/certs:ro
networks:
  dev-host: {}
`;
  await writeFile(`${directory}/compose.yaml`, override, { mode: 0o600 });
  await chmod('infra/postgres/init.sh', 0o755);
  const key = await exists(`${directory}/certs/tls.key`),
    cert = await exists(`${directory}/certs/tls.crt`);
  if (key !== cert) throw Error('Pasangan certificate development tidak lengkap; tidak ditimpa.');
  if (!key)
    await execute([
      'run',
      '--rm',
      '--network',
      'none',
      '--mount',
      `type=bind,source=${resolve(directory, 'certs')},target=/certs`,
      '--entrypoint',
      'openssl',
      'mysql:8.4',
      'req',
      '-x509',
      '-newkey',
      'rsa:3072',
      '-nodes',
      '-days',
      '365',
      '-keyout',
      '/certs/tls.key',
      '-out',
      '/certs/tls.crt',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost,IP:127.0.0.1',
    ]);
  await verifyConfig();
  const loginFile = (await exists(`${directory}/login.env`))
    ? `${directory}/login.env`
    : `${directory}/stack.env`;
  if (!(await exists(`${directory}/DEV-HANDOVER.md`)))
    await writeFile(
      `${directory}/DEV-HANDOVER.md`,
      `# Development lokal\n\nURL: ${origin}\nProject: ${project}\nDatabase PostgreSQL memakai volume ${project}_postgres-data dan port loopback 14306.\nEmail: developer@example.test\nKredensial development tersimpan di ${loginFile}. File login.env menyimpan password sesudah uji awal. Setelah mengganti password, gunakan password terakhir.\n\nPerintah: pnpm dev:up / dev:down / dev:status / dev:logs / dev:smoke.\nHot reload berlaku untuk source apps/*/app dan packages/*/src. Jalankan dev:up setelah perubahan dependency atau migrasi.\nSertifikat localhost self-signed. Data development terpisah dari VPS dan deployment uji.\n`,
      { mode: 0o600 },
    );
  console.log(
    JSON.stringify({
      event: 'development.prepared',
      origin,
      project,
      credentials: loginFile,
      certificateTrusted: false,
      devRustDirectRoutes: directRoutes,
    }),
  );
}
try {
  if (!['setup', 'up', 'down', 'status', 'logs'].includes(command))
    throw Error('Gunakan setup/up/down/status/logs.');
  if (command === 'setup' || command === 'up') await setup();
  else {
    await localEngine();
    await verifyConfig();
  }
  if (command === 'up') {
    await execute(compose(['build', 'plant-worker']));
    await execute(['build', '-f', 'infra/Dockerfile', '--target', 'tools', '-t', 'plant-tools:dev', '.']);
    await execute(compose(['up', '-d', '--no-deps', '--wait', '--wait-timeout', '180', 'postgres']));
    await execute(
      compose([
        'up',
        '--no-deps',
        '--no-build',
        '--force-recreate',
        '--exit-code-from',
        'migrate',
        'migrate',
      ]),
    );
    // Bootstrap only creates the first account; a database restored from a backup already has users.
    const users = await docker(
      compose([
        'exec',
        '-T',
        'postgres',
        'psql',
        '-X',
        '-U',
        'postgres',
        '-d',
        'plant_auth',
        '-At',
        '-c',
        'SELECT EXISTS (SELECT FROM users)',
      ]),
    );
    if (users.stdout.trim() === 't')
      console.log(JSON.stringify({ event: 'development.bootstrap.skipped', reason: 'users-present' }));
    else await execute(compose(['--profile', 'setup', 'run', '--rm', '--no-deps', 'bootstrap']));
    // Rust sidecars built from services/ workspace (no hot reload).
    await execute(
      compose(['up', '-d', '--no-deps', '--build', '--wait', '--wait-timeout', '600', 'drawings-renderer']),
    );
    await execute(
      compose(['up', '-d', '--no-deps', '--no-build', '--wait', '--wait-timeout', '600', 'plant-worker']),
    );
    await execute(compose(['up', '-d', '--no-deps', '--wait', '--wait-timeout', '180', 'meilisearch']));
    for (const app of apps)
      await execute(compose(['up', '-d', '--no-deps', '--no-build', '--wait', '--wait-timeout', '240', app]));
    // Recreate so a changed gateway template (new app, new location) is rendered again.
    await execute(compose(['up', '-d', '--no-deps', '--no-build', '--force-recreate', 'nginx']));
    await execute(compose(['exec', '-T', 'nginx', 'nginx', '-t']));
    console.log(JSON.stringify({ event: 'development.started', origin }));
  } else if (command === 'down') await execute(compose(['down']));
  else if (command === 'status') await execute(compose(['ps', '-a']));
  else if (command === 'logs')
    await execute(
      compose(['logs', '--tail=80', ...apps, 'drawings-renderer', 'plant-worker', 'meilisearch', 'nginx']),
    );
} catch (error) {
  // Never expose child-process diagnostics that could embed an interpolated environment.
  console.error(
    JSON.stringify({
      event: 'development.failed',
      message:
        error instanceof Error && !('cmd' in error)
          ? error.message
          : 'Perintah gagal; periksa status development tanpa mencetak environment.',
    }),
  );
  process.exitCode = 1;
}
