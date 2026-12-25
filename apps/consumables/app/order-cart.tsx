'use client';
import { useEffect, useMemo, useRef, useState, useId } from 'react';
import {
  TableSkeleton,
  EmptyState,
  Button,
  Icon,
  Input,
  Overlay,
  Toast,
  useConfirmation,
  cartKey,
  cartLineKey,
  readCart,
  writeCart,
  removeCart,
  emptyCart,
  type CartDraft,
} from '@plant/ui';
import {
  canConsume,
  normalizeHec,
  HEC_PATTERN,
  formatMaterialDisplay,
  formatQuantity,
  decimalUnits,
  decimalString,
  localDecimal,
  validateStockQuantity,
  type Identity,
  type MaterialSearchResult,
  type StockLineConflict,
  type DocumentResult,
} from '@plant/contracts';
import { useCartFeedback } from './use-cart-feedback';
import { MaterialSearch } from './material-search';
import { QuantityDialog } from './quantity-dialog';
import { stockApi, StockApiError } from './r22-api';

function formatInputQuantity(canonical: string) {
  return canonical.replace(/\.?0+$/, '').replace('.', ',');
}

type LineCheck = {
  valid: boolean;
  canonical: string | null;
  error: string;
  immediateError: boolean;
  projected: string | null;
  projectedZero: boolean;
};

function validateCartLine(line: CartDraft['lines'][number], type: 'consume' | 'return'): LineCheck {
  const raw = line.quantity.trim();
  if (!raw) {
    return {
      valid: false,
      canonical: null,
      error: 'Jumlah wajib diisi.',
      immediateError: false,
      projected: null,
      projectedZero: false,
    };
  }
  const normalized = localDecimal(raw);
  let canonical: string;
  try {
    canonical = validateStockQuantity(normalized, line.material.decimalAllowed);
  } catch (e) {
    const message = (e as Error).message;
    const isHard =
      !line.material.decimalAllowed && /^\d+\.\d+$/.test(normalized) ? true : /^0+(\.0+)?$/.test(normalized);
    return {
      valid: false,
      canonical: null,
      error: message,
      immediateError: isHard,
      projected: null,
      projectedZero: false,
    };
  }
  if (!line.material.initialized || !line.material.inventoryActive) {
    return {
      valid: false,
      canonical: null,
      error: 'Stok belum siap digunakan. Hubungi admin.',
      immediateError: true,
      projected: null,
      projectedZero: false,
    };
  }
  const stockUnits = decimalUnits(line.material.quantity, true);
  const reqUnits = decimalUnits(canonical);
  if (type === 'consume' && reqUnits > stockUnits) {
    return {
      valid: false,
      canonical: null,
      error: `Melebihi stok tersedia (${formatQuantity(line.material.quantity)} ${line.material.unit}).`,
      immediateError: true,
      projected: null,
      projectedZero: false,
    };
  }
  const nextUnits = type === 'consume' ? stockUnits - reqUnits : stockUnits + reqUnits;
  return {
    valid: true,
    canonical,
    error: '',
    immediateError: false,
    projected: decimalString(nextUnits),
    projectedZero: nextUnits === 0n,
  };
}

function focusField(elementId: string) {
  requestAnimationFrame(() => {
    const el = document.getElementById(elementId) as HTMLElement | null;
    if (!el) return;
    const behavior: ScrollBehavior = matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 'instant'
      : 'smooth';
    el.scrollIntoView({ block: 'center', behavior });
    el.focus({ preventScroll: true });
  });
}

type PendingOrderConfirm = {
  hec: string;
  wo: string;
  note: string;
  sourceRef: string;
  requesterName: string;
  requesterNik: string;
  onbehalf: boolean;
  body: {
    hec: string;
    wo: string;
    note: string;
    sourceRef?: string;
    requester?: { name: string; nik: string };
    lines: { materialId: string; quantity: string }[];
  };
  lines: {
    lineKey: string;
    material: MaterialSearchResult;
    quantity: string;
    projected: string;
    projectedZero: boolean;
  }[];
};

