// Browser test for filling shelves in Quick add: first shelf, scan, “already in the library” question, next shelf.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { chromium, type Browser, type Page } from 'playwright';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asl-e2e-shelves-'));
process.env.DATA_DIR = tmp;
process.env.BACKUP_KEY_FILE = path.join(tmp, 'keys', 'backup.key');
process.env.OPENLIBRARY_BASE = 'http://127.0.0.1:9'; process.env.GOOGLE_BOOKS_BASE = 'http://127.0.0.1:9'; process.env.APPLE_BOOKS_BASE = 'http://127.0.0.1:9';   // no internet lookups in this test
const { openDb, migrate } = await import('../../src/db/database.js');
const { createApp } = await import('../../src/app.js');
const { hashPassword } = await import('../../src/services/auth.js');
const { createEdition, addCopies } = await import('../../src/services/catalog.js');

const db = openDb(path.join(tmp, 'library.db'));
migrate(db);
db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id, must_change_pw) VALUES ('admin', 'E2E Admin', ?, 1, 0)`).run(hashPassword('my-own-password-1'));
db.prepare(`INSERT INTO settings (key, value) VALUES ('public_catalog_enabled', 'true') ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();
const westing = createEdition(db, 1, { title: 'The Westing Game', authors: 'Ellen Raskin', isbn: '9780142401200', confirm_distinct_reason: 'test' });
const [westingCopy] = addCopies(db, 1, westing, 1, {});
const holes = createEdition(db, 1, { title: 'Holes', authors: 'Louis Sachar', isbn: '9780440414803', confirm_distinct_reason: 'test' });

