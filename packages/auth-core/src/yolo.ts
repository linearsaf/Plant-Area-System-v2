import { randomUUID } from 'node:crypto';
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import {
  AppError,
  browseWorkbenchTable,
  deleteWorkbenchRows,
  isYoloAdmin,
  listWorkbenchTables,
  updateWorkbenchRow,
  type Identity,
  type YoloImpactPreview,
  type YoloSqlExecutor,
  type YoloTableSpec,
  type YoloUtilityMeta,
  type YoloUtilityResult,
} from '@plant/contracts';
import { getAuthDb, getAuthPool } from './database';
import { account, audit, grants, loginAttempts, session, user, verification } from './schema';

export function requireYoloActor(actor: Identity) {
  if (!actor.yoloAdmin || !isYoloAdmin(actor, process.env.YOLO_ADMIN_EMAILS)) {
    throw new AppError(403, 'Akses YOLO-MODE hanya untuk developer yang terdaftar di YOLO_ADMIN_EMAILS.');
  }
}

function authExecutor(): YoloSqlExecutor {
  const pool = getAuthPool();
  return {
    async query<T>(sqlText: string, params: unknown[] = []) {
      const [rows] = await pool.query(sqlText, params);
      return rows as T[];
    },
    async execute(sqlText: string, params: unknown[] = []) {
      const [res] = await pool.query(sqlText, params);
      return { affectedRows: (res as { affectedRows?: number }).affectedRows ?? 0 };
    },
  };
}

function normalizeIds(raw: unknown, max = 50): string[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > max) {
    throw new AppError(400, `Pilih 1 sampai ${max} item.`);
  }
  const unique = Array.from(
    new Set(
      raw.map((item) => {
        if (typeof item !== 'string' || !item.trim() || item.length > 36) {
          throw new AppError(400, 'ID tidak valid.');
        }
        return item.trim();
      }),
    ),
  );
  return unique;
}

const yoloAuditRow = (
  actor: Pick<Identity, 'id' | 'name'>,
  action: string,
  targetId: string,
  details: unknown,
) => ({
  id: randomUUID(),
  actorId: actor.id,
  actorName: actor.name,
  action,
  targetId,
  details: JSON.stringify(details),
  createdAt: new Date(),
});

export async function yoloPreviewDeleteUsers(actor: Identity, rawIds: unknown): Promise<YoloImpactPreview> {
  requireYoloActor(actor);
  const ids = normalizeIds(rawIds);
  if (ids.includes(actor.id)) {
    throw new AppError(409, 'Akun yang sedang login tidak dapat dihapus.');
  }
  const db = getAuthDb();
  const targets = await db.select().from(user).where(inArray(user.id, ids));
  if (targets.length !== ids.length) throw new AppError(404, 'Sebagian pengguna tidak ditemukan.');

  const activeAdmins = await db
    .select({ id: user.id })
    .from(user)
    .where(and(eq(user.portalAdmin, true), eq(user.active, true)));
  const remainingAdmins = activeAdmins.filter((a) => !ids.includes(a.id));
  if (remainingAdmins.length === 0) {
    throw new AppError(409, 'Admin portal aktif terakhir tidak dapat dihapus.');
  }

  const [sessionCountRow] = await db
    .select({ cnt: sql<number>`COUNT(*)` })
    .from(session)
    .where(inArray(session.userId, ids));
  const [accountCountRow] = await db
    .select({ cnt: sql<number>`COUNT(*)` })
    .from(account)
    .where(inArray(account.userId, ids));
  const [grantCountRow] = await db
    .select({ cnt: sql<number>`COUNT(*)` })
    .from(grants)
    .where(inArray(grants.userId, ids));

  const sessionCount = Number(sessionCountRow?.cnt ?? 0);
  const accountCount = Number(accountCountRow?.cnt ?? 0);
  const grantCount = Number(grantCountRow?.cnt ?? 0);

  return {
    targetCount: targets.length,
    summary: `Menghapus permanen ${targets.length} akun pengguna beserta seluruh kredensial dan sesi login.`,
    impacts: [
      `${targets.length} baris pengguna (${targets
        .map((t) => t.email)
        .slice(0, 4)
        .join(', ')}${targets.length > 4 ? '…' : ''})`,
      `${grantCount} hak akses aplikasi (app_grants)`,
      `${accountCount} kredensial akun (accounts)`,
      `${sessionCount} sesi aktif (sessions)`,
    ],
    warnings: [
      'Jejak audit lama tetap menyimpan snapshot nama pengguna. Foreign key antar database tidak dipakai.',
    ],
    heavyCascade: targets.length >= 2 || grantCount > 0 || sessionCount > 0,
  };
}

