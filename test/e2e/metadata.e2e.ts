// Add-a-book end-to-end: scan the ISBN with a (simulated) phone camera, get every detail filled in from stand-in
// Open Library + Google Books servers, save, and confirm the cover picture is stored. Also: cover photo from the camera roll.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { execFileSync } from 'child_process';
import bwipjs from 'bwip-js';
import { chromium, type Browser, type Page } from 'playwright';
import type { AddressInfo } from 'net';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asl-meta-'));
const ISBN = '9780545349239';
const coverJpg = path.join(tmp, 'cover.jpg'), cover2Jpg = path.join(tmp, 'cover2.jpg'), bigPhoto = path.join(tmp, 'photo.jpg');
execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=400x600', '-frames:v', '1', '-y', coverJpg]);
execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'smptebars=size=400x600', '-frames:v', '1', '-y', cover2Jpg]);
execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=3000x2000', '-frames:v', '1', '-q:v', '2', '-y', bigPhoto]);

// Stand-in metadata services
let mock = '';
const mockServer = http.createServer((req, res) => {
  const u = req.url ?? '';
  const json = (o: unknown) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
  if (u.startsWith('/api/books')) return json({ [`ISBN:${ISBN}`]: { title: 'The Dragonet Prophecy', authors: [{ name: 'Tui T. Sutherland' }],
    publishers: [{ name: 'Scholastic Press' }], publish_date: '2012', number_of_pages: 336, subjects: [{ name: 'Dragons' }, { name: 'Fantasy' }],
    cover: { large: `${mock}/covers/b/id/123-L.jpg` } } });
  if (u === `/isbn/${ISBN}.json`) return json({ physical_format: 'Paperback', series: ['Wings of fire -- bk. 1'], languages: [{ key: '/languages/eng' }],
    works: [{ key: '/works/OL123W' }], edition_name: 'First edition' });
  if (u === '/works/OL123W.json') return json({ description: 'Five young dragonets are destined to end the war.', covers: [123, 456] });   // 456: another edition's cover
  if (u === '/isbn/9780439023481.json') return json({ title: 'The Hunger Games', works: [{ key: '/works/OL5W' }] });
  if (u === '/works/OL5W.json') return json({ description: 'Katniss volunteers.', covers: [456] });
  if (u.startsWith('/books/v1/volumes')) return json({ items: [{ volumeInfo: { subtitle: 'Wings of Fire, Book One',
    industryIdentifiers: [{ identifier: ISBN }] } }] });
  if (u.startsWith('/search.json')) return json({ docs: /dragonet/i.test(decodeURIComponent(u)) ? [
    { key: '/works/OL123W', title: 'The Dragonet Prophecy', author_name: ['Tui T. Sutherland'], first_publish_year: 2012, isbn: [ISBN, '9788498389852'], cover_i: 123,
      publisher: ['Scholastic Press'], language: ['eng', 'spa'],
      // Like Open Library: with “language:xxx” in the search, the matching edition comes along.
      editions: { docs: /language:spa/.test(u) ? [{ title: 'La profecía del dragón', isbn: ['9788498389852'], language: ['spa'], publisher: ['Montena'], publish_date: ['2014'] }]
        : /language:eng/.test(u) ? [{ title: 'The Dragonet Prophecy', isbn: [ISBN], language: ['eng'], cover_i: 123, publisher: ['Scholastic Press'], publish_date: ['2012'] }] : [] } }] : [] });
  if (u === '/covers/b/id/123-L.jpg' || u === '/covers/b/id/123-M.jpg') { res.setHeader('Content-Type', 'image/jpeg'); return res.end(fs.readFileSync(coverJpg)); }
  if (u === '/covers/b/id/456-L.jpg') { res.setHeader('Content-Type', 'image/jpeg'); return res.end(fs.readFileSync(cover2Jpg)); }
  res.statusCode = 404; res.end();
});
await new Promise<void>(r => mockServer.listen(0, '127.0.0.1', () => r()));
mock = `http://127.0.0.1:${(mockServer.address() as AddressInfo).port}`;
Object.assign(process.env, { DATA_DIR: tmp, OPENLIBRARY_BASE: mock, OPENLIBRARY_COVERS_BASE: `${mock}/covers`, GOOGLE_BOOKS_BASE: mock, APPLE_BOOKS_BASE: mock, FILL_PAUSE_MS: '0' });

