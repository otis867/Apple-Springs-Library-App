import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, book } from '../helpers.js';
import { addCopies, getEdition, listCopies, updateCopy } from '../../src/services/catalog.js';
import { quickAdd } from '../../src/services/quickadd.js';
import * as shelves from '../../src/services/shelves.js';
import { startSession, checklist } from '../../src/services/inventory.js';

test('shelves are listed in a natural order with their book counts', () => {
  const { db, admin } = setup();
  assert.deepEqual(shelves.shelvesOverview(db).shelves, []);
  for (const n of ['Shelf 10', 'Shelf 2', 'shelf 1']) shelves.createShelf(db, admin.id, { name: n });
  assert.deepEqual(shelves.listShelves(db).map(s => s.name), ['shelf 1', 'Shelf 2', 'Shelf 10']);
  assert.throws(() => shelves.createShelf(db, admin.id, { name: 'SHELF 2' }), /already a shelf/);
  assert.throws(() => shelves.createShelf(db, admin.id, { name: '  ' }), /name/);
});

test('quick add fills one shelf, then the next; a book already in the library asks before adding', async () => {
  process.env.OPENLIBRARY_BASE = 'http://127.0.0.1:9'; process.env.GOOGLE_BOOKS_BASE = 'http://127.0.0.1:9'; process.env.APPLE_BOOKS_BASE = 'http://127.0.0.1:9';
  const { db, admin } = setup();
  const s1 = shelves.createShelf(db, admin.id, { name: 'Shelf 1' }).id, s2 = shelves.createShelf(db, admin.id, { name: 'Shelf 2' }).id;
  const hatchet = book(db, 'Hatchet', 0, { isbn: '9781416936473' });          // in the catalog, no copies yet
  const wonder = book(db, 'Wonder', 1, { isbn: '9780375869020' });            // one copy, not on a shelf

  const a: any = await quickAdd(db, admin, { isbn: '9781416936473', shelf_id: s1 });
  assert.equal(a.status, 'copy_added', 'a book with no copies just gets its first copy');
  const ask: any = await quickAdd(db, admin, { isbn: '9780375869020', shelf_id: s1 });
  assert.equal(ask.status, 'already_have');
  assert.deepEqual(ask.copies.map((c: any) => [c.copy_code, c.shelf, c.shelf_id]), [[wonder.codes[0], null, null]]);
  // “It’s that copy — move it here”
  assert.deepEqual(shelves.shelveCopy(db, admin.id, wonder.codes[0], s1), { copy_code: wonder.codes[0], shelf: 'Shelf 1', shelf_warning: null });
  // Next shelf: “It’s another copy — add it”
  const more: any = await quickAdd(db, admin, { isbn: '9780375869020', shelf_id: s2, add_copy: true });
  assert.equal(more.status, 'copy_added');

  const shelf1 = shelves.shelfCopies(db, s1), shelf2 = shelves.shelfCopies(db, s2);
  assert.deepEqual(shelf1.copies.map((c: any) => c.title).sort(), ['Hatchet', 'Wonder']);
  assert.deepEqual(shelf2.copies.map((c: any) => c.copy_code), [more.copy_code]);
  assert.deepEqual(shelves.listShelves(db).map(s => [s.name, s.copies]), [['Shelf 1', 2], ['Shelf 2', 1]]);
  assert.equal(getEdition(db, hatchet.id).copies[0].shelf, 'Shelf 1');
  assert.equal(listCopies(db, { q: 'Shelf 2' }).rows.length, 1, 'searching copies by shelf name works');
  // A shelf that was deleted meanwhile is reported before anything is saved
  await assert.rejects(quickAdd(db, admin, { isbn: '9780545349239', shelf_id: 999 }), /Shelf was not found/);
});

