'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  appCatalog,
  canCas,
  canConsume,
  canDraw,
  formatDate,
  formatPercent,
  formatRelativeWib,
  hasPermission,
  workspaceNavigation,
  type AppId,
  type Identity,
  type PortalAttentionItem,
  type PortalHealth,
  type PortalSummary,
} from '@plant/contracts';
import { Icon, type IconName } from './icon';
import { FilterChipRow } from './filter-chip-row';
import { PortalTrends } from './portal-trends';
import { buildPortalQuickActions } from './portal-quick-access';
import { useQuickSearch } from './workspace';

export type PortalCatalogApp = {
  id: AppId;
  icon: IconName;
  name: string;
  description: string;
  status: 'active' | 'planned';
  path?: string;
  portalSummary?: string;
};

type ActiveApp = PortalCatalogApp & { path: string; portalSummary: string };
export type PortalTestFixture = {
  catalog?: readonly PortalCatalogApp[];
  grants?: { appId: string; role: Identity['grants'][number]['role'] }[];
};

declare global {
  interface Window {
    __PORTAL_TEST_FIXTURE__?: PortalTestFixture;
  }
}

type AppSummaryState = {
  status: 'loading' | 'ready' | 'error';
  summary?: PortalSummary;
  error?: string;
};
type SummaryStates = Record<string, AppSummaryState>;
const loadingState: AppSummaryState = { status: 'loading' };
const number = (value: number) => value.toLocaleString('id-ID');
const metricValue = (value: number | string | null) =>
  value === null ? '—' : typeof value === 'number' ? number(value) : value;
function summaryCoverage(apps: readonly PortalCatalogApp[], states: SummaryStates) {
  const ready = apps.filter((app) => states[app.id]?.status === 'ready').length;
  const loading = apps.some((app) => (states[app.id] ?? loadingState).status === 'loading');
  return { ready, loading, partial: ready < apps.length };
}

function formatHealth(health: PortalHealth) {
  if (health.value === null || (health.format && !health.total)) return '—';
  if (health.format === 'percent') return formatPercent((health.value / health.total!) * 100);
  if (health.format === 'ratio') return `${number(health.value)}/${number(health.total!)}`;
  return number(health.value);
}

function HealthDetails({ health }: { health: PortalHealth }) {
  const segments = health.segments ?? [];
  const total = segments.reduce((sum, segment) => sum + segment.value, 0);
  return (
    <div className="portal-health-details">
      <div className="portal-health-primary">
        <span className="muted">{health.label}</span>
        <strong className="display-lg tabular-nums">{formatHealth(health)}</strong>
        <span className="fine tabular-nums">{health.caption}</span>
        {health.warning && (
          <span className="badge orange portal-health-warning">
            <Icon name="warning" />
            {health.warning}
          </span>
        )}
      </div>
      {segments.length > 0 && (
        <div className="portal-health-distribution">
          <div
            className="progress-track portal-segments"
            role="img"
            aria-label={segments.map((item) => `${item.label}: ${number(item.value)}`).join(', ')}
          >
            {total > 0 &&
              segments.map(
                (item) =>
                  item.value > 0 && (
                    <span key={item.label} data-tone={item.tone} style={{ flexGrow: item.value }} />
                  ),
              )}
          </div>
          <div className="portal-segment-legend">
            {segments.map((item) => (
              <span key={item.label}>
                <i data-tone={item.tone} />
                {item.label} <b className="tabular-nums">{number(item.value)}</b>
              </span>
            ))}
          </div>
        </div>
      )}
      <div
        className="app-card-secondary portal-health-metrics"
        style={{ gridTemplateColumns: `repeat(${Math.max(1, health.metrics.length)}, minmax(0, 1fr))` }}
      >
        {health.metrics.map((m) => (
          <div key={m.label} className="app-card-metric">
            <span className="app-card-metric-label">{m.label}</span>
            <strong className="app-card-metric-value tabular-nums" data-tone={m.tone}>
              {metricValue(m.value)}
            </strong>
          </div>
        ))}
      </div>
    </div>
  );
}

