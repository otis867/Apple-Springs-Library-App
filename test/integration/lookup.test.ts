import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from '../helpers.js';
import { lookupIsbn, fetchCover, coverUrlAllowed, googleCover, appleCover, describeProposal, parseSeries, subjectTags, mapGenre, mapFormat, languageName } from '../../src/services/lookup.js';

const ISBN = '9780545349239';
const OL_DATA = { [`ISBN:${ISBN}`]: {
  title: 'The Dragonet Prophecy', authors: [{ name: 'Tui T. Sutherland' }], publishers: [{ name: 'Scholastic Press' }],
  publish_date: 'July 1, 2012', number_of_pages: 336, subjects: [{ name: 'Dragons' }, { name: 'Fantasy' }, { name: 'Juvenile fiction' }, { name: 'Prophecies' }],
  cover: { large: 'https://covers.openlibrary.org/b/id/123-L.jpg' } } };
const OL_EDITION = { title: 'The Dragonet Prophecy', physical_format: 'Paperback', edition_name: 'First edition', series: ['Wings of fire -- bk. 1'],
  languages: [{ key: '/languages/eng' }], works: [{ key: '/works/OL123W' }], covers: [123] };
const OL_WORK = { description: { type: '/type/text', value: 'Five young dragonets are destined to end the war.' }, subjects: ['Friendship'] };
const GB = { items: [{ volumeInfo: { title: 'The Dragonet Prophecy', subtitle: 'Wings of Fire, Book One', authors: ['Tui T. Sutherland'], pageCount: 352,
  description: '<p>A <b>great</b> adventure.</p>', categories: ['Juvenile Fiction'], language: 'en', printType: 'BOOK',
  industryIdentifiers: [{ type: 'ISBN_13', identifier: ISBN }] } }] };

function fakeFetch(routes: Record<string, unknown | 'down' | 404>) {
  const calls: string[] = [];
  const f = (async (url: string) => {
    calls.push(url);
    const key = Object.keys(routes).find(k => url.includes(k));
    const body = key ? routes[key] : 404;
    if (body === 'down') throw new Error('ECONNREFUSED');
    if (body === 404) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => body };
  }) as any;
  return Object.assign(f, { calls });
}
const all = { '/api/books': OL_DATA, [`/isbn/${ISBN}.json`]: OL_EDITION, '/works/OL123W.json': OL_WORK, 'books/v1/volumes': GB };

test('lookup combines Open Library and Google Books, records each source, and maps to the library’s lists', async () => {
  const { db } = setup();
  const r: any = await lookupIsbn(db, ISBN, fakeFetch(all));
  const p = r.proposal;
  assert.equal(p.title, 'The Dragonet Prophecy'); assert.equal(r.sources.title, 'Open Library');
  assert.equal(p.subtitle, 'Wings of Fire, Book One'); assert.equal(r.sources.subtitle, 'Google Books');
  assert.equal(p.authors, 'Tui T. Sutherland'); assert.equal(p.publisher, 'Scholastic Press'); assert.equal(p.pub_year, 2012);
  assert.equal(p.pages, 336, 'Open Library preferred over Google for the same detail');
  assert.equal(p.description, 'A great adventure.', 'publisher blurb from Google Books preferred'); assert.equal(r.sources.description, 'Google Books');
  assert.equal(p.language, 'English'); assert.equal(p.edition_info, 'First edition');
  const nameOf = (t: string, id: number) => (db.prepare(`SELECT name FROM ${t} WHERE id = ?`).get(id) as any).name;
  assert.equal(nameOf('formats', p.format_id), 'Paperback'); assert.equal(nameOf('genres', p.primary_genre_id), 'Fantasy');
  assert.deepEqual(p.series, [{ name: 'Wings of fire', order: 1 }]);
  assert.deepEqual(p.tags, ['Dragons', 'Fantasy', 'Prophecies', 'Friendship']);
  assert.equal(p.cover_url, 'https://covers.openlibrary.org/b/id/123-L.jpg');
  const rows = describeProposal(db, p, r.sources);
  assert.ok(rows.find(x => x.field === 'format_id')!.display === 'Paperback');
  assert.ok(rows.find(x => x.field === 'series')!.display === 'Wings of fire #1');
});

test('series number comes from a subtitle like "Wings of Fire #1" when the series record has none', async () => {
  const { db } = setup();
  const r: any = await lookupIsbn(db, ISBN, fakeFetch({ ...all, [`/isbn/${ISBN}.json`]: { ...OL_EDITION, subtitle: 'Wings of Fire #1', series: ['Wings of Fire'] }, 'books/v1/volumes': {} }));
  assert.deepEqual(r.proposal.series, [{ name: 'Wings of Fire', order: 1 }]);
});

