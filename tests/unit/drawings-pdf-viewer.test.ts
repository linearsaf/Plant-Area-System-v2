import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolvePdfViewerProfile,
  shouldPruneCachedPage,
  type PdfViewerProfile,
} from '../../apps/drawings/app/pdf-viewer-profile';

function assertSafeCanvasMaxArea(profile: PdfViewerProfile) {
  assert.ok(Number.isInteger(profile.canvasMaxAreaInBytes));
  assert.ok(profile.canvasMaxAreaInBytes > 0);
  assert.ok(profile.canvasMaxAreaInBytes <= 0x7fff_ffff);
  assert.ok(profile.canvasMaxAreaInBytes >> 2 > 0);
}

test('resolvePdfViewerProfile selects mobile tier for Chrome Android (4GB, 8GB, or unknown deviceMemory)', () => {
  const androidUa =
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
  for (const deviceMemory of [4, 8, undefined]) {
    const profile = resolvePdfViewerProfile({
      userAgent: androidUa,
      platform: 'Linux armv81',
      maxTouchPoints: 5,
      coarsePointer: true,
      screenWidth: 412,
      screenHeight: 915,
      deviceMemory,
    });
    assert.equal(profile.tier, 'mobile');
    assert.equal(profile.isMobile, true);
    assert.equal(profile.isAndroid, true);
    assert.equal(profile.maxCanvasPixels, 4_194_304);
    assert.equal(profile.maxCanvasDim, 4_096);
    assert.equal(profile.capCanvasAreaFactor, 50);
    assert.equal(profile.minDurationToUpdateCanvas, 0);
    assert.equal(profile.canvasMaxAreaInBytes, 20_971_520);
    assert.equal(profile.useSystemFonts, false);
    assert.equal(profile.disableAutoFetch, true);
    assert.equal(profile.maxCachedNeighbors, 1);
    assert.equal(profile.idleCleanupMs, 2_000);
    assertSafeCanvasMaxArea(profile);
  }
});

test('resolvePdfViewerProfile selects low-memory tier for Android devices with <= 2GB RAM', () => {
  const androidUa =
    'Mozilla/5.0 (Linux; Android 12; SM-A125F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36';
  for (const deviceMemory of [1, 2]) {
    const profile = resolvePdfViewerProfile({
      userAgent: androidUa,
      platform: 'Linux armv7l',
      maxTouchPoints: 5,
      coarsePointer: true,
      screenWidth: 360,
      screenHeight: 800,
      deviceMemory,
    });
    assert.equal(profile.tier, 'low-memory');
    assert.equal(profile.isMobile, true);
    assert.equal(profile.isAndroid, true);
    assert.equal(profile.maxCanvasPixels, 2_621_440);
    assert.equal(profile.maxCanvasDim, 3_072);
    assert.equal(profile.capCanvasAreaFactor, 25);
    assert.equal(profile.minDurationToUpdateCanvas, 0);
    assert.equal(profile.canvasMaxAreaInBytes, 12_582_912);
    assert.equal(profile.useSystemFonts, false);
    assert.equal(profile.disableAutoFetch, true);
    assert.equal(profile.maxCachedNeighbors, 0);
    assert.equal(profile.idleCleanupMs, 1_500);
    assertSafeCanvasMaxArea(profile);
  }
});

test('resolvePdfViewerProfile selects mobile tier for iPhone and iPadOS without Android font override', () => {
  const iphone = resolvePdfViewerProfile({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    platform: 'iPhone',
    maxTouchPoints: 5,
    coarsePointer: true,
    screenWidth: 390,
    screenHeight: 844,
  });
  assert.equal(iphone.tier, 'mobile');
  assert.equal(iphone.isMobile, true);
  assert.equal(iphone.isAndroid, false);
  assert.equal(iphone.useSystemFonts, undefined);
  assert.equal(iphone.canvasMaxAreaInBytes, 20_971_520);
  assertSafeCanvasMaxArea(iphone);

  const ipad = resolvePdfViewerProfile({
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
    platform: 'MacIntel',
    maxTouchPoints: 5,
    coarsePointer: true,
    screenWidth: 820,
    screenHeight: 1180,
  });
  assert.equal(ipad.tier, 'mobile');
  assert.equal(ipad.isMobile, true);
  assert.equal(ipad.isAndroid, false);
  assert.equal(ipad.useSystemFonts, undefined);
  assert.equal(ipad.canvasMaxAreaInBytes, 20_971_520);
  assertSafeCanvasMaxArea(ipad);
});

