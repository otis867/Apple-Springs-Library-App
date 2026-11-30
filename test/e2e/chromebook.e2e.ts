// Chromebooks (students only): their own QR code (read off the screen with a QR decoder) and address open the student
// catalog straight away, with no "student or staff?" question and nothing to install.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import net from 'net';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';
import { chromium, type Browser, type Page, type Locator } from 'playwright';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asl-e2e-chromebook-'));
const origCwd = process.cwd();
process.chdir(tmp);                                         // the library's data folder (.env, secrets/)
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.BACKUP_KEY_FILE = path.join(tmp, 'keys', 'backup.key');
process.env.LIBRARY_LAN_ADDRESSES = '127.0.0.1';            // "this computer's Wi-Fi address" for the test
const port = await new Promise<number>(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => r(p)); }); });
process.env.PORT = String(port);

const { enablePhoneAccess } = await import('../../src/services/connect.js');
const { readEnv } = await import('../../src/lib/envfile.js');
const { openDb, migrate } = await import('../../src/db/database.js');
const { createApp } = await import('../../src/app.js');
const { createListener, createShortAddressServer } = await import('../../src/lib/serve.js');
const { hashPassword } = await import('../../src/services/auth.js');

await enablePhoneAccess('Apple Springs ISD');
Object.assign(process.env, readEnv(path.join(tmp, '.env')));    // what the restarted library sees (HOST, certificate)
fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
const db = openDb(path.join(process.env.DATA_DIR, 'library.db'));
migrate(db);
db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id, must_change_pw) VALUES ('admin', 'E2E Admin', ?, 1, 0)`).run(hashPassword('my-own-password-1'));
db.prepare(`UPDATE settings SET value = 'true' WHERE key IN ('public_catalog_enabled', 'student_portal_enabled')`).run();

const CROS = 'Mozilla/5.0 (X11; CrOS x86_64 15917.71.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';
let server: any, browser: Browser, page: Page;
const base = `http://127.0.0.1:${port}`;
before(async () => {
  const tls = { cert: fs.readFileSync(process.env.TLS_CERT_FILE!), key: fs.readFileSync(process.env.TLS_KEY_FILE!) };
  server = createListener(createApp(db), tls, port);
  await new Promise<void>(r => server.listen(port, '127.0.0.1', () => r()));
  browser = await chromium.launch();
  page = await browser.newPage();
  page.on('pageerror', e => { throw e; });
});
after(async () => { await browser?.close(); server?.close(); server?.destroyAll(); db.close(); process.chdir(origCwd); fs.rmSync(tmp, { recursive: true, force: true }); });

/** Read a QR code the way a camera would: from a picture of the screen. */
async function readQr(el: Locator) {
  const png = PNG.sync.read(await el.screenshot());
  const code = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
  assert.ok(code, 'the QR code could be read');
  return code!.data;
}

let chromebookUrl = '';
test('phones and student Chromebooks each have their own page in the menu, each with a QR code that reads correctly', async () => {
  await page.goto(base);
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('my-own-password-1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
  const qrsLoaded = () => page.waitForFunction(() => [...document.querySelectorAll('img[alt^="QR code"]')].every((i: any) => i.complete && i.naturalWidth > 0));
  const nav = page.locator('nav');
  // Connect a phone: only the phone section
  await nav.getByRole('link', { name: 'Connect a phone' }).click();
  const phones = page.getByRole('region', { name: '📱 Phones & tablets' });
  await phones.waitFor(); await qrsLoaded();
  assert.equal(await page.getByRole('region', { name: '💻 Chromebooks' }).count(), 0);
  assert.equal(await readQr(phones.getByRole('img')), `${base}/welcome`);
  // Connect student Chromebooks: its own menu item and page, only the Chromebook section
  await nav.getByRole('link', { name: 'Connect student Chromebooks' }).click();
  await page.getByRole('heading', { name: 'Connect student Chromebooks' }).waitFor();
  const books = page.getByRole('region', { name: '💻 Chromebooks' });
  await books.waitFor(); await qrsLoaded();
  assert.equal(await page.getByRole('region', { name: '📱 Phones & tablets' }).count(), 0);
  assert.equal(await nav.getByRole('link', { name: 'Connect student Chromebooks' }).getAttribute('aria-current'), 'page');
  chromebookUrl = await readQr(books.getByRole('img'));
  assert.equal(chromebookUrl, `${base}/chromebook`);
  assert.match(await books.innerText(), /http:\/\/applesprings-library\.local:\d+\/catalog/, 'the address to type is shown');
  assert.doesNotMatch(await books.innerText(), /staff/i, 'Chromebooks are for students only');
  // The Chromebook poster's QR code reads the same
  const [poster] = await Promise.all([page.waitForEvent('popup'), books.getByRole('link', { name: 'Print the Chromebook poster' }).click()]);
  await poster.getByText('On a Chromebook').waitFor();
  assert.equal(await readQr(poster.locator('.qr svg')), chromebookUrl);
  assert.doesNotMatch(await poster.locator('body').innerText(), /staff/i);
  await poster.close();
});

test('on a Chromebook, the QR code opens the student catalog straight away, with no setup', async () => {
  const ctx = await browser.newContext({ userAgent: CROS });
  const cb = await ctx.newPage();
  await cb.goto(chromebookUrl);
  await cb.getByRole('button', { name: 'Student sign-in' }).waitFor();
  assert.match(cb.url(), /^http:\/\/.*\/catalog$/, 'plain http: no certificate needed, no “student or staff?” page');
  // A poster printed with the earlier Chromebook address still works.
  await cb.goto(`${base}/chromebook`);
  await cb.waitForURL(/\/catalog$/);
  await cb.getByRole('button', { name: 'Student sign-in' }).waitFor();
  await ctx.close();
});

test('where the library’s name works, pages switch from the number to the name, and the name without a port opens the library', async () => {
  // This browser can look up applesprings-library.local, like a Windows laptop or Chromebook on the same network.
  const named = await chromium.launch({ args: ['--host-resolver-rules=MAP applesprings-library.local 127.0.0.1'] });
  const short = createShortAddressServer(port);              // stands in for the standard web port (80)
  await new Promise<void>(r => short.listen(0, '127.0.0.1', () => r()));
  const name = `http://applesprings-library.local:${port}`;
  try {
    const p = await (await named.newContext({ userAgent: CROS })).newPage();
    // "Student or staff?" opened from the number (phone QR code) switches to the name
    await p.goto(`${base}/welcome`);
    await p.waitForURL(`${name}/welcome`, { timeout: 15000 });
    await p.getByText('Who are you?').waitFor();
    // The Chromebook QR code ends on the student catalog, by name
    await p.goto(chromebookUrl);
    await p.waitForURL(`${name}/catalog`, { timeout: 15000 });
    await p.getByRole('button', { name: 'Student sign-in' }).waitFor();
    // Typing the name without a port reaches the library
    await p.goto(`http://applesprings-library.local:${(short.address() as net.AddressInfo).port}/catalog`);
    assert.equal(p.url(), `${name}/catalog`);
    await p.getByRole('button', { name: 'Student sign-in' }).waitFor();
  } finally { short.close(); await named.close(); }
});

