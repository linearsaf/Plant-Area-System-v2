import { sql } from 'drizzle-orm';
import {
  AppError,
  equipment,
  ageBucket,
  ageHours,
  ageStops,
  bagAgeScaleDays,
  bagWarningDays,
  displayCompartment,
  formatPercent,
  hasPermission,
  hasWorkOrder,
  pickPriority,
  wibWeekStarts,
  type EquipmentCode,
  type Identity,
  type PortalSummary,
  type PortalTrend,
  type PortalTone,
  type Position,
} from '@plant/contracts';
import { getBagDb, dateString } from './database';
import { decodeCursor, encodeCursor, type Cursor } from './cursor';
import {
  bagRustAnalyticsEnabled,
  fetchBagDashboardViaWorker,
  fetchBagPortalSummaryViaWorker,
  plantWorkerBaseUrl,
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
  if (bagRustAnalyticsEnabled(env) && plantWorkerBaseUrl(env) && env.SERVICE_TOKEN) {
    try {
      return await fetchBagDashboardViaWorker({ codes, year, nowMs: now }, env);
    } catch (err) {
      if (!(err instanceof AppError) || err.status !== 503) throw err;
      console.warn(
        JSON.stringify({
          event: 'bag.dashboard.worker_fallback',
          code: err.code,
          reason: err.message,
        }),
      );
    }
  }
  const catalog = allowed(codes),
    distribution = Array(7).fill(0) as number[];
  const start = Date.parse(`${year - 1}-01-01T00:00:00+07:00`);
  const end = Date.parse(`${year + 1}-01-01T00:00:00+07:00`);
  const series = Array.from({ length: 4 }, (_, i) => ({
    quarter: i + 1,
    label: `Q${i + 1}`,
    total: 0,
    brands: {} as Record<string, number>,
  }));
  const perEquipment = catalog.map((e) => ({
    code: e.code,
    total: e.compartments * e.bagsPerCompartment,
    installed: 0,
    older900: 0,
    older1260: 0,
    distribution: Array(7).fill(0) as number[],
  }));
  const compartmentLoads = new Map<
    string,
    {
      equipmentCode: EquipmentCode;
      side: Position['side'];
      compartment: number;
      installed: number;
      older1260: number;
      warning: number;
      oldestInstalledAt: string;
    }
  >();
  const woCompliance = { bags: 0, bagsWithWo: 0, batches: 0, batchesWithoutWo: 0 };
  let previousTotal = 0;
  if (catalog.length) {
    const list = scope(catalog.map((e) => e.code));
    const { rows: current } = await getBagDb().execute<{
      equipmentCode: EquipmentCode;
      side: Position['side'];
      compartment: number;
      installedAt: Date | string;
    }>(sql`SELECT equipment_code AS "equipmentCode",side,compartment,installed_at AS "installedAt"
      FROM (SELECT equipment_code,side,compartment,installed_at,
        ROW_NUMBER() OVER(PARTITION BY equipment_code,side,compartment,col,row_no ORDER BY installed_at DESC,id DESC) AS rn
        FROM installations i WHERE equipment_code IN (${list})
          AND NOT EXISTS (SELECT 1 FROM batch_cancellations c WHERE c.batch_id=i.batch_id)) r
      WHERE rn=1`);
    for (const p of current) {
      const installedAt = dateString(p.installedAt),
        hours = ageHours(installedAt, now)!;
      const bucket = ageBucket(hours);
      distribution[bucket]++;
      const target = perEquipment.find((e) => e.code === p.equipmentCode)!;
      target.installed++;
      target.distribution[bucket]++;
      // Preserve the legacy API field for older readers; current UI uses older1260.
      if (hours >= 900 * 24) target.older900++;
      if (hours >= bagAgeScaleDays * 24) target.older1260++;
      const compartment = p.compartment,
        key = `${p.equipmentCode}|${p.side}|${compartment}`;
      let load = compartmentLoads.get(key);
      if (!load) {
        load = {
          equipmentCode: p.equipmentCode,
          side: p.side,
          compartment,
          installed: 0,
          older1260: 0,
          warning: 0,
          oldestInstalledAt: installedAt,
        };
        compartmentLoads.set(key, load);
      }
      if (installedAt < load.oldestInstalledAt) load.oldestInstalledAt = installedAt;
      load.installed++;
      if (hours >= bagAgeScaleDays * 24) load.older1260++;
      else if (hours >= bagWarningDays * 24) load.warning++;
    }
    const { rows: history } = await getBagDb().execute<{
      year: number;
      quarter: number;
      brand: string | null;
      total: string;
    }>(sql`SELECT EXTRACT(YEAR FROM installed_at AT TIME ZONE 'Asia/Jakarta')::int AS year,
        EXTRACT(QUARTER FROM installed_at AT TIME ZONE 'Asia/Jakarta')::int AS quarter,brand,SUM(position_count) AS total
      FROM replacement_batches b WHERE equipment_code IN (${list})
        AND NOT EXISTS (SELECT 1 FROM batch_cancellations c WHERE c.batch_id=b.id)
        AND installed_at>=${new Date(start)} AND installed_at<${new Date(end)} AND installed_at<=${new Date(now + 60000)}
      GROUP BY year,quarter,brand ORDER BY year,quarter`);
    for (const h of history) {
      if (h.year === year) {
        const quarter = series[h.quarter - 1];
        quarter.total += Number(h.total);
        quarter.brands[h.brand || 'Belum tercatat'] = Number(h.total);
      } else previousTotal += Number(h.total);
    }
    // Sama dengan hasWorkOrder: WO tanpa huruf/angka (mis. "-") dihitung tanpa WO.
    const { rows: wo } = await getBagDb().execute<{ hasWo: boolean; batches: string; bags: string }>(
      sql`SELECT (COALESCE(wo,'') COLLATE "und-x-icu" ~ '[[:alnum:]]') AS "hasWo",
          COUNT(*) AS batches,COALESCE(SUM(position_count),0) AS bags
        FROM replacement_batches b WHERE equipment_code IN (${list})
          AND NOT EXISTS (SELECT 1 FROM batch_cancellations c WHERE c.batch_id=b.id)
          AND installed_at>=${new Date(`${year}-01-01T00:00:00+07:00`)} AND installed_at<${new Date(end)}
          AND installed_at<=${new Date(now + 60000)} GROUP BY "hasWo"`,
    );
    for (const row of wo) {
      woCompliance.bags += Number(row.bags);
      woCompliance.batches += Number(row.batches);
      if (row.hasWo) woCompliance.bagsWithWo += Number(row.bags);
      else woCompliance.batchesWithoutWo += Number(row.batches);
    }
  }
  const total = perEquipment.reduce((sum, e) => sum + e.total, 0),
    installed = perEquipment.reduce((sum, e) => sum + e.installed, 0),
    older900 = perEquipment.reduce((sum, e) => sum + e.older900, 0),
    older1260 = perEquipment.reduce((sum, e) => sum + e.older1260, 0);
  const order = (code: EquipmentCode) => catalog.findIndex((e) => e.code === code);
  const compartments = [...compartmentLoads.values()]
    .filter((c) => c.older1260 > 0 || c.warning > 0)
    .sort((a, b) => {
      const eqA = catalog[order(a.equipmentCode)],
        eqB = catalog[order(b.equipmentCode)];
      return (
        b.older1260 - a.older1260 ||
        b.warning - a.warning ||
        order(a.equipmentCode) - order(b.equipmentCode) ||
        eqA.sides.findIndex((s) => s.name === a.side) - eqB.sides.findIndex((s) => s.name === b.side) ||
        a.compartment - b.compartment
      );
    })
    .slice(0, 3)
    .map((c) => ({ ...c, label: displayCompartment(c, catalog[order(c.equipmentCode)]) }));
  return {
    serverTime: new Date(now).toISOString(),
    year,
    currentYear,
    total,
    installed,
    neverInstalled: total - installed,
    older900,
    older1260,
    distribution,
    perEquipment,
    compartments,
    woCompliance,
    priority: pickPriority(
      perEquipment.map((e) => ({
        code: e.code,
        installed: e.installed,
        older1260: e.older1260,
        warning: e.distribution[5],
      })),
    ),
    series,
    periodTotal: series.reduce((s, d) => s + d.total, 0),
    previousTotal,
    recent: await activity(codes),
  };
}

