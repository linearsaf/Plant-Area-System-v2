import { Heading, Dashboard, WorkspaceLink } from '@plant/ui';
import { bagPageIdentity } from './identity';
export const dynamic = 'force-dynamic';
export default async function BagFilter() {
  const identity = await bagPageIdentity('/bag-filter'),
    grant = identity.grants.find((g) => g.appId === 'bag-filter');
  return (
    <>
      {grant ? (
        <Dashboard equipmentCodes={grant.equipment} />
      ) : (
        <>
          <Heading
            eyebrow="Equipment process / Bag Filter"
            breadcrumbs={[{ label: 'Bag Filter' }]}
            title="Bag Filter"
            description="Pantau umur bag dan telusuri penggantian di setiap koordinat."
          />
          <section className="panel">
            <h2>Akses belum diberikan</h2>
            <p>Hubungi admin sistem untuk akses Bag Filter.</p>
          </section>
        </>
      )}
      {grant?.role === 'admin' && (
        <div className="section-title">
          <WorkspaceLink className="badge" href="/bag-filter/audit">
            Lihat audit aplikasi ↗
          </WorkspaceLink>
        </div>
      )}
    </>
  );
}
