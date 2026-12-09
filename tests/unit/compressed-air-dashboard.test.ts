import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PlantDashboard } from '@plant/compressed-air-core';
import { actionQueue, rankAreas } from '../../apps/compressed-air/app/dashboard-model';

type Area = PlantDashboard['areas'][number];
const unit = (id: string, state: string, breakdown?: { id: string; startedAt: string }) =>
  ({
    id,
    sec: id.toUpperCase(),
    kind: 'compressor',
    state,
    current: true,
    last: null,
    breakdown: breakdown ? { ...breakdown, endedAt: null, reason: 'Trip', pic: 'Tim A' } : null,
  }) as Area['compressors'][number];
const area = (id: string, over: Partial<Area> = {}): Area =>
  ({
    id,
    label: id,
    line: null,
    availability: { available: 1, total: 2, percent: 50 },
    compressors: [unit(`${id}-cx1`, 'load'), unit(`${id}-cx2`, 'standby')],
    dryers: [],
    pressure: null,
    breakdowns: { compressor: 0, dryer: 0 },
    session: { status: 'submitted', ownerName: 'A', submittedAt: '2026-12-09T01:00:00Z' },
    findings: 0,
    ...over,
  }) as Area;
const finding = (equipmentId: string, source: string, registeredId: string | null = null) =>
  ({
    equipmentId,
    sec: equipmentId,
    areaId: 'a',
    parameter: source === 'pv_min_bar' ? 'pressure' : 'output_c',
    source,
    value: '1',
    limit: '2',
    unit: 'bar',
    readingId: 'r',
    measuredAt: '2026-12-09T01:00:00Z',
    registeredId,
  }) as PlantDashboard['findings'][number];

test('area matrix puts low PV and zero reserve first, catalog order on ties', () => {
  const low = area('low', {
    pressure: { reading: { current: true, low: true } } as Area['pressure'],
    compressors: [unit('x', 'load')],
  });
  const bare = area('bare', { compressors: [unit('y', 'load')] });
  const broken = area('broken', { breakdowns: { compressor: 1, dryer: 0 } });
  const missing = area('missing', { session: null });
  const stale = area('stale', {
    pressure: { reading: { current: false, low: true } } as Area['pressure'],
  });
  assert.deepEqual(
    rankAreas([area('ok'), missing, stale, broken, bare, low]).map((a) => a.id),
    ['low', 'bare', 'broken', 'missing', 'ok', 'stale'],
    'stale LOW is not a current abnormality (PRD §11)',
  );
});

test('action queue merges monitored findings with their item and orders by urgency', () => {
  const data = {
    date: '2026-12-09',
    areas: [
      area('a', {
        compressors: [
          unit('new', 'breakdown', { id: 'b1', startedAt: '2026-12-08T01:00:00Z' }),
          unit('old', 'breakdown', { id: 'b2', startedAt: '2026-11-27T01:00:00Z' }),
        ],
      }),
      area('b', { session: null }),
    ],
    findings: [
      finding('cx', 'output_c_max', 'w1'),
      finding('pv', 'pv_min_bar', 'w2'),
      finding('cx2', 'condensate'),
    ],
    watchItems: [
      { id: 'w1', equipmentId: 'cx', parameter: 'output_c' },
      { id: 'w2', equipmentId: 'pv', parameter: 'pressure' },
      { id: 'w3', equipmentId: 'cx3', parameter: 'element_outlet_c', startedAt: '2026-12-06T02:00:00Z' },
    ],
  } as unknown as PlantDashboard;
  const { actions, issues, unregistered } = actionQueue(data);
  assert.deepEqual(
    actions.map((a) => a.key),
    [
      'pressure:pv',
      'breakdown:b2',
      'breakdown:b1',
      'finding:cx:output_c_max',
      'finding:cx2:condensate',
      'watch:w3',
      'inspection:b',
    ],
  );
  assert.equal(
    issues,
    4,
    '3 findings + 1 item without a finding today; monitored findings are not counted twice',
  );
  assert.equal(unregistered, 1);
  const oldest = actions[1];
  assert.equal(oldest.kind === 'breakdown' && oldest.ageDays, 12);
});
