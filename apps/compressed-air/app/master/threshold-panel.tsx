'use client';
// Threshold (asumsi A-03/A-10): versi baru dengan tanggal berlaku; versi lama tidak diubah atau dihapus.
import { useEffect, useState, type FormEvent } from 'react';
import {
  casThresholdParameterIds,
  casThresholdParameters,
  wibDate,
  type CasThresholdParameter,
} from '@plant/contracts';
import { Button, EmptyState, Input, Overlay, Select, TableSkeleton, Toast } from '@plant/ui';
import type { ThresholdList } from '@plant/compressed-air-core';
import { getJson, sendJson } from '../client-api';
import { ErrorNotice, fmt, formatDay, useApi } from '../cas-ui';

type Unit = { id: string; sec: string; kind: string; retiredOn: string | null };

export function ThresholdPanel({ areas }: { areas: { id: string; label: string; hasDryers: boolean }[] }) {
  const [area, setArea] = useState(areas[0]?.id ?? '');
  const [adding, setAdding] = useState(false);
  const [toast, setToast] = useState('');
  const { data, error, busy, reload } = useApi<ThresholdList>(area ? 'thresholds?area=' + area : null);
  const items = data?.items ?? [];
  return (
    <section className="panel cas-board cas-threshold" aria-busy={busy}>
      <div className="section-head">
        <h2>Threshold</h2>
        <Button type="button" className="secondary small" onClick={() => setAdding(true)}>
          Tambah versi
        </Button>
      </div>
      <p className="fine">
        Suhu dan PDP memakai batas maksimum, tekanan PV memakai minimum. Tanpa threshold, nilai tidak
        diklasifikasikan. Threshold per aset mengalahkan threshold area.
      </p>
      <div className="cas-toolbar">
        <label>
          Area
          <Select value={area} onChange={(e) => setArea(e.target.value)}>
            {areas.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </Select>
        </label>
      </div>
      <ErrorNotice error={error} retry={reload} />
      {!data ? (
        !error && <TableSkeleton rows={4} />
      ) : !items.length ? (
        <EmptyState
          title="Belum ada threshold"
          description="Tambah versi pertama untuk area atau aset ini."
        />
      ) : (
        <div className="scroll-table" tabIndex={0} role="region" aria-label="Versi threshold">
          <table className="audit-table cas-table cas-stack">
            <thead>
              <tr>
                <th scope="col">Aset</th>
                <th scope="col">Status</th>
                <th scope="col">Parameter</th>
                <th scope="col">Nilai</th>
                <th scope="col">Berlaku mulai</th>
                <th scope="col">Disetujui</th>
              </tr>
            </thead>
            <tbody>
              {items.map((t) => (
                <tr key={t.id}>
                  <td data-label="Aset">{t.scopeType === 'area' ? `Area ${t.scopeLabel}` : t.scopeLabel}</td>
                  <td data-label="Status">
                    <span className={`badge ${t.current ? 'success' : 'neutral'}`}>
                      {t.current ? 'Berlaku' : t.scheduled ? 'Terjadwal' : 'Riwayat'}
                    </span>
                  </td>
                  <td data-label="Parameter">{casThresholdParameters[t.parameter]?.label ?? t.parameter}</td>
                  <td data-label="Nilai" className="code-text">
                    {fmt(t.value, 3)} {t.unit}
                  </td>
                  <td data-label="Berlaku mulai">{formatDay(t.effectiveFrom)}</td>
                  <td data-label="Disetujui">{t.approvedBy}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <AddThreshold
        open={adding}
        area={areas.find((a) => a.id === area)}
        onClose={() => setAdding(false)}
        onSaved={() => {
          setAdding(false);
          setToast('Versi threshold disimpan.');
          reload();
        }}
      />
      {toast && <Toast message={toast} onDismiss={() => setToast('')} />}
    </section>
  );
}

function AddThreshold({
  open,
  area,
  onClose,
  onSaved,
}: {
  open: boolean;
  area: { id: string; label: string; hasDryers: boolean } | undefined;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [scopeType, setScopeType] = useState<'area' | 'equipment'>('area');
  const [unitId, setUnitId] = useState('');
  const [parameter, setParameter] = useState('');
  const [value, setValue] = useState('');
  const [from, setFrom] = useState(wibDate());
  const [approvedBy, setApprovedBy] = useState('');
  const [units, setUnits] = useState<Unit[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open || !area) return;
    setError('');
    setUnitId('');
    getJson<{ items: Unit[] }>('equipment?area=' + area.id)
      .then((r) => setUnits(r.items.filter((u) => !u.retiredOn)))
      .catch((e) => setError(e.message));
  }, [open, area]);
  const unit = units.find((u) => u.id === unitId);
  const parameters = casThresholdParameterIds.filter((p) =>
    scopeType === 'equipment'
      ? unit?.kind === casThresholdParameters[p].kind
      : area?.hasDryers || casThresholdParameters[p].kind !== 'dryer',
  );
  const p = casThresholdParameters[parameter as CasThresholdParameter];
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await sendJson('POST', 'thresholds', {
        scopeType,
        scopeId: scopeType === 'area' ? area!.id : unitId,
        parameter,
        value,
        effectiveFrom: from,
        approvedBy,
      });
      setValue('');
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Overlay open={open} onClose={onClose} title={`Threshold baru · ${area?.label ?? ''}`} kind="sheet">
      <form className="form-stack" onSubmit={submit}>
        <label>
          Berlaku untuk
          <Select
            searchable={false}
            value={scopeType}
            onChange={(e) => setScopeType(e.target.value as 'area' | 'equipment')}
          >
            <option value="area">Seluruh area</option>
            <option value="equipment">Satu aset</option>
          </Select>
        </label>
        {scopeType === 'equipment' && (
          <label>
            Aset
            <Select value={unitId} required onChange={(e) => setUnitId(e.target.value)}>
              <option value="">Pilih aset</option>
              {units.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.sec}
                </option>
              ))}
            </Select>
          </label>
        )}
        <label>
          Parameter
          <Select
            searchable={false}
            value={parameter}
            required
            onChange={(e) => setParameter(e.target.value)}
          >
            <option value="">Pilih parameter</option>
            {parameters.map((id) => (
              <option key={id} value={id}>
                {casThresholdParameters[id].label}
              </option>
            ))}
          </Select>
        </label>
        <label>
          Nilai{p ? ` (${p.unit}, ${p.direction === 'min' ? 'minimum' : 'maksimum'})` : ''}
          <Input inputMode="decimal" value={value} required onChange={(e) => setValue(e.target.value)} />
        </label>
        <label>
          Berlaku mulai
          <Input type="date" value={from} required onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          Disetujui oleh
          <Input
            value={approvedBy}
            maxLength={100}
            required
            onChange={(e) => setApprovedBy(e.target.value)}
          />
        </label>
        {error && (
          <p className="notice error" role="alert">
            {error}
          </p>
        )}
        <div className="form-actions">
          <Button type="submit" className="primary" busy={busy}>
            Simpan versi
          </Button>
        </div>
      </form>
    </Overlay>
  );
}