export async function yoloDeleteUsers(actor: Identity, rawIds: unknown) {
  requireYoloActor(actor);
  const ids = normalizeIds(rawIds);
  if (ids.includes(actor.id)) {
    throw new AppError(409, 'Akun yang sedang login tidak dapat dihapus.');
  }
  return getAuthDb().transaction(async (tx) => {
    const activeAdmins = await tx
      .select({ id: user.id })
      .from(user)
      .where(and(eq(user.portalAdmin, true), eq(user.active, true)))
      .for('update');
    const targets = await tx.select().from(user).where(inArray(user.id, ids)).for('update');
    if (targets.length !== ids.length) throw new AppError(404, 'Sebagian pengguna tidak ditemukan.');
    if (activeAdmins.filter((a) => !ids.includes(a.id)).length === 0) {
      throw new AppError(409, 'Admin portal aktif terakhir tidak dapat dihapus.');
    }
    const targetGrants = await tx.select().from(grants).where(inArray(grants.userId, ids));

    await tx.delete(session).where(inArray(session.userId, ids));
    await tx.delete(account).where(inArray(account.userId, ids));
    await tx.delete(grants).where(inArray(grants.userId, ids));
    await tx.delete(user).where(inArray(user.id, ids));

    for (const target of targets) {
      await tx.insert(audit).values(
        yoloAuditRow(actor, 'yolo.user.deleted', target.id, {
          snapshot: {
            id: target.id,
            email: target.email,
            name: target.name,
            position: target.position,
            active: target.active,
            portalAdmin: target.portalAdmin,
            grants: targetGrants.filter((g) => g.userId === target.id),
          },
        }),
      );
    }
    return { deletedCount: targets.length, ids };
  });
}

export async function yoloUpdateUser(actor: Identity, id: string, input: Record<string, unknown>) {
  requireYoloActor(actor);
  if (!id || id.length > 36) throw new AppError(400, 'ID pengguna tidak valid.');

  const updates: Partial<typeof user.$inferInsert> = {};
  if ('email' in input) {
    if (typeof input.email !== 'string') throw new AppError(400, 'Email tidak valid.');
    const email = input.email.trim().toLowerCase();
    if (email.length < 3 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new AppError(400, 'Format email tidak valid.');
    }
    updates.email = email;
  }
  if ('name' in input) {
    if (typeof input.name !== 'string' || input.name.trim().length < 2 || input.name.trim().length > 100) {
      throw new AppError(400, 'Nama harus 2–100 karakter.');
    }
    updates.name = input.name.trim();
  }
  if ('position' in input) {
    if (typeof input.position !== 'string' || input.position.trim().length > 100) {
      throw new AppError(400, 'Jabatan maksimal 100 karakter.');
    }
    updates.position = input.position.trim();
  }
  if ('mustChangePassword' in input) {
    if (typeof input.mustChangePassword !== 'boolean') {
      throw new AppError(400, 'mustChangePassword harus boolean.');
    }
    updates.mustChangePassword = input.mustChangePassword;
  }
  if ('active' in input) {
    if (typeof input.active !== 'boolean') throw new AppError(400, 'active harus boolean.');
    updates.active = input.active;
  }
  if ('portalAdmin' in input) {
    if (typeof input.portalAdmin !== 'boolean') throw new AppError(400, 'portalAdmin harus boolean.');
    updates.portalAdmin = input.portalAdmin;
  }
  if (Object.keys(updates).length === 0) {
    throw new AppError(400, 'Tidak ada field yang diubah.');
  }

  try {
    return await getAuthDb().transaction(async (tx) => {
      const admins = await tx
        .select({ id: user.id })
        .from(user)
        .where(and(eq(user.portalAdmin, true), eq(user.active, true)))
        .for('update');
      const [target] = await tx.select().from(user).where(eq(user.id, id)).for('update');
      if (!target) throw new AppError(404, 'Pengguna tidak ditemukan.');

      const nextActive = updates.active ?? target.active;
      const nextPortalAdmin = updates.portalAdmin ?? target.portalAdmin;
      if (target.portalAdmin && target.active && (!nextActive || !nextPortalAdmin) && admins.length <= 1) {
        throw new AppError(409, 'Admin portal aktif terakhir tidak dapat dinonaktifkan.');
      }

      const now = new Date();
      await tx
        .update(user)
        .set({ ...updates, updatedAt: now })
        .where(eq(user.id, id));

      const revokeSessions =
        (updates.email !== undefined && updates.email !== target.email) ||
        !nextActive ||
        nextPortalAdmin !== target.portalAdmin;
      if (revokeSessions) {
        await tx.delete(session).where(eq(session.userId, id));
      }

      await tx.insert(audit).values(
        yoloAuditRow(actor, 'yolo.user.updated', id, {
          before: {
            email: target.email,
            name: target.name,
            position: target.position,
            active: target.active,
            portalAdmin: target.portalAdmin,
            mustChangePassword: target.mustChangePassword,
          },
          after: updates,
          sessionsRevoked: revokeSessions,
        }),
      );
      return { ok: true, id, sessionsRevoked: revokeSessions };
    });
  } catch (e) {
    const code =
      e && typeof e === 'object'
        ? ((e as { code?: string }).code ?? (e as { cause?: { code?: string } }).cause?.code)
        : undefined;
    if (code === 'ER_DUP_ENTRY') throw new AppError(409, 'Email sudah dipakai akun lain.');
    throw e;
  }
}

