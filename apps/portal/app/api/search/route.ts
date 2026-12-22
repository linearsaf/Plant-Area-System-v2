import { AppError } from '@plant/contracts';
import { getSearchClient, searchCircuitBreaker } from '@plant/search-core';
import { apiIdentity, failure } from '@plant/server';
import {
  buildGlobalSearchPlan,
  clampSearchLimit,
  parseGlobalSearchScope,
  type GlobalSearchQueryKind,
} from './helpers';

export const dynamic = 'force-dynamic';

const EMPTY_TOTALS = { materials: 0, masterMaterials: 0, documents: 0, drawings: 0, requests: 0 };

export async function GET(request: Request) {
  try {
    const actor = await apiIdentity(request);
    const params = new URL(request.url).searchParams;
    const raw = params.get('q') || '';
    if (raw.length > 200) throw new AppError(400, 'Pencarian maksimal 200 karakter.');
    const scope = parseGlobalSearchScope(params.get('scope'));
    const limit = clampSearchLimit(params.get('limit'), scope ? 15 : 8);

    const q = raw.trim();
    if (q.length < 2) {
      return Response.json(
        {
          engine: 'meilisearch',
          materials: [],
          masterMaterials: [],
          documents: [],
          drawings: [],
          requests: [],
          totals: EMPTY_TOTALS,
        },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const plan = buildGlobalSearchPlan(actor, q, { scope, limit });
    if (!plan.length) {
      return Response.json(
        {
          engine: 'meilisearch',
          materials: [],
          masterMaterials: [],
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
      const response = await client.multiSearch({ queries: plan.map((entry) => entry.query) });
      searchCircuitBreaker.recordSuccess();

      const byKind = new Map<GlobalSearchQueryKind, Array<Record<string, unknown>>>();
      const totalsByKind = new Map<GlobalSearchQueryKind, number>();
      for (let i = 0; i < plan.length; i += 1) {
        const result = response.results[i];
        if (!result) continue;
        const kind = plan[i].kind;
        const hits = result.hits as Array<Record<string, unknown>>;
        byKind.set(kind, hits);
        totalsByKind.set(
          kind,
          typeof result.estimatedTotalHits === 'number' ? result.estimatedTotalHits : hits.length,
        );
      }

      const materials = byKind.get('materials') ?? [];
      const masterMaterials = byKind.get('masterMaterials') ?? [];
      const documents = byKind.get('documents') ?? [];
      const drawings = (byKind.get('drawings') ?? []).map((d) => ({
        ...d,
        number: d.number || null,
        title: d.title || null,
        otherHacs: Array.isArray(d.otherHacs) ? d.otherHacs : [],
      }));
      const requests = byKind.get('requests') ?? [];

      return Response.json(
        {
          engine: 'meilisearch',
          materials,
          masterMaterials,
          documents,
          drawings,
          requests,
          totals: {
            materials: totalsByKind.get('materials') ?? materials.length,
            masterMaterials: totalsByKind.get('masterMaterials') ?? masterMaterials.length,
            documents: totalsByKind.get('documents') ?? documents.length,
            drawings: totalsByKind.get('drawings') ?? drawings.length,
            requests: totalsByKind.get('requests') ?? requests.length,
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
