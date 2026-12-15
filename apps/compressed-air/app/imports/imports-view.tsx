'use client';
// Impor data Google Sheets lama (CAS-MI-001/002): unggah CSV, tinjau preview dan karantina, commit atau rollback.
import { useState, type FormEvent } from 'react';
import { casArea } from '@plant/contracts';
import {
  Button,
  EmptyState,
  FileDrop,
  Overlay,
  TableSkeleton,
  Textarea,
  Toast,
  useConfirmation,
} from '@plant/ui';
import { formatWib, sendJson } from '../client-api';
import { ErrorNotice, formatDay, useApi } from '../cas-ui';

type Summary = {
  rows: number;
  ready: number;
  warning: number;
  quarantined: number;
  merged: number;
  sessions: number;
  readings: number;
  events: number;
  openEvents: number;
};
type Status = 'staged' | 'committed' | 'rolled_back' | 'discarded';
type Batch = {
  id: string;
  filename: string;
  sha256: string;
  status: Status;
  summary: Summary;
  reason: string | null;
  createdByName: string;
  createdAt: string;
  committedAt: string | null;
  closedAt: string | null;
  version: number;
};
type Detail = {
  batch: Batch;
  preview: {
    summary: Summary;
    unknownColumns: string[];
    reconciliation: {
      date: string;
      rows: number;
      tags: number;
      readings: number;
      pv: number;
      events: number;
      quarantined: number;
    }[];
    quarantine: { rowNos: number[]; date: string | null; sec: string | null; part: string; reason: string }[];
    events: {
      sec: string;
      areaId: string;
      startedAt: string;
      endedAt: string | null;
      reason: string;
      pic: string;
    }[];
  };
  rows: { rowNo: number; disposition: string; issues: string[] }[];
};

const MAX_BYTES = 5 * 1024 * 1024;
const statusLabels: Record<Status, [string, string]> = {
  staged: ['Menunggu review', 'orange'],
  committed: ['Diimpor', 'success'],
  rolled_back: ['Impor dibatalkan', 'neutral'],
  discarded: ['Dibuang', 'neutral'],
};
const partLabels: Record<string, string> = {
  baris: 'Seluruh baris',
  dryer: 'Data dryer',
  pv: 'Tekanan PV',
  rmk: 'Konteks RMK',
  breakdown: 'Breakdown',
};
const dispositionLabels: Record<string, string> = {
  ready: 'Siap',
  warning: 'Masuk dengan catatan',
  quarantined: 'Karantina',
  merged: 'Digabung',
};
const StatusBadge = ({ status }: { status: Status }) => (
  <span className={`badge ${statusLabels[status][1]}`}>{statusLabels[status][0]}</span>
);
/** Isi file dikirim apa adanya (base64) supaya server memeriksa encoding UTF-8. */
const readBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error('File tidak dapat dibaca.'));
    reader.readAsDataURL(file);
  });

