'use client';
// Panel trend (PRD §10): metric, cakupan dan rentang; grafik garis + rata-rata periode + export.
import { Fragment, useState } from 'react';
import { casMetricIds, casMetrics, wibDate, type CasEquipmentKind, type CasMetric } from '@plant/contracts';
import { EmptyState, Input, LineChart, Select, TableSkeleton, type LineSeries } from '@plant/ui';
import type { TrendResult } from '@plant/compressed-air-core';
import { ErrorNotice, ExportButton, fmt, formatDay, useApi } from './cas-ui';

type View = 'plant' | 'area' | 'unit' | 'units';
const viewLabels: Record<View, string> = {
  plant: 'Rata-rata semua area',
  area: 'Rata-rata area',
  unit: 'Unit ini',
  units: 'Bandingkan semua unit',
};
const DAY = 86_400_000;

function colors(r: TrendResult, selected: string | null): LineSeries[] {
  return r.series.map((s) => {
    const role =
      s.role === 'unit'
        ? r.scope === 'units' && r.metric !== 'pressure' && selected !== s.id
          ? 'context'
          : 'focus'
        : s.role === 'area'
          ? r.scope === 'area'
            ? 'focus'
            : 'mean'
          : r.scope === 'plant'
            ? 'focus'
            : 'context';
    return {
      key: s.id,
      label: s.label,
      color: `var(--line-${role})`,
      values: s.values,
      estimated: s.estimated,
      notes: s.coverage?.map((c) => `${c.valid}/${c.applicable} unit`),
      thin: role === 'context',
      selectable: r.scope === 'units' && s.role === 'unit',
    };
  });
}

