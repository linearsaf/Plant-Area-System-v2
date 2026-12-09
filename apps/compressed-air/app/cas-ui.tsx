'use client';
// Potongan UI bersama halaman Visibility: muat data, status unit, tekanan PV dan format angka.
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { condensateLabels, type Condensate } from '@plant/contracts';
import type { PlantDashboard } from '@plant/compressed-air-core';
import { Button, Icon, Overlay, Toast } from '@plant/ui';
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
/** Kosakata PV yang sama di semua halaman (Dashboard, inspeksi, area, aset). Sama dengan minimum = memenuhi. */
export const pressureText = (low: boolean) => (low ? 'Di bawah minimum' : 'Memenuhi minimum');
export const condensateText = (v: string | null | undefined) =>
  v ? (condensateLabels[v as Condensate] ?? v) : '–';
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
const shortFormat = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', timeZone: 'UTC' });
export const shortDay = (date: string) => shortFormat.format(new Date(`${date}T00:00:00Z`));
/** Availability bulat: satu unit dari 38 = 2,6 poin, jadi desimal memberi kesan presisi palsu (F-15). */
export const percent = (p: number | null) => (p === null ? 'N/A' : `${fmt(p, 0)}%`);
/** Tekanan dan suhu: minimal 1 desimal agar 6,0 dan 6,45 tetap terbaca apa adanya. */
export const decimal = (v: string | number | null | undefined) =>
  v === null || v === undefined || v === '' || !Number.isFinite(Number(v))
    ? '–'
    : Number(v).toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 3 });
