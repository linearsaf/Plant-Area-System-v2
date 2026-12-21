'use client';
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  equipment,
  canConsume,
  casNavigation,
  drawingsNavigation,
  workspaceNavigation,
  type Identity,
} from '@plant/contracts';
import { Icon, type IconName } from './icon';
import { Overlay } from './overlay';
import { NotificationCenter } from './notification-center';
import type { NotificationSource } from './notification-activity';
import { ThemeToggle } from './theme';
import { LogoutButton } from './logout';
import { SidebarNavigation } from './sidebar-navigation';
import { SidebarPreferenceContext } from './sidebar-preference-context';
import {
  parseSidebarPreference,
  sidebarPreferenceKey,
  sidebarTabletQuery,
  type SidebarPreference,
} from './sidebar-preference';
import { WorkspaceLink } from './workspace-link';
import { BrandLogo } from './brand';
import { cartCount } from './r22-cart';
import { YoloProvider, useYoloMode } from './yolo';
import {
  buildDrawingRequestSummary,
  buildDrawingSummary,
  buildMaterialSummary,
  buildStockDocumentSummary,
  highlightTextSegments,
  quickSearchScope,
  sortQuickSearchResults,
  type QuickSearchDrawingItem,
  type QuickSearchDrawingRequestItem,
  type QuickSearchMaterialItem,
  type QuickSearchStockDocumentItem,
} from './quick-search';

export type ShellActive =
  'portal' | 'bag-filter' | 'consumables' | 'drawings' | 'compressed-air' | 'profile' | 'admin';
