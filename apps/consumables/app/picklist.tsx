'use client';
import { useEffect, useId, useRef, useState } from 'react';
import {
  TableSkeleton,
  EmptyState,
  Button,
  Icon,
  Input,
  Select,
  Textarea,
  useConfirmation,
  Toast,
  cartKey,
  cartLineKey,
  emptyCart,
  readCart,
  writeCart,
  removeCart,
  type CartDraft,
} from '@plant/ui';
import {
  allowsDecimals,
  costCenterLabel,
  decimalUnits,
  decimalString,
  formatMaterialDisplay,
  formatQuantity,
  localDecimal,
  R22_COST_CENTERS,
  R22_RETAIL_UNIT_CHIPS,
  R22_RETAIL_UNIT_PRESETS,
  R22_SAP_UNIT_CHIPS,
  R22_SAP_UNIT_PRESETS,
  sapToR22,
  standardUnitFactor,
  validateStockQuantity,
  type Identity,
  type MaterialSearchResult,
  type DocumentResult,
  type StockLineConflict,
} from '@plant/contracts';
import { useCartFeedback } from './use-cart-feedback';
import { MaterialSearch } from './material-search';
import { QuickMasterSheet } from './quick-master-sheet';
import { stockApi, StockApiError } from './r22-api';

const PICKLIST_OVERRIDE_CHIPS = R22_SAP_UNIT_CHIPS.slice(0, 7);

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

