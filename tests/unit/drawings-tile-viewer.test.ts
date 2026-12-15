import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_MOUNTED_PAGES,
  rotatedPageSize,
  scrollForZoomAnchor,
  selectTileLevel,
  shouldUseTileViewer,
  tilePageWindow,
  visibleTileRange,
  type TilePageInfo,
} from '../../apps/drawings/app/tile-viewer-math';

// A0 landscape, as the renderer describes it (PRD §5.9 example).
const a0: TilePageInfo = {
  page: 1,
  widthPt: 2384,
  heightPt: 1684,
  previewWidth: 1280,
  previewHeight: 904,
  levels: [
    { z: 0, dpi: 72, widthPx: 2384, heightPx: 1684, cols: 5, rows: 4 },
    { z: 1, dpi: 144, widthPx: 4768, heightPx: 3368, cols: 10, rows: 7 },
    { z: 2, dpi: 216, widthPx: 7152, heightPx: 5052, cols: 14, rows: 10 },
    { z: 3, dpi: 350, widthPx: 11589, heightPx: 8186, cols: 23, rows: 16 },
  ],
};
const z3 = a0.levels[3];

test('rotatedPageSize swaps the sides for quarter turns only', () => {
  assert.deepEqual(rotatedPageSize(2384, 1684, 0), { width: 2384, height: 1684 });
  assert.deepEqual(rotatedPageSize(2384, 1684, 90), { width: 1684, height: 2384 });
  assert.deepEqual(rotatedPageSize(2384, 1684, 180), { width: 2384, height: 1684 });
  assert.deepEqual(rotatedPageSize(2384, 1684, 270), { width: 1684, height: 2384 });
});

test('selectTileLevel keeps the preview at fit width and picks the lowest sharp level when zoomed', () => {
  // 360 css px on a 3x phone: the target is capped at 2x = 720 px; the 1280 px preview suffices.
  assert.equal(selectTileLevel(a0, 360, 3), null);
  // 2.75x double-tap on 360 px: 990 css px * 2 = 1980 px; z0 (2384 px) already covers 85%.
  assert.equal(selectTileLevel(a0, 990, 2)?.z, 0);
  assert.equal(selectTileLevel(a0, 2500, 2)?.z, 1);
  assert.equal(selectTileLevel(a0, 3600, 2)?.z, 2);
  // 6x pinch on a wide stage: beyond z2, the sharpest level is used.
  assert.equal(selectTileLevel(a0, 6000, 2)?.z, 3);
  assert.equal(selectTileLevel(a0, 20_000, 2)?.z, 3);
  // Rotated 90°: the on-screen width is the canonical height (904 px preview, 1684 px at z0).
  assert.equal(selectTileLevel(a0, 800, 1, 90), null);
  assert.equal(selectTileLevel(a0, 1100, 1, 0), null);
  assert.equal(selectTileLevel(a0, 1100, 1, 90)?.z, 0);
  assert.equal(selectTileLevel(a0, 2000, 1, 90)?.z, 1);
});

const viewport = { scrollLeft: 0, scrollTop: 0, viewportWidth: 400, viewportHeight: 300 };

test('visibleTileRange covers the viewport at 0° including edge tiles', () => {
  // Page drawn 11589 x 8186 css px (1 css px = 1 tile px), viewport at the top-left corner.
  const page = { pageLeft: 0, pageTop: 0, pageWidth: 11589, pageHeight: 8186 };
  const first = visibleTileRange({ level: z3, rotation: 0, ...viewport, ...page, overscanTiles: 0 });
  assert.deepEqual(
    first.map((t) => [t.x, t.y]),
    [[0, 0]],
  );
  assert.equal(first[0].leftPct, 0);
  assert.ok(Math.abs(first[0].widthPct - (512 / 11589) * 100) < 1e-9);
  // Bottom-right corner: the last, cropped tile.
  const corner = visibleTileRange({
    level: z3,
    rotation: 0,
    ...viewport,
    scrollLeft: 11589 - 400,
    scrollTop: 8186 - 300,
    ...page,
    overscanTiles: 0,
  });
  const last = corner.find((t) => t.x === 22 && t.y === 15)!;
  assert.ok(last);
  assert.ok(Math.abs(last.leftPct + last.widthPct - 100) < 1e-9);
  assert.ok(Math.abs(last.topPct + last.heightPct - 100) < 1e-9);
  // Overscan adds one ring but never leaves the grid.
  const withOverscan = visibleTileRange({ level: z3, rotation: 0, ...viewport, ...page });
  assert.deepEqual(
    withOverscan.map((t) => [t.x, t.y]).sort(),
    [
      [0, 0],
      [0, 1],
      [1, 0],
      [1, 1],
    ].sort(),
  );
  // Outside the page: nothing.
  assert.deepEqual(visibleTileRange({ level: z3, rotation: 0, ...viewport, ...page, pageTop: 10_000 }), []);
});

