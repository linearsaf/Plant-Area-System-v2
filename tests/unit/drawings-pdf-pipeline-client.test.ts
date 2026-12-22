import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from '@cantoo/pdf-lib';
import { AppError } from '@plant/contracts';
import {
  pdfCompressionEnabled,
  processPdf,
  processPdfViaRenderer,
  stampPdfViaRenderer,
  validatePdf,
} from '@plant/drawings-core';

const env = {
  DRAWINGS_RENDERER_URL: 'http://renderer.test:8080/',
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
    if (init?.body) call.body = Buffer.from(await new Response(init.body as ReadableStream).arrayBuffer());
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return calls;
}

async function createSimplePdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([842, 595]);
  return Buffer.from(await doc.save());
}

test('pdfCompressionEnabled reads DRAWINGS_PDF_COMPRESSION and rejects invalid values', () => {
  assert.equal(pdfCompressionEnabled({}), true);
  assert.equal(pdfCompressionEnabled({ DRAWINGS_PDF_COMPRESSION: 'on' }), true);
  assert.equal(pdfCompressionEnabled({ DRAWINGS_PDF_COMPRESSION: 'OFF' }), false);
  assert.throws(() => pdfCompressionEnabled({ DRAWINGS_PDF_COMPRESSION: 'maybe' }));
});

test('processPdf and validatePdf offload to renderer and fail closed on 503 or unconfigured env', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'drawings-pdf-pipe-'));
  try {
    const srcBytes = await createSimplePdf();
    const srcSha = createHash('sha256').update(srcBytes).digest('hex');
    const inputPath = join(dir, 'source.pdf');
    await writeFile(inputPath, srcBytes);
    const input = { path: inputPath, size: srcBytes.length, sha256: srcSha };

    // 1. 200 OK compressed PDF from Rust writes .rust.pdf and returns sha256 + compressed: true.
    const compressedBytes = await createSimplePdf();
    const compSha = createHash('sha256').update(compressedBytes).digest('hex');
    const calls = stubFetch(
      () =>
        new Response(new Uint8Array(compressedBytes), {
          status: 200,
          headers: {
            'content-type': 'application/pdf',
            'x-plant-page-count': '1',
            'x-plant-pdf-compressed': 'true',
            'x-plant-pdf-sha256': compSha,
            'x-plant-page1-width-pt': '842.000',
            'x-plant-page1-height-pt': '595.000',
          },
        }),
    );
    const compressed = await processPdf(input, { compress: true, env });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'http://renderer.test:8080/internal/pdf/process?compress=true');
    assert.equal(compressed.compressed, true);
    assert.equal(compressed.pageCount, 1);
    assert.equal(compressed.file.sha256, compSha);
    assert.equal(compressed.file.path, inputPath + '.rust.pdf');
    assert.deepEqual(await readFile(compressed.file.path), compressedBytes);

    // 2. 204 No Content keeps original file; DRAWINGS_PDF_COMPRESSION=off sends compress=false.
    const keptCalls = stubFetch(
      () =>
        new Response(null, {
          status: 204,
          headers: {
            'x-plant-page-count': '1',
            'x-plant-pdf-compressed': 'false',
            'x-plant-pdf-sha256': srcSha,
            'x-plant-page1-width-pt': '842.000',
            'x-plant-page1-height-pt': '595.000',
          },
        }),
    );
    const kept = await processPdf(input, {
      compress: true,
      env: { ...env, DRAWINGS_PDF_COMPRESSION: 'off' },
    });
    assert.equal(keptCalls[0].url, 'http://renderer.test:8080/internal/pdf/process?compress=false');
    assert.equal(kept.compressed, false);
    assert.equal(kept.file.path, inputPath);

    // 3. validatePdf delegates with compress=false and returns pageCount.
    const valRes = await validatePdf(inputPath, { env });
    assert.deepEqual(valRes, { pageCount: 1 });

    // 4. 422 FILE_INVALID propagates cleanly.
    stubFetch(
      () =>
        new Response(JSON.stringify({ error: 'PDF terenkripsi', code: 'FILE_INVALID' }), {
          status: 422,
          headers: { 'content-type': 'application/json' },
        }),
    );
    await assert.rejects(
      processPdf(input, { compress: true, env }),
      (e: unknown) => e instanceof AppError && e.status === 422 && e.code === 'FILE_INVALID',
    );

    // 5. 503 outage or unconfigured sidecar fails closed with 503 RENDERER_UNAVAILABLE (no Node fallback).
    stubFetch(
      () =>
        new Response(JSON.stringify({ error: 'Sibuk', code: 'PDF_PIPELINE_BUSY' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        }),
    );
    await assert.rejects(
      processPdf(input, { compress: false, env }),
      (e: unknown) => e instanceof AppError && e.status === 503 && e.code === 'RENDERER_UNAVAILABLE',
    );
    await assert.rejects(
      processPdf(input, { compress: false, env: {} }),
      (e: unknown) => e instanceof AppError && e.status === 503 && e.code === 'RENDERER_UNAVAILABLE',
    );
    await assert.rejects(
      processPdfViaRenderer(inputPath, srcBytes.length, { env }),
      (e: unknown) => e instanceof AppError && e.status === 503,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('stampPdfViaRenderer sends X-Plant-Stamp-Meta and validates cached PDF response', async () => {
  const srcBytes = await createSimplePdf();
  const stampedBytes = await createSimplePdf();
  const stampedSha = createHash('sha256').update(stampedBytes).digest('hex');

  const calls = stubFetch(
    () =>
      new Response(new Uint8Array(stampedBytes), {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'x-plant-pdf-sha256': stampedSha,
          'x-plant-page-count': '1',
          'x-plant-stamp-x': '0.025000',
          'x-plant-stamp-y': '0.880000',
          'x-plant-stamp-scale': 'md',
          'x-plant-pdf-cached': '1',
        },
      }),
  );

  const res = await stampPdfViaRenderer(
    srcBytes,
    {
      approvedBy: 'Engineer Satu',
      approvedAt: '2026-12-16T00:15:00.000Z',
      revisionNo: 'A',
      verifyUrl: 'https://tq-cmms.test/drawings/verify/abc',
      placement: { x: 0.025, y: 0.88, scale: 'md' },
      compress: true,
    },
    { env },
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://renderer.test:8080/internal/pdf/stamp');
  assert.equal(calls[0].headers.get('x-plant-service-token'), env.SERVICE_TOKEN);
  const metaHeader = calls[0].headers.get('x-plant-stamp-meta')!;
  const decodedMeta = JSON.parse(Buffer.from(metaHeader, 'base64url').toString('utf8'));
  assert.equal(decodedMeta.revisionNo, 'A');
  assert.equal(res.sha256, stampedSha);
  assert.equal(res.cached, true);
  assert.deepEqual(res.placement, { x: 0.025, y: 0.88, scale: 'md' });
});
