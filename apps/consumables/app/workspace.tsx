'use client';
import { useState, useEffect, useCallback, useRef } from 'react';
import {
  Button,
  Icon,
  Input,
  Select,
  Overlay,
  TableSkeleton,
  EmptyState,
  Toast,
  YoloBulkBar,
  YoloConfirmDialog,
  useDebouncedValue,
  useYoloMode,
  yoloFetch,
} from '@plant/ui';
import {
  formatDate,
  formatQuantity,
  requiresTypedYoloConfirmation,
  type Identity,
  type Movement,
  type YoloImpactPreview,
} from '@plant/contracts';

type AuditItem = { id: string; action: string; actorName: string; createdAt: string; details: string };
type ListItem = Movement | AuditItem;
type ListSource = 'movements' | 'audit';
type ListPage = { source: ListSource; items: ListItem[]; nextCursor: string | null; checked: string };
const api = '/consumables/api';
const labels: Record<Movement['type'], string> = {
  opening: 'Saldo awal',
  receipt: 'Penerimaan',
  issue: 'Pemakaian',
  return: 'Return Order',
  adjustment: 'Koreksi',
};

async function get(path: string, signal?: AbortSignal) {
  const r = await fetch(api + path, { cache: 'no-store', signal }),
    d = await r.json();
  if (!r.ok) throw Error(d.error || 'Gagal memuat data.');
  return d;
}

const quantity = (n: string) => formatQuantity(n);

