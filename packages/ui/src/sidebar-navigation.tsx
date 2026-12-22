'use client';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import type { Identity } from '@plant/contracts';
import { Icon, type IconName } from './icon';
import { WorkspaceLink } from './workspace-link';

type Item = { label: string; href: string; count?: number; countLabel?: string };
type App = 'bag-filter' | 'consumables' | 'drawings' | 'compressed-air';
type Point = { x: number; y: number };

const HOVER_OPEN_DELAY_MS = 135;
const HOVER_CLOSE_DELAY_MS = 150;
const SAFE_TRIANGLE_SWITCH_DELAY_MS = 260;

function crossSign(p1: Point, p2: Point, p3: Point) {
  return (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y);
}

function pointInTriangle(pt: Point, v1: Point, v2: Point, v3: Point) {
  const d1 = crossSign(pt, v1, v2);
  const d2 = crossSign(pt, v2, v3);
  const d3 = crossSign(pt, v3, v1);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function NavigationTree({
  id,
  label,
  className,
  children,
}: {
  id: string;
  label: string;
  className: string;
  children: ReactNode;
}) {
  return (
    <ul id={id} aria-label={label} className={`nav-tree ${className}`}>
      {children}
    </ul>
  );
}

/** Keeps a submenu mounted so it can open and close as a height reveal; closed content is inert. */
function Collapsible({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div className="nav-collapse" data-open={open} inert={!open}>
      <div className="nav-collapse-inner">{children}</div>
    </div>
  );
}

export function SidebarNavigation({
  identity,
  showPortalHome,
  activeHref,
  context,
  compact,
  equipmentLinks,
  stockLinks,
  drawingLinks = [],
  casLinks = [],
  onNavigate,
}: {
  identity: Identity;
  showPortalHome: boolean;
  activeHref: string;
  context: string;
  compact: boolean;
  equipmentLinks: Item[];
  stockLinks: Item[];
  drawingLinks?: Item[];
  casLinks?: Item[];
  onNavigate?: () => void;
}) {
  const [openApp, setOpenApp] = useState<string | null>(context);
  const [flyout, setFlyout] = useState<App | null>(null);
  const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(null);
  const [fade, setFade] = useState({ top: false, bottom: false });
  const flyoutHeadingId = useId();

  const anchor = useRef<HTMLElement | null>(null);
  const navRef = useRef<HTMLElement>(null);
  const flyoutLayerRef = useRef<HTMLDivElement>(null);
  const flyoutPanelRef = useRef<HTMLDivElement>(null);
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const leaveOriginRef = useRef<Point | null>(null);
  const lastPointerRef = useRef<Point | null>(null);
  const flyoutRef = useRef<App | null>(null);
  const focusFirstOnOpenRef = useRef(false);

  flyoutRef.current = flyout;

  useEffect(() => {
    setPortalContainer(document.body);
  }, []);

  useEffect(() => {
    setOpenApp(context);
  }, [context]);

  const clearTimers = useCallback(() => {
    if (openTimerRef.current) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const closeFlyout = useCallback(() => {
    clearTimers();
    leaveOriginRef.current = null;
    focusFirstOnOpenRef.current = false;
    setFlyout(null);
  }, [clearTimers]);

  useEffect(() => {
    if (!compact) closeFlyout();
  }, [compact, closeFlyout]);

  useEffect(() => () => clearTimers(), [clearTimers]);

  const isAimingAtFlyout = useCallback((pt: Point) => {
    const origin = leaveOriginRef.current;
    const panel = flyoutPanelRef.current;
    if (!origin || !panel || !flyoutRef.current) return false;
    const rect = panel.getBoundingClientRect();
    if (pt.x > rect.left + 8) return false;
    const prev = lastPointerRef.current;
    // Moving clearly away (leftward) is not aiming at the flyout.
    if (prev && pt.x < prev.x - 3) return false;
    const apex: Point = { x: origin.x - 6, y: origin.y };
    const topCorner: Point = { x: rect.left, y: rect.top - 12 };
    const bottomCorner: Point = { x: rect.left, y: rect.bottom + 12 };
    return pointInTriangle(pt, apex, topCorner, bottomCorner);
  }, []);

  const scheduleClose = useCallback((delay = HOVER_CLOSE_DELAY_MS) => {
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      if (openTimerRef.current) {
        clearTimeout(openTimerRef.current);
        openTimerRef.current = null;
      }
      leaveOriginRef.current = null;
      setFlyout(null);
    }, delay);
  }, []);

  const openFlyoutFor = useCallback(
    (appId: App, triggerEl: HTMLElement, focusFirst = false) => {
      clearTimers();
      anchor.current = triggerEl;
      leaveOriginRef.current = null;
      focusFirstOnOpenRef.current = focusFirst;
      setFlyout(appId);
    },
    [clearTimers],
  );

  const handleTriggerPointerEnter = useCallback(
    (appId: App, e: ReactPointerEvent<HTMLElement>) => {
      if (e.pointerType === 'touch') return;
      const target = e.currentTarget;
      const pt: Point = { x: e.clientX, y: e.clientY };

      if (flyoutRef.current === appId) {
        clearTimers();
        anchor.current = target;
        leaveOriginRef.current = pt;
        lastPointerRef.current = pt;
        return;
      }

      const aimingAtCurrent = flyoutRef.current !== null && isAimingAtFlyout(pt);
      lastPointerRef.current = pt;

      if (openTimerRef.current) clearTimeout(openTimerRef.current);
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }

      const delay = aimingAtCurrent ? SAFE_TRIANGLE_SWITCH_DELAY_MS : HOVER_OPEN_DELAY_MS;
      openTimerRef.current = setTimeout(() => {
        openTimerRef.current = null;
        anchor.current = target;
        leaveOriginRef.current = null;
        focusFirstOnOpenRef.current = false;
        setFlyout(appId);
      }, delay);
    },
    [clearTimers, isAimingAtFlyout],
  );

  const handleTriggerPointerMove = useCallback((appId: App, e: ReactPointerEvent<HTMLElement>) => {
    if (e.pointerType === 'touch') return;
    const pt: Point = { x: e.clientX, y: e.clientY };
    if (flyoutRef.current === appId) {
      leaveOriginRef.current = pt;
    }
    lastPointerRef.current = pt;
  }, []);

  const handleTriggerPointerLeave = useCallback(
    (appId: App, e: ReactPointerEvent<HTMLElement>) => {
      if (e.pointerType === 'touch') return;
      const pt: Point = { x: e.clientX, y: e.clientY };
      lastPointerRef.current = pt;

      if (openTimerRef.current) {
        clearTimeout(openTimerRef.current);
        openTimerRef.current = null;
      }

      if (flyoutRef.current === appId) {
        leaveOriginRef.current = pt;
        scheduleClose(HOVER_CLOSE_DELAY_MS);
      } else if (flyoutRef.current !== null) {
        scheduleClose(HOVER_CLOSE_DELAY_MS);
      }
    },
    [scheduleClose],
  );

  const handleFlyoutPointerEnter = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      if (e.pointerType === 'touch') return;
      clearTimers();
      leaveOriginRef.current = null;
      lastPointerRef.current = { x: e.clientX, y: e.clientY };
    },
    [clearTimers],
  );

  const handleFlyoutPointerLeave = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      if (e.pointerType === 'touch') return;
      lastPointerRef.current = { x: e.clientX, y: e.clientY };
      scheduleClose(HOVER_CLOSE_DELAY_MS);
    },
    [scheduleClose],
  );

  const handleTriggerKeyDown = useCallback(
    (appId: App, e: ReactKeyboardEvent<HTMLElement>) => {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        openFlyoutFor(appId, e.currentTarget, true);
      } else if (e.key === 'Escape' && flyoutRef.current) {
        e.preventDefault();
        closeFlyout();
      }
    },
    [closeFlyout, openFlyoutFor],
  );

  const handleFlyoutKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'Escape' || e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        const trigger = anchor.current;
        closeFlyout();
        trigger?.focus({ preventScroll: true });
        return;
      }
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
      const panel = flyoutPanelRef.current;
      if (!panel) return;
      const items = Array.from(
        panel.querySelectorAll<HTMLElement>('.overlay-title-link, .menu-item:not(:disabled)'),
      );
      if (!items.length) return;
      e.preventDefault();
      e.stopPropagation();
      const idx = items.indexOf(document.activeElement as HTMLElement);
      const next =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? items.length - 1
            : (idx + (e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
      items[next]?.focus();
    },
    [closeFlyout],
  );

  useLayoutEffect(() => {
    if (!compact || !flyout) return;
    const layer = flyoutLayerRef.current;
    const panel = flyoutPanelRef.current;
    const trigger = anchor.current;
    if (!layer || !panel || !trigger) return;

    const updatePosition = () => {
      const rect = trigger.getBoundingClientRect();
      const sidebarEl = trigger.closest('.sidebar');
      const sidebarRight = sidebarEl ? sidebarEl.getBoundingClientRect().right : rect.right;
      const vw = document.documentElement.clientWidth || innerWidth;
      const vh = document.documentElement.clientHeight || innerHeight;

      const width = panel.offsetWidth || 248;
      const height = panel.offsetHeight;
      const desiredLeft = Math.max(rect.right + 8, sidebarRight + 8);
      const left = Math.max(8, Math.min(vw - width - 8, desiredLeft));
      const top = Math.max(8, Math.min(vh - height - 8, rect.top));
      const bridgeWidth = Math.max(12, left - rect.right + 4);
      const originY = Math.max(0, Math.min(height, rect.top + rect.height / 2 - top));

      layer.style.setProperty('--anchor-top', `${top}px`);
      layer.style.setProperty('--anchor-left', `${left}px`);
      layer.style.setProperty('--bridge-width', `${bridgeWidth}px`);
      layer.style.setProperty('--anchor-origin', `0px ${originY}px`);
    };

    updatePosition();
    if (focusFirstOnOpenRef.current) {
      focusFirstOnOpenRef.current = false;
      panel.querySelector<HTMLElement>('.overlay-title-link, .menu-item')?.focus({ preventScroll: true });
    }

    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updatePosition) : null;
    observer?.observe(panel);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [compact, flyout, activeHref]);

  useEffect(() => {
    if (!flyout) return;
    const onDocumentPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (flyoutLayerRef.current?.contains(target)) return;
      if (navRef.current?.contains(target)) return;
      closeFlyout();
    };
    const onDocumentKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        const trigger = anchor.current;
        const focusInside = flyoutLayerRef.current?.contains(document.activeElement);
        closeFlyout();
        if (focusInside) trigger?.focus({ preventScroll: true });
      }
    };
    document.addEventListener('pointerdown', onDocumentPointerDown);
    document.addEventListener('keydown', onDocumentKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onDocumentPointerDown);
      document.removeEventListener('keydown', onDocumentKeyDown);
    };
  }, [flyout, closeFlyout]);

  const updateFade = useCallback(() => {
    const el = navRef.current;
    if (!el) return;
    const top = el.scrollTop > 2;
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 2;
    setFade((prev) => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }));
  }, []);

  useEffect(() => {
    const el = navRef.current;
    if (!el) return;
    updateFade();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateFade) : null;
    ro?.observe(el);
    for (const child of Array.from(el.children)) ro?.observe(child);
    // Re-measure after submenu collapse animation settles (220ms).
    const timer = setTimeout(updateFade, 260);
    return () => {
      clearTimeout(timer);
      ro?.disconnect();
    };
  }, [
    updateFade,
    openApp,
    compact,
    equipmentLinks.length,
    stockLinks.length,
    drawingLinks.length,
    casLinks.length,
  ]);

  const bagGrant = equipmentLinks.length ? identity.grants.find((g) => g.appId === 'bag-filter') : undefined;
  const apps: { id: App; label: string; icon: IconName; items: Item[] }[] = [
    ...(bagGrant
      ? [
          {
            id: 'bag-filter' as const,
            label: 'Bag Filter',
            icon: 'bagFilter' as const,
            items: [
              ...equipmentLinks,
              ...(bagGrant.role === 'admin' ? [{ label: 'Audit', href: '/bag-filter/audit' }] : []),
            ],
          },
        ]
      : []),
    ...(stockLinks.length
      ? [
          {
            id: 'consumables' as const,
            label: 'Consumable Room',
            icon: 'handTruck' as const,
            items: stockLinks,
          },
        ]
      : []),
    ...(drawingLinks.length
      ? [
          {
            id: 'drawings' as const,
            label: 'Drawing Control',
            icon: 'drawing' as const,
            items: drawingLinks,
          },
        ]
      : []),
    ...(casLinks.length
      ? [
          {
            id: 'compressed-air' as const,
            label: 'Compressed Air',
            icon: 'air' as const,
            items: casLinks,
          },
        ]
      : []),
  ];
  const flyoutApp = apps.find((a) => a.id === flyout);

  const link = (item: Item) => (
    <li key={item.href} className="nav-tree-item">
      <WorkspaceLink
        className="nav-tree-row"
        href={item.href}
        aria-current={activeHref === item.href ? 'page' : undefined}
        onNavigate={onNavigate}
      >
        <span>{item.label}</span>
        {!!item.count && (
          <>
            <span className="r22-nav-count" aria-hidden="true">
              {item.count}
            </span>
            <span className="sr-only"> ({item.countLabel ?? `${item.count} item dalam keranjang`})</span>
          </>
        )}
      </WorkspaceLink>
    </li>
  );

  return (
    <>
      <nav
        ref={navRef}
        aria-label="Navigasi utama"
        className="sidebar-navigation"
        data-fade-top={fade.top || undefined}
        data-fade-bottom={fade.bottom || undefined}
        onScroll={updateFade}
        onTransitionEnd={updateFade}
      >
        {showPortalHome && (
          <a
            href="/"
            aria-current={activeHref === '/' ? 'page' : undefined}
            title={compact ? 'Beranda' : undefined}
            onClick={(e) => {
              if (e.detail > 0) e.currentTarget.blur();
              closeFlyout();
            }}
          >
            <span className="nav-icon">
              <Icon name="home" />
            </span>
            <span className="sidebar-label">Beranda</span>
          </a>
        )}
        {apps.map((app) => {
          const current = context === app.id,
            hasItems = app.items.length > 0,
            expanded = !compact && hasItems && openApp === app.id,
            isAppRoot = activeHref === `/${app.id}`,
            hasActiveChild = current && !isAppRoot,
            rowActive = isAppRoot || (hasActiveChild && (compact || !expanded)),
            ancestor = hasActiveChild && expanded && !compact,
            pendingCount = app.items.reduce((sum, item) => sum + (item.count ?? 0), 0);
          return (
            <div
              key={app.id}
              className="nav-application"
              data-app={app.id}
              data-active={current}
              data-row-active={rowActive || undefined}
              data-ancestor={ancestor || undefined}
              data-flyout-open={(compact && flyout === app.id) || undefined}
            >
              <div className="application-row">
                {compact ? (
                  <WorkspaceLink
                    href={`/${app.id}`}
                    className="nav-group app-flyout-trigger"
                    data-app={app.id}
                    aria-label={app.label}
                    aria-current={isAppRoot ? 'page' : undefined}
                    aria-haspopup={hasItems ? 'dialog' : undefined}
                    aria-expanded={hasItems ? flyout === app.id : undefined}
                    onPointerEnter={hasItems ? (e) => handleTriggerPointerEnter(app.id, e) : undefined}
                    onPointerMove={hasItems ? (e) => handleTriggerPointerMove(app.id, e) : undefined}
                    onPointerLeave={hasItems ? (e) => handleTriggerPointerLeave(app.id, e) : undefined}
                    onKeyDown={hasItems ? (e) => handleTriggerKeyDown(app.id, e) : undefined}
                    onClick={(e) => {
                      if (e.detail > 0) e.currentTarget.blur();
                      closeFlyout();
                    }}
                    onNavigate={() => {
                      closeFlyout();
                      onNavigate?.();
                    }}
                  >
                    <span className="nav-icon">
                      <Icon name={app.icon} />
                      {pendingCount > 0 && (
                        <>
                          <span className="nav-count" aria-hidden="true" />
                          <span className="sr-only"> ({pendingCount} item perlu perhatian)</span>
                        </>
                      )}
                    </span>
                  </WorkspaceLink>
                ) : (
                  <WorkspaceLink
                    href={`/${app.id}`}
                    className="application-link"
                    aria-current={isAppRoot ? 'page' : undefined}
                    onNavigate={onNavigate}
                  >
                    <span className="nav-icon">
                      <Icon name={app.icon} />
                      {!expanded && pendingCount > 0 && (
                        <>
                          <span className="nav-count" aria-hidden="true" />
                          <span className="sr-only"> ({pendingCount} item perlu perhatian)</span>
                        </>
                      )}
                    </span>
                    <span className="sidebar-label">{app.label}</span>
                  </WorkspaceLink>
                )}
                {!compact && hasItems && (
                  <button
                    className="application-toggle"
                    type="button"
                    aria-label={`${expanded ? 'Tutup' : 'Buka'} menu ${app.label}`}
                    aria-expanded={expanded}
                    aria-controls={`navigation-${app.id}`}
                    onClick={() => setOpenApp(expanded ? null : app.id)}
                  >
                    <Icon name="chevron" />
                  </button>
                )}
              </div>
              {!compact && hasItems && (
                <Collapsible open={expanded}>
                  <NavigationTree
                    className="nav-children application-children"
                    id={`navigation-${app.id}`}
                    label={`Submenu ${app.label}`}
                  >
                    {app.items.map(link)}
                  </NavigationTree>
                </Collapsible>
              )}
            </div>
          );
        })}
      </nav>
      <nav aria-label="Akun dan administrasi" className="sidebar-account">
        <a
          href="/profile"
          aria-current={activeHref === '/profile' ? 'page' : undefined}
          title={compact ? 'Profil saya' : undefined}
          onClick={(e) => {
            if (e.detail > 0) e.currentTarget.blur();
            closeFlyout();
          }}
        >
          <span className="nav-icon">
            <Icon name="user" />
          </span>
          <span className="sidebar-label">Profil saya</span>
        </a>
        {identity.portalAdmin && (
          <a
            href="/admin"
            aria-current={activeHref === '/admin' ? 'page' : undefined}
            title={compact ? 'Kelola akses' : undefined}
            onClick={(e) => {
              if (e.detail > 0) e.currentTarget.blur();
              closeFlyout();
            }}
          >
            <span className="nav-icon">
              <Icon name="settings" />
            </span>
            <span className="sidebar-label">Kelola akses</span>
          </a>
        )}
      </nav>
      {portalContainer &&
        compact &&
        flyoutApp &&
        createPortal(
          <div
            ref={flyoutLayerRef}
            className="sidebar-flyout-layer"
            data-app={flyoutApp.id}
            onPointerEnter={handleFlyoutPointerEnter}
            onPointerLeave={handleFlyoutPointerLeave}
          >
            <div className="sidebar-flyout-bridge" aria-hidden="true" />
            <div
              ref={flyoutPanelRef}
              role="dialog"
              aria-labelledby={flyoutHeadingId}
              className="sidebar-flyout overlay-menu overlay-menu-app"
              onKeyDown={handleFlyoutKeyDown}
            >
              <div className="overlay-content">
                <div className="overlay-heading">
                  <h2 id={flyoutHeadingId}>
                    <WorkspaceLink
                      className="overlay-title-link"
                      href={`/${flyoutApp.id}`}
                      aria-current={activeHref === `/${flyoutApp.id}` ? 'page' : undefined}
                      onClick={(e) => {
                        if (e.detail > 0) e.currentTarget.blur();
                        closeFlyout();
                      }}
                      onNavigate={() => {
                        closeFlyout();
                        onNavigate?.();
                      }}
                    >
                      <span>{flyoutApp.label}</span>
                      <Icon name="chevron" />
                    </WorkspaceLink>
                  </h2>
                </div>
                <div className="sidebar-flyout-items">
                  {flyoutApp.items.map((item) => (
                    <WorkspaceLink
                      className="menu-item"
                      key={item.href}
                      href={item.href}
                      aria-current={activeHref === item.href ? 'page' : undefined}
                      onClick={(e) => {
                        if (e.detail > 0) e.currentTarget.blur();
                        closeFlyout();
                      }}
                      onNavigate={() => {
                        closeFlyout();
                        onNavigate?.();
                      }}
                    >
                      <span>{item.label}</span>
                      {!!item.count && (
                        <>
                          <span className="r22-nav-count" aria-hidden="true">
                            {item.count}
                          </span>
                          <span className="sr-only">
                            {' '}
                            ({item.countLabel ?? `${item.count} item dalam keranjang`})
                          </span>
                        </>
                      )}
                    </WorkspaceLink>
                  ))}
                </div>
              </div>
            </div>
          </div>,
          portalContainer,
        )}
    </>
  );
}
