'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  casArea,
  casNumber,
  casStatusLabels,
  casThresholdParameterIds,
  casThresholdParameters,
  classifyPressure,
  exceedsThreshold,
  meterPlausibility,
  type CasThresholdParameter,
  condensateLabels,
  condensateValues,
  effectiveStatus,
  emptyCasValues,
  pressureMargin,
  statusesFor,
  validateInspection,
  wibInput,
  type CasEntry,
  type CasEquipmentKind,
  type CasIssue,
  type CasRosterItem,
  type CasValues,
} from '@plant/contracts';
import { Button, DateTimeField, EmptyState, Input, Overlay, Select, Textarea, Toast } from '@plant/ui';
import { ApiError, formatWib, fromWibInput, getJson, newKey, sendJson, toWibInput } from '../../client-api';
import {
  ReadingValue,
  condensateText,
  decimal,
  fmt,
  formatDay,
  pressureText,
  shortDay,
  signed,
} from '../../cas-ui';
import type { AreaSummary } from '../area-board';
import {
  backupKey,
  clearBackup,
  draftBackupStore,
  pendingBackup,
  writeBackup,
  type Backup,
} from './draft-backup';

type ActiveBreakdown = {
  id: string;
  startedAt: string;
  reason: string;
  pic: string;
  action: string | null;
  latestUpdate: { note: string; pic: string | null; createdAt: string } | null;
};
type RosterUnit = {
  id: string;
  sec: string;
  kind: CasEquipmentKind;
  activeBreakdown: ActiveBreakdown | null;
  /** Bacaan terverifikasi sebelum tanggal ini; pembanding di bawah field (audit F-02). */
  previous: (Partial<Record<MeasureField, string | null>> & { date: string; measuredAt: string }) | null;
  limits: Partial<Record<CasThresholdParameter, string>>;
};
type MeasureField = 'elementOutletC' | 'outputC' | 'runningHours' | 'pdpC' | 'inletC' | 'outletC';
type Context = {
  area: { id: string; label: string; line: 1 | 2 | null };
  date: string;
  today: string;
  minimumBar: string | null;
  reference: { bar: string; label: string };
  previousPressure: { value: string | null; date: string; measuredAt: string } | null;
  roster: RosterUnit[];
  session: {
    id: string;
    status: 'draft' | 'submitted';
    version: number;
    ownerId: string;
    ownerName: string;
    updatedAt: string;
    submittedAt: string | null;
    revision: number | null;
    submittedByName: string | null;
    imported: boolean;
    correctionReason: string | null;
    values: CasValues | null;
  } | null;
  permissions: { edit: boolean; correct: boolean };
};
type Mode = 'edit' | 'view' | 'correct';
type SaveState = { kind: 'idle' | 'saving' | 'saved' | 'error'; at?: string; message?: string };

const fieldId = (field: string) => 'f-' + field.replace(/[^A-Za-z0-9_-]/g, '-');

