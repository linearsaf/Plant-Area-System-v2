import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { AppError } from '@plant/contracts';
import { ThemeToggle } from '@plant/ui';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Verifikasi Drawing',
  robots: { index: false, follow: false },
};

interface PublicDrawingVerification {
  status: 'valid' | 'obsolete' | 'void';
  drawingId: string;
  number: string | null;
  title: string | null;
  hac: string;
  otherHacs: string[];
  discipline: string;
  revisionNo: string;
  drawnBy: string;
  releasedAt: string;
  latestRevisionNo: string | null;
  latestReleasedAt: string | null;
  voidedAt: string | null;
  approvals: {
    level: number;
    label: string;
    actorName: string;
    actorRoleLabel: string;
    decidedAt: string;
  }[];
}

async function fetchPublicVerification(token: string): Promise<PublicDrawingVerification | null> {
  if (!/^[A-Za-z0-9_-]{22,64}$/.test(token)) return null;
  const base = (process.env.PLANT_WORKER_URL || process.env.AUTH_INTERNAL_URL || '')
    .trim()
    .replace(/\/+$/, '');
  const serviceToken = (process.env.SERVICE_TOKEN || '').trim();
  if (!base || !serviceToken) {
    throw AppError.technical(503, 'Layanan verifikasi drawing tidak tersedia.', 'WORKER_UNAVAILABLE');
  }
  let response: Response;
  try {
    response = await fetch(`${base}/drawings/internal/verify/${encodeURIComponent(token)}`, {
      headers: {
        'x-plant-service-token': serviceToken,
        accept: 'application/json',
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw AppError.technical(503, 'Layanan verifikasi drawing tidak tersedia.', 'WORKER_UNAVAILABLE');
  }
  if (response.status === 404) return null;
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
    throw new AppError(response.status, body.error || 'Gagal memuat verifikasi drawing.', body.code);
  }
  try {
    return (await response.json()) as PublicDrawingVerification;
  } catch {
    throw AppError.technical(503, 'Layanan verifikasi drawing tidak tersedia.', 'WORKER_UNAVAILABLE');
  }
}

const wib = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta',
  dateStyle: 'medium',
  timeStyle: 'short',
});
const time = (iso: string) => wib.format(new Date(iso));
const labels = {
  valid: 'RELEASED / BERLAKU',
  obsolete: 'OBSOLETE / TIDAK BERLAKU',
  void: 'VOID / DIBATALKAN',
};

export default async function VerifyDrawingPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const data = await fetchPublicVerification(token);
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
