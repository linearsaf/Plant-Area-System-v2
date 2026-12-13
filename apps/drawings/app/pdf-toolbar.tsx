'use client';
// Toolbar and fullscreen behaviour shared by the PDF.js viewer and the mobile tile viewer.
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Icon } from '@plant/ui';

export type PdfToolbarProps = {
  title: string;
  ready: boolean;
  page: number;
  pages: number;
  onGoTo: (page: number) => void;
  onRotate: () => void;
  /** Same-origin file URL; "Buka di tab baru" stays in the main row on every width. */
  url: string | null;
  downloadUrl?: string;
  printUrl?: string;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  /** Sembunyikan tombol layar penuh saat viewer sudah tertanam dalam modal layar penuh. */
  hideFullscreen?: boolean;
  /** PDF.js-only controls around Rotate (zoom before it, pan mode after it). */
  zoomControls?: ReactNode;
  panControl?: ReactNode;
};

/** How long the floating bar waits without pointer, wheel or key activity before it fades out. */
const TOOLBAR_IDLE_MS = 2500;

export function PdfToolbar({
  title,
  ready,
  page,
  pages,
  onGoTo,
  onRotate,
  url,
  downloadUrl,
  printUrl,
  fullscreen,
  onToggleFullscreen,
  hideFullscreen = false,
  zoomControls,
  panControl,
}: PdfToolbarProps) {
  const [pageInput, setPageInput] = useState(String(page));
  useEffect(() => setPageInput(String(page)), [page]);
  const bar = useRef<HTMLDivElement>(null);
  // Marks the frame idle after a quiet spell; CSS fades the bar only where it floats over a mouse
  // viewer. Any activity in the frame brings it back at once; it never hides while hovered or holding keyboard focus (a clicked button keeps plain focus).
  useEffect(() => {
    const toolbar = bar.current,
      frame = toolbar?.closest<HTMLElement>('.pdf-frame');
    if (!toolbar || !frame || !ready) return;
    let timer = 0;
    const hide = () => {
      if (!toolbar.matches(':hover') && !toolbar.querySelector(':focus-visible'))
        frame.dataset.toolbarIdle = '';
    };
    const wake = () => {
      delete frame.dataset.toolbarIdle;
      clearTimeout(timer);
      timer = window.setTimeout(hide, TOOLBAR_IDLE_MS);
    };
    const events = [
      'pointermove',
      'pointerdown',
      'pointerleave',
      'wheel',
      'keydown',
      'focusin',
      'focusout',
    ] as const;
    for (const e of events) frame.addEventListener(e, wake, { passive: true });
    wake();
    return () => {
      for (const e of events) frame.removeEventListener(e, wake);
      clearTimeout(timer);
      delete frame.dataset.toolbarIdle;
    };
  }, [ready]);
  return (
    <div ref={bar} className="pdf-toolbar" role="toolbar" aria-label={`Kontrol viewer ${title}`}>
      {pages > 1 && (
        <div className="pdf-toolbar-group pdf-nav">
          <button
            type="button"
            className="icon-button"
            aria-label="Halaman sebelumnya"
            title="Halaman sebelumnya (PageUp)"
            disabled={!ready || page <= 1}
            onClick={() => onGoTo(page - 1)}
          >
            <Icon name="chevron" style={{ transform: 'rotate(-90deg)' }} />
          </button>
          <label className="pdf-page">
            <span className="sr-only">Nomor halaman</span>
            <input
              inputMode="numeric"
              aria-label="Nomor halaman"
              value={pageInput}
              disabled={!ready}
              onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ''))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  onGoTo(Number(pageInput) || page);
                }
              }}
              onBlur={() => setPageInput(String(page))}
            />
            <span aria-live="polite">/ {pages || '–'}</span>
          </label>
          <button
            type="button"
            className="icon-button"
            aria-label="Halaman berikutnya"
            title="Halaman berikutnya (PageDown)"
            disabled={!ready || page >= pages}
            onClick={() => onGoTo(page + 1)}
          >
            <Icon name="chevron" style={{ transform: 'rotate(90deg)' }} />
          </button>
        </div>
      )}
      <div className="pdf-toolbar-group pdf-tools">
        {zoomControls}
        <button
          type="button"
          className="icon-button"
          aria-label="Putar 90 derajat"
          title="Putar 90 derajat"
          disabled={!ready}
          onClick={onRotate}
        >
          <Icon name="rotate" />
        </button>
        {panControl}
      </div>
      <div className="pdf-toolbar-group pdf-actions">
        {downloadUrl && (
          <a className="icon-button" href={downloadUrl} aria-label="Unduh PDF" title="Unduh PDF">
            <Icon name="download" />
          </a>
        )}
        {printUrl && (
          <a
            className="icon-button pdf-print"
            href={printUrl}
            target="_blank"
            rel="noopener"
            aria-label="Cetak PDF"
            title="Cetak PDF"
          >
            <Icon name="print" />
          </a>
        )}
        {url && (
          <a
            className="icon-button"
            href={url}
            target="_blank"
            rel="noopener"
            aria-label="Buka di tab baru"
            title="Buka di tab baru"
          >
            <Icon name="external" />
          </a>
        )}
        {!hideFullscreen && (
          <button
            type="button"
            className="icon-button"
            aria-label={fullscreen ? 'Keluar layar penuh' : 'Layar penuh'}
            title={fullscreen ? 'Keluar layar penuh' : 'Layar penuh'}
            onClick={onToggleFullscreen}
          >
            <Icon name={fullscreen ? 'shrink' : 'expand'} />
          </button>
        )}
      </div>
    </div>
  );
}

