import { notFound } from 'next/navigation';
import { pageIdentity } from '@plant/server';
import { canCas } from '@plant/contracts';
import { Shell, Heading } from '@plant/ui';
import { AuditList } from './audit-list';
export const dynamic = 'force-dynamic';
export default async function Page() {
  const identity = await pageIdentity('/compressed-air/audit');
  if (!canCas(identity, 'audit')) notFound();
  return (
    <Shell identity={identity} active="compressed-air" activePath="/compressed-air/audit">
      <Heading
        eyebrow="Utilities / Compressed Air Supply"
        title="Audit"
        description="Catatan append-only: inspeksi, koreksi, breakdown dan perubahan master beserta pencatatnya."
      />
      <AuditList />
    </Shell>
  );
}
