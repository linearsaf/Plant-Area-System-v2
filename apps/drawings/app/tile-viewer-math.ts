// Geometry and render budgets for the server-side tile viewer.
// "Canonical" = the page as the renderer draws it (intrinsic /Rotate applied). The viewer's own
// Rotate button turns the canonical page with CSS, so tiles are always requested in canonical space.
export type RotationDeg = 0 | 90 | 180 | 270;
export type TileLevelInfo = {
  z: number;
  dpi: number;
  widthPx: number;
  heightPx: number;
  cols: number;
  rows: number;
};
export type TilePageInfo = {
  page: number;
  widthPt: number;
  heightPt: number;
  previewWidth: number;
  previewHeight: number;
  levels: TileLevelInfo[];
};
export type TilePagesPayload = {
  sha256: string;
  pageCount: number;
  tileSize: number;
  pages: TilePageInfo[];
};
export type VisibleTile = {
  key: string;
  x: number;
  y: number;
  leftPct: number;
  topPct: number;
  widthPct: number;
  heightPct: number;
};

export const TILE_SIZE = 512;
export const MAX_VIEWPORT_TILES = 32;
export const MAX_MOUNTED_PAGES = 8;

/** Large sheets, long documents and large scans benefit from rasterizing on the server. */
export function shouldUseTileViewer(isMobile: boolean, pdf: TilePagesPayload, fileBytes: number) {
  return (
    isMobile ||
    pdf.pageCount >= 20 ||
    fileBytes >= 8 * 1024 ** 2 ||
    pdf.pages.some(({ widthPt, heightPt }) => Math.max(widthPt, heightPt) >= 2300)
  );
}

export type TilePageBox = { top: number; width: number; height: number };

function firstMatchingPage(boxes: readonly TilePageBox[], matches: (box: TilePageBox) => boolean) {
  let lo = 0;
  let hi = boxes.length;
  while (lo < hi) {
    const middle = lo + Math.floor((hi - lo) / 2);
    if (matches(boxes[middle])) hi = middle;
    else lo = middle + 1;
  }
  return lo;
}

export function pageIndexAtOffset(boxes: readonly TilePageBox[], offset: number) {
  return Math.max(0, firstMatchingPage(boxes, (box) => box.top > offset) - 1);
}

/** Indexes use an exclusive end. At most one neighboring preview is prefetched on each side. */
export function tilePageWindow(
  boxes: readonly TilePageBox[],
  scrollTop: number,
  viewportHeight: number,
  topPadding: number,
) {
  // Scroll offsets may be rounded, while page positions can be fractional.
  const active = pageIndexAtOffset(boxes, scrollTop + topPadding + 1);
  const visibleStart = firstMatchingPage(boxes, (box) => box.top + box.height > scrollTop);
  const visibleEnd = firstMatchingPage(boxes, (box) => box.top >= scrollTop + viewportHeight);
  // Give visible pages priority if the viewport contains many unusually short sheets.
  const start = Math.max(0, visibleStart - Number(visibleEnd - visibleStart < MAX_MOUNTED_PAGES));
  const end = Math.min(boxes.length, start + MAX_MOUNTED_PAGES, Math.max(active + 1, visibleEnd) + 1);
  return { active, start, end, visibleStart, visibleEnd };
}

const quarterTurn = (rotation: RotationDeg) => rotation === 90 || rotation === 270;

export function rotatedPageSize(widthPt: number, heightPt: number, rotation: RotationDeg) {
  return quarterTurn(rotation) ? { width: heightPt, height: widthPt } : { width: widthPt, height: heightPt };
}

/**
 * Level whose pixels cover the page as drawn on screen, or null while the preview is sharp enough.
 * `renderedCssWidth` is the on-screen width of the (possibly CSS-rotated) page.
 */
