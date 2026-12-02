// Camera scanning end-to-end: a real Code 128 label is rendered, turned into a video, and fed to Chromium as a fake
// webcam. Headless Linux Chromium has NO built-in BarcodeDetector, so this exercises the bundled ZXing fallback —
// the same path iPhones and Firefox use. All requests to other hosts are blocked to prove nothing comes from a CDN.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import bwipjs from 'bwip-js';
import { chromium, type Browser, type Page } from 'playwright';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asl-cam-'));
process.env.DATA_DIR = tmp;
const { openDb, migrate } = await import('../../src/db/database.js');
const { createApp } = await import('../../src/app.js');
const { hashPassword } = await import('../../src/services/auth.js');
const { createEdition, addCopies } = await import('../../src/services/catalog.js');

const db = openDb(path.join(tmp, 'library.db'));
migrate(db);
db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id) VALUES ('admin', 'Cam Admin', ?, 1)`).run(hashPassword('camera-pass-123'));
db.prepare(`UPDATE settings SET value = 'false' WHERE key = 'metadata_lookup_enabled'`).run();   // keep the test offline and predictable
const ed = createEdition(db, 1, { title: 'Scanned By Camera' });
addCopies(db, 1, ed, 1);

let server: any, base = '', browser: Browser, page: Page;
const external: string[] = [];

before(async () => {
  const png = await bwipjs.toBuffer({ bcid: 'code128', text: 'AS0001', scale: 4, height: 18, includetext: true, paddingwidth: 20, paddingheight: 20, backgroundcolor: 'FFFFFF' } as any);
  const img = path.join(tmp, 'label.png'), video = path.join(tmp, 'label.y4m');
  fs.writeFileSync(img, png);
  execFileSync('ffmpeg', ['-loglevel', 'error', '-loop', '1', '-i', img, '-t', '4', '-r', '10',
    '-vf', 'scale=600:-2,pad=640:480:(ow-iw)/2:(oh-ih)/2:white', '-pix_fmt', 'yuv420p', '-y', video]);
  server = createApp(db).listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;     // loopback counts as a secure context, like https
  browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`] });
  const ctx = await browser.newContext({ permissions: ['camera'] });
  await ctx.route('**/*', route => { const u = route.request().url(); if (u.startsWith(base)) return route.continue(); external.push(u); return route.abort(); });
  page = await ctx.newPage();
});
let isbnBrowser: Browser | undefined;
after(async () => { await browser?.close(); await isbnBrowser?.close(); server?.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

/** Turn a barcode into a short video file that Chromium uses as its webcam. */
async function barcodeVideo(name: string, opts: Record<string, unknown>) {
  const img = path.join(tmp, `${name}.png`), video = path.join(tmp, `${name}.y4m`);
  fs.writeFileSync(img, await bwipjs.toBuffer({ scale: 4, height: 18, includetext: true, paddingwidth: 20, paddingheight: 20, backgroundcolor: 'FFFFFF', ...opts } as any));
  execFileSync('ffmpeg', ['-loglevel', 'error', '-loop', '1', '-i', img, '-t', '4', '-r', '10',
    '-vf', 'scale=600:-2,pad=640:480:(ow-iw)/2:(oh-ih)/2:white', '-pix_fmt', 'yuv420p', '-y', video]);
  return video;
}
async function signIn(p: Page) {
  await p.goto(base);
  await p.getByLabel('Username').fill('admin');
  await p.getByLabel('Password').fill('camera-pass-123');
  await p.getByRole('button', { name: 'Sign in' }).click();
  await p.getByRole('heading', { name: 'Dashboard' }).waitFor();
}

test('camera scan reads a Code 128 copy label using the bundled decoder, with no outside requests', async () => {
  await page.goto(base);
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('camera-pass-123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
  assert.equal(await page.evaluate(() => 'BarcodeDetector' in window), false, 'this browser has no native detector, so the fallback is under test');
  await page.goto(`${base}/#/copies`);
  await page.getByRole('button', { name: 'Use camera' }).click();
  await page.getByRole('heading', { name: 'Copy AS0001' }).waitFor({ timeout: 20_000 });
  assert.deepEqual(external, [], 'scanner must not fetch anything from the internet');
});

test('camera checkout: scanning a label checks the book out', async () => {
  db.prepare(`INSERT INTO borrowers (library_id, first_name, last_name, category_id) VALUES ('B900001', 'Camera', 'Student', 1)`).run();
  await page.goto(`${base}/#/checkout`);
  await page.getByLabel('Find student by name').fill('Camera');
  await page.getByRole('button', { name: 'Select' }).click();
  await page.getByRole('button', { name: 'Use camera' }).click();
  await page.getByText('Checked out AS0001').waitFor({ timeout: 20_000 });
  assert.equal((db.prepare(`SELECT COUNT(*) n FROM loans WHERE status = 'active'`).get() as any).n, 1, 'scanned repeatedly, checked out once');
  await page.waitForTimeout(1500);
  assert.equal((db.prepare(`SELECT COUNT(*) n FROM loans`).get() as any).n, 1);
});

test('Add a book: the camera ignores a library label in the ISBN scanner', async () => {
  await page.goto(`${base}/#/catalog/new`);
  await page.getByRole('button', { name: 'Scan ISBN with camera' }).click();     // fake webcam shows the AS0001 label
  await page.getByText('That barcode isn’t a book barcode.').waitFor({ timeout: 20_000 });
  assert.equal(await page.locator('input[name=isbn]').inputValue(), '');
});

test('Add a book: scanning the ISBN barcode on a back cover fills the ISBN and starts the lookup', async () => {
  const video = await barcodeVideo('isbn', { bcid: 'ean13', text: '9780306406157' });
  isbnBrowser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`] });
  const ctx = await isbnBrowser.newContext({ permissions: ['camera'] });
  await ctx.route('**/*', route => { const u = route.request().url(); if (u.startsWith(base)) return route.continue(); external.push(u); return route.abort(); });
  const p = await ctx.newPage();
  await signIn(p);
  await p.goto(`${base}/#/catalog/new`);
  await p.getByRole('button', { name: 'Scan ISBN with camera' }).click();
  await p.waitForFunction(() => (document.querySelector('input[name=isbn]') as HTMLInputElement)?.value === '9780306406157', null, { timeout: 20_000 });
  await p.getByText('ISBN lookup is turned off').waitFor();                       // the lookup ran automatically
  assert.equal(await p.locator('video').count(), 0, 'camera closes after one scan');
  assert.deepEqual(external, []);
});

test('Add a book: a paperback’s store barcode (UPC) is read by the camera and kept for the book', async () => {
  const video = await barcodeVideo('upc', { bcid: 'upca', text: '03600029145' });
  const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`] });
  try {
    const ctx = await b.newContext({ permissions: ['camera'] });
    const p = await ctx.newPage();
    await signIn(p);
    await p.goto(`${base}/#/catalog/new`);
    await p.getByRole('button', { name: 'Scan ISBN with camera' }).click();
    await p.waitForFunction(() => /^0?036000291452$/.test((document.querySelector('input[name=upc]') as HTMLInputElement)?.value ?? ''), null, { timeout: 20_000 });
    await p.getByText('Store barcode saved for this book').waitFor();
    assert.equal(await p.locator('input[name=isbn]').inputValue(), '', 'a store barcode never goes in the ISBN box');
  } finally { await b.close(); }
});

test('Add a book: a real older paperback (store barcode + small add-on, from a photo): only the big barcode is used', async () => {
  const video = path.join(tmp, 'paperback.y4m');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-loop', '1', '-i', path.join(process.cwd(), 'test', 'fixtures', 'paperback-upc-addon.jpg'), '-t', '4', '-r', '10',
    '-vf', 'scale=640:-2,pad=640:480:(ow-iw)/2:(oh-ih)/2:white', '-pix_fmt', 'yuv420p', '-y', video]);
  const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`] });
  try {
    const ctx = await b.newContext({ permissions: ['camera'] });
    const p = await ctx.newPage();
    await signIn(p);
    await p.goto(`${base}/#/catalog/new`);
    await p.getByRole('button', { name: 'Scan ISBN with camera' }).click();
    await p.waitForFunction(() => /^0?071831003508$/.test((document.querySelector('input[name=upc]') as HTMLInputElement)?.value ?? ''), null, { timeout: 20_000 });
    await p.getByText('Store barcode saved for this book').waitFor();
  } finally { await b.close(); }
});

