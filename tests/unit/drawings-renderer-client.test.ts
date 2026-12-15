import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FsStorage,
  parseRendererTarget,
  rendererBaseUrl,
  requestQrMatrix,
  suggestStampSlot,
  rendererEtag,
  serveRendererResponse,
  storageKey,
  warmRendererPreview,
  type RendererFile,
} from '@plant/drawings-core';
import { AppError } from '@plant/contracts';

const env = {
  DRAWINGS_RENDERER_URL: 'http://renderer.test:8080/',
  SERVICE_TOKEN: 'x'.repeat(40),
};
const pdf = Buffer.from('%PDF-1.7\n% tile viewer fixture\n%%EOF\n');
let dir: string, storage: FsStorage, file: RendererFile;
const realFetch = globalThis.fetch;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'drawings-renderer-'));
  storage = new FsStorage(dir);
  const source = join(dir, 'source.pdf');
  await writeFile(source, pdf);
  const sha256 = createHash('sha256').update(pdf).digest('hex');
  const key = storageKey(randomUUID(), 'pdf');
  await storage.put(key, source, { size: pdf.length, contentType: 'application/pdf', sha256 });
  file = { storageKey: key, size: pdf.length, sha256 };
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});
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
const tile = { kind: 'tile', page: 1, z: 3, x: 4, y: 2 } as const;
const request = (headers: Record<string, string> = {}) =>
  new Request('https://plant.test/drawings/api/revisions/x/pages/1/tile?z=3&x=4&y=2', { headers });
const webp = () =>
  new Response(Buffer.from('RIFF\0\0\0\0WEBPVP8 '), { headers: { 'content-type': 'image/webp' } });

test('base URL and target parsing validate their input', () => {
  assert.equal(rendererBaseUrl(env), 'http://renderer.test:8080');
  assert.equal(rendererBaseUrl({}), null);
  assert.equal(rendererBaseUrl({ DRAWINGS_RENDERER_URL: 'file:///etc' }), null);
  assert.equal(rendererBaseUrl({ DRAWINGS_RENDERER_URL: 'not a url' }), null);
  const params = (q: string) => new URLSearchParams(q);
  assert.deepEqual(parseRendererTarget([], params('')), { kind: 'pages' });
  assert.deepEqual(parseRendererTarget(['3', 'preview'], params('')), { kind: 'preview', page: 3 });
  assert.deepEqual(parseRendererTarget(['501', 'tile'], params('z=3&x=255&y=0')), {
    kind: 'tile',
    page: 501,
    z: 3,
    x: 255,
    y: 0,
  });
  for (const [rest, query] of [
    [['0', 'preview'], ''],
    [['65536', 'preview'], ''],
    [['1.5', 'preview'], ''],
    [['1', 'tile'], 'z=4&x=0&y=0'],
    [['1', 'tile'], 'z=0&x=256&y=0'],
    [['1', 'tile'], 'z=0&x=-1&y=0'],
    [['1', 'tile'], 'z=0&x=0'],
  ] as const)
    assert.throws(
      () => parseRendererTarget([...rest], params(query)),
      (e: unknown) => e instanceof AppError && e.status === 400,
      `${rest.join('/')}?${query}`,
    );
  assert.throws(
    () => parseRendererTarget(['1', 'thumbnail'], params('')),
    (e: unknown) => e instanceof AppError && e.status === 404,
  );
});

test('cache hit streams the sidecar image; only a versioned image URL may be reused without asking', async () => {
  const calls = stubFetch(() => webp());
  const versioned = new Request(request().url + '&v=abc');
  const response = await serveRendererResponse(versioned, file, tile, { storage, env });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/webp');
  assert.equal(response.headers.get('cache-control'), 'private, max-age=3600, no-transform');
  assert.equal(response.headers.get('x-drawing-pdf-bytes'), null);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('etag'), `"${file.sha256}-v1-p1-z3-x4-y2"`);
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    `http://renderer.test:8080/internal/documents/${file.sha256}/pages/1/tile?z=3&x=4&y=2`,
  );
  assert.equal(calls[0].headers.get('x-plant-service-token'), env.SERVICE_TOKEN);
  assert.equal((await response.arrayBuffer()).byteLength, 16);
  // The file behind a revision URL can change: without ?v= the browser must revalidate.
  const plain = await serveRendererResponse(request(), file, tile, { storage, env });
  assert.equal(plain.headers.get('cache-control'), 'private, no-cache, no-transform');
});