export function selectTileLevel(
  page: TilePageInfo,
  renderedCssWidth: number,
  dpr: number,
  rotation: RotationDeg = 0,
): TileLevelInfo | null {
  const targetPx = renderedCssWidth * Math.min(Math.max(dpr, 1), 2);
  // On screen, the page's horizontal axis is its canonical height after a quarter turn.
  const across = (w: number, h: number) => (quarterTurn(rotation) ? h : w);
  if (across(page.previewWidth, page.previewHeight) >= targetPx * 0.9) return null;
  const levels = [...page.levels].sort((a, b) => a.z - b.z);
  return levels.find((l) => across(l.widthPx, l.heightPx) >= targetPx * 0.85) ?? levels.at(-1) ?? null;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Maps a normalized rectangle on the rotated page to the canonical page. */
function toCanonical(
  [x0, y0, x1, y1]: [number, number, number, number],
  rotation: RotationDeg,
): [number, number, number, number] {
  // Inverse of a clockwise CSS rotation about the page centre.
  const point = (x: number, y: number): [number, number] =>
    rotation === 90 ? [y, 1 - x] : rotation === 180 ? [1 - x, 1 - y] : rotation === 270 ? [1 - y, x] : [x, y];
  const [ax, ay] = point(x0, y0),
    [bx, by] = point(x1, y1);
  return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
}

/**
 * Tiles of `level` that intersect the viewport. Page and viewport positions are in scroll-content
 * CSS pixels; `pageWidth`/`pageHeight` are the on-screen (rotated) size. Percentages are relative to
 * the canonical page box, which the viewer rotates with CSS.
 */
export function visibleTileRange({
  level,
  rotation,
  scrollLeft,
  scrollTop,
  viewportWidth,
  viewportHeight,
  pageLeft,
  pageTop,
  pageWidth,
  pageHeight,
  overscanTiles = 1,
  maxTiles = MAX_VIEWPORT_TILES,
}: {
  level: TileLevelInfo;
  rotation: RotationDeg;
  scrollLeft: number;
  scrollTop: number;
  viewportWidth: number;
  viewportHeight: number;
  pageLeft: number;
  pageTop: number;
  pageWidth: number;
  pageHeight: number;
  overscanTiles?: number;
  maxTiles?: number;
}): VisibleTile[] {
  if (pageWidth <= 0 || pageHeight <= 0) return [];
  const left = Math.max(scrollLeft, pageLeft),
    right = Math.min(scrollLeft + viewportWidth, pageLeft + pageWidth),
    top = Math.max(scrollTop, pageTop),
    bottom = Math.min(scrollTop + viewportHeight, pageTop + pageHeight);
  if (right <= left || bottom <= top) return [];
  const [cx0, cy0, cx1, cy1] = toCanonical(
    [
      clamp01((left - pageLeft) / pageWidth),
      clamp01((top - pageTop) / pageHeight),
      clamp01((right - pageLeft) / pageWidth),
      clamp01((bottom - pageTop) / pageHeight),
    ],
    rotation,
  );
  const range = (overscan: number) => {
    const col0 = Math.max(0, Math.floor((cx0 * level.widthPx) / TILE_SIZE) - overscan),
      col1 = Math.min(level.cols - 1, Math.ceil((cx1 * level.widthPx) / TILE_SIZE) - 1 + overscan),
      row0 = Math.max(0, Math.floor((cy0 * level.heightPx) / TILE_SIZE) - overscan),
      row1 = Math.min(level.rows - 1, Math.ceil((cy1 * level.heightPx) / TILE_SIZE) - 1 + overscan);
    return { col0, col1: Math.max(col0, col1), row0, row1: Math.max(row0, row1) };
  };
  let r = range(overscanTiles);
  const count = (b: typeof r) => (b.col1 - b.col0 + 1) * (b.row1 - b.row0 + 1);
  if (count(r) > maxTiles) r = range(0);
  // Let the caller try a lower resolution if this level only covers part of the viewport.
  if (count(r) > maxTiles) return [];
  const tiles: VisibleTile[] = [];
  for (let y = r.row0; y <= r.row1; y++)
    for (let x = r.col0; x <= r.col1; x++) {
      const xOffset = x * TILE_SIZE,
        yOffset = y * TILE_SIZE;
      tiles.push({
        key: `${level.z}-${x}-${y}`,
        x,
        y,
        leftPct: (xOffset / level.widthPx) * 100,
        topPct: (yOffset / level.heightPx) * 100,
        widthPct: (Math.min(TILE_SIZE, level.widthPx - xOffset) / level.widthPx) * 100,
        heightPct: (Math.min(TILE_SIZE, level.heightPx - yOffset) / level.heightPx) * 100,
      });
    }
  return tiles;
}

type PageRect = TilePageBox & { left: number };
type ScrollPosition = { left: number; top: number };

/** Keep the point on a specific sheet fixed, including on documents with hundreds of unscaled gaps. */
export function scrollForZoomAnchor(
  before: PageRect,
  after: PageRect,
  scroll: ScrollPosition,
  focal: ScrollPosition,
): ScrollPosition {
  const x = (scroll.left + focal.left - before.left) / before.width;
  const y = (scroll.top + focal.top - before.top) / before.height;
  return {
    left: Math.max(0, after.left + x * after.width - focal.left),
    top: Math.max(0, after.top + y * after.height - focal.top),
  };
}
