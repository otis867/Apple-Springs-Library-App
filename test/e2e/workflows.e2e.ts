// Browser end-to-end test of the main staff workflows, against a throwaway database with synthetic data.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { chromium, type Browser, type Page } from 'playwright';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asl-e2e-'));
process.env.DATA_DIR = tmp;
process.env.BACKUP_KEY_FILE = path.join(tmp, 'keys', 'backup.key');
const { openDb, migrate } = await import('../../src/db/database.js');
const { createApp } = await import('../../src/app.js');
const { hashPassword } = await import('../../src/services/auth.js');

const db = openDb(path.join(tmp, 'library.db'));
migrate(db);
db.prepare(`INSERT INTO shelves (name) VALUES ('P-PAT')`).run();
db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id, must_change_pw) VALUES ('admin', 'E2E Admin', ?, 1, 1)`).run(hashPassword('temporary-pass-1'));
let server: any, base = '', browser: Browser, page: Page;
const dialogs: string[] = [];

before(async () => {
  server = createApp(db).listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
  page = await browser.newPage({ acceptDownloads: true });
  page.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
  page.on('pageerror', e => { throw e; });
});
after(async () => { await browser?.close(); server?.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const dlg = () => page.locator('dialog[open]');
async function shot(name: string) { if (process.env.E2E_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.E2E_SCREENSHOTS, `${name}.png`), fullPage: true }); }

test('sign in and set own password', async () => {
  await page.goto(base);
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('temporary-pass-1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await dlg().getByLabel('Current password').fill('temporary-pass-1');
  await dlg().getByLabel(/^New password/).fill('my-own-password-1');
  await dlg().getByLabel('Repeat new password').fill('my-own-password-1');
  await dlg().getByRole('button', { name: 'Change password' }).click();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
  await shot('dashboard');
});

test('add an edition with two physical copies', async () => {
  await page.goto(`${base}/#/catalog/new`);
  await page.getByLabel('Title', { exact: true }).fill('Bridge to Terabithia');
  await page.getByLabel(/^Author/).fill('Katherine Paterson');
  await page.getByLabel('Number of copies').fill('2');
  await page.getByLabel(/^Shelf/).selectOption({ label: 'P-PAT' });
  await page.getByLabel(/^Replacement cost/).fill('15.00');
  await page.getByRole('button', { name: 'Save book' }).click();
  await page.getByRole('heading', { name: 'Bridge to Terabithia' }).waitFor();
  await page.getByRole('link', { name: 'AS0002' }).waitFor();
  assert.equal(await page.getByRole('cell', { name: 'P-PAT' }).count(), 2, 'both copies on the chosen shelf');
  await shot('edition');
});

test('generate and print a barcode label', async () => {
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: 'Print copy labels' }).click()]);
  await popup.waitForLoadState();
  assert.ok(await popup.locator('svg').count() >= 2);
  assert.ok((await popup.content()).includes('AS0001'));
  await popup.close();
});

test('add and find a student', async () => {
  await page.goto(`${base}/#/borrowers`);
  await page.getByRole('button', { name: 'Add student' }).click();
  await dlg().getByLabel('First name').fill('Jesse');
  await dlg().getByLabel('Last name').fill('Aarons');
  await dlg().getByLabel(/^School student ID/).fill('T1001');
  await dlg().getByRole('button', { name: 'Add student' }).click();
  await page.getByRole('heading', { name: 'Jesse Aarons' }).waitFor();
  await page.goto(`${base}/#/borrowers`);
  await page.getByRole('cell', { name: 'Aarons, Jesse' }).waitFor();          // everyone is listed before typing
  await page.getByLabel('Search students').fill('Aar');
  await page.getByRole('cell', { name: 'Aarons, Jesse' }).waitFor();
});

async function pickBorrower(name: string) {
  await page.getByLabel('Find student by name').fill(name);
  await page.getByRole('button', { name: 'Select' }).first().click();
}

