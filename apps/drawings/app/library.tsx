'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Button,
  EmptyState,
  Icon,
  Input,
  Overlay,
  Select,
  TableSkeleton,
  Toast,
  YoloBulkBar,
  YoloConfirmDialog,
  useDebouncedValue,
  useYoloMode,
  yoloFetch,
} from '@plant/ui';
import {
  requiresTypedYoloConfirmation,
  revisionStatusLabels,
  revisionStatuses,
  type DrawingListItem,
  type DrawingPage,
  type DrawingsMasters,
  type LibraryTab,
  type YoloImpactPreview,
} from '@plant/contracts';
import { formatWib, getJson } from './client-api';
import { PdfViewer } from './pdf-viewer';
import { DrawingStatusBadge, LegacyBadge } from './status-badge';

type Filters = {
  q: string;
  status: string;
  disciplineId: string;
  drawnBy: string;
  from: string;
  to: string;
};
const empty: Filters = { q: '', status: '', disciplineId: '', drawnBy: '', from: '', to: '' };
const filterKeys = Object.keys(empty) as (keyof Filters)[];
/** Kembali dari detail drawing memulihkan posisi baca dan jumlah halaman yang sudah dimuat. */
const RETURN_KEY = 'drawings-library-return';
type ReturnPoint = { search: string; y: number; count: number };

export type LibraryParams = Partial<Record<keyof Filters | 'tab', string | string[]>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';

