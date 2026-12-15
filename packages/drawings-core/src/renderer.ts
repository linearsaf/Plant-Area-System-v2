// Gatekeeper for the drawings-renderer sidecar (docs/DRAWING-RUST-TILE-VIEWER-PRD.md §6).
// The caller checks revisionFile(actor, id, 'view') first; this module only talks to the sidecar.
// Sidecar outages become 503 RENDERER_UNAVAILABLE so the viewer falls back to PDF.js.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { AppError } from '@plant/contracts';
import { matchesEtag, type FileRow } from './files';
import { withStorage, type Storage } from './storage';

export type RendererFile = Pick<FileRow, 'storageKey' | 'size' | 'sha256'>;
export type RendererTarget =
  | { kind: 'pages' }
  | { kind: 'preview'; page: number }
  | { kind: 'tile'; page: number; z: number; x: number; y: number };
/** Reads DRAWINGS_RENDERER_URL and SERVICE_TOKEN; process.env by default. */
type RendererEnv = Record<string, string | undefined>;
type RendererOptions = { storage?: Storage; env?: RendererEnv };

const METADATA_TIMEOUT_MS = 15_000,
  IMAGE_TIMEOUT_MS = 10_000,
  IMAGE_OPTIMIZE_TIMEOUT_MS = 30_000;
const RENDERER_MAX_PAGE = 65_535,
  RENDERER_MAX_ZOOM = 3,
  RENDERER_MAX_TILE_INDEX = 255;

const unavailable = () =>
  AppError.technical(503, 'Renderer drawing sementara tidak tersedia.', 'RENDERER_UNAVAILABLE');

