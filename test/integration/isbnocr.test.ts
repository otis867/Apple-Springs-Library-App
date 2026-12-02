import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import jpeg from 'jpeg-js';
import { isbnFromText, readIsbnFromImage, stopIsbnReader } from '../../src/services/isbnOcr.js';
import { decodeImage, exifOrientation } from '../../src/services/coverReader.js';

test('ISBN in recognised text: check digit decides; one unclear character is repaired, more are refused', () => {
  assert.equal(isbnFromText('ISBN 0-425-06794-7'), '0425067947');
  assert.equal(isbnFromText('blah\nISBN 0-425-0k794-7\n'), '0425067947', 'the font’s 6 read as k');
  assert.equal(isbnFromText('ISBN: 978-0-545-34923-9'), '9780545349239');
  assert.equal(isbnFromText('ISBN 0-8044-2957-X'), '080442957X');
  assert.equal(isbnFromText('ISBN 0-425-0794-7'), null, 'a dropped digit is never guessed');
  assert.equal(isbnFromText('ISBN 0-425-06795-7'), null, 'wrong check digit');
  assert.equal(isbnFromText('ISBN 0-4?5-0?794-7'), null, 'two unclear characters');
  assert.equal(isbnFromText('0 71831 00350 8'), null, 'no "ISBN" label');
  assert.equal(isbnFromText('ISBN 0-0425-06794-7'), null, 'an extra digit: never the first 10 of a longer number');
  assert.equal(isbnFromText('ISBN 0-425-06794-7 USA $3.50'), '0425067947', 'text after the number is fine');
  // New-style (13-digit) and old-style (10-digit) ISBNs, with the labels newer books print.
  assert.equal(isbnFromText('ISBN-13: 978-0-545-34923-9'), '9780545349239');
  assert.equal(isbnFromText('ISBN-10: 0-545-34923-0'), '0545349230');
  assert.equal(isbnFromText('ISBN 13 978-0-545-34923-9'), '9780545349239');
  assert.equal(isbnFromText('ISBN-13978-0-545-34923-9'), '9780545349239', 'the colon not read');
  assert.equal(isbnFromText('ISBN-10: 0-545-34923-0\nISBN-13: 978-0-545-34923-9'), '0545349230');
  assert.equal(isbnFromText('ISBN 979-8-88645-176-4'), '9798886451764', '979 ISBNs too');
  assert.equal(isbnFromText('ISBN 1-4169-1406-4'), '1416914064', 'an old ISBN starting with 1 isn’t mistaken for a label');
  assert.equal(isbnFromText('72023\n7671400450\nISBN\n0-671-72023-6'), '0671720236', '“ISBN” and the number read as two pieces');
});

test('reads the ISBN from a real photo of an older paperback’s back cover', async () => {
  const img = fs.readFileSync(path.join(process.cwd(), 'test', 'fixtures', 'paperback-back.jpg'));
  const r = await readIsbnFromImage(img);
  assert.equal(r.isbn, '0425067947');
});

const storm = () => fs.readFileSync(path.join(process.cwd(), 'test', 'fixtures', 'storm-seed-back.jpg'));
test('store barcode with the ISBN printed under it (a real phone picture): the ISBN line next to the barcode is read', async () => {
  const t = Date.now();
  assert.equal((await readIsbnFromImage(storm())).isbn, '0671720236');
  assert.ok(Date.now() - t < 20_000, `quick enough (${Date.now() - t} ms)`);
});

test('new-style ISBN: “ISBN-13: 978-…” printed under a store barcode, photo a little crooked', async () => {
  const img = fs.readFileSync(path.join(process.cwd(), 'test', 'fixtures', 'store-isbn13.jpg'));
  assert.equal((await readIsbnFromImage(img)).isbn, '9780545349239');
});

/** The same picture stored sideways, with the phone's “turn it upright” note (EXIF orientation 6), as iPhones do. */
function sideways(): Buffer {
  const src = decodeImage(storm()), w = src.w, h = src.h, d = Buffer.alloc(w * h * 4);
  // Stored turned a quarter to the left; orientation 6 says “turn right to view”.
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) src.d.subarray((y * w + x) * 4, (y * w + x) * 4 + 4).forEach((v, c) => { d[((w - 1 - x) * h + y) * 4 + c] = v; });
  const jpg = jpeg.encode({ width: h, height: w, data: d }, 90).data;
  const tiff = Buffer.from([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0]);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255]), body]);
  return Buffer.concat([jpg.subarray(0, 2), app1, jpg.subarray(2)]);
}
test('a sideways phone photo (stored turned, with an orientation note) is turned upright before reading', async () => {
  const img = sideways();
  assert.equal(exifOrientation(img), 6);
  assert.equal(exifOrientation(storm()), 1, 'no note: upright');
  const up = decodeImage(img), orig = decodeImage(storm());
  assert.deepEqual([up.w, up.h], [orig.w, orig.h], 'turned back upright');
  assert.equal((await readIsbnFromImage(img)).isbn, '0671720236');
});
after(() => stopIsbnReader());