/** Form Daily Inspection satu area: PV, konteks RMK, CX/CP dan AY, draft, review dan submit. */
export function InspectionForm({ areaId, date, userId }: { areaId: string; date: string; userId: string }) {
  const backup = backupKey(userId, areaId, date);
  const [restore, setRestore] = useState<Backup | null>(null);
  const area = casArea(areaId)!;
  const [ctx, setCtx] = useState<Context | null>(null);
  const [loadError, setLoadError] = useState('');
  const [values, setValues] = useState<CasValues>(emptyCasValues());
  const [version, setVersion] = useState<number | null>(null);
  const [mode, setMode] = useState<Mode>('view');
  const [dirty, setDirty] = useState(false);
  const [save, setSave] = useState<SaveState>({ kind: 'idle' });
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const [showAll, setShowAll] = useState(false);
  // Catatan per unit dilipat sampai diminta (audit F-04); yang sudah berisi selalu tampil.
  const [notes, setNotes] = useState<Set<string>>(new Set());
  const [review, setReview] = useState(false);
  const [reason, setReason] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [toast, setToast] = useState('');
  // Setelah kirim: area berikutnya yang belum diisi pada tanggal ini (audit F-06); null = semua terkirim.
  const [next, setNext] = useState<{ id: string; label: string } | null | undefined>(undefined);
  const submitKey = useRef<{ payload: string; key: string } | null>(null);
  const saving = useRef(false);
  const localCopy = useRef<{ key: string; values: CasValues } | null>(null);

  const load = useCallback(async () => {
    setLoadError('');
    try {
      const next = await getJson<Context>(`inspections/${areaId}/${date}`);
      setCtx(next);
      setValues(next.session?.values ?? emptyCasValues());
      setVersion(next.session?.status === 'draft' ? next.session.version : (next.session?.version ?? null));
      const editing = next.permissions.edit && next.session?.status !== 'submitted';
      setMode(editing ? 'edit' : 'view');
      if (next.session?.status === 'submitted') clearBackup(draftBackupStore(), backup);
      // Isian yang belum sampai server dari kunjungan sebelumnya ditawarkan, tidak dipakai diam-diam (D-03).
      setRestore(
        editing
          ? pendingBackup(draftBackupStore(), backup, {
              values: next.session?.values ?? null,
              updatedAt: next.session?.status === 'draft' ? next.session.updatedAt : null,
            })
          : null,
      );
      setDirty(false);
      setTouched(new Set());
      setShowAll(false);
      setNotes(new Set());
      setSave(
        next.session?.status === 'draft' ? { kind: 'saved', at: next.session.updatedAt } : { kind: 'idle' },
      );
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, [areaId, date, backup]);
  useEffect(() => {
    localCopy.current =
      mode === 'edit' && dirty && writeBackup(draftBackupStore(), backup, values)
        ? { key: backup, values }
        : null;
  }, [values, dirty, mode, backup]);
  useEffect(() => {
    void load();
  }, [load]);

  const roster: CasRosterItem[] = useMemo(
    () =>
      (ctx?.roster ?? []).map((u) => ({
        id: u.id,
        sec: u.sec,
        kind: u.kind,
        activeBreakdown: mode === 'correct' ? null : u.activeBreakdown,
      })),
    [ctx, mode],
  );
  // Saat koreksi, aset yang tercatat Breakdown tetap carry (tidak bisa diubah lewat koreksi).
  const correctionRoster: CasRosterItem[] = useMemo(
    () =>
      roster.map((u) =>
        mode === 'correct' && values.entries[u.id]?.status === 'breakdown'
          ? { ...u, activeBreakdown: { id: 'recorded', startedAt: '' } }
          : u,
      ),
    [roster, mode, values.entries],
  );
  const check = useMemo(
    () =>
      validateInspection(
        area,
        mode === 'correct' ? correctionRoster : roster,
        values,
        mode === 'correct' && ctx?.session?.imported ? ctx.session.values : null,
      ),
    [area, roster, correctionRoster, values, mode, ctx?.session],
  );
  const issues = useMemo(() => new Map(check.issues.map((i) => [i.field, i.message])), [check]);
  const errorFor = (field: string) => (showAll || touched.has(field) ? issues.get(field) : undefined);
  const touch = (field: string) => setTouched((t) => (t.has(field) ? t : new Set(t).add(field)));

  // Autosave draft 1,2 detik setelah perubahan terakhir (mode isi saja).
  useEffect(() => {
    if (mode !== 'edit' || !dirty || saving.current) return;
    const timer = setTimeout(async () => {
      saving.current = true;
      setSave({ kind: 'saving' });
      try {
        const r = await sendJson<{
          session: { version: number; updatedAt: string };
          created: boolean;
          values?: CasValues | null;
        }>('POST', `inspections/${areaId}/${date}/draft`, { expectedVersion: version, values });
        setVersion(r.session.version);
        if (!r.created && version === null && r.values) {
          // Draft milik sendiri sudah ada (tab lain): pakai draft server agar tidak saling menimpa.
          setValues(r.values);
          setToast('Draft yang sudah tersimpan dimuat.');
        }
        setDirty(false);
        clearBackup(draftBackupStore(), backup);
        setSave({ kind: 'saved', at: r.session.updatedAt });
      } catch (e) {
        setSave({
          kind: 'error',
          message:
            e instanceof ApiError && e.code === 'NETWORK'
              ? localCopy.current?.key === backup && localCopy.current.values === values
                ? 'Draft belum tersimpan ke server. Salinan draft tersimpan di browser ini.'
                : 'Draft belum tersimpan ke server. Biarkan halaman ini terbuka dan periksa koneksi.'
              : (e as Error).message,
        });
        if (e instanceof ApiError && e.status === 409) setDirty(false);
      } finally {
        saving.current = false;
      }
    }, 1200);
    return () => clearTimeout(timer);
  }, [values, dirty, mode, version, areaId, date, backup]);

  const update = (fn: (v: CasValues) => CasValues) => {
    setValues((v) => fn(v));
    setDirty(true);
    // Mulai mengisi berarti memilih isian baru; tawaran pulihkan ditutup agar tidak menimpanya.
    setRestore(null);
  };
  const setEntry = (id: string, patch: Partial<CasEntry>) =>
    update((v) => ({ ...v, entries: { ...v.entries, [id]: { ...(v.entries[id] ?? {}), ...patch } } }));

  if (loadError)
    return (
      <div className="notice error" role="alert">
        {loadError}{' '}
        <button type="button" className="ghost" onClick={() => void load()}>
          Coba lagi
        </button>
      </div>
    );
  if (!ctx)
    return (
      <div role="status" aria-label="Memuat inspeksi" className="cas-form">
        <span className="skeleton cas-card-skeleton" />
        <span className="skeleton cas-card-skeleton" />
      </div>
    );

  const readOnly = mode === 'view';
  const vessel = ctx.roster.find((u) => u.kind === 'vessel');
  const compressors = ctx.roster.filter((u) => u.kind === 'compressor');
  const dryers = ctx.roster.filter((u) => u.kind === 'dryer');
  const pressure = casNumber(values.pressureBar);
  const minimum = casNumber(ctx.minimumBar);
  const pastDate = ctx.date < ctx.today;

  /** Gulir dan fokus ke isian pertama yang belum lengkap; true bila ada. */
  const jumpToIncomplete = () => {
    setShowAll(true);
    if (!check.issues.length) return false;
    const first = document.getElementById(fieldId(check.issues[0].field));
    first?.scrollIntoView({
      block: 'center',
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    });
    first?.focus({ preventScroll: true });
    return true;
  };
  const openReview = () => {
    setSendError('');
    if (mode === 'correct') setReason('');
    if (!jumpToIncomplete()) setReview(true);
  };
  const send = async () => {
    setSending(true);
    setSendError('');
    try {
      if (mode === 'correct') {
        const body = { expectedVersion: ctx.session!.version, reason, values };
        const payload = JSON.stringify(body);
        if (submitKey.current?.payload !== payload) submitKey.current = { payload, key: newKey() };
        await sendJson('POST', `sessions/${ctx.session!.id}/corrections`, body, submitKey.current.key);
        setToast('Koreksi tersimpan sebagai revisi baru.');
      } else {
        const body = { expectedVersion: version, values };
        const payload = JSON.stringify(body);
        if (submitKey.current?.payload !== payload) submitKey.current = { payload, key: newKey() };
        await sendJson('POST', `inspections/${areaId}/${date}/submit`, body, submitKey.current.key);
        setToast('Inspeksi terkirim.');
        clearBackup(draftBackupStore(), backup);
        void getJson<{ areas: AreaSummary[] }>('areas?date=' + date)
          .then(({ areas }) => {
            const i = areas.findIndex((a) => a.id === areaId);
            const open = [...areas.slice(i + 1), ...areas.slice(0, i)].find(
              (a) => a.id !== areaId && a.session?.status !== 'submitted',
            );
            setNext(open ? { id: open.id, label: open.label } : null);
          })
          .catch(() => setNext(undefined));
      }
      submitKey.current = null;
      setReview(false);
      await load();
    } catch (e) {
      setSendError((e as Error).message);
    } finally {
      setSending(false);
    }
  };
  const discard = async () => {
    clearBackup(draftBackupStore(), backup);
    if (version === null) return load();
    try {
      await sendJson('POST', `inspections/${areaId}/${date}/discard`, { expectedVersion: version });
      setToast('Draft dibuang.');
      await load();
    } catch (e) {
      setSave({ kind: 'error', message: (e as Error).message });
    }
  };

  const num = (
    field: string,
    label: string,
    unit: string,
    value: string | null | undefined,
    onChange: (v: string) => void,
    hint?: React.ReactNode,
    alert?: string | null,
  ) => {
    const error = errorFor(field);
    return (
      <label className="cas-field">
        <span>
          {label} <small className="muted">({unit})</small>
        </span>
        <Input
          id={fieldId(field)}
          inputMode="decimal"
          autoComplete="off"
          value={value ?? ''}
          disabled={readOnly}
          aria-invalid={!!error}
          aria-describedby={error ? fieldId(field) + '-err' : undefined}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => touch(field)}
        />
        {hint && <small className="fine">{hint}</small>}
        {alert && <small className="warning-text cas-field-alert">{alert}</small>}
        {error && (
          <small className="error-text" id={fieldId(field) + '-err'}>
            {error}
          </small>
        )}
      </label>
    );
  };
  const text = (
    field: string,
    label: string,
    value: string | null | undefined,
    onChange: (v: string) => void,
    max = 500,
  ) => {
    const error = errorFor(field);
    return (
      <label className="cas-field cas-field-wide">
        <span>{label}</span>
        <Input
          id={fieldId(field)}
          value={value ?? ''}
          maxLength={max}
          disabled={readOnly}
          aria-invalid={!!error}
          aria-describedby={error ? fieldId(field) + '-err' : undefined}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => touch(field)}
        />
        {error && (
          <small className="error-text" id={fieldId(field) + '-err'}>
            {error}
          </small>
        )}
      </label>
    );
  };
  /** Pilihan satu ketukan (audit F-01): radio bergaya chip, bukan dropdown yang membuka bottom sheet. */
  const choice = (
    field: string,
    label: string,
    value: string | null | undefined,
    options: readonly { value: string; label: string }[],
    onChange: (v: string) => void,
  ) => {
    const error = errorFor(field);
    return (
      <fieldset
        className="cas-field cas-choice cas-segmented"
        id={fieldId(field)}
        tabIndex={-1}
        aria-describedby={error ? fieldId(field) + '-err' : undefined}
      >
        <legend>{label}</legend>
        {options.map((o) => (
          <label key={o.value}>
            <input
              type="radio"
              name={fieldId(field)}
              value={o.value}
              checked={value === o.value}
              disabled={readOnly}
              onChange={() => {
                onChange(o.value);
                touch(field);
              }}
            />
            {o.label}
          </label>
        ))}
        {error && (
          <small className="error-text" id={fieldId(field) + '-err'}>
            {error}
          </small>
        )}
      </fieldset>
    );
  };
  const when = (
    field: string,
    label: string,
    value: string | null | undefined,
    onChange: (v: string | null) => void,
  ) => {
    const error = errorFor(field);
    return (
      <label className="cas-field">
        <span>{label}</span>
        <DateTimeField
          id={fieldId(field)}
          type="datetime-local"
          calendarLabel={`Buka kalender ${label.toLowerCase()}`}
          value={toWibInput(value)}
          max={wibInput(Date.now() + 60_000)}
          disabled={readOnly}
          aria-invalid={!!error}
          onChange={(e) => {
            onChange(fromWibInput(e.target.value));
            touch(field);
          }}
        />
        {error && <small className="error-text">{error}</small>}
      </label>
    );
  };

  const unitRow = (u: RosterUnit) => {
    const entry = values.entries[u.id] ?? {};
    const f = (name: string) => `entries.${u.id}.${name}`;
    const active = mode === 'correct' ? null : u.activeBreakdown;
    const recordedBreakdown = mode === 'correct' && entry.status === 'breakdown';
    const status = active && !entry.resolve ? 'breakdown' : (entry.status ?? '');
    const statusOptions = statusesFor(u.kind)
      .filter((s) => !(active && s === 'breakdown') && !(mode === 'correct' && s === 'breakdown'))
      .map((s) => ({ value: s, label: casStatusLabels[s] }));
    const incomplete = [...issues.keys()].some((k) => k.startsWith(`entries.${u.id}.`));
    // Pembanding dan penanda per field: bacaan sebelumnya, batas yang berlaku, peringatan lunak (audit F-02).
    const prev = u.previous;
    const limitOf = (field: MeasureField) => {
      const p = casThresholdParameterIds.find(
        (x) => casThresholdParameters[x].field === field && casThresholdParameters[x].kind === u.kind,
      );
      return p && u.limits[p] !== undefined ? { p, limit: Number(u.limits[p]) } : null;
    };
    const measure = (field: MeasureField, label: string, unitText: string) => {
      const raw = entry[field];
      const value = casNumber(raw ?? null);
      const lim = limitOf(field);
      const before = prev?.[field];
      const hint =
        before || lim ? (
          <>
            {before
              ? `Sebelumnya ${field === 'runningHours' ? fmt(before, 1) : decimal(before)} ${unitText} (${shortDay(prev!.date)})`
              : ''}
            {before && lim ? ' · ' : ''}
            {lim ? `batas ${decimal(lim.limit)} ${unitText}` : ''}
          </>
        ) : undefined;
      let alert: string | null = null;
      if (value !== null && lim && exceedsThreshold(lim.p, value, lim.limit))
        alert = `Di atas batas ${decimal(lim.limit)} ${unitText}; tetap bisa dikirim dan menjadi temuan.`;
      if (field === 'runningHours' && value !== null && before) {
        const check = meterPlausibility(
          { value: Number(before), at: prev!.measuredAt },
          { value, at: values.measuredAt ?? new Date() },
        );
        if (check?.kind === 'lower')
          alert = `Lebih kecil dari bacaan sebelumnya ${fmt(before, 1)} j. Periksa angka, atau catat meter event bila hour meter diganti.`;
        if (check?.kind === 'faster')
          alert = `Naik ${fmt(check.increment, 1)} j dalam ${fmt(check.hours, 0)} jam sejak bacaan sebelumnya. Periksa angka.`;
      }
      return num(
        f(field),
        field === 'runningHours' ? 'Running hours kumulatif' : label,
        unitText,
        raw,
        (v) => setEntry(u.id, { [field]: v }),
        hint,
        alert,
      );
    };
    const measures =
      status && status !== 'breakdown' ? (
        u.kind === 'compressor' ? (
          <>
            {measure('elementOutletC', 'Element Outlet', '°C')}
            {measure('outputC', 'Output CX', '°C')}
            {measure('runningHours', 'Running hours kumulatif', 'j')}
          </>
        ) : (
          <>
            {measure('pdpC', 'PDP', '°C')}
            {measure('inletC', 'Inlet', '°C')}
            {measure('outletC', 'Outlet', '°C')}
          </>
        )
      ) : null;
    const condensate = choice(
      f('condensate'),
      'Condensate',
      entry.condensate,
      condensateValues.map((c) => ({ value: c, label: condensateLabels[c] })),
      (v) => setEntry(u.id, { condensate: v || null }),
    );
    return (
      <fieldset key={u.id} className="cas-unit" data-incomplete={showAll && incomplete ? '' : undefined}>
        <legend>
          <strong className="code-text">{u.sec}</strong>{' '}
          <span className={`badge ${incomplete ? 'neutral' : 'success'}`}>
            {incomplete ? 'Belum lengkap' : 'Lengkap'}
          </span>
        </legend>
        {active && (
          <div className="cas-breakdown-card">
            <p>
              <span className="badge orange">Breakdown aktif</span> sejak {formatWib(active.startedAt)}
            </p>
            <p>
              <strong>{active.reason}</strong> · PIC {active.pic}
              {active.action ? ` · Rencana: ${active.action}` : ''}
            </p>
            {active.latestUpdate && (
              <p className="fine">
                Progres terakhir {formatWib(active.latestUpdate.createdAt)}: {active.latestUpdate.note}
              </p>
            )}
            {!readOnly && (
              <div className="cas-choice" role="radiogroup" aria-label={`Kondisi ${u.sec}`}>
                <label>
                  <input
                    type="radio"
                    name={`resolve-${u.id}`}
                    checked={!entry.resolve}
                    onChange={() => setEntry(u.id, { resolve: false, resolution: null, status: null })}
                  />{' '}
                  Masih breakdown
                </label>
                <label>
                  <input
                    type="radio"
                    name={`resolve-${u.id}`}
                    checked={!!entry.resolve}
                    onChange={() => setEntry(u.id, { resolve: true })}
                  />{' '}
                  Solved pada inspeksi ini
                </label>
              </div>
            )}
          </div>
        )}
        {active && entry.resolve && (
          <div className="cas-grid">
            {text(f('resolution.action'), 'Tindakan perbaikan', entry.resolution?.action, (v) =>
              setEntry(u.id, { resolution: { ...entry.resolution, action: v } }),
            )}
            {text(
              f('resolution.resolvedBy'),
              'Penanggung jawab',
              entry.resolution?.resolvedBy,
              (v) => setEntry(u.id, { resolution: { ...entry.resolution, resolvedBy: v } }),
              100,
            )}
            {when(f('resolution.resolvedAt'), 'Waktu selesai', entry.resolution?.resolvedAt, (v) =>
              setEntry(u.id, { resolution: { ...entry.resolution, resolvedAt: v } }),
            )}
          </div>
        )}
        {recordedBreakdown && (
          <p className="fine">
            Tercatat Breakdown pada revisi ini; status dan event tidak berubah lewat koreksi.
          </p>
        )}
        {(!active || entry.resolve) && !recordedBreakdown && (
          <div className="cas-grid">
            {choice(
              f('status'),
              active ? 'Status setelah Solved' : 'Status',
              entry.status,
              statusOptions,
              (v) => setEntry(u.id, { status: v || null }),
            )}
            {measures}
            {status && condensate}
          </div>
        )}
        {status === 'breakdown' && !active && !recordedBreakdown && (
          <div className="cas-grid">
            {text(f('breakdown.reason'), 'Alasan / temuan', entry.breakdown?.reason, (v) =>
              setEntry(u.id, { breakdown: { ...entry.breakdown, reason: v } }),
            )}
            {text(
              f('breakdown.pic'),
              'PIC',
              entry.breakdown?.pic,
              (v) => setEntry(u.id, { breakdown: { ...entry.breakdown, pic: v } }),
              100,
            )}
            {text(f('breakdown.action'), 'Tindakan / rencana', entry.breakdown?.action, (v) =>
              setEntry(u.id, { breakdown: { ...entry.breakdown, action: v } }),
            )}
            {when(f('breakdown.startedAt'), 'Waktu mulai (opsional)', entry.breakdown?.startedAt, (v) =>
              setEntry(u.id, { breakdown: { ...entry.breakdown, startedAt: v } }),
            )}
          </div>
        )}
        {status === 'breakdown' && !active && !recordedBreakdown && u.kind === 'compressor' && (
          <div className="cas-grid">
            {num(f('runningHours'), 'Running hours awal (opsional)', 'j', entry.runningHours, (v) =>
              setEntry(u.id, { runningHours: v }),
            )}
          </div>
        )}
        {entry.remarks || notes.has(u.id) ? (
          text(f('remarks'), 'Catatan (opsional)', entry.remarks, (v) => setEntry(u.id, { remarks: v }))
        ) : !readOnly ? (
          <button
            type="button"
            className="ghost small cas-add-note"
            onClick={() => {
              setNotes((n) => new Set(n).add(u.id));
              requestAnimationFrame(() => document.getElementById(fieldId(f('remarks')))?.focus());
            }}
          >
            Tambah catatan
          </button>
        ) : null}
      </fieldset>
    );
  };

  /** Inspeksi terkirim sebagai tabel baca-saja, bukan form nonaktif (audit F-03). */
  const summary = () => {
    const status = (u: RosterUnit) => {
      const entry = values.entries[u.id] ?? {};
      const s = effectiveStatus(
        roster.find((r) => r.id === u.id)!,
        entry,
      );
      const reason = u.activeBreakdown?.reason ?? entry.breakdown?.reason;
      return (
        <>
          {s ? casStatusLabels[s as keyof typeof casStatusLabels] : '–'}
          {s === 'breakdown' && reason ? <small className="muted"> · {reason}</small> : null}
        </>
      );
    };
    /** Field yang melewati batas unit itu, dalam bentuk yang dipakai ReadingValue. */
    const overFor = (u: RosterUnit, e: CasEntry) =>
      casThresholdParameterIds.flatMap((p) => {
        const field = casThresholdParameters[p].field as MeasureField;
        const raw = casNumber((e as Record<string, string | null | undefined>)[field] ?? null);
        const lim = u.limits[p];
        return casThresholdParameters[p].kind === u.kind &&
          raw !== null &&
          lim !== undefined &&
          exceedsThreshold(p, raw, Number(lim))
          ? [{ field, limit: Number(lim) }]
          : [];
      });
    const table = (title: string, units: RosterUnit[], cols: [string, MeasureField][]) =>
      units.length > 0 && (
        <section className="panel" aria-labelledby={`sum-${title}`}>
          <div className="section-title">
            <h2 id={`sum-${title}`}>{title}</h2>
            <small>{units.length} unit</small>
          </div>
          <div
            className="scroll-table"
            tabIndex={0}
            role="region"
            aria-label={`Bacaan ${title.toLowerCase()}`}
          >
            <table className="audit-table cas-table cas-stack">
              <thead>
                <tr>
                  <th scope="col">Aset</th>
                  <th scope="col">Status</th>
                  {cols.map(([h]) => (
                    <th scope="col" key={h}>
                      {h}
                    </th>
                  ))}
                  <th scope="col">Condensate</th>
                  <th scope="col">Catatan</th>
                </tr>
              </thead>
              <tbody>
                {units.map((u) => {
                  const e = values.entries[u.id] ?? {};
                  return (
                    <tr key={u.id}>
                      <td data-label="Aset">
                        <a
                          className="code-text cas-row-open"
                          href={`/compressed-air/equipment/${u.id}?date=${date}`}
                        >
                          {u.sec}
                        </a>
                      </td>
                      <td data-label="Status">{status(u)}</td>
                      {cols.map(([h, field]) => (
                        <td data-label={h} key={h} className="code-text">
                          <ReadingValue
                            value={e[field]}
                            unit=""
                            field={field}
                            over={overFor(u, e)}
                            whole={field === 'runningHours'}
                          />
                        </td>
                      ))}
                      <td data-label="Condensate">{condensateText(e.condensate)}</td>
                      <td data-label="Catatan">{e.remarks || '–'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      );
    const v = (x: string | null | undefined) => (x ? decimal(x) : '–');
    return (
      <>
        <section className="panel" aria-labelledby="sum-pv">
          <div className="section-title">
            <h2 id="sum-pv">Pressure vessel</h2>
            <span className="code-text">{vessel?.sec}</span>
          </div>
          <p className="cas-sum-pv">
            <strong className="code-text">{v(values.pressureBar)} bar</strong>{' '}
            {pressure !== null && minimum !== null && (
              <>
                <span
                  className={`badge ${classifyPressure(pressure, minimum) === 'low' ? 'orange' : 'success'}`}
                >
                  {pressureText(classifyPressure(pressure, minimum) === 'low')}
                </span>{' '}
                <small className="muted">
                  min {decimal(ctx.minimumBar)} bar · margin {signed(pressureMargin(pressure, minimum))} bar
                </small>
              </>
            )}
          </p>
          {ctx.area.line && (
            <p className="fine">
              Raw Mill {ctx.area.line}:{' '}
              {values.line?.rawMill === 'run' ? 'Run' : values.line?.rawMill === 'stop' ? 'Stop' : '–'} ·
              Cooling Tower {ctx.area.line}:{' '}
              {values.line?.coolingTower === 'run'
                ? 'Run'
                : values.line?.coolingTower === 'stop'
                  ? 'Stop'
                  : '–'}{' '}
              · Flow {values.line?.flow ? `${fmt(values.line.flow, 1)} Nm³/h` : '–'}
            </p>
          )}
        </section>
        {table('Kompresor', compressors, [
          ['Element Outlet (°C)', 'elementOutletC'],
          ['Output CX (°C)', 'outputC'],
          ['Running hours (j)', 'runningHours'],
        ])}
        {table('Air dryer', dryers, [
          ['PDP (°C)', 'pdpC'],
          ['Inlet (°C)', 'inletC'],
          ['Outlet (°C)', 'outletC'],
        ])}
      </>
    );
  };

  const reviewIssues: CasIssue[] = check.issues;
  const opened = ctx.roster.filter(
    (u) => !u.activeBreakdown && mode !== 'correct' && values.entries[u.id]?.status === 'breakdown',
  );
  const resolved = ctx.roster.filter(
    (u) => u.activeBreakdown && mode !== 'correct' && values.entries[u.id]?.resolve,
  );
  const carried = ctx.roster.filter(
    (u) => u.activeBreakdown && mode !== 'correct' && !values.entries[u.id]?.resolve,
  );

  return (
    <div className="cas-form">
      {restore && mode === 'edit' && (
        <section className="panel cas-restore" role="status">
          <p>
            <strong>Salinan draft tersimpan di browser ini</strong> ·{' '}
            {formatWib(new Date(restore.savedAt).toISOString())}.
          </p>
          <div className="cas-head-actions">
            <button
              type="button"
              className="primary"
              onClick={() => {
                setValues(restore.values);
                setDirty(true);
                setRestore(null);
              }}
            >
              Pulihkan isian
            </button>
            <button
              type="button"
              className="ghost"
              onClick={() => {
                clearBackup(draftBackupStore(), backup);
                setRestore(null);
              }}
            >
              Buang salinan
            </button>
          </div>
        </section>
      )}
      <section className="panel cas-session" aria-label="Status sesi">
        <p>
          <strong>{formatDay(ctx.date)}</strong>{' '}
          {ctx.session?.status === 'submitted' ? (
            <>
              · <span className="badge success">Terkirim</span> {formatWib(ctx.session.submittedAt)} oleh{' '}
              {ctx.session.ownerName}
              {ctx.session.revision && ctx.session.revision > 1 && (
                <>
                  {' '}
                  · revisi {ctx.session.revision} oleh {ctx.session.submittedByName}
                  {ctx.session.correctionReason ? ` (${ctx.session.correctionReason})` : ''}
                </>
              )}
            </>
          ) : ctx.session?.status === 'draft' ? (
            <>
              · <span className="badge neutral">Draft</span> milik {ctx.session.ownerName}
            </>
          ) : (
            <>
              · <span className="badge neutral">Belum diisi</span>
            </>
          )}
        </p>
        {mode === 'view' && !ctx.session && !ctx.permissions.edit && (
          <p className="fine">Inspeksi tanggal ini belum dikirim.</p>
        )}
        {mode === 'view' && ctx.session?.status === 'draft' && !ctx.permissions.edit && (
          <p className="fine">Draft belum dikirim; nilai draft tidak dihitung sebagai inspeksi.</p>
        )}
        {ctx.permissions.correct && mode === 'view' && (
          <button type="button" className="secondary small" onClick={() => setMode('correct')}>
            Koreksi inspeksi
          </button>
        )}
        {mode === 'correct' && (
          <p className="notice" role="status">
            Mode koreksi: perubahan disimpan sebagai revisi baru dengan alasan. Breakdown tidak berubah.{' '}
            <button type="button" className="ghost small" onClick={() => void load()}>
              Batalkan koreksi
            </button>
          </p>
        )}
      </section>

      {next !== undefined && mode === 'view' && (
        <section className="panel cas-next" role="status">
          <p>
            <strong>Inspeksi {ctx.area.label} terkirim.</strong>{' '}
            {next
              ? `Area berikutnya yang belum diisi: ${next.label}.`
              : 'Semua area sudah terkirim untuk tanggal ini.'}
          </p>
          <a
            className="secondary"
            href={
              next
                ? `/compressed-air/inspection/${next.id}?date=${date}`
                : `/compressed-air/inspection?date=${date}`
            }
          >
            {next ? `Isi ${next.label}` : 'Kembali ke daftar'}
          </a>
        </section>
      )}
      {mode === 'view' && ctx.session?.status === 'submitted' ? (
        summary()
      ) : mode === 'view' && !ctx.permissions.edit ? (
        <EmptyState
          title="Belum ada inspeksi"
          description="Belum ada inspeksi terkirim untuk area dan tanggal ini."
        />
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            openReview();
          }}
          noValidate
        >
          {pastDate && mode === 'edit' && (
            <section className="panel">
              <div className="section-title">
                <h2>Waktu inspeksi</h2>
              </div>
              {when('measuredAt', 'Waktu inspeksi', values.measuredAt, (v) =>
                update((x) => ({ ...x, measuredAt: v })),
              )}
              <p className="fine">
                Wajib untuk inspeksi tanggal lampau; harus berada pada tanggal {formatDay(ctx.date)}.
              </p>
            </section>
          )}
          {(mode !== 'correct' || vessel) && (
            <section className="panel" aria-labelledby="cas-pv">
              <div className="section-title">
                <h2 id="cas-pv">Pressure vessel</h2>
                <span className="code-text">{vessel?.sec}</span>
              </div>
              <div className="cas-grid">
                {num(
                  'pressureBar',
                  'Tekanan aktual',
                  'bar',
                  values.pressureBar,
                  (v) => update((x) => ({ ...x, pressureBar: v })),
                  `Minimum ${decimal(ctx.minimumBar)} bar. Bacaan di bawah minimum tetap diterima dan ditandai.`,
                )}
                <div className="cas-field cas-pv-facts">
                  {pressure !== null && minimum !== null && (
                    <p role="status">
                      <span
                        className={`badge ${classifyPressure(pressure, minimum) === 'low' ? 'orange' : 'success'}`}
                      >
                        {pressureText(classifyPressure(pressure, minimum) === 'low')}
                      </span>{' '}
                      margin {signed(pressureMargin(pressure, minimum))} bar
                    </p>
                  )}
                  <p className="fine">
                    Bacaan terverifikasi sebelumnya:{' '}
                    {ctx.previousPressure?.value
                      ? `${decimal(ctx.previousPressure.value)} bar (${formatDay(ctx.previousPressure.date)})`
                      : 'belum ada'}
                  </p>
                  <p className="fine">Tekanan rancangan {decimal(ctx.reference.bar)} bar (bukan bacaan).</p>
                </div>
              </div>
            </section>
          )}

          {ctx.area.line && (
            <section className="panel" aria-labelledby="cas-line">
              <div className="section-title">
                <h2 id="cas-line">
                  Raw Mill {ctx.area.line} dan Cooling Tower {ctx.area.line}
                </h2>
              </div>
              <div className="cas-grid">
                {(['rawMill', 'coolingTower'] as const).map((key) => {
                  const field = `line.${key}`;
                  const label =
                    key === 'rawMill' ? `Raw Mill ${ctx.area.line}` : `Cooling Tower ${ctx.area.line}`;
                  const error = errorFor(field);
                  return (
                    <fieldset key={key} className="cas-field cas-choice" id={fieldId(field)} tabIndex={-1}>
                      <legend>{label}</legend>
                      {(['run', 'stop'] as const).map((v) => (
                        <label key={v}>
                          <input
                            type="radio"
                            name={field}
                            value={v}
                            disabled={readOnly}
                            checked={values.line?.[key] === v}
                            onChange={() => {
                              update((x) => ({ ...x, line: { ...(x.line ?? {}), [key]: v } }));
                              touch(field);
                            }}
                          />{' '}
                          {v === 'run' ? 'Run' : 'Stop'}
                        </label>
                      ))}
                      {error && <small className="error-text">{error}</small>}
                    </fieldset>
                  );
                })}
                {num('line.flow', `Flow Cooling Tower ${ctx.area.line}`, 'Nm³/h', values.line?.flow, (v) =>
                  update((x) => ({ ...x, line: { ...(x.line ?? {}), flow: v } })),
                )}
              </div>
            </section>
          )}

          <section className="panel" aria-labelledby="cas-cx">
            <div className="section-title">
              <h2 id="cas-cx">Kompresor</h2>
              <small>{compressors.length} unit</small>
            </div>
            <div className="cas-units">{compressors.map(unitRow)}</div>
          </section>
          {dryers.length > 0 && (
            <section className="panel" aria-labelledby="cas-ay">
              <div className="section-title">
                <h2 id="cas-ay">Air dryer</h2>
                <small>{dryers.length} unit</small>
              </div>
              <div className="cas-units">{dryers.map(unitRow)}</div>
            </section>
          )}

          {!readOnly && (
            <div className="cas-actions" role="region" aria-label="Kirim inspeksi">
              <p role="status" aria-live="polite">
                <strong className="code-text">
                  {check.complete}/{check.required}
                </strong>{' '}
                lengkap
                {mode === 'edit' && (
                  <small className="muted">
                    {' · '}
                    {save.kind === 'saving'
                      ? 'Menyimpan draft…'
                      : save.kind === 'saved'
                        ? `Draft tersimpan ${formatWib(save.at)}`
                        : save.kind === 'error'
                          ? save.message
                          : dirty
                            ? 'Perubahan belum tersimpan'
                            : 'Belum ada draft'}
                  </small>
                )}
              </p>
              {check.issues.length > 0 && (
                <button type="button" className="secondary" onClick={jumpToIncomplete}>
                  Ke yang belum lengkap
                </button>
              )}
              {mode === 'edit' && version !== null && (
                <button type="button" className="ghost" onClick={() => void discard()}>
                  Buang draft
                </button>
              )}
              <Button type="submit" className="primary">
                {mode === 'correct' ? 'Tinjau koreksi' : 'Tinjau dan kirim'}
              </Button>
            </div>
          )}
        </form>
      )}

      <Overlay
        open={review}
        onClose={() => !sending && setReview(false)}
        title={mode === 'correct' ? 'Tinjau koreksi' : 'Tinjau inspeksi'}
        kind="dialog"
      >
        <div className="form-stack">
          <p>
            {ctx.area.label} · {formatDay(ctx.date)}
            {vessel && ` · PV ${decimal(values.pressureBar)} bar`}
            {pressure !== null && minimum !== null && classifyPressure(pressure, minimum) === 'low' && (
              <>
                {' '}
                <span className="badge orange">{pressureText(true)}</span>
              </>
            )}
          </p>
          <ul className="cas-review">
            {ctx.roster
              .filter((u) => u.kind !== 'vessel')
              .map((u) => {
                const entry = values.entries[u.id] ?? {};
                const item = (mode === 'correct' ? correctionRoster : roster).find((r) => r.id === u.id)!;
                const s = effectiveStatus(item, entry);
                return (
                  <li key={u.id}>
                    <span className="code-text">{u.sec}</span>{' '}
                    {s ? casStatusLabels[s as keyof typeof casStatusLabels] : '–'}
                    {u.activeBreakdown &&
                      mode !== 'correct' &&
                      (entry.resolve ? ' · Solved' : ' · Masih aktif')}
                  </li>
                );
              })}
          </ul>
          {(opened.length > 0 || resolved.length > 0 || carried.length > 0) && (
            <p className="fine">
              {opened.length} breakdown baru · {resolved.length} Solved · {carried.length} masih aktif
            </p>
          )}
          {mode === 'correct' && (
            <label>
              Alasan koreksi
              <Textarea value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
            </label>
          )}
          {reviewIssues.length > 0 && (
            <p className="notice error" role="alert">
              {reviewIssues[0].message}
            </p>
          )}
          {sendError && (
            <p className="notice error" role="alert">
              {sendError}
            </p>
          )}
          <div className="form-actions">
            <button type="button" className="ghost" onClick={() => setReview(false)} disabled={sending}>
              Kembali
            </button>
            <Button
              type="button"
              className="primary"
              busy={sending}
              disabled={reviewIssues.length > 0 || (mode === 'correct' && reason.trim().length < 5)}
              onClick={() => void send()}
            >
              {mode === 'correct' ? 'Simpan koreksi' : 'Kirim inspeksi'}
            </Button>
          </div>
        </div>
      </Overlay>
      {toast && <Toast message={toast} onDismiss={() => setToast('')} />}
    </div>
  );
}
