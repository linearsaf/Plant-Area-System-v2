'use client';
// Dashboard plant (PRD §9, CAS-DS-001..003): availability, breakdown, cakupan inspeksi, PV per area, trend.
import { useState } from 'react';
import { wibDate } from '@plant/contracts';
import { EmptyState, Input } from '@plant/ui';
import type { PlantDashboard } from '@plant/compressed-air-core';
import { formatWib } from './client-api';
import {
  ErrorNotice,
  PressureSummary,
  StateBadge,
  formatDay,
  percent,
  stateLabels,
  useApi,
  useUrlState,
} from './cas-ui';
import { TrendPanel } from './trend-panel';

type Area = PlantDashboard['areas'][number];
const sessionText = (a: Area) =>
  a.session?.status === 'submitted'
    ? 'Inspeksi terkirim'
    : a.session?.status === 'draft'
      ? `Draft · ${a.session.ownerName}`
      : 'Belum diinspeksi';
/** "6 Load · 1 Breakdown" dari status air dryer. */
export const countStates = (states: (string | null)[]) =>
  Object.entries(
    states.reduce<Record<string, number>>(
      (m, s) => ({ ...m, [s ?? 'unknown']: (m[s ?? 'unknown'] ?? 0) + 1 }),
      {},
    ),
  )
    .map(([s, n]) => `${n} ${stateLabels[s] ?? s}`)
    .join(' · ');

export function DashboardView({ initialDate }: { initialDate: string }) {
  const today = wibDate();
  const [date, setDate] = useState(initialDate);
  useUrlState({ date: date === today ? '' : date });
  const { data, error, busy, reload } = useApi<PlantDashboard>('dashboard?date=' + date);
  const t = data?.totals;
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
          Status unit diambil dari inspeksi terkirim pada {formatDay(date)}. Unit tanpa inspeksi tanggal itu
          dihitung Unknown.
        </p>
      </div>
      <ErrorNotice error={error} retry={reload} />
      {data && !data.areas.length ? (
        <EmptyState title="Tidak ada area" description="Grant Anda belum mencakup area mana pun." />
      ) : (
        <>
          <div className="stats cas-kpis" aria-label="Ringkasan plant">
            <article className="stat">
              <span>Availability kompresor</span>
              <strong className="code-text">{t ? percent(t.availability.percent) : '…'}</strong>
              <small>
                {t
                  ? `${t.availability.available} dari ${t.availability.total} unit Load atau Standby`
                  : 'Memuat…'}
              </small>
            </article>
            <a className="stat cas-kpi-link" href="/compressed-air/breakdowns?status=active">
              <span>Breakdown aktif</span>
              <strong
                className={t && t.breakdowns.compressor + t.breakdowns.dryer ? 'warning-text' : undefined}
              >
                {t ? t.breakdowns.compressor + t.breakdowns.dryer : '…'}
              </strong>
              <small>
                {t ? `${t.breakdowns.compressor} kompresor · ${t.breakdowns.dryer} air dryer` : 'Memuat…'}
              </small>
            </a>
            <a className="stat cas-kpi-link" href={`/compressed-air/inspection?date=${date}`}>
              <span>Inspeksi terkirim</span>
              <strong>
                {t ? t.coverage.submitted : '…'} <small>/ {t?.coverage.total ?? '–'} area</small>
              </strong>
              <small>
                {t?.lastSubmittedAt ? `Terakhir ${formatWib(t.lastSubmittedAt)}` : 'Belum ada yang terkirim'}
              </small>
            </a>
            <a className="stat cas-kpi-link" href={`/compressed-air/watchlist?date=${date}`}>
              <span>Watchlist</span>
              <strong>{t ? t.watchlist.manual + t.watchlist.findings : '…'}</strong>
              <small>
                {t
                  ? `${t.watchlist.manual} item terbuka · ${t.watchlist.findings} temuan inspeksi`
                  : 'Memuat…'}
              </small>
            </a>
          </div>
          <div className="equipment-grid cas-area-grid">
            {(data?.areas ?? []).map((a) => (
              <a
                key={a.id}
                href={`/compressed-air/areas/${a.id}?date=${date}`}
                className="equipment-card cas-area-card"
              >
                <div className="card-top">
                  <div>
                    <p className="eyebrow">{sessionText(a)}</p>
                    <h2>{a.label}</h2>
                  </div>
                  <span aria-hidden="true">↗</span>
                </div>
                <p className="cas-availability">
                  <strong className="code-text">{percent(a.availability.percent)}</strong>{' '}
                  <small className="muted">
                    {a.availability.available}/{a.availability.total} kompresor tersedia
                  </small>
                </p>
                <ul className="cas-chips" aria-label={`Status kompresor ${a.label}`}>
                  {a.compressors.map((c) => (
                    <li key={c.id}>
                      <span className="code-text">{c.sec}</span> <StateBadge state={c.state} />
                    </li>
                  ))}
                </ul>
                {a.dryers.length > 0 && (
                  <p className="fine">Air dryer: {countStates(a.dryers.map((d) => d.state))}</p>
                )}
                <PressureSummary pressure={a.pressure} date={date} />
              </a>
            ))}
            {!data &&
              !error &&
              Array.from({ length: 4 }, (_, i) => <span key={i} className="skeleton cas-card-skeleton" />)}
          </div>
          {data && (
            <TrendPanel
              views={['plant', 'area', 'units']}
              areas={data.areas.map((a) => ({ id: a.id, label: a.label }))}
            />
          )}
        </>
      )}
    </div>
  );
}