export function ImportsView() {
  const list = useApi<{ batches: Batch[] }>('imports');
  const [selected, setSelected] = useState<string | null>(null);
  const [toast, setToast] = useState('');
  const batches = list.data?.batches ?? [];
  const current = selected ?? batches.find((b) => b.status === 'staged')?.id ?? null;
  return (
    <>
      <UploadPanel
        onStaged={(id) => {
          setSelected(id);
          setToast('File diunggah. Tinjau hasilnya sebelum mengimpor.');
          list.reload();
        }}
      />
      <section className="panel cas-board" aria-busy={list.busy}>
        <div className="section-head">
          <h2>Batch impor</h2>
        </div>
        <ErrorNotice error={list.error} retry={list.reload} />
        {!list.data ? (
          !list.error && <TableSkeleton rows={3} />
        ) : !batches.length ? (
          <EmptyState title="Belum ada batch" description="Unggah CSV export Google Sheets untuk memulai." />
        ) : (
          <div className="scroll-table" tabIndex={0} role="region" aria-label="Daftar batch impor">
            <table className="audit-table cas-table cas-stack">
              <thead>
                <tr>
                  <th scope="col">File</th>
                  <th scope="col">Status</th>
                  <th scope="col">Baris</th>
                  <th scope="col">Sesi</th>
                  <th scope="col">Diunggah</th>
                </tr>
              </thead>
              <tbody>
                {batches.map((b) => (
                  <tr key={b.id} aria-current={b.id === current ? 'true' : undefined}>
                    <td data-label="File">
                      <button
                        type="button"
                        className="ghost cas-row-open"
                        aria-pressed={b.id === current}
                        onClick={() => setSelected(b.id)}
                      >
                        {b.filename}
                      </button>
                    </td>
                    <td data-label="Status">
                      <StatusBadge status={b.status} />
                    </td>
                    <td data-label="Baris" className="code-text">
                      {b.summary.rows} · {b.summary.quarantined} karantina
                    </td>
                    <td data-label="Sesi" className="code-text">
                      {b.summary.sessions}
                    </td>
                    <td data-label="Diunggah">
                      {formatWib(b.createdAt)}
                      <small className="muted"> · {b.createdByName}</small>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {current && (
        <BatchDetail
          key={current}
          id={current}
          onChanged={(message) => {
            setToast(message);
            list.reload();
          }}
        />
      )}
      {toast && <Toast message={toast} onDismiss={() => setToast('')} />}
    </>
  );
}

function UploadPanel({ onStaged }: { onStaged: (id: string) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setError('');
    if (file.size > MAX_BYTES) return setError('Ukuran file maksimal 5 MB.');
    setBusy(true);
    try {
      const r = await sendJson<Detail>('POST', 'imports', {
        filename: file.name,
        content: await readBase64(file),
      });
      setFile(null);
      (e.target as HTMLFormElement).reset();
      onStaged(r.batch.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="panel cas-board">
      <div className="section-head">
        <h2>Unggah CSV / Excel</h2>
      </div>
      <p className="fine">
        Di Google Sheets pilih File → Download → Comma-separated values (.csv) atau Microsoft Excel
        (.xlsx), maksimal 5 MB. Satu baris export = satu kompresor pada satu tanggal. Data dryer masuk
        lewat relasi kompresor → dryer di Master aset; data live tidak pernah ditimpa.
      </p>
      <form className="form-stack" onSubmit={submit}>
        <FileDrop
          label="Pilih atau tarik file CSV atau Excel (.xlsx)"
          hint={
            file
              ? `${file.name} · ${Math.ceil(file.size / 1024).toLocaleString('id-ID')} KB`
              : 'Belum ada file dipilih · maksimal 5 MB'
          }
          accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
          disabled={busy}
          onFiles={(files) => setFile(files?.[0] ?? null)}
        />
        <div className="form-actions">
          <Button type="submit" className="primary" busy={busy} disabled={!file}>
            Unggah untuk ditinjau
          </Button>
        </div>
      </form>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function BatchDetail({ id, onChanged }: { id: string; onChanged: (message: string) => void }) {
  const { data, error, busy, reload } = useApi<Detail>('imports/' + id);
  const confirm = useConfirmation();
  const [closing, setClosing] = useState<'rollback' | 'discard' | null>(null);
  const [acting, setActing] = useState(false);
  const [actionError, setActionError] = useState('');
  if (!data)
    return (
      <section className="panel cas-board">
        {error ? <ErrorNotice error={error} retry={reload} /> : <TableSkeleton rows={4} />}
      </section>
    );
  const { batch, preview, rows } = data;
  const s = preview.summary;
  const commit = async () => {
    const ok = await confirm(
      `Impor akan mencatat ${s.sessions} sesi, ${s.readings} bacaan dan ${s.events} event breakdown. ` +
        `${s.quarantined} baris masuk karantina. Sistem menghitung ulang hasil impor berdasarkan data yang tersimpan saat konfirmasi.`,
      { title: 'Konfirmasi impor data', confirmLabel: 'Impor data', variant: 'primary' },
    );
    if (!ok) return;
    setActing(true);
    setActionError('');
    try {
      await sendJson('POST', `imports/${id}/commit`, { expectedVersion: batch.version });
      onChanged('Impor data selesai.');
      reload();
    } catch (err) {
      setActionError((err as Error).message);
    } finally {
      setActing(false);
    }
  };
  return (
    <section className="panel cas-board cas-import-detail" aria-busy={busy || acting}>
      <div className="section-head">
        <div>
          <h2>{batch.filename}</h2>
          <p className="fine">
            <StatusBadge status={batch.status} /> Diunggah {formatWib(batch.createdAt)} oleh{' '}
            {batch.createdByName}
            {batch.committedAt && ` · commit ${formatWib(batch.committedAt)}`}
            {batch.closedAt && ` · ditutup ${formatWib(batch.closedAt)}`}
            <span className="code-text"> · sha256 {batch.sha256.slice(0, 12)}</span>
          </p>
        </div>
        <div className="cas-head-actions">
          {batch.status === 'staged' && (
            <>
              <Button type="button" className="secondary" onClick={() => setClosing('discard')}>
                Buang
              </Button>
              <Button type="button" className="primary" busy={acting} disabled={!s.sessions} onClick={commit}>
                Impor data
              </Button>
            </>
          )}
          {batch.status === 'committed' && (
            <Button type="button" className="danger" onClick={() => setClosing('rollback')}>
              Batalkan hasil impor
            </Button>
          )}
        </div>
      </div>
      {batch.reason && <p className="fine">Alasan: {batch.reason}</p>}
      {actionError && (
        <p className="notice error" role="alert">
          {actionError}
        </p>
      )}
      <ErrorNotice error={error} retry={reload} />
      {batch.status === 'staged' && (
        <p className="fine">
          Sistem menghitung ulang pratinjau dari data terkini setiap kali halaman dimuat.
        </p>
      )}
      <div className="stats cas-kpis" aria-label="Ringkasan impor">
        <article className="stat">
          <span>Baris sumber</span>
          <strong className="code-text">{s.rows}</strong>
          <small>
            {s.ready + s.warning} masuk ({s.warning} dengan catatan) · {s.merged} digabung
          </small>
        </article>
        <article className="stat">
          <span>Karantina</span>
          <strong className="code-text">{s.quarantined}</strong>
          <small>{preview.quarantine.length} temuan, termasuk bagian baris</small>
        </article>
        <article className="stat">
          <span>Sesi inspeksi</span>
          <strong className="code-text">{s.sessions}</strong>
          <small>{s.readings} bacaan, termasuk PV</small>
        </article>
        <article className="stat">
          <span>Event breakdown</span>
          <strong className="code-text">{s.events}</strong>
          <small>{s.openEvents} masih aktif</small>
        </article>
      </div>
      {preview.unknownColumns.length > 0 && (
        <p className="notice" role="status">
          Kolom tidak dikenal dan diabaikan: {preview.unknownColumns.join(', ')}.
        </p>
      )}

      <h3>Rekonsiliasi per tanggal</h3>
      <div className="scroll-table" tabIndex={0} role="region" aria-label="Rekonsiliasi per tanggal">
        <table className="audit-table cas-table cas-stack">
          <thead>
            <tr>
              <th scope="col">Tanggal</th>
              <th scope="col">Baris</th>
              <th scope="col">Tag</th>
              <th scope="col">Bacaan</th>
              <th scope="col">PV</th>
              <th scope="col">Event</th>
              <th scope="col">Karantina</th>
            </tr>
          </thead>
          <tbody>
            {preview.reconciliation.map((r) => (
              <tr key={r.date}>
                <td data-label="Tanggal">{formatDay(r.date)}</td>
                <td data-label="Baris" className="code-text">
                  {r.rows}
                </td>
                <td data-label="Tag" className="code-text">
                  {r.tags}
                </td>
                <td data-label="Bacaan" className="code-text">
                  {r.readings}
                </td>
                <td data-label="PV" className="code-text">
                  {r.pv}
                </td>
                <td data-label="Event" className="code-text">
                  {r.events}
                </td>
                <td data-label="Karantina" className="code-text">
                  {r.quarantined}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3>Karantina</h3>
      {!preview.quarantine.length ? (
        <p className="fine">Tidak ada data yang dikarantina.</p>
      ) : (
        <div className="scroll-table" tabIndex={0} role="region" aria-label="Data karantina">
          <table className="audit-table cas-table cas-stack">
            <thead>
              <tr>
                <th scope="col">Baris</th>
                <th scope="col">Tanggal</th>
                <th scope="col">Tag</th>
                <th scope="col">Bagian</th>
                <th scope="col">Alasan</th>
              </tr>
            </thead>
            <tbody>
              {preview.quarantine.map((q, i) => (
                <tr key={i}>
                  <td data-label="Baris" className="code-text">
                    {q.rowNos.join(', ')}
                  </td>
                  <td data-label="Tanggal">{q.date ? formatDay(q.date) : '–'}</td>
                  <td data-label="Tag" className="code-text">
                    {q.sec ?? '–'}
                  </td>
                  <td data-label="Bagian">{partLabels[q.part] ?? q.part}</td>
                  <td data-label="Alasan">{q.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h3>Event breakdown</h3>
      {!preview.events.length ? (
        <p className="fine">Tidak ada rangkaian Breakdown di file ini.</p>
      ) : (
        <div className="scroll-table" tabIndex={0} role="region" aria-label="Event breakdown dari impor">
          <table className="audit-table cas-table cas-stack">
            <thead>
              <tr>
                <th scope="col">Aset</th>
                <th scope="col">Area</th>
                <th scope="col">Mulai</th>
                <th scope="col">Selesai</th>
                <th scope="col">Alasan dan PIC</th>
              </tr>
            </thead>
            <tbody>
              {preview.events.map((e, i) => (
                <tr key={i}>
                  <td data-label="Aset" className="code-text">
                    {e.sec}
                  </td>
                  <td data-label="Area">{casArea(e.areaId)?.label ?? e.areaId}</td>
                  <td data-label="Mulai">{formatWib(e.startedAt)}</td>
                  <td data-label="Selesai">
                    {e.endedAt ? (
                      <>
                        {formatWib(e.endedAt)}
                        <small className="muted"> · perkiraan</small>
                      </>
                    ) : (
                      <span className="badge orange">Aktif</span>
                    )}
                  </td>
                  <td data-label="Alasan dan PIC">
                    {e.reason}
                    <small className="muted"> · {e.pic}</small>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {rows.length > 0 && (
        <details className="cas-import-rows">
          <summary>Catatan per baris ({rows.length})</summary>
          <div className="scroll-table" tabIndex={0} role="region" aria-label="Catatan per baris">
            <table className="audit-table cas-table cas-stack">
              <thead>
                <tr>
                  <th scope="col">Baris</th>
                  <th scope="col">Hasil</th>
                  <th scope="col">Catatan</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.rowNo}>
                    <td data-label="Baris" className="code-text">
                      {r.rowNo}
                    </td>
                    <td data-label="Hasil">{dispositionLabels[r.disposition] ?? r.disposition}</td>
                    <td data-label="Catatan">{r.issues.join(' ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
      <CloseDialog
        mode={closing}
        batch={batch}
        onClose={() => setClosing(null)}
        onDone={(message) => {
          setClosing(null);
          onChanged(message);
          reload();
        }}
      />
    </section>
  );
}

function CloseDialog({
  mode,
  batch,
  onClose,
  onDone,
}: {
  mode: 'rollback' | 'discard' | null;
  batch: Batch;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const rollback = mode === 'rollback';
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await sendJson('POST', `imports/${batch.id}/${mode}`, { expectedVersion: batch.version, reason });
      setReason('');
      onDone(rollback ? 'Hasil impor dibatalkan.' : 'Batch dibuang.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Overlay open={!!mode} onClose={onClose} title={rollback ? 'Konfirmasi pembatalan impor' : 'Buang batch'}>
      <form className="form-stack" onSubmit={submit}>
        <p>
          {rollback
            ? `Semua sesi, bacaan dan event breakdown dari ${batch.filename} dihapus. Batch, baris staging dan audit tetap tersimpan. Pembatalan hanya tersedia selama data operasional belum bergantung pada batch ini.`
            : `Batch ${batch.filename} akan dibuang. Anda dapat mengunggah kembali file yang sama.`}
        </p>
        <label>
          Alasan
          <Textarea
            value={reason}
            minLength={5}
            maxLength={500}
            required
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        {error && (
          <p className="notice error" role="alert">
            {error}
          </p>
        )}
        <div className="form-actions">
          <Button type="submit" className={rollback ? 'danger' : 'primary'} busy={busy}>
            {rollback ? 'Batalkan hasil impor' : 'Buang batch'}
          </Button>
        </div>
      </form>
    </Overlay>
  );
}
