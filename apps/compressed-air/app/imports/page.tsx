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
        title="Impor data"
        description="Data Google Sheets lama masuk lewat staging: unggah CSV, tinjau karantina, lalu commit. Rollback menghapus seluruh hasil batch selama belum dipakai data live."
      />
      <ImportsView />
    </Shell>
  );
}
