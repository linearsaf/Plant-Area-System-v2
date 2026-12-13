'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon, Select } from '@plant/ui';
import {
  clampStampPlacement,
  computeStampDimensions,
  stampScales,
  type StampPlacement,
  type StampScale,
  type StampSlotSuggestion,
} from '@plant/contracts';
import { getJson } from './client-api';

export type StampOverlayConfig = {
  target: string;
  revisionNo: string;
  placement: StampPlacement | null;
  locked?: boolean;
  approvedBy?: string;
  onPlacementChange?: (placement: StampPlacement) => void;
};

type PlacementMode = 'auto' | 'top-left' | 'top-right' | 'bottom-left' | 'manual';

const scaleNames = { sm: 'Kecil', md: 'Sedang', lg: 'Besar' };
const MANUAL_HINT =
  'Geser kotak QR langsung pada gambar, atau fokus kotak dan tekan tombol panah (tahan Shift untuk langkah lebih besar).';
const anchors: Record<Exclude<PlacementMode, 'auto' | 'manual'>, { label: string; x: number; y: number }> = {
  'top-left': { label: 'Kiri Atas', x: 0, y: 0 },
  'top-right': { label: 'Kanan Atas', x: 1, y: 0 },
  'bottom-left': { label: 'Kiri Bawah', x: 0, y: 1 },
};
const anchorKeys: Array<Exclude<PlacementMode, 'auto' | 'manual'>> = ['top-left', 'top-right', 'bottom-left'];

function detectPlacementMode(placement: StampPlacement, w: number, h: number): PlacementMode {
  for (const key of anchorKeys) {
    const anchor = anchors[key];
    const clamped = clampStampPlacement({ x: anchor.x, y: anchor.y, scale: placement.scale }, w, h);
    if (Math.abs(placement.x - clamped.x) < 0.002 && Math.abs(placement.y - clamped.y) < 0.002) {
      return key;
    }
  }
  return 'manual';
}
const transforms: Record<number, string> = {
  90: 'rotate(90deg) translateY(-100%)',
  180: 'rotate(180deg) translate(-100%, -100%)',
  270: 'rotate(270deg) translateX(-100%)',
};

function toSheet(x: number, y: number, rotation: number) {
  if (rotation === 90) return { x: y, y: -x };
  if (rotation === 180) return { x: -x, y: -y };
  if (rotation === 270) return { x: -y, y: x };
  return { x, y };
}

// Decorative preview with finder patterns. The real matrix is generated when the revision is issued.
const previewQr = Array.from({ length: 25 * 25 }, (_, i) => {
  const x = i % 25,
    y = Math.floor(i / 25);
  for (const [fx, fy] of [
    [0, 0],
    [18, 0],
    [0, 18],
  ]) {
    const ring = Math.max(Math.abs(x - fx - 3), Math.abs(y - fy - 3));
    if (ring <= 4) return ring === 3 || ring <= 1 ? `M${x + 4} ${y + 4}h1v1h-1z` : '';
  }
  return (x * 19 + y * 13 + x * y * 5) % 11 < 5 ? `M${x + 4} ${y + 4}h1v1h-1z` : '';
}).join('');

