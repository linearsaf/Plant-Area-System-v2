// Zero-dependency E2E fixture client using HTTP plant-worker + isolated docker psql cleanup.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request, type APIRequestContext } from '@playwright/test';
import type { Grant } from '@plant/contracts';

const DEFAULT_PROJECT = 'plant-v2-test';
const DEFAULT_ENV_FILE = '.test-runtime/stack.env';
const DEFAULT_COMPOSE_OVERRIDE = '.test-runtime/compose.yaml';

export function readStackEnv(envFile = DEFAULT_ENV_FILE): Record<string, string> {
  try {
    const raw = readFileSync(envFile, 'utf8');
    return Object.fromEntries(
      raw
        .split(/\r?\n/)
        .filter((line) => line && !line.startsWith('#') && line.includes('='))
        .map((line) => {
          const at = line.indexOf('=');
          return [line.slice(0, at), line.slice(at + 1)];
        }),
    );
  } catch {
    return {};
  }
}

export function e2eBaseUrl(): string {
  return process.env.PUBLIC_ORIGIN || readStackEnv().PUBLIC_ORIGIN || 'https://localhost:8443';
}

export function sqlLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export function sqlList(values: readonly string[]): string {
  return values.map(sqlLiteral).join(', ');
}

export function psqlExec(
  database: string,
  sql: string,
  opts: { project?: string; envFile?: string; overrideFile?: string } = {},
): string {
  const project = opts.project ?? DEFAULT_PROJECT;
  const envFile = opts.envFile ?? DEFAULT_ENV_FILE;
  const overrideFile = opts.overrideFile ?? DEFAULT_COMPOSE_OVERRIDE;
  return execFileSync(
    'docker',
    [
      'compose',
      '--env-file',
      envFile,
      '-p',
      project,
      '-f',
      'compose.yaml',
      '-f',
      overrideFile,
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
      database,
      '-tAc',
      sql,
    ],
    { encoding: 'utf8' },
  ).trim();
}

export async function signInHttp(
  email: string,
  password: string,
  baseURL = e2eBaseUrl(),
  realIp = '127.0.0.240',
): Promise<APIRequestContext> {
  const ctx = await request.newContext({ baseURL, ignoreHTTPSErrors: true });
  const resp = await ctx.post('/auth/api/sign-in/email', {
    headers: { origin: baseURL, 'x-real-ip': realIp },
    data: { email, password },
  });
  if (resp.status() !== 200) {
    await ctx.dispose();
    throw new Error(`HTTP sign-in failed (${resp.status()}) for ${email}`);
  }
  return ctx;
}

/**
 * Creates a temporary isolated portal-admin session cookie without altering the bootstrap admin's
 * password or `must_change_password` flag (safe regardless of Playwright spec execution order).
 */
export async function signInAsBootstrapAdmin(baseURL = e2eBaseUrl()): Promise<APIRequestContext> {
  const adminId = randomUUID();
  const adminEmail = `e2e-adm-${adminId}@example.test`;
  const rawToken = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(rawToken).digest('hex');
  psqlExec(
    'plant_auth',
    `INSERT INTO users (id, name, email, position, active, portal_admin, must_change_password, email_verified, created_at, updated_at)
     VALUES (${sqlLiteral(adminId)}, 'E2E Admin Helper', ${sqlLiteral(adminEmail)}, 'Test', true, true, false, true, now(), now());
     INSERT INTO sessions (id, token, user_id, expires_at, created_at, updated_at)
     VALUES (${sqlLiteral(randomUUID())}, ${sqlLiteral(tokenHash)}, ${sqlLiteral(adminId)}, now() + interval '1 hour', now(), now());`,
  );
  const url = new URL(baseURL);
  const ctx = await request.newContext({
    baseURL,
    ignoreHTTPSErrors: true,
    storageState: {
      cookies: [
        {
          name: 'plant_session',
          value: rawToken,
          domain: url.hostname,
          path: '/',
          expires: Math.floor(Date.now() / 1000) + 3600,
          httpOnly: true,
          secure: url.protocol === 'https:',
          sameSite: 'Lax',
        },
      ],
      origins: [],
    },
  });
  const origDispose = ctx.dispose.bind(ctx);
  ctx.dispose = async () => {
    try {
      await origDispose();
    } finally {
      try {
        cleanupE2eUsers([adminId]);
      } catch {
        // Best-effort cleanup; ignore if DB already stopped.
      }
    }
  };
  return ctx;
}

