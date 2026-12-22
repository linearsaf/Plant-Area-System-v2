import { inArray, lte, sql, type SQL } from 'drizzle-orm';
import { AppError, type Identity } from '@plant/contracts';
import {
  SEARCH_INDEXES,
  consumablesDocumentFilter,
  consumablesMaterialFilter,
  createOutboxFlusher,
  decodeSearchCursor,
  defaultSearchSettings,
  encodeSearchCursor,
  getSearchClient,
  readSearchConfig,
  reindexAtomic,
  searchCircuitBreaker,
  searchOutboxInAppEnabled,
  type SearchSettingsConfig,
} from '@plant/search-core';
import { postgresResultRows } from '@plant/server/postgres';
import { getConsumablesDb, getConsumablesPool } from './database';
import { documents, inventory, locations, materials, searchOutbox } from './postgres-schema';
import { R22_ROOM_ID } from './room';

export type MaterialSearchDoc = {
  id: string;
  mmid: string;
  commonName: string;
  aliases: string;
  description: string;
  category: string;
  rack: string;
  active: boolean;
  critical: boolean;
  inStock: boolean;
  inventoryActive: boolean;
};

export type StockDocumentSearchDoc = {
  id: string;
  number: string;
  type: string;
  locationId: string;
  hec: string;
  wo: string;
  reservationNo: string;
  costCenter: string;
  requesterName: string;
  actorName: string;
  note: string;
  lineCount: number;
  createdAtMs: number;
};

export type ConsumablesOutboxItem = {
  entityType: 'material' | 'document';
  entityId: string;
  op: 'upsert' | 'delete';
};

export function toMaterialSearchDoc(row: {
  id: string;
  mmid: string;
  commonName: string;
  aliases: string;
  description: string;
  category: string;
  rack: string | null;
  active: boolean;
  critical: boolean;
  inStock: boolean;
  inventoryActive: boolean;
}): MaterialSearchDoc {
  return {
    id: row.id,
    mmid: row.mmid,
    commonName: row.commonName,
    aliases: row.aliases,
    description: row.description,
    category: row.category,
    rack: row.rack ?? '',
    active: row.active,
    critical: row.critical,
    inStock: row.inStock,
    inventoryActive: row.inventoryActive,
  };
}

export function toStockDocumentSearchDoc(row: {
  id: string;
  number: string;
  type: string;
  locationId: string;
  hec: string;
  wo: string;
  reservationNo: string;
  costCenter: string;
  requesterName: string;
  actorName: string;
  note: string;
  lineCount: number;
  createdAt: Date;
}): StockDocumentSearchDoc {
  return {
    id: row.id,
    number: row.number,
    type: row.type,
    locationId: row.locationId,
    hec: row.hec,
    wo: row.wo,
    reservationNo: row.reservationNo,
    costCenter: row.costCenter,
    requesterName: row.requesterName,
    actorName: row.actorName,
    note: row.note,
    lineCount: row.lineCount,
    createdAtMs: row.createdAt.getTime(),
  };
}

type DbExecutor = Pick<ReturnType<typeof getConsumablesDb>, 'insert' | 'execute'>;