test('Google Books fills gaps (HTML stripped); a Google result for a different ISBN is ignored', async () => {
  const { db } = setup();
  const r: any = await lookupIsbn(db, ISBN, fakeFetch({ ...all, [`/isbn/${ISBN}.json`]: 404, '/works/': 404, '/api/books': {} }));
  assert.equal(r.proposal.description, 'A great adventure.'); assert.equal(r.sources.description, 'Google Books');
  assert.equal(r.proposal.pages, 352); assert.equal(r.proposal.cover_url, undefined, 'covers are never taken from Google');
  const wrong = { items: [{ volumeInfo: { ...GB.items[0].volumeInfo, industryIdentifiers: [{ identifier: '9999999999999' }] } }] };
  const r2: any = await lookupIsbn(db, ISBN, fakeFetch({ '/api/books': {}, 'books/v1/volumes': wrong }));
  assert.equal(r2.found, false);
});

test('Google Books can be switched off; partial outages still return what was found; total outage explains itself', async () => {
  const { db } = setup();
  db.prepare(`UPDATE settings SET value = 'false' WHERE key = 'metadata_googlebooks'`).run();
  const f = fakeFetch(all);
  const r: any = await lookupIsbn(db, ISBN, f);
  assert.ok(!f.calls.some((u: string) => u.includes('googleapis')));
  assert.equal(r.proposal.subtitle, undefined);
  const partial: any = await lookupIsbn(db, ISBN, fakeFetch({ ...all, '/api/books': 'down' }));
  assert.equal(partial.proposal.title, 'The Dragonet Prophecy', 'edition record still answered');
  const down: any = await lookupIsbn(db, ISBN, fakeFetch({ '/api/books': 'down', '/isbn/': 'down', 'books/v1': 'down', '/lookup?isbn=': 'down' }));
  assert.match(down.error, /Could not reach/);
});

test('helpers: series, tags, genre, format, language — only what the source states', () => {
  assert.deepEqual(parseSeries('Harry Potter ; 1'), { name: 'Harry Potter', order: 1 });
  assert.deepEqual(parseSeries('Warriors (2)'), { name: 'Warriors', order: 2 });
  assert.deepEqual(parseSeries('Magic Tree House #12'), { name: 'Magic Tree House', order: 12 });
  assert.deepEqual(parseSeries('The Chronicles of Narnia'), { name: 'The Chronicles of Narnia', order: null }, 'never invents a number');
  assert.deepEqual(subjectTags(['Fiction', 'Juvenile fiction', 'nyt:series-books=2012', 'Dragons', 'dragons', 'Accessible book']), ['Dragons']);
  assert.equal(mapGenre(['Comics & Graphic Novels / Fantasy']), 'Graphic novels and comics');
  // Real Open Library subjects for The Alchemist: a few comic-adaptation subjects must not win over dozens of fiction ones
  const alchemist = ['Translations into Indonesian', 'Voyages and travels', 'Fiction', 'Portuguese Fiction', 'Self-realization', 'Alchemists', 'Young men', 'Shepherds',
    'Fiction, visionary & metaphysical', 'Spain, fiction', 'FICTION / Literary', 'Fables', 'Thai fiction', 'Comics & graphic novels, general', 'Novela', 'Alchemy',
    'Fiction, fantasy, general', 'Comic books, strips', 'Graphic novels', 'Literature', 'Ficción'];
  assert.equal(mapGenre(alchemist), 'Fiction');
  assert.equal(mapGenre(alchemist, 'Graphic Novel'), 'Graphic novels and comics', 'unless the format itself is a graphic novel');
  assert.equal(mapGenre(['Dragons', 'Fantasy', 'Juvenile fiction', 'Fantasy fiction', 'Prophecies', 'Adventure and adventurers', 'Friendship', 'fiction']), 'Fantasy');
  assert.equal(mapGenre(['Historical fiction']), 'Fiction');
  assert.equal(mapGenre(['United States -- History']), 'History');
  assert.equal(mapGenre(['Cooking']), null);
  assert.equal(mapFormat('Mass Market Paperback'), 'Paperback'); assert.equal(mapFormat('Library Binding'), 'Hardcover'); assert.equal(mapFormat('Audio CD'), null);
  assert.equal(languageName('spa'), 'Spanish'); assert.equal(languageName('xyz'), 'XYZ');
});