test('visibleTileRange maps the rotated viewport back to canonical tiles at 90°, 180° and 270°', () => {
  const at = (rotation: 90 | 180 | 270) => {
    const { width, height } = rotatedPageSize(z3.widthPx, z3.heightPx, rotation);
    return visibleTileRange({
      level: z3,
      rotation,
      ...viewport,
      pageLeft: 0,
      pageTop: 0,
      pageWidth: width,
      pageHeight: height,
      overscanTiles: 0,
    }).map((t) => [t.x, t.y]);
  };
  // Clockwise 90°: the on-screen top-left shows the canonical bottom-left.
  assert.deepEqual(at(90), [[0, 15]]);
  // 180°: the canonical bottom-right corner; the 325 px edge tile is narrower than the viewport.
  assert.deepEqual(at(180), [
    [21, 15],
    [22, 15],
  ]);
  // 270°: the canonical top-right corner.
  assert.deepEqual(at(270), [[22, 0]]);
});

test('visibleTileRange declines a level that would cover only part of the viewport', () => {
  const tiles = visibleTileRange({
    level: z3,
    rotation: 0,
    scrollLeft: 0,
    scrollTop: 0,
    viewportWidth: 5000,
    viewportHeight: 5000,
    pageLeft: 0,
    pageTop: 0,
    pageWidth: 11589,
    pageHeight: 8186,
  });
  assert.deepEqual(tiles, []);
});

test('zoom holds the focal point on a late page with fixed gaps and a change in centering', () => {
  const small = { left: 158, top: 208_004, width: 600, height: 408 };
  const large = { left: 8, top: 412_004, width: 1200, height: 816 };
  const focal = { left: 458, top: 204 };
  const before = { left: 0, top: small.top };
  const after = scrollForZoomAnchor(small, large, before, focal);
  assert.deepEqual(after, { left: 150, top: large.top + 204 });
  assert.deepEqual(scrollForZoomAnchor(large, small, after, focal), before);
});

test('windowed scrolling mounts only nearby sheets and still reaches the last page', () => {
  const boxes = Array.from({ length: 600 }, (_, i) => ({ top: 8 + i * 408, width: 600, height: 400 }));
  for (const index of [0, 30, 598, 599, 1]) {
    const range = tilePageWindow(boxes, boxes[index].top - 8, 500, 8);
    assert.equal(range.active, index);
    assert.equal(range.visibleStart, index);
    assert.ok(range.end - range.start <= 4);
    assert.ok(range.end <= boxes.length);
  }
  const compact = boxes.map((box, index) => ({ ...box, top: index * 30, height: 22 }));
  const compactRange = tilePageWindow(compact, 0, 1000, 0);
  assert.equal(compactRange.end - compactRange.start, MAX_MOUNTED_PAGES);
});

test('desktop uses tiles for long PDFs, large sheets and large scans', () => {
  const small = { ...a0, widthPt: 595, heightPt: 842 };
  const payload = (pages: TilePageInfo[]) => ({ sha256: 'a', pageCount: pages.length, pages, tileSize: 512 });
  assert.equal(shouldUseTileViewer(false, payload([small]), 5000), false);
  assert.equal(shouldUseTileViewer(true, payload([small]), 5000), true);
  assert.equal(shouldUseTileViewer(false, payload([small, a0]), 5000), true);
  assert.equal(shouldUseTileViewer(false, payload([small]), 8 * 1024 ** 2), true);
  assert.equal(shouldUseTileViewer(false, payload(Array(19).fill(small)), 5000), false);
  assert.equal(shouldUseTileViewer(false, payload(Array(20).fill(small)), 5000), true);
});
