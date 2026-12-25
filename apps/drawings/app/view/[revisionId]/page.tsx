import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { fetchWorkerJson, pageIdentity } from '@plant/server';
import { AppError, canDraw, type RevisionStatus } from '@plant/contracts';
import { Shell, Heading } from '@plant/ui';
import { PdfViewer } from '../../pdf-viewer';
export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Viewer Drawing',
};

interface RevisionContext {
  drawingId: string;
  number: string | null;
  title: string | null;
  revisionNo: string;
  status: RevisionStatus;
  voided: boolean;
  hasFile: boolean;
}

/** Viewer penuh satu revisi. Izin sama dengan endpoint file; watermark untuk revisi belum final. */
export default async function Page({ params }: { params: Promise<{ revisionId: string }> }) {
  const { revisionId } = await params;
  const identity = await pageIdentity(`/drawings/view/${revisionId}`);
  if (!canDraw(identity, 'read')) notFound();
  const context = await fetchWorkerJson<RevisionContext>(
    `/drawings/api/revisions/${encodeURIComponent(revisionId)}/context`,
  ).catch((e) => {
    if (e instanceof AppError && e.status === 404) notFound();
    throw e;
  });
  const final = context.status === 'completed' && !context.voided;
  const url = (intent: string) => `/drawings/api/revisions/${revisionId}/file?intent=${intent}`;
  return (
    <Shell identity={identity} active="drawings" activePath="/drawings/library">
      <Heading
        eyebrow="Drawing Library"
        breadcrumbs={[
          { label: 'Drawing Control', href: '/drawings' },
          { label: 'Drawing Library', href: '/drawings/library' },
          {
            label: context.number || context.title || 'Detail drawing',
            href: `/drawings/library/${context.drawingId}`,
            code: !!context.number,
          },
          { label: `Rev ${context.revisionNo}` },
        ]}
        title={`${context.number ?? 'Drawing'} · Rev ${context.revisionNo}`}
        description={context.title ?? ''}
      />
      <PdfViewer
        url={context.hasFile ? url('view') : null}
        tileBaseUrl={context.hasFile ? `/drawings/api/revisions/${revisionId}` : null}
        title={`${context.number ?? 'Drawing'} Rev ${context.revisionNo}`}
        height="calc(100dvh - 220px)"
        watermark={
          final
            ? undefined
            : context.voided
              ? 'VOID'
              : context.status === 'obsolete'
                ? 'OBSOLETE'
                : context.status === 'cancelled'
                  ? 'DIBATALKAN'
                  : context.status.startsWith('waiting_')
                    ? 'NOT FOR USE'
                    : 'DRAFT'
        }
        downloadUrl={final ? url('download') : undefined}
        printUrl={final ? url('print') : undefined}
      />
    </Shell>
  );
}
