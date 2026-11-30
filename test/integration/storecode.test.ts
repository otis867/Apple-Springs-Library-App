import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, book, student, at } from '../helpers.js';
import { asStoreCode, normalizeIsbn, normalizeStoreCode } from '../../src/services/catalog.js';
import { quickAdd } from '../../src/services/quickadd.js';
import { checkout, returnCopy, validateCheckout } from '../../src/services/circulation.js';

test('store barcodes (UPC-A, UPC-E, other EAN) are recognised; ISBNs are not store barcodes', () => {
  assert.equal(asStoreCode('036000291452'), '0036000291452', 'UPC-A');
  assert.equal(asStoreCode('0036000291452'), '0036000291452', 'UPC-A read as EAN-13');
  assert.equal(asStoreCode('01234565'), '0012345000065', 'UPC-E expands to UPC-A');
  assert.equal(asStoreCode('036000291453'), null, 'bad check digit');
  assert.equal(asStoreCode('9780545349239'), null, 'ISBN-13');
  assert.equal(asStoreCode('0439023483'), null, 'ISBN-10 starting with 0');
  assert.equal(asStoreCode('AS0001'), null);
  assert.throws(() => normalizeIsbn('036000291452'), /store barcode \(UPC\), not the ISBN/);
  assert.equal(normalizeIsbn('0-439-02348-3'), '0439023483', 'ISBN-10 with a leading 0 still works');
  assert.throws(() => normalizeStoreCode('12345'), /not a store barcode/);
});

test('a store barcode is learned once, then works for quick add, check out and return', async () => {
  process.env.OPENLIBRARY_BASE = 'http://127.0.0.1:9'; process.env.GOOGLE_BOOKS_BASE = 'http://127.0.0.1:9'; process.env.APPLE_BOOKS_BASE = 'http://127.0.0.1:9';
  const { db, staff } = setup();
  const { id } = book(db, 'Hatchet', 1, { isbn: '9781416936473' });
  // First scan of the store barcode: not known yet → asks for the ISBN
  const first: any = await quickAdd(db, staff, { isbn: '036000291452' });
  assert.equal(first.status, 'needs_isbn'); assert.equal(first.store_code, '0036000291452');
  // Next scan: the ISBN, carrying the store barcode → the book is found (already in the library) and the store barcode remembered
  const second: any = await quickAdd(db, staff, { isbn: '9781416936473', store_code: first.store_code });
  assert.equal(second.status, 'already_have'); assert.equal(second.edition_id, id);
  assert.equal((db.prepare('SELECT upc FROM editions WHERE id = ?').get(id) as any).upc, '0036000291452');
  // From now on the store barcode alone is enough (here: staff said it's another copy)
  const third: any = await quickAdd(db, staff, { isbn: '036000291452', add_copy: true });
  assert.equal(third.status, 'copy_added'); assert.equal(third.edition_id, id);
  const kid = student(db);
  const v = validateCheckout(db, kid, ['036000291452'], at('2026-11-02'));
  assert.equal(v.items[0].ok, true); assert.equal(v.items[0].title, 'Hatchet');
  const out = checkout(db, staff, kid, ['036000291452'], at('2026-11-02'));
  assert.equal(out.items?.length ?? 1, 1);
  const r: any = returnCopy(db, staff, '036000291452', {}, at('2026-11-03'));
  assert.equal(r.title, 'Hatchet');
  // An unknown store barcode at the desk explains what to do
  const u = validateCheckout(db, kid, ['01234565'], at('2026-11-02'));
  assert.match(u.items[0].problem!, /store barcode \(UPC\) isn’t linked to a book yet/);
});

test('older paperbacks: the store barcode plus its small add-on identify the book; the store barcode alone never guesses', async () => {
  const { db, staff } = setup();
  const { linkStoreCode, editionIdsForStoreCode } = await import('../../src/services/catalog.js');
  // Real book: big barcode 0 71831 00350 8 (Berkley, $3.50) + add-on bars 06974 (printed "06794"), ISBN 0-425-06794-7
  assert.equal(asStoreCode('007183100350806974'), '0071831003508+06974', 'as the camera reads it');
  assert.equal(asStoreCode('071831003508 06974'), '0071831003508+06974', 'typed with a space');
  assert.equal(normalizeIsbn('978054534923951299'), '9780545349239', 'ISBN barcode with a price add-on');
  const christie = book(db, 'Agatha Christie paperback', 1, { isbn: '0425067947' });
  const other = book(db, 'Another Berkley paperback', 1, { isbn: '0425072339' });
  linkStoreCode(db, staff.id, '007183100350806974', '0425067947');
  linkStoreCode(db, staff.id, '007183100350812345', '0425072339');             // same price, different title
  assert.deepEqual(editionIdsForStoreCode(db, '0071831003508+06974'), [christie.id]);
  assert.deepEqual(editionIdsForStoreCode(db, '0071831003508+12345'), [other.id]);
  const kid = student(db);
  assert.equal(validateCheckout(db, kid, ['007183100350806974'], at('2026-11-02')).items[0].title, 'Agatha Christie paperback');
  // Only the big barcode was read: shared by many books → ask, don't guess, and don't allow linking it alone
  const v = validateCheckout(db, kid, ['071831003508'], at('2026-11-02'));
  assert.equal(v.items[0].ok, false); assert.match(v.items[0].problem!, /Several paperbacks share this store barcode/);
  assert.equal(v.items[0].store_unlinked, undefined);
  assert.throws(() => linkStoreCode(db, staff.id, '071831003508', '0425067947'), /can’t be linked on its own/);
  const q: any = await quickAdd(db, staff, { isbn: '071831003508' });
  assert.equal(q.status, 'needs_isbn'); assert.equal(q.store_code, '');
  assert.throws(() => returnCopy(db, staff, '071831003508', {}, at('2026-11-03')), /Several paperbacks share/);
});

test('searching the library by title finds short titles like “It”', async () => {
  const { setup: s2, book: b2 } = await import('../helpers.js');
  const { catalogMatchesForWords } = await import('../../src/services/catalog.js');
  const { db } = s2();
  b2(db, 'It', 1, { authors: 'Stephen King' });
  b2(db, 'Holes', 1);
  assert.deepEqual(catalogMatchesForWords(db, 'It').map((m: any) => m.title), ['It']);
  assert.deepEqual(catalogMatchesForWords(db, 'holes').map((m: any) => m.title), ['Holes']);
});
