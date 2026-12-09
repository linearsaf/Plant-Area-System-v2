'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, EmptyState, Input, Overlay, Select, TableSkeleton, Textarea, Toast } from '@plant/ui';
import { formatWib, getJson, newKey, sendJson } from '../client-api';
import { FilterBar } from '../cas-ui';

type Update = { id: string; note: string; pic: string | null; actorName: string; createdAt: string };
type Item = {
  id: string;
  sec: string;
  kind: string;
  areaId: string;
  areaLabel: string;
  status: 'active' | 'solved';
  startedAt: string;
  endedAt: string | null;
  reason: string;
  pic: string;
  action: string | null;
  remarks: string | null;
  resolutionAction: string | null;
  resolvedBy: string | null;
  openedByName: string;
  closedByName: string | null;
  imported: boolean;
  endEstimated: boolean;
  latestUpdate: Update | null;
};
type Detail = Item & { updates: Update[]; canUpdate: boolean };
type Page = { items: Item[]; nextCursor: string | null; activeCount: number };

/** Durasi sejak awal event: sampai sekarang untuk event aktif, sampai selesai untuk Solved. */
export function elapsed(start: string, end: string | null, now = Date.now()) {
  const ms = Math.max(0, (end ? new Date(end).getTime() : now) - new Date(start).getTime());
  const days = Math.floor(ms / 86_400_000),
    hours = Math.floor((ms % 86_400_000) / 3_600_000);
  return days ? `${days} hari ${hours} jam` : `${hours} jam`;
}

