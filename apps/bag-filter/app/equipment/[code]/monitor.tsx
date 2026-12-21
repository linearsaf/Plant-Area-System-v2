'use client';
import { Fragment, useCallback, useEffect, useId, useMemo, useReducer, useRef, useState } from 'react';
import { OverviewMap } from './overview-map';
import { OverviewCompartment, type OverviewActions } from './overview-compartment';
import { HistoryItem, type HistoryActions } from './history-item';
import { activeAgeSummary } from './age-summary';
import { BulkSelection } from './bulk-selection';
import { CoordinateHistory, type TimelineItem } from './coordinate-history';
import { BatchCancellationDialog, type BatchRecord } from './batch-cancellation';
import { compartmentOptions, groupSelection, initialSelection, selectionReducer } from './selection';
import {
  ageHours,
  ageStops,
  compartmentFromLabel,
  ageBucket,
  bagAgeScaleDays,
  bagColor,
  bagBrands,
  type BagBrand,
  type BatchCancellation,
  displayCompartment,
  rowOrder,
  rowDividerBefore,
  formatDate,
  positionKey,
  positionLabel,
  wibInput,
  wibToIso,
  requiresTypedYoloConfirmation,
  type Equipment,
  type Position,
  type YoloImpactPreview,
} from '@plant/contracts';
import {
  Heading,
  dataTextTone,
  Overlay,
  Toast,
  Select,
  Input,
  Textarea,
  DateTimeField,
  Icon,
  Button,
  WorkspaceLink,
  YoloBulkBar,
  YoloConfirmDialog,
  useYoloMode,
  yoloFetch,
} from '@plant/ui';
type Installed = Position & { id: string; batchId: string; installedAt: string; brand: string | null };
type Snapshot = {
  equipment: Equipment;
  positions: Installed[];
  recorded: number;
  total: number;
  serverTime: string;
  updatedAt: string | null;
  yearlyReplacements: { year: number; total: number; previousYear: number; previousTotal: number };
};
type Batch = BatchRecord;
type Page<T> = { items: T[]; nextCursor: string | null };
type MarqueeDrag = {
  x: number;
  y: number;
  pointX: number;
  pointY: number;
  active: boolean;
  base: Position[];
  items: Position[];
  cells: { rect: DOMRect; column: number; row: number }[];
  pickedKey: string;
  frame: number | null;
};
async function read<T>(url: string, signal?: AbortSignal): Promise<T> {
  const r = await fetch(url, { cache: 'no-store', signal });
  const d = await r.json();
  if (!r.ok) throw Error(d.error || 'Data belum dapat dimuat.');
  return d;
}
const overviewFilterRules = [...ageStops.map((_, i) => String(i)), 'empty']
  .map(
    (value) =>
      `.overview-panel[data-age-filter="${value}"] .overview-cell:not([data-age-bucket="${value}"]){opacity:.25}`,
  )
  .join('');
