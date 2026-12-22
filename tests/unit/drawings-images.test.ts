import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { assertKey, fileObjects, isCleanWebp, thumbKey, webpName } from '@plant/drawings-core';

const canvas = (width: number, height: number, channels: 3 | 4 = 3) =>
  sharp({ create: { width, height, channels, background: channels === 4 ? '#4a77' : '#4a7' } });

test('webpName swaps or appends the extension within 200 chars', () => {
  assert.equal(webpName('foto.JPG'), 'foto.webp');
  assert.equal(webpName('scan'), 'scan.webp');
  assert.equal(webpName('a.b.png'), 'a.b.webp');
  const long = webpName('x'.repeat(196) + '.jpg');
  assert.equal(long.length, 200);
  assert.ok(long.endsWith('.webp'));
});

test('thumbKey sits beside the full key and passes key validation', () => {
  const id = randomUUID(),
    now = new Date('2026-03-01T00:00:00Z');
  assert.equal(thumbKey(id, now), `files/2026/${id}.thumb.webp`);
  assert.equal(assertKey(thumbKey(id, now)), `files/2026/${id}.thumb.webp`);
  assert.throws(() => assertKey(`files/2026/${id}.thumb.png`));
});

test('fileObjects lists the full object then the thumbnail when present', () => {
  const full = { storageKey: 'files/2026/a.webp', size: 10, sha256: 'f'.repeat(64), mime: 'image/webp' };
  assert.deepEqual(fileObjects({ ...full, thumbStorageKey: null, thumbSize: null, thumbSha256: null }), [
    { key: 'files/2026/a.webp', size: 10, sha256: 'f'.repeat(64), mime: 'image/webp' },
  ]);
  assert.deepEqual(
    fileObjects({
      ...full,
      thumbStorageKey: 'files/2026/a.thumb.webp',
      thumbSize: 3,
      thumbSha256: 't'.repeat(64),
    }),
    [
      { key: 'files/2026/a.webp', size: 10, sha256: 'f'.repeat(64), mime: 'image/webp' },
      { key: 'files/2026/a.thumb.webp', size: 3, sha256: 't'.repeat(64), mime: 'image/webp' },
    ],
  );
});

function riff(chunks: [string, Buffer][], trailing = Buffer.alloc(0)) {
  const body = Buffer.concat(
    chunks.flatMap(([fourcc, data]) => {
      const head = Buffer.alloc(8);
      head.write(fourcc, 0, 'latin1');
      head.writeUInt32LE(data.length, 4);
      return [head, data, Buffer.alloc(data.length % 2)];
    }),
  );
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(4 + body.length, 4);
  header.write('WEBP', 8, 'latin1');
  return Buffer.concat([header, body, trailing]);
}

async function vp8() {
  const webp = await canvas(64, 48).webp().toBuffer();
  return webp.subarray(20, 20 + webp.readUInt32LE(16)); // payload chunk VP8 dari file sederhana
}

test('isCleanWebp accepts plain webp output', async () => {
  assert.equal(isCleanWebp(await canvas(64, 48).webp().toBuffer()), true);
  assert.equal(isCleanWebp(await canvas(64, 48, 4).webp().toBuffer()), true);
});

test('isCleanWebp rejects hidden EXIF/XMP/unknown chunks and trailing bytes', async () => {
  const flagged = await canvas(64, 48)
    .webp()
    .withExif({ IFD0: { Copyright: 'GPS' } })
    .toBuffer();
  const unflagged = Buffer.from(flagged);
  unflagged[20] = 0; // bit EXIF/XMP pada VP8X dihapus; chunk EXIF tetap ada
  assert.equal(isCleanWebp(flagged), false);
  assert.equal(isCleanWebp(unflagged), false);
  const payload = await vp8();
  assert.equal(isCleanWebp(riff([['VP8 ', payload]])), true);
  assert.equal(
    isCleanWebp(
      riff([
        ['VP8 ', payload],
        ['EXIF', Buffer.from('GPS 1,2')],
      ]),
    ),
    false,
  );
  assert.equal(
    isCleanWebp(
      riff([
        ['VP8 ', payload],
        ['XMP ', Buffer.from('<x/>')],
      ]),
    ),
    false,
  );
  assert.equal(
    isCleanWebp(
      riff([
        ['VP8 ', payload],
        ['GPS ', Buffer.from('lat')],
      ]),
    ),
    false,
  );
  assert.equal(isCleanWebp(riff([['VP8 ', payload]], Buffer.from('PK   zip'))), false);
  assert.equal(isCleanWebp(Buffer.from('RIFF')), false);
});
