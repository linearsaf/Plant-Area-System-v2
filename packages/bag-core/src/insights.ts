import { sql } from 'drizzle-orm';
import {
  AppError,
  equipment,
  bagAgeScaleDays,
  hasPermission,
  wibWeekStarts,
  type EquipmentCode,
  type Identity,
  type PortalSummary,
  type PortalTrend,
} from '@plant/contracts';
import { getBagDb, dateString } from './database';
import { decodeCursor, encodeCursor, type Cursor } from './cursor';
import {
  fetchBagDashboardViaWorker,
  fetchBagPortalSummaryViaWorker,
  type BagDashboardResult,
  type BagWorkerEnv,
} from './worker';

const allowed = (codes: EquipmentCode[]) => equipment.filter((e) => codes.includes(e.code));
const scope = (codes: string[]) =>
  sql.join(
    codes.map((code) => sql`${code}`),
    sql`, `,
  );

export async function activity(codes: EquipmentCode[], query = '', limit = 12, cursor: Cursor | null = null) {
  if (query.length > 200) throw new AppError(400, 'Pencarian maksimal 200 karakter.');
  const catalog = allowed(codes);
  if (!catalog.length) return [];
  const q = `%${query.trim().replace(/[\\%_]/g, '\\$&')}%`;
  const filter = query.trim()
    ? sql`AND (wo LIKE ${q} OR reason LIKE ${q} OR brand LIKE ${q} OR lower(equipment_code) LIKE lower(${q}) OR id=${query.trim()})`
    : sql``;
  const boundary = cursor ? sql`AND (b.created_at, b.id) < (${new Date(cursor.at)}, ${cursor.id})` : sql``;
  const { rows } = await getBagDb().execute<{
    id: string;
    equipmentCode: EquipmentCode;
    wo: string;
    reason: string;
    brand: string | null;
    positionCount: number;
    actorName: string;
    installedAt: Date | string;
    createdAt: Date | string;
  }>(sql`SELECT id,equipment_code AS "equipmentCode",wo,reason,brand,position_count AS "positionCount",
      actor_name AS "actorName",installed_at AS "installedAt",created_at AS "createdAt"
    FROM replacement_batches b WHERE equipment_code IN (${scope(catalog.map((e) => e.code))})
      AND NOT EXISTS (SELECT 1 FROM batch_cancellations c WHERE c.batch_id=b.id)
    ${filter} ${boundary} ORDER BY created_at DESC,id DESC LIMIT ${Math.min(50, Math.max(1, limit))}`);
  return rows.map((row) => ({
    ...row,
    installedAt: dateString(row.installedAt),
    createdAt: dateString(row.createdAt),
  }));
}

export async function activityPage(codes: EquipmentCode[], cursor: string | null) {
  const limit = 12;
  const rows = await activity(codes, '', limit + 1, decodeCursor(cursor));
  const last = rows[limit - 1];
  return {
    items: rows.slice(0, limit),
    nextCursor: rows.length > limit ? encodeCursor(last.createdAt, last.id) : null,
  };
}

export async function dashboard(
  codes: EquipmentCode[],
  year: number,
  now = Date.now(),
  env: BagWorkerEnv = process.env,
): Promise<BagDashboardResult> {
  const currentYear = new Date(now + 7 * 3600000).getUTCFullYear();
  if (!Number.isInteger(year) || year < 2000 || year > currentYear)
    throw new AppError(400, `Tahun harus antara 2000 dan ${currentYear}.`);
  return fetchBagDashboardViaWorker({ codes, year, nowMs: now }, env);
}

export async function portalSummary(
  actor: Identity,
  now = Date.now(),
  env: BagWorkerEnv = process.env,
  briefing = false,
): Promise<PortalSummary> {
  if (!hasPermission(actor, 'read')) throw new AppError(403, 'Akses Bag Filter belum diberikan.');
  const grant = actor.grants.find(
    (g): g is Extract<typeof g, { appId: 'bag-filter' }> => g.appId === 'bag-filter',
  )!;
  return fetchBagPortalSummaryViaWorker(
    {
      codes: grant.equipment,
      readOnly: grant.role === 'viewer',
      nowMs: now,
      ...(briefing ? { briefing } : {}),
    },
    env,
  );
}

