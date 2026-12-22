// Ringkasan (PRD §9), kartu Portal, lonceng aktivitas dan pencarian cepat shell (Fase 5).
import { and, desc, eq, gte, inArray, isNotNull, isNull, like, lt, ne, or, sql } from 'drizzle-orm';
import {
  AppError,
  canDraw,
  canSeeWip,
  drawingsPermission,
  requestScopes,
  wibWeekStarts,
  wibYear,
  type DrawingsDashboard,
  type Identity,
  type PortalSummary,
  type PortalTrend,
} from '@plant/contracts';
import { disciplines, drawings, requests, revisions } from './postgres-schema';
import { db, likeEscape } from './support';
import { listTasks } from './approval';
import { notificationPage } from './notifications';
import { drawingLike, otherHacsOf, type DirectoryPerson } from './drawings';
import { searchDrawingIdsViaMeili, searchDrawingRequestIdsViaMeili } from './search';

const WIB = 7 * 3_600_000;
const yearStart = (year: number) => new Date(Date.UTC(year, 0, 1) - WIB);
const n = (v: unknown) => Number(v ?? 0);

/** Cakupan WIP yang boleh dihitung actor: semua, milik sendiri, atau tidak ada (viewer). */
function wipScope(actor: Identity) {
  if (canSeeWip(actor, { ownerId: '' })) return 'all' as const;
  return drawingsPermission(actor, 'wip.read') === 'own' ? ('own' as const) : null;
}
async function counts(actor: Identity) {
  const scope = wipScope(actor);
  const active = isNull(drawings.voidedAt);
  const [final] = await db()
    .select({ n: sql<number>`COUNT(*)` })
    .from(drawings)
    .where(and(active, isNotNull(drawings.releasedRevisionId)));
  if (!scope) return { final: n(final.n), inProgress: null, rejected: null };
  const [wip] = await db()
    .select({
      total: sql<number>`COUNT(*)`,
      rejected: sql<number>`COUNT(*) FILTER (WHERE ${revisions.status} LIKE '%\\_rejected')`,
    })
    .from(drawings)
    .innerJoin(revisions, eq(revisions.id, drawings.currentRevisionId))
    .where(
      and(
        active,
        or(isNull(drawings.releasedRevisionId), ne(drawings.currentRevisionId, drawings.releasedRevisionId)),
        scope === 'own' ? eq(drawings.ownerId, actor.id) : undefined,
      ),
    );
  return { final: n(final.n), inProgress: n(wip.total), rejected: n(wip.rejected) };
}

/** Rilis Final Drawing (revisi Completed, termasuk Obsolete kemudian) dalam rentang waktu. */
async function releases(from: Date, to: Date) {
  return db()
    .select({
      completedAt: revisions.completedAt,
      legacy: sql<boolean>`(${drawings.source} = 'legacy' AND ${revisions.cycle} = 0)`,
    })
    .from(revisions)
    .innerJoin(drawings, eq(drawings.id, revisions.drawingId))
    .where(
      and(
        isNull(drawings.voidedAt),
        isNotNull(revisions.completedAt),
        gte(revisions.completedAt, from),
        lt(revisions.completedAt, to),
      ),
    );
}
async function recentReleases(limit: number) {
  return (
    db()
      .select({ d: drawings, revisionNo: revisions.revisionNo, cycle: revisions.cycle })
      .from(drawings)
      .innerJoin(revisions, eq(revisions.id, drawings.releasedRevisionId))
      // Same predicate and order as drawings_released_list_idx (released_at is set with the released revision).
      .where(
        and(
          isNull(drawings.voidedAt),
          isNotNull(drawings.releasedRevisionId),
          isNotNull(drawings.releasedAt),
        ),
      )
      .orderBy(desc(drawings.releasedAt), desc(drawings.id))
      .limit(limit)
  );
}

