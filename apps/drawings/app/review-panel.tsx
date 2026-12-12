'use client';
import { useCallback, useEffect, useState } from 'react';
import { Button, Select, Textarea, useConfirmation } from '@plant/ui';
import { approvalLevels, type DrawingDetail, type StampPlacement } from '@plant/contracts';
import { formatWib, getJson, newKey, sendJson } from './client-api';
import { ClampText } from './clamp-text';
import { ImageUpload } from './image-upload';
import { PdfViewer } from './pdf-viewer';
import { StatusBadge } from './status-badge';

type Person = { id: string; name: string; position: string };

/** Ruang tinjau: viewer besar berdampingan dengan panel keputusan (PRD §9). */
export function ReviewPanel({ drawing }: { drawing: DrawingDetail }) {
  const confirm = useConfirmation();
  const rev = drawing.current!;
  const { available, steps } = drawing.workflow;
  const level = available.check ? 0 : available.approveL1 ? 1 : 2;
  const priorDecisions = drawing.workflow.actions
    .filter(
      (action) =>
        action.revisionId === rev.id &&
        action.cycle === rev.cycle &&
        action.level < level &&
        action.decision === 'approved',
    )
    .sort((a, b) => a.level - b.level);
  const [decision, setDecision] = useState<'approve' | 'reject'>('approve'),
    [note, setNote] = useState(''),
    [attachments, setAttachments] = useState<string[]>([]),
    [l1, setL1] = useState(''),
    [l2, setL2] = useState(''),
    [people, setPeople] = useState<{ l1: Person[]; l2: Person[] }>({ l1: [], l2: [] }),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [key, setKey] = useState(newKey());
  const onAttachments = useCallback((ids: string[]) => setAttachments(ids), []);
  useEffect(() => {
    if (level !== 0) return;
    Promise.all([
      getJson<{ people: Person[] }>(`people?for=approver-l1&revision=${rev.id}`),
      getJson<{ people: Person[] }>(`people?for=approver-l2&revision=${rev.id}`),
    ])
      .then(([a, b]) => setPeople({ l1: a.people, l2: b.people }))
      .catch((e) => setError(e.message));
  }, [level, rev.id]);
  const [stampPlacement, setStampPlacement] = useState(rev.stampPlacement);
  const changeStampPlacement = (position: StampPlacement) => {
    setKey(newKey());
    setStampPlacement(position);
  };
  const path = level === 0 ? 'check' : level === 1 ? 'approve-l1' : 'approve-l2';
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const label = decision === 'approve' ? 'Setujui' : 'Tolak';
    const identity = (drawing.number ?? drawing.title ?? 'Drawing') + ' · Rev ' + rev.revisionNo;
    const willRelease = level === 2 || (level === 1 && !steps.some((step) => step.level === 2));
    const consequence =
      decision === 'reject'
        ? 'Revisi dikembalikan ke Drafter.'
        : willRelease
          ? 'Revisi ini akan terbit sebagai Final Drawing.'
          : level === 0
            ? 'Revisi diteruskan ke Approver L1 dan posisi QR dikunci.'
            : 'Revisi diteruskan ke Final Approver.';
    if (
      !(await confirm(identity + '. ' + consequence, {
        title: label + ' ' + approvalLevels[level] + '?',
        variant: decision === 'reject' ? 'danger' : 'primary',
        confirmLabel: label,
      }))
    )
      return;
    setBusy(true);
    setError('');
    try {
      const body: Record<string, unknown> = { expectedVersion: drawing.version, decision, note };
      if (decision === 'reject') body.attachmentIds = attachments;
      if (level === 0 && decision === 'approve') {
        body.approverL1Id = l1;
        body.approverL2Id = l2 || null;
        if (stampPlacement) body.stampPlacement = stampPlacement;
      }
      await sendJson('POST', `revisions/${rev.id}/${path}`, body, key);
      location.assign(`/drawings/library/${drawing.id}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }
  const change =
    <T,>(setter: (v: T) => void) =>
    (v: T) => {
      setKey(newKey());
      setter(v);
    };
  return (
    <>
      <a className="button secondary review-jump" href="#review-decision">
        Ke keputusan {approvalLevels[level]}
      </a>
      <div className="review-room">
        <section
          className="panel review-drawing"
          id="review-drawing"
          tabIndex={-1}
          aria-label="File yang ditinjau"
        >
          <PdfViewer
            url={rev.hasFile ? `/drawings/api/revisions/${rev.id}/file?intent=view` : null}
            tileBaseUrl={rev.hasFile ? `/drawings/api/revisions/${rev.id}` : null}
            title={`${drawing.number ?? 'Drawing'} Rev ${rev.revisionNo}`}
            stampOverlay={
              rev.hasFile && (level > 0 || decision === 'approve')
                ? {
                    target: 'revisions/' + rev.id,
                    revisionNo: rev.revisionNo,
                    placement: stampPlacement,
                    locked: level > 0,
                    approvedBy: steps.find(
                      (step) => step.level === (steps.some((s) => s.level === 2) ? 2 : 1),
                    )?.assignee.name,
                    ...(level === 0 ? { onPlacementChange: changeStampPlacement } : {}),
                  }
                : undefined
            }
            watermark="Belum final"
            height="calc(100vh - 240px)"
          />
        </section>
        <section className="panel" id="review-decision" tabIndex={-1} aria-labelledby="review-decision-title">
          <div className="panel-head">
            <h2 id="review-decision-title">{approvalLevels[level]}</h2>
            <a className="review-jump" href="#review-drawing">
              Ke gambar
            </a>
          </div>
          <dl className="meta-list">
            <dt>Revisi</dt>
            <dd>
              Rev {rev.revisionNo} · Siklus {rev.cycle} <StatusBadge status={rev.status} />
            </dd>
            <dt>Drawn by</dt>
            <dd>{drawing.owner.name}</dd>
            <dt>Dikirim</dt>
            <dd>{formatWib(rev.submittedAt)}</dd>
            {rev.changeNote && (
              <>
                <dt>Change Note</dt>
                <dd>{rev.changeNote}</dd>
              </>
            )}
            {level > 0 &&
              steps
                .filter((step) => !priorDecisions.some((action) => action.level === step.level))
                .map((s) => (
                  <div className="contents" key={s.level}>
                    <dt>{approvalLevels[s.level]}</dt>
                    <dd>{s.assignee.name}</dd>
                  </div>
                ))}
          </dl>
          {priorDecisions.length > 0 && (
            <details className="review-prior-decisions" open>
              <summary>Keputusan pada siklus ini</summary>
              <ul className="timeline-list">
                {priorDecisions.map((action) => (
                  <li key={action.id}>
                    <strong>{approvalLevels[action.level]} disetujui</strong>
                    <small className="muted">
                      {action.actor.name} · {formatWib(action.createdAt)}
                    </small>
                    {action.note && <ClampText>{action.note}</ClampText>}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <form className="form-stack" onSubmit={submit}>
            {error && (
              <p className="notice error" role="alert">
                {error}
              </p>
            )}
            <fieldset className="decision-choice">
              <legend className="sr-only">Keputusan</legend>
              <Button
                type="button"
                className="secondary"
                aria-pressed={decision === 'approve'}
                onClick={() => change(setDecision)('approve')}
              >
                Setujui
              </Button>
              <Button
                type="button"
                className="secondary"
                aria-pressed={decision === 'reject'}
                onClick={() => change(setDecision)('reject')}
              >
                Tolak
              </Button>
            </fieldset>
            {level === 0 && decision === 'approve' && (
              <>
                <label>
                  Approver L1 (wajib)
                  <Select required value={l1} onChange={(e) => change(setL1)(e.target.value)}>
                    <option value="">Pilih Approver L1</option>
                    {people.l1.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name + (p.position ? ` — ${p.position}` : '')}
                      </option>
                    ))}
                  </Select>
                </label>
                <label>
                  Final Approval (opsional)
                  <Select value={l2} onChange={(e) => change(setL2)(e.target.value)}>
                    <option value="">Tanpa Final Approval</option>
                    {people.l2.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name + (p.position ? ` — ${p.position}` : '')}
                      </option>
                    ))}
                  </Select>
                </label>
                <p className="fine">
                  Tanpa Final Approval, persetujuan Approval L1 langsung menyelesaikan revisi.
                </p>
              </>
            )}
            <label>
              Catatan{decision === 'reject' ? ' (wajib)' : ' (opsional)'}
              <Textarea
                required={decision === 'reject'}
                maxLength={1000}
                rows={4}
                value={note}
                onChange={(e) => change(setNote)(e.target.value)}
              />
            </label>
            {decision === 'reject' && <ImageUpload onChange={onAttachments} />}
            <Button className={decision === 'reject' ? 'danger' : 'primary'} busy={busy}>
              {decision === 'approve' ? `Setujui ${approvalLevels[level]}` : `Tolak ${approvalLevels[level]}`}
            </Button>
            {decision === 'reject' && (
              <p className="fine">
                Reject mengembalikan revisi ke owner untuk diperbaiki dan di-submit ulang.
              </p>
            )}
          </form>
        </section>
      </div>
    </>
  );
}