test('resolvePdfViewerProfile falls back to mobile tier for coarse-pointer small screens', () => {
  const profile = resolvePdfViewerProfile({
    userAgent:
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    platform: 'Linux x86_64',
    maxTouchPoints: 5,
    coarsePointer: true,
    screenWidth: 390,
    screenHeight: 844,
  });
  assert.equal(profile.tier, 'mobile');
  assert.equal(profile.isMobile, true);
  assert.equal(profile.isAndroid, false);
  assertSafeCanvasMaxArea(profile);
});

test('resolvePdfViewerProfile selects desktop tier for standard desktop browsers', () => {
  const desktop = resolvePdfViewerProfile({
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    platform: 'Win32',
    maxTouchPoints: 0,
    coarsePointer: false,
    screenWidth: 1920,
    screenHeight: 1080,
    deviceMemory: 8,
  });
  assert.equal(desktop.tier, 'desktop');
  assert.equal(desktop.isMobile, false);
  assert.equal(desktop.isAndroid, false);
  assert.equal(desktop.maxCanvasPixels, 16_777_216);
  assert.equal(desktop.maxCanvasDim, 16_384);
  assert.equal(desktop.capCanvasAreaFactor, 200);
  assert.equal(desktop.minDurationToUpdateCanvas, 500);
  assert.equal(desktop.canvasMaxAreaInBytes, 134_217_728);
  assert.equal(desktop.useSystemFonts, undefined);
  assert.equal(desktop.disableAutoFetch, false);
  assert.equal(desktop.maxCachedNeighbors, null);
  assert.equal(desktop.idleCleanupMs, null);
  assertSafeCanvasMaxArea(desktop);
});

test('shouldPruneCachedPage protects active renders, neighbors, and near-viewport pages', () => {
  const baseView = { top: 0, bottom: 800, height: 800 };
  const farOffscreen = { top: 3000, bottom: 3800 };

  assert.equal(
    shouldPruneCachedPage({
      pageNumber: 5,
      currentPage: 1,
      maxNeighbors: 1,
      isRendering: true,
      pageRect: farOffscreen,
      viewRect: baseView,
    }),
    false,
  );

  assert.equal(
    shouldPruneCachedPage({
      pageNumber: 5,
      currentPage: 1,
      maxNeighbors: 1,
      isRendering: false,
      pageRect: farOffscreen,
      viewRect: { top: 0, bottom: 0, height: 0 },
    }),
    false,
  );

  assert.equal(
    shouldPruneCachedPage({
      pageNumber: 2,
      currentPage: 1,
      maxNeighbors: 1,
      isRendering: false,
      pageRect: farOffscreen,
      viewRect: baseView,
    }),
    false,
  );

  assert.equal(
    shouldPruneCachedPage({
      pageNumber: 2,
      currentPage: 1,
      maxNeighbors: 0,
      isRendering: false,
      pageRect: farOffscreen,
      viewRect: baseView,
    }),
    true,
  );

  assert.equal(
    shouldPruneCachedPage({
      pageNumber: 4,
      currentPage: 1,
      maxNeighbors: 0,
      isRendering: false,
      pageRect: { top: 1200, bottom: 1500 },
      viewRect: baseView,
    }),
    false,
  );

  assert.equal(
    shouldPruneCachedPage({
      pageNumber: 4,
      currentPage: 1,
      maxNeighbors: 1,
      isRendering: false,
      pageRect: farOffscreen,
      viewRect: baseView,
    }),
    true,
  );
});