/** Base URL without trailing slash, or null when unset or not http(s). */
export function rendererBaseUrl(env: RendererEnv = process.env): string | null {
  const raw = env.DRAWINGS_RENDERER_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/** Path segments after `revisions/:id/pages` plus the query: `[]`, `[page, 'preview']`, `[page, 'tile']`. */
export function parseRendererTarget(rest: string[], params: URLSearchParams): RendererTarget {
  const int = (value: string | null | undefined, max: number, min = 0) => {
    if (!value || !/^\d{1,5}$/.test(value)) return null;
    const n = Number(value);
    return n >= min && n <= max ? n : null;
  };
  const invalid = () => AppError.technical(400, 'Parameter halaman atau tile tidak valid.');
  if (rest.length === 0) return { kind: 'pages' };
  if (rest.length !== 2 || (rest[1] !== 'preview' && rest[1] !== 'tile'))
    throw new AppError(404, 'Endpoint tidak ditemukan.');
  const page = int(rest[0], RENDERER_MAX_PAGE, 1);
  if (page === null) throw invalid();
  if (rest[1] === 'preview') return { kind: 'preview', page };
  const z = int(params.get('z'), RENDERER_MAX_ZOOM),
    x = int(params.get('x'), RENDERER_MAX_TILE_INDEX),
    y = int(params.get('y'), RENDERER_MAX_TILE_INDEX);
  if (z === null || x === null || y === null) throw invalid();
  return { kind: 'tile', page, z, x, y };
}

/** Deterministic per content + format version + parameters; a PDF never changes for one sha256. */
export function rendererEtag(sha256: string, target: RendererTarget) {
  const suffix =
    target.kind === 'pages'
      ? 'pages'
      : target.kind === 'preview'
        ? `p${target.page}-prev`
        : `p${target.page}-z${target.z}-x${target.x}-y${target.y}`;
  return `"${sha256}-v1-${suffix}"`;
}

function rendererPath(sha256: string, target: RendererTarget) {
  const base = `/internal/documents/${sha256}/pages`;
  if (target.kind === 'pages') return base;
  if (target.kind === 'preview') return `${base}/${target.page}/preview`;
  return `${base}/${target.page}/tile?z=${target.z}&x=${target.x}&y=${target.y}`;
}

type Sidecar = { base: string; token: string };
function sidecar(env: RendererEnv): Sidecar {
  const base = rendererBaseUrl(env),
    token = env.SERVICE_TOKEN;
  if (!base || !token) throw unavailable();
  return { base, token };
}

async function discard(response: Response) {
  await response.body?.cancel().catch(() => undefined);
}

async function call(url: string, init: RequestInit, timeoutMs: number) {
  try {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    return await fetch(url, { ...init, cache: 'no-store', signal });
  } catch {
    throw unavailable();
  }
}

const uploads = new Map<string, Promise<void>>();

/**
 * Streams the PDF from storage (fs or s3) to the sidecar after a cache miss. Concurrent misses for one
 * sha256 share a single PUT. The sidecar verifies the hash before keeping the file.
 */
function ensureDocumentInRenderer(
  file: RendererFile,
  storage?: Storage,
  env: RendererEnv = process.env,
): Promise<void> {
  let pending = uploads.get(file.sha256);
  if (!pending) {
    pending = uploadDocument(file, storage, sidecar(env)).finally(() => uploads.delete(file.sha256));
    uploads.set(file.sha256, pending);
  }
  return pending;
}

async function uploadDocument(file: RendererFile, storage: Storage | undefined, { base, token }: Sidecar) {
  const object = await withStorage((s) => s.get(file.storageKey), storage);
  if (object.size !== file.size) {
    await object.body.cancel().catch(() => undefined);
    throw AppError.technical(503, 'File di storage tidak sesuai catatan.', 'STORAGE_UNAVAILABLE');
  }
  let response: Response;
  try {
    response = await call(
      `${base}/internal/documents/${file.sha256}`,
      {
        method: 'PUT',
        headers: {
          'x-plant-service-token': token,
          'content-type': 'application/pdf',
          'content-length': String(file.size),
        },
        body: object.body,
        // Required by Node fetch for a streamed request body.
        duplex: 'half',
      } as RequestInit,
      METADATA_TIMEOUT_MS,
    );
  } catch (e) {
    await object.body.cancel().catch(() => undefined);
    throw e;
  }
  await discard(response);
  if (response.status !== 200 && response.status !== 201) throw unavailable();
}

export async function requestQrMatrix(
  data: string,
  ecc: 'L' | 'M' | 'Q' | 'H' = 'M',
  { env = process.env }: RendererOptions = {},
): Promise<boolean[][]> {
  const { base, token } = sidecar(env);
  const response = await call(
    `${base}/internal/qr`,
    {
      method: 'POST',
      headers: { 'x-plant-service-token': token, 'content-type': 'application/json' },
      body: JSON.stringify({ data, ecc }),
    },
    IMAGE_TIMEOUT_MS,
  );
  if (!response.ok) {
    await discard(response);
    throw unavailable();
  }
  const result = await response.json().catch(() => null);
  const { size, rows } = result ?? {};
  if (
    !Number.isInteger(size) ||
    size < 21 ||
    size > 177 ||
    !Array.isArray(rows) ||
    rows.length !== size ||
    !rows.every((row) => typeof row === 'string' && row.length === size && /^[01]+$/.test(row))
  )
    throw unavailable();
  return rows.map((row: string) => [...row].map((bit) => bit === '1'));
}

type RendererSlot = { x: number; y: number; clear: boolean; pageWidthPt: number; pageHeightPt: number };

export async function suggestStampSlot(
  file: RendererFile,
  widthPt: number,
  heightPt: number,
  { storage, env = process.env }: RendererOptions = {},
): Promise<RendererSlot | null> {
  if (!/^[0-9a-f]{64}$/.test(file.sha256)) return null;
  try {
    const { base, token } = sidecar(env);
    const url = `${base}/internal/documents/${file.sha256}/pages/1/stamp-slot?w=${widthPt}&h=${heightPt}`;
    const get = () => call(url, { headers: { 'x-plant-service-token': token } }, IMAGE_TIMEOUT_MS);
    let response = await get();
    if (response.status === 404) {
      await discard(response);
      await ensureDocumentInRenderer(file, storage, env);
      response = await get();
    }
    if (!response.ok) {
      await discard(response);
      return null;
    }
    const slot = await response.json();
    if (
      !slot ||
      typeof slot.clear !== 'boolean' ||
      ![slot.x, slot.y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1) ||
      ![slot.pageWidthPt, slot.pageHeightPt].every((n) => Number.isFinite(n) && n > 0)
    )
      return null;
    return slot;
  } catch {
    return null;
  }
}

/**
 * Answers pages metadata, a page preview or a tile. A matching If-None-Match returns 304 without
 * touching the sidecar or storage. The file behind a revision URL can change (draft replaced, resubmit,
 * issued stamp), so only a URL versioned by the client (`?v=`, a content or change marker) may be reused
 * for an hour without asking; a revoked permission takes at most that long to hide an already-seen image.
 * Unversioned URLs, `pages` included, revalidate every time.
 */
export async function serveRendererResponse(
  request: Request,
  file: RendererFile,
  target: RendererTarget,
  { storage, env = process.env }: { storage?: Storage; env?: RendererEnv } = {},
) {
  if (!/^[0-9a-f]{64}$/.test(file.sha256)) throw unavailable();
  const etag = rendererEtag(file.sha256, target);
  const headers: Record<string, string> = {
    ETag: etag,
    'Cache-Control':
      target.kind !== 'pages' && new URL(request.url).searchParams.has('v')
        ? 'private, max-age=3600, no-transform'
        : 'private, no-cache, no-transform',
    'X-Content-Type-Options': 'nosniff',
  };
  if (target.kind === 'pages') headers['X-Drawing-PDF-Bytes'] = String(file.size);
  if (matchesEtag(request.headers.get('if-none-match'), etag))
    return new Response(null, { status: 304, headers });
  const service = sidecar(env);
  const url = service.base + rendererPath(file.sha256, target),
    timeout = target.kind === 'pages' ? METADATA_TIMEOUT_MS : IMAGE_TIMEOUT_MS;
  const get = () =>
    call(url, { headers: { 'x-plant-service-token': service.token }, signal: request.signal }, timeout);
  let response = await get();
  if (response.status === 404) {
    await discard(response);
    await ensureDocumentInRenderer(file, storage, env);
    response = await get();
  }
  if (!response.ok) {
    await discard(response);
    if (response.status === 400) throw AppError.technical(400, 'Halaman atau tile di luar jangkauan.');
    if (response.status === 422) throw new AppError(422, 'PDF tidak dapat dirender.', 'FILE_INVALID');
    // 401 (token mismatch), a second 404, 413 and 5xx are operational problems of the sidecar.
    throw unavailable();
  }
  headers['Content-Type'] = target.kind === 'pages' ? 'application/json' : 'image/webp';
  const length = response.headers.get('content-length');
  if (length) headers['Content-Length'] = length;
  return new Response(response.body, { status: 200, headers });
}

const WARM_QUEUE_MAX = 20;
let warming: Promise<void> = Promise.resolve(),
  warmQueued = 0;

/**
 * Best-effort: renders page 1 into the sidecar cache so the first Library visitor gets a cached
 * thumbnail. One warm-up at a time, so the single PDFium worker keeps room for real viewers; never
 * throws. The returned promise settles when this warm-up is done (or dropped).
 */
export type OptimizedImageVariantResult = {
  width: number;
  height: number;
  size: number;
  sha256: string;
  bytes: Buffer | null;
};

export type OptimizedImageResult = {
  converted: boolean;
  mime: 'image/webp';
  main: OptimizedImageVariantResult;
  thumb: OptimizedImageVariantResult & { bytes: Buffer };
};

const SHA256_RE = /^[0-9a-f]{64}$/;

function decodeOptimizedVariant(
  raw: unknown,
  requireBytes: boolean,
): OptimizedImageVariantResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Record<string, unknown>;
  if (
    !Number.isInteger(v.width) ||
    Number(v.width) <= 0 ||
    !Number.isInteger(v.height) ||
    Number(v.height) <= 0 ||
    !Number.isInteger(v.size) ||
    Number(v.size) <= 0 ||
    typeof v.sha256 !== 'string' ||
    !SHA256_RE.test(v.sha256)
  ) {
    return null;
  }
  const width = Number(v.width),
    height = Number(v.height),
    size = Number(v.size),
    sha256 = v.sha256;
  if (v.dataBase64 === undefined || v.dataBase64 === null) {
    return requireBytes ? null : { width, height, size, sha256, bytes: null };
  }
  if (typeof v.dataBase64 !== 'string' || !v.dataBase64.length) return null;
  const bytes = Buffer.from(v.dataBase64, 'base64');
  if (bytes.length !== size) return null;
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) return null;
  return { width, height, size, sha256, bytes };
}

