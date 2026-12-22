import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { AppError } from '@plant/contracts';
import {
  exportDirectXlsxViaWorker,
  fetchPressureMarginsViaWorker,
  fetchTrendsViaWorker,
  parseExcelViaWorker,
  parsedSheetToCsv,
  plantWorkerBaseUrl,
  readLegacyCsv,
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

test('plantWorkerBaseUrl validates HTTP(S) URLs and strips trailing slashes', () => {
  assert.equal(plantWorkerBaseUrl(env), 'http://worker.test:8080');
  assert.equal(plantWorkerBaseUrl({}), null);
  assert.equal(plantWorkerBaseUrl({ PLANT_WORKER_URL: 'file:///tmp' }), null);
  assert.equal(plantWorkerBaseUrl({ PLANT_WORKER_URL: 'not a url' }), null);
});

test('parseExcelViaWorker and parsedSheetToCsv round-trip into readLegacyCsv cleanly', async () => {
  const calls = stubFetch(
    () =>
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
  stubFetch(
    () =>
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

test('direct export and analytics HTTP client contracts work and fail closed on 503 or missing env', async () => {
  const directXlsx = Buffer.from('PK\x03\x04direct-db-xlsx');
  const exportCalls = stubFetch(
    () =>
      new Response(directXlsx, {
        status: 200,
        headers: {
          'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'x-plant-export-rows': '42150',
        },
      }),
  );
  const exportPayload = {
    kind: 'inspections' as const,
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
  };
  const res = await exportDirectXlsxViaWorker(exportPayload, env);
  assert.deepEqual(res.body, directXlsx);
  assert.equal(res.rows, 42150);
  assert.equal(exportCalls[0].url, 'http://worker.test:8080/internal/compressed-air/export');
  assert.equal(exportCalls[0].headers.get('x-plant-service-token'), env.SERVICE_TOKEN);

  stubFetch(() =>
    Response.json({ error: 'Melebihi 50.000 baris', code: 'PAYLOAD_TOO_LARGE' }, { status: 413 }),
  );
  await assert.rejects(
    exportDirectXlsxViaWorker(exportPayload, env),
    (e: unknown) => e instanceof AppError && e.status === 413 && e.code === 'PAYLOAD_TOO_LARGE',
  );

  // Unconfigured worker fails closed with 503 WORKER_UNAVAILABLE.
  await assert.rejects(
    exportDirectXlsxViaWorker(exportPayload, {}),
    (e: unknown) => e instanceof AppError && e.status === 503 && e.code === 'WORKER_UNAVAILABLE',
  );

  // 503 CAS_DB_UNAVAILABLE fails closed with 503 WORKER_UNAVAILABLE.
  stubFetch(() => Response.json({ error: 'DB unset', code: 'CAS_DB_UNAVAILABLE' }, { status: 503 }));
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