export type CreateE2eUserOpts = {
  name: string;
  email: string;
  password: string;
  position?: string;
  portalAdmin?: boolean;
  grants?: Grant[];
  keepMustChangePassword?: boolean;
};

export async function createE2eUser(
  adminCtx: APIRequestContext,
  opts: CreateE2eUserOpts,
  baseURL = e2eBaseUrl(),
): Promise<{ id: string; email: string }> {
  const tempPassword = opts.keepMustChangePassword ? opts.password : `Tmp!${crypto.randomUUID()}`;
  const res = await adminCtx.post('/api/admin/users', {
    headers: { origin: baseURL },
    data: {
      name: opts.name,
      email: opts.email,
      position: opts.position ?? 'Operator',
      password: tempPassword,
      portalAdmin: opts.portalAdmin ?? false,
    },
  });
  if (res.status() !== 201 && res.status() !== 200) {
    throw new Error(`createE2eUser failed (${res.status()}): ${await res.text()}`);
  }
  const body = (await res.json()) as { id?: string; user?: { id: string } };
  const id = body.id ?? body.user?.id;
  if (!id) throw new Error('createE2eUser response missing user id');

  for (const grant of opts.grants ?? []) {
    await setE2eGrant(adminCtx, id, grant, baseURL);
  }

  if (opts.portalAdmin) {
    await updateE2eUserAccess(adminCtx, id, { active: true, portalAdmin: true }, baseURL);
  }

  if (!opts.keepMustChangePassword) {
    await changeE2ePassword(opts.email, tempPassword, opts.password, baseURL);
  }
  return { id, email: opts.email };
}

export async function setE2eGrant(
  adminCtx: APIRequestContext,
  userId: string,
  grant: Grant,
  baseURL = e2eBaseUrl(),
): Promise<void> {
  const path =
    grant.appId === 'bag-filter'
      ? `/api/admin/users/${userId}/grant`
      : `/api/admin/users/${userId}/grants/${grant.appId}`;
  const res = await adminCtx.post(path, {
    headers: { origin: baseURL },
    data: { grant },
  });
  if (res.status() >= 300) {
    throw new Error(`setE2eGrant failed (${res.status()}): ${await res.text()}`);
  }
}

export async function updateE2eUserAccess(
  adminCtx: APIRequestContext,
  userId: string,
  payload: Record<string, unknown>,
  baseURL = e2eBaseUrl(),
): Promise<void> {
  const res = await adminCtx.post(`/api/admin/users/${userId}/access`, {
    headers: { origin: baseURL },
    data: payload,
  });
  if (res.status() >= 300) {
    throw new Error(`updateE2eUserAccess failed (${res.status()}): ${await res.text()}`);
  }
}

export async function resetE2eUserPassword(
  adminCtx: APIRequestContext,
  userId: string,
  password: string,
  baseURL = e2eBaseUrl(),
): Promise<void> {
  const res = await adminCtx.post(`/api/admin/users/${userId}/password`, {
    headers: { origin: baseURL },
    data: { password },
  });
  if (res.status() >= 300) {
    throw new Error(`resetE2eUserPassword failed (${res.status()}): ${await res.text()}`);
  }
}