export const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : '±'}${decimal(Math.abs(n))}`;

/**
 * Batang margin terhadap batas: garis nol di tengah, kiri (oranye, hatch) = melewati batas, kanan (lime)
 * = masih di dalam batas. `range` = margin absolut terbesar yang dipakai bersama satu daftar.
 */
export function MarginBar({
  margin,
  range,
  muted,
  wide,
}: {
  margin: number;
  range: number;
  /** Bacaan lama: abu-abu, tanpa hatch. */
  muted?: boolean;
  /** Selebar baris progress-list (14 px), bukan batang mini tabel. */
  wide?: boolean;
}) {
  const width = Math.min(50, (Math.abs(margin) / (range || 1)) * 50);
  return (
    <span
      className={`cas-margin-bar${wide ? ' is-wide' : ''}`}
      data-muted={muted ? '' : undefined}
      aria-hidden="true"
    >
      <i
        className={margin < 0 && !muted ? 'is-under hatched' : margin < 0 ? 'is-under' : undefined}
        style={margin < 0 ? { width: `${width}%`, right: '50%' } : { width: `${width}%`, left: '50%' }}
      />
    </span>
  );
}

type Pressure = NonNullable<PlantDashboard['areas'][number]['pressure']>;
/** PV: nilai terverifikasi terakhir, kondisi vs minimum, waktu dan delta; referensi tanpa tanggal dipisah. */
export function PressureSummary({ pressure, date }: { pressure: Pressure | null; date: string }) {
  if (!pressure) return <p className="muted">Area ini belum memiliki pressure vessel aktif.</p>;
  const r = pressure.reading;
  return (
    <div className="cas-pressure">
      {r ? (
        <span className={`big-number code-text${r.current ? '' : ' muted'}`}>
          {decimal(r.value)} <small>bar</small>
        </span>
      ) : (
        <span className="big-number muted">
          – <small>bar</small>
        </span>
      )}
      <p>
        {r && r.low !== null && (
          <>
            {/* Bacaan lama tidak tampil sebagai kondisi terkini (PRD §11, CAS-WL-004). */}
            <span className={`badge ${!r.current ? 'neutral' : r.low ? 'orange' : 'success'}`}>
              {r.current
                ? pressureText(r.low)
                : `Terakhir ${pressureText(r.low).toLowerCase()} · ${shortDay(r.date)}`}
            </span>{' '}
          </>
        )}
        min {pressure.minimum ? `${decimal(pressure.minimum)} bar` : 'belum ditetapkan'}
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
          Belum ada bacaan PV terkirim. Tekanan rancangan {decimal(pressure.reference)} bar (bukan bacaan).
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

/** Satu tombol Export dengan menu pilihan file, menggantikan deretan tombol export (audit H-03). */
export function ExportMenu({ items }: { items: { label: string; path: string }[] }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const run = async (path: string) => {
    setOpen(false);
    setBusy(true);
    try {
      await download(path);
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="secondary small map-menu-trigger"
        disabled={busy}
        aria-busy={busy}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <Icon name="download" />
        {busy ? 'Mengunduh…' : 'Export'}
        <Icon name="chevron" />
      </button>
      <Overlay open={open} onClose={() => setOpen(false)} title="Export XLSX" kind="menu" anchor={trigger}>
        {items.map((item) => (
          <button key={item.path} type="button" className="menu-item" onClick={() => void run(item.path)}>
            {item.label}
          </button>
        ))}
      </Overlay>
      {message && <Toast message={message} onDismiss={() => setMessage('')} />}
    </>
  );
}

export type Over = { field: string; limit: number }[];
export const fieldLabels: Record<string, string> = {
  outputC: 'Output CX',
  elementOutletC: 'Element Outlet',
  runningHours: 'Running hours',
  pdpC: 'PDP',
  inletC: 'Inlet',
  outletC: 'Outlet',
  pressureBar: 'Tekanan PV',
};
/** Kolom angka per jenis aset untuk tabel yang difilter satu jenis (audit H-02). */
export const kindColumns: Record<string, [field: string, unit: string, whole?: boolean][]> = {
  compressor: [
    ['elementOutletC', '°C'],
    ['outputC', '°C'],
    ['runningHours', 'j', true],
  ],
  dryer: [
    ['pdpC', '°C'],
    ['inletC', '°C'],
    ['outletC', '°C'],
  ],
  vessel: [['pressureBar', 'bar']],
};
type Part = [label: string, field: string, unit: string, whole?: boolean];
/** Nilai utama per jenis aset; `whole` = running hours tanpa desimal. */
export const readingParts: Record<string, Part[]> = {
  compressor: [
    ['Output', 'outputC', '°C'],
    ['Element', 'elementOutletC', '°C'],
    ['RH', 'runningHours', 'j', true],
  ],
  dryer: [
    ['PDP', 'pdpC', '°C'],
    ['Outlet', 'outletC', '°C'],
  ],
  vessel: [['PV', 'pressureBar', 'bar']],
};
/**
 * Satu nilai bacaan; bila melewati threshold yang berlaku: teks oranye plus "batas …" sebagai teks,
 * bukan warna saja (audit X-02). `over` dihitung server dengan threshold pada tanggal bacaan.
 */
export function ReadingValue({
  value,
  unit,
  field,
  over,
  whole,
  label,
}: {
  value: string | null | undefined;
  unit: string;
  field: string;
  over?: Over;
  whole?: boolean;
  label?: string;
}) {
  if (value === null || value === undefined || value === '') return <span className="muted">–</span>;
  const hit = over?.find((o) => o.field === field);
  const text = `${label ? `${label} ` : ''}${whole ? fmt(value, 1) : decimal(value)} ${unit}`;
  return hit ? (
    <span className="cas-over">
      {text} <small>batas {decimal(hit.limit)}</small>
      <span className="sr-only"> melewati batas</span>
    </span>
  ) : (
    <span>{text}</span>
  );
}
/** Nilai utama satu bacaan dipisah titik tengah; isian kosong (mis. unit Standby) tidak ditampilkan. */
export function ReadingValues({ kind, r }: { kind: string; r: Record<string, unknown> & { over?: Over } }) {
  const shown = (readingParts[kind] ?? []).filter(
    ([, f]) => r[f] !== null && r[f] !== undefined && r[f] !== '',
  );
  if (!shown.length) return <span className="muted">–</span>;
  return (
    <span className="cas-values">
      {shown.map(([label, field, unit, whole], i) => (
        <span key={field}>
          {i > 0 && ' · '}
          <ReadingValue
            label={label}
            value={r[field] as string}
            unit={unit}
            field={field}
            over={r.over}
            whole={whole}
          />
        </span>
      ))}
    </span>
  );
}

const phone = '(max-width: 639px)';
/** Lebar ponsel (< 640 px, aturan host). Server dan render pertama selalu desktop agar hidrasi cocok. */
export function usePhone() {
  return useSyncExternalStore(
    (notify) => {
      const query = matchMedia(phone);
      query.addEventListener('change', notify);
      return () => query.removeEventListener('change', notify);
    },
    () => matchMedia(phone).matches,
    () => false,
  );
}
/**
 * Filter halaman (audit X-06): sebaris di desktop; di ponsel satu tombol "Filter · N aktif" yang membuka
 * sheet, agar data tidak terdorong ke layar kedua. Filter tetap berlaku seketika, seperti di desktop.
 */
export function FilterBar({
  active,
  summary,
  onReset,
  children,
  actions,
}: {
  /** Jumlah filter yang tidak bernilai bawaan. */
  active: number;
  /** Ringkasan filter aktif untuk baris ponsel, mis. "Aktif · RMK1 Process". */
  summary?: string;
  onReset?: () => void;
  children: ReactNode;
  /** Aksi yang selalu tampil di baris (mis. "Tambah item"). */
  actions?: ReactNode;
}) {
  const isPhone = usePhone();
  const [open, setOpen] = useState(false);
  if (!isPhone)
    return (
      <div className="cas-toolbar cas-filters">
        {children}
        {actions}
      </div>
    );
  return (
    <div className="cas-filter-bar">
      <button type="button" className="secondary" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Icon name="filter" />
        {active ? `Filter · ${active} aktif` : 'Filter'}
      </button>
      {summary && <small className="muted">{summary}</small>}
      {actions}
      <Overlay open={open} onClose={() => setOpen(false)} title="Filter" kind="sheet">
        <div className="form-stack cas-filter-sheet">
          {children}
          <div className="form-actions">
            {onReset && active > 0 && (
              <button type="button" className="ghost" onClick={onReset}>
                Atur ulang
              </button>
            )}
            <button type="button" className="primary" onClick={() => setOpen(false)}>
              Selesai
            </button>
          </div>
        </div>
      </Overlay>
    </div>
  );
}
