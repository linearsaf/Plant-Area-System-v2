import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isYoloAdmin, parseYoloAdmins } from '@plant/contracts';
import {
  buildCredentialCopyText,
  computeAdminKpis,
  diffAccessDraft,
  draftFromUser,
  filterUsers,
  formatAuditDetails,
  formatAuditTarget,
  generateTemporaryPassword,
  summarizeUserGrants,
  type ManagedApplication,
  type ManagedUser,
} from '../../apps/portal/app/admin/admin-helpers';

const sampleApps: ManagedApplication[] = [
  { id: 'bag-filter', name: 'Bag Filter', status: 'active' },
  { id: 'consumables', name: 'Consumable Room', status: 'disabled' },
  { id: 'drawings', name: 'Drawing Control', status: 'active' },
];

const sampleUsers: ManagedUser[] = [
  {
    id: 'u1',
    name: 'Budi Santoso',
    email: 'budi@tq.co',
    position: 'Plant Engineer',
    active: true,
    portalAdmin: true,
    mustChangePassword: false,
    grants: [
      { appId: 'bag-filter', role: 'admin', equipment: ['561-BF1', '562-BF1'] },
      { appId: 'consumables', role: 'storekeeper' },
      { appId: 'drawings', role: 'leader' },
    ],
  },
  {
    id: 'u2',
    name: 'Siti Rahma',
    email: 'siti@tq.co',
    position: 'Technician',
    active: true,
    portalAdmin: false,
    mustChangePassword: true,
    grants: [],
  },
  {
    id: 'u3',
    name: 'Andi Wijaya',
    email: 'andi@tq.co',
    position: '',
    active: false,
    portalAdmin: false,
    mustChangePassword: false,
    grants: [{ appId: 'drawings', role: 'viewer' }],
  },
];

test('computeAdminKpis counts active, inactive, admin, no-access, and must-change users', () => {
  assert.deepEqual(computeAdminKpis(sampleUsers), {
    total: 3,
    active: 2,
    inactive: 1,
    portalAdmins: 1,
    noAccessActive: 1,
    mustChangeActive: 1,
  });
});

test('filterUsers filters by query (name, email, position, role, equipment), status, and app', () => {
  assert.deepEqual(
    filterUsers(sampleUsers, { query: '  Plant Eng ' }).map((u) => u.id),
    ['u1'],
  );
  assert.deepEqual(
    filterUsers(sampleUsers, { query: 'Cashier' }).map((u) => u.id),
    ['u1'],
  );
  assert.deepEqual(
    filterUsers(sampleUsers, { statusFilter: 'no-access' }).map((u) => u.id),
    ['u2'],
  );
  assert.deepEqual(
    filterUsers(sampleUsers, { statusFilter: 'must-change' }).map((u) => u.id),
    ['u2'],
  );
  assert.deepEqual(
    filterUsers(sampleUsers, { statusFilter: 'inactive' }).map((u) => u.id),
    ['u3'],
  );
  assert.deepEqual(
    filterUsers(sampleUsers, { appFilter: 'drawings' }).map((u) => u.id),
    ['u1', 'u3'],
  );
  assert.deepEqual(
    filterUsers(sampleUsers, { appFilter: 'none' }).map((u) => u.id),
    ['u2'],
  );
});

test('diffAccessDraft detects order-insensitive equality, equipment validation, and revocations', () => {
  const user = sampleUsers[0];
  const initial = draftFromUser(user);
  assert.equal(diffAccessDraft(user, initial).isDirty, false);
  assert.equal(diffAccessDraft(user, initial).isValid, true);

  // Reordered equipment array is not dirty
  const reordered = { ...initial, bagEquipment: ['562-BF1', '561-BF1'] as typeof initial.bagEquipment };
  assert.equal(diffAccessDraft(user, reordered).isDirty, false);

  // Role selected with 0 equipment fails validation
  const invalidBag = { ...initial, bagEquipment: [] };
  const invalidDiff = diffAccessDraft(user, invalidBag);
  assert.equal(invalidDiff.isDirty, true);
  assert.equal(invalidDiff.isValid, false);
  assert.ok(invalidDiff.bagEquipmentError.length > 0);

  // Revoking consumables + changing drawings
  const revoked = { ...initial, consumablesRole: '' as const, drawingsRole: 'approver' as const };
  const revokedDiff = diffAccessDraft(user, revoked);
  assert.deepEqual(revokedDiff.changedApps, ['consumables', 'drawings']);
  assert.deepEqual(revokedDiff.revokedApps, ['consumables']);
  assert.equal(revokedDiff.isValid, true);
});

test('summarizeUserGrants reflects disabled app status', () => {
  const summary = summarizeUserGrants(sampleUsers[0], {
    'bag-filter': 'active',
    consumables: 'disabled',
    drawings: 'active',
  });
  assert.deepEqual(summary, [
    {
      appId: 'bag-filter',
      shortAppName: 'Bag Filter',
      roleLabel: 'Admin aplikasi',
      detail: '2 eq',
      disabled: false,
    },
    { appId: 'consumables', shortAppName: 'R22', roleLabel: 'R22 Cashier', detail: '', disabled: true },
    { appId: 'drawings', shortAppName: 'Drawing', roleLabel: 'Draft Leader', detail: '', disabled: false },
  ]);
});