export default function BagMonitor({
  initial,
  writable,
  cancellable,
  showPortalHome,
  initialBatch = '',
}: {
  initial: Snapshot;
  writable: boolean;
  cancellable: boolean;
  showPortalHome: boolean;
  initialBatch?: string;
}) {
  const [data, setData] = useState(initial),
    [now, setNow] = useState(() => Date.parse(initial.serverTime));
  const eq = data.equipment,
    letters = eq.columns,
    base = `/bag-filter/api/equipment/${eq.code}`;
  const [side, setSide] = useState<Position['side']>(eq.sides[0].name),
    [compartment, setCompartment] = useState(1),
    [focused, setFocused] = useState<Position | null>(null);
  const [selection, dispatchSelection] = useReducer(selectionReducer, initialSelection);
  const selected = selection.positions;
  const [bulkOpen, setBulkOpen] = useState(false);
  const [installedAt, setInstalledAt] = useState(() => wibInput(Date.parse(initial.serverTime))),
    [reason, setReason] = useState(''),
    [brand, setBrand] = useState<BagBrand | ''>(''),
    [wo, setWo] = useState('');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [revision, setRevision] = useState(0);
  const [search, setSearch] = useState(initialBatch),
    [history, setHistory] = useState<Page<Batch>>({ items: [], nextCursor: null }),
    [historyBusy, setHistoryBusy] = useState(false),
    [historyError, setHistoryError] = useState('');
  const [timeline, setTimeline] = useState<Page<TimelineItem>>({ items: [], nextCursor: null }),
    [timelineBusy, setTimelineBusy] = useState(false),
    [timelineError, setTimelineError] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false),
    [bucket, setBucket] = useState<number | 'empty' | null>(null);
  const [hovered, setHovered] = useState<{ position: Position; x: number; y: number } | null>(null);
  const anchorSelection = useRef<Position | null>(null),
    drag = useRef<MarqueeDrag | null>(null),
    marqueeBox = useRef<HTMLDivElement>(null),
    suppressClick = useRef(false);
  // The marquee box is positioned directly so a drag does not re-render the whole map each frame.
  const hideMarquee = () => {
    if (marqueeBox.current) marqueeBox.current.hidden = true;
  };
  const applyMarquee = (d: MarqueeDrag) => {
    d.frame = null;
    if (!d.active) return;
    const left = Math.min(d.x, d.pointX),
      top = Math.min(d.y, d.pointY),
      right = Math.max(d.x, d.pointX),
      bottom = Math.max(d.y, d.pointY);
    const box = marqueeBox.current;
    if (box) {
      box.hidden = false;
      box.style.left = `${left}px`;
      box.style.top = `${top}px`;
      box.style.width = `${right - left}px`;
      box.style.height = `${bottom - top}px`;
    }
    const picked = d.cells.filter(
      ({ rect: r }) => r.right >= left && r.left <= right && r.bottom >= top && r.top <= bottom,
    );
    const key = picked.map((cell) => `${cell.column}:${cell.row}`).join(',');
    if (key === d.pickedKey) return;
    d.pickedKey = key;
    d.items = picked.map(({ column, row }) => ({ side, compartment, column, row }));
    dispatchSelection({ type: 'preview', positions: d.items, base: d.base });
  };
  const flushMarquee = (d: MarqueeDrag) => {
    if (d.frame === null) return;
    cancelAnimationFrame(d.frame);
    applyMarquee(d);
  };
  useEffect(
    () => () => {
      if (drag.current?.frame != null) cancelAnimationFrame(drag.current.frame);
    },
    [],
  );
  const retry = useRef<{ key: string; payload: string } | null>(null);
  const recordButton = useRef<HTMLButtonElement>(null);
  const [cancelTarget, setCancelTarget] = useState<Batch | null>(null);
  const cancelTrigger = useRef<HTMLButtonElement>(null);
  const yolo = useYoloMode();
  const [yoloSelected, setYoloSelected] = useState<Set<string>>(new Set());
  const [yoloBusy, setYoloBusy] = useState(false);
  const [yoloDeleteState, setYoloDeleteState] = useState<{
    ids: string[];
    preview: YoloImpactPreview;
  } | null>(null);
  const [yoloDeleteError, setYoloDeleteError] = useState('');
  const [yoloEditBatch, setYoloEditBatch] = useState<Batch | null>(null);
  const [yoloEditInstalledAt, setYoloEditInstalledAt] = useState('');
  const [yoloEditWo, setYoloEditWo] = useState('');
  const [yoloEditBrand, setYoloEditBrand] = useState<BagBrand | ''>('');
  const [yoloEditReason, setYoloEditReason] = useState('');
  const [yoloEditError, setYoloEditError] = useState('');
  const [yoloUncancelBatchTarget, setYoloUncancelBatchTarget] = useState<Batch | null>(null);
  const [yoloUncancelError, setYoloUncancelError] = useState('');
  useEffect(() => {
    setYoloSelected(new Set());
  }, [yolo.active, revision]);
  const historyHeading = useRef<HTMLHeadingElement>(null);
  const inputMode = useRef('keyboard');
  const tooltipId = useId();
  useEffect(() => {
    // Deep link dari Ringkasan: ?age=<batas bucket hari> dan ?compartment=<label tampilan>.
    const params = new URLSearchParams(window.location.search);
    const age = params.get('age'),
      ageIndex = age === null ? -1 : ageStops.findIndex((stop) => String(stop.days) === age);
    if (ageIndex !== -1) setBucket(ageIndex);
    const label = params.get('compartment');
    const target = label ? compartmentFromLabel(label, eq) : undefined;
    if (target) showComp(target.side, target.compartment);
  }, []);
  const latest = useMemo(() => new Map(data.positions.map((p) => [positionKey(p), p])), [data.positions]);
  const ages = useMemo(() => activeAgeSummary(latest.values(), now), [latest, now]);
  const selectedKeys = useMemo(() => new Set(selected.map(positionKey)), [selected]);
  const selectedGroups = useMemo(() => groupSelection(eq, selected), [eq, selected]);
  const compartments = useMemo(() => compartmentOptions(eq), [eq]);
  const displayError = error || selection.error;
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  const reload = useCallback(async () => {
    const result = await read<Snapshot>(`${base}/state`);
    setData(result);
    setNow(Date.parse(result.serverTime));
    setRevision((r) => r + 1);
  }, [base]);
  function cancelled(batchId: string, cancellation: BatchCancellation) {
    setHistory((old) => ({
      ...old,
      items: old.items.map((item) =>
        item.id === batchId ? { ...item, status: 'cancelled', cancellation } : item,
      ),
    }));
    setTimeline((old) => ({
      ...old,
      items: old.items.map((item) =>
        item.batchId === batchId ? { ...item, status: 'cancelled', cancellation } : item,
      ),
    }));
    setCancelTarget(null);
    setNotice('Catatan sudah dibatalkan. Riwayat dan jejak audit tetap tersimpan.');
    setError('');
    requestAnimationFrame(() => historyHeading.current?.focus({ preventScroll: true }));
    void reload().catch(() => setError('Catatan sudah dibatalkan, tetapi tampilan belum diperbarui.'));
  }
  useEffect(() => {
    const abort = new AbortController();
    const timer = setTimeout(() => {
      setHistoryBusy(true);
      setHistoryError('');
      void read<Page<Batch>>(`${base}/batches?q=${encodeURIComponent(search)}`, abort.signal)
        .then(setHistory)
        .catch((e) => {
          if (e.name !== 'AbortError') setHistoryError(e.message);
        })
        .finally(() => {
          if (!abort.signal.aborted) setHistoryBusy(false);
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [base, search, revision]);
  const timelineUrl = useCallback(
    (p: Position, cursor?: string | null) =>
      `${base}/positions?${new URLSearchParams({ side: p.side, compartment: String(p.compartment), column: String(p.column), row: String(p.row), ...(cursor ? { cursor } : {}) })}`,
    [base],
  );
  useEffect(() => {
    if (!focused) {
      setTimeline({ items: [], nextCursor: null });
      return;
    }
    const abort = new AbortController();
    setTimelineBusy(true);
    setTimelineError('');
    setTimeline({ items: [], nextCursor: null });
    void read<Page<TimelineItem>>(timelineUrl(focused), abort.signal)
      .then(setTimeline)
      .catch((e) => {
        if (e.name !== 'AbortError') setTimelineError(e.message);
      })
      .finally(() => {
        if (!abort.signal.aborted) setTimelineBusy(false);
      });
    return () => abort.abort();
  }, [focused, timelineUrl, revision]);
  function focus(p: Position) {
    setSide(p.side);
    setCompartment(p.compartment);
    setFocused(p);
  }
  function selectRange(p: Position) {
    const anchor = anchorSelection.current;
    if (!anchor || anchor.side !== p.side || anchor.compartment !== p.compartment) {
      anchorSelection.current = p;
      return [p];
    }
    const positions = rowOrder(eq, p.side).flatMap((row) =>
      Array.from({ length: 8 }, (_, c) => ({ ...p, column: c + 1, row })),
    );
    const a = positions.findIndex((v) => positionKey(v) === positionKey(anchor)),
      b = positions.findIndex((v) => positionKey(v) === positionKey(p));
    return positions.slice(Math.min(a, b), Math.max(a, b) + 1);
  }
  function addPositions(items: Position[]) {
    if (writable && !busy) dispatchSelection({ type: 'add', positions: items });
  }
  function undoSelection() {
    if (!writable || busy) return;
    dispatchSelection({ type: 'undo' });
    anchorSelection.current = null;
  }
  function clearSelection() {
    if (!writable || busy) return;
    dispatchSelection({ type: 'clear' });
    anchorSelection.current = null;
  }
  function cellKey(e: React.KeyboardEvent<HTMLButtonElement>, p: Position) {
    if ([' ', 'Enter'].includes(e.key)) {
      e.preventDefault();
      toggle(p, e);
      return;
    }
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const rows = rowOrder(eq, p.side),
      index = rows.indexOf(p.row);
    const next = {
      ...p,
      column: Math.min(
        8,
        Math.max(1, p.column + (e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0)),
      ),
      row: rows[
        Math.min(
          rows.length - 1,
          Math.max(0, index + (e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0)),
        )
      ],
    };
    if (e.shiftKey && writable && !busy) {
      if (!anchorSelection.current) anchorSelection.current = p;
      addPositions(selectRange(next));
    }
    focus(next);
    document
      .querySelector<HTMLButtonElement>('.bag-cell[data-position-key="' + positionKey(next) + '"]')
      ?.focus();
  }
  function hover(p: Position, el: HTMLElement) {
    clearTimeout(hoverTimer.current);
    setHovered(null);
    const r = el.getBoundingClientRect();
    const target = {
      position: p,
      x: Math.max(8, Math.min(innerWidth - 280, r.right + 8)),
      y: Math.max(8, Math.min(innerHeight - 140, r.top - 16)),
    };
    hoverTimer.current = setTimeout(() => setHovered(target), 400);
  }
  function pointerHover(p: Position, event: React.PointerEvent<HTMLButtonElement>) {
    if (event.pointerType !== 'mouse' || event.buttons !== 0) {
      leaveHover();
      return;
    }
    inputMode.current = 'mouse';
    hover(p, event.currentTarget);
  }
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    function dismiss() {
      clearTimeout(hoverTimer.current);
      setHovered(null);
    }
    function pointer(event: PointerEvent) {
      inputMode.current = event.pointerType;
      dismiss();
    }
    function keyboard(event: KeyboardEvent) {
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return;
      inputMode.current = 'keyboard';
      if (event.key === 'Escape') dismiss();
    }
    document.addEventListener('pointerdown', pointer, true);
    document.addEventListener('keydown', keyboard, true);
    document.addEventListener('scroll', dismiss, true);
    window.addEventListener('blur', dismiss);
    return () => {
      clearTimeout(hoverTimer.current);
      document.removeEventListener('pointerdown', pointer, true);
      document.removeEventListener('keydown', keyboard, true);
      document.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('blur', dismiss);
    };
  }, []);
  function leaveHover() {
    clearTimeout(hoverTimer.current);
    setHovered(null);
  }
  function toggle(p: Position, event?: { shiftKey: boolean }) {
    if (busy || suppressClick.current) return;
    leaveHover();
    focus(p);
    if (!writable) return;
    if (event?.shiftKey) {
      addPositions(selectRange(p));
      return;
    }
    anchorSelection.current = p;
    dispatchSelection({ type: 'toggle', position: p });
  }
  function showComp(nextSide: Position['side'], nextComp: number) {
    setSide(nextSide);
    setCompartment(nextComp);
    setFocused(null);
    document.getElementById('bag-detail')?.scrollIntoView({
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      block: 'start',
    });
  }
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!selected.length) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const payload = JSON.stringify({
        equipmentCode: eq.code,
        positions: [...selected].sort((a, b) => positionKey(a).localeCompare(positionKey(b))),
        installedAt: wibToIso(installedAt),
        reason,
        wo,
        brand,
      });
      if (retry.current?.payload !== payload) retry.current = { key: crypto.randomUUID(), payload };
      const response = await fetch(`${base}/batches`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': retry.current.key },
        body: payload,
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error || 'Penggantian gagal disimpan.');
      setNotice(
        `${result.count} posisi tersimpan dalam satu catatan${result.replayed ? ' (permintaan sebelumnya sudah tersimpan)' : ''}.`,
      );
      setSheetOpen(false);
      dispatchSelection({ type: 'reset' });
      anchorSelection.current = null;
      setReason('');
      setBrand('');
      setWo('');
      setInstalledAt(wibInput());
      retry.current = null;
      try {
        await reload();
      } catch {
        setError('Penyimpanan berhasil, tetapi tampilan belum diperbarui. Muat ulang data.');
      }
    } catch (e) {
      setError(
        e instanceof Error ? e.message : 'Jaringan terputus. Coba simpan kembali dengan data yang sama.',
      );
    } finally {
      setBusy(false);
    }
  }
  const currentComp = displayCompartment({ side, compartment }, eq);
  // The overview map renders thousands of cells: hand it stable callbacks that reach the current
  // handlers through a ref, so hover, filter and detail changes do not re-render every compartment.
  const overviewHandlers = useRef({ pointerHover, leaveHover, toggle, showComp });
  overviewHandlers.current = { pointerHover, leaveHover, toggle, showComp };
  const overviewActions = useMemo<OverviewActions>(
    () => ({
      hover: (p, e) => overviewHandlers.current.pointerHover(p, e),
      leave: () => overviewHandlers.current.leaveHover(),
      toggle: (p, e) => overviewHandlers.current.toggle(p, e),
      show: (band, local) => overviewHandlers.current.showComp(band, local),
    }),
    [],
  );
  const startYoloDeleteBatches = async (ids: string[]) => {
    if (!ids.length) return;
    setYoloBusy(true);
    setYoloDeleteError('');
    try {
      const preview = await yoloFetch<YoloImpactPreview>('/bag-filter/api/yolo/batches/preview-delete', {
        method: 'POST',
        body: JSON.stringify({ ids }),
      });
      setYoloDeleteState({ ids, preview });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setYoloBusy(false);
    }
  };

  const historyHandlers = useRef({
    focus,
    leaveHover,
    startYoloDeleteBatches,
  });
  historyHandlers.current = { focus, leaveHover, startYoloDeleteBatches };
  const historyActions = useMemo<HistoryActions>(
    () => ({
      coordinate: (p) => {
        historyHandlers.current.focus(p);
        document.getElementById('position-history')?.scrollIntoView({ behavior: 'smooth' });
      },
      cancel: (batch, trigger) => {
        cancelTrigger.current = trigger;
        historyHandlers.current.leaveHover();
        setCancelTarget(batch);
      },
      toggleSelect: (batchId, checked) => {
        setYoloSelected((prev) => {
          const next = new Set(prev);
          if (checked) next.add(batchId);
          else next.delete(batchId);
          return next;
        });
      },
      yoloEdit: (batch) => {
        historyHandlers.current.leaveHover();
        setYoloEditBatch(batch);
        setYoloEditInstalledAt(wibInput(Date.parse(batch.installedAt)));
        setYoloEditWo(batch.wo);
        setYoloEditBrand((batch.brand as BagBrand | null) || '');
        setYoloEditReason(batch.reason);
        setYoloEditError('');
      },
      yoloUncancel: (batch) => {
        historyHandlers.current.leaveHover();
        setYoloUncancelError('');
        setYoloUncancelBatchTarget(batch);
      },
      yoloDelete: (batch) => {
        historyHandlers.current.leaveHover();
        void historyHandlers.current.startYoloDeleteBatches([batch.id]);
      },
    }),
    [],
  );
  const pickedByCompartment = useMemo(() => {
    const groups = new Map<string, string[]>();
    for (const p of selected) {
      const group = `${p.side}-${p.compartment}`;
      groups.set(group, [...(groups.get(group) ?? []), positionKey(p)]);
    }
    return new Map([...groups].map(([group, keys]) => [group, keys.sort().join(',')]));
  }, [selected]);
  const coordinateHistory = (
    <CoordinateHistory
      items={timeline.items}
      loading={timelineBusy}
      error={timelineError}
      hasPosition={!!focused}
      hasMore={!!timeline.nextCursor && !!focused}
      now={now}
      onRetry={() => setRevision((v) => v + 1)}
      onMore={async () => {
        if (!focused || !timeline.nextCursor) return;
        setTimelineBusy(true);
        setTimelineError('');
        try {
          const next = await read<Page<TimelineItem>>(timelineUrl(focused, timeline.nextCursor));
          setTimeline((old) => ({ items: [...old.items, ...next.items], nextCursor: next.nextCursor }));
        } catch (e) {
          setTimelineError((e as Error).message);
        } finally {
          setTimelineBusy(false);
        }
      }}
    />
  );
  return (
    <>
      <nav className="breadcrumbs" aria-label="Lokasi halaman">
        {showPortalHome && (
          <>
            <a href="/">Beranda</a>
            <span aria-hidden="true">/</span>
          </>
        )}
        <WorkspaceLink href="/bag-filter">Bag Filter</WorkspaceLink>
        <span aria-hidden="true">/</span>
        <strong aria-current="page">{eq.code}</strong>
      </nav>
      <Heading
        eyebrow="Equipment process / Bag Filter"
        title={eq.code}
        description="Peta umur bag, penggantian, dan riwayat per posisi."
      >
        <span
          className="badge"
          data-equipment-updated
          title={data.updatedAt ? `Pembaruan terakhir: ${formatDate(data.updatedAt)}` : undefined}
        >
          {data.updatedAt ? (
            <>
              Diperbarui{' '}
              <time dateTime={data.updatedAt}>
                {new Date(data.updatedAt).toLocaleDateString('id-ID', {
                  timeZone: 'Asia/Jakarta',
                  day: 'numeric',
                  month: 'short',
                  year: 'numeric',
                })}
              </time>
            </>
          ) : (
            'Belum ada pembaruan'
          )}
        </span>
      </Heading>
      {displayError && (
        <div className="notice error" role="alert">
          {displayError}{' '}
          {error && (
            <button
              className="small secondary"
              onClick={() =>
                void reload()
                  .then(() => setError(''))
                  .catch((e) => setError(e.message))
              }
            >
              Muat ulang data
            </button>
          )}
        </div>
      )}
      <Toast message={notice} onDismiss={() => setNotice('')} />
      <div className="stats equipment-stats">
        <article className="stat" data-kpi="capacity">
          <span>Kompartemen</span>
          <strong>{eq.compartments}</strong>
          <small className="equipment-stat-meta">
            <span>
              <b>{data.total.toLocaleString('id-ID')}</b> bag total
            </span>
            <span>
              <b>{eq.bagsPerCompartment.toLocaleString('id-ID')}</b> bag/kompartemen
            </span>
          </small>
        </article>
        <article className="stat" data-kpi="active-age">
          <span>Umur bag aktif</span>
          <strong data-age-range>
            {ages.min === null || ages.max === null ? (
              'Belum tercatat'
            ) : (
              <>
                {ages.min !== ages.max && <>{ages.min.toLocaleString('id-ID')}–</>}
                <span data-old={ages.max >= bagAgeScaleDays}>{ages.max.toLocaleString('id-ID')}</span>{' '}
                <small>hari</small>
              </>
            )}
          </strong>
          <small>
            {ages.recorded
              ? `Termuda–tertua · ${ages.old.toLocaleString('id-ID')} bag ≥${bagAgeScaleDays.toLocaleString('id-ID')} hari`
              : 'Belum ada pemasangan tercatat'}
          </small>
        </article>
        <article className="stat" data-kpi="replacements">
          <span>Penggantian bag {data.yearlyReplacements.year}</span>
          <strong data-replacement-total>
            {data.yearlyReplacements.total.toLocaleString('id-ID')} <small>bag</small>
          </strong>
          <small className="equipment-stat-meta" data-previous-replacements>
            <span>
              {data.yearlyReplacements.previousYear}:{' '}
              <b>{data.yearlyReplacements.previousTotal.toLocaleString('id-ID')}</b> bag
            </span>
            <span>Jan–Des</span>
          </small>
        </article>
      </div>
      <section
        className="panel overview-panel"
        data-age-filter={bucket === null ? undefined : String(bucket)}
      >
        {/* The age filter only flips data-age-filter above; these fixed rules dim the other cells,
            so changing it neither re-renders the map nor adds a stylesheet (which restyles the page). */}
        <style>{overviewFilterRules}</style>
        <div className="section-head">
          <div>
            <p className="eyebrow">{eq.code} / Seluruh equipment</p>
            <h2>Peta kompartemen</h2>
          </div>
          <span className="badge">{eq.compartments} komp.</span>
        </div>
        <div className="age-legend" aria-label="Filter umur bag">
          <div className="age-gradient" />
          <div className="age-buckets">
            {ageStops.map((stop, i) => (
              <button
                type="button"
                key={stop.days}
                aria-pressed={bucket === i}
                aria-label={
                  i === ageStops.length - 1
                    ? `≥ ${stop.days} hari`
                    : `${stop.days}–${ageStops[i + 1].days - 1} hari`
                }
                onClick={() => setBucket((v) => (v === i ? null : i))}
              >
                <i style={{ background: stop.color }} />
                <span className="age-range-label">
                  {i === ageStops.length - 1
                    ? `≥ ${stop.days} hari`
                    : `${stop.days}–${ageStops[i + 1].days - 1}`}
                </span>
              </button>
            ))}
            <button
              type="button"
              aria-pressed={bucket === 'empty'}
              onClick={() => setBucket((v) => (v === 'empty' ? null : 'empty'))}
            >
              <i style={{ background: 'var(--empty-bag)' }} />
              Belum tercatat
            </button>
          </div>
        </div>
        <OverviewMap equipmentCode={eq.code} perSide={eq.perSide} onScroll={leaveHover}>
          {eq.sides.map(({ name: band }, index) => (
            <div className="overview-side" key={band}>
              <p className="overview-side-label">Sisi {band}</p>
              <div className="overview-band" aria-label={`Sisi ${band}`}>
                {Array.from({ length: eq.perSide }, (_, i) => (
                  <OverviewCompartment
                    key={i + 1}
                    eq={eq}
                    band={band}
                    index={index}
                    local={i + 1}
                    active={side === band && compartment === i + 1}
                    latest={latest}
                    now={now}
                    picked={pickedByCompartment.get(`${band}-${i + 1}`) ?? ''}
                    actions={overviewActions}
                  />
                ))}
              </div>
            </div>
          ))}
        </OverviewMap>
        <p className="fine">
          Pilih nomor kompartemen untuk membuka detail. Pilihan lintas kompartemen tersimpan dalam satu
          pekerjaan.
        </p>
      </section>
      <div className="equipment-workspace">
        <div className="bag-layout">
          <section className="panel" id="bag-detail">
            <div className="section-head">
              <div>
                <p className="eyebrow">Peta bag</p>
                <h2>Detail Komp. {currentComp}</h2>
              </div>
              <span className="badge">{side}</span>
            </div>
            <div className="form-grid">
              <label className="full">
                Kompartemen
                <Select
                  searchable={false}
                  aria-label="Kompartemen"
                  value={`${side}:${compartment}`}
                  onChange={(e) => {
                    const next = compartments.find((c) => c.value === e.target.value);
                    if (!next) return;
                    setSide(next.side);
                    setCompartment(next.compartment);
                    setFocused(null);
                  }}
                >
                  {compartments.map((c) => (
                    <option key={c.value} value={c.value}>
                      Komp. {c.label}
                    </option>
                  ))}
                </Select>
              </label>
            </div>
            {writable && (
              <div className="bulk-selection-tools">
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => {
                    leaveHover();
                    setBulkOpen(true);
                  }}
                >
                  <Icon name="grid" /> Pilih banyak
                </button>
                <button
                  type="button"
                  className="ghost"
                  disabled={busy || selection.previous === null}
                  onClick={undoSelection}
                >
                  Urungkan pilihan terakhir
                </button>
              </div>
            )}
            <div className="bag-grid-scroll">
              <div
                className="bag-grid"
                role="group"
                aria-label={`Detail kompartemen ${currentComp}`}
                onPointerDown={(e) => {
                  if (writable && !busy && e.pointerType === 'mouse' && e.button === 0)
                    drag.current = {
                      x: e.clientX,
                      y: e.clientY,
                      pointX: e.clientX,
                      pointY: e.clientY,
                      active: false,
                      base: selected,
                      items: [],
                      cells: [],
                      pickedKey: '',
                      frame: null,
                    };
                }}
                onPointerMove={(e) => {
                  const d = drag.current;
                  if (!d) return;
                  d.pointX = e.clientX;
                  d.pointY = e.clientY;
                  if (!d.active) {
                    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) <= 5) return;
                    d.active = true;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    // Measure once per drag; reading layout on every move forces a reflow per frame.
                    d.cells = Array.from(
                      e.currentTarget.querySelectorAll<HTMLButtonElement>('.bag-cell'),
                      (el) => ({
                        rect: el.getBoundingClientRect(),
                        column: Number(el.dataset.column),
                        row: Number(el.dataset.row),
                      }),
                    );
                  }
                  if (d.frame === null) d.frame = requestAnimationFrame(() => applyMarquee(d));
                }}
                onPointerUp={(e) => {
                  if (drag.current) flushMarquee(drag.current);
                  if (drag.current?.active) {
                    dispatchSelection({
                      type: 'add',
                      positions: drag.current.items,
                      base: drag.current.base,
                    });
                    suppressClick.current = true;
                    setTimeout(() => {
                      suppressClick.current = false;
                    }, 0);
                  }
                  drag.current = null;
                  hideMarquee();
                  if (e.currentTarget.hasPointerCapture(e.pointerId))
                    e.currentTarget.releasePointerCapture(e.pointerId);
                }}
                onPointerCancel={() => {
                  if (drag.current?.frame != null) cancelAnimationFrame(drag.current.frame);
                  if (drag.current?.active)
                    dispatchSelection({ type: 'cancel-drag', base: drag.current.base });
                  drag.current = null;
                  hideMarquee();
                }}
              >
                <span />
                {letters.split('').map((letter) => (
                  <span
                    className={`grid-label${hovered?.position.column === letters.indexOf(letter) + 1 ? ' is-hovered' : ''}`}
                    key={letter}
                  >
                    {letter}
                  </span>
                ))}
                {rowOrder(eq, side).map((row) => {
                  return (
                    <Fragment key={row}>
                      {rowDividerBefore(eq, side, row) && (
                        <div
                          className="bag-stiffener"
                          role="separator"
                          aria-label={`Jeda antara baris ${eq.rowDividerAfter} dan ${eq.rowDividerAfter! + 1}`}
                        />
                      )}
                      <span
                        className={`grid-label row-number${hovered?.position.row === row ? ' is-hovered' : ''}`}
                      >
                        {row}
                      </span>
                      {Array.from({ length: 8 }, (_, c) => {
                        const p = { side, compartment, column: c + 1, row },
                          key = positionKey(p),
                          age = ageHours(latest.get(key)?.installedAt || null, now),
                          picked = selectedKeys.has(key);
                        return (
                          <button
                            key={c}
                            type="button"
                            className={`bag-cell${age === null ? ' is-empty' : age >= bagAgeScaleDays * 24 ? ' is-old' : ''}`}
                            data-position-key={key}
                            data-column={c + 1}
                            data-row={row}
                            tabIndex={
                              focused
                                ? positionKey(focused) === key
                                  ? 0
                                  : -1
                                : row === rowOrder(eq, side)[0] && c === 0
                                  ? 0
                                  : -1
                            }
                            onKeyDown={(e) => cellKey(e, p)}
                            onFocus={(e) => {
                              if (inputMode.current === 'keyboard') hover(p, e.currentTarget);
                            }}
                            onPointerEnter={(e) => pointerHover(p, e)}
                            onPointerLeave={leaveHover}
                            onBlur={leaveHover}
                            style={{
                              background: bagColor(age),
                              color:
                                age === null
                                  ? 'var(--textSecondary)'
                                  : `var(--data-${dataTextTone(bagColor(age))})`,
                              opacity:
                                bucket === null ||
                                (bucket === 'empty'
                                  ? age === null
                                  : age !== null && ageBucket(age) === bucket)
                                  ? 1
                                  : 0.25,
                            }}
                            aria-pressed={picked}
                            aria-describedby={
                              hovered && positionKey(hovered.position) === key ? tooltipId : undefined
                            }
                            aria-label={`Kolom ${letters[c]}, baris ${row}: ${age === null ? 'belum tercatat' : `${Math.floor(age / 24)} hari`}`}
                            onClick={(event) => toggle(p, event)}
                          >
                            {letters[c]}
                            {row}
                          </button>
                        );
                      })}
                    </Fragment>
                  );
                })}
              </div>
            </div>
            <p className="fine" style={{ marginTop: 18 }}>
              Pilih bag untuk melihat Riwayat koordinat.{' '}
              {writable
                ? 'Gunakan Pilih banyak untuk memilih kompartemen atau area.'
                : 'Klik atau tap posisi untuk membaca riwayat.'}
            </p>
          </section>
          {writable && (
            <BulkSelection
              open={bulkOpen}
              equipment={eq}
              side={side}
              compartment={compartment}
              selected={selected}
              busy={busy}
              onClose={() => setBulkOpen(false)}
              onAdd={(positions) => {
                addPositions(positions);
                anchorSelection.current = null;
              }}
            />
          )}
          <div className="bag-context">
            <Overlay
              open={sheetOpen}
              onClose={() => {
                if (!busy) setSheetOpen(false);
              }}
              title="Pencatatan penggantian"
              kind="sheet"
              anchor={recordButton}
            >
              {' '}
              <section className="installation-form">
                {displayError && (
                  <p className="notice error" role="alert">
                    {displayError}
                  </p>
                )}
                <h2>{writable ? `${selected.length} posisi dipilih` : 'Akses baca'}</h2>
                {writable ? (
                  <>
                    <div className="batch-capacity">
                      <div>
                        <span>Bag dipilih</span>
                        <span>{selected.length} / 500</span>
                      </div>
                      <div className="capacity-track">
                        <span
                          className="hatched"
                          style={{
                            transform: `scaleX(${selected.length / 500})`,
                            background:
                              selected.length >= 450 ? 'var(--secondary-400)' : 'var(--primary-400)',
                          }}
                        />
                      </div>
                    </div>
                    <div className="selection-summary">
                      <div className="selection-summary-head">
                        <p className="fine">
                          {selectedGroups.length} kompartemen · {selected.length} bag
                        </p>
                        <div>
                          <button
                            type="button"
                            className="ghost small"
                            disabled={busy || selection.previous === null}
                            onClick={undoSelection}
                          >
                            Urungkan pilihan terakhir
                          </button>
                          {selected.length > 0 && (
                            <button
                              type="button"
                              className="ghost small"
                              disabled={busy}
                              onClick={clearSelection}
                            >
                              Hapus semua pilihan
                            </button>
                          )}
                        </div>
                      </div>
                      {selectedGroups.map((group) => (
                        <details className="selection-group" key={`${group.side}-${group.compartment}`}>
                          <summary>
                            <span>Komp. {displayCompartment(group, eq)}</span>
                            <strong>{group.positions.length} bag</strong>
                            <Icon name="chevron" />
                          </summary>
                          <div className="selected-list">
                            {group.positions.map((p) => (
                              <button
                                key={positionKey(p)}
                                type="button"
                                disabled={busy}
                                onClick={() => dispatchSelection({ type: 'toggle', position: p })}
                                aria-label={`Hapus ${positionLabel(p, eq)}`}
                              >
                                {letters[p.column - 1]}
                                {p.row} ×
                              </button>
                            ))}
                          </div>
                        </details>
                      ))}
                    </div>
                    {!selected.length && (
                      <p className="fine">
                        Pilih bag di peta atau detail kompartemen. Maksimal 500 posisi per penyimpanan.
                      </p>
                    )}
                    <form className="form-stack" onSubmit={save}>
                      <label>
                        Tanggal & jam pemasangan
                        <DateTimeField
                          type="datetime-local"
                          value={installedAt}
                          onChange={(e) => setInstalledAt(e.target.value)}
                          required
                          min="2000-01-01T00:00"
                          max={wibInput(now + 60000)}
                          disabled={busy}
                        />
                      </label>
                      <label>
                        Brand/Pabrikan
                        <Select
                          searchable={false}
                          aria-label="Brand/Pabrikan"
                          value={brand}
                          onChange={(e) => setBrand(e.target.value as BagBrand | '')}
                          required
                          disabled={busy}
                        >
                          <option value="" disabled>
                            Pilih Brand/Pabrikan
                          </option>
                          {bagBrands.map((name) => (
                            <option key={name} value={name}>
                              {name}
                            </option>
                          ))}
                        </Select>
                      </label>
                      <label>
                        Alasan penggantian / pemasangan awal
                        <Textarea
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                          required
                          maxLength={500}
                          rows={2}
                          disabled={busy}
                          placeholder="Contoh: bag bocor atau pemasangan awal"
                        />
                      </label>
                      <label>
                        Nomor WO (opsional)
                        <Input
                          value={wo}
                          onChange={(e) => setWo(e.target.value)}
                          maxLength={100}
                          disabled={busy}
                        />
                      </label>
                      <Button className="accent" busy={busy} disabled={!selected.length}>
                        {`Simpan ${selected.length} bag`}
                      </Button>
                    </form>
                    <p className="fine" style={{ marginTop: 15, marginBottom: 0 }}>
                      Satu tanggal, Brand/Pabrikan, alasan, dan WO berlaku untuk seluruh posisi. Jika catatan
                      salah, minta admin Bag Filter meninjau pembatalannya.
                    </p>
                  </>
                ) : (
                  <p className="read-only">
                    Anda dapat membaca status dan riwayat equipment. Hak pencatatan diberikan oleh admin
                    sistem.
                  </p>
                )}
              </section>
            </Overlay>
            <section className="panel" id="position-history">
              <p className="eyebrow">Riwayat koordinat</p>
              <h2>{focused ? `Komp. ${positionLabel(focused, eq)}` : 'Pilih satu posisi'}</h2>
              {coordinateHistory}
            </section>
            <section className="panel" id="work-history">
              <div className="section-head">
                <div>
                  <p className="eyebrow">Catatan penggantian</p>
                  <h2 ref={historyHeading} tabIndex={-1}>
                    Riwayat pekerjaan
                  </h2>
                </div>
                <span className="badge">{history.items.length} batch</span>
              </div>
              <label>
                Cari WO, alasan, tanggal, atau koordinat
                <Input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={`Contoh: WO-001, 2026-10-01, atau ${positionLabel({ side: eq.sides[0].name, compartment: 1, column: 1, row: eq.rows }, eq)}`}
                  maxLength={200}
                />
              </label>
              {historyError && (
                <p className="notice error" role="alert">
                  {historyError}{' '}
                  <button className="small secondary" onClick={() => setRevision((v) => v + 1)}>
                    Coba lagi
                  </button>
                </p>
              )}
              {yolo.active && history.items.length > 0 && (
                <YoloBulkBar
                  selectedCount={yoloSelected.size}
                  totalVisible={history.items.length}
                  busy={yoloBusy}
                  onSelectAll={() => setYoloSelected(new Set(history.items.map((b) => b.id)))}
                  onClear={() => setYoloSelected(new Set())}
                  onDelete={() => void startYoloDeleteBatches(Array.from(yoloSelected))}
                />
              )}
              {historyBusy && !history.items.length ? (
                <p className="loading-line">Memuat riwayat…</p>
              ) : !history.items.length ? (
                <p className="empty">
                  {search
                    ? 'Tidak ada pekerjaan sesuai pencarian.'
                    : 'Belum ada pemasangan atau penggantian.'}
                </p>
              ) : (
                <div
                  className="history-list"
                  role="region"
                  aria-label="Daftar riwayat pekerjaan"
                  tabIndex={0}
                >
                  {history.items.map((batch) => (
                    <HistoryItem
                      key={batch.id}
                      batch={batch}
                      eq={eq}
                      cancellable={cancellable}
                      busy={busy || yoloBusy}
                      yoloActive={yolo.active}
                      selected={yoloSelected.has(batch.id)}
                      actions={historyActions}
                    />
                  ))}
                </div>
              )}
              {history.nextCursor && (
                <div className="history-more">
                  <button
                    className="secondary"
                    disabled={historyBusy}
                    onClick={async () => {
                      setHistoryBusy(true);
                      try {
                        const next = await read<Page<Batch>>(
                          `${base}/batches?q=${encodeURIComponent(search)}&cursor=${history.nextCursor}`,
                        );
                        setHistory((old) => ({
                          items: [...old.items, ...next.items],
                          nextCursor: next.nextCursor,
                        }));
                      } catch (e) {
                        setHistoryError((e as Error).message);
                      } finally {
                        setHistoryBusy(false);
                      }
                    }}
                  >
                    Muat 50 batch berikutnya
                  </button>
                </div>
              )}
            </section>
          </div>
        </div>
      </div>
      {writable && selected.length > 0 && <div className="selection-spacer" aria-hidden="true" />}
      <BatchCancellationDialog
        batch={cancelTarget}
        equipment={eq}
        anchor={cancelTrigger}
        onClose={() => setCancelTarget(null)}
        onCancelled={cancelled}
        onConflict={() => {
          void reload().catch(() => setError('Riwayat belum dapat diperbarui. Muat ulang data.'));
        }}
      />
      <Overlay
        open={!!yoloEditBatch}
        onClose={() => !yoloBusy && setYoloEditBatch(null)}
        title="Edit paksa batch (YOLO)"
      >
        {yoloEditBatch && (
          <form
            className="form-stack"
            onSubmit={async (e) => {
              e.preventDefault();
              setYoloBusy(true);
              setYoloEditError('');
              try {
                await yoloFetch(`/bag-filter/api/yolo/batches/${yoloEditBatch.id}`, {
                  method: 'PATCH',
                  body: JSON.stringify({
                    installedAt: wibToIso(yoloEditInstalledAt),
                    wo: yoloEditWo,
                    brand: yoloEditBrand || null,
                    reason: yoloEditReason,
                  }),
                });
                setYoloEditBatch(null);
                setNotice('Batch diperbarui paksa (YOLO).');
                await reload();
              } catch (err) {
                setYoloEditError((err as Error).message);
              } finally {
                setYoloBusy(false);
              }
            }}
          >
            {yoloEditError && (
              <p className="notice error" role="alert">
                {yoloEditError}
              </p>
            )}
            <label>
              Tanggal & jam pemasangan
              <DateTimeField
                type="datetime-local"
                value={yoloEditInstalledAt}
                onChange={(e) => setYoloEditInstalledAt(e.target.value)}
                required
                min="2000-01-01T00:00"
                max={wibInput(now + 60000)}
                disabled={yoloBusy}
              />
            </label>
            <label>
              Brand/Pabrikan
              <Select
                searchable={false}
                value={yoloEditBrand}
                onChange={(e) => setYoloEditBrand(e.target.value as BagBrand | '')}
                disabled={yoloBusy}
              >
                <option value="">Belum tercatat (NULL)</option>
                {bagBrands.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </Select>
            </label>
            <label>
              Alasan penggantian / pemasangan
              <Textarea
                value={yoloEditReason}
                onChange={(e) => setYoloEditReason(e.target.value)}
                required
                maxLength={500}
                rows={2}
                disabled={yoloBusy}
              />
            </label>
            <label>
              Nomor WO
              <Input
                value={yoloEditWo}
                onChange={(e) => setYoloEditWo(e.target.value)}
                maxLength={100}
                disabled={yoloBusy}
              />
            </label>
            <div className="form-actions">
              <Button
                type="button"
                className="secondary"
                disabled={yoloBusy}
                onClick={() => setYoloEditBatch(null)}
              >
                Batal
              </Button>
              <Button type="submit" className="danger" busy={yoloBusy}>
                Simpan paksa (YOLO)
              </Button>
            </div>
          </form>
        )}
      </Overlay>
      <YoloConfirmDialog
        open={!!yoloUncancelBatchTarget}
        onClose={() => !yoloBusy && setYoloUncancelBatchTarget(null)}
        onConfirm={async () => {
          if (!yoloUncancelBatchTarget) return;
          setYoloBusy(true);
          setYoloUncancelError('');
          try {
            await yoloFetch(`/bag-filter/api/yolo/batches/${yoloUncancelBatchTarget.id}/uncancel`, {
              method: 'POST',
              body: JSON.stringify({}),
            });
            setYoloUncancelBatchTarget(null);
            setNotice('Pembatalan batch dicabut dan kembali aktif (YOLO).');
            await reload();
          } catch (err) {
            setYoloUncancelError((err as Error).message);
          } finally {
            setYoloBusy(false);
          }
        }}
        busy={yoloBusy}
        error={yoloUncancelError}
        title="Aktifkan ulang batch yang dibatalkan?"
        description="Catatan pembatalan di batch_cancellations akan dihapus sehingga batch kembali aktif pada peta bag."
        confirmLabel="Aktifkan ulang"
      />
      <YoloConfirmDialog
        open={!!yoloDeleteState}
        onClose={() => !yoloBusy && setYoloDeleteState(null)}
        onConfirm={async () => {
          if (!yoloDeleteState) return;
          setYoloBusy(true);
          setYoloDeleteError('');
          try {
            const res = await yoloFetch<{ deletedCount: number }>('/bag-filter/api/yolo/batches/delete', {
              method: 'POST',
              body: JSON.stringify({ ids: yoloDeleteState.ids }),
            });
            setYoloDeleteState(null);
            setYoloSelected(new Set());
            setNotice(`${res.deletedCount} batch dihapus permanen dan peta bag diperbarui.`);
            await reload();
          } catch (err) {
            setYoloDeleteError((err as Error).message);
          } finally {
            setYoloBusy(false);
          }
        }}
        busy={yoloBusy}
        error={yoloDeleteError}
        title={`Hapus ${yoloDeleteState?.ids.length ?? 0} batch permanen?`}
        description={yoloDeleteState?.preview.summary}
        impacts={yoloDeleteState?.preview.impacts}
        warnings={yoloDeleteState?.preview.warnings}
        requireTyped={requiresTypedYoloConfirmation({
          count: yoloDeleteState?.ids.length,
          heavyCascade: yoloDeleteState?.preview.heavyCascade,
        })}
      />
      {writable && selected.length > 0 && (
        <div
          className="selection-bar"
          role="region"
          aria-label="Pilihan bag"
          hidden={sheetOpen || bulkOpen || !!cancelTarget}
        >
          <strong>{selected.length} posisi dipilih</strong>
          <button type="button" className="ghost" disabled={busy} onClick={clearSelection}>
            Hapus semua pilihan
          </button>
          <button
            type="button"
            data-sheet-trigger
            ref={recordButton}
            disabled={busy}
            onClick={() => {
              leaveHover();
              setSheetOpen(true);
            }}
          >
            Catat penggantian
          </button>
        </div>
      )}
      <div ref={marqueeBox} className="selection-marquee" hidden />
      {hovered &&
        !sheetOpen &&
        !bulkOpen &&
        !cancelTarget &&
        (() => {
          const installed = latest.get(positionKey(hovered.position)),
            hours = ageHours(installed?.installedAt || null, now);
          return (
            <div
              id={tooltipId}
              className="bag-tooltip"
              role="tooltip"
              style={{ left: hovered.x, top: hovered.y }}
            >
              <strong>Komp. {positionLabel(hovered.position, eq)}</strong>
              <small>{hours === null ? 'Belum tercatat' : Math.floor(hours / 24) + ' hari'}</small>
              {installed && (
                <>
                  <small>{formatDate(installed.installedAt)}</small>
                  <small>Brand/Pabrikan: {installed.brand || 'Belum tercatat'}</small>
                </>
              )}
            </div>
          );
        })()}
    </>
  );
}
