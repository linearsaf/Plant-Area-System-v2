// Watchlist (PRD §11, CAS-WL-001..004): breakdown aktif, temuan terhitung (read-only) dan item manual.
import { createHash, randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import {
  AppError,
  canCas,
  casAreaScope,
  casWatchCloseSchema,
  casWatchCreateSchema,
  casWatchParameters,
  casWatchUpdateSchema,
  daysBetween,
  normalizeFinding,
  wibDate,
  type Identity,
} from '@plant/contracts';
import { currentFindings, dashboardDate } from './dashboard';
import { activeAt } from './inspection';
import { latestReadings, limitsAt, unitsOn } from './observations';
import { breakdowns, equipment, readings, sessions, watchlist, watchlistUpdates } from './schema';
import {
  db,
  idempotent,
  isDuplicate,
  isUuid,
  iso,
  lockCasAreas,
  parse,
  pastTime,
  requireArea,
  requireCas,
  versionConflict,
  watchOpenAt,
  writeAudit,
  type Tx,
} from './support';

type Item = typeof watchlist.$inferSelect;
type Update = typeof watchlistUpdates.$inferSelect;

export const watchItemView = (w: Item, sec: string, at?: Date) => {
  const closed = w.closedAt && (!at || w.closedAt <= at);
  return {
    id: w.id,
    equipmentId: w.equipmentId,
    sec,
    areaId: w.areaId,
    parameter: w.parameter,
    finding: w.finding,
    startedAt: w.startedAt.toISOString(),
    pic: w.pic,
    recommendedAction: w.recommendedAction,
    condition: w.condition,
    status: closed ? ('closed' as const) : ('open' as const),
    closedAt: closed ? iso(w.closedAt) : null,
    closeReason: closed ? w.closeReason : null,
    closedByName: closed ? w.closedByName : null,
    sourceRef: w.sourceRef,
    createdByName: w.createdByName,
    version: w.version,
    updatedAt: w.updatedAt.toISOString(),
  };
};
const updateView = (u: Update) => ({
  id: u.id,
  note: u.note,
  condition: u.condition,
  actorName: u.actorName,
  createdAt: u.createdAt.toISOString(),
});
/** Kunci duplikat selama item terbuka: aset + parameter + temuan ternormalisasi (UAT-41). */
const openKey = (equipmentId: string, parameter: string, finding: string) =>
  createHash('sha256')
    .update(`${equipmentId}\0${parameter}\0${normalizeFinding(finding)}`)
    .digest('hex');

const LIMIT = 200;
const statuses = ['open', 'closed', 'all'] as const;

/** Tiga bagian Watchlist untuk tanggal: breakdown aktif (umur dari start asli), temuan terhitung, item manual. */
export async function watchlistView(actor: Identity, params: URLSearchParams) {
  requireCas(actor);
  const { date, today, at } = dashboardDate(params.get('date'));
  const areaId = params.get('areaId');
  if (areaId) requireArea(actor, areaId);
  const scope = areaId ? [areaId] : casAreaScope(actor);
  const status = (params.get('status') ?? 'open') as (typeof statuses)[number];
  if (!statuses.includes(status)) throw new AppError(400, 'Status Watchlist tidak dikenal.');
  const units = await unitsOn(scope, date);
  const ids = units.map((u) => u.id);
  const [events, latest, limits, open, rows] = await Promise.all([
    db()
      .select({ event: breakdowns, sec: equipment.displaySec, kind: equipment.kind })
      .from(breakdowns)
      .innerJoin(equipment, eq(equipment.id, breakdowns.equipmentId))
      .where(and(inArray(breakdowns.areaId, scope), activeAt(at))),
    latestReadings(ids, { to: date }, 1),
    limitsAt(units, at),
    db()
      .select({ id: watchlist.id, equipmentId: watchlist.equipmentId, parameter: watchlist.parameter })
      .from(watchlist)
      .where(and(inArray(watchlist.areaId, scope), watchOpenAt(at))),
    db()
      .select({ item: watchlist, sec: equipment.displaySec })
      .from(watchlist)
      .innerJoin(equipment, eq(equipment.id, watchlist.equipmentId))
      .where(
        and(
          inArray(watchlist.areaId, scope),
          lte(watchlist.startedAt, at),
          status === 'open' ? watchOpenAt(at) : status === 'closed' ? lte(watchlist.closedAt, at) : undefined,
        ),
      )
      .orderBy(desc(watchlist.startedAt), desc(watchlist.id))
      // shortcut: newest 200 items only; add a cursor when one filter returns more than that.
      .limit(LIMIT + 1),
  ]);
  const shownItems = rows.slice(0, LIMIT);
  const lastUpdates = shownItems.length
    ? await db()
        .select({ id: watchlistUpdates.watchlistId, at: sql<Date>`MAX(${watchlistUpdates.createdAt})` })
        .from(watchlistUpdates)
        .where(
          and(
            inArray(
              watchlistUpdates.watchlistId,
              shownItems.map((r) => r.item.id),
            ),
            lte(watchlistUpdates.createdAt, at),
          ),
        )
        .groupBy(watchlistUpdates.watchlistId)
    : [];
  const lastUpdate = new Map(lastUpdates.map((u) => [u.id, new Date(u.at).toISOString()]));
  return {
    date,
    today,
    status,
    breakdowns: events
      .map(({ event: e, sec, kind }) => ({
        id: e.id,
        equipmentId: e.equipmentId,
        sec,
        kind,
        areaId: e.areaId,
        startedAt: e.startedAt.toISOString(),
        reason: e.reason,
        pic: e.pic,
        ageDays: daysBetween(wibDate(e.startedAt), date),
      }))
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt)),
    /** Temuan terhitung tidak pernah disimpan; `registeredId` = item manual terbuka untuk aset + parameter yang sama. */
    findings: currentFindings(units, latest, limits, date).map((f) => ({
      ...f,
      registeredId:
        open.find((o) => o.equipmentId === f.equipmentId && o.parameter === f.parameter)?.id ?? null,
    })),
    /** `lastUpdateAt` = catatan pemantauan terakhir; null bila belum pernah diperbarui (audit W-01). */
    items: shownItems.map((r) => ({
      ...watchItemView(r.item, r.sec, at),
      lastUpdateAt: lastUpdate.get(r.item.id) ?? null,
    })),
    truncated: rows.length > LIMIT,
    canWatch: canCas(actor, 'watch'),
  };
}

