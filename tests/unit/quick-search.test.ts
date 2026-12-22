import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDrawingRequestSummary,
  buildDrawingSummary,
  buildMaterialSummary,
  buildStockDocumentSummary,
  dedupeQuickSearchItems,
  formatDrawingCodes,
  highlightTextSegments,
  parseQuickSearchPrefix,
  quickSearchScope,
  quickSearchTips,
  sortQuickSearchResults,
  splitQuickSearchLabel,
} from '../../packages/ui/src/quick-search';

test('quick search prioritizes data categories and preserves the relevance order within each category', () => {
  const results = [
    { group: 'Halaman', label: 'Beranda' },
    { group: 'Penggantian bag', label: 'WO-123' },
    { group: 'Material', label: 'MMID-1' },
    { group: 'Drawing Request', label: 'DRQ-1' },
    { group: 'Drawing', label: 'DWG-2' },
    { group: 'Equipment', label: 'L61-BF1' },
    { group: 'Transaksi material', label: 'OUT-1' },
    { group: 'Aset udara tekan', label: 'CP-1' },
    { group: 'Drawing', label: 'DWG-1' },
    { group: 'Drawing', label: 'Lihat semua' },
    { group: 'Compressed Air Supply', label: 'Daily Inspection' },
    { group: 'Consumable Room', label: 'Cari material' },
    { group: 'Drawing Control', label: 'Drawing Library' },
    { group: 'Kategori baru', label: 'Lainnya' },
  ];
  assert.deepEqual(
    sortQuickSearchResults(results).map((item) => item.label),
    [
      'DWG-2',
      'DWG-1',
      'Lihat semua',
      'MMID-1',
      'L61-BF1',
      'CP-1',
      'DRQ-1',
      'OUT-1',
      'WO-123',
      'Beranda',
      'Drawing Library',
      'Cari material',
      'Daily Inspection',
      'Lainnya',
    ],
  );
  assert.equal(results[0].group, 'Halaman');
});

test('quick search describes only the categories permitted by the current grants', () => {
  const full = quickSearchScope({ drawings: true, materials: true, equipment: true });
  assert.equal(full.placeholder, 'Cari drawing, MMID material, kode equipment, atau halaman…');
  assert.equal(full.mobilePlaceholder, 'Cari drawing, MMID, aset…');
  assert.equal(
    full.description,
    'Nomor atau judul drawing, SAC/HAC, MMID material, kode equipment, atau nama halaman',
  );

  const bag = quickSearchScope({ drawings: false, materials: false, equipment: true });
  assert.equal(bag.placeholder, 'Cari kode equipment atau halaman…');
  assert.equal(bag.mobilePlaceholder, 'Cari equipment, halaman…');
  assert.equal(bag.description, 'Kode equipment atau nama halaman');

  const drawing = quickSearchScope({ drawings: true, materials: false, equipment: false });
  assert.match(drawing.placeholder, /nomor drawing.*HAC.*halaman/);
  assert.doesNotMatch(drawing.description, /MMID|equipment/);

  const air = quickSearchScope({ drawings: false, materials: false, equipment: false, compressedAir: true });
  assert.equal(air.placeholder, 'Cari kode SEC atau halaman…');
  assert.equal(air.description, 'Kode SEC atau nama halaman');
  assert.equal(air.mobilePlaceholder, 'Cari SEC, halaman…');

  const material = quickSearchScope({ drawings: false, materials: true, equipment: false });
  assert.equal(material.placeholder, 'Cari MMID material atau halaman…');
  assert.equal(material.description, 'MMID material atau nama halaman');

  const pages = quickSearchScope({ drawings: false, materials: false, equipment: false });
  assert.equal(pages.placeholder, 'Cari halaman…');
  assert.equal(pages.description, 'Nama halaman');
});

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

