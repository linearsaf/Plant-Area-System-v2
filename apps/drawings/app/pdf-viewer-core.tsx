'use client';
// PDF viewer in-page (PRD §7, K11) dari komponen resmi pdfjs-dist/web/pdf_viewer
// (PDFViewer, EventBus, PDFLinkService), mengikuti contoh simpleviewer.
import 'pdfjs-dist/web/pdf_viewer.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '@plant/ui';
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist';
import type { EventBus, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs';
import { detectPdfViewerProfile, shouldPruneCachedPage } from './pdf-viewer-profile';
import { StampOverlay, type StampOverlayConfig } from './stamp-overlay';
import { PdfToolbar, useViewerFullscreen } from './pdf-toolbar';

export type PdfViewerProps = {
  /** Endpoint file same-origin yang mendukung Range. */
  url: string | null;
  title: string;
  /** Teks watermark overlay CSS (revisi belum final, Obsolete, Cancelled). File tidak diubah. */
  watermark?: string;
  /** Tombol download/print hanya tampil bila URL diberikan (sesuai izin). */
  downloadUrl?: string;
  printUrl?: string;
  /** Tinggi area viewer; bawaan mengikuti viewport. */
  height?: string;
  stampOverlay?: StampOverlayConfig;
  /** Sembunyikan tombol layar penuh internal bila viewer sudah berada dalam modal layar penuh. */
  hideFullscreen?: boolean;
  /** Tengahkan lembar gambar secara vertikal ketika tinggi dokumen lebih pendek dari kanvas. */
  centerCanvas?: boolean;
};

const MIN_SCALE = 0.1,
  MAX_SCALE = 8;
const ASSETS = '/drawings/pdfjs/';
const presets = [
  { value: 'auto', label: 'Auto' },
  { value: 'page-width', label: 'Width' },
  { value: 'page-fit', label: 'Page' },
  { value: '1', label: '100%' },
];
type Failure = { title: string; detail: string };
type CachedPageView = {
  id: number;
  div: HTMLElement;
  renderingState: number;
  detailView?: { renderingState: number } | null;
  destroy: () => void;
  pdfPage?: { cleanup: () => boolean } | null;
};
function describe(error: unknown): Failure {
  const name = (error as { name?: string })?.name;
  const status = (error as { status?: number })?.status;
  const message = (error as { message?: string })?.message ?? (typeof error === 'string' ? error : '');
  if (status === 403)
    return { title: 'Akses ditolak', detail: 'Anda tidak mempunyai izin membuka file ini.' };
  if (status === 404)
    return { title: 'File tidak ditemukan', detail: 'File sudah tidak tersedia atau tautan salah.' };
  if (status === 413) return { title: 'File terlalu besar', detail: 'Ukuran file melampaui batas.' };
  if (status === 503 || status === 502 || status === 504)
    return { title: 'Penyimpanan tidak tersedia', detail: 'Layanan file sementara tidak dapat dihubungi.' };
  if (name === 'PasswordException')
    return { title: 'PDF berpassword', detail: 'PDF terenkripsi tidak dapat ditampilkan.' };
  if (name === 'InvalidPDFException')
    return { title: 'PDF rusak', detail: 'File tidak dapat dibaca sebagai PDF.' };
  if (/out of memory|memory|allocation|oom/i.test(message))
    return {
      title: 'Memori perangkat tidak cukup',
      detail: 'PDF beresolusi besar melampaui batas memori browser. Coba buka di tab baru atau unduh file.',
    };
  return { title: 'PDF belum dapat dibuka', detail: 'Periksa koneksi lalu coba lagi.' };
}
const clampScale = (value: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));

