import { notFound } from 'next/navigation';
import { pageIdentity } from '@plant/server';
import { canCas } from '@plant/contracts';
import { Shell, Heading } from '@plant/ui';
import { ImportsView } from './imports-view';
export const dynamic = 'force-dynamic';
export default async function Page() {
  const identity = await pageIdentity('/compressed-air/imports');
  if (!canCas(identity, 'manage')) notFound();
  return (
    <Shell identity={identity} active="compressed-air" activePath="/compressed-air/imports">
      <Heading
        eyebrow="Utilities / Compressed Air Supply"
        breadcrumbs={[{ label: 'Compressed Air Supply', href: '/compressed-air' }, { label: 'Impor data' }]}
        title="Impor data"
        description="Unggah CSV dari Google Sheets, tinjau baris karantina, lalu impor. Hasil impor bisa dibatalkan selama data operasional belum bergantung padanya."
      />
      <ImportsView />
    </Shell>
  );
}
