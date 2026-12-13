'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Input, Select, Textarea, useDebouncedValue } from '@plant/ui';
import { cleanOtherHacs, normalizeHac, splitHacs } from '@plant/contracts';
import type { DrawingDetail, DrawingsMasters, MasterItem, StampPlacement } from '@plant/contracts';
import { ApiError, getJson, newKey, sendJson } from './client-api';
import { PdfViewer } from './pdf-viewer';
import { PdfUpload, type Staged } from './pdf-upload';

type Mode = 'create' | 'legacy' | 'edit';
type Person = { id: string; name: string; position: string };
type Props = {
  mode: Mode;
  masters: DrawingsMasters;
  maxMb: number;
  actor: { id: string; name: string };
  drawing?: DrawingDetail;
  /** Edit: metadata dapat diubah (draft sebelum rilis pertama). */
  metadataEditable?: boolean;
  /** Edit: data revisi kerja dapat diubah. */
  revisionEditable?: boolean;
  /** Koreksi metadata Final Drawing oleh admin (alasan wajib). */
  correction?: boolean;
};

const options = (items: MasterItem[], keep?: string | null) => items.filter((m) => m.active || m.id === keep);

export function DrawingForm({
  mode,
  masters,
  maxMb,
  actor,
  drawing,
  metadataEditable,
  revisionEditable,
  correction,
}: Props) {
  const showMetadata = mode !== 'edit' || !!metadataEditable || !!correction;
  const showRevision = mode !== 'edit' || !!revisionEditable;
  const revision = drawing?.current ?? null;
  const [values, setValues] = useState({
    number: drawing?.number ?? '',
    title: drawing?.title ?? '',
    hac: drawing?.hac ?? '',
    otherHacs: drawing?.otherHacs.join(', ') ?? '',
    disciplineId: drawing?.disciplineId ?? '',
    description: drawing?.description ?? '',
    revisionNo: revision?.revisionNo ?? '0',
    changeNote: revision?.changeNote ?? '',
    ownerId: actor.id,
    legacyNote: '',
    reason: '',
  });
  const [file, setFile] = useState<Staged | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [people, setPeople] = useState<Person[]>([]),
    [suggestions, setSuggestions] = useState<string[]>([]);
  const [stampPlacement, setStampPlacement] = useState(revision?.stampPlacement ?? null);
  const [stagedPlacement, setStagedPlacement] = useState<StampPlacement | null>(null);
  const [replacingFile, setReplacingFile] = useState(false);
  const setUploadPlacement = (position: StampPlacement) => {
    key.current = newKey();
    setStagedPlacement(position);
  };
  // One key per logical submission: a retry after a network error reuses it, an edit renews it.
  const key = useRef(newKey());
  const set = (field: keyof typeof values) => (e: { target: { value: string } }) => {
    key.current = newKey();
    setValues((v) => ({ ...v, [field]: e.target.value }));
  };
  const hacQuery = useDebouncedValue(values.hac, 250);
  useEffect(() => {
    if (!showMetadata || hacQuery.trim().length < 1) return setSuggestions([]);
    const abort = new AbortController();
    getJson<{ items: string[] }>('hac-suggestions?q=' + encodeURIComponent(hacQuery), abort.signal)
      .then((d) => setSuggestions(d.items))
      .catch(() => undefined);
    return () => abort.abort();
  }, [hacQuery, showMetadata]);
  const [peopleLoading, setPeopleLoading] = useState(false);
  useEffect(() => {
    if (mode !== 'legacy') return;
    setPeopleLoading(true);
    getJson<{ people: Person[] }>('people?for=legacy-owner')
      .then((d) => setPeople(d.people))
      .catch((e) => setError(e.message))
      .finally(() => setPeopleLoading(false));
  }, [mode]);
  const disciplineOptions = useMemo(
    () => options(masters.disciplines, drawing?.disciplineId),
    [masters, drawing],
  );

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      let id = drawing?.id;
      const otherHacs = cleanOtherHacs(normalizeHac(values.hac), splitHacs(values.otherHacs));
      if (mode === 'create') {
        const r = await sendJson<{ id: string }>(
          'POST',
          'drawings',
          {
            number: values.number,
            title: values.title,
            hac: values.hac,
            otherHacs,
            disciplineId: values.disciplineId || null,
            description: values.description,
            revisionNo: values.revisionNo,
            changeNote: values.changeNote,
            fileId: file?.fileId ?? null,
            ...(file && stagedPlacement ? { stampPlacement: stagedPlacement } : {}),
          },
          key.current,
        );
        id = r.id;
      } else if (mode === 'legacy') {
        if (!file) throw new ApiError('File PDF wajib diunggah.', 400);
        const r = await sendJson<{ id: string }>(
          'POST',
          'drawings/legacy',
          {
            number: values.number,
            title: values.title,
            hac: values.hac,
            otherHacs,
            disciplineId: values.disciplineId,
            description: values.description,
            revisionNo: values.revisionNo,
            ownerId: values.ownerId,
            legacyNote: values.legacyNote,
            fileId: file.fileId,
          },
          key.current,
        );
        id = r.id;
      } else if (drawing) {
        const changes: Record<string, unknown> = { expectedVersion: drawing.version };
        if (showMetadata) {
          if (values.number !== (drawing.number ?? '')) changes.number = values.number;
          if (values.title !== (drawing.title ?? '')) changes.title = values.title;
          if (values.hac !== drawing.hac) changes.hac = values.hac;
          if (otherHacs.join('|') !== drawing.otherHacs.join('|')) changes.otherHacs = otherHacs;
          if (values.disciplineId !== (drawing.disciplineId ?? ''))
            changes.disciplineId = values.disciplineId || null;
          if (values.description !== drawing.description) changes.description = values.description;
        }
        if (showRevision && revision) {
          if (values.revisionNo !== revision.revisionNo) changes.revisionNo = values.revisionNo;
          if (values.changeNote !== revision.changeNote) changes.changeNote = values.changeNote;
          if (file) {
            changes.fileId = file.fileId;
            if (stagedPlacement) changes.stampPlacement = stagedPlacement;
          } else if (stampPlacement !== revision.stampPlacement) {
            changes.stampPlacement = stampPlacement;
          }
        }
        if (
          correction &&
          Object.keys(changes).some((k) =>
            ['number', 'title', 'hac', 'otherHacs', 'disciplineId', 'description'].includes(k),
          )
        )
          changes.reason = values.reason;
        if (Object.keys(changes).length === 1) throw new ApiError('Tidak ada perubahan.', 400);
        await sendJson('PATCH', `drawings/${drawing.id}`, changes);
      }
      location.assign(`/drawings/library/${id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan.');
      setBusy(false);
    }
  }

  const metadataFields = showMetadata && (
    <fieldset className="editor-section">
      <legend>Identitas Drawing</legend>
      <div className="editor-section-fields">
        <label>
          Drawing No.
          <Input required maxLength={100} value={values.number} onChange={set('number')} autoComplete="off" />
        </label>
        <label>
          Drawing Title
          <Input required maxLength={255} value={values.title} onChange={set('title')} />
        </label>
        <div className="editor-pair">
          <label>
            HAC/SAC
            <Input
              required
              maxLength={40}
              list="hac-suggestions"
              value={values.hac}
              onChange={set('hac')}
              autoComplete="off"
              spellCheck={false}
            />
            <datalist id="hac-suggestions">
              {suggestions.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </label>
          <label>
            Discipline
            <Select required={mode === 'legacy'} value={values.disciplineId} onChange={set('disciplineId')}>
              <option value="">Pilih Discipline</option>
              {disciplineOptions.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name + (d.active ? '' : ' (nonaktif)')}
                </option>
              ))}
            </Select>
          </label>
        </div>
        <label>
          HAC/SAC lain (opsional)
          <Input
            value={values.otherHacs}
            onChange={set('otherHacs')}
            placeholder="Pisahkan dengan koma, mis. 291-DP2, 291-DP3"
            autoComplete="off"
            spellCheck={false}
          />
          <small className="muted">Untuk drawing yang dipakai di lebih dari satu equipment.</small>
        </label>
        <label>
          Deskripsi
          <Textarea maxLength={2000} rows={3} value={values.description} onChange={set('description')} />
        </label>
      </div>
    </fieldset>
  );

  const actionRow = (
    <div className="form-actions editor-actions">
      <Button className="primary" busy={busy}>
        {mode === 'create' ? 'Simpan draft' : mode === 'legacy' ? 'Unggah Legacy' : 'Simpan perubahan'}
      </Button>
      <a
        className="button secondary"
        href={drawing ? `/drawings/library/${drawing.id}` : '/drawings/library'}
      >
        Batal
      </a>
    </div>
  );

  if (!showRevision) {
    return (
      <section className="panel request-form-panel">
        <form className="form-stack drawing-form drawing-editor-fields" onSubmit={submit} noValidate={false}>
          {error && (
            <p className="notice error" role="alert">
              {error}
            </p>
          )}
          {metadataFields}
          {correction && (
            <div className="editor-group has-divider">
              <label>
                Alasan koreksi metadata (wajib bila metadata diubah)
                <Textarea maxLength={500} rows={2} value={values.reason} onChange={set('reason')} />
              </label>
            </div>
          )}
          {actionRow}
        </form>
      </section>
    );
  }

  const showExistingViewer = mode === 'edit' && !!revision?.hasFile && !file && !replacingFile;

  return (
    <form className="drawing-form drawing-editor" onSubmit={submit} noValidate={false}>
      <section className="panel viewer-panel drawing-editor-sheet" aria-label="File PDF drawing">
        {showExistingViewer && revision ? (
          <>
            <div className="upload-meta" role="group" aria-label="Detail file">
              <div className="upload-meta-info">
                <strong>{revision.fileName ?? 'File PDF'}</strong>
                <span>File saat ini</span>
              </div>
              <Button type="button" className="small secondary" onClick={() => setReplacingFile(true)}>
                Ganti file
              </Button>
            </div>
            <PdfViewer
              url={'/drawings/api/revisions/' + revision.id + '/file?intent=view'}
              tileBaseUrl={'/drawings/api/revisions/' + revision.id}
              title={revision.fileName ?? 'File PDF'}
              watermark="DRAFT"
              height="calc(100dvh - 280px)"
              stampOverlay={{
                target: 'revisions/' + revision.id,
                revisionNo: values.revisionNo,
                placement: stampPlacement,
                onPlacementChange: setStampPlacement,
              }}
            />
          </>
        ) : (
          <>
            {replacingFile && revision?.hasFile && !file && (
              <div className="upload-meta" role="group" aria-label="Ganti file">
                <div className="upload-meta-info">
                  <span>Mengganti file:</span>
                  <strong>{revision.fileName}</strong>
                </div>
                <Button type="button" className="small secondary" onClick={() => setReplacingFile(false)}>
                  Batal ganti
                </Button>
              </div>
            )}
            <PdfUpload
              maxMb={maxMb}
              label={mode === 'edit' && revision?.hasFile ? 'Ganti file PDF' : 'File PDF'}
              viewerHeight="calc(100dvh - 280px)"
              stampOverlay={
                mode !== 'legacy'
                  ? {
                      revisionNo: values.revisionNo,
                      placement: stagedPlacement,
                      onPlacementChange: setUploadPlacement,
                    }
                  : undefined
              }
              onStaged={(f) => {
                key.current = newKey();
                setStagedPlacement(null);
                setFile(f);
                if (!f && revision?.hasFile) setReplacingFile(false);
              }}
            />
          </>
        )}
      </section>
      <section className="panel drawing-editor-fields form-stack">
        {error && (
          <p className="notice error" role="alert">
            {error}
          </p>
        )}
        {metadataFields}
        <div className={showMetadata ? 'editor-group has-divider' : 'editor-group'}>
          <fieldset className="editor-section">
            <legend>{mode === 'legacy' ? 'Revisi & Released Drawing' : 'Revisi Aktif'}</legend>
            <div className="editor-section-fields">
              {mode === 'legacy' ? (
                <>
                  <div className="editor-pair editor-pair-rev">
                    <label>
                      Rev
                      <Input
                        required
                        maxLength={20}
                        pattern="[A-Za-z0-9.\-]{1,20}"
                        title="Huruf, angka, titik atau tanda hubung"
                        value={values.revisionNo}
                        onChange={set('revisionNo')}
                      />
                    </label>
                    <label>
                      Drawn by
                      <Select
                        required
                        disabled={peopleLoading}
                        value={values.ownerId}
                        onChange={set('ownerId')}
                      >
                        <option value={actor.id}>
                          {peopleLoading ? 'Memuat daftar Drafter…' : `${actor.name} (saya)`}
                        </option>
                        {people
                          .filter((p) => p.id !== actor.id)
                          .map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name + (p.position ? ` · ${p.position}` : '')}
                            </option>
                          ))}
                      </Select>
                    </label>
                  </div>
                  <label>
                    Catatan Legacy
                    <Textarea
                      required
                      maxLength={1000}
                      rows={2}
                      value={values.legacyNote}
                      onChange={set('legacyNote')}
                    />
                  </label>
                </>
              ) : (
                <>
                  <label className="editor-rev-no">
                    Rev
                    <Input
                      required
                      maxLength={20}
                      pattern="[A-Za-z0-9.\-]{1,20}"
                      title="Huruf, angka, titik atau tanda hubung"
                      value={values.revisionNo}
                      onChange={set('revisionNo')}
                    />
                  </label>
                  <label>
                    Catatan Revisi
                    <Textarea
                      maxLength={1000}
                      rows={2}
                      value={values.changeNote}
                      onChange={set('changeNote')}
                    />
                  </label>
                </>
              )}
            </div>
          </fieldset>
        </div>
        {correction && (
          <div className="editor-group has-divider">
            <label>
              Alasan koreksi metadata (wajib bila metadata diubah)
              <Textarea maxLength={500} rows={2} value={values.reason} onChange={set('reason')} />
            </label>
          </div>
        )}
        {actionRow}
      </section>
    </form>
  );
}
