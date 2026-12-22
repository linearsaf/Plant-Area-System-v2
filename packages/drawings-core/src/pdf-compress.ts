// Validasi dan kompresi PDF melalui sidecar Rust drawings-renderer secara fail-closed.
import { writeFile } from 'node:fs/promises';
import { pdfCompressionEnabled } from './config';
import type { ProcessedFile } from './images';
import { processPdfViaRenderer } from './renderer';

export type ProcessedPdf = {
  file: ProcessedFile;
  pageCount: number;
  compressed: boolean;
};

/**
 * Memvalidasi PDF dan (bila diaktifkan) mengompresi raster + linearisasi lewat `drawings-renderer`.
 * File sementara `.rust.pdf` dibuat di samping `input.path` dan dibersihkan oleh pemanggil.
 */
export async function processPdf(
  input: ProcessedFile,
  options?: { compress?: boolean; env?: Record<string, string | undefined> },
): Promise<ProcessedPdf> {
  const env = options?.env ?? process.env;
  const compress = (options?.compress ?? true) && pdfCompressionEnabled(env);
  const rust = await processPdfViaRenderer(input.path, input.size, { compress, env });
  if (rust.compressed && rust.bytes) {
    const rustPath = input.path + '.rust.pdf';
    await writeFile(rustPath, rust.bytes);
    return {
      file: { path: rustPath, size: rust.bytes.length, sha256: rust.sha256 },
      pageCount: rust.pageCount,
      compressed: true,
    };
  }
  return { file: input, pageCount: rust.pageCount, compressed: false };
}
