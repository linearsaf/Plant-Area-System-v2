'use client';
// Continuous scroll of WebP previews and 512 px tiles. Only the viewport and nearby sheets are mounted.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@plant/ui';
import { PdfToolbar, useViewerFullscreen } from './pdf-toolbar';
import { detectPdfViewerProfile } from './pdf-viewer-profile';
import { StampOverlay } from './stamp-overlay';
import type { PdfViewerProps } from './pdf-viewer-core';
import {
  MAX_VIEWPORT_TILES,
  pageIndexAtOffset,
  rotatedPageSize,
  scrollForZoomAnchor,
  selectTileLevel,
  shouldUseTileViewer,
  tilePageWindow,
  visibleTileRange,
  type RotationDeg,
  type TilePagesPayload,
  type VisibleTile,
} from './tile-viewer-math';

export type PdfTileViewerProps = Omit<PdfViewerProps, 'tileBaseUrl'> & {
  /** `/drawings/api/revisions/:id`; pages, previews and tiles live below it. */
  tileBaseUrl: string;
  /** Use PDF.js for light desktop documents, or when the renderer can't serve a revision. */
  onUsePdfJs: () => void;
};

const DOUBLE_TAP_SCALE = 2.75,
  ZOOM_STEPS = [0.5, 0.75, 1, 1.5, 2, 2.75, 4, 6, 8],
  /** A second tap within this window is a double-tap; a lone tap is only known once it passes. */
  DOUBLE_TAP_MS = 320,
  PAD = 8,
  GAP = 8,
  TILE_DEBOUNCE_MS = 80;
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
type Anchor = {
  index: number;
  box: Parameters<typeof scrollForZoomAnchor>[0];
  scroll: Parameters<typeof scrollForZoomAnchor>[2];
  focal: Parameters<typeof scrollForZoomAnchor>[3];
};
type PageWindow = ReturnType<typeof tilePageWindow>;
const initialWindow: PageWindow = { active: 0, start: 0, end: 0, visibleStart: 0, visibleEnd: 0 };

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
  onUsePdfJs,
}: PdfTileViewerProps) {
  const frame = useRef<HTMLDivElement>(null),
    scroller = useRef<HTMLDivElement>(null),
    stack = useRef<HTMLDivElement>(null),
    /** Lone tap on the sheet (after the double-tap window): toggles the floating bar in fullscreen. */
    onSingleTap = useRef(() => {});
  const [isMobile] = useState(() => detectPdfViewerProfile().isMobile);
  const minScale = isMobile ? 1 : 0.5;
  const maxScale = isMobile ? 6 : 8;
  const clampScale = useCallback(
    (value: number) => Math.min(maxScale, Math.max(minScale, value)),
    [minScale, maxScale],
  );
  const [meta, setMeta] = useState<TilePagesPayload | null>(null),
    [failure, setFailure] = useState<Failure | null>(null),
    [attempt, setAttempt] = useState(0),
    [baseWidth, setBaseWidth] = useState(0),
    [viewportHeight, setViewportHeight] = useState(0),
    [scale, setScale] = useState(1),
    [rotation, setRotation] = useState<RotationDeg>(0),
    [windowed, setWindowed] = useState(initialWindow),
    [tiles, setTiles] = useState<ReadonlyMap<number, { z: number; tiles: VisibleTile[] }>>(new Map());
  const [stampPage, setStampPage] = useState<HTMLDivElement | null>(null);
  const usePdfJs = useRef(onUsePdfJs);
  usePdfJs.current = onUsePdfJs;
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const activePage = useRef(1);
  // Scroll target applied after the next layout: a zoom anchor or the page to keep after rotating.
  const pendingAnchor = useRef<Anchor | null>(null),
    pendingPage = useRef<number | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setMeta(null);
    setFailure(null);
    setWindowed(initialWindow);
    scroller.current?.scrollTo(0, 0);
    (async () => {
      const response = await fetch(`${tileBaseUrl}/pages`, {
        signal: controller.signal,
        credentials: 'same-origin',
      });
      if (controller.signal.aborted) return;
      if (FALLBACK_STATUSES.includes(response.status)) return usePdfJs.current();
      if (!response.ok) return setFailure(failures[response.status] ?? genericFailure);
      const body = (await response.json()) as TilePagesPayload;
      if (controller.signal.aborted) return;
      const fileBytes = Number(response.headers.get('x-drawing-pdf-bytes'));
      if (
        !body.pages?.length ||
        body.pageCount !== body.pages.length ||
        !shouldUseTileViewer(isMobile, body, fileBytes)
      )
        return usePdfJs.current();
      setMeta(body);
    })().catch(() => {
      // Network error or a sidecar outage mid-response: PDF.js still works without the renderer.
      if (!controller.signal.aborted) usePdfJs.current();
    });
    return () => controller.abort();
  }, [tileBaseUrl, attempt, isMobile]);

  // Fit-width base: the scroll box minus padding. Zoom multiplies it.
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    let lastWidth = 0;
    const observer = new ResizeObserver(() => {
      const width = element.clientWidth - 2 * PAD;
      setViewportHeight(element.clientHeight);
      if (width <= 0 || Math.abs(width - lastWidth) < 1) return;
      if (lastWidth > 0 && !pendingAnchor.current && pendingPage.current === null)
        pendingPage.current = activePage.current;
      lastWidth = width;
      setBaseWidth(width);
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
      left: PAD + Math.max(0, (baseWidth - width) / 2),
      width: Math.max(baseWidth, width) + 2 * PAD,
      height: Math.max(contentHeight + extraTop, centerCanvas ? viewportHeight : contentHeight),
    };
  }, [meta, baseWidth, scale, rotation, centerCanvas, viewportHeight]);

  const updateTiles = useCallback(() => {
    const element = scroller.current;
    if (!element || !layout || !meta) return;
    const dpr = window.devicePixelRatio || 1;
    const range = tilePageWindow(layout.boxes, element.scrollTop, element.clientHeight, PAD);
    const next = new Map<number, { z: number; tiles: VisibleTile[] }>();
    let remaining = MAX_VIEWPORT_TILES;
    for (
      let index = range.visibleStart;
      index < Math.min(range.end, range.visibleEnd) && remaining > 0;
      index++
    ) {
      const box = layout.boxes[index];
      const info = meta.pages[index];
      const preferred = selectTileLevel(info, box.width, dpr, rotation);
      if (!preferred) continue;
      const viewport = {
        scrollLeft: element.scrollLeft,
        scrollTop: element.scrollTop,
        viewportWidth: element.clientWidth,
        viewportHeight: element.clientHeight,
        pageLeft: layout.left,
        pageTop: box.top,
        pageWidth: box.width,
        pageHeight: box.height,
      };
      // A wide HiDPI viewport can cover more tiles than fit in the budget at the preferred level.
      for (const level of [...info.levels].reverse()) {
        if (level.z > preferred.z) continue;
        if (Math.max(level.widthPx, level.heightPx) <= Math.max(info.previewWidth, info.previewHeight)) break;
        const list = visibleTileRange({
          ...viewport,
          rotation,
          level,
          overscanTiles: 0,
          maxTiles: remaining,
        });
        if (list.length === 0) continue;
        next.set(index, { z: level.z, tiles: list });
        remaining -= list.length;
        break;
      }
    }
    setTiles(next);
  }, [layout, meta, rotation]);

  const tileTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const frameRequest = useRef(0);
  const scheduleTiles = useCallback(() => {
    if (tileTimer.current) clearTimeout(tileTimer.current);
    tileTimer.current = setTimeout(updateTiles, TILE_DEBOUNCE_MS);
  }, [updateTiles]);
  const syncWindow = useCallback(() => {
    const element = scroller.current;
    if (!element || !layout) return;
    const next = tilePageWindow(layout.boxes, element.scrollTop, element.clientHeight, PAD);
    activePage.current = next.active + 1;
    setWindowed((prev) =>
      next.active === prev.active &&
      next.start === prev.start &&
      next.end === prev.end &&
      next.visibleStart === prev.visibleStart &&
      next.visibleEnd === prev.visibleEnd
        ? prev
        : next,
    );
  }, [layout]);

  // After a zoom or rotation the layout changes size: restore the anchor before the browser paints.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || !layout) return;
    if (pendingAnchor.current) {
      const { index, box, scroll, focal } = pendingAnchor.current;
      pendingAnchor.current = null;
      const next = scrollForZoomAnchor(box, { ...layout.boxes[index], left: layout.left }, scroll, focal);
      element.scrollLeft = next.left;
      element.scrollTop = next.top;
    } else if (pendingPage.current) {
      element.scrollTop = layout.boxes[pendingPage.current - 1].top - PAD;
      pendingPage.current = null;
    }
    if (stack.current) stack.current.style.transform = '';
    syncWindow();
    scheduleTiles();
    return () => {
      if (tileTimer.current) clearTimeout(tileTimer.current);
      cancelAnimationFrame(frameRequest.current);
      frameRequest.current = 0;
    };
  }, [layout, scheduleTiles, syncWindow]);

  const onScroll = () => {
    scheduleTiles();
    if (frameRequest.current) return;
    frameRequest.current = requestAnimationFrame(() => {
      frameRequest.current = 0;
      syncWindow();
    });
  };

  const hasLayout = !!layout;

  const zoomTo = useCallback(
    (target: number, focalX: number, focalY: number) => {
      const element = scroller.current;
      const next = clampScale(target);
      if (!element || !layout || Math.abs(next - scaleRef.current) < 0.001) {
        if (stack.current) stack.current.style.transform = '';
        return;
      }
      const rect = element.getBoundingClientRect();
      const scroll = { left: element.scrollLeft, top: element.scrollTop };
      const focal = { left: focalX - rect.left, top: focalY - rect.top };
      const index = pageIndexAtOffset(layout.boxes, scroll.top + focal.top);
      pendingAnchor.current = { index, box: { ...layout.boxes[index], left: layout.left }, scroll, focal };
      setScale(next);
    },
    [clampScale, layout],
  );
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
          ? (ZOOM_STEPS.find((s) => s > cur + 0.05) ?? maxScale)
          : ([...ZOOM_STEPS].reverse().find((s) => s < cur - 0.05) ?? minScale);
      zoomTo(next, cx, cy);
    },
    [zoomTo, maxScale, minScale],
  );
  const resetZoom = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    zoomTo(1, rect.left + rect.width / 2, rect.top + rect.height / 2);
  }, [zoomTo]);

  useEffect(() => {
    const element = scroller.current;
    if (!element || !hasLayout) return;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      zoomTo(scaleRef.current * Math.pow(1.1, -delta / 100), event.clientX, event.clientY);
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [hasLayout, zoomTo]);

  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);
  const pointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const element = event.currentTarget;
    if (!hasLayout || !event.isPrimary || event.button !== 0 || event.pointerType === 'touch') return;
    if ((event.target as Element).closest('.stamp-overlay-box[data-editable]')) return;
    if (element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight) return;
    event.preventDefault();
    element.focus({ preventScroll: true });
    drag.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      left: element.scrollLeft,
      top: element.scrollTop,
    };
    element.setPointerCapture(event.pointerId);
    frame.current?.classList.add('is-dragging');
  };
  const pointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (start?.id !== event.pointerId) return;
    event.currentTarget.scrollLeft = start.left + start.x - event.clientX;
    event.currentTarget.scrollTop = start.top + start.y - event.clientY;
  };
  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    frame.current?.classList.remove('is-dragging');
  };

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
        zoomTo(scaleRef.current > 1.01 ? 1 : DOUBLE_TAP_SCALE, touch.clientX, touch.clientY);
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
  }, [hasLayout, clampScale, zoomTo]);

  const pages = meta?.pageCount ?? 0;
  const page = windowed.active + 1;
  const goTo = (value: number) => {
    const element = scroller.current;
    if (!element || !layout || !pages) return;
    const target = Math.min(pages, Math.max(1, Math.round(value)));
    element.scrollTop = layout.boxes[target - 1].top - PAD;
    syncWindow();
    scheduleTiles();
  };
  const keyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!hasLayout || event.target !== event.currentTarget || event.altKey) return;
    const key = event.key;
    if ((event.ctrlKey || event.metaKey) && !['+', '=', '-', '0'].includes(key)) return;
    switch (key) {
      case '+':
      case '=':
        stepZoom(1);
        break;
      case '-':
        stepZoom(-1);
        break;
      case '0':
        resetZoom();
        break;
      case 'PageUp':
        goTo(page - 1);
        break;
      case 'PageDown':
        goTo(page + 1);
        break;
      case 'Home':
        goTo(1);
        break;
      case 'End':
        goTo(pages);
        break;
      default:
        return;
    }
    event.preventDefault();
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
              disabled={!ready || scale <= minScale + 0.01}
              onClick={() => stepZoom(-1)}
            >
              <Icon name="minus" />
            </button>
            <button
              type="button"
              className="tile-zoom-readout"
              aria-label={`Zoom ${Math.round(scale * 100)} persen, reset ke 100 persen`}
              title="Reset ke 100%"
              disabled={!ready || Math.abs(scale - 1) < 0.01}
              onClick={resetZoom}
            >
              {Math.round(scale * 100)}%
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="Perbesar tampilan"
              title="Perbesar"
              disabled={!ready || scale >= maxScale - 0.01}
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
          onKeyDown={keyDown}
          onPointerDown={pointerDown}
          onPointerMove={pointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
        >
          {layout && meta && (
            <div
              ref={stack}
              className="tile-stack"
              style={{ width: layout.width, height: documentHeight ?? undefined }}
            >
              {layout.boxes.slice(windowed.start, windowed.end).map((box, offset) => {
                const index = windowed.start + offset;
                const info = meta.pages[index],
                  quarter = rotation === 90 || rotation === 270,
                  innerWidth = quarter ? box.height : box.width,
                  innerHeight = quarter ? box.width : box.height,
                  visible = index >= windowed.visibleStart && index < windowed.visibleEnd,
                  overlay = visible ? tiles.get(index) : undefined;
                return (
                  <div
                    key={info.page}
                    data-index={index}
                    data-page={info.page}
                    ref={index === 0 && stampOverlay ? setStampPage : undefined}
                    className="tile-page"
                    style={{ top: box.top, left: layout.left, width: box.width, height: box.height }}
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
                      <img
                        className="tile-preview"
                        src={`${tileBaseUrl}/pages/${info.page}/preview?v=${meta.sha256.slice(0, 16)}`}
                        alt=""
                        width={info.previewWidth}
                        height={info.previewHeight}
                        decoding="async"
                        fetchPriority={visible ? 'high' : 'low'}
                        draggable={false}
                        onError={(e) => retryImage(e.currentTarget, () => usePdfJs.current())}
                      />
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
