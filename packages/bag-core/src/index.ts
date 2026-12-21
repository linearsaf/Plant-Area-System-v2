import { createHash, randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  AppError,
  replacementSchema,
  validateInstallationDate,
  equipment,
  getEquipment,
  positionKey,
  equipmentPositions,
  databaseErrorCode,
  type Identity,
  type Position,
} from '@plant/contracts';
import { getBagDb, dateString } from './database';
import { decodeCursor as cursor, encodeCursor } from './cursor';
import {
  equipmentTable,
  coordinates,
  batches,
  installations,
  bagAudit,
  batchCancellations,
} from './postgres-schema';
import { cancellationMetadata, type CancellationColumns } from './cancellation';
import {
  bagRustAnalyticsEnabled,
  fetchBagSnapshotViaWorker,
  plantWorkerBaseUrl,
  type BagWorkerEnv,
} from './worker';
export { cancelReplacement } from './cancellation';
export { getBagDb, getBagPool, closeBagDb } from './database';
export * as bagSchema from './postgres-schema';
export {
  dashboard,
  activity,
  activityPage,
  portalSummary,
  bagPortalTrend,
  bagPortalAgeTrend,
} from './insights';
export { encodeCursor } from './cursor';
export {
  bagRustAnalyticsEnabled,
  plantWorkerBaseUrl,
  fetchBagSnapshotViaWorker,
  fetchBagDashboardViaWorker,
  fetchBagPortalSummaryViaWorker,
  type BagWorkerEnv,
} from './worker';
export * from './yolo';