test('renaming a shelf renames it everywhere; deleting one leaves its books in the library, not on a shelf', () => {
  const { db, admin } = setup();
  const s = shelves.createShelf(db, admin.id, { name: 'Shelf A' }).id;
  const b = book(db, 'Holes', 0);
  const [code] = addCopies(db, admin.id, b.id, 1, { shelf_id: s });
  shelves.updateShelf(db, admin.id, s, { name: 'Fiction A' });
  assert.equal(getEdition(db, b.id).copies[0].shelf, 'Fiction A');
  assert.equal(shelves.deleteShelf(db, admin.id, s).copies, 1);
  const c = getEdition(db, b.id).copies[0];
  assert.equal(c.copy_code, code); assert.equal(c.shelf, null); assert.equal(c.status, 'available');
  const log = db.prepare(`SELECT action FROM audit_events WHERE entity_type = 'shelf' ORDER BY id`).all().map((x: any) => x.action);
  assert.deepEqual(log, ['shelf.created', 'shelf.updated', 'shelf.deleted']);
});

test('a typed location still works when a copy is not on a shelf; one that matches a shelf name is put on it', () => {
  const { db, admin } = setup();
  const s = shelves.createShelf(db, admin.id, { name: 'Shelf 3' }).id;
  const b = book(db, 'Frindle', 0);
  const [typed] = addCopies(db, admin.id, b.id, 1, { shelf_location: 'Display case' });
  const [matched] = addCopies(db, admin.id, b.id, 1, { shelf_location: 'Shelf 3' });   // e.g. from an import
  const byCode = () => Object.fromEntries(getEdition(db, b.id).copies.map((c: any) => [c.copy_code, [c.shelf, c.shelf_id]]));
  assert.deepEqual(byCode(), { [typed]: ['Display case', null], [matched]: ['Shelf 3', s] });
  updateCopy(db, admin.id, typed, { shelf_id: String(s) });
  assert.deepEqual(byCode()[typed], ['Shelf 3', s], 'the shelf wins over the typed location');
  shelves.shelveCopy(db, admin.id, typed, null);
  assert.deepEqual(byCode()[typed], ['Display case', null], 'taken off the shelf: the typed location is shown again');
});

test('inventory can count one shelf', () => {
  const { db, admin } = setup();
  const s1 = shelves.createShelf(db, admin.id, { name: 'Shelf 1' }).id, s10 = shelves.createShelf(db, admin.id, { name: 'Shelf 10' }).id;
  const b = book(db, 'Matilda', 0);
  addCopies(db, admin.id, b.id, 2, { shelf_id: s1 }); addCopies(db, admin.id, b.id, 3, { shelf_id: s10 });
  const id = startSession(db, admin.id, 'Shelf 1 count', { shelf_id: s1 } as any);
  assert.equal(checklist(db, id, '', 1).total, 2, 'only Shelf 1, not Shelf 10');
});

test('All copies leaves out withdrawn copies unless “withdrawn” is chosen; undoing a Quick add erases the mistake', async () => {
  const { db, admin, staff } = setup();
  const { withdrawCopy, checkout } = await import('../../src/services/circulation.js');
  const { undoQuickAdd } = await import('../../src/services/quickadd.js');
  const { createEdition: ce } = await import('../../src/services/catalog.js');
  const b = book(db, 'Kept Book', 3);
  withdrawCopy(db, admin, b.codes[2], 'worn out');
  let r = listCopies(db, {});
  assert.deepEqual(r.rows.map((c: any) => c.copy_code), [b.codes[0], b.codes[1]]);
  assert.equal(r.withdrawn_hidden, 1);
  assert.deepEqual(listCopies(db, { status: 'withdrawn' }).rows.map((c: any) => c.copy_code), [b.codes[2]]);
  // Undo of a scan that added a new book: the book and its copy are gone
  const id = ce(db, admin.id, { title: 'Scanned By Mistake', isbn: '9780439023481', source: 'lookup' } as any);
  const [code] = addCopies(db, admin.id, id, 1, {});
  assert.deepEqual(undoQuickAdd(db, admin, code), { ok: true, erased: true, edition_removed: true });
  assert.equal(db.prepare('SELECT 1 FROM editions WHERE id = ?').get(id), undefined);
  // Undo of an extra copy of a book that was already here: only the copy goes
  const [extra] = addCopies(db, admin.id, b.id, 1, {});
  assert.deepEqual(undoQuickAdd(db, admin, extra), { ok: true, erased: true, edition_removed: false });
  assert.ok(db.prepare('SELECT 1 FROM editions WHERE id = ?').get(b.id));
  // A copy that has been borrowed can't be undone
  const { student } = await import('../helpers.js');
  checkout(db, staff, student(db), [b.codes[0]]);
  assert.throws(() => undoQuickAdd(db, admin, b.codes[0]), /already been borrowed/);
  r = listCopies(db, {});
  assert.equal(r.withdrawn_hidden, 1);
});

