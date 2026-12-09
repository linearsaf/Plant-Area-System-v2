import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { casAreas } from '@plant/contracts';
import { planLegacyImport, readLegacyCsv, type LegacyContext } from '@plant/compressed-air-core';

// Fixture sintetis yang meniru export Google Sheets lama (header U+FFFD, `-` kosong, kolom [Baris 1]).
const csv = readFileSync(new URL('../fixtures/cas-legacy-sample.csv', import.meta.url), 'utf8');
const units = casAreas.flatMap((a) =>
  [
    ...a.compressors.map((sec) => ({ sec, kind: 'compressor' })),
    ...a.dryers.map((sec) => ({ sec, kind: 'dryer' })),
    { sec: a.vessel, kind: 'vessel' },
  ].map((u) => ({
    ...u,
    id: u.sec,
    displaySec: u.sec,
    areaId: a.id,
    effectiveFrom: '2020-01-01',
    retiredOn: null,
  })),
);
const link = (cx: string, ay: string) => ({
  compressorId: cx,
  dryerId: ay,
  effectiveFrom: '2020-01-01',
  endedOn: null,
});
const context = (over: Partial<LegacyContext> = {}): LegacyContext => ({
  today: '2026-12-09',
  units,
  links: [link('D31-CX1', 'D31-AY1'), link('D31-CX2', 'D31-AY2')],
  sessions: [],
  events: [],
  ...over,
});
const plan = (over: Partial<LegacyContext> = {}) => planLegacyImport(readLegacyCsv(csv).rows, context(over));
const row = (p: ReturnType<typeof plan>, no: number) => p.rows.find((r) => r.rowNo === no)!;

test('readLegacyCsv memetakan header rusak, tanda "-", koma desimal dan jam yang tidak tercatat', () => {
  const { rows, unknownColumns } = readLegacyCsv(csv);
  assert.equal(rows.length, 15);
  assert.deepEqual(unknownColumns, []);
  const [first, second] = rows;
  assert.equal(first.rowNo, 2);
  assert.equal(first.date, '2026-11-03');
  assert.equal(first.measuredAt?.toISOString(), '2026-11-03T01:15:00.000Z');
  assert.deepEqual(first.compressor, {
    elementOutletC: '88',
    outputC: '95',
    runningHours: '1000',
    condensate: 'normal',
  });
  assert.deepEqual(first.lines[1], { flow: '1200', rawMill: 'run', coolingTower: 'stop' });
  assert.deepEqual(first.pressures, { 'D31-PV1': '7.1' });
  // Timestamp hari berikutnya: jam diperkirakan 12.00 WIB.
  assert.equal(second.measuredAt?.toISOString(), '2026-11-03T05:00:00.000Z');
  assert.match(second.warnings.join(), /Jam tidak tercatat/);
  assert.equal(second.compressor.outputC, null);
  assert.equal(second.breakdown.action, 'Ganti kontaktor, cek "overload"');
  const eighth = rows.find((r) => r.rowNo === 8)!;
  assert.deepEqual(eighth.dryer, { status: 'load', pdpC: '-100', inletC: null, outletC: '36' });
  assert.match(eighth.warnings.join(), /Pipa inlet "450"/);
  assert.deepEqual(eighth.pressures, { 'D31-PV1': '7' });
  assert.match(rows.find((r) => r.rowNo === 15)!.errors.join(), /Status kompresor "Rusak"/);
  assert.match(rows.find((r) => r.rowNo === 16)!.errors.join(), /dd\/mm\/yyyy/);
});

test('readLegacyCsv menolak file tanpa kolom wajib atau tanpa baris', () => {
  assert.throws(() => readLegacyCsv('Date,Kompresor\n01/11/2026,D31-CX1\n'), /Status Kompressor/);
  assert.throws(() => readLegacyCsv('Date,Kompresor,Status Kompressor\n'), /tidak berisi baris/);
  assert.throws(() => readLegacyCsv('Date,Kompresor,Status Kompressor\n"01/11/2026,D31-CX1,Load\n'), /kutip/);
});

