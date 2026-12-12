import { ThemeToggle } from '@plant/ui';

export default function VerifyNotFound() {
  return (
    <div className="verify-page">
      <header className="verify-header">
        <span>
          <strong>TQ-CMMS</strong> · Drawing Control
        </span>
        <ThemeToggle />
      </header>
      <main id="main-content" className="verify-shell">
        <section className="verify-banner" data-status="void">
          <h1>Kode QR Tidak Ditemukan</h1>
          <p>
            Token verifikasi QR tidak valid atau tidak terdaftar di sistem TQ-CMMS. Pastikan Anda memindai
            kode QR dari cetakan Released Drawing yang resmi.
          </p>
        </section>
        <section className="verify-card">
          <h2>Langkah selanjutnya</h2>
          <p className="muted">
            Periksa kembali kode QR pada cetakan dokumen, atau cari nomor drawing langsung melalui Drawing
            Library di TQ-CMMS.
          </p>
          <a className="button secondary verify-link" href="/drawings/library">
            Buka Drawing Library
          </a>
        </section>
      </main>
      <footer className="verify-footer">
        <span>TQ-CMMS · Verifikasi QR Drawing</span>
        <span>Halaman verifikasi publik</span>
      </footer>
    </div>
  );
}
