// Browser test for "Delete book" on a book's page.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { chromium, type Browser, type Page } from 'playwright';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asl-e2e-delete-'));
process.env.DATA_DIR = tmp;
process.env.BACKUP_KEY_FILE = path.join(tmp, 'keys', 'backup.key');
const { openDb, migrate } = await import('../../src/db/database.js');
const { createApp } = await import('../../src/app.js');
const { hashPassword, loadPermissions } = await import('../../src/services/auth.js');
const { createEdition, addCopies } = await import('../../src/services/catalog.js');
const { createBorrower } = await import('../../src/services/borrowers.js');
const { checkout } = await import('../../src/services/circulation.js');

const db = openDb(path.join(tmp, 'library.db'));
migrate(db);
db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id, must_change_pw) VALUES ('admin', 'E2E Admin', ?, 1, 0)`).run(hashPassword('my-own-password-1'));
const admin: any = { ...(db.prepare('SELECT * FROM staff_accounts WHERE id = 1').get() as object), permissions: loadPermissions(db, 1) };
const ed = (title: string) => { const id = createEdition(db, 1, { title, authors: 'Test Author', confirm_distinct_reason: 'test' }); return { id, codes: addCopies(db, 1, id, 1, {}) }; };
const oops = ed('Added By Mistake'), out = ed('Checked Out Book');
checkout(db, admin, createBorrower(db, 1, { first_name: 'Kim', last_name: 'Lee', category_id: 1 }).id, out.codes);

let server: any, base = '', browser: Browser, page: Page;
const alerts: string[] = [];
before(async () => {
  server = createApp(db).listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
  page = await browser.newPage();
  page.on('pageerror', e => { throw e; });
  page.on('dialog', d => { alerts.push(d.message()); d.accept(); });
  await page.goto(base);
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('my-own-password-1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
});
after(async () => { await browser?.close(); server?.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const dlg = () => page.locator('dialog[open]');

test('“Delete book” deletes a book added by mistake and goes back to the catalog', async () => {
  await page.goto(`${base}/#/catalog/${oops.id}`);
  await page.getByRole('button', { name: 'Delete book' }).click();
  await dlg().getByText('will be deleted completely').waitFor();
  await dlg().getByRole('button', { name: 'Delete book' }).click();
  await page.getByText('Deleted “Added By Mistake”.').waitFor();
  assert.match(page.url(), /#\/catalog(\?|$)/);
  assert.equal(await page.getByRole('link', { name: 'Added By Mistake' }).count(), 0);
  assert.equal(db.prepare('SELECT 1 FROM editions WHERE id = ?').get(oops.id), undefined);
});

test('a book with a copy checked out says so and is not deleted', async () => {
  await page.goto(`${base}/#/catalog/${out.id}`);
  await page.getByRole('button', { name: 'Delete book' }).click();
  await page.waitForFunction(() => true);
  await new Promise(r => setTimeout(r, 500));
  assert.match(alerts.at(-1) ?? '', /can’t be deleted yet: 1 copy is checked out \(AS0002\)/);
  assert.equal(await dlg().count(), 0, 'no delete dialog');
  assert.equal((db.prepare('SELECT is_archived FROM editions WHERE id = ?').get(out.id) as any).is_archived, 0);
});