export async function yoloRevokeUserSessions(actor: Identity, rawIds: unknown) {
  requireYoloActor(actor);
  const ids = normalizeIds(rawIds);
  return getAuthDb().transaction(async (tx) => {
    const existing = await tx.select({ id: session.id }).from(session).where(inArray(session.userId, ids));
    await tx.delete(session).where(inArray(session.userId, ids));
    await tx.insert(audit).values(
      yoloAuditRow(actor, 'yolo.sessions.revoked', ids[0], {
        userIds: ids,
        revokedSessions: existing.length,
      }),
    );
    return { ok: true, revokedCount: existing.length };
  });
}

export async function yoloClearLoginAttempts(actor: Identity, key?: string) {
  requireYoloActor(actor);
  return getAuthDb().transaction(async (tx) => {
    if (key) {
      await tx.delete(loginAttempts).where(eq(loginAttempts.key, key));
    } else {
      await tx.delete(loginAttempts);
    }
    await tx
      .insert(audit)
      .values(
        yoloAuditRow(actor, 'yolo.login_attempts.cleared', key || 'all', { scope: key ? 'single' : 'all' }),
      );
    return { ok: true };
  });
}

export const authWorkbenchTables: readonly YoloTableSpec[] = [
  {
    name: 'users',
    label: 'Pengguna (users)',
    primaryKey: ['id'],
    defaultSort: { column: 'created_at', dir: 'DESC' },
    searchColumns: ['id', 'name', 'email', 'position'],
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'name', type: 'string', nullable: false, maxLength: 100 },
      { name: 'email', type: 'string', nullable: false, maxLength: 254 },
      { name: 'email_verified', type: 'boolean', nullable: false },
      { name: 'image', type: 'text', nullable: true },
      { name: 'position', type: 'string', nullable: false, maxLength: 100 },
      { name: 'active', type: 'boolean', nullable: false },
      { name: 'portal_admin', type: 'boolean', nullable: false },
      { name: 'must_change_password', type: 'boolean', nullable: false },
      { name: 'created_at', type: 'datetime', nullable: false },
      { name: 'updated_at', type: 'datetime', nullable: false },
    ],
  },
  {
    name: 'app_grants',
    label: 'Hak Akses (app_grants)',
    primaryKey: ['user_id', 'app_id'],
    defaultSort: { column: 'user_id', dir: 'ASC' },
    searchColumns: ['user_id', 'app_id', 'role', 'equipment'],
    columns: [
      { name: 'user_id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'app_id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'role', type: 'string', nullable: false, maxLength: 16 },
      { name: 'equipment', type: 'text', nullable: false },
      { name: 'scope', type: 'text', nullable: true },
    ],
  },
  {
    name: 'applications',
    label: 'Aplikasi (applications)',
    primaryKey: ['id'],
    defaultSort: { column: 'id', dir: 'ASC' },
    searchColumns: ['id', 'name', 'status'],
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'name', type: 'string', nullable: false, maxLength: 100 },
      { name: 'status', type: 'string', nullable: false, maxLength: 16 },
      { name: 'path', type: 'string', nullable: true, maxLength: 100 },
    ],
  },
  {
    name: 'sessions',
    label: 'Sesi Login (sessions)',
    primaryKey: ['id'],
    defaultSort: { column: 'created_at', dir: 'DESC' },
    searchColumns: ['id', 'user_id', 'ip_address'],
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'token', type: 'string', nullable: false, masked: true, readOnly: true },
      { name: 'user_id', type: 'string', nullable: false, readOnly: true },
      { name: 'expires_at', type: 'datetime', nullable: false },
      { name: 'created_at', type: 'datetime', nullable: false },
      { name: 'updated_at', type: 'datetime', nullable: false },
      { name: 'ip_address', type: 'string', nullable: true, maxLength: 64 },
      { name: 'user_agent', type: 'text', nullable: true },
    ],
  },
  {
    name: 'accounts',
    label: 'Kredensial Akun (accounts)',
    primaryKey: ['id'],
    defaultSort: { column: 'created_at', dir: 'DESC' },
    searchColumns: ['id', 'user_id', 'account_id', 'provider_id'],
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'account_id', type: 'string', nullable: false, maxLength: 255 },
      { name: 'provider_id', type: 'string', nullable: false, maxLength: 255 },
      { name: 'user_id', type: 'string', nullable: false, readOnly: true },
      { name: 'access_token', type: 'text', nullable: true, masked: true, readOnly: true },
      { name: 'refresh_token', type: 'text', nullable: true, masked: true, readOnly: true },
      { name: 'id_token', type: 'text', nullable: true, masked: true, readOnly: true },
      { name: 'password', type: 'text', nullable: true, masked: true, readOnly: true },
      { name: 'created_at', type: 'datetime', nullable: false },
      { name: 'updated_at', type: 'datetime', nullable: false },
    ],
  },
  {
    name: 'login_attempts',
    label: 'Rate Limiter Login (login_attempts)',
    primaryKey: ['attempt_key'],
    defaultSort: { column: 'reset_at', dir: 'DESC' },
    searchColumns: ['attempt_key'],
    columns: [
      { name: 'attempt_key', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'attempts', type: 'number', nullable: false },
      { name: 'reset_at', type: 'datetime', nullable: false },
    ],
  },
  {
    name: 'verifications',
    label: 'Verifikasi (verifications)',
    primaryKey: ['id'],
    defaultSort: { column: 'created_at', dir: 'DESC' },
    searchColumns: ['id', 'identifier'],
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'identifier', type: 'string', nullable: false, maxLength: 255 },
      { name: 'value', type: 'text', nullable: false, masked: true, readOnly: true },
      { name: 'expires_at', type: 'datetime', nullable: false },
      { name: 'created_at', type: 'datetime', nullable: false },
      { name: 'updated_at', type: 'datetime', nullable: false },
    ],
  },
  {
    name: 'auth_audit',
    label: 'Audit Auth (auth_audit)',
    primaryKey: ['id'],
    defaultSort: { column: 'created_at', dir: 'DESC' },
    searchColumns: ['id', 'actor_name', 'action', 'target_id', 'details'],
    isAudit: true,
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'actor_id', type: 'string', nullable: false, maxLength: 36 },
      { name: 'actor_name', type: 'string', nullable: false, maxLength: 100 },
      { name: 'action', type: 'string', nullable: false, maxLength: 64 },
      { name: 'target_id', type: 'string', nullable: false, maxLength: 100 },
      { name: 'details', type: 'text', nullable: false },
      { name: 'created_at', type: 'datetime', nullable: false },
    ],
  },
  {
    name: 'data_migrations',
    label: 'Migrasi Data (data_migrations)',
    primaryKey: ['id'],
    defaultSort: { column: 'completed_at', dir: 'DESC' },
    searchColumns: ['id'],
    readOnly: true,
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'completed_at', type: 'datetime', nullable: false, readOnly: true },
    ],
  },
];

