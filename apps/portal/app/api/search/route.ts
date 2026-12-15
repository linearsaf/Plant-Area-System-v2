import { AppError } from '@plant/contracts';
import { SEARCH_INDEXES, getSearchClient, searchCircuitBreaker } from '@plant/search-core';
import { apiIdentity, failure } from '@plant/server';
import { buildGlobalSearchQueries } from './helpers';

export const dynamic = 'force-dynamic';

const EMPTY_TOTALS = { materials: 0, documents: 0, drawings: 0, requests: 0 };

export async function GET(request: Request) {
  try {
    const actor = await apiIdentity(request);
    const raw = new URL(request.url).searchParams.get('q') || '';
    if (raw.length > 200) throw new AppError(400, 'Pencarian maksimal 200 karakter.');

    const q = raw.trim();
    if (q.length < 2) {
      return Response.json(
        {
          engine: 'meilisearch',
          materials: [],
          documents: [],
          drawings: [],
          requests: [],
          totals: EMPTY_TOTALS,
        },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const queries = buildGlobalSearchQueries(actor, q);
    if (!queries.length) {
      return Response.json(
        {
          engine: 'meilisearch',
          materials: [],
          documents: [],
          drawings: [],
          requests: [],
          totals: EMPTY_TOTALS,
        },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const client = getSearchClient('query');
    if (!client || !searchCircuitBreaker.canRequest()) {
      return Response.json({ engine: 'fallback' }, { headers: { 'Cache-Control': 'no-store' } });
    }

    try {
      const response = await client.multiSearch({ queries });
      searchCircuitBreaker.recordSuccess();

      const byIndex = new Map<string, Array<Record<string, unknown>>>();
      const totalsByIndex = new Map<string, number>();
      for (const result of response.results) {
        const hits = result.hits as Array<Record<string, unknown>>;
        byIndex.set(result.indexUid, hits);
        totalsByIndex.set(
          result.indexUid,
          typeof result.estimatedTotalHits === 'number' ? result.estimatedTotalHits : hits.length,
        );
      }

      const materials = byIndex.get(SEARCH_INDEXES.materials) ?? [];
      const documents = byIndex.get(SEARCH_INDEXES.stockDocuments) ?? [];
      const drawings = (byIndex.get(SEARCH_INDEXES.drawings) ?? []).map((d) => ({
        ...d,
        number: d.number || null,
        title: d.title || null,
        otherHacs: Array.isArray(d.otherHacs) ? d.otherHacs : [],
      }));
      const requests = byIndex.get(SEARCH_INDEXES.drawingRequests) ?? [];

      return Response.json(
        {
          engine: 'meilisearch',
          materials,
          documents,
          drawings,
          requests,
          totals: {
            materials: totalsByIndex.get(SEARCH_INDEXES.materials) ?? materials.length,
            documents: totalsByIndex.get(SEARCH_INDEXES.stockDocuments) ?? documents.length,
            drawings: totalsByIndex.get(SEARCH_INDEXES.drawings) ?? drawings.length,
            requests: totalsByIndex.get(SEARCH_INDEXES.drawingRequests) ?? requests.length,
          },
        },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    } catch {
      searchCircuitBreaker.recordFailure();
      return Response.json({ engine: 'fallback' }, { headers: { 'Cache-Control': 'no-store' } });
    }
  } catch (e) {
    return failure(e);
  }
}
