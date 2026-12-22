'use client';
import { Fragment, useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import {
  formatDate,
  formatDateWib,
  formatPersonName,
  formatTimeWib,
  stockDocumentLabels,
  type NotificationItem,
  type StockDocument,
} from '@plant/contracts';
import { Icon, type IconName } from './icon';

const anomalyPattern = /\b(bocor|sobek|rusak|breakdown|ditolak|kritis)\b/i;

function formatReasonLabel(value: string | null | undefined): string {
  const trimmed = (value ?? '').trim();
  if (!trimmed) return '';
  if (trimmed === trimmed.toLowerCase()) {
    return trimmed[0].toLocaleUpperCase('id-ID') + trimmed.slice(1);
  }
  return trimmed;
}

function renderActivityBody(body: string) {
  const parts = body.split(' · ');
  if (!parts.some((part) => anomalyPattern.test(part))) return body;
  return parts.map((part, index) => (
    <Fragment key={`${index}-${part}`}>
      {index > 0 && ' · '}
      {anomalyPattern.test(part) ? <span className="notification-anomaly">{part}</span> : part}
    </Fragment>
  ));
}

export const notificationSources = {
  'bag-filter': { label: 'Bag Filter', shortLabel: 'Bag Filter', icon: 'bagFilter' },
  consumables: { label: 'Consumable Room R22', shortLabel: 'Consumable', icon: 'handTruck' },
  drawings: { label: 'Drawing Control', shortLabel: 'Drawing', icon: 'drawing' },
  'compressed-air': { label: 'Compressed Air Supply', shortLabel: 'Compressed Air', icon: 'air' },
} satisfies Record<string, { label: string; shortLabel: string; icon: IconName }>;
export type NotificationSource = keyof typeof notificationSources;

type ActivityItem = Pick<NotificationItem, 'id' | 'title' | 'body' | 'createdAt' | 'href'> & {
  read?: boolean;
};
type ReplacementEntry = {
  id: string;
  wo: string;
  equipmentCode: string;
  positionCount: number;
  reason?: string | null;
  actorName: string;
  createdAt: string;
};
type FeedPage<T = ActivityItem> = { items: T[]; nextCursor: string | null };
type PageRequest = { source: NotificationSource; cursor: string | null };
type PageState = FeedPage & { loadedAt?: string; failed?: PageRequest };

async function activityPage({ source, cursor }: PageRequest, signal: AbortSignal): Promise<FeedPage> {
  const query = cursor ? '?cursor=' + encodeURIComponent(cursor) : '';
  const response = await fetch(`/${source}/api/activity${query}`, { cache: 'no-store', signal });
  if (!response.ok || response.redirected) throw response;
  if (source === 'bag-filter') {
    const page: FeedPage<ReplacementEntry> = await response.json();
    return {
      ...page,
      items: page.items.map((item) => ({
        id: item.id,
        title: `Penggantian bag ${item.equipmentCode}`,
        body: [
          item.wo,
          `${item.positionCount} bag`,
          formatReasonLabel(item.reason),
          formatPersonName(item.actorName),
        ]
          .filter(Boolean)
          .join(' · '),
        createdAt: item.createdAt,
        href: `/bag-filter/equipment/${item.equipmentCode.toLowerCase()}?batch=${encodeURIComponent(item.id)}`,
      })),
    };
  }
  if (source === 'consumables') {
    const page: FeedPage<StockDocument> = await response.json();
    return {
      ...page,
      items: page.items.map((item) => ({
        id: item.id,
        title: `${stockDocumentLabels[item.type]} · ${item.number}`,
        body: [item.hec, `${item.lineCount} item`, formatPersonName(item.requesterName)]
          .filter(Boolean)
          .join(' · '),
        createdAt: item.createdAt,
        href: `/consumables/history?document=${encodeURIComponent(item.id)}`,
      })),
    };
  }
  return response.json();
}

export function NotificationActivity({
  active,
  id,
  labelledBy,
  sources,
  readErrors,
  onOpenDrawing,
}: {
  active: boolean;
  id: string;
  labelledBy: string;
  sources: NotificationSource[];
  readErrors: string[];
  onOpenDrawing: (event: MouseEvent<HTMLAnchorElement>, id: string) => void;
}) {
  const [pages, setPages] = useState<Partial<Record<NotificationSource, PageState>>>({});
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);

  const load = useCallback(async (requests: PageRequest[]) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    await Promise.all(
      requests.map(async (entry) => {
        const { source, cursor } = entry;
        try {
          const page = await activityPage(entry, controller.signal);
          if (controller.signal.aborted) return;
          const loadedAt = new Date().toISOString();
          setPages((prior) => ({
            ...prior,
            [source]: {
              ...page,
              loadedAt,
              items: cursor ? [...(prior[source]?.items ?? []), ...page.items] : page.items,
            },
          }));
        } catch (error) {
          if (controller.signal.aborted) return;
          const denied = error instanceof Response && (error.redirected || [401, 403].includes(error.status));
          setPages((prior) => {
            const previous = denied ? undefined : prior[source];
            return {
              ...prior,
              [source]: {
                items: [],
                nextCursor: null,
                ...previous,
                failed: denied ? { source, cursor: null } : entry,
              },
            };
          });
        }
      }),
    );
    if (!controller.signal.aborted) setPending(false);
  }, []);

  useEffect(() => {
    if (!active) return;
    void load(sources.map((source) => ({ source, cursor: null })));
    return () => request.current?.abort();
  }, [active, sources, load]);

  const failures = sources.flatMap((source) => pages[source]?.failed ?? []);
  const more = sources.flatMap((source) => {
    const page = pages[source];
    return !page?.failed && page?.nextCursor ? [{ source, cursor: page.nextCursor }] : [];
  });
  const items = sources
    .flatMap((source) => (pages[source]?.items ?? []).map((item) => ({ ...item, source })))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  const groups: Array<{ date: string; items: typeof items }> = [];
  for (const item of items) {
    const date = formatDateWib(item.createdAt);
    const current = groups.at(-1);
    if (current && current.date === date) current.items.push(item);
    else groups.push({ date, items: [item] });
  }
  const loading = active && (pending || sources.some((source) => !pages[source]));
  const sparseActivity =
    !loading && !failures.length && !more.length && items.length > 0 && items.length <= 2;

  return (
    <section
      role="tabpanel"
      id={id}
      aria-labelledby={labelledBy}
      aria-busy={loading}
      hidden={!active}
      data-pane="activity"
      className="activity-scroll scroll-fade notification-list"
    >
      <div className="notification-pane-inner">
        {!!failures.length && (
          <div className="notice error notification-source-error" role="alert">
            {failures.map(({ source }) => {
              const updated = pages[source]?.loadedAt;
              return (
                <p key={source}>
                  Aktivitas {notificationSources[source].label} belum dapat dimuat.
                  {updated && <> Menampilkan hasil dari {formatDate(updated)}.</>}
                </p>
              );
            })}
            <button
              type="button"
              className="ghost"
              aria-disabled={loading}
              onClick={() => !loading && void load(failures)}
            >
              Coba lagi
            </button>
          </div>
        )}
        {!!groups.length && (
          <div className="notification-groups">
            {groups.map((group) => (
              <div key={group.date} className="notification-date-group">
                <p className="notification-date-heading">{group.date}</p>
                <ul className="notification-rows">
                  {group.items.map((item) => {
                    const app = notificationSources[item.source];
                    const openDrawing = item.source === 'drawings' && item.read === false;
                    return (
                      <li key={item.source + ':' + item.id}>
                        <a
                          href={item.href}
                          className="activity-row"
                          onClick={openDrawing ? (event) => onOpenDrawing(event, item.id) : undefined}
                          onAuxClick={openDrawing ? (event) => onOpenDrawing(event, item.id) : undefined}
                        >
                          <span className="app-icon">
                            <Icon name={app.icon} />
                          </span>
                          <span>
                            <span className="notification-row-head">
                              <small>{app.label}</small>
                              <time
                                className="notification-time tabular-nums"
                                dateTime={item.createdAt}
                                title={formatDate(item.createdAt)}
                              >
                                {formatTimeWib(item.createdAt)}
                              </time>
                            </span>
                            <strong>{item.title}</strong>
                            {item.body && <small>{renderActivityBody(item.body)}</small>}
                          </span>
                        </a>
                        {openDrawing && readErrors.includes(item.id) && (
                          <p className="notice error notification-source-error" role="alert">
                            Status baca belum tersimpan. Pilih item lagi untuk membuka detail.
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        )}
        {sparseActivity && (
          <p className="notification-sparse-note">Tidak ada aktivitas lain yang tercatat.</p>
        )}
        {loading && !items.length && (
          <p className="empty" role="status">
            Memuat aktivitas…
          </p>
        )}
        {!items.length && !loading && !failures.length && <p className="empty">Belum ada aktivitas.</p>}
        {!!more.length && (
          <button
            type="button"
            className="ghost notification-more"
            aria-disabled={loading}
            onClick={() => !loading && void load(more)}
          >
            {loading ? 'Memuat aktivitas…' : 'Muat aktivitas sebelumnya'}
          </button>
        )}
      </div>
    </section>
  );
}
