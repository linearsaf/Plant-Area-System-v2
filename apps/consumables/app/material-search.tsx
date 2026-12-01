'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { Icon } from '@plant/ui';
import { decimalUnits, formatQuantity, type MaterialSearchResult } from '@plant/contracts';
import { stockApi } from './r22-api';

export type MaterialSearchMode = 'consume' | 'return' | 'catalog';

function ownStockUnits(m: MaterialSearchResult): bigint {
  if (!m.inventoryId || !m.inventoryActive || !m.initialized) return 0n;
  try {
    return decimalUnits(m.quantity, true);
  } catch {
    return 0n;
  }
}

type OptionAvailability =
  | { selectable: true; badge?: string; badgeTone?: 'orange' | 'neutral' }
  | { selectable: false; reason: string };

function evaluateOption(m: MaterialSearchResult, mode: MaterialSearchMode): OptionAvailability {
  if (mode === 'catalog') return { selectable: true };

  const ownUnits = ownStockUnits(m);

  if (!m.inventoryId)
    return { selectable: false, reason: mode === 'consume' ? 'Stok nol' : 'Belum di stok R22' };
  if (!m.inventoryActive) return { selectable: false, reason: 'Nonaktif' };
  if (!m.initialized) return { selectable: false, reason: 'Belum dihitung' };

  if (mode === 'consume') {
    if (ownUnits <= 0n) return { selectable: false, reason: 'Stok nol' };
    return { selectable: true };
  }

  return {
    selectable: true,
    ...(ownUnits <= 0n ? { badge: 'Stok nol', badgeTone: 'orange' as const } : {}),
  };
}