export function TrendPanel({
  views,
  areas,
  areaId,
  equipmentId,
  kind,
  hasDryers = true,
}: {
  /** Cakupan yang ditawarkan; yang pertama menjadi bawaan. */
  views: View[];
  /** Pilihan area untuk cakupan area/unit di Dashboard plant. */
  areas?: { id: string; label: string }[];
  areaId?: string;
  equipmentId?: string;
  kind?: CasEquipmentKind;
  hasDryers?: boolean;
}) {
  const metrics = casMetricIds.filter((m) =>
    kind ? casMetrics[m].kind === kind : hasDryers || casMetrics[m].kind !== 'dryer',
  );
  const [metric, setMetric] = useState<CasMetric>(metrics[0]);
  const [view, setView] = useState<View>(views[0]);
  const [area, setArea] = useState(areaId ?? areas?.[0]?.id ?? '');
  const [range, setRange] = useState('30');
  const today = wibDate();
  const [from, setFrom] = useState(wibDate(Date.now() - 29 * DAY));
  const [to, setTo] = useState(today);
  const [selected, setSelected] = useState<string | null>(null);
  // PV tidak dirata-rata lintas area (asumsi A-11): cakupan plant tidak ditawarkan untuk tekanan.
  const options = metric === 'pressure' ? views.filter((v) => v !== 'plant') : views;
  const scope = options.includes(view) ? view : options[0];
  const q = new URLSearchParams({ metric, scope });
  if (scope !== 'plant' && scope !== 'unit' && area) q.set('areaId', area);
  if (scope === 'unit' && equipmentId) q.set('equipmentId', equipmentId);
  q.set('from', range === 'custom' ? from : wibDate(Date.now() - (Number(range) - 1) * DAY));
  q.set('to', range === 'custom' ? to : today);
  const ready = (scope !== 'unit' || !!equipmentId) && (scope === 'plant' || scope === 'unit' || !!area);
  const { data, error, busy, reload } = useApi<TrendResult>(ready ? 'trends?' + q : null);
  const def = casMetrics[metric];
  const shown = data && data.metric === metric ? data : null;
  const summary = shown?.series.filter(
    (s) => s.role !== 'unit' || shown.scope !== 'units' || s.id === selected,
  );

  return (
    <section className="panel cas-trend" aria-busy={busy}>
      <div className="section-head">
        <h2>Tren</h2>
        {shown && !shown.notApplicable && <ExportButton path={`export/trend?${q}`} />}
      </div>
      <div className="cas-toolbar cas-filters">
        <label>
          Parameter
          <Select searchable={false} value={metric} onChange={(e) => setMetric(e.target.value as CasMetric)}>
            {metrics.map((m) => (
              <option key={m} value={m}>
                {casMetrics[m].label}
              </option>
            ))}
          </Select>
        </label>
        {options.length > 1 && (
          <label>
            Tampilan
            <Select searchable={false} value={scope} onChange={(e) => setView(e.target.value as View)}>
              {options.map((v) => (
                <option key={v} value={v}>
                  {viewLabels[v]}
                </option>
              ))}
            </Select>
          </label>
        )}
        {areas && scope !== 'plant' && scope !== 'unit' && (
          <label>
            Area
            <Select value={area} onChange={(e) => setArea(e.target.value)}>
              {areas.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </Select>
          </label>
        )}
        <label>
          Rentang
          <Select searchable={false} value={range} onChange={(e) => setRange(e.target.value)}>
            <option value="7">7 hari</option>
            <option value="30">30 hari</option>
            <option value="90">90 hari</option>
            <option value="custom">Pilih tanggal</option>
          </Select>
        </label>
        {range === 'custom' && (
          <>
            <label>
              Dari
              <Input
                type="date"
                value={from}
                max={to}
                onChange={(e) => e.target.value && setFrom(e.target.value)}
              />
            </label>
            <label>
              Sampai
              <Input
                type="date"
                value={to}
                min={from}
                max={today}
                onChange={(e) => e.target.value && setTo(e.target.value)}
              />
            </label>
          </>
        )}
      </div>
      <ErrorNotice error={error} retry={reload} />
      {!shown ? (
        !error && <TableSkeleton rows={4} />
      ) : shown.notApplicable ? (
        <EmptyState
          title="Tidak berlaku"
          description={`${def.label} tidak berlaku untuk cakupan ini${def.kind === 'dryer' ? ' (tanpa air dryer)' : ''}.`}
        />
      ) : (
        <>
          <LineChart
            dates={shown.dates}
            series={colors(shown, selected)}
            reference={shown.reference}
            unit={shown.unit}
            label={`${shown.label}, ${formatDay(shown.from)} – ${formatDay(shown.to)}`}
            selected={selected}
            onSelect={shown.scope === 'units' && shown.metric !== 'pressure' ? setSelected : undefined}
          />
          {shown.scope === 'units' && shown.metric !== 'pressure' && (
            <p className="fine">Pilih unit pada legend untuk menyorot garisnya.</p>
          )}
          <dl className="cas-facts">
            {summary?.map((s) => (
              <Fragment key={s.id}>
                <dt>{s.label}</dt>
                <dd>
                  Rata-rata periode {fmt(s.period.value)} {shown.unit}{' '}
                  <small className="muted">
                    ({s.period.valid}/{s.period.applicable} hari ada data)
                  </small>
                  {shown.metric === 'running_hours' && s.utilization !== null
                    ? ` · utilisasi meter ${fmt(s.utilization, 1)}%`
                    : ''}
                </dd>
              </Fragment>
            ))}
          </dl>
          {shown.metric === 'running_hours' && (
            <p className="fine">
              Running hours = laju per hari dari selisih hour meter antar-bacaan; titik berongga adalah
              estimasi rata-rata interval lebih dari satu hari. Utilisasi meter bukan loading rate kompresor.
            </p>
          )}
          {shown.flagged.length > 0 && (
            <div className="notice warning" role="status">
              Selisih hour meter negatif tanpa meter event, tidak dihitung dalam rata-rata:{' '}
              {shown.flagged
                .map((f) => `${f.sec} ${formatDay(wibDate(f.to))} (${fmt(f.increment, 1)} j)`)
                .join(', ')}
              . Catat meter event bila meter di-reset atau diganti.
            </div>
          )}
        </>
      )}
    </section>
  );
}
