import { notFound } from 'next/navigation';
import { pageIdentity } from '@plant/server';
import { canCas, casAreaScope, casArea } from '@plant/contracts';
import { Shell, Heading } from '@plant/ui';
import { MasterList } from './master-list';
export const dynamic = 'force-dynamic';
export default async function Page() {
  const identity = await pageIdentity('/compressed-air/master');
  if (!canCas(identity, 'manage')) notFound();
  return (
    <Shell identity={identity} active="compressed-air" activePath="/compressed-air/master">
      <Heading
        eyebrow="Utilities / Compressed Air Supply"
        title="Master aset"
        description="Kompresor, air dryer dan pressure vessel per area. Aset tidak dihapus; retire mengeluarkannya dari roster mulai tanggal itu."
      />
      <MasterList areas={casAreaScope(identity).map((id) => ({ id, label: casArea(id)!.label }))} />
    </Shell>
  );
}
