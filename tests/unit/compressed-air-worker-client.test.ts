import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { AppError } from '@plant/contracts';
import {
  buildWorkbookBuffer,
  casRustAnalyticsEnabled,
  casRustDirectExportEnabled,
  casRustExportEnabled,
  exportDirectXlsxViaWorker,
  exportXlsxViaWorker,
  fetchPressureMarginsViaWorker,
  fetchTrendsViaWorker,
  parseExcelViaWorker,
  parsedSheetToCsv,
  plantWorkerBaseUrl,
  readLegacyCsv,
  type ExportSheetData,
  type WorkerExportPayload,
} from '@plant/compressed-air-core';

const env = {
  PLANT_WORKER_URL: 'http://worker.test:8080/',
  SERVICE_TOKEN: 'x'.repeat(40),
};
const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

type Call = { method: string; url: string; headers: Headers; body?: Buffer };
function stubFetch(handler: (call: Call) => Promise<Response> | Response) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? 'GET',
      url: String(input),
      headers: new Headers(init?.headers),
    };
    if (init?.body) call.body = Buffer.from(await new Response(init.body as BodyInit).arrayBuffer());
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return calls;
}

test('worker base URL and CAS_RUST_EXPORT kill-switch validate inputs', () => {
  assert.equal(plantWorkerBaseUrl(env), 'http://worker.test:8080');
  assert.equal(plantWorkerBaseUrl({}), null);
  assert.equal(plantWorkerBaseUrl({ PLANT_WORKER_URL: 'file:///tmp' }), null);
  assert.equal(plantWorkerBaseUrl({ PLANT_WORKER_URL: 'not a url' }), null);

  assert.equal(casRustExportEnabled({}), true);
  assert.equal(casRustExportEnabled({ CAS_RUST_EXPORT: 'on' }), true);
  assert.equal(casRustExportEnabled({ CAS_RUST_EXPORT: 'off' }), false);
  assert.equal(casRustExportEnabled({ CAS_RUST_EXPORT: 'FALSE' }), false);
  assert.equal(casRustExportEnabled({ CAS_RUST_EXPORT: '0' }), false);
  assert.equal(casRustExportEnabled({ CAS_RUST_EXPORT: 'no' }), false);
});

test('buildWorkbookBuffer delegates to plant-worker with typed UAT-44 payload when enabled', async () => {
  const workerXlsx = Buffer.from('PK\x03\x04rust-worker-xlsx');
  const calls = stubFetch(() => new Response(workerXlsx, { status: 200 }));

  const sheet: ExportSheetData = {
    headers: ['Tanggal', 'Waktu ukur', 'Aset', 'PV (bar)', 'Catatan'],
    widths: [11, 16, 12, 9, 30],
    rows: [
      [
        { kind: 'date', value: '2026-11-03' },
        { kind: 'time', value: new Date('2026-11-03T01:30:00.000Z') },
        { kind: 'string', value: 'D31-CX1' },
        { kind: 'number', value: 7.25 },
        { kind: 'string', value: "=CMD('calc')" },
      ],
    ],
  };

  const out = await buildWorkbookBuffer(sheet, [['Jenis export', { kind: 'string', value: 'Test' }]], {
    ...env,
    CAS_RUST_EXPORT: 'on',
  });
  assert.deepEqual(out, workerXlsx);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url, 'http://worker.test:8080/internal/excel/compressed-air/export');
  assert.equal(calls[0].headers.get('x-plant-service-token'), env.SERVICE_TOKEN);
  assert.equal(calls[0].headers.get('content-type'), 'application/json');

  const sent = JSON.parse(calls[0].body!.toString('utf8')) as WorkerExportPayload;
  assert.equal(sent.sheets.length, 2);
  assert.equal(sent.sheets[0].name, 'Data');
  assert.equal(sent.sheets[0].stickyRows, 1);
  assert.deepEqual(sent.sheets[0].rows[0][4], { t: 'string', v: "=CMD('calc')" });
  assert.deepEqual(sent.sheets[1].rows[0][0], { t: 'boldString', v: 'Jenis export' });
});

