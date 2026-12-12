'use client';
import { useEffect, useState } from 'react';
import { EmptyState, Icon, Input } from '@plant/ui';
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

const sentAt = (a: AreaSummary) =>
  a.session?.submittedAt ? formatWib(a.session.submittedAt).replace(/^.*?, /, '') : '';
/** Kata kerja baris sesuai tugas inspector, bukan status data. */
const action = (a: AreaSummary, canInspect: boolean) =>
  a.session?.status === 'submitted'
    ? 'Lihat'
    : a.session?.status === 'draft'
      ? canInspect
        ? 'Lanjutkan draft'
        : 'Lihat'
      : canInspect
        ? 'Isi inspeksi'
        : 'Lihat';
const statusText = (a: AreaSummary) =>
  a.session?.status === 'submitted'
    ? `Terkirim ${sentAt(a)}`.trim()
    : a.session?.status === 'draft'
      ? `Draft · ${a.session.ownerName}`
      : 'Belum diisi';

function AreaRow({ a, date, canInspect }: { a: AreaSummary; date: string; canInspect: boolean }) {
  return (
    <li>
      <a className="cas-work-row" href={`/compressed-air/inspection/${a.id}?date=${date}`}>
        <span className="cas-work-main">
          <strong>{a.label}</strong>
          <small>
            <span className={`badge ${a.session?.status === 'submitted' ? 'success' : 'neutral'}`}>
              {statusText(a)}
            </span>{' '}
            {a.counts.compressor} kompresor ·{' '}
            {a.counts.dryer ? `${a.counts.dryer} air dryer` : 'tanpa air dryer'}
            {a.activeBreakdowns ? (
              <>
                {' · '}
                <strong className="warning-text">{a.activeBreakdowns} breakdown aktif</strong>
              </>
            ) : null}
          </small>
          {a.pressure && (
            <small>
              PV <span className="code-text">{decimal(a.pressure.value)} bar</span> ·{' '}
              <span className={a.pressure.low ? 'warning-text' : undefined}>
                {pressureText(a.pressure.low)}
              </span>{' '}
              (min {decimal(a.minimumBar)} bar)
            </small>
          )}
        </span>
        <span className="cas-work-action">
          {action(a, canInspect)}
          <Icon name="chevron" />
        </span>
      </a>
    </li>
  );
}

/** Daftar kerja satu tanggal (audit I-01): yang perlu diisi di atas, lalu yang sudah terkirim. */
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
  const areas = data?.areas ?? [];
  // Draft dulu (pekerjaan yang sudah dimulai), lalu belum diisi; urutan katalog dalam tiap kelompok.
  const todo = [...areas.filter((a) => a.session?.status === 'draft'), ...areas.filter((a) => !a.session)];
  const done = areas.filter((a) => a.session?.status === 'submitted');
  const share = areas.length ? done.length / areas.length : 0;
  return (
    <section className="cas-board" aria-busy={busy}>
      <div className="cas-toolbar">
        <label>
          Tanggal inspeksi (WIB)
          <Input
            type="date"
            required
            value={date}
            max={data?.today}
            onChange={(e) => e.target.value && setDate(e.target.value)}
          />
        </label>
      </div>
      {error && (
        <div className="notice error" role="alert">
          {error}{' '}
          <button type="button" className="ghost" onClick={() => setAttempt((n) => n + 1)}>
            Coba lagi
          </button>
        </div>
      )}
      {data && !areas.length ? (
        <EmptyState title="Tidak ada area" description="Grant Anda belum mencakup area mana pun." />
      ) : !data ? (
        !error && <span className="skeleton cas-card-skeleton" role="status" aria-label="Memuat area" />
      ) : (
        <>
          <section className="panel cas-progress" aria-label="Progres inspeksi">
            <p role="status">
              <strong className="display-lg code-text">
                {done.length}/{areas.length}
              </strong>{' '}
              area terkirim {date === data.today ? 'hari ini' : `pada ${formatDay(date)}`}
            </p>
            <div
              className="capacity-track"
              role="meter"
              aria-label="Area terkirim"
              aria-valuenow={done.length}
              aria-valuemin={0}
              aria-valuemax={areas.length}
            >
              <span className="hatched" style={{ transform: `scaleX(${share})` }} />
            </div>
          </section>
          {todo.length > 0 && (
            <section className="panel" aria-labelledby="cas-todo">
              <div className="section-head">
                <h2 id="cas-todo">Perlu diisi</h2>
                <span className="badge">{todo.length}</span>
              </div>
              <ul className="cas-work-list">
                {todo.map((a) => (
                  <AreaRow key={a.id} a={a} date={date} canInspect={canInspect} />
                ))}
              </ul>
            </section>
          )}
          {done.length > 0 && (
            <section className="panel" aria-labelledby="cas-done">
              <div className="section-head">
                <h2 id="cas-done">Terkirim</h2>
                <span className="badge">{done.length}</span>
              </div>
              <ul className="cas-work-list">
                {done.map((a) => (
                  <AreaRow key={a.id} a={a} date={date} canInspect={canInspect} />
                ))}
              </ul>
            </section>
          )}
        </>
      )}
      {!canInspect && <p className="fine">Role Anda hanya dapat melihat inspeksi.</p>}
    </section>
  );
}
