// Browser test for the Students page: a list of everyone, searchable, with grade filter, paging and card scan.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { chromium, type Browser, type Page } from 'playwright';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asl-e2e-students-'));
process.env.DATA_DIR = tmp;
process.env.BACKUP_KEY_FILE = path.join(tmp, 'keys', 'backup.key');
const { openDb, migrate } = await import('../../src/db/database.js');
const { createApp } = await import('../../src/app.js');
const { hashPassword } = await import('../../src/services/auth.js');
const { createBorrower } = await import('../../src/services/borrowers.js');

const db = openDb(path.join(tmp, 'library.db'));
migrate(db);
db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id, must_change_pw) VALUES ('admin', 'E2E Admin', ?, 1, 0)`).run(hashPassword('my-own-password-1'));
const kid = (first_name: string, last_name: string, grade?: string, student_email?: string) => createBorrower(db, 1, { first_name, last_name, category_id: 1, grade, student_email });
const joanna = kid('Joanna', 'Smith', '5', 'jsmith@school.example');
kid('Ann', 'Able', '4'); kid('Max', 'Ward', '5');
for (let i = 0; i < 105; i++) kid(`Kid${String(i).padStart(3, '0')}`, 'Zulu', '3');

let server: any, base = '', browser: Browser, page: Page;
before(async () => {
  server = createApp(db).listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
  page = await browser.newPage();
  page.on('pageerror', e => { throw e; });
});
after(async () => { await browser?.close(); server?.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const rows = () => page.locator('tbody tr');

test('Students shows everyone in a list, 100 at a time', async () => {
  await page.goto(base);
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('my-own-password-1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
  await page.getByRole('link', { name: 'Students' }).first().click();
  await page.getByText('108 student(s).').waitFor();
  assert.equal(await rows().count(), 100);
  assert.equal(await rows().first().locator('td').first().innerText(), 'Able, Ann');
  await page.getByText('Page 1 of 2').waitFor();
  await page.getByRole('button', { name: 'Next ›' }).click();
  await page.getByText('Page 2 of 2').waitFor();
  assert.equal(await rows().count(), 8);
});

test('typing narrows the list; grade filter; click a row; Back keeps the search', async () => {
  await page.getByLabel('Search students').fill('ann');
  await page.getByText('2 student(s) match.').waitFor();                        // Ann and Joanna
  assert.deepEqual(await rows().locator('td:first-child').allInnerTexts(), ['Able, Ann', 'Smith, Joanna']);
  await page.getByLabel('Grade', { exact: true }).selectOption('5');
  await page.getByText('1 student(s) match.').waitFor();
  assert.match(await rows().first().innerText(), /jsmith@school\.example/);
  await rows().first().locator('td').nth(1).click();                            // anywhere on the row
  await page.getByRole('heading', { name: 'Joanna Smith' }).waitFor();
  await page.goBack();
  await page.getByText('1 student(s) match.').waitFor();
  assert.equal(await page.getByLabel('Search students').inputValue(), 'ann');
  assert.equal(await page.getByLabel('Grade', { exact: true }).inputValue(), '5');
  await page.getByLabel('Search students').fill('nobody here');
  await page.getByText('No students match.', { exact: false }).waitFor();
});

test('scanning a library card into the search box opens that student', async () => {
  await page.goto(`${base}/#/borrowers`);
  await page.getByText('108 student(s).').waitFor();
  await page.getByLabel('Search students').fill(joanna.library_id);
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Joanna Smith' }).waitFor();
});

