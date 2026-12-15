import { pathToFileURL } from 'node:url';
import { closeAuthDb, getSearchSettings, type StoredSearchSettings } from '@plant/auth-core';
import {
  closeConsumablesDb,
  consumablesOutboxStats,
  reindexConsumablesSearch,
} from '@plant/consumables-core';
import { closeDrawingsDb, drawingsOutboxStats, reindexDrawingsSearch } from '@plant/drawings-core';
import { defaultSearchSettings, getSearchClient, readSearchConfig } from '@plant/search-core';

export type ReindexTarget = 'all' | 'consumables' | 'drawings';

export interface ParsedReindexArgs {
  mode: 'reindex' | 'status';
  target: ReindexTarget;
}

function normalizeTarget(raw: string): ReindexTarget {
  if (raw === 'all' || raw === 'consumables' || raw === 'drawings') return raw;
  throw new Error(`Target reindex tidak valid: ${raw}. Gunakan all, consumables, atau drawings.`);
}

export function parseReindexArgs(argv: string[]): ParsedReindexArgs {
  let mode: 'reindex' | 'status' = 'reindex';
  let target: ReindexTarget = 'all';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--status' || arg === 'status') {
      mode = 'status';
    } else if (arg === '--target') {
      const next = argv[i + 1];
      if (!next) throw new Error('Target reindex tidak valid: nilai --target kosong.');
      target = normalizeTarget(next);
      i += 1;
    } else if (arg.startsWith('--target=')) {
      target = normalizeTarget(arg.slice('--target='.length));
    } else if (arg === '--') {
      continue;
    } else {
      throw new Error(`Argumen tidak dikenali: ${arg}`);
    }
  }

  return { mode, target };
}

function fallbackStoredSettings(): StoredSearchSettings {
  return {
    config: defaultSearchSettings(),
    version: 0,
    updatedAt: null,
    updatedByName: null,
  };
}

async function resolveSettings(): Promise<StoredSearchSettings> {
  if (!process.env.AUTH_DATABASE_URL) return fallbackStoredSettings();
  return getSearchSettings();
}

async function runStatus(target: ReindexTarget) {
  const searchConfig = readSearchConfig();
  const client = getSearchClient('sync', searchConfig);
  if (!searchConfig || !client) {
    console.log(
      JSON.stringify(
        { enabled: false, healthy: false, message: 'Meilisearch tidak dikonfigurasi.' },
        null,
        2,
      ),
    );
    return;
  }

  const [healthy, stats, settings, consumablesOutbox, drawingsOutbox] = await Promise.all([
    client.isHealthy().catch(() => false),
    client.getStats().catch(() => null),
    resolveSettings().catch(() => fallbackStoredSettings()),
    (target === 'all' || target === 'consumables') && process.env.CONSUMABLES_DATABASE_URL
      ? consumablesOutboxStats().catch((error) => ({ error: String(error) }))
      : Promise.resolve(null),
    (target === 'all' || target === 'drawings') && process.env.DRAWINGS_DATABASE_URL
      ? drawingsOutboxStats().catch((error) => ({ error: String(error) }))
      : Promise.resolve(null),
  ]);

  console.log(
    JSON.stringify(
      {
        enabled: true,
        url: searchConfig.url,
        healthy,
        settingsVersion: settings.version,
        settingsUpdatedAt: settings.updatedAt,
        databaseSize: stats?.databaseSize ?? null,
        usedDatabaseSize: stats?.usedDatabaseSize ?? null,
        indexes: stats?.indexes ?? {},
        outbox: {
          consumables: consumablesOutbox,
          drawings: drawingsOutbox,
        },
      },
      null,
      2,
    ),
  );

  if (!healthy) process.exitCode = 1;
}

async function runReindex(target: ReindexTarget) {
  const searchConfig = readSearchConfig();
  const client = getSearchClient('sync', searchConfig);
  if (!searchConfig || !client) {
    throw new Error('MEILISEARCH_URL dan MEILISEARCH_MASTER_KEY wajib dikonfigurasi untuk reindex.');
  }

  const healthy = await client.isHealthy().catch(() => false);
  if (!healthy) {
    throw new Error(`Meilisearch tidak sehat di ${searchConfig.url}.`);
  }

  const stored = await resolveSettings();
  const startedAt = Date.now();
  const results: Record<string, unknown> = {};

  if (target === 'all' || target === 'consumables') {
    if (!process.env.CONSUMABLES_DATABASE_URL) {
      throw new Error('CONSUMABLES_DATABASE_URL wajib dikonfigurasi untuk reindex consumables.');
    }
    results.consumables = await reindexConsumablesSearch({ target: 'all', config: stored.config });
  }

  if (target === 'all' || target === 'drawings') {
    if (!process.env.DRAWINGS_DATABASE_URL) {
      throw new Error('DRAWINGS_DATABASE_URL wajib dikonfigurasi untuk reindex drawings.');
    }
    results.drawings = await reindexDrawingsSearch({ target: 'all', config: stored.config });
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        target,
        durationMs: Date.now() - startedAt,
        results,
      },
      null,
      2,
    ),
  );
}

async function main() {
  const parsed = parseReindexArgs(process.argv.slice(2));
  try {
    if (parsed.mode === 'status') {
      await runStatus(parsed.target);
    } else {
      await runReindex(parsed.target);
    }
  } finally {
    await Promise.allSettled([closeAuthDb(), closeConsumablesDb(), closeDrawingsDb()]);
  }
}

const isEntrypoint = Boolean(process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href);

if (isEntrypoint) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