export function Library({
  masters,
  canSeeWip,
  isAdmin,
  initial = {},
}: {
  masters: DrawingsMasters;
  canSeeWip: boolean;
  isAdmin: boolean;
  initial?: LibraryParams;
}) {
  const tabs: { id: LibraryTab; label: string }[] = [
    { id: 'released', label: 'Final' },
    ...(canSeeWip ? [{ id: 'wip' as const, label: 'Proses' }] : []),
    ...(isAdmin ? [{ id: 'void' as const, label: 'Batal' }] : []),
  ];
  const initialTab = tabs.find((t) => t.id === first(initial.tab))?.id ?? 'released';
  const [tab, setTab] = useState<LibraryTab>(initialTab),
    [filters, setFilters] = useState<Filters>(() => {
      const f = { ...empty };
      for (const k of filterKeys) f[k] = first(initial[k]).slice(0, 100);
      if (initialTab === 'released') f.status = '';
      return f;
    }),
    [items, setItems] = useState<DrawingListItem[]>([]),
    [cursor, setCursor] = useState<string | null>(null),
    [loading, setLoading] = useState(true),
    [more, setMore] = useState(false),
    [error, setError] = useState(''),
    [view, setView] = useState<'list' | 'cards'>('list'),
    [mobileView, setMobileView] = useState<'list' | 'cards'>('list'),
    [isMobileView, setIsMobileView] = useState(false),
    [stuck, setStuck] = useState(false),
    [counts, setCounts] = useState<DrawingPage['counts']>(),
    [owners, setOwners] = useState<string[]>([]),
    [filtersOpen, setFiltersOpen] = useState(() =>
      filterKeys.some((k) => k !== 'q' && k !== 'status' && !!first(initial[k])),
    );
  const yolo = useYoloMode();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [yoloBusy, setYoloBusy] = useState(false);
  const [deletePreview, setDeletePreview] = useState<YoloImpactPreview | null>(null);
  const [deleteIds, setDeleteIds] = useState<string[]>([]);
  const [deleteError, setDeleteError] = useState('');
  const [toast, setToast] = useState('');
  const [quick, setQuick] = useState<DrawingListItem | null>(null);
  const [quickZoomed, setQuickZoomed] = useState(false);
  const quickSwipe = useRef<{ x: number; y: number } | null>(null);
  const quickSwiped = useRef(false);
  const quickIndex = quick ? items.findIndex((d) => d.id === quick.id) : -1;
  const quickTotal = counts?.[tab] ?? items.length;
  const quickFinal = quick ? quick.status === 'completed' && !quick.voided : false;
  const quickWatermark =
    !quick || quickFinal
      ? undefined
      : quick.voided
        ? 'VOID'
        : quick.status === 'obsolete'
          ? 'OBSOLETE'
          : quick.status === 'cancelled'
            ? 'DIBATALKAN'
            : quick.status.startsWith('waiting_')
              ? 'NOT FOR USE'
              : 'DRAFT';
  const stepQuick = (direction: -1 | 1) => {
    const next = quickIndex >= 0 ? items[quickIndex + direction] : undefined;
    if (next) {
      setQuickZoomed(false);
      setQuick(next);
    }
  };
  useEffect(() => {
    if (!quick) setQuickZoomed(false);
  }, [quick]);
  const [reloadNonce, setReloadNonce] = useState(0);
  const restore = useRef<ReturnPoint | null>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const stickySentinel = useRef<HTMLDivElement | null>(null);
  const filtersRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    setSelectedIds(new Set());
  }, [tab, yolo.active, reloadNonce]);
  useEffect(() => {
    const mq = matchMedia('(max-width: 767px)');
    const sync = () => setIsMobileView(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);
  useEffect(() => {
    if (!isMobileView) {
      setStuck(false);
      return;
    }
    const update = () => {
      const sentinel = stickySentinel.current;
      const bar = filtersRef.current;
      if (!sentinel || !bar) return;
      const isStuck = sentinel.getBoundingClientRect().bottom < bar.getBoundingClientRect().top - 1;
      setStuck((prev) => (prev === isStuck ? prev : isStuck));
    };
    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update, { passive: true });
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [isMobileView]);
  useEffect(() => {
    try {
      if (localStorage.getItem('drawings-library-view') === 'cards') setView('cards');
      const savedMobile = localStorage.getItem('drawings-library-view-mobile');
      if (savedMobile === 'list' || savedMobile === 'cards') setMobileView(savedMobile);
      const saved = JSON.parse(sessionStorage.getItem(RETURN_KEY) || 'null') as ReturnPoint | null;
      sessionStorage.removeItem(RETURN_KEY);
      if (saved && saved.search === location.search) restore.current = saved;
    } catch {}
  }, []);
  useEffect(() => {
    getJson<{ names: string[] }>('drawing-owners')
      .then((d) => setOwners(d.names))
      .catch(() => undefined);
  }, []);
  const chooseView = (value: 'list' | 'cards') => {
    setView(value);
    try {
      localStorage.setItem('drawings-library-view', value);
    } catch {}
  };
  const toggleMobileView = () => {
    const next: 'list' | 'cards' = mobileView === 'cards' ? 'list' : 'cards';
    setMobileView(next);
    try {
      localStorage.setItem('drawings-library-view-mobile', next);
    } catch {}
  };
  const debounced = useDebouncedValue(filters, 250);
  // Pencarian tinggal di URL: kembali dari detail, muat ulang, atau bagikan tautan memberi daftar yang sama.
  useEffect(() => {
    const p = new URLSearchParams();
    if (tab !== 'released') p.set('tab', tab);
    for (const k of filterKeys) if (debounced[k].trim()) p.set(k, debounced[k].trim());
    const search = p.toString() ? `?${p}` : '';
    if (search !== location.search) history.replaceState(history.state, '', location.pathname + search);
  }, [tab, debounced]);
  const query = useCallback(
    (next: string | null) => {
      const p = new URLSearchParams({ tab });
      for (const [k, v] of Object.entries(debounced)) if (v.trim()) p.set(k, v.trim());
      if (next) p.set('cursor', next);
      return 'drawings?' + p.toString();
    },
    [tab, debounced],
  );
  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    setError('');
    getJson<DrawingPage>(query(null), abort.signal)
      .then((d) => {
        setItems(d.items);
        setCursor(d.nextCursor);
        setCounts(d.counts);
      })
      .catch((e) => !abort.signal.aborted && setError(e.message))
      .finally(() => !abort.signal.aborted && setLoading(false));
    return () => abort.abort();
  }, [query, reloadNonce]);
  const loadMore = useCallback(async () => {
    if (!cursor) return;
    setMore(true);
    try {
      const d = await getJson<DrawingPage>(query(cursor));
      setItems((v) => [...v, ...d.items]);
      setCursor(d.nextCursor);
    } catch (e) {
      setError((e as Error).message);
      restore.current = null;
    } finally {
      setMore(false);
    }
  }, [cursor, query]);
  useEffect(() => {
    const saved = restore.current;
    if (!saved || loading || more) return;
    if (items.length < saved.count && cursor) {
      void loadMore();
      return;
    }
    restore.current = null;
    requestAnimationFrame(() => window.scrollTo({ top: saved.y, behavior: 'instant' }));
  }, [items, loading, more, cursor, loadMore]);
  const remember = (e: React.MouseEvent) => {
    if (!(e.target as HTMLElement).closest('a')) return;
    try {
      sessionStorage.setItem(
        RETURN_KEY,
        JSON.stringify({ search: location.search, y: window.scrollY, count: items.length }),
      );
    } catch {}
  };
  const set = (field: keyof Filters) => (e: { target: { value: string } }) =>
    setFilters((f) => ({ ...f, [field]: e.target.value }));
  const effectiveView = isMobileView ? mobileView : view;
  const activeFilters = Object.entries(filters).filter(([k, v]) => k !== 'q' && v).length;
  const filtered = activeFilters > 0;
  // Di tab Final semua baris Completed; kolom status hanya berarti di tab lain.
  const showStatus = tab !== 'released';
  const hasLegacy = items.some((d) => d.source === 'legacy');
  const searching = !!filters.q.trim() || filtered;
  const chooseTab = (id: LibraryTab) => {
    setTab(id);
    setItems([]);
    if (id === 'released') setFilters((f) => ({ ...f, status: '' }));
  };
  const tabKey = (e: React.KeyboardEvent, index: number) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (index + step + tabs.length) % tabs.length;
    chooseTab(tabs[next].id);
    tabRefs.current[next]?.focus();
  };

  return (
    <section className="panel drawing-library drawing-library-catalog">
      <div className="library-head">
        {tabs.length > 1 && (
          <div role="tablist" aria-label="Kelompok drawing" className="segmented">
            {tabs.map((t, i) => (
              <button
                key={t.id}
                id={`library-tab-${t.id}`}
                ref={(el) => {
                  tabRefs.current[i] = el;
                }}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                aria-controls="library-list-panel"
                tabIndex={tab === t.id ? 0 : -1}
                className={tab === t.id ? 'is-active' : ''}
                onClick={() => chooseTab(t.id)}
                onKeyDown={(e) => tabKey(e, i)}
              >
                {t.label}
                {counts?.[t.id] !== undefined && (
                  <>
                    <span className="tab-count" aria-hidden="true">
                      {counts[t.id]?.toLocaleString('id-ID')}
                    </span>
                    <span className="sr-only">, {counts[t.id]?.toLocaleString('id-ID')} drawing</span>
                  </>
                )}
              </button>
            ))}
          </div>
        )}
        <div className="segmented view-toggle" role="group" aria-label="Tampilan">
          <button
            type="button"
            aria-pressed={view === 'list'}
            className={view === 'list' ? 'is-active' : ''}
            onClick={() => chooseView('list')}
            aria-label="Daftar"
            title="Daftar"
          >
            <Icon name="list" />
          </button>
          <button
            type="button"
            aria-pressed={view === 'cards'}
            className={view === 'cards' ? 'is-active' : ''}
            onClick={() => chooseView('cards')}
            aria-label="Kartu"
            title="Kartu"
          >
            <Icon name="grid" />
          </button>
        </div>
      </div>
      <div ref={stickySentinel} className="library-sticky-sentinel" aria-hidden="true" />
      <div ref={filtersRef} className="library-filters" data-stuck={stuck ? 'true' : undefined}>
        <div className="library-search-row">
          <label className="library-search">
            <span className="sr-only">Cari</span>
            <Input
              type="search"
              placeholder="Cari nomor, nama atau HAC/SAC"
              maxLength={100}
              value={filters.q}
              onChange={set('q')}
            />
          </label>
          <button
            type="button"
            className="secondary mobile-view-toggle"
            aria-label={mobileView === 'cards' ? 'Tampilkan sebagai daftar' : 'Tampilkan sebagai kartu'}
            title={mobileView === 'cards' ? 'Tampilkan sebagai daftar' : 'Tampilkan sebagai kartu'}
            onClick={toggleMobileView}
          >
            <Icon name={mobileView === 'cards' ? 'list' : 'card'} />
          </button>
          <button
            type="button"
            className={`secondary filter-toggle${filtered ? ' is-active' : ''}`}
            aria-expanded={filtersOpen}
            aria-controls="library-filter-panel"
            onClick={() => setFiltersOpen((v) => !v)}
          >
            <Icon name="filter" />
            <span className="filter-label">Filter</span>
            {filtered && (
              <>
                <span className="tab-count" aria-hidden="true">
                  {activeFilters}
                </span>
                <span className="sr-only">, {activeFilters} aktif</span>
              </>
            )}
          </button>
        </div>
        {filtersOpen && (
          <div id="library-filter-panel" className="form-grid library-filter-grid">
            {tab !== 'released' && (
              <label>
                Status
                <Select value={filters.status} onChange={set('status')}>
                  <option value="">Semua status</option>
                  {revisionStatuses.map((s) => (
                    <option key={s} value={s}>
                      {revisionStatusLabels[s]}
                    </option>
                  ))}
                </Select>
              </label>
            )}
            <label>
              Discipline
              <Select value={filters.disciplineId} onChange={set('disciplineId')}>
                <option value="">Semua discipline</option>
                {masters.disciplines.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </Select>
            </label>
            <label>
              Drawn by
              <Select value={filters.drawnBy} onChange={set('drawnBy')}>
                <option value="">Semua drafter</option>
                {owners.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </Select>
            </label>
            <label>
              Dari tanggal
              <Input type="date" value={filters.from} onChange={set('from')} />
            </label>
            <label>
              Sampai tanggal
              <Input type="date" value={filters.to} onChange={set('to')} />
            </label>
            <div className="full">
              <Button
                type="button"
                className="small secondary"
                onClick={() => {
                  setFilters({ ...empty, q: filters.q });
                  setFiltersOpen(false);
                }}
              >
                Hapus filter
              </Button>
            </div>
          </div>
        )}
      </div>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      {yolo.active && !loading && items.length > 0 && (
        <YoloBulkBar
          selectedCount={selectedIds.size}
          totalVisible={items.length}
          busy={yoloBusy}
          onSelectAll={() => setSelectedIds(new Set(items.map((d) => d.id)))}
          onClear={() => setSelectedIds(new Set())}
          onDelete={async () => {
            const ids = Array.from(selectedIds);
            if (!ids.length) return;
            setYoloBusy(true);
            setDeleteError('');
            try {
              const preview = await yoloFetch<YoloImpactPreview>(
                '/drawings/api/yolo/drawings/preview-delete',
                {
                  method: 'POST',
                  body: JSON.stringify({ ids }),
                },
              );
              setDeleteIds(ids);
              setDeletePreview(preview);
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setYoloBusy(false);
            }
          }}
        />
      )}
      <div
        id="library-list-panel"
        role={tabs.length > 1 ? 'tabpanel' : undefined}
        aria-labelledby={tabs.length > 1 ? `library-tab-${tab}` : undefined}
      >
        {loading ? (
          <TableSkeleton />
        ) : !items.length ? (
          searching ? (
            <EmptyState
              icon="drawing"
              title="Tidak ada drawing yang cocok"
              description="Periksa ejaan nomor atau HAC/SAC, atau longgarkan filter."
            >
              <Button type="button" className="secondary" onClick={() => setFilters(empty)}>
                Hapus pencarian dan filter
              </Button>
            </EmptyState>
          ) : (
            <EmptyState
              icon="drawing"
              title={
                tab === 'released'
                  ? 'Belum ada Released Drawing'
                  : tab === 'wip'
                    ? 'Tidak ada drawing dalam proses'
                    : 'Tidak ada drawing Void'
              }
              description={
                tab === 'released'
                  ? 'Drawing yang telah menyelesaikan alur persetujuan atau unggah Legacy akan tampil di sini.'
                  : tab === 'wip'
                    ? 'Draft, revisi yang ditinjau, dan revisi yang perlu perbaikan akan tampil di sini.'
                    : 'Drawing yang dibatalkan Admin akan tampil di sini untuk jejak audit.'
              }
            />
          )
        ) : effectiveView === 'list' ? (
          <div className="table-scroll" role="region" aria-label="Daftar drawing" tabIndex={0}>
            <table className="drawing-table stack-table" onClick={remember}>
              <thead>
                <tr>
                  {yolo.active && <th scope="col">Pilih</th>}
                  <th scope="col">Drawing No.</th>
                  <th scope="col">Rev</th>
                  <th scope="col">Drawing Title</th>
                  <th scope="col">HAC/SAC</th>
                  {showStatus && <th scope="col">Status</th>}
                  <th scope="col">Drawn by</th>
                  <th scope="col">{tab === 'released' ? 'Terbit' : 'Diperbarui'}</th>
                  <th scope="col">
                    <span className="sr-only">Lihat cepat</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((d) => (
                  <tr key={d.id}>
                    {yolo.active && (
                      <td data-cell="select">
                        <input
                          type="checkbox"
                          className="yolo-row-checkbox"
                          aria-label={`Pilih ${d.number || d.title || d.id}`}
                          checked={selectedIds.has(d.id)}
                          onChange={(e) => {
                            const nextSet = new Set(selectedIds);
                            if (e.target.checked) nextSet.add(d.id);
                            else nextSet.delete(d.id);
                            setSelectedIds(nextSet);
                          }}
                        />
                      </td>
                    )}
                    <td data-cell="num">
                      <a href={`/drawings/library/${d.id}`} className="code-text row-link">
                        {d.number || 'Tanpa nomor'}
                      </a>
                    </td>
                    <td data-cell="rev">
                      <span className="badge neutral drawing-rev-chip">Rev {d.revisionNo}</span>
                      {d.source === 'legacy' && (
                        <span className="legacy-mark" title="Legacy Drawing">
                          <Icon name="archive" />
                          <span className="sr-only">Legacy Drawing</span>
                        </span>
                      )}
                    </td>
                    <td data-cell="title">
                      {d.title || '–'}
                      {d.revising && <small className="muted block">Revisi berikutnya sedang diproses</small>}
                    </td>
                    <td className="code-text meta-first" data-cell="meta">
                      {d.hac}
                      {d.otherHacs.length > 0 && (
                        <span className="count-pill" title={d.otherHacs.join(', ')}>
                          +{d.otherHacs.length}
                          <span className="sr-only"> HAC/SAC lain: {d.otherHacs.join(', ')}</span>
                        </span>
                      )}
                    </td>
                    {showStatus && (
                      <td data-cell="status">
                        <DrawingStatusBadge status={d.status} voided={d.voided} />
                      </td>
                    )}
                    <td data-cell="meta">{d.owner.name}</td>
                    <td data-cell="meta">
                      <WibDate
                        value={tab === 'released' ? d.releasedAt : d.updatedAt}
                        dateOnly={tab === 'released'}
                      />
                    </td>
                    <td data-cell="view">
                      <button
                        type="button"
                        className="icon-button ghost"
                        aria-label={`Lihat cepat ${d.number || d.title || 'drawing'}`}
                        title="Lihat cepat"
                        onClick={() => setQuick(d)}
                      >
                        <Icon name="eye" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {hasLegacy && (
              <p className="legacy-legend" aria-hidden="true">
                <span className="legacy-mark">
                  <Icon name="archive" />
                </span>{' '}
                Legacy Drawing
              </p>
            )}
          </div>
        ) : (
          <div className="drawing-cards" onClick={remember}>
            {items.map((d) => (
              <div key={d.id} style={{ position: 'relative', display: 'grid', minWidth: 0 }}>
                {yolo.active && (
                  <input
                    type="checkbox"
                    className="yolo-row-checkbox"
                    style={{ position: 'absolute', top: 10, right: 10, zIndex: 2 }}
                    aria-label={`Pilih ${d.number || d.title || d.id}`}
                    checked={selectedIds.has(d.id)}
                    onChange={(e) => {
                      const nextSet = new Set(selectedIds);
                      if (e.target.checked) nextSet.add(d.id);
                      else nextSet.delete(d.id);
                      setSelectedIds(nextSet);
                    }}
                  />
                )}
                <a href={`/drawings/library/${d.id}`} className="drawing-card">
                  <span className="drawing-card-thumb">
                    <PagePreview key={d.revisionId} item={d} alt="" lazy />
                  </span>
                  <span className="drawing-card-head">
                    <span className="code-text drawing-card-number">{d.number || 'Tanpa nomor'}</span>
                    <span className="badge neutral drawing-rev-chip">Rev {d.revisionNo}</span>
                  </span>
                  <strong className="drawing-card-title">{d.title || '–'}</strong>
                  <span className="drawing-card-meta">
                    <span className="code-text muted drawing-card-hac">
                      <span>{d.hac}</span>
                      {d.otherHacs.length > 0 && (
                        <span className="count-pill" title={d.otherHacs.join(', ')}>
                          +{d.otherHacs.length}
                          <span className="sr-only"> HAC/SAC lain: {d.otherHacs.join(', ')}</span>
                        </span>
                      )}
                    </span>
                    {(showStatus || d.source === 'legacy') && (
                      <span className="drawing-card-badges">
                        {showStatus && <DrawingStatusBadge status={d.status} voided={d.voided} />}
                        {d.source === 'legacy' && <LegacyBadge />}
                      </span>
                    )}
                  </span>
                  {d.revising && <small className="muted">Revisi berikutnya sedang diproses</small>}
                </a>
              </div>
            ))}
          </div>
        )}
        {cursor && !loading && (
          <div className="form-actions">
            <Button className="secondary" busy={more} onClick={() => void loadMore()}>
              Muat lagi
            </Button>
          </div>
        )}
      </div>
      <Overlay
        open={!!quick}
        onClose={() => setQuick(null)}
        title={quick ? quick.number || 'Tanpa nomor' : 'Lihat cepat'}
        kind={isMobileView ? 'sheet' : 'dialog'}
        className={quickZoomed ? 'drawing-quick-dialog is-zoomed' : 'drawing-quick-dialog'}
        onNavigate={quickZoomed ? undefined : stepQuick}
        headerActions={
          quickZoomed ? (
            <button
              type="button"
              className="icon-button ghost drawing-quick-shrink"
              aria-label="Kembali ke pratinjau ringkas"
              title="Perkecil"
              onClick={() => setQuickZoomed(false)}
            >
              <Icon name="shrink" />
            </button>
          ) : undefined
        }
      >
        {quick &&
          (quickZoomed ? (
            <div className="drawing-quick is-zoomed">
              <div className="drawing-quick-viewer">
                <PdfViewer
                  key={quick.revisionId}
                  url={`/drawings/api/revisions/${quick.revisionId}/file?intent=view`}
                  tileBaseUrl={`/drawings/api/revisions/${quick.revisionId}`}
                  title={`${quick.number || 'Drawing'} Rev ${quick.revisionNo}`}
                  height="100%"
                  hideFullscreen
                  centerCanvas
                  watermark={quickWatermark}
                  downloadUrl={
                    quickFinal
                      ? `/drawings/api/revisions/${quick.revisionId}/file?intent=download`
                      : undefined
                  }
                  printUrl={
                    quickFinal ? `/drawings/api/revisions/${quick.revisionId}/file?intent=print` : undefined
                  }
                />
              </div>
            </div>
          ) : (
            <div className="drawing-quick">
              <div className="drawing-quick-badges">
                <span className="badge neutral drawing-rev-chip">Rev {quick.revisionNo}</span>
                <DrawingStatusBadge status={quick.status} voided={quick.voided} />
                {quick.source === 'legacy' && <LegacyBadge />}
              </div>
              <div
                className="drawing-quick-stage"
                onTouchStart={(e) => {
                  if (e.touches.length !== 1) return;
                  quickSwiped.current = false;
                  quickSwipe.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
                }}
                onTouchEnd={(e) => {
                  const start = quickSwipe.current;
                  quickSwipe.current = null;
                  if (!start || !e.changedTouches.length) return;
                  const dx = e.changedTouches[0].clientX - start.x;
                  const dy = e.changedTouches[0].clientY - start.y;
                  if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
                    quickSwiped.current = true;
                    stepQuick(dx < 0 ? 1 : -1);
                  }
                }}
                onClick={(e) => {
                  if ((e.target as Element).closest('button')) return;
                  if (quickSwiped.current) {
                    quickSwiped.current = false;
                    return;
                  }
                  setQuickZoomed(true);
                }}
              >
                <PagePreview
                  key={quick.revisionId}
                  item={quick}
                  alt={`Halaman 1 ${quick.number || quick.title || 'drawing'}`}
                />
                <button
                  type="button"
                  className="icon-button drawing-quick-expand"
                  aria-label="Perbesar pratinjau drawing"
                  title="Perbesar pratinjau"
                  onClick={(e) => {
                    e.stopPropagation();
                    setQuickZoomed(true);
                  }}
                >
                  <Icon name="expand" />
                </button>
              </div>
              <div className="drawing-quick-info">
                <strong className="drawing-quick-title">{quick.title || '–'}</strong>
                <p className="muted drawing-quick-sub">
                  <span className="code-text drawing-quick-hac">
                    <span>{quick.hac}</span>
                    {quick.otherHacs.length > 0 && (
                      <span className="count-pill" title={quick.otherHacs.join(', ')}>
                        +{quick.otherHacs.length}
                        <span className="sr-only"> HAC/SAC lain: {quick.otherHacs.join(', ')}</span>
                      </span>
                    )}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{quick.discipline ?? 'Tanpa discipline'}</span>
                  <span aria-hidden="true">·</span>
                  <span>{quick.owner.name}</span>
                </p>
              </div>
              <div className="drawing-quick-footer">
                <div className="drawing-quick-pager" role="group" aria-label="Navigasi drawing">
                  <button
                    type="button"
                    className="icon-button drawing-quick-prev"
                    aria-label="Drawing sebelumnya"
                    title="Sebelumnya (←)"
                    disabled={quickIndex <= 0}
                    onClick={() => stepQuick(-1)}
                  >
                    <Icon name="chevron" />
                  </button>
                  <span className="drawing-quick-count" aria-live="polite">
                    {quickIndex >= 0 ? (quickIndex + 1).toLocaleString('id-ID') : '–'} /{' '}
                    {quickTotal.toLocaleString('id-ID')}
                  </span>
                  <button
                    type="button"
                    className="icon-button drawing-quick-next"
                    aria-label="Drawing berikutnya"
                    title="Berikutnya (→)"
                    disabled={quickIndex < 0 || quickIndex >= items.length - 1}
                    onClick={() => stepQuick(1)}
                  >
                    <Icon name="chevron" />
                  </button>
                </div>
                <a
                  className="button primary drawing-quick-open"
                  href={`/drawings/library/${quick.id}`}
                  onClick={remember}
                >
                  Buka detail
                </a>
              </div>
            </div>
          ))}
      </Overlay>
      <YoloConfirmDialog
        open={!!deletePreview}
        onClose={() => !yoloBusy && setDeletePreview(null)}
        onConfirm={async () => {
          setYoloBusy(true);
          setDeleteError('');
          try {
            const res = await yoloFetch<{ deletedCount: number }>('/drawings/api/yolo/drawings/delete', {
              method: 'POST',
              body: JSON.stringify({ ids: deleteIds }),
            });
            setDeletePreview(null);
            setSelectedIds(new Set());
            setReloadNonce((v) => v + 1);
            setToast(`${res.deletedCount} drawing dihapus permanen.`);
          } catch (e) {
            setDeleteError((e as Error).message);
          } finally {
            setYoloBusy(false);
          }
        }}
        busy={yoloBusy}
        error={deleteError}
        title={`Hapus ${deleteIds.length} drawing permanen?`}
        description={deletePreview?.summary}
        impacts={deletePreview?.impacts}
        warnings={deletePreview?.warnings}
        requireTyped={requiresTypedYoloConfirmation({
          count: deleteIds.length,
          heavyCascade: deletePreview?.heavyCascade,
        })}
      />
      {toast && <Toast message={toast} onDismiss={() => setToast('')} />}
    </section>
  );
}

/** Halaman 1 dari sidecar renderer; renderer mati, belum ada file, atau bukan PDF → ikon. */
function PagePreview({ item, alt, lazy }: { item: DrawingListItem; alt: string; lazy?: boolean }) {
  const [failed, setFailed] = useState(false);
  if (failed)
    return (
      <span className="page-preview is-empty">
        <Icon name="drawing" />
        <small>Pratinjau tidak tersedia</small>
      </span>
    );
  return (
    <img
      className="page-preview"
      // Replacing the file or completing the revision bumps updatedAt, so a new URL skips the cached image.
      src={`/drawings/api/revisions/${item.revisionId}/pages/1/preview?v=${Date.parse(item.updatedAt)}`}
      alt={alt}
      width={842}
      height={595}
      loading={lazy ? 'lazy' : undefined}
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}

/** Tanggal WIB; pada kolom Terbit cukup tanggal saja, sedangkan kolom lain menyembunyikan jam di layar sempit. */
function WibDate({ value, dateOnly = false }: { value: string | null; dateOnly?: boolean }) {
  const text = formatWib(value);
  const cut = text.lastIndexOf(', ');
  if (cut < 0) return <>{text}</>;
  if (dateOnly) {
    return (
      <time dateTime={value ?? undefined} title={text}>
        {text.slice(0, cut)}
      </time>
    );
  }
  return (
    <>
      {text.slice(0, cut)}
      <span className="date-time">{text.slice(cut)}</span>
    </>
  );
}