test('leftovers from earlier Quick add undos (withdrawn copies, archived books) are erased at start-up', async () => {
  const { db, admin } = setup();
  const { withdrawCopy } = await import('../../src/services/circulation.js');
  const { eraseEarlierUndos } = await import('../../src/services/quickadd.js');
  const lone = book(db, 'Lone Mistake', 1);                       // the old undo withdrew its only copy and archived the book
  withdrawCopy(db, admin, lone.codes[0], 'Added by mistake (quick add undo)');
  db.prepare('UPDATE editions SET is_archived = 1 WHERE id = ?').run(lone.id);
  const keep = book(db, 'Kept', 2);                               // an extra copy undone; the book stays
  withdrawCopy(db, admin, keep.codes[1], 'Added by mistake (quick add undo)');
  const worn = book(db, 'Worn', 1);                               // withdrawn for another reason: not touched
  withdrawCopy(db, admin, worn.codes[0], 'worn out');
  assert.deepEqual(eraseEarlierUndos(db), { copies: 2, books: 1 });
  assert.equal(db.prepare('SELECT 1 FROM editions WHERE id = ?').get(lone.id), undefined);
  assert.equal(db.prepare('SELECT 1 FROM copies WHERE copy_code = ?').get(keep.codes[1]), undefined);
  assert.ok(db.prepare('SELECT 1 FROM copies WHERE copy_code = ?').get(worn.codes[0]), 'other withdrawn copies stay');
  assert.deepEqual(eraseEarlierUndos(db), { copies: 0, books: 0 }, 'nothing to do the next time');
});

