'use client';
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Button } from './button';
import { Icon } from './icon';
import { Input } from './fields';
import { Overlay } from './overlay';

export const YOLO_STORAGE_KEY = 'plant-yolo-mode';
const YOLO_CHANGE_EVENT = 'plant-yolo-change';

export type YoloContextValue = {
  eligible: boolean;
  active: boolean;
  setActive: (next: boolean) => void;
  toggle: () => void;
  headers: Record<string, string>;
};

const YoloContext = createContext<YoloContextValue>({
  eligible: false,
  active: false,
  setActive: () => {},
  toggle: () => {},
  headers: {},
});

export function clearYoloMode() {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(YOLO_STORAGE_KEY);
    window.dispatchEvent(new Event(YOLO_CHANGE_EVENT));
  } catch {}
}

function readStoredYolo(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return sessionStorage.getItem(YOLO_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function YoloProvider({ eligible, children }: { eligible: boolean; children: React.ReactNode }) {
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    if (!eligible) {
      setEnabled(false);
      clearYoloMode();
      return;
    }
    const sync = () => setEnabled(readStoredYolo());
    sync();
    window.addEventListener(YOLO_CHANGE_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(YOLO_CHANGE_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, [eligible]);

  const setActive = useCallback(
    (next: boolean) => {
      if (!eligible) return;
      try {
        if (next) sessionStorage.setItem(YOLO_STORAGE_KEY, '1');
        else sessionStorage.removeItem(YOLO_STORAGE_KEY);
      } catch {}
      setEnabled(next);
      window.dispatchEvent(new Event(YOLO_CHANGE_EVENT));
    },
    [eligible],
  );

  const toggle = useCallback(() => {
    setActive(!enabled);
  }, [enabled, setActive]);

  const active = eligible && enabled;
  const headers: Record<string, string> = active ? { 'X-Plant-Yolo': '1' } : {};

  return (
    <YoloContext.Provider value={{ eligible, active, setActive, toggle, headers }}>
      {children}
    </YoloContext.Provider>
  );
}

export const useYoloMode = () => useContext(YoloContext);

export async function yoloFetch<T = Record<string, unknown>>(
  url: string,
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set('X-Plant-Yolo', '1');
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const response = await fetch(url, {
    ...options,
    cache: 'no-store',
    headers,
  });
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    throw new Error(response.ok ? 'Respons tidak valid.' : 'Layanan sementara tidak tersedia. Coba lagi.');
  }
  const data = (await response.json()) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(typeof data.error === 'string' && data.error ? data.error : 'Operasi YOLO gagal.');
  }
  return data as T;
}

export function YoloConfirmDialog({
  open,
  onClose,
  onConfirm,
  busy = false,
  title,
  description,
  impacts = [],
  warnings = [],
  confirmLabel = 'Hapus permanen',
  requireTyped = false,
  forceOption,
  error = '',
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
  busy?: boolean;
  title: string;
  description?: string;
  impacts?: string[];
  warnings?: string[];
  confirmLabel?: string;
  requireTyped?: boolean;
  forceOption?: {
    label: string;
    description?: string;
    checked: boolean;
    onChange: (checked: boolean) => void;
  };
  error?: string;
}) {
  const [typed, setTyped] = useState('');

  useEffect(() => {
    if (!open) setTyped('');
  }, [open]);

  const typedReady = !requireTyped || typed.trim().toUpperCase() === 'YOLO';

  return (
    <Overlay open={open} onClose={() => !busy && onClose()} title={title}>
      <div className="yolo-confirm-body">
        {description && <p>{description}</p>}
        {impacts.length > 0 && (
          <div className="yolo-impact-box">
            <strong>Dampak perubahan:</strong>
            <ul className="yolo-impact-list">
              {impacts.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
          </div>
        )}
        {warnings.map((w, idx) => (
          <p key={idx} className="notice warning" role="alert">
            {w}
          </p>
        ))}
        {forceOption && (
          <label className="yolo-force-check">
            <input
              type="checkbox"
              checked={forceOption.checked}
              disabled={busy}
              onChange={(e) => forceOption.onChange(e.target.checked)}
            />
            <span>
              <strong>{forceOption.label}</strong>
              {forceOption.description && <small>{forceOption.description}</small>}
            </span>
          </label>
        )}
        {requireTyped && (
          <label className="yolo-typed-confirm">
            <span>
              Ketik <strong className="code-text">YOLO</strong> untuk mengonfirmasi aksi permanen ini
            </span>
            <Input
              autoFocus
              value={typed}
              disabled={busy}
              placeholder="YOLO"
              onChange={(e) => setTyped(e.target.value)}
            />
          </label>
        )}
        {error && (
          <p className="notice error" role="alert">
            {error}
          </p>
        )}
        <div className="form-actions">
          <Button type="button" className="secondary" disabled={busy} onClick={onClose}>
            Batal
          </Button>
          <Button
            type="button"
            className="danger"
            busy={busy}
            disabled={!typedReady || busy}
            onClick={() => void onConfirm()}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </Overlay>
  );
}

export function YoloBulkBar({
  selectedCount,
  totalVisible,
  onSelectAll,
  onClear,
  onDelete,
  deleteLabel,
  busy = false,
  extraActions,
}: {
  selectedCount: number;
  totalVisible: number;
  onSelectAll?: () => void;
  onClear: () => void;
  onDelete?: () => void;
  deleteLabel?: string;
  busy?: boolean;
  extraActions?: React.ReactNode;
}) {
  if (selectedCount === 0 && totalVisible === 0) return null;
  return (
    <div className="yolo-bulk-bar" role="region" aria-label="Aksi massal YOLO-MODE">
      <div className="yolo-bulk-info">
        <span className="yolo-badge-pill">
          <Icon name="bolt" />
          YOLO
        </span>
        <strong>{selectedCount} dipilih</strong>
        {onSelectAll && totalVisible > 0 && selectedCount < totalVisible && (
          <button type="button" className="ghost small" disabled={busy} onClick={onSelectAll}>
            Pilih semua di halaman ({totalVisible})
          </button>
        )}
        {selectedCount > 0 && (
          <button type="button" className="ghost small" disabled={busy} onClick={onClear}>
            Batal pilih
          </button>
        )}
      </div>
      <div className="yolo-bulk-actions">
        {extraActions}
        {onDelete && selectedCount > 0 && (
          <Button type="button" className="danger small" busy={busy} onClick={onDelete}>
            <Icon name="trash" />
            {deleteLabel || `Hapus terpilih (${selectedCount})`}
          </Button>
        )}
      </div>
    </div>
  );
}