let server: any, base = '', browser: Browser, page: Page;
before(async () => {
  server = createApp(db).listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
  page = await browser.newPage();
  page.on('pageerror', e => { throw e; });
});
after(async () => { await browser?.close(); server?.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const dlg = () => page.locator('dialog[open]');
const scan = async (isbn: string) => { await page.getByLabel('Scan or type an ISBN').fill(isbn); await page.getByLabel('Scan or type an ISBN').press('Enter'); };

test('fill Shelf 1, answer “already in the library”, then move on to Shelf 2', async () => {
  await page.goto(base);
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('my-own-password-1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
  await page.locator('nav').getByRole('link', { name: 'Quick add' }).click();
  await page.getByText('No shelf picked').waitFor();

  await page.getByRole('button', { name: 'Add your first shelf' }).click();
  assert.equal(await dlg().getByLabel('Shelf name').inputValue(), 'Shelf 1');
  await dlg().getByRole('button', { name: 'Add and start filling it' }).click();
  await page.locator('.shelf-name', { hasText: 'Shelf 1' }).waitFor();

  // A book in the catalog with no copies yet: its first copy goes on Shelf 1.
  await scan('9780440414803');
  await page.getByText('Added “Holes”').waitFor();
  await page.getByText('1 book scanned onto this shelf so far').waitFor();
  // A book that already has a copy: asks; the one in hand is that copy → put ours on this shelf.
  await scan('9780142401200');
  await page.getByText('Already in the library: “The Westing Game”').waitFor();
  assert.match(await page.locator('.alert', { hasText: 'Already in the library' }).innerText(), /You already have 1 copy\. Add this one as another copy\?/);
  await page.getByRole('button', { name: 'Put ours on Shelf 1' }).click();
  await page.getByText('Put “The Westing Game” on Shelf 1').waitFor();
  await page.getByText('2 books scanned onto this shelf so far').waitFor();

  // Done with this shelf → a new shelf, name suggested.
  await page.getByRole('button', { name: 'Done with this shelf → new shelf' }).click();
  assert.equal(await dlg().getByLabel('Shelf name').inputValue(), 'Shelf 2');
  await dlg().getByRole('button', { name: 'Add and start filling it' }).click();
  await page.locator('.shelf-name', { hasText: 'Shelf 2' }).waitFor();
  await scan('9780142401200');
  await page.getByRole('button', { name: 'Add as a copy' }).click();
  await page.getByText('Another copy of “The Westing Game”').waitFor();

  const shelfOf = (code: string) => (db.prepare('SELECT s.name FROM copies c JOIN shelves s ON s.id = c.shelf_id WHERE c.copy_code = ?').get(code) as any)?.name;
  assert.equal(shelfOf(westingCopy), 'Shelf 1');
  const holesCopy = (db.prepare('SELECT copy_code FROM copies WHERE edition_id = ?').get(holes) as any).copy_code;
  assert.equal(shelfOf(holesCopy), 'Shelf 1');
  const second = (db.prepare('SELECT copy_code FROM copies WHERE edition_id = ? ORDER BY id DESC').get(westing) as any).copy_code;
  assert.equal(shelfOf(second), 'Shelf 2');

  // The shelf is remembered after a reload.
  await page.reload();
  await page.locator('.shelf-name', { hasText: 'Shelf 2' }).waitFor();

  // Shelves page: open Shelf 1 to see its books; the student catalog shows the shelf.
  await page.goto(`${base}/#/shelves`);
  await page.getByText('Shelf 1 · 2 books').click();
  await page.getByRole('link', { name: 'Holes' }).waitFor();
  await page.getByRole('link', { name: 'The Westing Game' }).waitFor();
  const r = await (await fetch(`${base}/api/public/search?q=Holes`)).json();
  assert.equal(r.rows[0].shelf, 'Shelf 1');
});

test('shelf genres: tick genres for a shelf; a book of another genre gets a “Wrong shelf?” warning with a fix', async () => {
  const g = (name: string) => (db.prepare('SELECT id FROM genres WHERE name = ?').get(name) as any).id;
  const dragons = createEdition(db, 1, { title: 'Dragon Rider', authors: 'Cornelia Funke', isbn: '9780439456951', primary_genre_id: g('Fantasy'), confirm_distinct_reason: 'test' });
  createEdition(db, 1, { title: 'Chasing Vermeer', authors: 'Blue Balliett', isbn: '9780439372947', primary_genre_id: g('Mystery'), confirm_distinct_reason: 'test' });
  // A new shelf, made in Quick add, for Fantasy.
  await page.goto(`${base}/#/catalog/quick`);
  await page.getByRole('button', { name: 'New shelf…' }).click();
  await dlg().getByLabel('Shelf name').fill('Fantasy shelf');
  await dlg().getByLabel('Fantasy', { exact: true }).check();
  await dlg().getByRole('button', { name: 'Add and start filling it' }).click();
  await page.getByText('For: Fantasy — other genres get a “wrong shelf?” warning').waitFor();
  await scan('9780439456951');
  await page.getByText('Added “Dragon Rider”').waitFor();
  assert.equal(await page.getByText('Wrong shelf?', { exact: true }).count(), 0, 'a fantasy book fits');
  // A mystery shelf, from the Shelves page.
  await page.goto(`${base}/#/shelves`);
  await page.getByRole('button', { name: 'Add a shelf' }).click();
  await dlg().getByLabel('Shelf name').fill('Mystery shelf');
  await dlg().getByLabel('Mystery', { exact: true }).check();
  await dlg().getByRole('button', { name: 'Add shelf' }).click();
  await page.locator('summary', { hasText: 'Mystery shelf' }).getByText('for Mystery').waitFor();
  // Back in Quick add on the Fantasy shelf: a mystery is pointed out, with a one-click move.
  await page.goto(`${base}/#/catalog/quick`);
  await page.locator('#fillshelf').selectOption({ label: 'Fantasy shelf' });
  await scan('9780439372947');
  await page.getByText('This book is Mystery, but “Fantasy shelf” is for Fantasy. It fits on “Mystery shelf”.').waitFor();
  // Leave it there for now: the Shelves page lists it.
  await page.goto(`${base}/#/shelves`);
  await page.getByText('1 book may be on the wrong shelf').waitFor();
  const row = page.locator('.misplaced tbody tr', { hasText: 'Chasing Vermeer' });
  assert.match(await row.innerText(), /Mystery[\s\S]*Fantasy shelf[\s\S]*Mystery shelf/);
  await row.getByRole('button', { name: 'Move to Mystery shelf' }).click();
  await page.locator('.misplaced').waitFor({ state: 'detached' });
  const shelf = (db.prepare(`SELECT s.name FROM copies c JOIN shelves s ON s.id = c.shelf_id JOIN editions e ON e.id = c.edition_id WHERE e.title = 'Chasing Vermeer'`).get() as any).name;
  assert.equal(shelf, 'Mystery shelf');
  // Quick add's own “Move it to …” button works too.
  await page.goto(`${base}/#/catalog/quick`);
  await page.locator('#fillshelf').selectOption({ label: 'Mystery shelf' });
  await scan('9780439456951');
  await page.getByRole('button', { name: 'Add as a copy' }).click();
  await page.getByRole('button', { name: 'Move it to “Fantasy shelf”' }).click();
  await page.getByText(/Moved copy \w+ to “Fantasy shelf”/).waitFor();
  const last = (db.prepare(`SELECT s.name FROM copies c JOIN shelves s ON s.id = c.shelf_id WHERE c.edition_id = ? ORDER BY c.id DESC`).get(dragons) as any).name;
  assert.equal(last, 'Fantasy shelf');
});

test('a book already in the catalog: “Put on a shelf” on its page, including a brand-new shelf and a book with no copies', async () => {
  const g = (name: string) => (db.prepare('SELECT id FROM genres WHERE name = ?').get(name) as any).id;
  const old = createEdition(db, 1, { title: 'Bridge to Terabithia', authors: 'Katherine Paterson', primary_genre_id: g('Fiction'), confirm_distinct_reason: 'test' });
  const codes = addCopies(db, 1, old, 2, {});
  await page.goto(`${base}/#/catalog/${old}`);
  await page.getByRole('button', { name: 'Put on a shelf' }).click();
  await dlg().getByLabel('Or make a new shelf').fill('Fiction A');
  await dlg().getByRole('checkbox', { name: codes[1] }).uncheck();               // only the first copy
  await dlg().getByRole('button', { name: 'Put on shelf' }).click();
  await page.getByText(`Copy ${codes[0]} put on “Fiction A”.`).waitFor();
  const shelfOf = (code: string) => (db.prepare('SELECT s.name FROM copies c LEFT JOIN shelves s ON s.id = c.shelf_id WHERE c.copy_code = ?').get(code) as any)?.name ?? null;
  assert.equal(shelfOf(codes[0]), 'Fiction A'); assert.equal(shelfOf(codes[1]), null);
  // Both copies onto the Fantasy shelf: a fiction book gets the “Wrong shelf?” warning, and “They belong here” keeps them.
  await page.getByRole('button', { name: 'Put on a shelf' }).click();
  await dlg().getByLabel('Shelf', { exact: true }).selectOption({ label: 'Fantasy shelf' });
  await dlg().getByText('For: Fantasy').waitFor();
  await dlg().getByRole('button', { name: 'Put on shelf' }).click();
  await page.getByText('2 copies put on “Fantasy shelf”.').waitFor();
  await page.getByText('This book is Fiction, but “Fantasy shelf” is for Fantasy.', { exact: false }).waitFor();
  await page.getByRole('button', { name: 'They belong here' }).click();
  await page.getByText('OK — 2 copies stay on “Fantasy shelf”.').waitFor();
  assert.equal(shelfOf(codes[1]), 'Fantasy shelf');
  assert.equal((db.prepare('SELECT COUNT(*) n FROM copies WHERE edition_id = ? AND shelf_ok = 1').get(old) as any).n, 2);
  // A catalogued book with no copies yet: the button adds copies straight onto the shelf.
  const none = createEdition(db, 1, { title: 'Island of the Blue Dolphins', authors: "Scott O'Dell", confirm_distinct_reason: 'test' });
  await page.goto(`${base}/#/catalog/${none}`);
  await page.getByRole('button', { name: 'Put on a shelf' }).click();
  await dlg().getByLabel('How many copies').fill('2');
  await dlg().getByLabel('Shelf').selectOption({ label: 'Fiction A' });
  await dlg().getByRole('button', { name: 'Add to shelf' }).click();
  await page.getByText(/Added 2 copies \(.+\) on “Fiction A”\./).waitFor();
  assert.equal((db.prepare(`SELECT COUNT(*) n FROM copies c JOIN shelves s ON s.id = c.shelf_id WHERE c.edition_id = ? AND s.name = 'Fiction A'`).get(none) as any).n, 2);
});

test('Quick add → Sort a donation: each book shows its genre and its shelf; one click or automatic shelving', async () => {
  const g = (name: string) => (db.prepare('SELECT id FROM genres WHERE name = ?').get(name) as any).id;
  createEdition(db, 1, { title: 'Donated Dragons', authors: 'Kind Donor', isbn: '9780062315007', primary_genre_id: g('Fantasy'), confirm_distinct_reason: 'test' });
  createEdition(db, 1, { title: 'Donated Detective', authors: 'Kind Donor', isbn: '9780307474278', primary_genre_id: g('Mystery'), confirm_distinct_reason: 'test' });
  createEdition(db, 1, { title: 'Donated Puzzle', authors: 'Kind Donor', isbn: '9780141439518', confirm_distinct_reason: 'test' });
  await page.goto(`${base}/#/catalog/quick`);
  assert.match(await page.locator('.quickadd-intro').innerText(), /^Fill your shelves one at a time/);
  await page.getByRole('tab', { name: 'Sort a donation' }).click();
  await page.getByText('This donation').waitFor();
  // The top of the page now describes sorting a donation, not filling shelves.
  await page.getByRole('heading', { name: 'Quick add: sort a donation' }).waitFor();
  const intro = await page.locator('.quickadd-intro').innerText();
  assert.match(intro, /^Got a box of donated books\?/); assert.doesNotMatch(intro, /Fill your shelves/);
  await scan('9780062315007');
  const first = page.locator('.placement').first();
  await first.locator('.placement-genre', { hasText: 'Fantasy' }).waitFor();
  assert.match(await first.innerText(), /Goes on Fantasy shelf/);
  await first.getByRole('button', { name: 'Put it on Fantasy shelf' }).click();
  await first.getByText('✓ Put on Fantasy shelf').waitFor();
  const shelfOf = (t: string) => (db.prepare(`SELECT s.name FROM copies c JOIN editions e ON e.id = c.edition_id LEFT JOIN shelves s ON s.id = c.shelf_id WHERE e.title = ? ORDER BY c.id DESC`).get(t) as any)?.name ?? null;
  assert.equal(shelfOf('Donated Dragons'), 'Fantasy shelf');
  // Automatic: the next book goes straight onto its shelf.
  await page.getByLabel('Put each book on its shelf automatically').check();
  await scan('9780307474278');
  await page.locator('.placement').first().getByText('✓ Put on Mystery shelf').waitFor();
  assert.equal(shelfOf('Donated Detective'), 'Mystery shelf');
  // No genre: says so; the book is still added, not on a shelf.
  await scan('9780141439518');
  await page.locator('.placement').first().locator('.placement-genre', { hasText: 'Genre not known' }).waitFor();
  assert.equal(shelfOf('Donated Puzzle'), null);
  await page.getByText('3 books sorted so far.').waitFor();
  assert.match(await page.locator('.donation-card').innerText(), /Fantasy 1[\s\S]*Put on: .*Fantasy shelf 1/);
});

test('a full shelf sends donated books to a storage cabinet', async () => {
  const g = (name: string) => (db.prepare('SELECT id FROM genres WHERE name = ?').get(name) as any).id;
  createEdition(db, 1, { title: 'Overflow Dragons', authors: 'Kind Donor', isbn: '9780439064873', primary_genre_id: g('Fantasy'), confirm_distinct_reason: 'test' });
  await page.goto(`${base}/#/shelves`);
  // A storage cabinet for anything.
  await page.getByRole('button', { name: 'Add a shelf' }).click();
  await dlg().getByLabel('Shelf name').fill('Back cabinet');
  await dlg().getByText('This is a storage cabinet').click();
  await dlg().getByRole('button', { name: 'Add shelf' }).click();
  await page.locator('summary', { hasText: 'Back cabinet' }).getByText('Storage cabinet').waitFor();
  // The Fantasy shelf is full.
  const fantasy = page.locator('details.shelf-row', { has: page.locator('summary', { hasText: 'Fantasy shelf' }) });
  await fantasy.locator('summary').click();
  await fantasy.getByRole('button', { name: 'Mark full' }).click();
  await page.locator('summary', { hasText: 'Fantasy shelf' }).getByText('Full', { exact: true }).waitFor();
  // Sorting a donation: the Fantasy book is sent to the cabinet.
  await page.goto(`${base}/#/catalog/quick`);
  await page.getByRole('tab', { name: 'Sort a donation' }).click();
  await scan('9780439064873');
  const box = page.locator('.placement').first();
  await box.getByText('Fantasy shelf is full —').waitFor();
  assert.match(await box.innerText(), /Put it in Back cabinet \(storage\)/);
  await box.getByRole('button', { name: 'Put it in Back cabinet' }).click();
  await box.getByText('✓ Put in Back cabinet').waitFor();
  const where = (db.prepare(`SELECT s.name FROM copies c JOIN editions e ON e.id = c.edition_id JOIN shelves s ON s.id = c.shelf_id WHERE e.title = 'Overflow Dragons'`).get() as any).name;
  assert.equal(where, 'Back cabinet');
  // Unticking “full” in the shelf's settings is saved.
  await page.goto(`${base}/#/shelves`);
  await fantasy.locator('summary').click();
  await fantasy.getByRole('button', { name: 'Edit name, notes and genres' }).click();
  await dlg().getByText('This shelf is full').click();
  await dlg().getByRole('button', { name: 'Save' }).click();
  await page.locator('summary', { hasText: 'Fantasy shelf' }).getByText('Full', { exact: true }).waitFor({ state: 'detached' });
  assert.equal((db.prepare(`SELECT is_full FROM shelves WHERE name = 'Fantasy shelf'`).get() as any).is_full, 0);
});

test('Fill a shelf → “A cabinet”: fill storage cabinets one at a time, the same way as shelves', async () => {
  createEdition(db, 1, { title: 'Cabinet Book One', authors: 'Box Donor', isbn: '9780064400558', confirm_distinct_reason: 'test' });
  createEdition(db, 1, { title: 'Cabinet Book Two', authors: 'Box Donor', isbn: '9780545349239', confirm_distinct_reason: 'test' });
  await page.goto(`${base}/#/catalog/quick`);
  await page.locator('.shelf-banner').waitFor();
  // Filling shelves: the cabinets aren't in the list.
  assert.ok(await page.getByRole('radio', { name: 'A shelf' }).isChecked());
  const options = () => page.locator('#fillshelf option').allInnerTexts();
  assert.ok(!(await options()).some(o => /cabinet/i.test(o)), String(await options()));

  // Filling cabinets: only cabinets, and the first one is picked.
  await page.getByRole('radio', { name: 'A cabinet' }).check();
  await page.locator('.shelf-name', { hasText: 'Back cabinet' }).waitFor();
  assert.deepEqual(await options(), ['Not in a cabinet', 'Back cabinet']);
  assert.equal(await page.locator('label[for=fillshelf]').innerText(), 'Or pick a cabinet');
  await page.getByRole('button', { name: 'New cabinet…' }).waitFor();
  await scan('9780064400558');
  await page.getByText('Added “Cabinet Book One”').waitFor();
  assert.match(await page.locator('.alert', { hasText: 'Cabinet Book One' }).innerText(), /in Back cabinet/);
  await page.getByText('1 book put in this cabinet so far').waitFor();

  // Done with this cabinet → a new cabinet, already set up as a storage cabinet.
  await page.getByRole('button', { name: 'Done with this cabinet → new cabinet' }).click();
  await dlg().getByRole('heading', { name: 'New cabinet' }).waitFor();
  assert.equal(await dlg().getByLabel('Shelf name').inputValue(), 'Cabinet 1');
  assert.ok(await dlg().getByRole('checkbox', { name: /This is a storage cabinet/ }).isChecked());
  await dlg().getByRole('button', { name: 'Add and start filling it' }).click();
  await page.locator('.shelf-name', { hasText: 'Cabinet 1' }).waitFor();
  await scan('9780545349239');
  await page.getByText('Added “Cabinet Book Two”').waitFor();
  const placeOf = (title: string) => db.prepare(`SELECT s.name, s.is_storage FROM copies c JOIN editions e ON e.id = c.edition_id JOIN shelves s ON s.id = c.shelf_id WHERE e.title = ?`).get(title) as any;
  assert.deepEqual({ ...placeOf('Cabinet Book One') }, { name: 'Back cabinet', is_storage: 1 });
  assert.deepEqual({ ...placeOf('Cabinet Book Two') }, { name: 'Cabinet 1', is_storage: 1 });

  // Remembered after a reload: still filling Cabinet 1.
  await page.reload();
  await page.locator('.shelf-name', { hasText: 'Cabinet 1' }).waitFor();
  assert.ok(await page.getByRole('radio', { name: 'A cabinet' }).isChecked());
  assert.equal(await page.getByRole('button', { name: /^Done with this cabinet/ }).count(), 1);

  // Back to shelves: a shelf is picked again, and no cabinets are listed.
  await page.getByRole('radio', { name: 'A shelf' }).check();
  await page.getByRole('button', { name: /^Done with this shelf/ }).waitFor();
  assert.ok(!(await options()).some(o => /cabinet/i.test(o)));
});

test('Sort a donation → “Sort into: Cabinets”: every book goes to a cabinet (its genre’s, else the one for anything), even with shelves set up', async () => {
  const g = (name: string) => (db.prepare('SELECT id FROM genres WHERE name = ?').get(name) as any).id;
  const cab = Number(db.prepare(`INSERT INTO shelves (name, is_storage) VALUES ('Fantasy cabinet', 1)`).run().lastInsertRowid);
  db.prepare('INSERT INTO shelf_genres (shelf_id, genre_id) VALUES (?, ?)').run(cab, g('Fantasy'));
  createEdition(db, 1, { title: 'Boxed Wizard', authors: 'Kind Donor', isbn: '9780439708180', primary_genre_id: g('Fantasy'), confirm_distinct_reason: 'test' });
  createEdition(db, 1, { title: 'Boxed Clue', authors: 'Kind Donor', isbn: '9780316015844', primary_genre_id: g('Mystery'), confirm_distinct_reason: 'test' });
  const placeOf = (t: string) => (db.prepare(`SELECT s.name FROM copies c JOIN editions e ON e.id = c.edition_id LEFT JOIN shelves s ON s.id = c.shelf_id WHERE e.title = ? ORDER BY c.id DESC`).get(t) as any)?.name ?? null;

  await page.goto(`${base}/#/catalog/quick`);
  await page.getByRole('tab', { name: 'Sort a donation' }).click();
  assert.ok(await page.getByRole('radio', { name: 'Shelves' }).isChecked(), 'shelves first, as before');
  await page.getByRole('radio', { name: 'Cabinets' }).check();
  await page.getByText('Regular shelves are skipped').waitFor();
  await page.getByLabel('Put each book in its cabinet automatically').check();

  // A Fantasy book: the Fantasy cabinet, not the Fantasy shelf (which has room).
  await scan('9780439708180');
  const first = page.locator('.placement').first();
  await first.locator('.placement-genre', { hasText: 'Fantasy' }).waitFor();
  await first.getByText('✓ Put in Fantasy cabinet').waitFor();
  assert.doesNotMatch(await first.innerText(), /No shelf is set up|shelf/i);
  assert.equal(placeOf('Boxed Wizard'), 'Fantasy cabinet');
  // A Mystery book (a Mystery shelf exists, but no Mystery cabinet): the cabinet for anything.
  await scan('9780316015844');
  await page.locator('.placement').first().getByText('✓ Put in Back cabinet').waitFor();
  assert.equal(placeOf('Boxed Clue'), 'Back cabinet');
  assert.match(await page.locator('.donation-card').innerText(), /Put in: .*Fantasy cabinet 1/);

  // Remembered on this computer.
  await page.reload();
  await page.getByRole('tab', { name: 'Sort a donation' }).click();
  assert.ok(await page.getByRole('radio', { name: 'Cabinets' }).isChecked());
  await page.getByRole('radio', { name: 'Shelves' }).check();
  await page.getByLabel('Put each book on its shelf automatically').waitFor();
});

test('Not on a shelf: find books that were scanned but never put away, and put them on a shelf or in a cabinet', async () => {
  const g = (name: string) => (db.prepare('SELECT id FROM genres WHERE name = ?').get(name) as any).id;
  const lamb = createEdition(db, 1, { title: 'Lost Lamb', authors: 'Shelf Finder', primary_genre_id: g('Fantasy'), confirm_distinct_reason: 'test' });
  const [lamb1, lamb2] = addCopies(db, 1, lamb, 2, {});
  const lone = createEdition(db, 1, { title: 'Lone Clue', authors: 'Shelf Finder', primary_genre_id: g('Mystery'), confirm_distinct_reason: 'test' });
  const [lone1] = addCopies(db, 1, lone, 1, {});
  const placeOf = (code: string) => (db.prepare('SELECT s.name FROM copies c LEFT JOIN shelves s ON s.id = c.shelf_id WHERE c.copy_code = ?').get(code) as any)?.name ?? null;

  // From the Shelves page.
  await page.goto(`${base}/#/shelves`);
  await page.getByRole('link', { name: 'See them and put them away' }).click();
  await page.getByRole('heading', { name: 'Not on a shelf' }).waitFor();
  const row = (code: string) => page.locator('tr', { has: page.getByRole('link', { name: code, exact: true }) });
  await row(lamb1).waitFor();
  assert.match(await row(lamb1).innerText(), /Lost Lamb[\s\S]*Fantasy/);
  // Search narrows the list.
  await page.getByLabel('Find a book that isn’t on a shelf').fill('lone clue');
  await page.getByText(/showing 1\./).waitFor();
  assert.equal(await row(lamb1).count(), 0);
  await page.getByLabel('Find a book that isn’t on a shelf').fill('');
  // Separate genres: a section for each, and a button to show just one.
  const section = (genre: string) => page.locator('section.genre-group', { has: page.getByRole('heading', { name: genre }) });
  await section('Fantasy').getByRole('link', { name: lamb1, exact: true }).waitFor();
  await section('Mystery').getByRole('link', { name: lone1, exact: true }).waitFor();
  assert.equal(await section('Mystery').getByRole('link', { name: lamb1, exact: true }).count(), 0, 'each book under its own genre');
  await page.getByRole('button', { name: /^Mystery \(\d+\)$/ }).click();
  await section('Mystery').waitFor();
  assert.equal(await section('Fantasy').count(), 0, 'only Mystery shown');
  await page.getByRole('button', { name: /^All \(\d+\)$/ }).click();
  await section('Fantasy').waitFor();
  // “Tick all Fantasy” ticks that genre's books only.
  await section('Fantasy').getByRole('button', { name: /^Tick all Fantasy/ }).click();
  assert.ok(await page.getByRole('checkbox', { name: `Tick Lost Lamb (${lamb2})` }).isChecked());
  assert.ok(!(await page.getByRole('checkbox', { name: `Tick Lone Clue (${lone1})` }).isChecked()));
  await section('Fantasy').getByRole('button', { name: 'Untick Fantasy' }).click();

  // One click: the suggested shelf for its genre.
  await row(lamb1).getByRole('button', { name: 'Put on Fantasy shelf' }).click();
  await page.getByText('1 book put on Fantasy shelf.').waitFor();
  assert.equal(await row(lamb1).count(), 0, 'it leaves the list');
  assert.equal(placeOf(lamb1), 'Fantasy shelf');

  // Tick two and put them both in a cabinet.
  await page.getByRole('checkbox', { name: `Tick Lost Lamb (${lamb2})` }).check();
  await page.getByRole('checkbox', { name: `Tick Lone Clue (${lone1})` }).check();
  await page.getByText('2 ticked →').waitFor();
  await page.getByLabel('Shelf or cabinet for the ticked books').selectOption({ label: 'Back cabinet (storage)' });
  await page.getByRole('button', { name: 'Put the ticked books there' }).click();
  await page.getByText('2 books put in Back cabinet.').waitFor();
  assert.equal(placeOf(lamb2), 'Back cabinet');
  assert.equal(placeOf(lone1), 'Back cabinet');

  // It's in the menu too.
  assert.equal(await page.locator('nav a[href="#/not-on-a-shelf"]').count() >= 1, true);
});
