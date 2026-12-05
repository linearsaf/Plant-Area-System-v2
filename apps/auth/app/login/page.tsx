import { safeReturnTo } from '@plant/contracts';
import { LoginForm } from '../forms';
import { BrandLogo, ThemeToggle } from '@plant/ui';
export const dynamic = 'force-dynamic';
export default async function Login({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  return (
    <main className="auth-layout">
      <aside className="auth-story">
        <a className="brand" href="/" aria-label="TQ-CMMS — Kembali ke Beranda">
          <BrandLogo />
        </a>
        <div>
          <p className="eyebrow">Maintenance · Plant Tuban</p>
          <h1>
            Satu akses.
            <br />
            Setiap area kerja.
          </h1>
          <p>Masuk untuk membuka aplikasi maintenance sesuai tanggung jawab Anda.</p>
          <div className="auth-lines" aria-hidden="true" />
        </div>
        <small>TQ-CMMS / Plant Tuban</small>
      </aside>
      <section className="auth-form">
        <div className="auth-form-header">
          <a className="auth-brand" href="/" aria-label="TQ-CMMS — Kembali ke Beranda">
            <BrandLogo />
          </a>
          <ThemeToggle />
        </div>
        <p className="eyebrow">Selamat datang</p>
        <h2>Masuk ke TQ-CMMS</h2>
        <p className="muted">Gunakan akun yang diberikan oleh admin.</p>
        {query.changed === '1' && (
          <p className="notice" role="status">
            Password diperbarui. Silakan masuk kembali.
          </p>
        )}
        <LoginForm returnTo={safeReturnTo(typeof query.returnTo === 'string' ? query.returnTo : '/')} />
        <p className="fine">Lupa password? Hubungi admin sistem untuk reset akun.</p>
      </section>
    </main>
  );
}
