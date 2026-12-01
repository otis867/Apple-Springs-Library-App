// Staff laptops (e.g. a Windows ThinkPad): the setup page shows the Windows steps, and once the library certificate is
// installed as a trusted root, Chrome itself accepts the library's https and the page opens the staff sign-in.
// The certificate is really installed (into a Chrome profile's certificate store), not skipped with an "ignore errors" switch.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import net from 'net';
import { execFileSync } from 'child_process';
import { chromium } from 'playwright';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asl-e2e-laptop-'));
const origCwd = process.cwd();
process.chdir(tmp);
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.BACKUP_KEY_FILE = path.join(tmp, 'keys', 'backup.key');
process.env.LIBRARY_LAN_ADDRESSES = '127.0.0.1';
const port = await new Promise<number>(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => r(p)); }); });
process.env.PORT = String(port);

const { enablePhoneAccess } = await import('../../src/services/connect.js');
const { readEnv } = await import('../../src/lib/envfile.js');
const { openDb, migrate } = await import('../../src/db/database.js');
const { createApp } = await import('../../src/app.js');
const { createListener } = await import('../../src/lib/serve.js');
const { hashPassword } = await import('../../src/services/auth.js');

await enablePhoneAccess('Apple Springs ISD');
Object.assign(process.env, readEnv(path.join(tmp, '.env')));
fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
const db = openDb(path.join(process.env.DATA_DIR, 'library.db'));
migrate(db);
db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id, must_change_pw) VALUES ('admin', 'E2E Admin', ?, 1, 0)`).run(hashPassword('my-own-password-1'));
const CA = path.join(tmp, 'secrets', 'ca', 'school-library-ca.crt');
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0';
const base = `http://127.0.0.1:${port}`, secure = `https://127.0.0.1:${port}/`;
let server: any;
before(async () => {
  const tls = { cert: fs.readFileSync(process.env.TLS_CERT_FILE!), key: fs.readFileSync(process.env.TLS_KEY_FILE!) };
  server = createListener(createApp(db), tls, port);
  await new Promise<void>(r => server.listen(port, '127.0.0.1', () => r()));
});
after(() => { server?.close(); server?.destroyAll(); db.close(); process.chdir(origCwd); fs.rmSync(tmp, { recursive: true, force: true }); });

/** A browser with its own empty profile (home folder), optionally with the library certificate installed as a trusted root. */
async function laptop(trustLibrary: boolean) {
  const home = fs.mkdtempSync(path.join(tmp, 'home-'));
  const nssdb = path.join(home, '.pki', 'nssdb');
  fs.mkdirSync(nssdb, { recursive: true });
  execFileSync('certutil', ['-N', '-d', `sql:${nssdb}`, '--empty-password']);
  if (trustLibrary) execFileSync('certutil', ['-A', '-d', `sql:${nssdb}`, '-n', 'Apple Springs ISD Library Root CA', '-t', 'C,,', '-i', CA]);
  const browser = await chromium.launch({ env: { ...process.env, HOME: home } });
  const page = await (await browser.newContext({ userAgent: WINDOWS })).newPage();
  return { browser, page };
}

test('a Windows laptop gets the Windows steps; without the certificate, Chrome refuses the secure address', async () => {
  const { browser, page } = await laptop(false);
  try {
    await page.goto(`${base}/welcome`);
    await page.getByRole('link', { name: /I’m staff/ }).click();
    await page.waitForURL(/\/phone-setup$/, { waitUntil: 'domcontentloaded' });
    assert.equal(await page.title(), 'Set up this computer');
    assert.equal(await page.locator('#windows-steps').getAttribute('open'), '');
    assert.match(await page.locator('#windows-steps').innerText(), /Trusted Root Certification Authorities/);
    await assert.rejects(page.goto(secure), /ERR_CERT_AUTHORITY_INVALID/, 'not trusted yet: this is why the page keeps asking');
  } finally { await browser.close(); }
});

test('once the certificate is installed as a trusted root, Chrome accepts the library and the setup page opens the staff sign-in', async () => {
  const { browser, page } = await laptop(true);
  try {
    const r = await page.goto(secure);
    assert.equal(r?.status(), 200, 'Chrome trusts the library’s https with the certificate installed');
    await page.goto(`${base}/phone-setup`, { waitUntil: 'domcontentloaded' });
    await page.waitForURL(new RegExp(`^https://127\\.0\\.0\\.1:${port}/`), { timeout: 30000, waitUntil: 'domcontentloaded' });
    await page.getByLabel('Username').waitFor();
    await page.getByRole('button', { name: 'Sign in' }).waitFor();
  } finally { await browser.close(); }
});

test('an iPhone that doesn’t trust the certificate yet: “Still stuck?” points at the Certificate Trust Settings switch and offers a direct link', async () => {
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
  const home = fs.mkdtempSync(path.join(tmp, 'home-'));
  const browser = await chromium.launch({ env: { ...process.env, HOME: home } });
  try {
    const page = await (await browser.newContext({ userAgent: IPHONE })).newPage();
    await page.goto(`${base}/phone-setup`, { waitUntil: 'domcontentloaded' });
    assert.equal(await page.title(), 'Set up this phone');
    await page.getByText('Still stuck on this page?').click();
    const stuck = await page.locator('#stuck').innerText();
    assert.match(stuck, /Certificate Trust Settings → Apple Springs ISD Library Root CA must be on/);
    assert.match(stuck, /VPN & Device Management/);
    assert.equal(await page.getByRole('link', { name: 'Try opening the staff sign-in anyway' }).getAttribute('href'), secure);
    assert.equal(await page.locator('#steps').isVisible(), true, 'still showing the steps (not trusted yet)');
  } finally { await browser.close(); }
});