export const authYoloUtilities: readonly YoloUtilityMeta[] = [
  {
    id: 'clear-login-attempts',
    label: 'Reset semua lock login (login_attempts)',
    description:
      'Menghapus seluruh catatan percobaan gagal login agar akun terkunci bisa langsung mencoba lagi.',
    destructive: true,
  },
  {
    id: 'prune-expired-sessions',
    label: 'Bersihkan sesi kedaluwarsa',
    description: 'Menghapus seluruh baris pada tabel sessions yang sudah melewati expires_at.',
    destructive: true,
  },
  {
    id: 'prune-verifications',
    label: 'Bersihkan token verifikasi kedaluwarsa',
    description: 'Menghapus baris pada tabel verifications yang sudah melewati expires_at.',
    destructive: true,
  },
];

export async function authYoloListTables(actor: Identity) {
  requireYoloActor(actor);
  return listWorkbenchTables(authWorkbenchTables, authExecutor());
}

export async function authYoloBrowseTable(
  actor: Identity,
  table: string,
  options: { q?: string; page?: number; pageSize?: number },
) {
  requireYoloActor(actor);
  return browseWorkbenchTable(authWorkbenchTables, authExecutor(), table, options);
}

export async function authYoloUpdateTableRow(
  actor: Identity,
  table: string,
  input: { key: unknown; patch: unknown },
) {
  requireYoloActor(actor);
  if (
    table === 'users' &&
    input.key &&
    typeof input.key === 'object' &&
    input.patch &&
    typeof input.patch === 'object'
  ) {
    const id = (input.key as Record<string, unknown>).id;
    const patch = input.patch as Record<string, unknown>;
    if (typeof id === 'string') {
      const db = getAuthDb();
      const [target] = await db.select().from(user).where(eq(user.id, id));
      if (target) {
        const nextActive = 'active' in patch ? Boolean(patch.active) : target.active;
        const nextAdmin = 'portal_admin' in patch ? Boolean(patch.portal_admin) : target.portalAdmin;
        if (target.portalAdmin && target.active && (!nextActive || !nextAdmin)) {
          const activeAdmins = await db
            .select({ id: user.id })
            .from(user)
            .where(and(eq(user.portalAdmin, true), eq(user.active, true)));
          if (activeAdmins.length <= 1) {
            throw new AppError(409, 'Admin portal aktif terakhir tidak dapat dinonaktifkan.');
          }
        }
      }
    }
  }
  const result = await updateWorkbenchRow(authWorkbenchTables, authExecutor(), table, input);
  if (table !== 'auth_audit') {
    await getAuthDb()
      .insert(audit)
      .values(
        yoloAuditRow(actor, 'yolo.table.updated', table, { table, key: input.key, patch: input.patch }),
      );
  }
  return result;
}