export function ConsumablesWorkspace({
  identity: _identity,
  view,
  initialType = '',
}: {
  identity: Identity;
  view: string;
  initialType?: string;
}) {
  const yolo = useYoloMode();
  const [query, setQuery] = useState(''),
    [type, setType] = useState(initialType),
    [from, setFrom] = useState(''),
    [to, setTo] = useState('');
  const [result, setResult] = useState<ListPage | null>(null),
    [cursor, setCursor] = useState<string | null>(null),
    [back, setBack] = useState<(string | null)[]>([]),
    [loading, setBusy] = useState(false),
    [error, setError] = useState(''),
    [refresh, setRefresh] = useState(0);
  const [movement, setMovement] = useState<Movement | null>(null);
  const [selectedMoveIds, setSelectedMoveIds] = useState<Set<string>>(new Set());
  const [yoloBusy, setYoloBusy] = useState(false);
  const [deleteState, setDeleteState] = useState<{ ids: string[]; preview: YoloImpactPreview } | null>(null);
  const [forceClampZero, setForceClampZero] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [toast, setToast] = useState('');

  const source: ListSource = view === 'audit' ? 'audit' : 'movements';
  useEffect(() => {
    setSelectedMoveIds(new Set());
  }, [yolo.active, source, refresh]);

  async function startDeleteMovements(ids: string[]) {
    if (!ids.length) return;
    setYoloBusy(true);
    setDeleteError('');
    setForceClampZero(false);
    try {
      const preview = await yoloFetch<YoloImpactPreview>('/consumables/api/yolo/movements/preview-delete', {
        method: 'POST',
        body: JSON.stringify({ ids }),
      });
      setDeleteState({ ids, preview });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setYoloBusy(false);
    }
  }
  // Retain rows for same-source filters, never across incompatible table shapes.
  const current = result?.source === source ? result : null,
    items = current?.items ?? [],
    next = current?.nextCursor ?? null,
    checked = current?.checked ?? '',
    ready = !!current,
    busy = loading || !current;

  const debouncedQuery = useDebouncedValue(query);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(
    async (signal: AbortSignal) => {
      const p = new URLSearchParams({ q: debouncedQuery });
      if (cursor) p.set('cursor', cursor);
      if (type) p.set('type', type);
      if (from) p.set('from', from);
      if (to) p.set('to', to);
      return get('/' + source + '?' + p, signal);
    },
    [source, debouncedQuery, cursor, type, from, to],
  );

  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError('');
    load(controller.signal)
      .then((d) => {
        if (controller.signal.aborted) return;
        setResult({ source, items: d.items, nextCursor: d.nextCursor, checked: new Date().toISOString() });
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setError(e.message);
          setResult((old) =>
            old?.source === source ? old : { source, items: [], nextCursor: null, checked: '' },
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => {
      controller.abort();
    };
  }, [load, refresh, source]);

  useEffect(() => {
    setCursor(null);
    setBack([]);
  }, [debouncedQuery, type, from, to]);

  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    if (p.get('movement'))
      get('/movements/' + encodeURIComponent(p.get('movement')!))
        .then((d) => setMovement(d.movement))
        .catch((e) => setError(e.message));
    if (p.get('material') && view === 'history')
      get('/materials/' + encodeURIComponent(p.get('material')!))
        .then((d) => setQuery(d.material.mmid))
        .catch((e) => setError(e.message));
  }, [view]);

  const filters = (
    <div className="stock-filters r22-history-filters">
      <div className="r22-history-search-wrap">
        <span className="r22-filter-field-label" aria-hidden="true">
          Cari transaksi
        </span>
        <div className="r22-stock-search-field">
          <Icon name="search" className="r22-stock-search-icon" />
          <input
            ref={searchInputRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Cari transaksi"
            placeholder="MMID, nama material, WO, referensi…"
            autoComplete="off"
            spellCheck={false}
          />
          {query && (
            <button
              type="button"
              className="r22-search-clear"
              aria-label="Hapus pencarian transaksi"
              title="Hapus pencarian transaksi"
              onClick={() => {
                setQuery('');
                searchInputRef.current?.focus();
              }}
            >
              <Icon name="x" />
            </button>
          )}
        </div>
      </div>
      <label>
        Jenis
        <Select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">Semua transaksi</option>
          {Object.entries(labels).map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </Select>
      </label>
      <label>
        Dari tanggal
        <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
      </label>
      <label>
        Sampai tanggal
        <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
      </label>
    </div>
  );

  const paging = (
    <div className="stock-pagination">
      <Button
        className="secondary small"
        disabled={!back.length || busy}
        onClick={() => {
          const p = [...back];
          setCursor(p.pop() ?? null);
          setBack(p);
        }}
      >
        Sebelumnya
      </Button>
      <span className="r22-pagination-meta">
        {items.length} hasil · halaman {back.length + 1}
      </span>
      <Button
        className="secondary small"
        disabled={!next || busy}
        onClick={() => {
          setBack((v) => [...v, cursor]);
          setCursor(next);
        }}
      >
        Berikutnya
      </Button>
    </div>
  );

  return (
    <>
      {error && (
        <p className="notice error" role="alert">
          {error}{' '}
          <Button className="secondary small" onClick={() => setRefresh((v) => v + 1)}>
            Coba lagi
          </Button>
        </p>
      )}
      <section className="panel">
        <div className="section-title">
          <div>
            <h2>{view === 'audit' ? 'Audit aplikasi' : 'Pergerakan stok'}</h2>
            <small>{checked ? `Diperbarui ${formatDate(checked)}` : ''}</small>
          </div>
          <Button
            type="button"
            className="secondary small r22-refresh-button"
            aria-label="Perbarui"
            title="Perbarui"
            busy={busy}
            onClick={() => setRefresh((v) => v + 1)}
          >
            <Icon name="rotate" />
          </Button>
        </div>
        {view !== 'audit' && filters}
        {view === 'audit' ? (
          <div className="stock-audit-list" aria-busy={busy} role="list">
            {(items as AuditItem[]).map((v) => (
              <article className="stock-audit-row" key={v.id} role="listitem">
                <div>
                  <strong>
                    {(
                      {
                        'stock.opening': 'Saldo awal',
                        'stock.receipt': 'Penerimaan',
                        'stock.issue': 'Pemakaian',
                        'stock.adjustment': 'Koreksi',
                        'material.saved': 'Master material diperbarui',
                        'location.saved': 'Lokasi diperbarui',
                        'inventory.saved': 'Daftar stok diperbarui',
                        'catalog.imported': 'Impor katalog',
                        'yolo.material.deleted': 'Hapus master material permanen (YOLO)',
                        'yolo.material.force_updated': 'Edit paksa master material (YOLO)',
                        'yolo.inventory.deleted': 'Keluarkan stok R22 permanen (YOLO)',
                        'yolo.document.deleted': 'Hapus dokumen stok permanen (YOLO)',
                        'yolo.movement.deleted': 'Hapus baris pergerakan stok (YOLO)',
                        'yolo.balance.overridden': 'Override saldo R22 (YOLO)',
                        'yolo.balance.raw_overridden': 'Override saldo mentah R22 (YOLO)',
                        'yolo.table.updated': 'Edit baris Workbench (YOLO)',
                        'yolo.table.deleted': 'Hapus baris Workbench (YOLO)',
                      } as Record<string, string>
                    )[v.action] || v.action}
                  </strong>
                  <small>
                    {formatDate(v.createdAt)} · {v.actorName}
                  </small>
                </div>
                <details>
                  <summary>Detail audit</summary>
                  <pre className="stock-audit-details">{JSON.stringify(JSON.parse(v.details), null, 2)}</pre>
                </details>
              </article>
            ))}
            {!items.length && (
              <>
                {!ready ? (
                  <TableSkeleton rows={5} />
                ) : (
                  <EmptyState title="Belum ada audit." description="Coba kata kunci atau filter lain." />
                )}
              </>
            )}
          </div>
        ) : (
          <>
            {yolo.active && (
              <YoloBulkBar
                selectedCount={selectedMoveIds.size}
                totalVisible={(items as Movement[]).length}
                busy={yoloBusy}
                onSelectAll={() => setSelectedMoveIds(new Set((items as Movement[]).map((m) => m.id)))}
                onClear={() => setSelectedMoveIds(new Set())}
                onDelete={() => void startDeleteMovements(Array.from(selectedMoveIds))}
              />
            )}
            <MovementRows
              items={items as Movement[]}
              busy={busy}
              ready={ready}
              onSelect={setMovement}
              selected={movement?.id}
              yoloActive={yolo.active}
              selectedIds={selectedMoveIds}
              onToggle={(id, checked) => {
                const nextSet = new Set(selectedMoveIds);
                if (checked) nextSet.add(id);
                else nextSet.delete(id);
                setSelectedMoveIds(nextSet);
              }}
            />
          </>
        )}
        {paging}
      </section>

      <Overlay
        open={!!movement}
        onClose={() => setMovement(null)}
        title="Detail transaksi"
        kind="sheet"
        onNavigate={(direction) => {
          const i = items.findIndex((m) => m.id === movement?.id);
          if (i >= 0 && items[i + direction]) setMovement(items[i + direction] as Movement);
        }}
      >
        {movement && (
          <>
            <span className="badge neutral">{labels[movement.type]}</span>
            <h2>
              <span className="code-text">{movement.mmid}</span> · {movement.description}
            </h2>
            <dl className="stock-detail-grid">
              {[
                ['Perubahan stok', quantity(movement.quantity) + ' ' + movement.unit],
                ['Saldo sesudah pencatatan', quantity(movement.balanceAfter) + ' ' + movement.unit],
                [
                  'Kemasan',
                  movement.packs
                    ? `${movement.packs} kemasan × ${quantity(movement.packSize!)} ${movement.unit}`
                    : 'Satuan dasar',
                ],
                ['Referensi', movement.reference || 'Belum tercatat'],
                ['Pekerjaan', movement.job || 'Belum tercatat'],
                ['WO', movement.wo || 'Tanpa WO'],
                ['Alasan', movement.reason || 'Belum tercatat'],
                ['Pencatat', movement.actorName],
                ['Waktu', formatDate(movement.createdAt)],
                ['ID transaksi', movement.id],
              ].map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
            {yolo.active && (
              <div className="form-actions">
                <Button
                  type="button"
                  className="danger"
                  busy={yoloBusy}
                  onClick={() => void startDeleteMovements([movement.id])}
                >
                  Hapus transaksi ini (YOLO)
                </Button>
              </div>
            )}
          </>
        )}
      </Overlay>
      <YoloConfirmDialog
        open={!!deleteState}
        onClose={() => !yoloBusy && setDeleteState(null)}
        onConfirm={async () => {
          if (!deleteState) return;
          setYoloBusy(true);
          setDeleteError('');
          try {
            const res = await yoloFetch<{ deletedCount: number }>('/consumables/api/yolo/movements/delete', {
              method: 'POST',
              body: JSON.stringify({ ids: deleteState.ids, forceClampZero }),
            });
            setDeleteState(null);
            setMovement(null);
            setSelectedMoveIds(new Set());
            setRefresh((v) => v + 1);
            setToast(`${res.deletedCount} transaksi dihapus & saldo dihitung ulang.`);
          } catch (e) {
            setDeleteError((e as Error).message);
          } finally {
            setYoloBusy(false);
          }
        }}
        busy={yoloBusy}
        error={deleteError}
        title={`Hapus ${deleteState?.ids.length ?? 0} pergerakan stok permanen?`}
        description={deleteState?.preview.summary}
        impacts={deleteState?.preview.impacts}
        warnings={deleteState?.preview.warnings}
        forceOption={
          deleteState?.preview.canForceClampZero
            ? {
                label: 'Paksa hapus dan koreksi saldo negatif ke 0',
                description:
                  'Jika dicentang, sistem mencatat transaksi koreksi agar saldo kembali ke 0. Jika tidak, penghapusan yang membuat saldo negatif ditolak.',
                checked: forceClampZero,
                onChange: setForceClampZero,
              }
            : undefined
        }
        requireTyped={requiresTypedYoloConfirmation({
          count: deleteState?.ids.length,
          heavyCascade: deleteState?.preview.heavyCascade,
        })}
      />
      <Toast message={toast} onDismiss={() => setToast('')} />
    </>
  );
}

function MovementRows({
  items,
  busy,
  ready,
  onSelect,
  selected,
  yoloActive,
  selectedIds,
  onToggle,
}: {
  items: Movement[];
  busy: boolean;
  ready: boolean;
  onSelect: (m: Movement) => void;
  selected?: string;
  yoloActive: boolean;
  selectedIds: Set<string>;
  onToggle: (id: string, checked: boolean) => void;
}) {
  return (
    <div className="stock-table" aria-busy={busy}>
      <div className="stock-table-head">
        <span>Material</span>
        <span>Transaksi</span>
        <span>Jumlah</span>
      </div>
      {items.map((m) => {
        const rowBtn = (
          <button
            type="button"
            className={`stock-table-row${selected === m.id ? ' selected' : ''}`}
            key={m.id}
            onClick={() => onSelect(m)}
          >
            <span>
              <strong>
                <span className="code-text">{m.mmid}</span> · {m.description}
              </strong>
              <small>{m.reference || m.job || m.reason}</small>
            </span>
            <span data-label="Transaksi">
              {labels[m.type]}
              <small>
                {formatDate(m.createdAt)} · {m.actorName}
              </small>
            </span>
            <strong data-label="Jumlah">
              {quantity(m.quantity)} {m.unit}
            </strong>
          </button>
        );
        if (!yoloActive) return rowBtn;
        return (
          <div key={m.id} className="yolo-admin-row-wrap">
            <input
              type="checkbox"
              className="yolo-row-checkbox"
              aria-label={`Pilih ${m.mmid}`}
              checked={selectedIds.has(m.id)}
              onChange={(e) => onToggle(m.id, e.target.checked)}
            />
            {rowBtn}
          </div>
        );
      })}
      {!items.length && (
        <>
          {!ready ? (
            <TableSkeleton rows={5} />
          ) : (
            <EmptyState
              title="Belum ada transaksi sesuai filter."
              description="Coba kata kunci atau filter lain."
            />
          )}
        </>
      )}
    </div>
  );
}
