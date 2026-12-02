import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error — browser module (plain JS)
import { scanPicker } from '../../public/lib.js';

const ISBN = '9780545349239', STORE = '070999012346', STORE_ADDON = '07099901234600799';
/** Feeds frames 200 ms apart; returns what was scanned. */
function run(frames: string[][], opts = {}) {
  const pick = scanPicker(opts); const out: string[] = []; let t = 1000;
  for (const f of frames) { const r = pick(f, t); if (r.value) out.push(r.value); t += 200; }
  return out;
}
const times = (n: number, f: string[]) => Array.from({ length: n }, () => f);

test('store barcode and ISBN barcode both in view: the ISBN is used, even though the store one (with its add-on) is longer', () => {
  assert.deepEqual(run([[STORE_ADDON, ISBN]]), [ISBN]);
  assert.deepEqual(run([[ISBN, STORE]]), [ISBN]);
});

test('the store barcode is read first: it waits for the ISBN barcode instead of scanning the store one', () => {
  assert.deepEqual(run([...times(5, [STORE_ADDON]), [STORE_ADDON, ISBN], ...times(10, [STORE_ADDON])]), [ISBN], 'ISBN, once; the store barcode is the same book');
  assert.deepEqual(run([[STORE], [], [STORE], [], [ISBN], [STORE], [STORE]]), [ISBN], 'missed frames don’t matter');
});

test('a book with only a store barcode is still scanned (after the short wait), once', () => {
  const out = run([...times(4, [STORE]), ...times(30, [STORE_ADDON])]);
  assert.deepEqual(out, [STORE_ADDON], 'the reading with the small add-on, after waiting');
  assert.deepEqual(run(times(30, [STORE])), [STORE]);
});

test('after the ISBN is scanned, the store barcode alone (ISBN slid out of view) is not a new book', () => {
  assert.deepEqual(run([[ISBN], [ISBN, STORE], ...times(20, [STORE])]), [ISBN]);
});

test('the next book is scanned after the first leaves the view', () => {
  assert.deepEqual(run([...times(3, [ISBN, STORE]), ...times(10, []), ...times(3, ['9780439023481'])]), [ISBN, '9780439023481']);
  // the same title again (another copy) after it left the view for longer than repeatMs
  assert.deepEqual(run([...times(3, [ISBN]), ...times(12, []), ...times(3, [ISBN])], { repeatMs: 2000 }), [ISBN, ISBN]);
});

test('copy IDs and library cards are scanned straight away; accept() still filters', () => {
  assert.deepEqual(run([['AS0001']]), ['AS0001']);
  assert.deepEqual(run([[ISBN], ...times(10, []), ['STU00001']], { accept: (v: string) => /^STU/.test(v) }), ['STU00001']);
});
