import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  casAvailability,
  casDateRange,
  casFindings,
  casHeadroom,
  casPlantAvailability,
  casUnitState,
  exceedsThreshold,
  meanWithCoverage,
  meterIntervals,
  meterPlausibility,
  normalizeFinding,
  weightedUtilization,
} from '@plant/contracts';

const close = (actual: number | null, expected: number, digits = 2) =>
  assert.equal(actual === null ? null : Number(actual.toFixed(digits)), expected);

test('availability counts Load + Standby; Unknown, Unload and Breakdown are not available (UAT-32)', () => {
  const rmk1 = casAvailability(['load', 'load', 'standby', 'load', 'standby', 'load', 'unload', 'unknown']);
  assert.deepEqual([rmk1.available, rmk1.total], [6, 8]);
  close(rmk1.percent, 75);
  assert.equal(casAvailability([]).percent, null, 'zero denominator is N/A');
  assert.equal(casUnitState('load', true), 'breakdown', 'active breakdown as-of wins');
  assert.equal(casUnitState(null, false), 'unknown', 'no selected-date reading is Unknown');
  assert.equal(casUnitState('no-load', false), 'unknown', 'dryer states never count for compressors');
});

test('plant availability sums counts instead of averaging area percentages (UAT-31)', () => {
  // RMK1 6/8 plus every other applicable compressor available: 34/38.
  const areas = [casAvailability(['load', 'load', 'load', 'load', 'load', 'load', 'unload', 'breakdown'])];
  for (const n of [3, 8, 3, 3, 3, 2, 4, 2, 2]) areas.push(casAvailability(Array(n).fill('load')));
  const plant = casPlantAvailability(areas);
  assert.deepEqual([plant.available, plant.total], [36, 38]);
  const sample = casPlantAvailability([
    { available: 6, total: 8, percent: 75 },
    { available: 28, total: 30, percent: 93.33 },
  ]);
  close(sample.percent, 89.47);
  const unweighted = (75 + 93.33) / 2;
  assert.notEqual(Number(sample.percent!.toFixed(2)), Number(unweighted.toFixed(2)));
});

test('means skip null, keep zero and negative values, and report coverage (UAT-36..38, UAT-40)', () => {
  assert.deepEqual(meanWithCoverage([80, 90, null]), { value: 85, valid: 2, applicable: 3 });
  assert.equal(meanWithCoverage([24, 26, null]).value, 25);
  assert.equal(meanWithCoverage([-10, 4]).value, -3, 'PDP is not clipped at zero');
  assert.deepEqual(meanWithCoverage([10, 20, null]), { value: 15, valid: 2, applicable: 3 });
  assert.deepEqual(meanWithCoverage([0, null]), { value: 0, valid: 1, applicable: 2 }, 'verified zero kept');
  assert.deepEqual(meanWithCoverage([null, null]), { value: null, valid: 0, applicable: 2 });
});

test('running hours: 120 h over 144 h is 83.33% and 20 h/day, never one 120 h day (UAT-35)', () => {
  const [i] = meterIntervals([
    { at: '2026-12-01T01:00:00Z', value: 1000 },
    { at: '2026-12-07T01:00:00Z', value: 1120 },
  ]);
  assert.equal(i.increment, 120);
  assert.equal(i.hours, 144);
  close(i.utilization, 83.33);
  assert.equal(i.perDay, 20);
  assert.equal(i.estimated, true);
  assert.equal(i.flagged, false);
  const [daily] = meterIntervals([
    { at: '2026-12-01T01:00:00Z', value: 1000 },
    { at: '2026-12-02T01:00:00Z', value: 1018 },
  ]);
  assert.deepEqual([daily.perDay, daily.estimated], [18, false]);
});

test('negative meter delta is flagged unless a meter event explains it (UAT-22)', () => {
  const readings = [
    { at: '2026-12-01T01:00:00Z', value: 1000 },
    { at: '2026-12-02T01:00:00Z', value: 20 },
  ];
  const [bad] = meterIntervals(readings);
  assert.equal(bad.flagged, true);
  assert.equal(bad.increment, -980, 'not clamped');
  assert.equal(bad.utilization, null);
  assert.equal(weightedUtilization([bad]), null, 'flagged intervals stay out of averages');
  const fixed = meterIntervals(readings, [{ at: '2026-12-01T13:00:00Z', before: 1012, after: 0 }]);
  assert.deepEqual(
    fixed.map((i) => [i.increment, i.hours, i.flagged]),
    [
      [12, 12, false],
      [20, 12, false],
    ],
  );
  close(weightedUtilization(fixed), 133.33);
});

