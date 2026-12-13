'use client';
// Mobile/touch viewer (docs/DRAWING-RUST-TILE-VIEWER-PRD.md §7.3): continuous scroll of lightweight
// WebP previews, with sharp 512 px tiles from the drawings-renderer sidecar laid over the visible area
// once the user zooms. Only a few bitmaps live at once, so large CAD sheets do not exhaust phone memory.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@plant/ui';
import { PdfToolbar, useViewerFullscreen } from './pdf-toolbar';
import { StampOverlay } from './stamp-overlay';
import type { PdfViewerProps } from './pdf-viewer-core';
import {
  computePinchScrollAnchor,
  rotatedPageSize,
  selectTileLevel,
  visibleTileRange,
  type RotationDeg,
  type TilePagesPayload,
  type VisibleTile,
} from './tile-viewer-math';

export type PdfTileViewerProps = Omit<PdfViewerProps, 'tileBaseUrl'> & {
  /** `/drawings/api/revisions/:id`; pages, previews and tiles live below it. */
  tileBaseUrl: string;
  /** Called when the renderer is unavailable (503/502/504/422 or network): the parent shows PDF.js. */
  onFallback: () => void;
};

const MIN_SCALE = 1,
  MAX_SCALE = 6,
  DOUBLE_TAP_SCALE = 2.75,
  ZOOM_STEPS = [1, 1.5, 2, 2.75, 4, 6],
  /** A second tap within this window is a double-tap; a lone tap is only known once it passes. */
  DOUBLE_TAP_MS = 320,
  PAD = 8,
  GAP = 8,
  TILE_DEBOUNCE_MS = 80,
  /** Pages on each side of the current one that keep their preview mounted. */
  KEEP_NEIGHBOURS = 2;
const FALLBACK_STATUSES = [422, 502, 503, 504];

/** The renderer answers 503 at once when its 32-job queue is full; reload a few times with jitter. */
function retryImage(img: HTMLImageElement, giveUp?: () => void) {
  const attempt = Number(img.dataset.retry ?? 0);
  if (attempt >= 3) return giveUp?.();
  img.dataset.retry = String(attempt + 1);
  const src = img.getAttribute('src');
  setTimeout(
    () => img.isConnected && src && img.setAttribute('src', src),
    300 * 2 ** attempt + Math.random() * 300,
  );
}
type Failure = { title: string; detail: string };
const failures: Record<number, Failure> = {
  401: { title: 'Sesi berakhir', detail: 'Masuk kembali untuk membuka file ini.' },
  403: { title: 'Akses ditolak', detail: 'Anda tidak mempunyai izin membuka file ini.' },
  404: { title: 'File tidak ditemukan', detail: 'File sudah tidak tersedia atau tautan salah.' },
};
const genericFailure: Failure = {
  title: 'PDF belum dapat dibuka',
  detail: 'Periksa koneksi lalu coba lagi.',
};
const clampScale = (value: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));
type Anchor = Parameters<typeof computePinchScrollAnchor>[0];

