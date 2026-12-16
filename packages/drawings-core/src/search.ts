import { asc, inArray, lte, sql } from 'drizzle-orm';
import { AppError, type Identity, type LibraryTab, type RequestScope } from '@plant/contracts';
import {
  SEARCH_INDEXES,
  createOutboxFlusher,
  defaultSearchSettings,
  drawingRequestsVisibilityFilter,
  drawingsVisibilityFilter,
  getSearchClient,
  readSearchConfig,
  reindexAtomic,
  searchCircuitBreaker,
  searchOutboxInAppEnabled,
  type SearchSettingsConfig,
} from '@plant/search-core';
import { postgresResultRows } from '@plant/server/postgres';
import { getDrawingsDb, getDrawingsPool } from './database';
import { drawingHacs, requests, searchOutbox } from './postgres-schema';

export type DrawingSearchDoc = {
  id: string;
  number: string;
  title: string;
  hac: string;
  otherHacs: string[];
  description: string;
  disciplineId: string | null;
  disciplineName: string | null;
  ownerId: string;
  ownerName: string;
  source: string;
  workStatus: string;
  currentRevisionNo: string;
  releasedRevisionNo: string | null;
  hasReleased: boolean;
  hasWip: boolean;
  voided: boolean;
  releasedAtMs: number | null;
  updatedAtMs: number;
};

export type DrawingRequestSearchDoc = {
  id: string;
  number: string;
  hac: string;
  description: string;
  purpose: string;
  status: string;
  requesterId: string;
  requesterName: string;
  drafterId: string | null;
  drafterName: string | null;
  updatedAtMs: number;
};

export type DrawingsOutboxItem = {
  entityType: 'drawing' | 'request';
  entityId: string;
  op: 'upsert' | 'delete';
};

export function toDrawingSearchDoc(row: {
  id: string;
  number: string | null;
  title: string | null;
  hac: string;
  otherHacs: string[];
  description: string;
  disciplineId: string | null;
  disciplineName: string | null;
  ownerId: string;
  ownerName: string;
  source: string;
  workStatus: string;
  currentRevisionId: string | null;
  releasedRevisionId: string | null;
  currentRevisionNo: string | null;
  releasedRevisionNo: string | null;
  releasedAt: Date | string | null;
  updatedAt: Date | string;
  voidedAt: Date | string | null;
}): DrawingSearchDoc {
  const voided = row.voidedAt !== null;
  const hasReleased = !voided && row.releasedRevisionId !== null;
  const hasWip =
    !voided && (row.releasedRevisionId === null || row.currentRevisionId !== row.releasedRevisionId);
  const toMs = (v: Date | string | null) =>
    v === null ? null : v instanceof Date ? v.getTime() : Date.parse(v);
  return {
    id: row.id,
    number: row.number ?? '',
    title: row.title ?? '',
    hac: row.hac,
    otherHacs: row.otherHacs,
    description: row.description,
    disciplineId: row.disciplineId,
    disciplineName: row.disciplineName,
    ownerId: row.ownerId,
    ownerName: row.ownerName,
    source: row.source,
    workStatus: row.workStatus,
    currentRevisionNo: row.currentRevisionNo ?? '',
    releasedRevisionNo: row.releasedRevisionNo,
    hasReleased,
    hasWip,
    voided,
    releasedAtMs: toMs(row.releasedAt),
    updatedAtMs: toMs(row.updatedAt) ?? 0,
  };
}

export function toDrawingRequestSearchDoc(row: {
  id: string;
  number: string;
  hac: string;
  description: string;
  purpose: string;
  status: string;
  requesterId: string;
  requesterName: string;
  drafterId: string | null;
  drafterName: string | null;
  updatedAt: Date | string;
}): DrawingRequestSearchDoc {
  return {
    id: row.id,
    number: row.number,
    hac: row.hac,
    description: row.description,
    purpose: row.purpose,
    status: row.status,
    requesterId: row.requesterId,
    requesterName: row.requesterName,
    drafterId: row.drafterId,
    drafterName: row.drafterName,
    updatedAtMs: row.updatedAt instanceof Date ? row.updatedAt.getTime() : Date.parse(row.updatedAt),
  };
}

type DbExecutor = Pick<ReturnType<typeof getDrawingsDb>, 'insert' | 'execute'>;

