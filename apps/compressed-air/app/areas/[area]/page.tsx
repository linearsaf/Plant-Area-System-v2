import { notFound } from 'next/navigation';
import { pageIdentity } from '@plant/server';
import { canCas, canCasArea, casArea, wibDate } from '@plant/contracts';
import { Shell, Heading } from '@plant/ui';
import { AreaView } from './area-view';
export const dynamic = 'force-dynamic';
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ area: string }>;
  searchParams: Promise<{ date?: string }>;
}) {
  const { area } = await params;
  const identity = await pageIdentity(`/compressed-air/areas/${area}`);
  const def = casArea(area);
  // Area di luar grant dijawab seperti tidak ada.
  if (!def || !canCas(identity, 'read') || !canCasArea(identity, area)) notFound();
  const { date } = await searchParams;
  return (
    <Shell identity={identity} active="compressed-air" activePath="/compressed-air">
      <Heading
        eyebrow="Compressed Air Supply / Dashboard"
        title={def.label}
        description="Roster dengan bacaan terakhir, tekanan PV, temuan inspeksi dan trend area ini."
      />
      <AreaView
        areaId={def.id}
        initialDate={date && /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= wibDate() ? date : wibDate()}
      />
    </Shell>
  );
}
