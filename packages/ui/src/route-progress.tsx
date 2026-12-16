'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import styles from './route-progress.module.css';

type FinishProgress = () => void;
type StartProgress = () => FinishProgress;
type Progress = { id: number; phase: 'loading' | 'settling' | 'complete' | 'idle' };
type DocumentNavigateEvent = Event & {
  destination: { sameDocument: boolean; url: string };
  downloadRequest: string | null;
  signal: AbortSignal;
};

const ProgressContext = createContext<StartProgress | null>(null);

function isAppPage({ origin, pathname }: Pick<URL, 'origin' | 'pathname'>) {
  return origin === location.origin && !/(?:^|\/)(?:api|_next)(?:\/|$)/.test(pathname);
}

function observeDocumentNavigation(start: StartProgress) {
  const navigation = (window as Window & { navigation?: EventTarget }).navigation;
  if (navigation) {
    const onNavigate = (event: Event) => {
      const { destination, downloadRequest, signal } = event as DocumentNavigateEvent;
      if (destination.sameDocument || downloadRequest !== null || !isAppPage(new URL(destination.url)))
        return;
      const finish = start();
      signal.addEventListener('abort', finish, { once: true });
    };
    navigation.addEventListener('navigate', onNavigate);
    return () => navigation.removeEventListener('navigate', onNavigate);
  }

  let clickTimer = 0;
  let finishTimer = 0;
  const onClick = (event: MouseEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event.target instanceof Element && event.target.closest<HTMLAnchorElement>('a[href]');
    if (!anchor || (anchor.target && anchor.target !== '_self') || anchor.hasAttribute('download')) return;
    const fragmentOnly =
      anchor.href.includes('#') && anchor.pathname === location.pathname && anchor.search === location.search;
    if (!isAppPage(anchor) || fragmentOnly) return;

    // Capture also sees links inside dialogs. Let the link's own click handler run first.
    clearTimeout(clickTimer);
    clickTimer = window.setTimeout(() => {
      if (event.defaultPrevented) return;
      clearTimeout(finishTimer);
      const finish = start();
      finishTimer = window.setTimeout(finish, 15_000);
    }, 0);
  };
  document.addEventListener('click', onClick, true);
  return () => {
    document.removeEventListener('click', onClick, true);
    clearTimeout(clickTimer);
    clearTimeout(finishTimer);
  };
}

export function useRouteProgress() {
  const start = useContext(ProgressContext);
  if (!start) throw new Error('RouteProgressProvider is required.');
  return start;
}

export function RouteProgressProvider({ children }: { children: ReactNode }) {
  const nextId = useRef(0);
  const [progress, setProgress] = useState<Progress>({ id: 0, phase: 'loading' });
  const finish = useCallback((id: number) => {
    setProgress((current) =>
      current.id === id && current.phase === 'loading' ? { id, phase: 'settling' } : current,
    );
  }, []);
  const start = useCallback(() => {
    const id = ++nextId.current;
    setProgress({ id, phase: 'loading' });
    return () => finish(id);
  }, [finish]);

  useEffect(() => {
    const documentReady = () => finish(0);
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', documentReady, { once: true });
    } else documentReady();

    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) setProgress({ id: ++nextId.current, phase: 'idle' });
    };
    window.addEventListener('pageshow', restore);
    const stopObserving = observeDocumentNavigation(start);
    return () => {
      document.removeEventListener('DOMContentLoaded', documentReady);
      window.removeEventListener('pageshow', restore);
      stopObserving();
    };
  }, [finish, start]);

  useEffect(() => {
    if (progress.phase !== 'settling') return;
    let nextFrame = 0;
    const frame = requestAnimationFrame(() => {
      nextFrame = requestAnimationFrame(() => {
        setProgress((current) => (current === progress ? { ...current, phase: 'complete' } : current));
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(nextFrame);
    };
  }, [progress]);

  useEffect(() => {
    if (progress.phase !== 'complete') return;
    const timer = window.setTimeout(() => {
      setProgress((current) => (current === progress ? { ...current, phase: 'idle' } : current));
    }, 350);
    return () => clearTimeout(timer);
  }, [progress]);

  return (
    <ProgressContext.Provider value={start}>
      {progress.phase !== 'idle' && (
        <div
          className={styles.bar}
          data-route-progress={progress.phase === 'complete' ? 'complete' : 'loading'}
          role="progressbar"
          aria-label="Memuat halaman"
          aria-hidden={progress.phase === 'complete' || undefined}
          onTransitionEnd={(event) => {
            if (event.target === event.currentTarget && event.propertyName === 'opacity') {
              setProgress((current) =>
                current === progress && current.phase === 'complete'
                  ? { ...current, phase: 'idle' }
                  : current,
              );
            }
          }}
        />
      )}
      {children}
    </ProgressContext.Provider>
  );
}
