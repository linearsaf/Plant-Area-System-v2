// Device-tier profile and cache-pruning policy for the in-page PDF.js viewer.
export type PdfViewerTier = 'desktop' | 'mobile' | 'low-memory';

export type PdfViewerEnvironment = {
  userAgent: string;
  platform?: string;
  maxTouchPoints?: number;
  coarsePointer?: boolean;
  screenWidth?: number;
  screenHeight?: number;
  deviceMemory?: number;
};

export type PdfViewerProfile = {
  tier: PdfViewerTier;
  isMobile: boolean;
  isAndroid: boolean;
  maxCanvasPixels: number;
  maxCanvasDim: number;
  capCanvasAreaFactor: number;
  minDurationToUpdateCanvas: number;
  canvasMaxAreaInBytes: number;
  useSystemFonts: boolean | undefined;
  disableAutoFetch: boolean;
  /** Number of pages on each side of currentPage to keep cached off-screen; null = PDF.js default. */
  maxCachedNeighbors: number | null;
  /** Debounced cleanup delay (ms) after rendering becomes idle; null = rely only on PDF.js onIdle. */
  idleCleanupMs: number | null;
};

/** Resolves PDF.js memory, canvas, and caching limits for desktop, mobile, or low-memory devices. */
export function resolvePdfViewerProfile(env: PdfViewerEnvironment): PdfViewerProfile {
  const isAndroid = /Android/i.test(env.userAgent);
  const isIOS =
    /\b(?:iPad|iPhone|iPod)\b/i.test(env.userAgent) ||
    (env.platform === 'MacIntel' && (env.maxTouchPoints ?? 0) > 1);
  const screenW = env.screenWidth && env.screenWidth > 0 ? env.screenWidth : Infinity;
  const screenH = env.screenHeight && env.screenHeight > 0 ? env.screenHeight : Infinity;
  const minScreen = Math.min(screenW, screenH);
  const isMobile = isAndroid || isIOS || (Boolean(env.coarsePointer) && minScreen <= 900);
  const isLowMemory =
    typeof env.deviceMemory === 'number' &&
    Number.isFinite(env.deviceMemory) &&
    env.deviceMemory > 0 &&
    env.deviceMemory <= 2;

  if (isMobile && isLowMemory) {
    return {
      tier: 'low-memory',
      isMobile: true,
      isAndroid,
      maxCanvasPixels: 2_621_440,
      maxCanvasDim: 3_072,
      capCanvasAreaFactor: 25,
      minDurationToUpdateCanvas: 0,
      canvasMaxAreaInBytes: 12_582_912,
      useSystemFonts: isAndroid ? false : undefined,
      disableAutoFetch: true,
      maxCachedNeighbors: 0,
      idleCleanupMs: 1_500,
    };
  }

  if (isMobile) {
    return {
      tier: 'mobile',
      isMobile: true,
      isAndroid,
      maxCanvasPixels: 4_194_304,
      maxCanvasDim: 4_096,
      capCanvasAreaFactor: 50,
      minDurationToUpdateCanvas: 0,
      canvasMaxAreaInBytes: 20_971_520,
      useSystemFonts: isAndroid ? false : undefined,
      disableAutoFetch: true,
      maxCachedNeighbors: 1,
      idleCleanupMs: 2_000,
    };
  }

  return {
    tier: 'desktop',
    isMobile: false,
    isAndroid: false,
    maxCanvasPixels: 16_777_216,
    maxCanvasDim: 16_384,
    capCanvasAreaFactor: 200,
    minDurationToUpdateCanvas: 500,
    canvasMaxAreaInBytes: 134_217_728,
    useSystemFonts: undefined,
    disableAutoFetch: false,
    maxCachedNeighbors: null,
    idleCleanupMs: null,
  };
}

/** Detects the current browser environment and returns its resolved PDF viewer profile. */
export function detectPdfViewerProfile(): PdfViewerProfile {
  if (typeof navigator === 'undefined') {
    return resolvePdfViewerProfile({ userAgent: '' });
  }
  const nav = navigator as Navigator & { deviceMemory?: number };
  const coarsePointer =
    typeof window !== 'undefined' ? Boolean(window.matchMedia?.('(pointer: coarse)').matches) : false;
  const screenWidth = typeof window !== 'undefined' ? window.screen?.width : undefined;
  const screenHeight = typeof window !== 'undefined' ? window.screen?.height : undefined;
  return resolvePdfViewerProfile({
    userAgent: nav.userAgent || '',
    platform: nav.platform,
    maxTouchPoints: nav.maxTouchPoints,
    coarsePointer,
    screenWidth,
    screenHeight,
    deviceMemory: nav.deviceMemory,
  });
}

/** Returns true when a cached off-screen page view can be safely destroyed to reclaim memory. */
export function shouldPruneCachedPage(params: {
  pageNumber: number;
  currentPage: number;
  maxNeighbors: number;
  isRendering: boolean;
  pageRect: { top: number; bottom: number };
  viewRect: { top: number; bottom: number; height: number };
}): boolean {
  if (params.isRendering || params.viewRect.height <= 0) {
    return false;
  }
  if (Math.abs(params.pageNumber - params.currentPage) <= params.maxNeighbors) {
    return false;
  }
  const margin = params.viewRect.height;
  if (
    params.pageRect.bottom >= params.viewRect.top - margin &&
    params.pageRect.top <= params.viewRect.bottom + margin
  ) {
    return false;
  }
  return true;
}