// Not in lib.dom yet; Chromium on Android supports it while an element is fullscreen.
type LockableOrientation = ScreenOrientation & { lock?: (orientation: 'landscape') => Promise<void> };
const orientation = () =>
  typeof screen === 'undefined' ? undefined : (screen.orientation as LockableOrientation | undefined);

/**
 * Element fullscreen with a landscape lock for wide sheets on touch phones; iPhone Safari, which
 * cannot fullscreen an element, gets a frame that covers the viewport instead.
 */
export function useViewerFullscreen(frame: RefObject<HTMLElement | null>, isLandscape: () => boolean) {
  const [nativeFullscreen, setNativeFullscreen] = useState(false),
    [pseudoFullscreen, setPseudoFullscreen] = useState(false);
  const toggle = async () => {
    if (pseudoFullscreen) return setPseudoFullscreen(false);
    try {
      if (document.fullscreenElement) return await document.exitFullscreen();
      if (document.fullscreenEnabled && frame.current?.requestFullscreen) {
        await frame.current.requestFullscreen({ navigationUI: 'hide' });
        // Drawings are mostly landscape sheets: on a phone, fullscreen turns the screen sideways.
        if (isLandscape() && matchMedia('(pointer: coarse)').matches)
          try {
            await orientation()?.lock?.('landscape');
          } catch {}
        return;
      }
    } catch {}
    setPseudoFullscreen(true);
  };
  useEffect(() => {
    const update = () => {
      const active = document.fullscreenElement === frame.current;
      setNativeFullscreen(active);
      if (!active)
        try {
          orientation()?.unlock();
        } catch {}
    };
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, [frame]);
  useEffect(() => {
    if (!pseudoFullscreen) return;
    const root = document.documentElement,
      previous = root.style.overflow;
    root.style.overflow = 'hidden';
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPseudoFullscreen(false);
    };
    document.addEventListener('keydown', escape);
    return () => {
      root.style.overflow = previous;
      document.removeEventListener('keydown', escape);
    };
  }, [pseudoFullscreen]);
  return {
    fullscreen: nativeFullscreen || pseudoFullscreen,
    pseudoFullscreen,
    toggleFullscreen: () => void toggle(),
  };
}
