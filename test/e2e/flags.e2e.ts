// Browser tests for flagged books: automatic flag → review list → decision; staff flag from a book's page; word list.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { chromium, type Browser, type Page } from 'playwright';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asl-e2e-flags-'));
process.env.DATA_DIR = tmp;
process.env.BACKUP_KEY_FILE = path.join(tmp, 'keys', 'backup.key');
const { openDb, migrate } = await import('../../src/db/database.js');
const { createApp } = await import('../../src/app.js');
const { hashPassword } = await import('../../src/services/auth.js');
const { createEdition, addCopies } = await import('../../src/services/catalog.js');

const db = openDb(path.join(tmp, 'library.db'));
migrate(db);
db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id, must_change_pw) VALUES ('admin', 'E2E Admin', ?, 1, 0)`).run(hashPassword('my-own-password-1'));
db.prepare(`INSERT INTO settings (key, value) VALUES ('public_catalog_enabled', 'true') ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();
const ed = (title: string, description: string) => { const id = createEdition(db, 1, { title, authors: 'Test Author', description, confirm_distinct_reason: 'test' }); addCopies(db, 1, id, 1, {}); return id; };
const flagged = ed('Dark Night', 'A teen struggles with drug addiction and finds hope.');
const clean = ed('Puppy Days', 'A happy dog story.');

