'use client';
// Detail area (CAS-DS-004/005): roster dengan bacaan terakhir, PV, temuan dan konteks RMK.
import { useState } from 'react';
import { casDateRange, casKindLabels, casWatchParameters, wibDate } from '@plant/contracts';
import { Heading, Heatmap, Input, TableSkeleton } from '@plant/ui';
import type { AreaDetail } from '@plant/compressed-air-core';
import { formatWib } from '../../client-api';
import {
  ErrorNotice,
  PressureSummary,
  ReadingValues,
  StateBadge,
  fmt,
  formatDay,
  percent,
  useApi,
  useUrlState,
} from '../../cas-ui';
import { TrendPanel } from '../../trend-panel';

export function AreaView({
  areaId,
  label,
  initialDate,
}: {
  areaId: string;
  label: string;
  initialDate: string;
}) {
  const today = wibDate();
  const [date, setDate] = useState(initialDate);
  useUrlState({ date: date === today ? '' : date });
  const { data, error, busy, reload } = useApi<AreaDetail>(`areas/${areaId}/detail?date=${date}`);
  const units = data ? [...data.compressors, ...data.dryers] : [];
  const findings = new Map<string, number>();
  for (const f of data?.findings ?? []) findings.set(f.equipmentId, (findings.get(f.equipmentId) ?? 0) + 1);
  const context = data?.context ? new Map(data.context.map((c) => [c.date, c])) : null;
  return (
    <div className="cas-board" aria-busy={busy}>
      <div>
        <nav className="breadcrumbs" aria-label="Lokasi halaman">
          <a href={`/compressed-air?date=${date}`}>Compressed Air Supply</a>
          <span aria-hidden="true">/</span>
          <strong aria-current="page">{label}</strong>
        </nav>
        <Heading
          eyebrow="Utilities / Compressed Air Supply"
          title={label}
          description="Daftar aset, bacaan terakhir, tekanan PV, temuan inspeksi, dan tren area ini."
        >
          <div className="heading-actions">
            <label className="cas-heading-field">
              Tanggal (WIB)
              <Input
                type="date"
                required
                value={date}
                max={today}
                onChange={(e) => e.target.value && setDate(e.target.value)}
              />
            </label>
            <a className="secondary" href={`/compressed-air/inspection/${areaId}?date=${date}`}>
              Buka inspeksi
            </a>
          </div>
        </Heading>
      </div>
      <ErrorNotice error={error} retry={reload} />
      {!data ? (
        !error && <TableSkeleton rows={6} />
      ) : (
        <>
          <div className="stats cas-kpis" aria-label={`Ringkasan ${data.label}`}>
            <article className="stat">
              <span>Availability kompresor</span>
              <strong className="code-text">{percent(data.availability.percent)}</strong>
              <small>
                {data.availability.available} dari {data.availability.total} unit Load atau Standby
              </small>
            </article>
            <article className="stat">
              <span>Breakdown aktif</span>
              <strong
                className={data.breakdowns.compressor + data.breakdowns.dryer ? 'warning-text' : undefined}
              >
                {data.breakdowns.compressor + data.breakdowns.dryer}
              </strong>
              <small>
                {data.breakdowns.compressor} kompresor · {data.breakdowns.dryer} air dryer
              </small>
            </article>
            <article className="stat">
              <span>Inspeksi</span>
              <strong>
                {data.session?.status === 'submitted' ? 'Terkirim' : data.session ? 'Draft' : 'Belum'}
              </strong>
              <small>
                {data.session?.submittedAt
                  ? `${formatWib(data.session.submittedAt)} · ${data.session.ownerName}`
                  : data.session
                    ? `Diisi ${data.session.ownerName}`
                    : `Belum ada inspeksi ${formatDay(date)}`}
              </small>
            </article>
          </div>
          <div className="dashboard-row two-columns cas-area-row">
            <section className="panel">
              <div className="section-head">
                <h2>Tekanan {data.vessel}</h2>
              </div>
              <PressureSummary pressure={data.pressure} date={date} />
            </section>
            <section className="panel">
              <div className="section-head">
                <h2>Temuan inspeksi</h2>
                <a href={`/compressed-air/watchlist?date=${date}&areaId=${areaId}`}>Watchlist</a>
              </div>
              {data.findings.length ? (
                <ul className="cas-findings">
                  {data.findings.map((f) => (
                    <li key={`${f.equipmentId}:${f.source}`}>
                      <span className="code-text">{f.sec}</span> {casWatchParameters[f.parameter].label}{' '}
                      <strong>{f.unit ? `${fmt(f.value, 3)} ${f.unit}` : 'Abnormal'}</strong>
                      {f.limit && (
                        <small className="muted">
                          {' '}
                          (batas {fmt(f.limit, 3)} {f.unit})
                        </small>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">
                  Tidak ada temuan dari inspeksi {formatDay(date)}. Suhu dan PDP hanya diklasifikasikan bila
                  batasnya sudah ditetapkan.
                </p>
              )}
            </section>
          </div>
          <section className="panel">
            <div className="section-head">
              <h2>Daftar aset</h2>
            </div>
            <div className="scroll-table" tabIndex={0} role="region" aria-label={`Daftar aset ${data.label}`}>
              <table className="audit-table cas-table cas-stack">
                <thead>
                  <tr>
                    <th scope="col">Aset</th>
                    <th scope="col">Status</th>
                    <th scope="col">Jenis</th>
                    <th scope="col">Bacaan terakhir</th>
                    <th scope="col">Nilai</th>
                    <th scope="col">Breakdown</th>
                  </tr>
                </thead>
                <tbody>
                  {units.map((u) => (
                    <tr key={u.id}>
                      <td data-label="Aset">
                        <a
                          className="code-text cas-row-open"
                          href={`/compressed-air/equipment/${u.id}?date=${date}`}
                        >
                          {u.sec}
                        </a>
                      </td>
                      <td data-label="Status">
                        <StateBadge state={u.state} />
                        {findings.get(u.id) ? (
                          <small className="warning-text"> · {findings.get(u.id)} temuan</small>
                        ) : null}
                      </td>
                      <td data-label="Jenis">{casKindLabels[u.kind]}</td>
                      <td data-label="Bacaan terakhir">
                        {u.last ? (
                          u.current ? (
                            formatWib(u.last.measuredAt)
                          ) : (
                            <span className="muted">{formatDay(u.last.date)} (bukan tanggal ini)</span>
                          )
                        ) : (
                          <span className="muted">Belum ada</span>
                        )}
                      </td>
                      <td data-label="Nilai">{u.last ? <ReadingValues kind={u.kind} r={u.last} /> : '–'}</td>
                      <td data-label="Breakdown">
                        {u.breakdown ? (
                          <a href={`/compressed-air/breakdowns?status=active&id=${u.breakdown.id}`}>
                            Sejak {formatWib(u.breakdown.startedAt)}
                          </a>
                        ) : (
                          '–'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          {context && (
            <section className="panel">
              <div className="section-head">
                <h2>Raw Mill dan Cooling Tower</h2>
              </div>
              <p className="fine">
                Konteks line {data.line}, 30 hari sampai {formatDay(date)}. Hari tanpa inspeksi terkirim
                tampil sebagai garis tipis; flow Cooling Tower terbaca saat sel dipilih.
              </p>
              {/* Strip harian menggantikan tabel 30 baris (audit A-02); tabel tetap ada di dalam Heatmap untuk pembaca layar. */}
              <Heatmap
                dates={casDateRange(data.contextFrom, date)}
                rows={(['rawMill', 'coolingTower'] as const).map((key) => {
                  const days = casDateRange(data.contextFrom, date).map((d) => context.get(d));
                  return {
                    key,
                    label: key === 'rawMill' ? `Raw Mill ${data.line}` : `Cooling Tower ${data.line}`,
                    values: days.map((c) => (c?.[key] ? Number(c[key] === 'run') : null)),
                    notes: days.map((c) => (c?.flow ? `Flow CT ${fmt(c.flow, 1)} Nm³/h` : null)),
                  };
                })}
                label={`Raw Mill dan Cooling Tower line ${data.line}`}
                unit=""
                tone={(v) => (v ? 'var(--primary-500)' : 'var(--gray-400)')}
                format={(v) => (v ? 'Run' : 'Stop')}
                legend={[
                  { color: 'var(--primary-500)', label: 'Run' },
                  { color: 'var(--gray-400)', label: 'Stop' },
                ]}
              />
            </section>
          )}
          <TrendPanel views={['area', 'units']} areaId={areaId} hasDryers={data.dryers.length > 0} />
        </>
      )}
    </div>
  );
}
