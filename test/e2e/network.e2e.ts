// Title search when the online book services misbehave (Open Library down, Google Books “too many requests”),
// and the Network check page that explains what's wrong.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { chromium, type Browser, type Page } from 'playwright';
import type { AddressInfo } from 'net';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asl-net-'));
let appleDown = false;
const mockServer = http.createServer((req, res) => {
  const u = req.url ?? '';
  const json = (o: unknown, status = 200) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
  if (u.startsWith('/search.json')) return json({ error: 'overloaded' }, 503);
  if (u.startsWith('/books/v1/volumes')) return json({ error: { code: 429 } }, 429);
  if (u.startsWith('/search?term=')) return appleDown ? json({}, 503) : json({ resultCount: 1, results: [{ trackName: 'Holes', artistName: 'Louis Sachar', releaseDate: '2011-05-10T07:00:00Z' }] });
  if (u.startsWith('/isbn/')) return json({ title: "Charlotte's Web" });
  res.statusCode = 404; res.end();
});
await new Promise<void>(r => mockServer.listen(0, '127.0.0.1', () => r()));
const mock = `http://127.0.0.1:${(mockServer.address() as AddressInfo).port}`;
Object.assign(process.env, { DATA_DIR: tmp, BACKUP_KEY_FILE: path.join(tmp, 'keys', 'backup.key'), OPENLIBRARY_BASE: mock, OPENLIBRARY_COVERS_BASE: `${mock}/covers`, GOOGLE_BOOKS_BASE: mock, APPLE_BOOKS_BASE: mock });

const { openDb, migrate } = await import('../../src/db/database.js');
const { createApp } = await import('../../src/app.js');
const { hashPassword } = await import('../../src/services/auth.js');
const db = openDb(path.join(tmp, 'library.db'));
migrate(db);
db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id) VALUES ('admin', 'Net Admin', ?, 1)`).run(hashPassword('net-pass-1234'));

let server: any, base = '', browser: Browser, page: Page;
before(async () => {
  server = createApp(db).listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
  page = await (await browser.newContext()).newPage();
  await page.goto(base);
  await page.getByLabel('Username').fill('admin'); await page.getByLabel('Password').fill('net-pass-1234');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
});
after(async () => { await browser?.close(); server?.close(); mockServer.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('Open Library down and Google busy: Search by title still finds the book through Apple Books', async () => {
  await page.goto(`${base}/#/catalog/new`);
  await page.getByRole('button', { name: 'Search by title' }).click();
  const d = page.locator('dialog.choose-book');
  await d.getByLabel('Words to search for').fill('holes');
  await d.getByLabel('Words to search for').press('Enter');
  await d.getByText('Open Library didn’t answer in time').waitFor({ timeout: 20_000 });
  await d.getByText('Apple Books').waitFor();
  await d.getByRole('button', { name: 'This one' }).last().click();
  await page.getByText('Filled in “Holes” from Apple Books').waitFor();
  assert.equal(await page.locator('[name=title]').first().inputValue(), 'Holes');
  assert.equal(await page.locator('[name=authors]').first().inputValue(), 'Louis Sachar');
});

test('all services busy: the message says the internet works, and links to the Network check', async () => {
  appleDown = true;
  await page.goto(`${base}/#/catalog/new`);
  await page.getByRole('button', { name: 'Search by title' }).click();
  const d = page.locator('dialog.choose-book');
  await d.getByLabel('Words to search for').fill('holes');
  await d.getByLabel('Words to search for').press('Enter');
  await d.getByText(/busy or slow right now — your internet connection is working/).waitFor({ timeout: 20_000 });
  assert.equal(await d.getByText(/network may be offline/).count(), 0);
  await d.getByRole('link', { name: 'Run a network check' }).click();
  await page.getByRole('heading', { name: 'Network check' }).waitFor();
  await page.getByText('The internet connection is working.', { exact: false }).waitFor({ timeout: 30_000 });
  const row = (name: string) => page.locator('dt', { hasText: name }).locator('xpath=following-sibling::dd[1]');
  assert.match(await row('Google Books').innerText(), /Busy.*too many requests/s);
  assert.match(await row('Open Library — title search').innerText(), /Busy/);
  assert.match(await row('Open Library — ISBN lookup').innerText(), /Working/);
  assert.match(await row('This device → library computer').innerText(), /Working/);
  await page.getByText('Google Books says “too many requests”', { exact: false }).waitFor();
  // The recent requests made while searching are listed.
  await page.getByRole('cell', { name: 'too many requests (busy)' }).first().waitFor();
  appleDown = false;
});

test('Network check is in the menu and linked from System status', async () => {
  await page.goto(`${base}/#/status`);
  await page.getByRole('link', { name: 'Run a network check' }).waitFor();
  assert.ok(await page.locator('nav a[href="#/network"]').count() >= 1);
});
