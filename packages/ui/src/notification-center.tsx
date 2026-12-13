'use client';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent } from 'react';
import { formatCompactWib, formatDate, type ActionableNotifications } from '@plant/contracts';
import { Icon } from './icon';
import { NotificationActivity, notificationSources, type NotificationSource } from './notification-activity';
import { Overlay } from './overlay';

const endpoint = '/drawings/api/notifications';
const tabs = { actions: 'Perlu tindakan', activity: 'Aktivitas' } as const;
const actionLabels: Record<string, string> = {
  'approval.assigned': 'Tinjau revisi',
  'revision.rejected': 'Buka revisi',
  'request.assigned': 'Tinjau permintaan',
};

type Tab = keyof typeof tabs;
type Scope = NotificationSource | 'all';
const empty: ActionableNotifications = { taskCount: 0, unread: 0 };

export function NotificationCenter({
  activeApp,
  sources,
  drawingTasks,
  onTaskCount,
}: {
  activeApp: string;
  sources: NotificationSource[];
  drawingTasks: boolean;
  onTaskCount: (count: number) => void;
}) {
  const id = useId();
  const bell = useRef<HTMLButtonElement>(null);
  const actionTab = useRef<HTMLButtonElement>(null);
  const activityTab = useRef<HTMLButtonElement>(null);
  const filtersRef = useRef<HTMLDivElement>(null);
  const request = useRef<AbortController | null>(null);
  const writes = useRef(new Map<string, Promise<boolean>>());
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>('actions');
  const [actionScope, setActionScope] = useState<Scope>('all');
  const [activityScope, setActivityScope] = useState<Scope>('all');
  const [filterFade, setFilterFade] = useState({ left: false, right: false });
  const [actions, setActions] = useState(empty);
  const [actionsLoadedAt, setActionsLoadedAt] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [refreshIndex, setRefreshIndex] = useState(0);
  const [readErrors, setReadErrors] = useState<string[]>([]);
  const [reading, setReading] = useState<string[]>([]);
  const showActions = drawingTasks && (actionScope === 'all' || actionScope === 'drawings');
  const includeItems = open && tab === 'actions' && showActions;

  useEffect(() => {
    if (!drawingTasks) {
      setActions(empty);
      setActionsLoadedAt(null);
      setPending(false);
      setLoadError(false);
      onTaskCount(0);
      return;
    }
    async function load() {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      setPending(true);
      try {
        const res = await fetch(endpoint + (includeItems ? '/actionable' : '/actionable?summary=1'), {
          cache: 'no-store',
          signal: controller.signal,
        });
        if (res.redirected || [401, 403].includes(res.status)) {
          if (controller.signal.aborted) return;
          setActions(empty);
          setActionsLoadedAt(null);
          onTaskCount(0);
        }
        if (!res.ok || res.redirected) throw new Error();
        const data: ActionableNotifications = await res.json();
        if (controller.signal.aborted) return;
        setActions((prior) => ({ ...data, items: data.items ?? prior.items }));
        if (data.items) setActionsLoadedAt(new Date().toISOString());
        onTaskCount(data.taskCount);
        setLoadError(false);
      } catch {
        if (!controller.signal.aborted) setLoadError(true);
      } finally {
        if (!controller.signal.aborted) setPending(false);
      }
    }
    const refreshVisible = () => {
      if (!document.hidden) void load();
    };
    void load();
    const interval = window.setInterval(refreshVisible, 60000);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refreshVisible);
      request.current?.abort();
    };
  }, [drawingTasks, includeItems, onTaskCount, refreshIndex]);

  const refresh = () => setRefreshIndex((value) => value + 1);
  function markRead(notificationId: string): Promise<boolean> {
    const pending = writes.current.get(notificationId);
    if (pending) return pending;
    setReading((prior) => [...prior, notificationId]);
    const write = (async () => {
      try {
        const res = await fetch(endpoint + '/read', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids: [notificationId] }),
          keepalive: true,
        });
        if (!res.ok || res.redirected) throw new Error();
        request.current?.abort();
        setReadErrors((prior) => prior.filter((id) => id !== notificationId));
        setActions((prior) => {
          if (!prior.items?.some((item) => item.id === notificationId && !item.read)) return prior;
          return {
            ...prior,
            unread: Math.max(0, prior.unread - 1),
            items: prior.items.map((item) => (item.id === notificationId ? { ...item, read: true } : item)),
          };
        });
        refresh();
        return true;
      } catch {
        setReadErrors((prior) => (prior.includes(notificationId) ? prior : [...prior, notificationId]));
        return false;
      } finally {
        writes.current.delete(notificationId);
        setReading((prior) => prior.filter((id) => id !== notificationId));
      }
    })();
    writes.current.set(notificationId, write);
    return write;
  }

  function openDrawing(event: MouseEvent<HTMLAnchorElement>, notificationId: string) {
    if (event.defaultPrevented || event.button > 1) return;
    if (
      event.button === 1 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      readErrors.includes(notificationId)
    ) {
      void markRead(notificationId);
      return;
    }
    const href = event.currentTarget.href;
    event.preventDefault();
    void markRead(notificationId).then((saved) => {
      if (saved) window.location.assign(href);
    });
  }

  const activitySources = useMemo(
    () => (activityScope === 'all' ? sources : sources.filter((source) => source === activityScope)),
    [activityScope, sources],
  );
  const unread = drawingTasks ? actions.unread : 0;
  const actionCount = drawingTasks ? (unread > 0 ? unread : (actions.items?.length ?? 0)) : 0;
  const visibleActions = showActions ? (actions.items ?? []) : [];
  const loading = includeItems && !actions.items && !loadError;
  const scope = tab === 'actions' ? actionScope : activityScope;
  const updateFilterFade = useCallback(() => {
    const el = filtersRef.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setFilterFade((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  useEffect(() => {
    if (!open || sources.length <= 1) return;
    const el = filtersRef.current;
    if (!el) return;
    const frame = requestAnimationFrame(updateFilterFade);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateFilterFade) : null;
    ro?.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      ro?.disconnect();
    };
  }, [open, sources.length, updateFilterFade]);

  const setScope = (value: Scope, button: HTMLButtonElement) => {
    (tab === 'actions' ? setActionScope : setActivityScope)(value);
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    button.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', inline: 'nearest', block: 'nearest' });
  };

  return (
    <>
      <button
        type="button"
        ref={bell}
        className="icon-button notification-trigger"
        aria-label="Notifikasi"
        aria-describedby={unread ? `${id}-count` : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => {
          setTab('actions');
          setActionScope('all');
          setActivityScope(sources.find((source) => source === activeApp) ?? 'all');
          setOpen(true);
        }}
      >
        <Icon name="bell" />
        {unread > 0 && (
          <>
            <span className="notification-badge" aria-hidden="true">
              {unread > 99 ? '99+' : unread}
            </span>
            <span className="sr-only" id={`${id}-count`}>
              {unread} tindak lanjut belum dibaca
            </span>
          </>
        )}
      </button>
      <Overlay
        id={id}
        open={open}
        onClose={() => setOpen(false)}
        title="Notifikasi"
        kind="menu"
        placement="bottom-end"
        anchor={bell}
        className="overlay-menu-activity"
      >
        <div className="notification-controls">
          <div
            className="notification-tabs"
            role="tablist"
            aria-label="Tampilan notifikasi"
            data-tab={tab}
            onKeyDown={(event) => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const next =
                event.key === 'Home' || (event.key !== 'End' && tab === 'activity') ? 'actions' : 'activity';
              setTab(next);
              (next === 'actions' ? actionTab : activityTab).current?.focus();
            }}
          >
            {(Object.keys(tabs) as Tab[]).map((view) => (
              <button
                type="button"
                ref={view === 'actions' ? actionTab : activityTab}
                role="tab"
                id={`${id}-${view}-tab`}
                key={view}
                aria-selected={tab === view}
                aria-controls={`${id}-${view}`}
                aria-describedby={view === 'actions' && actionCount > 0 ? `${id}-tab-count` : undefined}
                tabIndex={tab === view ? 0 : -1}
                onClick={() => setTab(view)}
              >
                <span>{tabs[view]}</span>
                {view === 'actions' && actionCount > 0 && (
                  <>
                    <span
                      className="notification-tab-count"
                      data-unread={unread > 0 ? '' : undefined}
                      aria-hidden="true"
                    >
                      {actionCount > 99 ? '99+' : actionCount}
                    </span>
                    <span className="sr-only" id={`${id}-tab-count`}>
                      {unread > 0
                        ? `${unread} tindak lanjut belum dibaca`
                        : `${actionCount} tindak lanjut aktif`}
                    </span>
                  </>
                )}
              </button>
            ))}
          </div>
          {sources.length > 1 && (
            <div
              ref={filtersRef}
              className="notification-filters"
              role="group"
              aria-label="Filter aplikasi"
              data-fade-left={filterFade.left ? '' : undefined}
              data-fade-right={filterFade.right ? '' : undefined}
              onScroll={updateFilterFade}
            >
              <button
                type="button"
                className="notification-filter-chip"
                aria-pressed={scope === 'all'}
                onClick={(event) => setScope('all', event.currentTarget)}
              >
                Semua
              </button>
              {sources.map((source) => (
                <button
                  key={source}
                  type="button"
                  className="notification-filter-chip"
                  aria-pressed={scope === source}
                  onClick={(event) => setScope(source, event.currentTarget)}
                >
                  {notificationSources[source].shortLabel}
                </button>
              ))}
            </div>
          )}
        </div>
        <section
          role="tabpanel"
          id={`${id}-actions`}
          aria-labelledby={`${id}-actions-tab`}
          aria-busy={loading}
          hidden={tab !== 'actions'}
          data-pane="actions"
          className="activity-scroll scroll-fade notification-list"
        >
          {showActions && loadError && (
            <div className="notice error notification-source-error" role="alert">
              <p>
                Tindak lanjut Drawing Control belum dapat dimuat.
                {actions.items && actionsLoadedAt && (
                  <> Menampilkan hasil dari {formatDate(actionsLoadedAt)} WIB.</>
                )}
              </p>
              <button
                type="button"
                className="ghost"
                aria-disabled={pending}
                onClick={() => !pending && refresh()}
              >
                Coba lagi
              </button>
            </div>
          )}
          {!!visibleActions.length && (
            <ul className="notification-rows">
              {visibleActions.map((item) => (
                <li key={item.id} className="notification-task" data-unread={item.read ? undefined : ''}>
                  <span className="app-icon">
                    <Icon name="drawing" />
                  </span>
                  <div className="notification-task-body">
                    <div className="notification-task-meta">
                      <small>Drawing Control</small>
                      <div className="notification-task-meta-end">
                        {!item.read && <span className="badge success">Belum dibaca</span>}
                        <time
                          className="notification-time tabular-nums"
                          dateTime={item.createdAt}
                          title={`${formatDate(item.createdAt)} WIB`}
                        >
                          {formatCompactWib(item.createdAt)}
                        </time>
                      </div>
                    </div>
                    <strong>{item.title}</strong>
                    {item.body && <p>{item.body}</p>}
                    <div className="notification-task-actions">
                      <a
                        href={item.href}
                        className="secondary"
                        onClick={item.read ? undefined : (event) => openDrawing(event, item.id)}
                        onAuxClick={item.read ? undefined : (event) => openDrawing(event, item.id)}
                      >
                        {actionLabels[item.kind] ?? 'Buka detail'} <Icon name="arrow" />
                      </a>
                      {!item.read && (
                        <button
                          type="button"
                          className="ghost"
                          aria-disabled={reading.includes(item.id)}
                          onClick={(event) => {
                            const button = event.currentTarget;
                            const link = button.parentElement?.querySelector('a');
                            void markRead(item.id).then((saved) => {
                              if (
                                saved &&
                                (document.activeElement === button ||
                                  document.activeElement === document.body)
                              )
                                link?.focus();
                            });
                          }}
                        >
                          {reading.includes(item.id) ? 'Menyimpan…' : 'Tandai dibaca'}
                        </button>
                      )}
                    </div>
                    {readErrors.includes(item.id) && (
                      <p className="notice error" role="alert">
                        Status baca belum tersimpan. Coba lagi.
                      </p>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {loading && (
            <p className="empty" role="status">
              Memuat tindak lanjut…
            </p>
          )}
          {!visibleActions.length && !loading && (!showActions || !loadError) && (
            <p className="empty">
              {scope === 'all'
                ? 'Tidak ada tindak lanjut untuk Anda.'
                : 'Tidak ada tindak lanjut di aplikasi ini.'}
            </p>
          )}
        </section>
        <NotificationActivity
          id={`${id}-activity`}
          labelledBy={`${id}-activity-tab`}
          active={tab === 'activity'}
          sources={activitySources}
          readErrors={readErrors}
          onOpenDrawing={openDrawing}
        />
      </Overlay>
    </>
  );
}