export async function authYoloDeleteTableRows(actor: Identity, table: string, input: { keys: unknown }) {
  requireYoloActor(actor);
  if (table === 'users' && Array.isArray(input.keys)) {
    const ids = input.keys
      .map((k) => (k && typeof k === 'object' ? (k as Record<string, unknown>).id : null))
      .filter((v): v is string => typeof v === 'string');
    if (ids.includes(actor.id)) {
      throw new AppError(409, 'Akun yang sedang login tidak dapat dihapus.');
    }
    if (ids.length) {
      const activeAdmins = await getAuthDb()
        .select({ id: user.id })
        .from(user)
        .where(and(eq(user.portalAdmin, true), eq(user.active, true)));
      if (activeAdmins.filter((a) => !ids.includes(a.id)).length === 0) {
        throw new AppError(409, 'Admin portal aktif terakhir tidak dapat dihapus.');
      }
    }
  }
  const result = await deleteWorkbenchRows(authWorkbenchTables, authExecutor(), table, input);
  if (table !== 'auth_audit') {
    await getAuthDb()
      .insert(audit)
      .values(
        yoloAuditRow(actor, 'yolo.table.deleted', table, {
          table,
          deletedCount: result.deletedCount,
          keys: result.keys,
        }),
      );
  }
  return result;
}

export async function authYoloRunUtility(actor: Identity, utilityId: string): Promise<YoloUtilityResult> {
  requireYoloActor(actor);
  const db = getAuthDb();
  const now = new Date();
  if (utilityId === 'clear-login-attempts') {
    const [cnt] = await db.select({ cnt: sql<number>`COUNT(*)` }).from(loginAttempts);
    await db.delete(loginAttempts);
    await db
      .insert(audit)
      .values(yoloAuditRow(actor, 'yolo.login_attempts.cleared', 'all', { count: Number(cnt?.cnt ?? 0) }));
    return { ok: true, summary: `Membersihkan ${Number(cnt?.cnt ?? 0)} catatan lock login.` };
  }
  if (utilityId === 'prune-expired-sessions') {
    const [cnt] = await db
      .select({ cnt: sql<number>`COUNT(*)` })
      .from(session)
      .where(lt(session.expiresAt, now));
    await db.delete(session).where(lt(session.expiresAt, now));
    await db
      .insert(audit)
      .values(yoloAuditRow(actor, 'yolo.sessions.pruned', 'expired', { count: Number(cnt?.cnt ?? 0) }));
    return { ok: true, summary: `Menghapus ${Number(cnt?.cnt ?? 0)} sesi kedaluwarsa.` };
  }
  if (utilityId === 'prune-verifications') {
    const [cnt] = await db
      .select({ cnt: sql<number>`COUNT(*)` })
      .from(verification)
      .where(lt(verification.expiresAt, now));
    await db.delete(verification).where(lt(verification.expiresAt, now));
    return { ok: true, summary: `Menghapus ${Number(cnt?.cnt ?? 0)} token verifikasi kedaluwarsa.` };
  }
  throw new AppError(404, 'Utilitas tidak dikenal.');
}
