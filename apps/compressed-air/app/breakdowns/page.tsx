import { pageIdentity } from '@plant/server';
import { canCas, casAreaScope, casArea } from '@plant/contracts';
import { Shell, Heading } from '@plant/ui';
import { BreakdownList } from './breakdown-list';
export const dynamic = 'force-dynamic';
type Search = { status?: string; area?: string; kind?: string; from?: string; to?: string; id?: string };
export default async function Page({ searchParams }: { searchParams: Promise<Search> }) {
  const identity = await pageIdentity('/compressed-air/breakdowns');
  const q = await searchParams;
  return (
    <Shell identity={identity} active="compressed-air" activePath="/compressed-air/breakdowns">
      <Heading
        eyebrow="Utilities / Compressed Air Supply"
        breadcrumbs={[{ label: 'Compressed Air Supply', href: '/compressed-air' }, { label: 'Breakdown' }]}
        title="Breakdown"
        description="Event breakdown kompresor dan air dryer: yang masih aktif beserta durasinya, dan riwayat yang sudah Solved."
      />
      {canCas(identity, 'read') ? (
        <BreakdownList
          areas={casAreaScope(identity).map((id) => ({ id, label: casArea(id)!.label }))}
          canProgress={canCas(identity, 'progress')}
          initial={{
            status: q.status || 'active',
            area: q.area || '',
            kind: q.kind || '',
            from: q.from || '',
            to: q.to || '',
          }}
          initialId={q.id || null}
        />
      ) : (
        <p className="notice error" role="alert">
          Akses aplikasi belum diberikan.
        </p>
      )}
    </Shell>
  );
}
