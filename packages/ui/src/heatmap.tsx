'use client';
import { useId, useState, type CSSProperties, type KeyboardEvent } from 'react';

export type HeatmapRow = {
  key: string;
  label: string;
  /** Label baris menjadi link bila diisi. */
  href?: string;
  values: (number | null)[];
  /** Keterangan per sel untuk readout dan tabel, mis. `6,0 bar · min 6,5 bar`. */
  notes?: (string | null)[];
};

const shortDay = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const longDay = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeZone: 'UTC' });
const day = (date: string, f = shortDay) => f.format(new Date(`${date}T00:00:00Z`));
const isNum = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Heatmap baris × tanggal. Sel kosong (tanpa data) memakai warna placeholder, bukan nol. Sel aktif bisa
 * dipilih dengan pointer atau panah keyboard; readout dan tabel sr-only membawa setiap nilai.
 */
export function Heatmap({
  dates,
  rows,
  label,
  unit,
  tone,
  marked,
  legend,
  format = (n) => n.toLocaleString('id-ID', { maximumFractionDigits: 2 }),
}: {
  dates: string[];
  rows: HeatmapRow[];
  /** Nama grafik untuk caption dan aria-label. */
  label: string;
  unit: string;
  /** Warna isian sel untuk nilai yang ada. */
  tone: (value: number) => string;
  /** Sel yang diberi hatch sebagai penanda selain warna, mis. di bawah batas. */
  marked?: (value: number) => boolean;
  legend: { color: string; label: string; marked?: boolean }[];
  format?: (n: number) => string;
}) {
  const n = dates.length;
  const readout = useId();
  const [active, setActive] = useState<[number, number]>(() => [0, Math.max(0, n - 1)]);
  const [r, c] = [Math.min(active[0], rows.length - 1), Math.min(active[1], n - 1)];
  const move = (row: number, col: number) =>
    setActive([Math.max(0, Math.min(rows.length - 1, row)), Math.max(0, Math.min(n - 1, col))]);
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const next: Record<string, [number, number]> = {
      ArrowLeft: [r, c - 1],
      ArrowRight: [r, c + 1],
      ArrowUp: [r - 1, c],
      ArrowDown: [r + 1, c],
      Home: [r, 0],
      End: [r, n - 1],
    };
    if (!next[e.key]) return;
    e.preventDefault();
    move(...next[e.key]);
  };
  const cell = (row: HeatmapRow, i: number) =>
    isNum(row.values[i]) ? `${format(row.values[i]!)} ${unit}` : 'tidak ada data';
  const xTicks = [...new Set([0, Math.round((n - 1) / 3), Math.round(((n - 1) * 2) / 3), n - 1])];
  const current = rows[r];
  if (!rows.length || !n) return null;

  return (
    <div className="heatmap" style={{ '--heatmap-days': n } as CSSProperties}>
      <div className="chart-legend" role="group" aria-label={`Skala ${label}`}>
        {legend.map((l) => (
          <span key={l.label}>
            <i
              className={l.marked ? 'hatched' : undefined}
              style={{ background: l.color }}
              aria-hidden="true"
            />
            {l.label}
          </span>
        ))}
        <span>
          <i className="heatmap-empty-key" aria-hidden="true" />
          Tidak ada data
        </span>
      </div>
      <div className="heatmap-body">
        <ul className="heatmap-labels" aria-label={`Baris ${label}`}>
          {rows.map((row, i) => (
            <li key={row.key} data-active={i === r ? '' : undefined}>
              {row.href ? <a href={row.href}>{row.label}</a> : row.label}
            </li>
          ))}
        </ul>
        <div
          className="heatmap-grid"
          role="group"
          tabIndex={0}
          aria-label={`${label}. Panah memilih sel; nilai terbaca di bawah grafik.`}
          aria-describedby={readout}
          onKeyDown={onKey}
        >
          {rows.map((row, ri) =>
            dates.map((d, ci) => {
              const v = row.values[ci];
              return (
                <i
                  key={`${row.key}:${d}`}
                  aria-hidden="true"
                  className={!isNum(v) ? 'is-empty' : marked?.(v) ? 'hatched' : undefined}
                  data-active={ri === r && ci === c ? '' : undefined}
                  style={isNum(v) ? { background: tone(v) } : undefined}
                  onPointerEnter={() => move(ri, ci)}
                  onPointerDown={() => move(ri, ci)}
                />
              );
            }),
          )}
        </div>
        <div className="heatmap-x" aria-hidden="true">
          {xTicks.map((i) => (
            <span key={i} style={{ left: `${n <= 1 ? 50 : ((i + 0.5) / n) * 100}%` }}>
              {day(dates[i])}
            </span>
          ))}
        </div>
      </div>
      {current && (
        <div className="chart-tooltip heatmap-readout" id={readout} aria-live="polite" aria-atomic="true">
          <span>
            {current.label} · {day(dates[c], longDay)}
          </span>
          <strong>{cell(current, c)}</strong>
          {current.notes?.[c] ? <small>{current.notes[c]}</small> : null}
        </div>
      )}
      <div className="sr-only">
        <table>
          <caption>{label}</caption>
          <thead>
            <tr>
              <th>Tanggal</th>
              {rows.map((row) => (
                <th key={row.key}>
                  {row.label} ({unit})
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {dates.map((d, i) => (
              <tr key={d}>
                <th>{day(d, longDay)}</th>
                {rows.map((row) => (
                  <td key={row.key}>
                    {isNum(row.values[i]) ? format(row.values[i]!) : 'tidak ada data'}
                    {row.notes?.[i] ? ` (${row.notes[i]})` : ''}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