test('shelf genres: a book of another genre is pointed out with the shelves it fits; “it belongs here” and moving clear it', async () => {
  process.env.OPENLIBRARY_BASE = 'http://127.0.0.1:9'; process.env.GOOGLE_BOOKS_BASE = 'http://127.0.0.1:9'; process.env.APPLE_BOOKS_BASE = 'http://127.0.0.1:9';
  const { db, admin } = setup();
  const g = (name: string) => (db.prepare('SELECT id FROM genres WHERE name = ?').get(name) as any).id;
  const fantasyShelf = shelves.createShelf(db, admin.id, { name: 'Shelf 1', genre_ids: `${g('Fantasy')},${g('Science fiction')}` }).id;
  const mysteryShelf = shelves.createShelf(db, admin.id, { name: 'Shelf 2', genre_ids: [g('Mystery')] }).id;
  const anything = shelves.createShelf(db, admin.id, { name: 'Display' }).id;
  assert.throws(() => shelves.createShelf(db, admin.id, { name: 'Bad', genre_ids: [99999] }), /no longer exists/);
  assert.deepEqual(shelves.listShelves(db).map(s => [s.name, s.genres!.map(x => x.name)]), [['Display', []], ['Shelf 1', ['Fantasy', 'Science fiction']], ['Shelf 2', ['Mystery']]]);

  const dragon = book(db, 'Dragon Book', 0, { isbn: '9780545349239', primary_genre_id: g('Fantasy') });
  const sleuth = book(db, 'Sleuth Book', 0, { isbn: '9780440414803', primary_genre_id: g('Mystery') });
  const plain = book(db, 'No Genre Book', 0, { isbn: '9780064400558' });

  // Quick add onto the right shelf: no warning. Onto the wrong one: a warning naming the shelf it fits.
  const ok: any = await quickAdd(db, admin, { isbn: '9780545349239', shelf_id: fantasyShelf });
  assert.equal(ok.shelf_warning, null);
  const wrong: any = await quickAdd(db, admin, { isbn: '9780440414803', shelf_id: fantasyShelf });
  assert.equal(wrong.shelf_warning.message, 'This book is Mystery, but “Shelf 1” is for Fantasy and Science fiction. It fits on “Shelf 2”.');
  assert.deepEqual(wrong.shelf_warning.fits, [{ id: mysteryShelf, name: 'Shelf 2' }]);
  // Can’t tell → no warning: a book with no genre, or a shelf with no genres.
  assert.equal(((await quickAdd(db, admin, { isbn: '9780064400558', shelf_id: mysteryShelf })) as any).shelf_warning, null);
  const shown: any = await quickAdd(db, admin, { isbn: '9780440414803', shelf_id: anything, add_copy: true });
  assert.equal(shown.shelf_warning, null);
  // The warning names where the book does fit.
  assert.equal(shelves.shelfWarning(db, dragon.id, mysteryShelf)!.fits[0].name, 'Shelf 1');

  // The Shelves page lists it; the shelf shows the count and marks the copy.
  let o = shelves.shelvesOverview(db);
  assert.deepEqual(o.misplaced.map(m => [m.title, m.shelf, m.genre, m.fits.map(f => f.name)]), [['Sleuth Book', 'Shelf 1', 'Mystery', ['Shelf 2']]]);
  assert.equal(o.shelves.find(s => s.name === 'Shelf 1')!.misplaced, 1);
  assert.deepEqual(shelves.shelfCopies(db, fantasyShelf).copies.map((c: any) => [c.title, !!c.misplaced]), [['Dragon Book', false], ['Sleuth Book', true]]);

  // “It belongs here” silences that copy…
  shelves.copyBelongsHere(db, admin.id, wrong.copy_code);
  assert.equal(shelves.shelvesOverview(db).misplaced.length, 0);
  // …until it moves: put it back on a wrong shelf and it is pointed out again; move it to the right one and it’s fine.
  assert.equal(shelves.shelveCopy(db, admin.id, wrong.copy_code, anything).shelf_warning, null);
  assert.match(shelves.shelveCopy(db, admin.id, wrong.copy_code, fantasyShelf).shelf_warning!.message, /It fits on “Shelf 2”/);
  assert.equal(shelves.shelvesOverview(db).misplaced.length, 1);
  assert.equal(shelves.shelveCopy(db, admin.id, wrong.copy_code, mysteryShelf).shelf_warning, null);
  // Editing the copy’s shelf on its page works the same way.
  updateCopy(db, admin.id, wrong.copy_code, { shelf_id: fantasyShelf });
  assert.equal(shelves.shelvesOverview(db).misplaced.length, 1);
  // Changing the shelf’s genres re-checks everything; a shelf with genres removed takes anything.
  shelves.updateShelf(db, admin.id, fantasyShelf, { genre_ids: '' });
  o = shelves.shelvesOverview(db);
  assert.equal(o.misplaced.length, 0);
  assert.equal(shelves.listShelves(db).find(s => s.name === 'Shelf 1')!.genres!.length, 0);
  // Deleting a shelf removes its genres too.
  shelves.deleteShelf(db, admin.id, mysteryShelf);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM shelf_genres WHERE shelf_id = ?').get(mysteryShelf) as any).n, 0);
  void plain; void sleuth;
});