test('parallel cache misses share one PUT, then every request retries once', async () => {
  let stored = false;
  const calls = stubFetch(async (call) => {
    if (call.method === 'PUT') {
      await new Promise((r) => setTimeout(r, 20));
      stored = true;
      return new Response(null, { status: 201 });
    }
    return stored ? webp() : new Response('{}', { status: 404 });
  });
  const responses = await Promise.all(
    Array.from({ length: 8 }, () => serveRendererResponse(request(), file, tile, { storage, env })),
  );
  assert.deepEqual(
    responses.map((r) => r.status),
    Array(8).fill(200),
  );
  const puts = calls.filter((c) => c.method === 'PUT');
  assert.equal(puts.length, 1);
  assert.equal(puts[0].url, `http://renderer.test:8080/internal/documents/${file.sha256}`);
  assert.equal(puts[0].headers.get('content-type'), 'application/pdf');
  assert.equal(puts[0].headers.get('content-length'), String(pdf.length));
  assert.equal(puts[0].headers.get('x-plant-service-token'), env.SERVICE_TOKEN);
  assert.deepEqual(puts[0].body, pdf);
  assert.equal(calls.filter((c) => c.method === 'GET').length, 16);
});

test('matching If-None-Match answers 304 without contacting the sidecar', async () => {
  const calls = stubFetch(() => webp());
  const etag = rendererEtag(file.sha256, { kind: 'pages' });
  assert.equal(etag, `"${file.sha256}-v1-pages"`);
  const response = await serveRendererResponse(
    request({ 'if-none-match': `W/${etag}` }),
    file,
    { kind: 'pages' },
    { storage, env: {} },
  );
  assert.equal(response.status, 304);
  assert.equal(response.headers.get('cache-control'), 'private, no-cache, no-transform');
  assert.equal(response.headers.get('x-drawing-pdf-bytes'), String(pdf.length));
  assert.equal(calls.length, 0);
  assert.equal(rendererEtag(file.sha256, { kind: 'preview', page: 2 }), `"${file.sha256}-v1-p2-prev"`);
});

test('missing configuration, network errors, timeouts and 5xx become 503 RENDERER_UNAVAILABLE', async () => {
  const unavailable = (e: unknown) =>
    e instanceof AppError && e.status === 503 && e.code === 'RENDERER_UNAVAILABLE';
  stubFetch(() => webp());
  await assert.rejects(serveRendererResponse(request(), file, tile, { storage, env: {} }), unavailable);
  await assert.rejects(
    serveRendererResponse(request(), file, tile, {
      storage,
      env: { DRAWINGS_RENDERER_URL: env.DRAWINGS_RENDERER_URL },
    }),
    unavailable,
  );
  stubFetch(() => Promise.reject(new TypeError('fetch failed')));
  await assert.rejects(serveRendererResponse(request(), file, tile, { storage, env }), unavailable);
  stubFetch(() => Promise.reject(new DOMException('timed out', 'TimeoutError')));
  await assert.rejects(serveRendererResponse(request(), file, tile, { storage, env }), unavailable);
  stubFetch(() => new Response('{}', { status: 502 }));
  await assert.rejects(serveRendererResponse(request(), file, tile, { storage, env }), unavailable);
  // A failed upload after a miss is unavailable too, and is not retried forever.
  const calls = stubFetch((call) =>
    call.method === 'PUT' ? new Response(null, { status: 500 }) : new Response('{}', { status: 404 }),
  );
  await assert.rejects(serveRendererResponse(request(), file, tile, { storage, env }), unavailable);
  assert.equal(calls.filter((c) => c.method === 'PUT').length, 1);
  // Out-of-range tiles keep their 400 meaning.
  stubFetch(() => new Response('{}', { status: 400 }));
  await assert.rejects(
    serveRendererResponse(request(), file, tile, { storage, env }),
    (e: unknown) => e instanceof AppError && e.status === 400,
  );
});

