'use client';
// Detail area (CAS-DS-004/005): roster dengan bacaan terakhir, PV, temuan dan konteks RMK.
import { useState } from 'react';
import { casDateRange, casKindLabels, casWatchParameters, wibDate } from '@plant/contracts';
import { Heading, Input, TableSkeleton } from '@plant/ui';
import type { AreaDetail } from '@plant/compressed-air-core';
import { formatWib } from '../../client-api';
import {
  ErrorNotice,
  PressureSummary,
  StateBadge,
  fmt,
  formatDay,
  percent,
  useApi,
  useUrlState,
} from '../../cas-ui';
import { TrendPanel } from '../../trend-panel';

type Unit = AreaDetail['compressors'][number];
/** Nilai utama per jenis aset dari bacaan terakhir. */
/** Nilai utama bacaan; isian kosong (mis. unit Standby) tidak ditampilkan. */
export function mainValues(kind: string, r: NonNullable<Unit['last']>) {
  const parts: [string, string | null, string, number?][] =
    kind === 'compressor'
      ? [
          ['Output', r.outputC, '°C'],
          ['Element', r.elementOutletC, '°C'],
          ['RH', r.runningHours, 'j', 1],
        ]
      : kind === 'dryer'
        ? [
            ['PDP', r.pdpC, '°C'],
            ['Outlet', r.outletC, '°C'],
          ]
        : [['PV', r.pressureBar, 'bar', 3]];
  const shown = parts.filter(([, v]) => v !== null && v !== '');
  return shown.length ? shown.map(([l, v, u, d]) => `${l} ${fmt(v, d)} ${u}`).join(' · ') : '–';
}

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
  const context = data?.context ? new Map(data.context.map((c) => [c.date, c])) : null;
  return (
    <div className="cas-board" aria-busy={busy}>
      <div>
        <nav className="breadcrumbs" aria-label="Lokasi halaman">
          <a href={`/compressed-air?date=${date}`}>Dashboard</a>
          <span aria-hidden="true">/</span>
          <strong aria-current="page">{label}</strong>
        </nav>
        <Heading
          eyebrow="Utilities / Compressed Air Supply"
          title={label}
          description="Roster dengan bacaan terakhir, tekanan PV, temuan inspeksi dan trend area ini."
        >
          <div className="heading-actions">
            <label className="cas-heading-field">
              Tanggal (WIB)
              <Input
                type="date"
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
                  threshold sudah ditetapkan.
                </p>
              )}
            </section>
          </div>
          <section className="panel">
            <div className="section-head">
              <h2>Roster</h2>
            </div>
            <div className="scroll-table" tabIndex={0} role="region" aria-label={`Roster ${data.label}`}>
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
                      <td data-label="Nilai">{u.last ? mainValues(u.kind, u.last) : '–'}</td>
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
                tampil kosong.
              </p>
              <div
                className="scroll-table"
                tabIndex={0}
                role="region"
                aria-label="Konteks Raw Mill dan Cooling Tower"
              >
                <table className="audit-table cas-table">
                  <thead>
                    <tr>
                      <th scope="col">Tanggal</th>
                      <th scope="col">Raw Mill</th>
                      <th scope="col">Cooling Tower</th>
                      <th scope="col">Flow</th>
                    </tr>
                  </thead>
                  <tbody>
                    {casDateRange(data.contextFrom, date)
                      .reverse()
                      .map((d) => {
                        const c = context.get(d);
                        return (
                          <tr key={d}>
                            <td>{formatDay(d)}</td>
                            <td>{c?.rawMill ? (c.rawMill === 'run' ? 'Run' : 'Stop') : '–'}</td>
                            <td>{c?.coolingTower ? (c.coolingTower === 'run' ? 'Run' : 'Stop') : '–'}</td>
                            <td className="code-text">{fmt(c?.flow)}</td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          <TrendPanel views={['area', 'units']} areaId={areaId} hasDryers={data.dryers.length > 0} />
        </>
      )}
    </div>
  );
}
