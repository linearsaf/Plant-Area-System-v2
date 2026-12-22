// Validasi PDF lewat sidecar Rust drawings-renderer dan deteksi magic bytes gambar awal.
import { stat } from 'node:fs/promises';
import { processPdfViaRenderer } from './renderer';

/**
 * Memvalidasi PDF lewat sidecar Rust (`POST /internal/pdf/process?compress=false`) secara fail-closed.
 * Memeriksa magic bytes, struktur PDF, enkripsi, dan uji stampabilitas, lalu mengembalikan jumlah halaman.
 */
export async function validatePdf(
  path: string,
  options: { env?: Record<string, string | undefined> } = {},
): Promise<{ pageCount: number }> {
  const { size } = await stat(path);
  const res = await processPdfViaRenderer(path, size, { compress: false, env: options.env });
  return { pageCount: res.pageCount };
}

/** Mendeteksi jenis gambar dari magic bytes. SVG dan format lain ditolak. */
export function detectImage(head: Uint8Array): { mime: string; extension: 'jpg' | 'png' | 'webp' } | null {
  const b = Buffer.from(head);
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)
    return { mime: 'image/jpeg', extension: 'jpg' };
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return { mime: 'image/png', extension: 'png' };
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP')
    return { mime: 'image/webp', extension: 'webp' };
  return null;
}