export default function PdfTileViewer({
  url,
  title,
  watermark,
  downloadUrl,
  printUrl,
  height,
  stampOverlay,
  hideFullscreen = false,
  centerCanvas = false,
  tileBaseUrl,
  onFallback,
}: PdfTileViewerProps) {
  const frame = useRef<HTMLDivElement>(null),
    scroller = useRef<HTMLDivElement>(null),
    stack = useRef<HTMLDivElement>(null),
    /** Lone tap on the sheet (after the double-tap window): toggles the floating bar in fullscreen. */
    onSingleTap = useRef(() => {});
  const [meta, setMeta] = useState<TilePagesPayload | null>(null),
    [failure, setFailure] = useState<Failure | null>(null),
    [attempt, setAttempt] = useState(0),
    [baseWidth, setBaseWidth] = useState(0),
    [viewportHeight, setViewportHeight] = useState(0),
    [scale, setScale] = useState(1),
    [rotation, setRotation] = useState<RotationDeg>(0),
    [page, setPage] = useState(1),
    [near, setNear] = useState<ReadonlySet<number>>(new Set()),
    [tiles, setTiles] = useState<ReadonlyMap<number, { z: number; tiles: VisibleTile[] }>>(new Map());
  const [stampPage, setStampPage] = useState<HTMLDivElement | null>(null);
  const fallback = useRef(onFallback);
  fallback.current = onFallback;
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  // Scroll target applied after the next layout: a zoom anchor or the page to keep after rotating.
  const pendingAnchor = useRef<Anchor | null>(null),
    pendingPage = useRef<number | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setMeta(null);
    setFailure(null);
    setPage(1);
    scroller.current?.scrollTo(0, 0);
    (async () => {
      const response = await fetch(`${tileBaseUrl}/pages`, {
        signal: controller.signal,
        credentials: 'same-origin',
      });
      if (FALLBACK_STATUSES.includes(response.status)) return fallback.current();
      if (!response.ok) return setFailure(failures[response.status] ?? genericFailure);
      const body = (await response.json()) as TilePagesPayload;
      if (!body.pages?.length) return fallback.current();
      setMeta(body);
    })().catch(() => {
      // Network error or a sidecar outage mid-response: PDF.js still works without the renderer.
      if (!controller.signal.aborted) fallback.current();
    });
    return () => controller.abort();
  }, [tileBaseUrl, attempt]);

  // Fit-width base: the scroll box minus padding. Zoom multiplies it.
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      const width = element.clientWidth - 2 * PAD;
      setViewportHeight(element.clientHeight);
      if (width > 0) setBaseWidth((previous) => (Math.abs(previous - width) < 1 ? previous : width));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const layout = useMemo(() => {
    if (!meta || baseWidth <= 0) return null;
    const width = baseWidth * scale;
    let top = PAD;
    const boxes = meta.pages.map((p) => {
      const size = rotatedPageSize(p.widthPt, p.heightPt, rotation);
      const box = { top, width, height: (width * size.height) / size.width };
      top += box.height + GAP;
      return box;
    });
    const contentHeight = top - GAP + PAD;
    const extraTop =
      centerCanvas && viewportHeight > contentHeight
        ? Math.max(0, Math.floor((viewportHeight - contentHeight - 72) / 2))
        : 0;
    if (extraTop > 0) {
      for (const box of boxes) box.top += extraTop;
    }
    return {
      boxes,
      width: width + 2 * PAD,
      height: Math.max(contentHeight + extraTop, centerCanvas ? viewportHeight : contentHeight),
    };
  }, [meta, baseWidth, scale, rotation, centerCanvas, viewportHeight]);

  const updateTiles = useCallback(() => {
    const element = scroller.current;
    if (!element || !layout || !meta) return;
    const dpr = window.devicePixelRatio || 1,
      next = new Map<number, { z: number; tiles: VisibleTile[] }>();
    layout.boxes.forEach((box, index) => {
      const visible =
        box.top < element.scrollTop + element.clientHeight && box.top + box.height > element.scrollTop;
      if (!visible) return;
      const level = selectTileLevel(meta.pages[index], box.width, dpr, rotation);
      if (!level) return;
      const list = visibleTileRange({
        level,
        rotation,
        scrollLeft: element.scrollLeft,
        scrollTop: element.scrollTop,
        viewportWidth: element.clientWidth,
        viewportHeight: element.clientHeight,
        pageLeft: PAD,
        pageTop: box.top,
        pageWidth: box.width,
        pageHeight: box.height,
      });
      if (list.length) next.set(index, { z: level.z, tiles: list });
    });
    setTiles(next);
  }, [layout, meta, rotation]);

  const tileTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleTiles = useCallback(() => {
    if (tileTimer.current) clearTimeout(tileTimer.current);
    tileTimer.current = setTimeout(updateTiles, TILE_DEBOUNCE_MS);
  }, [updateTiles]);
  useEffect(() => () => void (tileTimer.current && clearTimeout(tileTimer.current)), []);

  // After a zoom or rotation the layout changes size: restore the anchor before the browser paints.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || !layout) return;
    if (pendingAnchor.current) {
      const next = computePinchScrollAnchor(pendingAnchor.current);
      pendingAnchor.current = null;
      element.scrollLeft = next.scrollLeft;
      element.scrollTop = next.scrollTop;
    } else if (pendingPage.current) {
      element.scrollTop = layout.boxes[pendingPage.current - 1].top - PAD;
      pendingPage.current = null;
    }
    if (stack.current) stack.current.style.transform = '';
    scheduleTiles();
  }, [layout, scheduleTiles]);

  const frameRequest = useRef(0);
  const onScroll = () => {
    scheduleTiles();
    cancelAnimationFrame(frameRequest.current);
    frameRequest.current = requestAnimationFrame(() => {
      const element = scroller.current;
      if (!element || !layout) return;
      // The page at the top is also the destination used by goTo and rotation.
      // Allow for fractional layout positions rounded by scrollTop.
      const leadingEdge = element.scrollTop + PAD + 1;
      const next = layout.boxes.findIndex((box) => box.top > leadingEdge);
      const current = next === -1 ? layout.boxes.length : Math.max(1, next);
      setPage((previous) => (previous === current ? previous : current));
    });
  };

  // Previews mount near the viewport (600 px margin) or next to the current page, and unmount otherwise.
  const hasLayout = !!layout;
  useEffect(() => {
    const root = scroller.current,
      container = stack.current;
    if (!root || !container || !hasLayout) return;
    const observer = new IntersectionObserver(
      (entries) =>
        setNear((previous) => {
          const next = new Set(previous);
          for (const entry of entries) {
            const index = Number((entry.target as HTMLElement).dataset.index);
            if (entry.isIntersecting) next.add(index);
            else next.delete(index);
          }
          return next;
        }),
      { root, rootMargin: '600px 0px' },
    );
    for (const element of container.querySelectorAll('.tile-page')) observer.observe(element);
    return () => observer.disconnect();
  }, [hasLayout, meta]);

  const zoomTo = useCallback((target: number, focalX: number, focalY: number) => {
    const element = scroller.current;
    const next = clampScale(target);
    if (!element || Math.abs(next - scaleRef.current) < 0.001) {
      if (stack.current) stack.current.style.transform = '';
      return;
    }
    const rect = element.getBoundingClientRect();
    pendingAnchor.current = {
      oldScale: scaleRef.current,
      newScale: next,
      scrollLeft: element.scrollLeft,
      scrollTop: element.scrollTop,
      focalX,
      focalY,
      stageLeft: rect.left,
      stageTop: rect.top,
    };
    setScale(next);
  }, []);
  const stepZoom = useCallback(
    (direction: -1 | 1) => {
      const element = scroller.current;
      if (!element) return;
      const rect = element.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const cur = scaleRef.current;
      const next =
        direction > 0
          ? (ZOOM_STEPS.find((s) => s > cur + 0.05) ?? MAX_SCALE)
          : ([...ZOOM_STEPS].reverse().find((s) => s < cur - 0.05) ?? MIN_SCALE);
      zoomTo(next, cx, cy);
    },
    [zoomTo],
  );
  const resetZoom = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    zoomTo(1, rect.left + rect.width / 2, rect.top + rect.height / 2);
  }, [zoomTo]);

  // One-finger pan and fling stay native (touch-action: pan-x pan-y); two-finger pinch and double-tap
  // zoom are handled here. touchmove is non-passive only while two fingers are down.
  useEffect(() => {
    const element = scroller.current;
    if (!element || !hasLayout) return;
    let pinch: { distance: number; scale: number; focalX: number; focalY: number } | null = null,
      live = 1,
      press: { x: number; y: number } | null = null,
      lastTap: { time: number; x: number; y: number } | null = null,
      singleTap = 0;
    const distance = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const move = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2 || !stack.current) return;
      e.preventDefault();
      live = clampScale((pinch.scale * distance(e.touches)) / pinch.distance) / pinch.scale;
      stack.current.style.transform = `scale(${live})`;
    };
    const start = (e: TouchEvent) => {
      // Any new touch inside the window means this was not a lone tap (double-tap, pan or pinch).
      clearTimeout(singleTap);
      if ((e.target as Element | null)?.closest('.stamp-overlay-box[data-editable]')) {
        press = lastTap = null;
        return;
      }
      if (e.touches.length === 1) press = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      if (e.touches.length !== 2 || !stack.current) return;
      press = lastTap = null;
      const rect = element.getBoundingClientRect(),
        focalX = (e.touches[0].clientX + e.touches[1].clientX) / 2,
        focalY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      pinch = { distance: Math.max(1, distance(e.touches)), scale: scaleRef.current, focalX, focalY };
      live = 1;
      stack.current.style.transformOrigin = `${element.scrollLeft + focalX - rect.left}px ${
        element.scrollTop + focalY - rect.top
      }px`;
      element.addEventListener('touchmove', move, { passive: false });
    };
    const end = (e: TouchEvent) => {
      if (pinch) {
        if (e.touches.length >= 2) return;
        element.removeEventListener('touchmove', move);
        const done = pinch;
        pinch = null;
        zoomTo(done.scale * live, done.focalX, done.focalY);
        return;
      }
      if (e.touches.length || e.changedTouches.length !== 1 || !press) return;
      const touch = e.changedTouches[0],
        now = performance.now();
      const isTap = Math.hypot(touch.clientX - press.x, touch.clientY - press.y) < 10;
      press = null;
      if (!isTap) return void (lastTap = null);
      if (
        lastTap &&
        now - lastTap.time < DOUBLE_TAP_MS &&
        Math.hypot(touch.clientX - lastTap.x, touch.clientY - lastTap.y) < 30
      ) {
        lastTap = null;
        e.preventDefault();
        zoomTo(
          scaleRef.current > MIN_SCALE + 0.01 ? MIN_SCALE : DOUBLE_TAP_SCALE,
          touch.clientX,
          touch.clientY,
        );
      } else {
        lastTap = { time: now, x: touch.clientX, y: touch.clientY };
        singleTap = window.setTimeout(() => onSingleTap.current(), DOUBLE_TAP_MS);
      }
    };
    element.addEventListener('touchstart', start, { passive: true });
    element.addEventListener('touchend', end, { passive: false });
    element.addEventListener('touchcancel', end, { passive: false });
    return () => {
      element.removeEventListener('touchstart', start);
      element.removeEventListener('touchend', end);
      element.removeEventListener('touchcancel', end);
      element.removeEventListener('touchmove', move);
      clearTimeout(singleTap);
    };
  }, [hasLayout, zoomTo]);

  const pages = meta?.pageCount ?? 0;
  const goTo = (value: number) => {
    const element = scroller.current;
    if (!element || !layout || !pages) return;
    const target = Math.min(pages, Math.max(1, Math.round(value)));
    element.scrollTop = layout.boxes[target - 1].top - PAD;
    setPage(target);
  };
  const rotate = () => {
    pendingPage.current = page;
    setRotation((r) => ((r + 90) % 360) as RotationDeg);
  };
  const { fullscreen, pseudoFullscreen, toggleFullscreen } = useViewerFullscreen(frame, () => {
    const p = meta?.pages[page - 1];
    if (!p) return false;
    const size = rotatedPageSize(p.widthPt, p.heightPt, rotation);
    return size.width > size.height;
  });
  // Fullscreen phones: the bar floats over the sheet and a lone tap hides or shows it, as in Photos.
  const [chromeHidden, setChromeHidden] = useState(false);
  useEffect(() => setChromeHidden(false), [fullscreen]);
  onSingleTap.current = () => fullscreen && setChromeHidden((hidden) => !hidden);

  // The last landscape sheet can be shorter than the viewport. Give it enough
  // space to reach the same top anchor as every other page during a jump.
  const documentHeight =
    layout && Math.max(layout.height, pages > 1 ? layout.boxes[pages - 1].top - PAD + viewportHeight : 0);
  const ready = !!layout;
  return (
    <div
      ref={frame}
      data-viewer-mode="tile"
      className={`pdf-frame${fullscreen ? ' is-fullscreen' : ''}${pseudoFullscreen ? ' is-pseudo-fullscreen' : ''}`}
      data-chrome={fullscreen && chromeHidden ? 'hidden' : undefined}
      style={height ? ({ '--pdf-height': height } as React.CSSProperties) : undefined}
      // Keyboard focus reaching a hidden bar brings it back.
      onFocus={(e) => {
        if ((e.target as Element).closest('.pdf-toolbar')) setChromeHidden(false);
      }}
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
          <div className="tile-zoom-group" role="group" aria-label="Kontrol zoom">
            <button
              type="button"
              className="icon-button"
              aria-label="Perkecil tampilan"
              title="Perkecil"
              disabled={!ready || scale <= MIN_SCALE + 0.01}
              onClick={() => stepZoom(-1)}
            >
              <Icon name="minus" />
            </button>
            <button
              type="button"
              className="tile-zoom-readout"
              aria-label={`Zoom ${Math.round(scale * 100)} persen, ketuk untuk reset ke 100 persen`}
              title="Reset ke 100%"
              disabled={!ready || scale <= MIN_SCALE + 0.01}
              onClick={resetZoom}
            >
              {Math.round(scale * 100)}%
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="Perbesar tampilan"
              title="Perbesar"
              disabled={!ready || scale >= MAX_SCALE - 0.01}
              onClick={() => stepZoom(1)}
            >
              <Icon name="plus" />
            </button>
          </div>
        }
      />
      {stampOverlay && (
        <StampOverlay
          key={stampOverlay.target}
          config={stampOverlay}
          page={stampPage}
          pageSize={meta?.pages[0]}
          rotation={rotation}
          onReveal={() => goTo(1)}
        />
      )}
      <div className="pdf-stage">
        <div
          ref={scroller}
          className="tile-stage-scroll"
          role="region"
          tabIndex={0}
          aria-label={`Dokumen ${title}`}
          onScroll={onScroll}
        >
          {layout && meta && (
            <div
              ref={stack}
              className="tile-stack"
              style={{ width: layout.width, height: documentHeight ?? undefined }}
            >
              {layout.boxes.map((box, index) => {
                const info = meta.pages[index],
                  quarter = rotation === 90 || rotation === 270,
                  innerWidth = quarter ? box.height : box.width,
                  innerHeight = quarter ? box.width : box.height,
                  mounted = near.has(index) || Math.abs(index - (page - 1)) <= KEEP_NEIGHBOURS,
                  overlay = mounted ? tiles.get(index) : undefined;
                return (
                  <div
                    key={info.page}
                    data-index={index}
                    data-page={info.page}
                    ref={index === 0 && stampOverlay ? setStampPage : undefined}
                    className="tile-page"
                    style={{ top: box.top, left: PAD, width: box.width, height: box.height }}
                  >
                    <div
                      className="tile-page-inner"
                      style={{
                        width: innerWidth,
                        height: innerHeight,
                        left: (box.width - innerWidth) / 2,
                        top: (box.height - innerHeight) / 2,
                        transform: rotation ? `rotate(${rotation}deg)` : undefined,
                      }}
                    >
                      {mounted && (
                        <img
                          className="tile-preview"
                          src={`${tileBaseUrl}/pages/${info.page}/preview?v=${meta.sha256.slice(0, 16)}`}
                          alt=""
                          width={Math.max(1, Math.round(innerWidth))}
                          height={Math.max(1, Math.round(innerHeight))}
                          decoding="async"
                          draggable={false}
                          // A preview that still cannot load (renderer down, session ended) hands over to PDF.js.
                          onError={(e) => retryImage(e.currentTarget, () => fallback.current())}
                        />
                      )}
                      {overlay?.tiles.map((t) => (
                        <img
                          key={t.key}
                          className="tile-cell"
                          src={`${tileBaseUrl}/pages/${info.page}/tile?z=${overlay.z}&x=${t.x}&y=${t.y}&v=${meta.sha256.slice(0, 16)}`}
                          alt=""
                          width={256}
                          height={256}
                          decoding="async"
                          draggable={false}
                          onError={(e) => retryImage(e.currentTarget)}
                          style={{
                            left: `${t.leftPct}%`,
                            top: `${t.topPct}%`,
                            width: `${t.widthPct}%`,
                            height: `${t.heightPct}%`,
                          }}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        {watermark && ready && (
          <div className="pdf-watermark" aria-hidden="true">
            <span>{watermark}</span>
          </div>
        )}
        {!meta && !failure && (
          <div className="pdf-state" role="status" aria-live="polite">
            <span className="skeleton pdf-skeleton" />
            <p className="muted">Memuat PDF…</p>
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