test('buildWorkbookBuffer falls back to write-excel-file/node on kill-switch or 503 outage', async () => {
  const sheet: ExportSheetData = {
    headers: ['Tanggal', 'Catatan'],
    widths: [11, 20],
    rows: [[{ kind: 'date', value: '2026-11-03' }, { kind: 'string', value: '=SUM(A1:A2)' }]],
  };

  const info: [string, { kind: 'string'; value: string }][] = [['Sumber', { kind: 'string', value: 'Test' }]];

  // 1. Kill-switch off -> zero fetch calls, returns local write-excel-file buffer.
  const callsOff = stubFetch(() => {
    throw new Error('should not call worker when CAS_RUST_EXPORT=off');
  });
  const localOut = await buildWorkbookBuffer(sheet, info, { ...env, CAS_RUST_EXPORT: 'off' });
  assert.equal(callsOff.length, 0);
  assert.equal(localOut.subarray(0, 4).toString('latin1'), 'PK\x03\x04');

  // 2. Worker outage (503 / network error) -> transparent fallback to local XLSX generation (even with empty info).
  const callsDown = stubFetch(() => Promise.reject(new Error('ECONNREFUSED')));
  const fallbackOut = await buildWorkbookBuffer(sheet, [], { ...env, CAS_RUST_EXPORT: 'on' });
  assert.equal(callsDown.length, 1);
  assert.equal(fallbackOut.subarray(0, 4).toString('latin1'), 'PK\x03\x04');

  // 3. Direct exportXlsxViaWorker propagates 413 cleanly without masking as 503.
  stubFetch(() =>
    new Response(JSON.stringify({ error: 'Terlalu banyak baris', code: 'PAYLOAD_TOO_LARGE' }), {
      status: 413,
      headers: { 'content-type': 'application/json' },
    }),
  );
  await assert.rejects(
    exportXlsxViaWorker({ sheets: [] }, env),
    (e: unknown) => e instanceof AppError && e.status === 413 && e.code === 'PAYLOAD_TOO_LARGE',
  );
});

test('parseExcelViaWorker and parsedSheetToCsv round-trip into readLegacyCsv cleanly', async () => {
  const calls = stubFetch(() =>
    new Response(
      JSON.stringify({
        sheetName: 'Form Responses',
        headers: ['Timestamp', 'Date', 'Kompresor', 'Status Kompressor', 'Catatan'],
        rows: [
          ['03/11/2026 08:15:30', '03/11/2026', 'D31-CX1', 'Load', 'Normal, "aman"'],
          ['', '04/11/2026', 'D31-CX2', 'Unload', '-'],
        ],
        rowCount: 2,
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ),
  );

  const parsed = await parseExcelViaWorker(Buffer.from('PK\x03\x04xlsx'), 'import-legacy.xlsx', env);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://worker.test:8080/internal/excel/parse');
  assert.equal(calls[0].headers.get('x-plant-service-token'), env.SERVICE_TOKEN);
  assert.equal(
    calls[0].headers.get('content-type'),
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );

  const csv = parsedSheetToCsv(parsed);
  const { rows } = readLegacyCsv(csv);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].date, '2026-11-03');
  assert.equal(rows[0].sec, 'D31-CX1');
  assert.equal(rows[0].status, 'load');
  assert.equal(rows[0].errors.length, 0);
  assert.equal(rows[1].date, '2026-11-04');
  assert.equal(rows[1].sec, 'D31-CX2');
  assert.equal(rows[1].status, 'unload');

  // Corrupt XLSX -> 400 IMPORT_INVALID.
  stubFetch(() =>
    new Response(JSON.stringify({ error: 'File XLSX rusak', code: 'FILE_INVALID' }), {
      status: 422,
      headers: { 'content-type': 'application/json' },
    }),
  );
  await assert.rejects(
    parseExcelViaWorker(Buffer.from('PK\x03\x04bad'), 'bad.xlsx', env),
    (e: unknown) => e instanceof AppError && e.status === 400 && e.code === 'IMPORT_INVALID',
  );

  // Worker down -> 503 WORKER_UNAVAILABLE.
  stubFetch(() => Promise.reject(new Error('timeout')));
  await assert.rejects(
    parseExcelViaWorker(Buffer.from('PK\x03\x04ok'), 'ok.xlsx', env),
    (e: unknown) => e instanceof AppError && e.status === 503 && e.code === 'WORKER_UNAVAILABLE',
  );
});

