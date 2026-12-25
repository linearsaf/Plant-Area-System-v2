'use client';
import { useEffect, useState } from 'react';
import { Button, DRAWING_TASKS_REFRESHED_EVENT, EmptyState, Icon } from '@plant/ui';
import type { RevisionStatus, TaskItem } from '@plant/contracts';
import { formatWib, getJson } from './client-api';
import { StatusBadge, ToneBadge } from './status-badge';
import { resolveCardTone, taskGroups, taskPageCopy, taskRoleView, type TaskRole } from './task-config';

type Overview = {
  items: TaskItem[];
  completed: { week: number; month: number };
  waiting: Array<{
    id: string;
    number: string | null;
    title: string | null;
    revisionNo: string;
    status: RevisionStatus;
  }>;
  waitingTotal: number;
  directoryUnavailable: boolean;
  requestsTruncated: boolean;
};
const number = new Intl.NumberFormat('id-ID');

const taskDate = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

function TaskQueueSkeleton() {
  return (
    <section className="panel task-skeleton-panel" role="status" aria-label="Memuat daftar tugas">
      <span className="sr-only">Memuat daftar tugas…</span>
      <div className="task-skeleton-head">
        <span className="skeleton task-skeleton-heading" />
        <span className="skeleton task-skeleton-sub" />
      </div>
      {Array.from({ length: 3 }, (_, i) => (
        <div className="task-skeleton-row" key={i}>
          <span className="skeleton task-skeleton-code" />
          <span className="skeleton task-skeleton-title" />
          <span className="skeleton task-skeleton-meta" />
        </div>
      ))}
    </section>
  );
}

function TaskWatchSkeleton() {
  return (
    <div className="task-watch-skeleton" role="status" aria-label="Memuat pantauan drawing">
      <span className="sr-only">Memuat pantauan drawing…</span>
      {Array.from({ length: 2 }, (_, i) => (
        <div className="task-skeleton-row" key={i}>
          <span className="skeleton task-skeleton-code" />
          <span className="skeleton task-skeleton-title" />
        </div>
      ))}
    </div>
  );
}