async function photoVideo(name: string, picture = 'paperback-back.jpg') {
  const video = path.join(tmp, `${name}.y4m`);
  execFileSync('ffmpeg', ['-loglevel', 'error', '-loop', '1', '-i', path.join(process.cwd(), 'test', 'fixtures', picture), '-t', '3', '-r', '5',
    '-vf', 'scale=1080:1440:force_original_aspect_ratio=decrease,pad=1080:1440:(ow-iw)/2:(oh-ih)/2:white', '-pix_fmt', 'yuv420p', '-y', video]);
  return video;
}

test('older paperback, nothing typed: Add a book reads the store barcode AND the printed ISBN from the camera picture', async () => {
  const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${await photoVideo('back1')}`] });
  try {
    const p = await (await b.newContext({ permissions: ['camera'] })).newPage();
    await signIn(p);
    await p.goto(`${base}/#/catalog/new`);
    await p.getByRole('button', { name: 'Scan ISBN with camera' }).click();
    await p.waitForFunction(() => (document.querySelector('input[name=isbn]') as HTMLInputElement)?.value === '0425067947', null, { timeout: 60_000 });
    assert.match(await p.locator('input[name=upc]').inputValue(), /^0?071831003508$/, 'the big barcode only — the small add-on is ignored');
    await p.getByText('ISBN 0425067947 read from the back cover').waitFor();
  } finally { await b.close(); }
});

