import { pageIdentity } from '@plant/server';
import { canCas, wibDate } from '@plant/contracts';
import { Shell, Heading } from '@plant/ui';
import { AreaBoard } from './area-board';
export const dynamic = 'force-dynamic';
export default async function Page({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const identity = await pageIdentity('/compressed-air/inspection');
  const { date } = await searchParams;
  return (
    <Shell identity={identity} active="compressed-air" activePath="/compressed-air/inspection">
      <Heading
        eyebrow="Utilities / Compressed Air Supply"
        breadcrumbs={[
          { label: 'Compressed Air Supply', href: '/compressed-air' },
          { label: 'Daily Inspection' },
        ]}
        title="Daily Inspection"
        description="Pilih area untuk mengisi atau melihat inspeksi harian: tekanan PV, kompresor dan air dryer."
      />
      {canCas(identity, 'read') ? (
        <AreaBoard
          initialDate={date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : wibDate()}
          canInspect={canCas(identity, 'inspect')}
        />
      ) : (
        <p className="notice error" role="alert">
          Akses aplikasi belum diberikan.
        </p>
      )}
    </Shell>
  );
}
