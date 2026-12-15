// Helper bersama service Drawing Database: audit, parsing input, idempotensi, kunci baris, cursor.
import { createHash, randomUUID } from 'node:crypto';
import { and, eq, sql, type AnyColumn } from 'drizzle-orm';
import type { z } from 'zod';
import {
  AppError,
  IDEMPOTENCY_KEY,
  canonicalDocumentPayload,
  databaseErrorCode,
  type Identity,
} from '@plant/contracts';
import { getDrawingsDb } from './database';
import { audit, drawings, idempotency } from './postgres-schema';
import { scheduleDrawingsSearchFlush } from './search';

export const db = () => getDrawingsDb();
export type Db = ReturnType<typeof getDrawingsDb>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export function uniqueConstraint(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const { code, constraint, cause } = error as { code?: string; constraint?: string; cause?: unknown };
  return code === '23505' ? constraint : uniqueConstraint(cause);
}

export function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    const issue = result.error.issues[0];
    const field = issue?.path?.join('.');
    const unknownKey = issue?.code === 'unrecognized_keys';
    throw new AppError(
      400,
      unknownKey ? 'Data berisi isian yang tidak dikenal.' : issue?.message || `Isian ${field} tidak valid.`,
      'VALIDATION',
    );
  }
  return result.data;
}

export type AuditTarget = 'drawing' | 'revision' | 'file' | 'discipline' | 'request' | 'notification';
export function auditEntry(
  actor: Pick<Identity, 'id' | 'name'>,
  action: string,
  targetType: AuditTarget,
  targetId: string,
  details: Record<string, unknown> = {},
  drawingId: string | null = null,
  at = new Date(),
) {
  return {
    id: randomUUID(),
    actorId: actor.id,
    actorName: actor.name,
    action,
    targetType,
    targetId,
    drawingId,
    details: JSON.stringify(details),
    createdAt: at,
  };
}
export async function writeAudit(tx: Tx | Db, ...args: Parameters<typeof auditEntry>) {
  await tx.insert(audit).values(auditEntry(...args));
}

/** Mengunci baris drawing (akar agregat) dan memeriksa `expectedVersion`. */
export async function lockDrawing(
  tx: Tx,
  id: string,
  expectedVersion?: number,
  visible: (row: typeof drawings.$inferSelect) => boolean = () => true,
) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new AppError(404, 'Drawing tidak ditemukan.');
  const [row] = await tx.select().from(drawings).where(eq(drawings.id, id)).for('update');
  // Visibility before version: a hidden drawing must look the same as a missing one.
  if (!row || !visible(row)) throw new AppError(404, 'Drawing tidak ditemukan.');
  if (expectedVersion !== undefined && row.version !== expectedVersion)
    throw new AppError(
      409,
      'Data sudah diubah pengguna lain. Muat ulang lalu coba lagi.',
      'VERSION_CONFLICT',
    );
  return row;
}

export type MutationResult<T> = {
  status: number;
  body: T;
  targetId: string;
  afterCommit?: () => Promise<void>;
};
/**
 * Menjalankan POST yang membuat data atau memindahkan status dengan `Idempotency-Key` per actor.
 * Izin harus diperiksa pemanggil sebelum fungsi ini (replay tidak melewati pemeriksaan izin).
 * Payload sama → respons semula; payload berbeda → 409.
 */
export async function idempotent<T, P = undefined>(
  actor: Identity,
  key: string | null,
  action: string,
  payload: unknown,
  run: (tx: Tx, prepared: P) => Promise<MutationResult<T>>,
  hooks?: {
    /** Pekerjaan I/O sebelum transaksi (mis. membuat file issued); tidak pernah di dalam transaksi. */
    prepare: () => Promise<P>;
    /** Membersihkan hasil `prepare` bila transaksi gagal. */
    rollback: (prepared: P) => Promise<void>;
  },
): Promise<{ status: number; body: T; replayed: boolean }> {
  if (!key || !IDEMPOTENCY_KEY.test(key))
    throw AppError.technical(
      400,
      'Idempotency-Key wajib, 8–128 karakter [A-Za-z0-9._:-].',
      'IDEMPOTENCY_KEY',
    );
  const hash = createHash('sha256')
    .update(action + '\0' + canonicalDocumentPayload({ payload: payload as Record<string, unknown> }))
    .digest('hex');
  const replay = async () => {
    const [old] = await db()
      .select()
      .from(idempotency)
      .where(and(eq(idempotency.actorId, actor.id), eq(idempotency.key, key)));
    if (!old) return null;
    if (old.hash !== hash || old.action !== action)
      throw new AppError(
        409,
        'Idempotency-Key sudah dipakai untuk permintaan berbeda.',
        'IDEMPOTENCY_CONFLICT',
      );
    return { status: old.status, body: JSON.parse(old.response) as T, replayed: true };
  };
  const previous = await replay();
  if (previous) return previous;
  let afterCommit: (() => Promise<void>) | undefined;
  const prepared = (hooks ? await hooks.prepare() : undefined) as P;
  let committed = false;
  try {
    const result = await db().transaction(async (tx) => {
      const outcome = await run(tx, prepared);
      await tx.insert(idempotency).values({
        id: randomUUID(),
        actorId: actor.id,
        key,
        hash,
        action,
        targetId: outcome.targetId,
        status: outcome.status,
        response: JSON.stringify(outcome.body),
        createdAt: new Date(),
      });
      afterCommit = outcome.afterCommit;
      return { status: outcome.status, body: outcome.body, replayed: false };
    });
    committed = true;
    scheduleDrawingsSearchFlush();
    if (afterCommit) await afterCommit().catch(() => undefined);
    return result;
  } catch (e) {
    if (hooks && !committed) await hooks.rollback(prepared).catch(() => undefined);
    if ((e instanceof AppError && e.code === 'VERSION_CONFLICT') || databaseErrorCode(e) === '23505') {
      const value = await replay();
      if (value) return value;
    }
    throw e;
  }
}

/** Cursor stabil `waktu|id`, base64url. */
export function encodeCursor(at: Date | null, id: string) {
  return Buffer.from(`${at ? at.toISOString() : ''}|${id}`).toString('base64url');
}
/** Keyset `(time, id) < cursor` as a row comparison, so it becomes an index bound; `time` must be NOT NULL. */
export const before = (time: AnyColumn, id: AnyColumn, cursor: { at: Date; id: string }) =>
  sql`(${time}, ${id}) < (${cursor.at}, ${cursor.id})`;
export function decodeCursor(value: string | null) {
  if (!value) return null;
  const [at, id] = Buffer.from(value, 'base64url').toString('utf8').split('|');
  const time = new Date(at);
  if (!id || !/^[0-9a-f-]{36}$/.test(id) || !Number.isFinite(time.getTime()))
    throw AppError.technical(400, 'Cursor tidak valid.');
  return { at: time, id };
}
/** Tanggal WIB `YYYY-MM-DD` → awal hari dalam UTC. */
export function wibDayStart(value: string, label: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new AppError(400, `${label} harus YYYY-MM-DD.`);
  const time = new Date(`${value}T00:00:00+07:00`);
  if (!Number.isFinite(time.getTime())) throw new AppError(400, `${label} tidak valid.`);
  return time;
}
export const iso = (value: Date | null | undefined) => (value ? value.toISOString() : null);
export const likeEscape = (value: string) => value.replace(/[\\%_]/g, (c) => '\\' + c);