const { openDb, migrate } = await import('../../src/db/database.js');
const { createApp } = await import('../../src/app.js');
const { hashPassword } = await import('../../src/services/auth.js');
const db = openDb(path.join(tmp, 'library.db'));
migrate(db);
db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id) VALUES ('admin', 'Meta Admin', ?, 1)`).run(hashPassword('meta-pass-1234'));

let server: any, base = '', browser: Browser, page: Page;
before(async () => {
  const png = path.join(tmp, 'isbn.png'), video = path.join(tmp, 'isbn.y4m');
  fs.writeFileSync(png, await bwipjs.toBuffer({ bcid: 'ean13', text: ISBN, scale: 4, height: 18, includetext: true, paddingwidth: 20, paddingheight: 20, backgroundcolor: 'FFFFFF' } as any));
  execFileSync('ffmpeg', ['-loglevel', 'error', '-loop', '1', '-i', png, '-t', '4', '-r', '10', '-vf', 'scale=600:-2,pad=640:480:(ow-iw)/2:(oh-ih)/2:white', '-pix_fmt', 'yuv420p', '-y', video]);
  server = createApp(db).listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`] });
  page = await (await browser.newContext({ permissions: ['camera'] })).newPage();
  page.on('dialog', d => d.accept());
  await page.goto(base);
  await page.getByLabel('Username').fill('admin'); await page.getByLabel('Password').fill('meta-pass-1234');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
});
after(async () => { await browser?.close(); server?.close(); mockServer.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('scan the back cover → every detail is filled in → save → cover picture stored', async () => {
  await page.goto(`${base}/#/catalog/new`);
  await page.getByRole('button', { name: 'Scan ISBN with camera' }).click();
  await page.getByText(/Found \d+ detail\(s\) from Open Library and Google Books/).waitFor({ timeout: 20_000 });
  const val = (name: string) => page.locator(`[name=${name}]`).first().inputValue();
  assert.equal(await val('isbn'), ISBN);
  assert.equal(await val('title'), 'The Dragonet Prophecy');
  assert.equal(await val('subtitle'), 'Wings of Fire, Book One');
  assert.equal(await val('authors'), 'Tui T. Sutherland');
  assert.equal(await val('publisher'), 'Scholastic Press');
  assert.equal(await val('pub_year'), '2012');
  assert.equal(await val('pages'), '336');
  assert.equal(await val('edition_info'), 'First edition');
  assert.equal(await val('language'), 'English');
  assert.equal(await val('description'), 'Five young dragonets are destined to end the war.');
  assert.equal(await page.locator('[name=format_id] option:checked').textContent(), 'Paperback');
  assert.equal(await page.locator('[name=primary_genre_id] option:checked').textContent(), 'Fantasy');
  assert.equal(await val('tags'), 'Dragons, Fantasy');
  assert.equal(await val('series_name'), 'Wings of fire'); assert.equal(await val('series_order'), '1');
  await page.getByText('Some details powered by').waitFor();                     // Google attribution
  // Untick a suggestion → the field goes back to what it was (empty)
  await page.locator('label', { hasText: 'Edition:' }).locator('input').uncheck();
  assert.equal(await val('edition_info'), '');
  // Every cover found is offered; the first (this edition's) is picked unless another is chosen.
  await page.getByText('2 cover pictures found — pick one:').waitFor();
  const choices = page.locator('.cover-choice');
  assert.equal(await choices.count(), 3, 'two pictures and “No cover picture”');
  assert.match(await choices.nth(1).innerText(), /Open Library \(another edition\)/);
  assert.equal(await choices.nth(0).locator('input').isChecked(), true);
  await choices.nth(1).click();
  await page.getByRole('button', { name: 'Save book' }).click();
  await page.getByRole('heading', { name: 'The Dragonet Prophecy: Wings of Fire, Book One' }).waitFor();
  const e = db.prepare('SELECT * FROM editions WHERE isbn = ?').get(ISBN) as any;
  assert.ok(e.cover_file, 'cover picture downloaded and saved');
  assert.ok(fs.readFileSync(path.join(tmp, 'covers', e.cover_file)).equals(fs.readFileSync(cover2Jpg)), 'the chosen picture was saved');
  assert.equal(e.pages, 336); assert.equal(e.edition_info, null);
  await page.locator('img[alt^="Cover of"]').waitFor();
  await page.getByRole('link', { name: 'Wings of fire' }).waitFor();
});

test('no cover found → take a photo of the cover → it is shrunk and saved', async () => {
  await page.goto(`${base}/#/catalog/new`);
  await page.getByLabel('Title', { exact: true }).fill('Homemade Zine');
  await page.locator('input[type=file][accept="image/*"]').setInputFiles(bigPhoto);
  await page.getByText('This photo will be saved as the cover.').waitFor();
  await page.getByRole('button', { name: 'Save book' }).click();
  await page.getByRole('heading', { name: 'Homemade Zine' }).waitFor();
  const e = db.prepare(`SELECT cover_file FROM editions WHERE title = 'Homemade Zine'`).get() as any;
  assert.ok(e.cover_file);
  const stored = fs.statSync(path.join(tmp, 'covers', e.cover_file)).size;
  assert.ok(stored < fs.statSync(bigPhoto).size / 2, `photo was shrunk (${stored} bytes)`);
  const dims = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', path.join(tmp, 'covers', e.cover_file)]).toString().trim();
  assert.equal(dims, '1000,667');
});

test('no labels needed: check out with the back-cover barcode, return by ISBN and choose the student', async () => {
  const { addCopies } = await import('../../src/services/catalog.js');
  const ed = db.prepare('SELECT id FROM editions WHERE isbn = ?').get(ISBN) as any;
  addCopies(db, 1, ed.id, 1);                                                  // two copies of the same book
  db.prepare(`INSERT INTO borrowers (library_id, first_name, last_name, category_id) VALUES ('B800001', 'Ava', 'Camera', 1), ('B800002', 'Ben', 'Typed', 1)`).run();
  const checkoutFor = async (name: string) => {
    await page.goto(`${base}/#/`); await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
    await page.goto(`${base}/#/checkout`);
    await page.getByLabel('Find student by name').fill(name);
    await page.getByRole('button', { name: 'Select' }).click();
  };
  await checkoutFor('Ava');
  await page.getByRole('button', { name: 'Use camera' }).click();               // simulated camera shows the back-cover ISBN
  await page.getByText('matched by ISBN').waitFor({ timeout: 20_000 });
  await checkoutFor('Ben');
  await page.getByLabel('Scan or type copy ID').fill(ISBN); await page.keyboard.press('Enter');
  await page.getByText('matched by ISBN').waitFor();
  assert.equal((db.prepare(`SELECT COUNT(DISTINCT copy_id) n FROM loans WHERE status = 'active'`).get() as any).n, 2, 'two different copies');
  await page.goto(`${base}/#/return`);
  await page.getByLabel('Scan or type copy ID').fill(ISBN); await page.keyboard.press('Enter');
  await page.getByText('Which student is returning it?').waitFor();
  await page.getByRole('button', { name: 'Typed, Ben' }).click();
  await page.getByText(/Returned AS\d+: The Dragonet Prophecy/).waitFor();
  const stillOut = db.prepare(`SELECT b.first_name FROM loans l JOIN borrowers b ON b.id = l.borrower_id WHERE l.status = 'active'`).all() as any[];
  assert.deepEqual(stillOut.map(r => r.first_name), ['Ava'], 'only Ben’s loan was returned');
});

/** A pretend camera showing a rendered book cover (or a spine with sideways text). */
async function coverVideo(name: string, html: string, size: { width: number; height: number }) {
  const shot = path.join(tmp, `${name}.png`), video = path.join(tmp, `${name}.y4m`);
  const p = await browser.newPage({ viewport: size });
  await p.setContent(html); await p.screenshot({ path: shot }); await p.close();
  execFileSync('ffmpeg', ['-loglevel', 'error', '-loop', '1', '-i', shot, '-t', '3', '-r', '5', '-vf', 'scale=-2:1080,pad=1440:1080:(ow-iw)/2:(oh-ih)/2:white', '-pix_fmt', 'yuv420p', '-y', video]);
  return video;
}

test('no barcode: Add a book from a photo of the front cover finds the book online and fills in everything', async () => {
  const video = await coverVideo('cover', `<body style="margin:0;background:#264653;color:#fff;font-family:Georgia,serif;text-align:center;height:900px">
    <div style="padding-top:150px;font-size:80px;font-weight:bold;line-height:1">The Dragonet<br>Prophecy</div>
    <div style="margin-top:300px;font-size:46px">Tui T. Sutherland</div></body>`, { width: 600, height: 900 });
  const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`] });
  try {
    const p = await (await b.newContext({ permissions: ['camera'] })).newPage();
    await p.goto(base);
    await p.getByLabel('Username').fill('admin'); await p.getByLabel('Password').fill('meta-pass-1234');
    await p.getByRole('button', { name: 'Sign in' }).click(); await p.getByRole('heading', { name: 'Dashboard' }).waitFor();
    await p.goto(`${base}/#/catalog/new`);
    await p.getByRole('button', { name: 'Photo of the cover or spine' }).click();
    await p.getByRole('button', { name: 'Take picture' }).click();
    const d = p.locator('dialog.choose-book');
    await d.getByText('The Dragonet Prophecy').first().waitFor({ timeout: 60_000 });
    // An earlier test already added this book, so it is offered from the library first, then online.
    await d.getByRole('heading', { name: 'In your library' }).waitFor();
    await d.getByRole('button', { name: 'This one' }).last().click();           // the online result
    await p.waitForFunction(() => (document.querySelector('input[name=isbn]') as HTMLInputElement)?.value === '9780545349239');
    await p.getByText('Suggested changes').or(p.getByText('Scholastic Press')).first().waitFor({ timeout: 20_000 });
  } finally { await b.close(); }
});

test('no barcode at the desk: Return finds the book in the library from a photo of its spine', async () => {
  const { createEdition, addCopies } = await import('../../src/services/catalog.js');
  const { createBorrower } = await import('../../src/services/borrowers.js');
  const { checkout } = await import('../../src/services/circulation.js');
  const { loadPermissions } = await import('../../src/services/auth.js');
  const id = createEdition(db, 1, { title: 'Hatchet', authors: 'Gary Paulsen', confirm_distinct_reason: 'test' } as any);
  const [code] = addCopies(db, 1, id, 1);
  const admin: any = { ...(db.prepare('SELECT * FROM staff_accounts WHERE id = 1').get() as object), permissions: loadPermissions(db, 1) };
  checkout(db, admin, createBorrower(db, 1, { first_name: 'Spine', last_name: 'Reader', category_id: 1 }).id, [code]);
  const video = await coverVideo('spine', `<body style="margin:0;background:#e63946;color:#fff;font-family:Arial,sans-serif;width:110px;height:900px;position:relative">
    <div style="position:absolute;left:55px;top:450px;transform:translate(-50%,-50%) rotate(90deg);white-space:nowrap;font-size:40px;font-weight:bold">HATCHET <span style="font-size:28px;font-weight:normal">Gary Paulsen</span></div></body>`, { width: 110, height: 900 });
  const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`] });
  try {
    const p = await (await b.newContext({ permissions: ['camera'] })).newPage();
    await p.goto(base);
    await p.getByLabel('Username').fill('admin'); await p.getByLabel('Password').fill('meta-pass-1234');
    await p.getByRole('button', { name: 'Sign in' }).click(); await p.getByRole('heading', { name: 'Dashboard' }).waitFor();
    await p.goto(`${base}/#/return`);
    await p.getByRole('button', { name: 'Find by cover or spine photo' }).click();
    await p.getByRole('button', { name: 'Take picture' }).click();
    const d = p.locator('dialog.choose-book');
    await d.getByRole('heading', { name: 'In your library' }).waitFor({ timeout: 60_000 });
    await d.getByRole('button', { name: 'This one' }).first().click();
    await p.waitForFunction(() => document.body.innerText.includes('Return to shelf'), null, { timeout: 15_000 });
    assert.equal((db.prepare('SELECT status FROM copies WHERE copy_code = ?').get(code) as any).status, 'available');
  } finally { await b.close(); }
});