test('End of year: grade 12 → “Graduated”; Students → Graduates shows the class, with who still has books', async () => {
  const { createEdition, addCopies } = await import('../../src/services/catalog.js');
  const { checkout } = await import('../../src/services/circulation.js');
  const sam = kid('Sam', 'Senior', '12'); kid('Tia', 'Senior', '12');
  const id = createEdition(db, 1, { title: 'Owed Book', confirm_distinct_reason: 'test' });
  const [code] = addCopies(db, 1, id, 1, {});
  checkout(db, { id: 1, permissions: new Set() } as any, sam.id, [code]);
  await page.goto(`${base}/#/year-end`);
  const box = page.getByLabel('New grade for grade 12');
  assert.equal(await box.inputValue(), 'Graduated', 'filled in for the top grade');
  await page.getByRole('button', { name: 'Change grades' }).click();
  await page.locator('dialog[open]').getByRole('button', { name: 'Change grades' }).click();
  await page.getByText(/Graduated 2 \(Class of \d{4}\): 1 archived, 1 still have books/).waitFor();
  await page.getByRole('link', { name: 'See the graduates' }).click();
  await page.getByRole('tab', { name: 'Graduates', selected: true }).waitFor();
  await page.getByText(/2 graduate\(s\)/).waitFor();
  const rows = page.locator('tbody tr');
  assert.match(await rows.filter({ hasText: 'Senior, Sam' }).innerText(), /still has books/);
  assert.match(await rows.filter({ hasText: 'Senior, Tia' }).innerText(), /Archived/i);
  // Not among current students.
  await page.getByRole('tab', { name: 'Current students' }).click();
  await page.getByLabel('Search students').fill('Senior');
  await page.getByText('No students match.', { exact: false }).waitFor();
  // The graduate's page says so.
  await page.goto(`${base}/#/borrowers/${sam.id}`);
  await page.getByText(/Graduated — Class of \d{4}/).waitFor();
});

test('student catalog: pick “7th grade” → books for that grade first, older ones marked; “only my grade” hides them; nothing is remembered', async () => {
  const { createEdition, addCopies } = await import('../../src/services/catalog.js');
  db.prepare(`INSERT INTO settings (key, value) VALUES ('public_catalog_enabled', 'true') ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();
  for (const [t, a] of [['Aardvark Adult Saga', '18+'], ['Badger Teen Tale', '12+'], ['Cougar Kids Story', '8+']] as const) {
    const id = createEdition(db, 1, { title: t, authors: 'Zoo Author', age_range: a, confirm_distinct_reason: 'test' }); addCopies(db, 1, id, 1, {});
  }
  const p = await browser.newPage();
  await p.goto(`${base}/catalog`);
  await p.getByLabel('Search by title, author, series or ISBN').fill('Zoo Author');
  await p.getByRole('button', { name: 'Search' }).click();
  await p.getByRole('heading', { name: 'Aardvark Adult Saga' }).waitFor();
  const order = async () => p.locator('#results h2').allInnerTexts();
  assert.deepEqual(await order(), ['Aardvark Adult Saga', 'Badger Teen Tale', 'Cougar Kids Story'], 'no grade chosen: A–Z');
  await p.getByLabel('My grade', { exact: true }).selectOption('7');
  await p.getByText('Books rated up to 12+ come first.').waitFor();
  await p.locator('#results').getByText('18+ · for older readers').waitFor();
  assert.deepEqual(await order(), ['Badger Teen Tale', 'Cougar Kids Story', 'Aardvark Adult Saga']);
  await p.getByLabel('Only show books for my grade').check();
  await p.getByRole('heading', { name: 'Aardvark Adult Saga' }).waitFor({ state: 'detached' });
  assert.deepEqual(await order(), ['Badger Teen Tale', 'Cougar Kids Story']);
  // Not remembered: computers are shared, so reloading (or the next student) starts fresh.
  await p.reload();
  assert.equal(await p.getByLabel('My grade', { exact: true }).inputValue(), '');
  assert.equal(await p.getByLabel('Only show books for my grade').isChecked(), false);
  assert.deepEqual(await p.evaluate(() => [localStorage.getItem('asl-my-grade'), localStorage.getItem('asl-only-my-grade')]), [null, null], 'nothing saved on the computer');
  await p.close();
});
