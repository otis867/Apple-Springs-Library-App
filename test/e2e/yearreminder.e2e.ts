// The yearly “move grades up” reminder: on the library computer's Dashboard from August 1st; not on other devices.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { chromium, type Browser } from 'playwright';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asl-e2e-reminder-'));
process.env.DATA_DIR = tmp;
process.env.BACKUP_KEY_FILE = path.join(tmp, 'keys', 'backup.key');
const { openDb, migrate } = await import('../../src/db/database.js');
const { createApp } = await import('../../src/app.js');
const { hashPassword } = await import('../../src/services/auth.js');

const db = openDb(path.join(tmp, 'library.db'));
migrate(db);
db.prepare(`DELETE FROM settings WHERE key LIKE 'year_end_reminder%'`).run();
db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id, must_change_pw) VALUES ('admin', 'E2E Admin', ?, 1, 0)`).run(hashPassword('my-own-password-1'));
let clock = new Date('2027-08-03T10:00:00');

let server: any, port = 0, browser: Browser;
before(async () => {
  server = createApp(db, { clock: () => clock }).listen(0, '0.0.0.0'); await new Promise(r => server.once('listening', r));
  port = server.address().port;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const signIn = async (base: string) => {
  const page = await browser.newPage();
  await page.goto(base);
  await page.getByLabel('Username').fill('admin'); await page.getByLabel('Password').fill('my-own-password-1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
  return page;
};

test('in August the library computer’s Dashboard reminds staff to move grades up; “Remind me next week” and “Already done” work', async () => {
  const page = await signIn(`http://127.0.0.1:${port}`);
  const box = page.locator('.year-end-reminder');
  await box.locator('strong', { hasText: 'New school year' }).waitFor();
  assert.match(await box.innerText(), /move every student up a grade \(and graduate the 2027 seniors\)/);
  await box.getByRole('button', { name: 'Remind me next week' }).click();
  await box.waitFor({ state: 'detached' });
  clock = new Date('2027-08-11T10:00:00');                                     // a week later: back
  await page.reload(); await box.locator('strong', { hasText: 'New school year' }).waitFor();
  await box.getByRole('link', { name: 'Open End of year' }).click();
  await page.getByRole('heading', { name: 'End of year' }).waitFor();
  await page.goto(`http://127.0.0.1:${port}/#/`);
  await box.getByRole('button', { name: 'Already done this year' }).click();
  await box.waitFor({ state: 'detached' });
  await page.reload(); await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
  assert.equal(await box.count(), 0, 'gone for this year');
  await page.close();
});

test('other devices (phones, Chromebooks) never see the reminder: only the library computer counts', async () => {
  const { isThisComputer } = await import('../../src/services/connect.js');
  // The Dashboard shows the reminder only when the request comes from the library computer itself (the same rule as
  // the Stop library button). A phone or Chromebook on the school network has its own address:
  assert.equal(isThisComputer('127.0.0.1'), true);
  assert.equal(isThisComputer('::1'), true);
  assert.equal(isThisComputer('10.20.30.40'), false);
  assert.equal(isThisComputer('192.168.1.57'), false);
  const src = fs.readFileSync(new URL('../../src/app.ts', import.meta.url), 'utf8');
  assert.match(src, /year_end_reminder: isLoopback\(req\) && /, 'the Dashboard only asks for the reminder on the library computer');
  assert.match(src, /if \(!isLoopback\(req\)\) throw new AppError\(403, 'host_only', 'The yearly reminder/, 'and it can only be answered there');
});
