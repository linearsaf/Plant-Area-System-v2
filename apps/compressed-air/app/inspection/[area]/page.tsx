import { notFound } from 'next/navigation';
import { pageIdentity } from '@plant/server';
import { canCasArea, casArea, wibDate } from '@plant/contracts';
import { Shell, Heading } from '@plant/ui';
import { InspectionForm } from './inspection-form';
export const dynamic = 'force-dynamic';
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ area: string }>;
  searchParams: Promise<{ date?: string }>;
}) {
  const { area: areaId } = await params;
  const { date } = await searchParams;
  const area = casArea(areaId);
  const identity = await pageIdentity(`/compressed-air/inspection/${areaId}`);
  if (!area || !canCasArea(identity, area.id)) notFound();
  const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : wibDate();
  return (
    <Shell identity={identity} active="compressed-air" activePath="/compressed-air/inspection">
      <nav className="breadcrumbs" aria-label="Lokasi halaman">
        <a href={`/compressed-air/inspection?date=${day}`}>Daily Inspection</a>
        <span aria-hidden="true">/</span>
        <strong aria-current="page">{area.label}</strong>
      </nav>
      <Heading
        eyebrow="Utilities / Compressed Air Supply"
        title={area.label}
        description={`PV ${area.vessel} · ${area.compressors.length} kompresor · ${
          area.dryers.length ? `${area.dryers.length} air dryer` : 'tanpa air dryer'
        }`}
      />
      <InspectionForm areaId={area.id} date={day} userId={identity.id} />
    </Shell>
  );
}
