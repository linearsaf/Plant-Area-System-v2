import { readFile, stat } from 'node:fs/promises';
import {
  PDFDocument,
  StandardFonts,
  degrees,
  rgb,
  EncryptedPDFError,
  type PDFFont,
  type PDFPage,
} from '@cantoo/pdf-lib';
import {
  AppError,
  clampStampPlacement,
  computeStampDimensions,
  defaultStampPlacement,
  type StampPlacement,
} from '@plant/contracts';
import { rustPdfPipelineEnabled } from './config';
import { processPdfViaRenderer, rendererBaseUrl } from './renderer';

export type QrStampInput = {
  approvedBy: string;
  approvedAt: Date;
  revisionNo: string;
  qrMatrix: boolean[][];
  placement?: StampPlacement | null;
};

// PDF processing is memory heavy; run one job at a time per process (PRD Â§6.4).
let queue: Promise<unknown> = Promise.resolve();
export function serialPdfJob<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job);
  queue = run.catch(() => undefined);
  return run;
}

const wibFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jakarta',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
/** `dd/mm/yyyy HH:mm`, selalu dihitung dalam Asia/Jakarta (bukan zona waktu container). */
export function formatStampTime(value: Date) {
  const parts = Object.fromEntries(wibFormatter.formatToParts(value).map((p) => [p.type, p.value]));
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}`;
}

/** Mengganti karakter yang tidak dapat dikodekan font standar (WinAnsi) agar stamp tidak gagal. */
export function winAnsiSafe(value: string, font: PDFFont) {
  const supported = new Set(font.getCharacterSet());
  return [...value.normalize('NFC')]
    .map((ch) => {
      const code = ch.codePointAt(0)!;
      if (supported.has(code)) return ch;
      const base = ch.normalize('NFD').replace(/\p{M}/gu, '');
      return base && [...base].every((c) => supported.has(c.codePointAt(0)!)) ? base : '?';
    })
    .join('')
    .replace(/[\u0000-\u001f]/g, ' ');
}

export function normalizeRotation(angle: number) {
  const value = (((Math.round(angle / 90) * 90) % 360) + 360) % 360;
  return value as 0 | 90 | 180 | 270;
}

type PageBox = { x: number; y: number; width: number; height: number };

function visiblePageBox(page: PDFPage): PageBox {
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  const x = Math.max(media.x, crop.x);
  const y = Math.max(media.y, crop.y);
  const width = Math.min(media.x + media.width, crop.x + crop.width) - x;
  const height = Math.min(media.y + media.height, crop.y + crop.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : media;
}

function visualSize(box: PageBox, rotation: ReturnType<typeof normalizeRotation>) {
  const sideways = rotation === 90 || rotation === 270;
  return {
    widthPt: sideways ? box.height : box.width,
    heightPt: sideways ? box.width : box.height,
    rotation,
  };
}

export async function getPage1VisualSize(bytes: Uint8Array) {
  const { doc } = await parsePdfDocument(bytes);
  const page = doc.getPage(0);
  return visualSize(visiblePageBox(page), normalizeRotation(page.getRotation().angle));
}

/** Maps the badge's visual bottom-left onto the original rotated page coordinate system. */
export function stampPlacementToPdf(box: PageBox, angle: number, placement?: StampPlacement | null) {
  const { widthPt, heightPt, rotation } = visualSize(box, normalizeRotation(angle));
  const bounded = placement
    ? clampStampPlacement(placement, widthPt, heightPt)
    : defaultStampPlacement(widthPt, heightPt);
  const { widthPt: width, heightPt: height } = computeStampDimensions(widthPt, heightPt, bounded.scale);
  const vx = bounded.x * widthPt;
  const vy = (1 - bounded.y) * heightPt - height;
  const { x, y } = box;
  const size = { width, height, rotate: rotation };
  switch (rotation) {
    case 90:
      return { x: x + box.width - vy, y: y + vx, ...size };
    case 180:
      return { x: x + box.width - vx, y: y + box.height - vy, ...size };
    case 270:
      return { x: x + vy, y: y + box.height - vx, ...size };
    default:
      return { x: x + vx, y: y + vy, ...size };
  }
}

function fitText(value: string, font: PDFFont, size: number, width: number) {
  const text = winAnsiSafe(value, font);
  if (font.widthOfTextAtSize(text, size) <= width) return text;
  let truncated = text;
  while (truncated && font.widthOfTextAtSize(truncated + '...', size) > width)
    truncated = truncated.slice(0, -1);
  return truncated + '...';
}

async function qrStampPage(input: QrStampInput, width: number, height: number) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([width, height]);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const ink = rgb(0.06, 0.08, 0.1);
  const border = Math.min(0.6, height * 0.06);
  page.drawRectangle({
    x: border / 2,
    y: border / 2,
    width: width - border,
    height: height - border,
    color: rgb(1, 1, 1),
    borderColor: rgb(0.8, 0.83, 0.87),
    borderWidth: border,
    opacity: 1,
  });

  const matrix = input.qrMatrix;
  const quiet = 4;
  const inset = height * 0.08;
  const module = (height - 2 * inset) / (matrix.length + 2 * quiet);
  matrix.forEach((row, y) => {
    for (let x = 0; x < row.length;) {
      if (!row[x]) {
        x++;
        continue;
      }
      const start = x++;
      while (row[x]) x++;
      page.drawRectangle({
        x: inset + (quiet + start) * module,
        y: height - inset - (quiet + y + 1) * module,
        width: (x - start) * module,
        height: module,
        color: ink,
      });
    }
  });

  const x = height * 1.02;
  const maxWidth = width - x - inset;
  const lines = [
    ['Released by', input.approvedBy],
    ['Released', formatStampTime(input.approvedAt)],
    ['Status', 'Released · Rev ' + input.revisionNo],
  ];
  lines.forEach(([label, value], i) => {
    const y = height * (0.84 - i * 0.285);
    const labelSize = height * 0.098;
    const valueSize = height * 0.12;
    page.drawText(label, { x, y, font: bold, size: labelSize, color: ink });
    page.drawText(fitText(value, regular, valueSize, maxWidth), {
      x,
      y: y - height * 0.13,
      font: regular,
      size: valueSize,
      color: ink,
    });
  });
  return doc.save();
}

/** Adds one vector badge to the first page of a copy of the source PDF. */
export async function stampPdf(source: Uint8Array, input: QrStampInput) {
  if (input.qrMatrix.length < 21 || !input.qrMatrix.every((row) => row.length === input.qrMatrix.length))
    throw Error('Matriks QR tidak valid.');
  const doc = await PDFDocument.load(source, { updateMetadata: false });
  const page = doc.getPage(0);
  const { rotate, ...position } = stampPlacementToPdf(
    visiblePageBox(page),
    page.getRotation().angle,
    input.placement,
  );
  const [embedded] = await doc.embedPdf(await qrStampPage(input, position.width, position.height), [0]);
  page.drawPage(embedded, { ...position, rotate: degrees(rotate) });
  return doc.save({ useObjectStreams: true });
}

const invalid = (message: string) => new AppError(422, message, 'FILE_INVALID');

/** Mem-parse PDF dan memastikan tidak terenkripsi serta memiliki minimal 1 halaman. */
export async function parsePdfDocument(bytes: Uint8Array): Promise<{ doc: PDFDocument; pageCount: number }> {
  const head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 1024));
  if (head.indexOf('%PDF-') === -1) throw invalid('File bukan PDF.');
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (e) {
    if (e instanceof EncryptedPDFError)
      throw invalid('PDF terenkripsi atau berpassword tidak dapat diterima.');
    throw invalid('PDF rusak atau tidak dapat dibaca.');
  }
  if (doc.isEncrypted) throw invalid('PDF terenkripsi atau berpassword tidak dapat diterima.');
  let pageCount: number;
  try {
    // pdf-lib parses leniently; a missing catalog/page tree only fails here.
    pageCount = doc.getPageCount();
    doc.getPage(0);
  } catch {
    throw invalid('PDF rusak atau tidak mempunyai halaman.');
  }
  if (pageCount < 1) throw invalid('PDF tidak mempunyai halaman.');
  return { doc, pageCount };
}

/** Menguji pemberian stamp approval di memori tanpa mengubah input. */
export async function assertStampable(bytes: Uint8Array): Promise<void> {
  try {
    await stampPdf(bytes, {
      approvedBy: 'Uji stamp',
      approvedAt: new Date(0),
      revisionNo: '0',
      qrMatrix: Array.from({ length: 25 }, (_, y) => Array.from({ length: 25 }, (_, x) => (x + y) % 2 === 0)),
    });
  } catch {
    throw invalid('PDF tidak dapat diberi stamp approval. Simpan ulang PDF lalu unggah lagi.');
  }
}

/**
 * Memvalidasi PDF: magic bytes, dapat di-parse, â‰¥ 1 halaman, tidak terenkripsi/berpassword,
 * dan lolos uji stamp di memori (hasil dibuang). Mengembalikan jumlah halaman.
 */
export async function validatePdf(path: string): Promise<{ pageCount: number }> {
  if (rustPdfPipelineEnabled() && rendererBaseUrl() && process.env.SERVICE_TOKEN) {
    try {
      const { size } = await stat(path);
      const res = await processPdfViaRenderer(path, size, { compress: false });
      return { pageCount: res.pageCount };
    } catch (e) {
      if (!(e instanceof AppError) || e.status !== 503) throw e;
    }
  }
  return serialPdfJob(async () => {
    const bytes = await readFile(path);
    const { pageCount } = await parsePdfDocument(bytes);
    await assertStampable(bytes);
    return { pageCount };
  });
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