test('check out a book, renew it, return it with an overdue fee', async () => {
  await page.goto(`${base}/#/checkout`);
  await pickBorrower('Jesse');
  await page.getByLabel('Scan or type copy ID').fill('AS0001');
  await page.keyboard.press('Enter');
  await page.getByText('Checked out AS0001').waitFor();
  await shot('checkout');
  await page.goto(`${base}/#/borrowers/1`);
  await page.getByRole('button', { name: /Renew/ }).click();
  await page.waitForTimeout(300);
  assert.ok(dialogs.some(d => d.includes('Renewed')));
  // Simulate time passing: make the loan 3 days overdue.
  const d = new Date(Date.now() - 3 * 86400000); const due = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  db.prepare(`UPDATE loans SET due_date = ?, checkout_date = ? WHERE id = 1`).run(due, '2020-01-01');
  await page.goto(`${base}/#/return`);
  await page.getByLabel('Scan or type copy ID').fill('AS0001');
  await page.keyboard.press('Enter');
  await page.getByText('3 day(s) late — overdue charge $1.50').waitFor();
  await shot('return');
});

test('create and fulfil a hold', async () => {
  await page.goto(`${base}/#/borrowers`);
  await page.getByRole('button', { name: 'Add student' }).click();
  await dlg().getByLabel('First name').fill('Leslie'); await dlg().getByLabel('Last name').fill('Burke');
  await dlg().getByRole('button', { name: 'Add student' }).click();
  await page.getByRole('heading', { name: 'Leslie Burke' }).waitFor();
  // Jesse borrows both copies, Leslie places a hold
  await page.goto(`${base}/#/checkout`);
  await pickBorrower('Jesse');
  for (const c of ['AS0001', 'AS0002']) { await page.getByLabel('Scan or type copy ID').fill(c); await page.keyboard.press('Enter'); await page.getByText(`Checked out ${c}`).waitFor(); }
  await page.goto(`${base}/#/catalog/1`);
  await page.getByRole('button', { name: 'Place hold' }).click();
  await dlg().getByLabel('Find student by name').fill('Leslie');
  await dlg().getByRole('button', { name: 'Select' }).click();
  await page.waitForTimeout(300);
  assert.ok(dialogs.some(d => d.includes('Queue position 1')));
  await page.goto(`${base}/#/return`);
  await page.getByLabel('Scan or type copy ID').fill('AS0002'); await page.keyboard.press('Enter');
  await page.getByText(/HOLDS SHELF for Leslie Burke/).waitFor();
  await page.goto(`${base}/#/holds`);
  await page.getByRole('cell', { name: 'AS0002' }).waitFor();
  await page.goto(`${base}/#/checkout`);
  await pickBorrower('Leslie');
  await page.getByLabel('Scan or type copy ID').fill('AS0002'); await page.keyboard.press('Enter');
  await page.getByText('hold fulfilled').waitFor();
});

test('record damage and clear a repaired copy', async () => {
  await page.goto(`${base}/#/return`);
  await page.getByLabel('This book is damaged').check();
  await page.getByLabel('Scan or type copy ID').fill('AS0002'); await page.keyboard.press('Enter');
  await dlg().getByLabel('Damage notes').fill('Spine cracked'); await dlg().getByRole('button', { name: 'Return as damaged' }).click();
  await page.getByText('Marked damaged').waitFor();
  await page.goto(`${base}/#/copy/AS0002`);
  await page.getByRole('button', { name: 'Clear as repaired' }).click();
  await dlg().getByLabel('Reason / notes').fill('Glued spine'); await dlg().getByRole('button', { name: 'Save' }).click();
  await page.locator('dd .badge', { hasText: 'Available' }).waitFor();
});

