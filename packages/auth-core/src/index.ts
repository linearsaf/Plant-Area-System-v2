import { randomUUID, createHash } from 'node:crypto';
import { and, eq, gt, ne, sql, desc } from 'drizzle-orm';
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
  isCasRole,
  validCasGrantAreas,
  databaseErrorCode,
} from '@plant/contracts';
import {
  SESSION_TTL_SECS,
  buildSessionClearCookie,
  buildSessionSetCookie,
  extractSessionCookie,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  publicOrigin,
  verifyPassword,
} from './auth';
import { getAuthDb } from './database';
import { user, session, account, grants, applications, audit, loginAttempts } from './postgres-schema';
export { hashPassword, verifyPassword, publicOrigin } from './auth';
export { getAuthDb, getAuthPool, closeAuthDb } from './database';
export * as authSchema from './postgres-schema';
export * from './yolo';
export * from './search-settings';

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
    if (g.appId === 'compressed-air' && isCasRole(g.role)) {
      // Scope area Compressed Air Supply disimpan di kolom `scope`: "all" atau array id area.
      const areas = g.scope ? JSON.parse(g.scope) : null;
      return validCasGrantAreas(areas) ? { appId: 'compressed-air', role: g.role, areas } : null;
    }
  } catch {}
  return null;
}
export async function setAppGrant(actor: Identity, id: string, appId: string, input: unknown) {
  requireAdmin(actor);
  if (appId === 'bag-filter') {
    await setGrant(actor, id, input);
    return;
  }
  if (appId === 'compressed-air') {
    await setCompressedAirGrant(actor, id, input);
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
      error: 'Role Drawing Control tidak valid. Grant hanya berisi satu role tanpa scope.',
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
/** Grant Compressed Air Supply: satu role dan scope area (`"all"` atau daftar area). */
async function setCompressedAirGrant(actor: Identity, id: string, input: unknown) {
  let grant: { role: string; areas: unknown } | null = null;
  if (input !== null) {
    if (!input || typeof input !== 'object') throw new AppError(400, 'Grant tidak valid.');
    const g = input as { appId?: unknown; role?: unknown; areas?: unknown };
    if (
      g.appId !== 'compressed-air' ||
      !isCasRole(g.role) ||
      !validCasGrantAreas(g.areas) ||
      Object.keys(g).some((k) => !['appId', 'role', 'areas'].includes(k))
    )
      throw new AppError(400, 'Grant Compressed Air Supply harus berisi satu role dan minimal satu area.');
    grant = { role: g.role, areas: g.areas };
  }
  await getAuthDb().transaction(async (tx) => {
    const [target] = await tx.select().from(user).where(eq(user.id, id)).for('update');
    if (!target) throw new AppError(404, 'Pengguna tidak ditemukan.');
    assertCanManageYoloTarget(actor, target.email);
    await tx.delete(grants).where(and(eq(grants.userId, id), eq(grants.appId, 'compressed-air')));
    if (grant)
      await tx.insert(grants).values({
        userId: id,
        appId: 'compressed-air',
        role: grant.role,
        equipment: '[]',
        scope: JSON.stringify(grant.areas),
      });
    await tx.insert(audit).values(auditEntry(actor, 'grant.updated', id, { appId: 'compressed-air', grant }));
  });
}
export async function identityForCookie(cookie: string, allowPasswordChange = false): Promise<Identity> {
  const rawToken = extractSessionCookie(cookie);
  if (!rawToken) throw new AppError(401, 'Silakan masuk.', 'UNAUTHENTICATED');
  const tokenHash = hashSessionToken(rawToken);
  const db = getAuthDb();
  const [current] = await db
    .select({ expiresAt: session.expiresAt, user })
    .from(session)
    .innerJoin(user, eq(session.userId, user.id))
    .where(and(eq(session.token, tokenHash), gt(session.expiresAt, new Date())));
  if (!current) throw new AppError(401, 'Silakan masuk.', 'UNAUTHENTICATED');
  const u = current.user;
  if (!u.active) throw new AppError(401, 'Akun tidak aktif.', 'UNAUTHENTICATED');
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
    const bypassed = (['bag-filter', 'consumables', 'drawings', 'compressed-air'] as const).filter(
      (appId) => !activeAppSet.has(appId) || !grantedAppSet.has(appId),
    );
    if (bypassed.length) yoloBypassedApps = bypassed;
    effectiveGrants = [
      { appId: 'bag-filter', role: 'admin', equipment: [...equipmentCodes] },
      { appId: 'consumables', role: 'admin' },
      { appId: 'drawings', role: 'admin' },
      { appId: 'compressed-air', role: 'admin', areas: 'all' },
    ];
  }
  return {
    id: u.id,
    sessionExpiresAt: current.expiresAt.toISOString(),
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
    throw new AppError(403, 'Akses admin sistem diperlukan.');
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
    !['bag-filter', 'consumables', 'drawings', 'compressed-air'].includes(id) ||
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
    if (databaseErrorCode(e) === '23505') throw new AppError(409, 'Email sudah terdaftar.');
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
      .orderBy(user.id)
      .for('update');
    const [target] = await tx.select().from(user).where(eq(user.id, id)).for('update');
    if (!target) throw new AppError(404, 'Pengguna tidak ditemukan.');
    assertCanManageYoloTarget(actor, target.email);
    if (target.portalAdmin && target.active && (!active || !portalAdmin) && admins.length <= 1)
      throw new AppError(409, 'Admin sistem aktif terakhir tidak dapat dinonaktifkan.');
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
    const now = new Date();
    const updatedCredentials = await tx
      .update(account)
      .set({ password: hash, updatedAt: now })
      .where(and(eq(account.userId, id), eq(account.providerId, 'credential')))
      .returning({ id: account.id });
    if (!updatedCredentials.length) {
      await tx.insert(account).values({
        id: randomUUID(),
        accountId: id,
        providerId: 'credential',
        userId: id,
        password: hash,
        createdAt: now,
        updatedAt: now,
      });
    }
    await tx.update(user).set({ mustChangePassword: true, updatedAt: now }).where(eq(user.id, id));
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
export async function authAudit(actor: Identity, query: AuthAuditQuery = {}) {
  requireAdmin(actor);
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
    if (!Number.isFinite(d.getTime())) throw AppError.technical(400, 'Cursor tidak valid.');
    if (query.beforeId !== undefined && query.beforeId !== '') {
      if (!/^[a-zA-Z0-9-]{1,36}$/.test(query.beforeId)) throw AppError.technical(400, 'Cursor tidak valid.');
      conditions.push(
        sql`(${audit.createdAt} < ${d} OR (${audit.createdAt} = ${d} AND ${audit.id} < ${query.beforeId}))`,
      );
    } else {
      conditions.push(sql`${audit.createdAt} < ${d}`);
    }
  } else if (query.beforeId !== undefined && query.beforeId !== '') {
    throw AppError.technical(400, 'Cursor tidak valid.');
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
  const password = typeof body.password === 'string' ? body.password : null;
  if (!email || email.length > 254 || password === null || password.length > 128)
    throw new AppError(400, 'Email atau password tidak valid.');
  const key = createHash('sha256')
    .update(`${email}\0${request.headers.get('x-real-ip') || 'unknown'}`)
    .digest('hex');
  const now = new Date(),
    resetAt = new Date(now.getTime() + 900_000),
    db = getAuthDb();
  return db.transaction(async (tx) => {
    await tx
      .insert(loginAttempts)
      .values({ key, attempts: 0, resetAt })
      .onConflictDoUpdate({ target: loginAttempts.key, set: { key: sql`${loginAttempts.key}` } });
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
    const [target] = await tx.select().from(user).where(eq(user.email, email)).for('update');
    const [credential] = target
      ? await tx
          .select({ password: account.password })
          .from(account)
          .where(and(eq(account.userId, target.id), eq(account.providerId, 'credential')))
          .for('update')
      : [];
    const accepted =
      !!target?.active &&
      !!credential?.password &&
      (await verifyPassword({ hash: credential.password, password }));
    if (!accepted || !target) {
      await tx
        .update(loginAttempts)
        .set({ attempts: failures + 1, resetAt: limit.resetAt > now ? limit.resetAt : resetAt })
        .where(eq(loginAttempts.key, key));
      return Response.json({ error: 'Email/password tidak sesuai atau akun tidak aktif.' }, { status: 401 });
    }
    const rawToken = generateSessionToken();
    const tokenHash = hashSessionToken(rawToken);
    const expiresAt = new Date(now.getTime() + SESSION_TTL_SECS * 1000);
    await tx.insert(session).values({
      id: randomUUID(),
      token: tokenHash,
      userId: target.id,
      expiresAt,
      createdAt: now,
      updatedAt: now,
      ipAddress: request.headers.get('x-real-ip')?.slice(0, 64) ?? null,
      userAgent: request.headers.get('user-agent')?.slice(0, 512) ?? null,
    });
    await tx.delete(loginAttempts).where(eq(loginAttempts.key, key));
    await tx.insert(audit).values(auditEntry(target, 'session.login', target.id));
    const responseHeaders = new Headers({
      'Cache-Control': 'no-store',
      'Set-Cookie': buildSessionSetCookie(rawToken),
    });
    return Response.json({ ok: true }, { headers: responseHeaders });
  });
}
export async function logout(cookie: string) {
  const rawToken = extractSessionCookie(cookie);
  if (rawToken) {
    await getAuthDb()
      .delete(session)
      .where(eq(session.token, hashSessionToken(rawToken)));
  }
  return Response.json(
    { ok: true },
    {
      headers: {
        'Cache-Control': 'no-store',
        'Set-Cookie': buildSessionClearCookie(),
      },
    },
  );
}
export type DirectoryEntry = { id: string; name: string; position: string; role: DrawingsRole };
/**
 * Direktori pengguna aktif ber-grant pada aplikasi (dipakai Drawing Database untuk
 * memilih approver, drafter dan owner). Hanya untuk endpoint internal bertoken layanan;
 * email dan status admin portal tidak ikut dikirim. Aplikasi nonaktif menghasilkan daftar kosong.
 */
export async function appDirectory(appId: string): Promise<DirectoryEntry[]> {
  if (appId !== 'drawings') throw new AppError(400, 'Direktori hanya tersedia untuk Drawing Control.');
  const rows = await getAuthDb()
    .select({ id: user.id, name: user.name, position: user.position, role: grants.role })
    .from(grants)
    .innerJoin(user, eq(grants.userId, user.id))
    .innerJoin(applications, eq(grants.appId, applications.id))
    .where(and(eq(grants.appId, appId), eq(applications.status, 'active'), eq(user.active, true)))
    .orderBy(user.name, user.id);
  return rows
    .filter((r): r is DirectoryEntry => isDrawingsRole(r.role))
    .map(({ id, name, position, role }) => ({ id, name, position, role }));
}