export async function setE2eAppStatus(
  adminCtx: APIRequestContext,
  appId: string,
  status: 'active' | 'disabled',
  baseURL = e2eBaseUrl(),
): Promise<void> {
  const res = await adminCtx.post(`/api/admin/applications/${appId}`, {
    headers: { origin: baseURL },
    data: { status },
  });
  if (res.status() >= 300) {
    throw new Error(`setE2eAppStatus failed (${res.status()}): ${await res.text()}`);
  }
}

export async function setE2eAppStatusSql(appId: string, status: 'active' | 'disabled'): Promise<void> {
  psqlExec(
    'plant_auth',
    `UPDATE applications SET status = ${sqlLiteral(status)} WHERE id = ${sqlLiteral(appId)};`,
  );
}

export function resetE2eSearchSettingsSql(): void {
  psqlExec('plant_auth', 'DELETE FROM search_settings;');
}

export function setE2eMaterialIdSql(oldId: string, newId: string): void {
  psqlExec(
    'plant_consumables',
    `UPDATE materials SET id = ${sqlLiteral(newId)} WHERE id = ${sqlLiteral(oldId)};`,
  );
}

export async function resetBootstrapAdminForE2e(temporaryPassword: string, baseURL = e2eBaseUrl()): Promise<string> {
  const email = process.env.BOOTSTRAP_EMAIL || readStackEnv().BOOTSTRAP_EMAIL;
  if (!email) throw new Error('BOOTSTRAP_EMAIL missing');
  const id = findE2eUserIdByEmail(email);
  if (!id) throw new Error('Run bootstrap before browser tests.');
  const sessionId = randomUUID();
  const rawToken = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(rawToken).digest('hex');
  psqlExec(
    'plant_auth',
    `UPDATE users SET must_change_password = false, active = true, portal_admin = true WHERE id = ${sqlLiteral(id)};
     INSERT INTO sessions (id, token, user_id, expires_at, created_at, updated_at)
     VALUES (${sqlLiteral(sessionId)}, ${sqlLiteral(tokenHash)}, ${sqlLiteral(id)}, now() + interval '10 minutes', now(), now());`,
  );
  const url = new URL(baseURL);
  const selfCtx = await request.newContext({
    baseURL,
    ignoreHTTPSErrors: true,
    storageState: {
      cookies: [
        {
          name: 'plant_session',
          value: rawToken,
          domain: url.hostname,
          path: '/',
          expires: Math.floor(Date.now() / 1000) + 600,
          httpOnly: true,
          secure: url.protocol === 'https:',
          sameSite: 'Lax',
        },
      ],
      origins: [],
    },
  });
  try {
    await resetE2eUserPassword(selfCtx, id, temporaryPassword, baseURL);
  } finally {
    try {
      await selfCtx.dispose();
    } finally {
      try {
        psqlExec('plant_auth', `DELETE FROM sessions WHERE id = ${sqlLiteral(sessionId)};`);
      } catch {
        // resetE2eUserPassword already revokes all sessions on success.
      }
    }
  }
  return id;
}

export async function changeE2ePassword(
  email: string,
  currentPassword: string,
  newPassword: string,
  baseURL = e2eBaseUrl(),
): Promise<void> {
  const userCtx = await signInHttp(email, currentPassword, baseURL, '127.0.0.242');
  try {
    const res = await userCtx.post('/auth/manage/password', {
      headers: { origin: baseURL },
      data: { currentPassword, newPassword },
    });
    if (res.status() >= 300) {
      throw new Error(`changeE2ePassword failed (${res.status()}): ${await res.text()}`);
    }
  } finally {
    await userCtx.dispose();
  }
}

/** Idempotent cleanup of test users and their auth rows (safe with empty or partially created lists). */
export function cleanupE2eUsers(ids: readonly string[]): void {
  const clean = ids.filter((id) => typeof id === 'string' && id.length > 0);
  if (!clean.length) return;
  const list = sqlList(clean);
  psqlExec(
    'plant_auth',
    `DELETE FROM auth_audit WHERE actor_id IN (${list}) OR target_id IN (${list});
     DELETE FROM sessions WHERE user_id IN (${list});
     DELETE FROM app_grants WHERE user_id IN (${list});
     DELETE FROM accounts WHERE user_id IN (${list});
     DELETE FROM users WHERE id IN (${list});`,
  );
}

