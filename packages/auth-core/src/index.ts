import { randomUUID, createHash } from 'node:crypto';
import { and, eq, ne, sql, desc } from 'drizzle-orm';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import {
  AppError,
  canManageApplicationStatus,
  canManageYoloTarget,
  equipmentCodes,
  bagRoles,
  isYoloAdmin,
  type Identity,
  type Grant,
  type BagRole,
  type BagGrant,
  consumablesRoles,
  drawingsRoles,
  isDrawingsRole,
  type DrawingsRole,
} from '@plant/contracts';
import { getAuth, publicOrigin } from './auth';
import { getAuthDb } from './database';
import { user, session, account, grants, applications, audit, loginAttempts } from './schema';
export { getAuth, publicOrigin } from './auth';
export { getAuthDb, getAuthPool, closeAuthDb } from './database';
export * as authSchema from './schema';
export * from './yolo';

function stringField(value: unknown, label: string, min: number, max: number) {
  if (typeof value !== 'string' || value.trim().length < min || value.trim().length > max)
    throw new AppError(400, `${label} harus ${min}–${max} karakter.`);
  return value.trim();
}
function passwordField(value: unknown) {
  if (typeof value !== 'string' || value.length < 12 || value.length > 128)
    throw new AppError(400, 'Password harus 12–128 karakter.');
  return value;
}
const auditEntry = (
  actor: Pick<Identity, 'id' | 'name'>,
  action: string,
  targetId: string,
  details: unknown = {},
) => ({
  id: randomUUID(),
  actorId: actor.id,
  actorName: actor.name,
  action,
  targetId,
  details: JSON.stringify(details),
  createdAt: new Date(),
});
function decodeGrant(g: {
  appId: string;
  role: string;
  equipment: string;
  scope?: string | null;
}): Grant | null {
  try {
    if (g.appId === 'bag-filter' && bagRoles.includes(g.role as BagRole)) {
      const equipment = JSON.parse(g.equipment);
      if (
        !Array.isArray(equipment) ||
        !equipment.length ||
        equipment.some((c) => !equipmentCodes.includes(c)) ||
        new Set(equipment).size !== equipment.length
      )
        return null;
      return { appId: 'bag-filter', role: g.role as BagRole, equipment };
    }
    if (g.appId === 'consumables' && consumablesRoles.includes(g.role as (typeof consumablesRoles)[number])) {
      return { appId: 'consumables', role: g.role as (typeof consumablesRoles)[number] };
    }
    if (g.appId === 'drawings' && isDrawingsRole(g.role)) return { appId: 'drawings', role: g.role };
  } catch {}
  return null;
}
export async function setAppGrant(actor: Identity, id: string, appId: string, input: unknown) {
  requireAdmin(actor);
  if (appId === 'bag-filter') {
    await setGrant(actor, id, input);
    return;
  }
  // Role-only grants: Consumable Room and Drawing Database have no equipment or location scope.
  const roleOnly = {
    consumables: {
      roles: consumablesRoles as readonly string[],
      error: 'Role Consumable Room tidak valid. Scope lokasi tidak digunakan.',
    },
    drawings: {
      roles: drawingsRoles as readonly string[],
      error: 'Role Drawing Database tidak valid. Grant hanya berisi satu role tanpa scope.',
    },
  } as const;
  if (appId !== 'consumables' && appId !== 'drawings') throw new AppError(400, 'Aplikasi tidak dikenal.');
  let grant: { appId: typeof appId; role: string } | null = null;
  if (input !== null) {
    if (!input || typeof input !== 'object') throw new AppError(400, 'Grant tidak valid.');
    const g = input as { appId?: unknown; role?: unknown };
    if (
      g.appId !== appId ||
      typeof g.role !== 'string' ||
      !roleOnly[appId].roles.includes(g.role) ||
      Object.keys(g).some((k) => !['appId', 'role'].includes(k))
    )
      throw new AppError(400, roleOnly[appId].error);
    grant = { appId, role: g.role };
  }
  await getAuthDb().transaction(async (tx) => {
    const [target] = await tx.select().from(user).where(eq(user.id, id)).for('update');
    if (!target) throw new AppError(404, 'Pengguna tidak ditemukan.');
    assertCanManageYoloTarget(actor, target.email);
    await tx.delete(grants).where(and(eq(grants.userId, id), eq(grants.appId, appId)));
    if (grant)
      await tx.insert(grants).values({
        userId: id,
        appId,
        role: grant.role,
        equipment: '[]',
        scope: null,
      });
    await tx.insert(audit).values(auditEntry(actor, 'grant.updated', id, { appId, grant }));
  });
}
export async function identityForCookie(cookie: string, allowPasswordChange = false): Promise<Identity> {
  const current = await getAuth().api.getSession({
    headers: new Headers({ cookie }),
    query: { disableCookieCache: true },
  });
  if (!current) throw new AppError(401, 'Silakan login.', 'UNAUTHENTICATED');
  const db = getAuthDb();
  const [u] = await db.select().from(user).where(eq(user.id, current.user.id));
  if (!u?.active) throw new AppError(401, 'Akun tidak aktif.', 'UNAUTHENTICATED');
  if (u.mustChangePassword && !allowPasswordChange)
    throw new AppError(403, 'Ganti password sementara terlebih dahulu.', 'PASSWORD_CHANGE_REQUIRED');
  const list = await db
    .select({ appId: grants.appId, role: grants.role, equipment: grants.equipment, scope: grants.scope })
    .from(grants)
    .innerJoin(applications, eq(grants.appId, applications.id))
    .where(and(eq(grants.userId, u.id), eq(applications.status, 'active')));
  const decodedGrants = list.map(decodeGrant).filter((g): g is Grant => g !== null);
  const yoloAdmin = isYoloAdmin(
    { email: u.email, portalAdmin: u.portalAdmin, mustChangePassword: u.mustChangePassword },
    process.env.YOLO_ADMIN_EMAILS,
  );
  let effectiveGrants = decodedGrants;
  let yoloBypassedApps: string[] | undefined;
  if (yoloAdmin) {
    const appRows = await db.select({ id: applications.id, status: applications.status }).from(applications);
    const activeAppSet = new Set(appRows.filter((a) => a.status === 'active').map((a) => a.id));
    const grantedAppSet = new Set(decodedGrants.map((g) => g.appId));
    const bypassed = (['bag-filter', 'consumables', 'drawings'] as const).filter(
      (appId) => !activeAppSet.has(appId) || !grantedAppSet.has(appId),
    );
    if (bypassed.length) yoloBypassedApps = bypassed;
    effectiveGrants = [
      { appId: 'bag-filter', role: 'admin', equipment: [...equipmentCodes] },
      { appId: 'consumables', role: 'admin' },
      { appId: 'drawings', role: 'admin' },
    ];
  }
  return {
    id: u.id,
    sessionExpiresAt: new Date(current.session.expiresAt).toISOString(),
    name: u.name,
    email: u.email,
    position: u.position,
    portalAdmin: u.portalAdmin,
    mustChangePassword: u.mustChangePassword,
    grants: effectiveGrants,
    ...(yoloAdmin ? { yoloAdmin: true } : {}),
    ...(yoloBypassedApps ? { yoloBypassedApps } : {}),
  };
}
export function requireAdmin(actor: Identity) {
  if (!actor.portalAdmin || actor.mustChangePassword)
    throw new AppError(403, 'Akses admin portal diperlukan.');
}
function assertCanManageYoloTarget(actor: Identity, targetEmail: string) {
  if (!canManageYoloTarget(actor, targetEmail, process.env.YOLO_ADMIN_EMAILS)) {
    throw new AppError(
      403,
      'Akun ini dilindungi dan hanya dapat dikelola oleh pengelola sistem YOLO.',
      'YOLO_PROTECTED_ACCOUNT',
    );
  }
}
export async function listApplications(actor: Identity) {
  requireAdmin(actor);
  return getAuthDb().select().from(applications).orderBy(applications.name);
}
export async function setApplicationStatus(actor: Identity, id: string, status: unknown) {
  requireAdmin(actor);
  if (
    !canManageApplicationStatus(actor, {
      yoloAdminEmails: process.env.YOLO_ADMIN_EMAILS,
      allowPortalAdmin: process.env.ALLOW_PORTAL_ADMIN_APP_STATUS,
    })
  )
    throw new AppError(403, 'Hanya pengelola sistem yang ditentukan yang dapat mengubah status aplikasi.');
  if (
    !['bag-filter', 'consumables', 'drawings'].includes(id) ||
    (status !== 'active' && status !== 'disabled')
  )
    throw new AppError(400, 'Hanya aplikasi yang telah dirilis dapat diaktifkan atau dinonaktifkan.');
  await getAuthDb().transaction(async (tx) => {
    await tx.update(applications).set({ status }).where(eq(applications.id, id));
    await tx.insert(audit).values(auditEntry(actor, 'application.status_updated', id, { status }));
  });
}
export async function listUsers(actor: Identity) {
  requireAdmin(actor);
  const db = getAuthDb();
  const users = await db.select().from(user).orderBy(user.name);
  const allGrants = await db.select().from(grants);
  return users.map((u) => ({
    id: u.id,
    name: u.name,
    email: u.email,
    position: u.position,
    active: u.active,
    portalAdmin: u.portalAdmin,
    mustChangePassword: u.mustChangePassword,
    grants: allGrants
      .filter((g) => g.userId === u.id)
      .map(decodeGrant)
      .filter((g): g is Grant => g !== null),
  }));
}
export async function createUser(actor: Identity, input: Record<string, unknown>) {
  requireAdmin(actor);
  const email = stringField(input.email, 'Email', 3, 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AppError(400, 'Email tidak valid.');
  assertCanManageYoloTarget(actor, email);
  const name = stringField(input.name, 'Nama', 2, 100),
    password = passwordField(input.password);
  const position = stringField(input.position ?? '', 'Jabatan', 0, 100);
  const hash = await hashPassword(password),
    id = randomUUID(),
    now = new Date();
  try {
    await getAuthDb().transaction(async (tx) => {
      await tx.insert(user).values({
        id,
        email,
        name,
        position,
        emailVerified: true,
        active: true,
        portalAdmin: false,
        mustChangePassword: true,
        createdAt: now,
        updatedAt: now,
      });
      await tx.insert(account).values({
        id: randomUUID(),
        accountId: id,
        providerId: 'credential',
        userId: id,
        password: hash,
        createdAt: now,
        updatedAt: now,
      });
      await tx.insert(audit).values(auditEntry(actor, 'user.created', id, { email }));
    });
  } catch (e) {
    if (mysqlCode(e) === 'ER_DUP_ENTRY') throw new AppError(409, 'Email sudah terdaftar.');
    throw e;
  }
  return { id };
}
export async function updateUserAccess(actor: Identity, id: string, input: Record<string, unknown>) {
  requireAdmin(actor);
  if (typeof input.active !== 'boolean' || typeof input.portalAdmin !== 'boolean')
    throw new AppError(400, 'Status akun tidak valid.');
  const active = input.active,
    portalAdmin = input.portalAdmin;
  await getAuthDb().transaction(async (tx) => {
    // Serialize administrator demotion/deactivation to preserve one working administrator.
    const admins = await tx
      .select()
      .from(user)
      .where(and(eq(user.portalAdmin, true), eq(user.active, true)))
      .for('update');
    const [target] = await tx.select().from(user).where(eq(user.id, id)).for('update');
    if (!target) throw new AppError(404, 'Pengguna tidak ditemukan.');
    assertCanManageYoloTarget(actor, target.email);
    if (target.portalAdmin && target.active && (!active || !portalAdmin) && admins.length <= 1)
      throw new AppError(409, 'Admin portal aktif terakhir tidak dapat dinonaktifkan.');
    await tx.update(user).set({ active, portalAdmin, updatedAt: new Date() }).where(eq(user.id, id));
    if (!active || target.portalAdmin !== portalAdmin) await tx.delete(session).where(eq(session.userId, id));
    await tx.insert(audit).values(auditEntry(actor, 'user.access_updated', id, { active, portalAdmin }));
  });
}
export async function setGrant(actor: Identity, id: string, input: unknown) {
  requireAdmin(actor);
  let grant: BagGrant | null = null;
  if (input !== null) {
    if (!input || typeof input !== 'object') throw new AppError(400, 'Grant tidak valid.');
    const g = input as BagGrant;
    if (
      g.appId !== 'bag-filter' ||
      !bagRoles.includes(g.role) ||
      !Array.isArray(g.equipment) ||
      !g.equipment.length ||
      g.equipment.some((c) => !equipmentCodes.includes(c)) ||
      new Set(g.equipment).size !== g.equipment.length
    )
      throw new AppError(400, 'Role atau cakupan equipment tidak valid.');
    grant = { appId: g.appId, role: g.role, equipment: [...g.equipment].sort() };
  }
  await getAuthDb().transaction(async (tx) => {
    const [target] = await tx.select().from(user).where(eq(user.id, id)).for('update');
    if (!target) throw new AppError(404, 'Pengguna tidak ditemukan.');
    assertCanManageYoloTarget(actor, target.email);
    await tx.delete(grants).where(and(eq(grants.userId, id), eq(grants.appId, 'bag-filter')));
    if (grant)
      await tx.insert(grants).values({
        userId: id,
        appId: grant.appId,
        role: grant.role,
        equipment: JSON.stringify(grant.equipment),
      });
    await tx.insert(audit).values(auditEntry(actor, 'grant.updated', id, { appId: 'bag-filter', grant }));
  });
}
export async function resetPassword(actor: Identity, id: string, password: unknown) {
  requireAdmin(actor);
  const hash = await hashPassword(passwordField(password));
  await getAuthDb().transaction(async (tx) => {
    const [target] = await tx.select().from(user).where(eq(user.id, id)).for('update');
    if (!target) throw new AppError(404, 'Pengguna tidak ditemukan.');
    assertCanManageYoloTarget(actor, target.email);
    await tx
      .update(account)
      .set({ password: hash, updatedAt: new Date() })
      .where(and(eq(account.userId, id), eq(account.providerId, 'credential')));
    await tx.update(user).set({ mustChangePassword: true, updatedAt: new Date() }).where(eq(user.id, id));
    await tx.delete(session).where(eq(session.userId, id));
    await tx.insert(audit).values(auditEntry(actor, 'user.password_reset', id));
  });
}
export async function changePassword(actor: Identity, current: unknown, replacement: unknown) {
  const next = passwordField(replacement);
  if (typeof current !== 'string' || current.length > 128 || current === next)
    throw new AppError(400, 'Password baru harus berbeda dari password saat ini.');
  const hash = await hashPassword(next);
  await getAuthDb().transaction(async (tx) => {
    await tx.select().from(user).where(eq(user.id, actor.id)).for('update');
    const [credential] = await tx
      .select()
      .from(account)
      .where(and(eq(account.userId, actor.id), eq(account.providerId, 'credential')))
      .for('update');
    if (!credential?.password || !(await verifyPassword({ hash: credential.password, password: current })))
      throw new AppError(400, 'Password saat ini tidak sesuai.');
    await tx
      .update(account)
      .set({ password: hash, updatedAt: new Date() })
      .where(eq(account.id, credential.id));
    await tx
      .update(user)
      .set({ mustChangePassword: false, updatedAt: new Date() })
      .where(eq(user.id, actor.id));
    await tx.delete(session).where(eq(session.userId, actor.id));
    await tx.insert(audit).values(auditEntry(actor, 'user.password_changed', actor.id));
  });
}
export async function updateUserProfile(actor: Identity, id: string, input: Record<string, unknown>) {
  requireAdmin(actor);
  const name = stringField(input.name, 'Nama', 2, 100),
    position = stringField(input.position ?? '', 'Jabatan', 0, 100);
  await getAuthDb().transaction(async (tx) => {
    const [target] = await tx.select().from(user).where(eq(user.id, id)).for('update');
    if (!target) throw new AppError(404, 'Pengguna tidak ditemukan.');
    assertCanManageYoloTarget(actor, target.email);
    await tx.update(user).set({ name, position, updatedAt: new Date() }).where(eq(user.id, id));
    await tx.insert(audit).values(auditEntry(actor, 'user.profile_updated', id, { name, position }));
  });
}
export async function updateProfile(actor: Identity, input: Record<string, unknown>) {
  const name = stringField(input.name, 'Nama', 2, 100),
    position = stringField(input.position ?? '', 'Jabatan', 0, 100);
  await getAuthDb().transaction(async (tx) => {
    await tx.update(user).set({ name, position, updatedAt: new Date() }).where(eq(user.id, actor.id));
    await tx.insert(audit).values(auditEntry(actor, 'user.profile_updated', actor.id, { name, position }));
  });
}
export type AuthAuditScope = 'all' | 'admin' | 'login';
export type AuthAuditQuery = {
  before?: string;
  beforeId?: string;
  scope?: AuthAuditScope;
  targetId?: string;
  limit?: number;
};
export async function authAudit(actor: Identity, input?: string | AuthAuditQuery) {
  requireAdmin(actor);
  const query: AuthAuditQuery = typeof input === 'string' ? { before: input } : (input ?? {});
  const scope = query.scope ?? 'all';
  if (scope !== 'all' && scope !== 'admin' && scope !== 'login')
    throw new AppError(400, 'Filter audit tidak valid.');
  let targetId: string | undefined;
  if (query.targetId !== undefined && query.targetId !== '') {
    const trimmed = query.targetId.trim();
    if (!/^[a-zA-Z0-9-]{1,100}$/.test(trimmed)) throw new AppError(400, 'Target audit tidak valid.');
    targetId = trimmed;
  }
  const conditions = [];
  if (query.before) {
    const d = new Date(query.before);
    if (!Number.isFinite(d.getTime())) throw new AppError(400, 'Cursor tidak valid.');
    if (query.beforeId !== undefined && query.beforeId !== '') {
      if (!/^[a-zA-Z0-9-]{1,36}$/.test(query.beforeId)) throw new AppError(400, 'Cursor tidak valid.');
      conditions.push(
        sql`(${audit.createdAt} < ${d} OR (${audit.createdAt} = ${d} AND ${audit.id} < ${query.beforeId}))`,
      );
    } else {
      conditions.push(sql`${audit.createdAt} < ${d}`);
    }
  } else if (query.beforeId !== undefined && query.beforeId !== '') {
    throw new AppError(400, 'Cursor tidak valid.');
  }
  if (scope === 'admin') conditions.push(ne(audit.action, 'session.login'));
  else if (scope === 'login') conditions.push(eq(audit.action, 'session.login'));
  if (targetId) conditions.push(eq(audit.targetId, targetId));
  const limit = Math.max(1, Math.min(100, Math.trunc(query.limit ?? 50)));
  return getAuthDb()
    .select()
    .from(audit)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(audit.createdAt), desc(audit.id))
    .limit(limit);
}
export async function login(request: Request, body: Record<string, unknown>) {
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!email || email.length > 254 || typeof body.password !== 'string' || body.password.length > 128)
    throw new AppError(400, 'Email atau password tidak valid.');
  const key = createHash('sha256')
    .update(`${email}\0${request.headers.get('x-real-ip') || 'unknown'}`)
    .digest('hex');
  const now = new Date(),
    resetAt = new Date(now.getTime() + 900_000),
    db = getAuthDb();
  await db
    .insert(loginAttempts)
    .values({ key, attempts: 0, resetAt })
    .onDuplicateKeyUpdate({ set: { key: sql`${loginAttempts.key}` } });
  return db.transaction(async (tx) => {
    const [limit] = await tx.select().from(loginAttempts).where(eq(loginAttempts.key, key)).for('update');
    const failures = limit.resetAt > now ? limit.attempts : 0;
    if (failures >= 10)
      return Response.json(
        { error: 'Terlalu banyak percobaan. Coba lagi dalam 15 menit.' },
        {
          status: 429,
          headers: {
            'Retry-After': String(Math.max(1, Math.ceil((limit.resetAt.getTime() - now.getTime()) / 1000))),
          },
        },
      );
    const [target] = await tx.select().from(user).where(eq(user.email, email));
    const [credential] = target
      ? await tx
          .select({ password: account.password })
          .from(account)
          .where(and(eq(account.userId, target.id), eq(account.providerId, 'credential')))
      : [];
    const headers = new Headers(request.headers);
    headers.set('content-type', 'application/json');
    headers.delete('content-length');
    const native = await getAuth().handler(
      new Request(`${publicOrigin()}/auth/api/sign-in/email`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ email, password: body.password, rememberMe: true }),
      }),
    );
    // Better Auth owns a separate transaction. Do not hold a user lock across
    // its session insert. Fence a successful login afterwards against a reset
    // or deactivation that completed while the password was being verified.
    let accepted = native.ok && !!target?.active;
    if (native.ok && target) {
      const [current] = await tx.select().from(user).where(eq(user.id, target.id)).for('update');
      const [currentCredential] = await tx
        .select({ password: account.password })
        .from(account)
        .where(and(eq(account.userId, target.id), eq(account.providerId, 'credential')))
        .for('update');
      accepted =
        !!current?.active && !!credential?.password && credential.password === currentCredential?.password;
    }
    if (!accepted) {
      if (native.ok && target) await tx.delete(session).where(eq(session.userId, target.id));
      await tx
        .update(loginAttempts)
        .set({ attempts: failures + 1, resetAt: limit.resetAt > now ? limit.resetAt : resetAt })
        .where(eq(loginAttempts.key, key));
      return Response.json({ error: 'Email/password tidak sesuai atau akun tidak aktif.' }, { status: 401 });
    }
    await tx.delete(loginAttempts).where(eq(loginAttempts.key, key));
    await tx.insert(audit).values(auditEntry(target, 'session.login', target.id));
    // Keep Set-Cookie but never expose the native session token in JSON.
    const responseHeaders = new Headers(native.headers);
    responseHeaders.delete('content-length');
    return Response.json({ ok: true }, { headers: responseHeaders });
  });
}
export type DirectoryEntry = { id: string; name: string; position: string; role: DrawingsRole };
/**
 * Direktori pengguna aktif ber-grant pada aplikasi (dipakai Drawing Database untuk
 * memilih approver, drafter dan owner). Hanya untuk endpoint internal bertoken layanan;
 * email dan status admin portal tidak ikut dikirim. Aplikasi nonaktif menghasilkan daftar kosong.
 */
export async function appDirectory(appId: string, roles?: readonly string[]): Promise<DirectoryEntry[]> {
  if (appId !== 'drawings') throw new AppError(400, 'Direktori hanya tersedia untuk Drawing Database.');
  if (roles?.some((r) => !isDrawingsRole(r))) throw new AppError(400, 'Role direktori tidak valid.');
  const rows = await getAuthDb()
    .select({ id: user.id, name: user.name, position: user.position, role: grants.role })
    .from(grants)
    .innerJoin(user, eq(grants.userId, user.id))
    .innerJoin(applications, eq(grants.appId, applications.id))
    .where(and(eq(grants.appId, appId), eq(applications.status, 'active'), eq(user.active, true)))
    .orderBy(user.name, user.id);
  return rows
    .filter((r): r is DirectoryEntry => isDrawingsRole(r.role) && (!roles || roles.includes(r.role)))
    .map(({ id, name, position, role }) => ({ id, name, position, role }));
}
export function mysqlCode(e: unknown): string | undefined {
  if (!e || typeof e !== 'object') return undefined;
  return (e as { code?: string }).code ?? mysqlCode((e as { cause?: unknown }).cause);
}