test('older paperback at the Return desk: camera reads the ISBN, asks “Is this the book?”, links and returns it', async () => {
  const id = createEdition(db, 1, { title: 'Death in the Clouds', authors: 'Agatha Christie', isbn: '0425067947', confirm_distinct_reason: 'test' } as any);
  const [code] = addCopies(db, 1, id, 1);
  const { createBorrower } = await import('../../src/services/borrowers.js');
  const { checkout } = await import('../../src/services/circulation.js');
  const { loadPermissions } = await import('../../src/services/auth.js');
  const admin: any = { ...(db.prepare('SELECT * FROM staff_accounts WHERE id = 1').get() as object), permissions: loadPermissions(db, 1) };
  checkout(db, admin, createBorrower(db, 1, { first_name: 'Reader', last_name: 'One', category_id: 1 }).id, [code]);
  const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${await photoVideo('back2')}`] });
  try {
    const p = await (await b.newContext({ permissions: ['camera'] })).newPage();
    await signIn(p);
    await p.goto(`${base}/#/return`);
    await p.getByRole('button', { name: 'Use camera' }).click();
    const d = p.locator('dialog[open]');
    await d.getByText('Death in the Clouds').waitFor({ timeout: 60_000 });
    await d.getByRole('button', { name: 'Yes, link it' }).click();
    await p.getByText(/Death in the Clouds/).first().waitFor();
    await p.waitForFunction(() => document.body.innerText.includes('Returned') || document.body.innerText.includes('Return to shelf'), null, { timeout: 15_000 });
    assert.equal((db.prepare('SELECT upc FROM editions WHERE id = ?').get(id) as any).upc, '0071831003508');
    assert.equal((db.prepare('SELECT status FROM copies WHERE copy_code = ?').get(code) as any).status, 'available');
  } finally { await b.close(); }
});

test('Quick add, a paperback with only a store barcode and “ISBN 0-671-72023-6” printed under it: the printed ISBN is read', async () => {
  const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${await photoVideo('storm', 'storm-seed-back.jpg')}`] });
  try {
    const p = await (await b.newContext({ permissions: ['camera'] })).newPage();
    await signIn(p);
    await p.goto(`${base}/#/catalog/quick`);
    const posts: string[] = []; p.on('request', r => { if (r.url().endsWith('/api/quick-add')) posts.push(String(r.postData())); });
    await p.getByRole('button', { name: /Scan with camera/ }).click();
    await p.getByText('ISBN 0671720236 read from the back cover').waitFor({ timeout: 60_000 });
    await p.waitForFunction(() => document.body.innerText.includes('0671720236:'), null, { timeout: 20_000 });   // then looked up
    assert.ok(posts.some(x => x.includes('"isbn":"0671720236"')), JSON.stringify(posts));
  } finally { await b.close(); }
});
