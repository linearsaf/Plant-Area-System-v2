// Creates an isolated, disposable test deployment. Never use its credentials in production.
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile, access, readFile } from 'node:fs/promises';
const directory = '.test-runtime';
if (existsSync(`${directory}/REAL-DATA-PRESENT.json`))
  throw Error('This preview contains real data. Prepare tests in a separate checkout and Docker project.');
if (
  execFileSync(
    'docker',
    ['volume', 'ls', '--filter', 'name=^plant-v2-test_mysql-data$', '--format', '{{.Name}}'],
    {
      encoding: 'utf8',
    },
  ).trim()
)
  throw Error(
    'Legacy MySQL test volume found. Use a fresh disposable Docker Engine for the PostgreSQL suite.',
  );
await mkdir(directory, { recursive: true });
try {
  await access(`${directory}/stack.env`);
  console.log('Test environment already exists.');
} catch {
  const root = randomBytes(24).toString('hex'),
    auth = randomBytes(24).toString('hex'),
    bag = randomBytes(24).toString('hex');
  const shared = {
    PUBLIC_ORIGIN: 'https://localhost:8443',
    SERVICE_TOKEN: randomBytes(32).toString('hex'),
    AUTH_SECRET: randomBytes(32).toString('hex'),
    BOOTSTRAP_EMAIL: 'pilot@example.test',
    BOOTSTRAP_NAME: 'Pilot Admin',
    BOOTSTRAP_PASSWORD: randomBytes(18).toString('hex'),
    POSTGRES_PASSWORD: root,
    PLANT_POSTGRES_MIGRATION_PASSWORD: randomBytes(24).toString('hex'),
    PLANT_POSTGRES_BACKUP_PASSWORD: randomBytes(24).toString('hex'),
    MYSQL_LEGACY_TEST_PASSWORD: randomBytes(24).toString('hex'),
    AUTH_DB_PASSWORD: auth,
    BAG_DB_PASSWORD: bag,
    HTTP_PORT: '8080',
    HTTPS_PORT: '8443',
    RELEASE_TAG: 'test',
  };
  const render = (values: Record<string, string>) =>
    Object.entries(values)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n';
  await writeFile(`${directory}/stack.env`, render(shared));
  await writeFile(
    `${directory}/host.env`,
    render({
      ...shared,
      TEST_DATABASE: '1',
      AUTH_INTERNAL_URL: 'http://localhost:3001',
      AUTH_DATABASE_URL: `postgresql://plant_auth:${auth}@127.0.0.1:13306/plant_auth`,
      BAG_DATABASE_URL: `postgresql://plant_bag:${bag}@127.0.0.1:13306/plant_bag_filter`,
      AUTH_MIGRATION_DATABASE_URL: `postgresql://plant_migrate:${shared.PLANT_POSTGRES_MIGRATION_PASSWORD}@127.0.0.1:13306/plant_auth`,
      BAG_MIGRATION_DATABASE_URL: `postgresql://plant_migrate:${shared.PLANT_POSTGRES_MIGRATION_PASSWORD}@127.0.0.1:13306/plant_bag_filter`,
      PLANT_POSTGRES_TARGET_URL: `postgresql://plant_migrate:${shared.PLANT_POSTGRES_MIGRATION_PASSWORD}@127.0.0.1:13306/plant_auth`,
      POSTGRES_TEST_ADMIN_URL: `postgresql://postgres:${root}@127.0.0.1:13306/postgres`,
      MYSQL_LEGACY_TEST_URL: `mysql://root:${shared.MYSQL_LEGACY_TEST_PASSWORD}@127.0.0.1:13307/mysql`,
    }),
  );
  console.log('Created ignored test environment files; credentials were not printed.');
}
await writeFile(
  `${directory}/compose.yaml`,
  // The gateway recovery test occupies old application IPs with sentinel containers.
  // Docker requires an explicitly configured subnet for `docker run --ip`.
  'services:\n  postgres:\n    ports: ["127.0.0.1:13306:5432"]\n    networks: [private, test-host]\n' +
    '  meilisearch:\n    ports: ["127.0.0.1:17701:7700"]\n    networks: [private, test-host]\n' +
    '  drawings-renderer:\n    ports: ["127.0.0.1:18081:8080"]\n    networks: [private, test-host]\n' +
    '  plant-worker:\n    ports: ["127.0.0.1:18082:8080"]\n    networks: [private, test-host]\n' +
    [
      '  mysql-legacy:',
      '    image: mysql:8.4',
      '    environment:',
      '      MYSQL_ROOT_PASSWORD: ${MYSQL_LEGACY_TEST_PASSWORD:?Set MYSQL_LEGACY_TEST_PASSWORD}',
      '      MYSQL_ROOT_HOST: "%"',
      '    command: [--default-time-zone=+00:00, --collation-server=utf8mb4_0900_ai_ci]',
      '    healthcheck:',
      '      test: [CMD-SHELL, \'MYSQL_PWD="$$MYSQL_ROOT_PASSWORD" mysql --host=127.0.0.1 --user=root -e "SELECT 1"\']',
      '      interval: 5s',
      '      timeout: 5s',
      '      retries: 30',
      '    ports: ["127.0.0.1:13307:3306"]',
      '    networks: [private, test-host]',
      '',
    ].join('\n') +
    // S3-compatible storage for the Drawing Database `s3` driver tests only. The minio/minio image is
    // no longer available on Docker Hub; SeaweedFS serves the S3 API (4.51 supports conditional
    // PUT If-None-Match, used by the no-overwrite rule). Credentials come from stack.env. The healthcheck
    // makes `up --wait` block until the S3 port answers. -ip.bind=0.0.0.0 is required: by default
    // every weed port binds to 127.0.0.1 only, so the published port reset each host connection.
    [
      '  s3:',
      '    image: chrislusf/seaweedfs:4.51',
      '    entrypoint: [sh, -c]',
      '    command:',
      '      - >-',
      `        printf '{"identities":[{"name":"plant","credentials":[{"accessKey":"%s","secretKey":"%s"}],"actions":["Admin","Read","Write","List","Tagging"]}]}' "$$S3_KEY" "$$S3_SECRET" > /tmp/s3.json &&`,
      '        exec weed server -ip.bind=0.0.0.0 -dir=/data -volume.max=0 -master.volumeSizeLimitMB=64 -s3 -s3.port=8333 -s3.config=/tmp/s3.json',
      '    environment:',
      '      S3_KEY: ${DRAWINGS_TEST_S3_ACCESS_KEY_ID:?Set DRAWINGS_TEST_S3_ACCESS_KEY_ID}',
      '      S3_SECRET: ${DRAWINGS_TEST_S3_SECRET_ACCESS_KEY:?Set DRAWINGS_TEST_S3_SECRET_ACCESS_KEY}',
      '    healthcheck:',
      '      test: [CMD, curl, -fsS, -o, /dev/null, "http://127.0.0.1:8333/healthz"]',
      '      interval: 2s',
      '      timeout: 3s',
      '      retries: 30',
      '      start_period: 5s',
      '    ports: ["127.0.0.1:19000:8333"]',
      '    networks: [private, test-host]',
      '',
    ].join('\n') +
    'networks:\n  private:\n    ipam:\n      config:\n        - subnet: ${PLANT_TEST_SUBNET:-172.30.250.0/24}\n  test-host: {}\n',
);
// Extend an existing isolated deployment without changing its users, volumes, or secrets.
const stackPath = `${directory}/stack.env`,
  hostPath = `${directory}/host.env`;
