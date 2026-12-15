'use client';
import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { flushSync } from 'react-dom';
import {
  equipment,
  canConsume,
  casNavigation,
  drawingsNavigation,
  type StockDocument,
  stockDocumentLabels,
  type Identity,
} from '@plant/contracts';
import { Icon, type IconName } from './icon';
import { Overlay } from './overlay';
import { NotificationCenter } from './notification-center';
import type { NotificationSource } from './notification-activity';
import { ThemeToggle } from './theme';
import { LogoutButton } from './logout';
import { SidebarNavigation } from './sidebar-navigation';
import { BrandLogo } from './brand';
import { cartCount } from './r22-cart';
import { YoloProvider, useYoloMode } from './yolo';

export type ShellActive =
  'portal' | 'bag-filter' | 'consumables' | 'drawings' | 'compressed-air' | 'profile' | 'admin';
type Activity = {
  id: string;
  equipmentCode: string;
  wo: string;
  reason: string;
  positionCount: number | string;
  appId?: string;
  unit?: string;
};
type LinkItem = {
  label: string;
  href: string;
  icon: IconName;
  group: string;
  count?: number;
  countLabel?: string;
};
const batchLink = (item: Activity) =>
  item.appId === 'consumables'
    ? `/consumables/history?document=${encodeURIComponent(item.id)}`
    : `/bag-filter/equipment/${item.equipmentCode.toLowerCase()}?batch=${encodeURIComponent(item.id)}`;
