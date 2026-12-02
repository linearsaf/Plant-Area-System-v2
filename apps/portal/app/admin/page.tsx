import { pageIdentity } from '@plant/server';
import { canManageApplicationStatus } from '@plant/contracts';
import { Shell, Heading } from '@plant/ui';
import { AdminConsole } from './admin-console';
export const dynamic = 'force-dynamic';
export default async function Admin() {
  const identity = await pageIdentity('/admin');
  return (
    <Shell identity={identity} active="admin">
      {identity.portalAdmin ? (
        <AdminConsole
          currentUserId={identity.id}
          canManageApplications={canManageApplicationStatus(identity, process.env.APP_STATUS_ADMIN_EMAILS)}
        />
      ) : (
        <>
          <Heading
            eyebrow="ADMINISTRASI"
            title="Pengguna & hak akses"
            description="Kelola akun, peran aplikasi, dan status akses operasional."
          />
          <section className="panel">
            <h2>Akses belum diberikan</h2>
            <p>Halaman ini hanya tersedia untuk admin portal.</p>
          </section>
        </>
      )}
    </Shell>
  );
}
