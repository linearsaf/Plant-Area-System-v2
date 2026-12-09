'use client';
import { useCallback, useEffect, useState } from 'react';
import { casArea, casAuditGroups, type CasAuditGroup } from '@plant/contracts';
import { Button, EmptyState, Input, Select, TableSkeleton } from '@plant/ui';
import { formatWib, getJson } from '../client-api';
import { FilterBar, formatDay, useUrlState } from '../cas-ui';

type Entry = {
  id: string;
  action: string;
  actorName: string;
  targetType: string;
  targetId: string;
  areaId: string | null;
  details: Record<string, unknown>;
  createdAt: string;
};
const labels: Record<string, string> = {
  'inspection.submitted': 'Inspeksi dikirim',
  'inspection.corrected': 'Inspeksi dikoreksi',
  'breakdown.opened': 'Breakdown dibuka',
  'breakdown.solved': 'Breakdown solved',
  'breakdown.progress': 'Progres breakdown',
  'equipment.created': 'Aset ditambahkan',
  'equipment.updated': 'Aset diubah',
  'equipment.retired': 'Aset di-retire',
  'import.staged': 'Impor diunggah',
  'import.committed': 'Impor di-commit',
  'import.rolled_back': 'Impor di-rollback',
  'import.discarded': 'Impor dibuang',
  'mutation.denied': 'Mutasi ditolak',
  'watch.created': 'Item Watchlist dicatat',
  'watch.updated': 'Watchlist diperbarui',
  'watch.closed': 'Item Watchlist ditutup',
  'threshold.created': 'Versi threshold ditambahkan',
  'relationship.created': 'Relasi air dryer dibuat',
  'relationship.ended': 'Relasi air dryer diakhiri',
  'meter_event.created': 'Meter event dicatat',
  'export.created': 'Export XLSX',
};
const summary = (e: Entry) => {
  const d = e.details as {
    sec?: string;
    date?: string;
    reason?: string;
    note?: string;
    after?: { sec?: string };
    filename?: string;
    method?: string;
    path?: string;
  };
  const request = d.method && d.path ? `${d.method} ${d.path}` : null;
  return [d.sec ?? d.after?.sec ?? d.filename ?? request, d.date, d.reason ?? d.note]
    .filter(Boolean)
    .join(' · ');
};

export type AuditFilters = { areaId: string; group: string; from: string; to: string };
const none: AuditFilters = { areaId: '', group: '', from: '', to: '' };

/** Audit dengan filter area, kelompok aksi dan rentang tanggal (audit UX AU-01). */
export function AuditList({
  areas,
  initial,
}: {
  areas: { id: string; label: string }[];
  initial: AuditFilters;
}) {
  const [filters, setFilters] = useState(initial);
  const [items, setItems] = useState<Entry[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useUrlState(filters);
  const load = useCallback(
    async (next?: string | null) => {
      setBusy(true);
      setError('');
      const q = new URLSearchParams(Object.entries(filters).filter(([, v]) => v));
      if (next) q.set('cursor', next);
      try {
        const r = await getJson<{ items: Entry[]; nextCursor: string | null }>('audit?' + q);
        setItems((prev) => (next && prev ? [...prev, ...r.items] : r.items));
        setCursor(r.nextCursor);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [filters],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const set = (key: keyof AuditFilters) => (e: { target: { value: string } }) =>
    setFilters((f) => ({ ...f, [key]: e.target.value }));
  const active = Object.values(filters).filter(Boolean).length;
  const areaLabel = (id: string) => areas.find((a) => a.id === id)?.label ?? id;
  return (
    <section className="cas-board" aria-busy={busy}>
      <FilterBar
        active={active}
        summary={[
          filters.group ? casAuditGroups[filters.group as CasAuditGroup]?.label : 'Semua aksi',
          filters.areaId ? areaLabel(filters.areaId) : 'Semua area',
        ].join(' · ')}
        onReset={() => setFilters(none)}
      >
        <label>
          Kelompok aksi
          <Select searchable={false} value={filters.group} onChange={set('group')}>
            <option value="">Semua aksi</option>
            {Object.entries(casAuditGroups).map(([k, g]) => (
              <option key={k} value={k}>
                {g.label}
              </option>
            ))}
          </Select>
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
          Dari
          <Input type="date" value={filters.from} max={filters.to || undefined} onChange={set('from')} />
        </label>
        <label>
          Sampai
          <Input type="date" value={filters.to} min={filters.from || undefined} onChange={set('to')} />
        </label>
      </FilterBar>
      {error && (
        <p className="notice error" role="alert">
          {error}{' '}
          <button type="button" className="ghost" onClick={() => void load()}>
            Coba lagi
          </button>
        </p>
      )}
      {!items ? (
        !error && <TableSkeleton rows={6} />
      ) : !items.length ? (
        active ? (
          <EmptyState
            title="Tidak ada catatan yang cocok"
            description={`Tidak ada audit untuk filter ini${filters.from || filters.to ? ` (${filters.from ? formatDay(filters.from) : '…'} s.d. ${filters.to ? formatDay(filters.to) : '…'})` : ''}. Ubah atau atur ulang filter.`}
          />
        ) : (
          <EmptyState title="Belum ada audit" description="Belum ada perubahan tercatat." />
        )
      ) : (
        <div className="scroll-table" tabIndex={0} role="region" aria-label="Audit Compressed Air Supply">
          <table className="audit-table cas-table cas-stack">
            <thead>
              <tr>
                <th scope="col">Waktu</th>
                <th scope="col">Pengguna</th>
                <th scope="col">Aksi</th>
                <th scope="col">Area</th>
                <th scope="col">Rincian</th>
              </tr>
            </thead>
            <tbody>
              {items.map((e) => (
                <tr key={e.id}>
                  <td data-label="Tanggal">{formatWib(e.createdAt)}</td>
                  <td data-label="Pengguna">{e.actorName}</td>
                  <td data-label="Aksi">{labels[e.action] ?? e.action}</td>
                  <td data-label="Area">{e.areaId ? (casArea(e.areaId)?.label ?? e.areaId) : '–'}</td>
                  <td data-label="Rincian">{summary(e) || '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {cursor && (
        <Button type="button" className="secondary" busy={busy} onClick={() => void load(cursor)}>
          Muat lebih banyak
        </Button>
      )}
    </section>
  );
}
