// Breakdown persisten: daftar, detail dan progres (PRD §8, CAS-BD-003/005/006).
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  AppError,
  canCas,
  canCasArea,
  casArea,
  casAreaScope,
  isCasAreaId,
  wibDayRange,
  type Identity,
} from '@plant/contracts';
import { breakdowns, breakdownUpdates, equipment } from './schema';
import {
  dateParam,
  db,
  decodeCursor,
  encodeCursor,
  idempotent,
  isUuid,
  iso,
  parse,
  requireCas,
  lockCasAreas,
  writeAudit,
} from './support';

const PAGE = 50;
type Event = typeof breakdowns.$inferSelect;

function view(e: Event, unit: { displaySec: string; kind: string } | undefined, latest?: Update | null) {
  return {
    id: e.id,
    equipmentId: e.equipmentId,
    sec: unit?.displaySec ?? '',
    kind: unit?.kind ?? '',
    areaId: e.areaId,
    areaLabel: casArea(e.areaId)?.label ?? e.areaId,
    status: e.endedAt ? ('solved' as const) : ('active' as const),
    startedAt: e.startedAt.toISOString(),
    endedAt: iso(e.endedAt),
    reason: e.reason,
    pic: e.pic,
    action: e.action,
    remarks: e.remarks,
    resolutionAction: e.resolutionAction,
    resolvedBy: e.resolvedBy,
    openedByName: e.openedByName,
    closedByName: e.closedByName,
    /** Event dari impor legacy; `endEstimated` = waktu selesai diambil dari bacaan berikutnya. */
    imported: e.importBatchId !== null,
    endEstimated: e.endEstimated,
    version: e.version,
    latestUpdate: latest ?? null,
  };
}
type Update = { id: string; note: string; pic: string | null; actorName: string; createdAt: string };
const updateView = (u: typeof breakdownUpdates.$inferSelect): Update => ({
  id: u.id,
  note: u.note,
  pic: u.pic,
  actorName: u.actorName,
  createdAt: u.createdAt.toISOString(),
});

/**
 * Daftar event dalam scope: filter status (active/solved), jenis aset, area dan rentang tanggal WIB
 * (event yang aktif pada rentang itu). Urut terbaru; cursor `started_at|id`.
 */
export async function listBreakdowns(actor: Identity, params: URLSearchParams) {
  requireCas(actor);
  const scope = casAreaScope(actor);
  const area = params.get('area');
  if (area && (!isCasAreaId(area) || !scope.includes(area))) throw new AppError(404, 'Area tidak ditemukan.');
  const status = params.get('status') || 'all';
  if (!['all', 'active', 'solved'].includes(status)) throw new AppError(400, 'Status tidak dikenal.');
  const kind = params.get('kind') || '';
  if (kind && !['compressor', 'dryer'].includes(kind)) throw new AppError(400, 'Jenis aset tidak dikenal.');
  const from = params.get('from') ? wibDayRange(dateParam(params.get('from'), 'Tanggal awal')).start : null;
  const to = params.get('to') ? wibDayRange(dateParam(params.get('to'), 'Tanggal akhir')).end : null;
  const cursor = decodeCursor(params.get('cursor'));
  const kindIds = kind
    ? (
        await db()
          .select({ id: equipment.id })
          .from(equipment)
          .where(and(eq(equipment.kind, kind), inArray(equipment.areaId, scope)))
      ).map((r) => r.id)
    : null;
  if (kindIds && !kindIds.length) return { items: [], nextCursor: null, activeCount: 0 };
  const filters = and(
    inArray(breakdowns.areaId, area ? [area] : scope),
    kindIds ? inArray(breakdowns.equipmentId, kindIds) : undefined,
    status === 'active'
      ? isNull(breakdowns.endedAt)
      : status === 'solved'
        ? isNotNull(breakdowns.endedAt)
        : undefined,
    to ? lt(breakdowns.startedAt, to) : undefined,
    from ? or(isNull(breakdowns.endedAt), gte(breakdowns.endedAt, from)) : undefined,
  );
  const rows = await db()
    .select()
    .from(breakdowns)
    .where(
      and(
        filters,
        cursor
          ? or(
              lt(breakdowns.startedAt, cursor.at),
              and(eq(breakdowns.startedAt, cursor.at), lt(breakdowns.id, cursor.id)),
            )
          : undefined,
      ),
    )
    .orderBy(desc(breakdowns.startedAt), desc(breakdowns.id))
    .limit(PAGE + 1);
  const [{ n }] = await db()
    .select({ n: sql<number>`COUNT(*)` })
    .from(breakdowns)
    .where(and(filters, isNull(breakdowns.endedAt)));
  const page = rows.slice(0, PAGE);
  const ids = [...new Set(page.map((r) => r.equipmentId))];
  const units = ids.length ? await db().select().from(equipment).where(inArray(equipment.id, ids)) : [];
  const updates = page.length
    ? await db()
        .select()
        .from(breakdownUpdates)
        .where(
          inArray(
            breakdownUpdates.breakdownId,
            page.map((r) => r.id),
          ),
        )
        .orderBy(desc(breakdownUpdates.createdAt))
    : [];
  const last = page[page.length - 1];
  return {
    items: page.map((e) => {
      const latest = updates.find((u) => u.breakdownId === e.id);
      return view(
        e,
        units.find((u) => u.id === e.equipmentId),
        latest ? updateView(latest) : null,
      );
    }),
    nextCursor: rows.length > PAGE && last ? encodeCursor(last.startedAt, last.id) : null,
    activeCount: Number(n),
  };
}