export function PortalAppCard({
  app,
  readOnly = false,
  status,
  summary,
  error,
  onRetry,
}: {
  app: PortalCatalogApp & { path: string };
  readOnly?: boolean;
  status: AppSummaryState['status'];
  summary?: PortalSummary;
  error?: string;
  onRetry?: () => void;
}) {
  const className = 'panel application-summary portal-app-card';
  const header = (
    <>
      <span className="app-icon" aria-hidden="true">
        <Icon name={app.icon} />
      </span>
      <span className="portal-health-name">
        {app.name}
        {readOnly && <small className="badge neutral">Hanya lihat</small>}
      </span>
      <Icon name="arrow" className="portal-card-arrow" aria-hidden="true" />
    </>
  );
  if (status === 'ready' && summary) {
    return (
      <a
        href={app.path}
        className={className}
        data-app-id={app.id}
        aria-label={`Buka ${app.name}`}
        aria-describedby={`portal-health-${app.id}`}
      >
        <div className="portal-health-header">{header}</div>
        <div id={`portal-health-${app.id}`} className="portal-health-content">
          <HealthDetails health={summary.health} />
        </div>
      </a>
    );
  }
  return (
    <section className={className} data-app-id={app.id} aria-label={`Ringkasan ${app.name}`}>
      <a href={app.path} className="portal-health-header" aria-label={`Buka ${app.name}`}>
        {header}
      </a>
      {status === 'error' ? (
        <div className="portal-card-error" role="alert">
          <Icon name="warning" />
          <p className="muted">{error || `Ringkasan ${app.name} belum dapat dimuat`}</p>
          <button type="button" className="secondary small" onClick={onRetry}>
            <Icon name="rotate" />
            Muat ulang
          </button>
        </div>
      ) : (
        <div className="portal-card-loading" role="status" aria-label={`Memuat ringkasan ${app.name}`}>
          <div className="skeleton portal-headline-skeleton" />
          <div className="skeleton portal-track-skeleton" />
          <div className="skeleton portal-caption-skeleton" />
          <div className="skeleton portal-metric-value-skeleton" />
        </div>
      )}
    </section>
  );
}

type Alert = PortalAttentionItem & { app: ActiveApp };
const severityOrder = { danger: 0, warning: 1, personal: 2 };
const severityFilters = [
  { value: 'all', label: 'Semua' },
  { value: 'danger', label: 'Kritis' },
  { value: 'warning', label: 'Peringatan' },
  { value: 'personal', label: 'Tugas saya' },
] as const;
type SeverityFilter = (typeof severityFilters)[number]['value'];

function AlertRow({ item }: { item: Alert }) {
  return (
    <li className="portal-alert-row" data-severity={item.severity}>
      <span
        className="portal-alert-mark"
        aria-label={severityFilters.find((f) => f.value === item.severity)?.label}
      />
      <span className="app-icon">
        <Icon name={item.app.icon} />
      </span>
      <div className="portal-alert-copy">
        <strong>
          <span className="tabular-nums" data-tone={item.severity}>
            {number(item.value)}
          </span>{' '}
          {item.label}
        </strong>
        <small>
          {item.app.name}
          {item.context ? ` · ${item.context}` : ''}
        </small>
      </div>
      <a className="portal-alert-link" href={item.href}>
        {item.actionLabel ?? 'Lihat detail'} <Icon name="arrow" />
      </a>
    </li>
  );
}