test('generateTemporaryPassword meets complexity and avoids ambiguous glyphs', () => {
  for (let i = 0; i < 10; i++) {
    const pw = generateTemporaryPassword(16);
    assert.equal(pw.length, 16);
    assert.match(pw, /[A-Z]/);
    assert.match(pw, /[a-z]/);
    assert.match(pw, /[0-9]/);
    assert.match(pw, /[!@#$%&*\-_]/);
    assert.doesNotMatch(pw, /[0O1lI]/);
  }
  assert.ok(buildCredentialCopyText('Budi', 'budi@tq.co', 'Abcdef12345!').includes('budi@tq.co'));
});

test('formatAuditTarget and formatAuditDetails resolve app names, legacy Bag Filter null grants, and profile edits', () => {
  assert.equal(
    formatAuditTarget(
      { action: 'application.status_updated', targetId: 'bag-filter' },
      sampleUsers,
      sampleApps,
    ),
    'Bag Filter',
  );
  assert.equal(
    formatAuditTarget({ action: 'grant.updated', targetId: 'u2' }, sampleUsers, sampleApps),
    'Siti Rahma',
  );
  assert.equal(
    formatAuditDetails({ action: 'grant.updated', details: JSON.stringify({ grant: null }) }, sampleApps),
    'Bag Filter: akses dicabut',
  );
  assert.equal(
    formatAuditDetails(
      {
        action: 'grant.updated',
        details: JSON.stringify({
          appId: 'consumables',
          grant: { appId: 'consumables', role: 'storekeeper' },
        }),
      },
      sampleApps,
    ),
    'Consumable Room: R22 Cashier',
  );
  assert.equal(
    formatAuditDetails(
      { action: 'user.profile_updated', details: JSON.stringify({ name: 'Siti R.', position: 'Lead Tech' }) },
      sampleApps,
    ),
    'Siti R. · Lead Tech',
  );
  assert.equal(
    formatAuditDetails(
      { action: 'user.access_updated', details: JSON.stringify({ active: true, portalAdmin: false }) },
      sampleApps,
    ),
    'Status: Aktif · Admin sistem: Tidak',
  );
});

test('isYoloAdmin enforces fail-closed allowlist without wildcards', () => {
  assert.deepEqual(parseYoloAdmins(undefined), []);
  assert.deepEqual(parseYoloAdmins(''), []);
  assert.deepEqual(parseYoloAdmins('   '), []);
  assert.deepEqual(parseYoloAdmins('*'), []);
  assert.deepEqual(parseYoloAdmins('ALL'), []);
  assert.deepEqual(parseYoloAdmins('not-an-email, me@linearsaf.com , ME@LINEARSAF.COM'), [
    'me@linearsaf.com',
  ]);

  assert.equal(
    isYoloAdmin({ email: 'me@linearsaf.com', portalAdmin: true, mustChangePassword: false }, undefined),
    false,
  );
  assert.equal(
    isYoloAdmin({ email: 'me@linearsaf.com', portalAdmin: true, mustChangePassword: false }, '*'),
    false,
  );
  assert.equal(
    isYoloAdmin(
      { email: 'me@linearsaf.com', portalAdmin: true, mustChangePassword: false },
      'me@linearsaf.com',
    ),
    true,
  );
  assert.equal(
    isYoloAdmin(
      { email: ' LinearSAF@gmail.com ', portalAdmin: true, mustChangePassword: false },
      'me@linearsaf.com, linearsaf@gmail.com',
    ),
    true,
  );
  assert.equal(
    isYoloAdmin(
      { email: 'me@linearsaf.com', portalAdmin: false, mustChangePassword: false },
      'me@linearsaf.com',
    ),
    false,
  );
  assert.equal(
    isYoloAdmin(
      { email: 'me@linearsaf.com', portalAdmin: true, mustChangePassword: true },
      'me@linearsaf.com',
    ),
    false,
  );
  assert.equal(
    isYoloAdmin(
      { email: 'other@linearsaf.com', portalAdmin: true, mustChangePassword: false },
      'me@linearsaf.com',
    ),
    false,
  );
});

test('Compressed Air Supply grant: area scope draft, validation, summary, and filter', () => {
  const user: ManagedUser = {
    ...sampleUsers[1],
    id: 'u4',
    grants: [{ appId: 'compressed-air', role: 'inspector', areas: ['rmk2-process', 'rmk1-process'] }],
  };
  const initial = draftFromUser(user);
  assert.deepEqual(initial.casAreas, ['rmk1-process', 'rmk2-process']);
  assert.equal(
    diffAccessDraft(user, { ...initial, casAreas: ['rmk2-process', 'rmk1-process'] }).isDirty,
    false,
  );

  const empty = diffAccessDraft(user, { ...initial, casAreas: [] });
  assert.equal(empty.isValid, false);
  assert.ok(empty.casAreasError.length > 0);

  assert.deepEqual(diffAccessDraft(user, { ...initial, casAreas: 'all' }).changedApps, ['compressed-air']);
  assert.deepEqual(diffAccessDraft(user, { ...initial, casRole: '' }).revokedApps, ['compressed-air']);
  assert.equal(draftFromUser(sampleUsers[1]).casAreas, 'all');

  assert.equal(summarizeUserGrants(user, { 'compressed-air': 'active' })[0]?.detail, '2 area');
  assert.deepEqual(
    filterUsers([user, ...sampleUsers], { appFilter: 'compressed-air' }).map((u) => u.id),
    ['u4'],
  );
  assert.deepEqual(
    filterUsers([user, ...sampleUsers], { query: 'inspector' }).map((u) => u.id),
    ['u4'],
  );
});