async function findItem(actor: Identity, id: string) {
  const [row] = isUuid(id)
    ? await db()
        .select({ item: watchlist, sec: equipment.displaySec })
        .from(watchlist)
        .innerJoin(equipment, eq(equipment.id, watchlist.equipmentId))
        .where(eq(watchlist.id, id))
    : [];
  if (!row) throw new AppError(404, 'Item Watchlist tidak ditemukan.');
  requireArea(actor, row.item.areaId, 'Item Watchlist');
  return row;
}

export async function watchDetail(actor: Identity, id: string) {
  requireCas(actor);
  const { item, sec } = await findItem(actor, id);
  const updates = await db()
    .select()
    .from(watchlistUpdates)
    .where(eq(watchlistUpdates.watchlistId, item.id))
    .orderBy(asc(watchlistUpdates.createdAt), asc(watchlistUpdates.id));
  return {
    item: watchItemView(item, sec),
    updates: updates.map(updateView),
    canWatch: canCas(actor, 'watch'),
  };
}

const closedError = () => new AppError(409, 'Item Watchlist sudah ditutup.', 'WATCH_CLOSED');

export async function createWatch(actor: Identity, input: unknown, key: string | null) {
  requireCas(actor, 'watch');
  const body = parse(casWatchCreateSchema, input);
  const [unit] = isUuid(body.equipmentId)
    ? await db().select().from(equipment).where(eq(equipment.id, body.equipmentId))
    : [];
  if (!unit) throw new AppError(404, 'Aset tidak ditemukan.');
  requireArea(actor, unit.areaId, 'Aset');
  if (!(casWatchParameters[body.parameter].kinds as readonly string[]).includes(unit.kind))
    throw new AppError(400, 'Parameter tidak berlaku untuk jenis aset ini.');
  const now = new Date();
  const startedAt = pastTime(body.startedAt, 'Waktu mulai', now);
  return idempotent(actor, key, 'watch.create', body, async (tx) => {
    if (body.sourceRef) {
      await lockCasAreas(tx, [unit.areaId]);
      const [source] = await tx
        .select({ id: readings.id })
        .from(readings)
        .innerJoin(sessions, eq(sessions.id, readings.sessionId))
        .where(
          and(
            eq(readings.id, body.sourceRef),
            eq(readings.equipmentId, unit.id),
            eq(sessions.status, 'submitted'),
          ),
        );
      if (!source) throw new AppError(404, 'Bacaan sumber Watchlist tidak ditemukan.');
    }
    const row: Item = {
      id: randomUUID(),
      equipmentId: unit.id,
      areaId: unit.areaId,
      parameter: body.parameter,
      finding: body.finding,
      startedAt,
      pic: body.pic,
      recommendedAction: body.recommendedAction || null,
      condition: body.condition || null,
      status: 'open',
      closedAt: null,
      closeReason: null,
      closedById: null,
      closedByName: null,
      sourceRef: body.sourceRef || null,
      openKey: openKey(unit.id, body.parameter, body.finding),
      createdById: actor.id,
      createdByName: actor.name,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    try {
      await tx.insert(watchlist).values(row);
    } catch (e) {
      if (isDuplicate(e, 'cas_watchlist_open_uq'))
        throw new AppError(409, 'Temuan yang sama masih terbuka di Watchlist.', 'WATCH_DUPLICATE');
      throw e;
    }
    await writeAudit(tx, actor, 'watch.created', 'watchlist', row.id, row.areaId, {
      sec: unit.displaySec,
      parameter: row.parameter,
      finding: row.finding,
      pic: row.pic,
      sourceRef: row.sourceRef,
    });
    return { status: 201, targetId: row.id, body: { item: watchItemView(row, unit.displaySec) } };
  });
}

async function lockOpen(tx: Tx, id: string, version: number) {
  const [locked] = await tx.select().from(watchlist).where(eq(watchlist.id, id)).for('update');
  if (!locked || locked.status !== 'open') throw closedError();
  if (locked.version !== version) throw versionConflict();
  return locked;
}

/** Catatan pemantauan; kondisi terkini ikut diperbarui bila diisi. */
export async function addWatchUpdate(actor: Identity, id: string, input: unknown, key: string | null) {
  requireCas(actor, 'watch');
  const { item, sec } = await findItem(actor, id);
  const body = parse(casWatchUpdateSchema, input);
  return idempotent(actor, key, 'watch.update', { id, ...body }, async (tx) => {
    const locked = await lockOpen(tx, item.id, body.expectedVersion);
    const now = new Date();
    const update: Update = {
      id: randomUUID(),
      watchlistId: locked.id,
      note: body.note,
      condition: body.condition || null,
      actorId: actor.id,
      actorName: actor.name,
      createdAt: now,
    };
    const next: Item = {
      ...locked,
      condition: body.condition === undefined ? locked.condition : body.condition || null,
      version: locked.version + 1,
      updatedAt: now,
    };
    await tx.insert(watchlistUpdates).values(update);
    await tx
      .update(watchlist)
      .set({ condition: next.condition, version: next.version, updatedAt: now })
      .where(eq(watchlist.id, locked.id));
    await writeAudit(tx, actor, 'watch.updated', 'watchlist', locked.id, locked.areaId, {
      note: update.note,
      before: { condition: locked.condition },
      after: { condition: next.condition },
    });
    return {
      status: 201,
      targetId: update.id,
      body: { item: watchItemView(next, sec), update: updateView(update) },
    };
  });
}

/** Menutup item: catatan tetap tersimpan, kunci duplikat dilepas; availability tidak terpengaruh (UAT-42). */
export async function closeWatch(actor: Identity, id: string, input: unknown, key: string | null) {
  requireCas(actor, 'watch');
  const { item, sec } = await findItem(actor, id);
  const body = parse(casWatchCloseSchema, input);
  const closedAt = pastTime(body.closedAt, 'Waktu tutup');
  if (closedAt < item.startedAt) throw new AppError(400, 'Waktu tutup tidak boleh sebelum waktu mulai.');
  return idempotent(actor, key, 'watch.close', { id, ...body }, async (tx) => {
    const locked = await lockOpen(tx, item.id, body.expectedVersion);
    const now = new Date();
    const next: Item = {
      ...locked,
      status: 'closed',
      closedAt,
      closeReason: body.reason,
      closedById: actor.id,
      closedByName: actor.name,
      openKey: null,
      version: locked.version + 1,
      updatedAt: now,
    };
    await tx
      .update(watchlist)
      .set({
        status: next.status,
        closedAt,
        closeReason: next.closeReason,
        closedById: actor.id,
        closedByName: actor.name,
        openKey: null,
        version: next.version,
        updatedAt: now,
      })
      .where(eq(watchlist.id, locked.id));
    await writeAudit(tx, actor, 'watch.closed', 'watchlist', locked.id, locked.areaId, {
      reason: body.reason,
      closedAt: closedAt.toISOString(),
    });
    return { status: 200, targetId: locked.id, body: { item: watchItemView(next, sec) } };
  });
}
export type WatchlistView = Awaited<ReturnType<typeof watchlistView>>;
export type WatchDetail = Awaited<ReturnType<typeof watchDetail>>;