const ageTones: PortalTone[] = ['accent', 'neutral', 'neutral', 'neutral', 'warning', 'warning', 'danger'];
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
  const codes = grant.equipment;
  if (bagRustAnalyticsEnabled(env) && plantWorkerBaseUrl(env) && env.SERVICE_TOKEN) {
    try {
      const summary = await fetchBagPortalSummaryViaWorker(
        { codes, readOnly: grant.role === 'viewer', nowMs: now, ...(briefing ? { briefing } : {}) },
        env,
      );
      if (!briefing || summary.health) return summary;
    } catch (err) {
      if (!(err instanceof AppError) || err.status !== 503) throw err;
      console.warn(
        JSON.stringify({
          event: 'bag.portal_summary.worker_fallback',
          code: err.code,
          reason: err.message,
        }),
      );
    }
  }
  const catalog = allowed(codes),
    distribution = Array(7).fill(0) as number[];
  const perEquipment = catalog.map((e) => ({
    code: e.code,
    total: e.compartments * e.bagsPerCompartment,
    installed: 0,
    older1260: 0,
    warning: 0,
  }));
  if (catalog.length) {
    const list = scope(catalog.map((e) => e.code));
    const { rows: current } = await getBagDb().execute<{
      equipmentCode: EquipmentCode;
      installedAt: Date | string;
    }>(
      sql`SELECT equipment_code AS "equipmentCode",installed_at AS "installedAt"
        FROM (SELECT equipment_code,installed_at,
          ROW_NUMBER() OVER(PARTITION BY equipment_code,side,compartment,col,row_no ORDER BY installed_at DESC,id DESC) AS rn
          FROM installations i WHERE equipment_code IN (${list})
            AND NOT EXISTS (SELECT 1 FROM batch_cancellations c WHERE c.batch_id=i.batch_id)) r
        WHERE rn=1`,
    );
    for (const p of current) {
      const hours = ageHours(dateString(p.installedAt), now)!;
      distribution[ageBucket(hours)]++;
      const target = perEquipment.find((e) => e.code === p.equipmentCode)!;
      target.installed++;
      if (hours >= bagAgeScaleDays * 24) target.older1260++;
      else if (hours >= bagWarningDays * 24) target.warning++;
    }
  }
  const total = perEquipment.reduce((sum, e) => sum + e.total, 0),
    installed = perEquipment.reduce((sum, e) => sum + e.installed, 0),
    older1260 = perEquipment.reduce((sum, e) => sum + e.older1260, 0);
  const readOnly = grant.role === 'viewer';
  const priority = pickPriority(perEquipment);
  const primaryEquipment = priority.code ?? perEquipment[0]?.code;
  const warning = perEquipment.reduce((sum, e) => sum + e.warning, 0);
  const safe = installed - older1260 - warning;
  const recentRows = await activity(codes, '', 5);

  const weeks = briefing ? [] : wibWeekStarts(now, 12);
  const weekCounts: Record<string, number> = Object.fromEntries(weeks.map((w) => [w.start, 0]));
  if (catalog.length && weeks.length) {
    const list = scope(catalog.map((e) => e.code));
    const { rows: batches } = await getBagDb().execute<{ installedAt: Date | string }>(
      sql`SELECT installed_at AS "installedAt" FROM replacement_batches b WHERE equipment_code IN (${list})
        AND NOT EXISTS (SELECT 1 FROM batch_cancellations c WHERE c.batch_id=b.id)
        AND installed_at >= ${new Date(weeks[0].startMs)} AND installed_at < ${new Date(weeks[11].endMs)}
        AND installed_at <= ${new Date(now + 60000)}`,
    );
    for (const b of batches) {
      const t = Date.parse(dateString(b.installedAt));
      const targetWeek = weeks.find((w) => t >= w.startMs && t < w.endMs);
      if (targetWeek) weekCounts[targetWeek.start]++;
    }
  }

  const pct = formatPercent(total > 0 ? (installed / total) * 100 : 0);

  return {
    appId: 'bag-filter',
    updatedAt: recentRows[0]?.createdAt ?? new Date(now).toISOString(),
    headline: {
      label: 'Terpasang',
      value: installed,
      total,
      unit: 'posisi',
      caption:
        total > 0 ? `${pct} posisi mempunyai catatan pemasangan aktif` : 'Belum ada posisi bag tercatat',
      href: '/bag-filter',
    },
    health: {
      label: 'Bag di bawah batas umur',
      value: installed - older1260,
      total: installed,
      format: 'percent',
      caption: `${installed.toLocaleString('id-ID')} bag tercatat dari ${total.toLocaleString('id-ID')} posisi`,
      ...(total > installed
        ? { warning: `${(total - installed).toLocaleString('id-ID')} posisi belum tercatat` }
        : {}),
      segments: [
        { label: 'Aman', value: safe, tone: 'accent' },
        { label: 'Mendekati batas', value: warning, tone: 'warning' },
        { label: 'Kritis', value: older1260, tone: 'danger' },
      ],
      metrics: [
        { label: 'Bag ≥ 1.260 hari', value: older1260, tone: older1260 ? 'danger' : 'neutral' },
        {
          label: 'Unit prioritas umur',
          value: priority.code,
          tone:
            priority.level === 'critical' ? 'danger' : priority.level === 'warning' ? 'warning' : 'neutral',
        },
      ],
    },
    metrics: [
      {
        key: 'older1260',
        label: `Umur ≥ ${bagAgeScaleDays.toLocaleString('id-ID')} hari`,
        value: older1260,
        tone: older1260 > 0 ? 'danger' : 'neutral',
        ...(primaryEquipment
          ? { href: `/bag-filter/equipment/${primaryEquipment.toLowerCase()}?age=${bagAgeScaleDays}` }
          : {}),
      },
      {
        key: 'neverInstalled',
        label: 'Belum tercatat',
        value: total - installed,
        tone: 'neutral',
        href: '/bag-filter',
      },
    ],
    attention: [
      ...(older1260 && priority.code
        ? [
            {
              key: 'bag-age',
              group: { key: 'bag-age', label: 'Bag melewati batas umur', unit: 'bag' },
              label: 'Bag melewati batas umur',
              value: older1260,
              severity: 'danger' as const,
              context: `Unit paling kritis ${priority.code} · ${priority.count.toLocaleString('id-ID')} bag`,
              href: `/bag-filter/equipment/${priority.code.toLowerCase()}?age=${bagAgeScaleDays}`,
              actionLabel: 'Buka peta',
            },
          ]
        : []),
      ...(warning
        ? [
            {
              key: 'bag-warning',
              group: { key: 'bag-warning', label: 'Bag mendekati batas umur', unit: 'bag' },
              label: 'Bag mendekati batas umur',
              value: warning,
              severity: 'warning' as const,
              context: `${perEquipment.filter((e) => e.warning > 0).length} unit terdampak`,
              href: '/bag-filter',
              actionLabel: 'Lihat unit',
            },
          ]
        : []),
      ...(total > installed
        ? [
            {
              key: 'bag-unrecorded',
              group: { key: 'bag-unrecorded', label: 'Posisi bag belum tercatat', unit: 'posisi' },
              label: 'Posisi bag belum tercatat',
              value: total - installed,
              severity: 'warning' as const,
              context: 'Umur pemasangan belum diketahui',
              href: '/bag-filter',
              actionLabel: 'Lihat unit',
            },
          ]
        : []),
    ],
    activity: {
      unitSingular: 'catatan',
      weeks: weeks.map((w) => ({ start: w.start, count: weekCounts[w.start] })),
    },
    recent: recentRows.slice(0, 5).map((item) => ({
      id: item.id,
      title: `Penggantian ${item.equipmentCode}`,
      meta: `${item.brand || 'Pabrikan belum diisi'} · ${item.actorName}${item.wo ? ` · WO ${item.wo}` : ''}`,
      at: item.createdAt,
      href: `/bag-filter/equipment/${item.equipmentCode.toLowerCase()}?batch=${encodeURIComponent(item.id)}`,
      value: item.positionCount,
      unit: 'bag',
      ...(!hasWorkOrder(item.wo) ? { anomaly: 'Tanpa WO' } : {}),
    })),
    ...(readOnly || !primaryEquipment
      ? {}
      : {
          action: {
            label: 'Catat penggantian',
            href: `/bag-filter/equipment/${primaryEquipment.toLowerCase()}`,
            icon: 'plus',
          },
        }),
  };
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
