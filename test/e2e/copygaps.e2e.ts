// All copies explains unused copy numbers (“AS0101 but only 99 copies”): which numbers and why.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { chromium } from 'playwright';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asl-e2e-gaps-'));
Object.assign(process.env, { DATA_DIR: tmp, BACKUP_KEY_FILE: path.join(tmp, 'keys', 'backup.key'), OPENLIBRARY_BASE: 'http://127.0.0.1:9', GOOGLE_BOOKS_BASE: 'http://127.0.0.1:9', APPLE_BOOKS_BASE: 'http://127.0.0.1:9' });
const { openDb, migrate } = await import('../../src/db/database.js');
const { createApp } = await import('../../src/app.js');
const { hashPassword, loadPermissions } = await import('../../src/services/auth.js');
const { createEdition, addCopies } = await import('../../src/services/catalog.js');
const { undoQuickAdd } = await import('../../src/services/quickadd.js');
const db = openDb(path.join(tmp, 'library.db'));
migrate(db);
db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id, must_change_pw) VALUES ('admin', 'E2E Admin', ?, 1, 0)`).run(hashPassword('my-own-password-1'));
let server: any, base = '';
before(async () => { server = createApp(db).listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r)); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server?.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('All copies: “Why does the highest copy number not match…” lists the numbers an Undo used', async () => {
  const id = createEdition(db, 1, { title: 'Holes', confirm_distinct_reason: 't' });
  const codes = addCopies(db, 1, id, 3, {});
  const admin: any = { ...(db.prepare('SELECT * FROM staff_accounts WHERE id = 1').get() as object), permissions: loadPermissions(db, 1) };
  undoQuickAdd(db, admin, codes[1]);
  const b = await chromium.launch();
  try {
    const p = await b.newPage(); const errs: string[] = []; p.on('pageerror', e => errs.push(String(e)));
    await p.goto(base);
    await p.getByLabel('Username').fill('admin'); await p.getByLabel('Password').fill('my-own-password-1');
    await p.getByRole('button', { name: 'Sign in' }).click(); await p.getByRole('heading', { name: 'Dashboard' }).waitFor();
    await p.goto(`${base}/#/copies`);
    await p.getByText('Why does the highest copy number not match the number of copies?').waitFor();
    await p.getByText('Copy numbers go up to AS0003. In the library: 2. Not in use: 1.').waitFor();   // opens by itself: it can be tidied
    await p.getByRole('cell', { name: 'AS0002' }).waitFor();
    await p.getByRole('cell', { name: 'Undo in Quick add (a scan by mistake)' }).waitFor();
    await p.getByRole('button', { name: 'Tidy up the numbers now' }).click();
    await p.getByText('AS0003 → AS0002').waitFor();
    await p.getByText('Why does the highest copy number not match').waitFor({ state: 'detached' });
    assert.deepEqual((db.prepare('SELECT copy_code FROM copies ORDER BY copy_code').all() as any[]).map(r => r.copy_code), ['AS0001', 'AS0002']);
    // The list shows them in number order.
    await p.waitForFunction(() => [...document.querySelectorAll('table a[href^="#/copy/"]')].map(a => a.textContent).join(',') === 'AS0001,AS0002', null, { timeout: 10_000 });
    assert.deepEqual(errs, []);
  } finally { await b.close(); }
});