test('no barcode and no photo: Add a book → Search by title finds the book online and fills in everything', async () => {
  await page.goto(`${base}/#/catalog/new`);
  await page.getByRole('button', { name: 'Search by title' }).click();
  const d = page.locator('dialog.choose-book');
  await d.getByRole('heading', { name: 'Search by title' }).waitFor();
  await d.getByLabel('Words to search for').fill('dragonet prophecy');
  await d.getByLabel('Words to search for').press('Enter');
  await d.getByRole('heading', { name: 'Found online' }).waitFor();
  await d.getByRole('button', { name: 'This one' }).last().click();            // the online result
  await page.waitForFunction(() => (document.querySelector('input[name=isbn]') as HTMLInputElement)?.value === '9780545349239');
  await page.getByText('Suggested changes').or(page.getByText('Scholastic Press')).first().waitFor({ timeout: 20_000 });
});

test('at the desk: Return → Search by title finds the book in the library and returns it', async () => {
  const { createEdition, addCopies } = await import('../../src/services/catalog.js');
  const { createBorrower } = await import('../../src/services/borrowers.js');
  const { checkout } = await import('../../src/services/circulation.js');
  const { loadPermissions } = await import('../../src/services/auth.js');
  const id = createEdition(db, 1, { title: 'Frindle', authors: 'Andrew Clements', confirm_distinct_reason: 'test' } as any);
  const [code] = addCopies(db, 1, id, 1);
  const admin: any = { ...(db.prepare('SELECT * FROM staff_accounts WHERE id = 1').get() as object), permissions: loadPermissions(db, 1) };
  checkout(db, admin, createBorrower(db, 1, { first_name: 'Title', last_name: 'Typer', category_id: 1 }).id, [code]);
  await page.goto(`${base}/#/return`);
  await page.getByRole('button', { name: 'Search by title' }).click();
  const d = page.locator('dialog.choose-book');
  await d.getByLabel('Words to search for').fill('frindle');
  await d.getByRole('button', { name: 'Search', exact: true }).click();
  await d.getByRole('heading', { name: 'In your library' }).waitFor();
  assert.equal(await d.getByRole('heading', { name: 'Found online' }).count(), 0, 'the desk only searches this library');
  await d.getByRole('button', { name: 'This one' }).first().click();
  await page.waitForFunction(() => document.body.innerText.includes('Return to shelf'), null, { timeout: 15_000 });
  assert.equal((db.prepare('SELECT status FROM copies WHERE copy_code = ?').get(code) as any).status, 'available');
});

