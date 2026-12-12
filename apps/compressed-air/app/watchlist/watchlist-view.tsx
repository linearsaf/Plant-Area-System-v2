'use client';
// Watchlist (PRD §11): breakdown aktif, temuan terhitung (read-only) dan item manual yang dipantau.
import { useEffect, useState } from 'react';
import { casWatchParameters, wibDate, type CasWatchParameter } from '@plant/contracts';
import { Button, EmptyState, Input, Overlay, Select, TableSkeleton, Textarea, Toast } from '@plant/ui';
import type { WatchDetail, WatchlistView as View } from '@plant/compressed-air-core';
import { formatWib, getJson, sendJson } from '../client-api';
import { ErrorNotice, FilterBar, fmt, formatDay, useApi, useUrlState } from '../cas-ui';
import { CreateSheet, useKey, type Prefill } from '../watch-sheet';

type Finding = View['findings'][number];
const DAY = 86_400_000;
/** Umur dalam hari dari waktu ISO sampai sekarang: "Hari ini" atau "N hari". */
const ago = (iso: string) => {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / DAY);
  return days ? `${days} hari` : 'Hari ini';
};
const updated = (iso: string | null) => {
  if (!iso) return 'belum ada update';
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / DAY);
  return days ? `update ${days} hari lalu` : 'update hari ini';
};
const parameterLabel = (p: string) => casWatchParameters[p as CasWatchParameter]?.label ?? p;
const findingText = (f: Finding) =>
  f.unit
    ? `${parameterLabel(f.parameter)} ${fmt(f.value, 3)} ${f.unit} ${f.source === 'pv_min_bar' ? 'di bawah minimum' : 'di atas batas'} ${fmt(f.limit, 3)} ${f.unit}`
    : `Condensate abnormal`;

