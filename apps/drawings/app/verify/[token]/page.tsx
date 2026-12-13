import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getPublicVerification } from '@plant/drawings-core';
import { ThemeToggle } from '@plant/ui';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Verifikasi Drawing',
  robots: { index: false, follow: false },
};

const wib = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta',
  dateStyle: 'medium',
  timeStyle: 'short',
});
const time = (iso: string) => `${wib.format(new Date(iso))} WIB`;
const labels = {
  valid: 'RELEASED / BERLAKU',
  obsolete: 'OBSOLETE / TIDAK BERLAKU',
  void: 'VOID / DIBATALKAN',
};

export default async function VerifyDrawingPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const data = await getPublicVerification(token);
  if (!data) notFound();
  const fields = [
    ['Drawing No.', data.number ? `${data.number} · Rev ${data.revisionNo}` : `Rev ${data.revisionNo}`],
    ['Drawing Title', data.title],
    ['HAC/SAC', data.hac],
    ...(data.otherHacs.length ? [['HAC/SAC lain', data.otherHacs.join(', ')]] : []),
    ['Discipline', data.discipline],
    ['Drawn by', data.drawnBy],
    ['Waktu rilis', time(data.releasedAt)],
  ];
  return (
    <div className="verify-page">
      <header className="verify-header">
        <span>
          <strong>TQ-CMMS</strong> · Drawing Control
        </span>
        <ThemeToggle />
      </header>
      <main id="main-content" className="verify-shell">
        <section className="verify-banner" data-status={data.status}>
          <h1>{labels[data.status]}</h1>
          {data.status === 'valid' && <p>Dokumen ini adalah Released Drawing yang berlaku saat ini.</p>}
          {data.status === 'obsolete' && (
            <p>
              {data.latestRevisionNo ? (
                <>
                  Revisi ini telah digantikan oleh <strong>Rev {data.latestRevisionNo}</strong>
                  {data.latestReleasedAt ? `, terbit ${time(data.latestReleasedAt)}` : ''}.
                </>
              ) : (
                'Revisi ini sudah tidak berlaku.'
              )}{' '}
              Jangan gunakan cetakan ini untuk pekerjaan.
            </p>
          )}
          {data.status === 'void' && (
            <p>
              {data.voidedAt
                ? `Drawing ini telah dibatalkan (Void) pada ${time(data.voidedAt)}.`
                : 'Drawing ini telah dibatalkan (Void).'}{' '}
              Jangan gunakan cetakan ini untuk pekerjaan.
            </p>
          )}
        </section>
        <section className="verify-card">
          <h2>Identitas Dokumen</h2>
          <dl>
            {fields.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value ?? '–'}</dd>
              </div>
            ))}
          </dl>
        </section>
        <section className="verify-card">
          <h2>Riwayat Persetujuan</h2>
          <ol>
            {data.approvals.map((approval) => (
              <li key={approval.level}>
                <span>
                  <strong>{approval.label}</strong>
                  <small>
                    {approval.actorName} · {approval.actorRoleLabel}
                  </small>
                </span>
                <span>
                  <strong>Disetujui</strong>
                  <time dateTime={approval.decidedAt}>{time(approval.decidedAt)}</time>
                </span>
              </li>
            ))}
          </ol>
        </section>
        {data.status === 'void' ? (
          <a className="button secondary verify-link" href="/drawings/library">
            Cari Drawing aktif di TQ-CMMS
          </a>
        ) : (
          <a className="button primary verify-link" href={`/drawings/library/${data.drawingId}`}>
            Buka Drawing di TQ-CMMS
          </a>
        )}
      </main>
      <footer className="verify-footer">
        <span>TQ-CMMS · Verifikasi QR Drawing</span>
        <span>Halaman verifikasi publik</span>
      </footer>
    </div>
  );
}
