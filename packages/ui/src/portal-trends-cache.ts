import type { PortalTrend } from '@plant/contracts';

export const PORTAL_TREND_STALE_MS = 5 * 60_000;

export type TrendState = { data: PortalTrend } | { error: string };
export type CachedTrend = { data: PortalTrend; fetchedAt: number };

export function getFreshCachedTrend(
  cache: ReadonlyMap<string, CachedTrend>,
  url: string,
  now = Date.now(),
  staleMs = PORTAL_TREND_STALE_MS,
): PortalTrend | null {
  const entry = cache.get(url);
  if (!entry) return null;
  if (now - entry.fetchedAt >= staleMs) return null;
  return entry.data;
}

export function resolveTrendDisplay({
  url,
  appId,
  cached,
  fetched,
  previousByApp,
}: {
  url: string;
  appId: string;
  cached: PortalTrend | null;
  fetched: { url: string; state: TrendState } | null;
  previousByApp: ReadonlyMap<string, PortalTrend>;
}): { data: PortalTrend | null; error: string | null; isRefreshing: boolean } {
  if (fetched?.url === url) {
    if ('data' in fetched.state) {
      return { data: fetched.state.data, error: null, isRefreshing: false };
    }
    return { data: null, error: fetched.state.error, isRefreshing: false };
  }
  if (cached) {
    return { data: cached, error: null, isRefreshing: false };
  }
  const previous = previousByApp.get(appId) ?? null;
  if (previous) {
    return { data: previous, error: null, isRefreshing: true };
  }
  return { data: null, error: null, isRefreshing: false };
}
