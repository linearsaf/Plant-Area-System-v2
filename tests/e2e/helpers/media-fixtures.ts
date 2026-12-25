// Zero-dependency binary generators for E2E Drawing Control tests (replaces sharp & @cantoo/pdf-lib).
import { deflateSync } from 'node:zlib';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function pdfEscape(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

export type MinimalPdfOptions = {
  pages?: number;
  widthPt?: number;
  heightPt?: number;
  rotate?: 0 | 90 | 180 | 270;
  text?: string;
  pageLabels?: string[];
};

/**
 * Generates a strictly valid PDF 1.4 buffer with accurate `xref` byte offsets, Type1 Helvetica font,
 * optional `/Rotate`, and configurable page count & dimensions (e.g. A4 595x842 or A0 2384x3370).
 */
export function makeMinimalPdf(opts: MinimalPdfOptions = {}): Buffer {
  const pages = opts.pages ?? 1;
  const width = opts.widthPt ?? 595;
  const height = opts.heightPt ?? 842;
  const rotate = opts.rotate ?? 0;

  const objects: string[] = [];
  // 1: Catalog, 2: Pages, 3: Helvetica font
  const pageObjIds: number[] = [];
  for (let i = 0; i < pages; i++) pageObjIds.push(4 + i * 2);

  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  objects.push(`<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages} >>`);
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

  for (let i = 0; i < pages; i++) {
    const contentId = 5 + i * 2;
    const label = opts.pageLabels?.[i] ?? opts.text ?? `TQ-CMMS Test Page ${i + 1}`;
    const stream = `BT /F1 18 Tf 48 ${Math.max(48, Math.round(height - 72))} Td (${pdfEscape(label)}) Tj ET`;
    const rotatePart = rotate ? ` /Rotate ${rotate}` : '';
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}]${rotatePart} /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    objects.push(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
  }

  const parts: string[] = ['%PDF-1.4\n'];
  const offsets: number[] = [0];
  let cursor = Buffer.byteLength(parts[0], 'latin1');

  for (let i = 0; i < objects.length; i++) {
    offsets.push(cursor);
    const entry = `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
    parts.push(entry);
    cursor += Buffer.byteLength(entry, 'latin1');
  }

  const xrefOffset = cursor;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  parts.push(xref, trailer);
  return Buffer.from(parts.join(''), 'latin1');
}

/** Generates a valid 8-bit RGB PNG buffer of any solid color using `node:zlib`. */
export function makeMinimalPng(
  width = 800,
  height = 600,
  rgb: [number, number, number] = [68, 170, 119],
): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowLen = 1 + width * 3;
  const raw = Buffer.alloc(rowLen * height);
  const [r, g, b] = rgb;
  for (let y = 0; y < height; y++) {
    const base = y * rowLen;
    raw[base] = 0; // filter: None
    for (let x = 0; x < width; x++) {
      const p = base + 1 + x * 3;
      raw[p] = r;
      raw[p + 1] = g;
      raw[p + 2] = b;
    }
  }
  const idat = deflateSync(raw, { level: 1 });
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

/** Parses width and height from a RIFF WebP buffer (`VP8 `, `VP8L`, or `VP8X`). */
export function webpDimensions(buf: Buffer): { width: number; height: number } {
  if (
    buf.length < 30 ||
    buf.toString('ascii', 0, 4) !== 'RIFF' ||
    buf.toString('ascii', 8, 12) !== 'WEBP'
  ) {
    throw new Error('Not a valid RIFF WebP buffer');
  }
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8X') {
    const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
    const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    return { width, height };
  }
  if (chunk === 'VP8L') {
    const b0 = buf[21];
    const b1 = buf[22];
    const b2 = buf[23];
    const b3 = buf[24];
    const width = 1 + (((b1 & 0x3f) << 8) | b0);
    const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
    return { width, height };
  }
  if (chunk === 'VP8 ') {
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    return { width, height };
  }
  throw new Error(`Unsupported WebP chunk: ${chunk}`);
}

/** Minimal valid 1x1 lossless WebP buffer (for passthrough/magic-byte checks). */
export function makeMinimalWebp1x1(): Buffer {
  return Buffer.from(
    '524946461a000000574542505650384c0d0000002f00000010071011118888fe0700',
    'hex',
  );
}
