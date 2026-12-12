import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canCas,
  casArea,
  casAreaIds,
  casAreaScope,
  casAreas,
  casNavigation,
  casNumber,
  classifyPressure,
  effectiveStatus,
  normalizeSec,
  pressureMargin,
  validCasGrantAreas,
  validateInspection,
  wibDate,
  wibDayRange,
  type CasRosterItem,
  type CasValues,
  type Identity,
} from '@plant/contracts';

const person = (role: string, areas: unknown = 'all', extra: Partial<Identity> = {}): Identity =>
  ({
    id: 'u-' + role,
    name: role,
    email: role + '@example.test',
    position: '',
    portalAdmin: false,
    mustChangePassword: false,
    grants: [{ appId: 'compressed-air', role, areas }],
    ...extra,
  }) as Identity;

test('area master matches PRD §4 inventory: 10 areas, 38 CX/CP, 30 AY, 10 PV, unique tags', () => {
  assert.equal(casAreas.length, 10);
  const compressors = casAreas.flatMap((a) => a.compressors),
    dryers = casAreas.flatMap((a) => a.dryers),
    vessels = casAreas.map((a) => a.vessel);
  assert.equal(compressors.length, 38);
  assert.equal(dryers.length, 30);
  assert.equal(vessels.length, 10);
  const all = [...compressors, ...dryers, ...vessels].map(normalizeSec);
  assert.equal(new Set(all).size, 78);
  assert.deepEqual(casArea('jetty-process')!.compressors, ['D38-CX1', 'D38-CX2', 'D38-CP3', 'D38-CP4']);
  assert.deepEqual(casArea('raw-silo-talavera')!.compressors, ['D31-CX09', 'D31-CX10']);
  assert.deepEqual(casArea('rmk1-non-process')!.dryers, []);
  assert.deepEqual(casArea('rmk2-non-process')!.dryers, []);
  assert.ok(!all.includes('D37-CX4'), 'legacy D37-CX4 is not a master asset');
});

test('role permissions and area scope', () => {
  assert.ok(canCas(person('viewer'), 'read'));
  assert.ok(!canCas(person('viewer'), 'inspect'));
  assert.ok(canCas(person('inspector'), 'inspect'));
  assert.ok(!canCas(person('inspector'), 'manage'));
  assert.ok(canCas(person('admin'), 'correct'));
  assert.ok(!canCas(person('admin', 'all', { mustChangePassword: true }), 'read'));
  assert.ok(!canCas(person('owner'), 'read'), 'unknown role has no access');
  assert.deepEqual(casAreaScope(person('viewer')), [...casAreaIds]);
  assert.deepEqual(casAreaScope(person('viewer', ['rmk2-process', 'rmk1-process'])), [
    'rmk1-process',
    'rmk2-process',
  ]);
  assert.deepEqual(
    casNavigation(person('inspector')).map((n) => n.key),
    ['inspection', 'breakdowns', 'watchlist', 'history'],
  );
  assert.equal(casNavigation(person('viewer'))[0].href, '/compressed-air/inspection');
  assert.equal(casNavigation(person('viewer')).find((n) => n.key === 'history')?.label, 'Riwayat');
  assert.ok(canCas(person('inspector'), 'watch'));
  assert.ok(!canCas(person('viewer'), 'watch'));
  assert.ok(validCasGrantAreas('all'));
  assert.ok(validCasGrantAreas(['rmk1-process']));
  for (const bad of [[], ['x'], ['rmk1-process', 'rmk1-process'], 'some', null])
    assert.ok(!validCasGrantAreas(bad), JSON.stringify(bad));
});

test('pressure classification follows CAS-PV-002 boundaries', () => {
  assert.equal(classifyPressure('8.3', '8.5'), 'low');
  assert.equal(pressureMargin(8.3, 8.5), -0.2);
  assert.equal(classifyPressure('8.7', '8.5'), 'ok');
  assert.equal(classifyPressure('8.5', '8.5'), 'ok');
  assert.equal(classifyPressure('6.5', '6.5'), 'ok');
  assert.equal(classifyPressure('6.499', '6.5'), 'low');
  assert.equal(classifyPressure('0', '6.5'), 'low');
  assert.equal(casNumber(''), null, 'blank is never zero');
  assert.equal(casNumber('7,2'), 7.2);
  assert.equal(casNumber('-10'), -10);
});

const rmk1 = casArea('rmk1-process')!;
const roster: CasRosterItem[] = [
  { id: 'cx1', sec: 'D31-CX1', kind: 'compressor' },
  {
    id: 'cx2',
    sec: 'D31-CX2',
    kind: 'compressor',
    activeBreakdown: { id: 'bd1', startedAt: '2026-12-05T01:00:00.000Z' },
  },
  { id: 'ay1', sec: 'D31-AY1', kind: 'dryer' },
  { id: 'pv', sec: 'D31-PV1', kind: 'vessel' },
];
const complete = (): CasValues => ({
  pressureBar: '7.0',
  line: { rawMill: 'run', coolingTower: 'stop', flow: '1200' },
  entries: {
    cx1: { status: 'load', elementOutletC: '80', outputC: '35', runningHours: '1000', condensate: 'normal' },
    cx2: {},
    ay1: { status: 'load', pdpC: '-10', inletC: '35', outletC: '30', condensate: 'na' },
  },
});

