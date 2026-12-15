import { AppError } from '@plant/contracts';
import { ALL_SEARCH_INDEXES, getSearchClient, type SearchIndexName } from '@plant/search-core';
import { failure, readJson, verifyOrigin } from '@plant/server';
import { requirePortalAdmin } from '../helpers';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    verifyOrigin(request);
    await requirePortalAdmin(request);
    const body = await readJson(request, 16_000);
    const index = body.index;
    if (typeof index !== 'string' || !(ALL_SEARCH_INDEXES as readonly string[]).includes(index)) {
      throw new AppError(400, 'Indeks pencarian tidak valid.');
    }
    const q = typeof body.q === 'string' ? body.q.trim() : '';
    if (!q || q.length > 200) {
      throw new AppError(400, 'Kata kunci uji wajib 1–200 karakter.');
    }
    const client = getSearchClient('sync', undefined, 3000);
    if (!client) {
      throw new AppError(503, 'Meilisearch tidak aktif atau belum dikonfigurasi.');
    }

    try {
      const res = await client.index(index as SearchIndexName).search(q, { limit: 5 });
      return Response.json(
        {
          index,
          q,
          processingTimeMs: res.processingTimeMs,
          estimatedTotalHits: res.estimatedTotalHits ?? res.hits.length,
          hits: res.hits,
        },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    } catch {
      throw new AppError(503, 'Meilisearch sedang tidak dapat dijangkau atau indeks belum dibuat.');
    }
  } catch (e) {
    return failure(e);
  }
}
