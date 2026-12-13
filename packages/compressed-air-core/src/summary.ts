// Ringkasan Portal, feed aktivitas shell, pencarian cepat dan audit Compressed Air Supply.
import { and, desc, eq, gte, inArray, isNull, like, lt, or, sql } from 'drizzle-orm';
import {
  AppError,
  canCas,
  casArea,
  casAreaScope,
  casAuditGroups,
  formatPercent,
  formatPersonName,
  wibDayRange,
  wibDate,
  wibWeekStarts,
  type CasAuditGroup,
  type Identity,
  type PortalSummary,
} from '@plant/contracts';
import { audit, breakdowns, equipment, sessions } from './schema';
import { dateParam, db, decodeCursor, encodeCursor, likeEscape, requireArea, requireCas } from './support';
import { plantAvailabilityToday } from './dashboard';
import { areasOverview } from './inspection';

const PAGE = 50;
const n = (v: unknown) => Number(v ?? 0);

/** Kartu Portal: availability kompresor hari ini, breakdown aktif, PV rendah, aktivitas 12 minggu. */
export async function compressedAirPortalSummary(actor: Identity, now = Date.now()): Promise<PortalSummary> {
  requireCas(actor);
  const scope = casAreaScope(actor);
  const weeks = wibWeekStarts(now, 12);
  const [overview, plant, submitted, recent] = await Promise.all([
    areasOverview(actor, wibDate(now)),
    plantAvailabilityToday(actor),
    db()
      .select({ submittedAt: sessions.submittedAt })
      .from(sessions)
      .where(
        and(
          inArray(sessions.areaId, scope),
          eq(sessions.status, 'submitted'),
          gte(sessions.submittedAt, new Date(weeks[0].startMs)),
        ),
      ),
    db()
      .select()
      .from(sessions)
      .where(and(inArray(sessions.areaId, scope), eq(sessions.status, 'submitted')))
      .orderBy(desc(sessions.submittedAt))
      .limit(5),
  ]);
  const done = overview.areas.filter((a) => a.session?.status === 'submitted').length;
  const active = overview.areas.reduce((sum, a) => sum + a.activeBreakdowns, 0);
  const low = overview.areas.filter((a) => a.pressure?.low).length;
  const attention: PortalSummary['attention'] = [];
  const group = { key: 'compressed-air', label: 'Compressed Air perlu perhatian', unit: 'item' };
  if (low)
    attention.push({
      key: 'low-pressure',
      group,
      label: 'Tekanan PV di bawah minimum hari ini',
      value: low,
      severity: 'warning',
      href: '/compressed-air/inspection',
    });
  return {
    appId: 'compressed-air',
    updatedAt: (recent[0]?.submittedAt ?? new Date(now)).toISOString(),
    headline: {
      label: 'Availability kompresor hari ini',
      value: plant.availability.available,
      total: plant.availability.total,
      unit: 'unit',
      caption: `${plant.availability.percent === null ? 'N/A' : formatPercent(plant.availability.percent, 2)} · ${done}/${overview.areas.length} area sudah diinspeksi`,
      href: '/compressed-air',
    },
    metrics: [
      {
        key: 'breakdowns',
        label: 'Breakdown aktif',
        value: active,
        href: '/compressed-air/breakdowns?status=active',
        tone: active ? 'warning' : 'neutral',
      },
      {
        key: 'low-pressure',
        label: 'PV di bawah minimum',
        value: low,
        href: '/compressed-air/inspection',
        tone: low ? 'warning' : 'neutral',
      },
    ],
    attention,
    activity: {
      unitSingular: 'inspeksi',
      weeks: weeks.map((w) => ({
        start: w.start,
        count: submitted.filter(
          (r) => r.submittedAt && r.submittedAt.getTime() >= w.startMs && r.submittedAt.getTime() < w.endMs,
        ).length,
      })),
    },
    recent: recent.map((s) => ({
      id: s.id,
      title: casArea(s.areaId)?.label ?? s.areaId,
      meta: `Inspeksi ${s.businessDate} · ${s.ownerName}`,
      at: (s.submittedAt ?? s.updatedAt).toISOString(),
      href: `/compressed-air/inspection/${s.areaId}?date=${s.businessDate}`,
    })),
    ...(canCas(actor, 'inspect')
      ? { action: { label: 'Daily Inspection', href: '/compressed-air/inspection', icon: 'air' as const } }
      : {}),
  };
}

const activityTitles: Record<string, string> = {
  'inspection.submitted': 'Inspeksi dikirim',
  'inspection.corrected': 'Inspeksi dikoreksi',
  'breakdown.opened': 'Breakdown baru',
  'breakdown.solved': 'Breakdown solved',
  'breakdown.progress': 'Progres breakdown',
};