export function TaskList({ role }: { role: TaskRole }) {
  const [overview, setOverview] = useState<Overview | null>(null),
    [filter, setFilter] = useState<string | null>(null),
    [error, setError] = useState(''),
    [reloadCount, setReloadCount] = useState(0);

  useEffect(() => {
    setFilter(null);
  }, [role]);

  useEffect(() => {
    let request: AbortController | undefined;
    async function load() {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      try {
        const data = await getJson<Overview>('tasks/overview', controller.signal);
        if (!controller.signal.aborted) {
          setOverview(data);
          setError('');
        }
      } catch (err) {
        if (!controller.signal.aborted)
          setError(err instanceof Error ? err.message : 'Daftar tugas belum dapat dimuat.');
      }
    }
    window.addEventListener(DRAWING_TASKS_REFRESHED_EVENT, load);
    void load();
    return () => {
      window.removeEventListener(DRAWING_TASKS_REFRESHED_EVENT, load);
      request?.abort();
    };
  }, [reloadCount]);

  const retry = () => setReloadCount((c) => c + 1);
  const view = taskRoleView(role);
  const copy = taskPageCopy(role);
  const items = overview?.items;
  const activeFilter = view.cards.find((card) => card.mode === 'filter' && card.id === filter);
  const visible = items?.filter(
    (item) => !activeFilter || (activeFilter.mode === 'filter' && activeFilter.kinds.includes(item.kind)),
  );

  const errorNotice = error ? (
    <div className="notice error task-error-notice" role="alert">
      <span>
        {items && 'Daftar tugas belum dapat diperbarui. '}
        {error}
      </span>
      <Button type="button" className="small secondary" onClick={retry}>
        Coba lagi
      </Button>
    </div>
  ) : null;

  return (
    <div className="task-dashboard" data-layout={view.layout}>
      <section className="task-metrics" aria-label="Ringkasan tugas pribadi">
        {view.cards.map((card) => {
          if (card.mode === 'completed') {
            return (
              <article className="metric-block task-metric" key={card.id}>
                <span>{card.label}</span>
                <strong>{overview ? number.format(overview.completed.month) : '–'}</strong>
                {overview && overview.completed.week > 0 && (
                  <small className="task-metric-progress">
                    +{number.format(overview.completed.week)} minggu ini
                  </small>
                )}
              </article>
            );
          }
          const count = items?.filter((item) => card.kinds.includes(item.kind)).length;
          const tone = resolveCardTone(card, items);
          if (card.mode === 'count') {
            return (
              <article className="metric-block task-metric" key={card.id} data-tone={tone}>
                <span>{card.label}</span>
                <strong>{count === undefined ? '–' : number.format(count)}</strong>
              </article>
            );
          }
          return (
            <button
              key={card.id}
              type="button"
              className="metric-block task-metric"
              data-tone={tone}
              aria-pressed={filter === card.id}
              aria-controls="drawing-task-queue"
              disabled={!items}
              onClick={() => setFilter(filter === card.id ? null : card.id)}
            >
              <span>{card.label}</span>
              <strong>{count === undefined ? '–' : number.format(count)}</strong>
            </button>
          );
        })}
      </section>

      <div id="drawing-task-queue" className="task-groups">
        {errorNotice}
        {overview?.directoryUnavailable && (
          <p className="notice warning" role="status">
            Direktori pengguna belum dapat dimuat, sehingga pengecekan Engineer (Checker) / Approver tidak
            aktif mungkin belum lengkap.
          </p>
        )}
        {overview?.requestsTruncated && (
          <p className="notice warning" role="status">
            Menampilkan 200 antrean Drawing Request terbaru.
          </p>
        )}
        {activeFilter && activeFilter.mode === 'filter' && (
          <div className="task-filter-bar">
            <span className="fine" role="status">
              {activeFilter.label}
            </span>
            <button type="button" className="button secondary small" onClick={() => setFilter(null)}>
              Semua tugas
            </button>
          </div>
        )}
        {!items && !error && <TaskQueueSkeleton />}
        {visible?.length === 0 && (
          <section className="panel">
            <EmptyState
              icon="drawing"
              title={activeFilter ? 'Tidak ada tugas dalam kategori ini' : copy.emptyTitle}
              description={
                activeFilter ? 'Pilih Semua tugas untuk melihat antrean lainnya.' : copy.emptyDescription
              }
            >
              {!activeFilter && copy.emptyAction && (
                <a className="button secondary small" href={copy.emptyAction.href}>
                  {copy.emptyAction.label}
                </a>
              )}
            </EmptyState>
          </section>
        )}
        {visible?.length
          ? taskGroups.map((g) => {
              const list = visible.filter((i) => i.kind === g.kind);
              if (!list.length) return null;
              return (
                <section className="panel task-group" key={g.kind} data-kind={g.kind} aria-label={g.title}>
                  <header className="task-group-header">
                    <h2>
                      {g.title}{' '}
                      <span className={`badge ${g.attention ? 'orange' : 'neutral'} task-group-count`}>
                        {number.format(list.length)}
                      </span>
                    </h2>
                    <p className="fine">{g.hint}</p>
                  </header>
                  <ul className="task-list">
                    {list.map((t) => (
                      <li key={t.key}>
                        <a href={t.href}>
                          <span className="task-list-main">
                            <span className="revision-row">
                              <span className="code-text drawing-card-number">
                                {t.number || 'Tanpa nomor'}
                              </span>
                              {t.revisionNo && (
                                <span className="badge neutral drawing-rev-chip">Rev {t.revisionNo}</span>
                              )}
                              {g.showStatusBadge && (
                                <ToneBadge label={t.statusLabel} tone={t.tone} status={t.status} />
                              )}
                            </span>
                            <strong className="task-list-title">
                              {t.title || 'Nama drawing belum diisi'}
                            </strong>
                            <small className="task-list-meta muted">
                              {t.detail && (
                                <>
                                  <span className="task-list-detail">{t.detail}</span>
                                  <span aria-hidden="true">·</span>
                                </>
                              )}
                              <span>{t.owner}</span>
                              <time dateTime={t.updatedAt} title={formatWib(t.updatedAt)}>
                                <span aria-hidden="true">· </span>
                                {taskDate.format(new Date(t.updatedAt))}
                              </time>
                            </small>
                          </span>
                          <Icon name="chevron" />
                        </a>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })
          : null}
      </div>

      {view.showWatch && (
        <section className="panel recent-card task-watch" aria-labelledby="drawing-task-watch-title">
          <div className="section-head">
            <h2 id="drawing-task-watch-title">Menunggu pihak lain</h2>
            <Icon name="clock" aria-hidden="true" />
          </div>
          {!overview ? (
            error ? (
              <p className="fine">Pantauan belum dapat dimuat.</p>
            ) : (
              <TaskWatchSkeleton />
            )
          ) : !overview.waiting.length ? (
            <p className="fine">Belum ada drawing Anda yang sedang menunggu review atau approval.</p>
          ) : (
            <>
              {overview.waiting.map((item) => (
                <a
                  className="activity-row drawings-recent-row"
                  key={item.id}
                  href={`/drawings/library/${item.id}`}
                >
                  <span className="drawings-recent-body">
                    <span className="revision-row">
                      <span className="code-text drawing-card-number">{item.number || 'Tanpa nomor'}</span>
                      <span className="badge neutral drawing-rev-chip">Rev {item.revisionNo}</span>
                    </span>
                    <strong className="task-list-title">{item.title || 'Nama drawing belum diisi'}</strong>
                    <span>
                      <StatusBadge status={item.status} />
                    </span>
                  </span>
                  <Icon name="chevron" aria-hidden="true" />
                </a>
              ))}
              {overview.waitingTotal > overview.waiting.length && (
                <div className="task-watch-footer">
                  <span className="fine">
                    Menampilkan {number.format(overview.waiting.length)} dari{' '}
                    {number.format(overview.waitingTotal)} drawing
                  </span>
                  <a className="stock-inline-link" href="/drawings/library?tab=wip">
                    Lihat semua <Icon name="arrow" />
                  </a>
                </div>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}