function Triage({ alerts, coverage }: { alerts: Alert[]; coverage: ReturnType<typeof summaryCoverage> }) {
  const [filter, setFilter] = useState<SeverityFilter>('all');
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [mobile, setMobile] = useState(false);
  useEffect(() => {
    const query = window.matchMedia('(max-width: 767px)');
    const update = () => setMobile(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  const items = filter === 'all' ? alerts : alerts.filter((item) => item.severity === filter);
  const limit = mobile ? 3 : 6;
  const shortLabels: Record<string, string> = {
    'bag-age': 'bag kritis',
    'bag-warning': 'bag mendekati batas',
    'bag-unrecorded': 'posisi belum tercatat',
    'r22-critical-empty': 'stok nol kritis',
    'r22-empty': 'stok nol',
    'r22-uncounted': 'belum dihitung',
    'inspection-pending': 'area belum diinspeksi',
    'compressor-unknown': 'kompresor Unknown',
    'low-pressure': 'PV rendah',
    'active-breakdown': 'breakdown',
    'my-tasks': 'tugas saya',
  };
  return (
    <section
      className="panel portal-triage"
      aria-label="Perlu tindakan sekarang"
      data-open={open ? 'true' : 'false'}
    >
      <div className="portal-triage-summary">
        <h2>
          <i
            className="portal-triage-status"
            data-tone={alerts[0]?.severity ?? 'neutral'}
            aria-hidden="true"
          />
          {coverage.partial && !alerts.length
            ? coverage.loading
              ? 'Memuat ringkasan'
              : 'Ringkasan belum lengkap'
            : alerts.length
              ? `${number(alerts.length)} perlu tindakan`
              : '0 tindakan tertunda'}
        </h2>
        <div className="portal-triage-summary-chips" aria-hidden={open || undefined}>
          <div className="portal-triage-summary-chips-row">
            {alerts.slice(0, 4).map((alert) => (
              <span className="badge neutral" key={`${alert.app.id}:${alert.key}`} title={alert.label}>
                {number(alert.value)} {shortLabels[alert.key] ?? alert.label}
              </span>
            ))}
            {coverage.partial && (
              <span className="fine muted">{coverage.loading ? 'Sinkronisasi…' : 'Ringkasan sebagian'}</span>
            )}
            {!coverage.partial && alerts.length === 0 && (
              <span className="fine muted">Seluruh modul dalam kondisi normal</span>
            )}
          </div>
          {alerts.length > 4 && (
            <span className="badge neutral portal-triage-overflow tabular-nums">
              +{number(alerts.length - 4)} lainnya
            </span>
          )}
        </div>
        <button
          className="portal-triage-toggle"
          type="button"
          aria-expanded={open}
          aria-controls="portal-triage-details"
          onClick={() => {
            setOpen(!open);
            setExpanded(false);
          }}
        >
          {open ? 'Tutup' : `Lihat detail (${number(alerts.length)})`}
          <Icon name="chevron" />
        </button>
      </div>
      <div
        className="portal-triage-collapse"
        id="portal-triage-details"
        data-open={open ? 'true' : 'false'}
        aria-hidden={!open}
        inert={!open}
      >
        <div className="portal-triage-collapse-inner">
          <div className="portal-triage-details">
            <FilterChipRow
              label="Filter urgensi"
              className="portal-triage-filters"
              chipClassName="portal-filter-chip"
              options={severityFilters.map((f) => ({
                value: f.value,
                label: `${f.label} ${number(f.value === 'all' ? alerts.length : alerts.filter((a) => a.severity === f.value).length)}`,
              }))}
              value={filter}
              onChange={(value) => {
                setFilter(value);
                setExpanded(false);
              }}
            />
            {coverage.partial && (
              <p className="fine portal-coverage" role="status">
                {coverage.loading
                  ? 'Memuat ringkasan modul…'
                  : coverage.ready
                    ? 'Ringkasan sebagian'
                    : 'Ringkasan modul belum tersedia'}
                {coverage.ready > 0 ? ' · Isu dari modul yang sudah dimuat' : ''}
              </p>
            )}
            {items.length ? (
              <ul className="portal-alert-list">
                {(expanded ? items : items.slice(0, limit)).map((item) => (
                  <AlertRow key={`${item.app.id}:${item.key}`} item={item} />
                ))}
              </ul>
            ) : (
              <div className="portal-triage-empty" role="status">
                <span className="app-icon">
                  <Icon name={!coverage.partial && alerts.length === 0 ? 'check' : 'info'} />
                </span>
                <div>
                  <strong>
                    {coverage.partial
                      ? 'Menunggu ringkasan lengkap'
                      : alerts.length === 0
                        ? 'Tidak ada tindakan tertunda'
                        : 'Tidak ada isu pada filter ini'}
                  </strong>
                  <p className="muted">
                    {coverage.partial
                      ? 'Status modul yang belum dimuat tersedia di kartu kesehatan'
                      : alerts.length === 0
                        ? 'Seluruh modul dalam cakupan Anda dalam kondisi normal hari ini'
                        : 'Pilih filter lain untuk melihat antrean'}
                  </p>
                </div>
              </div>
            )}
            {items.length > limit && (
              <button
                className="secondary small portal-triage-expand"
                type="button"
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? 'Ringkas' : `Lihat semua (${number(items.length)})`}
                <Icon name="chevron" />
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function QuickActions({
  identity,
  apps,
  states,
  writable,
  alerts,
  coverage,
  hasFixtureGrants = false,
}: {
  identity: Identity;
  apps: ActiveApp[];
  states: SummaryStates;
  writable: ReadonlySet<AppId>;
  alerts: Alert[];
  coverage: ReturnType<typeof summaryCoverage>;
  hasFixtureGrants?: boolean;
}) {
  const openQuickSearch = useQuickSearch();
  const actions = buildPortalQuickActions({ identity, apps, states, writable, hasFixtureGrants });
  if (!actions.length) {
    const priority = alerts[0];
    return (
      <section className="panel portal-priority" aria-label="Prioritas tertinggi">
        <div className="section-head">
          <h2>Prioritas tertinggi</h2>
          <Icon name="filter" />
        </div>
        {priority ? (
          <ul className="portal-alert-list">
            <AlertRow item={priority} />
          </ul>
        ) : (
          <p className="muted">
            {coverage.partial
              ? 'Prioritas menunggu ringkasan modul'
              : 'Tidak ada isu aktif dalam cakupan Anda'}
          </p>
        )}
      </section>
    );
  }
  return (
    <section className="feature-widget portal-quick-actions" aria-label="Quick Access">
      <div className="feature-contours" aria-hidden="true" />
      <h2>Quick Access</h2>
      <div className="portal-action-list">
        {actions.map((item) =>
          item.kind === 'search' ? (
            <button
              key={item.id}
              type="button"
              className="portal-action-row is-search"
              data-quick-scope={item.scope}
              onClick={() => openQuickSearch?.(item.scope)}
            >
              <span className="portal-action-icon">
                <Icon name={item.icon} />
              </span>
              <span className="portal-action-text">
                <strong className="portal-action-label">{item.label}</strong>
                <small className="portal-action-app">{item.appName}</small>
              </span>
              <span className="portal-action-cue" aria-hidden="true">
                <Icon name="search" />
              </span>
            </button>
          ) : (
            <a key={item.id} href={item.href} className="portal-action-row">
              <span className="portal-action-icon">
                <Icon name={item.icon} />
              </span>
              <span className="portal-action-text">
                <strong className="portal-action-label">{item.label}</strong>
                <small className="portal-action-app">{item.appName}</small>
              </span>
              {item.context ? (
                <small className="portal-action-context tabular-nums">{item.context}</small>
              ) : (
                <span className="portal-action-arrow" aria-hidden="true">
                  <Icon name="arrow" />
                </span>
              )}
            </a>
          ),
        )}
      </div>
    </section>
  );
}

function ActivityFeed({ apps, states }: { apps: ActiveApp[]; states: SummaryStates }) {
  const [filter, setFilter] = useState('all');
  const selected = apps.find((app) => app.id === filter);
  const visibleApps = selected ? [selected] : apps;
  const coverage = summaryCoverage(visibleApps, states);
  const recent = visibleApps
    .flatMap((app) => (states[app.id]?.summary?.recent ?? []).map((item) => ({ ...item, app })))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, 15);
  return (
    <section className="panel recent-card portal-activity" aria-label="Aktivitas terbaru">
      <div className="section-head">
        <h2>Aktivitas terbaru</h2>
        <Icon name="clock" />
      </div>
      <FilterChipRow
        label="Filter aplikasi"
        className="portal-feed-filters"
        chipClassName="portal-filter-chip"
        options={[
          { value: 'all', label: 'Semua' },
          ...apps.map((app) => ({ value: app.id, label: app.name })),
        ]}
        value={filter}
        onChange={setFilter}
      />
      {coverage.partial && (
        <p className="fine portal-coverage" role="status">
          {coverage.loading ? 'Memuat aktivitas modul…' : 'Aktivitas dari modul yang sudah dimuat'}
        </p>
      )}
      <div className="activity-scroll">
        {!coverage.ready && coverage.loading ? (
          <div role="status" aria-label="Memuat aktivitas" className="portal-feed-skeleton">
            {[0, 1, 2].map((i) => (
              <div key={i} className="skeleton portal-feed-skeleton-row" />
            ))}
          </div>
        ) : recent.length ? (
          recent.map((item) => {
            const metaParts = item.meta
              .split(/\s*·\s*/)
              .map((part) => part.trim())
              .filter(Boolean);
            return (
              <a
                key={`${item.app.id}:${item.id}`}
                className="activity-row"
                href={item.href}
                title={formatDate(item.at)}
              >
                <span className="app-icon">
                  <Icon name={item.app.icon} />
                </span>
                <span className="portal-activity-copy">
                  <strong>{item.title}</strong>
                  {metaParts.length > 0 && (
                    <span className="portal-activity-meta">
                      {metaParts.map((part, idx) => (
                        <span key={`${idx}:${part}`} className="portal-activity-meta-part">
                          {part}
                        </span>
                      ))}
                    </span>
                  )}
                  {item.anomaly && <span className="badge orange">{item.anomaly}</span>}
                </span>
                <span className="portal-activity-aside">
                  {item.value !== undefined && (
                    <strong className="portal-activity-value tabular-nums">
                      {number(item.value)}
                      {item.unit && <span className="portal-activity-unit">{item.unit}</span>}
                    </strong>
                  )}
                  <time className="portal-activity-time tabular-nums" dateTime={item.at}>
                    {formatRelativeWib(item.at)}
                  </time>
                </span>
              </a>
            );
          })
        ) : (
          <div className="empty">
            <Icon name="clock" />
            <p role="status">
              {!coverage.ready
                ? `Aktivitas ${selected?.name ?? 'modul'} belum dapat dimuat`
                : 'Belum ada aktivitas dalam cakupan Anda'}
            </p>
          </div>
        )}
      </div>
    </section>
  );
}

function canUseQuickAction(identity: Identity, app: AppId) {
  switch (app) {
    case 'bag-filter':
      return hasPermission(identity, 'write');
    case 'consumables':
      return canConsume(identity, 'issue') || canConsume(identity, 'receive');
    case 'drawings':
      return (
        canDraw(identity, 'drawing.create') ||
        canDraw(identity, 'request.create') ||
        canDraw(identity, 'tasks')
      );
    case 'compressed-air':
      return canCas(identity, 'inspect');
    default:
      return false;
  }
}

export function PortalHub({ identity, dateLabel }: { identity: Identity; dateLabel: string }) {
  const [fixture, setFixture] = useState<PortalTestFixture | null>(null);
  const [states, setStates] = useState<SummaryStates>({});
  const controllers = useRef<Record<string, AbortController>>({});
  useEffect(() => {
    if (window.__PORTAL_TEST_FIXTURE__) setFixture(window.__PORTAL_TEST_FIXTURE__);
  }, []);
  const catalog: readonly PortalCatalogApp[] = fixture?.catalog ?? appCatalog;
  const grants = fixture?.grants ?? identity.grants;
  const apps = useMemo(() => {
    const moduleIds = new Set<string>(
      fixture
        ? grants.map((grant) => grant.appId)
        : workspaceNavigation(identity).modules.map((app) => app.id),
    );
    return catalog.filter(
      (app): app is ActiveApp =>
        app.status === 'active' && Boolean(app.path && app.portalSummary) && moduleIds.has(app.id),
    );
  }, [catalog, grants, fixture, identity]);
  const writable = useMemo(
    () =>
      new Set(
        apps
          .filter((app) =>
            fixture?.grants
              ? grants.some((g) => g.appId === app.id && g.role !== 'viewer')
              : canUseQuickAction(identity, app.id),
          )
          .map((app) => app.id),
      ),
    [apps, grants, fixture, identity],
  );
  const fetchSummary = useCallback((app: ActiveApp) => {
    controllers.current[app.id]?.abort();
    const controller = new AbortController();
    controllers.current[app.id] = controller;
    const timer = setTimeout(
      () => controller.abort(new Error(`Waktu muat ringkasan ${app.name} habis`)),
      5000,
    );
    setStates((prev) => ({ ...prev, [app.id]: { status: 'loading' } }));
    const url = new URL(app.portalSummary, window.location.origin);
    url.searchParams.set('briefing', '1');
    void fetch(url, { cache: 'no-store', signal: controller.signal })
      .then(async (res) => {
        const body = await res.json();
        if (
          !res.ok ||
          !body ||
          body.appId !== app.id ||
          !body.health ||
          !Array.isArray(body.attention) ||
          !Array.isArray(body.recent)
        )
          throw new Error(body?.error || `Ringkasan ${app.name} belum tersedia`);
        if (controllers.current[app.id] !== controller || controller.signal.aborted) return;
        setStates((prev) => ({
          ...prev,
          [app.id]: { status: 'ready', summary: body as PortalSummary },
        }));
      })
      .catch((error: unknown) => {
        if (controllers.current[app.id] !== controller) return;
        const message = controller.signal.aborted ? controller.signal.reason : error;
        setStates((prev) => ({
          ...prev,
          [app.id]: {
            status: 'error',
            error:
              message instanceof Error && message.name !== 'AbortError' && !(message instanceof SyntaxError)
                ? message.message
                : `Ringkasan ${app.name} belum tersedia`,
          },
        }));
      })
      .finally(() => clearTimeout(timer));
  }, []);
  useEffect(() => {
    if (window.__PORTAL_TEST_FIXTURE__ && !fixture) return;
    const start = setTimeout(() => apps.forEach(fetchSummary), 0);
    return () => {
      clearTimeout(start);
      Object.values(controllers.current).forEach((c) => c.abort());
      controllers.current = {};
    };
  }, [apps, fixture, fetchSummary]);
  const coverage = summaryCoverage(apps, states);
  const alerts = apps
    .flatMap((app) =>
      (states[app.id]?.summary?.attention ?? []).filter((a) => a.value > 0).map((a) => ({ ...a, app })),
    )
    .sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);
  return (
    <div className="portal-hub">
      <header className="heading portal-heading">
        <div className="portal-heading-top">
          <p className="eyebrow">TQ-CMMS / Beranda</p>
          <time className="portal-date-slot">{dateLabel}</time>
        </div>
        <div className="portal-heading-body">
          <h1>Ringkasan operasional</h1>
          <p className="muted">
            Kondisi kritis, antrean tindakan dan kesehatan modul dalam cakupan Anda hari ini
          </p>
        </div>
      </header>
      {apps.length ? (
        <div className="portal-briefing-grid">
          <div className="portal-main">
            <Triage alerts={alerts} coverage={coverage} />
            <PortalTrends
              apps={apps}
              identity={identity}
              compressedAirHealth={states['compressed-air']?.summary?.health}
            />
            <section className="portal-health" aria-label="Kesehatan modul">
              <div className="section-head">
                <h2>Kesehatan modul</h2>
                <span className="muted fine">{apps.length} modul</span>
              </div>
              <div className={`portal-app-grid cols-${apps.length}`}>
                {apps.map((app) => {
                  const state = states[app.id] ?? loadingState;
                  return (
                    <PortalAppCard
                      key={app.id}
                      app={app}
                      readOnly={!writable.has(app.id)}
                      {...state}
                      onRetry={() => fetchSummary(app)}
                    />
                  );
                })}
              </div>
            </section>
          </div>
          <aside className="portal-rail" aria-label="Quick Access dan aktivitas">
            <QuickActions
              identity={identity}
              apps={apps}
              states={states}
              writable={writable}
              alerts={alerts}
              coverage={coverage}
              hasFixtureGrants={Boolean(fixture?.grants)}
            />
            <ActivityFeed apps={apps} states={states} />
          </aside>
        </div>
      ) : (
        <div className="panel empty portal-no-access">
          <h2>Belum ada akses aplikasi</h2>
          <p>
            Akun Anda belum memiliki akses modul operasional. Hubungi admin sistem untuk menentukan peran dan
            cakupan Anda.
          </p>
          <a href="/profile" className="secondary small">
            Profil saya
          </a>
        </div>
      )}
    </div>
  );
}
