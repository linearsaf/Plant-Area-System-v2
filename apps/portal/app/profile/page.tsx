import { casArea } from '@plant/contracts';
import { pageIdentity } from '@plant/server';
import { Shell, Heading, LogoutButton, ThemePreferenceControl } from '@plant/ui';
import { appDisplayName, roleLabelForApp } from '../admin/admin-helpers';
import { ProfileForm } from './profile-form';
export const dynamic = 'force-dynamic';
export default async function Profile() {
  const identity = await pageIdentity('/profile');
  return (
    <Shell identity={identity} active="profile">
      <Heading
        eyebrow="Akun saya"
        breadcrumbs={[{ label: 'Profil & keamanan' }]}
        title="Profil & keamanan"
        description="Informasi profil tidak mengubah hak akses aplikasi."
      />
      <section className="panel">
        <ProfileForm identity={identity} />
      </section>
      <section className="panel">
        <h2>Tampilan</h2>
        <ThemePreferenceControl />
      </section>
      <section className="panel">
        <h2>Keamanan akun</h2>
        <p className="muted">
          Ganti password secara berkala dan keluar saat selesai memakai perangkat bersama.
        </p>
        <div className="inline">
          <a className="badge" href="/auth/change-password">
            Ganti password ↗
          </a>
          <div>
            <LogoutButton />
          </div>
        </div>
      </section>
      <section className="panel">
        <h2>Akses aplikasi</h2>
        {identity.grants.map((grant) => {
          let scope = '';
          if (grant.appId === 'bag-filter') scope = grant.equipment.join(', ');
          if (grant.appId === 'consumables') scope = 'Stok R22 bersama';
          if (grant.appId === 'compressed-air')
            scope =
              grant.areas === 'all'
                ? 'Semua area'
                : grant.areas.map((id) => casArea(id)?.label ?? id).join(', ');
          return (
            <p key={grant.appId}>
              <strong>
                {appDisplayName(grant.appId)} · {roleLabelForApp(grant.appId, grant.role)}
              </strong>
              {scope && (
                <>
                  <br />
                  <span className="muted">{scope}</span>
                </>
              )}
            </p>
          );
        })}
        {!identity.grants.length && <p className="muted">Belum ada akses aplikasi.</p>}
      </section>
    </Shell>
  );
}
