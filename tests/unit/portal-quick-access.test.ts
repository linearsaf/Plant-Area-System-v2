import assert from 'node:assert/strict';
import test from 'node:test';
import type { AppId, Identity, PortalSummary } from '@plant/contracts';
import { buildPortalQuickActions, extractBagEquipmentCode } from '../../packages/ui/src/portal-quick-access';

const catalogApps: ReadonlyArray<{ id: AppId; name: string }> = [
  { id: 'bag-filter', name: 'Bag Filter' },
  { id: 'consumables', name: 'Consumable Room' },
  { id: 'drawings', name: 'Drawing Control' },
  { id: 'compressed-air', name: 'Compressed Air Supply' },
];

function makeSummary(appId: AppId, action?: PortalSummary['action']): PortalSummary {
  return {
    appId,
    updatedAt: '2026-12-22T00:00:00.000Z',
    headline: { label: 'Head', value: 1, total: 2, unit: 'unit', caption: 'cap' },
    health: { label: 'Health', value: 1, total: 2, caption: 'cap', metrics: [] },
    metrics: [],
    attention: [],
    activity: { unitSingular: 'item', weeks: [] },
    recent: [],
    ...(action ? { action } : {}),
  };
}

function makeIdentity(grants: Identity['grants']): Identity {
  return {
    id: 'u-qa-1',
    name: 'Tester',
    email: 'tester@example.test',
    position: 'Engineer',
    portalAdmin: false,
    mustChangePassword: false,
    grants,
  };
}

test('extractBagEquipmentCode parses priority equipment code from Bag Filter href', () => {
  assert.equal(extractBagEquipmentCode('/bag-filter/equipment/561-bf1'), '561-BF1');
  assert.equal(extractBagEquipmentCode('/bag-filter/equipment/l61-bf1?batch=abc'), 'L61-BF1');
  assert.equal(extractBagEquipmentCode('/bag-filter'), undefined);
  assert.equal(extractBagEquipmentCode(undefined), undefined);
});

test('buildPortalQuickActions prioritizes search actions then Bag/CAS for full write access', () => {
  const identity = makeIdentity([
    { appId: 'bag-filter', role: 'admin', equipment: ['561-BF1', 'L61-BF1'] },
    { appId: 'consumables', role: 'admin' },
    { appId: 'drawings', role: 'leader' },
    { appId: 'compressed-air', role: 'admin', areas: ['rmk1-process'] },
  ]);
  const actions = buildPortalQuickActions({
    identity,
    apps: catalogApps,
    writable: new Set<AppId>(['bag-filter', 'consumables', 'drawings', 'compressed-air']),
    states: {
      'bag-filter': {
        status: 'ready',
        summary: makeSummary('bag-filter', {
          label: 'Catat penggantian',
          href: '/bag-filter/equipment/561-bf1',
          icon: 'plus',
        }),
      },
      'compressed-air': {
        status: 'ready',
        summary: makeSummary('compressed-air', {
          label: 'Daily Inspection',
          href: '/compressed-air/inspection',
          icon: 'air',
          context: '0/10 area',
        }),
      },
      consumables: {
        status: 'ready',
        summary: makeSummary('consumables', {
          label: 'Consume Order',
          href: '/consumables/consume',
          icon: 'issue',
        }),
      },
      drawings: {
        status: 'ready',
        summary: makeSummary('drawings', {
          label: 'Buat drawing',
          href: '/drawings/new',
          icon: 'plus',
        }),
      },
    },
  });

  assert.deepEqual(
    actions.map((a) => a.label),
    ['Cari Drawing', 'Cari Material', 'Catat penggantian', 'Daily Inspection'],
  );
  assert.equal(actions[0].kind, 'search');
  assert.equal(actions[1].kind, 'search');
  assert.equal(actions[2].kind === 'link' ? actions[2].context : undefined, '561-BF1');
  assert.equal(actions[3].kind === 'link' ? actions[3].context : undefined, '0/10 area');
});

