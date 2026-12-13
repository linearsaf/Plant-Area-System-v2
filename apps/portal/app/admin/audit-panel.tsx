'use client';
import { useCallback, useEffect, useState } from 'react';
import { Button, EmptyState, Select, TableSkeleton } from '@plant/ui';
import { formatDate } from '@plant/contracts';
import {
  adminGet,
  auditActionLabel,
  formatAuditDetails,
  formatAuditTarget,
  type AuditEvent,
  type AuditScope,
  type ManagedApplication,
  type ManagedUser,
} from './admin-helpers';

type AuditResponse = {
  items: AuditEvent[];
  hasMore: boolean;
  nextBefore: string | null;
  nextBeforeId: string | null;
};

const SCOPE_OPTIONS: readonly { value: AuditScope; label: string }[] = [
  { value: 'admin', label: 'Perubahan akses & akun' },
  { value: 'login', label: 'Login' },
  { value: 'all', label: 'Semua' },
];

export function AuditPanel({
  users,
  applications,
  targetFilter,
  onTargetFilterChange,
  refreshToken,
}: {
  users: ManagedUser[];
  applications: ManagedApplication[];
  targetFilter: string;
  onTargetFilterChange: (targetId: string) => void;
  refreshToken: number;
}) {
  const [scope, setScope] = useState<AuditScope>('admin');
  const [items, setItems] = useState<AuditEvent[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [nextBeforeId, setNextBeforeId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');

  const buildQuery = useCallback(
    (before?: string | null, beforeId?: string | null) => {
      const sp = new URLSearchParams({ scope });
      if (targetFilter) sp.set('targetId', targetFilter);
      if (before) sp.set('before', before);
      if (beforeId) sp.set('beforeId', beforeId);
      return `audit?${sp.toString()}`;
    },
    [scope, targetFilter],
  );

  const loadInitial = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError('');
      try {
        const data = await adminGet<AuditResponse>(buildQuery(), signal);
        if (signal?.aborted) return;
        setItems(data.items);
        setHasMore(!!data.hasMore);
        setNextBefore(data.nextBefore ?? null);
        setNextBeforeId(data.nextBeforeId ?? null);
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setError(err instanceof Error ? err.message : 'Gagal memuat catatan audit.');
        }
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [buildQuery],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadInitial(controller.signal);
    return () => controller.abort();
  }, [loadInitial, refreshToken]);

  async function loadMore() {
    if (!nextBefore || loadingMore) return;
    setLoadingMore(true);
    setError('');
    try {
      const data = await adminGet<AuditResponse>(buildQuery(nextBefore, nextBeforeId));
      setItems((prev) => [...prev, ...data.items]);
      setHasMore(!!data.hasMore);
      setNextBefore(data.nextBefore ?? null);
      setNextBeforeId(data.nextBeforeId ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat catatan berikutnya.');
    } finally {
      setLoadingMore(false);
    }
  }

  const activeUser = targetFilter ? users.find((u) => u.id === targetFilter) : null;

  return (
    <section className="panel" aria-label="Aktivitas administrasi">
      <div className="section-title admin-panel-head">
        <div>
          <h2>Aktivitas administrasi</h2>
          <small>
            {scope === 'admin'
              ? 'Menampilkan perubahan akun, hak akses aplikasi, reset password, dan status aplikasi.'
              : scope === 'login'
                ? 'Menampilkan riwayat masuk ke TQ-CMMS.'
                : 'Menampilkan seluruh aktivitas administrasi dan login.'}
          </small>
        </div>
        {targetFilter && (
          <Button type="button" className="secondary small" onClick={() => onTargetFilterChange('')}>
            Tampilkan semua target
          </Button>
        )}
      </div>

      <div className="admin-chips" role="group" aria-label="Filter kategori aktivitas">
        {SCOPE_OPTIONS.map((opt) => (
          <button
            key={opt.value}
            type="button"
            className="admin-filter-chip"
            aria-pressed={scope === opt.value}
            onClick={() => setScope(opt.value)}
          >
            {opt.label}
          </button>
        ))}
      </div>

      <div className="admin-audit-filters">
        <label>
          Filter target pengguna
          <Select
            searchable
            aria-label="Filter target pengguna"
            value={targetFilter}
            onChange={(e) => onTargetFilterChange(e.target.value)}
          >
            <option value="">Semua pengguna & aplikasi</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name} ({u.email})
              </option>
            ))}
          </Select>
        </label>
        {activeUser && (
          <p className="fine muted">
            Menyaring aktivitas untuk <strong>{activeUser.name}</strong>.
          </p>
        )}
      </div>

      {error && (
        <p className="notice error" role="alert">
          {error}{' '}
          <Button type="button" className="small secondary" onClick={() => void loadInitial()}>
            Coba lagi
          </Button>
        </p>
      )}

      {loading && !items.length ? (
        <TableSkeleton rows={5} />
      ) : !items.length ? (
        <EmptyState
          title="Belum ada aktivitas yang cocok."
          description="Ubah filter kategori atau target pengguna untuk melihat riwayat lain."
        />
      ) : (
        <div className="scroll-table" role="region" aria-label="Tabel aktivitas administrasi" tabIndex={0}>
          <table className="audit-table">
            <thead>
              <tr>
                <th scope="col">Waktu WIB</th>
                <th scope="col">Pelaku</th>
                <th scope="col">Aktivitas</th>
                <th scope="col">Target</th>
                <th scope="col">Rincian</th>
              </tr>
            </thead>
            <tbody>
              {items.map((event) => (
                <tr key={event.id}>
                  <td>{formatDate(event.createdAt)}</td>
                  <td>{event.actorName}</td>
                  <td>
                    <span className="admin-audit-action">{auditActionLabel(event.action)}</span>
                    <small className="muted admin-audit-code code-text">{event.action}</small>
                  </td>
                  <td>{formatAuditTarget(event, users, applications)}</td>
                  <td className="admin-audit-details">
                    {formatAuditDetails(event, applications) || 'Tidak ada rincian'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {hasMore && (
        <div className="form-actions">
          <Button type="button" className="secondary" busy={loadingMore} onClick={() => void loadMore()}>
            Muat lebih banyak
          </Button>
        </div>
      )}
    </section>
  );
}
