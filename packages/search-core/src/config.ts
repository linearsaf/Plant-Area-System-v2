import { Meilisearch } from 'meilisearch';

export type SearchConfig = {
  url: string;
  apiKey: string;
};

export function searchOutboxInAppEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = env.SEARCH_OUTBOX_IN_APP?.trim().toLowerCase();
  if (!raw || raw === 'on') return true;
  if (raw === 'off') return false;
  throw Error('SEARCH_OUTBOX_IN_APP harus on atau off.');
}

export function readSearchConfig(env: NodeJS.ProcessEnv = process.env): SearchConfig | null {
  const rawUrl = env.MEILISEARCH_URL?.trim();
  if (!rawUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) return null;
  const url = rawUrl.replace(/\/+$/, '');
  const apiKey = (env.MEILISEARCH_MASTER_KEY || env.MEILISEARCH_API_KEY || '').trim();
  return { url, apiKey };
}

export type CircuitBreaker = {
  canRequest(): boolean;
  recordSuccess(): void;
  recordFailure(): void;
  snapshot(): { open: boolean; failures: number; openUntil: number };
};

export function createCircuitBreaker(options?: {
  threshold?: number;
  openMs?: number;
  now?: () => number;
}): CircuitBreaker {
  const threshold = options?.threshold ?? 3;
  const openMs = options?.openMs ?? 15_000;
  const now = options?.now ?? (() => Date.now());
  let failures = 0;
  let openUntil = 0;

  return {
    canRequest() {
      const t = now();
      if (openUntil > t) return false;
      if (openUntil > 0) {
        // Half-open probe allowed once window expires.
        openUntil = 0;
      }
      return true;
    },
    recordSuccess() {
      failures = 0;
      openUntil = 0;
    },
    recordFailure() {
      failures += 1;
      if (failures >= threshold) {
        openUntil = now() + openMs;
      }
    },
    snapshot() {
      const t = now();
      return {
        open: openUntil > t,
        failures,
        openUntil,
      };
    },
  };
}

export const searchCircuitBreaker = createCircuitBreaker({ threshold: 3, openMs: 15_000 });

const clientCache = new Map<string, Meilisearch>();

export function getSearchClient(
  kind: 'query' | 'sync',
  config: SearchConfig | null = readSearchConfig(),
  timeoutMs?: number,
): Meilisearch | null {
  if (!config) return null;
  const effectiveTimeout = timeoutMs ?? (kind === 'query' ? 800 : 10_000);
  const key = `${kind}:${config.url}:${config.apiKey}:${effectiveTimeout}`;
  let client = clientCache.get(key);
  if (!client) {
    client = new Meilisearch({
      host: config.url,
      apiKey: config.apiKey || undefined,
      timeout: effectiveTimeout,
      defaultWaitOptions:
        kind === 'sync' ? { timeout: 60_000, interval: 150 } : { timeout: 5_000, interval: 50 },
    });
    clientCache.set(key, client);
  }
  return client;
}
