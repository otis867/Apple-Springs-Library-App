import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, book } from '../helpers.js';
import { startFill, fillStatus } from '../../src/services/fillDetails.js';
import { missingDetailsCount } from '../../src/services/flags.js';
import { getEdition, updateEdition } from '../../src/services/catalog.js';

test('Fill in missing details: only blanks are filled, typed fields are kept, the best working cover is saved', async () => {
  const { db, admin } = setup();
  const genre = (db.prepare(`SELECT id FROM genres WHERE name = 'Mystery'`).get() as any).id;
  const a = book(db, 'Holes', 1, { isbn: '9780440414803', authors: '' });
  const typed = book(db, 'Typed Book', 1, { isbn: '9780064400558', authors: 'Staff Typed' });
  const v = (db.prepare('SELECT version FROM editions WHERE id = ?').get(typed.id) as any).version;
  updateEdition(db, admin.id, typed.id, v, { description: 'Our own words.' });          // typed by staff
  book(db, 'No ISBN Book', 1, { authors: '' });                                         // can't be looked up
  const unknown = book(db, 'Mystery Pamphlet', 1, { isbn: '9781111111111', authors: '' });
  const proposal = (title: string) => ({ found: true as const, sources: {}, proposal: { title, authors: 'Louis Sachar', description: 'Stanley Yelnats is under a curse.',
    pub_year: 1998, primary_genre_id: genre, tags: ['Camps', 'Friendship'], publisher: 'Yearling' },
    covers: [{ url: 'https://broken.example/cover.jpg', source: 'Open Library' }, { url: 'https://is1-ssl.mzstatic.com/a/1000x1000bb.jpg', source: 'Apple Books' }] });
  const asked: string[] = [], downloaded: string[] = [];
  const st = startFill(db, admin.id, {
    pauseMs: 0,
    lookup: async (isbn) => { asked.push(isbn); return isbn === '9781111111111' ? { found: false, proposal: {}, sources: {} } : proposal('X'); },
    coverFetch: async (db2, id, url) => {
      if (url.includes('broken')) throw new Error('HTTP 404');
      downloaded.push(url); db2.prepare(`UPDATE editions SET cover_file = 'c.jpg' WHERE id = ?`).run(id); return 'c.jpg';
    },
  }) as any;
  assert.equal(st.running, true); assert.equal(st.total, 3, 'books with an ISBN only');
  await st.finished;
  const s = fillStatus();
  assert.deepEqual({ done: s.done, filled: s.filled, covers: s.covers, not_found: s.not_found, running: s.running }, { done: 3, filled: 2, covers: 2, not_found: 1, running: false });
  assert.equal(asked.length, 3);
  const h = getEdition(db, a.id);
  assert.equal(h.authors, 'Louis Sachar'); assert.equal(h.description, 'Stanley Yelnats is under a curse.'); assert.equal(h.pub_year, 1998);
  assert.equal(h.primary_genre_id, genre); assert.deepEqual(h.tags.map((t: any) => t.name ?? t).sort(), ['Camps', 'Friendship']);
  assert.equal(h.cover_file, 'c.jpg'); assert.deepEqual(downloaded, ['https://is1-ssl.mzstatic.com/a/1000x1000bb.jpg', 'https://is1-ssl.mzstatic.com/a/1000x1000bb.jpg'], 'skips a picture that won’t download');
  const t = getEdition(db, typed.id);
  assert.equal(t.authors, 'Staff Typed', 'existing value kept'); assert.equal(t.description, 'Our own words.', 'typed by staff: kept');
  assert.equal(t.pub_year, 1998, 'blank year filled');
  assert.equal(getEdition(db, unknown.id).authors, null, 'not found: untouched');
  assert.ok(missingDetailsCount(db) >= 2, 'the no-ISBN and not-found books are still listed');
  assert.ok(db.prepare(`SELECT 1 FROM audit_events WHERE action = 'catalog.missing_filled'`).get());
});

test('Fill in missing details stops when the book services can’t be reached', async () => {
  const { db, admin } = setup();
  book(db, 'A', 1, { isbn: '9780440414803', authors: '' }); book(db, 'B', 1, { isbn: '9780064400558', authors: '' });
  let n = 0;
  const st = startFill(db, admin.id, { pauseMs: 0, lookup: async () => { n++; return { error: 'Could not reach the ISBN lookup services (the network may be offline).' }; } }) as any;
  await st.finished;
  assert.equal(n, 1, 'stops at the first sign of being offline');
  assert.match(fillStatus().stopped!, /Could not reach/);
});

test('Fill in missing details also stops when the book services are busy', async () => {
  const { db, admin } = setup();
  book(db, 'A', 1, { isbn: '9780440414803', authors: '' }); book(db, 'B', 1, { isbn: '9780064400558', authors: '' });
  let n = 0;
  const st = startFill(db, admin.id, { pauseMs: 0, lookup: async () => { n++; return { error: 'The online book services are busy or slow right now (the internet is working). You can save the book now and retry the lookup later.' }; } }) as any;
  await st.finished;
  assert.equal(n, 1, 'stops instead of asking a busy service again and again');
  assert.match(fillStatus().stopped!, /busy/);
});