export function Workspace(props: {
  identity: Identity;
  active: ShellActive;
  activePath?: string;
  activeEquipment?: string;
  children: React.ReactNode;
}) {
  useEffect(() => {
    // Feed scrollbars stay hidden until the user scrolls them (CSS `[data-scrolling]`).
    const timers = new WeakMap<Element, number>();
    const onScroll = (e: Event) => {
      const el = e.target;
      if (!(el instanceof Element) || !el.matches('.activity-scroll')) return;
      el.setAttribute('data-scrolling', '');
      clearTimeout(timers.get(el));
      timers.set(
        el,
        window.setTimeout(() => el.removeAttribute('data-scrolling'), 800),
      );
    };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => document.removeEventListener('scroll', onScroll, { capture: true });
  }, []);
  return (
    <YoloProvider eligible={!!props.identity.yoloAdmin}>
      <WorkspaceInner {...props} />
    </YoloProvider>
  );
}
function WorkspaceInner({
  identity,
  active,
  activeEquipment,
  activePath,
  children,
}: {
  identity: Identity;
  active: ShellActive;
  activePath?: string;
  activeEquipment?: string;
  children: React.ReactNode;
}) {
  const yolo = useYoloMode();
  const [modifier, setModifier] = useState('Ctrl');
  useEffect(() => setModifier(/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'), []);
  const [collapsed, setCollapsed] = useState(false),
    [mobile, setMobile] = useState(false),
    [drawer, setDrawer] = useState(false);
  const [command, setCommand] = useState(false),
    [query, setQuery] = useState(''),
    [results, setResults] = useState<Activity[]>([]),
    [searchBusy, setSearchBusy] = useState(false),
    [searchError, setSearchError] = useState(''),
    [cursor, setCursor] = useState(0),
    [recent, setRecent] = useState<LinkItem[]>([]);
  const [account, setAccount] = useState(false);
  const sidebar = useRef<HTMLElement>(null),
    mobileMenuButton = useRef<HTMLButtonElement>(null),
    accountButton = useRef<HTMLButtonElement>(null),
    commandInput = useRef<HTMLInputElement>(null),
    list = useRef<HTMLDivElement>(null),
    topbar = useRef<HTMLElement>(null);
  const grant = identity.grants.find((g) => g.appId === 'bag-filter');
  const bagGrant = !!grant;
  const stockGrant = canConsume(identity, 'read');
  const [cartCounts, setCartCounts] = useState<Record<string, number>>({});
  useEffect(() => {
    const update = () =>
      setCartCounts({
        consume: cartCount(identity.id, 'consume'),
        return: cartCount(identity.id, 'return'),
        picklist: cartCount(identity.id, 'picklist'),
      });
    update();
    window.addEventListener('r22-cart-change', update);
    return () => window.removeEventListener('r22-cart-change', update);
  }, [identity.id]);
  const stockLinks: LinkItem[] = stockGrant
    ? (
        [
          ['stock', 'Cari material', 'read'],
          ['consume', 'Consume Order', 'issue'],
          ['return', 'Return Order', 'return'],
          ['picklist', 'Penerimaan Picklist', 'receive'],
          ['history', 'Riwayat', 'read'],
          ['manage', 'Pengelolaan', 'manage'],
          ['audit', 'Audit', 'audit'],
        ] as const
      )
        .filter((v) => canConsume(identity, v[2]))
        .map(([path, label]) => ({
          label,
          href: '/consumables/' + path,
          icon: 'grid' as const,
          group: 'Consumable Room',
          count: cartCounts[path],
        }))
    : [];
  const drawingNavigation = drawingsNavigation(identity);
  const hasDrawingTasks = drawingNavigation.some((n) => n.key === 'tasks');
  const [drawingTasks, setDrawingTasks] = useState(0);
  const drawingLinks: LinkItem[] = drawingNavigation.map(({ key, label, href }) => ({
    label,
    href,
    icon: 'drawing',
    group: 'Drawing Control',
    ...(key === 'tasks' ? { count: drawingTasks, countLabel: `${drawingTasks} tugas menunggu` } : {}),
  }));
  const drawingsGrant = drawingLinks.length > 0;
  const casLinks: LinkItem[] = casNavigation(identity).map(({ label, href }) => ({
    label,
    href,
    icon: 'air',
    group: 'Compressed Air Supply',
  }));
  const casGrant = casLinks.length > 0;
  const sourceIds = useMemo<NotificationSource[]>(
    () => [
      ...(bagGrant ? (['bag-filter'] as const) : []),
      ...(stockGrant ? (['consumables'] as const) : []),
      ...(drawingsGrant ? (['drawings'] as const) : []),
      ...(casGrant ? (['compressed-air'] as const) : []),
    ],
    [bagGrant, stockGrant, drawingsGrant, casGrant],
  );
  const normalizeStock = (m: StockDocument): Activity => ({
    id: m.id,
    equipmentCode: m.hec || 'R22',
    wo: m.number,
    reason: stockDocumentLabels[m.type] + ' · ' + m.requesterName,
    positionCount: m.lineCount,
    unit: 'item',
    appId: 'consumables',
  });
  const [materialResults, setMaterialResults] = useState<LinkItem[]>([]);
  const links: LinkItem[] = [
    { label: 'Beranda', href: '/', icon: 'home', group: 'Halaman' },
    ...(grant ? [{ label: 'Bag Filter', href: '/bag-filter', icon: 'grid' as const, group: 'Halaman' }] : []),
    ...(stockGrant
      ? [{ label: 'Consumable Room', href: '/consumables', icon: 'grid' as const, group: 'Halaman' }]
      : []),
    ...(drawingLinks.length
      ? [{ label: 'Drawing Control', href: '/drawings', icon: 'drawing' as const, group: 'Halaman' }]
      : []),
    ...(casGrant
      ? [{ label: 'Compressed Air Supply', href: '/compressed-air', icon: 'air' as const, group: 'Halaman' }]
      : []),
    { label: 'Profil saya', href: '/profile', icon: 'user', group: 'Halaman' },
    ...(identity.portalAdmin
      ? [{ label: 'Kelola akses', href: '/admin', icon: 'settings' as const, group: 'Halaman' }]
      : []),
  ];
  const equipmentLinks: LinkItem[] = equipment
    .filter((e) => grant?.equipment.includes(e.code))
    .map((e) => ({
      label: e.code,
      href: `/bag-filter/equipment/${e.code.toLowerCase()}`,
      icon: 'grid',
      group: 'Equipment',
    }));
  const activeHref =
    activePath ||
    (activeEquipment
      ? `/bag-filter/equipment/${activeEquipment.toLowerCase()}`
      : active === 'portal'
        ? '/'
        : active === 'bag-filter'
          ? '/bag-filter'
          : `/${active}`);
  const flipSidebar = useCallback(
    () =>
      setCollapsed((value) => {
        try {
          localStorage.setItem('plant-sidebar', value ? 'expanded' : 'collapsed');
        } catch {}
        return !value;
      }),
    [],
  );
  // Pointer toggles animate as one layout change on the compositor; keyboard toggles stay instant.
  const toggleSidebar = useCallback(
    (animate = false) => {
      const root = document.documentElement;
      if (
        !animate ||
        !document.startViewTransition ||
        matchMedia('(prefers-reduced-motion: reduce)').matches
      ) {
        flipSidebar();
        return;
      }
      root.dataset.sidebarTransition = '';
      const transition = document.startViewTransition(() => flushSync(flipSidebar));
      void transition.finished.finally(() => delete root.dataset.sidebarTransition);
    },
    [flipSidebar],
  );
  // Phones: the top bar follows scroll direction once the viewport has settled.
  useEffect(() => {
    const bar = topbar.current;
    if (!mobile || !bar) return;
    const viewport = window.visualViewport;
    let last = scrollY,
      travel = 0,
      frame = 0,
      layoutHeight = innerHeight,
      visualHeight = viewport?.height ?? layoutHeight,
      ignoreScrollUntil = 0;
    const setHidden = (hidden: boolean) => bar.toggleAttribute('data-hidden', hidden);
    const update = (time: number) => {
      frame = 0;
      const height = innerHeight,
        visibleHeight = viewport?.height ?? height;
      // Clamp so iOS rubber-band overscroll at either end never reads as a direction change.
      const y = Math.min(Math.max(scrollY, 0), Math.max(0, document.documentElement.scrollHeight - height)),
        dy = y - last;
      last = y;
      if (height !== layoutHeight || visibleHeight !== visualHeight) {
        layoutHeight = height;
        visualHeight = visibleHeight;
        travel = 0;
        // Browser chrome can correct scrollY a few frames after reporting its new height.
        ignoreScrollUntil = time + 100;
      }
      const keepVisible = y <= bar.offsetHeight || bar.querySelector(':focus-visible');
      if (keepVisible) setHidden(false);
      if (time < ignoreScrollUntil || dy === 0) return;
      travel = Math.sign(dy) === Math.sign(travel) ? travel + dy : dy;
      if (keepVisible) return;
      if (travel > 24) setHidden(true);
      else if (travel < -8) setHidden(false);
    };
    const scheduleUpdate = () => {
      frame ||= requestAnimationFrame(update);
    };
    const show = () => setHidden(false);
    addEventListener('scroll', scheduleUpdate, { passive: true });
    addEventListener('resize', scheduleUpdate);
    viewport?.addEventListener('resize', scheduleUpdate);
    bar.addEventListener('focusin', show);
    return () => {
      removeEventListener('scroll', scheduleUpdate);
      removeEventListener('resize', scheduleUpdate);
      viewport?.removeEventListener('resize', scheduleUpdate);
      bar.removeEventListener('focusin', show);
      cancelAnimationFrame(frame);
      setHidden(false);
    };
  }, [mobile]);
  useEffect(() => {
    const media = matchMedia('(max-width: 767px)'),
      tablet = matchMedia('(max-width: 1279px)');
    const update = () => {
      setMobile(media.matches);
      let saved: string | null = null;
      try {
        saved = localStorage.getItem('plant-sidebar');
      } catch {}
      setCollapsed(saved ? saved === 'collapsed' : tablet.matches);
    };
    update();
    media.addEventListener('change', update);
    tablet.addEventListener('change', update);
    const key = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey) {
        if (e.key.toLowerCase() === 'k') {
          e.preventDefault();
          setCommand((v) => !v);
        }
        if (e.key.toLowerCase() === 'b') {
          e.preventDefault();
          if (media.matches) setDrawer((v) => !v);
          else toggleSidebar();
        }
      }
    };
    const outside = (e: PointerEvent) => {
      if (tablet.matches && !media.matches && sidebar.current && !sidebar.current.contains(e.target as Node))
        setCollapsed(true);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && tablet.matches) setCollapsed(true);
    };
    let swipeStart: { x: number; y: number } | null = null;
    const touchStart = (e: TouchEvent) => {
      const point = e.touches[0];
      swipeStart = media.matches && point.clientX <= 24 ? { x: point.clientX, y: point.clientY } : null;
    };
    const touchEnd = (e: TouchEvent) => {
      const point = e.changedTouches[0];
      if (swipeStart && point.clientX - swipeStart.x > 80 && Math.abs(point.clientY - swipeStart.y) < 60)
        setDrawer(true);
      swipeStart = null;
    };
    document.addEventListener('touchstart', touchStart, { passive: true });
    document.addEventListener('touchend', touchEnd, { passive: true });
    document.addEventListener('keydown', key);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    try {
      const stored = JSON.parse(localStorage.getItem(`plant-recent-${identity.id}`) || '[]') as LinkItem[];
      setRecent(
        stored
          .filter((item) => [...links, ...equipmentLinks].some((link) => link.href === item.href))
          .slice(0, 5),
      );
    } catch {}
    return () => {
      media.removeEventListener('change', update);
      tablet.removeEventListener('change', update);
      document.removeEventListener('keydown', key);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
      document.removeEventListener('touchstart', touchStart);
      document.removeEventListener('touchend', touchEnd);
    };
  }, [identity.id, toggleSidebar]);
  useEffect(() => {
    if (!command || !sourceIds.length) {
      setResults([]);
      setMaterialResults([]);
      return;
    }
    const abort = new AbortController();
    const timer = setTimeout(() => {
      setSearchBusy(true);
      setSearchError('');
      const qTrim = query.trim();
      const usePortalSearch =
        qTrim.length >= 2 && (sourceIds.includes('consumables') || sourceIds.includes('drawings'));

      const fetchDiscovery = async (source: NotificationSource) => {
        const r = await fetch('/' + source + '/api/discovery?q=' + encodeURIComponent(query), {
          cache: 'no-store',
          signal: abort.signal,
        });
        if (!r.ok) throw Error(source + ': pencarian tidak tersedia.');
        return { source, data: await r.json() };
      };

      const directSources = usePortalSearch
        ? sourceIds.filter((s) => s !== 'consumables' && s !== 'drawings')
        : sourceIds;
      const fallbackSources = usePortalSearch
        ? sourceIds.filter((s) => s === 'consumables' || s === 'drawings')
        : [];

      const portalPromise = usePortalSearch
        ? (async () => {
            try {
              const r = await fetch('/api/search?q=' + encodeURIComponent(query), {
                cache: 'no-store',
                signal: abort.signal,
              });
              if (!r.ok) throw Error('fallback');
              const data = (await r.json()) as {
                engine?: string;
                materials?: Array<{ id: string; mmid: string; description: string; commonName?: string }>;
                documents?: StockDocument[];
                drawings?: Array<{ id: string; number: string | null; title: string | null; hac: string }>;
                requests?: Array<{ id: string; number: string; hac: string }>;
              };
              if (data.engine !== 'meilisearch') throw Error('fallback');
              const out: Array<{ source: NotificationSource; data: Record<string, unknown> }> = [];
              if (sourceIds.includes('consumables')) {
                out.push({
                  source: 'consumables',
                  data: { items: data.documents ?? [], materials: data.materials ?? [] },
                });
              }
              if (sourceIds.includes('drawings')) {
                out.push({
                  source: 'drawings',
                  data: { drawings: data.drawings ?? [], requests: data.requests ?? [] },
                });
              }
              return out;
            } catch (err) {
              if (abort.signal.aborted) throw err;
              const settled = await Promise.allSettled(fallbackSources.map(fetchDiscovery));
              return settled.map((item) => {
                if (item.status === 'rejected') throw item.reason;
                return item.value;
              });
            }
          })()
        : Promise.resolve([] as Array<{ source: NotificationSource; data: Record<string, unknown> }>);

      void Promise.allSettled([
        ...directSources.map(fetchDiscovery),
        portalPromise.then((items) => ({ portalItems: items })),
      ])
        .then((settled) => {
          if (abort.signal.aborted) return;
          const unwrapped: Array<
            PromiseSettledResult<{ source: NotificationSource; data: Record<string, any> }>
          > = [];
          for (const entry of settled) {
            if (entry.status === 'rejected') {
              unwrapped.push(entry);
            } else if ('portalItems' in entry.value) {
              for (const item of entry.value.portalItems) {
                unwrapped.push({ status: 'fulfilled', value: item });
              }
            } else {
              unwrapped.push({ status: 'fulfilled', value: entry.value });
            }
          }
          const activities: Activity[] = [],
            materials: LinkItem[] = [],
            errors: string[] = [];
          for (const r of unwrapped) {
            if (r.status === 'rejected') {
              errors.push(String(r.reason?.message));
              continue;
            }
            const { source, data } = r.value;
            if (source === 'bag-filter') activities.push(...data.items);
            else if (source === 'compressed-air') {
              materials.push(
                ...data.equipment.map(
                  (e: { id: string; sec: string; areaId: string; areaLabel: string }) => ({
                    label: `${e.sec} · ${e.areaLabel}`,
                    href: '/compressed-air/inspection/' + e.areaId,
                    icon: 'air' as const,
                    group: 'Aset udara tekan',
                  }),
                ),
              );
            } else if (source === 'drawings') {
              materials.push(
                ...data.drawings.map(
                  (d: { id: string; number: string | null; title: string | null; hac: string }) => ({
                    label: `${d.number ?? 'Draft'} · ${d.title ?? d.hac}`,
                    href: '/drawings/library/' + d.id,
                    icon: 'drawing' as const,
                    group: 'Drawing',
                  }),
                ),
                ...data.requests.map((r: { id: string; number: string; hac: string }) => ({
                  label: `${r.number} · ${r.hac}`,
                  href: '/drawings/requests/' + r.id,
                  icon: 'drawing' as const,
                  group: 'Drawing Request',
                })),
              );
            } else {
              activities.push(...data.items.map(normalizeStock));
              materials.push(
                ...data.materials.map(
                  (m: { id: string; mmid: string; description: string; commonName?: string }) => ({
                    label: m.mmid + ' · ' + (m.commonName || m.description),
                    href: '/consumables/stock?material=' + m.id,
                    icon: 'grid' as const,
                    group: 'Material',
                  }),
                ),
              );
            }
          }
          setResults(activities);
          setMaterialResults(materials);
          setSearchError(errors.join(' '));
        })
        .finally(() => {
          if (!abort.signal.aborted) setSearchBusy(false);
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [command, query, sourceIds]);
  const remember = (link: LinkItem) => {
    try {
      localStorage.setItem(
        `plant-recent-${identity.id}`,
        JSON.stringify([link, ...recent.filter((r) => r.href !== link.href)].slice(0, 5)),
      );
    } catch {}
  };
  const matches = [
    ...(!query ? recent.map((r) => ({ ...r, group: 'Terakhir dibuka' })) : []),
    ...links.filter((l) => l.label.toLowerCase().includes(query.toLowerCase())),
    ...equipmentLinks.filter((l) => l.label.toLowerCase().includes(query.toLowerCase())),
    ...stockLinks.filter((l) => l.label.toLowerCase().includes(query.toLowerCase())),
    ...drawingLinks.filter((l) => l.label.toLowerCase().includes(query.toLowerCase())),
    ...casLinks.filter((l) => l.label.toLowerCase().includes(query.toLowerCase())),
    ...materialResults,
    ...results.map((item) => ({
      label: `${item.wo || 'Tanpa WO'} · ${item.equipmentCode}`,
      href: batchLink(item),
      icon: 'clock' as const,
      group: item.appId === 'consumables' ? 'Transaksi material' : 'Penggantian bag',
      detail: `${item.reason} · ${item.positionCount} ${item.unit || 'bag'}`,
    })),
  ];
  const side = (
    <aside ref={sidebar} className="sidebar" aria-label="Sidebar">
      <div className="sidebar-brand-row">
        <a href="/" className="brand" aria-label="TQ-CMMS · Kembali ke Beranda">
          <BrandLogo compact={collapsed && !mobile} />
        </a>
        {mobile && (
          <button
            type="button"
            className="icon-button ghost sidebar-close"
            aria-label="Tutup Navigasi"
            onClick={() => setDrawer(false)}
          >
            <Icon name="x" />
          </button>
        )}
      </div>
      <p className="nav-label sidebar-label">Ruang kerja</p>
      <SidebarNavigation
        identity={identity}
        activeHref={activeHref}
        context={active}
        compact={collapsed && !mobile}
        equipmentLinks={equipmentLinks}
        stockLinks={stockLinks}
        drawingLinks={drawingLinks}
        casLinks={casLinks}
      />
      <div className="sidebar-bottom">
        <button
          type="button"
          className="collapse-row"
          aria-label={collapsed ? 'Perluas sidebar' : 'Ciutkan sidebar'}
          aria-expanded={!collapsed}
          onClick={() => toggleSidebar(true)}
        >
          <span className="nav-icon">
            <Icon name="collapse" style={collapsed ? { transform: 'rotate(180deg)' } : undefined} />
          </span>
          <span className="sidebar-label">Ciutkan sidebar</span>
          <kbd className="sidebar-label">{modifier} B</kbd>
        </button>
      </div>
    </aside>
  );
  return (
    <div
      className={`shell${collapsed ? ' is-collapsed' : ''}`}
      data-sidebar={collapsed ? 'collapsed' : 'expanded'}
    >
      <a href="#main-content" className="skip-link">
        Lewati ke konten utama
      </a>
      {!mobile ? (
        side
      ) : (
        <Overlay
          id="mobile-navigation-drawer"
          open={drawer}
          onClose={() => setDrawer(false)}
          title="Navigasi"
          kind="drawer"
          anchor={mobileMenuButton}
          hideTitle
        >
          {side}
        </Overlay>
      )}
      <div className="workspace">
        <header ref={topbar} className="topbar">
          <button
            ref={mobileMenuButton}
            type="button"
            className="icon-button mobile-menu"
            aria-label="Buka navigasi"
            aria-expanded={drawer}
            aria-controls="mobile-navigation-drawer"
            onClick={() => setDrawer(true)}
          >
            <Icon name="menu" />
          </button>
          <a className="mobile-brand" href="/" aria-label="Beranda Portal TQ-CMMS">
            <BrandLogo />
          </a>
          <button
            type="button"
            className="search-trigger"
            aria-label="Pencarian cepat"
            onClick={() => {
              setCommand(true);
              setCursor(0);
            }}
          >
            <Icon name="search" />
            <span>Pencarian cepat</span>
            <kbd>{modifier} K</kbd>
          </button>
          <div className="topbar-actions">
            <ThemeToggle />
            {!!sourceIds.length && (
              <NotificationCenter
                key={identity.id}
                activeApp={active}
                sources={sourceIds}
                drawingTasks={hasDrawingTasks}
                onTaskCount={setDrawingTasks}
              />
            )}
            <button
              ref={accountButton}
              type="button"
              className="user-menu-trigger"
              aria-label="Menu akun"
              onClick={() => setAccount(true)}
            >
              <span className="avatar">{identity.name.slice(0, 1)}</span>
              <span>
                <strong>{identity.name}</strong>
                <small>{identity.email}</small>
              </span>
              <Icon name="chevron" />
            </button>
          </div>
        </header>
        {yolo.active && (
          <div className="yolo-banner" role="status">
            <span className="yolo-banner-text">
              <span className="yolo-badge-pill">
                <Icon name="shield" />
                YOLO AKTIF
              </span>
              <span>Hapus permanen dan edit paksa aktif pada sesi tab ini.</span>
            </span>
            <span className="yolo-banner-actions">
              <a className="secondary small yolo-banner-btn" href="/admin?tab=yolo">
                Buka Workbench
              </a>
              <button
                type="button"
                className="secondary small yolo-banner-btn"
                onClick={() => yolo.setActive(false)}
              >
                Matikan
              </button>
            </span>
          </div>
        )}
        {identity.yoloBypassedApps?.includes(active) && (
          <div className="yolo-bypass-notice" role="status">
            <Icon name="shield" />
            <span>
              Aplikasi ini sedang nonaktif atau di luar grant reguler, diakses melalui bypass{' '}
              <span className="code-text">YOLO_ADMIN_EMAILS</span>.
            </span>
          </div>
        )}
        <main id="main-content" tabIndex={-1} className="page-content">
          {children}
        </main>
        <footer className="footer">
          <span>TQ-CMMS</span>
          <span>
            Developed by{' '}
            <a href="https://linearsaf.com/" target="_blank" rel="noopener noreferrer">
              LinearSAF
            </a>{' '}
            • © 2026
          </span>
        </footer>
      </div>
      <Overlay
        open={command}
        onClose={() => setCommand(false)}
        title="Pencarian cepat"
        kind="command"
        hideTitle
      >
        <div className="command-search">
          <Icon name="search" />
          <input
            ref={commandInput}
            autoFocus
            aria-label="Cari di aplikasi Anda"
            placeholder="Cari di aplikasi Anda"
            maxLength={200}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setCursor(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                const next =
                  (cursor + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % Math.max(1, matches.length);
                setCursor(next);
                list.current?.querySelectorAll<HTMLElement>('a')[next]?.scrollIntoView({ block: 'nearest' });
              }
              if (e.key === 'Enter' && matches[cursor]) {
                remember(matches[cursor]);
                location.assign(matches[cursor].href);
              }
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <div className="command-results scroll-fade" ref={list}>
          {matches.map((link, i) => (
            <div key={`${link.group}-${link.href}`}>
              {(i === 0 || matches[i - 1].group !== link.group) && (
                <p className="menu-group-label">{link.group}</p>
              )}
              <a
                className={`command-result${cursor === i ? ' is-highlighted' : ''}`}
                href={link.href}
                onPointerMove={() => setCursor(i)}
                onClick={() => remember(link)}
              >
                <Icon name={link.icon} />
                <span>
                  {link.label}
                  {'detail' in link && <small>{String(link.detail)}</small>}
                </span>
                <Icon name="arrow" />
              </a>
            </div>
          ))}
          {searchBusy && <p className="loading-line">Mencari data…</p>}
          {searchError && (
            <p className="notice error" role="alert">
              {searchError}
            </p>
          )}
          {!matches.length && !searchBusy && <p className="empty">Tidak ada hasil.</p>}
        </div>
        <div className="command-footer">
          ↑↓ Navigasi <span>↵ Buka</span>
          <span>Esc Tutup</span>
        </div>
      </Overlay>
      <Overlay
        open={account}
        onClose={() => setAccount(false)}
        title={identity.name}
        kind="menu"
        placement="bottom-end"
        anchor={accountButton}
        className="overlay-menu-account"
      >
        <p className="fine">{identity.email}</p>
        <a href="/profile" className="menu-item">
          <Icon name="user" />
          Profil saya
        </a>
        <a href="/auth/change-password" className="menu-item">
          <Icon name="settings" />
          Ganti password
        </a>
        {yolo.eligible && (
          <>
            <a href="/admin?tab=yolo" className="menu-item">
              <Icon name="database" />
              YOLO Workbench
            </a>
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                yolo.toggle();
                setAccount(false);
              }}
            >
              <Icon name="bolt" />
              {yolo.active ? 'Matikan YOLO-MODE' : 'Aktifkan YOLO-MODE'}
            </button>
          </>
        )}
        <LogoutButton />
      </Overlay>
    </div>
  );
}
