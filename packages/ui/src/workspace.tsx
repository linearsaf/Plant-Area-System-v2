'use client';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import {
  casAreas,
  casAreaScope,
  equipment,
  canConsume,
  casNavigation,
  drawingsNavigation,
  requestScopes,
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
import { WorkspaceHomeProvider } from './workspace-home-context';
import { WorkspaceLink } from './workspace-link';
import { BrandLogo } from './brand';
import { cartCount } from './r22-cart';
import { YoloProvider, useYoloMode } from './yolo';
import {
  buildDrawingRequestSummary,
  buildDrawingSummary,
  buildMaterialSummary,
  buildStockDocumentSummary,
  dedupeQuickSearchItems,
  highlightTextSegments,
  parseQuickSearchPrefix,
  quickSearchScope,
  quickSearchTips,
  sortQuickSearchResults,
  splitQuickSearchLabel,
  type QuickSearchDrawingItem,
  type QuickSearchDrawingRequestItem,
  type QuickSearchMaterialItem,
  type QuickSearchScopeId,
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
  masterMaterials?: number;
  documents?: number;
  drawings?: number;
  requests?: number;
};
const MASTER_MATERIAL_GROUP = 'Master material (belum di R22)';
const SCOPED_R22_GROUP = 'Stok R22';
const quickResultLimit = 5;
const scopedResultLimit = 15;
const QuickSearchContext = createContext<((scope?: QuickSearchScopeId) => void) | null>(null);
export function useQuickSearch() {
  return useContext(QuickSearchContext);
}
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
    [activeScope, setActiveScope] = useState<QuickSearchScopeId | null>(null),
    [selectedTipId, setSelectedTipId] = useState<QuickSearchScopeId | null>(null),
    [scopedTotal, setScopedTotal] = useState<number | null>(null),
    [results, setResults] = useState<Activity[]>([]),
    [completedSearch, setCompletedSearch] = useState<string | null>(null),
    [searchError, setSearchError] = useState(''),
    [selectedResult, setSelectedResult] = useState<string | null>(null);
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
  const canManageStock = stockGrant && canConsume(identity, 'manage');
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
          icon: 'handTruck' as const,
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
      icon: 'bagFilter',
      group: 'Equipment',
      code: e.code,
      detail: 'Bag Filter',
    }));
  const allowedCasAreas = casGrant ? casAreaScope(identity) : [];
  const casAreaLinks: LinkItem[] = casGrant
    ? casAreas
        .filter((area) => allowedCasAreas.includes(area.id))
        .map((area) => ({
          label: area.label,
          code: area.prefix,
          detail: `${area.prefix} · Area · Compressed Air Supply`,
          href: `/compressed-air/areas/${area.id}`,
          icon: 'air' as const,
          group: 'Aset udara tekan',
        }))
    : [];
  const hasRequestAccess = drawingsGrant && requestScopes(identity).length > 0;
  const searchTips = useMemo(
    () =>
      quickSearchTips({
        drawings: drawingsGrant,
        requests: hasRequestAccess,
        materials: stockGrant,
        equipment: bagGrant,
        compressedAir: casGrant,
      }),
    [drawingsGrant, hasRequestAccess, stockGrant, bagGrant, casGrant],
  );
  const activeScopeDef = useMemo(
    () => searchTips.find((tip) => tip.id === activeScope) ?? null,
    [searchTips, activeScope],
  );
  const scope = quickSearchScope({
    drawings: drawingsGrant,
    materials: stockGrant,
    equipment: bagGrant,
    compressedAir: casGrant,
  });
  const qTrim = query.trim();
  const hasQuery = qTrim.length > 0;
  const showingTips = !activeScopeDef && !hasQuery && searchTips.length > 0;
  const canSearchData =
    qTrim.length >= 2 &&
    (activeScope === 'page'
      ? false
      : activeScope === 'equipment'
        ? casGrant
        : activeScope === 'drawing'
          ? drawingsGrant
          : activeScope === 'request'
            ? hasRequestAccess
            : activeScope === 'material'
              ? stockGrant
              : sourceIds.length > 0);
  const searchKey = JSON.stringify([identity.id, identity.grants, activeScope, qTrim]);
  const remoteReady = canSearchData && completedSearch === searchKey;
  const searchBusy = canSearchData && !remoteReady;
  const clearCommandResults = useCallback(() => {
    setSelectedTipId(null);
    setSelectedResult(null);
    setScopedTotal(null);
    setResults([]);
    setMaterialResults([]);
    setCompletedSearch(null);
    setSearchError('');
  }, []);
  const resetCommandState = useCallback(() => {
    setQuery('');
    setActiveScope(null);
    clearCommandResults();
  }, [clearCommandResults]);
  const activateScope = useCallback(
    (scopeId: QuickSearchScopeId, nextQuery = '') => {
      setActiveScope(scopeId);
      setQuery(nextQuery);
      clearCommandResults();
      list.current?.scrollTo({ top: 0 });
      commandInput.current?.focus({ preventScroll: true });
    },
    [clearCommandResults],
  );
  const clearScope = useCallback(() => {
    setActiveScope(null);
    clearCommandResults();
    list.current?.scrollTo({ top: 0 });
    commandInput.current?.focus({ preventScroll: true });
  }, [clearCommandResults]);
  const updateSearchQuery = (value: string) => {
    if (!activeScope) {
      const parsed = parseQuickSearchPrefix(value, searchTips);
      if (parsed) {
        activateScope(parsed.scope.id, parsed.rest);
        return;
      }
    }
    if (value.trim() !== qTrim) {
      setCompletedSearch(null);
      setSearchError('');
      setScopedTotal(null);
      list.current?.scrollTo({ top: 0 });
    }
    setQuery(value);
    if (value.trim().length > 0) setSelectedTipId(null);
    setSelectedResult(null);
  };
  const openCommand = useCallback(
    (initialScope?: QuickSearchScopeId) => {
      resetCommandState();
      if (initialScope && searchTips.some((tip) => tip.id === initialScope)) {
        setActiveScope(initialScope);
      }
      setCommand(true);
    },
    [resetCommandState, searchTips],
  );
  useEffect(() => {
    if (!command) return;
    const frame = requestAnimationFrame(() => commandInput.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [command]);
  const closeCommand = useCallback(() => {
    setCommand(false);
    resetCommandState();
  }, [resetCommandState]);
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
    return () => {
      document.removeEventListener('keydown', key);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
      document.removeEventListener('touchstart', touchStart);
      document.removeEventListener('touchend', touchEnd);
    };
  }, [toggleSidebar, updateCollapsed]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return;
      event.preventDefault();
      if (command) closeCommand();
      else openCommand();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [command, closeCommand, openCommand]);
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
      const displayLimit = activeScope ? scopedResultLimit : quickResultLimit;

      const mapDrawingItems = (items: QuickSearchDrawingItem[], total?: number): LinkItem[] => {
        const out: LinkItem[] = items.slice(0, displayLimit).map((d) => {
          const summary = buildDrawingSummary(d, qTrim);
          return {
            label: summary.label,
            code: d.number || undefined,
            detail: summary.detail,
            href: '/drawings/library/' + d.id,
            icon: 'drawing' as const,
            group: 'Drawing',
          };
        });
        if (
          (total ?? items.length) > Math.min(items.length, displayLimit) ||
          (total === undefined && items.length >= displayLimit)
        ) {
          out.push({
            label: 'Lihat semua hasil di Drawing Library',
            href: `/drawings/library?q=${encodeURIComponent(qTrim)}`,
            icon: 'search' as const,
            group: 'Drawing',
            isAction: true,
          });
        }
        return out;
      };

      const mapRequestItems = (items: QuickSearchDrawingRequestItem[], total?: number): LinkItem[] => {
        const out: LinkItem[] = items.slice(0, displayLimit).map((req) => {
          const summary = buildDrawingRequestSummary(req);
          return {
            label: summary.label,
            code: req.number,
            detail: summary.detail,
            href: '/drawings/requests/' + req.id,
            icon: 'drawingRequest' as const,
            group: 'Drawing Request',
          };
        });
        if (
          (total ?? items.length) > Math.min(items.length, displayLimit) ||
          (total === undefined && items.length >= displayLimit)
        ) {
          out.push({
            label: 'Lihat semua hasil di Drawing Request',
            href: `/drawings/requests?q=${encodeURIComponent(qTrim)}`,
            icon: 'search' as const,
            group: 'Drawing Request',
            isAction: true,
          });
        }
        return out;
      };

      const mapMaterialItems = (
        items: QuickSearchMaterialItem[],
        total?: number,
        groupLabel = 'Material',
      ): LinkItem[] => {
        const out: LinkItem[] = items.slice(0, displayLimit).map((m) => {
          const summary = buildMaterialSummary(m, qTrim);
          return {
            label: summary.label,
            code: m.mmid,
            detail: summary.detail,
            href: '/consumables/stock?material=' + m.id,
            icon: 'handTruck' as const,
            group: groupLabel,
          };
        });
        if (
          (total ?? items.length) > Math.min(items.length, displayLimit) ||
          (total === undefined && items.length >= displayLimit)
        ) {
          out.push({
            label: 'Lihat semua hasil di Cari material',
            href: `/consumables/stock?q=${encodeURIComponent(qTrim)}`,
            icon: 'search' as const,
            group: groupLabel,
            isAction: true,
          });
        }
        return out;
      };

      const mapMasterMaterialItems = (items: QuickSearchMaterialItem[], total?: number): LinkItem[] => {
        const masterLimit = 10;
        const out: LinkItem[] = items.slice(0, masterLimit).map((m) => {
          const summary = buildMaterialSummary(m, qTrim);
          return {
            label: summary.label,
            code: m.mmid,
            detail: summary.detail,
            href: '/consumables/manage?tab=materials&material=' + m.id,
            icon: 'handTruck' as const,
            group: MASTER_MATERIAL_GROUP,
          };
        });
        if (
          (total ?? items.length) > Math.min(items.length, masterLimit) ||
          (total === undefined && items.length >= masterLimit)
        ) {
          out.push({
            label: 'Lihat semua di Master material',
            href: '/consumables/manage?tab=materials',
            icon: 'search' as const,
            group: MASTER_MATERIAL_GROUP,
            isAction: true,
          });
        }
        return out;
      };

      const mapDocumentItems = (items: QuickSearchStockDocumentItem[], total?: number): LinkItem[] => {
        const out: LinkItem[] = items.slice(0, displayLimit).map((doc) => {
          const summary = buildStockDocumentSummary(doc, qTrim);
          return {
            label: summary.label,
            code: doc.number || undefined,
            detail: summary.detail,
            href: '/consumables/history?document=' + encodeURIComponent(doc.id),
            icon: 'clock' as const,
            group: 'Transaksi material',
          };
        });
        if ((total ?? items.length) > Math.min(items.length, displayLimit)) {
          out.push({
            label: 'Lihat semua hasil di Riwayat',
            href: `/consumables/history?q=${encodeURIComponent(qTrim)}`,
            icon: 'search' as const,
            group: 'Transaksi material',
            isAction: true,
          });
        }
        return out;
      };

      const mapCasItems = (
        items: Array<{ id: string; sec: string; areaId: string; areaLabel: string }>,
      ): LinkItem[] =>
        items.map((e) => ({
          label: e.sec,
          code: e.sec,
          detail: `${e.areaLabel} · Compressed Air Supply`,
          href: '/compressed-air/inspection/' + e.areaId,
          icon: 'air' as const,
          group: 'Aset udara tekan',
        }));

      // Scoped search: hit ONLY the active scope's index/module.
      if (activeScope === 'drawing' || activeScope === 'request' || activeScope === 'material') {
        const fallbackUrl =
          activeScope === 'material'
            ? `/consumables/api/discovery?q=${encodeURIComponent(qTrim)}&scope=material&limit=${scopedResultLimit}`
            : `/drawings/api/discovery?q=${encodeURIComponent(qTrim)}&scope=${activeScope}&limit=${scopedResultLimit}`;
        const portalUrl = `/api/search?q=${encodeURIComponent(qTrim)}&scope=${activeScope}&limit=${scopedResultLimit}`;

        void (async () => {
          try {
            let data: {
              engine?: string;
              materials?: QuickSearchMaterialItem[];
              masterMaterials?: QuickSearchMaterialItem[];
              drawings?: QuickSearchDrawingItem[];
              requests?: QuickSearchDrawingRequestItem[];
              totals?: SearchTotals;
            };
            try {
              const r = await fetch(portalUrl, { cache: 'no-store', signal: abort.signal });
              if (!r.ok) throw Error('fallback');
              const parsed = (await r.json()) as typeof data;
              if (parsed.engine !== 'meilisearch') throw Error('fallback');
              data = parsed;
            } catch (err) {
              if (abort.signal.aborted) throw err;
              const fb = await fetch(fallbackUrl, { cache: 'no-store', signal: abort.signal });
              if (!fb.ok) throw Error('Pencarian tidak tersedia.');
              data = (await fb.json()) as typeof data;
            }
            if (abort.signal.aborted) return;
            const totals = data.totals ?? {};
            if (activeScope === 'drawing') {
              const items = data.drawings ?? [];
              setMaterialResults(mapDrawingItems(items, totals.drawings));
              setScopedTotal(totals.drawings ?? items.length);
            } else if (activeScope === 'request') {
              const items = data.requests ?? [];
              setMaterialResults(mapRequestItems(items, totals.requests));
              setScopedTotal(totals.requests ?? items.length);
            } else {
              const r22Items = data.materials ?? [];
              const masterItems = canManageStock ? (data.masterMaterials ?? []) : [];
              const r22Total = totals.materials ?? r22Items.length;
              const masterTotal = canManageStock ? (totals.masterMaterials ?? masterItems.length) : 0;
              setMaterialResults([
                ...mapMaterialItems(r22Items, r22Total, SCOPED_R22_GROUP),
                ...(masterItems.length ? mapMasterMaterialItems(masterItems, masterTotal) : []),
              ]);
              setScopedTotal(r22Total + masterTotal);
            }
            setResults([]);
            setSearchError('');
          } catch {
            if (abort.signal.aborted) return;
            setResults([]);
            setMaterialResults([]);
            setScopedTotal(null);
            setSearchError('Pencarian tidak tersedia.');
          } finally {
            if (!abort.signal.aborted) setCompletedSearch(searchKey);
          }
        })();
        return;
      }

      if (activeScope === 'equipment') {
        void (async () => {
          try {
            const r = await fetch(
              `/compressed-air/api/discovery?q=${encodeURIComponent(qTrim)}&limit=${scopedResultLimit}`,
              { cache: 'no-store', signal: abort.signal },
            );
            if (!r.ok) throw Error('compressed-air: pencarian tidak tersedia.');
            const data = (await r.json()) as {
              equipment?: Array<{ id: string; sec: string; areaId: string; areaLabel: string }>;
            };
            if (abort.signal.aborted) return;
            setResults([]);
            setMaterialResults(mapCasItems(data.equipment ?? []));
            setScopedTotal(null);
            setSearchError('');
          } catch {
            if (abort.signal.aborted) return;
            setResults([]);
            setMaterialResults([]);
            setScopedTotal(null);
            setSearchError('Pencarian tidak tersedia.');
          } finally {
            if (!abort.signal.aborted) setCompletedSearch(searchKey);
          }
        })();
        return;
      }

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
              materials.push(...mapCasItems(data.equipment));
            } else if (source === 'drawings') {
              const totals = (data.totals ?? {}) as SearchTotals;
              const drawingItems = (data.drawings ?? []) as QuickSearchDrawingItem[];
              const reqItems = (data.requests ?? []) as QuickSearchDrawingRequestItem[];
              materials.push(...mapDrawingItems(drawingItems, totals.drawings));
              materials.push(...mapRequestItems(reqItems, totals.requests));
            } else {
              const totals = (data.totals ?? {}) as SearchTotals;
              const matItems = (data.materials ?? []) as QuickSearchMaterialItem[];
              const docItems = (data.items ?? []) as QuickSearchStockDocumentItem[];
              materials.push(...mapMaterialItems(matItems, totals.materials));
              materials.push(...mapDocumentItems(docItems, totals.documents));
            }
          }
          setResults(activities);
          setMaterialResults(materials);
          setScopedTotal(null);
          setSearchError(errors.join(' '));
        })
        .catch(() => {
          if (abort.signal.aborted) return;
          setResults([]);
          setMaterialResults([]);
          setScopedTotal(null);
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
  }, [command, canSearchData, activeScope, canManageStock, qTrim, searchKey, sourceIds]);
  const pageLinks = [...links, ...stockLinks, ...drawingLinks, ...casLinks];
  const allowedLinks = [
    ...links,
    ...equipmentLinks,
    ...casAreaLinks,
    ...stockLinks,
    ...drawingLinks,
    ...casLinks,
  ];
  const qLower = qTrim.toLowerCase();
  const matches: LinkItem[] = hasQuery
    ? activeScope === 'page'
      ? pageLinks
          .filter((l) => l.label.toLowerCase().includes(qLower) || l.group.toLowerCase().includes(qLower))
          .slice(0, scopedResultLimit)
      : activeScope === 'equipment'
        ? (() => {
            const combined = [
              ...equipmentLinks.filter(
                (l) =>
                  l.label.toLowerCase().includes(qLower) ||
                  (l.code?.toLowerCase().includes(qLower) ?? false) ||
                  (l.detail?.toLowerCase().includes(qLower) ?? false),
              ),
              ...casAreaLinks.filter(
                (l) =>
                  l.label.toLowerCase().includes(qLower) ||
                  (l.code?.toLowerCase().includes(qLower) ?? false) ||
                  (l.detail?.toLowerCase().includes(qLower) ?? false) ||
                  l.href.toLowerCase().includes(qLower),
              ),
              ...(remoteReady ? materialResults : []),
            ];
            return dedupeQuickSearchItems(combined).slice(0, scopedResultLimit);
          })()
        : activeScope === 'drawing' || activeScope === 'request' || activeScope === 'material'
          ? remoteReady
            ? materialResults
            : []
          : sortQuickSearchResults([
              ...allowedLinks.filter(
                (l) =>
                  l.label.toLowerCase().includes(qLower) || (l.code?.toLowerCase().includes(qLower) ?? false),
              ),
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
  const dataMatchCount = matches.filter((m) => !m.isAction).length;
  const showScopedMaterialSections =
    activeScope === 'material' && matches.some((m) => m.group === MASTER_MATERIAL_GROUP);
  const requiresTwoCharsInScope =
    activeScope === 'drawing' ||
    activeScope === 'request' ||
    activeScope === 'material' ||
    (activeScope === 'equipment' && casGrant && !bagGrant);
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
    <WorkspaceHomeProvider value={showPortalHome}>
      <QuickSearchContext.Provider value={openCommand}>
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
              <button
                type="button"
                className="search-trigger"
                aria-label="Pencarian cepat"
                onClick={() => openCommand()}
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
          <Overlay open={command} onClose={closeCommand} title="Pencarian cepat" kind="command" hideTitle>
            <div className="command-search">
              <Icon name="search" className="command-search-icon" />
              {activeScopeDef && (
                <span className="command-scope-chip" data-scope={activeScopeDef.id}>
                  <Icon name={activeScopeDef.icon} className="command-scope-chip-icon" />
                  <span className="command-scope-chip-label">{activeScopeDef.label}</span>
                  <button
                    type="button"
                    className="command-scope-chip-remove"
                    aria-label={`Hapus filter ${activeScopeDef.label}`}
                    title={`Hapus filter ${activeScopeDef.label}`}
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={clearScope}
                  >
                    <Icon name="x" />
                  </button>
                </span>
              )}
              <input
                ref={commandInput}
                autoFocus
                aria-label="Cari di aplikasi Anda"
                aria-description={activeScopeDef ? activeScopeDef.description : scope.description}
                placeholder={
                  activeScopeDef
                    ? mobile
                      ? activeScopeDef.mobilePlaceholder
                      : activeScopeDef.placeholder
                    : mobile
                      ? scope.mobilePlaceholder
                      : scope.placeholder
                }
                maxLength={200}
                value={query}
                onChange={(e) => updateSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (
                    e.key === 'Backspace' &&
                    activeScope &&
                    query.length === 0 &&
                    (e.currentTarget.selectionStart ?? 0) === 0 &&
                    (e.currentTarget.selectionEnd ?? 0) === 0
                  ) {
                    e.preventDefault();
                    clearScope();
                    return;
                  }
                  if (showingTips) {
                    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                      e.preventDefault();
                      const currentIdx = searchTips.findIndex((tip) => tip.id === selectedTipId);
                      const nextIdx =
                        currentIdx === -1
                          ? e.key === 'ArrowDown'
                            ? 0
                            : searchTips.length - 1
                          : (currentIdx + (e.key === 'ArrowDown' ? 1 : -1) + searchTips.length) %
                            searchTips.length;
                      setSelectedTipId(searchTips[nextIdx].id);
                      list.current
                        ?.querySelectorAll<HTMLButtonElement>('.command-tip')
                        [nextIdx]?.scrollIntoView({ block: 'nearest' });
                      return;
                    }
                    if (e.key === 'Enter' && selectedTipId) {
                      e.preventDefault();
                      activateScope(selectedTipId);
                      return;
                    }
                    return;
                  }
                  if (!matches.length) return;
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    const next =
                      (activeIndex + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
                    setSelectedResult(searchResultKey(matches[next]));
                    list.current
                      ?.querySelectorAll<HTMLElement>('a.command-result')
                      [next]?.scrollIntoView({ block: 'nearest' });
                  }
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    list.current
                      ?.querySelectorAll<HTMLAnchorElement>('a.command-result')
                      [activeIndex]?.click();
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
                onClick={closeCommand}
              >
                <Icon name="x" />
              </button>
            </div>
            <div className="command-results" ref={list}>
              {showingTips && (
                <div className="command-tips">
                  <p className="menu-group-label" id="command-tips-label">
                    Tips pencarian
                  </p>
                  <ul
                    className="command-tips-list"
                    role="list"
                    aria-labelledby="command-tips-label"
                    onPointerLeave={() => setSelectedTipId(null)}
                  >
                    {searchTips.map((tip) => {
                      const highlighted = selectedTipId === tip.id;
                      return (
                        <li key={tip.id}>
                          <button
                            type="button"
                            className={`command-tip${highlighted ? ' is-highlighted' : ''}`}
                            data-scope={tip.id}
                            onPointerDown={(event) => event.preventDefault()}
                            onPointerMove={() => setSelectedTipId(tip.id)}
                            onFocus={() => setSelectedTipId(tip.id)}
                            onClick={() => activateScope(tip.id)}
                          >
                            <Icon name={tip.icon} className="command-tip-icon" />
                            <span className="command-tip-body">
                              <code className="command-tip-prefix">{tip.prefix}</code>
                              <span className="command-tip-sep" aria-hidden="true">
                                —
                              </span>
                              <span className="command-tip-desc">{tip.description}</span>
                            </span>
                            <Icon name="arrow" className="command-tip-arrow" />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
              {activeScopeDef && !hasQuery && (
                <div className="command-empty command-empty-scoped" role="status">
                  <Icon name={activeScopeDef.icon} />
                  <strong>{activeScopeDef.emptyTitle}</strong>
                  <p>{activeScopeDef.emptyExample}</p>
                  <p className="command-empty-hint">
                    Tekan <kbd>Backspace</kbd> untuk kembali ke pencarian global.
                  </p>
                </div>
              )}
              {matches.map((link, i) => {
                const hlQuery = link.isAction ? '' : query;
                const labelParts = splitQuickSearchLabel(link.label, link.code);
                const startsNewGroup = i === 0 || matches[i - 1].group !== link.group;
                const showGroupHeader = (!activeScopeDef || showScopedMaterialSections) && startsNewGroup;
                const showSectionDivider = showScopedMaterialSections && startsNewGroup && i > 0;
                return (
                  <div key={searchResultKey(link)}>
                    {showSectionDivider && <div className="command-section-divider" role="separator" />}
                    {showGroupHeader && <p className="menu-group-label">{link.group}</p>}
                    <WorkspaceLink
                      className={`command-result${activeIndex === i ? ' is-highlighted' : ''}${link.isAction ? ' is-action' : ''}`}
                      href={link.href}
                      onPointerMove={() => setSelectedResult(searchResultKey(link))}
                      onFocus={() => setSelectedResult(searchResultKey(link))}
                      onNavigate={closeCommand}
                    >
                      <Icon name={link.icon} />
                      <span>
                        {labelParts.code ? (
                          <>
                            <span className="command-code">
                              {renderHighlighted(labelParts.code, hlQuery)}
                            </span>
                            {renderHighlighted(labelParts.rest, hlQuery)}
                          </>
                        ) : (
                          renderHighlighted(labelParts.rest, hlQuery)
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
                  <Icon name={activeScopeDef ? activeScopeDef.icon : 'search'} />
                  <strong>
                    {remoteReady && searchError
                      ? 'Pencarian tidak tersedia'
                      : activeScopeDef
                        ? qTrim.length === 1 && requiresTwoCharsInScope
                          ? 'Ketik minimal 2 karakter untuk mencari data'
                          : `Tidak ada hasil di ${activeScopeDef.label} untuk “${qTrim}”`
                        : qTrim.length === 1 && sourceIds.length > 0
                          ? 'Ketik minimal 2 karakter untuk mencari data'
                          : `Tidak ada hasil untuk “${qTrim}”`}
                  </strong>
                  <p>
                    {remoteReady && searchError
                      ? 'Coba lagi sesaat nanti.'
                      : activeScopeDef
                        ? 'Coba kata kunci lain atau perluas pencarian ke semua modul.'
                        : `Coba kata kunci lain, misalnya ${scope.examples}.`}
                  </p>
                  {activeScopeDef && (
                    <button
                      type="button"
                      className="secondary small command-empty-action"
                      onClick={clearScope}
                    >
                      Cari di semua modul
                    </button>
                  )}
                </div>
              )}
            </div>
            <div className="command-footer" aria-label="Pintasan keyboard">
              <span>
                <kbd>↑</kbd>
                <kbd>↓</kbd> Navigasi
              </span>
              <span>
                <kbd>↵</kbd> {showingTips ? 'Pilih' : 'Buka'}
              </span>
              <span>
                <kbd>Esc</kbd> Tutup
              </span>
              {activeScopeDef && hasQuery && !searchBusy && dataMatchCount > 0 && (
                <span className="command-footer-count">
                  {scopedTotal !== null && scopedTotal > dataMatchCount
                    ? `Menampilkan ${dataMatchCount} dari ${scopedTotal} hasil`
                    : `${dataMatchCount} hasil`}
                </span>
              )}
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
      </QuickSearchContext.Provider>
    </WorkspaceHomeProvider>
  );
}