export type BreakdownFilters = { status: string; area: string; kind: string; from: string; to: string };
export function BreakdownList({
  areas,
  canProgress,
  initial,
  initialId,
}: {
  areas: { id: string; label: string }[];
  canProgress: boolean;
  initial: BreakdownFilters;
  initialId: string | null;
}) {
  const [filters, setFilters] = useState(initial);
  const [page, setPage] = useState<Page | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState<string | null>(initialId);
  const query = (cursor?: string | null) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) if (v) p.set(k, v);
    if (cursor) p.set('cursor', cursor);
    return p;
  };
  const load = useCallback(
    async (cursor?: string | null) => {
      setBusy(true);
      setError('');
      try {
        const next = await getJson<Page>('breakdowns?' + query(cursor));
        setPage((prev) => (cursor && prev ? { ...next, items: [...prev.items, ...next.items] } : next));
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filters],
  );
  useEffect(() => {
    void load();
    const url = new URL(location.href);
    url.search = query().toString();
    history.replaceState(null, '', url);
  }, [load]);
  const set = (key: keyof typeof filters) => (e: { target: { value: string } }) =>
    setFilters((f) => ({ ...f, [key]: e.target.value }));
  return (
    <section className="cas-board" aria-busy={busy}>
      <FilterBar
        active={
          Number(filters.status !== 'active') +
          Number(!!filters.area) +
          Number(!!filters.kind) +
          Number(filters.status !== 'active' && !!(filters.from || filters.to))
        }
        summary={[
          { active: 'Aktif', solved: 'Solved', all: 'Semua status' }[filters.status] ?? filters.status,
          areas.find((a) => a.id === filters.area)?.label ?? 'Semua area',
        ].join(' · ')}
        onReset={() => setFilters({ status: 'active', area: '', kind: '', from: '', to: '' })}
      >
        <label>
          Status
          <Select searchable={false} value={filters.status} onChange={set('status')}>
            <option value="active">Aktif</option>
            <option value="solved">Solved</option>
            <option value="all">Semua</option>
          </Select>
        </label>
        <label>
          Area
          <Select value={filters.area} onChange={set('area')}>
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
            <option value="">Kompresor dan air dryer</option>
            <option value="compressor">Kompresor</option>
            <option value="dryer">Air dryer</option>
          </Select>
        </label>
        {/* Rentang tanggal tidak relevan untuk breakdown yang masih aktif (audit X-06). */}
        {filters.status !== 'active' && (
          <>
            <label>
              Dari
              <Input type="date" value={filters.from} onChange={set('from')} />
            </label>
            <label>
              Sampai
              <Input type="date" value={filters.to} onChange={set('to')} />
            </label>
          </>
        )}
      </FilterBar>
      {page && (
        <p className="muted" role="status">
          {page.activeCount} breakdown aktif sesuai filter.
        </p>
      )}
      {error && (
        <div className="notice error" role="alert">
          {error}{' '}
          <button type="button" className="ghost" onClick={() => void load()}>
            Coba lagi
          </button>
        </div>
      )}
      {!page && !error ? (
        <TableSkeleton rows={5} />
      ) : page && !page.items.length ? (
        <EmptyState title="Tidak ada breakdown" description="Tidak ada event yang cocok dengan filter ini." />
      ) : page ? (
        <div className="scroll-table" tabIndex={0} role="region" aria-label="Daftar breakdown">
          <table className="audit-table cas-table cas-stack">
            <thead>
              <tr>
                <th scope="col">Aset</th>
                <th scope="col">Area</th>
                <th scope="col">Status</th>
                <th scope="col">Mulai</th>
                <th scope="col">Durasi</th>
                <th scope="col">Alasan dan PIC</th>
                <th scope="col">Progres terakhir</th>
              </tr>
            </thead>
            <tbody>
              {page.items.map((b) => (
                <tr key={b.id}>
                  <td data-label="Aset">
                    <button
                      type="button"
                      className="ghost code-text cas-row-open"
                      onClick={() => setOpenId(b.id)}
                    >
                      {b.sec}
                    </button>
                  </td>
                  <td data-label="Area">{b.areaLabel}</td>
                  <td data-label="Status">
                    <span className={`badge ${b.status === 'active' ? 'orange' : 'neutral'}`}>
                      {b.status === 'active' ? 'Aktif' : 'Solved'}
                    </span>
                    {b.imported && <small className="muted"> · Impor legacy</small>}
                  </td>
                  <td data-label="Mulai">{formatWib(b.startedAt)}</td>
                  <td data-label="Durasi" className="code-text">
                    {b.endEstimated ? '± ' : ''}
                    {elapsed(b.startedAt, b.endedAt)}
                  </td>
                  <td data-label="Alasan dan PIC">
                    {b.reason}
                    <small className="muted"> · {b.pic}</small>
                  </td>
                  <td data-label="Progres terakhir">{b.latestUpdate ? b.latestUpdate.note : '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {page?.nextCursor && (
        <Button type="button" className="secondary" busy={busy} onClick={() => void load(page.nextCursor)}>
          Muat lebih banyak
        </Button>
      )}
      <BreakdownSheet
        id={openId}
        canProgress={canProgress}
        onClose={() => setOpenId(null)}
        onChanged={() => void load()}
      />
    </section>
  );
}

function BreakdownSheet({
  id,
  canProgress,
  onClose,
  onChanged,
}: {
  id: string | null;
  canProgress: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [pic, setPic] = useState('');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');
  const key = useRef<{ payload: string; key: string } | null>(null);
  const load = useCallback(async () => {
    if (!id) return;
    setError('');
    try {
      setDetail(await getJson<Detail>('breakdowns/' + id));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [id]);
  useEffect(() => {
    setDetail(null);
    setNote('');
    setPic('');
    void load();
  }, [load]);
  const add = async () => {
    setBusy(true);
    setError('');
    const body = { note, pic: pic || null };
    const payload = JSON.stringify(body);
    if (key.current?.payload !== payload) key.current = { payload, key: newKey() };
    try {
      await sendJson('POST', `breakdowns/${id}/updates`, body, key.current.key);
      key.current = null;
      setNote('');
      setPic('');
      setToast('Progres ditambahkan.');
      await load();
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Overlay
        open={!!id}
        onClose={onClose}
        title={detail ? `Breakdown ${detail.sec}` : 'Breakdown'}
        kind="sheet"
      >
        {error && (
          <p className="notice error" role="alert">
            {error}
          </p>
        )}
        {!detail ? (
          !error && <TableSkeleton rows={3} />
        ) : (
          <div className="form-stack">
            <dl className="cas-facts">
              <dt>Area</dt>
              <dd>{detail.areaLabel}</dd>
              <dt>Status</dt>
              <dd>
                <span className={`badge ${detail.status === 'active' ? 'orange' : 'neutral'}`}>
                  {detail.status === 'active' ? 'Aktif' : 'Solved'}
                </span>{' '}
                {elapsed(detail.startedAt, detail.endedAt)}
              </dd>
              <dt>Mulai</dt>
              <dd>
                {formatWib(detail.startedAt)} · {detail.imported ? 'dari impor legacy' : 'dilaporkan'}{' '}
                {detail.openedByName}
              </dd>
              <dt>Temuan</dt>
              <dd>{detail.reason}</dd>
              <dt>PIC</dt>
              <dd>{detail.pic}</dd>
              {detail.action && (
                <>
                  <dt>Tindakan / rencana</dt>
                  <dd>{detail.action}</dd>
                </>
              )}
              {detail.endedAt && (
                <>
                  <dt>Selesai</dt>
                  <dd>
                    {formatWib(detail.endedAt)}
                    {detail.endEstimated
                      ? ' · waktu selesai perkiraan (bacaan non-breakdown berikutnya)'
                      : ` · ${detail.resolvedBy}`}
                  </dd>
                  <dt>Perbaikan</dt>
                  <dd>{detail.resolutionAction ?? '–'}</dd>
                </>
              )}
            </dl>
            {detail.status === 'active' && (
              <p className="notice" role="note">
                Breakdown ditutup saat Daily Inspection {detail.areaLabel} menandai unit ini{' '}
                <strong>Solved pada inspeksi ini</strong>.{' '}
                <a href={`/compressed-air/inspection/${detail.areaId}`}>Buka inspeksi hari ini</a>
              </p>
            )}
            <h3>Progres</h3>
            {detail.updates.length ? (
              <ol className="cas-timeline">
                {detail.updates.map((u) => (
                  <li key={u.id}>
                    <small className="muted">
                      {formatWib(u.createdAt)} · {u.actorName}
                      {u.pic ? ` · PIC ${u.pic}` : ''}
                    </small>
                    <p>{u.note}</p>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="muted">Belum ada catatan progres.</p>
            )}
            {detail.canUpdate && canProgress && (
              <form
                className="form-stack"
                onSubmit={(e) => {
                  e.preventDefault();
                  void add();
                }}
              >
                <label>
                  Catatan progres
                  <Textarea
                    value={note}
                    maxLength={1000}
                    required
                    onChange={(e) => setNote(e.target.value)}
                  />
                </label>
                <label>
                  PIC (opsional)
                  <Input value={pic} maxLength={100} onChange={(e) => setPic(e.target.value)} />
                </label>
                <div className="form-actions">
                  <Button type="submit" className="primary" busy={busy} disabled={note.trim().length < 3}>
                    Tambah progres
                  </Button>
                </div>
              </form>
            )}
          </div>
        )}
      </Overlay>
      {toast && <Toast message={toast} onDismiss={() => setToast('')} />}
    </>
  );
}
