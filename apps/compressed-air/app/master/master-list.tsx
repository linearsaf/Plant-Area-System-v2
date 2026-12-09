'use client';
import { useCallback, useEffect, useState } from 'react';
import { wibDate } from '@plant/contracts';
import { Button, EmptyState, Input, Overlay, Select, TableSkeleton, Textarea, Toast } from '@plant/ui';
import { getJson, sendJson } from '../client-api';

type Unit = {
  id: string;
  areaId: string;
  areaLabel: string;
  sec: string;
  kind: 'compressor' | 'dryer' | 'vessel';
  name: string | null;
  manufacturer: string | null;
  model: string | null;
  serial: string | null;
  installedOn: string | null;
  commissionedOn: string | null;
  specs: string | null;
  hostAssetId: string | null;
  effectiveFrom: string;
  retiredOn: string | null;
  version: number;
};
const kindLabels = { compressor: 'Kompresor', dryer: 'Air dryer', vessel: 'Pressure vessel' } as const;
const metaFields = [
  ['name', 'Nama'],
  ['manufacturer', 'Manufaktur'],
  ['model', 'Model'],
  ['serial', 'Serial'],
  ['hostAssetId', 'ID aset host (opsional)'],
] as const;
type Draft = Record<
  (typeof metaFields)[number][0] | 'installedOn' | 'commissionedOn' | 'specs' | 'effectiveFrom',
  string
>;
const toDraft = (u?: Unit): Draft => ({
  name: u?.name ?? '',
  manufacturer: u?.manufacturer ?? '',
  model: u?.model ?? '',
  serial: u?.serial ?? '',
  hostAssetId: u?.hostAssetId ?? '',
  installedOn: u?.installedOn ?? '',
  commissionedOn: u?.commissionedOn ?? '',
  specs: u?.specs ?? '',
  effectiveFrom: u?.effectiveFrom ?? wibDate(),
});

