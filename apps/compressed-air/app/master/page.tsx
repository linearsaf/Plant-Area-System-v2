import { notFound } from 'next/navigation';
import { pageIdentity } from '@plant/server';
import { canCas, casAreaScope, casArea } from '@plant/contracts';
import { Shell } from '@plant/ui';
import { MasterView } from './master-view';
export const dynamic = 'force-dynamic';
export default async function Page({ searchParams }: { searchParams: Promise<{ area?: string }> }) {
  const identity = await pageIdentity('/compressed-air/master');
  if (!canCas(identity, 'manage')) notFound();
  const { area } = await searchParams;
  return (
    <Shell identity={identity} active="compressed-air" activePath="/compressed-air/master">
      <MasterView
        initialArea={area ?? ''}
        areas={casAreaScope(identity).map((id) => ({
          id,
          label: casArea(id)!.label,
          hasDryers: casArea(id)!.dryers.length > 0,
        }))}
      />
    </Shell>
  );
}
