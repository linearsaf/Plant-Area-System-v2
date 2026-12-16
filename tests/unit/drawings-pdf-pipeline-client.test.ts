import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from '@cantoo/pdf-lib';
import { AppError } from '@plant/contracts';
import {
  processPdf,
  processPdfViaRenderer,
  rustPdfPipelineEnabled,
  stampPdfViaRenderer,
} from '@plant/drawings-core';

const env = {
  DRAWINGS_RENDERER_URL: 'http://renderer.test:8080/',
  SERVICE_TOKEN: 'x'.repeat(40),
  DRAWINGS_RUST_PDF_PIPELINE: 'on',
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

test('rustPdfPipelineEnabled validates kill-switch values', () => {
  assert.equal(rustPdfPipelineEnabled({}), true);
  assert.equal(rustPdfPipelineEnabled({ DRAWINGS_RUST_PDF_PIPELINE: 'on' }), true);
  assert.equal(rustPdfPipelineEnabled({ DRAWINGS_RUST_PDF_PIPELINE: 'off' }), false);
  assert.throws(() => rustPdfPipelineEnabled({ DRAWINGS_RUST_PDF_PIPELINE: 'invalid' }));
});

test('processPdf offloads to renderer and falls back safely on kill-switch or 503', async () => {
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

    // 2. 204 No Content keeps original file.
    stubFetch(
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
    const kept = await processPdf(input, { compress: true, env });
    assert.equal(kept.compressed, false);
    assert.equal(kept.file.path, inputPath);

    // 3. 422 FILE_INVALID propagates without fallback.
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

    // 4. 503 PDF_PIPELINE_FALLBACK or kill-switch off falls back seamlessly to local Node validator.
    const callsOff = stubFetch(() => {
      throw new Error('must not call renderer when off');
    });
    const fallbackOff = await processPdf(input, {
      compress: false,
      env: { ...env, DRAWINGS_RUST_PDF_PIPELINE: 'off' },
    });
    assert.equal(callsOff.length, 0);
    assert.equal(fallbackOff.pageCount, 1);

    stubFetch(() =>
      new Response(JSON.stringify({ error: 'fallback', code: 'PDF_PIPELINE_FALLBACK' }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const fallback503 = await processPdf(input, { compress: false, env });
    assert.equal(fallback503.pageCount, 1);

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