export async function drawingsDashboard(
  actor: Identity,
  yearValue: number | undefined,
  people: DirectoryPerson[] | null,
): Promise<DrawingsDashboard> {
  if (!canDraw(actor, 'read')) throw new AppError(403, 'Akses Drawing Control belum diberikan.');
  const currentYear = wibYear();
  const year = yearValue ?? currentYear;
  if (!Number.isInteger(year) || year < 2000 || year > currentYear)
    throw new AppError(400, 'Tahun tidak valid.');
  const [c, rows, recent, tasks] = await Promise.all([
    counts(actor),
    releases(yearStart(year), yearStart(year + 1)),
    recentReleases(6),
    listTasks(actor, people),
  ]);
  const series = [1, 2, 3, 4].map((quarter) => ({ quarter, released: 0, legacy: 0 }));
  for (const r of rows) {
    const month = new Date(r.completedAt!.getTime() + WIB).getUTCMonth();
    series[Math.floor(month / 3)][r.legacy ? 'legacy' : 'released']++;
  }
  const viewerOnly = c.inProgress === null;
  return {
    year,
    currentYear,
    final: c.final,
    inProgress: c.inProgress,
    waiting: viewerOnly ? null : tasks.length,
    rejected: c.rejected,
    series,
    recent: recent.map(({ d, revisionNo, cycle }) => ({
      id: d.id,
      number: d.number,
      title: d.title,
      revisionNo,
      releasedAt: d.releasedAt!.toISOString(),
      // A legacy upload is completed without any submit cycle.
      legacy: d.source === 'legacy' && cycle === 0,
    })),
    tasks: tasks.length,
  };
}

/** Kartu Portal dengan data nyata (Fase 5). */
export async function drawingsPortalSummary(
  actor: Identity,
  people: DirectoryPerson[] | null,
  now = Date.now(),
  briefing = false,
): Promise<PortalSummary> {
  if (!canDraw(actor, 'read')) throw new AppError(403, 'Akses Drawing Control belum diberikan.');
  const weeks = briefing ? [] : wibWeekStarts(now, 12);
  const [c, rows, recent, tasks] = await Promise.all([
    counts(actor),
    weeks.length
      ? releases(new Date(weeks[0].startMs), new Date(Math.min(weeks[11].endMs, now + 60_000)))
      : Promise.resolve([]),
    recentReleases(5),
    listTasks(actor, people),
  ]);
  const weekCounts = weeks.map((w) => ({
    start: w.start,
    count: rows.filter((r) => r.completedAt!.getTime() >= w.startMs && r.completedAt!.getTime() < w.endMs)
      .length,
  }));
  let openRequests = 0;
  if (requestScopes(actor).includes('mine')) {
    const [row] = await db()
      .select({ n: sql<number>`COUNT(*)` })
      .from(requests)
      .where(
        and(
          eq(requests.requesterId, actor.id),
          ne(requests.status, 'closed'),
          ne(requests.status, 'review_rejected'),
        ),
      );
    openRequests = n(row.n);
  }
  const total = c.final + (c.inProgress ?? 0);
  const metrics: PortalSummary['metrics'] = [];
  if (c.inProgress !== null)
    metrics.push({
      key: 'wip',
      label: 'Dalam proses',
      value: c.inProgress,
      href: '/drawings/library',
      tone: 'neutral',
    });
  if (c.inProgress !== null)
    metrics.push({
      key: 'tasks',
      label: 'Menunggu tindakan',
      value: tasks.length,
      href: '/drawings/tasks',
      tone: tasks.length ? 'warning' : 'neutral',
    });
  else if (requestScopes(actor).includes('mine'))
    metrics.push({
      key: 'requests',
      label: 'Request aktif',
      value: openRequests,
      href: '/drawings/requests',
    });
  const attention: PortalSummary['attention'] = [];
  const group = { key: 'drawings', label: 'Drawing perlu tindakan', unit: 'drawing' };
  if (c.rejected)
    attention.push({
      key: 'rejected',
      group,
      label: 'Revisi ditolak perlu diperbaiki',
      value: c.rejected,
      severity: 'warning',
      href: '/drawings/tasks',
      context: 'Revisi ditolak dalam cakupan Anda',
      actionLabel: 'Buka Tugas saya',
    });
  if (tasks.length)
    attention.push({
      key: 'my-tasks',
      group: { key: 'drawing-tasks', label: 'Tugas saya', unit: 'tugas' },
      label: 'Tugas menunggu tindakan Anda',
      value: tasks.length,
      severity: 'personal',
      href: '/drawings/tasks',
      context: 'Antrean Drawing Control sesuai peran Anda',
      actionLabel: 'Buka Tugas saya',
    });
  const inactive = tasks.filter((t) => t.kind === 'inactive_approver').length;
  if (inactive)
    attention.push({
      key: 'inactive',
      group,
      label: 'Engineer (Checker) / Approver tidak aktif',
      value: inactive,
      severity: 'danger',
      href: '/drawings/tasks',
      context: 'Penugasan pemeriksaan atau approval perlu diperbarui',
      actionLabel: 'Buka Tugas saya',
    });
  const action = canDraw(actor, 'drawing.create')
    ? { label: 'Buat drawing', href: '/drawings/new', icon: 'plus' as const }
    : canDraw(actor, 'request.create')
      ? { label: 'Drawing Request', href: '/drawings/requests/new', icon: 'drawing' as const }
      : canDraw(actor, 'tasks')
        ? {
            label: 'Tugas saya',
            href: '/drawings/tasks',
            icon: 'drawing' as const,
            context: `${tasks.length} tugas`,
          }
        : undefined;
  return {
    appId: 'drawings',
    updatedAt: (recent[0]?.d.releasedAt ?? new Date(now)).toISOString(),
    headline: {
      label: 'Released Drawing',
      value: c.final,
      total: total || c.final,
      unit: 'drawing',
      caption: c.inProgress
        ? `${c.inProgress.toLocaleString('id-ID')} drawing sedang diproses dalam cakupan Anda`
        : !c.final
          ? 'Belum ada Released Drawing'
          : c.inProgress === null
            ? `${c.final.toLocaleString('id-ID')} Released Drawing berlaku`
            : 'Tidak ada drawing dalam proses di cakupan Anda',
      href: '/drawings/library',
    },
    health: {
      label: canDraw(actor, 'tasks') ? 'Tugas menunggu tindakan Anda' : 'Tugas menunggu tindakan',
      value: canDraw(actor, 'tasks') ? tasks.length : null,
      caption: recent[0]?.d.releasedAt
        ? `Rilis terakhir ${new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' }).format(recent[0].d.releasedAt)}`
        : 'Belum ada rilis',
      metrics: [
        { label: 'Released', value: c.final },
        { label: 'Dalam proses', value: c.inProgress === null ? null : c.inProgress - (c.rejected ?? 0) },
        { label: 'Ditolak', value: c.rejected, tone: c.rejected ? 'warning' : 'neutral' },
      ],
    },
    metrics: metrics.slice(0, 2),
    attention,
    activity: { unitSingular: 'drawing', weeks: weekCounts },
    recent: recent.map(({ d, revisionNo }) => ({
      id: d.id,
      title: d.title || d.number || 'Drawing',
      meta: `${d.number ?? 'Drawing'} · Rev ${revisionNo}`,
      at: d.releasedAt!.toISOString(),
      href: `/drawings/library/${d.id}`,
    })),
    ...(action ? { action } : {}),
  };
}