test('“Put on a shelf” from a book’s page: all copies or the ones picked, with the genre check', () => {
  const { db, admin } = setup();
  const g = (name: string) => (db.prepare('SELECT id FROM genres WHERE name = ?').get(name) as any).id;
  const s1 = shelves.createShelf(db, admin.id, { name: 'Shelf 1', genre_ids: [g('Fantasy')] }).id;
  const s2 = shelves.createShelf(db, admin.id, { name: 'Shelf 2', genre_ids: [g('Mystery')] }).id;
  const b = book(db, 'Clue Book', 3, { primary_genre_id: g('Mystery') });
  const all = shelves.shelveBook(db, admin.id, b.id, s2);
  assert.deepEqual(all, { codes: b.codes, shelf: 'Shelf 2', shelf_warning: null });
  const some = shelves.shelveBook(db, admin.id, b.id, s1, [b.codes[0].toLowerCase()]);
  assert.deepEqual(some.codes, [b.codes[0]]);
  assert.match(some.shelf_warning!.message, /It fits on “Shelf 2”/);
  assert.deepEqual(getEdition(db, b.id).copies.map((c: any) => c.shelf), ['Shelf 1', 'Shelf 2', 'Shelf 2']);
  const other = book(db, 'Other', 1);
  assert.throws(() => shelves.shelveBook(db, admin.id, b.id, s1, [other.codes[0]]), /Not a copy of this book/);
  assert.throws(() => shelves.shelveBook(db, admin.id, book(db, 'No copies', 0).id, s1), /no copies/);
  assert.equal(shelves.shelveBook(db, admin.id, b.id, null).shelf, null, 'taken off the shelf');
});

test('sorting a donation: Quick add tells each book’s genre and the shelves set up for it (main genre first)', async () => {
  process.env.OPENLIBRARY_BASE = 'http://127.0.0.1:9'; process.env.GOOGLE_BOOKS_BASE = 'http://127.0.0.1:9'; process.env.APPLE_BOOKS_BASE = 'http://127.0.0.1:9';
  const { db, admin } = setup();
  const g = (name: string) => (db.prepare('SELECT id FROM genres WHERE name = ?').get(name) as any).id;
  const mixed = shelves.createShelf(db, admin.id, { name: 'Shelf A', genre_ids: [g('Science fiction'), g('Fantasy')] }).id;
  const fantasy = shelves.createShelf(db, admin.id, { name: 'Shelf B', genre_ids: [g('Fantasy')] }).id;
  const dragon = book(db, 'Dragon', 0, { isbn: '9780545349239', primary_genre_id: g('Fantasy') });
  db.prepare('INSERT INTO edition_genres (edition_id, genre_id) VALUES (?, ?)').run(dragon.id, g('Science fiction'));
  book(db, 'No Genre', 0, { isbn: '9780440414803' });
  const r: any = await quickAdd(db, admin, { isbn: '9780545349239' });
  assert.equal(r.status, 'copy_added');
  assert.equal(r.placement.genre, 'Fantasy');
  assert.deepEqual(r.placement.shelves.map((s: any) => s.name).sort(), ['Shelf A', 'Shelf B']);
  assert.ok([mixed, fantasy].includes(r.placement.shelves[0].id));
  const none: any = await quickAdd(db, admin, { isbn: '9780440414803' });
  assert.deepEqual(none.placement, { genre: null, genres: [], shelves: [], goes: null, into: 'shelves' }, 'no genre: no recommendation');
  const again: any = await quickAdd(db, admin, { isbn: '9780545349239' });
  assert.equal(again.status, 'already_have'); assert.equal(again.placement.genre, 'Fantasy', 'also for a book already in the library');
});

