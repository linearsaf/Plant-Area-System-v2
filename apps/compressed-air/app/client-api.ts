'use client';
import { wibInput, wibToIso } from '@plant/contracts';
// Helper fetch klien: galat API `{ error, code }` menjadi Error dengan pesan Indonesia.
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
  ) {
    super(message);
  }
}
/** fetch dengan pesan Indonesia saat jaringan putus (bukan "Failed to fetch"); pembatalan diteruskan. */
async function call(path: string, init?: RequestInit) {
  try {
    return await fetch('/compressed-air/api/' + path, init);
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError('Tidak terhubung ke server. Periksa jaringan lalu coba lagi.', 0, 'NETWORK');
  }
}
async function parse<T>(response: Response): Promise<T> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {}
  if (!response.ok) {
    const b = (body ?? {}) as { error?: string; code?: string };
    throw new ApiError(
      b.error ||
        (response.status === 401 ? 'Sesi berakhir. Silakan masuk kembali.' : 'Permintaan gagal. Coba lagi.'),
      response.status,
      b.code,
    );
  }
  return body as T;
}
export async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  return parse<T>(await call(path, { cache: 'no-store', signal }));
}
/**
 * Mutasi JSON. POST yang membuat data/memindahkan status membawa `Idempotency-Key`; berikan key yang
 * sama saat mengulang submit yang sama agar server tidak menggandakan data.
 */
export async function sendJson<T>(
  method: 'POST' | 'PATCH',
  path: string,
  body: unknown,
  idempotencyKey?: string,
): Promise<T> {
  return parse<T>(
    await call(path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: JSON.stringify(body),
    }),
  );
}
/** Mengunduh file dari API; galat (mis. 413 terlalu banyak baris) dilempar sebagai ApiError. */
export async function download(path: string) {
  const response = await call(path, { cache: 'no-store' });
  if (!response.ok) await parse(response);
  const name =
    /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') ?? '')?.[1] ?? 'export.xlsx';
  const url = URL.createObjectURL(await response.blob());
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export const newKey = () => crypto.randomUUID();
const wib = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta',
  dateStyle: 'medium',
  timeStyle: 'short',
});
export const formatWib = (value: string | null | undefined) =>
  value ? `${wib.format(new Date(value))} WIB` : '–';
/** Nilai `datetime-local` (jam dinding WIB) dari ISO, dan sebaliknya; isian tidak valid menjadi null. */
export const toWibInput = (value: string | null | undefined) =>
  value && Number.isFinite(new Date(value).getTime()) ? wibInput(new Date(value).getTime()) : '';
export const fromWibInput = (value: string) => {
  try {
    return value ? wibToIso(value) : null;
  } catch {
    return null;
  }
};
