'use client';
import { useEffect, useState } from 'react';
import {
  AnimatedNumber,
  Button,
  Icon,
  QuarterlyChart,
  Select,
  TableSkeleton,
  type ChartSeries,
} from '@plant/ui';
import type { DrawingsDashboard, TaskItem } from '@plant/contracts';
import { formatWib, getJson } from './client-api';
import { ToneBadge } from './status-badge';

export type DrawingQuickAction = {
  label: string;
  sub: string;
  href: string;
  icon: 'plus' | 'list' | 'upload' | 'clock' | 'drawing';
};

const series: ChartSeries[] = [
  { key: 'released', label: 'Lewat approval', color: 'var(--primary-500)' },
  { key: 'legacy', label: 'Legacy Drawing', color: 'var(--primary-200)', hatch: true },
];
const n = (v: number) => v.toLocaleString('id-ID');

/** Ringkasan Drawing Database (PRD §9). Viewer hanya melihat angka Final Drawing. */
export function DrawingsSummary({ actions }: { actions: DrawingQuickAction[] }) {
  const [year, setYear] = useState<number | null>(null),
    [data, setData] = useState<DrawingsDashboard | null>(null),
    [busy, setBusy] = useState(true),
    [tasks, setTasks] = useState<TaskItem[]>([]),
    [tasksLoading, setTasksLoading] = useState(true),
    [active, setActive] = useState(0),
    [error, setError] = useState(''),
    [reload, setReload] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    setError('');
    setBusy(true);
    getJson<DrawingsDashboard>('dashboard' + (year ? `?year=${year}` : ''), abort.signal)
      .then((d) => {
        setData(d);
        setActive(
          d.year === d.currentYear ? Math.floor(new Date(Date.now() + 7 * 3600000).getUTCMonth() / 3) : 3,
        );
      })
      .catch((e) => !abort.signal.aborted && setError(e.message))
      .finally(() => {
        if (!abort.signal.aborted) setBusy(false);
      });
    return () => abort.abort();
  }, [year, reload]);
  const [tasksError, setTasksError] = useState('');
  const [tasksReload, setTasksReload] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    setTasksLoading(true);
    setTasksError('');
    getJson<{ items: TaskItem[] }>('tasks', abort.signal)
      .then((d) => setTasks(d.items))
      .catch((e) => !abort.signal.aborted && setTasksError((e as Error).message))
      .finally(() => {
        if (!abort.signal.aborted) setTasksLoading(false);
      });
    return () => abort.abort();
  }, [tasksReload]);
  if (!data)
    return error ? (
      <div className="panel dashboard-error" role="alert">
        <Icon name="info" />
        <h2>Ringkasan belum tersedia</h2>
        <p>{error}</p>
        <Button className="secondary" onClick={() => setReload((v) => v + 1)}>
          Coba lagi
        </Button>
      </div>
    ) : (
      <div className="dashboard-grid" role="status" aria-label="Memuat ringkasan Drawing Control">
        <div className="dashboard-main">
          <div className="panel skeleton drawings-loading-hero" />
        </div>
        <div className="dashboard-rail">
          <div className="panel skeleton drawings-loading-rail" />
        </div>
      </div>
    );
  const total = data.series.reduce((s, q) => s + q.released + q.legacy, 0);
  const viewer = data.inProgress === null;
  const metrics: { label: string; value: number; href: string; note: string; tone?: string }[] = [
    {
      label: 'Released Drawing',
      value: data.final,
      href: '/drawings/library',
      note: 'Berlaku & dirilis',
    },
  ];
  if (!viewer) {
    metrics.push(
      {
        label: 'Dalam proses',
        value: data.inProgress ?? 0,
        href: '/drawings/library?tab=wip',
        note: 'Draft & review',
      },
      {
        label: 'Menunggu tindakan',
        value: data.waiting ?? 0,
        href: '/drawings/tasks',
        note: 'Antrean tugas Anda',
        tone: (data.waiting ?? 0) > 0 ? 'warning-text' : undefined,
      },
      {
        label: 'Ditolak',
        value: data.rejected ?? 0,
        href: '/drawings/library?tab=wip',
        note: 'Perlu revisi',
        tone: (data.rejected ?? 0) > 0 ? 'negative-text' : undefined,
      },
    );
  }
  return (
    <section className="drawings-summary" aria-label="Ringkasan Drawing Control" aria-busy={busy}>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      <div className="dashboard-grid">
        <div className="dashboard-main">
          <section className="panel hero-chart-card">
            <div className="chart-panel">
              <div className="section-head">
                <div>
                  <h2>Released Drawing terbit</h2>
                  <span className="display-xl">
                    <AnimatedNumber value={total} />
                    <small> drawing</small>
                  </span>
                </div>
                <label className="sr-label">
                  Tahun
                  <Select
                    searchable={false}
                    aria-label="Tahun terbit"
                    value={year ?? data.year}
                    onChange={(e) => setYear(Number(e.target.value))}
                  >
                    {Array.from(
                      { length: Math.min(10, data.currentYear - 1999) },
                      (_, i) => data.currentYear - i,
                    ).map((y) => (
                      <option key={y} value={y}>
                        {y}
                      </option>
                    ))}
                  </Select>
                </label>
              </div>
              <p className="muted">Per kuartal berdasarkan waktu revisi selesai (WIB).</p>
              <QuarterlyChart
                year={data.year}
                quarters={data.series.map((q) => ({ quarter: q.quarter, values: [q.released, q.legacy] }))}
                series={series}
                active={active}
                onSelect={setActive}
                unit="drawing"
                legendLabel="Jenis rilis"
              />
              <p className="fine">
                {busy
                  ? `Memuat tahun ${year ?? data.year}…`
                  : data.year === data.currentYear
                    ? 'Tahun berjalan: data sampai saat ini.'
                    : `Data tahun kalender ${data.year}.`}
              </p>
            </div>
            <div className={`kpi-rail${viewer ? ' is-compact' : ''}`}>
              <p className="fine">Kondisi saat ini</p>
              {metrics.map((m) => (
                <a className="metric-block metric-block-link" key={m.label} href={m.href}>
                  <span>{m.label}</span>
                  <strong className={m.tone}>
                    <AnimatedNumber value={m.value} />
                  </strong>
                  <small>{m.note}</small>
                </a>
              ))}
            </div>
          </section>
          {!viewer && (
            <section className="panel">
              <div className="section-head">
                <h2>
                  Antrean tugas
                  {!tasksLoading && tasks.length > 0 && <span className="count-pill">{n(tasks.length)}</span>}
                </h2>
                <a className="stock-inline-link" href="/drawings/tasks">
                  Semua tugas <Icon name="arrow" />
                </a>
              </div>
              {tasksLoading ? (
                <TableSkeleton rows={3} />
              ) : tasksError ? (
                <div className="notice error" role="alert">
                  <p>{tasksError}</p>
                  <Button
                    type="button"
                    className="small secondary"
                    onClick={() => setTasksReload((v) => v + 1)}
                  >
                    Coba lagi
                  </Button>
                </div>
              ) : !tasks.length ? (
                <p className="muted">Tidak ada drawing yang menunggu tindakan Anda.</p>
              ) : (
                <>
                  <ul className="drawings-task-list">
                    {tasks.slice(0, 5).map((t) => (
                      <li key={t.key}>
                        <a className="drawings-task-row" href={t.href}>
                          <span className="drawings-task-main">
                            <span className="revision-row">
                              <strong className="code-text">{t.number || 'Tanpa nomor'}</strong>
                              {t.revisionNo && <span className="fine">Rev {t.revisionNo}</span>}
                              <ToneBadge label={t.statusLabel} tone={t.tone} status={t.status} />
                            </span>
                            <small className="muted">{t.title || 'Nama drawing belum diisi'}</small>
                          </span>
                          <Icon name="chevron" />
                        </a>
                      </li>
                    ))}
                  </ul>
                  {tasks.length > 5 && (
                    <p className="fine drawings-task-foot">Menampilkan 5 dari {n(tasks.length)} tugas.</p>
                  )}
                </>
              )}
            </section>
          )}
        </div>
        <aside className="dashboard-rail" aria-label="Aksi dan rilis terbaru">
          {actions.length > 0 && (
            <section className="feature-widget drawings-quick-actions">
              <div className="feature-contours" aria-hidden="true" />
              <p className="eyebrow">Aksi cepat</p>
              <div className="drawings-quick-list">
                {actions.map((item) => (
                  <a key={item.href} className="drawings-quick-row" href={item.href}>
                    <span className="drawings-quick-icon" aria-hidden="true">
                      <Icon name={item.icon} />
                    </span>
                    <span className="drawings-quick-text">
                      <span className="drawings-quick-label">{item.label}</span>
                      <span className="drawings-quick-sub">{item.sub}</span>
                    </span>
                    <span className="drawings-quick-arrow" aria-hidden="true">
                      <Icon name="arrow" />
                    </span>
                  </a>
                ))}
              </div>
            </section>
          )}
          <section className="panel recent-card drawings-recent">
            <div className="section-head">
              <h2>Rilis terbaru</h2>
              <Icon name="clock" />
            </div>
            <div
              className="activity-scroll"
              tabIndex={0}
              role="region"
              aria-label="Rilis Released Drawing terbaru"
            >
              {!data.recent.length ? (
                <div className="empty">
                  <Icon name="clock" />
                  <p>Belum ada Released Drawing.</p>
                </div>
              ) : (
                data.recent.map((r) => (
                  <a
                    key={r.id}
                    className="activity-row drawings-recent-row"
                    href={`/drawings/library/${r.id}`}
                  >
                    <span className="app-icon" aria-hidden="true">
                      <Icon name="drawing" />
                    </span>
                    <span className="drawings-recent-body">
                      <span className="drawings-recent-title">
                        <strong className="code-text">
                          {r.number ?? 'Drawing'} · Rev {r.revisionNo}
                        </strong>
                        {r.legacy && <span className="badge neutral">Legacy</span>}
                      </span>
                      <small title={r.title ?? undefined}>{r.title}</small>
                      <small>{formatWib(r.releasedAt)}</small>
                    </span>
                  </a>
                ))
              )}
            </div>
            <div className="drawings-recent-footer">
              <span className="fine">{n(data.final)} Released Drawing berlaku</span>
              <a className="stock-inline-link" href="/drawings/library">
                Library <Icon name="arrow" />
              </a>
            </div>
          </section>
        </aside>
      </div>
    </section>
  );
}
