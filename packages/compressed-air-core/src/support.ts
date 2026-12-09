// Helper bersama service Compressed Air Supply: audit, parsing input, idempotensi, cursor dan scope.
// Pola sama dengan packages/drawings-core/src/support.ts.
import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq, gt, inArray, isNull, lte, or } from 'drizzle-orm';
import type { z } from 'zod';
import {
  AppError,
  IDEMPOTENCY_KEY,
  canCas,
  canCasArea,
  canonicalDocumentPayload,
  mysqlCode,
  type CasAction,
  type Identity,
} from '@plant/contracts';
import { getCompressedAirDb } from './database';
import { areas, audit, idempotency, watchlist } from './schema';

export const db = () => getCompressedAirDb();
export type Db = ReturnType<typeof getCompressedAirDb>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Serialize changes to the same roster and imported records before opening a read snapshot. */
export async function lockCasAreas(tx: Tx, areaIds: readonly string[]) {
  await tx
    .select({ id: areas.id })
    .from(areas)
    .where(inArray(areas.id, areaIds))
    .orderBy(asc(areas.id))
    .for('update');
}

export const watchOpenAt = (at: Date) =>
  and(lte(watchlist.startedAt, at), or(isNull(watchlist.closedAt), gt(watchlist.closedAt, at)));

export { mysqlCode };
export function mysqlMessage(e: unknown): string {
  if (!e || typeof e !== 'object') return '';
  return (
    String((e as { sqlMessage?: string }).sqlMessage ?? '') + mysqlMessage((e as { cause?: unknown }).cause)
  );
}
export const isDuplicate = (e: unknown, index: string) =>
  mysqlCode(e) === 'ER_DUP_ENTRY' && mysqlMessage(e).includes(index);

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

const NO_ACCESS = 'Akses Compressed Air Supply belum diberikan.';
/** Memastikan role mengizinkan aksi; 403 bila tidak. */
export function requireCas(actor: Identity, action: CasAction = 'read') {
  if (!canCas(actor, 'read')) throw new AppError(403, NO_ACCESS);
  if (!canCas(actor, action)) throw new AppError(403, 'Role Anda tidak mengizinkan tindakan ini.');
}
/** Area di luar scope dijawab seperti data yang tidak ada (tanpa membocorkan keberadaannya). */
export function requireArea(actor: Identity, areaId: string, label = 'Area') {
  if (!canCasArea(actor, areaId)) throw new AppError(404, `${label} tidak ditemukan.`);
}
export const isUuid = (value: string) => /^[0-9a-f-]{36}$/.test(value);

export type AuditTarget =
  | 'session'
  | 'breakdown'
  | 'equipment'
  | 'threshold'
  | 'watchlist'
  | 'relationship'
  | 'meter_event'
  | 'export'
  | 'import'
  | 'request';
export function auditEntry(
  actor: Pick<Identity, 'id' | 'name'>,
  action: string,
  targetType: AuditTarget,
  targetId: string,
  areaId: string | null,
  details: Record<string, unknown> = {},
  at = new Date(),
) {
  return {
    id: randomUUID(),
    actorId: actor.id,
    actorName: actor.name,
    action,
    targetType,
    targetId,
    areaId,
    details: JSON.stringify(details),
    createdAt: at,
  };
}
export async function writeAudit(tx: Tx | Db, ...args: Parameters<typeof auditEntry>) {
  await tx.insert(audit).values(auditEntry(...args));
}

/** CAS-AU-001: mutasi yang ditolak (403/404). Kegagalan menulis audit tidak mengubah respons asli. */
export async function writeDeniedAudit(
  actor: Pick<Identity, 'id' | 'name'>,
  method: string,
  path: string,
  status: number,
  code: string,
) {
  const id = path.split('/').find(isUuid) ?? actor.id;
  await writeAudit(db(), actor, 'mutation.denied', 'request', id, null, { method, path, status, code }).catch(
    () => undefined,
  );
}

export const versionConflict = () =>
  new AppError(409, 'Data sudah diubah pengguna lain. Muat ulang lalu coba lagi.', 'VERSION_CONFLICT');

export type MutationResult<T> = { status: number; body: T; targetId: string };
/**
 * Menjalankan POST dengan `Idempotency-Key` per actor dalam satu transaksi.
 * Izin harus diperiksa pemanggil sebelum fungsi ini. Payload sama → respons semula; berbeda → 409.
 */
export async function idempotent<T>(
  actor: Identity,
  key: string | null,
  action: string,
  payload: unknown,
  run: (tx: Tx) => Promise<MutationResult<T>>,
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
  try {
    return await db().transaction(async (tx) => {
      const outcome = await run(tx);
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
      return { status: outcome.status, body: outcome.body, replayed: false };
    });
  } catch (e) {
    // Permintaan yang sama berjalan bersamaan: yang kalah membaca hasil pemenang.
    if (
      (e instanceof AppError && (e.code === 'VERSION_CONFLICT' || e.code === 'SESSION_SUBMITTED')) ||
      isDuplicate(e, 'cas_idempotency_actor_key_uq')
    ) {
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
export function decodeCursor(value: string | null) {
  if (!value) return null;
  const [at, id] = Buffer.from(value, 'base64url').toString('utf8').split('|');
  const time = new Date(at);
  if (!id || !isUuid(id) || !Number.isFinite(time.getTime()))
    throw AppError.technical(400, 'Cursor tidak valid.');
  return { at: time, id };
}
export const iso = (value: Date | null | undefined) => (value ? value.toISOString() : null);
export const likeEscape = (value: string) => value.replace(/[\\%_]/g, (c) => '\\' + c);
/** Tanggal `YYYY-MM-DD` dari parameter; 400 bila salah format. */
export function dateParam(value: string | null | undefined, label = 'Tanggal') {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new AppError(400, `${label} harus YYYY-MM-DD.`);
  const time = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(time.getTime()) || time.toISOString().slice(0, 10) !== value)
    throw new AppError(400, `${label} tidak valid.`);
  return value;
}
/** Waktu ISO dari input (bawaan sekarang); waktu yang belum berjalan ditolak. */
export function pastTime(value: string | null | undefined, label: string, now = new Date()) {
  if (!value) return now;
  const time = new Date(value);
  if (!Number.isFinite(time.getTime())) throw new AppError(400, `${label} tidak valid.`);
  if (time.getTime() > now.getTime() + 60_000) throw new AppError(400, `${label} belum berjalan.`);
  return time;
}
