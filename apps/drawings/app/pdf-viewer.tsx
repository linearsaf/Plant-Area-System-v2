'use client';
import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import type { PdfViewerProps as CoreProps } from './pdf-viewer-core';
import { detectPdfViewerProfile } from './pdf-viewer-profile';

export type PdfViewerProps = CoreProps & {
  /**
   * `/drawings/api/revisions/:id` for revision files. Mobile/touch devices then use the server-side tile
   * viewer; desktop and staged uploads (no tileBaseUrl) always use PDF.js.
   */
  tileBaseUrl?: string | null;
};

function ViewerLoading() {
  return (
    <div className="pdf-frame" aria-busy="true">
      <div className="pdf-toolbar" />
      <div className="pdf-stage">
        <div className="pdf-state" role="status">
          <span className="skeleton pdf-skeleton" />
          <p className="muted">Menyiapkan viewer…</p>
        </div>
      </div>
    </div>
  );
}
// Separate chunks: desktop never downloads the tile viewer, and the tile viewer does not pull in
// pdfjs-dist unless it falls back. PDF.js runs only in the browser (PRD §7).
const Core = dynamic(() => import('./pdf-viewer-core'), { ssr: false, loading: ViewerLoading });
const Tile = dynamic(() => import('./pdf-tile-viewer'), { ssr: false, loading: ViewerLoading });

export function PdfViewer({ tileBaseUrl, ...props }: PdfViewerProps) {
  // Decided after mount: the device profile needs navigator and matchMedia.
  const [mode, setMode] = useState<'pending' | 'tile' | 'pdfjs'>('pending');
  useEffect(() => {
    setMode(tileBaseUrl && detectPdfViewerProfile().isMobile ? 'tile' : 'pdfjs');
  }, [tileBaseUrl]);
  if (mode === 'pending') return <ViewerLoading />;
  if (mode === 'tile' && tileBaseUrl)
    return <Tile {...props} tileBaseUrl={tileBaseUrl} onFallback={() => setMode('pdfjs')} />;
  return <Core {...props} />;
}
