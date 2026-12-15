import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drawingsRoles, type TaskKind } from '@plant/contracts';
import { taskOverviewWindows } from '@plant/drawings-core';
import {
  resolveCardTone,
  taskGroups,
  taskPageCopy,
  taskRoleView,
  type TaskRole,
} from '../../apps/drawings/app/task-config';

const expectedKindsByRole: Record<TaskRole, TaskKind[]> = {
  drafter: ['rejected', 'draft', 'request_assignment'],
  leader: ['waiting_check', 'request_review', 'inactive_approver'],
  approver: ['approval_l1'],
  head: ['approval_l2'],
  admin: [
    'inactive_approver',
    'rejected',
    'approval_l2',
    'approval_l1',
    'waiting_check',
    'request_review',
    'draft',
  ],
};

test('every non-viewer role KPI set covers 100% of its possible TaskKinds without dead filters', () => {
  for (const role of Object.keys(expectedKindsByRole) as TaskRole[]) {
    const view = taskRoleView(role);
    const taskCards = view.cards.filter((c) => c.mode !== 'completed');
    const covered = new Set(taskCards.flatMap((c) => c.kinds));
    const expected = new Set(expectedKindsByRole[role]);
    assert.deepEqual([...covered].sort(), [...expected].sort(), `${role} KPI coverage`);

    for (const card of taskCards) {
      for (const kind of card.kinds) {
        assert.ok(expected.has(kind), `${role} card ${card.id} should not include impossible kind ${kind}`);
      }
    }
  }
});

test('layout and watch panel visibility follow role capabilities', () => {
  assert.equal(taskRoleView('drafter').layout, 'two-col');
  assert.equal(taskRoleView('drafter').showWatch, true);

  assert.equal(taskRoleView('admin').layout, 'two-col');
  assert.equal(taskRoleView('admin').showWatch, true);

  assert.equal(taskRoleView('leader').layout, 'no-watch');
  assert.equal(taskRoleView('leader').showWatch, false);

  assert.equal(taskRoleView('approver').layout, 'single');
  assert.equal(taskRoleView('approver').showWatch, false);

  assert.equal(taskRoleView('head').layout, 'single');
  assert.equal(taskRoleView('head').showWatch, false);
});

test('resolveCardTone elevates attention kinds and hides tone when zero', () => {
  const adminCards = taskRoleView('admin').cards;
  const ownCard = adminCards.find((c) => c.id === 'own_drafts');
  assert.ok(ownCard && ownCard.mode === 'filter');
  assert.equal(resolveCardTone(ownCard, []), undefined);
  assert.equal(resolveCardTone(ownCard, [{ kind: 'draft' }]), 'draft');
  assert.equal(resolveCardTone(ownCard, [{ kind: 'draft' }, { kind: 'rejected' }]), 'rejected');
});

test('taskGroups prioritizes obstacles first and sets status badge visibility', () => {
  assert.equal(taskGroups[0].kind, 'inactive_approver');
  assert.equal(taskGroups[0].attention, true);
  assert.equal(taskGroups[1].kind, 'rejected');
  assert.equal(taskGroups[1].attention, true);

  const byKind = new Map(taskGroups.map((g) => [g.kind, g]));
  assert.equal(byKind.get('request_review')?.showStatusBadge, true);
  assert.equal(byKind.get('rejected')?.showStatusBadge, true);
  assert.equal(byKind.get('inactive_approver')?.showStatusBadge, true);
  assert.equal(byKind.get('draft')?.showStatusBadge, false);
});

test('taskOverviewWindows clamps weekStart to monthStart across month boundaries', () => {
  // Tuesday 2026-12-01 10:00 WIB: Monday of that week is Nov 30, so effectiveWeekStart clamps to Dec 1 00:00 WIB.
  const startOfMonth = Date.parse('2026-12-01T10:00:00+07:00');
  const startWin = taskOverviewWindows(startOfMonth);
  assert.ok(startWin.weekStart < startWin.monthStart);
  assert.equal(startWin.effectiveWeekStart.getTime(), startWin.monthStart.getTime());

  // Wednesday 2026-12-16 10:00 WIB: Monday is Dec 14, inside December.
  const midMonth = Date.parse('2026-12-16T10:00:00+07:00');
  const midWin = taskOverviewWindows(midMonth);
  assert.ok(midWin.weekStart > midWin.monthStart);
  assert.equal(midWin.effectiveWeekStart.getTime(), midWin.weekStart.getTime());
});

test('taskPageCopy provides role-specific copy for all 6 roles without em dashes', () => {
  for (const role of [...drawingsRoles, null]) {
    const copy = taskPageCopy(role);
    assert.ok(copy.description.length > 0);
    assert.ok(copy.emptyTitle.length > 0);
    assert.ok(copy.emptyDescription.length > 0);
    assert.ok(!copy.description.includes('—'), `${role} description contains em dash`);
    assert.ok(!copy.emptyTitle.includes('—'), `${role} emptyTitle contains em dash`);
    assert.ok(!copy.emptyDescription.includes('—'), `${role} emptyDescription contains em dash`);
  }
  assert.equal(taskPageCopy('viewer').emptyAction, undefined);
  assert.equal(taskPageCopy('drafter').emptyAction?.href, '/drawings/new');
  assert.equal(taskPageCopy('approver').emptyAction?.href, '/drawings/library');
});

test('task UI configuration uses standardized Drawing Control terminology only', () => {
  const legacyTerms =
    /Approver L1|Approver L2|Approval L1|Final Approval|Draft Leader|\bPemeriksa\b|\bHead\b|Final Drawing|Legacy Ready|Upload Old Drawing/i;
  for (const g of taskGroups) {
    assert.doesNotMatch(g.title, legacyTerms, `taskGroups(${g.kind}).title`);
    assert.doesNotMatch(g.hint, legacyTerms, `taskGroups(${g.kind}).hint`);
  }
  for (const role of Object.keys(expectedKindsByRole) as TaskRole[]) {
    for (const card of taskRoleView(role).cards) {
      assert.doesNotMatch(card.label, legacyTerms, `taskRoleView(${role}).card(${card.id}).label`);
    }
  }
  for (const role of [...drawingsRoles, null]) {
    const copy = taskPageCopy(role);
    assert.doesNotMatch(copy.description, legacyTerms, `taskPageCopy(${role}).description`);
    assert.doesNotMatch(copy.emptyTitle, legacyTerms, `taskPageCopy(${role}).emptyTitle`);
    assert.doesNotMatch(copy.emptyDescription, legacyTerms, `taskPageCopy(${role}).emptyDescription`);
  }
});
