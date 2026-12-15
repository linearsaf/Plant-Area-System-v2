import { AppError } from '@plant/contracts';
import { SEARCH_INDEXES, getSearchClient, searchCircuitBreaker } from '@plant/search-core';
import { apiIdentity, failure } from '@plant/server';
import { buildGlobalSearchQueries } from './helpers';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const actor = await apiIdentity(request);
    const raw = new URL(request.url).searchParams.get('q') || '';
    if (raw.length > 200) throw new AppError(400, 'Pencarian maksimal 200 karakter.');

    const q = raw.trim();
    if (q.length < 2) {
      return Response.json(
        { engine: 'meilisearch', materials: [], documents: [], drawings: [], requests: [] },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const queries = buildGlobalSearchQueries(actor, q);
    if (!queries.length) {
      return Response.json(
        { engine: 'meilisearch', materials: [], documents: [], drawings: [], requests: [] },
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
      for (const result of response.results) {
        byIndex.set(result.indexUid, result.hits as Array<Record<string, unknown>>);
      }

      return Response.json(
        {
          engine: 'meilisearch',
          materials: byIndex.get(SEARCH_INDEXES.materials) ?? [],
          documents: byIndex.get(SEARCH_INDEXES.stockDocuments) ?? [],
          drawings: (byIndex.get(SEARCH_INDEXES.drawings) ?? []).map((d) => ({
            ...d,
            number: d.number || null,
            title: d.title || null,
          })),
          requests: byIndex.get(SEARCH_INDEXES.drawingRequests) ?? [],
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
