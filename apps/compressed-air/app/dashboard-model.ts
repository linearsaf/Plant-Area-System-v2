// Model murni Dashboard plant (docs/design/CAS-DASHBOARD-MANAGER-AUDIT.md): urutan masalah, antrian tindakan
// dan distribusi status. Tanpa React agar bisa diuji unit.
import { daysBetween, wibDate } from '@plant/contracts';
import type { PlantDashboard } from '@plant/compressed-air-core';

type Area = PlantDashboard['areas'][number];
type Finding = PlantDashboard['findings'][number];
type WatchItem = PlantDashboard['watchItems'][number];

export const inspected = (a: Area) => a.session?.status === 'submitted';
/** Cadangan = kompresor Standby. Unload belum dihitung sampai keputusan D1 (audit F-02). */
export const reserve = (a: Area) => a.compressors.filter((c) => c.state === 'standby').length;
export const pressureLow = (a: Area) => !!(a.pressure?.reading?.current && a.pressure.reading.low);

/**
 * Urutan matriks area: PV di bawah minimum, lalu cadangan 0 (area terinspeksi), breakdown, temuan, dan
 * belum diinspeksi. Seri tetap memakai urutan katalog.
 */
export function rankAreas(areas: Area[]) {
  const score = (a: Area) => [
    Number(pressureLow(a)),
    Number(inspected(a) && reserve(a) === 0),
    a.breakdowns.compressor + a.breakdowns.dryer,
    a.findings,
    Number(!inspected(a)),
  ];
  return areas
    .map((a, i) => ({ a, i, s: score(a) }))
    .sort((x, y) => {
      const d = x.s.findIndex((v, k) => v !== y.s[k]);
      return d < 0 ? x.i - y.i : y.s[d] - x.s[d];
    })
    .map((x) => x.a);
}

export const compressorStates = ['load', 'standby', 'unload', 'breakdown', 'unknown'] as const;
export const dryerStates = ['load', 'no-load', 'breakdown', 'unknown'] as const;
/** Jumlah unit per status, termasuk status yang nol, dalam urutan tetap legend. */
export function countBy(states: (string | null)[], order: readonly string[]) {
  return order.map((state) => ({ state, count: states.filter((s) => (s ?? 'unknown') === state).length }));
}

export type Action =
  | { kind: 'pressure'; key: string; finding: Finding; area: Area | undefined }
  | {
      kind: 'breakdown';
      key: string;
      id: string;
      sec: string;
      unit: 'compressor' | 'dryer';
      areaId: string;
      ageDays: number;
      reason: string;
      pic: string;
    }
  | { kind: 'finding'; key: string; finding: Finding }
  | { kind: 'watch'; key: string; item: WatchItem; ageDays: number }
  | { kind: 'inspection'; key: string; area: Area };

/**
 * Antrian "Perlu tindakan" (CAS-WL-004): PV rendah terkini, breakdown aktif (tertua dulu), temuan,
 * item Watchlist yang tidak punya temuan tanggal ini, lalu area belum diinspeksi. Temuan yang sudah
 * dipantau digabung dengan itemnya sehingga satu masalah muncul sekali.
 */
export function actionQueue(data: PlantDashboard) {
  const age = (iso: string) => Math.max(0, daysBetween(wibDate(iso), data.date));
  const breakdowns = data.areas
    .flatMap((a) =>
      [...a.compressors, ...a.dryers].flatMap((u) =>
        u.breakdown
          ? [
              {
                kind: 'breakdown' as const,
                key: `breakdown:${u.breakdown.id}`,
                id: u.breakdown.id,
                sec: u.sec,
                unit: u.kind === 'dryer' ? ('dryer' as const) : ('compressor' as const),
                areaId: a.id,
                ageDays: age(u.breakdown.startedAt),
                reason: u.breakdown.reason,
                pic: u.breakdown.pic,
              },
            ]
          : [],
      ),
    )
    .sort((x, y) => y.ageDays - x.ageDays);
  const matched = (w: WatchItem) =>
    data.findings.some((f) => f.equipmentId === w.equipmentId && f.parameter === w.parameter);
  const unmatched = data.watchItems.filter((w) => !matched(w));
  const actions: Action[] = [
    ...data.findings
      .filter((f) => f.source === 'pv_min_bar')
      .map((f): Action => ({
        kind: 'pressure',
        key: `pressure:${f.equipmentId}`,
        finding: f,
        area: data.areas.find((a) => a.id === f.areaId),
      })),
    ...breakdowns,
    ...data.findings
      .filter((f) => f.source !== 'pv_min_bar')
      .map((f): Action => ({ kind: 'finding', key: `finding:${f.equipmentId}:${f.source}`, finding: f })),
    ...unmatched.map((item): Action => ({
      kind: 'watch',
      key: `watch:${item.id}`,
      item,
      ageDays: age(item.startedAt),
    })),
    ...data.areas
      .filter((a) => !inspected(a))
      .map((area): Action => ({ kind: 'inspection', key: `inspection:${area.id}`, area })),
  ];
  return {
    actions,
    /** Masalah unik terbuka = temuan tanggal ini + item Watchlist tanpa temuan (tidak dihitung dobel). */
    issues: data.findings.length + unmatched.length,
    unregistered: data.findings.filter((f) => !f.registeredId).length,
  };
}
