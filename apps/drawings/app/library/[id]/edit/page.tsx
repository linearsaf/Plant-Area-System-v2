import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { drawingsMaxPdfMb, fetchWorkerJson, pageIdentity } from '@plant/server';
import {
  AppError,
  canDraw,
  editableRevisionStatuses,
  type DrawingDetail,
  type DrawingsMasters,
} from '@plant/contracts';
import { Shell, Heading } from '@plant/ui';
import { DrawingForm } from '../../../drawing-form';
export const dynamic = 'force-dynamic';
export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ correct?: string }>;
}): Promise<Metadata> {
  return { title: (await searchParams).correct === '1' ? 'Koreksi metadata' : 'Edit draft' };
}

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ correct?: string }>;
}) {
  const { id } = await params;
  const correctRequested = (await searchParams).correct === '1';
  const identity = await pageIdentity(`/drawings/library/${id}/edit`);
  const drawing = canDraw(identity, 'read')
    ? await fetchWorkerJson<DrawingDetail>(`/drawings/api/drawings/${encodeURIComponent(id)}`).catch((e) => {
        if (e instanceof AppError && e.status === 404) notFound();
        throw e;
      })
    : null;
  const p = drawing?.permissions;
  const released = !!drawing?.released;
  const revisionEditable =
    !!p?.edit &&
    !!drawing?.current &&
    drawing.current.id !== drawing.released?.id &&
    editableRevisionStatuses.includes(drawing.current.status);
  const metadataEditable = !!p?.edit && !released;
  const correction = !!p?.correct && (correctRequested || !revisionEditable);
  const allowed = !!drawing && (metadataEditable || revisionEditable || correction);
  return (
    <Shell identity={identity} active="drawings" activePath="/drawings/library">
      <Heading
        eyebrow="Drawing Library"
        breadcrumbs={[
          { label: 'Drawing Control', href: '/drawings' },
          { label: 'Drawing Library', href: '/drawings/library' },
          ...(drawing
            ? [
                {
                  label: drawing.number || drawing.title || 'Detail drawing',
                  href: `/drawings/library/${id}`,
                  code: !!drawing.number,
                },
              ]
            : []),
          { label: correction && !revisionEditable ? 'Koreksi metadata' : 'Edit draft' },
        ]}
        title={correction && !revisionEditable ? 'Koreksi metadata' : 'Edit draft'}
        description={
          correction
            ? 'Metadata Released Drawing hanya dapat dikoreksi Admin dengan alasan. Perubahan tercatat pada audit.'
            : 'Lengkapi data dan file drawing. Perubahan tercatat pada jejak aktivitas.'
        }
      />
      {!allowed || !drawing ? (
        <p className="notice error" role="alert">
          Drawing ini tidak dapat diedit oleh Anda pada status sekarang.
        </p>
      ) : (
        <DrawingForm
          mode="edit"
          drawing={drawing}
          masters={await fetchWorkerJson<DrawingsMasters>('/drawings/api/masters')}
          maxMb={drawingsMaxPdfMb()}
          actor={{ id: identity.id, name: identity.name }}
          metadataEditable={metadataEditable}
          revisionEditable={revisionEditable}
          correction={correction && released}
        />
      )}
    </Shell>
  );
}
