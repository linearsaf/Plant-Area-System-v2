import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { fetchWorkerJson, pageIdentity } from '@plant/server';
import { AppError, canDraw, type RequestDetail } from '@plant/contracts';
import { Shell, Heading } from '@plant/ui';
import { RequestView } from '../../requests-ui';
export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Detail Drawing Request',
};

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const identity = await pageIdentity(`/drawings/requests/${id}`);
  if (!canDraw(identity, 'read')) notFound();
  const request = await fetchWorkerJson<RequestDetail>(
    `/drawings/api/requests/${encodeURIComponent(id)}`,
  ).catch((e) => {
    if (e instanceof AppError && e.status === 404) notFound();
    throw e;
  });
  return (
    <Shell identity={identity} active="drawings" activePath="/drawings/requests">
      <Heading
        eyebrow="Drawing Request"
        breadcrumbs={[
          { label: 'Drawing Control', href: '/drawings' },
          { label: 'Drawing Request', href: '/drawings/requests' },
          { label: request.number, code: true },
        ]}
        title={request.number}
        description={`HAC/SAC ${request.hac}`}
      >
        {request.status === 'closed' && request.drawing && request.closeReason === 'Drawing terbit' && (
          <a className="button primary" href={`/drawings/library/${request.drawing.id}`}>
            Buka Released Drawing
          </a>
        )}
      </Heading>
      <RequestView request={request} />
    </Shell>
  );
}
