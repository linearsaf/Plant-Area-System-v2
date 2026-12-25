'use client';
import { useEffect, useId, useState } from 'react';
import { Button, Input, Overlay } from '@plant/ui';
import {
  decimalUnits,
  decimalString,
  formatMaterialDisplay,
  formatQuantity,
  localDecimal,
  validateStockQuantity,
  type MaterialSearchResult,
} from '@plant/contracts';

export function QuantityDialog({
  material,
  onClose,
  onAdd,
  consume = false,
  already = '0',
}: {
  material: MaterialSearchResult | null;
  onClose: () => void;
  onAdd: (m: MaterialSearchResult, q: string) => void;
  consume?: boolean;
  already?: string;
}) {
  const [value, setValue] = useState(''),
    [touched, setTouched] = useState(false),
    [submitted, setSubmitted] = useState(false),
    [submitError, setSubmitError] = useState('');
  const id = useId();

  useEffect(() => {
    setValue('');
    setTouched(false);
    setSubmitted(false);
    setSubmitError('');
  }, [material?.id, consume]);

  let reserved = 0n;
  try {
    reserved = decimalUnits(localDecimal(already));
  } catch {}

  const ownReady = Boolean(
    material && material.inventoryId && material.initialized && material.inventoryActive,
  );
  const ownStockUnits = ownReady && material ? decimalUnits(material.quantity, true) : 0n;
  const ownAvailableUnits = ownStockUnits - reserved > 0n ? ownStockUnits - reserved : 0n;
  const ownAvailableStr = decimalString(ownAvailableUnits);

  let parsedUnits: bigint | null = null;
  let parsedCanonical: string | null = null;
  let baseFormatError = '';
  if (material) {
    if (!value.trim()) {
      baseFormatError = 'Masukkan jumlah yang lebih besar dari nol.';
    } else {
      try {
        parsedCanonical = validateStockQuantity(localDecimal(value), material.decimalAllowed);
        parsedUnits = decimalUnits(parsedCanonical);
      } catch (e) {
        baseFormatError = (e as Error).message;
      }
    }
  }

  let fieldError = baseFormatError;
  let validToSubmit = false;
  if (material && !fieldError && parsedCanonical && parsedUnits !== null) {
    if (!ownReady) {
      fieldError = 'Stok belum siap digunakan. Hubungi admin untuk saldo awal/status material.';
    } else if (consume && parsedUnits > ownAvailableUnits) {
      fieldError = 'Jumlah melebihi stok tersedia setelah isi keranjang.';
    } else {
      validToSubmit = true;
    }
  }

  const showFieldError = (touched || submitted) && !!fieldError;

  return (
    <Overlay open={!!material} onClose={onClose} title="Tambah jumlah material">
      {material && (
        <form
          noValidate
          className="form-stack r22-manage-form"
          onSubmit={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setSubmitted(true);
            setSubmitError('');
            if (!validToSubmit || !parsedCanonical) {
              document.getElementById(`${id}-qty`)?.focus();
              return;
            }
            try {
              onAdd(material, parsedCanonical);
              onClose();
            } catch (err) {
              setSubmitError((err as Error).message);
            }
          }}
        >
          {(() => {
            const display = formatMaterialDisplay(material);
            return (
              <div>
                <p className="fine code-text">{material.mmid}</p>
                <h2>{display.title}</h2>
                {display.spec && <p className="muted">{display.spec}</p>}
              </div>
            );
          })()}

          <div className="stock-preview">
            <span>Stok tersedia</span>
            <strong className={ownAvailableUnits <= 0n && consume ? 'r22-qty-zero' : undefined}>
              {ownReady ? `${formatQuantity(material.quantity)} ${material.unit}` : `0 ${material.unit}`}
            </strong>
            {consume && reserved > 0n && (
              <small>
                {formatQuantity(decimalString(reserved))} {material.unit} sudah di keranjang (sisa{' '}
                {formatQuantity(ownAvailableStr)} {material.unit})
              </small>
            )}
          </div>

          {submitError && (
            <p className="notice error" role="alert">
              {submitError}
            </p>
          )}

          <div className="r22-field">
            <label htmlFor={`${id}-qty`}>Jumlah ({material.unit})</label>
            <small id={`${id}-hint`} className="muted">
              {material.decimalAllowed
                ? `Satuan: ${material.unit} (mendukung desimal dengan koma).`
                : `Gunakan jumlah bulat untuk satuan ${material.unit}.`}
            </small>
            <div className="r22-unit-field">
              <Input
                id={`${id}-qty`}
                autoFocus
                required
                inputMode={material.decimalAllowed ? 'decimal' : 'numeric'}
                value={value}
                aria-invalid={showFieldError ? 'true' : 'false'}
                aria-describedby={showFieldError ? `${id}-hint ${id}-err` : `${id}-hint`}
                onChange={(e) => setValue(e.target.value)}
                onBlur={() => setTouched(true)}
                placeholder="Jumlah positif"
              />
              <span className="r22-unit-suffix" aria-hidden="true">
                {material.unit}
              </span>
            </div>
            {showFieldError && (
              <p id={`${id}-err`} className="r22-field-error">
                {fieldError}
              </p>
            )}
          </div>

          <div className="form-actions">
            <Button type="button" className="secondary" onClick={onClose}>
              Batal
            </Button>
            <Button className="primary">Tambah ke keranjang</Button>
          </div>
        </form>
      )}
    </Overlay>
  );
}
