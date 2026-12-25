import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { AppError, passwordChangePath, safeReturnTo, type Identity } from '@plant/contracts';

export function failure(error: unknown) {
  if (error instanceof AppError && error.technical) {
    const requestId = crypto.randomUUID();
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'request.rejected',
        requestId,
        status: error.status,
        code: error.code,
        message: error.message,
      }),
    );
    return Response.json(
      { error: 'Permintaan belum dapat diproses. Coba lagi.', code: error.code, requestId },
      { status: error.status, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  if (error instanceof AppError)
    return Response.json(
      { error: error.message, code: error.code },
      { status: error.status, headers: { 'Cache-Control': 'no-store' } },
    );
  const requestId = crypto.randomUUID();
  console.error(
    JSON.stringify({
      level: 'error',
      event: 'request.failed',
      requestId,
      errorType: error instanceof Error ? error.name : 'unknown',
    }),
  );
  return Response.json(
    { error: 'Layanan sementara tidak tersedia. Coba lagi.', requestId },
    { status: 503, headers: { 'Cache-Control': 'no-store' } },
  );
}

export function drawingsMaxPdfMb(raw: string | undefined = process.env.DRAWINGS_MAX_PDF_MB): number {
  const trimmed = raw?.trim();
  if (!trimmed) return 25;
  const mb = Number(trimmed);
  return Number.isInteger(mb) && mb >= 1 && mb <= 200 ? mb : 25;
}

export async function fetchIdentity(cookie: string, allowPasswordChange = false): Promise<Identity> {
  const base = process.env.AUTH_INTERNAL_URL,
    token = process.env.SERVICE_TOKEN;
  if (!base || !token) throw AppError.technical(503, 'Konfigurasi autentikasi belum tersedia.');
  let response: Response;
  try {
    response = await fetch(
      `${base}/auth/internal/session${allowPasswordChange ? '?allowPasswordChange=1' : ''}`,
      {
        headers: { cookie, 'x-plant-service-token': token },
        cache: 'no-store',
        signal: AbortSignal.timeout(5000),
      },
    );
  } catch {
    throw new AppError(503, 'Layanan autentikasi tidak tersedia.');
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
    throw new AppError(
      response.status === 401 || response.status === 403 ? response.status : 503,
      body.error || 'Autentikasi tidak tersedia.',
      body.code,
    );
  }
  try {
    const body = (await response.json()) as { identity: Identity };
    return body.identity;
  } catch {
    throw AppError.technical(503, 'Layanan autentikasi tidak tersedia.');
  }
}

export async function fetchWorkerJson<T>(path: string): Promise<T> {
  const base = (process.env.PLANT_WORKER_URL || process.env.AUTH_INTERNAL_URL || '')
    .trim()
    .replace(/\/+$/, '');
  if (!base) throw AppError.technical(503, 'Konfigurasi layanan backend belum tersedia.');
  const cookie = (await headers()).get('cookie') || '';
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      headers: { cookie, accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new AppError(503, 'Layanan backend sementara tidak tersedia.');
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
    throw new AppError(
      response.status,
      body.error || 'Gagal memuat data dari layanan backend.',
      body.code,
    );
  }
  try {
    return (await response.json()) as T;
  } catch {
    throw AppError.technical(503, 'Layanan backend sementara tidak tersedia.');
  }
}

export async function pageIdentity(
  returnTo: string,
  allowPasswordChange = false,
  readIdentity = fetchIdentity,
) {
  try {
    return await readIdentity((await headers()).get('cookie') || '', allowPasswordChange);
  } catch (e) {
    // Next prefixes the calling app's basePath onto path redirects; an absolute URL is left as-is.
    const auth = (path: string) => new URL(path, process.env.PUBLIC_ORIGIN).href;
    if (e instanceof AppError && e.status === 401)
      redirect(auth(`/auth/login?returnTo=${encodeURIComponent(safeReturnTo(returnTo))}`));
    if (e instanceof AppError && e.code === 'PASSWORD_CHANGE_REQUIRED')
      redirect(auth(passwordChangePath(returnTo)));
    throw e;
  }
}
