'use client';
import { useId, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { valueScale } from './chart-scale';

export type LineSeries = {
  key: string;
  label: string;
  /** Warna peran, mis. `var(--line-focus)`, `var(--line-mean)`, `var(--line-context)`. */
  color: string;
  values: (number | null)[];
  /** Titik estimasi digambar berongga dan diberi label di readout. */
  estimated?: boolean[];
  /** Catatan per titik untuk readout, mis. cakupan `7/8 unit`. */
  notes?: (string | null)[];
  /** Garis konteks: lebih tipis, digambar di bawah. */
  thin?: boolean;
  /** Bisa disorot lewat legend (butuh `onSelect`). */
  selectable?: boolean;
};
export type LineReference = { label: string; values: (number | null)[]; color?: string };

const W = 1000;
const isNum = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);
const number = (n: number) => n.toLocaleString('id-ID', { maximumFractionDigits: 2 });
const shortDay = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const longDay = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeZone: 'UTC' });
const day = (date: string, f = shortDay) => f.format(new Date(`${date}T00:00:00Z`));

/**
 * Grafik garis multi-seri dengan sumbu nilai tunggal. Null memutus garis (tanpa interpolasi), garis
 * referensi bertangga mengikuti versi threshold, dan readout + tabel sr-only membawa setiap nilai.
 */
