'use client';
// Detail aset (CAS-DS-005): status, bacaan, trend, breakdown, Watchlist, aset terkait, meter event.
import { useEffect, useState, type FormEvent } from 'react';
import {
  casKindLabels,
  casMeterEventLabels,
  casMeterEventTypes,
  casThresholdParameters,
  casWatchParameters,
  wibDate,
  type CasThresholdParameter,
  type CasWatchParameter,
} from '@plant/contracts';
import { Button, DateTimeField, Input, Select, TableSkeleton, Textarea, Toast } from '@plant/ui';
import type { EquipmentDetail } from '@plant/compressed-air-core';
import { formatWib, fromWibInput, getJson, sendJson } from '../../client-api';
import {
  ErrorNotice,
  PressureSummary,
  StateBadge,
  fmt,
  formatDay,
  stateLabels,
  useApi,
  useUrlState,
} from '../../cas-ui';
import { TrendPanel } from '../../trend-panel';
import { mainValues } from '../../areas/[area]/area-view';

type Detail = EquipmentDetail;

export function EquipmentView({ id, initialDate }: { id: string; initialDate: string }) {
  const today = wibDate();
  const [date, setDate] = useState(initialDate);
  const [toast, setToast] = useState('');
  useUrlState({ date: date === today ? '' : date });
  const { data, error, busy, reload } = useApi<Detail>(`equipment/${id}/detail?date=${date}`);
  const done = (message: string) => {
    setToast(message);
    reload();
  };
  if (!data) return error ? <ErrorNotice error={error} retry={reload} /> : <TableSkeleton rows={6} />;
  const u = data.unit,
    s = data.summary;
  const limits = Object.entries(data.limits) as [CasThresholdParameter, string][];
  return (
    <div className="cas-board" aria-busy={busy}>
      <div className="cas-toolbar">
        <label>
          Tanggal (WIB)
          <Input
            type="date"
            value={date}
            max={today}
            onChange={(e) => e.target.value && setDate(e.target.value)}
          />
        </label>
        <p className="muted">
          <a href={`/compressed-air/areas/${u.areaId}?date=${date}`}>{u.areaLabel}</a>
        </p>
      </div>
      <ErrorNotice error={error} retry={reload} />
      <section className="panel">
        <div className="section-head">
          <h2 className="code-text">{u.sec}</h2>
          {s.state && <StateBadge state={s.state} />}
        </div>
        <dl className="cas-facts">
          <dt>Jenis</dt>
          <dd>
            {casKindLabels[u.kind as keyof typeof casKindLabels]}
            {u.name ? ` · ${u.name}` : ''}
            {u.retiredOn ? ` · retired ${formatDay(u.retiredOn)}` : ''}
          </dd>
          <dt>Bacaan terakhir</dt>
          <dd>
            {s.last ? (
              <>
                {s.current
                  ? formatWib(s.last.measuredAt)
                  : `${formatDay(s.last.date)} (bukan ${formatDay(date)})`}
                {' · '}
                {mainValues(u.kind, s.last)}
              </>
            ) : (
              'Belum ada bacaan terkirim'
            )}
          </dd>
          {s.breakdown && (
            <>
              <dt>Breakdown aktif</dt>
              <dd>
                <a href={`/compressed-air/breakdowns?status=active&id=${s.breakdown.id}`}>
                  Sejak {formatWib(s.breakdown.startedAt)}
                </a>{' '}
                · {s.breakdown.reason} · PIC {s.breakdown.pic}
              </dd>
            </>
          )}
          {limits.length > 0 && (
            <>
              <dt>Threshold berlaku</dt>
              <dd>
                {limits
                  .map(
                    ([p, v]) =>
                      `${casThresholdParameters[p].label} ${fmt(v, 3)} ${casThresholdParameters[p].unit}`,
                  )
                  .join(' · ')}
              </dd>
            </>
          )}
          {data.meter.last && (
            <>
              <dt>Hour meter</dt>
              <dd>
                {data.meter.last.flagged
                  ? `Selisih terakhir negatif (${fmt(data.meter.last.increment, 1)} j), perlu meter event`
                  : `+${fmt(data.meter.last.increment, 1)} j dalam ${fmt(data.meter.last.hours, 1)} jam · utilisasi ${fmt(data.meter.last.utilization, 1)}%`}
              </dd>
            </>
          )}
        </dl>
      </section>
      {data.pressure && (
        <section className="panel">
          <div className="section-head">
            <h2>Tekanan</h2>
          </div>
          <PressureSummary pressure={data.pressure} date={date} />
        </section>
      )}
      <TrendPanel views={['unit']} equipmentId={u.id} kind={u.kind as 'compressor' | 'dryer' | 'vessel'} />
      {u.kind !== 'vessel' && (
        <section className="panel">
          <div className="section-head">
            <h2>{u.kind === 'dryer' ? 'Kompresor terkait' : 'Air dryer terkait'}</h2>
          </div>
          {data.related.length ? (
            <ul className="cas-chips">
              {data.related.map((r) => (
                <li key={r.relationshipId}>
                  <a className="code-text" href={`/compressed-air/equipment/${r.id}?date=${date}`}>
                    {r.sec}
                  </a>{' '}
                  <StateBadge state={r.state} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">
              Belum ada relasi yang dikonfigurasi; pasangan tidak ditebak dari nomor tag.
            </p>
          )}
          {data.canManage && u.kind === 'compressor' && <Relationships detail={data} onDone={done} />}
        </section>
      )}
      <section className="panel">
        <div className="section-head">
          <h2>Bacaan terverifikasi</h2>
          <a href={`/compressed-air/history?equipmentId=${u.id}&areaId=${u.areaId}`}>History lengkap</a>
        </div>
        {data.readings.length ? (
          <div className="scroll-table" tabIndex={0} role="region" aria-label={`Bacaan ${u.sec}`}>
            <table className="audit-table cas-table cas-stack">
              <thead>
                <tr>
                  <th scope="col">Tanggal</th>
                  <th scope="col">Status</th>
                  <th scope="col">Waktu</th>
                  <th scope="col">Nilai</th>
                  <th scope="col">Condensate</th>
                  <th scope="col">Catatan</th>
                  <th scope="col">Pengirim</th>
                </tr>
              </thead>
              <tbody>
                {data.readings.map((r) => (
                  <tr key={r.id}>
                    <td data-label="Tanggal">{formatDay(r.date)}</td>
                    <td data-label="Status">{r.status ? (stateLabels[r.status] ?? r.status) : '–'}</td>
                    <td data-label="Waktu">{formatWib(r.measuredAt)}</td>
                    <td data-label="Nilai">{mainValues(u.kind, r)}</td>
                    <td data-label="Condensate">{r.condensate ?? '–'}</td>
                    <td data-label="Catatan">{r.remarks || '–'}</td>
                    <td data-label="Pengirim">
                      {r.submittedByName}
                      {r.revision > 1 ? ` · revisi ${r.revision}` : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">Belum ada bacaan terkirim sampai {formatDay(date)}.</p>
        )}
      </section>
      <div className="dashboard-row two-columns cas-area-row">
        <section className="panel">
          <div className="section-head">
            <h2>Breakdown</h2>
          </div>
          {data.breakdowns.length ? (
            <ul className="cas-timeline">
              {data.breakdowns.map((b) => (
                <li key={b.id}>
                  <small className="muted">
                    {formatWib(b.startedAt)} – {b.endedAt ? formatWib(b.endedAt) : 'masih aktif'}
                  </small>
                  <p>
                    <a href={`/compressed-air/breakdowns?status=all&id=${b.id}`}>{b.reason}</a> · PIC {b.pic}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">Belum pernah breakdown.</p>
          )}
        </section>
        <section className="panel">
          <div className="section-head">
            <h2>Watchlist</h2>
          </div>
          {data.watchlist.length ? (
            <ul className="cas-timeline">
              {data.watchlist.map((w) => (
                <li key={w.id}>
                  <small className="muted">
                    {formatWib(w.startedAt)} · {w.status === 'open' ? 'Terbuka' : 'Ditutup'} · PIC {w.pic}
                  </small>
                  <p>
                    <a href={`/compressed-air/watchlist?status=all&id=${w.id}`}>
                      {casWatchParameters[w.parameter as CasWatchParameter]?.label ?? w.parameter}:{' '}
                      {w.finding}
                    </a>
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">Tidak ada item Watchlist.</p>
          )}
        </section>
      </div>
      {u.kind === 'compressor' && (
        <section className="panel">
          <div className="section-head">
            <h2>Meter event</h2>
          </div>
          <p className="fine">
            Reset, penggantian atau overhaul hour meter. Meter sesudah menjadi titik awal perhitungan running
            hours berikutnya.
          </p>
          {data.meterEvents.length ? (
            <ul className="cas-timeline">
              {data.meterEvents.map((m) => (
                <li key={m.id}>
                  <small className="muted">
                    {formatWib(m.occurredAt)} · {m.createdByName}
                  </small>
                  <p>
                    {casMeterEventLabels[m.type as keyof typeof casMeterEventLabels] ?? m.type}:{' '}
                    {m.meterBefore !== null ? `${fmt(m.meterBefore, 1)} → ` : ''}
                    {fmt(m.meterAfter, 1)} j · {m.notes}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">Belum ada meter event.</p>
          )}
          {data.canManage && <MeterEventForm unitId={u.id} onDone={done} />}
        </section>
      )}
      {toast && <Toast message={toast} onDismiss={() => setToast('')} />}
    </div>
  );
}

function MeterEventForm({ unitId, onDone }: { unitId: string; onDone: (message: string) => void }) {
  const [type, setType] = useState<string>('reset');
  const [at, setAt] = useState('');
  const [before, setBefore] = useState('');
  const [after, setAfter] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await sendJson('POST', `equipment/${unitId}/meter-events`, {
        type,
        occurredAt: fromWibInput(at) ?? '',
        meterBefore: before || null,
        meterAfter: after,
        notes,
      });
      setBefore('');
      setAfter('');
      setNotes('');
      onDone('Meter event dicatat.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="cas-grid cas-admin-form" onSubmit={submit}>
      <label className="cas-field">
        Jenis
        <Select searchable={false} value={type} onChange={(e) => setType(e.target.value)}>
          {casMeterEventTypes.map((t) => (
            <option key={t} value={t}>
              {casMeterEventLabels[t]}
            </option>
          ))}
        </Select>
      </label>
      <label className="cas-field">
        Waktu kejadian (WIB)
        <DateTimeField
          type="datetime-local"
          calendarLabel="Buka kalender meter event"
          value={at}
          required
          onChange={(e) => setAt(e.target.value)}
        />
      </label>
      <label className="cas-field">
        Meter sebelum (opsional)
        <Input inputMode="decimal" value={before} onChange={(e) => setBefore(e.target.value)} />
      </label>
      <label className="cas-field">
        Meter sesudah
        <Input inputMode="decimal" value={after} required onChange={(e) => setAfter(e.target.value)} />
      </label>
      <label className="cas-field cas-field-wide">
        Bukti atau catatan
        <Textarea value={notes} maxLength={500} required onChange={(e) => setNotes(e.target.value)} />
      </label>
      {error && (
        <p className="notice error cas-field-wide" role="alert">
          {error}
        </p>
      )}
      <div className="form-actions cas-field-wide">
        <Button type="submit" className="secondary" busy={busy}>
          Catat meter event
        </Button>
      </div>
    </form>
  );
}

type Dryer = { id: string; sec: string; kind: string; retiredOn: string | null };
function Relationships({ detail, onDone }: { detail: Detail; onDone: (message: string) => void }) {
  const [dryers, setDryers] = useState<Dryer[]>([]);
  const [dryerId, setDryerId] = useState('');
  const [from, setFrom] = useState(wibDate());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    getJson<{ items: Dryer[] }>('equipment?area=' + detail.unit.areaId)
      .then((r) => setDryers(r.items.filter((d) => d.kind === 'dryer' && !d.retiredOn)))
      .catch((e) => setError(e.message));
  }, [detail.unit.areaId]);
  const run = async (action: () => Promise<unknown>, message: string) => {
    setBusy(true);
    setError('');
    try {
      await action();
      onDone(message);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const open = detail.relationships.filter((r) => !r.endedOn);
  if (!dryers.length && !open.length) return null;
  return (
    <div className="cas-admin-form">
      {open.length > 0 && (
        <ul className="cas-timeline">
          {open.map((r) => (
            <li key={r.id}>
              <small className="muted">
                Sejak {formatDay(r.effectiveFrom)} · {r.createdByName}
              </small>
              <p>
                <span className="code-text">{r.otherSec}</span>{' '}
                <Button
                  type="button"
                  className="ghost small"
                  busy={busy}
                  onClick={() =>
                    void run(
                      () => sendJson('POST', `relationships/${r.id}/end`, { endedOn: wibDate() }),
                      'Relasi diakhiri hari ini.',
                    )
                  }
                >
                  Akhiri hari ini
                </Button>
              </p>
            </li>
          ))}
        </ul>
      )}
      {dryers.length > 0 && (
        <form
          className="cas-toolbar"
          onSubmit={(e) => {
            e.preventDefault();
            void run(
              () =>
                sendJson('POST', `equipment/${detail.unit.id}/relationships`, {
                  dryerId,
                  effectiveFrom: from,
                }),
              'Air dryer dihubungkan.',
            );
          }}
        >
          <label>
            Hubungkan air dryer
            <Select value={dryerId} onChange={(e) => setDryerId(e.target.value)}>
              <option value="">Pilih air dryer</option>
              {dryers.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.sec}
                </option>
              ))}
            </Select>
          </label>
          <label>
            Berlaku mulai
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <Button type="submit" className="secondary" busy={busy} disabled={!dryerId}>
            Hubungkan
          </Button>
        </form>
      )}
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
