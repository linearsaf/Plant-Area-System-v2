'use client';
import { useState, useEffect, useCallback, useRef } from 'react';
import {
  Button,
  FilterChipRow,
  Icon,
  Overlay,
  Select,
  Toast,
  TableSkeleton,
  EmptyState,
  cartKey,
  cartLineKey,
  readCart,
  useDebouncedValue,
  type FilterChipOption,
} from '@plant/ui';
import { AddToOrder } from './add-to-order';
import {
  canConsume,
  decimalUnits,
  formatDate,
  formatMaterialDisplay,
  formatQuantity,
  formatRelativeWib,
  inventorySorts,
  resolveStockStatus,
  type Identity,
  type Material,
  type InventoryCounts,
  type InventoryItem,
  type InventorySort,
  type Movement,
} from '@plant/contracts';

type ListPage = {
  items: InventoryItem[];
  nextCursor: string | null;
  counts: InventoryCounts | null;
  checked: string;
};
type Pagination = { filter: string; cursor: string | null; back: (string | null)[] };
type ToastState = { message: string; action?: { label: string; onClick: () => void } } | null;
type SortChoice = '' | InventorySort;
type RecentMovesState = {
  materialId: string;
  items: Movement[];
  loading: boolean;
  error: boolean;
};

const api = '/consumables/api';
const PAGE_SIZE = 50;
const COUNT_REUSE_MS = 60_000;
const ALL_AVAILABILITY_CHIPS = [
  ['', 'Semua'],
  ['available', 'Tersedia'],
  ['empty', 'Stok nol'],
  ['uncounted', 'Belum dihitung'],
  ['critical', 'Kritis stok nol'],
] as const;
const CORE_AVAILABILITY_VALUES = new Set(['', 'available', 'empty']);
const MOVEMENT_TYPE_LABELS: Record<Movement['type'], string> = {
  opening: 'Saldo awal',
  receipt: 'Penerimaan',
  issue: 'Pemakaian',
  return: 'Return Order',
  adjustment: 'Koreksi',
};

async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const r = await fetch(api + path, { cache: 'no-store', signal }),
    d = await r.json();
  if (!r.ok) throw Error(d.error || 'Gagal memuat data.');
  return d as T;
}

function readCartSummary(userId: string, lineKey: string) {
  if (typeof window === 'undefined' || !userId) return { consume: '', returnQty: '' };
  const consume =
    readCart(cartKey(userId, 'consume')).lines.find((l) => cartLineKey(l) === lineKey)?.quantity || '';
  const returnQty =
    readCart(cartKey(userId, 'return')).lines.find((l) => cartLineKey(l) === lineKey)?.quantity || '';
  return { consume, returnQty };
}

function formatSignedDelta(value: string): { text: string; tone: 'positive' | 'negative' | 'neutral' } {
  try {
    const units = decimalUnits(value, true);
    if (units > 0n) return { text: `+${formatQuantity(value)}`, tone: 'positive' };
    if (units < 0n) return { text: `−${formatQuantity(value.replace(/^-/, ''))}`, tone: 'negative' };
    return { text: formatQuantity(value), tone: 'neutral' };
  } catch {
    return { text: value, tone: 'neutral' };
  }
}