/**
 * Mengirim gambar mentah ke sidecar Rust untuk validasi, orientasi EXIF, resize ≤ 2560 px,
 * dan konversi WebP + thumbnail ≤ 480 px. Kegagalan operasional melempar `503 RENDERER_UNAVAILABLE`
 * agar pemanggil dapat fallback ke `sharp`.
 */
export async function optimizeImageViaRenderer(
  inputPath: string,
  size: number,
  mime: string,
  { env = process.env }: RendererOptions = {},
): Promise<OptimizedImageResult> {
  const { base, token } = sidecar(env);
  const stream = createReadStream(inputPath);
  const body = Readable.toWeb(stream) as ReadableStream<Uint8Array>;
  let response: Response;
  try {
    response = await call(
      `${base}/internal/images/optimize`,
      {
        method: 'POST',
        headers: {
          'x-plant-service-token': token,
          'content-type': mime,
          'content-length': String(size),
        },
        body,
        duplex: 'half',
      } as RequestInit,
      IMAGE_OPTIMIZE_TIMEOUT_MS,
    );
  } catch (e) {
    stream.destroy();
    throw e;
  }
  if (!response.ok) {
    const errBody = (await response.json().catch(() => null)) as {
      error?: unknown;
      code?: unknown;
    } | null;
    if (response.status === 422) {
      throw new AppError(
        422,
        typeof errBody?.error === 'string' && errBody.error.trim()
          ? errBody.error
          : 'Gambar harus JPEG, PNG atau WebP yang valid.',
        'FILE_INVALID',
      );
    }
    if (response.status === 413) {
      throw new AppError(413, 'File terlalu besar.', 'FILE_INVALID');
    }
    if (response.status === 503 && errBody?.code === 'IMAGE_BUSY') {
      throw new AppError(503, 'Server sedang memproses gambar lain. Coba lagi.', 'IMAGE_BUSY');
    }
    throw unavailable();
  }
  const result = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!result || typeof result.converted !== 'boolean' || result.mime !== 'image/webp') {
    throw unavailable();
  }
  const main = decodeOptimizedVariant(result.main, result.converted);
  const thumb = decodeOptimizedVariant(result.thumb, true);
  if (!main || !thumb || !thumb.bytes) {
    throw unavailable();
  }
  return {
    converted: result.converted,
    mime: 'image/webp',
    main,
    thumb: { ...thumb, bytes: thumb.bytes },
  };
}

export function warmRendererPreview(
  file: RendererFile,
  options: { storage?: Storage; env?: RendererEnv } = {},
): Promise<void> {
  // shortcut: drops warm-ups past 20 queued (bulk imports); warm a large import with a dedicated script.
  if (warmQueued >= WARM_QUEUE_MAX) return Promise.resolve();
  warmQueued++;
  warming = warming
    .then(() =>
      serveRendererResponse(new Request('http://warm.invalid/'), file, { kind: 'preview', page: 1 }, options),
    )
    // The sidecar caches the image before answering; the bytes are not needed here.
    .then((response) => response.body?.cancel())
    .catch(() => undefined)
    .finally(() => void warmQueued--);
  return warming;
}