/** Feed aktivitas shell: kejadian inspeksi dan breakdown terbaru dalam scope area. */
export async function compressedAirActivity(actor: Identity, cursorValue: string | null = null) {
  requireCas(actor);
  const cursor = decodeCursor(cursorValue);
  const limit = 12;
  const rows = await db()
    .select()
    .from(audit)
    .where(
      and(
        inArray(audit.areaId, casAreaScope(actor)),
        inArray(audit.action, Object.keys(activityTitles)),
        cursor
          ? or(lt(audit.createdAt, cursor.at), and(eq(audit.createdAt, cursor.at), lt(audit.id, cursor.id)))
          : undefined,
      ),
    )
    .orderBy(desc(audit.createdAt), desc(audit.id))
    .limit(limit + 1);
  const last = rows[limit - 1];
  return {
    nextCursor: rows.length > limit ? encodeCursor(last.createdAt, last.id) : null,
    items: rows.slice(0, limit).map((r) => {
      const d = JSON.parse(r.details) as { sec?: string; date?: string; note?: string; reason?: string };
      const area = casArea(r.areaId ?? '')?.label ?? '';
      const subject = d.sec ? `${d.sec} · ${area}` : `${area}${d.date ? ' · ' + d.date : ''}`;
      return {
        id: r.id,
        title: activityTitles[r.action] ?? r.action,
        body: [subject, formatPersonName(r.actorName)].filter(Boolean).join(' · '),
        href:
          r.targetType === 'breakdown'
            ? `/compressed-air/breakdowns?id=${r.targetId}`
            : `/compressed-air/inspection/${r.areaId}${d.date ? '?date=' + d.date : ''}`,
        createdAt: r.createdAt.toISOString(),
      };
    }),
  };
}

/** Pencarian cepat shell (Ctrl/Cmd+K): aset berdasarkan SEC dalam scope. */
export async function compressedAirDiscovery(actor: Identity, q: string) {
  requireCas(actor);
  const term = q.trim().slice(0, 40);
  if (term.length < 2) return { equipment: [] };
  const rows = await db()
    .select({ id: equipment.id, sec: equipment.displaySec, areaId: equipment.areaId, kind: equipment.kind })
    .from(equipment)
    .where(
      and(
        inArray(equipment.areaId, casAreaScope(actor)),
        isNull(equipment.retiredOn),
        like(equipment.sec, `%${likeEscape(term.toUpperCase().replace(/\s+/g, ''))}%`),
      ),
    )
    .orderBy(equipment.sortOrder)
    .limit(8);
  return {
    equipment: rows.map((r) => ({ ...r, areaLabel: casArea(r.areaId)?.label ?? r.areaId })),
  };
}

/** Audit append-only untuk Admin, terbaru dulu (CAS-AU-001). */
/** Filter Audit (AU-01): area, kelompok aksi dan rentang tanggal WIB; semuanya opsional. */
export type AuditFilters = {
  areaId?: string | null;
  group?: string | null;
  from?: string | null;
  to?: string | null;
};
export async function compressedAirAudit(
  actor: Identity,
  cursorValue: string | null,
  filters: AuditFilters = {},
) {
  requireCas(actor, 'audit');
  const cursor = decodeCursor(cursorValue);
  const scope = casAreaScope(actor);
  if (filters.areaId) requireArea(actor, filters.areaId);
  const group = filters.group ? casAuditGroups[filters.group as CasAuditGroup] : null;
  if (filters.group && !group) throw new AppError(400, 'Kelompok audit tidak dikenal.');
  const from = filters.from ? wibDayRange(dateParam(filters.from, 'Tanggal awal')).start : null;
  const to = filters.to ? wibDayRange(dateParam(filters.to, 'Tanggal akhir')).end : null;
  const rows = await db()
    .select()
    .from(audit)
    .where(
      and(
        or(isNull(audit.areaId), inArray(audit.areaId, scope)),
        filters.areaId ? eq(audit.areaId, filters.areaId) : undefined,
        group ? or(...group.prefixes.map((p) => like(audit.action, `${likeEscape(p)}%`))) : undefined,
        from ? gte(audit.createdAt, from) : undefined,
        to ? lt(audit.createdAt, to) : undefined,
        cursor
          ? or(lt(audit.createdAt, cursor.at), and(eq(audit.createdAt, cursor.at), lt(audit.id, cursor.id)))
          : undefined,
      ),
    )
    .orderBy(desc(audit.createdAt), desc(audit.id))
    .limit(PAGE + 1);
  const page = rows.slice(0, PAGE);
  const last = page[page.length - 1];
  return {
    items: page.map((r) => ({
      id: r.id,
      action: r.action,
      actorName: r.actorName,
      targetType: r.targetType,
      targetId: r.targetId,
      areaId: r.areaId,
      details: JSON.parse(r.details) as Record<string, unknown>,
      createdAt: r.createdAt.toISOString(),
    })),
    nextCursor: rows.length > PAGE && last ? encodeCursor(last.createdAt, last.id) : null,
  };
}

/** Kesiapan database untuk health check. */
export async function compressedAirDatabaseReady() {
  await db().execute(sql`SELECT 1 FROM cas_import_rows LIMIT 0`);
  const [row] = await db()
    .select({ count: sql<number>`COUNT(*)` })
    .from(equipment);
  if (!n(row?.count)) throw new AppError(503, 'Master Compressed Air Supply belum ter-seed.');
}
