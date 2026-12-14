'use client';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { formatCompactWib, formatDate, type ActionableNotifications } from '@plant/contracts';
import { Icon } from './icon';
import { FilterChipRow } from './filter-chip-row';
import { NotificationActivity, notificationSources, type NotificationSource } from './notification-activity';
import { Overlay } from './overlay';

export const DRAWING_TASKS_REFRESHED_EVENT = 'plant-drawing-tasks-refreshed';

const endpoint = '/drawings/api/notifications';
const tabs = { actions: 'Perlu tindakan', activity: 'Aktivitas' } as const;
const DESKTOP_MIN_PANEL_HEIGHT = 200;
const DESKTOP_MAX_PANEL_HEIGHT = 420;
const DESKTOP_BREAKPOINT = 640;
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
  const bodyRef = useRef<HTMLDivElement>(null);
  const request = useRef<AbortController | null>(null);
  const writes = useRef(new Map<string, Promise<boolean>>());
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>('actions');
  const [actionScope, setActionScope] = useState<Scope>('all');
  const [activityScope, setActivityScope] = useState<Scope>('all');
  const [actions, setActions] = useState(empty);
  const [actionsLoadedAt, setActionsLoadedAt] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [refreshIndex, setRefreshIndex] = useState(0);
  const [readErrors, setReadErrors] = useState<string[]>([]);
  const [reading, setReading] = useState<string[]>([]);
  const [bodyHeight, setBodyHeight] = useState<number | null>(null);
  const [heightReady, setHeightReady] = useState(false);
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
        if (activeApp === 'drawings') window.dispatchEvent(new Event(DRAWING_TASKS_REFRESHED_EVENT));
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
  }, [activeApp, drawingTasks, includeItems, onTaskCount, refreshIndex]);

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
  const actionCount = drawingTasks ? unread || actions.taskCount : 0;
  const visibleActions = showActions ? (actions.items ?? []) : [];
  const loading = includeItems && !actions.items && !loadError;
  const unlistedTasks = showActions && !loading && !loadError ? actions.taskCount - visibleActions.length : 0;
  const scope = tab === 'actions' ? actionScope : activityScope;
  const actionRowCount = visibleActions.length + (unlistedTasks > 0 ? 1 : 0);
  const sparseActions = !loading && actionRowCount > 0 && actionRowCount <= 2;

  useLayoutEffect(() => {
    if (!open) {
      setBodyHeight(null);
      setHeightReady(false);
      return;
    }
    const body = bodyRef.current;
    if (!body) return;

    let raf1 = 0;
    let raf2 = 0;
    const measure = () => {
      if (window.innerWidth < DESKTOP_BREAKPOINT) {
        setBodyHeight(null);
        return;
      }
      const dialog = body.closest<HTMLDialogElement>('dialog');
      if (dialog && !dialog.open) return;
      const pane = body.querySelector<HTMLElement>(`.notification-list[data-pane="${tab}"]`);
      const inner = pane?.querySelector<HTMLElement>('.notification-pane-inner');
      if (!pane || !inner) return;
      const content = body.parentElement;
      let chromeHeight = 0;
      if (content) {
        for (const child of Array.from(content.children)) {
          if (child !== body) chromeHeight += (child as HTMLElement).getBoundingClientRect().height;
        }
      }
      if (chromeHeight <= 0) return;
      const anchorTop = parseFloat(dialog?.style.getPropertyValue('--anchor-top') || '') || 64;
      const maxPanel = Math.min(
        DESKTOP_MAX_PANEL_HEIGHT,
        Math.max(DESKTOP_MIN_PANEL_HEIGHT, window.innerHeight - anchorTop - 16),
      );
      const minBody = Math.max(76, DESKTOP_MIN_PANEL_HEIGHT - chromeHeight);
      const maxBody = Math.max(minBody, maxPanel - chromeHeight);
      const paneStyle = getComputedStyle(pane);
      const padY = (parseFloat(paneStyle.paddingTop) || 0) + (parseFloat(paneStyle.paddingBottom) || 0);
      const natural = Math.ceil(inner.getBoundingClientRect().height + padY);
      const clamped = Math.round(Math.max(minBody, Math.min(natural, maxBody)));
      setBodyHeight((prev) => (prev === clamped ? prev : clamped));
    };

    measure();
    raf1 = requestAnimationFrame(() => {
      measure();
      raf2 = requestAnimationFrame(() => setHeightReady(true));
    });

    const pane = body.querySelector<HTMLElement>(`.notification-list[data-pane="${tab}"]`);
    const inner = pane?.querySelector<HTMLElement>('.notification-pane-inner');
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (inner) observer?.observe(inner);
    window.addEventListener('resize', measure);
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [open, tab, scope, visibleActions.length, unlistedTasks, loading, loadError]);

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
            <FilterChipRow<Scope>
              label="Filter aplikasi"
              className="notification-filters"
              chipClassName="notification-filter-chip"
              options={[
                { value: 'all', label: 'Semua' },
                ...sources.map((source) => ({
                  value: source,
                  label: notificationSources[source].shortLabel,
                })),
              ]}
              value={scope}
              onChange={tab === 'actions' ? setActionScope : setActivityScope}
            />
          )}
        </div>
        <div
          ref={bodyRef}
          className="notification-body"
          data-height-ready={heightReady ? '' : undefined}
          style={bodyHeight !== null ? { height: `${bodyHeight}px` } : undefined}
        >
          <section
            role="tabpanel"
            id={`${id}-actions`}
            aria-labelledby={`${id}-actions-tab`}
            aria-busy={loading}
            hidden={tab !== 'actions'}
            data-pane="actions"
            className="activity-scroll scroll-fade notification-list"
          >
            <div className="notification-pane-inner">
              {showActions && loadError && (
                <div className="notice error notification-source-error" role="alert">
                  <p>
                    Tindak lanjut Drawing Control belum dapat dimuat.
                    {actions.items && actionsLoadedAt && (
                      <> Menampilkan hasil dari {formatDate(actionsLoadedAt)}.</>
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
                              title={formatDate(item.createdAt)}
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
              {unlistedTasks > 0 && (
                <a href="/drawings/tasks" className="activity-row notification-shortcut-row">
                  <span className="app-icon">
                    <Icon name="drawing" />
                  </span>
                  <span>
                    <small>Drawing Control</small>
                    <strong>Buka Tugas Saya</strong>
                    <small>
                      {unlistedTasks} tugas{visibleActions.length > 0 ? ' lain' : ''} menunggu tindakan
                    </small>
                  </span>
                  <Icon name="chevron" className="notification-row-chevron" />
                </a>
              )}
              {sparseActions && (
                <p className="notification-sparse-note">Tidak ada tugas lain yang menunggu.</p>
              )}
              {!visibleActions.length && unlistedTasks <= 0 && !loading && (!showActions || !loadError) && (
                <p className="empty">
                  {scope === 'all'
                    ? 'Tidak ada tindak lanjut untuk Anda.'
                    : 'Tidak ada tindak lanjut di aplikasi ini.'}
                </p>
              )}
            </div>
          </section>
          <NotificationActivity
            id={`${id}-activity`}
            labelledBy={`${id}-activity-tab`}
            active={tab === 'activity'}
            sources={activitySources}
            readErrors={readErrors}
            onOpenDrawing={openDrawing}
          />
        </div>
      </Overlay>
    </>
  );
}
