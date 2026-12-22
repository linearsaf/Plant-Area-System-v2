import { pageIdentity } from '@plant/server';
import { canManageApplicationStatus, isYoloAdmin } from '@plant/contracts';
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
          canUseYolo={isYoloAdmin(identity, process.env.YOLO_ADMIN_EMAILS)}
          canManageApplications={canManageApplicationStatus(identity, {
            yoloAdminEmails: process.env.YOLO_ADMIN_EMAILS,
            allowPortalAdmin: process.env.ALLOW_PORTAL_ADMIN_APP_STATUS,
          })}
        />
      ) : (
        <>
          <Heading
            eyebrow="Administrasi"
            breadcrumbs={[{ label: 'Admin sistem' }]}
            title="Pengguna & hak akses"
            description="Kelola akun, peran aplikasi, dan status akses operasional."
          />
          <section className="panel">
            <h2>Akses belum diberikan</h2>
            <p>Halaman ini hanya tersedia untuk admin sistem.</p>
          </section>
        </>
      )}
    </Shell>
  );
}