export function StockWorkspace({ identity }: { identity: Identity }) {
  const [query, setQuery] = useState(''),
    [availability, setAvailability] = useState(''),
    [sort, setSort] = useState<SortChoice>(''),
    [showInactive, setShowInactive] = useState(false),
    [urlReady, setUrlReady] = useState(false);
  const [result, setResult] = useState<ListPage | null>(null),
    [pagination, setPagination] = useState<Pagination | null>(null),
    [loading, setBusy] = useState(false),
    [error, setError] = useState(''),
    [toast, setToast] = useState<ToastState>(null),
    [refresh, setRefresh] = useState(0);
  const [detail, setDetail] = useState<{
      material: Material;
      stock: InventoryItem | null;
    } | null>(null),
    [detailLoading, setDetailLoading] = useState(false),
    [recentMoves, setRecentMoves] = useState<RecentMovesState>({
      materialId: '',
      items: [],
      loading: false,
      error: false,
    }),
    [copiedMmid, setCopiedMmid] = useState(''),
    [cartVersion, setCartVersion] = useState(0);

  const admin = canConsume(identity, 'manage');
  const canSeeInactive = admin || canConsume(identity, 'receive');
  const items = result?.items ?? [];
  const next = result?.nextCursor ?? null;
  const counts = result?.counts ?? null;
  const checked = result?.checked ?? '';
  const ready = !!result;
  const busy = loading || !result;

  const debouncedQuery = useDebouncedValue(query);
  const includeInactive = canSeeInactive && showInactive;
  const filterKey = JSON.stringify([identity.id, debouncedQuery, availability, sort, includeInactive]);
  const currentPage = pagination?.filter === filterKey ? pagination : null;
  const cursor = currentPage?.cursor ?? null;
  const back = currentPage?.back ?? [];
  const cachedCounts = useRef<{
    filter: string;
    refresh: number;
    counts: InventoryCounts;
    fetchedAt: number;
  } | null>(null);
  const detailRequest = useRef<AbortController | null>(null);
  const movesRequest = useRef<AbortController | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(
    () => () => {
      detailRequest.current?.abort();
      movesRequest.current?.abort();
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );

  const loadRecentMovements = useCallback((materialId: string) => {
    movesRequest.current?.abort();
    const c = new AbortController();
    movesRequest.current = c;
    setRecentMoves({ materialId, items: [], loading: true, error: false });
    get<{ items: Movement[] }>('/movements?' + new URLSearchParams({ materialId, limit: '5' }), c.signal)
      .then((d) => {
        if (!c.signal.aborted) {
          setRecentMoves({ materialId, items: d.items.slice(0, 5), loading: false, error: false });
        }
      })
      .catch((e) => {
        if (!c.signal.aborted && (e as Error).name !== 'AbortError') {
          setRecentMoves({ materialId, items: [], loading: false, error: true });
        }
      });
  }, []);

  const openMaterial = useCallback(
    async (id: string) => {
      detailRequest.current?.abort();
      const c = new AbortController();
      detailRequest.current = c;
      setDetailLoading(true);
      setCopiedMmid('');
      loadRecentMovements(id);
      try {
        const value = await get<{
          material: Material;
          stock: InventoryItem | null;
        }>('/materials/' + encodeURIComponent(id), c.signal);
        if (!c.signal.aborted) {
          setDetail({
            material: value.material,
            stock: value.stock || null,
          });
        }
      } catch (e) {
        if ((e as Error).name !== 'AbortError') setError((e as Error).message);
      } finally {
        if (!c.signal.aborted) setDetailLoading(false);
      }
    },
    [loadRecentMovements],
  );

  const copyMmid = useCallback(async (mmid: string) => {
    try {
      await navigator.clipboard.writeText(mmid);
      setCopiedMmid(mmid);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopiedMmid(''), 1800);
    } catch {
      setToast({ message: `MMID: ${mmid}` });
    }
  }, []);

  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    if (['available', 'empty', 'uncounted', 'critical'].includes(p.get('availability') || ''))
      setAvailability(p.get('availability')!);
    const rawSort = p.get('sort') || '';
    if ((inventorySorts as readonly string[]).includes(rawSort)) setSort(rawSort as InventorySort);
    if (p.get('q')) setQuery(p.get('q')!.slice(0, 200));
    if (p.get('material')) void openMaterial(p.get('material')!);
    setUrlReady(true);
  }, [openMaterial]);

  useEffect(() => {
    if (!urlReady) return;
    const p = new URLSearchParams();
    if (availability) p.set('availability', availability);
    if (sort && (sort !== 'mmid_asc' || debouncedQuery.trim())) p.set('sort', sort);
    if (debouncedQuery.trim()) p.set('q', debouncedQuery.trim());
    const nextSearch = p.toString();
    const target = window.location.pathname + (nextSearch ? '?' + nextSearch : '');
    if (window.location.pathname + window.location.search !== target) {
      window.history.replaceState(null, '', target);
    }
  }, [urlReady, availability, sort, debouncedQuery]);

  const load = useCallback(
    async (signal: AbortSignal, includeCounts: boolean) => {
      const p = new URLSearchParams({ q: debouncedQuery });
      if (cursor) p.set('cursor', cursor);
      if (availability) p.set('availability', availability);
      if (sort) p.set('sort', sort);
      if (includeInactive) p.set('active', 'all');
      if (!includeCounts) p.set('includeCounts', 'false');
      return get<{ items: InventoryItem[]; nextCursor: string | null; counts?: InventoryCounts }>(
        '/inventory?' + p,
        signal,
      );
    },
    [debouncedQuery, cursor, availability, sort, includeInactive],
  );

  useEffect(() => {
    if (!urlReady) return;
    const controller = new AbortController();
    const snapshot = cachedCounts.current;
    const reusableCounts =
      snapshot?.filter === filterKey &&
      snapshot.refresh === refresh &&
      Date.now() - snapshot.fetchedAt < COUNT_REUSE_MS
        ? snapshot.counts
        : null;
    setBusy(true);
    setError('');
    load(controller.signal, reusableCounts === null)
      .then((d) => {
        if (controller.signal.aborted) return;
        const counts = d.counts ?? reusableCounts;
        if (d.counts) {
          cachedCounts.current = { filter: filterKey, refresh, counts: d.counts, fetchedAt: Date.now() };
        }
        setResult({
          items: d.items,
          nextCursor: d.nextCursor,
          counts,
          checked: new Date().toISOString(),
        });
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setError((e as Error).message);
          setResult((old) => old ?? { items: [], nextCursor: null, counts: null, checked: '' });
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [load, filterKey, refresh, urlReady]);

  useEffect(() => {
    setPagination(null);
  }, [filterKey]);

  const hasSearch = debouncedQuery.trim().length > 0;
  const countForChip = (value: string): number | undefined => {
    if (!counts) return undefined;
    if (value === '') return counts.all;
    if (value === 'available') return counts.available;
    if (value === 'empty') return counts.empty;
    if (value === 'uncounted') return counts.uncounted;
    if (value === 'critical') return counts.critical;
    return undefined;
  };

  const visibleChips: FilterChipOption<string>[] = (
    admin
      ? ALL_AVAILABILITY_CHIPS
      : ALL_AVAILABILITY_CHIPS.filter(
          ([value]) => CORE_AVAILABILITY_VALUES.has(value) || value === availability,
        )
  ).map(([value, label]) => ({
    value,
    label,
    count: countForChip(value),
    indicatorTone: counts
      ? value === 'empty' && counts.empty > 0
        ? 'warning'
        : value === 'critical' && counts.critical > 0
          ? 'danger'
          : undefined
      : undefined,
  }));

  const categoryTotal = countForChip(availability);
  const pageStart = back.length * PAGE_SIZE + 1;
  const pageEnd = back.length * PAGE_SIZE + items.length;
  const hasActiveFilter = Boolean(availability || query.trim() || showInactive || sort);
  const effectiveSortSelect: SortChoice = hasSearch ? sort : sort || 'mmid_asc';

  let statusText = '';
  if (!ready) {
    statusText = 'Memuat daftar material…';
  } else if (items.length === 0) {
    statusText = '0 material cocok';
  } else if (typeof categoryTotal === 'number') {
    statusText =
      back.length === 0 && !next
        ? `${items.length.toLocaleString('id-ID')} material`
        : `Menampilkan ${pageStart.toLocaleString('id-ID')}–${pageEnd.toLocaleString('id-ID')} dari ${categoryTotal.toLocaleString('id-ID')} material`;
  } else {
    statusText =
      back.length === 0 && !next
        ? `${items.length.toLocaleString('id-ID')} material cocok`
        : `Menampilkan ${pageStart.toLocaleString('id-ID')}–${pageEnd.toLocaleString('id-ID')} material cocok${next ? '' : ' · halaman terakhir'}`;
  }

  const activeStock = detail?.stock || null;
  const detailDisplay = detail ? formatMaterialDisplay(detail.material) : null;
  const detailStatus = activeStock ? resolveStockStatus(activeStock) : null;
  const detailZero = Boolean(activeStock?.initialized && decimalUnits(activeStock.quantity) === 0n);
  const cartSummary = activeStock
    ? readCartSummary(identity.id, activeStock.id)
    : { consume: '', returnQty: '' };
  void cartVersion;

  const hasRelatedLinks = Boolean(
    (detail?.stock && canConsume(identity, 'receive') && detail.stock.initialized) || detail?.stock || admin,
  );
  const visibleMoves = detail && recentMoves.materialId === detail.material.id ? recentMoves : null;

  const paging = (
    <div className="stock-pagination">
      <Button
        type="button"
        className="secondary small"
        disabled={!back.length || busy}
        onClick={() => {
          const p = [...back];
          const previous = p.pop() ?? null;
          setPagination({ filter: filterKey, cursor: previous, back: p });
        }}
      >
        Sebelumnya
      </Button>
      <span className="r22-pagination-meta">
        {items.length} hasil · halaman {back.length + 1}
      </span>
      <Button
        type="button"
        className="secondary small"
        disabled={!next || busy}
        onClick={() => {
          setPagination({ filter: filterKey, cursor: next, back: [...back, cursor] });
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

      <section className="panel">
        <div className="section-title r22-manage-toolbar">
          <div>
            <h2>Ketersediaan stok R22</h2>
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

        <FilterChipRow
          label="Filter kondisi stok"
          className="r22-manage-chips"
          chipClassName="r22-filter-chip"
          options={visibleChips}
          value={availability}
          onChange={setAvailability}
        />

        <div className="r22-stock-search-bar">
          <div className="r22-stock-search-field">
            <Icon name="search" className="r22-stock-search-icon" />
            <input
              ref={searchInputRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Cari stok R22"
              placeholder="Cari stok R22 berdasarkan MMID, nama, spesifikasi, atau alias…"
              autoComplete="off"
              spellCheck={false}
            />
            {query && (
              <button
                type="button"
                className="r22-search-clear"
                aria-label="Hapus pencarian"
                title="Hapus pencarian"
                onClick={() => {
                  setQuery('');
                  searchInputRef.current?.focus();
                }}
              >
                <Icon name="x" />
              </button>
            )}
          </div>
          {canSeeInactive && (
            <label className="r22-checkbox-row r22-stock-inactive-toggle">
              <input
                type="checkbox"
                checked={showInactive}
                onChange={(e) => setShowInactive(e.target.checked)}
              />
              Sertakan nonaktif
            </label>
          )}
        </div>

        <div className="r22-list-status">
          <span role="status" aria-live="polite">
            {statusText}
          </span>
          <div className="r22-list-status-meta">
            {hasActiveFilter && (
              <button
                type="button"
                className="r22-reset-filter-btn"
                onClick={() => {
                  setQuery('');
                  setAvailability('');
                  setSort('');
                  setShowInactive(false);
                }}
              >
                Reset filter
              </button>
            )}
            <div className="r22-sort-control">
              <span className="r22-sort-label">Urutkan</span>
              <Select
                searchable={false}
                aria-label="Urutkan daftar material"
                value={effectiveSortSelect}
                onChange={(e) => {
                  const nextSort = e.target.value as SortChoice;
                  if (!hasSearch && nextSort === 'mmid_asc') setSort('');
                  else setSort(nextSort);
                }}
              >
                {hasSearch && <option value="">Relevansi</option>}
                <option value="mmid_asc">MMID (0–9)</option>
                <option value="name_asc">Nama material (A–Z)</option>
                <option value="qty_asc">Saldo terendah</option>
                <option value="qty_desc">Saldo tertinggi</option>
              </Select>
            </div>
          </div>
        </div>

        <div className="stock-table stock-table-browse" aria-busy={busy}>
          <div className="stock-table-head">
            <span>MMID</span>
            <span>Material &amp; spesifikasi</span>
            <span>Status</span>
            <span>Saldo</span>
            <span aria-hidden="true" />
          </div>
          {items.map((m) => {
            const display = formatMaterialDisplay(m);
            const status = resolveStockStatus(m);
            const isZero = m.initialized && decimalUnits(m.quantity) === 0n;
            const selected = activeStock?.inventoryId === m.inventoryId;
            return (
              <button
                type="button"
                className={`stock-table-row${selected ? ' selected' : ''}`}
                key={m.inventoryId}
                aria-current={selected ? 'true' : undefined}
                onClick={() => void openMaterial(m.id)}
              >
                <span className="r22-col-mmid">
                  <span className="code-text r22-mmid-code">{m.mmid}</span>
                </span>
                <span className="r22-col-material">
                  <span className="r22-material-title-row">
                    <strong className="r22-material-title">{display.title}</strong>
                    {m.critical && status.code !== 'critical' && <span className="badge orange">Kritis</span>}
                  </span>
                  {display.spec && <span className="r22-material-spec">{display.spec}</span>}
                </span>
                <span className="r22-col-status">
                  <span className={`badge ${status.tone}`}>{status.label}</span>
                </span>
                <span className="r22-col-qty">
                  {m.initialized ? (
                    <span className={`r22-qty-value${isZero ? ' r22-qty-zero' : ''}`}>
                      <strong>{formatQuantity(m.quantity)}</strong>
                      <span className="r22-qty-unit">{m.unit}</span>
                    </span>
                  ) : (
                    <span className="r22-qty-uncounted" aria-label="Belum dihitung">
                      —
                    </span>
                  )}
                </span>
                <span className="r22-col-chevron" aria-hidden="true">
                  <Icon name="chevron" />
                </span>
              </button>
            );
          })}
          {!items.length &&
            (!ready ? (
              <TableSkeleton rows={5} />
            ) : (
              <EmptyState
                title="Tidak ada material sesuai filter"
                description="Ubah kata kunci pencarian atau pilih kategori kondisi stok lainnya."
              />
            ))}
        </div>

        {paging}
      </section>

      <Overlay
        open={!!detail}
        onClose={() => {
          detailRequest.current?.abort();
          movesRequest.current?.abort();
          setDetail(null);
          setDetailLoading(false);
          setCopiedMmid('');
        }}
        title="Detail material"
        kind="sheet"
        className="r22-manage-sheet r22-stock-detail-sheet"
        onNavigate={(direction) => {
          const i = items.findIndex((m) => m.id === detail?.material.id);
          const nextItem = items[i + direction];
          if (i >= 0 && nextItem) void openMaterial(nextItem.id);
        }}
      >
        {detail && detailDisplay && (
          <div className="r22-sheet-body" aria-busy={detailLoading}>
            <div className="r22-sheet-summary r22-detail-hero">
              <div className="r22-detail-id-row">
                <div className="r22-detail-id-group">
                  <span className="code-text r22-mmid-pill">{detail.material.mmid}</span>
                  <button
                    type="button"
                    className="r22-copy-btn"
                    aria-label={copiedMmid === detail.material.mmid ? 'MMID disalin' : 'Salin MMID'}
                    title={copiedMmid === detail.material.mmid ? 'MMID disalin' : 'Salin MMID'}
                    onClick={() => void copyMmid(detail.material.mmid)}
                  >
                    <Icon name={copiedMmid === detail.material.mmid ? 'check' : 'copy'} />
                    <span>{copiedMmid === detail.material.mmid ? 'Disalin' : 'Salin'}</span>
                  </button>
                  {detail.material.critical && detailStatus?.code !== 'critical' && (
                    <span className="badge orange">Kritis</span>
                  )}
                </div>
                {detailLoading && <small className="muted">Memuat…</small>}
              </div>

              <div className="r22-detail-heading">
                <h3 className="r22-detail-title">{detailDisplay.title}</h3>
                {detailDisplay.spec && <p className="r22-detail-spec">{detailDisplay.spec}</p>}
              </div>

              {activeStock && detailStatus ? (
                <>
                  <div className="r22-detail-balance">
                    <div className="r22-detail-balance-main">
                      <small>Saldo saat ini</small>
                      {activeStock.initialized ? (
                        <div className={`r22-detail-qty${detailZero ? ' r22-qty-zero' : ''}`}>
                          <strong>{formatQuantity(activeStock.quantity)}</strong>
                          <span>{activeStock.unit}</span>
                        </div>
                      ) : (
                        <div className="r22-detail-qty r22-qty-uncounted">
                          <strong>—</strong>
                          <span>Perlu saldo awal</span>
                        </div>
                      )}
                    </div>
                    <div className="r22-detail-balance-status">
                      <small>Status stok</small>
                      <span className={`badge ${detailStatus.tone}`}>{detailStatus.label}</span>
                    </div>
                  </div>

                  {(cartSummary.consume || cartSummary.returnQty) && (
                    <div className="r22-cart-badges">
                      {cartSummary.consume && (
                        <a className="badge success" href="/consumables/consume">
                          Consume Order: {formatQuantity(cartSummary.consume)} {activeStock.unit} di keranjang
                        </a>
                      )}
                      {cartSummary.returnQty && (
                        <a className="badge neutral" href="/consumables/return">
                          Return Order: {formatQuantity(cartSummary.returnQty)} {activeStock.unit} di
                          keranjang
                        </a>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <p className="muted">Belum terdaftar di stok R22.</p>
              )}
            </div>

            {activeStock && (
              <AddToOrder
                key={activeStock.inventoryId}
                identity={identity}
                item={activeStock}
                onCartChanged={() => setCartVersion((v) => v + 1)}
                onAdded={(message, href) =>
                  setToast({
                    message,
                    action: {
                      label: 'Buka keranjang',
                      onClick: () => window.location.assign(href),
                    },
                  })
                }
              />
            )}

            <dl className="stock-detail-grid r22-stock-meta">
              {[
                ['Satuan R22', detail.material.unit],
                ['Material kritis', detail.material.critical ? 'Ya' : 'Tidak'],
                ['Status master', detail.material.active ? 'Aktif' : 'Nonaktif'],
                ...(detail.material.category ? [['Kategori', detail.material.category]] : []),
                ...(detail.material.aliases ? [['Alias', detail.material.aliases]] : []),
              ].map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>

            {hasRelatedLinks && (
              <section className="r22-drawer-section" aria-label="Tautan terkait">
                <h4 className="r22-drawer-section-label">Tautan terkait</h4>
                <div className="r22-related-list">
                  {detail.stock && canConsume(identity, 'receive') && detail.stock.initialized && (
                    <a
                      className="r22-related-link"
                      href={`/consumables/picklist?material=${encodeURIComponent(detail.stock.id)}`}
                    >
                      <span>Penerimaan Picklist</span>
                      <Icon name="arrow" />
                    </a>
                  )}
                  {detail.stock && (
                    <a
                      className="r22-related-link"
                      href={`/consumables/history?material=${encodeURIComponent(detail.stock.id)}`}
                    >
                      <span>Riwayat</span>
                      <Icon name="arrow" />
                    </a>
                  )}
                  {admin && (
                    <a
                      className="r22-related-link"
                      href={
                        detail.stock
                          ? `/consumables/manage?tab=inventory&material=${encodeURIComponent(detail.material.id)}`
                          : `/consumables/manage?tab=materials&material=${encodeURIComponent(detail.material.id)}`
                      }
                    >
                      <span>{detail.stock ? 'Kelola stok' : 'Kelola / daftarkan ke R22'}</span>
                      <Icon name="arrow" />
                    </a>
                  )}
                </div>
              </section>
            )}

            {detail.stock && (
              <section className="r22-drawer-section" aria-label="Aktivitas terakhir">
                <div className="r22-drawer-section-head">
                  <h4 className="r22-drawer-section-label">Aktivitas terakhir</h4>
                  <a
                    className="r22-drawer-more-link"
                    href={`/consumables/history?material=${encodeURIComponent(detail.stock.id)}`}
                  >
                    Lihat semua riwayat
                    <Icon name="arrow" />
                  </a>
                </div>
                {!visibleMoves || visibleMoves.loading ? (
                  <div className="r22-move-skeleton" aria-hidden="true">
                    <span className="skeleton" />
                    <span className="skeleton" />
                    <span className="skeleton" />
                  </div>
                ) : visibleMoves.error ? (
                  <p className="fine">Riwayat terbaru belum dapat dimuat.</p>
                ) : !visibleMoves.items.length ? (
                  <p className="fine">Belum ada transaksi tercatat untuk material ini.</p>
                ) : (
                  <div className="r22-move-list">
                    {visibleMoves.items.map((mv) => {
                      const delta = formatSignedDelta(mv.quantity);
                      const trimmedWo = mv.wo.trim();
                      const formattedWo = trimmedWo
                        ? /^wo[\s\-:#]/i.test(trimmedWo)
                          ? trimmedWo
                          : `WO ${trimmedWo}`
                        : '';
                      const contextParts = [mv.reference, formattedWo, mv.actorName].filter(Boolean);
                      const href = mv.documentId
                        ? `/consumables/history?document=${encodeURIComponent(mv.documentId)}`
                        : `/consumables/history?movement=${encodeURIComponent(mv.id)}`;
                      return (
                        <a key={mv.id} className="r22-move-row" href={href}>
                          <span className="r22-move-main">
                            <span className="r22-move-top">
                              <strong>{MOVEMENT_TYPE_LABELS[mv.type]}</strong>
                              <small title={formatDate(mv.createdAt)}>
                                {formatRelativeWib(mv.createdAt) || formatDate(mv.createdAt)}
                              </small>
                            </span>
                            {contextParts.length > 0 && (
                              <small className="r22-move-meta">{contextParts.join(' · ')}</small>
                            )}
                          </span>
                          <span className="r22-move-qty">
                            <strong className={`r22-move-delta is-${delta.tone}`}>
                              {delta.text} {mv.unit}
                            </strong>
                            <small>
                              Saldo {formatQuantity(mv.balanceAfter)} {mv.unit}
                            </small>
                          </span>
                        </a>
                      );
                    })}
                  </div>
                )}
              </section>
            )}
          </div>
        )}
      </Overlay>

      <Toast message={toast?.message || ''} action={toast?.action} onDismiss={() => setToast(null)} />
    </>
  );
}