async function findEvent(actor: Identity, id: string) {
  if (!isUuid(id)) throw new AppError(404, 'Breakdown tidak ditemukan.');
  const [e] = await db().select().from(breakdowns).where(eq(breakdowns.id, id));
  if (!e || !canCasArea(actor, e.areaId)) throw new AppError(404, 'Breakdown tidak ditemukan.');
  return e;
}

/** Detail event dengan seluruh catatan progres secara kronologis. */
export async function breakdownDetail(actor: Identity, id: string) {
  requireCas(actor);
  const e = await findEvent(actor, id);
  const [unit] = await db().select().from(equipment).where(eq(equipment.id, e.equipmentId));
  const updates = await db()
    .select()
    .from(breakdownUpdates)
    .where(eq(breakdownUpdates.breakdownId, e.id))
    .orderBy(asc(breakdownUpdates.createdAt), asc(breakdownUpdates.id));
  const list = updates.map(updateView);
  return {
    ...view(e, unit, list[list.length - 1] ?? null),
    updates: list,
    canUpdate: !e.endedAt && canCas(actor, 'progress'),
  };
}

const updateSchema = z
  .object({
    note: z.string().trim().min(3, 'Catatan progres minimal 3 karakter.').max(1000),
    pic: z.string().trim().max(100).nullable().optional(),
  })
  .strict();

/** Menambah progres tanpa menimpa temuan awal (CAS-BD-003). Hanya untuk event yang masih aktif. */
export async function addBreakdownUpdate(actor: Identity, id: string, input: unknown, key: string | null) {
  requireCas(actor, 'progress');
  const event = await findEvent(actor, id);
  const body = parse(updateSchema, input);
  return idempotent(actor, key, 'breakdown.progress', { id, ...body }, async (tx) => {
    await lockCasAreas(tx, [event.areaId]);
    const [locked] = await tx.select().from(breakdowns).where(eq(breakdowns.id, event.id)).for('update');
    if (!locked || locked.endedAt)
      throw new AppError(409, 'Breakdown sudah Solved; progres tidak dapat ditambahkan.', 'BREAKDOWN_SOLVED');
    const now = new Date();
    const row = {
      id: randomUUID(),
      breakdownId: locked.id,
      note: body.note,
      pic: body.pic || null,
      actorId: actor.id,
      actorName: actor.name,
      createdAt: now,
    };
    await tx.insert(breakdownUpdates).values(row);
    await writeAudit(tx, actor, 'breakdown.progress', 'breakdown', locked.id, locked.areaId, {
      note: body.note,
      pic: row.pic,
    });
    return { status: 201, targetId: row.id, body: { update: updateView(row) } };
  });
}
