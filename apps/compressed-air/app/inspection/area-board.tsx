'use client';
import { useEffect, useState } from 'react';
import { EmptyState, Input } from '@plant/ui';
import { getJson, formatWib } from '../client-api';
import { decimal, formatDay, pressureText } from '../cas-ui';

export type AreaSummary = {
  id: string;
  label: string;
  line: 1 | 2 | null;
  counts: { compressor: number; dryer: number; vessel: number };
  session: {
    id: string;
    status: 'draft' | 'submitted';
    ownerName: string;
    updatedAt: string;
    submittedAt: string | null;
  } | null;
  pressure: { value: string; measuredAt: string; low: boolean } | null;
  minimumBar: string | null;
  activeBreakdowns: number;
};
type Overview = { date: string; today: string; areas: AreaSummary[] };

const statusText = (a: AreaSummary) =>
  a.session?.status === 'submitted'
    ? `Terkirim ${a.session.submittedAt ? formatWib(a.session.submittedAt).replace(/^.*?, /, '') : ''}`.trim()
    : a.session?.status === 'draft'
      ? `Draft · ${a.session.ownerName}`
      : 'Belum diisi';

/** Sepuluh kartu area untuk satu tanggal: status sesi, PV, breakdown aktif. */
export function AreaBoard({ initialDate, canInspect }: { initialDate: string; canInspect: boolean }) {
  const [date, setDate] = useState(initialDate);
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    setBusy(true);
    setError('');
    getJson<Overview>('areas?date=' + date, abort.signal)
      .then(setData)
      .catch((e) => !abort.signal.aborted && setError(e.message))
      .finally(() => !abort.signal.aborted && setBusy(false));
    const url = new URL(location.href);
    url.searchParams.set('date', date);
    history.replaceState(null, '', url);
    return () => abort.abort();
  }, [date, attempt]);
  const done = data?.areas.filter((a) => a.session?.status === 'submitted').length ?? 0;
  return (
    <section className="cas-board" aria-busy={busy}>
      <div className="cas-toolbar">
        <label>
          Tanggal inspeksi (WIB)
          <Input
            type="date"
            value={date}
            max={data?.today}
            onChange={(e) => e.target.value && setDate(e.target.value)}
          />
        </label>
        {data && (
          <p className="muted" role="status">
            {done} dari {data.areas.length} area sudah dikirim
            {date === data.today ? ' hari ini' : ` pada ${formatDay(date)}`}.
          </p>
        )}
      </div>
      {error && (
        <div className="notice error" role="alert">
          {error}{' '}
          <button type="button" className="ghost" onClick={() => setAttempt((n) => n + 1)}>
            Coba lagi
          </button>
        </div>
      )}
      {data && !data.areas.length ? (
        <EmptyState title="Tidak ada area" description="Grant Anda belum mencakup area mana pun." />
      ) : (
        <div className="equipment-grid cas-area-grid">
          {(data?.areas ?? []).map((a) => (
            <a key={a.id} href={`/compressed-air/inspection/${a.id}?date=${date}`} className="equipment-card">
              <div className="card-top">
                <div>
                  <p className="eyebrow">{statusText(a)}</p>
                  <h2>{a.label}</h2>
                </div>
                <span aria-hidden="true">↗</span>
              </div>
              {a.pressure ? (
                <span className="big-number code-text">
                  {decimal(a.pressure.value)} <small>bar</small>
                </span>
              ) : (
                <span className="big-number muted">
                  – <small>bar</small>
                </span>
              )}
              <p>
                {a.pressure ? (
                  <>
                    <span className={`badge ${a.pressure.low ? 'orange' : 'success'}`}>
                      {pressureText(a.pressure.low)}
                    </span>{' '}
                    min {decimal(a.minimumBar)} bar · {formatWib(a.pressure.measuredAt)}
                  </>
                ) : (
                  <>Belum ada bacaan PV terkirim · min {decimal(a.minimumBar)} bar</>
                )}
              </p>
              <p className="fine">
                {a.counts.compressor} kompresor ·{' '}
                {a.counts.dryer ? `${a.counts.dryer} air dryer` : 'tanpa air dryer'}
                {a.activeBreakdowns ? (
                  <>
                    {' '}
                    · <strong className="warning-text">{a.activeBreakdowns} breakdown aktif</strong>
                  </>
                ) : null}
              </p>
            </a>
          ))}
          {!data &&
            !error &&
            Array.from({ length: 4 }, (_, i) => <span key={i} className="skeleton cas-card-skeleton" />)}
        </div>
      )}
      {!canInspect && <p className="fine">Role Anda hanya dapat melihat inspeksi.</p>}
    </section>
  );
}
