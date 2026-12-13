import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { fetchDirectory, pageIdentity } from '@plant/server';
import { AppError, canDraw } from '@plant/contracts';
import { Shell, Heading, Icon } from '@plant/ui';
import { drawingDetail } from '@plant/drawings-core';
import { ReviewPanel } from '../../../review-panel';
export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Ruang Tinjau',
};

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const identity = await pageIdentity(`/drawings/library/${id}/review`);
  const drawing = canDraw(identity, 'read')
    ? await drawingDetail(identity, id, await fetchDirectory('drawings').catch(() => null)).catch((e) => {
        if (e instanceof AppError && e.status === 404) notFound();
        throw e;
      })
    : null;
  const a = drawing?.workflow.available;
  const allowed = !!drawing?.current && !!a && (a.check || a.approveL1 || a.approveL2);
  return (
    <Shell identity={identity} active="drawings" activePath="/drawings/tasks">
      {drawing && (
        <a className="back-link" href={`/drawings/library/${drawing.id}`}>
          <Icon name="arrow" /> Kembali ke detail
        </a>
      )}
      <Heading
        eyebrow="Ruang tinjau"
        title={drawing ? (drawing.number ?? 'Drawing tanpa nomor') : 'Ruang tinjau'}
        description={drawing?.title ?? ''}
      />
      {allowed && drawing ? (
        <ReviewPanel drawing={drawing} />
      ) : (
        <p className="notice error" role="alert">
          {drawing?.workflow.available.makerBlocked
            ? 'Revisi ini perlu ditinjau oleh orang lain karena Anda adalah pemilik, pembuat, atau pengirimnya.'
            : 'Tidak ada keputusan yang menunggu Anda pada drawing ini.'}
        </p>
      )}
    </Shell>
  );
}
