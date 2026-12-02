// Quick add with the phone camera ("keeps scanning"): a book held in view is scanned once — not again every few
// seconds — and a book scanned again while its "already in the library?" question is waiting doesn't stack questions.
// The question is “Add as a copy” or “Cancel”. (Before 0.34.4, holding one book added 3 extra copies.)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import bwipjs from 'bwip-js';
import { chromium } from 'playwright';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asl-e2e-qacam-'));
Object.assign(process.env, { DATA_DIR: tmp, BACKUP_KEY_FILE: path.join(tmp, 'keys', 'backup.key'), OPENLIBRARY_BASE: 'http://127.0.0.1:9', GOOGLE_BOOKS_BASE: 'http://127.0.0.1:9', APPLE_BOOKS_BASE: 'http://127.0.0.1:9' });
const { openDb, migrate } = await import('../../src/db/database.js');
const { createApp } = await import('../../src/app.js');
const { hashPassword } = await import('../../src/services/auth.js');
const { createEdition } = await import('../../src/services/catalog.js');
const db = openDb(path.join(tmp, 'library.db'));
migrate(db);
db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id, must_change_pw) VALUES ('admin', 'E2E Admin', ?, 1, 0)`).run(hashPassword('my-own-password-1'));

const png = path.join(tmp, 'isbn.png'), storePng = path.join(tmp, 'store.png');
const vf = 'scale=600:-2,pad=640:480:(ow-iw)/2:(oh-ih)/2:white';
/** A pretend camera: the barcode held still, or in and out of view (3 s barcode, 2 s nothing, repeating). */
function video(kind: 'hold' | 'inout' | 'store') {
  const out = path.join(tmp, `${kind}.y4m`);
  if (kind === 'store') {
    // The back of a paperback: the ISBN barcode on top and the store barcode (UPC with its small add-on) under it.
    execFileSync('ffmpeg', ['-loglevel', 'error', '-i', png, '-i', storePng, '-filter_complex', '[0:v][1:v]vstack=inputs=2:shortest=1[v]', '-map', '[v]', '-y', path.join(tmp, 'both.png')]);
    // As the phone moves into place it sees only the store barcode for a moment, then both.
    const fit = 'scale=-2:460,pad=640:480:(ow-iw)/2:(oh-ih)/2:white,setsar=1,fps=10,format=yuv420p';
    execFileSync('ffmpeg', ['-loglevel', 'error', '-loop', '1', '-t', '1.5', '-i', storePng, '-loop', '1', '-t', '6', '-i', path.join(tmp, 'both.png'),
      '-filter_complex', `[0:v]scale=-2:230,pad=640:480:(ow-iw)/2:(oh-ih)/2:white,setsar=1,fps=10,format=yuv420p[a];[1:v]${fit}[b];[a][b]concat=n=2:v=1[v]`, '-map', '[v]', '-y', out]);
  } else if (kind === 'hold') execFileSync('ffmpeg', ['-loglevel', 'error', '-loop', '1', '-i', png, '-t', '4', '-r', '10', '-vf', vf, '-pix_fmt', 'yuv420p', '-y', out]);
  else execFileSync('ffmpeg', ['-loglevel', 'error', '-loop', '1', '-t', '3', '-i', png, '-f', 'lavfi', '-t', '2', '-i', 'color=white:s=640x480:r=10',
    '-filter_complex', `[0:v]${vf},fps=10,format=yuv420p[a];[1:v]format=yuv420p[b];[a][b]concat=n=2:v=1[v]`, '-map', '[v]', '-y', out]);
  return out;
}
let server: any, base = '';
before(async () => {
  fs.writeFileSync(png, await bwipjs.toBuffer({ bcid: 'ean13', text: '9780545349239', scale: 4, height: 18, includetext: true, paddingwidth: 20, paddingheight: 20, backgroundcolor: 'FFFFFF' } as any));
  // Same width as the ISBN picture so the two stack.
  const isbnW = (await bwipjs.toBuffer({ bcid: 'ean13', text: '9780545349239', scale: 4, height: 18, includetext: true, paddingwidth: 20, paddingheight: 20 } as any)).readUInt32BE(16);
  const raw = await bwipjs.toBuffer({ bcid: 'upca', text: '070999012346 00799', scale: 4, height: 18, includetext: true, paddingwidth: 20, paddingheight: 20, backgroundcolor: 'FFFFFF' } as any);
  fs.writeFileSync(path.join(tmp, 'store-raw.png'), raw);
  execFileSync('ffmpeg', ['-loglevel', 'error', '-i', path.join(tmp, 'store-raw.png'), '-vf', `scale=${isbnW}:-2`, '-y', storePng]);
  server = createApp(db).listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server?.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

async function phoneWithCamera(kind: 'hold' | 'inout' | 'store') {
  // A fresh start for each test (test data only: the database's own links are switched off just for this cleanup).
  db.pragma('foreign_keys = OFF');
  for (const t of ['copy_status_history', 'copies', 'edition_genres', 'edition_tags', 'edition_series', 'content_flags', 'editions']) db.prepare(`DELETE FROM ${t}`).run();
  db.pragma('foreign_keys = ON');
  const id = createEdition(db, 1, { title: 'The Dragonet Prophecy', isbn: '9780545349239', confirm_distinct_reason: 'test' });
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video(kind)}`] });
  const page = await (await browser.newContext({ permissions: ['camera'], viewport: { width: 412, height: 915 },
    userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36' })).newPage();
  await page.goto(base);
  await page.getByLabel('Username').fill('admin'); await page.getByLabel('Password').fill('my-own-password-1');
  await page.getByRole('button', { name: 'Sign in' }).click(); await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
  await page.goto(`${base}/#/catalog/quick`);
  const posts: unknown[] = []; page.on('request', r => { if (r.url().endsWith('/api/quick-add')) posts.push(r.postData()); });
  const copies = () => (db.prepare('SELECT COUNT(*) n FROM copies WHERE edition_id = ?').get(id) as any).n as number;
  return { browser, page, posts, copies };
}

test('a book held still in front of the camera is scanned once, not every few seconds', async () => {
  const { browser, page, posts, copies } = await phoneWithCamera('hold');
  try {
    assert.equal(await page.locator('details.quickadd-help').getAttribute('open'), null, 'on a phone the explanation is folded away');
    await page.getByRole('button', { name: /Scan with camera/ }).click();
    await page.getByText('Added “The Dragonet Prophecy”').waitFor({ timeout: 15000 });
    await page.waitForTimeout(9000);
    assert.equal(posts.length, 1, 'one scan');
    assert.equal(copies(), 1);
    assert.equal(await page.locator('.alert', { hasText: 'Already in the library' }).count(), 0);
    assert.ok(!(await page.locator('body').innerText()).includes('\nnull'), 'no stray “null” under the camera');
  } finally { await browser.close(); }
});

test('in and out of view: asks once; repeats only point at the waiting question; “Cancel” adds nothing', async () => {
  const { browser, page, copies } = await phoneWithCamera('inout');
  try {
    await page.getByRole('button', { name: /Scan with camera/ }).click();
    await page.getByText('Added “The Dragonet Prophecy”').waitFor({ timeout: 15000 });
    await page.locator('.alert', { hasText: 'Already in the library' }).waitFor({ timeout: 15000 });
    await page.getByText('scanned again — answer the question about it below').waitFor({ timeout: 15000 });
    await page.waitForTimeout(5000);
    assert.equal(await page.locator('.alert', { hasText: 'Already in the library' }).count(), 1, 'only one question');
    assert.equal(await page.locator('[data-again]').count(), 1, 'one “scanned again” note');
    assert.equal(copies(), 1, 'nothing added by repeats');
    await page.getByRole('button', { name: 'Stop camera' }).click();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.getByText('Cancelled — “The Dragonet Prophecy” wasn’t added.').waitFor();
    assert.equal(copies(), 1);
  } finally { await browser.close(); }
});

test('a paperback with a store barcode under the ISBN barcode: the ISBN is scanned, not the store barcode', async () => {
  const { browser, page, posts, copies } = await phoneWithCamera('store');
  try {
    await page.getByRole('button', { name: /Scan with camera/ }).click();
    await page.getByText('Added “The Dragonet Prophecy”').waitFor({ timeout: 15000 });
    await page.waitForTimeout(5000);
    assert.equal(posts.length, 1, 'one scan: ' + JSON.stringify(posts));
    assert.ok(String(posts[0]).includes('9780545349239') && !String(posts[0]).includes('070999012346'), String(posts[0]));
    assert.equal(copies(), 1);
  } finally { await browser.close(); }
});