test('full shelves and storage cabinets: a book whose shelf is full goes to a cabinet (its genre’s first, then any)', async () => {
  process.env.OPENLIBRARY_BASE = 'http://127.0.0.1:9'; process.env.GOOGLE_BOOKS_BASE = 'http://127.0.0.1:9'; process.env.APPLE_BOOKS_BASE = 'http://127.0.0.1:9';
  const { db, admin } = setup();
  const g = (name: string) => (db.prepare('SELECT id FROM genres WHERE name = ?').get(name) as any).id;
  const s3 = shelves.createShelf(db, admin.id, { name: 'Shelf 3', genre_ids: [g('Fantasy')] }).id;
  const cabA = shelves.createShelf(db, admin.id, { name: 'Cabinet A', genre_ids: [g('Mystery')], is_storage: 'on' }).id;
  const cabB = shelves.createShelf(db, admin.id, { name: 'Cabinet B', is_storage: '1' }).id;
  const dragon = book(db, 'Dragon', 0, { primary_genre_id: g('Fantasy') });
  const sleuth = book(db, 'Sleuth', 0, { primary_genre_id: g('Mystery') });
  const plain = book(db, 'Plain', 0);
  // Room on Shelf 3: goes there.
  assert.deepEqual(shelves.bookPlacement(db, dragon.id).goes, { id: s3, name: 'Shelf 3', storage: false, why: null });
  // Shelf 3 marked full: the any-genre cabinet (Cabinet A is for Mystery).
  shelves.updateShelf(db, admin.id, s3, { is_full: '1' });
  assert.deepEqual(shelves.bookPlacement(db, dragon.id).goes, { id: cabB, name: 'Cabinet B', storage: true, why: 'Shelf 3 is full' });
  assert.deepEqual(shelves.bookPlacement(db, dragon.id).shelves, [{ id: s3, name: 'Shelf 3', copies: 0, full: true }]);
  // A Mystery book with no Mystery shelf: its own cabinet.
  assert.deepEqual(shelves.bookPlacement(db, sleuth.id).goes, { id: cabA, name: 'Cabinet A', storage: true, why: 'No shelf is set up for Mystery' });
  // A full cabinet is skipped; with nothing left, no recommendation.
  shelves.updateShelf(db, admin.id, cabB, { is_full: true });
  assert.equal(shelves.bookPlacement(db, dragon.id).goes, null);
  // Not full any more: back to the shelf. Unticking is saved; leaving it out changes nothing.
  shelves.updateShelf(db, admin.id, s3, { is_full: '0' });
  shelves.updateShelf(db, admin.id, s3, { name: 'Shelf 3' });
  assert.equal(shelves.listShelves(db).find(s => s.id === s3)!.is_full, 0);
  assert.equal(shelves.bookPlacement(db, dragon.id).goes!.name, 'Shelf 3');
  assert.equal(shelves.bookPlacement(db, plain.id).goes, null, 'no genre: no guess');
});

test('students see a stored book as “In storage — ask the librarian”', async () => {
  const { db, admin } = setup();
  const { createApp } = await import('../../src/app.js');
  db.prepare(`INSERT INTO settings (key, value) VALUES ('public_catalog_enabled', 'true') ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();
  const cab = shelves.createShelf(db, admin.id, { name: 'Cabinet B', is_storage: '1' }).id;
  const b = book(db, 'Stored Story', 1);
  db.prepare('UPDATE editions SET is_public = 1').run();
  shelves.shelveCopy(db, admin.id, b.codes[0], cab);
  const server = createApp(db).listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  try {
    const r = await (await fetch(`http://127.0.0.1:${(server.address() as any).port}/api/public/search?q=Stored`)).json();
    assert.equal(r.rows[0].shelf, 'In storage — ask the librarian');
  } finally { server.close(); }
});

