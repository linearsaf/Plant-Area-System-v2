'use client';
// Dashboard plant exception-first (PRD §9, CAS-DS-001..003, CAS-WL-004; docs/design/CAS-DASHBOARD-MANAGER-AUDIT.md).
// Susunan mengikuti Ringkasan Bag Filter: hero (grafik + kpi-rail), baris kartu, rail kanan prioritas + antrian.
import { useState, type PointerEvent } from 'react';
import {
  casThresholdParameters,
  casWatchParameters,
  wibDate,
  type CasWatchParameter,
} from '@plant/contracts';
import { AnimatedNumber, EmptyState, Heading, Heatmap, Icon, Input } from '@plant/ui';
import type { PlantDashboard, PressureMargins } from '@plant/compressed-air-core';
import { formatWib } from './client-api';
import {
  ErrorNotice,
  MarginBar,
  decimal,
  formatDay,
  percent,
  shortDay,
  signed,
  stateLabels,
  useApi,
  useUrlState,
} from './cas-ui';
import {
  actionQueue,
  compressorStates,
  countBy,
  dryerStates,
  inspected,
  pressureLow,
  rankAreas,
  reserve,
  type Action,
} from './dashboard-model';
import { TrendPanel } from './trend-panel';

type Area = PlantDashboard['areas'][number];
const DAY = 86_400_000;
const previousDay = (date: string) =>
  new Date(new Date(`${date}T00:00:00Z`).getTime() - DAY).toISOString().slice(0, 10);
const assetHref = (id: string, date: string) => `/compressed-air/equipment/${id}?date=${date}`;
const watchLabel = (p: string) => casWatchParameters[p as CasWatchParameter]?.label ?? p;
const limitLabel = (p: keyof typeof casThresholdParameters) =>
  casThresholdParameters[p].label.replace(/^Maksimum (\w)/, (_, c: string) => c.toUpperCase());
const sessionText = (a: Area) =>
  a.session?.status === 'submitted'
    ? `Terkirim ${a.session.submittedAt ? formatWib(a.session.submittedAt).replace(/^.*?, /, '') : ''}`.trim()
    : a.session?.status === 'draft'
      ? `Draft · ${a.session.ownerName}`
      : 'Belum diinspeksi';