let stack = await readFile(stackPath, 'utf8'),
  host = await readFile(hostPath, 'utf8');
const secret = /^CONSUMABLES_DB_PASSWORD=(.+)$/m.exec(stack)?.[1] || randomBytes(24).toString('hex');
const drawingsSecret = /^DRAWINGS_DB_PASSWORD=(.+)$/m.exec(stack)?.[1] || randomBytes(24).toString('hex');
const casSecret = /^COMPRESSED_AIR_DB_PASSWORD=(.+)$/m.exec(stack)?.[1] || randomBytes(24).toString('hex');
const s3Key =
  /^DRAWINGS_TEST_S3_ACCESS_KEY_ID=(.+)$/m.exec(stack)?.[1] || 'plant' + randomBytes(8).toString('hex');
const s3Secret =
  /^DRAWINGS_TEST_S3_SECRET_ACCESS_KEY=(.+)$/m.exec(stack)?.[1] || randomBytes(24).toString('hex');
const meiliMasterKey = /^MEILISEARCH_MASTER_KEY=(.+)$/m.exec(stack)?.[1] || randomBytes(32).toString('hex');
const migrationPassword = /^PLANT_POSTGRES_MIGRATION_PASSWORD=(.+)$/m.exec(stack)?.[1];
if (!migrationPassword || !/^PLANT_POSTGRES_TARGET_URL=postgresql:/m.test(host))
  throw Error('Test environment is from the MySQL release. Use a fresh disposable checkout and Engine.');
