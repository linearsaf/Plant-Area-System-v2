import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { AppError, type DocumentResult } from '@plant/contracts';
import {
  buildConsumablesPdfPayload,
  consumablesRustPdfEnabled,
  consumablesWorkerBaseUrl,
  requestConsumablesDocumentPdf,
  sanitizeConsumablesRecord,
} from '@plant/consumables-core';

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

function sampleDocument(type: 'consume' | 'return' | 'picklist' = 'picklist'): DocumentResult {
  const doc = {
    id: 'doc-1',
    number: 'R22-PL-2026-000015',
    type,
    hec: '452-BU1',
    wo: 'WO-8899',
    note: 'Ganti filter #urgent [slot-1]',
    channel: 'cashier' as const,
    requesterName: 'Budi Santoso',
    requesterNik: '12345',
    sourceRef: type === 'return' ? 'R22-CO-2026-000010' : '',
    reservationNo: type === 'picklist' ? 'RES-5501' : '',
    equipmentNo: 'EQ-99',
    functionalLocation: 'TQ1-RM1',
    costCenter: 'X0405',
    requiredDate: '2026-11-12',
    lineCount: 1,
    actorId: 'user-1',
    actorName: 'Kasir R22',
    createdAt: '2026-11-03T01:30:00.000Z',
    locationId: 'secret-loc-id',
    locationName: 'Secret Room',
  };
  const line = {
    id: 'mov-1',
    inventoryId: 'inv-1',
    materialId: 'mat-1',
    locationId: 'secret-loc-id',
    locationName: 'Secret Room',
    locationIds: ['secret-loc-id'],
    locationActive: true,
    mmid: '10002345',
    description: 'FILTER BAG NOMEX 130X2400',
    commonName: 'Bag Filter Nomex',
    unit: 'PCS',
    type: 'receipt' as const,
    quantity: '-12.500000',
    balanceAfter: '25.000000',
    packs: null,
    packSize: '12.500000',
    sapUnit: 'BOX',
    sapQuantity: '1.000000',
    reference: 'RES-5501',
    wo: 'WO-8899',
    job: '452-BU1',
    reason: '',
    actorId: 'user-1',
    actorName: 'Kasir R22',
    createdAt: '2026-11-03T01:30:00.000Z',
    documentId: 'doc-1',
    lineNo: 1,
  };
  return { document: doc, lines: [line] } as unknown as DocumentResult;
}

test('consumablesWorkerBaseUrl and CONSUMABLES_RUST_PDF kill-switch validate inputs', () => {
  assert.equal(consumablesWorkerBaseUrl(env), 'http://worker.test:8080');
  assert.equal(consumablesWorkerBaseUrl({}), null);
  assert.equal(consumablesWorkerBaseUrl({ PLANT_WORKER_URL: 'ftp://bad' }), null);

  assert.equal(consumablesRustPdfEnabled({}), true);
  assert.equal(consumablesRustPdfEnabled({ CONSUMABLES_RUST_PDF: 'on' }), true);
  assert.equal(consumablesRustPdfEnabled({ CONSUMABLES_RUST_PDF: 'off' }), false);
  assert.equal(consumablesRustPdfEnabled({ CONSUMABLES_RUST_PDF: '0' }), false);
  assert.equal(consumablesRustPdfEnabled({ CONSUMABLES_RUST_PDF: 'false' }), false);
  assert.equal(consumablesRustPdfEnabled({ CONSUMABLES_RUST_PDF: 'no' }), false);
});

test('buildConsumablesPdfPayload strips legacy location* fields and formats R22 fields accurately', () => {
  const sanitized = sanitizeConsumablesRecord({
    id: '1',
    locationId: 'drop',
    locationName: 'drop',
    nested: { locationIds: ['x'], locationActive: true, keep: 'ok' },
  });
  assert.deepEqual(sanitized, { id: '1', nested: { keep: 'ok' } });

  const payload = buildConsumablesPdfPayload(sampleDocument('picklist'));
  const serialized = JSON.stringify(payload);
  assert.ok(!serialized.includes('locationId'));
  assert.ok(!serialized.includes('locationName'));
  assert.ok(!serialized.includes('locationActive'));

  assert.equal(payload.document.number, 'R22-PL-2026-000015');
  assert.equal(payload.document.costCenterLabel, 'X0405 · TQ1-Alt Raw Mat Storage & handling');
  assert.equal(payload.lines[0].primaryName, 'Bag Filter Nomex');
  assert.equal(payload.lines[0].quantityDisplay, '12,5');
  assert.equal(payload.lines[0].sapQuantityDisplay, '1');
  assert.equal(payload.lines[0].sapUnit, 'BOX');
  assert.equal(payload.lines[0].packSizeDisplay, '12,5');
});

test('requestConsumablesDocumentPdf handles success, kill-switch, non-PDF output, and worker outages', async () => {
  const pdfBytes = Buffer.from('%PDF-1.7\n%typst fixture\n');
  const calls = stubFetch(
    () =>
      new Response(pdfBytes, {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': 'attachment; filename="R22-PL-2026-000015.pdf"',
        },
      }),
  );

  const ok = await requestConsumablesDocumentPdf(sampleDocument('picklist'), env);
  assert.deepEqual(ok.body, pdfBytes);
  assert.equal(ok.filename, 'R22-PL-2026-000015.pdf');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url, 'http://worker.test:8080/internal/pdf/consumables/document');
  assert.equal(calls[0].headers.get('x-plant-service-token'), env.SERVICE_TOKEN);

  // Kill-switch off -> 503 PDF_DISABLED without hitting network.
  const callsOff = stubFetch(() => {
    throw new Error('must not call network when disabled');
  });
  await assert.rejects(
    requestConsumablesDocumentPdf(sampleDocument('consume'), { ...env, CONSUMABLES_RUST_PDF: 'off' }),
    (e: unknown) => e instanceof AppError && e.status === 503 && e.code === 'PDF_DISABLED',
  );
  assert.equal(callsOff.length, 0);

  // Worker outage -> 503 WORKER_UNAVAILABLE.
  stubFetch(() => Promise.reject(new Error('ECONNREFUSED')));
  await assert.rejects(
    requestConsumablesDocumentPdf(sampleDocument('consume'), env),
    (e: unknown) => e instanceof AppError && e.status === 503 && e.code === 'WORKER_UNAVAILABLE',
  );

  // Non-PDF response body -> 503 WORKER_UNAVAILABLE.
  stubFetch(() => new Response('not a pdf', { status: 200 }));
  await assert.rejects(
    requestConsumablesDocumentPdf(sampleDocument('consume'), env),
    (e: unknown) => e instanceof AppError && e.status === 503 && e.code === 'WORKER_UNAVAILABLE',
  );
});