export function canonicalReplacement(input: unknown) {
  const parsed = replacementSchema.safeParse(input);
  if (!parsed.success) throw new AppError(400, parsed.error.issues[0]?.message || 'Penggantian tidak valid.');
  if (!validateInstallationDate(parsed.data.installedAt))
    throw new AppError(400, 'Tanggal pemasangan harus sejak 2000 dan tidak melebihi waktu sekarang.');
  return {
    ...parsed.data,
    installedAt: new Date(parsed.data.installedAt).toISOString(),
    positions: [...parsed.data.positions].sort((a, b) => positionKey(a).localeCompare(positionKey(b))),
  };
}
export async function createReplacement(
  actor: Pick<Identity, 'id' | 'name'>,
  input: unknown,
  key: string | null,
) {
  if (!key || !/^[A-Za-z0-9._:-]{8,128}$/.test(key))
    throw AppError.technical(400, 'Idempotency-Key diperlukan (8–128 karakter).');
  const value = canonicalReplacement(input),
    db = getBagDb();
  const hash = createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const match = and(eq(batches.actorId, actor.id), eq(batches.idempotencyKey, key));
  const replay = (record: typeof batches.$inferSelect, cancelled: boolean) => {
    if (record.requestHash !== hash)
      throw new AppError(409, 'Idempotency-Key sudah digunakan untuk data berbeda.');
    if (cancelled)
      throw new AppError(
        409,
        'Catatan penggantian ini sudah dibatalkan. Buat catatan baru bila diperlukan.',
        'BATCH_CANCELLED',
      );
    return { batchId: record.id, count: record.positionCount, replayed: true };
  };
  try {
    return await db.transaction(
      async (tx) => {
        const [existing] = await tx.select().from(batches).where(match);
        if (existing) {
          const [cancelled] = await tx
            .select({ batchId: batchCancellations.batchId })
            .from(batchCancellations)
            .where(eq(batchCancellations.batchId, existing.id));
          return replay(existing, !!cancelled);
        }
        if (!value.brand) throw new AppError(400, 'Brand/Pabrikan wajib dipilih.');
        const id = randomUUID(),
          now = new Date(),
          installedAt = new Date(value.installedAt);
        await tx.insert(batches).values({
          id,
          equipmentCode: value.equipmentCode,
          actorId: actor.id,
          actorName: actor.name,
          installedAt,
          reason: value.reason,
          wo: value.wo,
          brand: value.brand,
          createdAt: now,
          idempotencyKey: key,
          requestHash: hash,
          positionCount: value.positions.length,
        });
        await tx.insert(installations).values(
          value.positions.map((p) => ({
            ...p,
            batchId: id,
            equipmentCode: value.equipmentCode,
            installedAt,
          })),
        );
        await tx.insert(bagAudit).values({
          id: randomUUID(),
          batchId: id,
          equipmentCode: value.equipmentCode,
          actorId: actor.id,
          actorName: actor.name,
          action: 'bag.batch_created',
          details: JSON.stringify({ count: value.positions.length, wo: value.wo, brand: value.brand }),
          createdAt: now,
        });
        return { batchId: id, count: value.positions.length, replayed: false };
      },
      { isolationLevel: 'read committed' },
    );
  } catch (e) {
    if (databaseErrorCode(e) === '23505') {
      const [existing] = await db.select().from(batches).where(match);
      if (existing) {
        const [cancelled] = await db
          .select({ batchId: batchCancellations.batchId })
          .from(batchCancellations)
          .where(eq(batchCancellations.batchId, existing.id));
        return replay(existing, !!cancelled);
      }
    }
    throw e;
  }
}
export async function seedEquipment(database: Pick<ReturnType<typeof getBagDb>, 'transaction'> = getBagDb()) {
  await database.transaction(async (tx) => {
    for (const eq of equipment) {
      await tx
        .insert(equipmentTable)
        .values({ code: eq.code, perSide: eq.perSide })
        .onConflictDoNothing({ target: equipmentTable.code });
      const rows = equipmentPositions(eq).map((p) => ({ equipmentCode: eq.code, ...p }));
      for (let start = 0; start < rows.length; start += 500)
        await tx
          .insert(coordinates)
          .values(rows.slice(start, start + 500))
          .onConflictDoNothing({
            target: [
              coordinates.equipmentCode,
              coordinates.side,
              coordinates.compartment,
              coordinates.column,
              coordinates.row,
            ],
          });
    }
  });
}
export type SnapshotPosition = Position & {
  id: string;
  batchId: string;
  installedAt: string;
  brand: string | null;
};
export async function snapshot(code: string, now = Date.now(), env: BagWorkerEnv = process.env) {
  const config = getEquipment(code);
  if (!config) throw new AppError(404, 'Equipment tidak ditemukan.');
  if (bagRustAnalyticsEnabled(env) && plantWorkerBaseUrl(env) && env.SERVICE_TOKEN) {
    try {
      return await fetchBagSnapshotViaWorker({ code, nowMs: now }, env);
    } catch (err) {
      if (!(err instanceof AppError) || err.status !== 503) throw err;
      console.warn(
        JSON.stringify({
          event: 'bag.snapshot.worker_fallback',
          code: err.code,
          reason: err.message,
        }),
      );
    }
  }
  const year = new Date(now + 7 * 3600000).getUTCFullYear();
  const previousStart = new Date(`${year - 1}-01-01T00:00:00+07:00`);
  const currentStart = new Date(`${year}-01-01T00:00:00+07:00`);
  const nextStart = new Date(`${year + 1}-01-01T00:00:00+07:00`);
  const { rows: result } = await getBagDb().execute<
    Position & {
      id: string;
      batchId: string;
      installedAt: Date | string;
      brand: string | null;
    }
  >(sql`
    SELECT r.id::text AS id, r.batch_id AS "batchId", r.side, r.compartment, r.col AS "column", r.row_no AS "row", r.installed_at AS "installedAt", b.brand
    FROM (SELECT i.*, ROW_NUMBER() OVER (PARTITION BY side,compartment,col,row_no ORDER BY installed_at DESC,id DESC) AS rn
      FROM installations i WHERE equipment_code=${code}
      AND NOT EXISTS (SELECT 1 FROM batch_cancellations c WHERE c.batch_id=i.batch_id)) r INNER JOIN replacement_batches b ON b.id=r.batch_id WHERE r.rn=1
    ORDER BY r.side,r.compartment,r.col,r.row_no`);
  const positions = result.map((p) => ({ ...p, installedAt: dateString(p.installedAt) }));
  // Count every recorded bag replacement, not just each position's current installation.
  // Keep the year boundaries and future tolerance identical to the dashboard (WIB).
  const {
    rows: [counts],
  } = await getBagDb().execute<{ total: number | string; previousTotal: number | string }>(sql`
    SELECT
      COALESCE(SUM(CASE WHEN installed_at>=${currentStart} THEN position_count ELSE 0 END),0) AS total,
      COALESCE(SUM(CASE WHEN installed_at<${currentStart} THEN position_count ELSE 0 END),0) AS "previousTotal"
    FROM replacement_batches b
    WHERE equipment_code=${code} AND installed_at>=${previousStart} AND installed_at<${nextStart}
      AND installed_at<=${new Date(now + 60000)}
      AND NOT EXISTS (SELECT 1 FROM batch_cancellations c WHERE c.batch_id=b.id)`);
  const {
    rows: [lastUpdate],
  } = await getBagDb().execute<{
    updatedAt: Date | string | null;
  }>(sql`SELECT MAX(changed_at) AS "updatedAt" FROM (
    SELECT created_at AS changed_at FROM replacement_batches WHERE equipment_code=${code}
    UNION ALL SELECT c.cancelled_at FROM batch_cancellations c JOIN replacement_batches b ON b.id=c.batch_id WHERE b.equipment_code=${code}
  ) changes`);
  return {
    equipment: config,
    positions,
    recorded: positions.length,
    total: config.compartments * config.bagsPerCompartment,
    serverTime: new Date(now).toISOString(),
    updatedAt: lastUpdate?.updatedAt ? dateString(lastUpdate.updatedAt) : null,
    yearlyReplacements: {
      year,
      total: Number(counts?.total || 0),
      previousYear: year - 1,
      previousTotal: Number(counts?.previousTotal || 0),
    },
  };
}
const likeText = (value: string) => `%${value.replace(/[\\%_]/g, '\\$&')}%`;
export async function batchHistory(code: string, query = '', after: string | null = null) {
  const eq = getEquipment(code);
  if (!eq) throw new AppError(404, 'Equipment tidak ditemukan.');
  if (query.length > 200) throw new AppError(400, 'Pencarian maksimal 200 karakter.');
  const c = cursor(after),
    q = likeText(query.trim());
  const compartmentLabel = sql`CASE ${sql.join(
    eq.sides.map(
      (s) =>
        sql`WHEN p.side=${s.name} THEN (ARRAY[${sql.join(
          s.labels.map((label) => sql`${label}`),
          sql`,`,
        )}]::text[])[p.compartment]`,
    ),
    sql` `,
  )} ELSE '' END`;
  const columnLabels = sql.join(
    eq.columns.split('').map((letter) => sql`${letter}`),
    sql`,`,
  );
  const filter = query.trim()
    ? sql`AND (b.id=${query.trim()} OR b.wo LIKE ${q} OR b.reason LIKE ${q}
    OR to_char(b.installed_at AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI') LIKE ${q}
    OR EXISTS (SELECT 1 FROM installations p WHERE p.batch_id=b.id
      AND lower(${compartmentLabel} || ' ' || (ARRAY[${columnLabels}]::text[])[p.col] || p.row_no::text) COLLATE "C" LIKE lower(${q})))`
    : sql``;
  const boundary = c
    ? sql`AND (b.created_at < ${new Date(c.at)} OR (b.created_at=${new Date(c.at)} AND b.id < ${c.id}))`
    : sql``;
  type Row = {
    id: string;
    equipmentCode: string;
    installedAt: Date | string;
    createdAt: Date | string;
    reason: string;
    wo: string;
    brand: string | null;
    actorName: string;
    positionCount: number;
  };
  const { rows } = await getBagDb().execute<Row & CancellationColumns>(sql`
    SELECT b.id,b.equipment_code AS "equipmentCode",b.installed_at AS "installedAt",b.created_at AS "createdAt",
      b.reason,b.wo,b.brand,b.actor_name AS "actorName",b.position_count AS "positionCount",
      c.cancelled_at AS "cancelledAt",c.actor_id AS "cancelledById",c.actor_name AS "cancelledByName",c.reason AS "cancellationReason"
    FROM replacement_batches b LEFT JOIN batch_cancellations c ON c.batch_id=b.id WHERE b.equipment_code=${code}
    ${filter} ${boundary} ORDER BY b.created_at DESC,b.id DESC LIMIT 51`);
  const page = rows.slice(0, 50);
  const positions = page.length
    ? await getBagDb()
        .select({
          batchId: installations.batchId,
          side: installations.side,
          compartment: installations.compartment,
          column: installations.column,
          row: installations.row,
        })
        .from(installations)
        .where(
          inArray(
            installations.batchId,
            page.map((b) => b.id),
          ),
        )
    : [];
  return {
    items: page.map(({ cancelledAt, cancelledById, cancelledByName, cancellationReason, ...b }) => ({
      ...b,
      status: cancelledAt ? ('cancelled' as const) : ('active' as const),
      cancellation: cancellationMetadata({ cancelledAt, cancelledById, cancelledByName, cancellationReason }),
      installedAt: dateString(b.installedAt),
      createdAt: dateString(b.createdAt),
      positions: positions.filter((p) => p.batchId === b.id) as (Position & { batchId: string })[],
    })),
    nextCursor: rows.length > 50 ? encodeCursor(dateString(page[49].createdAt), page[49].id) : null,
  };
}
export async function positionHistory(code: string, p: Position, after: string | null = null) {
  const eq = getEquipment(code);
  if (!eq) throw new AppError(404, 'Equipment tidak ditemukan.');
  const c = cursor(after);
  if (c && (!/^\d+$/.test(c.id) || BigInt(c.id) > 9_223_372_036_854_775_807n))
    throw AppError.technical(400, 'Cursor koordinat tidak valid.');
  const boundary = c
    ? sql`WHERE (r.installed_at < ${new Date(c.at)} OR (r.installed_at=${new Date(c.at)} AND r.id < ${c.id}))`
    : sql``;
  type Row = {
    id: string;
    batchId: string;
    installedAt: Date | string;
    endedAt: Date | string | null;
    reason: string;
    wo: string;
    brand: string | null;
    actorName: string;
    createdAt: Date | string;
  };
  const { rows } = await getBagDb().execute<Row & CancellationColumns>(sql`WITH coordinate AS (
      SELECT i.* FROM installations i WHERE equipment_code=${code} AND side=${p.side} AND compartment=${p.compartment} AND col=${p.column} AND row_no=${p.row}
    ), valid AS (
      SELECT i.id,LEAD(i.installed_at) OVER (ORDER BY i.installed_at,i.id) AS ended_at FROM coordinate i
      WHERE NOT EXISTS (SELECT 1 FROM batch_cancellations c WHERE c.batch_id=i.batch_id)
    )
    SELECT r.id::text AS id,r.batch_id AS "batchId",r.installed_at AS "installedAt",v.ended_at AS "endedAt",
    b.reason,b.wo,b.brand,b.actor_name AS "actorName",b.created_at AS "createdAt",
    c.cancelled_at AS "cancelledAt",c.actor_id AS "cancelledById",c.actor_name AS "cancelledByName",c.reason AS "cancellationReason"
    FROM coordinate r JOIN replacement_batches b ON b.id=r.batch_id
    LEFT JOIN valid v ON v.id=r.id LEFT JOIN batch_cancellations c ON c.batch_id=b.id
    ${boundary} ORDER BY r.installed_at DESC,r.id DESC LIMIT 51`);
  const page = rows.slice(0, 50);
  return {
    items: page.map(({ cancelledAt, cancelledById, cancelledByName, cancellationReason, ...r }) => ({
      ...r,
      status: cancelledAt ? ('cancelled' as const) : ('active' as const),
      cancellation: cancellationMetadata({ cancelledAt, cancelledById, cancelledByName, cancellationReason }),
      installedAt: dateString(r.installedAt),
      endedAt: r.endedAt ? dateString(r.endedAt) : null,
      createdAt: dateString(r.createdAt),
    })),
    nextCursor: rows.length > 50 ? encodeCursor(dateString(page[49].installedAt), page[49].id) : null,
  };
}
export async function auditHistory(codes: string[], after: string | null = null) {
  if (!codes.length) return { items: [], nextCursor: null };
  const c = cursor(after),
    boundary = c
      ? sql`AND (created_at < ${new Date(c.at)} OR (created_at=${new Date(c.at)} AND id < ${c.id}))`
      : sql``;
  const list = sql.join(
    codes.map((code) => sql`${code}`),
    sql`, `,
  );
  const { rows } = await getBagDb().execute<{
    id: string;
    batchId: string | null;
    equipmentCode: string;
    actorId: string;
    actorName: string;
    action: string;
    createdAt: Date | string;
    details: string;
  }>(sql`SELECT id,batch_id AS "batchId",equipment_code AS "equipmentCode",actor_id AS "actorId",actor_name AS "actorName",action,details,created_at AS "createdAt"
    FROM bag_audit WHERE equipment_code IN (${list}) ${boundary} ORDER BY created_at DESC,id DESC LIMIT 51`);
  const page = rows.slice(0, 50);
  return {
    items: page.map((r) => ({ ...r, createdAt: dateString(r.createdAt), details: JSON.parse(r.details) })),
    nextCursor: rows.length > 50 ? encodeCursor(dateString(page[49].createdAt), page[49].id) : null,
  };
}
