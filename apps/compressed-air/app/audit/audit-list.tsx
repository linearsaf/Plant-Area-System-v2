'use client';
import { useCallback, useEffect, useState } from 'react';
import { casArea } from '@plant/contracts';
import { Button, EmptyState, TableSkeleton } from '@plant/ui';
import { formatWib, getJson } from '../client-api';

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

export function AuditList() {
  const [items, setItems] = useState<Entry[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async (next?: string | null) => {
    setBusy(true);
    setError('');
    try {
      const r = await getJson<{ items: Entry[]; nextCursor: string | null }>(
        'audit' + (next ? '?cursor=' + encodeURIComponent(next) : ''),
      );
      setItems((prev) => (next && prev ? [...prev, ...r.items] : r.items));
      setCursor(r.nextCursor);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  if (error && !items)
    return (
      <p className="notice error" role="alert">
        {error}
      </p>
    );
  if (!items) return <TableSkeleton rows={6} />;
  if (!items.length)
    return <EmptyState title="Belum ada audit" description="Belum ada perubahan tercatat." />;
  return (
    <section className="cas-board" aria-busy={busy}>
      <div className="scroll-table" tabIndex={0} role="region" aria-label="Audit Compressed Air Supply">
        <table className="audit-table cas-table">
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
                <td data-label="Waktu">{formatWib(e.createdAt)}</td>
                <td data-label="Pengguna">{e.actorName}</td>
                <td data-label="Aksi">{labels[e.action] ?? e.action}</td>
                <td data-label="Area">{e.areaId ? (casArea(e.areaId)?.label ?? e.areaId) : '–'}</td>
                <td data-label="Rincian">{summary(e) || '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      {cursor && (
        <Button type="button" className="secondary" busy={busy} onClick={() => void load(cursor)}>
          Muat lebih banyak
        </Button>
      )}
    </section>
  );
}