export default function PdfViewerCore({
  url,
  title,
  watermark,
  downloadUrl,
  printUrl,
  height,
  stampOverlay,
  hideFullscreen = false,
}: PdfViewerProps) {
  const frame = useRef<HTMLDivElement>(null),
    container = useRef<HTMLDivElement>(null),
    viewerElement = useRef<HTMLDivElement>(null);
  const viewer = useRef<PDFViewer | null>(null),
    eventBus = useRef<EventBus | null>(null);
  const [attempt, setAttempt] = useState(0),
    [progress, setProgress] = useState<number | null>(0),
    [failure, setFailure] = useState<Failure | null>(null),
    [ready, setReady] = useState(false),
    [page, setPage] = useState(1),
    [pages, setPages] = useState(0),
    [scale, setScale] = useState(1),
    [preset, setPreset] = useState('auto'),
    [panning, setPanning] = useState(true),
    [stampPage, setStampPage] = useState<HTMLElement | null>(null),
    [stampPageSize, setStampPageSize] = useState<{ widthPt: number; heightPt: number } | null>(null),
    [rotation, setRotation] = useState(0);
  const { fullscreen, pseudoFullscreen, toggleFullscreen } = useViewerFullscreen(frame, () => {
    const viewport = viewer.current?.getPageView(page - 1)?.viewport;
    return !!viewport && viewport.width > viewport.height;
  });

  useEffect(() => {
    if (!url) return;
    let cancelled = false,
      task: PDFDocumentLoadingTask | null = null,
      doc: PDFDocumentProxy | null = null,
      idleTimer: ReturnType<typeof setTimeout> | null = null,
      isReady = false,
      lastProgress = -1;
    const abortController = new AbortController();
    const clearIdleTimer = () => {
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
    };
    setFailure(null);
    setStampPage(null);
    setStampPageSize(null);
    setRotation(0);
    setReady(false);
    setProgress(0);
    (async () => {
      const profile = detectPdfViewerProfile();
      const lib = await import('pdfjs-dist');
      // pdf_viewer.mjs reads the core library from globalThis.pdfjsLib.
      (globalThis as unknown as { pdfjsLib: typeof lib }).pdfjsLib = lib;
      const components = await import('pdfjs-dist/web/pdf_viewer.mjs');
      if (cancelled || !container.current || !viewerElement.current) return;
      lib.GlobalWorkerOptions.workerSrc = new URL(
        'pdfjs-dist/build/pdf.worker.min.mjs',
        import.meta.url,
      ).toString();
      const bus = new components.EventBus();
      const links = new components.PDFLinkService({ eventBus: bus });
      const { RenderingStates } = components;
      const viewerOptions: ConstructorParameters<typeof components.PDFViewer>[0] & {
        abortSignal?: AbortSignal;
      } = {
        container: container.current,
        viewer: viewerElement.current,
        eventBus: bus,
        linkService: links,
        // Tanpa border 9px dan padding scrollbar 40px bawaan, "Width" memakai lebar penuh viewer.
        removePageBorders: true,
        enableDetailCanvas: true,
        maxCanvasPixels: profile.maxCanvasPixels,
        maxCanvasDim: profile.maxCanvasDim,
        capCanvasAreaFactor: profile.capCanvasAreaFactor,
        minDurationToUpdateCanvas: profile.minDurationToUpdateCanvas,
        annotationEditorMode: lib.AnnotationEditorType.DISABLE,
        enableAutoLinking: false,
        supportsPinchToZoom: true,
        abortSignal: abortController.signal,
      };
      const instance = new components.PDFViewer(viewerOptions);
      links.setViewer(instance);
      viewer.current = instance;
      eventBus.current = bus;

      const hasActiveRender = (inst: PDFViewer) => {
        for (let i = 0; i < inst.pagesCount; i++) {
          const pageView = inst.getPageView(i) as CachedPageView | undefined;
          if (!pageView) continue;
          if (
            pageView.renderingState === RenderingStates.RUNNING ||
            pageView.renderingState === RenderingStates.PAUSED ||
            pageView.detailView?.renderingState === RenderingStates.RUNNING ||
            pageView.detailView?.renderingState === RenderingStates.PAUSED
          ) {
            return true;
          }
        }
        return false;
      };

      const pruneCachedPages = (inst: PDFViewer) => {
        if (profile.maxCachedNeighbors === null || !container.current) return;
        const viewRect = container.current.getBoundingClientRect();
        if (viewRect.height <= 0) return;
        const current = inst.currentPageNumber || 1;
        for (const rawView of inst.getCachedPageViews()) {
          const pageView = rawView as CachedPageView;
          const isRendering =
            pageView.renderingState === RenderingStates.RUNNING ||
            pageView.renderingState === RenderingStates.PAUSED ||
            pageView.detailView?.renderingState === RenderingStates.RUNNING ||
            pageView.detailView?.renderingState === RenderingStates.PAUSED;
          const pageRect = pageView.div.getBoundingClientRect();
          if (
            shouldPruneCachedPage({
              pageNumber: pageView.id,
              currentPage: current,
              maxNeighbors: profile.maxCachedNeighbors,
              isRendering,
              pageRect: { top: pageRect.top, bottom: pageRect.bottom },
              viewRect: { top: viewRect.top, bottom: viewRect.bottom, height: viewRect.height },
            })
          ) {
            pageView.destroy();
          }
        }
      };

      const runIdleCleanup = () => {
        if (cancelled || !doc || hasActiveRender(instance)) return;
        instance.cleanup();
        // Keep loaded fonts while releasing decoded bitmaps, operator lists, and worker image cache.
        void doc.cleanup(true).catch(() => {});
      };

      const scheduleIdleCleanup = () => {
        clearIdleTimer();
        if (profile.idleCleanupMs === null) return;
        idleTimer = setTimeout(runIdleCleanup, profile.idleCleanupMs);
      };

      const renderingQueue = instance.renderingQueue as unknown as
        { onIdle: (() => void) | null } | undefined;
      if (renderingQueue) renderingQueue.onIdle = runIdleCleanup;

      bus.on('pagesinit', () => {
        isReady = true;
        instance.currentScaleValue = 'auto';
        setPages(instance.pagesCount);
        const firstPage = instance.getPageView(0);
        setStampPage(firstPage?.div ?? null);
        if (firstPage) {
          const { pageWidth, pageHeight } = firstPage.viewport.rawDims;
          const sideways = firstPage.viewport.rotation % 180 !== 0;
          setStampPageSize({
            widthPt: sideways ? pageHeight : pageWidth,
            heightPt: sideways ? pageWidth : pageHeight,
          });
        }
        setReady(true);
        setProgress(null);
      });
      bus.on('pagechanging', ({ pageNumber }: { pageNumber: number }) => {
        setPage(pageNumber);
      });
      bus.on('pagerender', () => {
        clearIdleTimer();
      });
      bus.on('scalechanging', ({ scale: value, presetValue }: { scale: number; presetValue?: string }) => {
        clearIdleTimer();
        setScale(value);
        setPreset(presetValue && presets.some((p) => p.value === presetValue) ? presetValue : '');
      });
      bus.on('updateviewarea', () => {
        pruneCachedPages(instance);
        scheduleIdleCleanup();
      });
      bus.on(
        'pagerendered',
        ({
          pageNumber,
          cssTransform,
          isDetailView,
          error,
        }: {
          pageNumber: number;
          cssTransform?: boolean;
          isDetailView?: boolean;
          error?: unknown;
        }) => {
          if (
            error &&
            (error as { name?: string })?.name !== 'RenderingCancelledException' &&
            !isDetailView &&
            pageNumber === instance.currentPageNumber
          ) {
            setFailure(describe(error));
          }
          pruneCachedPages(instance);
          if (!cssTransform) scheduleIdleCleanup();
        },
      );

      if (profile.isMobile) {
        document.addEventListener(
          'visibilitychange',
          () => {
            if (document.hidden) {
              clearIdleTimer();
              pruneCachedPages(instance);
              runIdleCleanup();
            }
          },
          { signal: abortController.signal },
        );
      }

      task = lib.getDocument({
        url,
        cMapUrl: ASSETS + 'cmaps/',
        cMapPacked: true,
        standardFontDataUrl: ASSETS + 'standard_fonts/',
        wasmUrl: ASSETS + 'wasm/',
        iccUrl: ASSETS + 'iccs/',
        enableXfa: false,
        withCredentials: true,
        canvasMaxAreaInBytes: profile.canvasMaxAreaInBytes,
        disableAutoFetch: profile.disableAutoFetch,
        enableHWA: false,
        ...(profile.useSystemFonts !== undefined ? { useSystemFonts: profile.useSystemFonts } : {}),
      });
      task.onProgress = ({ loaded, total }: { loaded: number; total: number }) => {
        if (cancelled || isReady || !total) return;
        const pct = Math.min(100, Math.round((loaded / total) * 100));
        if (pct !== lastProgress) {
          lastProgress = pct;
          setProgress(pct);
        }
      };
      doc = await task.promise;
      if (cancelled) return;
      instance.setDocument(doc);
      links.setDocument(doc, null);
    })().catch((error) => {
      if (!cancelled) {
        setFailure(describe(error));
        setProgress(null);
      }
    });
    return () => {
      cancelled = true;
      clearIdleTimer();
      abortController.abort();
      const inst = viewer.current;
      if (inst) {
        const queue = inst.renderingQueue as unknown as { onIdle: (() => void) | null } | undefined;
        if (queue) queue.onIdle = null;
        for (let i = 0; i < inst.pagesCount; i++) {
          (inst.getPageView(i) as CachedPageView | undefined)?.destroy?.();
        }
        inst.setDocument(null as unknown as PDFDocumentProxy);
        inst.cleanup();
        viewer.current = null;
      }
      eventBus.current = null;
      doc = null;
      // Destroying the loading task also destroys the document and its worker.
      void task?.destroy();
      if (viewerElement.current) {
        for (const canvas of viewerElement.current.querySelectorAll('canvas')) {
          canvas.width = 0;
          canvas.height = 0;
        }
        viewerElement.current.replaceChildren();
      }
    };
  }, [url, attempt]);

  const zoom = useCallback((steps: number, origin?: [number, number]) => {
    const instance = viewer.current;
    if (!instance) return;
    const target = clampScale(instance.currentScale * Math.pow(1.1, steps));
    if (target === instance.currentScale) return;
    instance.updateScale({ scaleFactor: target / instance.currentScale, origin });
  }, []);
  const setZoom = (value: string) => {
    const instance = viewer.current;
    if (!instance || !value) return;
    instance.currentScaleValue = value;
  };
  const goTo = (value: number) => {
    const instance = viewer.current;
    if (!instance || !pages) return;
    instance.currentPageNumber = Math.min(pages, Math.max(1, Math.round(value)));
  };
  const rotate = () => {
    if (!viewer.current) return;
    viewer.current.pagesRotation = (viewer.current.pagesRotation + 90) % 360;
    setRotation(viewer.current.pagesRotation);
  };
  // Keep preset zoom (auto / fit) correct when the container changes size (layout, rotation, fullscreen).
  const presetRef = useRef(preset);
  presetRef.current = preset;
  useEffect(() => {
    // Observe the fixed-size stage, not the scroll container: the container's content box shrinks when
    // its scrollbar appears, and refitting on that change toggles the scrollbar again in an endless loop.
    const element = container.current?.parentElement;
    if (!element || !ready) return;
    let frameId = 0,
      lastWidth = -1,
      lastHeight = -1;
    const observer = new ResizeObserver(([entry]) => {
      const w = Math.round(entry.contentRect.width);
      const h = Math.round(entry.contentRect.height);
      // A hidden viewer (phone "Info & Revisi" tab) has no box to fit; refit once it is shown again.
      if (!w || !h || (w === lastWidth && h === lastHeight)) return;
      lastWidth = w;
      lastHeight = h;
      cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(() => {
        const value = presetRef.current;
        if (viewer.current && value && value !== '1') viewer.current.currentScaleValue = value;
      });
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frameId);
    };
  }, [ready]);

  // Ctrl/Cmd + wheel (and trackpad pinch, reported as ctrl+wheel) zooms around the cursor.
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const wheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !viewer.current) return;
      e.preventDefault();
      const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      zoom(-delta / 100, [e.clientX, e.clientY]);
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [zoom, ready]);

  // Two-finger pinch on touch screens, centred between the fingers.
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    let start: { distance: number; scale: number } | null = null;
    const distance = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const touchstart = (e: TouchEvent) => {
      if (e.touches.length === 2 && viewer.current)
        start = { distance: distance(e.touches), scale: viewer.current.currentScale };
    };
    const touchmove = (e: TouchEvent) => {
      const instance = viewer.current;
      if (!start || start.distance < 1 || e.touches.length !== 2 || !instance) return;
      e.preventDefault();
      const target = clampScale(start.scale * (distance(e.touches) / start.distance));
      const origin: [number, number] = [
        (e.touches[0].clientX + e.touches[1].clientX) / 2,
        (e.touches[0].clientY + e.touches[1].clientY) / 2,
      ];
      instance.updateScale({ scaleFactor: target / instance.currentScale, origin, drawingDelay: 200 });
    };
    const touchend = () => (start = null);
    element.addEventListener('touchstart', touchstart, { passive: true });
    element.addEventListener('touchmove', touchmove, { passive: false });
    element.addEventListener('touchend', touchend);
    element.addEventListener('touchcancel', touchend);
    return () => {
      element.removeEventListener('touchstart', touchstart);
      element.removeEventListener('touchmove', touchmove);
      element.removeEventListener('touchend', touchend);
      element.removeEventListener('touchcancel', touchend);
    };
  }, [ready]);

  // Drag to pan in hand mode when the page overflows. Text selection uses the select mode.
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const pointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const element = container.current;
    if (!panning || !element || e.pointerType === 'touch' || e.button !== 0) return;
    if (element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight) return;
    drag.current = { x: e.clientX, y: e.clientY, left: element.scrollLeft, top: element.scrollTop };
    element.setPointerCapture(e.pointerId);
    // Toolbar mengambang meredup selama drag agar tepi bawah drawing tetap terlihat.
    frame.current?.classList.add('is-dragging');
  };
  const pointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const element = container.current;
    if (!drag.current || !element) return;
    element.scrollLeft = drag.current.left - (e.clientX - drag.current.x);
    element.scrollTop = drag.current.top - (e.clientY - drag.current.y);
  };
  const pointerUp = () => {
    drag.current = null;
    frame.current?.classList.remove('is-dragging');
  };

  // Keyboard shortcuts apply only while focus is inside the viewer; Ctrl/Cmd+K and +B stay with the shell.
  const keyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.closest('input, select, textarea')) return;
    if (e.altKey || ((e.ctrlKey || e.metaKey) && !['+', '=', '-', '0'].includes(e.key))) return;
    const handled = () => e.preventDefault();
    switch (e.key) {
      case '+':
      case '=':
        zoom(1);
        return handled();
      case '-':
        zoom(-1);
        return handled();
      case '0':
        setZoom('1');
        return handled();
      case 'PageDown':
        goTo(page + 1);
        return handled();
      case 'PageUp':
        goTo(page - 1);
        return handled();
      case 'Home':
        goTo(1);
        return handled();
      case 'End':
        goTo(pages);
        return handled();
    }
  };

  const percent = Math.round(scale * 100);
  return (
    <div
      ref={frame}
      className={`pdf-frame${fullscreen ? ' is-fullscreen' : ''}${pseudoFullscreen ? ' is-pseudo-fullscreen' : ''}`}
      style={height ? ({ '--pdf-height': height } as React.CSSProperties) : undefined}
      onKeyDown={keyDown}
    >
      <PdfToolbar
        title={title}
        ready={ready}
        page={page}
        pages={pages}
        onGoTo={goTo}
        onRotate={rotate}
        url={url}
        downloadUrl={downloadUrl}
        printUrl={printUrl}
        fullscreen={fullscreen}
        onToggleFullscreen={toggleFullscreen}
        hideFullscreen={hideFullscreen}
        zoomControls={
          <>
            <button
              type="button"
              className="icon-button pdf-pointer-only"
              aria-label="Perkecil"
              title="Perkecil (−)"
              disabled={!ready || scale <= MIN_SCALE}
              onClick={() => zoom(-1)}
            >
              <Icon name="minus" />
            </button>
            <select
              aria-label="Zoom"
              className="pdf-zoom pdf-pointer-only"
              value={preset}
              disabled={!ready}
              onChange={(e) => setZoom(e.target.value)}
            >
              {!preset && <option value="">{percent}%</option>}
              {presets.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="icon-button pdf-pointer-only"
              aria-label="Perbesar"
              title="Perbesar (+)"
              disabled={!ready || scale >= MAX_SCALE}
              onClick={() => zoom(1)}
            >
              <Icon name="plus" />
            </button>
          </>
        }
        panControl={
          <button
            type="button"
            className="icon-button pdf-pointer-only"
            aria-label="Mode geser"
            aria-pressed={panning}
            title="Geser halaman"
            disabled={!ready}
            onClick={() => setPanning((v) => !v)}
          >
            <Icon name="move" />
          </button>
        }
      />
      {stampOverlay && (
        <StampOverlay
          key={stampOverlay.target}
          config={stampOverlay}
          page={ready ? stampPage : null}
          pageSize={ready ? stampPageSize : null}
          rotation={rotation}
          onReveal={() => goTo(1)}
        />
      )}
      <div className="pdf-stage">
        <div
          ref={container}
          className={`pdf-container${panning ? ' is-panning' : ''}`}
          role="region"
          tabIndex={0}
          aria-label={`Dokumen ${title}`}
          onPointerDown={pointerDown}
          onPointerMove={pointerMove}
          onPointerUp={pointerUp}
          onPointerCancel={pointerUp}
        >
          <div ref={viewerElement} className="pdfViewer" />
        </div>
        {watermark && ready && (
          <div className="pdf-watermark" aria-hidden="true">
            <span>{watermark}</span>
          </div>
        )}
        {!url && (
          <div className="pdf-state">
            <strong>Belum ada file</strong>
            <p className="muted">Revisi ini belum mempunyai PDF.</p>
          </div>
        )}
        {url && !ready && !failure && (
          <div className="pdf-state" role="status" aria-live="polite">
            <span className="skeleton pdf-skeleton" />
            <p className="muted">Memuat PDF{progress ? ` ${progress}%` : '…'}</p>
            {!!progress && (
              <div
                className="progress-track"
                role="progressbar"
                aria-valuenow={progress}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <i style={{ transform: `scaleX(${progress / 100})` }} />
              </div>
            )}
          </div>
        )}
        {failure && (
          <div className="pdf-state" role="alert">
            <strong>{failure.title}</strong>
            <p className="muted">{failure.detail}</p>
            <div className="detail-actions">
              <button type="button" className="button secondary" onClick={() => setAttempt((v) => v + 1)}>
                Coba lagi
              </button>
              {url && (
                <a className="button secondary" href={url} target="_blank" rel="noopener">
                  Buka di tab baru
                </a>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