test('Phase 3.1 direct export and analytics switches & HTTP client contracts work cleanly', async () => {
  assert.equal(casRustDirectExportEnabled({}), true);
  assert.equal(casRustDirectExportEnabled({ CAS_RUST_DIRECT_EXPORT: 'off' }), false);
  assert.equal(casRustAnalyticsEnabled({}), true);
  assert.equal(casRustAnalyticsEnabled({ CAS_RUST_ANALYTICS: 'false' }), false);

  const directXlsx = Buffer.from('PK\x03\x04direct-db-xlsx');
  const exportCalls = stubFetch(() =>
    new Response(directXlsx, {
      status: 200,
      headers: {
        'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'x-plant-export-rows': '42150',
      },
    }),
  );
  const res = await exportDirectXlsxViaWorker(
    {
      kind: 'inspections',
      from: '2026-11-01',
      to: '2026-12-01',
      allowedAreas: ['rmk1-process'],
      areaId: 'rmk1-process',
      equipmentKind: 'compressor',
      equipmentId: null,
      status: null,
      metric: null,
      scope: null,
      actorName: 'Budi',
      filterSummary: 'Area RMK1 Process, Kompresor',
    },
    env,
  );
  assert.deepEqual(res.body, directXlsx);
  assert.equal(res.rows, 42150);
  assert.equal(exportCalls[0].url, 'http://worker.test:8080/internal/compressed-air/export');
  assert.equal(exportCalls[0].headers.get('x-plant-service-token'), env.SERVICE_TOKEN);

  stubFetch(() =>
    Response.json({ error: 'Melebihi 50.000 baris', code: 'PAYLOAD_TOO_LARGE' }, { status: 413 }),
  );
  await assert.rejects(
    exportDirectXlsxViaWorker(
      {
        kind: 'inspections',
        from: '2026-01-01',
        to: '2026-12-31',
        allowedAreas: ['rmk1-process'],
        areaId: null,
        equipmentKind: null,
        equipmentId: null,
        status: null,
        metric: null,
        scope: null,
        actorName: 'Budi',
        filterSummary: 'Semua',
      },
      env,
    ),
    (e: unknown) => e instanceof AppError && e.status === 413 && e.code === 'PAYLOAD_TOO_LARGE',
  );

  // 503 CAS_DB_UNAVAILABLE translates cleanly to status 503 so caller falls back.
  stubFetch(() =>
    Response.json({ error: 'DB unset', code: 'CAS_DB_UNAVAILABLE' }, { status: 503 }),
  );
  await assert.rejects(
    fetchTrendsViaWorker(
      {
        metric: 'output_c',
        scope: 'plant',
        from: '2026-12-01',
        to: '2026-12-02',
        allowedAreas: ['rmk1-process'],
        areaId: null,
        equipmentId: null,
      },
      env,
    ),
    (e: unknown) => e instanceof AppError && e.status === 503 && e.code === 'WORKER_UNAVAILABLE',
  );

  const mockMargins = {
    from: '2026-12-01',
    to: '2026-12-02',
    dates: ['2026-12-01', '2026-12-02'],
    rows: [
      {
        areaId: 'rmk1-non-process',
        label: 'RMK1 Non-Process (KILN1)',
        equipmentId: 'pv1',
        sec: 'D32-PV1',
        values: [8.3, null],
        minimum: [8.5, 8.6],
      },
    ],
  };
  const marginCalls = stubFetch(() => Response.json(mockMargins));
  const outMargins = await fetchPressureMarginsViaWorker(
    { from: '2026-12-01', to: '2026-12-02', allowedAreas: ['rmk1-non-process'] },
    env,
  );
  assert.deepEqual(outMargins, mockMargins);
  assert.equal(marginCalls[0].url, 'http://worker.test:8080/internal/compressed-air/pressure-margins');
});