test('declare a book lost with an approved replacement charge, then record a payment', async () => {
  await page.goto(`${base}/#/copy/AS0001`);
  await page.getByRole('button', { name: 'Declare lost' }).click();
  await dlg().getByText('Charge the student').click();
  await dlg().getByLabel('Reason / notes').fill('Student reported lost');
  await dlg().getByRole('button', { name: 'Save' }).click();
  await page.locator('dd .badge', { hasText: 'Lost' }).waitFor();
  await page.goto(`${base}/#/borrowers/1`);
  await page.getByText('Balance owed: $16.50').waitFor();     // $1.50 overdue + $15.00 replacement
  await page.getByRole('button', { name: 'Record payment' }).click();
  await dlg().getByLabel(/^Amount/).fill('6.50'); await dlg().getByRole('button', { name: 'Save' }).click();
  await page.getByText('Balance owed: $10.00').waitFor();
  await shot('borrower-ledger');
});

test('run and export a report', async () => {
  await page.goto(`${base}/#/reports/fees`);
  await page.getByRole('heading', { name: 'Fees and payments' }).waitFor();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Export CSV' }).click()]);
  const csv = fs.readFileSync(await dl.path(), 'utf8');
  assert.ok(csv.includes('Fees and payments'));
});

test('import a student roster', async () => {
  const f = path.join(tmp, 'roster.csv');
  fs.writeFileSync(f, 'Student ID,First Name,Last Name,Grade\nT2001,Maybelle,Aarons,2\nT2002,Janice,Avery,7\n');
  await page.goto(`${base}/#/import`);
  await page.getByLabel('File', { exact: true }).setInputFiles(f);
  await page.getByRole('button', { name: 'Preview import' }).click();
  await page.getByText(/Add: 2/).waitFor();
  await page.getByRole('button', { name: 'Commit import' }).click();
  await page.getByText('Added 2').waitFor();
});

test('generate the public catalog PDF; public page shows no private data', async () => {
  await page.goto(`${base}/#/reports`);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Generate PDF' }).click()]);
  assert.equal(fs.readFileSync(await dl.path()).subarray(0, 4).toString(), '%PDF');
  const pub = await browser.newPage();
  await pub.goto(`${base}/catalog`);
  await pub.getByRole('heading', { name: 'Bridge to Terabithia' }).waitFor();
  const text = await pub.locator('body').innerText();
  for (const s of ['Jesse', 'Aarons', 'Leslie', 'T1001']) assert.ok(!text.includes(s), `public page leaked ${s}`);
  await pub.close();
});

test('create and verify a backup, then run a restore test', async () => {
  await page.goto(`${base}/#/backups`);
  await page.getByRole('button', { name: 'Back up now' }).click();
  await page.getByText('Backup created and verified.').waitFor();
  await page.waitForTimeout(1000);
  await page.getByRole('button', { name: 'Test restore' }).first().click();
  await page.waitForTimeout(500);
  assert.ok(dialogs.some(d => d.includes('Restore test passed')));
  await shot('backups');
});

test('import a catalog spreadsheet (Excel)', async () => {
  const { default: writeExcelFile } = await import('write-excel-file/node');
  const f = path.join(tmp, 'books.xlsx');
  fs.writeFileSync(f, await writeExcelFile([[{ value: 'Title' }, { value: 'Author' }, { value: 'Copies' }, { value: 'Shelf location' }],
    [{ value: 'Jacob Have I Loved' }, { value: 'Katherine Paterson' }, { value: 2 }, { value: 'P-PAT' }]] as any).toBuffer());
  await page.goto(`${base}/#/import`);
  await page.getByLabel('What are you importing?').selectOption('catalog');
  await page.getByLabel('File', { exact: true }).setInputFiles(f);
  await page.getByRole('button', { name: 'Preview import' }).click();
  await page.getByText('Preview — nothing has been saved yet.').waitFor();
  await page.getByRole('button', { name: 'Commit import' }).click();
  await page.getByText('Added 1 edition(s) and 2 copies').waitFor();
  await page.getByRole('link', { name: /Print labels for 2 new copies/ }).waitFor();
});

