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
    [peopleLoading, setPeopleLoading] = useState(level === 0),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [key, setKey] = useState(newKey());
  const onAttachments = useCallback((ids: string[]) => setAttachments(ids), []);
  useEffect(() => {
    if (level !== 0) return;
    setPeopleLoading(true);
    Promise.all([
      getJson<{ people: Person[] }>(`people?for=approver-l1&revision=${rev.id}`),
      getJson<{ people: Person[] }>(`people?for=approver-l2&revision=${rev.id}`),
    ])
      .then(([a, b]) => setPeople({ l1: a.people, l2: b.people }))
      .catch((e) => setError(e.message))
      .finally(() => setPeopleLoading(false));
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
          ? 'Revisi ini akan diterbitkan sebagai Released Drawing.'
          : level === 0
            ? 'Revisi diteruskan ke Engineer (Checker) untuk Technical Check dan posisi QR dikunci.'
            : 'Revisi diteruskan ke Approver untuk Approval.';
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
  const previewApprover =
    level === 0
      ? (people.l2.find((p) => p.id === l2)?.name ?? people.l1.find((p) => p.id === l1)?.name)
      : steps.find((step) => step.level === (steps.some((s) => s.level === 2) ? 2 : 1))?.assignee.name;
  return (
    <>
      <a className="button secondary review-jump" href="#review-decision">
        Ke keputusan {approvalLevels[level]}
      </a>
      <div className="review-room">
        <section
          className="panel viewer-panel review-drawing"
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
                    approvedBy: previewApprover,
                    ...(level === 0 ? { onPlacementChange: changeStampPlacement } : {}),
                  }
                : undefined
            }
            watermark="NOT FOR USE"
            height="calc(100dvh - 240px)"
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
            <dd className="revision-row">
              <span>
                Rev {rev.revisionNo} · Siklus {rev.cycle}
              </span>
              <StatusBadge status={rev.status} />
            </dd>
            <dt>Drawn by</dt>
            <dd>{drawing.owner.name}</dd>
            <dt>Dikirim</dt>
            <dd>{formatWib(rev.submittedAt)}</dd>
            {rev.changeNote && (
              <>
                <dt className="is-stacked">Catatan Revisi</dt>
                <dd className="is-stacked">{rev.changeNote}</dd>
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
          <form className="form-stack review-decision-form" onSubmit={submit}>
            {error && (
              <p className="notice error" role="alert">
                {error}
              </p>
            )}
            <fieldset className="decision-choice">
              <legend>Keputusan</legend>
              <div className="segmented decision-segmented">
                <button
                  type="button"
                  data-choice="approve"
                  aria-pressed={decision === 'approve'}
                  onClick={() => change(setDecision)('approve')}
                >
                  Setujui
                </button>
                <button
                  type="button"
                  data-choice="reject"
                  aria-pressed={decision === 'reject'}
                  onClick={() => change(setDecision)('reject')}
                >
                  Tolak
                </button>
              </div>
            </fieldset>
            {level === 0 && decision === 'approve' && (
              <>
                <label>
                  Engineer (Checker) (wajib)
                  <Select
                    required
                    disabled={peopleLoading}
                    value={l1}
                    onChange={(e) => change(setL1)(e.target.value)}
                  >
                    <option value="">
                      {peopleLoading
                        ? 'Memuat daftar Engineer…'
                        : people.l1.length
                          ? 'Pilih Engineer (Checker)'
                          : 'Belum ada Engineer (Checker) tersedia'}
                    </option>
                    {people.l1.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name + (p.position ? ` · ${p.position}` : '')}
                      </option>
                    ))}
                  </Select>
                </label>
                <label>
                  Approver (opsional)
                  <Select disabled={peopleLoading} value={l2} onChange={(e) => change(setL2)(e.target.value)}>
                    <option value="">{peopleLoading ? 'Memuat daftar Approver…' : 'Tanpa Approver'}</option>
                    {people.l2.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name + (p.position ? ` · ${p.position}` : '')}
                      </option>
                    ))}
                  </Select>
                </label>
                <p className="fine">Tanpa Approver, persetujuan Technical Check langsung merilis drawing.</p>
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
                Penolakan mengembalikan revisi ke Drafter untuk diperbaiki dan dikirim ulang.
              </p>
            )}
          </form>
        </section>
      </div>
    </>
  );
}
