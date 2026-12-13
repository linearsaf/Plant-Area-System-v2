'use client';
import { useEffect, useState } from 'react';
import { Button, EmptyState, TableSkeleton } from '@plant/ui';
import { actionLabels } from './action-labels';
import { formatWib, getJson } from './client-api';

type Item = {
  id: string;
  action: string;
  actor: { name: string };
  targetType: string;
  targetId: string;
  drawingId: string | null;
  details: Record<string, unknown>;
  createdAt: string;
};
type Page = { items: Item[]; nextCursor: string | null };

const targetLabels: Record<string, string> = {
  drawing: 'Drawing',
  revision: 'Revisi',
  request: 'Drawing Request',
  file: 'File',
  discipline: 'Discipline',
};

const detailKeyLabels: Record<string, string> = {
  requestNumber: 'No. Request',
  number: 'Drawing No.',
  revisionNo: 'Rev',
  hac: 'HAC/SAC',
  reason: 'Alasan',
  note: 'Catatan',
  kind: 'Jenis',
  fileName: 'File',
  name: 'Nama',
  active: 'Aktif',
  decision: 'Keputusan',
  drafterId: 'Drafter',
  ownerId: 'Owner',
  cycle: 'Siklus',
};

function summarizeDetails(details: Record<string, unknown>): string {
  const entries = Object.entries(details).filter(
    ([, value]) => value !== null && value !== undefined && value !== '',
  );
  if (!entries.length) return '–';
  return entries
    .map(([key, value]) => {
      const label = detailKeyLabels[key] ?? key;
      const formatted =
        typeof value === 'boolean'
          ? value
            ? 'Ya'
            : 'Tidak'
          : typeof value === 'object'
            ? JSON.stringify(value)
            : String(value);
      return `${label}: ${formatted}`;
    })
    .join(' · ')
    .slice(0, 240);
}

export function AuditList() {
  const [items, setItems] = useState<Item[]>([]),
    [cursor, setCursor] = useState<string | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState('');
  const load = async (next: string | null) => {
    setLoading(true);
    setError('');
    try {
      const d = await getJson<Page>('audit' + (next ? '?cursor=' + encodeURIComponent(next) : ''));
      setItems((v) => (next ? [...v, ...d.items] : d.items));
      setCursor(d.nextCursor);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load(null);
  }, []);
  return (
    <section className="panel">
      {error && (
        <div className="notice error" role="alert">
          <p>{error}</p>
          {!items.length && (
            <Button type="button" className="small secondary" onClick={() => void load(null)}>
              Coba lagi
            </Button>
          )}
        </div>
      )}
      {loading && !items.length ? (
        <TableSkeleton />
      ) : !items.length ? (
        !error ? (
          <EmptyState
            icon="drawing"
            title="Belum ada catatan audit"
            description="Riwayat aktivitas Drawing Control akan tercatat di sini."
          />
        ) : null
      ) : (
        <div className="table-scroll" role="region" aria-label="Catatan audit" tabIndex={0}>
          <table className="drawing-table">
            <thead>
              <tr>
                <th scope="col">Waktu</th>
                <th scope="col">Pelaku</th>
                <th scope="col">Aksi</th>
                <th scope="col">Target</th>
                <th scope="col">Detail</th>
              </tr>
            </thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.id}>
                  <td>{formatWib(i.createdAt)}</td>
                  <td>{i.actor.name}</td>
                  <td>{actionLabels[i.action] ?? i.action}</td>
                  <td>
                    {i.drawingId ? (
                      <a href={`/drawings/library/${i.drawingId}`}>
                        {targetLabels[i.targetType] ?? i.targetType}
                      </a>
                    ) : (
                      (targetLabels[i.targetType] ?? i.targetType)
                    )}
                  </td>
                  <td>
                    <span className="audit-details">{summarizeDetails(i.details)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {cursor && (
        <div className="form-actions">
          <Button className="secondary" busy={loading} onClick={() => void load(cursor)}>
            Muat lagi
          </Button>
        </div>
      )}
    </section>
  );
}