test('merge a duplicate edition after previewing the impact', async () => {
  await page.goto(`${base}/#/catalog/new`);
  await page.getByLabel('Title', { exact: true }).fill('Bridge to Terabithia (entered twice)');
  await page.getByRole('button', { name: 'Save book' }).click();
  await page.getByRole('heading', { name: 'Bridge to Terabithia (entered twice)' }).waitFor();
  await page.getByRole('button', { name: 'Merge duplicate…' }).click();
  await dlg().getByLabel('Find the edition to keep').fill('Bridge');
  await dlg().getByRole('button', { name: 'Keep this one' }).first().click();
  await dlg().getByText(/copies move/).waitFor();
  await dlg().getByLabel('Reason').fill('Entered twice by mistake');
  await dlg().getByRole('button', { name: 'Merge editions' }).click();
  await page.getByRole('heading', { name: 'Bridge to Terabithia', exact: true }).waitFor();
  assert.ok(dialogs.some(d => d.startsWith('Merged.')));
});

test('export a report as PDF', async () => {
  await page.goto(`${base}/#/reports/collection`);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Export PDF' }).click()]);
  assert.equal(fs.readFileSync(await dl.path()).subarray(0, 4).toString(), '%PDF');
});

test('offline return is queued as pending, then confirmed by the host after reconnecting', async () => {
  await page.goto(`${base}/#/checkout`);
  await pickBorrower('Leslie');
  await page.getByLabel('Scan or type copy ID').fill('AS0003'); await page.keyboard.press('Enter');
  await page.getByText('Checked out AS0003').waitFor();
  await page.goto(`${base}/#/return`);
  await page.getByRole('heading', { name: 'Return books' }).waitFor();
  await page.context().setOffline(true);
  await page.getByLabel('Scan or type copy ID').fill('AS0003'); await page.keyboard.press('Enter');
  await page.getByText(/saved on this computer as PENDING SYNCHRONIZATION/).waitFor();
  await page.getByText(/1 pending synchronization/).waitFor();
  assert.equal((db.prepare(`SELECT status FROM copies WHERE copy_code = 'AS0003'`).get() as any).status, 'checked_out', 'not applied while offline');
  await page.context().setOffline(false);
  await page.getByRole('button', { name: 'Retry now' }).click();
  await page.getByText('Confirmed by host').first().waitFor();
  assert.equal((db.prepare(`SELECT status FROM copies WHERE copy_code = 'AS0003'`).get() as any).status, 'available');
  await page.getByRole('button', { name: 'Retry now' }).click();      // a second sync must not apply it twice
  await page.waitForTimeout(300);
  assert.equal((db.prepare(`SELECT COUNT(*) n FROM loans l JOIN copies c ON c.id = l.copy_id WHERE c.copy_code = 'AS0003' AND l.status = 'returned'`).get() as any).n, 1);
});

test('set the retention period in Settings (nothing is anonymized until applied)', async () => {
  await page.goto(`${base}/#/admin`);
  await page.getByRole('tab', { name: 'Messaging' }).click();
  await page.getByText('Email (SMTP)').waitFor();
  await page.getByRole('tab', { name: 'Retention' }).click();
  await page.getByLabel('Archived student records').selectOption('anonymize');
  await page.getByLabel('Years after archiving').fill('5');
  await page.getByLabel('Reason / approval reference').fill('Board policy approved 2026-11-10');
  await page.getByRole('button', { name: 'Save policy' }).click();
  await page.waitForTimeout(300);
  assert.equal(JSON.parse((db.prepare(`SELECT value FROM settings WHERE key = 'retention_policy'`).get() as any).value).archived_borrowers.after_years, 5);
  assert.ok(dialogs.some(d => d.includes('Nothing has been anonymized yet')));
  assert.ok(db.prepare(`SELECT 1 FROM audit_events WHERE action = 'retention.changed'`).get());
});

test('keyboard: skip link and visible focus', async () => {
  await page.goto(`${base}/#/`);
  await page.reload();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Skip to main content');
  const outline = await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle);
  assert.notEqual(outline, 'none', 'focused element must have a visible outline');
});