if (!/^CONSUMABLES_DB_PASSWORD=/m.test(stack)) stack += `CONSUMABLES_DB_PASSWORD=${secret}\n`;
if (!/^DRAWINGS_DB_PASSWORD=/m.test(stack)) stack += `DRAWINGS_DB_PASSWORD=${drawingsSecret}\n`;
if (!/^COMPRESSED_AIR_DB_PASSWORD=/m.test(stack)) stack += `COMPRESSED_AIR_DB_PASSWORD=${casSecret}\n`;
if (!/^DRAWINGS_TEST_S3_ACCESS_KEY_ID=/m.test(stack)) stack += `DRAWINGS_TEST_S3_ACCESS_KEY_ID=${s3Key}\n`;
if (!/^DRAWINGS_TEST_S3_SECRET_ACCESS_KEY=/m.test(stack))
  stack += `DRAWINGS_TEST_S3_SECRET_ACCESS_KEY=${s3Secret}\n`;
if (!/^MEILISEARCH_MASTER_KEY=/m.test(stack)) stack += `MEILISEARCH_MASTER_KEY=${meiliMasterKey}\n`;
await writeFile(stackPath, stack);
const extra: Record<string, string> = {
  CONSUMABLES_DB_PASSWORD: secret,
  CONSUMABLES_DATABASE_URL: `postgresql://plant_consumables:${secret}@127.0.0.1:13306/plant_consumables`,
  CONSUMABLES_MIGRATION_DATABASE_URL: `postgresql://plant_migrate:${migrationPassword}@127.0.0.1:13306/plant_consumables`,
  DRAWINGS_DB_PASSWORD: drawingsSecret,
  COMPRESSED_AIR_DB_PASSWORD: casSecret,
  COMPRESSED_AIR_DATABASE_URL: `postgresql://plant_compressed_air:${casSecret}@127.0.0.1:13306/plant_compressed_air`,
  DRAWINGS_DATABASE_URL: `postgresql://plant_drawings:${drawingsSecret}@127.0.0.1:13306/plant_drawings`,
  DRAWINGS_MIGRATION_DATABASE_URL: `postgresql://plant_migrate:${migrationPassword}@127.0.0.1:13306/plant_drawings`,
  DRAWINGS_TEST_S3_ENDPOINT: 'http://127.0.0.1:19000',
  DRAWINGS_TEST_S3_ACCESS_KEY_ID: s3Key,
  DRAWINGS_TEST_S3_SECRET_ACCESS_KEY: s3Secret,
  MEILISEARCH_MASTER_KEY: meiliMasterKey,
  MEILISEARCH_URL: 'http://127.0.0.1:17701',
  DRAWINGS_RENDERER_URL: 'http://127.0.0.1:18081',
  PLANT_WORKER_URL: 'http://127.0.0.1:18082',
};
for (const [k, v] of Object.entries(extra)) if (!new RegExp(`^${k}=`, 'm').test(host)) host += `${k}=${v}\n`;
await writeFile(hostPath, host);
