import {
  ALL_SEARCH_INDEXES,
  getSearchClient,
  readSearchConfig,
  searchCircuitBreaker,
} from '@plant/search-core';
import { failure } from '@plant/server';
import { callInternalService, fetchStoredSettings, requirePortalAdmin } from '../helpers';

export const dynamic = 'force-dynamic';

type OutboxStats = { pending: number; failed: number; oldestCreatedAt: string | null };

export async function GET(request: Request) {
  try {
    await requirePortalAdmin(request);
    const config = readSearchConfig();
    const client = config ? getSearchClient('sync', config, 2500) : null;

    const [stored, consumablesOutbox, drawingsOutbox] = await Promise.all([
      fetchStoredSettings(),
      callInternalService<OutboxStats>('consumables', '/consumables/internal/search/outbox-stats', {
        timeoutMs: 3000,
      }).catch(() => ({ pending: -1, failed: 0, oldestCreatedAt: null })),
      callInternalService<OutboxStats>('drawings', '/drawings/internal/search/outbox-stats', {
        timeoutMs: 3000,
      }).catch(() => ({ pending: -1, failed: 0, oldestCreatedAt: null })),
    ]);

    let engineMode: 'active' | 'fallback' | 'disabled' = config ? 'fallback' : 'disabled';
    let version: string | null = null;
    let databaseSize = 0;
    let activeTasks = 0;
    let failedTasks = 0;
    const indexes: Record<string, { numberOfDocuments: number; isIndexing: boolean }> = {};
    for (const name of ALL_SEARCH_INDEXES) {
      indexes[name] = { numberOfDocuments: 0, isIndexing: false };
    }

    if (client) {
      try {
        const [ver, stats, running, failed] = await Promise.all([
          client.getVersion(),
          client.getStats(),
          client.tasks.getTasks({ statuses: ['enqueued', 'processing'], limit: 1 }),
          client.tasks.getTasks({ statuses: ['failed'], limit: 1 }),
        ]);
        engineMode = 'active';
        version = ver.pkgVersion;
        databaseSize = stats.databaseSize;
        activeTasks = running.total ?? 0;
        failedTasks = failed.total ?? 0;
        for (const name of ALL_SEARCH_INDEXES) {
          const entry = stats.indexes[name];
          if (entry) {
            indexes[name] = {
              numberOfDocuments: entry.numberOfDocuments,
              isIndexing: entry.isIndexing,
            };
          }
        }
      } catch {
        engineMode = 'fallback';
      }
    }

    return Response.json(
      {
        engineMode,
        circuitOpen: searchCircuitBreaker.snapshot().open,
        meilisearch: {
          version,
          databaseSize,
          activeTasks,
          failedTasks,
          indexes,
        },
        outbox: {
          consumables: consumablesOutbox,
          drawings: drawingsOutbox,
        },
        settings: stored,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (e) {
    return failure(e);
  }
}
