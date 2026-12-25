'use client';
import { useEffect, useState, useRef } from 'react';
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
  costCenterLabel,
  formatDate,
  formatMaterialDisplay,
  formatQuantity,
  hasWorkOrder,
  requiresTypedYoloConfirmation,
  stockDocumentLabels,
  type Identity,
  type StockDocument,
  type StockDocumentType,
  type DocumentResult,
  type YoloImpactPreview,
} from '@plant/contracts';
import { stockApi } from './r22-api';
import { ConsumablesWorkspace } from './workspace';

const DOC_BADGE: Record<StockDocumentType, { label: string; tone: 'orange' | 'success' | 'neutral' }> = {
  consume: { label: 'Consume', tone: 'orange' },
  return: { label: 'Return', tone: 'success' },
  picklist: { label: 'Picklist', tone: 'neutral' },
};
const HISTORY_PAGE_SIZE = 50;

export function StockHistory({ identity }: { identity: Identity }) {
  const yolo = useYoloMode();
  const [mode, setMode] = useState<'documents' | 'ledger'>('documents'),
    [query, setQuery] = useState(''),
    [type, setType] = useState(''),
    [from, setFrom] = useState(''),
    [to, setTo] = useState(''),
    [ledgerType, setLedgerType] = useState('');
  const [items, setItems] = useState<StockDocument[]>([]),
    [cursor, setCursor] = useState<string | null>(null),
    [back, setBack] = useState<(string | null)[]>([]),
    [next, setNext] = useState<string | null>(null),
    [busy, setBusy] = useState(true),
    [error, setError] = useState(''),
    [reload, setReload] = useState(0),
    [detail, setDetail] = useState<DocumentResult | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [yoloBusy, setYoloBusy] = useState(false);
  const [deleteState, setDeleteState] = useState<{ ids: string[]; preview: YoloImpactPreview } | null>(null);
  const [forceClampZero, setForceClampZero] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [toast, setToast] = useState('');
  const debouncedQuery = useDebouncedValue(query);
  const detailRequest = useRef<AbortController | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => () => detailRequest.current?.abort(), []);
  useEffect(() => {
    setSelectedIds(new Set());
  }, [yolo.active, mode, reload]);
  useEffect(() => {
    const controller = new AbortController();
    const p = new URLSearchParams(window.location.search);
    if (p.get('movement') || p.get('material') || p.get('tab') === 'ledger') setMode('ledger');
    if (p.get('q')) setQuery(p.get('q')!.slice(0, 200));
    if (p.get('document'))
      stockApi('/documents/' + encodeURIComponent(p.get('document')!), { signal: controller.signal })
        .then((d) => {
          if (!controller.signal.aborted) setDetail(d);
        })
        .catch((e) => {
          if (!controller.signal.aborted) setError(e.message);
        });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    setCursor(null);
    setBack([]);
  }, [debouncedQuery, type, from, to]);
  useEffect(() => {
    if (mode !== 'documents') return;
    const c = new AbortController();
    setBusy(true);
    setError('');
    const p = new URLSearchParams({ q: debouncedQuery });
    if (type) p.set('type', type);
    if (from) p.set('from', from);
    if (to) p.set('to', to);
    if (cursor) p.set('cursor', cursor);
    stockApi('/documents?' + p, { signal: c.signal })
      .then((d) => {
        if (!c.signal.aborted) {
          setItems(d.items);
          setNext(d.nextCursor);
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!c.signal.aborted) setBusy(false);
      });

    return () => {
      c.abort();
    };
  }, [mode, debouncedQuery, type, from, to, cursor, reload]);
  async function startDeleteDocs(ids: string[]) {
    if (!ids.length) return;
    setYoloBusy(true);
    setDeleteError('');
    setForceClampZero(false);
    try {
      const preview = await yoloFetch<YoloImpactPreview>('/consumables/api/yolo/documents/preview-delete', {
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
  async function open(id: string) {
    try {
      detailRequest.current?.abort();
      const c = new AbortController();
      detailRequest.current = c;
      const d = await stockApi('/documents/' + id, { signal: c.signal });
      if (!c.signal.aborted) setDetail(d);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message);
    }
  }
  return (
    <>
      <div className="stock-tabs" role="group" aria-label="Jenis riwayat">
        <Button
          className={mode === 'documents' ? 'primary small' : 'secondary small'}
          aria-pressed={mode === 'documents'}
          onClick={() => setMode('documents')}
        >
          Dokumen
        </Button>
        <Button
          className={mode === 'ledger' ? 'primary small' : 'secondary small'}
          aria-pressed={mode === 'ledger'}
          onClick={() => setMode('ledger')}
        >
          Pergerakan stok
        </Button>
      </div>
      {mode === 'ledger' ? (
        <ConsumablesWorkspace key={ledgerType} identity={identity} view="history" initialType={ledgerType} />
      ) : (
        <section className="panel">
          <div className="section-title">
            <div>
              <h2>Order dan penerimaan</h2>
            </div>
            <Button
              type="button"
              className="secondary small r22-refresh-button"
              aria-label="Perbarui"
              title="Perbarui"
              busy={busy}
              onClick={() => setReload((v) => v + 1)}
            >
              <Icon name="rotate" />
            </Button>
          </div>
          <div className="stock-filters r22-history-filters">
            <div className="r22-history-search-wrap">
              <span className="r22-filter-field-label" aria-hidden="true">
                Cari dokumen
              </span>
              <div className="r22-stock-search-field">
                <Icon name="search" className="r22-stock-search-icon" />
                <input
                  ref={searchInputRef}
                  type="search"
                  value={query}
                  maxLength={200}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="Cari dokumen"
                  placeholder="Nomor, HAC/SAC, WO, Cost Center, peminta…"
                  autoComplete="off"
                  spellCheck={false}
                />
                {query && (
                  <button
                    type="button"
                    className="r22-search-clear"
                    aria-label="Hapus pencarian dokumen"
                    title="Hapus pencarian dokumen"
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
              <Select
                searchable={false}
                value={type}
                onChange={(e) => {
                  const value = e.target.value;
                  if (['opening', 'adjustment'].includes(value)) {
                    setLedgerType(value);
                    setMode('ledger');
                  } else setType(value);
                }}
              >
                <option value="">Semua dokumen</option>
                {Object.entries(stockDocumentLabels).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
                <option value="opening">Saldo awal</option>
                <option value="adjustment">Koreksi</option>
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
          {error && (
            <p className="notice error" role="alert">
              {error}{' '}
              <Button className="secondary small" onClick={() => setReload((v) => v + 1)}>
                Coba lagi
              </Button>
            </p>
          )}
          {yolo.active && (
            <YoloBulkBar
              selectedCount={selectedIds.size}
              totalVisible={items.length}
              busy={yoloBusy}
              onSelectAll={() => setSelectedIds(new Set(items.map((d) => d.id)))}
              onClear={() => setSelectedIds(new Set())}
              onDelete={() => void startDeleteDocs(Array.from(selectedIds))}
            />
          )}
          <div className="r22-list-status">
            <span role="status" aria-live="polite">
              {busy && !items.length
                ? 'Memuat daftar dokumen…'
                : !items.length
                  ? '0 dokumen cocok'
                  : back.length === 0 && !next
                    ? `${items.length.toLocaleString('id-ID')} dokumen`
                    : `Menampilkan ${(back.length * HISTORY_PAGE_SIZE + 1).toLocaleString('id-ID')}–${(back.length * HISTORY_PAGE_SIZE + items.length).toLocaleString('id-ID')} dokumen${next ? '' : ' · halaman terakhir'}`}
            </span>
            {(query.trim() || type || from || to) && (
              <div className="r22-list-status-meta">
                <button
                  type="button"
                  className="r22-reset-filter-btn"
                  onClick={() => {
                    setQuery('');
                    setType('');
                    setFrom('');
                    setTo('');
                  }}
                >
                  Reset filter
                </button>
              </div>
            )}
          </div>
          <div className="stock-table r22-documents-list" aria-busy={busy}>
            <div className="stock-table-head">
              <span>Dokumen / peminta</span>
              <span>Konteks pekerjaan</span>
              <span>Item / waktu</span>
              <span aria-hidden="true" />
            </div>
            {items.map((d) => {
              const docBadge = DOC_BADGE[d.type];
              const trimmedWo = d.wo.trim();
              const hasWo = hasWorkOrder(trimmedWo);
              const formattedWo = hasWo
                ? /^wo[\s\-:#]/i.test(trimmedWo)
                  ? trimmedWo
                  : `WO ${trimmedWo}`
                : '';
              const rowBtn = (
                <button
                  type="button"
                  key={d.id}
                  className={`stock-table-row${detail?.document.id === d.id ? ' selected' : ''}`}
                  aria-current={detail?.document.id === d.id ? 'true' : undefined}
                  onClick={() => open(d.id)}
                >
                  <span className="r22-doc-col-main">
                    <span className="r22-doc-title-row">
                      <strong className="code-text">{d.number}</strong>
                      <span className={`badge ${docBadge.tone}`}>{docBadge.label}</span>
                    </span>
                    <small>{d.requesterName}</small>
                  </span>
                  <span className="r22-doc-col-context">
                    <span className="code-text">
                      {d.hec || (d.type === 'picklist' && d.costCenter ? d.costCenter : 'R22')}
                    </span>
                    <small>
                      {hasWo ? (
                        <span className="code-text">{formattedWo}</span>
                      ) : (
                        <span className="r22-muted-tag">Tanpa WO</span>
                      )}
                      {d.reservationNo ? ` · Reservasi ${d.reservationNo}` : ''}
                    </small>
                  </span>
                  <span className="r22-doc-col-meta">
                    <strong>{d.lineCount} item</strong>
                    <small>
                      {formatDate(d.createdAt)} · {d.actorName}
                    </small>
                  </span>
                  <span className="r22-col-chevron" aria-hidden="true">
                    <Icon name="chevron" />
                  </span>
                </button>
              );
              if (!yolo.active) return rowBtn;
              return (
                <div key={d.id} className="yolo-admin-row-wrap">
                  <input
                    type="checkbox"
                    className="yolo-row-checkbox"
                    aria-label={`Pilih ${d.number}`}
                    checked={selectedIds.has(d.id)}
                    onChange={(e) => {
                      const nextSet = new Set(selectedIds);
                      if (e.target.checked) nextSet.add(d.id);
                      else nextSet.delete(d.id);
                      setSelectedIds(nextSet);
                    }}
                  />
                  {rowBtn}
                </div>
              );
            })}
            {!items.length &&
              (busy ? (
                <TableSkeleton rows={5} />
              ) : (
                <EmptyState
                  title="Belum ada dokumen sesuai filter"
                  description="Riwayat lama tersedia pada tab Pergerakan stok."
                />
              ))}
          </div>
          <div className="stock-pagination">
            <Button
              className="secondary small"
              disabled={!back.length || busy}
              onClick={() => {
                const value = [...back];
                setCursor(value.pop() || null);
                setBack(value);
              }}
            >
              Sebelumnya
            </Button>
            <span>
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
        </section>
      )}
      <Overlay
        open={!!detail}
        onClose={() => {
          detailRequest.current?.abort();
          setDetail(null);
        }}
        title="Detail dokumen R22"
        kind="sheet"
        onNavigate={(direction) => {
          const i = items.findIndex((d) => d.id === detail?.document.id);
          if (i >= 0 && items[i + direction]) void open(items[i + direction].id);
        }}
      >
        {detail && (
          <>
            <span className="badge neutral">{stockDocumentLabels[detail.document.type]}</span>
            <h2 className="code-text">{detail.document.number}</h2>
            <dl className="stock-detail-grid">
              {[
                ['HAC/SAC', detail.document.hec || 'Belum tercatat', true],
                ['WO', detail.document.wo || 'Tanpa WO', true],
                ['Keterangan', detail.document.note || 'Belum tercatat', false],
                ['Peminta', detail.document.requesterName, false],
                ['NIK', detail.document.requesterNik || 'Belum tercatat', true],
                ['Pencatat', detail.document.actorName, false],
                ['Waktu', formatDate(detail.document.createdAt), false],
                ...(detail.document.costCenter
                  ? [['Cost Center', costCenterLabel(detail.document.costCenter), false] as const]
                  : []),
                ...(detail.document.reservationNo
                  ? [['Reservasi', detail.document.reservationNo, true] as const]
                  : []),
              ].map(([label, value, code]) => (
                <div key={String(label)}>
                  <dt>{label}</dt>
                  <dd className={code ? 'code-text' : undefined}>{value}</dd>
                </div>
              ))}
            </dl>
            <h3>{detail.lines.length} item</h3>
            {detail.lines.map((l) => {
              const display = formatMaterialDisplay(l);
              return (
                <article key={l.id} className="stock-detail-location">
                  <strong>
                    {l.lineNo}. {display.title}
                  </strong>
                  <small>
                    <span className="code-text">{l.mmid}</span>
                    {display.spec ? ` · ${display.spec}` : ''}
                  </small>
                  <span>
                    {formatQuantity(l.quantity.replace('-', ''))} {l.unit}
                  </span>
                  {l.sapQuantity && l.sapUnit && (
                    <small>
                      Dari SAP: {formatQuantity(l.sapQuantity)} {l.sapUnit}
                      {l.packSize ? ` (1 ${l.sapUnit} = ${formatQuantity(l.packSize)} ${l.unit})` : ''}
                    </small>
                  )}
                  <small>
                    Saldo setelah pencatatan: {formatQuantity(l.balanceAfter)} {l.unit}
                  </small>
                </article>
              );
            })}
            <div className="form-actions">
              <a className="button primary" href={`/consumables/documents/${detail.document.id}`}>
                Buka bukti transaksi
              </a>
              {yolo.active && (
                <Button
                  type="button"
                  className="danger"
                  busy={yoloBusy}
                  onClick={() => void startDeleteDocs([detail.document.id])}
                >
                  Hapus dokumen (YOLO)
                </Button>
              )}
            </div>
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
            const res = await yoloFetch<{ deletedCount: number }>('/consumables/api/yolo/documents/delete', {
              method: 'POST',
              body: JSON.stringify({ ids: deleteState.ids, forceClampZero }),
            });
            setDeleteState(null);
            setDetail(null);
            setSelectedIds(new Set());
            setReload((v) => v + 1);
            setToast(`${res.deletedCount} dokumen dihapus & saldo dihitung ulang.`);
          } catch (e) {
            setDeleteError((e as Error).message);
          } finally {
            setYoloBusy(false);
          }
        }}
        busy={yoloBusy}
        error={deleteError}
        title={`Hapus ${deleteState?.ids.length ?? 0} dokumen permanen?`}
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
