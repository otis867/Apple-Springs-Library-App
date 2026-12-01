// Browser tests for the 0.11 school features: charts, end of year, return station, student accounts and reviews.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { chromium, type Browser, type Page } from 'playwright';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asl-e2e-school-'));
process.env.DATA_DIR = tmp;
process.env.BACKUP_KEY_FILE = path.join(tmp, 'keys', 'backup.key');
const { openDb, migrate } = await import('../../src/db/database.js');
const { createApp } = await import('../../src/app.js');
const { hashPassword, loadPermissions } = await import('../../src/services/auth.js');
const { createEdition, addCopies } = await import('../../src/services/catalog.js');
const { createBorrower } = await import('../../src/services/borrowers.js');
const { checkout, returnCopy } = await import('../../src/services/circulation.js');
const { hashPortalCode } = await import('../../src/services/cards.js');

const db = openDb(path.join(tmp, 'library.db'));
migrate(db);
db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id, must_change_pw) VALUES ('admin', 'E2E Admin', ?, 1, 0)`).run(hashPassword('my-own-password-1'));
const admin: any = { ...(db.prepare('SELECT * FROM staff_accounts WHERE id = 1').get() as object), permissions: loadPermissions(db, 1) };
for (const [k, v] of [['public_catalog_enabled', 'true'], ['student_portal_enabled', 'true'], ['student_reviews_enabled', 'true']])
  db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(k, v);
const ed = (title: string, n = 1) => { const id = createEdition(db, 1, { title, authors: 'Test Author', confirm_distinct_reason: 'test' }); return { id, codes: addCopies(db, 1, id, n, {}) }; };
const kid = (first: string, grade: string) => createBorrower(db, 1, { first_name: first, last_name: 'Tester', category_id: 1, grade });
const mia = kid('Mia', '4'), leo = kid('Leo', '5'); kid('Ava', '5');
const read = ed('Frindle'), busy = ed('Matilda'), returning = ed('Holes');
const paperback = (() => { const id = createEdition(db, 1, { title: 'Berkley Paperback', authors: 'Test Author', isbn: '0425067947', confirm_distinct_reason: 'test' }); return { id, codes: addCopies(db, 1, id, 1, {}) }; })();
checkout(db, admin, mia.id, read.codes); returnCopy(db, admin, read.codes[0], {});
checkout(db, admin, leo.id, busy.codes);
checkout(db, admin, leo.id, returning.codes);
db.prepare(`UPDATE borrowers SET portal_code_hash = ?, student_username = 'mia.garcia' WHERE id = ?`).run(hashPortalCode('ABCD-EFGH'), mia.id);
checkout(db, admin, leo.id, paperback.codes);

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
const go = async (hash: string) => { await page.goto(`${base}/#/blank`); await page.goto(`${base}/${hash}`); };

