import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  makeMinimalPdf,
  makeMinimalPng,
  makeMinimalWebp1x1,
  webpDimensions,
} from '../e2e/helpers/media-fixtures';

test('makeMinimalPdf builds valid PDF 1.4 with accurate xref offsets', () => {
  const pdf = makeMinimalPdf({ pages: 2, widthPt: 2384, heightPt: 3370, rotate: 90, text: 'A0 (Test)' });
  const text = pdf.toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4\n'));
  assert.ok(text.includes('/Count 2'));
  assert.ok(text.includes('/MediaBox [0 0 2384 3370]'));
  assert.ok(text.includes('/Rotate 90'));
  assert.ok(text.includes('A0 \\(Test\\)'));
  assert.ok(text.endsWith('%%EOF\n'));

  const startXrefMatch = /startxref\n(\d+)\n%%EOF\n$/.exec(text);
  assert.ok(startXrefMatch);
  const xrefPos = Number(startXrefMatch[1]);
  assert.equal(text.slice(xrefPos, xrefPos + 5), 'xref\n');

  // Every recorded object offset must point to `<n> 0 obj`.
  const xrefLines = text
    .slice(xrefPos)
    .split('\n')
    .filter((line) => /^\d{10} 00000 n $/.test(line));
  assert.equal(xrefLines.length, 7); // catalog + pages + font + 2*(page+content)
  xrefLines.forEach((line, idx) => {
    const offset = Number(line.slice(0, 10));
    assert.ok(text.slice(offset).startsWith(`${idx + 1} 0 obj\n`), `obj ${idx + 1} offset mismatch`);
  });
});

test('makeMinimalPng creates a valid RGB PNG header and chunks', () => {
  const png = makeMinimalPng(32, 16, [20, 120, 90]);
  assert.deepEqual(
    [...png.subarray(0, 8)],
    [137, 80, 78, 71, 13, 10, 26, 10],
  );
  assert.equal(png.toString('ascii', 12, 16), 'IHDR');
  assert.equal(png.readUInt32BE(16), 32);
  assert.equal(png.readUInt32BE(20), 16);
  assert.equal(png.toString('ascii', png.length - 8, png.length - 4), 'IEND');
});

test('makeMinimalWebp1x1 parses dimensions accurately', () => {
  const webp = makeMinimalWebp1x1();
  assert.deepEqual(webpDimensions(webp), { width: 1, height: 1 });
  assert.throws(() => webpDimensions(Buffer.from('not-webp')));
});