test('planLegacyImport: karantina, gabung identik, dryer lewat relasi, run breakdown dan rekonsiliasi', () => {
  const p = plan();
  assert.deepEqual(p.summary, {
    rows: 15,
    ready: 5,
    warning: 4,
    quarantined: 5,
    merged: 1,
    sessions: 7,
    readings: 19,
    events: 3,
    openEvents: 1,
  });
  // Tag di luar master, nilai ganda berbeda, status tak dikenal, tanggal rusak.
  for (const no of [4, 10, 11, 15, 16]) assert.equal(row(p, no).disposition, 'quarantined', `baris ${no}`);
  assert.match(row(p, 4).issues.join(), /D37-CX4 tidak ada di master/);
  assert.match(row(p, 10).issues.join(), /2 kali pada tanggal ini/);
  assert.equal(row(p, 6).disposition, 'merged');
  // Dryer tanpa relasi: bagian kompresor tetap masuk.
  assert.equal(row(p, 14).disposition, 'warning');
  assert.ok(p.quarantine.some((q) => q.part === 'dryer' && q.rowNos[0] === 14));
  // Tekanan PV berbeda antar-baris tidak diimpor; PV dari baris yang tagnya dikarantina tetap dipakai.
  assert.ok(p.quarantine.some((q) => q.part === 'pv' && q.sec === 'D33-PV1'));
  const fmd2 = p.sessions.find((s) => s.key === 'fmd2-process|2026-11-03')!;
  assert.deepEqual(
    fmd2.readings.map((r) => [r.kind, r.pressureBar]),
    [['vessel', '7']],
  );
  const rmk1 = p.sessions.find((s) => s.key === 'rmk1-process|2026-11-03')!;
  assert.deepEqual([rmk1.rawMill, rmk1.coolingTower, rmk1.flow], ['run', 'stop', '1200']);
  assert.deepEqual(
    rmk1.readings.map((r) => r.equipmentId),
    ['D31-CX1', 'D31-AY1', 'D31-CX2', 'D31-AY2', 'D31-PV1'],
  );
  assert.equal(rmk1.measuredAt.toISOString(), '2026-11-03T01:15:00.000Z');
  const rmk2 = p.sessions.find((s) => s.key === 'rmk2-process|2026-11-03')!;
  assert.deepEqual([rmk2.rawMill, rmk2.coolingTower, rmk2.flow], ['stop', 'run', '900']);
  // Breakdown: run tertutup (perkiraan) untuk CX2 dan dryer AY2, run terbuka untuk CX1.
  const [cx2, ay2, cx1] = ['D31-CX2', 'D31-AY2', 'D31-CX1'].map((id) =>
    p.runs.find((r) => r.equipmentId === id)!,
  );
  assert.equal(cx2.startedAt.toISOString(), '2026-11-03T05:00:00.000Z');
  assert.equal(cx2.endedAt?.toISOString(), '2026-11-17T01:00:00.000Z');
  assert.deepEqual(
    [cx2.reason, cx2.pic, cx2.closed],
    ['Motor trip', 'Electrical', 'rmk1-process|2026-11-17'],
  );
  assert.ok(ay2.endedAt);
  assert.deepEqual([cx1.endedAt, cx1.reason, cx1.pic], [null, 'Tidak tercatat (impor)', 'Mechanical']);
  // Bacaan breakdown hanya menyimpan running hours dan condensate.
  const cx2Reading = rmk1.readings.find((r) => r.equipmentId === 'D31-CX2')!;
  assert.deepEqual(
    [cx2Reading.status, cx2Reading.runningHours, cx2Reading.outputC],
    ['breakdown', '2000', null],
  );
  assert.equal(cx2Reading.run, p.runs.indexOf(cx2));
  assert.deepEqual(
    p.reconciliation.map((r) => [r.date, r.rows, r.readings, r.pv, r.events, r.quarantined]),
    [
      ['2026-11-03', 6, 6, 4, 2, 1],
      ['2026-11-10', 4, 4, 1, 0, 2],
      ['2026-11-17', 4, 4, 0, 1, 1],
    ],
  );
});

test('planLegacyImport tidak menimpa data live', () => {
  const p = plan({
    sessions: [
      { areaId: 'rmk1-non-process', date: '2026-11-03' },
      { areaId: 'rmk1-process', date: '2026-11-20' },
    ],
    events: [
      {
        equipmentId: 'D31-CX2',
        startedAt: new Date('2026-11-05T00:00:00Z'),
        endedAt: new Date('2026-11-06T00:00:00Z'),
      },
    ],
  });
  assert.equal(row(p, 7).disposition, 'quarantined');
  assert.ok(!p.sessions.some((s) => s.areaId === 'rmk1-non-process'));
  assert.ok(p.quarantine.some((q) => q.part === 'pv' && q.sec === 'D32-PV1'));
  // Run CX2 bertabrakan dengan event live; run CX1 masih terbuka padahal ada inspeksi live sesudahnya.
  assert.match(row(p, 3).issues.join(), /bertabrakan/);
  assert.match(row(p, 13).issues.join(), /inspeksi live sesudahnya/);
  assert.deepEqual(
    p.runs.map((r) => r.equipmentId),
    ['D31-AY2'],
  );
  assert.ok(
    !p.sessions
      .flatMap((s) => s.readings)
      .some((r) => r.equipmentId === 'D31-CX2' && r.status === 'breakdown'),
  );
});

test('planLegacyImport menolak tanggal yang belum berjalan', () => {
  const p = plan({ today: '2026-11-10' });
  assert.match(row(p, 12).issues.join(), /belum berjalan/);
  assert.equal(p.reconciliation.at(-1)!.quarantined, 4);
  const [future] = readLegacyCsv(csv).rows;
  const futurePlan = planLegacyImport([future], context({ today: '2026-11-02' }));
  assert.equal(futurePlan.rows[0].disposition, 'quarantined');
  assert.deepEqual(futurePlan.sessions, []);
  assert.equal(futurePlan.reconciliation[0].pv, 0);
});
