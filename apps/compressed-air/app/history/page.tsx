import { notFound } from 'next/navigation';
import { pageIdentity } from '@plant/server';
import { canCas, casArea, casAreaScope, wibDate } from '@plant/contracts';
import { Shell, Heading } from '@plant/ui';
import { HistoryView } from './history-view';
export const dynamic = 'force-dynamic';
type Search = Partial<Record<'from' | 'to' | 'areaId' | 'kind' | 'equipmentId' | 'status', string>>;
const isDate = (v?: string) => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);
export default async function Page({ searchParams }: { searchParams: Promise<Search> }) {
  const identity = await pageIdentity('/compressed-air/history');
  if (!canCas(identity, 'read')) notFound();
  const q = await searchParams;
  const scope = casAreaScope(identity);
  const today = wibDate();
  return (
    <Shell identity={identity} active="compressed-air" activePath="/compressed-air/history">
      <Heading
        eyebrow="Utilities / Compressed Air Supply"
        breadcrumbs={[{ label: 'Compressed Air Supply', href: '/compressed-air' }, { label: 'Riwayat' }]}
        title="Riwayat"
        description="Bacaan dari inspeksi yang sudah dikirim (revisi terkini), dengan filter dan export XLSX."
      />
      <HistoryView
        areas={scope.map((id) => ({ id, label: casArea(id)!.label }))}
        initial={{
          from: isDate(q.from) ? q.from! : wibDate(Date.now() - 29 * 86_400_000),
          to: isDate(q.to) && q.to! <= today ? q.to! : today,
          areaId: q.areaId && (scope as string[]).includes(q.areaId) ? q.areaId : '',
          kind: q.kind ?? '',
          equipmentId: q.equipmentId ?? '',
          status: q.status ?? '',
        }}
      />
    </Shell>
  );
}