function saveSidebarPreference(preference: SidebarPreference) {
  try {
    document.cookie = `${sidebarPreferenceKey}=${preference}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`;
  } catch {}
}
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
  detail?: string;
  code?: string;
  isAction?: boolean;
  count?: number;
  countLabel?: string;
};
type SearchTotals = {
  materials?: number;
  documents?: number;
  drawings?: number;
  requests?: number;
};
const quickResultLimit = 5;
function searchResultKey(link: LinkItem) {
  return JSON.stringify([link.group, link.href, link.label]);
}
function renderHighlighted(text: string, query: string) {
  const segments = highlightTextSegments(text, query);
  if (!segments.length) return text;
  return segments.map((part, idx) =>
    part.match ? (
      <mark key={idx} className="command-mark">
        {part.text}
      </mark>
    ) : (
      part.text
    ),
  );
}
const batchLink = (item: Activity) =>
  `/bag-filter/equipment/${item.equipmentCode.toLowerCase()}?batch=${encodeURIComponent(item.id)}`;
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
  const initialSidebar = useContext(SidebarPreferenceContext);
  const [sidebarReady, setSidebarReady] = useState(initialSidebar !== undefined);
  const collapsedValue = useRef(initialSidebar === 'collapsed');
  const [collapsed, setCollapsed] = useState(initialSidebar === 'collapsed'),
    [mobile, setMobile] = useState(false),
    [drawer, setDrawer] = useState(false);
  const [command, setCommand] = useState(false),
    [query, setQuery] = useState(''),
    [results, setResults] = useState<Activity[]>([]),
    [completedSearch, setCompletedSearch] = useState<string | null>(null),
    [searchError, setSearchError] = useState(''),
    [selectedResult, setSelectedResult] = useState<string | null>(null),
    [recent, setRecent] = useState<LinkItem[]>([]);
  const [account, setAccount] = useState(false);
  const sidebar = useRef<HTMLElement>(null),
    mobileMenuButton = useRef<HTMLButtonElement>(null),
    accountButton = useRef<HTMLButtonElement>(null),
    commandInput = useRef<HTMLInputElement>(null),
    list = useRef<HTMLDivElement>(null),
    topbar = useRef<HTMLElement>(null);
  const navigation = workspaceNavigation(identity);
  const showPortalHome = navigation.homeHref === '/';
  const bagGrant = navigation.modules.some((app) => app.id === 'bag-filter');
  const grant = bagGrant ? identity.grants.find((g) => g.appId === 'bag-filter') : undefined;
  const stockGrant = navigation.modules.some((app) => app.id === 'consumables');
  const drawingsGrant = navigation.modules.some((app) => app.id === 'drawings');
  const casGrant = navigation.modules.some((app) => app.id === 'compressed-air');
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
          icon: 'box' as const,
          group: 'Consumable Room',
          count: cartCounts[path],
        }))
    : [];
  const drawingNavigation = drawingsGrant ? drawingsNavigation(identity) : [];
  const hasDrawingTasks = drawingNavigation.some((n) => n.key === 'tasks');
  const [drawingTasks, setDrawingTasks] = useState(0);
  const drawingLinks: LinkItem[] = drawingNavigation.map(({ key, label, href }) => ({
    label,
    href,
    icon: 'drawing',
    group: 'Drawing Control',
    ...(key === 'tasks' ? { count: drawingTasks, countLabel: `${drawingTasks} tugas menunggu` } : {}),
  }));
  const casLinks: LinkItem[] = (casGrant ? casNavigation(identity) : []).map(({ label, href }) => ({
    label,
    href,
    icon: 'air',
    group: 'Compressed Air Supply',
  }));
  const sourceIds = useMemo<NotificationSource[]>(
    () => [
      ...(bagGrant ? (['bag-filter'] as const) : []),
      ...(stockGrant ? (['consumables'] as const) : []),
      ...(drawingsGrant ? (['drawings'] as const) : []),
      ...(casGrant ? (['compressed-air'] as const) : []),
    ],
    [bagGrant, stockGrant, drawingsGrant, casGrant],
  );
  const [materialResults, setMaterialResults] = useState<LinkItem[]>([]);
  const links: LinkItem[] = [
    ...(showPortalHome ? [{ label: 'Beranda', href: '/', icon: 'home' as const, group: 'Halaman' }] : []),
    ...navigation.modules.map((app) => ({
      label: app.name,
      href: app.path,
      icon: app.icon,
      group: 'Halaman',
    })),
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
      icon: 'filter',
      group: 'Equipment',
      code: e.code,
      detail: 'Bag Filter',
    }));
  const scope = quickSearchScope({
    drawings: drawingsGrant,
    materials: stockGrant,
    equipment: bagGrant,
    compressedAir: casGrant,
  });
  const qTrim = query.trim();
  const hasQuery = qTrim.length > 0;
  const canSearchData = qTrim.length >= 2 && sourceIds.length > 0;
  const searchKey = JSON.stringify([identity.id, identity.grants, qTrim]);
  const remoteReady = canSearchData && completedSearch === searchKey;
  const searchBusy = canSearchData && !remoteReady;
  const updateSearchQuery = (value: string) => {
    if (value.trim() !== qTrim) {
      setCompletedSearch(null);
      setSearchError('');
      list.current?.scrollTo({ top: 0 });
    }
    setQuery(value);
    setSelectedResult(null);
  };
  const openCommand = useCallback(() => {
    setQuery('');
    setCompletedSearch(null);
    setSearchError('');
    setSelectedResult(null);
    setCommand(true);
  }, []);
  const activeHref =
    activePath ||
    (activeEquipment
      ? `/bag-filter/equipment/${activeEquipment.toLowerCase()}`
      : active === 'portal'
        ? '/'
        : active === 'bag-filter'
          ? '/bag-filter'
          : `/${active}`);
  const updateCollapsed = useCallback((value: boolean) => {
    collapsedValue.current = value;
    document.documentElement.dataset.sidebarLayout = value ? 'collapsed' : 'expanded';
    setCollapsed(value);
  }, []);
  const flipSidebar = useCallback(() => {
    const next = !collapsedValue.current;
    const preference = next ? 'collapsed' : 'expanded';
    document.documentElement.dataset.sidebarPreference = preference;
    saveSidebarPreference(preference);
    try {
      localStorage.setItem(sidebarPreferenceKey, preference);
    } catch {}
    updateCollapsed(next);
  }, [updateCollapsed]);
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
  useLayoutEffect(() => {
    const media = matchMedia('(max-width: 767px)');
    const tablet = matchMedia(sidebarTabletQuery);
    const dataset = document.documentElement.dataset;
    const saved = parseSidebarPreference(dataset.sidebarPreference);
    if (saved && !initialSidebar) saveSidebarPreference(saved);

    const update = () => {
      setMobile(media.matches);
      const preference = parseSidebarPreference(dataset.sidebarPreference);
      updateCollapsed(preference ? preference === 'collapsed' : tablet.matches);
    };
    const restore = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      try {
        const prefix = `${sidebarPreferenceKey}=`;
        const stored = document.cookie.split('; ').find((cookie) => cookie.startsWith(prefix));
        const preference = parseSidebarPreference(stored?.slice(prefix.length));
        if (preference) dataset.sidebarPreference = preference;
      } catch {}
      update();
    };
    update();
    setSidebarReady(true);
    media.addEventListener('change', update);
    tablet.addEventListener('change', update);
    window.addEventListener('pageshow', restore);
    return () => {
      media.removeEventListener('change', update);
      tablet.removeEventListener('change', update);
      window.removeEventListener('pageshow', restore);
    };
  }, [initialSidebar, updateCollapsed]);

  useEffect(() => {
    const media = matchMedia('(max-width: 767px)');
    const tablet = matchMedia(sidebarTabletQuery);
    const key = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey) {
        if (e.key.toLowerCase() === 'b') {
          e.preventDefault();
          if (media.matches) setDrawer((v) => !v);
          else toggleSidebar();
        }
      }
    };
    const outside = (e: PointerEvent) => {
      if (tablet.matches && !media.matches && sidebar.current && !sidebar.current.contains(e.target as Node))
        updateCollapsed(true);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && tablet.matches) updateCollapsed(true);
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
      setRecent(stored.filter((item) => item && typeof item.href === 'string').slice(0, 5));
    } catch {}
    return () => {
      document.removeEventListener('keydown', key);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
      document.removeEventListener('touchstart', touchStart);
      document.removeEventListener('touchend', touchEnd);
    };
  }, [identity.id, toggleSidebar, updateCollapsed]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return;
      event.preventDefault();
      if (command) setCommand(false);
      else openCommand();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [command, openCommand]);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!command || !mobile || !viewport) return;
    const root = document.documentElement;
    const resize = () => root.style.setProperty('--command-viewport-height', `${viewport.height}px`);
    resize();
    viewport.addEventListener('resize', resize);
    return () => {
      viewport.removeEventListener('resize', resize);
      root.style.removeProperty('--command-viewport-height');
    };
  }, [command, mobile]);
  useEffect(() => {
    if (!command || !canSearchData) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      const usePortalSearch = sourceIds.includes('consumables') || sourceIds.includes('drawings');

      const fetchDiscovery = async (source: NotificationSource) => {
        const r = await fetch('/' + source + '/api/discovery?q=' + encodeURIComponent(qTrim), {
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
              const r = await fetch('/api/search?q=' + encodeURIComponent(qTrim), {
                cache: 'no-store',
                signal: abort.signal,
              });
              if (!r.ok) throw Error('fallback');
              const data = (await r.json()) as {
                engine?: string;
                materials?: QuickSearchMaterialItem[];
                documents?: QuickSearchStockDocumentItem[];
                drawings?: QuickSearchDrawingItem[];
                requests?: QuickSearchDrawingRequestItem[];
                totals?: SearchTotals;
              };
              if (data.engine !== 'meilisearch') throw Error('fallback');
              const out: Array<{ source: NotificationSource; data: Record<string, unknown> }> = [];
              if (sourceIds.includes('consumables')) {
                out.push({
                  source: 'consumables',
                  data: {
                    items: data.documents ?? [],
                    materials: data.materials ?? [],
                    totals: data.totals,
                  },
                });
              }
              if (sourceIds.includes('drawings')) {
                out.push({
                  source: 'drawings',
                  data: {
                    drawings: data.drawings ?? [],
                    requests: data.requests ?? [],
                    totals: data.totals,
                  },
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
                    label: e.sec,
                    code: e.sec,
                    detail: `${e.areaLabel} · Compressed Air Supply`,
                    href: '/compressed-air/inspection/' + e.areaId,
                    icon: 'air' as const,
                    group: 'Aset udara tekan',
                  }),
                ),
              );
            } else if (source === 'drawings') {
              const totals = (data.totals ?? {}) as SearchTotals;
              const drawingItems = (data.drawings ?? []) as QuickSearchDrawingItem[];
              const reqItems = (data.requests ?? []) as QuickSearchDrawingRequestItem[];
              materials.push(
                ...drawingItems.slice(0, quickResultLimit).map((d) => {
                  const summary = buildDrawingSummary(d, qTrim);
                  return {
                    label: summary.label,
                    code: d.number || undefined,
                    detail: summary.detail,
                    href: '/drawings/library/' + d.id,
                    icon: 'drawing' as const,
                    group: 'Drawing',
                  };
                }),
              );
              if (
                (totals.drawings ?? drawingItems.length) > Math.min(drawingItems.length, quickResultLimit)
              ) {
                materials.push({
                  label: 'Lihat semua hasil di Drawing Library',
                  href: `/drawings/library?q=${encodeURIComponent(qTrim)}`,
                  icon: 'search' as const,
                  group: 'Drawing',
                  isAction: true,
                });
              }
              materials.push(
                ...reqItems.slice(0, quickResultLimit).map((req) => {
                  const summary = buildDrawingRequestSummary(req);
                  return {
                    label: summary.label,
                    code: req.number,
                    detail: summary.detail,
                    href: '/drawings/requests/' + req.id,
                    icon: 'drawingRequest' as const,
                    group: 'Drawing Request',
                  };
                }),
              );
              if (
                (totals.requests ?? reqItems.length) > Math.min(reqItems.length, quickResultLimit) ||
                (totals.requests === undefined && reqItems.length >= 5)
              ) {
                materials.push({
                  label: 'Lihat semua hasil di Drawing Request',
                  href: `/drawings/requests?q=${encodeURIComponent(qTrim)}`,
                  icon: 'search' as const,
                  group: 'Drawing Request',
                  isAction: true,
                });
              }
            } else {
              const totals = (data.totals ?? {}) as SearchTotals;
              const matItems = (data.materials ?? []) as QuickSearchMaterialItem[];
              const docItems = (data.items ?? []) as QuickSearchStockDocumentItem[];
              materials.push(
                ...matItems.slice(0, quickResultLimit).map((m) => {
                  const summary = buildMaterialSummary(m, qTrim);
                  return {
                    label: summary.label,
                    code: m.mmid,
                    detail: summary.detail,
                    href: '/consumables/stock?material=' + m.id,
                    icon: 'box' as const,
                    group: 'Material',
                  };
                }),
              );
              if ((totals.materials ?? matItems.length) > Math.min(matItems.length, quickResultLimit)) {
                materials.push({
                  label: 'Lihat semua hasil di Cari material',
                  href: `/consumables/stock?q=${encodeURIComponent(qTrim)}`,
                  icon: 'search' as const,
                  group: 'Material',
                  isAction: true,
                });
              }
              materials.push(
                ...docItems.slice(0, quickResultLimit).map((doc) => {
                  const summary = buildStockDocumentSummary(doc, qTrim);
                  return {
                    label: summary.label,
                    code: doc.number || undefined,
                    detail: summary.detail,
                    href: '/consumables/history?document=' + encodeURIComponent(doc.id),
                    icon: 'clock' as const,
                    group: 'Transaksi material',
                  };
                }),
              );
              if ((totals.documents ?? docItems.length) > Math.min(docItems.length, quickResultLimit)) {
                materials.push({
                  label: 'Lihat semua hasil di Riwayat',
                  href: `/consumables/history?q=${encodeURIComponent(qTrim)}`,
                  icon: 'search' as const,
                  group: 'Transaksi material',
                  isAction: true,
                });
              }
            }
          }
          setResults(activities);
          setMaterialResults(materials);
          setSearchError(errors.join(' '));
        })
        .catch(() => {
          if (abort.signal.aborted) return;
          setResults([]);
          setMaterialResults([]);
          setSearchError('Pencarian tidak tersedia.');
        })
        .finally(() => {
          if (!abort.signal.aborted) setCompletedSearch(searchKey);
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [command, canSearchData, qTrim, searchKey, sourceIds]);
  const remember = (link: LinkItem) => {
    if (!allowedLinks.some((item) => item.href === link.href)) return;
    try {
      const clean: LinkItem = {
        label: link.label,
        href: link.href,
        icon: link.icon,
        group: link.group,
      };
      const next = [clean, ...recent.filter((r) => r.href !== link.href)].slice(0, 5);
      setRecent(next);
      localStorage.setItem(`plant-recent-${identity.id}`, JSON.stringify(next));
    } catch {}
  };
  const allowedLinks = [...links, ...equipmentLinks, ...stockLinks, ...drawingLinks, ...casLinks];
  const recentShortcuts = recent
    .flatMap((item) => allowedLinks.find((link) => link.href === item.href) ?? [])
    .slice(0, 3);
  const matches: LinkItem[] = hasQuery
    ? sortQuickSearchResults([
        ...allowedLinks.filter((l) => l.label.toLowerCase().includes(qTrim.toLowerCase())),
        ...(remoteReady ? materialResults : []),
        ...(remoteReady ? results : []).map((item) => ({
          label: `${item.wo || 'Tanpa WO'} · ${item.equipmentCode}`,
          href: batchLink(item),
          icon: 'clock' as const,
          group: 'Penggantian bag',
          detail: `${item.reason} · ${item.positionCount} ${item.unit || 'bag'}`,
        })),
      ])
    : [];
  const activeIndex = Math.max(
    0,
    matches.findIndex((link) => searchResultKey(link) === selectedResult),
  );
  const side = (
    <aside ref={sidebar} className="sidebar" aria-label="Sidebar">
      <div className="sidebar-brand-row">
        {collapsed && !mobile && showPortalHome ? (
          <button
            type="button"
            className="brand brand-expand-trigger"
            aria-label="Perluas sidebar"
            title={`Perluas sidebar (${modifier} B)`}
            onClick={(e) => {
              if (e.detail > 0) e.currentTarget.blur();
              toggleSidebar(true);
            }}
          >
            <span className="brand-expand-logo" aria-hidden="true">
              <BrandLogo compact />
            </span>
            <span className="brand-expand-icon" aria-hidden="true">
              <Icon name="panelExpand" />
            </span>
          </button>
        ) : (
          <WorkspaceLink
            href={navigation.homeHref}
            className="brand"
            aria-label={`TQ-CMMS · Kembali ke ${navigation.homeLabel}`}
            onNavigate={() => setDrawer(false)}
          >
            <BrandLogo />
            <BrandLogo compact />
          </WorkspaceLink>
        )}
        {!collapsed && !mobile && (
          <button
            type="button"
            className="icon-button ghost sidebar-collapse-btn"
            aria-label="Ciutkan sidebar"
            title={`Ciutkan sidebar (${modifier} B)`}
            aria-expanded={!collapsed}
            onClick={(e) => {
              if (e.detail > 0) e.currentTarget.blur();
              toggleSidebar(true);
            }}
          >
            <Icon name="panelCollapse" />
          </button>
        )}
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
        showPortalHome={showPortalHome}
        activeHref={activeHref}
        context={active}
        compact={collapsed && !mobile}
        equipmentLinks={equipmentLinks}
        stockLinks={stockLinks}
        drawingLinks={drawingLinks}
        casLinks={casLinks}
        onNavigate={() => setDrawer(false)}
      />
      {!mobile && (
        <div className="sidebar-bottom">
          {collapsed && (
            <button
              type="button"
              className="collapse-row"
              aria-label="Perluas sidebar"
              title={`Perluas sidebar (${modifier} B)`}
              aria-expanded={false}
              onClick={(e) => {
                if (e.detail > 0) e.currentTarget.blur();
                toggleSidebar(true);
              }}
            >
              <span className="nav-icon">
                <Icon name="panelExpand" />
              </span>
              <span className="sidebar-label">Perluas sidebar</span>
              <kbd className="sidebar-label">{modifier} B</kbd>
            </button>
          )}
        </div>
      )}
    </aside>
  );
  return (
    <div
      className={`shell${collapsed ? ' is-collapsed' : ''}`}
      data-sidebar={sidebarReady ? (collapsed ? 'collapsed' : 'expanded') : undefined}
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
          <WorkspaceLink
            className="mobile-brand"
            href={navigation.homeHref}
            aria-label={
              showPortalHome ? 'Beranda Portal TQ-CMMS' : `TQ-CMMS · Kembali ke ${navigation.homeLabel}`
            }
          >
            <BrandLogo />
          </WorkspaceLink>
          <button type="button" className="search-trigger" aria-label="Pencarian cepat" onClick={openCommand}>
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
            aria-description={scope.description}
            placeholder={mobile ? scope.mobilePlaceholder : scope.placeholder}
            maxLength={200}
            value={query}
            onChange={(e) => updateSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || !matches.length) return;
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                const next =
                  (activeIndex + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
                setSelectedResult(searchResultKey(matches[next]));
                list.current?.querySelectorAll<HTMLElement>('a')[next]?.scrollIntoView({ block: 'nearest' });
              }
              if (e.key === 'Enter') {
                e.preventDefault();
                list.current?.querySelectorAll<HTMLAnchorElement>('a')[activeIndex]?.click();
              }
            }}
          />
          {!!query.length && (
            <button
              type="button"
              className="icon-button ghost command-clear"
              aria-label="Hapus kata kunci"
              title="Hapus kata kunci"
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => {
                updateSearchQuery('');
                commandInput.current?.focus({ preventScroll: true });
              }}
            >
              <Icon name="x" />
            </button>
          )}
          <button
            type="button"
            className="icon-button ghost command-close"
            aria-label="Tutup pencarian"
            onClick={() => setCommand(false)}
          >
            <Icon name="x" />
          </button>
        </div>
        <div className="command-results" ref={list}>
          {!hasQuery && (
            <div className="command-empty">
              <Icon name="search" />
              <strong>Mulai mengetik untuk mencari</strong>
              <p>{scope.description}</p>
              {recentShortcuts.length > 0 && (
                <div className="command-recent" role="group" aria-label="Terakhir dibuka">
                  {recentShortcuts.map((link) => (
                    <WorkspaceLink
                      key={link.href}
                      href={link.href}
                      onClick={() => remember(link)}
                      onNavigate={() => setCommand(false)}
                    >
                      <Icon name={link.icon} />
                      {link.label}
                    </WorkspaceLink>
                  ))}
                </div>
              )}
            </div>
          )}
          {matches.map((link, i) => {
            const hlQuery = link.isAction ? '' : query;
            return (
              <div key={searchResultKey(link)}>
                {(i === 0 || matches[i - 1].group !== link.group) && (
                  <p className="menu-group-label">{link.group}</p>
                )}
                <WorkspaceLink
                  className={`command-result${activeIndex === i ? ' is-highlighted' : ''}${link.isAction ? ' is-action' : ''}`}
                  href={link.href}
                  onPointerMove={() => setSelectedResult(searchResultKey(link))}
                  onFocus={() => setSelectedResult(searchResultKey(link))}
                  onClick={() => remember(link)}
                  onNavigate={() => setCommand(false)}
                >
                  <Icon name={link.icon} />
                  <span>
                    {link.code ? (
                      <>
                        <span className="command-code">{renderHighlighted(link.code, hlQuery)}</span>
                        {renderHighlighted(link.label.slice(link.code.length), hlQuery)}
                      </>
                    ) : (
                      renderHighlighted(link.label, hlQuery)
                    )}
                    {link.detail && <small>{renderHighlighted(link.detail, hlQuery)}</small>}
                  </span>
                  {link.isAction ? (
                    <Icon name="arrow" className="command-action-arrow" />
                  ) : (
                    <span className="command-enter" aria-hidden="true">
                      ↵
                    </span>
                  )}
                </WorkspaceLink>
              </div>
            );
          })}
          {searchBusy && (
            <p className="command-status" role="status">
              Mencari data…
            </p>
          )}
          {remoteReady && searchError && matches.length > 0 && (
            <p className="command-status" role="alert">
              Sebagian hasil tidak dapat dimuat. Coba lagi.
            </p>
          )}
          {hasQuery && !matches.length && !searchBusy && (
            <div className="command-empty" role="status">
              <Icon name="search" />
              <strong>
                {remoteReady && searchError
                  ? 'Pencarian tidak tersedia'
                  : qTrim.length === 1 && sourceIds.length > 0
                    ? 'Ketik minimal 2 karakter untuk mencari data'
                    : `Tidak ada hasil untuk “${qTrim}”`}
              </strong>
              <p>
                {remoteReady && searchError
                  ? 'Coba lagi sesaat nanti.'
                  : `Coba kata kunci lain, misalnya ${scope.examples}.`}
              </p>
            </div>
          )}
        </div>
        <div className="command-footer" aria-label="Pintasan keyboard">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> Navigasi
          </span>
          <span>
            <kbd>↵</kbd> Buka
          </span>
          <span>
            <kbd>Esc</kbd> Tutup
          </span>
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
