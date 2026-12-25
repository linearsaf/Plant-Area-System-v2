'use client';
import { useState, useEffect, useCallback, useRef, useId } from 'react';
import {
  Button,
  FilterChipRow,
  Icon,
  Input,
  Textarea,
  Overlay,
  Toast,
  useConfirmation,
  TableSkeleton,
  EmptyState,
  YoloBulkBar,
  YoloConfirmDialog,
  useDebouncedValue,
  useYoloMode,
  yoloFetch,
} from '@plant/ui';
import {
  formatDate,
  formatMaterialDisplay,
  formatQuantity,
  localDecimal,
  decimalUnits,
  decimalString,
  validateCountQuantity,
  R22_SAP_UNIT_PRESETS,
  R22_SAP_UNIT_CHIPS,
  R22_RETAIL_UNIT_PRESETS,
  R22_RETAIL_UNIT_CHIPS,
  standardUnitFactor,
  requiresTypedYoloConfirmation,
  type Identity,
  type Material,
  type InventoryItem,
  type MaterialSearchResult,
  type YoloImpactPreview,
} from '@plant/contracts';

type ManageTab = 'inventory' | 'materials';
type StockSubTab = 'balance' | 'status';
type ListPage =
  | { source: 'inventory'; items: InventoryItem[]; nextCursor: string | null; checked: string }
  | { source: 'materials'; items: Material[]; nextCursor: string | null; checked: string };
type MasterSheetState = { mode: 'create' } | { mode: 'edit'; material: Material } | null;
type ToastState = { message: string; action?: { label: string; onClick: () => void } } | null;

const api = '/consumables/api';
const countLabels = { opening: 'Saldo awal', adjustment: 'Koreksi' } as const;
const availabilityChips = [
  { value: '', label: 'Semua' },
  { value: 'uncounted', label: 'Belum dihitung' },
  { value: 'available', label: 'Tersedia' },
  { value: 'empty', label: 'Stok nol' },
  { value: 'critical', label: 'Kritis stok nol' },
] as const;

async function get<T = Record<string, unknown>>(path: string, signal?: AbortSignal): Promise<T> {
  const r = await fetch(api + path, { cache: 'no-store', signal }),
    d = await r.json();
  if (!r.ok) throw Error(d.error || 'Gagal memuat data.');
  return d as T;
}

async function send<T = Record<string, unknown>>(
  path: string,
  body: unknown,
  method = 'POST',
  key?: string,
): Promise<T> {
  const r = await fetch(api + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
      body: JSON.stringify(body),
    }),
    d = await r.json();
  if (!r.ok) throw Error(d.error || 'Gagal menyimpan.');
  return d as T;
}

/** Formats a stored fixed-point decimal string for editing without thousand separators (e.g. 18.000000 -> 18, 1.500000 -> 1,5). */
function editableDecimal(value: string | null | undefined): string {
  if (!value) return '';
  try {
    const [whole, fraction = ''] = decimalString(decimalUnits(value)).split('.');
    const trimmed = fraction.replace(/0+$/, '');
    return trimmed ? `${whole},${trimmed}` : whole;
  } catch {
    return value;
  }
}

function conversionSummary(m: Pick<Material, 'unit' | 'sapUnit' | 'packSize'>): string {
  const sap = m.sapUnit || m.unit;
  if (m.packSize) return `1 ${sap} = ${formatQuantity(m.packSize)} ${m.unit}`;
  if (sap.toUpperCase() === m.unit.toUpperCase()) return `SAP: ${sap}`;
  return `SAP: ${sap} · Belum diatur`;
}

function parseCountInput(
  raw: string,
  decimalAllowed: boolean,
  unit: string,
  currentQuantity?: string,
): { value: string | null; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: null, error: 'Masukkan jumlah fisik hasil perhitungan.' };
  try {
    const normalized = validateCountQuantity(localDecimal(trimmed), decimalAllowed);
    if (currentQuantity !== undefined && decimalUnits(normalized) === decimalUnits(currentQuantity)) {
      return {
        value: null,
        error: `Jumlah fisik sama dengan saldo saat ini (${formatQuantity(currentQuantity)} ${unit}).`,
      };
    }
    return { value: normalized, error: '' };
  } catch (e) {
    const msg = (e as Error).message || '';
    if (msg.includes('bulat'))
      return { value: null, error: `Material bersatuan ${unit} hanya menerima bilangan bulat.` };
    if (msg.includes('kapasitas')) return { value: null, error: msg };
    return {
      value: null,
      error: decimalAllowed
        ? 'Masukkan angka nol atau lebih besar (gunakan koma untuk desimal).'
        : 'Masukkan bilangan bulat nol atau lebih besar.',
    };
  }
}