test('sorting a donation into cabinets: regular shelves are skipped; its genre’s cabinet, else the Misc. cabinet', async () => {
  process.env.OPENLIBRARY_BASE = 'http://127.0.0.1:9'; process.env.GOOGLE_BOOKS_BASE = 'http://127.0.0.1:9'; process.env.APPLE_BOOKS_BASE = 'http://127.0.0.1:9';
  const { db, admin } = setup();
  const g = (name: string) => (db.prepare('SELECT id FROM genres WHERE name = ?').get(name) as any).id;
  shelves.createShelf(db, admin.id, { name: 'Fantasy shelf', genre_ids: [g('Fantasy')] });            // a shelf with room
  shelves.createShelf(db, admin.id, { name: 'Shelf for anything' });
  const fantasyCab = shelves.createShelf(db, admin.id, { name: 'Cabinet 1', genre_ids: [g('Fantasy')], is_storage: '1' }).id;
  const misc = shelves.createShelf(db, admin.id, { name: 'Misc.', is_storage: '1' }).id;
  const dragon = book(db, 'Dragon', 0, { primary_genre_id: g('Fantasy') });
  const life = book(db, 'A Life', 0, { primary_genre_id: g('Biography') });
  const plain = book(db, 'Plain', 0);
  // Shelves first (the default): the Fantasy shelf.
  assert.equal(shelves.bookPlacement(db, dragon.id).goes!.name, 'Fantasy shelf');
  // Into cabinets: the Fantasy cabinet; a Biography book (no cabinet of its own) goes to Misc.
  assert.deepEqual(shelves.bookPlacement(db, dragon.id, { into: 'cabinets' }).goes, { id: fantasyCab, name: 'Cabinet 1', storage: true, why: null });
  assert.deepEqual(shelves.bookPlacement(db, life.id, { into: 'cabinets' }).goes, { id: misc, name: 'Misc.', storage: true, why: null });
  assert.deepEqual(shelves.bookPlacement(db, dragon.id, { into: 'cabinets' }).shelves, [], 'no shelves offered');
  // Fantasy cabinet full: Misc. Misc full too: nowhere, said plainly by the page.
  shelves.updateShelf(db, admin.id, fantasyCab, { is_full: '1' });
  assert.equal(shelves.bookPlacement(db, dragon.id, { into: 'cabinets' }).goes!.name, 'Misc.');
  shelves.updateShelf(db, admin.id, misc, { is_full: '1' });
  assert.equal(shelves.bookPlacement(db, dragon.id, { into: 'cabinets' }).goes, null);
  assert.equal(shelves.bookPlacement(db, plain.id, { into: 'cabinets' }).goes, null, 'no genre: no guess');
  // Quick add passes the choice through.
  shelves.updateShelf(db, admin.id, misc, { is_full: '0' });
  book(db, 'Scanned Dragon', 0, { isbn: '9780545349239', primary_genre_id: g('Fantasy') });
  const r: any = await quickAdd(db, admin, { isbn: '9780545349239', sort_into: 'cabinets' });
  assert.equal(r.status, 'copy_added');
  assert.equal(r.placement.into, 'cabinets');
  assert.equal(r.placement.goes.name, 'Misc.', 'the Fantasy cabinet is still full');
});

test('Not on a shelf: lists books without a shelf (newest first) with where each would go; withdrawn and shelved ones left out', async () => {
  const { db, admin } = setup();
  const g = (name: string) => (db.prepare('SELECT id FROM genres WHERE name = ?').get(name) as any).id;
  const shelf = shelves.createShelf(db, admin.id, { name: 'Fantasy shelf', genre_ids: [g('Fantasy')] }).id;
  const cab = shelves.createShelf(db, admin.id, { name: 'Misc.', is_storage: '1' }).id;
  book(db, 'Dragon', 2, { primary_genre_id: g('Fantasy') });
  book(db, 'Clue', 1, { primary_genre_id: g('Mystery') });
  const plain = book(db, 'Plain', 1);
  const gone = book(db, 'Gone', 1);
  db.prepare(`UPDATE copies SET status = 'withdrawn' WHERE edition_id = ?`).run(gone.id);
  const [shelved] = listCopies(db, { q: 'Dragon' }).rows.map((c: any) => c.copy_code);
  updateCopy(db, admin.id, shelved, { shelf_id: shelf });
  db.prepare(`UPDATE copies SET created_at = '2020-01-01T00:00:00.000Z' WHERE edition_id = ?`).run(plain.id);

  const r = shelves.unshelvedCopies(db);
  assert.equal(r.total, 3);
  assert.deepEqual(r.copies.map((c: any) => c.title).sort(), ['Clue', 'Dragon', 'Plain']);
  assert.equal(r.copies[r.copies.length - 1].title, 'Plain', 'oldest last');
  const by = Object.fromEntries(r.copies.map((c: any) => [c.title, c]));
  assert.equal(by.Dragon.goes.name, 'Fantasy shelf');
  assert.equal(by.Dragon.cabinet.name, 'Misc.');
  assert.equal(by.Clue.goes.name, 'Misc.', 'no Mystery shelf: the cabinet for anything');
  assert.equal(by.Plain.goes, null, 'no genre: no guess');
  assert.equal(by.Plain.genre, null);
  // Once it's put away, it leaves the list.
  shelves.shelveCopy(db, admin.id, by.Clue.copy_code, cab);
  assert.equal(shelves.unshelvedCopies(db).total, 2);
  assert.equal(shelves.shelvesOverview(db).copies_not_on_a_shelf, 2);
});
