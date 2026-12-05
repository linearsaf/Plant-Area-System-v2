import { pageIdentity } from '@plant/server';
import { PasswordForm } from '../forms';
import { BrandLogo, LogoutButton, ThemeToggle } from '@plant/ui';
export const dynamic = 'force-dynamic';
export default async function ChangePassword() {
  const identity = await pageIdentity('/', true);
  return (
    <main className="narrow">
      <div className="auth-theme">
        <ThemeToggle />
      </div>
      <a href="/" className="password-brand" aria-label="TQ-CMMS — Kembali ke Beranda">
        <BrandLogo />
      </a>
      <section className="panel">
        <p className="eyebrow">Keamanan akun</p>
        <h1>{identity.mustChangePassword ? 'Buat password Anda' : 'Ganti password'}</h1>
        <p>
          {identity.mustChangePassword
            ? 'Ganti password sementara sebelum membuka aplikasi.'
            : 'Gunakan password yang hanya Anda ketahui.'}
        </p>
        <PasswordForm temporary={identity.mustChangePassword} />
      </section>
      <LogoutButton />
    </main>
  );
}
