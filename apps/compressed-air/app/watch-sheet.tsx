'use client';
// Sheet "Catat ke Watchlist" bersama: dipakai halaman Watchlist dan detail aset (audit E-03).
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  casKindLabels,
  casWatchParameterIds,
  casWatchParameters,
  type CasEquipmentKind,
  type CasWatchParameter,
} from '@plant/contracts';
import { Button, DateTimeField, Input, Overlay, Select, Textarea } from '@plant/ui';
import { fromWibInput, getJson, newKey, sendJson } from './client-api';

/** Isian awal; parameter dan temuan boleh kosong bila dibuka dari halaman aset. */
export type Prefill = {
  equipmentId: string;
  parameter: CasWatchParameter | '';
  finding: string;
  sourceRef: string | null;
};

/** Kunci Idempotency-Key tetap selama isian sama, agar kirim ulang tidak menggandakan data. */
export function useKey() {
  const ref = useRef<{ payload: string; key: string } | null>(null);
  return {
    for(body: unknown) {
      const payload = JSON.stringify(body);
      if (ref.current?.payload !== payload) ref.current = { payload, key: newKey() };
      return ref.current.key;
    },
    reset: () => (ref.current = null),
  };
}

type Unit = { id: string; areaLabel: string; sec: string; kind: CasEquipmentKind; retiredOn: string | null };
export function CreateSheet({
  prefill,
  onClose,
  onCreated,
}: {
  prefill: Prefill | 'new' | null;
  onClose: () => void;
  onCreated: () => void;
}) {
  const blank = {
    equipmentId: '',
    parameter: '' as string,
    finding: '',
    pic: '',
    startedAt: '',
    action: '',
    condition: '',
  };
  const [form, setForm] = useState(blank);
  const [units, setUnits] = useState<Unit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const key = useKey();
  useEffect(() => {
    if (!prefill) return;
    setError('');
    setForm(prefill === 'new' ? blank : { ...blank, ...prefill });
    if (!units)
      getJson<{ items: Unit[] }>('equipment')
        .then((r) => setUnits(r.items.filter((u) => !u.retiredOn)))
        .catch((e) => setError(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill]);
  const unit = units?.find((u) => u.id === form.equipmentId);
  const parameters = casWatchParameterIds.filter(
    (p) => !unit || (casWatchParameters[p].kinds as readonly string[]).includes(unit.kind),
  );
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    const body = {
      equipmentId: form.equipmentId,
      parameter: form.parameter,
      finding: form.finding,
      pic: form.pic,
      startedAt: fromWibInput(form.startedAt),
      recommendedAction: form.action || null,
      condition: form.condition || null,
      sourceRef: prefill && prefill !== 'new' ? prefill.sourceRef : null,
    };
    try {
      await sendJson('POST', 'watchlist', body, key.for(body));
      key.reset();
      onCreated();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Overlay open={!!prefill} onClose={onClose} title="Catat ke Watchlist" kind="sheet">
      <form className="form-stack" onSubmit={submit}>
        <label>
          Aset
          <Select value={form.equipmentId} required onChange={set('equipmentId')}>
            <option value="">Pilih aset</option>
            {(units ?? []).map((u) => (
              <option key={u.id} value={u.id}>
                {u.sec} · {casKindLabels[u.kind]} · {u.areaLabel}
              </option>
            ))}
          </Select>
        </label>
        <label>
          Parameter
          <Select searchable={false} value={form.parameter} required onChange={set('parameter')}>
            <option value="">Pilih parameter</option>
            {parameters.map((p) => (
              <option key={p} value={p}>
                {casWatchParameters[p].label}
              </option>
            ))}
          </Select>
        </label>
        <label>
          Temuan
          <Textarea value={form.finding} maxLength={500} required onChange={set('finding')} />
        </label>
        <label>
          PIC
          <Input value={form.pic} maxLength={100} required onChange={set('pic')} />
        </label>
        <label>
          Mulai dipantau (WIB, kosong = sekarang)
          <DateTimeField
            type="datetime-local"
            calendarLabel="Buka kalender mulai dipantau"
            value={form.startedAt}
            onChange={set('startedAt')}
          />
        </label>
        <label>
          Rekomendasi tindakan (opsional)
          <Textarea value={form.action} maxLength={500} onChange={set('action')} />
        </label>
        <label>
          Kondisi terkini (opsional)
          <Textarea value={form.condition} maxLength={500} onChange={set('condition')} />
        </label>
        {error && (
          <p className="notice error" role="alert">
            {error}
          </p>
        )}
        <div className="form-actions">
          <Button type="submit" className="primary" busy={busy}>
            Simpan
          </Button>
        </div>
      </form>
    </Overlay>
  );
}
