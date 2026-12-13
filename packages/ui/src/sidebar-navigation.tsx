'use client';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { canConsume, type Identity } from '@plant/contracts';
import { Icon, type IconName } from './icon';
import { Overlay } from './overlay';

type Item = { label: string; href: string; count?: number; countLabel?: string };
type App = 'bag-filter' | 'consumables' | 'drawings' | 'compressed-air';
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
  activeHref,
  context,
  compact,
  equipmentLinks,
  stockLinks,
  drawingLinks = [],
  casLinks = [],
}: {
  identity: Identity;
  activeHref: string;
  context: string;
  compact: boolean;
  equipmentLinks: Item[];
  stockLinks: Item[];
  drawingLinks?: Item[];
  casLinks?: Item[];
}) {
  const [openApp, setOpenApp] = useState<string | null>(context),
    [flyout, setFlyout] = useState<App | null>(null),
    [fade, setFade] = useState({ top: false, bottom: false });
  const anchor = useRef<HTMLButtonElement>(null),
    navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    setOpenApp(context);
  }, [context]);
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
  const bagGrant = identity.grants.find((g) => g.appId === 'bag-filter');
  const apps: { id: App; label: string; icon: IconName; items: Item[] }[] = [
    ...(bagGrant
      ? [
          {
            id: 'bag-filter' as const,
            label: 'Bag Filter',
            icon: 'filter' as const,
            items: [
              ...equipmentLinks,
              ...(bagGrant.role === 'admin' ? [{ label: 'Audit', href: '/bag-filter/audit' }] : []),
            ],
          },
        ]
      : []),
    ...(canConsume(identity, 'read')
      ? [{ id: 'consumables' as const, label: 'Consumable Room', icon: 'box' as const, items: stockLinks }]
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
      <a
        className="nav-tree-row"
        href={item.href}
        aria-current={activeHref === item.href ? 'page' : undefined}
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
      </a>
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
        <a
          href="/"
          aria-current={activeHref === '/' ? 'page' : undefined}
          title={compact ? 'Beranda' : undefined}
        >
          <span className="nav-icon">
            <Icon name="home" />
          </span>
          <span className="sidebar-label">Beranda</span>
        </a>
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
            >
              <div className="application-row">
                {compact ? (
                  <button
                    type="button"
                    className="nav-group app-flyout-trigger"
                    data-app={app.id}
                    aria-label={`Menu ${app.label}`}
                    title={app.label}
                    aria-haspopup="dialog"
                    aria-expanded={flyout === app.id}
                    onClick={(e) => {
                      anchor.current = e.currentTarget;
                      setFlyout(flyout === app.id ? null : app.id);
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
                  </button>
                ) : (
                  <a
                    href={`/${app.id}`}
                    className="application-link"
                    aria-current={isAppRoot ? 'page' : undefined}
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
                  </a>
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
          >
            <span className="nav-icon">
              <Icon name="settings" />
            </span>
            <span className="sidebar-label">Kelola akses</span>
          </a>
        )}
      </nav>
      <Overlay
        open={!!flyout}
        onClose={() => setFlyout(null)}
        title={flyoutApp?.label ?? 'Aplikasi'}
        titleHref={flyoutApp ? `/${flyoutApp.id}` : undefined}
        titleCurrent={flyoutApp ? activeHref === `/${flyoutApp.id}` : false}
        kind="menu"
        className="overlay-menu-app"
        placement="right"
        anchor={anchor}
        positionKey={flyout ?? ''}
        onBackdropClick={(e) => {
          const hit = Array.from(
            document.querySelectorAll<HTMLButtonElement>('button.app-flyout-trigger[data-app]'),
          ).find((el) => {
            const r = el.getBoundingClientRect();
            return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
          });
          if (!hit) return false;
          const next = hit.dataset.app as App | undefined;
          if (!next || next === flyout) return false;
          anchor.current = hit;
          setFlyout(next);
          return true;
        }}
      >
        {flyoutApp?.items.map((item) => (
          <a
            className="menu-item"
            key={item.href}
            href={item.href}
            aria-current={activeHref === item.href ? 'page' : undefined}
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
          </a>
        ))}
      </Overlay>
    </>
  );
}
