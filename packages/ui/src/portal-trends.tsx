'use client';
import { useEffect, useRef, useState } from 'react';
import {
  bagAgeScaleDays,
  formatPercent,
  type Identity,
  type PortalHealth,
  type PortalTrend,
} from '@plant/contracts';
import type { PortalCatalogApp } from './portal-app-card';
import { Select } from './fields';
import { FilterChipRow } from './filter-chip-row';
import { Icon } from './icon';
import { LineChart } from './line-chart';
import { countScale } from './chart-scale';
import {
  getFreshCachedTrend,
  resolveTrendDisplay,
  type CachedTrend,
  type TrendState,
} from './portal-trends-cache';

const descriptions = {
  'bag-filter': 'Rata-rata umur bag per bulan',
  consumables: 'Pergerakan material · 12 minggu terakhir',
  drawings: 'Released Drawing per kuartal',
  'compressed-air': 'Kepatuhan inspeksi harian',
} as const;
const trendColors = ['var(--line-focus)', 'var(--line-mean)'];
const monthLabel = new Intl.DateTimeFormat('id-ID', { month: 'short', timeZone: 'UTC' });
const dayLabel = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const num = (n: number | null | undefined) =>
  n == null ? '—' : n.toLocaleString('id-ID', { maximumFractionDigits: 1 });
const total = (values: (number | null)[]) => values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
const dateOf = (date: string) => new Date(`${date}T00:00:00Z`);

function TrendMetric({
  label,
  value,
  suffix,
  tone,
  color,
}: {
  label: string;
  value: string;
  suffix?: string;
  tone?: 'warning';
  color?: string;
}) {
  return (
    <div className="portal-trend-metric">
      <span>
        {color && <i style={{ background: color }} />}
        {label}
      </span>
      <strong className="tabular-nums" data-tone={tone} style={color ? { color } : undefined}>
        {value}
        {suffix && <small>{suffix}</small>}
      </strong>
    </div>
  );
}