test('buildPortalQuickActions shows search actions for full read-only users and falls back when none exist', () => {
  const fullReadOnly = makeIdentity([
    { appId: 'bag-filter', role: 'viewer', equipment: ['561-BF1'] },
    { appId: 'consumables', role: 'viewer' },
    { appId: 'drawings', role: 'viewer' },
    { appId: 'compressed-air', role: 'viewer', areas: ['rmk1-process'] },
  ]);
  const roActions = buildPortalQuickActions({
    identity: fullReadOnly,
    apps: catalogApps,
    writable: new Set<AppId>(),
    states: {},
  });
  assert.deepEqual(
    roActions.map((a) => a.label),
    ['Cari Drawing', 'Cari Material'],
  );

  const bagAndCasReadOnly = makeIdentity([
    { appId: 'bag-filter', role: 'viewer', equipment: ['561-BF1'] },
    { appId: 'compressed-air', role: 'viewer', areas: ['rmk1-process'] },
  ]);
  assert.deepEqual(
    buildPortalQuickActions({
      identity: bagAndCasReadOnly,
      apps: catalogApps.filter((a) => a.id === 'bag-filter' || a.id === 'compressed-air'),
      writable: new Set<AppId>(),
      states: {},
    }),
    [],
  );
});

test('buildPortalQuickActions fills remaining slots with R22 and Drawing write actions and survives loading/error', () => {
  const drawingAndR22 = makeIdentity([
    { appId: 'consumables', role: 'operator' },
    { appId: 'drawings', role: 'drafter' },
  ]);
  const filled = buildPortalQuickActions({
    identity: drawingAndR22,
    apps: catalogApps.filter((a) => a.id === 'consumables' || a.id === 'drawings'),
    writable: new Set<AppId>(['consumables', 'drawings']),
    states: {
      consumables: { status: 'error' },
      drawings: { status: 'loading' },
    },
  });
  assert.deepEqual(
    filled.map((a) => a.label),
    ['Cari Drawing', 'Cari Material', 'Consume Order', 'Buat drawing'],
  );

  const storekeeperAndViewer = makeIdentity([
    { appId: 'consumables', role: 'storekeeper' },
    { appId: 'drawings', role: 'viewer' },
  ]);
  const skActions = buildPortalQuickActions({
    identity: storekeeperAndViewer,
    apps: catalogApps.filter((a) => a.id === 'consumables' || a.id === 'drawings'),
    writable: new Set<AppId>(['consumables', 'drawings']),
    states: {},
  });
  assert.deepEqual(
    skActions.map((a) => a.label),
    ['Cari Drawing', 'Cari Material', 'Consume Order'],
  );

  const fullWriteError = makeIdentity([
    { appId: 'bag-filter', role: 'admin', equipment: ['L61-BF1'] },
    { appId: 'consumables', role: 'admin' },
    { appId: 'drawings', role: 'leader' },
    { appId: 'compressed-air', role: 'admin', areas: ['rmk1-process'] },
  ]);
  const errorActions = buildPortalQuickActions({
    identity: fullWriteError,
    apps: catalogApps,
    writable: new Set<AppId>(['bag-filter', 'consumables', 'drawings', 'compressed-air']),
    states: {
      'bag-filter': { status: 'error' },
      'compressed-air': { status: 'error' },
    },
  });
  assert.deepEqual(
    errorActions.map((a) => a.label),
    ['Cari Drawing', 'Cari Material', 'Catat penggantian', 'Daily Inspection'],
  );
  assert.equal(
    errorActions[2].kind === 'link' ? errorActions[2].href : undefined,
    '/bag-filter/equipment/l61-bf1',
  );
  assert.equal(errorActions[2].kind === 'link' ? errorActions[2].context : undefined, undefined);
  assert.equal(
    errorActions[3].kind === 'link' ? errorActions[3].href : undefined,
    '/compressed-air/inspection',
  );
});
