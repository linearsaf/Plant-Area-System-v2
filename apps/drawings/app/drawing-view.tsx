'use client';
import { useEffect, useRef, useState } from 'react';
import {
  Button,
  Icon,
  Input,
  Overlay,
  Select,
  Textarea,
  Toast,
  YoloConfirmDialog,
  useConfirmation,
  useYoloMode,
  yoloFetch,
} from '@plant/ui';
import {
  requiresTypedYoloConfirmation,
  revisionStatusLabels,
  revisionStatuses,
  splitHacs,
  type DrawingDetail,
  type DrawingsMasters,
  type RevisionStatus,
  type RevisionSummary,
  type TimelineEntry,
  type YoloImpactPreview,
} from '@plant/contracts';
import { formatWib, getJson, newKey, sendJson } from './client-api';
import { actionLabels } from './action-labels';
import { ClampText } from './clamp-text';
import { PdfViewer } from './pdf-viewer';
import { LegacyBadge, StatusBadge } from './status-badge';
import { WorkflowPanel } from './workflow-panel';

type Person = { id: string; name: string; position: string };

/** Revisi yang ditampilkan: Final Drawing berlaku, atau revisi kerja bila belum ada rilis. */
function shown(d: DrawingDetail): RevisionSummary | null {
  return d.released ?? d.current;
}

