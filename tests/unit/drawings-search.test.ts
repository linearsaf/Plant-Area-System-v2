import test from 'node:test';
import assert from 'node:assert/strict';
import { toDrawingRequestSearchDoc, toDrawingSearchDoc } from '../../packages/drawings-core/src/search';

test('toDrawingSearchDoc derives hasReleased and hasWip accurately for standard and revising drawings', () => {
  const releasedOnly = toDrawingSearchDoc({
    id: 'd-1',
    number: 'DWG-561-001',
    title: 'Bag Filter Layout',
    hac: '561-BF1',
    otherHacs: ['561-FN1'],
    description: 'Main layout',
    disciplineId: 'disc-1',
    disciplineName: 'Mechanical',
    ownerId: 'u-1',
    ownerName: 'Budi',
    source: 'standard',
    workStatus: 'completed',
    currentRevisionId: 'r-1',
    releasedRevisionId: 'r-1',
    currentRevisionNo: 'A',
    releasedRevisionNo: 'A',
    releasedAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    voidedAt: null,
  });
  assert.equal(releasedOnly.hasReleased, true);
  assert.equal(releasedOnly.hasWip, false);
  assert.equal(releasedOnly.voided, false);
  assert.deepEqual(releasedOnly.otherHacs, ['561-FN1']);

  const revising = toDrawingSearchDoc({
    id: 'd-2',
    number: 'DWG-561-002',
    title: 'Hopper',
    hac: '561-HP1',
    otherHacs: [],
    description: '',
    disciplineId: null,
    disciplineName: null,
    ownerId: 'u-1',
    ownerName: 'Budi',
    source: 'standard',
    workStatus: 'draft',
    currentRevisionId: 'r-2',
    releasedRevisionId: 'r-1',
    currentRevisionNo: 'B',
    releasedRevisionNo: 'A',
    releasedAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-02T00:00:00Z'),
    voidedAt: null,
  });
  assert.equal(revising.hasReleased, true);
  assert.equal(revising.hasWip, true);

  const reqDoc = toDrawingRequestSearchDoc({
    id: 'req-1',
    number: 'DRQ-2026-000001',
    hac: '561-BF1',
    description: 'Need new GA',
    purpose: 'Maintenance',
    status: 'pending_review',
    requesterId: 'u-2',
    requesterName: 'Sari',
    drafterId: null,
    drafterName: null,
    updatedAt: new Date('2026-01-03T00:00:00Z'),
  });
  assert.equal(reqDoc.number, 'DRQ-2026-000001');
  assert.equal(reqDoc.updatedAtMs, Date.parse('2026-01-03T00:00:00Z'));
});