/** Master aset per area: edit metadata, retire, tambah aset. Semua perubahan diaudit. */
export function MasterList({ areas }: { areas: { id: string; label: string }[] }) {
  const [area, setArea] = useState(areas[0]?.id ?? '');
  const [items, setItems] = useState<Unit[] | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Unit | 'new' | null>(null);
  const [toast, setToast] = useState('');
  const load = useCallback(async () => {
    if (!area) return;
    setError('');
    try {
      setItems((await getJson<{ items: Unit[] }>('equipment?area=' + area)).items);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [area]);
  useEffect(() => {
    setItems(null);
    void load();
  }, [load]);
  return (
    <section className="cas-board">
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
        <button type="button" className="secondary" onClick={() => setEditing('new')}>
          Tambah aset
        </button>
      </div>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      {!items ? (
        !error && <TableSkeleton rows={6} />
      ) : !items.length ? (
        <EmptyState title="Belum ada aset" description="Area ini belum memiliki aset." />
      ) : (
        <div className="scroll-table" tabIndex={0} role="region" aria-label="Daftar aset">
          <table className="audit-table cas-table">
            <thead>
              <tr>
                <th scope="col">SEC</th>
                <th scope="col">Jenis</th>
                <th scope="col">Model</th>
                <th scope="col">Berlaku</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {items.map((u) => (
                <tr key={u.id}>
                  <td data-label="SEC">
                    <button
                      type="button"
                      className="ghost code-text cas-row-open"
                      onClick={() => setEditing(u)}
                    >
                      {u.sec}
                    </button>
                  </td>
                  <td data-label="Jenis">{kindLabels[u.kind]}</td>
                  <td data-label="Model">{[u.manufacturer, u.model].filter(Boolean).join(' ') || '–'}</td>
                  <td data-label="Berlaku" className="code-text">
                    {u.effectiveFrom}
                  </td>
                  <td data-label="Status">
                    {u.retiredOn ? (
                      <span className="badge neutral">Retired {u.retiredOn}</span>
                    ) : (
                      <span className="badge success">Aktif</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <EquipmentSheet
          unit={editing === 'new' ? null : editing}
          areaId={area}
          onClose={() => setEditing(null)}
          onSaved={(message) => {
            setEditing(null);
            setToast(message);
            void load();
          }}
        />
      )}
      {toast && <Toast message={toast} onDismiss={() => setToast('')} />}
    </section>
  );
}

function EquipmentSheet({
  unit,
  areaId,
  onClose,
  onSaved,
}: {
  unit: Unit | null;
  areaId: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [draft, setDraft] = useState<Draft>(toDraft(unit ?? undefined));
  const [sec, setSec] = useState('');
  const [retiredOn, setRetiredOn] = useState(wibDate());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k: keyof Draft) => (e: { target: { value: string } }) =>
    setDraft((d) => ({ ...d, [k]: e.target.value }));
  const run = async (fn: () => Promise<unknown>, message: string) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      onSaved(message);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const readOnly = !!unit?.retiredOn;
  return (
    <Overlay open onClose={onClose} title={unit ? `Aset ${unit.sec}` : 'Tambah aset'} kind="sheet">
      <form
        className="form-stack"
        onSubmit={(e) => {
          e.preventDefault();
          void run(
            () =>
              unit
                ? sendJson('PATCH', 'equipment/' + unit.id, { expectedVersion: unit.version, ...draft })
                : sendJson('POST', 'equipment', { areaId, sec, ...draft }),
            unit ? 'Aset diperbarui.' : 'Aset ditambahkan.',
          );
        }}
      >
        <fieldset className="form-grid" disabled={readOnly || busy}>
          {!unit && (
            <label className="full">
              SEC
              <Input value={sec} required placeholder="D31-CX11" onChange={(e) => setSec(e.target.value)} />
              <small className="fine">
                Jenis diambil dari tag: CX/CP kompresor, AY air dryer, PV pressure vessel.
              </small>
            </label>
          )}
          {metaFields.map(([k, label]) => (
            <label key={k}>
              {label}
              <Input value={draft[k]} maxLength={k === 'hostAssetId' ? 64 : 120} onChange={set(k)} />
            </label>
          ))}
          <label>
            Tanggal install
            <Input type="date" value={draft.installedOn} onChange={set('installedOn')} />
          </label>
          <label>
            Tanggal commissioning
            <Input type="date" value={draft.commissionedOn} onChange={set('commissionedOn')} />
          </label>
          <label>
            Berlaku sejak
            <Input type="date" required value={draft.effectiveFrom} onChange={set('effectiveFrom')} />
          </label>
          <label className="full">
            Spesifikasi (opsional, hanya yang sudah terverifikasi)
            <Textarea value={draft.specs} maxLength={2000} onChange={set('specs')} />
          </label>
        </fieldset>
        {error && (
          <p className="notice error" role="alert">
            {error}
          </p>
        )}
        {!readOnly && (
          <div className="form-actions">
            <button type="button" className="ghost" onClick={onClose} disabled={busy}>
              Batal
            </button>
            <Button type="submit" className="primary" busy={busy}>
              Simpan
            </Button>
          </div>
        )}
      </form>
      {unit && !unit.retiredOn && (
        <form
          className="form-stack cas-retire"
          onSubmit={(e) => {
            e.preventDefault();
            void run(
              () =>
                sendJson('POST', `equipment/${unit.id}/retire`, { expectedVersion: unit.version, retiredOn }),
              'Aset di-retire.',
            );
          }}
        >
          <h3 className="section-title">Retire aset</h3>
          <p className="fine">
            Aset keluar dari roster mulai tanggal retire. Riwayat inspeksi sebelumnya tetap ada.
          </p>
          <label>
            Retire mulai
            <Input type="date" required value={retiredOn} onChange={(e) => setRetiredOn(e.target.value)} />
          </label>
          <div className="form-actions">
            <Button type="submit" className="danger" busy={busy}>
              Retire aset
            </Button>
          </div>
        </form>
      )}
    </Overlay>
  );
}