test('buildMaterialSummary removes internal prefixes and avoids redundant technical descriptions', () => {
  const material = {
    id: 'm-361',
    mmid: '305000232568',
    commonName: 'Komponen/material: BUSH;P/N: 361 4400;IKA C2000',
    description: 'bush;P/N: 361 4400;IKA C2000',
    category: 'Spare Part & Maintenance',
    rack: 'A2',
  };
  const expected = {
    label: '305000232568 · BUSH;P/N: 361 4400;IKA C2000',
    detail: 'Spare Part & Maintenance',
  };
  assert.deepEqual(buildMaterialSummary(material, '361'), expected);
  assert.deepEqual(
    buildMaterialSummary(
      { ...material, commonName: null, description: 'Komponen / material: BUSH;P/N: 361 4400;IKA C2000' },
      '361',
    ),
    expected,
  );
  assert.deepEqual(
    buildMaterialSummary(
      {
        ...material,
        commonName: 'Pelat',
        description: 'Komponen/material: PLATE;BASE;AS DWG FOR 361/362-RM1',
      },
      '361',
    ),
    {
      label: '305000232568 · Pelat',
      detail: 'PLATE;BASE;AS DWG FOR 361/362-RM1 · Rak A2 · Spare Part & Maintenance',
    },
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

test('quickSearchTips filters and adapts descriptions strictly by RBAC access', () => {
  const full = quickSearchTips({
    drawings: true,
    requests: true,
    materials: true,
    equipment: true,
    compressedAir: true,
  });
  assert.deepEqual(
    full.map((t) => t.prefix),
    ['drawing:', 'request:', 'material:', 'equipment:', 'halaman:'],
  );
  assert.equal(full[3].description, 'Cari unit Bag Filter atau area Compressed Air');
  assert.equal(full[3].icon, 'bagFilter');

  const drawingNoReq = quickSearchTips({
    drawings: true,
    requests: false,
    materials: false,
    equipment: false,
  });
  assert.deepEqual(
    drawingNoReq.map((t) => t.prefix),
    ['drawing:', 'halaman:'],
  );

  const drawingsAll = quickSearchTips({
    drawings: true,
    materials: false,
    equipment: false,
  });
  assert.deepEqual(
    drawingsAll.map((t) => t.prefix),
    ['drawing:', 'request:', 'halaman:'],
  );

  const consumablesOnly = quickSearchTips({
    drawings: false,
    materials: true,
    equipment: false,
  });
  assert.deepEqual(
    consumablesOnly.map((t) => t.prefix),
    ['material:', 'halaman:'],
  );

  const bagOnly = quickSearchTips({
    drawings: false,
    materials: false,
    equipment: true,
  });
  assert.deepEqual(
    bagOnly.map((t) => t.prefix),
    ['equipment:', 'halaman:'],
  );
  assert.equal(bagOnly[0].description, 'Cari unit Bag Filter');
  assert.equal(bagOnly[0].icon, 'bagFilter');

  const casOnly = quickSearchTips({
    drawings: false,
    materials: false,
    equipment: false,
    compressedAir: true,
  });
  assert.deepEqual(
    casOnly.map((t) => t.prefix),
    ['equipment:', 'halaman:'],
  );
  assert.equal(casOnly[0].description, 'Cari area atau aset Compressed Air');
  assert.equal(casOnly[0].icon, 'air');

  const zero = quickSearchTips({
    drawings: false,
    materials: false,
    equipment: false,
  });
  assert.deepEqual(
    zero.map((t) => t.prefix),
    ['halaman:'],
  );
});

test('parseQuickSearchPrefix converts allowed prefixes/aliases only after trailing space', () => {
  const full = quickSearchTips({
    drawings: true,
    requests: true,
    materials: true,
    equipment: true,
    compressedAir: true,
  });

  // Requires trailing space
  assert.equal(parseQuickSearchPrefix('dwg:', full), null);
  assert.equal(parseQuickSearchPrefix('mat:bearing', full), null);
  assert.equal(parseQuickSearchPrefix('unknown: foo', full), null);

  // Primary prefixes and aliases (case-insensitive)
  assert.equal(parseQuickSearchPrefix('drawing: ', full)?.scope.id, 'drawing');
  assert.equal(parseQuickSearchPrefix('drawing: ', full)?.rest, '');
  assert.equal(parseQuickSearchPrefix('DWG: 561-BF1', full)?.scope.id, 'drawing');
  assert.equal(parseQuickSearchPrefix('DWG: 561-BF1', full)?.rest, '561-BF1');
  assert.equal(parseQuickSearchPrefix('drq: DRQ-2026', full)?.scope.id, 'request');
  assert.equal(parseQuickSearchPrefix('mat: bearing', full)?.scope.id, 'material');
  assert.equal(parseQuickSearchPrefix('mmid: 1000234', full)?.scope.id, 'material');
  assert.equal(parseQuickSearchPrefix('eq: L61', full)?.scope.id, 'equipment');
  assert.equal(parseQuickSearchPrefix('page: profil', full)?.scope.id, 'page');
  assert.equal(parseQuickSearchPrefix('halaman: ', full)?.scope.id, 'page');

  // Strict RBAC enforcement: unauthorized prefixes stay plain text
  const bagOnly = quickSearchTips({
    drawings: false,
    materials: false,
    equipment: true,
  });
  assert.equal(parseQuickSearchPrefix('dwg: 561-BF1', bagOnly), null);
  assert.equal(parseQuickSearchPrefix('drq: ', bagOnly), null);
  assert.equal(parseQuickSearchPrefix('mat: bearing', bagOnly), null);
  assert.equal(parseQuickSearchPrefix('mmid: 1000234', bagOnly), null);
  assert.equal(parseQuickSearchPrefix('eq: L61', bagOnly)?.scope.id, 'equipment');
  assert.equal(parseQuickSearchPrefix('halaman: profil', bagOnly)?.scope.id, 'page');
});

test('splitQuickSearchLabel only splits code when label starts with it', () => {
  assert.deepEqual(splitQuickSearchLabel('DWG-001 · Pump', 'DWG-001'), {
    code: 'DWG-001',
    rest: ' · Pump',
  });
  assert.deepEqual(splitQuickSearchLabel('Jetty Proses', 'D38'), {
    code: null,
    rest: 'Jetty Proses',
  });
  assert.deepEqual(splitQuickSearchLabel('RMK1 Process', 'D31'), {
    code: null,
    rest: 'RMK1 Process',
  });
  assert.deepEqual(splitQuickSearchLabel('Profil saya'), {
    code: null,
    rest: 'Profil saya',
  });
});

test('dedupeQuickSearchItems preserves distinct assets sharing an area href and drops exact duplicates', () => {
  const items = [
    { group: 'Aset udara tekan', href: '/compressed-air/inspection/rmk1-process', label: 'D31-CX01' },
    { group: 'Aset udara tekan', href: '/compressed-air/inspection/rmk1-process', label: 'D31-CX02' },
    { group: 'Aset udara tekan', href: '/compressed-air/inspection/rmk1-process', label: 'D31-CX01' },
    { group: 'Equipment', href: '/bag-filter/equipment/561-bf1', label: '561-BF1' },
  ];
  assert.deepEqual(
    dedupeQuickSearchItems(items).map((item) => item.label),
    ['D31-CX01', 'D31-CX02', '561-BF1'],
  );
});