export function MaterialSearch({
  catalog = false,
  mode,
  onSelect,
  onCreateMaster,
}: {
  catalog?: boolean;
  mode?: MaterialSearchMode;
  onSelect: (m: MaterialSearchResult) => void;
  onCreateMaster?: (query: string) => void;
}) {
  const effectiveMode: MaterialSearchMode = mode ?? (catalog ? 'catalog' : 'return');
  const useCatalog = catalog || effectiveMode === 'catalog';
  const [query, setQuery] = useState(''),
    [settledQuery, setSettledQuery] = useState(''),
    [items, setItems] = useState<MaterialSearchResult[]>([]),
    [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [active, setActive] = useState(0);
  const id = useId(),
    container = useRef<HTMLDivElement>(null),
    input = useRef<HTMLInputElement>(null),
    chooseRef = useRef(onSelect);
  chooseRef.current = onSelect;
  const choose = (m: MaterialSearchResult) => {
    if (!evaluateOption(m, effectiveMode).selectable) return;
    setOpen(false);
    setQuery('');
    setSettledQuery('');
    setItems([]);
    chooseRef.current(m);
  };
  useEffect(() => {
    const dismiss = (e: PointerEvent) => {
      if (!container.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, []);
  useEffect(() => {
    const c = new AbortController();
    const trimmed = query.trim();
    if (!trimmed) {
      setItems([]);
      setSettledQuery('');
      setBusy(false);
      return;
    }
    const timer = setTimeout(() => {
      setBusy(true);
      setError('');
      stockApi(`/${useCatalog ? 'catalog-search' : 'search'}?` + new URLSearchParams({ q: query }), {
        signal: c.signal,
      })
        .then((d) => {
          if (c.signal.aborted) return;
          const nextItems = d.items as MaterialSearchResult[];
          const exact = nextItems.find(
            (m: MaterialSearchResult) => m.mmid.toLowerCase() === trimmed.toLowerCase(),
          );
          if (exact && evaluateOption(exact, effectiveMode).selectable) {
            setOpen(false);
            setQuery('');
            setSettledQuery('');
            setItems([]);
            chooseRef.current(exact);
            return;
          }
          setItems(nextItems);
          setSettledQuery(trimmed);
          const firstSelectable = nextItems.findIndex((m) => evaluateOption(m, effectiveMode).selectable);
          setActive(firstSelectable >= 0 ? firstSelectable : 0);
          setOpen(true);
          requestAnimationFrame(() => {
            const box = container.current;
            if (!box) return;
            const rect = box.getBoundingClientRect();
            if (rect.bottom > window.innerHeight - 200) {
              box.scrollIntoView({
                block: 'start',
                behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
              });
            }
          });
        })
        .catch((e) => {
          if (!c.signal.aborted) setError(e.message);
        })
        .finally(() => {
          if (!c.signal.aborted) setBusy(false);
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      c.abort();
    };
  }, [query, useCatalog, effectiveMode]);

  const moveActive = (delta: 1 | -1) => {
    if (!items.length) return;
    setActive((prev) => {
      for (let step = 1; step <= items.length; step++) {
        const idx = (prev + delta * step + items.length) % items.length;
        if (evaluateOption(items[idx], effectiveMode).selectable) return idx;
      }
      return (prev + delta + items.length) % items.length;
    });
  };

  return (
    <div className="r22-search" ref={container}>
      <label htmlFor={id}>
        Cari material
        <small>MMID, nama, alias, atau deskripsi</small>
      </label>
      <div className="r22-search-field">
        <Icon name="search" />
        <input
          id={id}
          ref={input}
          type="text"
          value={query}
          placeholder="Contoh: baut M16 atau MMID"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open && !!query.trim()}
          aria-controls={id + '-options'}
          aria-activedescendant={open && items.length ? `${id}-${active}` : undefined}
          onFocus={() => {
            if (items.length && query.trim()) setOpen(true);
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              if (open) {
                setOpen(false);
                e.preventDefault();
              } else if (query) {
                setQuery('');
                setSettledQuery('');
                setItems([]);
                e.preventDefault();
              }
            }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setOpen(true);
              moveActive(e.key === 'ArrowDown' ? 1 : -1);
            }
            if (e.key === 'Enter') {
              e.preventDefault();
              if (open && items[active] && evaluateOption(items[active], effectiveMode).selectable) {
                choose(items[active]);
              }
            }
          }}
        />
        {query && (
          <button
            type="button"
            className="r22-search-clear"
            aria-label="Hapus pencarian material"
            onClick={() => {
              setQuery('');
              setSettledQuery('');
              setItems([]);
              setOpen(false);
              input.current?.focus();
            }}
          >
            <Icon name="x" />
          </button>
        )}
      </div>
      {busy && <small role="status">Mencari material…</small>}
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      {open && query.trim() && (items.length > 0 || (!busy && settledQuery === query.trim())) && (
        <div
          id={id + '-options'}
          role="listbox"
          aria-label="Hasil pencarian material"
          className="r22-search-options"
        >
          {!busy && !items.length ? (
            useCatalog && onCreateMaster ? (
              <div className="r22-search-empty-action">
                <p className="empty">Material tidak ditemukan pada master.</p>
                <button
                  type="button"
                  className="button primary small"
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => {
                    const q = query.trim();
                    setOpen(false);
                    setQuery('');
                    setSettledQuery('');
                    setItems([]);
                    onCreateMaster(q);
                  }}
                >
                  + Tambah master baru{query.trim() ? ` “${query.trim()}”` : ''}
                </button>
              </div>
            ) : (
              <p className="empty">Material tidak ditemukan pada {useCatalog ? 'master' : 'stok R22'}.</p>
            )
          ) : (
            items.map((m, i) => {
              const state = evaluateOption(m, effectiveMode);
              const disabled = !state.selectable;
              const titleText = m.commonName || m.description;
              const showDesc = Boolean(m.commonName && m.commonName !== m.description);
              return (
                <div
                  role="option"
                  id={`${id}-${i}`}
                  tabIndex={-1}
                  aria-selected={i === active && !disabled}
                  aria-disabled={disabled ? 'true' : undefined}
                  className={`${i === active && !disabled ? 'highlight' : ''} ${disabled ? 'is-unavailable' : ''}`.trim()}
                  key={m.id}
                  onPointerMove={() => {
                    if (!disabled) setActive(i);
                  }}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    if (!disabled) choose(m);
                  }}
                >
                  <div className="r22-search-option-top">
                    <strong>
                      <span className="code-text">{m.mmid}</span> · {titleText}
                    </strong>
                    {!state.selectable ? (
                      <span
                        className={`badge ${state.reason === 'Stok nol' || state.reason === 'Belum dihitung' ? 'orange' : 'neutral'}`}
                      >
                        {state.reason}
                      </span>
                    ) : state.badge ? (
                      <span className={`badge ${state.badgeTone || 'neutral'}`}>{state.badge}</span>
                    ) : null}
                  </div>
                  {showDesc && <small>{m.description}</small>}
                  <span>
                    {m.inventoryId
                      ? m.initialized
                        ? `Stok: ${formatQuantity(m.quantity)} ${m.unit}`
                        : 'Belum dihitung'
                      : useCatalog
                        ? 'Baru di stok R22'
                        : 'Belum terdaftar di stok R22'}
                    {disabled ? ' · Tidak dapat dipilih' : ''}
                  </span>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
