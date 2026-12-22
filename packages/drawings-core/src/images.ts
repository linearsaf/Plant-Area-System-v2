// Gambar lampiran: validasi WebP bersih & offload konversi/thumbnail ke sidecar Rust drawings-renderer.
import { rm, writeFile } from 'node:fs/promises';
import { AppError } from '@plant/contracts';
import { optimizeImageViaRenderer } from './renderer';

const IMAGE_CHUNKS = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ICCP']);
const VP8X_METADATA_FLAGS = 0x02 | 0x04 | 0x08; // animasi, XMP, EXIF

/**
 * Pemeriksaan byte RIFF/WebP untuk memastikan output sidecar bebas metadata:
 * panjang RIFF tepat sama dengan file, hanya chunk gambar (tanpa EXIF/XMP/chunk tak dikenal),
 * dan flag metadata VP8X kosong.
 */
export function isCleanWebp(bytes: Uint8Array): boolean {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b.length < 20 || b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP')
    return false;
  if (b.readUInt32LE(4) + 8 !== b.length) return false;
  for (let offset = 12; offset < b.length;) {
    if (offset + 8 > b.length) return false;
    const fourcc = b.toString('latin1', offset, offset + 4),
      size = b.readUInt32LE(offset + 4);
    if (!IMAGE_CHUNKS.has(fourcc)) return false;
    if (fourcc === 'VP8X' && (size < 1 || b[offset + 8] & VP8X_METADATA_FLAGS)) return false;
    offset += 8 + size + (size % 2);
    if (offset > b.length) return false;
  }
  return true;
}

/** Nama tampilan berekstensi `.webp`, maksimal 200 karakter dengan ekstensi utuh. */
export function webpName(name: string): string {
  const base = name.replace(/\.[A-Za-z0-9]{1,8}$/, '');
  return base.slice(0, 200 - '.webp'.length) + '.webp';
}

export type ProcessedFile = { path: string; size: number; sha256: string };
export type ProcessedImage = { full: ProcessedFile; thumb: ProcessedFile; converted: boolean };

/**
 * Memproses gambar lampiran melalui sidecar Rust (`POST /internal/images/optimize`) secara fail-closed.
 * File keluaran `.webp` dan `.thumb.webp` ditulis di samping `input.path`; pemanggil yang menghapusnya.
 */
export async function processImageOffloaded(
  input: ProcessedFile,
  mime: string,
  options: { env?: Record<string, string | undefined> } = {},
): Promise<ProcessedImage> {
  const env = options.env ?? process.env;
  const fullPath = input.path + '.webp';
  const thumbPath = input.path + '.thumb.webp';
  try {
    const optimized = await optimizeImageViaRenderer(input.path, input.size, mime, { env });
    if (optimized.converted) {
      if (!optimized.main.bytes || !isCleanWebp(optimized.main.bytes)) {
        throw AppError.technical(503, 'Output WebP sidecar tidak valid.', 'RENDERER_UNAVAILABLE');
      }
    } else if (optimized.main.sha256 !== input.sha256 || optimized.main.size !== input.size) {
      throw AppError.technical(503, 'Metadata passthrough sidecar tidak cocok.', 'RENDERER_UNAVAILABLE');
    }
    if (!isCleanWebp(optimized.thumb.bytes)) {
      throw AppError.technical(503, 'Thumbnail WebP sidecar tidak valid.', 'RENDERER_UNAVAILABLE');
    }

    let full = input;
    if (optimized.converted) {
      await writeFile(fullPath, optimized.main.bytes!);
      full = { path: fullPath, size: optimized.main.size, sha256: optimized.main.sha256 };
    }
    await writeFile(thumbPath, optimized.thumb.bytes);
    return {
      full,
      thumb: { path: thumbPath, size: optimized.thumb.size, sha256: optimized.thumb.sha256 },
      converted: optimized.converted,
    };
  } catch (e) {
    await Promise.all([rm(fullPath, { force: true }), rm(thumbPath, { force: true })]);
    throw e;
  }
}