export function DrawingView({ drawing }: { drawing: DrawingDetail }) {
  const confirm = useConfirmation();
  const yolo = useYoloMode();
  const primary = shown(drawing);
  const [selected, setSelected] = useState<RevisionSummary | null>(primary),
    [timeline, setTimeline] = useState<TimelineEntry[] | null>(null),
    [timelineError, setTimelineError] = useState(''),
    [toast, setToast] = useState(''),
    [error, setError] = useState(''),
    [sheet, setSheet] = useState<'void' | 'owner' | 'yolo-edit' | null>(null),
    [reason, setReason] = useState(''),
    [owner, setOwner] = useState(''),
    [people, setPeople] = useState<Person[]>([]),
    [peopleLoading, setPeopleLoading] = useState(false),
    [busy, setBusy] = useState(false),
    [key, setKey] = useState(newKey());

  const [masters, setMasters] = useState<DrawingsMasters | null>(null);
  const [editNumber, setEditNumber] = useState(drawing.number ?? '');
  const [editTitle, setEditTitle] = useState(drawing.title ?? '');
  const [editHac, setEditHac] = useState(drawing.hac);
  const [editOtherHacs, setEditOtherHacs] = useState(drawing.otherHacs.join(', '));
  const [editDisciplineId, setEditDisciplineId] = useState(drawing.disciplineId ?? '');
  const [editDescription, setEditDescription] = useState(drawing.description);
  const [editOwnerId, setEditOwnerId] = useState(drawing.owner.id);
  const [editWorkStatus, setEditWorkStatus] = useState<RevisionStatus>(
    (drawing.current?.status ?? drawing.released?.status ?? 'draft') as RevisionStatus,
  );
  const [editSource, setEditSource] = useState<'standard' | 'legacy'>(drawing.source);
  const [editLegacyNote, setEditLegacyNote] = useState(drawing.legacyNote ?? '');
  const [editUnvoid, setEditUnvoid] = useState(false);

  const [yoloDeleteTarget, setYoloDeleteTarget] = useState<{
    kind: 'drawing' | 'revision';
    id: string;
    label: string;
    preview: YoloImpactPreview;
  } | null>(null);
  const [yoloDeleteBusy, setYoloDeleteBusy] = useState(false);
  const [yoloDeleteError, setYoloDeleteError] = useState('');
  const p = drawing.permissions;
  const [menu, setMenu] = useState(false);
  // Phone layout only: viewer and data share one column, so tabs switch between them.
  const [pane, setPane] = useState<'drawing' | 'info'>('drawing');
  const [isCompactPane, setIsCompactPane] = useState(false);
  const paneTabs = useRef<(HTMLButtonElement | null)[]>([]);
  const panes = [
    { id: 'drawing', label: 'Gambar' },
    { id: 'info', label: 'Info & Revisi' },
  ] as const;
  const choosePane = (id: 'drawing' | 'info') => {
    setPane(id);
    paneTabs.current[id === 'drawing' ? 0 : 1]?.focus();
  };
  useEffect(() => {
    const mq = matchMedia('(max-width: 959px)');
    const sync = () => setIsCompactPane(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);
  const menuButton = useRef<HTMLButtonElement>(null);
  const hasActions = p.edit || p.correct || p.transferOwner || p.void;
  const openActionSheet = (next: 'void' | 'owner') => {
    setMenu(false);
    setError('');
    setReason('');
    setOwner('');
    setKey(newKey());
    setSheet(next);
  };
  useEffect(() => {
    if (!p.timeline) return;
    const abort = new AbortController();
    setTimeline(null);
    setTimelineError('');
    getJson<{ items: TimelineEntry[] }>(`drawings/${drawing.id}/timeline`, abort.signal)
      .then((d) => setTimeline(d.items))
      .catch((e) => !abort.signal.aborted && setTimelineError((e as Error).message));
    return () => abort.abort();
  }, [drawing.id, p.timeline]);
  useEffect(() => {
    if (sheet !== 'owner' && sheet !== 'yolo-edit') return;
    setPeopleLoading(true);
    getJson<{ people: Person[] }>('people?for=owner')
      .then((d) =>
        setPeople(sheet === 'owner' ? d.people.filter((x) => x.id !== drawing.owner.id) : d.people),
      )
      .catch((e) => setError(e.message))
      .finally(() => setPeopleLoading(false));
    if (sheet === 'yolo-edit' && !masters) {
      getJson<DrawingsMasters>('masters')
        .then((m) => setMasters(m))
        .catch(() => undefined);
    }
  }, [sheet, drawing.owner.id, masters]);
  const fileUrl = (r: RevisionSummary, intent = 'view') =>
    `/drawings/api/revisions/${r.id}/file?intent=${intent}`;
  const isFinal = selected?.status === 'completed' && !drawing.voided;
  const watermark =
    selected && selected.status !== 'completed'
      ? selected.status === 'obsolete'
        ? 'OBSOLETE'
        : selected.status === 'cancelled'
          ? 'DIBATALKAN'
          : selected.status.startsWith('waiting_')
            ? 'NOT FOR USE'
            : 'DRAFT'
      : drawing.voided
        ? 'VOID'
        : undefined;

  async function run(
    path: string,
    body: Record<string, unknown>,
    success: string,
    mutationKey = key,
    onError = setError,
  ) {
    setBusy(true);
    setError('');
    try {
      await sendJson('POST', path, { expectedVersion: drawing.version, ...body }, mutationKey);
      setToast(success);
      setSheet(null);
      setTimeout(() => location.reload(), 600);
    } catch (e) {
      onError((e as Error).message);
      setBusy(false);
    }
  }

  const current = drawing.current;
  const submitKey = useRef(newKey());
  const [submitError, setSubmitError] = useState('');
  return (
    <>
      <div role="tablist" aria-label="Bagian drawing" className="segmented detail-tabs">
        {panes.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => {
              paneTabs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`pane-tab-${t.id}`}
            aria-controls={`pane-${t.id}`}
            aria-selected={pane === t.id}
            tabIndex={pane === t.id ? 0 : -1}
            className={pane === t.id ? 'is-active' : ''}
            onClick={() => setPane(t.id)}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
              e.preventDefault();
              choosePane(panes[(i + 1) % 2].id);
            }}
          >
            {t.label}
          </button>
        ))}
      </div>
      {drawing.voided && (
        <p className="notice error" role="status">
          Drawing dibatalkan {formatWib(drawing.voided.at)} oleh {drawing.voided.by.name}. Alasan:{' '}
          {drawing.voided.reason}
        </p>
      )}
      {drawing.revising && <p className="notice info">Revisi berikutnya sedang diproses.</p>}
      {selected && primary && selected.id !== primary.id && (
        <div
          className={
            selected.status === 'obsolete' ? 'notice warning revision-notice' : 'notice info revision-notice'
          }
          role="status"
        >
          <span>
            Anda melihat Rev {selected.revisionNo} ({revisionStatusLabels[selected.status]}).{' '}
            {drawing.released
              ? `Released Drawing berlaku: Rev ${primary.revisionNo}.`
              : `Revisi kerja saat ini: Rev ${primary.revisionNo}.`}
          </span>
          <Button
            className="small secondary"
            onClick={() => {
              setSelected(primary);
              setPane('drawing');
            }}
          >
            Tampilkan Rev {primary.revisionNo}
          </Button>
        </div>
      )}
      <div className="drawing-detail" data-pane={pane}>
        <section
          className="panel viewer-panel"
          id="pane-drawing"
          role={isCompactPane ? 'tabpanel' : undefined}
          aria-labelledby={isCompactPane ? 'pane-tab-drawing' : undefined}
        >
          {selected ? (
            <PdfViewer
              url={selected.hasFile ? fileUrl(selected) : null}
              tileBaseUrl={selected.hasFile ? `/drawings/api/revisions/${selected.id}` : null}
              title={`${drawing.number ?? 'Drawing'} Rev ${selected.revisionNo}`}
              watermark={watermark}
              stampOverlay={
                selected.hasFile && !selected.completedAt && selected.stampPlacement
                  ? {
                      target: 'revisions/' + selected.id,
                      revisionNo: selected.revisionNo,
                      placement: selected.stampPlacement,
                      locked:
                        selected.status === 'waiting_approval_1' || selected.status === 'waiting_approval_2',
                    }
                  : undefined
              }
              downloadUrl={isFinal ? fileUrl(selected, 'download') : undefined}
              printUrl={isFinal ? fileUrl(selected, 'print') : undefined}
            />
          ) : (
            <p className="muted">Belum ada revisi yang dapat ditampilkan.</p>
          )}
        </section>
        <div
          className="detail-side"
          id="pane-info"
          role={isCompactPane ? 'tabpanel' : undefined}
          aria-labelledby={isCompactPane ? 'pane-tab-info' : undefined}
        >
          {current &&
            ((drawing.workflow.available.submit && selected?.id !== current.id) ||
              ((drawing.workflow.available.submit || p.edit) && selected?.id === current.id)) && (
              <section className="panel drawing-next-action">
                <h2>{selected?.id === current.id ? 'Tindakan Draft' : 'Revisi Kerja'}</h2>
                {submitError && (
                  <p className="notice error" role="alert">
                    {submitError}
                  </p>
                )}
                <div className="detail-actions">
                  {drawing.workflow.available.submit && selected?.id !== current.id && (
                    <Button
                      className="secondary"
                      onClick={() => {
                        setSelected(current);
                        choosePane('drawing');
                      }}
                    >
                      Tampilkan revisi kerja Rev {current.revisionNo}
                    </Button>
                  )}
                  {selected?.id === current.id && p.edit && current.status.endsWith('_rejected') && (
                    <a className="button primary" href={`/drawings/library/${drawing.id}/edit`}>
                      Edit draft
                    </a>
                  )}
                  {selected?.id === current.id && drawing.workflow.available.submit && (
                    <Button
                      className={current.status.endsWith('_rejected') && p.edit ? 'secondary' : 'primary'}
                      busy={busy}
                      onClick={async () => {
                        if (
                          !(await confirm(
                            'Kirim Rev ' +
                              current.revisionNo +
                              ' ke Draft Review? Revisi tidak dapat diedit selama ditinjau.',
                            {
                              confirmLabel: 'Kirim ke Draft Review',
                              variant: 'primary',
                            },
                          ))
                        )
                          return;
                        setSubmitError('');
                        await run(
                          'revisions/' + current.id + '/submit',
                          {},
                          'Revisi dikirim ke Draft Review.',
                          submitKey.current,
                          setSubmitError,
                        );
                      }}
                    >
                      Kirim Rev {current.revisionNo} ke Draft Review
                    </Button>
                  )}
                  {selected?.id === current.id && p.edit && !current.status.endsWith('_rejected') && (
                    <a
                      className={drawing.workflow.available.submit ? 'button secondary' : 'button primary'}
                      href={`/drawings/library/${drawing.id}/edit`}
                    >
                      Edit draft
                    </a>
                  )}
                </div>
              </section>
            )}
          <section className="panel">
            <div className="panel-head">
              <h2>Identitas Drawing</h2>
              {hasActions && (
                <>
                  <button
                    ref={menuButton}
                    type="button"
                    className="icon-button ghost"
                    aria-label="Aksi drawing"
                    aria-haspopup="menu"
                    aria-expanded={menu}
                    title="Aksi drawing"
                    onClick={() => setMenu(true)}
                  >
                    <Icon name="more" strokeWidth={3} />
                  </button>
                  <Overlay
                    open={menu}
                    onClose={() => setMenu(false)}
                    title="Aksi drawing"
                    kind="menu"
                    placement="bottom-end"
                    anchor={menuButton}
                    hideTitle
                  >
                    <div className="menu-list" role="menu" aria-label="Aksi drawing">
                      {p.edit && (
                        <a
                          className="menu-item"
                          role="menuitem"
                          href={`/drawings/library/${drawing.id}/edit`}
                        >
                          <Icon name="drawing" />
                          <span>Edit draft</span>
                        </a>
                      )}
                      {p.correct && !p.edit && (
                        <a
                          className="menu-item"
                          role="menuitem"
                          href={`/drawings/library/${drawing.id}/edit?correct=1`}
                        >
                          <Icon name="settings" />
                          <span>Koreksi metadata</span>
                        </a>
                      )}
                      {p.transferOwner && (
                        <button
                          type="button"
                          className="menu-item"
                          role="menuitem"
                          onClick={() => openActionSheet('owner')}
                        >
                          <Icon name="user" />
                          <span>Alihkan owner</span>
                        </button>
                      )}
                      {p.void && (
                        <button
                          type="button"
                          className="menu-item is-danger"
                          role="menuitem"
                          onClick={() => openActionSheet('void')}
                        >
                          <Icon name="x" />
                          <span>Batalkan drawing</span>
                        </button>
                      )}
                    </div>
                  </Overlay>
                </>
              )}
            </div>
            <dl className="meta-list">
              <dt>Drawing No.</dt>
              <dd className="code-text">{drawing.number || 'Belum diisi'}</dd>
              <dt>Drawing Title</dt>
              <dd>{drawing.title || 'Belum diisi'}</dd>
              <dt>HAC/SAC</dt>
              <dd className="code-text">{drawing.hac}</dd>
              {drawing.otherHacs.length > 0 && (
                <>
                  <dt>HAC/SAC lain</dt>
                  <dd className="code-text">{drawing.otherHacs.join(', ')}</dd>
                </>
              )}
              <dt>Discipline</dt>
              <dd>{drawing.discipline ?? 'Belum diisi'}</dd>
              <dt>Drawn by</dt>
              <dd>{drawing.owner.name}</dd>
              {drawing.source === 'legacy' && (
                <>
                  <dt>Diunggah oleh</dt>
                  <dd>{drawing.uploadedBy.name}</dd>
                  <dt>Sumber</dt>
                  <dd>
                    <LegacyBadge />
                  </dd>
                  <dt className="is-stacked">Catatan Legacy</dt>
                  <dd className="is-stacked">
                    {drawing.legacyNote ? <ClampText>{drawing.legacyNote}</ClampText> : '–'}
                  </dd>
                </>
              )}
              {drawing.description && (
                <>
                  <dt className="is-stacked">Deskripsi</dt>
                  <dd className="is-stacked">
                    <ClampText>{drawing.description}</ClampText>
                  </dd>
                </>
              )}
            </dl>
          </section>
          <WorkflowPanel
            drawing={drawing}
            onDone={(message) => {
              setToast(message);
              setTimeout(() => location.reload(), 600);
            }}
          />
          <section className="panel">
            <h2>{p.seeWip ? 'Riwayat Revisi' : 'Revisi Aktif'}</h2>
            <ul className="revision-list">
              {drawing.revisions.map((r) => (
                <li key={r.id}>
                  <div className="revision-row">
                    <strong>Rev {r.revisionNo}</strong>
                    <StatusBadge status={r.status} />
                    {r.id === drawing.released?.id && r.status !== 'completed' && (
                      <span className="badge success">Released</span>
                    )}
                    {r.hasFile && (
                      <Button
                        className="small ghost"
                        aria-pressed={selected?.id === r.id}
                        onClick={() => {
                          setSelected(r);
                          setPane('drawing');
                        }}
                      >
                        {selected?.id === r.id ? (
                          <>
                            <Icon name="check" /> Ditampilkan
                          </>
                        ) : (
                          'Tampilkan'
                        )}
                      </Button>
                    )}
                  </div>
                  <small className="muted">
                    {r.completedAt
                      ? `Selesai ${formatWib(r.completedAt)}`
                      : `Dibuat ${formatWib(r.createdAt)}`}{' '}
                    · {r.pageCount ? `${r.pageCount} halaman` : 'Belum ada file'}
                  </small>
                  {r.changeNote && <small>{r.changeNote}</small>}
                  {yolo.active && drawing.revisions.length >= 2 && (
                    <div style={{ marginTop: 4 }}>
                      <Button
                        type="button"
                        className="danger small"
                        disabled={yoloDeleteBusy}
                        onClick={async () => {
                          setYoloDeleteBusy(true);
                          setYoloDeleteError('');
                          try {
                            const preview = await yoloFetch<YoloImpactPreview>(
                              `/drawings/api/yolo/revisions/${r.id}/preview-delete`,
                              { method: 'POST', body: JSON.stringify({}) },
                            );
                            setYoloDeleteTarget({
                              kind: 'revision',
                              id: r.id,
                              label: `Rev ${r.revisionNo}`,
                              preview,
                            });
                          } catch (e) {
                            setToast((e as Error).message);
                          } finally {
                            setYoloDeleteBusy(false);
                          }
                        }}
                      >
                        <Icon name="trash" />
                        Hapus revisi
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
          {yolo.active && (
            <section className="yolo-danger-zone" aria-label="YOLO-MODE Drawing">
              <div className="yolo-danger-zone-head">
                <strong>YOLO-MODE Drawing</strong>
                <span className="yolo-badge-pill">
                  <Icon name="shield" />
                  YOLO
                </span>
              </div>
              <div className="yolo-danger-actions">
                <Button
                  type="button"
                  className="secondary small"
                  onClick={() => {
                    setError('');
                    setEditNumber(drawing.number ?? '');
                    setEditTitle(drawing.title ?? '');
                    setEditHac(drawing.hac);
                    setEditOtherHacs(drawing.otherHacs.join(', '));
                    setEditDisciplineId(drawing.disciplineId ?? '');
                    setEditDescription(drawing.description);
                    setEditOwnerId(drawing.owner.id);
                    setEditWorkStatus(
                      (drawing.current?.status ?? drawing.released?.status ?? 'draft') as RevisionStatus,
                    );
                    setEditSource(drawing.source);
                    setEditLegacyNote(drawing.legacyNote ?? '');
                    setEditUnvoid(false);
                    setSheet('yolo-edit');
                  }}
                >
                  <Icon name="edit" />
                  Edit paksa (YOLO)
                </Button>
                <Button
                  type="button"
                  className="danger small"
                  disabled={yoloDeleteBusy}
                  onClick={async () => {
                    setYoloDeleteBusy(true);
                    setYoloDeleteError('');
                    try {
                      const preview = await yoloFetch<YoloImpactPreview>(
                        '/drawings/api/yolo/drawings/preview-delete',
                        { method: 'POST', body: JSON.stringify({ ids: [drawing.id] }) },
                      );
                      setYoloDeleteTarget({
                        kind: 'drawing',
                        id: drawing.id,
                        label: drawing.number || drawing.title || drawing.id,
                        preview,
                      });
                    } catch (e) {
                      setToast((e as Error).message);
                    } finally {
                      setYoloDeleteBusy(false);
                    }
                  }}
                >
                  <Icon name="trash" />
                  Hapus Drawing permanen
                </Button>
              </div>
            </section>
          )}
          {p.timeline && (
            <section className="panel">
              <h2>Jejak aktivitas</h2>
              {timelineError ? (
                <p className="notice error" role="alert">
                  {timelineError}
                </p>
              ) : timeline === null ? (
                <p className="muted" role="status">
                  Memuat jejak aktivitas…
                </p>
              ) : !timeline.length ? (
                <p className="muted">Belum ada aktivitas.</p>
              ) : (
                <ul className="timeline-list">
                  {timeline.map((t) => (
                    <li key={t.id}>
                      <strong>{actionLabels[t.action] ?? t.action}</strong>
                      <small className="muted">
                        {t.actor.name} · {formatWib(t.createdAt)}
                      </small>
                      {typeof t.details.reason === 'string' && t.details.reason && (
                        <small>Alasan: {t.details.reason}</small>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </div>
      </div>
      <Overlay open={sheet === 'void'} onClose={() => setSheet(null)} title="Batalkan drawing" kind="sheet">
        <form
          className="form-stack"
          onSubmit={async (e) => {
            e.preventDefault();
            if (
              !(await confirm(
                'Drawing akan masuk tab Batal di Drawing Library. Hentikan penggunaan dokumen ini untuk pekerjaan. Sistem menyimpan data dan file untuk riwayat.',
                { variant: 'danger', confirmLabel: 'Batalkan drawing' },
              ))
            )
              return;
            await run(`drawings/${drawing.id}/void`, { reason }, 'Drawing dibatalkan.');
          }}
        >
          {error && (
            <p className="notice error" role="alert">
              {error}
            </p>
          )}
          <label>
            Alasan pembatalan
            <Textarea
              required
              maxLength={500}
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <Button className="danger" busy={busy}>
            Batalkan drawing
          </Button>
        </form>
      </Overlay>
      <Overlay open={sheet === 'owner'} onClose={() => setSheet(null)} title="Alihkan owner" kind="sheet">
        <form
          className="form-stack"
          onSubmit={(e) => {
            e.preventDefault();
            void run(`drawings/${drawing.id}/owner`, { ownerId: owner, reason }, 'Owner drawing dialihkan.');
          }}
        >
          {error && (
            <p className="notice error" role="alert">
              {error}
            </p>
          )}
          <p className="fine">
            Owner saat ini: {drawing.owner.name}. Hak edit, submit dan revisi baru mengikuti owner.
          </p>
          <label>
            Owner baru (Drawn by)
            <Select
              required
              disabled={peopleLoading}
              value={owner}
              onChange={(e) => setOwner(e.target.value)}
            >
              <option value="">
                {peopleLoading
                  ? 'Memuat daftar pengguna…'
                  : people.length
                    ? 'Pilih pengguna'
                    : 'Tidak ada kandidat owner lain'}
              </option>
              {people.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name + (x.position ? ` · ${x.position}` : '')}
                </option>
              ))}
            </Select>
          </label>
          <label>
            Alasan (opsional)
            <Textarea maxLength={500} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <Button className="primary" busy={busy}>
            Alihkan owner
          </Button>
        </form>
      </Overlay>
      <Overlay
        open={sheet === 'yolo-edit'}
        onClose={() => !busy && setSheet(null)}
        title="Edit paksa Drawing (YOLO)"
        kind="sheet"
      >
        <form
          className="form-stack"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError('');
            try {
              await yoloFetch(`/drawings/api/yolo/drawings/${drawing.id}`, {
                method: 'PATCH',
                body: JSON.stringify({
                  number: editNumber.trim() || null,
                  title: editTitle.trim() || null,
                  hac: editHac,
                  otherHacs: splitHacs(editOtherHacs),
                  disciplineId: editDisciplineId || null,
                  description: editDescription,
                  ownerId: editOwnerId || drawing.owner.id,
                  workStatus: editWorkStatus,
                  source: editSource,
                  legacyNote: editLegacyNote.trim() || null,
                  ...(drawing.voided && editUnvoid ? { unvoid: true } : {}),
                }),
              });
              setToast('Drawing diperbarui paksa (YOLO).');
              setSheet(null);
              setTimeout(() => location.reload(), 500);
            } catch (err) {
              setError((err as Error).message);
              setBusy(false);
            }
          }}
        >
          {error && (
            <p className="notice error" role="alert">
              {error}
            </p>
          )}
          <label>
            Drawing No.
            <Input maxLength={100} value={editNumber} onChange={(e) => setEditNumber(e.target.value)} />
          </label>
          <label>
            Drawing Title
            <Input maxLength={255} value={editTitle} onChange={(e) => setEditTitle(e.target.value)} />
          </label>
          <label>
            HAC/SAC utama
            <Input required maxLength={40} value={editHac} onChange={(e) => setEditHac(e.target.value)} />
          </label>
          <label>
            HAC/SAC lain (pisah koma/baris)
            <Textarea rows={2} value={editOtherHacs} onChange={(e) => setEditOtherHacs(e.target.value)} />
          </label>
          <label>
            Discipline
            <Select value={editDisciplineId} onChange={(e) => setEditDisciplineId(e.target.value)}>
              <option value="">Kosongkan (NULL)</option>
              {(masters?.disciplines ?? []).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                  {!d.active ? ' (nonaktif)' : ''}
                </option>
              ))}
            </Select>
          </label>
          <label>
            Owner (Drawn by)
            <Select value={editOwnerId} onChange={(e) => setEditOwnerId(e.target.value)}>
              <option value={drawing.owner.id}>{drawing.owner.name}</option>
              {people
                .filter((x) => x.id !== drawing.owner.id)
                .map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
            </Select>
          </label>
          <label>
            Status kerja (work_status)
            <Select
              value={editWorkStatus}
              onChange={(e) => setEditWorkStatus(e.target.value as RevisionStatus)}
            >
              {revisionStatuses.map((s) => (
                <option key={s} value={s}>
                  {revisionStatusLabels[s]} ({s})
                </option>
              ))}
            </Select>
          </label>
          <label>
            Sumber
            <Select
              value={editSource}
              onChange={(e) => setEditSource(e.target.value as 'standard' | 'legacy')}
            >
              <option value="standard">standard</option>
              <option value="legacy">legacy</option>
            </Select>
          </label>
          <label>
            Legacy Note
            <Textarea rows={2} value={editLegacyNote} onChange={(e) => setEditLegacyNote(e.target.value)} />
          </label>
          <label>
            Description
            <Textarea rows={3} value={editDescription} onChange={(e) => setEditDescription(e.target.value)} />
          </label>
          {drawing.voided && (
            <label className="yolo-force-check">
              <input type="checkbox" checked={editUnvoid} onChange={(e) => setEditUnvoid(e.target.checked)} />
              <span>
                <strong>Pulihkan dari status Batal (Un-void)</strong>
                <small>Menghapus metadata void dan mengembalikan drawing ke Library.</small>
              </span>
            </label>
          )}
          <div className="form-actions">
            <Button type="button" className="secondary" disabled={busy} onClick={() => setSheet(null)}>
              Batal
            </Button>
            <Button type="submit" className="danger" busy={busy}>
              Simpan paksa (YOLO)
            </Button>
          </div>
        </form>
      </Overlay>
      <YoloConfirmDialog
        open={!!yoloDeleteTarget}
        onClose={() => !yoloDeleteBusy && setYoloDeleteTarget(null)}
        onConfirm={async () => {
          if (!yoloDeleteTarget) return;
          setYoloDeleteBusy(true);
          setYoloDeleteError('');
          try {
            if (yoloDeleteTarget.kind === 'drawing') {
              await yoloFetch('/drawings/api/yolo/drawings/delete', {
                method: 'POST',
                body: JSON.stringify({ ids: [yoloDeleteTarget.id] }),
              });
              location.assign('/drawings/library');
              return;
            }
            await yoloFetch(`/drawings/api/yolo/revisions/${yoloDeleteTarget.id}/delete`, {
              method: 'POST',
              body: JSON.stringify({}),
            });
            setYoloDeleteTarget(null);
            setToast(`${yoloDeleteTarget.label} dihapus permanen.`);
            setTimeout(() => location.reload(), 500);
          } catch (e) {
            setYoloDeleteError((e as Error).message);
            setYoloDeleteBusy(false);
          }
        }}
        busy={yoloDeleteBusy}
        error={yoloDeleteError}
        title={
          yoloDeleteTarget?.kind === 'drawing'
            ? `Hapus permanen ${yoloDeleteTarget.label}?`
            : `Hapus revisi ${yoloDeleteTarget?.label ?? ''}?`
        }
        description={yoloDeleteTarget?.preview.summary}
        impacts={yoloDeleteTarget?.preview.impacts}
        warnings={yoloDeleteTarget?.preview.warnings}
        requireTyped={requiresTypedYoloConfirmation({
          count: 1,
          heavyCascade: yoloDeleteTarget?.preview.heavyCascade,
        })}
      />
      {toast && <Toast message={toast} onDismiss={() => setToast('')} />}
    </>
  );
}
