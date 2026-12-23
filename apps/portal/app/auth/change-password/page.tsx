import type { Metadata } from 'next';
import { pageIdentity } from '@plant/server';
import { safeReturnTo } from '@plant/contracts';
import { PasswordForm } from '../forms';
import { BrandLogo, LogoutButton, ThemeToggle } from '@plant/ui';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Akun | TQ-CMMS',
};

export default async function ChangePassword({
  searchParams,
}: {
  searchParams: Promise<{ returnTo?: string | string[] }>;
}) {
  const query = await searchParams;
  const returnTo = safeReturnTo(typeof query.returnTo === 'string' ? query.returnTo : '/');
  const identity = await pageIdentity(returnTo, true);
  return (
    <main className="narrow">
      <div className="auth-theme">
        <ThemeToggle />
      </div>
      <a href="/" className="password-brand" aria-label="Kembali ke Beranda TQ-CMMS">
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
        <PasswordForm temporary={identity.mustChangePassword} returnTo={returnTo} />
      </section>
      <LogoutButton />
    </main>
  );
}