/** Idempotent cleanup of auth audit rows by actor IDs. */
export function cleanupE2eAuthAudit(actorIds: readonly string[]): void {
  const clean = actorIds.filter((id) => typeof id === 'string' && id.length > 0);
  if (!clean.length) return;
  psqlExec('plant_auth', `DELETE FROM auth_audit WHERE actor_id IN (${sqlList(clean)});`);
}

/** Idempotent cleanup of bag replacement batches and dependent rows created by given user IDs. */
export function cleanupE2eBagByActors(actorIds: readonly string[]): void {
  const clean = actorIds.filter((id) => typeof id === 'string' && id.length > 0);
  if (!clean.length) return;
  const list = sqlList(clean);
  psqlExec(
    'plant_bag_filter',
    `DELETE FROM batch_cancellations WHERE batch_id IN (SELECT id FROM replacement_batches WHERE actor_id IN (${list})) OR actor_id IN (${list});
     DELETE FROM bag_audit WHERE actor_id IN (${list});
     DELETE FROM installations WHERE batch_id IN (SELECT id FROM replacement_batches WHERE actor_id IN (${list}));
     DELETE FROM replacement_batches WHERE actor_id IN (${list});`,
  );
}

/** Idempotent cleanup of consumables records created for specific material MMIDs or actors. */
export function cleanupE2eConsumablesByMmids(mmids: readonly string[]): void {
  const clean = mmids.filter((m) => typeof m === 'string' && m.length > 0);
  if (!clean.length) return;
  const list = sqlList(clean);
  psqlExec(
    'plant_consumables',
    `DELETE FROM search_outbox WHERE entity_id IN (SELECT id FROM materials WHERE mmid IN (${list}));
     DELETE FROM stock_idempotency WHERE movement_id IN (SELECT id FROM stock_movements WHERE mmid IN (${list}));
     DELETE FROM stock_movements WHERE mmid IN (${list});
     DELETE FROM inventory WHERE material_id IN (SELECT id FROM materials WHERE mmid IN (${list}));
     DELETE FROM materials WHERE mmid IN (${list});`,
  );
}

/** Idempotent cleanup of consumables documents/movements created by specific actor IDs. */
export function cleanupE2eConsumablesByActors(actorIds: readonly string[]): void {
  const clean = actorIds.filter((id) => typeof id === 'string' && id.length > 0);
  if (!clean.length) return;
  const list = sqlList(clean);
  psqlExec(
    'plant_consumables',
    `DELETE FROM search_outbox WHERE entity_id IN (SELECT id FROM stock_documents WHERE actor_id IN (${list}));
     DELETE FROM stock_idempotency WHERE actor_id IN (${list});
     DELETE FROM stock_movements WHERE actor_id IN (${list}) OR document_id IN (SELECT id FROM stock_documents WHERE actor_id IN (${list}));
     DELETE FROM stock_documents WHERE actor_id IN (${list});
     DELETE FROM consumables_audit WHERE actor_id IN (${list});`,
  );
}

/** Reads an auth user id by email, or null if missing. */
export function findE2eUserIdByEmail(email: string): string | null {
  const out = psqlExec('plant_auth', `SELECT id FROM users WHERE email = ${sqlLiteral(email)} LIMIT 1;`);
  return out || null;
}

/** Ensures a user's `must_change_password` flag is set cleanly in tests that inspect that flow. */
export function setE2eMustChangePassword(userId: string, required: boolean): void {
  psqlExec(
    'plant_auth',
    `UPDATE users SET must_change_password = ${required ? 'true' : 'false'} WHERE id = ${sqlLiteral(userId)};`,
  );
}
