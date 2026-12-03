'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { Button, Input, Overlay } from '@plant/ui';
import {
  decimalString,
  decimalUnits,
  formatQuantity,
  localDecimal,
  R22_RETAIL_UNIT_CHIPS,
  R22_RETAIL_UNIT_PRESETS,
  R22_SAP_UNIT_CHIPS,
  R22_SAP_UNIT_PRESETS,
  standardUnitFactor,
  type Material,
  type MaterialSearchResult,
} from '@plant/contracts';
import { stockApi } from './r22-api';

export function QuickMasterSheet({
  open,
  initialQuery,
  onClose,
  onCreated,
}: {
  open: boolean;
  initialQuery: string;
  onClose: () => void;
  onCreated: (material: MaterialSearchResult) => void;
}) {
  const [mmid, setMmid] = useState('');
  const [description, setDescription] = useState('');
  const [sapUnit, setSapUnit] = useState('');
  const [unit, setUnit] = useState('');
  const [packSize, setPackSize] = useState('');
  const [decimalAllowed, setDecimalAllowed] = useState(false);
  const [critical, setCritical] = useState(false);
  const [packTouched, setPackTouched] = useState(false);
  const [generatingMmid, setGeneratingMmid] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [formKey, setFormKey] = useState(0);
  const formId = useId();
  const autoFilledRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const trimmed = initialQuery.trim();
    const looksLikeMmid = Boolean(trimmed && trimmed.length <= 80 && /^[A-Za-z0-9._-]+$/.test(trimmed));
    setMmid(looksLikeMmid ? trimmed : '');
    setDescription(looksLikeMmid ? '' : trimmed);
    setSapUnit('');
    setUnit('');
    setPackSize('');
    setDecimalAllowed(false);
    setCritical(false);
    setPackTouched(false);
    setGeneratingMmid(false);
    setSubmitted(false);
    setBusy(false);
    setError('');
    autoFilledRef.current = null;
    setFormKey((v) => v + 1);
  }, [open, initialQuery]);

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
    <Overlay
      open={open}
      onClose={onClose}
      title="Tambah master material baru"
      kind="sheet"
      className="r22-manage-sheet"
    >
      <form
        key={formKey}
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

          setBusy(true);
          try {
            const saved = (await stockApi('/materials', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                mmid: mmid.trim(),
                description: description.trim(),
                commonName: commonNameValue,
                unit: unitTrimmed,
                sapUnit: sapTrimmed,
                aliases: '',
                decimalAllowed,
                category: '',
                mrpType: '',
                critical,
                active: true,
                packSize: normalizedPack,
              }),
            })) as { id: string };
            const detail = (await stockApi('/materials/' + encodeURIComponent(saved.id))) as {
              material: Material;
              stock: MaterialSearchResult | null;
            };
            onCreated(
              detail.stock || {
                ...detail.material,
                inventoryId: null,
                rack: '',
                quantity: '0.000000',
                initialized: false,
                inventoryActive: false,
              },
            );
            onClose();
          } catch (err) {
            setError((err as Error).message);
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

        <p className="read-only">
          Material baru akan disimpan ke katalog master dan langsung dimasukkan ke daftar Picklist ini. Saat
          Picklist diterima, material otomatis didaftarkan ke stok R22.
        </p>

        {error && (
          <p className="notice error" role="alert">
            {error}
          </p>
        )}

        <div className="form-grid">
          <div className="r22-field r22-span-all">
            <label htmlFor={`${formId}-mmid`}>MMID</label>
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
                    const next = (await stockApi('/next-local-mmid')) as { mmid: string };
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
            <small>
              Isi MMID SAP 12 digit, atau klik "Buat kode lokal" untuk barang non-SAP (format R22-LOC-0001).
            </small>
          </div>

          <label className="r22-span-all">
            <span>Nama / deskripsi material</span>
            <Input
              name="description"
              required
              maxLength={160}
              disabled={busy}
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
              disabled={busy}
              defaultValue={''}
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
              disabled={busy}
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
                  disabled={busy}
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
              disabled={busy}
              value={unit}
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
                  disabled={busy}
                  aria-pressed={unitTrimmed.toUpperCase() === code}
                  onClick={() => applyUnits(sapUnit, code)}
                >
                  {code}
                </button>
              ))}
            </div>
            <small>Satuan ecer saat dipakai di Consume / Return Order.</small>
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
                disabled={busy}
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
              disabled={busy}
              checked={decimalAllowed}
              onChange={(e) => setDecimalAllowed(e.target.checked)}
            />
            Izinkan desimal
          </label>
          <label className="r22-checkbox-row">
            <input
              type="checkbox"
              name="critical"
              disabled={busy}
              checked={critical}
              onChange={(e) => setCritical(e.target.checked)}
            />
            Material kritis
          </label>
        </div>

        <div className="form-actions">
          <Button type="button" className="secondary" onClick={onClose}>
            Batal
          </Button>
          <Button className="primary" busy={busy}>
            Simpan & tambah ke picklist
          </Button>
        </div>
      </form>
    </Overlay>
  );
}