export function WatchlistView({
  areas,
  initial,
}: {
  areas: { id: string; label: string }[];
  initial: { date: string; areaId: string; status: string; id: string | null };
}) {
  const today = wibDate();
  const [date, setDate] = useState(initial.date);
  const [areaId, setAreaId] = useState(initial.areaId);
  const [status, setStatus] = useState(initial.status);
  const [openId, setOpenId] = useState<string | null>(initial.id);
  const [creating, setCreating] = useState<Prefill | 'new' | null>(null);
  const [toast, setToast] = useState('');
  useUrlState({ date: date === today ? '' : date, areaId, status: status === 'open' ? '' : status });
  const q = new URLSearchParams({ date, status });
  if (areaId) q.set('areaId', areaId);
  const { data, error, busy, reload } = useApi<View>('watchlist?' + q);
  const areaLabel = (id: string) => areas.find((a) => a.id === id)?.label ?? id;
  const changed = (message: string) => {
    setToast(message);
    reload();
  };
  return (
    <div className="cas-board" aria-busy={busy}>
      <FilterBar
        active={Number(date !== today) + Number(!!areaId)}
        summary={`${date === today ? 'Hari ini' : formatDay(date)} · ${areaId ? areaLabel(areaId) : 'Semua area'}`}
        onReset={() => {
          setDate(today);
          setAreaId('');
        }}
        actions={
          data?.canWatch && (
            <Button type="button" className="primary" onClick={() => setCreating('new')}>
              Tambah item
            </Button>
          )
        }
      >
        <label>
          Tanggal (WIB)
          <Input
            type="date"
            required
            value={date}
            max={today}
            onChange={(e) => e.target.value && setDate(e.target.value)}
          />
        </label>
        <label>
          Area
          <Select value={areaId} onChange={(e) => setAreaId(e.target.value)}>
            <option value="">Semua area</option>
            {areas.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </Select>
        </label>
      </FilterBar>
      <ErrorNotice error={error} retry={reload} />
      {!data ? (
        !error && <TableSkeleton rows={6} />
      ) : (
        <>
          <section className="panel">
            <div className="section-head">
              <h2>Breakdown aktif</h2>
              <span className="badge">{data.breakdowns.length}</span>
            </div>
            {data.breakdowns.length ? (
              <div className="scroll-table" tabIndex={0} role="region" aria-label="Breakdown aktif">
                <table className="audit-table cas-table cas-stack">
                  <thead>
                    <tr>
                      <th scope="col">Aset</th>
                      <th scope="col">Status</th>
                      <th scope="col">Area</th>
                      <th scope="col">Mulai</th>
                      <th scope="col">Alasan dan PIC</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.breakdowns.map((b) => (
                      <tr key={b.id}>
                        <td data-label="Aset">
                          <a
                            className="code-text cas-row-open"
                            href={`/compressed-air/breakdowns?status=active&id=${b.id}`}
                          >
                            {b.sec}
                          </a>
                        </td>
                        <td data-label="Status">
                          <span className="badge orange">{b.ageDays ? `${b.ageDays} hari` : 'Hari ini'}</span>
                        </td>
                        <td data-label="Area">{areaLabel(b.areaId)}</td>
                        <td data-label="Mulai">{formatWib(b.startedAt)}</td>
                        <td data-label="Alasan dan PIC">
                          {b.reason}
                          <small className="muted"> · {b.pic}</small>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="muted">Tidak ada breakdown aktif pada {formatDay(date)}.</p>
            )}
          </section>
          <section className="panel">
            <div className="section-head">
              <h2>Temuan inspeksi {formatDay(date)}</h2>
              <span className="badge">{data.findings.length}</span>
            </div>
            <p className="fine">
              Dihitung dari inspeksi terkirim tanggal ini dan threshold yang berlaku. Temuan tidak disimpan
              otomatis; catat ke Watchlist bila perlu dipantau.
            </p>
            {data.findings.length ? (
              <div className="scroll-table" tabIndex={0} role="region" aria-label="Temuan inspeksi">
                <table className="audit-table cas-table cas-stack">
                  <thead>
                    <tr>
                      <th scope="col">Aset</th>
                      <th scope="col">Status</th>
                      <th scope="col">Area</th>
                      <th scope="col">Temuan</th>
                      <th scope="col">Waktu</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.findings.map((f) => (
                      <tr key={`${f.equipmentId}:${f.source}`}>
                        <td data-label="Aset">
                          <a
                            className="code-text cas-row-open"
                            href={`/compressed-air/equipment/${f.equipmentId}?date=${date}`}
                          >
                            {f.sec}
                          </a>
                        </td>
                        <td data-label="Status">
                          {f.registeredId ? (
                            <span className="cas-watched">
                              <span className="badge neutral">Dipantau</span>
                              <button
                                type="button"
                                className="ghost small cas-row-open"
                                onClick={() => setOpenId(f.registeredId)}
                              >
                                Lihat item
                              </button>
                            </span>
                          ) : data.canWatch ? (
                            <button
                              type="button"
                              className="secondary small"
                              onClick={() =>
                                setCreating({
                                  equipmentId: f.equipmentId,
                                  parameter: f.parameter,
                                  finding: findingText(f),
                                  sourceRef: f.readingId,
                                })
                              }
                            >
                              Catat ke Watchlist
                            </button>
                          ) : (
                            <span className="badge neutral">Belum dipantau</span>
                          )}
                        </td>
                        <td data-label="Area">{areaLabel(f.areaId)}</td>
                        <td data-label="Temuan">{findingText(f)}</td>
                        <td data-label="Waktu">{formatWib(f.measuredAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="muted">Tidak ada temuan dari inspeksi tanggal ini.</p>
            )}
          </section>
          <section className="panel">
            <div className="section-head">
              <h2>Item Watchlist</h2>
              <div className="cas-head-control">
                <Select
                  searchable={false}
                  value={status}
                  aria-label="Status item"
                  onChange={(e) => setStatus(e.target.value)}
                >
                  <option value="open">Terbuka</option>
                  <option value="closed">Ditutup</option>
                  <option value="all">Semua</option>
                </Select>
              </div>
            </div>
            {data.items.length ? (
              <div className="scroll-table" tabIndex={0} role="region" aria-label="Item Watchlist">
                <table className="audit-table cas-table cas-stack">
                  <thead>
                    <tr>
                      <th scope="col">Aset</th>
                      <th scope="col">Status</th>
                      <th scope="col">Parameter</th>
                      <th scope="col">Temuan</th>
                      <th scope="col">Dipantau</th>
                      <th scope="col">PIC</th>
                      <th scope="col">Kondisi terkini</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...data.items]
                      // Item terbuka: yang paling lama tidak diperbarui di atas, agar pemantauan terlantar terlihat.
                      .sort((a, b) =>
                        a.status === 'open' && b.status === 'open'
                          ? (a.lastUpdateAt ?? a.startedAt).localeCompare(b.lastUpdateAt ?? b.startedAt)
                          : 0,
                      )
                      .map((w) => (
                        <tr key={w.id}>
                          <td data-label="Aset">
                            <button
                              type="button"
                              className="ghost code-text cas-row-open"
                              onClick={() => setOpenId(w.id)}
                            >
                              {w.sec}
                            </button>
                          </td>
                          <td data-label="Status">
                            <span className={`badge ${w.status === 'open' ? 'orange' : 'neutral'}`}>
                              {w.status === 'open' ? 'Terbuka' : 'Ditutup'}
                            </span>
                          </td>
                          <td data-label="Parameter">{parameterLabel(w.parameter)}</td>
                          <td data-label="Temuan">{w.finding}</td>
                          <td data-label="Dipantau">
                            {w.status === 'open' ? `${ago(w.startedAt)}` : formatWib(w.startedAt)}
                            <small className="muted"> · {updated(w.lastUpdateAt)}</small>
                          </td>
                          <td data-label="PIC">{w.pic}</td>
                          <td data-label="Kondisi terkini">{w.condition || '–'}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState
                title="Tidak ada item"
                description={
                  status === 'open' ? 'Belum ada item Watchlist terbuka.' : 'Tidak ada item untuk filter ini.'
                }
              />
            )}
            {data.truncated && (
              <p className="fine">Menampilkan 200 item terbaru. Export untuk daftar lengkap.</p>
            )}
          </section>
        </>
      )}
      <CreateSheet
        prefill={creating}
        onClose={() => setCreating(null)}
        onCreated={() => {
          setCreating(null);
          changed('Item Watchlist dicatat.');
        }}
      />
      <DetailSheet id={openId} onClose={() => setOpenId(null)} onChanged={changed} />
      {toast && <Toast message={toast} onDismiss={() => setToast('')} />}
    </div>
  );
}

function DetailSheet({
  id,
  onClose,
  onChanged,
}: {
  id: string | null;
  onClose: () => void;
  onChanged: (message: string) => void;
}) {
  const [detail, setDetail] = useState<WatchDetail | null>(null);
  const [note, setNote] = useState('');
  const [condition, setCondition] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const updateKey = useKey(),
    closeKey = useKey();
  const load = async () => {
    if (!id) return;
    try {
      setDetail(await getJson<WatchDetail>('watchlist/' + id));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    setDetail(null);
    setNote('');
    setCondition('');
    setReason('');
    setError('');
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  const send = async (path: string, body: object, key: ReturnType<typeof useKey>, message: string) => {
    setBusy(true);
    setError('');
    try {
      await sendJson('POST', path, body, key.for(body));
      key.reset();
      setNote('');
      setCondition('');
      setReason('');
      await load();
      onChanged(message);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const w = detail?.item;
  return (
    <Overlay open={!!id} onClose={onClose} title={w ? `Watchlist ${w.sec}` : 'Watchlist'} kind="sheet">
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      {!detail || !w ? (
        !error && <TableSkeleton rows={3} />
      ) : (
        <div className="form-stack">
          <dl className="cas-facts">
            <dt>Status</dt>
            <dd>
              <span className={`badge ${w.status === 'open' ? 'orange' : 'neutral'}`}>
                {w.status === 'open' ? 'Terbuka' : 'Ditutup'}
              </span>
            </dd>
            <dt>Parameter</dt>
            <dd>{parameterLabel(w.parameter)}</dd>
            <dt>Temuan</dt>
            <dd>{w.finding}</dd>
            <dt>Mulai</dt>
            <dd>
              {formatWib(w.startedAt)} · dicatat {w.createdByName}
            </dd>
            <dt>PIC</dt>
            <dd>{w.pic}</dd>
            {w.recommendedAction && (
              <>
                <dt>Rekomendasi</dt>
                <dd>{w.recommendedAction}</dd>
              </>
            )}
            <dt>Kondisi terkini</dt>
            <dd>{w.condition || '–'}</dd>
            {w.closedAt && (
              <>
                <dt>Ditutup</dt>
                <dd>
                  {formatWib(w.closedAt)} · {w.closedByName} · {w.closeReason}
                </dd>
              </>
            )}
          </dl>
          <h3>Catatan pemantauan</h3>
          {detail.updates.length ? (
            <ol className="cas-timeline">
              {detail.updates.map((u) => (
                <li key={u.id}>
                  <small className="muted">
                    {formatWib(u.createdAt)} · {u.actorName}
                  </small>
                  <p>{u.note}</p>
                  {u.condition && <p className="fine">Kondisi: {u.condition}</p>}
                </li>
              ))}
            </ol>
          ) : (
            <p className="muted">Belum ada catatan.</p>
          )}
          {detail.canWatch && w.status === 'open' && (
            <>
              <form
                className="form-stack"
                onSubmit={(e) => {
                  e.preventDefault();
                  void send(
                    `watchlist/${w.id}/updates`,
                    { note, condition: condition || undefined, expectedVersion: w.version },
                    updateKey,
                    'Catatan ditambahkan.',
                  );
                }}
              >
                <label>
                  Catatan
                  <Textarea
                    value={note}
                    maxLength={1000}
                    required
                    onChange={(e) => setNote(e.target.value)}
                  />
                </label>
                <label>
                  Kondisi terkini (opsional)
                  <Input value={condition} maxLength={500} onChange={(e) => setCondition(e.target.value)} />
                </label>
                <div className="form-actions">
                  <Button type="submit" className="secondary" busy={busy}>
                    Tambah catatan
                  </Button>
                </div>
              </form>
              <form
                className="form-stack cas-retire"
                onSubmit={(e) => {
                  e.preventDefault();
                  void send(
                    `watchlist/${w.id}/close`,
                    { reason, expectedVersion: w.version },
                    closeKey,
                    'Item Watchlist ditutup.',
                  );
                }}
              >
                <label>
                  Alasan penutupan
                  <Textarea
                    value={reason}
                    maxLength={500}
                    required
                    onChange={(e) => setReason(e.target.value)}
                  />
                </label>
                <div className="form-actions">
                  <Button type="submit" className="danger" busy={busy}>
                    Tutup item
                  </Button>
                </div>
              </form>
            </>
          )}
        </div>
      )}
    </Overlay>
  );
}
