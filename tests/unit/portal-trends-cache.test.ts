import assert from 'node:assert/strict';
import test from 'node:test';
import type { PortalTrend } from '@plant/contracts';
import {
  PORTAL_TREND_STALE_MS,
  getFreshCachedTrend,
  resolveTrendDisplay,
  type CachedTrend,
} from '../../packages/ui/src/portal-trends-cache';

const sampleTrend = (label: string): PortalTrend => ({
  unit: 'hari',
  dates: ['2026-10-01', '2026-11-01'],
  series: [{ key: 'age', label, values: [100, 120] }],
});

test('getFreshCachedTrend returns data within stale window and expires afterward', () => {
  const data = sampleTrend('A');
  const cache = new Map<string, CachedTrend>([['/bag-filter/api/portal-trend', { data, fetchedAt: 1000 }]]);
  assert.equal(
    getFreshCachedTrend(cache, '/bag-filter/api/portal-trend', 1000 + PORTAL_TREND_STALE_MS - 1),
    data,
  );
  assert.equal(
    getFreshCachedTrend(cache, '/bag-filter/api/portal-trend', 1000 + PORTAL_TREND_STALE_MS),
    null,
  );
  assert.equal(getFreshCachedTrend(cache, '/missing', 1000), null);
});

test('resolveTrendDisplay serves fresh cache synchronously without refreshing or skeleton', () => {
  const cached = sampleTrend('Cached');
  const view = resolveTrendDisplay({
    url: '/bag-filter/api/portal-trend?unit=561-BF1',
    appId: 'bag-filter',
    cached,
    fetched: null,
    previousByApp: new Map(),
  });
  assert.deepEqual(view, { data: cached, error: null, isRefreshing: false });
});

test('resolveTrendDisplay keeps previous data for same-tab filter switches and shows skeleton for uncached tabs', () => {
  const prevBag = sampleTrend('Prev Bag');
  const previousByApp = new Map<string, PortalTrend>([['bag-filter', prevBag]]);

  const sameTab = resolveTrendDisplay({
    url: '/bag-filter/api/portal-trend?unit=562-BF1',
    appId: 'bag-filter',
    cached: null,
    fetched: { url: '/bag-filter/api/portal-trend?unit=561-BF1', state: { data: prevBag } },
    previousByApp,
  });
  assert.deepEqual(sameTab, { data: prevBag, error: null, isRefreshing: true });

  const newTab = resolveTrendDisplay({
    url: '/drawings/api/portal-trend',
    appId: 'drawings',
    cached: null,
    fetched: { url: '/bag-filter/api/portal-trend?unit=561-BF1', state: { data: prevBag } },
    previousByApp,
  });
  assert.deepEqual(newTab, { data: null, error: null, isRefreshing: false });
});

test('resolveTrendDisplay surfaces matching fetch error cleanly', () => {
  const prevBag = sampleTrend('Prev Bag');
  const view = resolveTrendDisplay({
    url: '/bag-filter/api/portal-trend?unit=562-BF1',
    appId: 'bag-filter',
    cached: null,
    fetched: { url: '/bag-filter/api/portal-trend?unit=562-BF1', state: { error: 'API timeout' } },
    previousByApp: new Map([['bag-filter', prevBag]]),
  });
  assert.deepEqual(view, { data: null, error: 'API timeout', isRefreshing: false });
});