/** Distribusi status satu jenis unit: batang tersegmen + legend berangka (status selalu teks, CAS-NF-004). */
function StatusBar({
  label,
  counts,
  list,
}: {
  label: string;
  counts: { state: string; count: number }[];
  /** Judul kecil di atas batang, mis. `Kompresor · 38 unit`. */
  list?: string;
}) {
  const total = counts.reduce((n, c) => n + c.count, 0);
  return (
    <div className="cas-status">
      {list && <p className="cas-status-title">{list}</p>}
      <div
        className="distribution-bar cas-status-bar"
        role="img"
        aria-label={`${label}: ${counts.map((c) => `${c.count} ${stateLabels[c.state]}`).join(', ')}`}
      >
        {total ? (
          counts.map((c) =>
            c.count ? (
              <span
                key={c.state}
                className={`cas-state-${c.state}${c.state === 'breakdown' ? ' hatched' : ''}`}
                style={{ flex: c.count }}
              />
            ) : null,
          )
        ) : (
          <span className="placeholder" />
        )}
      </div>
      <ul className="chart-legend cas-status-legend" aria-hidden="true">
        {counts.map((c) => (
          <li key={c.state}>
            <i className={`cas-state-${c.state}`} />
            <span>{stateLabels[c.state]}</span> <strong className="code-text">{c.count}</strong>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Matriks area (G3): satu baris per area, diurutkan dari yang paling bermasalah. */
function AreaMatrix({ data }: { data: PlantDashboard }) {
  const findings = new Map<string, number>();
  for (const f of data.findings) findings.set(f.equipmentId, (findings.get(f.equipmentId) ?? 0) + 1);
  const range = Math.max(
    0.5,
    ...data.areas.map((a) => Math.abs(a.pressure?.reading?.margin ?? 0)).filter(Number.isFinite),
  );
  return (
    <section className="panel cas-matrix-card" aria-labelledby="cas-matrix-title">
      <div className="section-head">
        <div>
          <h2 id="cas-matrix-title">Kondisi area</h2>
          <p className="fine">
            Paling bermasalah di atas: PV di bawah minimum, cadangan 0, breakdown, temuan, lalu belum
            diinspeksi.
          </p>
        </div>
      </div>
      <div className="cas-matrix-wrap" tabIndex={0} role="region" aria-label="Tabel kondisi area">
        <table className="cas-matrix">
          <caption className="sr-only">
            Area pada {formatDay(data.date)}, diurutkan dari yang paling bermasalah
          </caption>
          <thead>
            <tr>
              <th scope="col">Area</th>
              <th scope="col">Kompresor</th>
              <th scope="col">Cadangan</th>
              <th scope="col">Tekanan PV</th>
              <th scope="col">Breakdown</th>
              <th scope="col">Temuan</th>
            </tr>
          </thead>
          <tbody>
            {rankAreas(data.areas).map((a) => {
              const r = a.pressure?.reading;
              const spare = reserve(a);
              const down = [
                a.breakdowns.compressor ? `${a.breakdowns.compressor} CX` : '',
                a.breakdowns.dryer ? `${a.breakdowns.dryer} AY` : '',
              ].filter(Boolean);
              return (
                <tr key={a.id}>
                  <th scope="row" data-label="Area">
                    <a className="cas-row-link" href={`/compressed-air/areas/${a.id}?date=${data.date}`}>
                      {a.label}
                    </a>
                    <small>{sessionText(a)}</small>
                  </th>
                  <td data-label="Kompresor">
                    <span className="cas-cells" aria-hidden="true">
                      {a.compressors.map((c) => (
                        <i
                          key={c.id}
                          className={`cas-state-${c.state ?? 'unknown'}${c.state === 'breakdown' ? ' hatched' : ''}`}
                          data-finding={findings.get(c.id) ? '' : undefined}
                          title={`${c.sec} · ${stateLabels[c.state ?? 'unknown']}${findings.get(c.id) ? ` · ${findings.get(c.id)} temuan` : ''}`}
                        />
                      ))}
                    </span>
                    <span className="code-text">
                      {a.availability.available}/{a.availability.total}
                    </span>
                    <span className="sr-only">
                      {' '}
                      tersedia:{' '}
                      {a.compressors
                        .map(
                          (c) =>
                            `${c.sec} ${stateLabels[c.state ?? 'unknown']}${findings.get(c.id) ? ` ${findings.get(c.id)} temuan` : ''}`,
                        )
                        .join(', ')}
                    </span>
                  </td>
                  <td data-label="Cadangan" className="code-text">
                    {!inspected(a) ? (
                      <span className="muted">–</span>
                    ) : spare ? (
                      spare
                    ) : (
                      <strong className="warning-text">0</strong>
                    )}
                  </td>
                  <td data-label="Tekanan PV">
                    {r ? (
                      <span className="cas-pv" data-stale={r.current ? undefined : ''}>
                        <span className={`code-text${r.current && r.low ? ' warning-text' : ''}`}>
                          {decimal(r.value)} <small>bar</small>
                        </span>
                        {r.margin !== null && (
                          <MarginBar margin={r.margin} range={range} muted={!r.current} />
                        )}
                        <small className="code-text">
                          {r.margin !== null ? signed(r.margin) : 'min belum ada'}
                          {r.current ? '' : ` · ${shortDay(r.date)}`}
                          {r.current && r.low ? <span className="sr-only"> di bawah minimum</span> : null}
                        </small>
                      </span>
                    ) : (
                      <span className="muted">{a.pressure ? 'Belum ada bacaan' : 'Tanpa PV'}</span>
                    )}
                  </td>
                  <td data-label="Breakdown" data-empty={down.length ? undefined : ''}>
                    {down.length ? (
                      <strong className="warning-text">{down.join(' · ')}</strong>
                    ) : (
                      <span className="muted">–</span>
                    )}
                  </td>
                  <td data-label="Temuan" className="code-text" data-empty={a.findings ? undefined : ''}>
                    {a.findings ? (
                      <strong className="warning-text">{a.findings}</strong>
                    ) : (
                      <span className="muted">–</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="fine">
        Satu kotak = satu kompresor; sudut gelap = unit dengan temuan. Cadangan = kompresor Standby; 0 berarti
        trip berikutnya tanpa pengganti.
      </p>
    </section>
  );
}

/** Isi satu baris antrian: ikon, judul, penanda, keterangan dan tujuan link. */
function describe(action: Action, data: PlantDashboard) {
  const date = data.date;
  const areaLabel = (id: string) => data.areas.find((a) => a.id === id)?.label ?? id;
  switch (action.kind) {
    case 'pressure': {
      const f = action.finding;
      return {
        icon: 'air' as const,
        subject: areaLabel(f.areaId),
        title: `${decimal(f.value)} bar`,
        badge: 'Di bawah minimum',
        tone: 'orange',
        detail: `${f.sec} · min ${decimal(f.limit)} bar · ${f.registeredId ? 'sudah dipantau' : 'belum dipantau'}`,
        href: assetHref(f.equipmentId, date),
        cta: 'Buka vessel',
      };
    }
    case 'breakdown':
      return {
        icon: 'warning' as const,
        subject: action.sec,
        title: action.ageDays ? `${action.ageDays} hari` : 'Hari ini',
        badge: action.unit === 'dryer' ? 'Breakdown air dryer' : 'Breakdown kompresor',
        tone: 'orange',
        detail: `${action.reason} · PIC ${action.pic} · ${areaLabel(action.areaId)}`,
        href: `/compressed-air/breakdowns?status=active&id=${action.id}`,
        cta: 'Buka breakdown',
      };
    case 'finding': {
      const f = action.finding;
      return {
        icon: 'info' as const,
        subject: f.sec,
        title: f.unit ? `${decimal(f.value)} ${f.unit}` : 'Abnormal',
        badge: f.registeredId ? 'Dipantau' : 'Belum dipantau',
        tone: f.registeredId ? 'neutral' : 'orange',
        detail: `${watchLabel(f.parameter)}${f.unit ? ` · batas ${decimal(f.limit)} ${f.unit}` : ''} · ${areaLabel(f.areaId)}`,
        href: assetHref(f.equipmentId, date),
        cta: 'Buka aset',
      };
    }
    case 'watch':
      return {
        icon: 'eye' as const,
        subject: action.item.sec,
        title: action.ageDays ? `${action.ageDays} hari` : 'Hari ini',
        badge: 'Dipantau',
        tone: 'neutral',
        detail: `${watchLabel(action.item.parameter)}: ${action.item.finding} · PIC ${action.item.pic}`,
        href: `/compressed-air/watchlist?id=${action.item.id}`,
        cta: 'Buka item',
      };
    case 'inspection':
      return {
        icon: 'calendar' as const,
        subject: action.area.label,
        title: 'Belum diinspeksi',
        badge: action.area.session?.status === 'draft' ? 'Draft' : 'Belum ada',
        tone: 'neutral',
        detail: `${action.area.availability.total} kompresor dihitung Unknown sampai inspeksi terkirim`,
        href: `/compressed-air/inspection/${action.area.id}?date=${date}`,
        cta: 'Buka inspeksi',
      };
  }
}

/** Kartu lime "Prioritas tertinggi" (pola Bag Filter) untuk butir teratas antrian. */
function PriorityCard({ action, data }: { action: Action | undefined; data: PlantDashboard }) {
  const tilt = (e: PointerEvent<HTMLElement>) => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || e.pointerType !== 'mouse') return;
    const r = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.transform = `perspective(800px) rotateY(${((e.clientX - r.left - r.width / 2) / r.width) * 4}deg) rotateX(${(-(e.clientY - r.top - r.height / 2) / r.height) * 4}deg)`;
  };
  const d = action && describe(action, data);
  const level = !action
    ? 'healthy'
    : action.kind === 'watch' || action.kind === 'inspection'
      ? 'warning'
      : 'critical';
  return (
    <section
      className={`feature-widget priority-widget cas-priority is-${level}`}
      onPointerMove={tilt}
      onPointerLeave={(e) => (e.currentTarget.style.transform = '')}
    >
      <p className="eyebrow">
        <span className="priority-pill">
          <i aria-hidden="true" />
          Prioritas tertinggi
        </span>
      </p>
      <div className="feature-contours" aria-hidden="true" />
      {d ? (
        <>
          <h2>{d.subject}</h2>
          <strong className="display-xl code-text">{d.title}</strong>
          <p>
            {d.badge} · {d.detail}
          </p>
          <a href={d.href}>
            {d.cta} <Icon name="arrow" />
          </a>
        </>
      ) : (
        <>
          <h2>Tidak ada masalah terbuka</h2>
          <p>
            Pada {formatDay(data.date)} tidak ada PV di bawah minimum, breakdown aktif, temuan, atau item
            Watchlist terbuka, dan semua area sudah diinspeksi.
          </p>
        </>
      )}
    </section>
  );
}

/** Antrian "Perlu tindakan" (G4, CAS-WL-004): 5 baris teratas + tombol lihat semua. */
function ActionList({ actions, data }: { actions: Action[]; data: PlantDashboard }) {
  const [all, setAll] = useState(false);
  return (
    <section className="panel recent-card cas-action-card" aria-labelledby="cas-actions-title">
      <div className="section-head">
        <h2 id="cas-actions-title">Perlu tindakan</h2>
        <span className="badge">{actions.length}</span>
      </div>
      {actions.length ? (
        <>
          <ol className="activity-scroll cas-action-list" data-expanded={all ? '' : undefined}>
            {actions.map((action) => {
              const d = describe(action, data);
              return (
                <li key={action.key}>
                  <a className="activity-row" href={d.href}>
                    <span className="app-icon">
                      <Icon name={d.icon} />
                    </span>
                    <span>
                      <span className="activity-title">
                        <strong>
                          <span className={action.kind === 'inspection' ? undefined : 'code-text'}>
                            {d.subject}
                          </span>{' '}
                          · {d.title}
                        </strong>
                        <span className={`badge ${d.tone}`}>{d.badge}</span>
                      </span>
                      <small>{d.detail}</small>
                    </span>
                  </a>
                </li>
              );
            })}
          </ol>
          {actions.length > 5 && (
            <button
              type="button"
              className="ghost cas-action-more"
              aria-expanded={all}
              onClick={() => setAll((v) => !v)}
            >
              {all ? 'Tampilkan 5 teratas' : `Lihat semua (${actions.length})`}
            </button>
          )}
        </>
      ) : (
        <div className="empty">
          <Icon name="check" />
          <p>Tidak ada masalah terbuka pada {formatDay(data.date)}.</p>
        </div>
      )}
    </section>
  );
}

/** G7: bacaan tanggal terpilih terdekat atau sudah melewati threshold suhu/PDP (pola progress-list host). */
function Headroom({ data }: { data: PlantDashboard }) {
  const shown = data.headroom.slice(0, 6);
  const over = data.headroom.filter((h) => h.margin < 0).length;
  const range = Math.max(1, ...shown.map((h) => Math.abs(h.margin)));
  return (
    <section className="panel progress-card cas-headroom">
      <h2>Jarak ke batas</h2>
      <p className="fine">
        Bacaan {formatDay(data.date)} diurutkan dari yang paling dekat ke batas suhu atau PDP.
      </p>
      <div className="age-load-legend" aria-hidden="true">
        <span>
          <i className="cas-key-under" />
          Melewati batas
        </span>
        <span>
          <i className="cas-key-within" />
          Di dalam batas
        </span>
      </div>
      {shown.length ? (
        <>
          <div className="progress-list">
            {shown.map((h) => (
              <a key={`${h.equipmentId}:${h.parameter}`} href={assetHref(h.equipmentId, data.date)}>
                <div>
                  <span>
                    <strong className="code-text">{h.sec}</strong> <small>{limitLabel(h.parameter)}</small>
                  </span>
                  <b className={`code-text${h.margin < 0 ? ' warning-text' : ''}`}>
                    {signed(h.margin)} {h.unit}
                    <span className="sr-only">{h.margin < 0 ? ' melewati batas' : ' di dalam batas'}</span>
                  </b>
                </div>
                <MarginBar margin={h.margin} range={range} wide />
                <small>
                  {decimal(h.value)} {h.unit} · batas {decimal(h.limit)} {h.unit}
                </small>
              </a>
            ))}
          </div>
          <p className="fine">
            {shown.length} dari {data.headroom.length} pasangan unit dan parameter ·{' '}
            {over ? `${over} melewati batas` : 'tidak ada yang melewati batas'}
          </p>
        </>
      ) : (
        <p className="muted">Belum ada bacaan terkirim yang punya batas pada {formatDay(data.date)}.</p>
      )}
    </section>
  );
}

const marginSteps = [
  { max: -1, color: 'var(--cas-margin-under-3)', label: '< −1' },
  { max: -0.5, color: 'var(--cas-margin-under-2)', label: '−1 s.d. −0,5' },
  { max: 0, color: 'var(--cas-margin-under-1)', label: '−0,5 s.d. 0' },
  { max: 0.5, color: 'var(--cas-margin-over-1)', label: '0 s.d. +0,5' },
  { max: 1, color: 'var(--cas-margin-over-2)', label: '+0,5 s.d. +1' },
  { max: Infinity, color: 'var(--cas-margin-over-3)', label: '≥ +1 bar' },
];
/** Diverging dua arm (oranye di bawah minimum, lime di atas), langkah sama 0,5 bar; nol = minimum vessel. */
const marginTone = (m: number) => marginSteps.find((s) => m < s.max)?.color ?? marginSteps[5].color;

/** G6: margin PV 30 hari per vessel terhadap minimumnya sendiri (A-11), tanpa rata-rata lintas area. */
function PressureHeatmap({ date }: { date: string }) {
  const { data, error, reload } = useApi<PressureMargins>(`pressure-margins?to=${date}`);
  const rows = (data?.rows ?? []).map((row) => {
    const margins = row.values.map((v, i) =>
      v === null || row.minimum[i] === null ? null : Math.round((v - row.minimum[i]!) * 1000) / 1000,
    );
    return {
      key: row.equipmentId,
      label: row.label,
      href: assetHref(row.equipmentId, date),
      values: margins,
      notes: row.values.map((v, i) =>
        v === null
          ? null
          : `${row.sec} ${decimal(v)} bar · min ${row.minimum[i] === null ? 'belum ditetapkan' : `${decimal(row.minimum[i])} bar`}`,
      ),
    };
  });
  const below = rows.map((r) => ({ r, n: r.values.filter((m) => m !== null && m < 0).length }));
  const chronic = below.filter((b) => b.n).sort((a, b) => b.n - a.n)[0];
  return (
    <section className="panel cas-heatmap-card" aria-busy={!data && !error}>
      <div className="section-head">
        <div>
          <h2>Margin tekanan PV</h2>
          <p className="fine">
            Tekanan harian dikurangi minimum vessel itu sendiri, 30 hari sampai {formatDay(date)}. Oranye = di
            bawah minimum.
          </p>
        </div>
        {chronic && (
          <span className="badge orange">
            {chronic.r.label}: {chronic.n} hari di bawah minimum
          </span>
        )}
      </div>
      <ErrorNotice error={error} retry={reload} />
      {!data ? (
        !error && <span className="skeleton cas-heatmap-skeleton" role="status" aria-label="Memuat heatmap" />
      ) : rows.length ? (
        <Heatmap
          dates={data.dates}
          rows={rows}
          label={`Margin tekanan PV ${formatDay(data.from)} – ${formatDay(data.to)}`}
          unit="bar"
          tone={marginTone}
          marked={(m) => m < 0}
          format={(n) => signed(n)}
          legend={marginSteps.map((s) => ({ color: s.color, label: s.label, marked: s.max <= 0 }))}
        />
      ) : (
        <EmptyState
          title="Tidak ada pressure vessel"
          description="Area dalam akses Anda belum punya PV aktif."
        />
      )}
    </section>
  );
}

export function DashboardView({ initialDate }: { initialDate: string }) {
  const today = wibDate();
  const [date, setDate] = useState(initialDate);
  useUrlState({ date: date === today ? '' : date });
  const { data, error, busy, reload } = useApi<PlantDashboard>('dashboard?date=' + date);
  const { data: before } = useApi<PlantDashboard>('dashboard?date=' + previousDay(date));
  const heading = (
    <Heading
      eyebrow="Utilities / Compressed Air Supply"
      breadcrumbs={[{ label: 'Compressed Air Supply' }]}
      title="Compressed Air Supply"
      description="Masalah terbuka, cadangan kompresor dan tekanan PV terhadap minimumnya di seluruh area dalam akses Anda."
    >
      <div className="heading-actions">
        <label className="cas-heading-field">
          Tanggal
          <Input
            type="date"
            required
            value={date}
            max={today}
            onChange={(e) => e.target.value && setDate(e.target.value)}
          />
        </label>
      </div>
    </Heading>
  );
  if (data && !data.areas.length)
    return (
      <>
        {heading}
        <EmptyState title="Tidak ada area" description="Grant Anda belum mencakup area mana pun." />
      </>
    );
  if (!data)
    return (
      <>
        {heading}
        <ErrorNotice error={error} retry={reload} />
        {!error && (
          <div className="dashboard-skeleton" aria-label="Memuat dashboard" role="status">
            {Array.from({ length: 4 }, (_, i) => (
              <div className="panel skeleton" key={i} />
            ))}
          </div>
        )}
      </>
    );

  const t = data.totals;
  const { actions, issues, unregistered } = actionQueue(data);
  const missing = data.areas.filter((a) => !inspected(a));
  const low = data.areas.filter(pressureLow);
  const vessels = data.areas.filter((a) => a.pressure).length;
  const fresh = data.areas.filter((a) => a.pressure?.reading?.current).length;
  const assessed = data.areas.filter(
    (a) => a.pressure?.reading?.current && a.pressure.reading.low !== null,
  ).length;
  const pressureCoverage = [
    vessels > fresh && `${vessels - fresh} area belum punya bacaan`,
    fresh > assessed && `${fresh - assessed} bacaan belum punya batas minimum`,
  ]
    .filter(Boolean)
    .join(' · ');
  const oldest = actions.find((a) => a.kind === 'breakdown');
  const pct = t.availability.percent;
  const prev = before?.date === previousDay(data.date) ? before.totals.availability : null;
  const delta = pct !== null && prev?.percent != null ? Math.round(pct) - Math.round(prev.percent) : null;
  const compressors = countBy(
    data.areas.flatMap((a) => a.compressors.map((c) => c.state)),
    compressorStates,
  );
  const dryers = countBy(
    data.areas.flatMap((a) => a.dryers.map((d) => d.state)),
    dryerStates,
  );
  return (
    <>
      {heading}
      <ErrorNotice error={error} retry={reload} />
      {missing.length > 0 && (
        <section className="panel unrecorded-banner" role="status">
          <Icon name="info" />
          <p>
            <strong>
              {missing.length} dari {data.areas.length} area
            </strong>{' '}
            belum mengirim inspeksi {formatDay(data.date)}; kompresornya dihitung Unknown.
          </p>
          <ul aria-label="Area belum diinspeksi">
            {missing.map((a) => (
              <li key={a.id}>
                <a href={`/compressed-air/inspection/${a.id}?date=${data.date}`}>{a.label}</a>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="dashboard-grid cas-dashboard" aria-busy={busy} data-stale={busy ? '' : undefined}>
        <div className="dashboard-main">
          <section className="panel hero-chart-card cas-hero">
            <div className="chart-panel">
              <div className="section-head">
                <div>
                  <p className="eyebrow">Availability kompresor</p>
                  <strong className="display-xl">
                    {pct === null ? 'N/A' : <AnimatedNumber value={Math.round(pct)} />}
                    {pct === null ? '' : '%'}
                    <small>
                      {' '}
                      {t.availability.available}/{t.availability.total} unit Load atau Standby
                    </small>
                  </strong>
                  <p className="trend-row">
                    {delta === null ? (
                      before?.date === previousDay(data.date) ? (
                        `Belum ada pembanding pada ${formatDay(previousDay(data.date))}.`
                      ) : (
                        'Memuat pembanding kemarin…'
                      )
                    ) : (
                      <>
                        <span
                          className={delta > 0 ? 'positive-text' : delta < 0 ? 'negative-text' : undefined}
                        >
                          {delta > 0 ? '↑' : delta < 0 ? '↓' : '='} {Math.abs(delta)} poin
                        </span>{' '}
                        dibanding {formatDay(previousDay(data.date))} ({percent(prev!.percent)} ·{' '}
                        {prev!.available}/{prev!.total})
                      </>
                    )}
                  </p>
                </div>
              </div>
              <StatusBar
                label={`Status ${t.availability.total} kompresor`}
                counts={compressors}
                list={`Kompresor · ${t.availability.total} unit`}
              />
              {dryers.some((d) => d.count) && (
                <StatusBar
                  label={`Status ${t.units.dryer} air dryer`}
                  counts={dryers}
                  list={`Air dryer · ${t.units.dryer} unit, tidak dihitung dalam availability`}
                />
              )}
              <p className="fine">
                Tersedia = Load + Standby (PRD §9.2). Unknown = belum ada inspeksi terkirim pada tanggal ini.
              </p>
            </div>
            <div className="kpi-rail cas-kpi-rail" aria-label="Ringkasan plant">
              {low.length ? (
                <a
                  className="metric-block metric-block-link"
                  href={assetHref(low[0].pressure!.id, data.date)}
                >
                  <span>PV di bawah minimum</span>
                  <strong className="warning-text">
                    {low.length} <small>/ {assessed} area dinilai</small>
                  </strong>
                  <small>
                    {low.map((a) => `${a.label} ${signed(a.pressure!.reading!.margin ?? 0)} bar`).join(', ')}
                  </small>
                  {pressureCoverage && <small>{pressureCoverage}</small>}
                </a>
              ) : (
                <article className="metric-block">
                  <span>PV di bawah minimum</span>
                  {assessed > 0 && (
                    <strong>
                      0 <small>/ {assessed} area dinilai</small>
                    </strong>
                  )}
                  <small>
                    {assessed
                      ? 'Semua bacaan yang dinilai memenuhi minimum.'
                      : 'Belum ada bacaan PV yang bisa dinilai.'}
                  </small>
                  {pressureCoverage && <small>{pressureCoverage}</small>}
                </article>
              )}
              <a className="metric-block metric-block-link" href="/compressed-air/breakdowns?status=active">
                <span>Breakdown aktif</span>
                <strong className={oldest ? 'warning-text' : undefined}>
                  <AnimatedNumber value={t.breakdowns.compressor + t.breakdowns.dryer} />
                </strong>
                <small>
                  {oldest?.kind === 'breakdown'
                    ? `Tertua ${oldest.ageDays} hari · ${oldest.sec}`
                    : 'Tidak ada breakdown aktif'}
                </small>
              </a>
              <a
                className="metric-block metric-block-link"
                href={`/compressed-air/watchlist?date=${data.date}`}
              >
                <span>Masalah terbuka</span>
                <strong className={issues ? 'warning-text' : undefined}>
                  <AnimatedNumber value={issues} />
                </strong>
                <small>
                  {!issues
                    ? 'Tidak ada temuan atau item terbuka'
                    : unregistered
                      ? `${unregistered} belum dicatat ke Watchlist`
                      : 'Semua sudah dipantau di Watchlist'}
                </small>
              </a>
              <a
                className="metric-block metric-block-link"
                href={`/compressed-air/inspection?date=${data.date}`}
              >
                <span>Inspeksi terkirim</span>
                <strong>
                  {t.coverage.submitted} <small>/ {t.coverage.total} area</small>
                </strong>
                <small>
                  {t.lastSubmittedAt ? `Terakhir ${formatWib(t.lastSubmittedAt)}` : 'Belum ada yang terkirim'}
                </small>
              </a>
            </div>
          </section>
          <AreaMatrix data={data} />
          <PressureHeatmap date={data.date} />
        </div>
        <aside className="dashboard-rail">
          <PriorityCard action={actions[0]} data={data} />
          <ActionList actions={actions} data={data} />
          <Headroom data={data} />
        </aside>
      </div>
      <TrendPanel
        views={['plant', 'area', 'units']}
        areas={data.areas.map((a) => ({ id: a.id, label: a.label }))}
      />
    </>
  );
}