test('complete RMK1 inspection validates; carried breakdown counts as complete', () => {
  const v = validateInspection(rmk1, roster, complete());
  assert.deepEqual(v.issues, []);
  assert.equal(v.required, 5, 'PV + RMK context + 3 equipment');
  assert.equal(v.complete, 5);
  assert.equal(effectiveStatus(roster[1], {}), 'breakdown');
});

test('missing PV blocks submit even when every CX/AY is complete (UAT-11)', () => {
  const values = complete();
  values.pressureBar = '';
  const v = validateInspection(rmk1, roster, values);
  assert.deepEqual(
    v.issues.map((i) => i.field),
    ['pressureBar'],
  );
  assert.equal(v.complete, 4);
  values.pressureBar = '0';
  assert.deepEqual(validateInspection(rmk1, roster, values).issues, [], '0 is a valid (LOW) reading');
});

test('RMK context required only for RMK process areas', () => {
  const values = complete();
  values.line = { rawMill: 'run', coolingTower: null, flow: '' };
  assert.deepEqual(
    validateInspection(rmk1, roster, values).issues.map((i) => i.field),
    ['line.coolingTower', 'line.flow'],
  );
  const d36 = casArea('rmk2-non-process')!;
  const v = validateInspection(d36, [{ id: 'pv', sec: 'D36-PV1', kind: 'vessel' }], {
    pressureBar: '8.7',
    entries: {},
  });
  assert.deepEqual(v, { issues: [], required: 1, complete: 1 });
});

test('status matrix: operating fields required, inactive temperature may be blank', () => {
  const values = complete();
  values.entries.cx1 = { status: 'load', condensate: 'normal', runningHours: '0' };
  assert.deepEqual(
    validateInspection(rmk1, roster, values).issues.map((i) => i.field),
    ['entries.cx1.elementOutletC', 'entries.cx1.outputC'],
  );
  values.entries.cx1 = { status: 'standby', condensate: 'na' };
  values.entries.ay1 = { status: 'no-load', condensate: 'normal' };
  assert.deepEqual(validateInspection(rmk1, roster, values).issues, []);
  values.entries.cx1 = { status: 'run' };
  assert.deepEqual(
    validateInspection(rmk1, roster, values).issues.map((i) => i.field),
    ['entries.cx1.status'],
  );
  values.entries.ay1 = { status: 'unload', condensate: 'normal' };
  assert.ok(
    validateInspection(rmk1, roster, values).issues.some((i) => i.field === 'entries.ay1.status'),
    'dryer has no Unload status',
  );
});

test('new breakdown needs reason and PIC; solving needs resolution and a new status', () => {
  const values = complete();
  values.entries.cx1 = { status: 'breakdown', breakdown: { reason: '', pic: 'Budi' } };
  assert.deepEqual(
    validateInspection(rmk1, roster, values).issues.map((i) => i.field),
    ['entries.cx1.breakdown.reason'],
  );
  values.entries.cx1 = { status: 'breakdown', breakdown: { reason: 'Trip', pic: 'Budi' } };
  values.entries.cx2 = { resolve: true, status: 'breakdown', resolution: { action: 'Ganti seal' } };
  assert.deepEqual(
    validateInspection(rmk1, roster, values).issues.map((i) => i.field),
    ['entries.cx2.resolution.resolvedBy', 'entries.cx2.resolution.resolvedAt', 'entries.cx2.status'],
  );
  values.entries.cx2 = {
    resolve: true,
    status: 'load',
    elementOutletC: '81',
    outputC: '34',
    runningHours: '2000',
    condensate: 'normal',
    resolution: { action: 'Ganti seal', resolvedBy: 'Budi', resolvedAt: '2026-12-09T02:00:00.000Z' },
  };
  assert.deepEqual(validateInspection(rmk1, roster, values).issues, []);
  assert.equal(effectiveStatus(roster[1], values.entries.cx2), 'load');
});

test('business date is Asia/Jakarta (UTC 17:30 maps to the next WIB day, UAT-48)', () => {
  assert.equal(wibDate('2026-12-08T17:30:00.000Z'), '2026-12-09');
  assert.equal(wibDate('2026-12-08T16:59:59.000Z'), '2026-12-08');
  const { start, end } = wibDayRange('2026-12-09');
  assert.equal(start.toISOString(), '2026-12-08T17:00:00.000Z');
  assert.equal(end.toISOString(), '2026-12-09T17:00:00.000Z');
  assert.throws(() => wibDayRange('2026-02-30'));
});