export function LineChart({
  dates,
  series,
  reference,
  unit,
  label,
  selected,
  onSelect,
  format = number,
  empty = 'Belum ada bacaan pada rentang ini.',
  compact = false,
  fill = false,
  dateLabel,
}: {
  dates: string[];
  series: LineSeries[];
  reference?: LineReference | null;
  unit: string;
  /** Nama grafik untuk caption dan aria-label. */
  label: string;
  /** Legend menjadi tombol untuk menyorot satu seri bila `onSelect` diberikan. */
  selected?: string | null;
  onSelect?: (key: string | null) => void;
  format?: (n: number) => string;
  empty?: string;
  /** Tampilan ringkas dengan sumbu nol, titik lengkap, dan tanpa legend bawaan. */
  compact?: boolean;
  fill?: boolean;
  dateLabel?: (date: string) => string;
}) {
  const fillId = useId();
  const n = dates.length;
  const values = [...series.flatMap((s) => s.values), ...(reference?.values ?? [])].filter(isNum);
  const lastWithData = (() => {
    for (let i = n - 1; i >= 0; i--) if (series.some((s) => isNum(s.values[i]))) return i;
    return n - 1;
  })();
  const [picked, setPicked] = useState<number | null>(null);
  const active = Math.min(picked ?? lastWithData, n - 1);
  const lo = Math.min(...values),
    hi = Math.max(...values),
    pad = (hi - lo) / 20;
  // Jeda kecil agar garis tidak menempel di tepi plot; nilai non-negatif tidak didorong di bawah 0.
  const scale = values.length
    ? valueScale(
        compact ? 0 : lo >= 0 ? Math.max(0, lo - pad) : lo - pad,
        compact ? Math.max(1, hi + pad) : hi + pad,
      )
    : null;
  const x = (i: number) => (n <= 1 ? W / 2 : (i / (n - 1)) * W);
  const y = (v: number) => (scale ? ((scale.maximum - v) / (scale.maximum - scale.minimum)) * W : W / 2);
  const pct = (v: number) => `${v / 10}%`;

  const line = (vals: (number | null)[]) => {
    let d = '',
      open = false;
    vals.forEach((v, i) => {
      if (!isNum(v)) return void (open = false);
      d += `${open ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
      open = true;
    });
    return d;
  };
  const steps = (vals: (number | null)[]) => {
    let d = '',
      open = false;
    vals.forEach((v, i) => {
      if (!isNum(v)) return void (open = false);
      const a = i === 0 ? x(0) : (x(i - 1) + x(i)) / 2,
        b = i === n - 1 ? x(n - 1) : (x(i) + x(i + 1)) / 2;
      d += `${open ? 'L' : 'M'}${a.toFixed(1)} ${y(v).toFixed(1)}L${b.toFixed(1)} ${y(v).toFixed(1)}`;
      open = true;
    });
    return d;
  };
  const area = (vals: (number | null)[]) => {
    let d = '';
    let start: number | null = null;
    for (let i = 0; i <= vals.length; i++) {
      const value = vals[i];
      if (isNum(value)) {
        if (start === null) {
          start = i;
          d += `M${x(i)} ${W} L${x(i)} ${y(value)}`;
        } else d += `L${x(i)} ${y(value)}`;
      } else if (start !== null) {
        d += `L${x(i - 1)} ${W} Z`;
        start = null;
      }
    }
    return d;
  };
  // Titik tunggal tidak punya garis: digambar sebagai titik agar tetap terlihat; estimasi selalu ditandai.
  const lone = (vals: (number | null)[], i: number) =>
    isNum(vals[i]) && !isNum(vals[i - 1]) && !isNum(vals[i + 1]);
  const ordered = [...series].sort(
    (a, b) => Number(!a.thin) - Number(!b.thin) || Number(a.key === selected) - Number(b.key === selected),
  );

  const move = (i: number) => setPicked(Math.max(0, Math.min(n - 1, i)));
  const onPointer = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    move(n <= 1 ? 0 : Math.round(((e.clientX - box.left) / box.width) * (n - 1)));
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const next =
      e.key === 'ArrowLeft'
        ? active - 1
        : e.key === 'ArrowRight'
          ? active + 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? n - 1
              : e.key === 'PageUp'
                ? active - 7
                : e.key === 'PageDown'
                  ? active + 7
                  : null;
    if (next === null) return;
    e.preventDefault();
    move(next);
  };
  const reading = (s: LineSeries, i: number) => {
    const v = s.values[i];
    if (!isNum(v)) return 'tidak ada data';
    return `${format(v)} ${unit}${s.estimated?.[i] ? ' (estimasi)' : ''}`;
  };
  const summary =
    n > 0
      ? `${day(dates[active], longDay)}: ` +
        [
          ...series.map((s) => `${s.label} ${reading(s, active)}`),
          ...(reference && isNum(reference.values[active])
            ? [`${reference.label} ${format(reference.values[active]!)} ${unit}`]
            : []),
        ].join('; ')
      : '';
  const xTicks =
    compact && n > 7
      ? [...new Set([...Array.from({ length: Math.ceil(n / 2) }, (_, i) => i * 2), n - 1])]
      : n <= 7
        ? dates.map((_, i) => i)
        : [...new Set([0, Math.round((n - 1) / 3), Math.round(((n - 1) * 2) / 3), n - 1])];

  return (
    <div className={`line-chart${compact ? ' line-chart-compact' : ''}`}>
      {!compact && series.length + (reference ? 1 : 0) > 1 && (
        <div className="chart-legend" role="group" aria-label={`Seri ${label}`}>
          {series.map((s) => {
            const key = (
              <i className="line-key" style={{ '--key': s.color } as CSSProperties} aria-hidden="true" />
            );
            return onSelect && s.selectable ? (
              <button
                key={s.key}
                type="button"
                aria-pressed={selected === s.key}
                onClick={() => onSelect(selected === s.key ? null : s.key)}
              >
                {key}
                {s.label}
              </button>
            ) : (
              <span key={s.key}>
                {key}
                {s.label}
              </span>
            );
          })}
          {reference && (
            <span>
              <i
                className="line-key"
                data-dashed=""
                style={{ '--key': reference.color ?? 'var(--line-reference)' } as CSSProperties}
                aria-hidden="true"
              />
              {reference.label}
            </span>
          )}
        </div>
      )}
      {!compact && <div className="line-unit">{unit}</div>}
      <div className="line-plot">
        <div className="line-ticks" aria-hidden="true">
          {scale?.ticks.map((t) => (
            <div key={t} style={{ top: pct(y(t)) }}>
              <span>{format(t)}</span>
            </div>
          ))}
        </div>
        <svg viewBox={`0 0 ${W} ${W}`} preserveAspectRatio="none" aria-hidden="true">
          {fill && ordered[0] && (
            <>
              <defs>
                <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor={ordered[0].color} stopOpacity=".24" />
                  <stop offset="1" stopColor={ordered[0].color} stopOpacity=".025" />
                </linearGradient>
              </defs>
              <path d={area(ordered[0].values)} style={{ fill: `url(#${fillId})`, stroke: 'none' }} />
            </>
          )}
          {reference && (
            <path
              d={steps(reference.values)}
              stroke={reference.color ?? 'var(--line-reference)'}
              strokeWidth={1.5}
              strokeDasharray="6 4"
              vectorEffect="non-scaling-stroke"
            />
          )}
          {ordered.map((s) => (
            <path
              key={s.key}
              d={line(s.values)}
              stroke={s.color}
              strokeWidth={s.thin ? 1.5 : 2}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
        {compact && reference && isNum(reference.values[0]) && (
          <span
            className="line-reference-label"
            style={{ top: pct(y(reference.values[0])), color: reference.color ?? 'var(--line-reference)' }}
          >
            {reference.label} {format(reference.values[0])} {unit}
          </span>
        )}
        {ordered.flatMap((s) =>
          s.values.map((v, i) =>
            isNum(v) && (compact || lone(s.values, i) || s.estimated?.[i]) && i !== active ? (
              <i
                key={`${s.key}:${i}`}
                className="line-dot"
                data-estimated={s.estimated?.[i] ? '' : undefined}
                style={{ left: pct(x(i)), top: pct(y(v)), '--dot': s.color } as CSSProperties}
              />
            ) : null,
          ),
        )}
        {n > 0 && values.length > 0 && (
          <>
            <span className="line-crosshair" style={{ left: pct(x(active)) }} />
            {ordered.map((s) => {
              const v = s.values[active];
              return isNum(v) ? (
                <i
                  key={s.key}
                  className="line-dot"
                  data-estimated={s.estimated?.[active] ? '' : undefined}
                  style={{ left: pct(x(active)), top: pct(y(v)), '--dot': s.color } as CSSProperties}
                />
              ) : null;
            })}
          </>
        )}
        {values.length ? (
          <div
            className="line-hit"
            role="slider"
            tabIndex={0}
            aria-label={`Tanggal pada grafik ${label}`}
            aria-valuemin={0}
            aria-valuemax={Math.max(0, n - 1)}
            aria-valuenow={active}
            aria-valuetext={summary}
            onPointerMove={onPointer}
            onPointerDown={onPointer}
            onMouseLeave={() => setPicked(null)}
            onKeyDown={onKey}
          />
        ) : (
          <span className="line-empty">{empty}</span>
        )}
      </div>
      <div className="line-x" aria-hidden="true">
        {xTicks.map((i) => (
          <span key={i} style={{ left: pct(x(i)) }}>
            {dateLabel ? dateLabel(dates[i]) : day(dates[i])}
          </span>
        ))}
      </div>
      {n > 0 && values.length > 0 ? (
        <div className="chart-tooltip line-readout" aria-live="polite" aria-atomic="true">
          <span>{day(dates[active], longDay)}</span>
          {series.map((s) => (
            <small key={s.key}>
              <i className="line-key" style={{ '--key': s.color } as CSSProperties} aria-hidden="true" />
              {s.label}
              <b>
                {isNum(s.values[active]) ? `${format(s.values[active]!)} ${unit}` : 'Tidak ada data'}
                {s.estimated?.[active] ? ' · estimasi' : ''}
              </b>
              {s.notes?.[active] ? <span>{s.notes[active]}</span> : null}
            </small>
          ))}
          {reference && (
            <small>
              <i
                className="line-key"
                data-dashed=""
                style={{ '--key': reference.color ?? 'var(--line-reference)' } as CSSProperties}
                aria-hidden="true"
              />
              {reference.label}
              <b>
                {isNum(reference.values[active])
                  ? `${format(reference.values[active]!)} ${unit}`
                  : 'Tidak ada data'}
              </b>
            </small>
          )}
        </div>
      ) : compact ? (
        <div className="chart-tooltip line-readout" aria-live="polite" aria-atomic="true">
          <span>{empty}</span>
        </div>
      ) : null}
      {/* Tabel tidak menyusut ke lebar 1px .sr-only; pembungkus yang memotongnya. */}
      <div className="sr-only">
        <table>
          <caption>{label}</caption>
          <thead>
            <tr>
              <th>Tanggal</th>
              {series.map((s) => (
                <th key={s.key}>
                  {s.label} ({unit})
                </th>
              ))}
              {reference && (
                <th>
                  {reference.label} ({unit})
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {dates.map((d, i) => (
              <tr key={d}>
                <th>{day(d, longDay)}</th>
                {series.map((s) => (
                  <td key={s.key}>
                    {isNum(s.values[i]) ? format(s.values[i]!) : 'Tidak ada data'}
                    {s.estimated?.[i] ? ' (estimasi)' : ''}
                  </td>
                ))}
                {reference && (
                  <td>{isNum(reference.values[i]) ? format(reference.values[i]!) : 'Tidak ada data'}</td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
