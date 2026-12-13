'use client';
import { useEffect, useState } from 'react';
import { formatDate } from '@plant/contracts';
type Event = {
  id: string;
  batchId: string | null;
  equipmentCode: string;
  actorName: string;
  createdAt: string;
  action: string;
  details: {
    count?: number;
    wo?: string;
    brand?: string;
    reason?: string;
    deletedBatchId?: string;
  };
};
const actionLabels: Record<string, string> = {
  'bag.batch_cancelled': 'Pembatalan catatan',
  'bag.batch_created': 'Pencatatan penggantian',
  'yolo.batch.deleted': 'Hapus batch permanen (YOLO)',
  'yolo.batch.updated': 'Edit paksa batch (YOLO)',
  'yolo.batch.uncancelled': 'Aktifkan ulang batch (YOLO)',
  'yolo.table.updated': 'Edit baris Workbench (YOLO)',
  'yolo.table.deleted': 'Hapus baris Workbench (YOLO)',
};
export default function AuditList() {
  const [items, setItems] = useState<Event[]>([]),
    [cursor, setCursor] = useState<string | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  async function load(after?: string) {
    setBusy(true);
    setError('');
    try {
      const r = await fetch(`/bag-filter/api/audit${after ? `?cursor=${after}` : ''}`, { cache: 'no-store' }),
        d = await r.json();
      if (!r.ok) throw Error(d.error);
      setItems((old) => (after ? [...old, ...d.items] : d.items));
      setCursor(d.nextCursor);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);
  return (
    <section className="panel">
      {error && (
        <p className="notice error" role="alert">
          {error}{' '}
          <button className="small secondary" onClick={() => void load()}>
            Coba lagi
          </button>
        </p>
      )}
      <div className="scroll-table">
        <table className="audit-table">
          <thead>
            <tr>
              <th>Waktu WIB</th>
              <th>Equipment</th>
              <th>Pencatat</th>
              <th>Tindakan / alasan</th>
              <th>Bag</th>
              <th>WO</th>
              <th>Brand/Pabrikan</th>
              <th>Catatan</th>
            </tr>
          </thead>
          <tbody>
            {items.map((e) => (
              <tr key={e.id}>
                <td>{formatDate(e.createdAt)}</td>
                <td>{e.equipmentCode}</td>
                <td>{e.actorName}</td>
                <td>
                  {actionLabels[e.action] ?? `Aksi belum dikenali (${e.action})`}
                  {e.details.reason && <small className="audit-reason">{e.details.reason}</small>}
                </td>
                <td>{e.details.count ?? '–'}</td>
                <td>{e.details.wo || 'Tanpa WO'}</td>
                <td>{e.details.brand || 'Belum tercatat'}</td>
                <td>{e.batchId || e.details.deletedBatchId || 'Tidak ada'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!items.length && <p className="empty">{busy ? 'Memuat audit…' : 'Belum ada aktivitas pencatatan.'}</p>}
      {cursor && (
        <button className="secondary" disabled={busy} onClick={() => void load(cursor)}>
          Muat aktivitas berikutnya
        </button>
      )}
    </section>
  );
}
