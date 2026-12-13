'use client';
import { useEffect, useRef, useState, useCallback } from 'react';
import { flushSync } from 'react-dom';
import {
  equipment,
  formatDate,
  canConsume,
  casNavigation,
  drawingsNavigation,
  formatQuantity,
  type Movement,
  type StockDocument,
  stockDocumentLabels,
  type Identity,
} from '@plant/contracts';
import { Icon, type IconName } from './icon';
import { Overlay } from './overlay';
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
  brand: string | null;
  positionCount: number | string;
  appId?: string;
  /** Drawing Control dan Compressed Air Supply: tautan dan judul notifikasi. */
  href?: string;
  title?: string;
  unit?: string;
  actorName: string;
  installedAt: string;
  createdAt: string;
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
  item.href
    ? item.href
    : item.appId === 'consumables'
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
      if (!(el instanceof Element) || !el.matches('.activity-scroll, .portal-feed-filters')) return;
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
  const [notifications, setNotifications] = useState(false),
    [items, setItems] = useState<Activity[]>([]),
    [noticeError, setNoticeError] = useState(''),
    [unread, setUnread] = useState(false);
  const [account, setAccount] = useState(false);
  const sidebar = useRef<HTMLElement>(null),
    mobileMenuButton = useRef<HTMLButtonElement>(null),
    notificationButton = useRef<HTMLButtonElement>(null),
    accountButton = useRef<HTMLButtonElement>(null),
    commandInput = useRef<HTMLInputElement>(null),
    list = useRef<HTMLDivElement>(null),
    topbar = useRef<HTMLElement>(null);
  const grant = identity.grants.find((g) => g.appId === 'bag-filter');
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
  useEffect(() => {
    if (!hasDrawingTasks) return;
    const load = () =>
      fetch('/drawings/api/tasks/count', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => typeof d?.count === 'number' && setDrawingTasks(d.count))
        .catch(() => undefined);
    void load();
    const timer = setInterval(() => !document.hidden && void load(), 60000);
    return () => clearInterval(timer);
  }, [hasDrawingTasks]);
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
  const sourceIds = [
    ...(grant ? ['bag-filter'] : []),
    ...(stockGrant ? ['consumables'] : []),
    ...(drawingsGrant ? ['drawings'] : []),
    ...(casGrant ? ['compressed-air'] : []),
  ];
  const normalizeStock = (m: StockDocument): Activity => ({
    id: m.id,
    equipmentCode: m.hec || 'R22',
    wo: m.number,
    reason: stockDocumentLabels[m.type] + ' · ' + m.requesterName,
    brand: 'R22',
    positionCount: m.lineCount,
    unit: 'item',
    actorName: m.actorName,
    installedAt: m.createdAt,
    createdAt: m.createdAt,
    appId: 'consumables',
  });
  const normalizeNotice =
    (appId: string) =>
    (n: { id: string; title: string; body: string; href: string; createdAt: string }): Activity => ({
      id: n.id,
      equipmentCode: '',
      wo: '',
      reason: n.body,
      brand: null,
      positionCount: '',
      actorName: '',
      installedAt: n.createdAt,
      createdAt: n.createdAt,
      appId,
      href: n.href,
      title: n.title,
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
  // Phones: the top bar slides away while reading down and returns on any upward scroll, as in Safari.
  useEffect(() => {
    const bar = topbar.current;
    if (!mobile || !bar) return;
    let last = scrollY,
      travel = 0,
      frame = 0;
    const setHidden = (hidden: boolean) => bar.toggleAttribute('data-hidden', hidden);
    const update = () => {
      frame = 0;
      // Clamp so iOS rubber-band overscroll at either end never reads as a direction change.
      const y = Math.min(Math.max(scrollY, 0), document.documentElement.scrollHeight - innerHeight),
        dy = y - last;
      last = y;
      travel = Math.sign(dy) === Math.sign(travel) ? travel + dy : dy;
      if (y <= bar.offsetHeight || bar.querySelector(':focus-visible')) setHidden(false);
      else if (travel > 24) setHidden(true);
      else if (travel < -8) setHidden(false);
    };
    const onScroll = () => {
      frame ||= requestAnimationFrame(update);
    };
    const show = () => setHidden(false);
    addEventListener('scroll', onScroll, { passive: true });
    bar.addEventListener('focusin', show);
    return () => {
      removeEventListener('scroll', onScroll);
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
  const loadActivity = useCallback(async () => {
    const sources = sourceIds;
    const results = await Promise.allSettled(
      sources.map(async (source) => {
        const r = await fetch('/' + source + '/api/activity', { cache: 'no-store' });
        if (!r.ok) throw Error(source + ': aktivitas belum dapat dimuat.');
        const d = await r.json();
        return {
          source,
          items:
            source === 'consumables'
              ? d.items.map(normalizeStock)
              : source === 'drawings' || source === 'compressed-air'
                ? d.items.map(normalizeNotice(source))
                : (d.items.map((i: Activity) => ({ ...i, appId: source })) as Activity[]),
        };
      }),
    );
    const all: Activity[] = [];
    let unseen = false;
    const errors: string[] = [];
    for (const result of results) {
      if (result.status === 'rejected') {
        errors.push(String(result.reason?.message || 'Aktivitas tidak tersedia.'));
        continue;
      }
      const { source, items: loaded } = result.value;
      all.push(...loaded);
      let seen = '';
      try {
        seen = localStorage.getItem('plant-activity-seen-' + identity.id + '-' + source) || '';
      } catch {}
      if (loaded.some((i: Activity) => i.createdAt > seen)) unseen = true;
    }
    all.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    setItems(all.slice(0, 24));
    setUnread(unseen);
    setNoticeError(errors.join(' '));
  }, [!!grant, stockGrant, drawingsGrant, casGrant, identity.id]);
  useEffect(() => {
    void loadActivity();
    const timer = setInterval(() => {
      if (!document.hidden) void loadActivity();
    }, 60000);
    return () => clearInterval(timer);
  }, [loadActivity]);
  useEffect(() => {
    if (!command || (!grant && !stockGrant && !drawingsGrant && !casGrant)) {
      setResults([]);
      setMaterialResults([]);
      return;
    }
    const abort = new AbortController();
    const timer = setTimeout(() => {
      setSearchBusy(true);
      setSearchError('');
      const sources = sourceIds;
      void Promise.allSettled(
        sources.map(async (source) => {
          const r = await fetch('/' + source + '/api/discovery?q=' + encodeURIComponent(query), {
            cache: 'no-store',
            signal: abort.signal,
          });
          if (!r.ok) throw Error(source + ': pencarian tidak tersedia.');
          return { source, data: await r.json() };
        }),
      )
        .then((results) => {
          if (abort.signal.aborted) return;
          const activities: Activity[] = [],
            materials: LinkItem[] = [],
            errors: string[] = [];
          for (const r of results) {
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
  }, [command, query, !!grant, stockGrant, drawingsGrant, casGrant]);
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
      {/* <button
        type="button"
        className="sidebar-handle"
        aria-label={collapsed ? 'Perluas sidebar' : 'Ciutkan sidebar'}
        onClick={toggleSidebar}
      >
        <Icon name="chevron" style={!collapsed ? { transform: 'rotate(180deg)' } : undefined} />
      </button> */}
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
            {(grant || stockGrant || drawingsGrant || casGrant) && (
              <button
                ref={notificationButton}
                type="button"
                className="icon-button notification-trigger"
                aria-label="Notifikasi aktivitas"
                aria-expanded={notifications}
                onClick={() => {
                  setNotifications(true);
                  void loadActivity();
                  setUnread(false);
                  // Drawing Database keeps read state on the server (PRD §4.8).
                  if (drawingsGrant)
                    void fetch('/drawings/api/notifications/read', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ all: true }),
                    }).catch(() => undefined);
                  try {
                    for (const source of sourceIds)
                      localStorage.setItem(
                        'plant-activity-seen-' + identity.id + '-' + source,
                        new Date().toISOString(),
                      );
                  } catch {}
                }}
              >
                <Icon name="bell" />
                {unread && <i className="notification-dot" />}
              </button>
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
            {/* <a
              className="header-action"
              href={
                active === 'consumables'
                  ? '/consumables'
                  : grant
                    ? '/bag-filter'
                    : stockGrant
                      ? '/consumables'
                      : '/profile'
              }
            >
              <Icon name={grant ? 'grid' : 'user'} />
              <span>
                {active === 'consumables'
                  ? 'Consumable Room'
                  : grant
                    ? 'Bag Filter'
                    : stockGrant
                      ? 'Consumable Room'
                      : 'Profil saya'}
              </span>
            </a> */}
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
            aria-label="Cari HAC, drawing, atau material"
            placeholder="Cari HAC, drawing, atau material"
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
        open={notifications}
        onClose={() => setNotifications(false)}
        title="Aktivitas aplikasi"
        kind="menu"
        placement="bottom-end"
        anchor={notificationButton}
        className="overlay-menu-activity"
      >
        {noticeError && (
          <div className="notice error" role="alert">
            {noticeError}
            <button type="button" className="ghost" onClick={() => void loadActivity()}>
              Coba lagi
            </button>
          </div>
        )}
        {!items.length ? (
          <p className="empty">Belum ada aktivitas aplikasi dalam cakupan Anda.</p>
        ) : (
          <div className="activity-scroll scroll-fade">
            {items.map((item) =>
              item.appId === 'drawings' || item.appId === 'compressed-air' ? (
                <a href={batchLink(item)} key={`${item.appId}-${item.id}`} className="activity-row">
                  <span className="app-icon">
                    <Icon name={item.appId === 'drawings' ? 'drawing' : 'air'} />
                  </span>
                  <span>
                    <strong>{item.title}</strong>
                    {item.reason && <small>{item.reason}</small>}
                    <small>
                      {item.appId === 'drawings' ? 'Drawing Control' : 'Compressed Air Supply'} ·{' '}
                      {formatDate(item.createdAt)} WIB
                    </small>
                  </span>
                </a>
              ) : (
                <a
                  href={batchLink(item)}
                  key={`${item.appId || 'bag-filter'}-${item.id}`}
                  className="activity-row"
                >
                  <span className="app-icon">
                    <Icon name="grid" />
                  </span>
                  <span>
                    <strong className="code-text">
                      {item.wo || 'Tanpa WO'} · {item.equipmentCode}
                    </strong>
                    <small>
                      {item.appId === 'consumables' ? 'Consumable Room' : 'Bag Filter'} · {item.reason}
                    </small>
                    <small>
                      {item.brand || 'Belum tercatat'} · {item.actorName} · {formatDate(item.createdAt)} WIB
                    </small>
                  </span>
                  <strong>
                    {item.positionCount}
                    <small>{item.unit || 'bag'}</small>
                  </strong>
                </a>
              ),
            )}
          </div>
        )}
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