export async function enqueueDrawingsSearch(
  tx: DbExecutor,
  items: readonly DrawingsOutboxItem[],
): Promise<void> {
  if (!items.length) return;
  const deduped = new Map<string, DrawingsOutboxItem>();
  for (const item of items) {
    if (!item.entityId) continue;
    deduped.set(`${item.entityType}:${item.entityId}`, item);
  }
  const values = [...deduped.values()].map((item) => ({
    entityType: item.entityType,
    entityId: item.entityId,
    op: item.op,
  }));
  if (!values.length) return;
  await tx.insert(searchOutbox).values(values);
}

async function fetchDrawingDocs(ids?: readonly string[]): Promise<DrawingSearchDoc[]> {
  if (ids && !ids.length) return [];
  const db = getDrawingsDb();
  const filter = ids?.length
    ? sql`WHERE d.id IN (${sql.join(
        ids.map((id) => sql`${id}`),
        sql`,`,
      )})`
    : sql``;
  const rows = postgresResultRows(
    await db.execute(sql`
      SELECT
        d.id,
        d.number,
        d.title,
        d.hac,
        d.description,
        d.discipline_id AS "disciplineId",
        disc.name AS "disciplineName",
        d.owner_id AS "ownerId",
        d.owner_name AS "ownerName",
        d.source,
        d.work_status AS "workStatus",
        d.current_revision_id AS "currentRevisionId",
        d.released_revision_id AS "releasedRevisionId",
        cr.revision_no AS "currentRevisionNo",
        rr.revision_no AS "releasedRevisionNo",
        d.released_at AS "releasedAt",
        d.updated_at AS "updatedAt",
        d.voided_at AS "voidedAt"
      FROM drawings d
      LEFT JOIN disciplines disc ON disc.id = d.discipline_id
      LEFT JOIN drawing_revisions cr ON cr.id = d.current_revision_id
      LEFT JOIN drawing_revisions rr ON rr.id = d.released_revision_id
      ${filter}
    `),
  ) as Array<Omit<Parameters<typeof toDrawingSearchDoc>[0], 'otherHacs'>>;

  if (!rows.length) return [];
  const drawingIds = rows.map((r) => r.id);
  const hacRows = await db
    .select({ drawingId: drawingHacs.drawingId, hac: drawingHacs.hac })
    .from(drawingHacs)
    .where(inArray(drawingHacs.drawingId, drawingIds))
    .orderBy(asc(drawingHacs.drawingId), asc(drawingHacs.position));

  const hacMap = new Map<string, string[]>();
  for (const h of hacRows) {
    const list = hacMap.get(h.drawingId);
    if (list) list.push(h.hac);
    else hacMap.set(h.drawingId, [h.hac]);
  }

  return rows.map((row) => toDrawingSearchDoc({ ...row, otherHacs: hacMap.get(row.id) ?? [] }));
}

async function fetchDrawingRequestDocs(ids?: readonly string[]): Promise<DrawingRequestSearchDoc[]> {
  if (ids && !ids.length) return [];
  const base = getDrawingsDb()
    .select({
      id: requests.id,
      number: requests.number,
      hac: requests.hac,
      description: requests.description,
      purpose: requests.purpose,
      status: requests.status,
      requesterId: requests.requesterId,
      requesterName: requests.requesterName,
      drafterId: requests.drafterId,
      drafterName: requests.drafterName,
      updatedAt: requests.updatedAt,
    })
    .from(requests);
  const rows = ids?.length ? await base.where(inArray(requests.id, [...ids])) : await base;
  return rows.map(toDrawingRequestSearchDoc);
}

export const loadAllDrawingSearchDocs = () => fetchDrawingDocs();
export const loadAllDrawingRequestSearchDocs = () => fetchDrawingRequestDocs();

