'use client';
import { useEffect, useState } from 'react';
import { Button, Input, Overlay, Select, Textarea, useConfirmation } from '@plant/ui';
import { approvalLevels, drawingsRoleLabels, nextRevisionNo, type DrawingDetail } from '@plant/contracts';
import { formatWib, getJson, newKey, sendJson } from './client-api';

type Person = { id: string; name: string; position: string };
type Sheet = 'reassign' | 'revision' | 'cancel' | null;

/** Approval plan, aksi alur kerja dan riwayat keputusan per siklus (PRD §4.2–§4.4, §9). */
export function WorkflowPanel({
  drawing,
  onDone,
}: {
  drawing: DrawingDetail;
  onDone: (message: string) => void;
}) {
  const confirm = useConfirmation();
  const { steps, actions, available } = drawing.workflow;
  const current = drawing.current;
  const [sheet, setSheet] = useState<Sheet>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [key, setKey] = useState(newKey()),
    [l1, setL1] = useState(''),
    [l2, setL2] = useState(''),
    [people, setPeople] = useState<{ l1: Person[]; l2: Person[] }>({ l1: [], l2: [] }),
    [peopleLoading, setPeopleLoading] = useState(false),
    [revisionNo, setRevisionNo] = useState(nextRevisionNo(drawing.released?.revisionNo ?? '0')),
    [note, setNote] = useState('');
  useEffect(() => {
    if (sheet !== 'reassign' || !current) return;
    setPeopleLoading(true);
    Promise.all([
      getJson<{ people: Person[] }>(`people?for=approver-l1&revision=${current.id}`),
      getJson<{ people: Person[] }>(`people?for=approver-l2&revision=${current.id}`),
    ])
      .then(([a, b]) => setPeople({ l1: a.people, l2: b.people }))
      .catch((e) => setError(e.message))
      .finally(() => setPeopleLoading(false));
  }, [sheet, current]);
  const open = (value: Sheet) => {
    setError('');
    setNote('');
    setL1('');
    setL2('');
    setRevisionNo(nextRevisionNo(drawing.released?.revisionNo ?? '0'));
    setKey(newKey());
    setSheet(value);
  };
  async function run(
    method: 'POST' | 'PATCH',
    path: string,
    body: Record<string, unknown>,
    message: string,
    idempotent = true,
  ) {
    setBusy(true);
    setError('');
    try {
      await sendJson(
        method,
        path,
        { expectedVersion: drawing.version, ...body },
        idempotent ? key : undefined,
      );
      setSheet(null);
      onDone(message);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const l1Step = steps.find((s) => s.level === 1),
    l2Step = steps.find((s) => s.level === 2);
  const reviewable = available.check || available.approveL1 || available.approveL2;
  const anyAction = reviewable || available.reassign || available.newRevision || available.cancelRevision;
  if (!anyAction && !steps.length && !actions.length && !available.makerBlocked) return null;
  return (
    <section className="panel workflow-panel">
      <h2>Alur Persetujuan</h2>
      {available.makerBlocked && (
        <p className="notice warning" role="status">
          Anda owner, pembuat atau pengirim revisi ini, sehingga tidak dapat memutus Draft Review, Technical
          Check, atau Approval (maker-checker).
        </p>
      )}
      {!!steps.length && current && current.status.startsWith('waiting_approval') && (
        <dl className="meta-list">
          {[l1Step, l2Step].map(
            (s, i) =>
              s && (
                <div key={s.level} className="contents">
                  <dt>{approvalLevels[(i + 1) as 1 | 2]}</dt>
                  <dd>
                    {s.assignee.name}
                    {s.decided && <span className="badge success">Diputus</span>}
                    {s.inactive && !s.decided && <span className="badge orange">Tidak aktif</span>}
                  </dd>
                </div>
              ),
          )}
          {!l2Step && l1Step && (
            <>
              <dt>Approval</dt>
              <dd className="muted">Tidak dipakai; Technical Check langsung merilis drawing.</dd>
            </>
          )}
        </dl>
      )}
      {error && !sheet && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      {anyAction && (
        <div className="detail-actions">
          {reviewable && (
            <a className="button primary" href={`/drawings/library/${drawing.id}/review`}>
              {available.check ? 'Draft Review' : available.approveL1 ? 'Technical Check' : 'Approval'}
            </a>
          )}
          {available.reassign && (
            <Button className="secondary" onClick={() => open('reassign')}>
              Ubah penugasan
            </Button>
          )}
          {available.newRevision && (
            <Button className="secondary" onClick={() => open('revision')}>
              Buat revisi baru
            </Button>
          )}
          {available.cancelRevision && (
            <Button className="danger" onClick={() => open('cancel')}>
              Batalkan revisi
            </Button>
          )}
        </div>
      )}
      {!!actions.length && (
        <>
          <h3>Riwayat Persetujuan</h3>
          <ul className="timeline-list">
            {actions.map((a) => (
              <li key={a.id}>
                <span className="revision-row">
                  <strong>{approvalLevels[a.level]}</strong>
                  <span className={`badge ${a.decision === 'approved' ? 'success' : 'orange'}`}>
                    {a.decision === 'approved' ? 'Disetujui' : 'Ditolak'}
                  </span>
                  <small className="muted">Siklus {a.cycle}</small>
                </span>
                <small className="muted">
                  {a.actor.name}
                  {a.actorRole
                    ? ` (${drawingsRoleLabels[a.actorRole as keyof typeof drawingsRoleLabels] ?? a.actorRole})`
                    : ''}{' '}
                  · {formatWib(a.createdAt)}
                </small>
                {a.note && <span>{a.note}</span>}
                {!!a.attachments.length && (
                  <ul className="attachment-list">
                    {a.attachments.map((f) => (
                      <li key={f.id}>
                        <a href={`/drawings/api/attachments/${f.id}`} target="_blank" rel="noopener">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={`/drawings/api/attachments/${f.id}?variant=thumb`}
                            alt={f.name}
                            width={72}
                            height={72}
                            loading="lazy"
                          />
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      <Overlay open={sheet === 'reassign'} onClose={() => setSheet(null)} title="Ubah penugasan" kind="sheet">
        <form
          className="form-stack"
          onSubmit={(e) => {
            e.preventDefault();
            const body: Record<string, unknown> = {};
            if (l1) body.approverL1Id = l1;
            if (l2) body.approverL2Id = l2 === 'none' ? null : l2;
            void run(
              'PATCH',
              `revisions/${current?.id}/approval-plan`,
              body,
              'Rencana persetujuan diperbarui.',
              false,
            );
          }}
        >
          {error && (
            <p className="notice error" role="alert">
              {error}
            </p>
          )}
          {current?.status === 'waiting_approval_1' && (
            <label>
              Engineer (Checker) (saat ini: {l1Step?.assignee.name ?? '–'})
              <Select disabled={peopleLoading} value={l1} onChange={(e) => setL1(e.target.value)}>
                <option value="">{peopleLoading ? 'Memuat kandidat…' : 'Tidak diubah'}</option>
                {people.l1.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name + (p.position ? ` · ${p.position}` : '')}
                  </option>
                ))}
              </Select>
            </label>
          )}
          <label>
            Approver (saat ini: {l2Step?.assignee.name ?? 'tidak dipakai'})
            <Select disabled={peopleLoading} value={l2} onChange={(e) => setL2(e.target.value)}>
              <option value="">{peopleLoading ? 'Memuat kandidat…' : 'Tidak diubah'}</option>
              {current?.status === 'waiting_approval_1' && l2Step && (
                <option value="none">Tanpa Approver</option>
              )}
              {people.l2.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name + (p.position ? ` · ${p.position}` : '')}
                </option>
              ))}
            </Select>
          </label>
          <p className="fine">Pengguna yang terkena maker-checker tidak ditampilkan.</p>
          <Button className="primary" busy={busy} disabled={!l1 && !l2}>
            Simpan penugasan
          </Button>
        </form>
      </Overlay>
      <Overlay
        open={sheet === 'revision'}
        onClose={() => setSheet(null)}
        title="Buat revisi baru"
        kind="sheet"
      >
        <form
          className="form-stack"
          onSubmit={(e) => {
            e.preventDefault();
            void run(
              'POST',
              `drawings/${drawing.id}/revisions`,
              { revisionNo, changeNote: note },
              'Revisi baru dibuat sebagai draft.',
            );
          }}
        >
          {error && (
            <p className="notice error" role="alert">
              {error}
            </p>
          )}
          <p className="fine">
            Released Drawing Rev {drawing.released?.revisionNo} tetap berlaku dan dapat dibuka sampai revisi
            baru dirilis.
          </p>
          <label>
            Rev
            <Input
              required
              maxLength={20}
              pattern="[A-Za-z0-9.\-]{1,20}"
              value={revisionNo}
              onChange={(e) => setRevisionNo(e.target.value)}
            />
          </label>
          <label>
            Catatan Revisi
            <Textarea maxLength={1000} rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <Button className="primary" busy={busy}>
            Buat revisi baru
          </Button>
        </form>
      </Overlay>
      <Overlay open={sheet === 'cancel'} onClose={() => setSheet(null)} title="Batalkan revisi" kind="sheet">
        <form
          className="form-stack"
          onSubmit={(e) => {
            e.preventDefault();
            void run(
              'POST',
              `revisions/${current?.id}/cancel`,
              { reason: note },
              'Revisi dibatalkan. Released Drawing sebelumnya tetap berlaku.',
            );
          }}
        >
          {error && (
            <p className="notice error" role="alert">
              {error}
            </p>
          )}
          <p className="fine">Revisi menjadi Dibatalkan. Data dan file tetap tersimpan.</p>
          <label>
            Alasan pembatalan
            <Textarea
              required
              maxLength={500}
              rows={3}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <Button className="danger" busy={busy}>
            Batalkan revisi
          </Button>
        </form>
      </Overlay>
    </section>
  );
}