function PortalColumns({
  data,
  series,
  quarterly,
}: {
  data: PortalTrend;
  series: PortalTrend['series'];
  quarterly: boolean;
}) {
  const labels = data.dates.map((date, i) => (quarterly ? `Q${i + 1}` : String(dateOf(date).getUTCDate())));
  const totals = data.dates.map((_, i) => series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0));
  const hasAnyData = data.dates.length > 0 && series.some((s) => s.values.some((v) => v !== null));
  const [selected, setSelected] = useState<number | null>(null);
  const active = Math.min(selected ?? labels.length - 1, labels.length - 1);
  const scale =
    !quarterly && data.capacity
      ? { maximum: data.capacity, ticks: [...new Set([data.capacity, Math.floor(data.capacity / 2), 0])] }
      : countScale(Math.max(0, ...totals));
  const details = (i: number) => series.map((s) => `${s.label}: ${num(s.values[i])} ${data.unit}`).join(', ');
  return (
    <div className="portal-column-chart">
      <div className="portal-column-plot">
        <div className="portal-column-grid" aria-hidden="true">
          {scale.ticks.map((tick) => (
            <span key={tick} style={{ top: `${(1 - tick / scale.maximum) * 100}%` }}>
              <small>{num(tick)}</small>
            </span>
          ))}
        </div>
        {hasAnyData ? (
          <div
            className="portal-column-bars"
            role="group"
            aria-label={quarterly ? 'Released Drawing per kuartal' : 'Jumlah area yang diinspeksi per hari'}
            onMouseLeave={() => setSelected(null)}
          >
            {labels.map((label, i) => {
              const hasData = series.some((s) => s.values[i] !== null);
              return (
                <button
                  type="button"
                  className="portal-column-slot"
                  key={data.dates[i]}
                  aria-pressed={active === i}
                  aria-label={`${quarterly ? label : dayLabel.format(dateOf(data.dates[i]))}, ${details(i)}`}
                  title={`${quarterly ? label : dayLabel.format(dateOf(data.dates[i]))}: ${details(i)}`}
                  onClick={() => setSelected(i)}
                  onFocus={() => setSelected(i)}
                  onPointerEnter={(event) => {
                    if (event.pointerType === 'mouse') setSelected(i);
                  }}
                >
                  <span className="portal-column-stack" aria-hidden="true">
                    {hasData && totals[i] === 0 ? (
                      <i
                        className="portal-column-zero"
                        data-tone={!quarterly && i === labels.length - 1 ? 'warning' : undefined}
                      />
                    ) : (
                      series.map(
                        (s) =>
                          (s.values[i] ?? 0) > 0 && (
                            <i
                              key={s.key}
                              style={{
                                height: `${(s.values[i]! / scale.maximum) * 100}%`,
                                background: s.key === 'legacy' ? 'var(--series-1)' : 'var(--line-focus)',
                              }}
                            />
                          ),
                      )
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <span className="line-empty">Belum ada data pada rentang ini</span>
        )}
      </div>
      <div className="portal-column-labels" aria-hidden="true">
        {labels.map((label, i) => (
          <span key={data.dates[i]}>{label}</span>
        ))}
      </div>
      <div className="portal-column-readout" role="status">
        {active >= 0 && hasAnyData
          ? `${quarterly ? labels[active] : dayLabel.format(dateOf(data.dates[active]))} · ${details(active)}`
          : 'Belum ada data pada rentang ini'}
      </div>
    </div>
  );
}

function TrendVisualization({
  data,
  appId,
  unit,
  range,
  showLegacy,
  stockFilter,
  compressedAirHealth,
}: {
  data: PortalTrend;
  appId: string;
  unit: string;
  range: string;
  showLegacy: boolean;
  stockFilter: 'all' | 'picklist' | 'consume';
  compressedAirHealth?: PortalHealth;
}) {
  const isBag = appId === 'bag-filter';
  const isDrawing = appId === 'drawings';
  const isCas = appId === 'compressed-air';
  const series = data.series.filter(
    (s) =>
      !(isDrawing && !showLegacy && s.key === 'legacy') &&
      !(appId === 'consumables' && stockFilter !== 'all' && s.key !== stockFilter),
  );
  const last = data.dates.length - 1;
  const ageValues = data.series[0]?.values ?? [];
  const latestAge = ageValues[last];
  const firstAge = ageValues.find((value) => value !== null);
  const change = latestAge != null && firstAge != null ? latestAge - firstAge : null;
  const critical = data.bagAge?.critical;
  const recorded = data.bagAge?.recorded;
  const legacyCount = total(data.series.find((s) => s.key === 'legacy')?.values ?? []);
  const releaseTotal = series.reduce((sum, s) => sum + total(s.values), 0);
  const capacity = data.capacity ?? 0;
  const inspectionValues = data.series[0]?.values ?? [];
  const recordedDays = inspectionValues.filter((v): v is number => v !== null);
  const latestInspection = inspectionValues[last];
  const inspectionPercent = capacity && latestInspection != null ? (latestInspection / capacity) * 100 : null;
  const average =
    capacity && recordedDays.length ? (total(recordedDays) / (capacity * recordedDays.length)) * 100 : null;
  const unknown = compressedAirHealth?.metrics.find((m) => m.label === 'Unknown')?.value;
  const reference = isBag
    ? {
        label: 'Batas umur',
        values: data.dates.map(() => bagAgeScaleDays),
        color: 'var(--warningText)',
      }
    : undefined;
  const chartKey = `${appId}:${unit}:${range}:${stockFilter}:${showLegacy}:${data.dates[0] ?? ''}:${data.dates[last] ?? ''}`;
  return (
    <div className="portal-trend-body">
      <div className="portal-trend-chart">
        {isDrawing || isCas ? (
          <PortalColumns key={chartKey} data={data} series={series} quarterly={isDrawing} />
        ) : (
          <LineChart
            key={chartKey}
            dates={data.dates}
            series={series.map((s) => ({
              ...s,
              color: s.key === 'consume' ? trendColors[1] : trendColors[0],
            }))}
            unit={data.unit}
            label={descriptions[appId as keyof typeof descriptions]}
            reference={reference}
            compact
            fill={isBag}
            dateLabel={isBag ? (d) => monthLabel.format(dateOf(d)) : (d) => dayLabel.format(dateOf(d))}
            empty="Belum ada data pada rentang ini"
          />
        )}
      </div>
      <aside className="portal-trend-summary" aria-label="Ringkasan tren">
        {isBag ? (
          <>
            <TrendMetric
              label={`${unit || 'Semua unit'} · Rata-rata umur`}
              value={num(latestAge)}
              suffix="hari"
            />
            <TrendMetric
              label={`Bag ≥ ${num(bagAgeScaleDays)} hari`}
              value={num(critical)}
              suffix={recorded ? `(${formatPercent(((critical ?? 0) / recorded) * 100)})` : undefined}
              tone={critical ? 'warning' : undefined}
            />
            <p>
              {change == null
                ? 'Belum ada data umur bag'
                : `${change > 0 ? '+' : ''}${num(change)} hari vs awal data periode`}
            </p>
          </>
        ) : isDrawing ? (
          <>
            <TrendMetric
              label={`Total terbit (${data.dates[0]?.slice(0, 4) ?? '—'})`}
              value={num(releaseTotal)}
              suffix="drawing"
            />
            <p>
              {legacyCount
                ? showLegacy
                  ? `${num(legacyCount)} Legacy Drawing termasuk dalam total`
                  : `${num(legacyCount)} Legacy Drawing disembunyikan`
                : 'Belum ada Legacy Drawing pada tahun ini'}
            </p>
          </>
        ) : isCas ? (
          <>
            <TrendMetric
              label={`Hari ini (${last >= 0 ? dayLabel.format(dateOf(data.dates[last])) : '—'})`}
              value={inspectionPercent == null ? '—' : formatPercent(inspectionPercent)}
              tone={inspectionPercent != null && inspectionPercent < 100 ? 'warning' : undefined}
            />
            {typeof unknown === 'number' && (
              <span className="portal-trend-note">{num(unknown)} kompresor Unknown</span>
            )}
            <TrendMetric label="Rata-rata 14 hari" value={average == null ? '—' : formatPercent(average)} />
          </>
        ) : (
          <>
            {series.map((s) => (
              <TrendMetric
                key={s.key}
                label={`Total ${s.label}`}
                value={num(total(s.values))}
                suffix={data.unit}
                color={s.key === 'consume' ? trendColors[1] : trendColors[0]}
              />
            ))}
            <p>Ruang stok R22 · 12 minggu terakhir</p>
          </>
        )}
      </aside>
    </div>
  );
}

function TrendSkeleton({ label }: { label: string }) {
  return (
    <div className="portal-trend-body portal-trend-skeleton-grid" role="status" aria-label={label}>
      <div className="portal-trend-chart">
        <div className="skeleton portal-trend-skeleton-plot" />
        <div className="skeleton portal-trend-skeleton-axis" />
        <div className="skeleton portal-trend-skeleton-readout" />
      </div>
      <aside className="portal-trend-summary" aria-hidden="true">
        <div className="portal-trend-skeleton-metric">
          <span className="skeleton portal-trend-skeleton-label" />
          <span className="skeleton portal-trend-skeleton-value" />
        </div>
        <div className="portal-trend-skeleton-metric">
          <span className="skeleton portal-trend-skeleton-label" />
          <span className="skeleton portal-trend-skeleton-value" />
        </div>
        <span className="skeleton portal-trend-skeleton-note" />
      </aside>
    </div>
  );
}

export function PortalTrends({
  apps,
  identity,
  compressedAirHealth,
}: {
  apps: readonly PortalCatalogApp[];
  identity: Identity;
  compressedAirHealth?: PortalHealth;
}) {
  const available = apps.filter((app) => app.path && app.id in descriptions);
  const units = identity.grants.find((grant) => grant.appId === 'bag-filter')?.equipment ?? [];
  const [selected, setSelected] = useState(available[0]?.id);
  const [unit, setUnit] = useState<string>(units[0] ?? '');
  const [range, setRange] = useState('12');
  const [showLegacy, setShowLegacy] = useState(false);
  const [stockFilter, setStockFilter] = useState<'all' | 'picklist' | 'consume'>('all');
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ url: string; state: TrendState } | null>(null);
  const cache = useRef(new Map<string, CachedTrend>());
  const lastByApp = useRef(new Map<string, PortalTrend>());
  const active = available.find((app) => app.id === selected) ?? available[0];
  const activeId = active?.id ?? '';
  const isBag = activeId === 'bag-filter';
  const query = isBag ? `?${new URLSearchParams({ metric: 'age', ...(unit ? { unit } : {}), range })}` : '';
  const url = active ? `${active.path}/api/portal-trend${query}` : '';
  const cached = url ? getFreshCachedTrend(cache.current, url) : null;
  const { data, error, isRefreshing } = resolveTrendDisplay({
    url,
    appId: activeId,
    cached,
    fetched: result,
    previousByApp: lastByApp.current,
  });

  useEffect(() => {
    if (!url || !activeId) return;
    const fresh = getFreshCachedTrend(cache.current, url);
    if (fresh) {
      lastByApp.current.set(activeId, fresh);
      return;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error('Waktu muat tren habis')), 8000);
    let cancelled = false;
    const start = setTimeout(
      () =>
        void fetch(url, { cache: 'no-store', signal: controller.signal })
          .then(async (res) => {
            const body = await res.json();
            if (!res.ok || !body || !Array.isArray(body.dates) || !Array.isArray(body.series))
              throw new Error(body?.error || 'Tren belum dapat dimuat');
            if (cancelled || controller.signal.aborted) return;
            const trend = body as PortalTrend;
            cache.current.set(url, { data: trend, fetchedAt: Date.now() });
            lastByApp.current.set(activeId, trend);
            setResult({ url, state: { data: trend } });
          })
          .catch((fetchError: unknown) => {
            if (cancelled) return;
            const reason = controller.signal.aborted ? controller.signal.reason : fetchError;
            setResult({
              url,
              state: {
                error:
                  reason instanceof Error && !(reason instanceof SyntaxError)
                    ? reason.message
                    : 'Tren belum dapat dimuat',
              },
            });
          })
          .finally(() => clearTimeout(timeout)),
      0,
    );
    return () => {
      cancelled = true;
      controller.abort();
      clearTimeout(start);
      clearTimeout(timeout);
    };
  }, [url, activeId, retry]);
  if (!active) return null;
  const handleRetry = () => {
    cache.current.delete(url);
    setResult((prev) => (prev?.url === url ? null : prev));
    setRetry((n) => n + 1);
  };
  return (
    <section className="panel portal-trends" aria-label="Tren operasional">
      <div className="portal-trend-heading">
        <div>
          <h2>Tren operasional</h2>
          <p className="muted">Analitik performa per modul</p>
        </div>
        <FilterChipRow
          label="Tab tren operasional"
          className="portal-trend-tabs"
          chipClassName="portal-filter-chip"
          options={available.map((app) => ({
            value: app.id,
            label: app.id === 'compressed-air' ? 'Compressed Air' : app.name,
          }))}
          value={active.id}
          onChange={setSelected}
        />
      </div>
      <div className="portal-trend-toolbar">
        {isBag ? (
          <>
            <FilterChipRow
              label="Unit Bag Filter"
              className="portal-trend-units"
              chipClassName="portal-filter-chip portal-trend-choice"
              options={[
                { value: '', label: 'Semua unit' },
                ...units.map((code) => ({ value: code, label: code })),
              ]}
              value={unit}
              onChange={setUnit}
            />
            <div className="portal-trend-range">
              <Select
                aria-label="Rentang waktu"
                searchable={false}
                value={range}
                onChange={(event) => setRange(event.target.value)}
              >
                {[3, 6, 12].map((count) => (
                  <option key={count} value={count}>
                    {count} bulan
                  </option>
                ))}
              </Select>
            </div>
          </>
        ) : active.id === 'consumables' ? (
          <>
            <FilterChipRow
              label="Filter pergerakan material"
              className="portal-trend-units"
              chipClassName="portal-filter-chip portal-trend-choice"
              options={[
                { value: 'all', label: 'Semua' },
                { value: 'picklist', label: 'Picklist' },
                { value: 'consume', label: 'Consume' },
              ]}
              value={stockFilter}
              onChange={setStockFilter}
            />
            <p className="muted portal-trend-toolbar-meta">Dokumen · 12 minggu terakhir</p>
          </>
        ) : active.id === 'drawings' ? (
          <>
            <label className="portal-legacy-toggle">
              <input
                type="checkbox"
                checked={showLegacy}
                onChange={(event) => setShowLegacy(event.target.checked)}
              />
              Tampilkan Legacy Drawing
            </label>
            <p className="muted portal-trend-toolbar-meta">
              Released Drawing · Q1–Q4 {data?.dates[0]?.slice(0, 4)}
            </p>
          </>
        ) : (
          <>
            <p className="muted">
              Kepatuhan inspeksi harian{data?.capacity ? ` (dari ${num(data.capacity)} area)` : ''}
            </p>
            <p className="muted portal-trend-toolbar-meta">14 hari terakhir</p>
          </>
        )}
      </div>
      <div
        className="portal-trend-stage"
        data-refreshing={isRefreshing ? 'true' : undefined}
        aria-busy={isRefreshing || (!data && !error) ? true : undefined}
      >
        {error ? (
          <div className="portal-trend-error" role="alert">
            <p className="muted">{error}</p>
            <button type="button" className="secondary small" onClick={handleRetry}>
              <Icon name="rotate" />
              Muat ulang
            </button>
          </div>
        ) : data ? (
          <div key={active.id} className="portal-trend-fade">
            <TrendVisualization
              data={data}
              appId={active.id}
              unit={unit}
              range={range}
              showLegacy={showLegacy}
              stockFilter={stockFilter}
              compressedAirHealth={compressedAirHealth}
            />
          </div>
        ) : (
          <TrendSkeleton label={`Memuat tren ${active.name}`} />
        )}
      </div>
    </section>
  );
}