test('Quick add → Search by title carries on as if the ISBN had been scanned', async () => {
  await page.goto(`${base}/#/catalog/quick`);
  await page.getByRole('button', { name: 'Search by title' }).click();
  const d = page.locator('dialog.choose-book');
  await d.getByLabel('Words to search for').fill('dragonet');
  await d.getByLabel('Words to search for').press('Enter');
  await d.getByRole('heading', { name: 'Found online' }).waitFor();
  await d.getByRole('button', { name: 'This one' }).last().click();
  // An earlier test added this book, so Quick add asks what to do with it, exactly as for a scanned ISBN.
  await page.getByText('Already in the library: “The Dragonet Prophecy”').waitFor({ timeout: 20_000 });
});

test('online results are English editions; the Spanish tab shows the Spanish edition', async () => {
  await page.goto(`${base}/#/catalog/new`);
  await page.getByRole('button', { name: 'Search by title' }).click();
  const d = page.locator('dialog.choose-book');
  await d.getByLabel('Words to search for').fill('dragonet prophecy');
  await d.getByLabel('Words to search for').press('Enter');
  await d.getByRole('heading', { name: 'Found online' }).waitFor();
  assert.equal(await d.getByRole('tab', { name: 'English' }).getAttribute('aria-selected'), 'true');
  await d.getByText('2012 · Scholastic Press · ISBN 9780545349239').waitFor();
  assert.equal(await d.getByText('La profecía del dragón').count(), 0, 'no Spanish edition in English results');
  await d.getByRole('tab', { name: 'Spanish (Español)' }).click();
  await d.getByText('La profecía del dragón').waitFor();
  assert.equal(await d.getByText('ISBN 9780545349239').count(), 0);
  await d.getByRole('button', { name: 'None of these' }).click();
});

test('Missing details → “Fill in missing details online” fills the blanks and the cover by itself', async () => {
  const { createEdition } = await import('../../src/services/catalog.js');
  const id = createEdition(db, 1, { title: 'The Hunger Games', isbn: '9780439023481', confirm_distinct_reason: 'test' });
  await page.goto(`${base}/#/flags?status=missing`);
  const card = page.locator('.card.missing', { hasText: 'The Hunger Games' });
  await card.getByText('No cover').waitFor();
  await page.getByRole('button', { name: /Fill in missing details online \(\d+ books? with an ISBN\)/ }).click();
  await page.getByText(/Done: checked \d+ book\(s\)/).waitFor({ timeout: 20_000 });
  await card.waitFor({ state: 'detached' }).catch(() => {});
  const e = db.prepare('SELECT description, cover_file FROM editions WHERE id = ?').get(id) as any;
  assert.equal(e.description, 'Katniss volunteers.');
  assert.ok(e.cover_file, 'cover saved');
  assert.match(await page.locator('.card.noprint[role=status]').innerText(), /got a cover picture/);
});