test('searching online by title: English editions by default, Spanish or all languages on request', async () => {
  const { searchBooksOnline } = await import('../../src/services/lookup.js');
  const { db } = setup();
  const urls: string[] = [];
  const ol = (u: string) => ({ docs: [
    { key: '/works/W1', title: 'Wonder', author_name: ['R. J. Palacio'], isbn: ['9788415594024', '9780370332284'], language: ['spa', 'eng'], cover_i: 1,
      editions: { docs: /language:eng/.test(u) ? [{ title: 'Wonder', isbn: ['9780370332284'], language: ['eng'], cover_i: 2 }]
        : /language:spa/.test(u) ? [{ title: 'Wonder: La lección de August', isbn: ['9788415594024'], language: ['spa'], cover_i: 3 }] : [] } },
    // Only a bilingual Italian edition matches in English → falls back to an English-publisher ISBN of the same book
    { key: '/works/W2', title: 'The Giver', author_name: ['Lois Lowry'], isbn: ['9788804738794', '9780606069908'], language: ['ita', 'eng'],
      editions: { docs: /language:eng/.test(u) ? [{ title: 'The Giver', isbn: ['9788804738794'], language: ['ita', 'eng'] }] : [] } },
    // A French-only book never shows up in English
    { key: '/works/W3', title: 'Le Petit Prince', author_name: ['Saint-Exupéry'], isbn: ['9782070612758'], language: ['fre'], editions: { docs: [] } }] });
  const fake = (async (url: string) => {
    urls.push(url);
    if (url.includes('/search.json')) return { ok: true, status: 200, json: async () => ol(url) };
    return { ok: true, status: 200, json: async () => ({ items: [
      { volumeInfo: { title: 'Wonder', authors: ['R. J. Palacio'], language: 'en', industryIdentifiers: [{ identifier: '9780375869020' }] } },
      { volumeInfo: { title: 'La lección de August', language: 'es', industryIdentifiers: [{ identifier: '9788415594025' }] } }] }) };
  }) as any;
  const en = await searchBooksOnline(db, 'wonder', fake);
  assert.deepEqual(en.books.map(b => [b.title, b.isbn]), [['Wonder', '9780370332284'], ['The Giver', '9780606069908']]);
  assert.ok(urls.some(u => u.includes('+language:eng')) && urls.some(u => u.includes('langRestrict=en')), 'both services asked for English');
  const es = await searchBooksOnline(db, 'wonder', fake, { lang: 'es' });
  assert.deepEqual(es.books.map(b => [b.title, b.isbn]), [['Wonder: La lección de August', '9788415594024'], ['La lección de August', '9788415594025']]);
  const all = await searchBooksOnline(db, 'wonder', fake, { lang: 'all' });
  assert.ok(all.books.some(b => b.title === 'Le Petit Prince'), 'all languages: everything');
});

