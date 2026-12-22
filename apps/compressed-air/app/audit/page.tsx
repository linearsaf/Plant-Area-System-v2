import { notFound } from 'next/navigation';
import { pageIdentity } from '@plant/server';
import { canCas, casArea, casAreaScope, casAuditGroups } from '@plant/contracts';
import { Shell, Heading } from '@plant/ui';
import { AuditList } from './audit-list';
export const dynamic = 'force-dynamic';
const day = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '');
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ areaId?: string; group?: string; from?: string; to?: string }>;
}) {
  const identity = await pageIdentity('/compressed-air/audit');
  if (!canCas(identity, 'audit')) notFound();
  const q = await searchParams;
  const areas = casAreaScope(identity).map((id) => ({ id, label: casArea(id)!.label }));
  return (
    <Shell identity={identity} active="compressed-air" activePath="/compressed-air/audit">
      <Heading
        eyebrow="Utilities / Compressed Air Supply"
        breadcrumbs={[{ label: 'Compressed Air Supply', href: '/compressed-air' }, { label: 'Audit' }]}
        title="Audit"
        description="Catatan append-only: inspeksi, koreksi, breakdown dan perubahan master beserta pencatatnya."
      />
      <AuditList
        areas={areas}
        initial={{
          areaId: areas.some((a) => a.id === q.areaId) ? q.areaId! : '',
          group: q.group && q.group in casAuditGroups ? q.group : '',
          from: day(q.from),
          to: day(q.to),
        }}
      />
    </Shell>
  );
}
