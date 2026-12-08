'use client';
// Potongan UI bersama halaman Visibility: muat data, status unit, tekanan PV dan format angka.
import { useEffect, useState } from 'react';
import type { PlantDashboard } from '@plant/compressed-air-core';
import { Button, Toast } from '@plant/ui';
import { download, formatWib, getJson } from './client-api';

/** GET JSON yang dibatalkan saat path berubah; `reload` memuat ulang path yang sama. */
export function useApi<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!path) return;
    const abort = new AbortController();
    setBusy(true);
    setError('');
    getJson<T>(path, abort.signal)
      .then(setData)
      .catch((e) => !abort.signal.aborted && setError(e.message))
      .finally(() => !abort.signal.aborted && setBusy(false));
    return () => abort.abort();
  }, [path, attempt]);
  return { data, error, busy, reload: () => setAttempt((n) => n + 1) };
}

export function ErrorNotice({ error, retry }: { error: string; retry?: () => void }) {
  if (!error) return null;
  return (
    <div className="notice error" role="alert">
      {error}{' '}
      {retry && (
        <button type="button" className="ghost" onClick={retry}>
          Coba lagi
        </button>
      )}
    </div>
  );
}

/** Menyimpan filter halaman di URL tanpa menambah riwayat. */
export function useUrlState(values: Record<string, string>) {
  const key = JSON.stringify(values);
  useEffect(() => {
    const url = new URL(location.href);
    for (const [k, v] of Object.entries(values)) {
      if (v) url.searchParams.set(k, v);
      else url.searchParams.delete(k);
    }
    history.replaceState(null, '', url);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}

export const stateLabels: Record<string, string> = {
  load: 'Load',
  unload: 'Unload',
  standby: 'Standby',
  'no-load': 'No Load',
  breakdown: 'Breakdown',
  unknown: 'Unknown',
};
/** Status unit selalu teks + warna badge; Unknown = belum ada inspeksi terkirim pada tanggal itu. */
export function StateBadge({ state }: { state: string | null }) {
  const s = state ?? 'unknown';
  const tone = s === 'load' || s === 'standby' ? 'success' : s === 'breakdown' ? 'orange' : 'neutral';
  return <span className={`badge ${tone}`}>{stateLabels[s] ?? s}</span>;
}

export const fmt = (v: string | number | null | undefined, digits = 2) =>
  v === null || v === undefined || v === '' || !Number.isFinite(Number(v))
    ? '–'
    : Number(v).toLocaleString('id-ID', { maximumFractionDigits: digits });
const dayFormat = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeZone: 'UTC' });
export const formatDay = (date: string) => dayFormat.format(new Date(`${date}T00:00:00Z`));
export const percent = (p: number | null) => (p === null ? 'N/A' : `${fmt(p, 2)}%`);
const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : '±'}${fmt(Math.abs(n), 3)}`;

type Pressure = NonNullable<PlantDashboard['areas'][number]['pressure']>;
/** PV: nilai terverifikasi terakhir, kondisi vs minimum, waktu dan delta; referensi tanpa tanggal dipisah. */
export function PressureSummary({ pressure, date }: { pressure: Pressure | null; date: string }) {
  if (!pressure) return <p className="muted">Area ini belum memiliki pressure vessel aktif.</p>;
  const r = pressure.reading;
  return (
    <div className="cas-pressure">
      {r ? (
        <span className="big-number code-text">
          {fmt(r.value, 3)} <small>bar</small>
        </span>
      ) : (
        <span className="big-number muted">
          – <small>bar</small>
        </span>
      )}
      <p>
        {r && r.low !== null && (
          <>
            <span className={`badge ${r.low ? 'orange' : 'success'}`}>
              {r.low ? 'LOW' : 'AT/ABOVE MIN'}
            </span>{' '}
          </>
        )}
        min {pressure.minimum ? `${fmt(pressure.minimum, 3)} bar` : 'belum ditetapkan'}
        {r && r.margin !== null ? ` · margin ${signed(r.margin)} bar` : ''}
      </p>
      {r ? (
        <p className="fine">
          {r.current
            ? formatWib(r.measuredAt)
            : `Bacaan terakhir ${formatDay(r.date)} (bukan ${formatDay(date)})`}
          {r.previous ? ` · ${signed(r.previous.delta)} bar dari ${formatDay(r.previous.date)}` : ''}
        </p>
      ) : (
        <p className="fine">
          Belum ada bacaan PV terkirim. Referensi PRD {fmt(pressure.reference, 3)} bar (tanpa tanggal, bukan
          bacaan).
        </p>
      )}
    </div>
  );
}

/** Tombol export XLSX; pesan galat server (rentang/baris terlalu besar) tampil sebagai toast. */
export function ExportButton({ path, label = 'Export XLSX' }: { path: string; label?: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  return (
    <>
      <Button
        type="button"
        className="secondary small"
        busy={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await download(path);
          } catch (e) {
            setMessage((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {label}
      </Button>
      {message && <Toast message={message} onDismiss={() => setMessage('')} />}
    </>
  );
}
