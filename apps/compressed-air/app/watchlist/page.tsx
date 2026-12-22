import { notFound } from 'next/navigation';
import { pageIdentity } from '@plant/server';
import { canCas, casArea, casAreaScope, wibDate } from '@plant/contracts';
import { Shell, Heading } from '@plant/ui';
import { WatchlistView } from './watchlist-view';
export const dynamic = 'force-dynamic';
type Search = { date?: string; areaId?: string; status?: string; id?: string };
export default async function Page({ searchParams }: { searchParams: Promise<Search> }) {
  const identity = await pageIdentity('/compressed-air/watchlist');
  if (!canCas(identity, 'read')) notFound();
  const q = await searchParams;
  const scope = casAreaScope(identity);
  return (
    <Shell identity={identity} active="compressed-air" activePath="/compressed-air/watchlist">
      <Heading
        eyebrow="Utilities / Compressed Air Supply"
        breadcrumbs={[{ label: 'Compressed Air Supply', href: '/compressed-air' }, { label: 'Watchlist' }]}
        title="Watchlist"
        description="Breakdown yang masih aktif, temuan dari inspeksi dan item yang sedang dipantau."
      />
      <WatchlistView
        areas={scope.map((id) => ({ id, label: casArea(id)!.label }))}
        initial={{
          date: q.date && /^\d{4}-\d{2}-\d{2}$/.test(q.date) && q.date <= wibDate() ? q.date : wibDate(),
          areaId: q.areaId && (scope as string[]).includes(q.areaId) ? q.areaId : '',
          status: q.status === 'closed' || q.status === 'all' ? q.status : 'open',
          id: q.id || null,
        }}
      />
    </Shell>
  );
}