export async function bagPortalTrend(
  actor: Identity,
  unit: string | null,
  range: string | null,
  now = Date.now(),
): Promise<PortalTrend> {
  if (!hasPermission(actor, 'read')) throw new AppError(403, 'Akses Bag Filter belum diberikan.');
  const codes = actor.grants.find((g) => g.appId === 'bag-filter')!.equipment;
  if (unit && !codes.includes(unit as EquipmentCode))
    throw new AppError(403, 'Akses equipment belum diberikan.');
  const count = range === '4' ? 4 : range === '26' ? 26 : 12;
  const weeks = wibWeekStarts(now, count);
  const selected = unit ? [unit] : codes;
  const rows = selected.length
    ? (
        await getBagDb().execute<{ week: string; count: string }>(sql`
    SELECT to_char(date_trunc('week', installed_at AT TIME ZONE 'Asia/Jakarta'), 'YYYY-MM-DD') AS week,
      SUM(position_count) AS count FROM replacement_batches b
    WHERE equipment_code IN (${scope(selected)}) AND installed_at >= ${new Date(weeks[0].startMs)}
      AND installed_at <= ${new Date(now)} AND NOT EXISTS (SELECT 1 FROM batch_cancellations c WHERE c.batch_id=b.id)
    GROUP BY 1`)
      ).rows
    : [];
  return {
    dates: weeks.map((w) => w.start),
    unit: 'bag',
    series: [
      {
        key: 'replacements',
        label: 'Bag diganti',
        values: weeks.map((w) => Number(rows.find((r) => r.week === w.start)?.count ?? 0)),
      },
    ],
  };
}

/** Umur bag pada akhir bulan WIB berdasarkan pemasangan terakhir yang masih berlaku di setiap posisi. */
export async function bagPortalAgeTrend(
  actor: Identity,
  unit: string | null,
  range: string | null,
  now = Date.now(),
): Promise<PortalTrend> {
  if (!hasPermission(actor, 'read')) throw new AppError(403, 'Akses Bag Filter belum diberikan.');
  const codes = actor.grants.find((g) => g.appId === 'bag-filter')!.equipment;
  if (unit && !codes.includes(unit as EquipmentCode))
    throw new AppError(403, 'Akses equipment belum diberikan.');
  const selected = unit ? [unit] : codes;
  const count = range === '3' ? 3 : range === '6' ? 6 : 12;
  const wib = 7 * 3_600_000;
  const today = new Date(now + wib);
  const points = Array.from({ length: count }, (_, i) => {
    const month = today.getUTCMonth() - count + 1 + i;
    const end = Date.UTC(today.getUTCFullYear(), month + 1, 1) - wib - 1;
    const at = new Date(Math.min(end, now));
    return { date: new Date(at.getTime() + wib).toISOString().slice(0, 10), at };
  });
  const rows = selected.length
    ? (
        await getBagDb().execute<{
          date: string;
          mean: string | null;
          recorded: string;
          critical: string;
        }>(sql`
    WITH snapshots(date, at) AS (VALUES ${sql.join(
      points.map((point) => sql`(${point.date}::text, ${point.at}::timestamptz)`),
      sql`, `,
    )}),
    history AS (
      SELECT i.installed_at, LEAD(i.installed_at) OVER (
        PARTITION BY i.equipment_code, i.side, i.compartment, i.col, i.row_no ORDER BY i.installed_at, i.id
      ) AS next_at FROM installations i
      WHERE i.equipment_code IN (${scope(selected)}) AND i.installed_at <= ${new Date(now)}
        AND NOT EXISTS (SELECT 1 FROM batch_cancellations c WHERE c.batch_id = i.batch_id)
    )
    SELECT s.date, AVG(EXTRACT(EPOCH FROM (s.at - h.installed_at)) / 86400) AS mean,
      COUNT(h.installed_at) AS recorded,
      COUNT(h.installed_at) FILTER (WHERE s.at - h.installed_at >= ${bagAgeScaleDays} * INTERVAL '1 day') AS critical
    FROM snapshots s LEFT JOIN history h ON h.installed_at <= s.at AND (h.next_at IS NULL OR h.next_at > s.at)
    GROUP BY s.date ORDER BY s.date`)
      ).rows
    : [];
  const last = rows.at(-1);
  return {
    dates: points.map((p) => p.date),
    unit: 'hari',
    series: [
      {
        key: 'age',
        label: 'Rata-rata umur bag',
        values: points.map((p) => {
          const row = rows.find((r) => r.date === p.date);
          return row?.mean == null ? null : Math.round(Number(row.mean));
        }),
      },
    ],
    bagAge: { recorded: Number(last?.recorded ?? 0), critical: Number(last?.critical ?? 0) },
  };
}
