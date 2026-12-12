import { ThemeToggle } from '@plant/ui';

export default function NotFound() {
  return (
    <div className="verify-page">
      <header className="verify-header">
        <span>
          <strong>TQ-CMMS</strong> · Drawing Control
        </span>
        <ThemeToggle />
      </header>
      <main id="main-content" className="verify-shell">
        <section className="verify-card">
          <h1>Halaman tidak ditemukan</h1>
          <p className="muted">
            Tautan drawing atau halaman yang Anda buka tidak tersedia, sudah dipindahkan, atau Anda tidak
            memiliki akses.
          </p>
          <a className="button primary verify-link" href="/drawings">
            Kembali ke Drawing Control
          </a>
        </section>
      </main>
      <footer className="verify-footer">
        <span>TQ-CMMS · Drawing Control</span>
      </footer>
    </div>
  );
}