export async function enqueueConsumablesSearch(
  tx: DbExecutor,
  items: readonly ConsumablesOutboxItem[],
): Promise<void> {
  if (!items.length) return;
  const deduped = new Map<string, ConsumablesOutboxItem>();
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

async function fetchMaterialDocs(ids?: readonly string[]): Promise<MaterialSearchDoc[]> {
  if (ids && !ids.length) return [];
  const filter = ids?.length
    ? sql`WHERE m.id IN (${sql.join(
        ids.map((id) => sql`${id}`),
        sql`,`,
      )})`
    : sql``;
  const rows = postgresResultRows(
    await getConsumablesDb().execute(sql`
      SELECT m.id, m.mmid, m.common_name AS "commonName", m.aliases, m.description, m.category,
        COALESCE(i.rack, '') AS rack, m.active, m.critical,
        (i.id IS NOT NULL) AS "inStock",
        COALESCE(i.active AND m.active AND l.active, false) AS "inventoryActive"
      FROM materials m
      LEFT JOIN inventory i ON i.material_id = m.id AND i.location_id = ${R22_ROOM_ID}
      LEFT JOIN locations l ON l.id = i.location_id
      ${filter}
    `),
  ) as Array<Parameters<typeof toMaterialSearchDoc>[0]>;
  return rows.map(toMaterialSearchDoc);
}

async function fetchDocumentDocs(ids?: readonly string[]): Promise<StockDocumentSearchDoc[]> {
  if (ids && !ids.length) return [];
  const base = getConsumablesDb()
    .select({
      id: documents.id,
      number: documents.number,
      type: documents.type,
      locationId: documents.locationId,
      hec: documents.hec,
      wo: documents.wo,
      reservationNo: documents.reservationNo,
      costCenter: documents.costCenter,
      requesterName: documents.requesterName,
      actorName: documents.actorName,
      note: documents.note,
      lineCount: documents.lineCount,
      createdAt: documents.createdAt,
    })
    .from(documents);
  const rows = ids?.length ? await base.where(inArray(documents.id, [...ids])) : await base;
  return rows.map(toStockDocumentSearchDoc);
}

export const loadAllMaterialSearchDocs = () => fetchMaterialDocs();
export const loadAllStockDocumentSearchDocs = () => fetchDocumentDocs();

const flusher = createOutboxFlusher({
  domain: 'consumables',
  async claimBatch(limit) {
    if (!readSearchConfig()) return [];
    const rows = postgresResultRows(
      await getConsumablesDb().execute(sql`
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

    const materialLatest = new Map<string, 'upsert' | 'delete'>();
    const documentLatest = new Map<string, 'upsert' | 'delete'>();
    for (const row of batch) {
      const op = row.op === 'delete' ? 'delete' : 'upsert';
      if (row.entityType === 'material') materialLatest.set(row.entityId, op);
      else if (row.entityType === 'document') documentLatest.set(row.entityId, op);
    }

    const materialUpsertIds = [...materialLatest.entries()]
      .filter(([, op]) => op === 'upsert')
      .map(([id]) => id);
    const materialDeleteIds = [...materialLatest.entries()]
      .filter(([, op]) => op === 'delete')
      .map(([id]) => id);

    if (materialUpsertIds.length) {
      const docs = await fetchMaterialDocs(materialUpsertIds);
      const foundIds = new Set(docs.map((d) => d.id));
      for (const id of materialUpsertIds) {
        if (!foundIds.has(id)) materialDeleteIds.push(id);
      }
      if (docs.length) {
        await client.index(SEARCH_INDEXES.materials).addDocuments(docs).waitTask();
      }
    }
    if (materialDeleteIds.length) {
      await client.index(SEARCH_INDEXES.materials).deleteDocuments(materialDeleteIds).waitTask();
    }

    const docUpsertIds = [...documentLatest.entries()].filter(([, op]) => op === 'upsert').map(([id]) => id);
    const docDeleteIds = [...documentLatest.entries()].filter(([, op]) => op === 'delete').map(([id]) => id);

    if (docUpsertIds.length) {
      const docs = await fetchDocumentDocs(docUpsertIds);
      const foundIds = new Set(docs.map((d) => d.id));
      for (const id of docUpsertIds) {
        if (!foundIds.has(id)) docDeleteIds.push(id);
      }
      if (docs.length) {
        await client.index(SEARCH_INDEXES.stockDocuments).addDocuments(docs).waitTask();
      }
    }
    if (docDeleteIds.length) {
      await client.index(SEARCH_INDEXES.stockDocuments).deleteDocuments(docDeleteIds).waitTask();
    }
  },
  async deleteProcessed(ids) {
    if (!ids.length) return;
    await getConsumablesDb().delete(searchOutbox).where(inArray(searchOutbox.id, ids));
  },
  async markFailed(ids, backoffSeconds, errorMessage) {
    if (!ids.length) return;
    await getConsumablesDb().execute(sql`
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

export function scheduleConsumablesSearchFlush() {
  if (!readSearchConfig() || !searchOutboxInAppEnabled()) return;
  flusher.scheduleFlush();
}

export async function flushConsumablesSearchOutbox(): Promise<number> {
  if (!readSearchConfig()) return 0;
  return flusher.flushNow();
}

export async function consumablesOutboxStats(): Promise<{
  pending: number;
  failed: number;
  oldestCreatedAt: string | null;
}> {
  const [row] = postgresResultRows(
    await getConsumablesDb().execute(sql`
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

export async function reindexConsumablesSearch(options: {
  target?: 'all' | 'materials' | 'documents';
  config?: SearchSettingsConfig;
}): Promise<Record<string, number>> {
  const client = getSearchClient('sync');
  if (!client) throw new AppError(503, 'Meilisearch belum dikonfigurasi.');

  const target = options.target ?? 'all';
  const config = options.config ?? defaultSearchSettings();
  const lockId = 71845401;
  const conn = await getConsumablesPool().connect();
  try {
    const { rows } = await conn.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1) AS locked', [
      lockId,
    ]);
    if (!rows[0]?.locked) {
      throw new AppError(409, 'Reindex Consumables sedang berjalan. Tunggu hingga selesai.');
    }

    const snapshotAt = new Date();
    const counts: Record<string, number> = {};
    const prunedTypes: string[] = [];

    if (target === 'all' || target === 'materials') {
      const docs = await loadAllMaterialSearchDocs();
      const res = await reindexAtomic(client, SEARCH_INDEXES.materials, docs, config);
      counts[SEARCH_INDEXES.materials] = res.indexed;
      prunedTypes.push('material');
    }
    if (target === 'all' || target === 'documents') {
      const docs = await loadAllStockDocumentSearchDocs();
      const res = await reindexAtomic(client, SEARCH_INDEXES.stockDocuments, docs, config);
      counts[SEARCH_INDEXES.stockDocuments] = res.indexed;
      prunedTypes.push('document');
    }

    if (prunedTypes.length) {
      await getConsumablesDb()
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

async function hasPendingOutbox(entityType: 'material' | 'document'): Promise<boolean> {
  const rows = postgresResultRows(
    await getConsumablesDb().execute(
      sql`SELECT 1 FROM search_outbox WHERE entity_type = ${entityType} AND attempts = 0 AND created_at > NOW() - INTERVAL '30 seconds' LIMIT 1`,
    ),
  );
  return rows.length > 0;
}

export async function searchMaterialIdsViaMeili(
  query: string,
  opts: {
    includeInactive?: boolean;
    category?: string | null;
    inStockOnly?: boolean;
    masterOnly?: boolean;
    criticalOnly?: boolean;
    limit?: number;
  } = {},
): Promise<string[] | null> {
  const q = query.trim();
  if (!q) return null;
  const client = getSearchClient('query');
  if (!client || !searchCircuitBreaker.canRequest()) return null;
  if (await hasPendingOutbox('material')) return null;

  try {
    const filter = consumablesMaterialFilter(opts);
    const res = await client.index(SEARCH_INDEXES.materials).search<{ id: string }>(q, {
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

export async function searchDocumentIdsViaMeili(
  actor: Identity,
  query: string,
  opts: {
    type?: string | null;
    reservationNo?: string | null;
    fromMs?: number | null;
    toMs?: number | null;
    limit?: number;
  } = {},
): Promise<string[] | null> {
  const q = query.trim();
  if (!q) return null;
  const client = getSearchClient('query');
  if (!client || !searchCircuitBreaker.canRequest()) return null;
  if (await hasPendingOutbox('document')) return null;

  try {
    const filter = consumablesDocumentFilter(actor, opts);
    const res = await client.index(SEARCH_INDEXES.stockDocuments).search<{ id: string }>(q, {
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

export async function pageByRankedIds<T>(
  select: SQL,
  baseConditions: SQL[],
  idColumn: SQL,
  ids: readonly string[],
  params: URLSearchParams,
): Promise<{ items: T[]; nextCursor: string | null }> {
  const count = params.get('limit') ? Number(params.get('limit')) : 50;
  if (!Number.isInteger(count) || count < 1 || count > 50) throw new AppError(400, 'Limit harus 1–50.');
  if (!ids.length) return { items: [], nextCursor: null };

  const offset = decodeSearchCursor(params.get('cursor')) ?? 0;
  const idList = sql.join(
    ids.map((id) => sql`${id}`),
    sql`,`,
  );
  const conditions = [...baseConditions, sql`${idColumn} IN (${idList})`];
  const rows = postgresResultRows(
    await getConsumablesDb().execute(
      sql`${select} WHERE ${sql.join(conditions, sql` AND `)}
        ORDER BY array_position(ARRAY[${idList}]::text[], (${idColumn})::text) ASC
        LIMIT ${count + 1} OFFSET ${offset}`,
    ),
  ) as T[];
  const items = rows.slice(0, count);
  return {
    items,
    nextCursor: rows.length > count ? encodeSearchCursor(offset + count) : null,
  };
}
