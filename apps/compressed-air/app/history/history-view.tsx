'use client';
// History bacaan terverifikasi + export XLSX (PRD §11.1, CAS-HI-001).
import { useEffect, useState } from 'react';
import { casKindLabels, casStatusLabels, wibDate } from '@plant/contracts';
import { EmptyState, Input, Select, TableSkeleton } from '@plant/ui';
import type { HistoryPage } from '@plant/compressed-air-core';
import { formatWib, getJson } from '../client-api';
import {
  ErrorNotice,
  ExportMenu,
  FilterBar,
  ReadingValue,
  ReadingValues,
  condensateText,
  fieldLabels,
  formatDay,
  kindColumns,
  stateLabels,
  useApi,
  useUrlState,
} from '../cas-ui';

export type HistoryFilters = {
  from: string;
  to: string;
  areaId: string;
  kind: string;
  equipmentId: string;
  status: string;
};
type Unit = { id: string; sec: string; kind: string };
/** Baris yang dirender per langkah: 500 baris sekaligus membuat halaman ponsel setinggi 83.000 px (audit H-01). */
const STEP = 50;

export function HistoryView({
  areas,
  initial,
}: {
  areas: { id: string; label: string }[];
  initial: HistoryFilters;
}) {
  const [filters, setFilters] = useState(initial);
  const [units, setUnits] = useState<Unit[]>([]);
  const [shown, setShown] = useState(STEP);
  useUrlState(filters);
  const q = new URLSearchParams(Object.entries(filters).filter(([, v]) => v));
  const { data, error, busy, reload } = useApi<HistoryPage>('history?' + q);
  useEffect(() => setShown(STEP), [data]);
  useEffect(() => {
    if (!filters.areaId) return setUnits([]);
    getJson<{ items: Unit[] }>('equipment?area=' + filters.areaId)
      .then((r) => setUnits(r.items))
      .catch(() => setUnits([]));
  }, [filters.areaId]);
  const set = (key: keyof HistoryFilters) => (e: { target: { value: string } }) =>
    setFilters((f) => ({
      ...f,
      [key]: e.target.value,
      ...(key === 'areaId' || key === 'kind' ? { equipmentId: '' } : {}),
    }));
  const areaLabel = (id: string) => areas.find((a) => a.id === id)?.label ?? id;
  // Satu jenis dipilih: kolom angka per parameter agar bisa dibandingkan dari atas ke bawah (audit H-02).
  const columns = filters.kind ? kindColumns[filters.kind] : null;
  const today = wibDate();
  return (
    <div className="cas-board" aria-busy={busy}>
      <FilterBar
        active={
          Number(!!filters.areaId) +
          Number(!!filters.kind) +
          Number(!!filters.equipmentId) +
          Number(!!filters.status)
        }
        summary={`${formatDay(filters.from)} s.d. ${formatDay(filters.to)} · ${filters.areaId ? areaLabel(filters.areaId) : 'Semua area'}`}
        onReset={() => setFilters((f) => ({ ...f, areaId: '', kind: '', equipmentId: '', status: '' }))}
      >
        <label>
          Dari
          <Input type="date" value={filters.from} max={filters.to} onChange={set('from')} />
        </label>
        <label>
          Sampai
          <Input type="date" value={filters.to} min={filters.from} max={today} onChange={set('to')} />
        </label>
        <label>
          Area
          <Select value={filters.areaId} onChange={set('areaId')}>
            <option value="">Semua area</option>
            {areas.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </Select>
        </label>
        <label>
          Jenis
          <Select searchable={false} value={filters.kind} onChange={set('kind')}>
            <option value="">Semua jenis</option>
            {Object.entries(casKindLabels).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </Select>
        </label>
        {filters.areaId && (
          <label>
            Aset
            <Select value={filters.equipmentId} onChange={set('equipmentId')}>
              <option value="">Semua aset</option>
              {units
                .filter((u) => !filters.kind || u.kind === filters.kind)
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.sec}
                  </option>
                ))}
            </Select>
          </label>
        )}
        <label>
          Status
          <Select searchable={false} value={filters.status} onChange={set('status')}>
            <option value="">Semua status</option>
            {Object.entries(casStatusLabels).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </Select>
        </label>
      </FilterBar>
      <div className="cas-export">
        <ExportMenu
          items={[
            { label: 'Bacaan inspeksi', path: `export/inspections?${q}` },
            { label: 'Breakdown', path: `export/breakdowns?${q}` },
            { label: 'Watchlist', path: `export/watchlist?${q}` },
          ]}
        />
        <p className="fine">
          Ekspor XLSX mengikuti pilihan tanggal, area, jenis, dan aset. Filter Status berlaku untuk bacaan
          inspeksi. Maksimal 366 hari dan 50.000 baris per file.
        </p>
      </div>
      <ErrorNotice error={error} retry={reload} />
      {data && (
        <p className="muted" role="status">
          {data.total.toLocaleString('id-ID')} bacaan terverifikasi {formatDay(data.from)} –{' '}
          {formatDay(data.to)}
          {data.truncated
            ? '. Tabel menampilkan 500 bacaan terbaru. Gunakan Ekspor, lalu pilih Bacaan inspeksi untuk melihat hasil lain dalam batas ekspor.'
            : '.'}
        </p>
      )}
      {!data ? (
        !error && <TableSkeleton rows={8} />
      ) : !data.items.length ? (
        <EmptyState
          title="Tidak ada bacaan"
          description="Tidak ada inspeksi terkirim yang cocok dengan filter ini."
        />
      ) : (
        <div className="scroll-table" tabIndex={0} role="region" aria-label="Riwayat bacaan">
          <table className="audit-table cas-table cas-stack">
            <thead>
              <tr>
                <th scope="col">Aset</th>
                <th scope="col">Status</th>
                <th scope="col">Tanggal</th>
                <th scope="col">Area</th>
                {columns ? (
                  columns.map(([field, unit]) => (
                    <th scope="col" key={field}>
                      {fieldLabels[field]} ({unit})
                    </th>
                  ))
                ) : (
                  <th scope="col">Nilai</th>
                )}
                <th scope="col">Condensate</th>
                <th scope="col">Catatan</th>
                <th scope="col">Dikirim</th>
              </tr>
            </thead>
            <tbody>
              {data.items.slice(0, shown).map((r) => (
                <tr key={r.id}>
                  <td data-label="Aset">
                    <a
                      className="code-text cas-row-open"
                      href={`/compressed-air/equipment/${r.equipmentId}?date=${r.date}`}
                    >
                      {r.sec}
                    </a>
                  </td>
                  <td data-label="Status">{r.status ? (stateLabels[r.status] ?? r.status) : '–'}</td>
                  <td data-label="Tanggal">{formatDay(r.date)}</td>
                  <td data-label="Area">{areaLabel(r.areaId)}</td>
                  {columns ? (
                    columns.map(([field, , whole]) => (
                      <td data-label={fieldLabels[field]} key={field} className="code-text">
                        <ReadingValue
                          value={r[field as keyof typeof r] as string | null}
                          unit=""
                          field={field}
                          over={r.over}
                          whole={whole}
                        />
                      </td>
                    ))
                  ) : (
                    <td data-label="Nilai">
                      <ReadingValues kind={r.kind} r={r} />
                    </td>
                  )}
                  <td data-label="Condensate">{condensateText(r.condensate)}</td>
                  <td data-label="Catatan">{r.remarks || '–'}</td>
                  <td data-label="Dikirim">
                    {formatWib(r.measuredAt)} · {r.submittedByName}
                    {r.revision > 1 ? ` · revisi ${r.revision}` : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && data.items.length > shown && (
        <button type="button" className="secondary" onClick={() => setShown((n) => n + STEP)}>
          Muat lebih banyak ({shown} dari {data.items.length.toLocaleString('id-ID')} ditampilkan)
        </button>
      )}
    </div>
  );
}