function evaluateLine(line: CartDraft['lines'][number]): {
  quantity: string | null;
  error: string;
  effectiveSapUnit: string;
  effectiveR22Unit: string;
  effectivePackSize: string | null;
  changesMasterUnit: boolean;
} {
  const m = line.material;
  const qtyText = localDecimal(line.quantity);
  if (line.mode === 'base') {
    if (!qtyText)
      return {
        quantity: null,
        error: '',
        effectiveSapUnit: m.unit,
        effectiveR22Unit: m.unit,
        effectivePackSize: null,
        changesMasterUnit: false,
      };
    try {
      return {
        quantity: validateStockQuantity(qtyText, m.decimalAllowed),
        error: '',
        effectiveSapUnit: m.unit,
        effectiveR22Unit: m.unit,
        effectivePackSize: null,
        changesMasterUnit: false,
      };
    } catch (e) {
      return {
        quantity: null,
        error: (e as Error).message,
        effectiveSapUnit: m.unit,
        effectiveR22Unit: m.unit,
        effectivePackSize: null,
        changesMasterUnit: false,
      };
    }
  }

  if (line.mode === 'custom') {
    const customUnit = (line.sapUnit ?? '').trim();
    const effectiveR22Unit = (!m.unitLocked ? (line.r22Unit ?? m.unit) : m.unit).trim();
    const changesMasterUnit = !m.unitLocked && Boolean(effectiveR22Unit && effectiveR22Unit !== m.unit);
    const customPackText = localDecimal(line.packSize ?? '');
    if (!customUnit)
      return {
        quantity: null,
        error: 'Isi satuan kemasan SAP.',
        effectiveSapUnit: customUnit,
        effectiveR22Unit: effectiveR22Unit || m.unit,
        effectivePackSize: null,
        changesMasterUnit,
      };
    if (!effectiveR22Unit)
      return {
        quantity: null,
        error: 'Isi satuan ecer R22.',
        effectiveSapUnit: customUnit,
        effectiveR22Unit: m.unit,
        effectivePackSize: null,
        changesMasterUnit: false,
      };
    if (!customPackText)
      return {
        quantity: null,
        error: 'Isi faktor konversi kemasan.',
        effectiveSapUnit: customUnit,
        effectiveR22Unit,
        effectivePackSize: null,
        changesMasterUnit,
      };
    let normalizedPack = '';
    try {
      const unitsPerPack = decimalUnits(customPackText);
      if (unitsPerPack <= 0n) throw Error('Konversi harus lebih besar dari nol.');
      normalizedPack = decimalString(unitsPerPack);
    } catch (e) {
      return {
        quantity: null,
        error: (e as Error).message,
        effectiveSapUnit: customUnit,
        effectiveR22Unit,
        effectivePackSize: null,
        changesMasterUnit,
      };
    }
    if (!qtyText)
      return {
        quantity: null,
        error: '',
        effectiveSapUnit: customUnit,
        effectiveR22Unit,
        effectivePackSize: normalizedPack,
        changesMasterUnit,
      };
    try {
      const effectiveDecimalAllowed = changesMasterUnit ? allowsDecimals(effectiveR22Unit) : m.decimalAllowed;
      return {
        quantity: sapToR22(qtyText, {
          unit: effectiveR22Unit,
          sapUnit: customUnit,
          packSize: normalizedPack,
          decimalAllowed: effectiveDecimalAllowed,
        }),
        error: '',
        effectiveSapUnit: customUnit,
        effectiveR22Unit,
        effectivePackSize: normalizedPack,
        changesMasterUnit,
      };
    } catch (e) {
      return {
        quantity: null,
        error: (e as Error).message,
        effectiveSapUnit: customUnit,
        effectiveR22Unit,
        effectivePackSize: normalizedPack,
        changesMasterUnit,
      };
    }
  }

  if (!m.conversionReviewed) {
    return {
      quantity: null,
      error: 'Konversi master belum ditinjau. Pilih Kemasan lain atau Satuan R22.',
      effectiveSapUnit: m.sapUnit,
      effectiveR22Unit: m.unit,
      effectivePackSize: m.packSize,
      changesMasterUnit: false,
    };
  }
  const masterPack =
    m.packSize ?? (m.sapUnit.trim().toUpperCase() === m.unit.trim().toUpperCase() ? '1' : null);
  if (!masterPack) {
    return {
      quantity: null,
      error: 'Konversi SAP belum diatur. Pilih Kemasan lain atau Satuan R22.',
      effectiveSapUnit: m.sapUnit,
      effectiveR22Unit: m.unit,
      effectivePackSize: null,
      changesMasterUnit: false,
    };
  }
  if (!qtyText)
    return {
      quantity: null,
      error: '',
      effectiveSapUnit: m.sapUnit,
      effectiveR22Unit: m.unit,
      effectivePackSize: masterPack,
      changesMasterUnit: false,
    };
  try {
    return {
      quantity: sapToR22(qtyText, m),
      error: '',
      effectiveSapUnit: m.sapUnit,
      effectiveR22Unit: m.unit,
      effectivePackSize: masterPack,
      changesMasterUnit: false,
    };
  } catch (e) {
    return {
      quantity: null,
      error: (e as Error).message,
      effectiveSapUnit: m.sapUnit,
      effectiveR22Unit: m.unit,
      effectivePackSize: masterPack,
      changesMasterUnit: false,
    };
  }
}
export function Picklist({ identity }: { identity: Identity }) {
  const [draft, setDraft] = useState<CartDraft>(emptyCart),
    [loaded, setLoaded] = useState('');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [conflicts, setConflicts] = useState<StockLineConflict[]>([]),
    [success, setSuccess] = useState<DocumentResult | null>(null),
    [focus, setFocus] = useState(''),
    [touchedWo, setTouchedWo] = useState(false),
    [touchedCostCenter, setTouchedCostCenter] = useState(false),
    [submitted, setSubmitted] = useState(false),
    [quickMaster, setQuickMaster] = useState<{ open: boolean; query: string }>({ open: false, query: '' });
  const feedback = useCartFeedback(draft, setDraft, setMessage);
  const confirm = useConfirmation(),
    formId = useId(),
    prefill = useRef(''),
    autoFilledFactors = useRef<Record<string, string | null>>({}),
    key = cartKey(identity.id, 'picklist');
  const update = (patch: Partial<CartDraft>) => {
    setDraft((v) => ({ ...v, ...patch }));
    setError('');
  };
  useEffect(() => {
    if (!key) return;
    setDraft(readCart(key));
    setLoaded(key);
    setSuccess(null);
    setConflicts([]);
    setError('');
    setTouchedWo(false);
    setTouchedCostCenter(false);
    setSubmitted(false);
  }, [key]);
  useEffect(() => {
    if (key && loaded === key && !success) writeCart(key, draft);
  }, [key, loaded, draft, success]);
  const add = (material: MaterialSearchResult) => {
    if (draft.lines.some((l) => l.material.id === material.id)) {
      setFocus(material.id);
      return;
    }
    if (draft.lines.length >= 100) {
      setError('Maksimal 100 material dalam satu picklist.');
      return;
    }
    const masterConvertible =
      material.conversionReviewed &&
      Boolean(
        material.packSize || material.sapUnit.trim().toUpperCase() === material.unit.trim().toUpperCase(),
      );
    const suggested = !masterConvertible ? standardUnitFactor(material.sapUnit, material.unit) : null;
    if (suggested) autoFilledFactors.current[material.id] = suggested;
    setDraft((v) => ({
      ...v,
      lines: [
        ...v.lines,
        masterConvertible
          ? { material, quantity: '', mode: 'sap' }
          : {
              material,
              quantity: '',
              mode: 'custom',
              sapUnit: material.sapUnit || '',
              r22Unit: material.unit || '',
              packSize: suggested || '',
            },
      ],
    }));
    setFocus(material.id);
    feedback.added(cartLineKey({ material }));
    setMessage(`${formatMaterialDisplay(material).title} ditambahkan`);
  };
  useEffect(() => {
    if (!focus) return;
    document.querySelector<HTMLInputElement>(`[data-r22-quantity="${focus}"]`)?.focus();
    setFocus('');
  }, [draft.lines.length, focus]);
  useEffect(() => {
    if (loaded !== key || prefill.current === key) return;
    const id = new URLSearchParams(window.location.search).get('material');
    if (!id) return;
    prefill.current = key;
    stockApi('/materials/' + encodeURIComponent(id))
      .then((d) => {
        const stock = d.stock;
        add(
          stock || {
            ...d.material,
            inventoryId: null,
            rack: '',
            quantity: '0.000000',
            initialized: false,
            inventoryActive: false,
          },
        );
      })
      .catch((e) => setError(e.message));
  }, [loaded, key]);
  const woError = !draft.wo.trim() ? 'Nomor WO wajib diisi.' : '';
  const costCenterError = !draft.costCenter.trim() ? 'Cost Center wajib diisi.' : '';
  const showWoError = (touchedWo || submitted) && !!woError;
  const showCostCenterError = (touchedCostCenter || submitted) && !!costCenterError;
  const hasCustomCostCenter = Boolean(
    draft.costCenter.trim() && !R22_COST_CENTERS.some((cc) => cc.code === draft.costCenter.trim()),
  );
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || loaded !== key) return;
    setSubmitted(true);
    if (woError || costCenterError) {
      const firstErr = woError || costCenterError;
      const firstId = woError ? `${formId}-wo` : `${formId}-cost-center`;
      setError(firstErr);
      const target = document.getElementById(firstId);
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target?.focus();
      return;
    }
    try {
      if (!draft.lines.length || draft.lines.length > 100) throw Error('Pilih 1–100 material unik.');
      const body = {
        wo: draft.wo.trim(),
        woDescription: draft.note.trim(),
        functionalLocation: draft.functionalLocation.trim(),
        costCenter: draft.costCenter.trim(),
        ...(draft.requiredDate ? { requiredDate: draft.requiredDate } : {}),
        lines: draft.lines.map((l, i) => {
          const evaluated = evaluateLine(l);
          if (!evaluated.quantity) {
            throw Error(`Baris ${i + 1}: ${evaluated.error || 'periksa jumlah dan konversi.'}`);
          }
          if (l.material.inventoryId && (!l.material.initialized || !l.material.inventoryActive))
            throw Error(`Baris ${i + 1}: stok belum dihitung atau nonaktif. Hubungi admin.`);
          return {
            materialId: l.material.id,
            ...(l.mode === 'base'
              ? { quantity: evaluated.quantity, materialVersion: l.material.version }
              : l.mode === 'custom'
                ? {
                    sapQuantity: decimalString(decimalUnits(localDecimal(l.quantity))),
                    materialVersion: l.material.version,
                    sapUnit: evaluated.effectiveSapUnit,
                    packSize: evaluated.effectivePackSize!,
                    ...(evaluated.changesMasterUnit ? { r22Unit: evaluated.effectiveR22Unit } : {}),
                  }
                : {
                    sapQuantity: decimalString(decimalUnits(localDecimal(l.quantity))),
                    materialVersion: l.material.version,
                  }),
          };
        }),
      };
      if (
        !(await confirm(
          `Terima picklist WO ${body.wo} · Cost Center ${costCenterLabel(body.costCenter)} · ${body.lines.length} item ke stok R22?`,
          {
            title: 'Konfirmasi Penerimaan Picklist',
            confirmLabel: 'Terima ke Stok R22',
            variant: 'primary',
          },
        ))
      )
        return;
      const fingerprint = JSON.stringify(body),
        id = draft.pending?.fingerprint === fingerprint ? draft.pending.key : crypto.randomUUID(),
        next = { ...draft, pending: { fingerprint, key: id } };
      setDraft(next);
      writeCart(key, next);
      setBusy(true);
      setError('');
      setConflicts([]);
      const result = await stockApi('/picklist-receipts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': id },
        body: JSON.stringify(body),
      });
      feedback.clear();
      setSuccess(result);
      removeCart(key);
      setDraft(emptyCart());
      setTouchedWo(false);
      setTouchedCostCenter(false);
      setSubmitted(false);
    } catch (e) {
      setError((e as Error).message);
      if (e instanceof StockApiError) setConflicts(e.lines);
    } finally {
      setBusy(false);
    }
  }
  if (success)
    return (
      <section className="panel r22-success" role="status">
        <span className="badge">Picklist diterima</span>
        <h2>Penerimaan Picklist tersimpan</h2>
        <p className="display-lg">{success.document.number}</p>
        <p>
          {success.lines.length} item · WO <span className="code-text">{success.document.wo}</span> · Cost
          Center {costCenterLabel(success.document.costCenter)}
        </p>
        <div className="form-actions">
          <a className="button primary" href={`/consumables/documents/${success.document.id}`}>
            Buka bukti transaksi
          </a>
          <Button
            className="secondary"
            onClick={() => {
              setSuccess(null);
              setDraft(emptyCart());
            }}
          >
            Terima picklist baru
          </Button>
        </div>
      </section>
    );
  if (loaded !== key)
    return (
      <section className="panel" role="status">
        <TableSkeleton rows={3} />
      </section>
    );
  return (
    <>
      <form noValidate onSubmit={submit} className="r22-picklist">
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
        {error && (
          <p className="notice error" role="alert">
            {error}
          </p>
        )}
        <section className="panel">
          <div className="section-head">
            <div>
              <h2>Informasi picklist</h2>
            </div>
            <span className="badge success r22-flow-badge">
              <Icon name="arrow" className="r22-flow-icon is-in" />
              Stok masuk
            </span>
          </div>
          <fieldset className="r22-fieldset" disabled={busy || loaded !== key}>
            <div className="form-grid">
              <div className="r22-field">
                <label htmlFor={`${formId}-wo`}>
                  <span>Nomor WO</span>
                </label>
                <Input
                  id={`${formId}-wo`}
                  required
                  maxLength={100}
                  value={draft.wo}
                  aria-invalid={showWoError ? 'true' : 'false'}
                  aria-describedby={showWoError ? `${formId}-wo-err` : undefined}
                  onBlur={() => setTouchedWo(true)}
                  onChange={(e) => update({ wo: e.target.value })}
                  placeholder="Contoh: WO-2026-001"
                />
                {showWoError && (
                  <p id={`${formId}-wo-err`} className="r22-field-error">
                    {woError}
                  </p>
                )}
              </div>
              <div className="r22-field">
                <label htmlFor={`${formId}-cost-center`}>
                  <span>Cost Center</span>
                </label>
                <Select
                  id={`${formId}-cost-center`}
                  searchable
                  searchPlaceholder="Cari kode atau nama Cost Center…"
                  required
                  value={draft.costCenter}
                  aria-invalid={showCostCenterError ? 'true' : 'false'}
                  aria-describedby={showCostCenterError ? `${formId}-cost-center-err` : undefined}
                  onBlur={() => setTouchedCostCenter(true)}
                  onChange={(e) => {
                    setTouchedCostCenter(true);
                    update({ costCenter: e.target.value });
                  }}
                >
                  <option value="" disabled>
                    Pilih Cost Center
                  </option>
                  {hasCustomCostCenter && (
                    <option value={draft.costCenter.trim()}>{draft.costCenter.trim()}</option>
                  )}
                  {R22_COST_CENTERS.map((cc) => (
                    <option key={cc.code} value={cc.code}>
                      {cc.code} · {cc.description}
                    </option>
                  ))}
                </Select>
                {showCostCenterError && (
                  <p id={`${formId}-cost-center-err`} className="r22-field-error">
                    {costCenterError}
                  </p>
                )}
              </div>
              <div className="r22-field">
                <label htmlFor={`${formId}-date`}>Tanggal kebutuhan (opsional)</label>
                <Input
                  id={`${formId}-date`}
                  type="date"
                  value={draft.requiredDate}
                  onChange={(e) => update({ requiredDate: e.target.value })}
                />
              </div>
              <div className="r22-field">
                <label htmlFor={`${formId}-floc`}>Lokasi fungsional (opsional)</label>
                <Input
                  id={`${formId}-floc`}
                  maxLength={100}
                  value={draft.functionalLocation}
                  onChange={(e) => update({ functionalLocation: e.target.value })}
                  placeholder="Contoh: TQ.452-BU1 - deskripsi equipment"
                />
              </div>
              <div className="r22-field r22-span-all">
                <label htmlFor={`${formId}-note`}>Keterangan pekerjaan (opsional)</label>
                <Textarea
                  id={`${formId}-note`}
                  maxLength={500}
                  value={draft.note}
                  onChange={(e) => update({ note: e.target.value })}
                  placeholder="Contoh: penggantian bearing atau keperluan kerja"
                />
              </div>
            </div>
          </fieldset>
        </section>
        <section className="panel">
          <MaterialSearch
            catalog
            onSelect={add}
            onCreateMaster={(q) => setQuickMaster({ open: true, query: q })}
          />
          <div className="section-title r22-cart-title r22-picklist-search-bar">
            <div>
              <h2>
                Material picklist <span className="badge neutral">{draft.lines.length} item</span>
              </h2>
              <small>Jumlah SAP dikonversi ke satuan terkecil R22</small>
            </div>
            <Button
              type="button"
              className="secondary small"
              disabled={busy}
              onClick={() => setQuickMaster({ open: true, query: '' })}
            >
              + Material master baru
            </Button>
          </div>
          <div className="r22-picklist-table" role="table" aria-label="Material penerimaan picklist">
            <div className="r22-cart-head" role="row">
              <span role="columnheader">No.</span>
              <span role="columnheader">Material</span>
              <span role="columnheader">Jumlah diminta</span>
              <span role="columnheader">Satuan input</span>
              <span role="columnheader">Jumlah R22</span>
              <span role="columnheader">Aksi</span>
            </div>
            {!draft.lines.length && (
              <div className="r22-table-empty" role="row">
                <div role="cell">
                  <EmptyState
                    title="Picklist masih kosong"
                    description="Cari master material untuk menambahkan baris penerimaan."
                  />
                </div>
              </div>
            )}
            {draft.lines.map((l, i) => {
              const evaluated = evaluateLine(l),
                result = evaluated.quantity,
                m = l.material,
                mode = l.mode || 'sap',
                isCustom = mode === 'custom',
                inputUnitLabel =
                  mode === 'base' ? m.unit : isCustom ? (l.sapUnit || '').trim() || 'SAP' : m.sapUnit,
                problem = conflicts.find((c) => c.materialId === m.id);
              const updateCustomUnits = (nextSap: string, nextR22: string) => {
                const currentPack = (l.packSize || '').trim();
                const targetR22 = !m.unitLocked ? nextR22 : m.unit;
                const suggested = standardUnitFactor(nextSap, targetR22);
                const prevAuto = autoFilledFactors.current[m.id] ?? null;
                let nextPack = l.packSize || '';
                if (suggested && (!currentPack || currentPack === prevAuto)) {
                  nextPack = suggested;
                  autoFilledFactors.current[m.id] = suggested;
                } else if (
                  nextSap.trim() &&
                  targetR22.trim() &&
                  nextSap.trim().toUpperCase() === targetR22.trim().toUpperCase() &&
                  currentPack === prevAuto
                ) {
                  nextPack = '';
                  autoFilledFactors.current[m.id] = null;
                }
                update({
                  lines: draft.lines.map((v, j) =>
                    i === j
                      ? {
                          ...v,
                          sapUnit: nextSap,
                          ...(!m.unitLocked ? { r22Unit: nextR22 } : {}),
                          packSize: nextPack,
                        }
                      : v,
                  ),
                });
              };
              return (
                <div
                  data-cart-material={cartLineKey(l)}
                  className={`r22-cart-row ${isCustom ? 'has-override' : ''} ${problem ? 'has-error' : ''} ${feedback.highlight === cartLineKey(l) ? 'is-new' : ''}`}
                  role="row"
                  key={cartLineKey(l)}
                >
                  <span className="r22-line-no" role="cell">
                    {i + 1}
                  </span>
                  <div className="r22-picklist-material" role="cell">
                    {(() => {
                      const display = formatMaterialDisplay(m);
                      return (
                        <>
                          <strong>{display.title}</strong>
                          <small className="r22-picklist-description">
                            <span className="code-text">{m.mmid}</span>
                            {display.spec ? ` · ${display.spec}` : ''}
                          </small>
                        </>
                      );
                    })()}
                    <div className="r22-picklist-meta">
                      {isCustom ? (
                        <small>
                          <span className="badge neutral">Konversi khusus</span>{' '}
                          {evaluated.effectivePackSize
                            ? `1 ${evaluated.effectiveSapUnit} = ${formatQuantity(evaluated.effectivePackSize)} ${evaluated.effectiveR22Unit}`
                            : `${(l.sapUnit || '').trim() || 'Kemasan'} → ${evaluated.effectiveR22Unit}`}
                        </small>
                      ) : (
                        <small>
                          {m.packSize
                            ? `1 ${m.sapUnit} = ${formatQuantity(m.packSize)} ${m.unit}`
                            : m.sapUnit.toUpperCase() === m.unit.toUpperCase()
                              ? `1 ${m.sapUnit} = 1 ${m.unit}`
                              : 'Konversi master belum diatur'}
                        </small>
                      )}
                      {!m.inventoryId ? (
                        <span className="badge neutral">Akan didaftarkan ke stok R22</span>
                      ) : !m.initialized ? (
                        <span className="error-text">Belum dihitung, hubungi admin</span>
                      ) : (
                        <small>
                          Stok R22: {formatQuantity(m.quantity)} {m.unit}
                        </small>
                      )}
                    </div>
                    {problem && (
                      <p className="error-text" role="alert">
                        {problem.error}
                      </p>
                    )}
                  </div>
                  <div className="r22-picklist-quantity" role="cell">
                    <label className="r22-line-quantity">
                      <span className="r22-picklist-field-label" aria-hidden="true">
                        Jumlah diminta
                      </span>
                      <span className="sr-only">Jumlah diminta {m.mmid}</span>
                      <span className="r22-picklist-quantity-control">
                        <Input
                          required
                          data-r22-quantity={m.id}
                          value={l.quantity}
                          disabled={busy}
                          inputMode={mode === 'base' && !m.decimalAllowed ? 'numeric' : 'decimal'}
                          onChange={(e) =>
                            update({
                              lines: draft.lines.map((v, j) =>
                                i === j ? { ...v, quantity: e.target.value } : v,
                              ),
                            })
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              document.querySelector<HTMLInputElement>('.r22-search input')?.focus();
                            }
                          }}
                        />
                        <span className="r22-picklist-quantity-unit">{inputUnitLabel}</span>
                      </span>
                    </label>
                  </div>
                  <div className="r22-picklist-unit" role="cell">
                    <label>
                      <span className="r22-picklist-field-label" aria-hidden="true">
                        Satuan input
                      </span>
                      <span className="sr-only">Mode input {m.mmid}</span>
                      <Select
                        searchable={false}
                        value={mode}
                        disabled={busy}
                        onChange={(e) => {
                          const nextMode = e.target.value as 'base' | 'sap' | 'custom';
                          update({
                            lines: draft.lines.map((v, j) => {
                              if (i !== j) return v;
                              if (nextMode === 'custom') {
                                const seedSapUnit = v.sapUnit || m.sapUnit || '';
                                const seedR22Unit = !m.unitLocked ? (v.r22Unit ?? m.unit) : m.unit;
                                const suggested = standardUnitFactor(seedSapUnit, seedR22Unit);
                                const seedPack = v.packSize || editableDecimal(m.packSize) || suggested || '';
                                if (!v.packSize && !m.packSize && suggested) {
                                  autoFilledFactors.current[m.id] = suggested;
                                }
                                return {
                                  ...v,
                                  mode: 'custom',
                                  sapUnit: seedSapUnit,
                                  ...(!m.unitLocked ? { r22Unit: seedR22Unit } : {}),
                                  packSize: seedPack,
                                  quantity: v.mode === 'base' ? '' : v.quantity,
                                };
                              }
                              return {
                                ...v,
                                mode: nextMode,
                                quantity: nextMode === 'base' || v.mode === 'base' ? '' : v.quantity,
                              };
                            }),
                          });
                        }}
                      >
                        <option value="sap">SAP · {m.sapUnit}</option>
                        <option value="custom">Kemasan lain…</option>
                        <option value="base">R22 · {m.unit}</option>
                      </Select>
                    </label>
                  </div>
                  {isCustom && (
                    <div className="r22-picklist-override" role="cell">
                      <div className="r22-picklist-override-grid">
                        <div className="r22-field">
                          <label htmlFor={`${formId}-override-unit-${m.id}`}>
                            Kemasan SAP (dari warehouse)
                          </label>
                          <Input
                            id={`${formId}-override-unit-${m.id}`}
                            list={`${formId}-sap-units`}
                            maxLength={30}
                            disabled={busy}
                            value={l.sapUnit || ''}
                            onChange={(e) =>
                              updateCustomUnits(
                                e.target.value,
                                !m.unitLocked ? (l.r22Unit ?? m.unit) : m.unit,
                              )
                            }
                            placeholder="BOX, DUS, LUSIN, BAL…"
                          />
                          <div
                            className="r22-unit-presets"
                            role="group"
                            aria-label={`Preset kemasan ${m.mmid}`}
                          >
                            {PICKLIST_OVERRIDE_CHIPS.map((code) => (
                              <button
                                key={code}
                                type="button"
                                className="r22-unit-chip"
                                disabled={busy}
                                aria-pressed={(l.sapUnit || '').trim().toUpperCase() === code}
                                onClick={() =>
                                  updateCustomUnits(code, !m.unitLocked ? (l.r22Unit ?? m.unit) : m.unit)
                                }
                              >
                                {code}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div className="r22-field">
                          <label htmlFor={`${formId}-override-r22-${m.id}`}>Satuan ecer R22</label>
                          {!m.unitLocked ? (
                            <>
                              <Input
                                id={`${formId}-override-r22-${m.id}`}
                                list={`${formId}-r22-units`}
                                maxLength={30}
                                disabled={busy}
                                value={l.r22Unit ?? m.unit}
                                onChange={(e) => updateCustomUnits(l.sapUnit || '', e.target.value)}
                                placeholder="EA, PCS, KALENG, KG…"
                              />
                              <div
                                className="r22-unit-presets"
                                role="group"
                                aria-label={`Preset satuan R22 ${m.mmid}`}
                              >
                                {R22_RETAIL_UNIT_CHIPS.map((code) => (
                                  <button
                                    key={code}
                                    type="button"
                                    className="r22-unit-chip"
                                    disabled={busy}
                                    aria-pressed={(l.r22Unit ?? m.unit).trim().toUpperCase() === code}
                                    onClick={() => updateCustomUnits(l.sapUnit || '', code)}
                                  >
                                    {code}
                                  </button>
                                ))}
                              </div>
                            </>
                          ) : (
                            <>
                              <div className="r22-locked-unit">
                                <strong>{m.unit}</strong>
                                <span className="badge neutral">Terkunci</span>
                              </div>
                              <small className="muted">
                                Sudah ada transaksi; hanya kemasan SAP & isi per kemasan yang dapat diubah.
                              </small>
                            </>
                          )}
                        </div>
                        <div className="r22-picklist-override-equation">
                          <label htmlFor={`${formId}-override-pack-${m.id}`}>Konversi kemasan</label>
                          <div className="r22-conversion-equation">
                            <span className="r22-conversion-token">
                              1 {(l.sapUnit || '').trim() || 'SAP'}
                            </span>
                            <span className="r22-conversion-eq" aria-hidden="true">
                              =
                            </span>
                            <Input
                              id={`${formId}-override-pack-${m.id}`}
                              inputMode="decimal"
                              disabled={busy}
                              value={l.packSize || ''}
                              onChange={(e) => {
                                autoFilledFactors.current[m.id] = null;
                                update({
                                  lines: draft.lines.map((v, j) =>
                                    i === j ? { ...v, packSize: e.target.value } : v,
                                  ),
                                });
                              }}
                              placeholder="Mis. 12 atau 1000"
                            />
                            <span className="r22-conversion-token">{evaluated.effectiveR22Unit}</span>
                          </div>
                        </div>
                      </div>
                      <small className="muted">
                        {evaluated.changesMasterUnit
                          ? `Satuan R22 (${evaluated.effectiveR22Unit}) dan konversi ini akan ditetapkan pada master material saat Picklist diterima.`
                          : 'Berlaku hanya untuk penerimaan picklist ini (tidak mengubah master material).'}
                      </small>
                    </div>
                  )}
                  <div className="r22-conversion-output" role="cell">
                    <span className="r22-picklist-field-label">Jumlah R22</span>
                    <span className="r22-picklist-result">
                      <strong>{result ? formatQuantity(result) : 'Belum dihitung'}</strong>
                      {result && <span>{evaluated.effectiveR22Unit}</span>}
                    </span>
                    {result && mode !== 'base' && evaluated.effectivePackSize && (
                      <small className="muted">
                        {formatQuantity(decimalString(decimalUnits(localDecimal(l.quantity))))}{' '}
                        {evaluated.effectiveSapUnit} × {formatQuantity(evaluated.effectivePackSize)}
                      </small>
                    )}
                    {(l.quantity || (isCustom && submitted)) && !result && (
                      <small className="error-text">{evaluated.error || 'Periksa jumlah / konversi'}</small>
                    )}
                  </div>
                  <div className="r22-picklist-action" role="cell">
                    <Button
                      type="button"
                      className="secondary small"
                      aria-label={`Hapus ${m.mmid}`}
                      disabled={busy}
                      onClick={() => feedback.remove(i)}
                    >
                      Hapus
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
        <section className="panel r22-picklist-submit">
          <div className="r22-picklist-submit-info">
            <strong>{draft.lines.length} item dalam Picklist</strong>
            <ul className="r22-checklist is-inline" aria-label="Kelengkapan syarat picklist">
              {[
                { key: 'wo', label: 'Nomor WO', done: !woError, warn: showWoError },
                {
                  key: 'cc',
                  label: 'Cost Center',
                  done: !costCenterError,
                  warn: showCostCenterError,
                },
                {
                  key: 'lines',
                  label: 'Minimal 1 material',
                  done: draft.lines.length > 0,
                  warn: submitted && !draft.lines.length,
                },
              ].map((item) => (
                <li key={item.key} className={item.done ? 'is-done' : item.warn ? 'is-warn' : 'is-pending'}>
                  <span className="r22-check-mark" aria-hidden="true">
                    {item.done ? <Icon name="check" /> : <span className="r22-check-dot" />}
                  </span>
                  <span>{item.label}</span>
                </li>
              ))}
            </ul>
            <p className="fine">
              Seluruh baris diterima dalam satu transaksi. Kuantitas berbeda satuan tidak dijumlahkan.
            </p>
          </div>
          <Button className="primary" busy={busy} disabled={!draft.lines.length || loaded !== key}>
            Terima Picklist
          </Button>
        </section>
      </form>
      <QuickMasterSheet
        open={quickMaster.open}
        initialQuery={quickMaster.query}
        onClose={() => setQuickMaster({ open: false, query: '' })}
        onCreated={(mat) => {
          add(mat);
          setMessage(`Master ${mat.mmid} ditambahkan ke katalog dan picklist`);
        }}
      />
      <Toast message={message} onDismiss={feedback.dismiss} action={feedback.action} />
    </>
  );
}
