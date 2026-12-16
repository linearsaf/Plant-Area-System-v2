'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useTransition,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { Shell, WorkspaceLink, WorkspaceLinkProvider, useRouteProgress } from '@plant/ui';

const basePath = '/bag-filter';
const NavigateContext = createContext<(href: string) => void>(() => {});

function BagFilterLink({ href, onNavigate, ...props }: ComponentProps<typeof WorkspaceLink>) {
  const navigate = useContext(NavigateContext);
  if (!/^\/bag-filter(?:\/audit|\/equipment\/[^/?#]+)?\/?(?:[?#]|$)/.test(href)) {
    return <a href={href} {...props} />;
  }
  // Next adds the app's base path. The shared anchors already include it for cross-app links.
  const path = href.slice(basePath.length);
  const route = path.startsWith('/') ? path : `/${path}`;
  return (
    <Link
      {...props}
      href={route}
      prefetch={false}
      onNavigate={(event) => {
        event.preventDefault();
        onNavigate?.();
        navigate(route);
      }}
    />
  );
}

export function BagFilterShell({
  children,
  ...props
}: Omit<ComponentProps<typeof Shell>, 'active' | 'activePath'>) {
  const pathname = usePathname();
  const activePath = `${basePath}${pathname === '/' ? '' : pathname}`.toLowerCase();
  return (
    <Shell {...props} active="bag-filter" activePath={activePath}>
      {children}
    </Shell>
  );
}

export function BagFilterFrame({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const startProgress = useRouteProgress();
  const [pending, startTransition] = useTransition();
  const [finishProgress, setFinishProgress] = useState<(() => void) | null>(null);
  const [historyFrom, setHistoryFrom] = useState<string | null>(null);
  const displayedPath = useRef(pathname);
  const begin = useCallback(() => {
    const finish = startProgress();
    setFinishProgress(() => finish);
  }, [startProgress]);
  const navigate = useCallback(
    (href: string) => {
      setHistoryFrom(null);
      begin();
      startTransition(() => router.push(href));
    },
    [begin, router],
  );

  useEffect(() => {
    const onHistory = () => {
      const from = displayedPath.current;
      const changesPage = location.pathname !== `${basePath}${from === '/' ? '' : from}`;
      setHistoryFrom(changesPage ? from : null);
      begin();
    };
    window.addEventListener('popstate', onHistory, true);
    return () => window.removeEventListener('popstate', onHistory, true);
  }, [begin]);

  useEffect(() => {
    const changedPage = displayedPath.current !== pathname;
    displayedPath.current = pathname;
    if (historyFrom !== null && historyFrom !== pathname) setHistoryFrom(null);
    if (changedPage && !finishProgress) {
      begin();
      return;
    }
    if (pending || historyFrom === pathname || !finishProgress) return;
    finishProgress();
    setFinishProgress(null);
  }, [begin, finishProgress, historyFrom, pathname, pending]);

  return (
    <NavigateContext.Provider value={navigate}>
      <WorkspaceLinkProvider value={BagFilterLink}>{children}</WorkspaceLinkProvider>
    </NavigateContext.Provider>
  );
}
