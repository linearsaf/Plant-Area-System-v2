import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canManageApplicationStatus, parseApplicationStatusAdmins } from '@plant/contracts';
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
  { id: 'drawings', name: 'Drawing Database', status: 'active' },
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
    'Status: Aktif · Admin portal: Tidak',
  );
});

test('canManageApplicationStatus restricts toggling to designated system admin emails', () => {
  assert.equal(
    canManageApplicationStatus({
      email: 'me@linearsaf.com',
      portalAdmin: true,
      mustChangePassword: false,
    }),
    true,
  );
  assert.equal(
    canManageApplicationStatus({
      email: ' LinearSAF@gmail.com ',
      portalAdmin: true,
      mustChangePassword: false,
    }),
    true,
  );
  assert.equal(
    canManageApplicationStatus({
      email: 'me@linearsaf.com',
      portalAdmin: false,
      mustChangePassword: false,
    }),
    false,
  );
  assert.equal(
    canManageApplicationStatus({
      email: 'me@linearsaf.com',
      portalAdmin: true,
      mustChangePassword: true,
    }),
    false,
  );
  assert.equal(
    canManageApplicationStatus({
      email: 'admin@example.test',
      portalAdmin: true,
      mustChangePassword: false,
    }),
    false,
  );
  assert.equal(
    canManageApplicationStatus({
      email: 'other@linearsaf.com',
      portalAdmin: true,
      mustChangePassword: false,
    }),
    false,
  );
  assert.deepEqual(parseApplicationStatusAdmins(''), ['me@linearsaf.com', 'linearsaf@gmail.com']);
  assert.equal(parseApplicationStatusAdmins('*'), 'all');
  assert.equal(parseApplicationStatusAdmins('ALL'), 'all');
  assert.equal(
    canManageApplicationStatus(
      { email: 'custom@example.test', portalAdmin: true, mustChangePassword: false },
      'a@example.test, Custom@Example.test',
    ),
    true,
  );
  assert.equal(
    canManageApplicationStatus(
      { email: 'me@linearsaf.com', portalAdmin: true, mustChangePassword: false },
      'a@example.test',
    ),
    false,
  );
  assert.equal(
    canManageApplicationStatus(
      { email: 'anyone@example.test', portalAdmin: true, mustChangePassword: false },
      '*',
    ),
    true,
  );
  assert.equal(
    canManageApplicationStatus(
      { email: 'anyone@example.test', portalAdmin: false, mustChangePassword: false },
      '*',
    ),
    false,
  );
});
