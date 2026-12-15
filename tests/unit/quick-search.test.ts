import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDrawingRequestSummary,
  buildDrawingSummary,
  buildMaterialSummary,
  buildStockDocumentSummary,
  formatDrawingCodes,
  highlightTextSegments,
} from '../../packages/ui/src/quick-search';

test('formatDrawingCodes prioritizes query-matching SAC codes and truncates overflow cleanly', () => {
  assert.equal(
    formatDrawingCodes('561-BF1', ['562-BF1', 'L61-BF1', 'L62-BF1'], 'L62'),
    'L62-BF1, 561-BF1, 562-BF1 +1 lainnya',
  );
  assert.equal(formatDrawingCodes('561-BF1', ['561-bf1', '562-BF1'], 'pump'), '561-BF1, 562-BF1');
});

test('buildDrawingSummary keeps SAC/HAC visible even when drawing title exists', () => {
  const summary = buildDrawingSummary(
    {
      id: 'd-1',
      number: 'DWG-001',
      title: 'P&ID Dust Collector Utama',
      hac: '561-BF1',
      otherHacs: ['562-SAC-09', '421-SAC-02'],
      disciplineName: 'Mechanical',
      releasedRevisionNo: '2',
      hasReleased: true,
    },
    '562-sac',
  );
  assert.equal(summary.label, 'DWG-001 · P&ID Dust Collector Utama');
  assert.equal(summary.detail, 'SAC/HAC: 562-SAC-09, 561-BF1, 421-SAC-02 · Mechanical · Rev 2');
});

test('buildMaterialSummary reveals SAP description, matching alias, rack, and category', () => {
  const summary = buildMaterialSummary(
    {
      id: 'm-1',
      mmid: '1000234',
      commonName: 'Bearing 6309',
      description: 'BEARING BALL DEEP GROOVE 6309-2Z SKF',
      aliases: 'laher drum, bantalan bola',
      rack: 'A2',
      category: 'Mechanical',
    },
    'laher',
  );
  assert.equal(summary.label, '1000234 · Bearing 6309');
  assert.equal(
    summary.detail,
    'BEARING BALL DEEP GROOVE 6309-2Z SKF · Alias: laher drum, bantalan bola · Rak A2 · Mechanical',
  );
});

test('buildStockDocumentSummary and buildDrawingRequestSummary surface matched context', () => {
  const doc = buildStockDocumentSummary(
    {
      id: 'doc-1',
      number: 'OUT-2026-0001',
      type: 'consume',
      hec: '561-BF1',
      requesterName: 'Budi',
      lineCount: 3,
      wo: 'WO-8891',
      reservationNo: 'RES-442',
      note: 'Ganti selenoid kompartemen 2',
    },
    'RES-442',
  );
  assert.equal(doc.label, 'OUT-2026-0001 · Consume Order · 561-BF1');
  assert.equal(doc.detail, 'Res RES-442 · WO WO-8891 · Budi · 3 item');

  const req = buildDrawingRequestSummary({
    id: 'req-1',
    number: 'DRQ-2026-0002',
    hac: '421-BF1',
    description: 'Revisi jalur ducting fan utama',
    status: 'in_progress',
  });
  assert.equal(req.label, 'DRQ-2026-0002 · 421-BF1');
  assert.equal(req.detail, 'Revisi jalur ducting fan utama · Sedang dikerjakan');
});

test('highlightTextSegments splits case-insensitively without regex lastIndex bugs', () => {
  assert.deepEqual(highlightTextSegments('SAC/HAC: 562-SAC-09 · 561-BF1', 'sac'), [
    { text: 'SAC', match: true },
    { text: '/HAC: 562-', match: false },
    { text: 'SAC', match: true },
    { text: '-09 · 561-BF1', match: false },
  ]);
  assert.deepEqual(highlightTextSegments('Only 1 char', 'a'), [{ text: 'Only 1 char', match: false }]);
});