export function StampOverlay({
  config,
  page,
  pageSize,
  rotation,
  onReveal,
}: {
  config: StampOverlayConfig;
  page: HTMLElement | null;
  pageSize?: { widthPt: number; heightPt: number } | null;
  rotation: number;
  onReveal: () => void;
}) {
  const [mount, setMount] = useState<{ page: HTMLElement; node: HTMLDivElement } | null>(null);
  const [suggestion, setSuggestion] = useState<StampSlotSuggestion | null>(null);
  const [query, setQuery] = useState<{ scale: StampPlacement['scale']; manualVersion: number } | null>(
    config.placement ? null : { scale: 'md', manualVersion: 0 },
  );
  const [pending, setPending] = useState(query !== null);
  const [error, setError] = useState('');
  const [placementMode, setPlacementMode] = useState<PlacementMode>(() =>
    config.placement ? 'manual' : 'auto',
  );
  const [helpOpen, setHelpOpen] = useState(false);
  const helpRef = useRef<HTMLDivElement>(null);
  const helpId = useId();
  const hadInitialPlacement = useRef(!!config.placement);
  const modeTouched = useRef(false);
  const current = useRef(config);
  current.current = config;
  const manualVersion = useRef(0);
  const drag = useRef<{ id: number; x: number; y: number; placement: StampPlacement } | null>(null);
  const plane = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!page) return;
    const node = document.createElement('div');
    node.className = 'stamp-overlay-host';
    page.append(node);
    setMount({ page, node });
    // PDF.js resets page children on rotation and some zoom operations.
    const observer = new MutationObserver(() => {
      if (node.parentNode !== page) page.append(node);
    });
    observer.observe(page, { childList: true });
    return () => {
      observer.disconnect();
      node.remove();
    };
  }, [page]);

  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    setPending(true);
    setError('');
    const mode = config.locked ? '&mode=default' : '';
    getJson<StampSlotSuggestion>(`${config.target}/stamp-slot?scale=${query.scale}${mode}`, controller.signal)
      .then((slot) => {
        if (controller.signal.aborted) return;
        setSuggestion(slot);
        if (query.manualVersion === manualVersion.current)
          current.current.onPlacementChange?.({ x: slot.x, y: slot.y, scale: slot.scale });
      })
      .catch((err: Error) => {
        if (!controller.signal.aborted) setError(err.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setPending(false);
      });
    return () => controller.abort();
  }, [config.target, config.locked, query]);

  const editable = !!config.onPlacementChange;
  const w = suggestion?.pageWidthPt ?? pageSize?.widthPt ?? 1;
  const h = suggestion?.pageHeightPt ?? pageSize?.heightPt ?? 1;
  const hasPosition = !!suggestion || (!!pageSize && !!config.placement);

  useEffect(() => {
    if (!hadInitialPlacement.current || modeTouched.current || !config.placement || !pageSize) return;
    setPlacementMode(detectPlacementMode(config.placement, pageSize.widthPt, pageSize.heightPt));
  }, [config.placement, pageSize]);

  const canDrag = editable && placementMode === 'manual';
  useEffect(() => {
    if (!canDrag) setHelpOpen(false);
  }, [canDrag]);
  useEffect(() => {
    if (!helpOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!helpRef.current?.contains(e.target as Node)) setHelpOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setHelpOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [helpOpen]);
  const position = clampStampPlacement(config.placement ?? suggestion ?? { x: 0, y: 1, scale: 'md' }, w, h);
  const { widthPt, heightPt } = computeStampDimensions(w, h, position.scale);
  const change = (value: StampPlacement) => {
    manualVersion.current += 1;
    config.onPlacementChange?.(clampStampPlacement(value, w, h));
  };
  const quarter = rotation === 90 || rotation === 270;
  const find = (scale: StampScale = position.scale) => {
    onReveal();
    setQuery({ scale, manualVersion: manualVersion.current });
  };
  const lockedLabel = config.locked ? 'Posisi QR stamp (terkunci)' : 'Pratinjau posisi QR';
  const showControls = editable || pending || !!error;
  return (
    <>
      {showControls && (
        <div className="stamp-overlay-controls" role="group" aria-label="Penempatan QR stamp">
          {editable && (
            <>
              <label>
                <span>Ukuran QR</span>
                <Select
                  aria-label="Ukuran QR stamp"
                  searchable={false}
                  disabled={!hasPosition}
                  value={position.scale}
                  onChange={(e) => {
                    const nextScale = e.target.value as StampScale;
                    onReveal();
                    if (placementMode === 'auto') {
                      find(nextScale);
                    } else if (placementMode !== 'manual') {
                      const anchor = anchors[placementMode];
                      change({ x: anchor.x, y: anchor.y, scale: nextScale });
                    } else {
                      change({ ...position, scale: nextScale });
                    }
                  }}
                >
                  {stampScales.map((scale) => (
                    <option key={scale} value={scale}>
                      {scaleNames[scale]}
                    </option>
                  ))}
                </Select>
              </label>
              <label>
                <span>Posisi</span>
                <Select
                  aria-label="Posisi QR stamp"
                  value={placementMode}
                  searchable={false}
                  disabled={!hasPosition || pending}
                  onChange={(e) => {
                    const nextMode = e.target.value as PlacementMode;
                    modeTouched.current = true;
                    setPlacementMode(nextMode);
                    onReveal();
                    if (nextMode === 'auto') {
                      find(position.scale);
                    } else if (nextMode !== 'manual') {
                      const anchor = anchors[nextMode];
                      change({ x: anchor.x, y: anchor.y, scale: position.scale });
                    }
                  }}
                >
                  <option value="auto">Auto</option>
                  {anchorKeys.map((key) => (
                    <option key={key} value={key}>
                      {anchors[key].label}
                    </option>
                  ))}
                  <option value="manual">Atur Manual</option>
                </Select>
              </label>
              {canDrag && (
                <div ref={helpRef} className="stamp-overlay-help">
                  <button
                    type="button"
                    className="icon-button ghost stamp-help-trigger"
                    aria-label="Panduan penempatan QR stamp"
                    aria-expanded={helpOpen}
                    aria-describedby={helpId}
                    onClick={() => setHelpOpen((v) => !v)}
                  >
                    <Icon name="info" />
                  </button>
                  <div
                    id={helpId}
                    role="tooltip"
                    className="stamp-help-popover"
                    data-open={helpOpen ? 'true' : undefined}
                  >
                    {MANUAL_HINT}
                  </div>
                </div>
              )}
            </>
          )}
          {pending && <span role="status">Memuat posisi QR stamp…</span>}
          {error && (
            <span role="alert" className="error-text">
              {error}
            </span>
          )}
        </div>
      )}
      {page &&
        mount?.page === page &&
        hasPosition &&
        createPortal(
          <div
            ref={plane}
            className="stamp-overlay-plane"
            style={{
              width: quarter ? `${(w / h) * 100}%` : '100%',
              height: quarter ? `${(h / w) * 100}%` : '100%',
              transform: transforms[rotation],
            }}
          >
            <div
              className="stamp-overlay-box"
              data-editable={canDrag || undefined}
              aria-label={canDrag ? 'Geser posisi QR stamp dengan tombol panah' : lockedLabel}
              role={canDrag ? 'group' : 'img'}
              tabIndex={canDrag ? 0 : undefined}
              style={{
                left: `${position.x * 100}%`,
                top: `${position.y * 100}%`,
                width: `${(widthPt / w) * 100}%`,
                height: `${(heightPt / h) * 100}%`,
              }}
              onKeyDown={(e) => {
                const dx = Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft');
                const dy = Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp');
                if (!canDrag || (!dx && !dy)) return;
                e.preventDefault();
                e.stopPropagation();
                const step = e.shiftKey ? 0.05 : 0.01;
                const delta = toSheet(dx * step, dy * step, rotation);
                change({ ...position, x: position.x + delta.x, y: position.y + delta.y });
              }}
              onPointerDown={(e) => {
                if (!canDrag || !e.isPrimary || e.button !== 0) return;
                e.stopPropagation();
                e.currentTarget.setPointerCapture(e.pointerId);
                drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, placement: position };
              }}
              onPointerMove={(e) => {
                const start = drag.current;
                const rect = plane.current?.getBoundingClientRect();
                if (!start || start.id !== e.pointerId || !rect?.width || !rect.height) return;
                e.stopPropagation();
                const delta = toSheet(
                  (e.clientX - start.x) / rect.width,
                  (e.clientY - start.y) / rect.height,
                  rotation,
                );
                change({
                  ...start.placement,
                  x: start.placement.x + delta.x,
                  y: start.placement.y + delta.y,
                });
              }}
              onLostPointerCapture={() => {
                drag.current = null;
              }}
            >
              <svg viewBox="0 0 176 64" aria-hidden="true" className="stamp-overlay-art">
                <g transform="translate(5.12 5.12) scale(1.629)">
                  <path d={previewQr} shapeRendering="crispEdges" />
                </g>
                <text x="65.28" y="10.24" fontWeight="bold" fontSize="6.272">
                  Released by
                </text>
                <text x="65.28" y="18.56" fontSize="7.68">
                  {config.approvedBy?.slice(0, 26) || 'Pengesah akhir'}
                </text>
                <text x="65.28" y="28.48" fontWeight="bold" fontSize="6.272">
                  Released
                </text>
                <text x="65.28" y="36.8" fontSize="7.68">
                  Saat rilis (WIB)
                </text>
                <text x="65.28" y="46.72" fontWeight="bold" fontSize="6.272">
                  Status
                </text>
                <text x="65.28" y="55.04" fontSize="7.68">{`Released · Rev ${config.revisionNo}`}</text>
              </svg>
            </div>
          </div>,
          mount.node,
        )}
    </>
  );
}