test('preview warm-up runs one at a time, uploads on a miss, never throws and drops past the queue cap', async () => {
  let stored = false,
    active = 0,
    maxActive = 0;
  const calls = stubFetch(async (call) => {
    if (call.method === 'PUT') {
      stored = true;
      return new Response(null, { status: 201 });
    }
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return stored ? webp() : new Response('{}', { status: 404 });
  });
  await Promise.all(Array.from({ length: 3 }, () => warmRendererPreview(file, { storage, env })));
  assert.equal(maxActive, 1);
  assert.equal(calls.filter((c) => c.method === 'PUT').length, 1);
  assert.ok(calls.every((c) => c.method === 'PUT' || c.url.endsWith(`/${file.sha256}/pages/1/preview`)));
  // Renderer down or unconfigured: settles quietly.
  stubFetch(() => Promise.reject(new TypeError('fetch failed')));
  await warmRendererPreview(file, { storage, env });
  await warmRendererPreview(file, { storage, env: {} });
  // Past 20 queued, further warm-ups are dropped without contacting the sidecar.
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const slow = stubFetch(async () => (await gate, webp()));
  const queued = Array.from({ length: 25 }, () => warmRendererPreview(file, { storage, env }));
  release();
  await Promise.all(queued);
  assert.equal(slow.length, 20);
});

test('QR requests use the internal token and reject invalid responses or outages', async () => {
  const url = 'https://plant.test/drawings/verify/abcdefghijklmnopqrstuvwxyz012345';
  const row = '10'.repeat(10) + '1';
  const calls = stubFetch(() => Response.json({ size: 21, rows: Array(21).fill(row) }));
  const matrix = await requestQrMatrix(url, 'Q', { env });
  assert.equal(matrix.length, 21);
  assert.deepEqual(matrix[0].slice(0, 4), [true, false, true, false]);
  assert.equal(calls[0].url, 'http://renderer.test:8080/internal/qr');
  assert.equal(calls[0].headers.get('x-plant-service-token'), env.SERVICE_TOKEN);
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].body!.toString()), { data: url, ecc: 'Q' });
  const unavailable = (e: unknown) =>
    e instanceof AppError && e.status === 503 && e.code === 'RENDERER_UNAVAILABLE';
  for (const result of [
    () => Response.json({ size: 21, rows: Array(21).fill('x'.repeat(21)) }),
    () => Response.json({ size: 21, rows: [row] }),
    () => new Response('bad JSON'),
    () => new Response(null, { status: 503 }),
    () => Promise.reject(new DOMException('timed out', 'TimeoutError')),
  ]) {
    stubFetch(result);
    await assert.rejects(requestQrMatrix(url, 'M', { env }), unavailable);
  }
});

test('stamp slot retries one cache miss and returns null when unavailable', async () => {
  const slot = { x: 0.04, y: 0.82, clear: true, pageWidthPt: 1191, pageHeightPt: 842 };
  let uploaded = false;
  const calls = stubFetch((call) => {
    if (call.method === 'PUT') {
      uploaded = true;
      return new Response(null, { status: 201 });
    }
    return uploaded ? Response.json(slot) : new Response(null, { status: 404 });
  });
  assert.deepEqual(await suggestStampSlot(file, 176, 64, { storage, env }), slot);
  assert.deepEqual(
    calls.map((call) => call.method),
    ['GET', 'PUT', 'GET'],
  );
  assert.ok(calls[0].url.endsWith('/pages/1/stamp-slot?w=176&h=64'));
  assert.equal(calls[0].headers.get('x-plant-service-token'), env.SERVICE_TOKEN);
  assert.deepEqual(calls[1].body, pdf);
  stubFetch(() => Response.json({ ...slot, x: -1 }));
  assert.equal(await suggestStampSlot(file, 176, 64, { storage, env }), null);
  stubFetch(() => new Response(null, { status: 503 }));
  assert.equal(await suggestStampSlot(file, 176, 64, { storage, env }), null);
  assert.equal(await suggestStampSlot(file, 176, 64, { env: {} }), null);
});
