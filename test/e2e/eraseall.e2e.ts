// Erase all books has its own password: an administrator sets it (Settings → Erase all books) and gives it out; a staff
// member who knows it can erase from the Catalog page (their own sign-in password doesn't work). A backup is made first.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { chromium, type Browser } from 'playwright';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asl-e2e-erase-'));
process.env.DATA_DIR = tmp;
process.env.BACKUP_KEY_FILE = path.join(tmp, 'keys', 'backup.key');
const { openDb, migrate } = await import('../../src/db/database.js');
const { createApp } = await import('../../src/app.js');
const { hashPassword } = await import('../../src/services/auth.js');
const { createEdition, addCopies } = await import('../../src/services/catalog.js');
const { createBorrower } = await import('../../src/services/borrowers.js');
const db = openDb(path.join(tmp, 'library.db'));
migrate(db);
db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id, must_change_pw) VALUES ('admin', 'E2E Admin', ?, 1, 0)`).run(hashPassword('my-own-password-1'));
db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id, must_change_pw) VALUES ('helper', 'Library Helper', ?, 2, 0)`).run(hashPassword('helper-sign-in-1'));
for (const t of ['Test Book One', 'Test Book Two', 'Test Book Three']) { const id = createEdition(db, 1, { title: t, confirm_distinct_reason: 'test' }); addCopies(db, 1, id, 2, {}); }
createBorrower(db, 1, { first_name: 'Kept', last_name: 'Student', grade: '7' });

let server: any, base = '', browser: Browser;
before(async () => {
  server = createApp(db).listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const signIn = async (user: string, pw: string) => {
  const page = await browser.newPage();
  await page.goto(base);
  await page.getByLabel('Username').fill(user); await page.getByLabel('Password').fill(pw);
  await page.getByRole('button', { name: 'Sign in' }).click(); await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
  return page;
};

test('the administrator sets the erase password; until then nobody can erase', async () => {
  const page = await signIn('admin', 'my-own-password-1');
  await page.goto(`${base}/#/admin`);
  await page.getByRole('tab', { name: 'Erase all books' }).click();
  await page.getByText('No erase password yet').waitFor();
  await page.getByRole('button', { name: 'Erase all books…' }).click();
  await page.getByText('No erase password has been set yet.').waitFor();
  await page.getByLabel(/^Erase password/).fill('give-me-out-42');
  await page.getByLabel('Type it again').fill('give-me-out-42');
  await page.getByRole('button', { name: 'Set erase password' }).click();
  await page.getByText('✓ An erase password is set.').waitFor();
  const all = await (await page.request.get(`${base}/api/settings`)).json();
  assert.ok(!Object.keys(all).some(k => k.includes('erase')), 'the erase password is never sent to a screen');
  await page.close();
});

test('a staff member erases all books from the Catalog page with the erase password (not their own); students stay; backup made', async () => {
  const page = await signIn('helper', 'helper-sign-in-1');
  const errs: string[] = []; page.on('pageerror', e => errs.push(e.message));
  const dlg = () => page.locator('dialog[open]');
  await page.goto(`${base}/#/catalog`);
  await page.getByRole('link', { name: 'Erase all books…' }).click();
  assert.equal(await page.getByRole('button', { name: /Set erase password|Change erase password/ }).count(), 0, 'staff can’t change the erase password');
  await page.getByRole('button', { name: 'Erase all books…' }).click();
  await dlg().getByText('This erases 3 books and 6 copies.').waitFor();
  await dlg().getByText(/Copy numbers start over at AS0001/).waitFor();
  await dlg().getByLabel('Type ERASE ALL BOOKS').fill('ERASE ALL BOOKS');
  await dlg().getByLabel('Erase password').fill('helper-sign-in-1');                // their own sign-in password: no
  await dlg().getByRole('button', { name: 'Erase all books' }).click();
  await page.getByText('That erase password is incorrect.').waitFor();
  assert.equal((db.prepare('SELECT COUNT(*) n FROM editions WHERE erased = 0').get() as any).n, 3, 'nothing erased');
  await page.getByRole('button', { name: 'Erase all books…' }).click();
  await dlg().getByLabel('Type ERASE ALL BOOKS').fill('ERASE ALL BOOKS');
  await dlg().getByLabel('Erase password').fill('give-me-out-42');
  await dlg().getByRole('button', { name: 'Erase all books' }).click();
  await page.getByText('Erased 3 books (6 copies). The next copy you add will be AS0001.').waitFor({ timeout: 30000 });
  assert.equal((db.prepare('SELECT COUNT(*) n FROM editions WHERE erased = 0').get() as any).n, 0);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM borrowers').get() as any).n, 1, 'students stay');
  const bk = db.prepare(`SELECT status FROM backups ORDER BY id DESC LIMIT 1`).get() as any;
  assert.ok(bk && bk.status !== 'failed', 'a backup was made first');
  // A complete start over: the next copy added is AS0001 again.
  await page.goto(`${base}/#/catalog`);
  const r = await page.evaluate(async () => {
    const h = { 'Content-Type': 'application/json', 'X-Requested-With': 'library-app' };
    const ed = await (await fetch('/api/editions', { method: 'POST', headers: h, body: JSON.stringify({ title: 'First Real Book', confirm_distinct_reason: 'test' }) })).json();
    return (await fetch(`/api/editions/${ed.id}/copies`, { method: 'POST', headers: h, body: JSON.stringify({ count: 1 }) })).json();
  });
  assert.equal(JSON.stringify(r).match(/AS\d+/)?.[0], 'AS0001', JSON.stringify(r));
  assert.deepEqual(errs, []);
});
