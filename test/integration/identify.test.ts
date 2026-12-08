import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, book } from '../helpers.js';
import { catalogMatchesForWords } from '../../src/services/catalog.js';
import { searchBooksOnline } from '../../src/services/lookup.js';
import { searchesFromLines, readPhotoText, stopCoverReader } from '../../src/services/coverReader.js';
import fs from 'fs';
import path from 'path';

test('cover words: title + author first, then the title alone; run-together words split, initials and cover noise dropped', () => {
  const q = searchesFromLines([
    { text: 'WINNER OF THE NEWBERY MEDAL', h: 30, w: 400, conf: 0.95 },
    { text: 'Wonder', h: 140, w: 400, conf: 0.99 },
    { text: 'RJPalacio', h: 52, w: 300, conf: 0.97 },
    { text: 'smudge', h: 50, w: 100, conf: 0.3 },
  ]);
  assert.deepEqual(q, ['Wonder Palacio', 'Wonder']);
  assert.deepEqual(searchesFromLines([]), []);
});

const fixture = (f: string) => fs.readFileSync(path.join(process.cwd(), 'test', 'fixtures', f));
test('reads realistic phone photos: covers, an upside-down spine, and a real back cover', async () => {
  const words = async (f: string) => searchesFromLines(await readPhotoText(fixture(f)))[0] ?? '';
  assert.match(await words('cover-giver.jpg'), /The Giver.*Lowry|Giver.*Lois Lowry/i);
  assert.match(await words('cover-holes.jpg'), /^Holes Louis Sachar/i, 'the small “Winner of the Newbery Medal” banner is left out');
  assert.match(await words('spine-phantom-upside-down.jpg'), /Phantom Tollbooth.*Norton Juster/i);
  assert.match(await words('paperback-back.jpg'), /CHRISTIE/);
});
after(async () => { await stopCoverReader(); const { stopIsbnReader } = await import('../../src/services/isbnOcr.js'); await stopIsbnReader(); });

test('your library first: misread words still find the book, with what to scan at the desk', () => {
  const { db } = setup();
  const { codes } = book(db, 'Bridge to Terabithia', 2, { authors: 'Katherine Paterson', isbn: '9780064401845' });
  book(db, 'Hatchet', 1, { authors: 'Gary Paulsen' });
  const m = catalogMatchesForWords(db, 'Bridge to Terabithla Katherine Paterson');   // one word misread
  assert.equal(m[0].title, 'Bridge to Terabithia'); assert.equal(m[0].available, 2);
  assert.equal(m[0].checkout_code, '9780064401845');
  assert.equal(catalogMatchesForWords(db, 'HATCHET Gary Paulsen')[0].title, 'Hatchet');
  assert.equal(catalogMatchesForWords(db, 'zzz qqq').length, 0);
  // A book without an ISBN: the desk uses a copy's code
  const noIsbn = catalogMatchesForWords(db, 'Hatchet')[0];
  assert.match(noIsbn.checkout_code!, /^AS\d+/); assert.equal(noIsbn.return_code, null, 'nothing out yet');
  void codes;
});

test('online search: Open Library results with an ISBN and cover; duplicates merged; offline is reported', async () => {
  const { db } = setup();
  db.prepare(`UPDATE settings SET value = 'false' WHERE key IN ('metadata_googlebooks', 'metadata_applebooks')`).run();
  const fake = (async (url: string) => {
    assert.match(url, /search\.json\?q=Hatchet\+Gary\+Paulsen/);
    return { ok: true, status: 200, json: async () => ({ docs: [
      { title: 'Hatchet', author_name: ['Gary Paulsen'], first_publish_year: 1986, isbn: ['0812471261', '9780812471267'], cover_i: 42, publisher: ['Tor'] },
      { title: 'Hatchet', author_name: ['Gary Paulsen'], first_publish_year: 1987, isbn: ['9781416936473'] },
      { title: 'Guts', author_name: ['Gary Paulsen'], first_publish_year: 2001 }] }) };
  }) as any;
  const r = await searchBooksOnline(db, 'Hatchet Gary Paulsen', fake, { lang: 'all' });   // (language filtering: see lookup.test)
  assert.equal(r.books.length, 2, 'the two Hatchet editions shown once');
  assert.deepEqual([r.books[0].title, r.books[0].isbn, r.books[0].year], ['Hatchet', '9780812471267', 1986]);
  assert.match(r.books[0].cover_url!, /\/b\/id\/42-M\.jpg$/);
  assert.equal(r.books[1].isbn, null);
  const down = await searchBooksOnline(db, 'Hatchet', (async () => { throw new Error('offline'); }) as any);
  assert.match(down.error!, /couldn’t reach the online book services/);
});

test('several searches combined: the book found by more of them ranks first, even if one search had a misread word', async () => {
  const { searchBooksOnlineMulti } = await import('../../src/services/lookup.js');
  const { db } = setup();
  db.prepare(`UPDATE settings SET value = 'false' WHERE key = 'metadata_googlebooks'`).run();
  const docs: Record<string, any[]> = {
    'Charlottes Web White': [{ title: 'Web Design for Kids', author_name: ['Someone'] }],     // misread search: wrong book on top
    "Charlotte's Web": [{ title: "Charlotte's Web", author_name: ['E. B. White'], isbn: ['9780064400558'] }, { title: 'Web Design for Kids', author_name: ['Someone'] }],
    "Charlotte's Web White": [{ title: "Charlotte's Web", author_name: ['E. B. White'] }],
  };
  const fake = (async (url: string) => ({ ok: true, status: 200, json: async () => ({ docs: docs[decodeURIComponent(new URL(url).searchParams.get('q')!)] ?? [] }) })) as any;
  const r = await searchBooksOnlineMulti(db, ["Charlotte's Web White", "Charlotte's Web", 'Charlottes Web White'], fake, 'all');
  assert.equal(r.books[0].title, "Charlotte's Web"); assert.equal(r.books[0].isbn, '9780064400558');
});