const flusher = createOutboxFlusher({
  domain: 'drawings',
  async claimBatch(limit) {
    if (!readSearchConfig()) return [];
    const rows = postgresResultRows(
      await getDrawingsDb().execute(sql`
        WITH picked AS (
          SELECT id
          FROM search_outbox
          WHERE next_attempt_at <= NOW()
          ORDER BY id
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        )
        UPDATE search_outbox s
        SET next_attempt_at = NOW() + INTERVAL '60 seconds'
        FROM picked
        WHERE s.id = picked.id
        RETURNING s.id, s.entity_type AS "entityType", s.entity_id AS "entityId", s.op, s.attempts
      `),
    ) as Array<{
      id: number | string;
      entityType: string;
      entityId: string;
      op: string;
      attempts: number | string;
    }>;
    return rows.map((r) => ({
      id: Number(r.id),
      entityType: r.entityType,
      entityId: r.entityId,
      op: r.op,
      attempts: Number(r.attempts),
    }));
  },
  async processBatch(batch) {
    const client = getSearchClient('sync');
    if (!client) return;

    const drawingLatest = new Map<string, 'upsert' | 'delete'>();
    const requestLatest = new Map<string, 'upsert' | 'delete'>();
    for (const row of batch) {
      const op = row.op === 'delete' ? 'delete' : 'upsert';
      if (row.entityType === 'drawing') drawingLatest.set(row.entityId, op);
      else if (row.entityType === 'request') requestLatest.set(row.entityId, op);
    }

    const drawingUpsertIds = [...drawingLatest.entries()]
      .filter(([, op]) => op === 'upsert')
      .map(([id]) => id);
    const drawingDeleteIds = [...drawingLatest.entries()]
      .filter(([, op]) => op === 'delete')
      .map(([id]) => id);

    if (drawingUpsertIds.length) {
      const docs = await fetchDrawingDocs(drawingUpsertIds);
      const foundIds = new Set(docs.map((d) => d.id));
      for (const id of drawingUpsertIds) {
        if (!foundIds.has(id)) drawingDeleteIds.push(id);
      }
      if (docs.length) {
        await client.index(SEARCH_INDEXES.drawings).addDocuments(docs).waitTask();
      }
    }
    if (drawingDeleteIds.length) {
      await client.index(SEARCH_INDEXES.drawings).deleteDocuments(drawingDeleteIds).waitTask();
    }

    const reqUpsertIds = [...requestLatest.entries()].filter(([, op]) => op === 'upsert').map(([id]) => id);
    const reqDeleteIds = [...requestLatest.entries()].filter(([, op]) => op === 'delete').map(([id]) => id);

    if (reqUpsertIds.length) {
      const docs = await fetchDrawingRequestDocs(reqUpsertIds);
      const foundIds = new Set(docs.map((d) => d.id));
      for (const id of reqUpsertIds) {
        if (!foundIds.has(id)) reqDeleteIds.push(id);
      }
      if (docs.length) {
        await client.index(SEARCH_INDEXES.drawingRequests).addDocuments(docs).waitTask();
      }
    }
    if (reqDeleteIds.length) {
      await client.index(SEARCH_INDEXES.drawingRequests).deleteDocuments(reqDeleteIds).waitTask();
    }
  },
  async deleteProcessed(ids) {
    if (!ids.length) return;
    await getDrawingsDb().delete(searchOutbox).where(inArray(searchOutbox.id, ids));
  },
  async markFailed(ids, backoffSeconds, errorMessage) {
    if (!ids.length) return;
    await getDrawingsDb().execute(sql`
      UPDATE search_outbox
      SET attempts = attempts + 1,
          next_attempt_at = NOW() + (${backoffSeconds} * INTERVAL '1 second'),
          last_error = ${errorMessage}
      WHERE id IN (${sql.join(
        ids.map((id) => sql`${id}`),
        sql`,`,
      )})
    `);
  },
});

export function scheduleDrawingsSearchFlush() {
  if (!readSearchConfig() || !searchOutboxInAppEnabled()) return;
  flusher.scheduleFlush();
}

export async function flushDrawingsSearchOutbox(): Promise<number> {
  if (!readSearchConfig()) return 0;
  return flusher.flushNow();
}

export async function drawingsOutboxStats(): Promise<{
  pending: number;
  failed: number;
  oldestCreatedAt: string | null;
}> {
  const [row] = postgresResultRows(
    await getDrawingsDb().execute(sql`
      SELECT
        COUNT(*)::int AS pending,
        COUNT(*) FILTER (WHERE attempts > 0)::int AS failed,
        MIN(created_at) AS "oldestCreatedAt"
      FROM search_outbox
    `),
  ) as Array<{ pending: number; failed: number; oldestCreatedAt: Date | string | null }>;
  const oldest = row?.oldestCreatedAt
    ? row.oldestCreatedAt instanceof Date
      ? row.oldestCreatedAt.toISOString()
      : new Date(row.oldestCreatedAt).toISOString()
    : null;
  return {
    pending: Number(row?.pending ?? 0),
    failed: Number(row?.failed ?? 0),
    oldestCreatedAt: oldest,
  };
}