export function OrderCart({ identity, type }: { identity: Identity; type: 'consume' | 'return' }) {
  const [draft, setDraft] = useState<CartDraft>(() => emptyCart(type)),
    [loaded, setLoaded] = useState('');
  const [error, setError] = useState(''),
    [errorKind, setErrorKind] = useState<'validation' | 'server' | ''>(''),
    [busy, setBusy] = useState(false),
    [conflicts, setConflicts] = useState<StockLineConflict[]>([]),
    [success, setSuccess] = useState<DocumentResult | null>(null),
    [message, setMessage] = useState(''),
    [pendingConfirm, setPendingConfirm] = useState<PendingOrderConfirm | null>(null);
  const [selected, setSelected] = useState<MaterialSearchResult | null>(null),
    [suggestions, setSuggestions] = useState<string[]>([]),
    [touchedHec, setTouchedHec] = useState(false),
    [touchedRequester, setTouchedRequester] = useState(false),
    [touchedLines, setTouchedLines] = useState<Record<string, boolean>>({}),
    [submitted, setSubmitted] = useState(false);
  const feedback = useCartFeedback(draft, setDraft, setMessage);
  const confirm = useConfirmation(),
    formId = useId(),
    suggestionId = `${formId}-hec-list`,
    prefill = useRef('');
  const storageKey = cartKey(identity.id, type);
  const canOnbehalf = canConsume(identity, 'onbehalf');

  useEffect(() => {
    if (!storageKey) {
      setLoaded('');
      return;
    }
    setDraft(readCart(storageKey));
    setLoaded(storageKey);
    setConflicts([]);
    setSuccess(null);
    setPendingConfirm(null);
    setError('');
    setErrorKind('');
    setTouchedHec(false);
    setTouchedRequester(false);
    setTouchedLines({});
    setSubmitted(false);
  }, [storageKey, identity.id]);

  useEffect(() => {
    if (storageKey && loaded === storageKey && !success) writeCart(storageKey, draft);
  }, [storageKey, loaded, draft, success]);

  useEffect(() => {
    if (loaded !== storageKey || prefill.current === storageKey) return;
    const p = new URLSearchParams(window.location.search);
    const id = p.get('material');
    if (!id) return;
    prefill.current = storageKey;
    stockApi('/materials/' + encodeURIComponent(id))
      .then((d) => {
        if (d.stock) {
          setSelected(d.stock);
        } else {
          setError('Material belum terdaftar di stok R22.');
          setErrorKind('server');
        }
      })
      .catch((e) => {
        setError(e.message);
        setErrorKind('server');
      });
  }, [loaded, storageKey]);

  useEffect(() => {
    const c = new AbortController();
    const timer = setTimeout(() => {
      stockApi('/hec-suggestions?q=' + encodeURIComponent(draft.hec), { signal: c.signal })
        .then((d) => setSuggestions(d.items))
        .catch(() => setSuggestions([]));
    }, 200);
    return () => {
      clearTimeout(timer);
      c.abort();
    };
  }, [draft.hec]);

  const update = (patch: Partial<CartDraft>) => {
    setDraft((v) => ({ ...v, ...patch }));
    setError('');
    setErrorKind('');
  };

  const add = (m: MaterialSearchResult, q: string) => {
    const entryKey = m.id;
    setDraft((v) => {
      const existing = v.lines.find((l) => cartLineKey(l) === entryKey);
      if (!existing && v.lines.length >= 50) {
        throw Error('Maksimal 50 baris stok dalam satu order.');
      }
      let prevUnits = 0n;
      if (existing) {
        try {
          prevUnits = decimalUnits(localDecimal(existing.quantity));
        } catch {
          prevUnits = 0n;
        }
      }
      const nextQuantity = formatInputQuantity(decimalString(prevUnits + decimalUnits(q)));
      const nextLines = existing
        ? v.lines.map((l) => (cartLineKey(l) === entryKey ? { material: m, quantity: nextQuantity } : l))
        : [...v.lines, { material: m, quantity: nextQuantity }];
      return { ...v, lines: nextLines };
    });
    setConflicts((prev) => prev.filter((c) => c.materialId !== entryKey));
    setError('');
    setErrorKind('');
    feedback.added(entryKey);
    setMessage(`${formatMaterialDisplay(m).title} ditambahkan`);
  };

  const title = type === 'consume' ? 'Consume Order' : 'Return Order';
  const actorLabel = type === 'return' ? 'Pengembali' : 'Peminta';

  const normalizedHec = normalizeHec(draft.hec);
  const hecError = !draft.hec.trim()
    ? 'HAC/SAC wajib diisi dengan format XXX-XXX, contoh 452-BU1.'
    : !HEC_PATTERN.test(normalizedHec)
      ? 'Format HAC/SAC harus XXX-XXX, contoh 452-BU1.'
      : '';
  const showHecError = (touchedHec || submitted) && !!hecError;

  const requesterError =
    canOnbehalf && draft.onbehalf && !draft.requesterName.trim()
      ? `Nama ${actorLabel.toLowerCase()} wajib diisi saat mencatat untuk pengguna lain.`
      : '';
  const showRequesterError = (touchedRequester || submitted) && !!requesterError;

  const self = canOnbehalf && draft.onbehalf ? draft.requesterName.trim() : identity.name;
  const lineChecks = draft.lines.map((l) => validateCartLine(l, type));
  const invalidLineCount = lineChecks.filter((c) => !c.valid).length;
  const conflictCount = conflicts.length;
  const lineIssueCount = Math.max(invalidLineCount, conflictCount);

  const checklistItems = [
    {
      key: 'hec',
      label: 'HAC/SAC (format XXX-XXX)',
      done: !hecError,
      warn: showHecError,
    },
    {
      key: 'actor',
      label: actorLabel,
      done: !requesterError && Boolean(self),
      warn: showRequesterError,
    },
    {
      key: 'lines',
      label: lineIssueCount > 0 ? `${lineIssueCount} material perlu diperbaiki` : 'Minimal 1 material',
      done: draft.lines.length > 0 && lineIssueCount === 0,
      warn: lineIssueCount > 0,
    },
  ];
  const allReady = checklistItems.every((item) => item.done);

  let readiness: { text: string; tone: 'ready' | 'warn' | 'muted' } = {
    text: 'Siap disimpan',
    tone: 'ready',
  };
  if (!draft.lines.length) {
    readiness = { text: 'Tambahkan minimal 1 material', tone: 'muted' };
  } else if (lineIssueCount > 0) {
    readiness = { text: `${lineIssueCount} item perlu diperbaiki`, tone: 'warn' };
  } else if (hecError) {
    readiness = { text: 'Isi HAC/SAC (format XXX-XXX)', tone: 'warn' };
  } else if (requesterError) {
    readiness = { text: `Isi nama ${actorLabel.toLowerCase()}`, tone: 'warn' };
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || loaded !== storageKey) return;
    setSubmitted(true);
    if (hecError) {
      setError(hecError);
      setErrorKind('validation');
      focusField(`${formId}-hec`);
      return;
    }
    if (requesterError) {
      setError(requesterError);
      setErrorKind('validation');
      focusField(`${formId}-requester`);
      return;
    }
    if (!draft.lines.length || draft.lines.length > 50) {
      setError('Pilih 1–50 baris stok dalam satu order.');
      setErrorKind('validation');
      return;
    }
    const badIndex = lineChecks.findIndex((c) => !c.valid);
    if (badIndex >= 0) {
      const badLine = draft.lines[badIndex];
      const badCheck = lineChecks[badIndex];
      setError(`Periksa baris ${badIndex + 1} (${badLine.material.mmid}): ${badCheck.error}`);
      setErrorKind('validation');
      focusField(`${formId}-qty-${cartLineKey(badLine)}`);
      return;
    }
    setError('');
    setErrorKind('');
    const body = {
      hec: normalizedHec,
      wo: draft.wo.trim(),
      note: draft.note.trim(),
      ...(type === 'return' ? { sourceRef: draft.sourceRef.trim() } : {}),
      ...(canOnbehalf && draft.onbehalf
        ? { requester: { name: draft.requesterName.trim(), nik: draft.requesterNik.trim() } }
        : {}),
      lines: draft.lines.map((l, i) => ({
        materialId: l.material.id,
        quantity: lineChecks[i].canonical!,
      })),
    };
    const confirmLines = draft.lines.map((l, i) => ({
      lineKey: cartLineKey(l),
      material: l.material,
      quantity: lineChecks[i].canonical!,
      projected: lineChecks[i].projected!,
      projectedZero: lineChecks[i].projectedZero,
    }));
    setPendingConfirm({
      hec: normalizedHec,
      wo: draft.wo.trim(),
      note: draft.note.trim(),
      sourceRef: draft.sourceRef.trim(),
      requesterName: self,
      requesterNik: canOnbehalf && draft.onbehalf ? draft.requesterNik.trim() : '',
      onbehalf: canOnbehalf && draft.onbehalf,
      body,
      lines: confirmLines,
    });
  }

  async function finalizeOrder() {
    if (!pendingConfirm || busy || loaded !== storageKey) return;
    try {
      const fingerprint = JSON.stringify(pendingConfirm.body),
        key = draft.pending?.fingerprint === fingerprint ? draft.pending.key : crypto.randomUUID();
      const next = { ...draft, hec: pendingConfirm.hec, pending: { fingerprint, key } };
      setDraft(next);
      writeCart(storageKey, next);
      setBusy(true);
      setError('');
      setErrorKind('');
      setConflicts([]);
      const result = await stockApi(type === 'consume' ? '/consume-orders' : '/return-orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify(pendingConfirm.body),
      });
      setPendingConfirm(null);
      feedback.clear();
      setSuccess(result);
      removeCart(storageKey);
      setDraft(emptyCart(type));
      setTouchedHec(false);
      setTouchedRequester(false);
      setTouchedLines({});
      setSubmitted(false);
    } catch (e) {
      setPendingConfirm(null);
      if (e instanceof StockApiError && e.lines.length) {
        setConflicts(e.lines);
        setDraft((v) => ({
          ...v,
          lines: v.lines.map((l) => {
            const c = (e as StockApiError).lines.find((item) => item.materialId === l.material.id);
            return c ? { ...l, material: { ...l.material, quantity: c.available } } : l;
          }),
        }));
        const firstConflict = e.lines[0];
        focusField(`${formId}-qty-${firstConflict.materialId}`);
      }
      setError((e as Error).message);
      setErrorKind('server');
    } finally {
      setBusy(false);
    }
  }

  if (success)
    return (
      <section className="panel r22-success" role="status">
        <span className="badge">Dokumen final</span>
        <h2>{title} tersimpan</h2>
        <p className="display-lg">{success.document.number}</p>
        <p>
          {success.lines.length} item · HAC/SAC {success.document.hec} · {success.document.requesterName}
        </p>
        <div className="form-actions">
          <a className="button primary" href={`/consumables/documents/${success.document.id}`}>
            Buka bukti transaksi
          </a>
          <Button
            className="secondary"
            onClick={() => {
              setSuccess(null);
              setDraft(emptyCart(type));
              setError('');
              setErrorKind('');
            }}
          >
            Buat order baru
          </Button>
        </div>
      </section>
    );
  if (loaded !== storageKey)
    return (
      <section className="panel" role="status">
        <TableSkeleton rows={3} />
      </section>
    );

  return (
    <>
      {error && (
        <div className="notice error r22-order-alert" role="alert">
          <span>{error}</span>
          {errorKind === 'server' && (
            <Button type="button" className="secondary small" onClick={() => window.location.reload()}>
              Perbarui data
            </Button>
          )}
        </div>
      )}
      <form noValidate onSubmit={handleSubmit} className="r22-order-layout">
        <div className="r22-order-main">
          <section className="panel r22-order-info">
            <div className="section-head">
              <div>
                <h2>Informasi {title}</h2>
              </div>
              <span className={`badge ${type === 'consume' ? 'orange' : 'success'} r22-flow-badge`}>
                <Icon name="arrow" className={`r22-flow-icon ${type === 'consume' ? 'is-out' : 'is-in'}`} />
                {type === 'consume' ? 'Stok keluar' : 'Stok masuk'}
              </span>
            </div>
            <fieldset disabled={busy || loaded !== storageKey} className="r22-fieldset">
              <div className="form-grid r22-order-grid">
                <div className="r22-field">
                  <label htmlFor={`${formId}-hec`}>
                    <span>HAC/SAC / Lokasi fungsional</span>
                  </label>
                  <small id={`${formId}-hec-hint`} className="r22-field-hint">
                    Format XXX-XXX (452-BU1)
                  </small>
                  <Input
                    id={`${formId}-hec`}
                    required
                    maxLength={30}
                    value={draft.hec}
                    list={suggestionId}
                    aria-invalid={showHecError ? 'true' : 'false'}
                    aria-describedby={
                      showHecError ? `${formId}-hec-hint ${formId}-hec-err` : `${formId}-hec-hint`
                    }
                    onChange={(e) => update({ hec: e.target.value })}
                    onBlur={() => {
                      setTouchedHec(true);
                      update({ hec: normalizeHec(draft.hec) });
                    }}
                    placeholder="Contoh: 452-BU1"
                  />
                  {showHecError && (
                    <p id={`${formId}-hec-err`} className="r22-field-error">
                      {hecError}
                    </p>
                  )}
                  <datalist id={suggestionId}>
                    {suggestions.map((v) => (
                      <option key={v} value={v} />
                    ))}
                  </datalist>
                </div>
                <div className="r22-field">
                  <label htmlFor={`${formId}-wo`}>Nomor WO (opsional)</label>
                  <small className="r22-field-hint">Kosongkan bila tanpa WO</small>
                  <Input
                    id={`${formId}-wo`}
                    value={draft.wo}
                    maxLength={100}
                    aria-invalid="false"
                    onChange={(e) => update({ wo: e.target.value })}
                    placeholder="Contoh: WO-2026-001"
                  />
                </div>
                {type === 'return' && (
                  <div className="r22-field r22-span-all">
                    <label htmlFor={`${formId}-source`}>No. Consume Order asal (opsional)</label>
                    <Input
                      id={`${formId}-source`}
                      value={draft.sourceRef}
                      maxLength={100}
                      aria-invalid="false"
                      onChange={(e) => update({ sourceRef: e.target.value })}
                      placeholder="Contoh: R22-CO-2026-000163"
                    />
                  </div>
                )}
                <div className="r22-field r22-span-all">
                  <label htmlFor={`${formId}-note`}>Keterangan / deskripsi pekerjaan (opsional)</label>
                  <Input
                    id={`${formId}-note`}
                    value={draft.note}
                    maxLength={500}
                    aria-invalid="false"
                    onChange={(e) => update({ note: e.target.value })}
                    placeholder="Contoh: penggantian bearing atau keperluan kerja"
                  />
                </div>
              </div>
              <div className="r22-requester-bar">
                {canOnbehalf && (
                  <label className="inline r22-onbehalf">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={!draft.onbehalf}
                      onChange={(e) => {
                        update({ onbehalf: !e.target.checked });
                        if (e.target.checked) setTouchedRequester(false);
                      }}
                    />
                    Catat untuk diri sendiri
                  </label>
                )}
                {!(canOnbehalf && draft.onbehalf) && (
                  <p className="fine">
                    Dicatat sebagai: <strong>{identity.name}</strong> · Mandiri
                  </p>
                )}
              </div>
              {canOnbehalf && draft.onbehalf && (
                <div className="form-grid r22-onbehalf-fields">
                  <div className="r22-field">
                    <label htmlFor={`${formId}-requester`}>
                      <span>{type === 'return' ? 'Nama pengembali' : 'Nama peminta'}</span>
                    </label>
                    <Input
                      id={`${formId}-requester`}
                      required
                      maxLength={100}
                      value={draft.requesterName}
                      aria-invalid={showRequesterError ? 'true' : 'false'}
                      aria-describedby={showRequesterError ? `${formId}-requester-err` : undefined}
                      onChange={(e) => update({ requesterName: e.target.value })}
                      onBlur={() => setTouchedRequester(true)}
                    />
                    {showRequesterError && (
                      <p id={`${formId}-requester-err`} className="r22-field-error">
                        {requesterError}
                      </p>
                    )}
                  </div>
                  <div className="r22-field">
                    <label htmlFor={`${formId}-nik`}>NIK / Badge (opsional)</label>
                    <Input
                      id={`${formId}-nik`}
                      maxLength={30}
                      value={draft.requesterNik}
                      aria-invalid="false"
                      onChange={(e) => update({ requesterNik: e.target.value })}
                    />
                  </div>
                </div>
              )}
            </fieldset>
          </section>

          <section className="panel">
            <MaterialSearch
              mode={type}
              onSelect={(m) => {
                const candidateKey = m.id;
                if (draft.lines.length >= 50 && !draft.lines.some((l) => cartLineKey(l) === candidateKey)) {
                  setError('Maksimal 50 baris stok dalam satu order.');
                  setErrorKind('validation');
                  return;
                }
                setSelected(m);
              }}
            />
            <div className="section-title r22-cart-title">
              <h2>
                Keranjang <span className="badge neutral">{draft.lines.length} item</span>
              </h2>
              {!!draft.lines.length && (
                <Button
                  type="button"
                  className="secondary small"
                  disabled={busy}
                  onClick={async () => {
                    if (
                      await confirm('Kosongkan seluruh item dalam keranjang ini?', {
                        title: 'Kosongkan keranjang',
                        confirmLabel: 'Kosongkan',
                        variant: 'danger',
                      })
                    ) {
                      feedback.clear();
                      setConflicts([]);
                      setTouchedLines({});
                      update({ lines: [] });
                    }
                  }}
                >
                  Kosongkan
                </Button>
              )}
            </div>
            <div className="r22-cart-table" role="table" aria-label="Keranjang order">
              <div className="r22-cart-head" role="row">
                <span role="columnheader">No.</span>
                <span role="columnheader">Material</span>
                <span role="columnheader">Jumlah</span>
                <span role="columnheader">Satuan</span>
                <span role="columnheader">Aksi</span>
              </div>
              {!draft.lines.length ? (
                <div className="r22-table-empty" role="row">
                  <div role="cell">
                    <EmptyState
                      title="Keranjang masih kosong"
                      description="Cari material, tentukan jumlah, lalu tambahkan ke order."
                    />
                  </div>
                </div>
              ) : (
                draft.lines.map((l, i) => {
                  const rowKey = cartLineKey(l);
                  const problem = conflicts.find((c) => c.materialId === l.material.id);
                  const check = lineChecks[i];
                  const showLineError = Boolean(
                    problem || (check.error && (submitted || touchedLines[rowKey] || check.immediateError)),
                  );
                  const lineErrorText = problem
                    ? `${problem.error}${problem.error.includes('Tersedia') || problem.error.includes('mencukupi') ? '' : ` Tersedia: ${formatQuantity(problem.available)} ${l.material.unit}`}`
                    : check.error;
                  const errId = `${formId}-qty-err-${rowKey}`;
                  const display = formatMaterialDisplay(l.material);
                  return (
                    <div
                      data-cart-material={rowKey}
                      className={`r22-cart-row ${showLineError ? 'has-error' : ''} ${feedback.highlight === rowKey ? 'is-new' : ''}`}
                      role="row"
                      key={rowKey}
                    >
                      <span className="r22-line-no" role="cell">
                        {i + 1}
                      </span>
                      <div className="r22-cart-material" role="cell">
                        <strong>{display.title}</strong>
                        <small>
                          <span className="code-text">{l.material.mmid}</span>
                          {display.spec ? ` · ${display.spec}` : ''}
                        </small>
                        <small
                          className={`r22-stock-preview-line ${check.projectedZero ? 'r22-qty-zero' : ''}`}
                        >
                          Stok R22: {formatQuantity(l.material.quantity)} {l.material.unit}
                          {check.projected !== null && (
                            <>
                              {' '}
                              →{' '}
                              <strong>
                                {formatQuantity(check.projected)} {l.material.unit}
                              </strong>
                            </>
                          )}
                        </small>
                        {showLineError && (
                          <p id={errId} className="r22-field-error">
                            {lineErrorText}
                          </p>
                        )}
                      </div>
                      <label className="r22-line-quantity" role="cell">
                        <span className="sr-only">Jumlah {l.material.mmid}</span>
                        <Input
                          id={`${formId}-qty-${rowKey}`}
                          disabled={busy}
                          inputMode={l.material.decimalAllowed ? 'decimal' : 'numeric'}
                          value={l.quantity}
                          aria-invalid={showLineError ? 'true' : 'false'}
                          aria-describedby={showLineError ? errId : undefined}
                          onBlur={() => setTouchedLines((prev) => ({ ...prev, [rowKey]: true }))}
                          onChange={(e) => {
                            const val = e.target.value;
                            setConflicts((prev) => prev.filter((c) => c.materialId !== rowKey));
                            setError('');
                            setErrorKind('');
                            setDraft((v) => ({
                              ...v,
                              lines: v.lines.map((row, j) => (j === i ? { ...row, quantity: val } : row)),
                            }));
                          }}
                        />
                      </label>
                      <span className="r22-cart-unit" role="cell">
                        {l.material.unit}
                      </span>
                      <div className="r22-cart-action" role="cell">
                        <Button
                          type="button"
                          className="secondary small"
                          aria-label={`Hapus ${l.material.mmid}`}
                          disabled={busy}
                          onClick={() => {
                            setConflicts((prev) => prev.filter((c) => c.materialId !== rowKey));
                            feedback.remove(i);
                          }}
                        >
                          Hapus
                        </Button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </div>

        <aside className="panel r22-cart-summary">
          <p className="r22-sticky-context">
            <strong>{draft.lines.length} item</strong>
            <span className={readiness.tone === 'warn' ? 'r22-readiness-warn' : ''}>
              {readiness.tone === 'ready'
                ? `HAC/SAC ${normalizedHec}`
                : readiness.tone === 'warn'
                  ? readiness.text
                  : normalizedHec || 'HAC/SAC belum diisi'}
            </span>
          </p>
          <h2>Ringkasan order</h2>
          <dl>
            <dt>Jumlah item</dt>
            <dd>{draft.lines.length} item</dd>
            <dt>HAC/SAC</dt>
            <dd className="code-text">{normalizedHec || 'Belum diisi'}</dd>
            <dt>{actorLabel}</dt>
            <dd>{self || 'Belum diisi'}</dd>
          </dl>
          <div className="r22-checklist-block">
            <span className={`r22-checklist-title${allReady ? ' is-ready' : ''}`}>
              {allReady ? 'Siap disimpan' : 'Kelengkapan order'}
            </span>
            <ul className="r22-checklist" aria-label="Kelengkapan syarat order">
              {checklistItems.map((item) => (
                <li key={item.key} className={item.done ? 'is-done' : item.warn ? 'is-warn' : 'is-pending'}>
                  <span className="r22-check-mark" aria-hidden="true">
                    {item.done ? <Icon name="check" /> : <span className="r22-check-dot" />}
                  </span>
                  <span>{item.label}</span>
                </li>
              ))}
            </ul>
          </div>
          <Button className="primary" busy={busy} disabled={!draft.lines.length || loaded !== storageKey}>
            Simpan order
          </Button>
          <p className="r22-summary-note">
            <Icon name="info" />
            <span>
              {type === 'consume'
                ? 'Order langsung final setelah konfirmasi. Stok diperiksa kembali saat disimpan dan tidak dicadangkan sebelumnya.'
                : 'Pengembalian langsung final setelah konfirmasi dan otomatis menambah saldo stok R22.'}
            </span>
          </p>
        </aside>
      </form>

      <QuantityDialog
        material={selected}
        onClose={() => setSelected(null)}
        consume={type === 'consume'}
        already={selected ? draft.lines.find((l) => cartLineKey(l) === selected.id)?.quantity || '0' : '0'}
        onAdd={add}
      />

      <Overlay
        open={!!pendingConfirm}
        onClose={() => {
          if (!busy) setPendingConfirm(null);
        }}
        title={`Konfirmasi ${title}`}
      >
        {pendingConfirm && (
          <div className="r22-confirm-dialog">
            <p className="r22-confirm-lead">
              {title} · HAC/SAC <strong className="code-text">{pendingConfirm.hec}</strong> ·{' '}
              {pendingConfirm.lines.length} item
            </p>
            <dl className="r22-confirm-meta">
              <div>
                <dt>Nomor WO</dt>
                <dd>{pendingConfirm.wo || 'Tanpa WO'}</dd>
              </div>
              <div>
                <dt>{actorLabel}</dt>
                <dd>
                  {pendingConfirm.requesterName}
                  {pendingConfirm.requesterNik ? ` (${pendingConfirm.requesterNik})` : ''}
                  {pendingConfirm.onbehalf ? ' · Atas nama' : ' · Mandiri'}
                </dd>
              </div>
              {type === 'return' && pendingConfirm.sourceRef && (
                <div>
                  <dt>No. Consume Order asal</dt>
                  <dd className="code-text">{pendingConfirm.sourceRef}</dd>
                </div>
              )}
              {pendingConfirm.note && (
                <div className="r22-span-all">
                  <dt>Keterangan</dt>
                  <dd>{pendingConfirm.note}</dd>
                </div>
              )}
            </dl>
            <div className="r22-confirm-section">
              <h3>Daftar material ({pendingConfirm.lines.length})</h3>
              <ul className="r22-confirm-lines">
                {pendingConfirm.lines.map((line) => (
                  <li key={line.lineKey} className="r22-confirm-line">
                    <div className="r22-confirm-line-info">
                      <strong>{formatMaterialDisplay(line.material).title}</strong>
                      <small className="code-text">{line.material.mmid}</small>
                    </div>
                    <div className="r22-confirm-line-qty">
                      <strong>
                        {type === 'consume' ? '−' : '+'}
                        {formatQuantity(line.quantity)} {line.material.unit}
                      </strong>
                      <small className={line.projectedZero ? 'r22-qty-zero' : ''}>
                        Stok: {formatQuantity(line.material.quantity)} → {formatQuantity(line.projected)}{' '}
                        {line.material.unit}
                      </small>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
            <p className="fine">
              {type === 'consume'
                ? 'Consume Order langsung final. Jumlah di atas akan mengurangi stok R22.'
                : 'Return Order langsung final. Jumlah di atas akan menambah stok R22.'}
            </p>
            <div className="form-actions r22-confirm-actions">
              <Button
                type="button"
                className="secondary"
                autoFocus
                disabled={busy}
                onClick={() => setPendingConfirm(null)}
              >
                Batal
              </Button>
              <Button type="button" className="primary" busy={busy} onClick={finalizeOrder}>
                Finalisasi {type === 'consume' ? 'Pemakaian' : 'Pengembalian'}
              </Button>
            </div>
          </div>
        )}
      </Overlay>

      <Toast message={message} onDismiss={feedback.dismiss} action={feedback.action} />
    </>
  );
}