async function signIn() {
  await page.goto(base);
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('my-own-password-1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
}

test('charts page draws its charts with table views', async () => {
  await signIn();
  await go('#/charts');
  await page.getByRole('heading', { name: 'Checkouts by month' }).waitFor();
  assert.equal(await page.locator('.chart-grid > *').count(), 5, 'five charts (one may be empty on a weekend: “Busiest days” counts school days)');
  assert.ok(await page.locator('svg.chart').count() >= 4);
  await page.getByText('Show as a table').first().click();
  await page.getByRole('cell', { name: /Oct|Nov|Dec|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep/ }).first().waitFor();
});

test('Books still out, by grade: grouped by grade, with a grade picker (old homeroom links still open it)', async () => {
  await go('#/year-end');
  await page.getByRole('link', { name: 'Books still out, by grade' }).click();
  await page.getByRole('heading', { name: 'Books still out (by grade)' }).waitFor();
  await page.getByText('Grade 5 — 3 book(s) out').waitFor();
  await page.locator('select[name=grade]').selectOption('4');
  await page.getByRole('button', { name: 'Apply' }).click();
  await page.getByText('No books are checked out.').waitFor();
  assert.match(page.url(), /#\/reports\/out_by_grade\?grade=4$/);
  await go('#/reports/out_by_homeroom');
  await page.getByText('Grade 5 — 3 book(s) out').waitFor();
});

test('end of year: preview a grade, archive those without books out', async () => {
  await go('#/year-end');
  await page.locator('select[name=grade]').selectOption('5');
  await page.getByRole('button', { name: 'Preview' }).click();
  await page.getByText('2 active student(s) match').waitFor();
  await page.getByText('1 still have books out').waitFor();
  await page.getByLabel(/^Reason/).fill('Moved to middle school');
  await page.getByRole('button', { name: 'Archive these students' }).click();
  await dlg().getByRole('button', { name: 'Archive' }).click();
  await page.getByText('Archived 1 student(s). 1 with books out were left active.').waitFor();
});

test('return station: start, return a book, staff password to close', async () => {
  await go('#/return');
  await page.getByRole('button', { name: 'Start self-service return station' }).click();
  await dlg().getByRole('button', { name: 'Start return station' }).click();
  await page.getByRole('heading', { name: /return your books here/ }).waitFor();
  assert.equal(await page.locator('nav').count(), 0, 'no staff menu on the station');
  await page.getByLabel('Scan a book to return it').fill(returning.codes[0]);
  await page.keyboard.press('Enter');
  await page.getByText('Thank you! Your book is returned.').waitFor();
  await page.getByText('“Holes”').waitFor();
  assert.ok(!(await page.content()).includes('Leo'), 'no student names');
  await page.getByRole('button', { name: 'Staff' }).click();
  await dlg().getByLabel('Staff username').fill('admin');
  await dlg().getByLabel('Password').fill('my-own-password-1');
  await dlg().getByRole('button', { name: 'Close station' }).click();
  await page.getByRole('heading', { name: 'Return books' }).waitFor();
});

test('student: sign in with username and password, see books, place a hold, rate a book', async () => {
  const s = await browser.newPage();
  s.on('pageerror', e => { throw e; });
  await s.goto(`${base}/catalog`);
  await s.getByRole('button', { name: 'Student sign-in' }).click();
  await s.getByLabel('Username').fill('mia.garcia');
  await s.getByLabel('Password').fill('abcd-efgh');
  await s.getByRole('button', { name: 'Sign in', exact: true }).click();
  await s.getByText('Hi, Mia!').waitFor();
  await s.getByRole('heading', { name: 'My books' }).waitFor();
  await s.getByRole('button', { name: 'Rate this book' }).click();
  await s.getByRole('radio', { name: '4 stars' }).click();
  await s.getByPlaceholder(/What did you think/).fill('So funny!');
  await s.getByRole('button', { name: 'Send' }).click();
  await s.getByText('(waiting for the librarian)').waitFor();
  await s.getByLabel(/^Search by title/).fill('Matilda');
  await s.getByRole('button', { name: 'Search' }).click();
  await s.getByText('1 result(s)').waitFor();
  await s.getByRole('button', { name: 'Place a hold' }).click();
  await s.getByText('You’re number 1 in line').waitFor();
  await s.close();
});

test('staff approve the review; it shows in the catalog with grade only', async () => {
  await go('#/reviews');
  await page.getByText('So funny!').waitFor();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await page.getByText('No reviews are waiting.').waitFor();
  const p = await browser.newPage();
  await p.goto(`${base}/catalog`);
  await p.getByLabel(/^Search by title/).fill('Frindle');
  await p.getByRole('button', { name: 'Search' }).click();
  await p.getByRole('button', { name: 'Read 1 student review' }).click();
  await p.getByText('— A student in grade 4').waitFor();
  assert.ok(!(await p.content()).includes('Mia'));
  await p.close();
});

test('QR welcome page: “I’m a student” leads to the catalog and student sign-in works', async () => {
  const s = await browser.newPage();
  s.on('pageerror', e => { throw e; });
  await s.goto(`${base}/welcome`);
  await s.getByText('Who are you?').waitFor();
  await s.getByRole('link', { name: /I’m a student/ }).click();
  await s.waitForURL(/\/catalog$/);
  await s.getByRole('button', { name: 'Student sign-in' }).click();
  await s.getByLabel('Username').fill('mia.garcia');
  await s.getByLabel('Password').fill('ABCD-EFGH');
  await s.getByRole('button', { name: 'Sign in', exact: true }).click();
  await s.getByText('Hi, Mia!').waitFor();
  await s.close();
});

test('return desk: an unlinked store barcode asks for the ISBN once, then returns the book; next time it just works', async () => {
  await go('#/return');
  await page.getByLabel(/Scan or type/).first().fill('036000291452');
  await page.keyboard.press('Enter');
  await dlg().locator('input[name=isbn]').fill('0425067947');
  await dlg().getByRole('button', { name: 'Link and continue' }).click();
  await dlg().getByText('Berkley Paperback').waitFor();                      // “Is this the book?”
  await dlg().getByRole('button', { name: 'Yes, link it' }).click();
  await page.getByText(/Berkley Paperback/).first().waitFor();
  assert.equal((db.prepare('SELECT upc FROM editions WHERE id = ?').get(paperback.id) as any).upc, '0036000291452');
  assert.equal((db.prepare('SELECT status FROM copies WHERE copy_code = ?').get(paperback.codes[0]) as any).status, 'available');
});

test('staff give a student a username, print the card with a password; the student signs in and changes the password', async () => {
  // Staff: add a username on the student's page
  await go(`#/borrowers/${leo.id}`);
  await page.getByText('No username yet').waitFor();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await dlg().getByLabel(/^Username/).fill('leo.tester');
  assert.equal(await dlg().getByText(/reason/i).count(), 0, 'no reason is asked for');
  assert.equal(await dlg().getByLabel('Category').count(), 0, 'students are only students: no category choice');
  await dlg().getByRole('button', { name: 'Save' }).click();
  await page.getByText(/Username: leo\.tester/).waitFor();
  // Staff: print the library card with a new password (read it off the printed card)
  const card = await (await page.request.get(`${base}/library-cards?ids=${leo.id}&codes=1`)).text();
  assert.match(card, /STU\d{5}/, 'the card shows the STU number');
  const pw = /Password: <b>([A-Z2-9]{4}-[A-Z2-9]{4})<\/b>/.exec(card)![1];
  // Student: sign in with username + password, change the password, sign out, sign in with the new one
  const s = await browser.newPage();
  s.on('pageerror', e => { throw e; });
  const signIn = async (password: string) => {
    await s.goto(`${base}/catalog`);
    await s.getByRole('button', { name: 'Student sign-in' }).click();
    await s.getByLabel('Username').fill('leo.tester');
    await s.getByLabel('Password').fill(password);
    await s.getByRole('button', { name: 'Sign in', exact: true }).click();
  };
  await signIn(pw);
  await s.getByText('Hi, Leo!').waitFor();
  await s.getByRole('button', { name: 'My books' }).click();
  await s.getByRole('button', { name: 'Change my password' }).click();
  await s.getByLabel('Current password').fill(pw);
  await s.getByLabel(/^New password \(at least/).fill('Reading4ever');
  await s.getByLabel('New password again').fill('Reading4ever');
  await s.getByRole('button', { name: 'Change password' }).click();
  await s.getByText('Your password is changed.').waitFor();
  await s.getByRole('button', { name: 'Sign out' }).click();
  await signIn(pw);
  await s.getByText('That username and password don’t match.').waitFor();
  await signIn('Reading4ever');
  await s.getByText('Hi, Leo!').waitFor();
  await s.close();
  await go(`#/borrowers/${leo.id}`);
  await page.getByText(/chose their own password/).waitFor();
});

test('check out to a staff member: the Staff tab lists the people in Staff & roles; they never show as students', async () => {
  db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id, must_change_pw) VALUES ('mrsjones', 'Linda Jones', 'x', 2, 0)`).run();
  const staffBook = ed('Teaching with Comics');
  await go('#/checkout');
  await page.getByRole('tab', { name: 'Staff' }).click();
  await page.getByLabel('Find staff member').fill('jones');
  const row = page.locator('tbody tr', { hasText: 'Linda Jones' });
  assert.match(await row.innerText(), /Linda Jones[\s\S]*0/);
  await row.getByRole('button', { name: 'Select' }).click();
  await page.locator('.result-big', { hasText: 'Linda Jones' }).waitFor();
  await page.getByText(/0 of 10 books checked out/).waitFor();                    // staff loan rules
  await page.getByLabel('Scan or type copy ID').fill(staffBook.codes[0]);
  await page.keyboard.press('Enter');
  await page.getByText(`Checked out ${staffBook.codes[0]}: Teaching with Comics`).waitFor();
  const b = db.prepare(`SELECT b.first_name, b.last_name, c.name category FROM borrowers b JOIN borrower_categories c ON c.id = b.category_id
      JOIN staff_accounts a ON a.id = b.staff_account_id WHERE a.username = 'mrsjones'`).get() as any;
  assert.deepEqual(b, { first_name: 'Linda', last_name: 'Jones', category: 'Staff' });
  // The tab is remembered; the student tab still works; staff aren't in the Students list.
  await go('#/checkout');
  await page.getByLabel('Find staff member').waitFor();
  await page.getByRole('tab', { name: 'Students' }).click();
  await page.getByLabel(/Find student by name/).fill('Jones');
  await page.getByText('No matching students.').waitFor();
  await go('#/borrowers');
  await page.getByLabel('Search students').fill('Linda');
  await page.getByText('No students match.', { exact: false }).waitFor();
  // Adding a student: no Student/Staff choice; they are a student.
  await page.getByRole('button', { name: 'Add student' }).click();
  assert.equal(await dlg().getByLabel('Category').count(), 0);
  await dlg().getByLabel('First name').fill('New'); await dlg().getByLabel('Last name').fill('Kid');
  await dlg().getByRole('button', { name: 'Add student' }).click();
  await page.getByRole('heading', { name: 'New Kid' }).waitFor();
  assert.equal((db.prepare(`SELECT c.name FROM borrowers b JOIN borrower_categories c ON c.id = b.category_id WHERE b.first_name = 'New'`).get() as any).name, 'Students');
});

test('checkout: a 7th grader and an 18+ book → “Are you sure?”; cancel keeps it, confirm checks it out', async () => {
  const zoe = kid('Zoe', '7');
  const adultId = createEdition(db, 1, { title: 'Grown-Up Thriller', authors: 'Test Author', age_range: '18+', confirm_distinct_reason: 'test' });
  const [code] = addCopies(db, 1, adultId, 1, {});
  await go('#/checkout');
  await page.getByRole('tab', { name: 'Students' }).click();
  await page.getByLabel(/Find student by name/).fill('Zoe');
  await page.locator('tbody tr', { hasText: 'Tester, Zoe' }).getByRole('button', { name: 'Select' }).click();
  await page.getByLabel('Scan or type copy ID').fill(code);
  await page.keyboard.press('Enter');
  await dlg().getByText('Zoe Tester is in 7th grade (about 12).').waitFor();
  assert.match(await dlg().innerText(), /Grown-Up Thriller is rated 18\+/);
  await dlg().getByRole('button', { name: 'Cancel' }).click();
  await page.getByText('Not checked out: Grown-Up Thriller.').waitFor();
  assert.equal((db.prepare(`SELECT status FROM copies WHERE copy_code = ?`).get(code) as any).status, 'available');
  await page.getByLabel('Scan or type copy ID').fill(code);
  await page.keyboard.press('Enter');
  await dlg().getByRole('button', { name: 'Check it out anyway' }).click();
  await page.getByText(`Checked out ${code}: Grown-Up Thriller`).waitFor();
  assert.equal((db.prepare(`SELECT COUNT(*) n FROM loans l JOIN copies c ON c.id = l.copy_id WHERE c.copy_code = ? AND l.borrower_id = ?`).get(code, zoe.id) as any).n, 1);
});

test('shared Chromebook: a student left signed in is signed out after 15 minutes without use; the next student starts fresh', async () => {
  const ivy = kid('Ivy', '8');
  db.prepare(`UPDATE borrowers SET portal_code_hash = ?, student_username = 'ivy.tester' WHERE id = ?`).run(hashPortalCode('WXYZ-2345'), ivy.id);
  const ctx = await browser.newContext();
  const s = await ctx.newPage();
  await s.clock.install();
  await s.goto(`${base}/catalog`);
  await s.getByRole('button', { name: 'Student sign-in' }).click();
  await s.getByLabel('Username').fill('ivy.tester');
  await s.getByLabel('Password').fill('WXYZ-2345');
  await s.getByRole('button', { name: 'Sign in', exact: true }).click();
  await s.getByText('Hi, Ivy!').waitFor();
  await s.getByText('8th grade').waitFor();
  // The student walks away.
  await s.clock.fastForward('16:00');
  await s.getByText('You were signed out because nobody used this computer for 15 minutes.').waitFor();
  await s.getByRole('button', { name: 'Student sign-in' }).waitFor();
  assert.equal(await s.getByLabel('My grade', { exact: true }).inputValue(), '', 'the grade choice is cleared too');
  const cookies = await ctx.cookies();
  assert.ok(!cookies.some(c => c.name === 'asl_student' && c.value), 'no student sign-in left on the computer');
  await ctx.close();
});
