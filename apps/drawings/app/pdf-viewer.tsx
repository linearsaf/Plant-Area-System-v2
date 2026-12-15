'use client';
import dynamic from 'next/dynamic';
import { useState } from 'react';
import type { PdfViewerProps as CoreProps } from './pdf-viewer-core';

export type PdfViewerProps = CoreProps & {
  /** `/drawings/api/revisions/:id` enables server tiles for touch devices and heavy desktop PDFs. */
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
// The tile viewer does not load PDF.js when the renderer can serve the document.
const Core = dynamic(() => import('./pdf-viewer-core'), { ssr: false, loading: ViewerLoading });
const Tile = dynamic(() => import('./pdf-tile-viewer'), { ssr: false, loading: ViewerLoading });

export function PdfViewer({ tileBaseUrl, ...props }: PdfViewerProps) {
  return tileBaseUrl ? (
    <RevisionViewer key={JSON.stringify([tileBaseUrl, props.url])} {...props} tileBaseUrl={tileBaseUrl} />
  ) : (
    <Core {...props} />
  );
}

function RevisionViewer({ tileBaseUrl, ...props }: CoreProps & { tileBaseUrl: string }) {
  const [usePdfJs, setUsePdfJs] = useState(false);
  return usePdfJs ? (
    <Core {...props} />
  ) : (
    <Tile {...props} tileBaseUrl={tileBaseUrl} onUsePdfJs={() => setUsePdfJs(true)} />
  );
}