export function ManageWorkspace({ identity: _identity }: { identity: Identity }) {
  const yolo = useYoloMode();
  const [tab, setTab] = useState<ManageTab>('inventory'),
    [query, setQuery] = useState(''),
    [availability, setAvailability] = useState(''),
    [showInactive, setShowInactive] = useState(false);
  const [result, setResult] = useState<ListPage | null>(null),
    [cursor, setCursor] = useState<string | null>(null),
    [back, setBack] = useState<(string | null)[]>([]),
    [loading, setBusy] = useState(false),
    [error, setError] = useState(''),
    [toast, setToast] = useState<ToastState>(null),
    [refresh, setRefresh] = useState(0);
  const [selectedStock, setSelectedStock] = useState<InventoryItem | null>(null),
    [masterSheet, setMasterSheet] = useState<MasterSheetState>(null),
    [enrollOpen, setEnrollOpen] = useState(false),
    [enrollPreset, setEnrollPreset] = useState<Material | null>(null);

  const [yoloSelected, setYoloSelected] = useState<Set<string>>(new Set());
  const [yoloBusy, setYoloBusy] = useState(false);
  const [yoloDeleteState, setYoloDeleteState] = useState<{
    kind: 'inventory' | 'materials';
    ids: string[];
    preview: YoloImpactPreview;
  } | null>(null);
  const [yoloDeleteError, setYoloDeleteError] = useState('');

  const [overrideItem, setOverrideItem] = useState<InventoryItem | null>(null);
  const [overrideQty, setOverrideQty] = useState('');
  const [overrideInit, setOverrideInit] = useState(true);
  const [overrideReason, setOverrideReason] = useState('');
  const [overrideRaw, setOverrideRaw] = useState(false);
  const [overrideBusy, setOverrideBusy] = useState(false);
  const [overrideError, setOverrideError] = useState('');

  useEffect(() => {
    setYoloSelected(new Set());
  }, [tab, yolo.active]);

  const source: ManageTab = tab;
  const current = result?.source === source ? result : null;
  const items = current?.items ?? [];
  const next = current?.nextCursor ?? null;
  const checked = current?.checked ?? '';
  const ready = !!current;
  const busy = loading || !current;

  const debouncedQuery = useDebouncedValue(query);
  const deepLinkRef = useRef<AbortController | null>(null);
  useEffect(() => () => deepLinkRef.current?.abort(), []);

  const load = useCallback(
    async (signal: AbortSignal) => {
      const p = new URLSearchParams({ q: debouncedQuery });
      if (cursor) p.set('cursor', cursor);
      if (source === 'inventory' && availability) p.set('availability', availability);
      if (showInactive) p.set('active', 'all');
      return get<{ items: InventoryItem[] | Material[]; nextCursor: string | null }>(
        '/' + source + '?' + p,
        signal,
      );
    },
    [source, debouncedQuery, cursor, availability, showInactive],
  );

  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError('');
    load(controller.signal)
      .then((d) => {
        if (controller.signal.aborted) return;
        const checkedAt = new Date().toISOString();
        setResult(
          source === 'inventory'
            ? {
                source: 'inventory',
                items: d.items as InventoryItem[],
                nextCursor: d.nextCursor,
                checked: checkedAt,
              }
            : {
                source: 'materials',
                items: d.items as Material[],
                nextCursor: d.nextCursor,
                checked: checkedAt,
              },
        );
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setError((e as Error).message);
          setResult((old) =>
            old?.source === source
              ? old
              : source === 'inventory'
                ? { source: 'inventory', items: [], nextCursor: null, checked: '' }
                : { source: 'materials', items: [], nextCursor: null, checked: '' },
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [load, refresh, source]);

  useEffect(() => {
    setCursor(null);
    setBack([]);
  }, [debouncedQuery, availability, showInactive, tab]);

  const openStockByMaterialId = useCallback(async (materialId: string) => {
    deepLinkRef.current?.abort();
    const c = new AbortController();
    deepLinkRef.current = c;
    try {
      const d = await get<{ material: Material; stock: InventoryItem | null }>(
        '/materials/' + encodeURIComponent(materialId),
        c.signal,
      );
      if (c.signal.aborted) return;
      if (d.stock) {
        setTab('inventory');
        setMasterSheet(null);
        setEnrollOpen(false);
        setSelectedStock(d.stock);
      } else {
        setTab('materials');
        setSelectedStock(null);
        setMasterSheet({ mode: 'edit', material: d.material });
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message);
    }
  }, []);

  const startYoloDelete = async (kind: 'inventory' | 'materials', ids: string[]) => {
    if (!ids.length) return;
    setYoloBusy(true);
    setYoloDeleteError('');
    try {
      const endpoint =
        kind === 'inventory'
          ? '/consumables/api/yolo/inventory/preview-delete'
          : '/consumables/api/yolo/materials/preview-delete';
      const preview = await yoloFetch<YoloImpactPreview>(endpoint, {
        method: 'POST',
        body: JSON.stringify({ ids }),
      });
      setYoloDeleteState({ kind, ids, preview });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setYoloBusy(false);
    }
  };

  const openOverrideModal = (item: InventoryItem) => {
    setOverrideItem(item);
    setOverrideQty(editableDecimal(item.quantity) || '0');
    setOverrideInit(true);
    setOverrideReason('Koreksi paksa developer (YOLO)');
    setOverrideRaw(false);
    setOverrideError('');
  };

  const openMasterByMaterialId = useCallback(async (materialId: string) => {
    deepLinkRef.current?.abort();
    const c = new AbortController();
    deepLinkRef.current = c;
    try {
      const d = await get<{ material: Material; stock: InventoryItem | null }>(
        '/materials/' + encodeURIComponent(materialId),
        c.signal,
      );
      if (c.signal.aborted) return;
      setSelectedStock(null);
      setEnrollOpen(false);
      setTab('materials');
      setMasterSheet({ mode: 'edit', material: d.material });
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const urlTab = p.get('tab');
    const urlAvail = p.get('availability') || '';
    const urlMat = p.get('material');
    if (['available', 'empty', 'uncounted', 'critical'].includes(urlAvail)) {
      setTab('inventory');
      setAvailability(urlAvail);
    } else if (urlTab === 'materials') {
      setTab('materials');
    } else if (urlTab === 'inventory') {
      setTab('inventory');
    }
    if (urlMat) {
      if (urlTab === 'materials') void openMasterByMaterialId(urlMat);
      else void openStockByMaterialId(urlMat);
    }
  }, [openMasterByMaterialId, openStockByMaterialId]);

  function switchTab(nextTab: ManageTab) {
    setTab(nextTab);
    setSelectedStock(null);
    setMasterSheet(null);
    setEnrollOpen(false);
    const url = new URL(window.location.href);
    url.searchParams.set('tab', nextTab);
    if (nextTab === 'materials') {
      url.searchParams.delete('availability');
    }
    url.searchParams.delete('material');
    window.history.replaceState(null, '', url.pathname + url.search);
  }

  function showSaved(message: string, action?: { label: string; onClick: () => void }) {
    setToast({ message, action });
    setRefresh((v) => v + 1);
  }

  const paging = (
    <div className="stock-pagination">
      <Button
        type="button"
        className="secondary small"
        disabled={!back.length || busy}
        onClick={() => {
          const prev = [...back];
          setCursor(prev.pop() ?? null);
          setBack(prev);
        }}
      >
        Sebelumnya
      </Button>
      <span className="r22-pagination-meta">
        {items.length} hasil · hal. {back.length + 1}
      </span>
      <Button
        type="button"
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
          <Button type="button" className="secondary small" onClick={() => setRefresh((v) => v + 1)}>
            Coba lagi
          </Button>
        </p>
      )}

      <div className="stock-tabs r22-manage-tabs" role="group" aria-label="Pengelolaan">
        {(
          [
            ['inventory', 'Stok & saldo awal'],
            ['materials', 'Master material'],
          ] as const
        ).map(([value, label]) => (
          <Button
            key={value}
            type="button"
            className={tab === value ? 'primary small' : 'secondary small'}
            aria-pressed={tab === value}
            onClick={() => switchTab(value)}
          >
            {label}
          </Button>
        ))}
      </div>

      <section className="panel">
        <div className="section-title r22-manage-toolbar">
          <div>
            <h2>{tab === 'inventory' ? 'Daftar stok R22' : 'Katalog master material'}</h2>
            <small>{checked ? `Diperbarui ${formatDate(checked)}` : ''}</small>
          </div>
          <div className="r22-manage-actions">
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
            {tab === 'inventory' ? (
              <Button
                type="button"
                className="primary small"
                onClick={() => {
                  setEnrollPreset(null);
                  setEnrollOpen(true);
                }}
              >
                <Icon name="plus" />
                Daftarkan material
              </Button>
            ) : (
              <Button
                type="button"
                className="primary small"
                onClick={() => setMasterSheet({ mode: 'create' })}
              >
                <Icon name="plus" />
                Tambah master material
              </Button>
            )}
          </div>
        </div>

        {tab === 'inventory' && (
          <FilterChipRow
            label="Filter kondisi stok"
            className="r22-manage-chips"
            chipClassName="r22-filter-chip"
            options={availabilityChips}
            value={availability}
            onChange={setAvailability}
          />
        )}

        <div
          className={`stock-filters r22-manage-filters${tab === 'inventory' ? ' r22-stock-filters' : ' r22-catalog-filters'}`}
        >
          <label>
            {tab === 'inventory' ? 'Cari stok R22' : 'Cari master material'}
            <Input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="MMID, nama, alias…"
            />
          </label>
          <label className="r22-checkbox-row r22-filter-checkbox">
            <input
              type="checkbox"
              checked={showInactive}
              onChange={(e) => setShowInactive(e.target.checked)}
            />
            Sertakan nonaktif
          </label>
        </div>

        {yolo.active && (
          <YoloBulkBar
            selectedCount={yoloSelected.size}
            totalVisible={items.length}
            busy={yoloBusy}
            onSelectAll={() =>
              setYoloSelected(
                new Set(
                  tab === 'inventory'
                    ? (items as InventoryItem[]).map((m) => m.inventoryId)
                    : (items as Material[]).map((m) => m.id),
                ),
              )
            }
            onClear={() => setYoloSelected(new Set())}
            deleteLabel={
              tab === 'inventory'
                ? `Keluarkan dari R22 (${yoloSelected.size})`
                : `Hapus master (${yoloSelected.size})`
            }
            onDelete={() => void startYoloDelete(tab, Array.from(yoloSelected))}
          />
        )}

        {tab === 'inventory' ? (
          <div className="stock-table stock-table-r22" aria-busy={busy}>
            <div className="stock-table-head">
              <span>Material</span>
              <span>Saldo</span>
            </div>
            {(items as InventoryItem[]).map((m) => {
              const isZero = m.initialized && decimalUnits(m.quantity) === 0n;
              const display = formatMaterialDisplay(m);
              const rowButton = (
                <button
                  type="button"
                  className={`stock-table-row${selectedStock?.inventoryId === m.inventoryId ? ' selected' : ''}`}
                  key={m.inventoryId}
                  onClick={() => setSelectedStock(m)}
                >
                  <span>
                    <strong>{display.title}</strong>
                    <span className="r22-row-sub">
                      <span className="code-text">{m.mmid}</span>
                      {display.spec ? ` · ${display.spec}` : ''}
                    </span>
                    {(m.critical || !m.active || !m.inventoryActive) && (
                      <span className="r22-inline-badges">
                        {m.critical && <span className="badge orange">Kritis</span>}
                        {(!m.active || !m.inventoryActive) && <span className="badge neutral">Nonaktif</span>}
                      </span>
                    )}
                  </span>
                  <span data-label="Saldo">
                    {m.initialized ? (
                      <>
                        <strong className={isZero ? 'r22-qty-zero' : undefined}>
                          {formatQuantity(m.quantity)} <small>{m.unit}</small>
                        </strong>
                        {isZero && <small className="r22-qty-zero-label">Stok nol</small>}
                      </>
                    ) : (
                      <>
                        <span className="badge orange">Belum dihitung</span>
                        <small>Konfirmasi saldo awal</small>
                      </>
                    )}
                  </span>
                </button>
              );
              if (!yolo.active) return rowButton;
              return (
                <div key={m.inventoryId} className="yolo-admin-row-wrap">
                  <input
                    type="checkbox"
                    className="yolo-row-checkbox"
                    aria-label={`Pilih ${m.mmid}`}
                    checked={yoloSelected.has(m.inventoryId)}
                    onChange={(e) => {
                      const nextSet = new Set(yoloSelected);
                      if (e.target.checked) nextSet.add(m.inventoryId);
                      else nextSet.delete(m.inventoryId);
                      setYoloSelected(nextSet);
                    }}
                  />
                  {rowButton}
                </div>
              );
            })}
            {!items.length &&
              (!ready ? (
                <TableSkeleton rows={5} />
              ) : (
                <EmptyState
                  title="Tidak ada material stok sesuai filter."
                  description="Ubah filter pencarian atau klik Daftarkan material untuk menambahkan ke stok R22."
                />
              ))}
          </div>
        ) : (
          <div className="stock-table stock-table-master" aria-busy={busy}>
            <div className="stock-table-head">
              <span>SAP/MMID</span>
              <span>Nama material</span>
              <span>Satuan & konversi</span>
              <span>Status R22</span>
            </div>
            {(items as Material[]).map((m) => {
              const display = formatMaterialDisplay(m);
              const rowButton = (
                <button
                  type="button"
                  className={`stock-table-row${masterSheet?.mode === 'edit' && masterSheet.material.id === m.id ? ' selected' : ''}`}
                  key={m.id}
                  onClick={() => setMasterSheet({ mode: 'edit', material: m })}
                >
                  <span data-label="SAP/MMID">
                    <strong className="code-text">{m.mmid}</strong>
                  </span>
                  <span>
                    <strong>{display.title}</strong>
                    {(display.spec || m.category) && (
                      <span className="r22-row-sub">
                        {[display.spec, m.category].filter(Boolean).join(' · ')}
                      </span>
                    )}
                    {(m.critical ||
                      !m.active ||
                      !m.conversionReviewed ||
                      (!m.packSize && m.sapUnit.toUpperCase() !== m.unit.toUpperCase())) && (
                      <span className="r22-inline-badges">
                        {m.critical && <span className="badge orange">Kritis</span>}
                        {!m.conversionReviewed && <span className="badge orange">Perlu tinjauan</span>}
                        {!m.packSize && m.sapUnit.toUpperCase() !== m.unit.toUpperCase() && (
                          <span className="badge orange">Perlu konversi</span>
                        )}
                        {!m.active && <span className="badge neutral">Nonaktif</span>}
                      </span>
                    )}
                  </span>
                  <span data-label="Satuan">
                    <strong>{m.unit}</strong>
                    <small>{conversionSummary(m)}</small>
                  </span>
                  <span data-label="Status R22">
                    {m.inStock ? (
                      <span className="badge success">Di R22</span>
                    ) : (
                      <span className="badge neutral">Belum di R22</span>
                    )}
                  </span>
                </button>
              );
              if (!yolo.active) return rowButton;
              return (
                <div key={m.id} className="yolo-admin-row-wrap">
                  <input
                    type="checkbox"
                    className="yolo-row-checkbox"
                    aria-label={`Pilih ${m.mmid}`}
                    checked={yoloSelected.has(m.id)}
                    onChange={(e) => {
                      const nextSet = new Set(yoloSelected);
                      if (e.target.checked) nextSet.add(m.id);
                      else nextSet.delete(m.id);
                      setYoloSelected(nextSet);
                    }}
                  />
                  {rowButton}
                </div>
              );
            })}
            {!items.length &&
              (!ready ? (
                <TableSkeleton rows={5} />
              ) : (
                <EmptyState
                  title="Master material tidak ditemukan."
                  description="Coba kata kunci lain atau klik Tambah master material."
                />
              ))}
          </div>
        )}

        {paging}
      </section>

      <Overlay
        open={!!selectedStock}
        onClose={() => setSelectedStock(null)}
        title={selectedStock ? `${selectedStock.mmid} · Kelola stok R22` : 'Kelola stok R22'}
        kind="sheet"
        className="r22-manage-sheet"
        onNavigate={
          tab === 'inventory'
            ? (direction) => {
                const list = items as InventoryItem[];
                const i = list.findIndex((m) => m.inventoryId === selectedStock?.inventoryId);
                const target = list[i + direction];
                if (i >= 0 && target) setSelectedStock(target);
              }
            : undefined
        }
      >
        {selectedStock && (
          <StockActionSheet
            key={`${selectedStock.inventoryId}-${selectedStock.inventoryVersion}`}
            item={selectedStock}
            onClose={() => setSelectedStock(null)}
            onEditMaster={() => void openMasterByMaterialId(selectedStock.id)}
            onOverrideBalance={() => {
              const target = selectedStock;
              setSelectedStock(null);
              openOverrideModal(target);
            }}
            onYoloDelete={() => void startYoloDelete('inventory', [selectedStock.inventoryId])}
            onSaved={(message) => {
              setSelectedStock(null);
              showSaved(message);
            }}
          />
        )}
      </Overlay>

      <Overlay
        open={enrollOpen}
        onClose={() => {
          setEnrollOpen(false);
          setEnrollPreset(null);
        }}
        title="Daftarkan material ke stok R22"
        kind="sheet"
        className="r22-manage-sheet"
      >
        {enrollOpen && (
          <EnrollmentSheet
            preset={enrollPreset}
            onClose={() => {
              setEnrollOpen(false);
              setEnrollPreset(null);
            }}
            onOpenExisting={(m) => {
              setEnrollOpen(false);
              setEnrollPreset(null);
              void openStockByMaterialId(m.id);
            }}
            onEnrolled={(material, withOpening) => {
              setEnrollOpen(false);
              setEnrollPreset(null);
              showSaved(
                withOpening
                  ? `${material.mmid} terdaftar dan saldo awal tersimpan.`
                  : `${material.mmid} terdaftar di stok R22.`,
                withOpening
                  ? undefined
                  : {
                      label: 'Konfirmasi saldo awal',
                      onClick: () => void openStockByMaterialId(material.id),
                    },
              );
            }}
          />
        )}
      </Overlay>

      <Overlay
        open={!!masterSheet}
        onClose={() => setMasterSheet(null)}
        title={
          masterSheet?.mode === 'edit'
            ? `${masterSheet.material.mmid} · Edit master material`
            : 'Tambah master material'
        }
        kind="sheet"
        className="r22-manage-sheet"
        onNavigate={
          tab === 'materials' && masterSheet?.mode === 'edit'
            ? (direction) => {
                const list = items as Material[];
                const i = list.findIndex((m) => m.id === masterSheet.material.id);
                const target = list[i + direction];
                if (i >= 0 && target) setMasterSheet({ mode: 'edit', material: target });
              }
            : undefined
        }
      >
        {masterSheet && (
          <MasterEditorSheet
            key={
              masterSheet.mode === 'edit'
                ? `edit-${masterSheet.material.id}-${masterSheet.material.version}`
                : 'create'
            }
            material={masterSheet.mode === 'edit' ? masterSheet.material : null}
            onClose={() => setMasterSheet(null)}
            onOpenStock={(id) => void openStockByMaterialId(id)}
            onStartEnroll={(m) => {
              setMasterSheet(null);
              setTab('inventory');
              setEnrollPreset(m);
              setEnrollOpen(true);
            }}
            onYoloDelete={(id) => void startYoloDelete('materials', [id])}
            onSaved={(message, createdForOpeningId) => {
              setMasterSheet(null);
              showSaved(
                message,
                createdForOpeningId
                  ? {
                      label: 'Konfirmasi saldo awal',
                      onClick: () => void openStockByMaterialId(createdForOpeningId),
                    }
                  : undefined,
              );
            }}
          />
        )}
      </Overlay>

      <Overlay
        open={!!overrideItem}
        onClose={() => !overrideBusy && setOverrideItem(null)}
        title={overrideItem ? `Timpa saldo R22 · ${overrideItem.mmid}` : 'Timpa saldo R22'}
      >
        {overrideItem && (
          <form
            className="form-stack"
            onSubmit={async (e) => {
              e.preventDefault();
              setOverrideBusy(true);
              setOverrideError('');
              try {
                const normalized = localDecimal(overrideQty.trim());
                await yoloFetch('/consumables/api/yolo/inventory/override-balance', {
                  method: 'POST',
                  body: JSON.stringify({
                    materialId: overrideItem.id,
                    quantity: normalized,
                    initialized: overrideInit,
                    reason: overrideReason.trim(),
                    mode: overrideRaw ? 'raw' : 'adjustment',
                  }),
                });
                const msg = `Saldo ${overrideItem.mmid} diubah menjadi ${formatQuantity(normalized)} ${overrideItem.unit}.`;
                setOverrideItem(null);
                showSaved(msg);
              } catch (err) {
                setOverrideError((err as Error).message);
              } finally {
                setOverrideBusy(false);
              }
            }}
          >
            {overrideError && (
              <p className="notice error" role="alert">
                {overrideError}
              </p>
            )}
            <p className="fine">
              Saldo saat ini:{' '}
              <strong>
                {formatQuantity(overrideItem.quantity)} {overrideItem.unit}
              </strong>
            </p>
            <label>
              Saldo target ({overrideItem.unit})
              <Input
                required
                inputMode="decimal"
                value={overrideQty}
                disabled={overrideBusy}
                onChange={(e) => setOverrideQty(e.target.value)}
              />
            </label>
            <label>
              Alasan koreksi
              <Input
                required
                maxLength={500}
                value={overrideReason}
                disabled={overrideBusy}
                onChange={(e) => setOverrideReason(e.target.value)}
              />
            </label>
            <label className="r22-checkbox-row">
              <input
                type="checkbox"
                checked={overrideInit}
                disabled={overrideBusy}
                onChange={(e) => setOverrideInit(e.target.checked)}
              />
              Tandai sudah dihitung (initialized)
            </label>
            <label className="yolo-force-check">
              <input
                type="checkbox"
                checked={overrideRaw}
                disabled={overrideBusy}
                onChange={(e) => setOverrideRaw(e.target.checked)}
              />
              <span>
                <strong>Timpa kolom inventory.quantity langsung (abaikan ledger)</strong>
                <small>
                  Default membuat movement adjustment agar reconcile tetap sinkron. Centang jika hanya ingin
                  menimpa kolom quantity secara mentah.
                </small>
              </span>
            </label>
            <div className="form-actions">
              <Button
                type="button"
                className="secondary"
                disabled={overrideBusy}
                onClick={() => setOverrideItem(null)}
              >
                Batal
              </Button>
              <Button type="submit" className="danger" busy={overrideBusy}>
                Terapkan saldo (YOLO)
              </Button>
            </div>
          </form>
        )}
      </Overlay>

      <YoloConfirmDialog
        open={!!yoloDeleteState}
        onClose={() => !yoloBusy && setYoloDeleteState(null)}
        onConfirm={async () => {
          if (!yoloDeleteState) return;
          setYoloBusy(true);
          setYoloDeleteError('');
          try {
            const endpoint =
              yoloDeleteState.kind === 'inventory'
                ? '/consumables/api/yolo/inventory/delete'
                : '/consumables/api/yolo/materials/delete';
            const res = await yoloFetch<{ deletedCount: number }>(endpoint, {
              method: 'POST',
              body: JSON.stringify({ ids: yoloDeleteState.ids }),
            });
            setYoloDeleteState(null);
            setSelectedStock(null);
            setMasterSheet(null);
            setYoloSelected(new Set());
            showSaved(
              yoloDeleteState.kind === 'inventory'
                ? `${res.deletedCount} item dikeluarkan dari stok R22.`
                : `${res.deletedCount} master material dihapus permanen.`,
            );
          } catch (err) {
            setYoloDeleteError((err as Error).message);
          } finally {
            setYoloBusy(false);
          }
        }}
        busy={yoloBusy}
        error={yoloDeleteError}
        title={
          yoloDeleteState?.kind === 'inventory'
            ? `Keluarkan ${yoloDeleteState.ids.length} item dari R22?`
            : `Hapus ${yoloDeleteState?.ids.length ?? 0} master material permanen?`
        }
        description={yoloDeleteState?.preview.summary}
        impacts={yoloDeleteState?.preview.impacts}
        warnings={yoloDeleteState?.preview.warnings}
        requireTyped={requiresTypedYoloConfirmation({
          count: yoloDeleteState?.ids.length,
          heavyCascade: yoloDeleteState?.preview.heavyCascade,
        })}
      />

      <Toast message={toast?.message || ''} action={toast?.action} onDismiss={() => setToast(null)} />
    </>
  );
}

function StockActionSheet({
  item,
  onClose,
  onEditMaster,
  onOverrideBalance,
  onYoloDelete,
  onSaved,
}: {
  item: InventoryItem;
  onClose: () => void;
  onEditMaster: () => void;
  onOverrideBalance: () => void;
  onYoloDelete: () => void;
  onSaved: (message: string) => void;
}) {
  const yolo = useYoloMode();
  const [subTab, setSubTab] = useState<StockSubTab>('balance');
  const tabIds = useId();
  const tabs: { id: StockSubTab; label: string }[] = [
    { id: 'balance', label: item.initialized ? 'Koreksi saldo' : 'Konfirmasi saldo awal' },
    { id: 'status', label: 'Status stok' },
  ];

  const display = formatMaterialDisplay(item);

  return (
    <div className="r22-sheet-body">
      <div className="r22-sheet-summary">
        <div className="r22-sheet-summary-head">
          <div>
            <h3>{display.title}</h3>
            <p className="muted">
              <span className="code-text">{item.mmid}</span>
              {display.spec ? ` · ${display.spec}` : ''}
            </p>
          </div>
          <Button type="button" className="secondary small" onClick={onEditMaster}>
            Edit master
          </Button>
        </div>
        <div className="r22-sheet-stats">
          <div>
            <small>Saldo saat ini</small>
            <strong>
              {item.initialized ? `${formatQuantity(item.quantity)} ${item.unit}` : 'Belum dihitung'}
            </strong>
          </div>
          <div>
            <small>Status</small>
            <span className={`badge ${item.inventoryActive ? 'success' : 'neutral'}`}>
              {item.inventoryActive ? 'Aktif' : 'Nonaktif'}
            </span>
          </div>
        </div>
        {(item.packSize || (item.sapUnit && item.sapUnit.toUpperCase() !== item.unit.toUpperCase())) && (
          <small className="muted">Konversi SAP: {conversionSummary(item)}</small>
        )}
      </div>

      <div className="r22-sheet-tabs" role="tablist" aria-label="Tindakan stok R22">
        {tabs.map((t, i) => (
          <button
            key={t.id}
            id={`${tabIds}-${t.id}`}
            type="button"
            role="tab"
            aria-selected={subTab === t.id}
            tabIndex={subTab === t.id ? 0 : -1}
            onClick={() => setSubTab(t.id)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                e.preventDefault();
                const nextTab = tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
                setSubTab(nextTab.id);
                document.getElementById(`${tabIds}-${nextTab.id}`)?.focus();
              }
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div role="tabpanel" aria-labelledby={`${tabIds}-${subTab}`} className="r22-sheet-tabpanel">
        {subTab === 'status' ? (
          <InventoryEditor
            key={`status-${item.inventoryId}-${item.inventoryVersion}`}
            item={item}
            onClose={onClose}
            onSaved={onSaved}
          />
        ) : (
          <StockTransactionForm
            key={`balance-${item.inventoryId}-${item.inventoryVersion}`}
            item={item}
            kind={item.initialized ? 'adjustment' : 'opening'}
            onClose={onClose}
            onSaved={onSaved}
          />
        )}
      </div>
      {yolo.active && (
        <div className="yolo-danger-zone">
          <div className="yolo-danger-zone-head">
            <strong>YOLO-MODE Stok R22</strong>
            <span className="yolo-badge-pill">YOLO</span>
          </div>
          <div className="yolo-danger-actions">
            <Button type="button" className="secondary small" onClick={onOverrideBalance}>
              Override Saldo (YOLO)
            </Button>
            <Button type="button" className="danger small" onClick={onYoloDelete}>
              Keluarkan dari R22
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function StockTransactionForm({
  item,
  kind,
  onClose,
  onSaved,
}: {
  item: InventoryItem;
  kind: 'opening' | 'adjustment';
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [amount, setAmount] = useState(''),
    [reason, setReason] = useState(''),
    [qtyTouched, setQtyTouched] = useState(false),
    [reasonTouched, setReasonTouched] = useState(false),
    [submitted, setSubmitted] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [success, setSuccess] = useState(false),
    [pending, setPending] = useState<{ fingerprint: string; key: string } | null>(null);
  const confirm = useConfirmation();
  const id = useId();

  const parsed = parseCountInput(
    amount,
    item.decimalAllowed,
    item.unit,
    kind === 'adjustment' ? item.quantity : undefined,
  );
  const after = parsed.value;
  const showQtyError = (qtyTouched || submitted) && !!parsed.error;
  const reasonError = !reason.trim() ? 'Isi alasan atau keterangan hitung fisik.' : '';
  const showReasonError = (reasonTouched || submitted) && !!reasonError;

  const delta =
    after !== null && kind === 'adjustment' ? decimalUnits(after) - decimalUnits(item.quantity) : null;
  const deltaText =
    delta !== null
      ? `${delta > 0n ? '+' : ''}${formatQuantity(decimalString(delta))} ${item.unit}`
      : 'Belum diisi';

  return (
    <form
      noValidate
      className="form-stack r22-manage-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy || success) return;
        setSubmitted(true);
        if (parsed.error) {
          document.getElementById(`${id}-qty`)?.focus();
          return;
        }
        if (reasonError) {
          document.getElementById(`${id}-reason`)?.focus();
          return;
        }
        const body = {
          materialId: item.id,
          quantity: localDecimal(amount),
          reason: reason.trim(),
          expectedVersion: item.inventoryVersion,
        };
        const confirmBody =
          kind === 'adjustment'
            ? `Koreksi ${item.mmid} di R22: ubah saldo dari ${formatQuantity(item.quantity)} ${item.unit} menjadi ${formatQuantity(after!)} ${item.unit} (selisih ${deltaText})?`
            : `${countLabels[kind]} ${item.mmid} di R22: jumlah fisik ${formatQuantity(after!)} ${item.unit}?`;
        if (
          !(await confirm(confirmBody, {
            title: `Konfirmasi ${countLabels[kind]}`,
            confirmLabel: `Simpan ${countLabels[kind]}`,
            variant: 'primary',
          }))
        )
          return;
        const fingerprint = JSON.stringify(body),
          key = pending?.fingerprint === fingerprint ? pending.key : crypto.randomUUID();
        setPending({ fingerprint, key });
        setBusy(true);
        setError('');
        try {
          const result = await send<{ movement: { id: string } }>(
            kind === 'opening' ? '/opening-balances' : '/adjustments',
            body,
            'POST',
            key,
          );
          setSuccess(true);
          onSaved(`${countLabels[kind]} tersimpan. ID ${result.movement.id}.`);
        } catch (err) {
          setError(
            (err as Error).message +
              ' Jika koneksi terputus, coba simpan lagi dari form ini dengan data yang sama.',
          );
        } finally {
          setBusy(false);
        }
      }}
    >
      {kind === 'adjustment' && (
        <p className="read-only">
          Masukkan <strong>total hasil hitung fisik aktual</strong> di ruang R22 (bukan angka tambah/kurang).
          Saldo sistem akan disesuaikan ke angka tersebut.
        </p>
      )}
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}

      <div className="r22-field">
        <label htmlFor={`${id}-qty`}>Jumlah fisik</label>
        <small id={`${id}-qty-hint`} className="muted">
          Satuan: {item.unit} (
          {item.decimalAllowed ? 'mendukung desimal dengan koma' : 'hanya bilangan bulat'}).
        </small>
        <div className="r22-unit-field">
          <Input
            id={`${id}-qty`}
            required
            inputMode={item.decimalAllowed ? 'decimal' : 'numeric'}
            value={amount}
            aria-invalid={showQtyError ? 'true' : 'false'}
            aria-describedby={showQtyError ? `${id}-qty-hint ${id}-qty-err` : `${id}-qty-hint`}
            onBlur={() => setQtyTouched(true)}
            onChange={(e) => {
              setAmount(e.target.value);
              setError('');
            }}
            placeholder={kind === 'opening' ? '0 atau hasil hitung fisik' : 'Total fisik aktual'}
          />
          <span className="r22-unit-suffix" aria-hidden="true">
            {item.unit}
          </span>
        </div>
        {showQtyError && (
          <p id={`${id}-qty-err`} className="r22-field-error">
            {parsed.error}
          </p>
        )}
      </div>

      <div className="r22-field">
        <label htmlFor={`${id}-reason`}>Alasan / keterangan hitung fisik</label>
        <Textarea
          id={`${id}-reason`}
          name="reason"
          required
          maxLength={500}
          value={reason}
          aria-invalid={showReasonError ? 'true' : 'false'}
          aria-describedby={showReasonError ? `${id}-reason-err` : undefined}
          onBlur={() => setReasonTouched(true)}
          onChange={(e) => {
            setReason(e.target.value);
            setError('');
          }}
          placeholder={
            kind === 'opening'
              ? 'Contoh: Hitung fisik awal ruang R22'
              : 'Contoh: Hasil stock opname ruang R22'
          }
        />
        {showReasonError && (
          <p id={`${id}-reason-err`} className="r22-field-error">
            {reasonError}
          </p>
        )}
      </div>

      <div className="stock-preview">
        {kind === 'adjustment' ? (
          <div className="r22-delta-grid">
            <div>
              <span>Saldo saat ini</span>
              <strong>
                {formatQuantity(item.quantity)} {item.unit}
              </strong>
            </div>
            <div>
              <span>Target fisik</span>
              <strong>{after !== null ? `${formatQuantity(after)} ${item.unit}` : 'Belum diisi'}</strong>
            </div>
            <div>
              <span>Selisih</span>
              <strong
                className={
                  delta !== null && delta < 0n
                    ? 'negative-text'
                    : delta !== null && delta > 0n
                      ? 'positive-text'
                      : ''
                }
              >
                {deltaText}
              </strong>
            </div>
          </div>
        ) : (
          <>
            <span>Saldo sesuai hitung fisik</span>
            <strong>{after !== null ? `${formatQuantity(after)} ${item.unit}` : 'Belum diisi'}</strong>
          </>
        )}
        <small>Saldo dan versi diperiksa kembali oleh server.</small>
      </div>

      <div className="form-actions">
        <Button type="button" className="secondary" onClick={onClose}>
          Batal
        </Button>
        <Button className="primary" busy={busy} disabled={success}>
          Simpan {countLabels[kind].toLowerCase()}
        </Button>
      </div>
    </form>
  );
}

function InventoryEditor({
  item,
  onClose,
  onSaved,
}: {
  item: InventoryItem;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [active, setActive] = useState(item.inventoryActive),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const hasPositiveStock = decimalUnits(item.quantity) > 0n;

  return (
    <form
      noValidate
      className="form-stack r22-manage-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setError('');
        setBusy(true);
        try {
          await send(
            '/inventory/' + item.inventoryId,
            {
              materialId: item.id,
              rack: '',
              active,
              version: item.inventoryVersion,
            },
            'PATCH',
          );
          onSaved(`Status stok ${item.mmid} tersimpan.`);
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      <div className="r22-field">
        <label className="r22-checkbox-row">
          <input
            type="checkbox"
            name="active"
            checked={active}
            onChange={(e) => setActive(e.target.checked)}
          />
          Daftar stok aktif
        </label>
        {hasPositiveStock && (
          <small className="muted">
            Saldo masih {formatQuantity(item.quantity)} {item.unit}. Penonaktifan hanya diperbolehkan saat
            saldo nol.
          </small>
        )}
      </div>
      <div className="form-actions">
        <Button type="button" className="secondary" onClick={onClose}>
          Tutup
        </Button>
        <Button className="primary" busy={busy}>
          Simpan status
        </Button>
      </div>
    </form>
  );
}

function CatalogEnrollSearch({
  onSelectNew,
  onOpenExisting,
}: {
  onSelectNew: (m: MaterialSearchResult) => void;
  onOpenExisting: (m: MaterialSearchResult) => void;
}) {
  const [query, setQuery] = useState(''),
    [items, setItems] = useState<MaterialSearchResult[]>([]),
    [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [active, setActive] = useState(0);
  const id = useId(),
    container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const dismiss = (e: PointerEvent) => {
      if (!container.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, []);

  useEffect(() => {
    const c = new AbortController();
    if (!query.trim()) {
      setItems([]);
      setBusy(false);
      return;
    }
    const timer = setTimeout(() => {
      setBusy(true);
      setError('');
      get<{ items: MaterialSearchResult[] }>('/catalog-search?' + new URLSearchParams({ q: query }), c.signal)
        .then((d) => {
          if (c.signal.aborted) return;
          setItems(d.items);
          setActive(0);
          setOpen(true);
        })
        .catch((e) => {
          if ((e as Error).name !== 'AbortError') setError((e as Error).message);
        })
        .finally(() => {
          if (!c.signal.aborted) setBusy(false);
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      c.abort();
    };
  }, [query]);

  const pick = (m: MaterialSearchResult) => {
    setOpen(false);
    setQuery('');
    setItems([]);
    if (m.inventoryId) onOpenExisting(m);
    else onSelectNew(m);
  };

  return (
    <div className="r22-search" ref={container}>
      <label htmlFor={id}>
        Cari master material
        <small>Ketik MMID, nama umum, alias, atau deskripsi SAP</small>
      </label>
      <div className="r22-search-field">
        <Icon name="search" />
        <input
          id={id}
          type="text"
          autoComplete="off"
          spellCheck={false}
          value={query}
          placeholder="Contoh: 10023456 atau Baut M16"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open && !!query.trim()}
          aria-controls={`${id}-options`}
          aria-activedescendant={open && items.length ? `${id}-${active}` : undefined}
          onFocus={() => {
            if (items.length) setOpen(true);
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && open && query.trim()) {
              setOpen(false);
              e.preventDefault();
              e.stopPropagation();
            }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setOpen(true);
              setActive((v) =>
                items.length ? (v + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length : 0,
              );
            }
            if (e.key === 'Enter' && open && items[active]) {
              e.preventDefault();
              pick(items[active]);
            }
          }}
        />
        {query && (
          <button
            type="button"
            className="r22-search-clear"
            aria-label="Hapus pencarian"
            onClick={() => {
              setQuery('');
              setItems([]);
              setOpen(false);
              document.getElementById(id)?.focus();
            }}
          >
            <Icon name="x" />
          </button>
        )}
      </div>
      {busy && <small role="status">Mencari katalog master…</small>}
      {error && (
        <p role="alert" className="r22-field-error">
          {error}
        </p>
      )}
      {open && query.trim() && (
        <div
          id={`${id}-options`}
          role="listbox"
          aria-label="Hasil pencarian master material"
          className="r22-search-options"
        >
          {!busy && !items.length ? (
            <p className="empty">Master material tidak ditemukan.</p>
          ) : (
            items.map((m, i) => (
              <div
                role="option"
                id={`${id}-${i}`}
                tabIndex={-1}
                aria-selected={i === active}
                className={i === active ? 'highlight' : ''}
                key={m.id}
                onPointerMove={() => setActive(i)}
                onPointerDown={(e) => {
                  e.preventDefault();
                  pick(m);
                }}
              >
                <div className="r22-search-option-top">
                  <strong>
                    <span className="code-text">{m.mmid}</span> · {formatMaterialDisplay(m).title}
                  </strong>
                  <span className={`badge ${m.inventoryId ? 'neutral' : 'success'}`}>
                    {m.inventoryId ? 'Sudah di R22' : 'Belum di R22'}
                  </span>
                </div>
                {formatMaterialDisplay(m).spec && <small>{formatMaterialDisplay(m).spec}</small>}
                <span>
                  {m.inventoryId
                    ? 'Sudah terdaftar di stok R22 · Klik untuk membuka kelola stok'
                    : `Satuan R22: ${m.unit}`}
                </span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function EnrollmentSheet({
  preset,
  onClose,
  onOpenExisting,
  onEnrolled,
}: {
  preset: Material | null;
  onClose: () => void;
  onOpenExisting: (m: MaterialSearchResult) => void;
  onEnrolled: (m: Material, withOpening: boolean) => void;
}) {
  const [selected, setSelected] = useState<Material | null>(preset),
    [withOpening, setWithOpening] = useState(false),
    [amount, setAmount] = useState(''),
    [reason, setReason] = useState(''),
    [submitted, setSubmitted] = useState(false),
    [enrolledId, setEnrolledId] = useState<string | null>(null),
    [pending, setPending] = useState<{ fingerprint: string; key: string } | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const confirm = useConfirmation();
  const id = useId();

  const parsed =
    selected && withOpening ? parseCountInput(amount, selected.decimalAllowed, selected.unit) : null;
  const showQtyError = submitted && withOpening && !!parsed?.error;
  const reasonError = withOpening && !reason.trim() ? 'Isi alasan atau keterangan hitung fisik.' : '';
  const showReasonError = submitted && !!reasonError;

  return (
    <form
      noValidate
      className="form-stack r22-manage-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        setSubmitted(true);
        setError('');
        if (!selected) {
          setError('Pilih master material yang belum terdaftar di R22 terlebih dahulu.');
          return;
        }
        if (withOpening && (parsed?.error || reasonError)) return;

        if (withOpening) {
          const ok = await confirm(
            `Daftarkan ${selected.mmid} ke stok R22 dan konfirmasi saldo awal ${formatQuantity(parsed!.value!)} ${selected.unit}?`,
            {
              title: 'Konfirmasi pendaftaran & saldo awal',
              confirmLabel: 'Daftarkan & simpan saldo',
              variant: 'primary',
            },
          );
          if (!ok) return;
        }

        setBusy(true);
        try {
          let targetInvId = enrolledId;
          if (!targetInvId) {
            const inv = await send<{ id: string }>('/inventory', {
              materialId: selected.id,
              rack: '',
              active: true,
            });
            targetInvId = inv.id;
            setEnrolledId(inv.id);
          }
          if (withOpening) {
            const body = {
              materialId: selected.id,
              quantity: localDecimal(amount),
              reason: reason.trim(),
              expectedVersion: 1,
            };
            const fp = JSON.stringify(body),
              key = pending?.fingerprint === fp ? pending.key : crypto.randomUUID();
            setPending({ fingerprint: fp, key });
            await send('/opening-balances', body, 'POST', key);
          }
          onEnrolled(selected, withOpening);
        } catch (err) {
          setError(
            enrolledId
              ? `Material sudah terdaftar di stok R22, tetapi konfirmasi saldo awal gagal: ${(err as Error).message}`
              : (err as Error).message,
          );
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="muted">Pilih material dari katalog master untuk didaftarkan ke daftar stok ruang R22.</p>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}

      {!selected ? (
        <CatalogEnrollSearch onSelectNew={(m) => setSelected(m)} onOpenExisting={onOpenExisting} />
      ) : (
        <div className="r22-selected-card">
          {(() => {
            const display = formatMaterialDisplay(selected);
            return (
              <div>
                <small className="code-text">{selected.mmid}</small>
                <strong>{display.title}</strong>
                <small className="muted">
                  {[display.spec, `Satuan ${selected.unit}`].filter(Boolean).join(' · ')}
                </small>
              </div>
            );
          })()}
          {!enrolledId && (
            <Button
              type="button"
              className="secondary small"
              onClick={() => {
                setSelected(null);
                setError('');
              }}
            >
              Ganti
            </Button>
          )}
        </div>
      )}

      {selected && (
        <>
          <label className="r22-checkbox-row">
            <input
              type="checkbox"
              checked={withOpening}
              disabled={!!enrolledId && withOpening}
              onChange={(e) => setWithOpening(e.target.checked)}
            />
            Sekalian konfirmasi saldo awal sekarang
          </label>

          {withOpening && (
            <div className="r22-chained-box">
              <div className="r22-field">
                <label htmlFor={`${id}-open-qty`}>Jumlah fisik</label>
                <small id={`${id}-open-hint`} className="muted">
                  Satuan: {selected.unit} (
                  {selected.decimalAllowed ? 'mendukung desimal dengan koma' : 'hanya bilangan bulat'}).
                </small>
                <div className="r22-unit-field">
                  <Input
                    id={`${id}-open-qty`}
                    required
                    inputMode={selected.decimalAllowed ? 'decimal' : 'numeric'}
                    value={amount}
                    aria-invalid={showQtyError ? 'true' : 'false'}
                    aria-describedby={showQtyError ? `${id}-open-hint ${id}-open-err` : `${id}-open-hint`}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder="0 atau hasil hitung fisik"
                  />
                  <span className="r22-unit-suffix" aria-hidden="true">
                    {selected.unit}
                  </span>
                </div>
                {showQtyError && (
                  <p id={`${id}-open-err`} className="r22-field-error">
                    {parsed?.error}
                  </p>
                )}
              </div>

              <div className="r22-field">
                <label htmlFor={`${id}-open-reason`}>Alasan / keterangan hitung fisik</label>
                <Textarea
                  id={`${id}-open-reason`}
                  required
                  maxLength={500}
                  value={reason}
                  aria-invalid={showReasonError ? 'true' : 'false'}
                  aria-describedby={showReasonError ? `${id}-open-reason-err` : undefined}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Contoh: Hitung fisik awal saat pendaftaran R22"
                />
                {showReasonError && (
                  <p id={`${id}-open-reason-err`} className="r22-field-error">
                    {reasonError}
                  </p>
                )}
              </div>
            </div>
          )}
        </>
      )}

      <div className="form-actions">
        <Button type="button" className="secondary" onClick={onClose}>
          Batal
        </Button>
        <Button className="primary" busy={busy}>
          {enrolledId
            ? 'Ulangi simpan saldo awal'
            : withOpening
              ? 'Daftarkan & simpan saldo awal'
              : 'Daftarkan material'}
        </Button>
      </div>
    </form>
  );
}

function MasterEditorSheet({
  material,
  onClose,
  onOpenStock,
  onStartEnroll,
  onYoloDelete,
  onSaved,
}: {
  material: Material | null;
  onClose: () => void;
  onOpenStock: (materialId: string) => void;
  onStartEnroll: (m: Material) => void;
  onYoloDelete: (materialId: string) => void;
  onSaved: (message: string, createdForOpeningId?: string) => void;
}) {
  const yolo = useYoloMode();
  const yoloUnlock = !!(material && yolo.active);
  const [mmid, setMmid] = useState(material?.mmid || ''),
    [description, setDescription] = useState(material?.description || ''),
    [unit, setUnit] = useState(material?.unit || ''),
    [sapUnit, setSapUnit] = useState(material?.sapUnit || ''),
    [packSize, setPackSize] = useState(editableDecimal(material?.packSize)),
    [decimalAllowed, setDecimalAllowed] = useState(material?.decimalAllowed ?? false),
    [critical, setCritical] = useState(material?.critical ?? false),
    [active, setActive] = useState(material?.active ?? true),
    [reviewed, setReviewed] = useState(material?.conversionReviewed ?? true);
  const [alsoEnroll, setAlsoEnroll] = useState(false),
    [createdId, setCreatedId] = useState<string | null>(null);
  const [packTouched, setPackTouched] = useState(false),
    [generatingMmid, setGeneratingMmid] = useState(false),
    [submitted, setSubmitted] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const formId = useId();
  const autoFilledRef = useRef<string | null>(null);

  const sapTrimmed = sapUnit.trim();
  const unitTrimmed = unit.trim();
  const requiresPackSize = Boolean(
    sapTrimmed && unitTrimmed && sapTrimmed.toUpperCase() !== unitTrimmed.toUpperCase(),
  );

  const applyUnits = (nextSap: string, nextUnit: string) => {
    setSapUnit(nextSap);
    setUnit(nextUnit);
    const currentTrimmed = packSize.trim();
    const suggested = standardUnitFactor(nextSap, nextUnit);
    if (suggested && (!currentTrimmed || currentTrimmed === autoFilledRef.current)) {
      setPackSize(suggested);
      autoFilledRef.current = suggested;
    } else if (
      nextSap.trim() &&
      nextUnit.trim() &&
      nextSap.trim().toUpperCase() === nextUnit.trim().toUpperCase() &&
      currentTrimmed === autoFilledRef.current
    ) {
      setPackSize('');
      autoFilledRef.current = null;
    }
  };

  let packError = '';
  let conversionPreview = '';
  if (packSize.trim()) {
    try {
      const unitsPerPack = decimalUnits(localDecimal(packSize));
      if (unitsPerPack <= 0n) throw Error();
      const normalized = decimalString(unitsPerPack);
      const twoPacks = decimalString(unitsPerPack * 2n);
      conversionPreview = `1 ${sapTrimmed || 'SAP'} = ${formatQuantity(normalized)} ${unitTrimmed || 'R22'} · Contoh: 2 ${sapTrimmed || 'SAP'} → ${formatQuantity(twoPacks)} ${unitTrimmed || 'R22'}.`;
    } catch {
      packError = 'Faktor konversi SAP harus berupa angka lebih besar dari nol (gunakan koma untuk desimal).';
    }
  } else if (requiresPackSize) {
    packError = 'Faktor konversi wajib diisi saat Satuan SAP berbeda dari Satuan R22.';
  } else {
    conversionPreview =
      sapTrimmed && unitTrimmed
        ? `1 ${sapTrimmed} = 1 ${unitTrimmed} (satuan sama, tidak perlu konversi).`
        : 'Isi Satuan SAP dan Satuan R22 untuk menentukan rasio konversi.';
  }
  const showPackError = (packTouched || submitted) && !!packError;

  return (
    <form
      noValidate
      className="form-stack r22-manage-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        setSubmitted(true);
        setError('');
        const f = new FormData(e.currentTarget);
        const commonNameValue = String(f.get('commonName') ?? '').trim();
        if (!mmid.trim() || !description.trim() || !sapTrimmed || !unitTrimmed) {
          setError(
            'Lengkapi seluruh kolom wajib (MMID, Nama / deskripsi material, Satuan SAP, dan Satuan R22).',
          );
          return;
        }
        if (requiresPackSize && !packSize.trim()) {
          setError('Faktor konversi SAP wajib diisi jika Satuan SAP berbeda dari Satuan R22.');
          document.getElementById(`${formId}-pack-size`)?.focus();
          return;
        }
        let normalizedPack: string | null = null;
        if (packSize.trim()) {
          try {
            const p = decimalUnits(localDecimal(packSize));
            if (p <= 0n) throw Error();
            normalizedPack = localDecimal(packSize);
          } catch {
            setError('Konversi SAP harus berupa angka lebih besar dari nol.');
            document.getElementById(`${formId}-pack-size`)?.focus();
            return;
          }
        }

        const body = {
          mmid: material?.mmid || mmid.trim(),
          description: description.trim(),
          commonName: commonNameValue,
          unit: unitTrimmed,
          sapUnit: sapTrimmed,
          // Aliases are no longer edited here; keep any that came from SAP/CSV naming imports.
          aliases: material ? material.aliases : '',
          decimalAllowed,
          category: material ? material.category : '',
          mrpType: material ? material.mrpType : '',
          critical,
          active: material ? active : true,
          packSize: normalizedPack,
          ...(material ? { version: material.version } : {}),
        };

        setBusy(true);
        try {
          let targetId = material?.id || createdId;
          if (!targetId) {
            const savedMat = await send<{ id: string }>('/materials', body, 'POST');
            targetId = savedMat.id;
            setCreatedId(targetId);
          } else if (material) {
            await send('/materials/' + material.id, body, 'PATCH');
          }

          if (!material && alsoEnroll && targetId) {
            await send('/inventory', {
              materialId: targetId,
              rack: '',
              active: true,
            });
            onSaved(`Master ${body.mmid} tersimpan dan didaftarkan ke stok R22.`, targetId);
            return;
          }

          onSaved(material ? `Master ${material.mmid} diperbarui.` : `Master ${body.mmid} ditambahkan.`);
        } catch (err) {
          setError(
            !material && createdId
              ? `Master material sudah tersimpan, tetapi pendaftaran stok R22 gagal: ${(err as Error).message}`
              : (err as Error).message,
          );
        } finally {
          setBusy(false);
        }
      }}
    >
      <datalist id={`${formId}-sap-units`}>
        {R22_SAP_UNIT_PRESETS.map((u) => (
          <option key={u.code} value={u.code}>
            {u.label}
          </option>
        ))}
      </datalist>
      <datalist id={`${formId}-r22-units`}>
        {R22_RETAIL_UNIT_PRESETS.map((u) => (
          <option key={u.code} value={u.code}>
            {u.label}
          </option>
        ))}
      </datalist>

      {material && (
        <div className="r22-master-shortcut">
          <div>
            <span className={`badge ${material.inStock ? 'success' : 'neutral'}`}>
              {material.inStock ? 'Terdaftar di stok R22' : 'Belum di stok R22'}
            </span>
          </div>
          {material.inStock ? (
            <Button type="button" className="secondary small" onClick={() => onOpenStock(material.id)}>
              Kelola stok
            </Button>
          ) : (
            <Button type="button" className="secondary small" onClick={() => onStartEnroll(material)}>
              Daftarkan ke stok R22
            </Button>
          )}
        </div>
      )}

      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}

      <div className="form-grid">
        <div className="r22-field r22-span-all">
          <label htmlFor={`${formId}-mmid`}>MMID</label>
          {material || createdId ? (
            <Input
              id={`${formId}-mmid`}
              name="mmid"
              required
              maxLength={80}
              className="code-text"
              value={mmid}
              disabled={!yoloUnlock}
              aria-invalid={submitted && !mmid.trim() ? 'true' : 'false'}
              onChange={(e) => setMmid(e.target.value)}
            />
          ) : (
            <div className="r22-mmid-field">
              <Input
                id={`${formId}-mmid`}
                name="mmid"
                required
                maxLength={80}
                className="code-text"
                value={mmid}
                disabled={busy}
                aria-invalid={submitted && !mmid.trim() ? 'true' : 'false'}
                onChange={(e) => setMmid(e.target.value)}
                placeholder="MMID SAP 12 digit atau klik Buat kode lokal"
              />
              <Button
                type="button"
                className="secondary small"
                busy={generatingMmid}
                disabled={busy || generatingMmid}
                onClick={async () => {
                  setGeneratingMmid(true);
                  setError('');
                  try {
                    const next = await get<{ mmid: string }>('/next-local-mmid');
                    setMmid(next.mmid);
                  } catch (err) {
                    setError((err as Error).message);
                  } finally {
                    setGeneratingMmid(false);
                  }
                }}
              >
                Buat kode lokal
              </Button>
            </div>
          )}
          <small>
            {material
              ? yoloUnlock
                ? 'YOLO-MODE aktif: MMID dapat diubah lewat Simpan paksa (YOLO).'
                : 'MMID tidak dapat diubah.'
              : 'Isi MMID SAP 12 digit, atau klik "Buat kode lokal" untuk barang non-SAP (format R22-LOC-0001).'}
          </small>
        </div>

        <label className="r22-span-all">
          <span>Nama / deskripsi material</span>
          <Input
            name="description"
            required
            maxLength={160}
            disabled={!!createdId}
            value={description}
            aria-invalid={submitted && !description.trim() ? 'true' : 'false'}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Nama resmi sesuai katalog SAP"
          />
        </label>

        <label className="r22-span-all">
          <span>Nama umum (opsional)</span>
          <Input
            name="commonName"
            maxLength={160}
            disabled={!!createdId}
            defaultValue={material?.commonName || ''}
            placeholder="Nama yang dikenal di lapangan, mis. Baut M16"
          />
          <small>Ditampilkan sebagai judul di Cari material. Kosongkan untuk memakai nama SAP.</small>
        </label>

        <div className="r22-field">
          <label htmlFor={`${formId}-sap-unit`}>Satuan SAP (kemasan datang)</label>
          <Input
            id={`${formId}-sap-unit`}
            name="sapUnit"
            list={`${formId}-sap-units`}
            required
            maxLength={30}
            disabled={!!createdId}
            value={sapUnit}
            aria-invalid={submitted && !sapTrimmed ? 'true' : 'false'}
            onChange={(e) => applyUnits(e.target.value, unit)}
            placeholder="BOX, DUS, LUSIN, PCS…"
          />
          <div className="r22-unit-presets" role="group" aria-label="Preset satuan SAP">
            {R22_SAP_UNIT_CHIPS.map((code) => (
              <button
                key={code}
                type="button"
                className="r22-unit-chip"
                disabled={!!createdId}
                aria-pressed={sapTrimmed.toUpperCase() === code}
                onClick={() => applyUnits(code, unit)}
              >
                {code}
              </button>
            ))}
          </div>
          <small>Satuan kemasan dari warehouse / SAP.</small>
        </div>

        <div className="r22-field">
          <label htmlFor={`${formId}-r22-unit`}>Satuan R22 (satuan ecer)</label>
          <Input
            id={`${formId}-r22-unit`}
            name="unit"
            list={`${formId}-r22-units`}
            required
            maxLength={30}
            value={unit}
            disabled={(!!material?.unitLocked && !yoloUnlock) || !!createdId}
            aria-invalid={submitted && !unitTrimmed ? 'true' : 'false'}
            onChange={(e) => applyUnits(sapUnit, e.target.value)}
            placeholder="EA, PCS, KALENG, KG…"
          />
          <div className="r22-unit-presets" role="group" aria-label="Preset satuan R22">
            {R22_RETAIL_UNIT_CHIPS.map((code) => (
              <button
                key={code}
                type="button"
                className="r22-unit-chip"
                disabled={(!!material?.unitLocked && !yoloUnlock) || !!createdId}
                aria-pressed={unitTrimmed.toUpperCase() === code}
                onClick={() => applyUnits(sapUnit, code)}
              >
                {code}
              </button>
            ))}
          </div>
          <small>
            {material?.unitLocked
              ? yoloUnlock
                ? 'Gunakan Simpan paksa untuk mengubah satuan R22 saat YOLO-MODE aktif.'
                : 'Terkunci setelah transaksi pertama.'
              : 'Satuan ecer saat dipakai di Consume / Return Order.'}
          </small>
        </div>

        <div className={`r22-conversion-card r22-span-all${showPackError ? ' has-error' : ''}`}>
          <div className="r22-conversion-card-head">
            <label htmlFor={`${formId}-pack-size`}>Konversi satuan SAP → R22</label>
            <span className={`badge ${requiresPackSize ? (packError ? 'orange' : 'success') : 'neutral'}`}>
              {requiresPackSize ? (packError ? 'Wajib diisi' : 'Aktif') : '1:1 (opsional)'}
            </span>
          </div>
          <div className="r22-conversion-equation">
            <span className="r22-conversion-token">1 {sapTrimmed || 'SAP'}</span>
            <span className="r22-conversion-eq" aria-hidden="true">
              =
            </span>
            <Input
              id={`${formId}-pack-size`}
              name="packSize"
              required={requiresPackSize}
              inputMode="decimal"
              disabled={!!createdId}
              value={packSize}
              aria-invalid={showPackError ? 'true' : 'false'}
              aria-describedby={showPackError ? `${formId}-pack-err` : `${formId}-pack-hint`}
              onBlur={() => setPackTouched(true)}
              onChange={(e) => {
                autoFilledRef.current = null;
                setPackSize(e.target.value);
              }}
              placeholder={requiresPackSize ? 'Isi jumlah per kemasan' : '1 (opsional)'}
            />
            <span className="r22-conversion-token">{unitTrimmed || 'R22'}</span>
          </div>
          {showPackError ? (
            <p id={`${formId}-pack-err`} className="r22-field-error">
              {packError}
            </p>
          ) : (
            <p id={`${formId}-pack-hint`} className="r22-conversion-preview">
              {conversionPreview}
            </p>
          )}
        </div>
      </div>

      <div className="r22-checkbox-group">
        <label className="r22-checkbox-row">
          <input
            type="checkbox"
            name="decimalAllowed"
            disabled={!!createdId}
            checked={decimalAllowed}
            onChange={(e) => setDecimalAllowed(e.target.checked)}
          />
          Izinkan desimal
        </label>
        <label className="r22-checkbox-row">
          <input
            type="checkbox"
            name="critical"
            disabled={!!createdId}
            checked={critical}
            onChange={(e) => setCritical(e.target.checked)}
          />
          Material kritis
        </label>
        {material && (
          <label className="r22-checkbox-row">
            <input
              type="checkbox"
              name="active"
              checked={active}
              onChange={(e) => setActive(e.target.checked)}
            />
            Aktif
          </label>
        )}
      </div>

      {material && !material.conversionReviewed && (
        <label className="r22-checkbox-row r22-review-confirm">
          <input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} />
          Saya telah memeriksa satuan SAP dan faktor konversi lama.
        </label>
      )}

      {!material && (
        <div className="r22-chained-box">
          <label className="r22-checkbox-row">
            <input
              type="checkbox"
              checked={alsoEnroll}
              disabled={!!createdId && alsoEnroll}
              onChange={(e) => setAlsoEnroll(e.target.checked)}
            />
            Sekalian daftarkan ke stok R22
          </label>
        </div>
      )}

      <div className="form-actions">
        <Button type="button" className="secondary" onClick={onClose}>
          Batal
        </Button>
        <Button className="primary" busy={busy} disabled={!reviewed}>
          {createdId
            ? 'Ulangi daftarkan ke R22'
            : !material && alsoEnroll
              ? 'Simpan & daftarkan ke R22'
              : 'Simpan master material'}
        </Button>
      </div>
      {yoloUnlock && material && (
        <div className="yolo-danger-zone">
          <div className="yolo-danger-zone-head">
            <strong>YOLO-MODE Master Material</strong>
            <span className="yolo-badge-pill">YOLO</span>
          </div>
          <div className="yolo-danger-actions">
            <Button
              type="button"
              className="secondary small"
              busy={busy}
              onClick={async (e) => {
                const form = e.currentTarget.closest('form');
                const commonNameValue = form
                  ? String(new FormData(form).get('commonName') ?? '').trim()
                  : material.commonName;
                setError('');
                let normalizedPack: string | null = null;
                if (packSize.trim()) {
                  try {
                    const p = decimalUnits(localDecimal(packSize));
                    if (p <= 0n) throw Error();
                    normalizedPack = localDecimal(packSize);
                  } catch {
                    setError('Konversi SAP harus berupa angka lebih besar dari nol.');
                    return;
                  }
                }
                setBusy(true);
                try {
                  await yoloFetch(`/consumables/api/yolo/materials/${material.id}`, {
                    method: 'PATCH',
                    body: JSON.stringify({
                      mmid: mmid.trim(),
                      description: description.trim(),
                      commonName: commonNameValue,
                      unit: unitTrimmed,
                      sapUnit: sapTrimmed || unitTrimmed,
                      packSize: normalizedPack,
                      decimalAllowed,
                      critical,
                      active,
                      conversionReviewed: true,
                    }),
                  });
                  onSaved(`Master ${mmid.trim()} disimpan paksa (YOLO).`);
                } catch (err) {
                  setError((err as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              Simpan paksa (YOLO)
            </Button>
            <Button
              type="button"
              className="danger small"
              disabled={busy}
              onClick={() => onYoloDelete(material.id)}
            >
              Hapus permanen
            </Button>
          </div>
        </div>
      )}
    </form>
  );
}
