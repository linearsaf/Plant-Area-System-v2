import { Heading } from '@plant/ui';
import { hasPermission } from '@plant/contracts';
import { bagPageIdentity } from '../identity';
import AuditList from './list';
export const dynamic = 'force-dynamic';
export default async function Audit() {
  const identity = await bagPageIdentity('/bag-filter/audit');
  return (
    <>
      <Heading
        eyebrow="Bag Filter / Audit"
        breadcrumbs={[{ label: 'Bag Filter', href: '/bag-filter' }, { label: 'Audit' }]}
        title="Jejak pencatatan"
        description="Aktivitas penggantian sesuai cakupan equipment Anda."
      />
      {hasPermission(identity, 'audit') ? (
        <AuditList />
      ) : (
        <section className="panel">
          <h2>Akses belum diberikan</h2>
          <p>Audit aplikasi hanya tersedia untuk admin Bag Filter.</p>
        </section>
      )}
    </>
  );
}
