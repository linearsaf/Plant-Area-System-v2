import type { Metadata } from 'next';
import { safeReturnTo } from '@plant/contracts';
import { LoginForm } from '../forms';
import { BrandLogo, ThemeToggle } from '@plant/ui';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Akun | TQ-CMMS',
};

export default async function Login({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  return (
    <main className="auth-layout">
      <aside className="auth-story">
        <a className="brand" href="/" aria-label="Kembali ke Beranda TQ-CMMS">
          <BrandLogo />
        </a>
        <div>
          <h1>Aplikasi maintenance Plant Tuban</h1>
          <div className="auth-lines" aria-hidden="true" />
        </div>
        <small>TQ-CMMS / Plant Tuban</small>
      </aside>
      <section className="auth-form">
        <div className="auth-form-header">
          <a className="auth-brand" href="/" aria-label="Kembali ke Beranda TQ-CMMS">
            <BrandLogo />
          </a>
          <ThemeToggle />
        </div>
        <h2>Masuk ke TQ-CMMS</h2>
        <p className="muted">Gunakan akun dari admin untuk membuka aplikasi yang tersedia bagi Anda.</p>
        {query.changed === '1' && (
          <p className="notice" role="status">
            Password diperbarui. Silakan masuk kembali.
          </p>
        )}
        <LoginForm returnTo={safeReturnTo(typeof query.returnTo === 'string' ? query.returnTo : '/')} />
        <p className="fine">Lupa password? Hubungi admin sistem untuk meminta password sementara.</p>
      </section>
    </main>
  );
}
