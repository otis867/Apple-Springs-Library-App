import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { isbnFromText, readIsbnFromImage, stopIsbnReader } from '../../src/services/isbnOcr.js';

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
});

test('reads the ISBN from a real photo of an older paperback’s back cover', async () => {
  const img = fs.readFileSync(path.join(process.cwd(), 'test', 'fixtures', 'paperback-back.jpg'));
  const r = await readIsbnFromImage(img);
  assert.equal(r.isbn, '0425067947');
});
after(() => stopIsbnReader());