export async function reindexDrawingsSearch(options: {
  target?: 'all' | 'drawings' | 'requests';
  config?: SearchSettingsConfig;
}): Promise<Record<string, number>> {
  const client = getSearchClient('sync');
  if (!client) throw new AppError(503, 'Meilisearch belum dikonfigurasi.');

  const target = options.target ?? 'all';
  const config = options.config ?? defaultSearchSettings();
  const lockId = 71845402;
  const conn = await getDrawingsPool().connect();
  try {
    const { rows } = await conn.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1) AS locked', [
      lockId,
    ]);
    if (!rows[0]?.locked) {
      throw new AppError(409, 'Reindex Drawings sedang berjalan. Tunggu hingga selesai.');
    }

    const snapshotAt = new Date();
    const counts: Record<string, number> = {};
    const prunedTypes: string[] = [];

    if (target === 'all' || target === 'drawings') {
      const docs = await loadAllDrawingSearchDocs();
      const res = await reindexAtomic(client, SEARCH_INDEXES.drawings, docs, config);
      counts[SEARCH_INDEXES.drawings] = res.indexed;
      prunedTypes.push('drawing');
    }
    if (target === 'all' || target === 'requests') {
      const docs = await loadAllDrawingRequestSearchDocs();
      const res = await reindexAtomic(client, SEARCH_INDEXES.drawingRequests, docs, config);
      counts[SEARCH_INDEXES.drawingRequests] = res.indexed;
      prunedTypes.push('request');
    }

    if (prunedTypes.length) {
      await getDrawingsDb()
        .delete(searchOutbox)
        .where(
          sql`${inArray(searchOutbox.entityType, prunedTypes)} AND ${lte(searchOutbox.createdAt, snapshotAt)}`,
        );
    }

    return counts;
  } finally {
    await conn.query('SELECT pg_advisory_unlock($1)', [lockId]).catch(() => {});
    conn.release();
  }
}

function isIndexMissingError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const cause = (error as { cause?: { code?: string }; code?: string }).cause;
  return (error as { code?: string }).code === 'index_not_found' || cause?.code === 'index_not_found';
}

async function hasPendingOutbox(entityType: 'drawing' | 'request'): Promise<boolean> {
  const rows = postgresResultRows(
    await getDrawingsDb().execute(
      sql`SELECT 1 FROM search_outbox WHERE entity_type = ${entityType} AND attempts = 0 AND created_at > NOW() - INTERVAL '30 seconds' LIMIT 1`,
    ),
  );
  return rows.length > 0;
}

export async function searchDrawingIdsViaMeili(
  actor: Identity,
  query: string,
  opts: {
    tab?: LibraryTab | 'discovery';
    disciplineId?: string | null;
    ownerId?: string | null;
    ownerName?: string | null;
    workStatus?: string | null;
    revisionNo?: string | null;
    fromMs?: number | null;
    toMs?: number | null;
    limit?: number;
  } = {},
): Promise<string[] | null> {
  const q = query.trim();
  if (!q) return null;
  const client = getSearchClient('query');
  if (!client || !searchCircuitBreaker.canRequest()) return null;
  if (await hasPendingOutbox('drawing')) return null;

  try {
    const filter = drawingsVisibilityFilter(actor, opts);
    const res = await client.index(SEARCH_INDEXES.drawings).search<{ id: string }>(q, {
      filter,
      limit: opts.limit ?? 500,
      attributesToRetrieve: ['id'],
    });
    searchCircuitBreaker.recordSuccess();
    return res.hits.map((h) => h.id);
  } catch (error) {
    if (!isIndexMissingError(error)) {
      searchCircuitBreaker.recordFailure();
    }
    return null;
  }
}

export async function searchDrawingRequestIdsViaMeili(
  actor: Identity,
  query: string,
  opts: {
    scope?: RequestScope | 'discovery';
    status?: string | null;
    limit?: number;
  } = {},
): Promise<string[] | null> {
  const q = query.trim();
  if (!q) return null;
  const client = getSearchClient('query');
  if (!client || !searchCircuitBreaker.canRequest()) return null;
  if (await hasPendingOutbox('request')) return null;

  try {
    const filter = drawingRequestsVisibilityFilter(actor, opts);
    const res = await client.index(SEARCH_INDEXES.drawingRequests).search<{ id: string }>(q, {
      filter: filter ?? undefined,
      limit: opts.limit ?? 500,
      attributesToRetrieve: ['id'],
    });
    searchCircuitBreaker.recordSuccess();
    return res.hits.map((h) => h.id);
  } catch (error) {
    if (!isIndexMissingError(error)) {
      searchCircuitBreaker.recordFailure();
    }
    return null;
  }
}