export async function drawingsPortalTrend(actor: Identity, now = Date.now()): Promise<PortalTrend> {
  if (!canDraw(actor, 'read')) throw new AppError(403, 'Akses Drawing Control belum diberikan.');
  const year = wibYear(now);
  const dates = [1, 4, 7, 10].map((month) => `${year}-${String(month).padStart(2, '0')}-01`);
  const rows = await releases(yearStart(year), new Date(now));
  return {
    dates,
    unit: 'drawing',
    series: [false, true].map((legacy) => ({
      key: legacy ? 'legacy' : 'released',
      label: legacy ? 'Legacy Drawing' : 'Released Drawing',
      values: dates.map(
        (_, quarter) =>
          rows.filter(
            (r) =>
              r.legacy === legacy &&
              Math.floor(new Date(r.completedAt!.getTime() + WIB).getUTCMonth() / 3) === quarter,
          ).length,
      ),
    })),
  };
}

/** Riwayat shell menampilkan kejadian milik penerima, termasuk pekerjaan yang sudah selesai. */
export function drawingsActivity(actor: Identity, cursor: string | null = null) {
  const params = new URLSearchParams();
  if (cursor) params.set('cursor', cursor);
  return notificationPage(actor, params, 12);
}

/** Pencarian cepat shell (Ctrl/Cmd+K): drawing yang boleh dilihat dan request dalam cakupan. */
export async function drawingsDiscovery(
  actor: Identity,
  q: string,
  options?: { scope?: 'drawing' | 'request'; limit?: number },
) {
  if (!canDraw(actor, 'read')) throw new AppError(403, 'Akses Drawing Control belum diberikan.');
  const term = q.trim().slice(0, 60);
  if (term.length < 2) return { drawings: [], requests: [] };
  const pattern = `%${likeEscape(term)}%`;
  const scope = wipScope(actor);
  const scopes = requestScopes(actor);
  const rawLimit = options?.limit;
  const clampedLimit = Number.isFinite(rawLimit)
    ? Math.max(1, Math.min(15, Math.floor(rawLimit!)))
    : options?.scope
      ? 15
      : 8;
  const includeDrawings = !options?.scope || options.scope === 'drawing';
  const includeRequests = (!options?.scope || options.scope === 'request') && scopes.length > 0;
  const reqLimit = options?.scope === 'request' ? clampedLimit : 5;

  const [meiliDrawings, meiliRequests] = await Promise.all([
    includeDrawings
      ? searchDrawingIdsViaMeili(actor, term, { tab: 'discovery', limit: clampedLimit })
      : Promise.resolve([] as string[]),
    includeRequests
      ? searchDrawingRequestIdsViaMeili(actor, term, { scope: 'discovery', limit: reqLimit })
      : Promise.resolve([] as string[]),
  ]);

  const drawingFields = {
    id: drawings.id,
    number: drawings.number,
    title: drawings.title,
    hac: drawings.hac,
    disciplineName: disciplines.name,
    workStatus: drawings.workStatus,
    hasReleased: sql<boolean>`${drawings.releasedRevisionId} IS NOT NULL`,
  };
  const foundRows = !includeDrawings
    ? []
    : meiliDrawings !== null
      ? meiliDrawings.length
        ? (
            await db()
              .select(drawingFields)
              .from(drawings)
              .leftJoin(disciplines, eq(disciplines.id, drawings.disciplineId))
              .where(
                and(
                  isNull(drawings.voidedAt),
                  inArray(drawings.id, meiliDrawings),
                  scope === 'all'
                    ? undefined
                    : scope === 'own'
                      ? or(isNotNull(drawings.releasedRevisionId), eq(drawings.ownerId, actor.id))
                      : isNotNull(drawings.releasedRevisionId),
                ),
              )
          ).sort((a, b) => meiliDrawings.indexOf(a.id) - meiliDrawings.indexOf(b.id))
        : []
      : await db()
          .select(drawingFields)
          .from(drawings)
          .leftJoin(disciplines, eq(disciplines.id, drawings.disciplineId))
          .where(
            and(
              isNull(drawings.voidedAt),
              drawingLike(pattern),
              scope === 'all'
                ? undefined
                : scope === 'own'
                  ? or(isNotNull(drawings.releasedRevisionId), eq(drawings.ownerId, actor.id))
                  : isNotNull(drawings.releasedRevisionId),
            ),
          )
          .orderBy(desc(drawings.updatedAt))
          .limit(clampedLimit);
  const otherMap = foundRows.length
    ? await otherHacsOf(foundRows.map((d) => d.id))
    : new Map<string, string[]>();
  const found = foundRows.map((d) => ({
    ...d,
    otherHacs: otherMap.get(d.id) ?? [],
  }));

  const reqFields = {
    id: requests.id,
    number: requests.number,
    hac: requests.hac,
    description: requests.description,
    status: requests.status,
    requesterName: requests.requesterName,
  };
  const reqs = !includeRequests
    ? []
    : meiliRequests !== null
      ? meiliRequests.length
        ? (
            await db()
              .select(reqFields)
              .from(requests)
              .where(
                and(
                  inArray(requests.id, meiliRequests),
                  scopes.includes('all')
                    ? undefined
                    : or(
                        eq(requests.requesterId, actor.id),
                        scopes.includes('assigned') ? eq(requests.drafterId, actor.id) : undefined,
                      ),
                ),
              )
          ).sort((a, b) => meiliRequests.indexOf(a.id) - meiliRequests.indexOf(b.id))
        : []
      : await db()
          .select(reqFields)
          .from(requests)
          .where(
            and(
              like(requests.number, pattern.toUpperCase()),
              scopes.includes('all')
                ? undefined
                : or(
                    eq(requests.requesterId, actor.id),
                    scopes.includes('assigned') ? eq(requests.drafterId, actor.id) : undefined,
                  ),
            ),
          )
          .orderBy(desc(requests.updatedAt))
          .limit(reqLimit);

  return { drawings: found, requests: reqs };
}