let server: any, base = '', browser: Browser, page: Page;
before(async () => {
  server = createApp(db).listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
  page = await browser.newPage();
  page.on('pageerror', e => { throw e; });
  page.on('dialog', d => d.accept());
});
after(async () => { await browser?.close(); server?.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const dlg = () => page.locator('dialog[open]');
const go = async (hash: string) => { await page.goto(`${base}/#/blank`); await page.goto(`${base}/${hash}`); };

test('dashboard shows the count; the review list explains why, marks the words, and “Hide from students” works', async () => {
  await page.goto(base);
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('my-own-password-1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
  await page.getByRole('link', { name: /Flagged books to review/ }).click();
  await page.getByRole('heading', { name: 'Flagged books' }).waitFor();
  const card = page.locator('.card.flag');
  assert.equal(await card.count(), 1);
  assert.match(await card.innerText(), /Dark Night/);
  assert.match(await card.innerText(), /Drugs and alcohol — “drug addiction” in the description/);
  assert.equal(await card.locator('mark').first().innerText(), 'drug addiction');
  await card.getByRole('button', { name: 'Hide from students' }).click();
  await dlg().getByLabel(/Note/).fill('Older students only');
  await dlg().getByRole('button', { name: 'Hide from students' }).click();
  await page.getByText('No books need review.').waitFor();
  assert.equal((db.prepare('SELECT is_public FROM editions WHERE id = ?').get(flagged) as any).is_public, 0);
  await page.getByRole('tab', { name: 'Reviewed' }).click();
  await page.getByText('Hidden from students', { exact: true }).waitFor();
  assert.match(await page.locator('.card.flag').innerText(), /Older students only/);
  // Hidden from the student catalog
  const r = await (await fetch(`${base}/api/public/search?q=Dark`)).json();
  assert.equal(JSON.stringify(r).includes('Dark Night'), false);
});

test('staff flag a book from its page; the book page shows it is waiting for review', async () => {
  await go(`#/catalog/${clean}`);
  await page.getByRole('button', { name: 'Flag for review' }).click();
  await dlg().getByLabel('Why should it be reviewed?').fill('A parent asked about the ending');
  await dlg().getByRole('button', { name: 'Flag for review' }).click();
  await page.getByText('This book is flagged for review.').waitFor();
  await go('#/flags');
  const card = page.locator('.card.flag');
  assert.match(await card.innerText(), /Flagged by E2E Admin: A parent asked about the ending/);
  await card.getByRole('button', { name: 'Keep — it’s fine' }).click();
  await dlg().getByRole('button', { name: 'Keep it' }).click();
  await page.getByText('No books need review.').waitFor();
  await go(`#/catalog/${clean}`);
  await page.getByText(/Flag reviewed .* by E2E Admin: kept/).waitFor();
});

test('changing the word list re-checks every book', async () => {
  await go('#/flags');
  await page.getByText('What gets flagged').click();
  const words = page.locator('textarea[name=words]');
  await words.fill((await words.inputValue()) + '\nAnimals: dog');
  await page.getByRole('button', { name: 'Save and re-check all books' }).click();
  await page.getByRole('tab', { name: 'Needs review (1)' }).waitFor();
  assert.match(await page.locator('.card.flag').innerText(), /Animals — “dog” in the description/);
});

test('Flagged books → Missing details: fix it opens the book; “Looks fine” takes it off the list', async () => {
  await go('#/flags?status=missing');
  const tab = page.getByRole('tab', { name: /Missing details \(\d+\)/ });
  await tab.waitFor();
  const card = page.locator('.card.missing', { hasText: 'Puppy Days' });
  await card.getByText('No cover').waitFor();
  await card.getByRole('link', { name: 'Fix it' }).click();
  await page.getByRole('heading', { name: 'Puppy Days' }).waitFor();
  await page.getByRole('link', { name: '← Back' }).click();                 // back to the list
  await page.locator('.card.missing', { hasText: 'Puppy Days' }).getByRole('button', { name: 'Looks fine' }).click();
  await page.locator('.card.missing', { hasText: 'Puppy Days' }).waitFor({ state: 'detached' });
  assert.equal((db.prepare('SELECT details_ok FROM editions WHERE id = ?').get(clean) as any).details_ok, 1);
});

test('← Back on a report goes back to Reports (also when the report was opened directly)', async () => {
  await go('#/reports');
  await page.getByRole('heading', { name: 'Reports', exact: true }).waitFor();
  await page.getByRole('link', { name: 'Year-end summary' }).first().click();
  await page.getByRole('link', { name: '← Back' }).click();
  await page.getByRole('heading', { name: 'Reports', exact: true }).waitFor();
  await page.goto(`${base}/#/reports/year_end`); await page.reload();          // opened directly: no earlier page in this window
  await page.getByRole('link', { name: '← Back' }).click();
  await page.getByRole('heading', { name: 'Reports', exact: true }).waitFor();
  assert.match(page.url(), /#\/reports$/);
});

test('age rating: a book rated 16+ is flagged with its rating; the limit is set under “What gets flagged”', async () => {
  const { rememberContentInfo } = await import('../../src/services/flags.js');
  const id = createEdition(db, 1, { title: 'Grown-Up Novel', authors: 'Test Author', isbn: '9781250178602', confirm_distinct_reason: 'test' });
  addCopies(db, 1, id, 1, {});
  rememberContentInfo(db, '9781250178602', { age: { age: 16, label: '16+', basis: 'Apple Books sells it only as an adult book', estimated: true, source: 'Apple Books' } });
  await go('#/flags');
  const card = page.locator('.card.flag', { hasText: 'Grown-Up Novel' });
  await card.getByText('Age rating 16+').waitFor();
  assert.match(await card.innerText(), /Age rating — rated 16\+ \(Apple Books sells it only as an adult book\)/);
  assert.match(await card.innerText(), /\(estimate\)/);
  await page.getByText('What gets flagged').click();
  assert.equal(await page.getByLabel('Age rating').inputValue(), '16');
  await page.getByLabel('Age rating').selectOption('18');
  await page.getByRole('button', { name: 'Save and re-check all books' }).click();
  await page.getByRole('heading', { name: 'Flagged books' }).waitFor();
  assert.equal((db.prepare(`SELECT value FROM settings WHERE key = 'content_flag_age'`).get() as any).value, '18');
  // The book page shows the rating and where it came from.
  await go(`#/catalog/${id}`);
  await page.getByText('Apple Books sells it only as an adult book (estimate)').waitFor();
});