// ------------------------------------------------------------------ Apple Books, Google's full record, cover choices
const APPLE = { resultCount: 1, results: [{ kind: 'ebook', trackName: 'Holes', artistName: 'Louis Sachar',
  genres: ['Mysteries for Kids', 'Books', 'Kids', 'Fiction for Kids', 'Young Adult'],
  description: '<b>Winner of the Newbery Medal&#xa0;and more!</b><br /><br />Stanley Yelnats is under a curse.',
  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/Publication/v4/aa/bb/cover.jpg/100x100bb.jpg' }] };

test('Apple Books fills what the others are missing: description, genre, tags, cover art', async () => {
  const { db } = setup();
  const H = '9780440414803';
  const r: any = await lookupIsbn(db, H, fakeFetch({ [`/isbn/${H}.json`]: { title: 'Holes', languages: [{ key: '/languages/eng' }] }, '/lookup?isbn=': APPLE }));
  assert.equal(r.found, true);
  assert.equal(r.proposal.title, 'Holes'); assert.equal(r.sources.title, 'Open Library', 'Open Library first');
  assert.equal(r.proposal.authors, 'Louis Sachar'); assert.equal(r.sources.authors, 'Apple Books');
  assert.equal(r.proposal.description, 'Winner of the Newbery Medal and more!\n\nStanley Yelnats is under a curse.');
  assert.equal(r.sources.description, 'Apple Books');
  const genre = (db.prepare('SELECT name FROM genres WHERE id = ?').get(r.proposal.primary_genre_id) as any).name;
  assert.equal(genre, 'Mystery', '"Mysteries for Kids" counts as a mystery');
  assert.deepEqual(r.proposal.tags, ['Mysteries for Kids', 'Fiction for Kids', 'Young Adult'], 'not "Books" or "Kids"');
  assert.deepEqual(r.covers, [{ url: 'https://is1-ssl.mzstatic.com/image/thumb/Publication/v4/aa/bb/cover.jpg/1000x1000bb.jpg', source: 'Apple Books' }], 'the large version');
  assert.equal(r.proposal.cover_url, r.covers[0].url);
  // Apple can be switched off.
  db.prepare(`INSERT INTO settings (key, value) VALUES ('metadata_applebooks', 'false') ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();
  const f = fakeFetch({ [`/isbn/${H}.json`]: { title: 'Holes' }, '/lookup?isbn=': APPLE });
  const off: any = await lookupIsbn(db, H, f);
  assert.ok(!f.calls.some((u: string) => u.includes('/lookup?isbn=')));
  assert.equal(off.proposal.description, undefined);
});

test('every cover is offered, best first: this edition, Apple, Google (large), then another edition', async () => {
  const { db } = setup();
  const gbFull = { volumeInfo: { description: 'The full Google description, longer than the search one.', categories: ['Juvenile Fiction / Fantasy & Magic'],
    imageLinks: { thumbnail: 'http://books.google.com/books/content?id=abc&printsec=frontcover&img=1&zoom=1&edge=curl&source=gbs_api',
      large: 'http://books.google.com/books/content?id=abc&printsec=frontcover&img=1&zoom=4&edge=curl&source=gbs_api' } } };
  const gbSearch = { items: [{ id: 'abcDEF_12', volumeInfo: GB.items[0].volumeInfo }] };
  const { 'books/v1/volumes': _searchOnly, ...ol } = all;
  const f = fakeFetch({ ...ol, '/works/OL123W.json': { ...OL_WORK, covers: [123, 456] }, 'books/v1/volumes/abcDEF_12': gbFull, 'books/v1/volumes?q=': gbSearch, '/lookup?isbn=': APPLE });
  const r: any = await lookupIsbn(db, ISBN, f);
  assert.ok(f.calls.some((u: string) => u.includes('/books/v1/volumes/abcDEF_12')), 'Google’s full record is fetched');
  assert.deepEqual(r.covers.map((c: any) => c.source), ['Open Library', 'Apple Books', 'Google Books', 'Open Library']);
  assert.equal(r.covers[0].url, 'https://covers.openlibrary.org/b/id/123-L.jpg');
  assert.match(r.covers[2].url, /^https:\/\/books\.google\.com\/books\/content\?id=abc&printsec=frontcover&img=1&zoom=0&source=gbs_api&fife=w800$/);
  assert.deepEqual(r.covers[3], { url: 'https://covers.openlibrary.org/b/id/456-L.jpg', source: 'Open Library', note: 'another edition' });
  assert.equal(r.proposal.description, 'The full Google description, longer than the search one.', 'full record wins');
  assert.ok(r.proposal.tags.includes('Fantasy & Magic') || r.proposal.tags.includes('Dragons'));
});

test('cover downloads only from the book services’ picture servers', async () => {
  assert.equal(coverUrlAllowed('https://covers.openlibrary.org/b/id/1-L.jpg'), true);
  assert.equal(coverUrlAllowed('https://is4-ssl.mzstatic.com/image/thumb/x/1000x1000bb.jpg'), true);
  assert.equal(coverUrlAllowed('https://books.google.com/books/content?id=a&img=1'), true);
  for (const bad of ['http://is4-ssl.mzstatic.com/x.jpg', 'https://evil.example/x.jpg', 'https://is4-ssl.mzstatic.com.evil.example/x.jpg',
    'https://books.google.com:8443/x', 'https://user@books.google.com/x', 'file:///etc/passwd', 'https://covers.openlibrary.org/../x'])
    assert.equal(coverUrlAllowed(bad), false, bad);
  assert.equal(googleCover({ thumbnail: 'https://evil.example/x' }), undefined);
  assert.equal(appleCover('https://evil.example/100x100bb.jpg'), undefined);
  const { db } = setup();
  const id = (db.prepare(`INSERT INTO editions (title) VALUES ('X') RETURNING id`).get() as any).id;
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(5000)]);
  const fetchImg = (async (url: string) => ({ ok: true, status: 200, url, headers: new Headers({ 'content-type': 'image/jpeg' }), arrayBuffer: async () => jpg })) as any;
  const file = await fetchCover(db, id, 'https://is1-ssl.mzstatic.com/image/thumb/a/1000x1000bb.jpg', fetchImg);
  assert.match(file, /\.jpg$/);
  await assert.rejects(fetchCover(db, id, 'https://evil.example/x.jpg', fetchImg), /only be downloaded/);
});