test('multiple meter events preserve each segment with both boundary readings', () => {
  const day = (n: number) => new Date(Date.UTC(2026, 11, n));
  const readings = [
    { at: day(1), value: 100 },
    { at: day(4), value: 15 },
  ];
  const resets = [
    { at: day(2), before: 120, after: 0 },
    { at: day(3), before: 20, after: 0 },
  ];
  const intervals = meterIntervals(readings, resets);
  assert.deepEqual(
    intervals.map((i) => [i.increment, i.hours, i.flagged]),
    [
      [20, 24, false],
      [20, 24, false],
      [15, 24, false],
    ],
  );
  close(weightedUtilization(intervals), 76.39);
  assert.deepEqual(
    meterIntervals(readings, [resets[0], { ...resets[1], before: null }]).map((i) => i.increment),
    [20, 15],
  );
});

test('a recorded pre-reset value closes an interval without a later inspection', () => {
  const readings = [{ at: '2026-12-01T01:00:00Z', value: 100 }];
  const events = [{ at: '2026-12-02T01:00:00Z', before: 120, after: 0 }];
  const [resetDay] = meterIntervals(readings, events);
  assert.equal(resetDay.perDay, 20);
  assert.deepEqual(
    meterIntervals([...readings, { at: '2026-12-03T01:00:00Z', value: 12 }], events)[0],
    resetDay,
  );
});

test('threshold direction, finding rules and date helpers', () => {
  assert.equal(exceedsThreshold('pv_min_bar', 8.3, 8.5), true);
  assert.equal(exceedsThreshold('pv_min_bar', 8.5, 8.5), false, 'equal is not low');
  assert.equal(exceedsThreshold('pdp_c_max', 4, 3), true);
  assert.equal(exceedsThreshold('pdp_c_max', 3, 3), false);
  const unit = { id: 'u1', sec: 'D31-AY1', kind: 'dryer' as const, areaId: 'rmk1-process' };
  const reading = {
    id: 'r1',
    measuredAt: '2026-12-08T01:00:00Z',
    pdpC: '9',
    outletC: '60',
    condensate: 'normal',
  };
  assert.deepEqual(casFindings(unit, reading, {}), [], 'no approved threshold, no classification (UAT-43)');
  const found = casFindings(unit, { ...reading, condensate: 'abnormal' }, { pdp_c_max: '3' });
  assert.deepEqual(
    found.map((f) => [f.parameter, f.value, f.limit]),
    [
      ['pdp_c', '9', '3'],
      ['condensate', 'abnormal', null],
    ],
  );
  assert.deepEqual(casFindings(unit, null, { pdp_c_max: '3' }), [], 'no selected-date reading, no finding');
  const vessel = { id: 'v', sec: 'D32-PV1', kind: 'vessel' as const, areaId: 'rmk1-non-process' };
  const low = casFindings(vessel, { id: 'r', measuredAt: 'x', pressureBar: '8.3' }, { pv_min_bar: '8.5' });
  assert.deepEqual(
    low.map((f) => [f.parameter, f.value]),
    [['pressure', '8.3']],
  );
  // Jarak ke batas: tanda margin sama dengan klasifikasi temuan, termasuk tepat di batas.
  assert.deepEqual(
    casHeadroom(unit, reading, { pdp_c_max: '9', outlet_c_max: '45.5' }).map((h) => [h.parameter, h.margin]),
    [
      ['outlet_c_max', -14.5],
      ['pdp_c_max', 0],
    ],
  );
  assert.deepEqual(
    casHeadroom(vessel, { id: 'r', measuredAt: 'x', pressureBar: '8.3' }, { pv_min_bar: '8.5' }).map(
      (h) => h.margin,
    ),
    [-0.2],
  );
  assert.deepEqual(casHeadroom(unit, null, { pdp_c_max: '3' }), []);
  assert.equal(normalizeFinding('  Tekanan   RENDAH '), 'tekanan rendah');
  assert.deepEqual(casDateRange('2026-12-30', '2027-01-02'), [
    '2026-12-30',
    '2026-12-31',
    '2027-01-01',
    '2027-01-02',
  ]);
});

test('hour meter entry warns when lower than last reading or faster than elapsed time (F-02)', () => {
  const prev = { value: 31_638, at: '2026-12-08T01:00:00Z' };
  assert.equal(meterPlausibility(prev, { value: 31_662, at: '2026-12-09T01:00:00Z' }), null, '24 h in 24 h');
  assert.equal(
    meterPlausibility(prev, { value: 31_663, at: '2026-12-09T01:00:00Z' }),
    null,
    '1 h meter tolerance',
  );
  assert.equal(meterPlausibility(prev, { value: 31_368, at: '2026-12-09T01:00:00Z' })?.kind, 'lower');
  assert.equal(meterPlausibility(prev, { value: 31_700, at: '2026-12-09T01:00:00Z' })?.kind, 'faster');
  assert.equal(meterPlausibility(null, { value: 5, at: '2026-12-09T01:00:00Z' }), null);
  assert.equal(meterPlausibility(prev, { value: null, at: '2026-12-09T01:00:00Z' }), null);
});
