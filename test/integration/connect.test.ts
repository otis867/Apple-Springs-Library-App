import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import https from 'https';
import { X509Certificate } from 'crypto';
import type { AddressInfo } from 'net';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asl-connect-'));
const origCwd = process.cwd();
process.chdir(tmp);                                   // the library's data folder (.env, secrets/) is the working directory
process.env.DATA_DIR = path.join(tmp, 'data');
after(() => { process.chdir(origCwd); fs.rmSync(tmp, { recursive: true, force: true }); });

const { plainHttpDecision, createListener, shortAddressRedirect, createShortAddressServer } = await import('../../src/lib/serve.js');
const { enablePhoneAccess, disablePhoneAccess, connectStatus } = await import('../../src/services/connect.js');
const { readEnv } = await import('../../src/lib/envfile.js');
const { setup } = await import('../helpers.js');
const { createApp } = await import('../../src/app.js');
const { hashPassword } = await import('../../src/services/auth.js');

test('plain-HTTP policy with HTTPS on: this computer gets the app; other devices get setup page or https redirect', () => {
  const req = (remote: string, url: string, host = '192.168.1.50:3000') => ({ url, headers: { host }, socket: { remoteAddress: remote } });
  assert.deepEqual(plainHttpDecision(req('127.0.0.1', '/api/editions'), 3000), { action: 'serve' });
  assert.deepEqual(plainHttpDecision(req('::ffff:127.0.0.1', '/'), 3000), { action: 'serve' });
  assert.deepEqual(plainHttpDecision(req('192.168.1.20', '/phone-setup'), 3000), { action: 'serve' });
  assert.deepEqual(plainHttpDecision(req('192.168.1.20', '/phone-setup/school-library-ca.crt'), 3000), { action: 'serve' });
  assert.deepEqual(plainHttpDecision(req('192.168.1.20', '/phone-setup/probe.png'), 3000), { action: 'serve' });
  assert.deepEqual(plainHttpDecision(req('192.168.1.20', '/api/auth/login'), 3000), { action: 'redirect', location: 'https://192.168.1.50:3000/api/auth/login' });
  assert.deepEqual(plainHttpDecision(req('192.168.1.20', '/', 'evil"host'), 3000), { action: 'reject' });
  // Student side works without the certificate; staff pages never do
  for (const u of ['/welcome', '/welcome.js', '/chromebook', '/catalog', '/public.js', '/lib.js', '/app.css', '/icons/icon-192.png', '/api/public/search?q=x', '/api/student/login', '/api/student/me'])
    assert.deepEqual(plainHttpDecision(req('192.168.1.20', u), 3000), { action: 'serve' }, u);
  assert.deepEqual(plainHttpDecision(req('192.168.1.20', '/'), 3000), { action: 'redirect', location: '/welcome' });
  for (const u of ['/app.js', '/api/borrowers', '/api/auth/me', '/api/studentx', '/catalog/../api/borrowers', '/api/public/../borrowers', '/api/student/%2e%2e/%2e%2e/api/borrowers', '/library-cards'])
    assert.equal(plainHttpDecision(req('192.168.1.20', u), 3000).action, 'redirect', u);
  process.env.LIBRARY_STUDENT_HTTP = 'no';
  assert.equal(plainHttpDecision(req('192.168.1.20', '/catalog'), 3000).action, 'redirect');
  delete process.env.LIBRARY_STUDENT_HTTP;
});

test('"Connect a phone": enable writes settings and a certificate for this computer’s address; address change is detected', async () => {
  process.env.LIBRARY_LAN_ADDRESSES = '192.168.1.50';
  const r = await enablePhoneAccess('Test School');
  assert.deepEqual(r.addresses, ['192.168.1.50']);
  const env = readEnv(path.join(tmp, '.env'));
  assert.equal(env.HOST, '0.0.0.0');
  assert.match(new X509Certificate(fs.readFileSync(env.TLS_CERT_FILE)).subjectAltName!, /IP Address:192\.168\.1\.50/);
  Object.assign(process.env, env);                    // what the restarted server sees
  let st = connectStatus(3000);
  assert.equal(st.ready, true);
  assert.deepEqual(st.library_urls, ['https://192.168.1.50:3000/']);
  assert.deepEqual(st.setup_urls, ['http://192.168.1.50:3000/phone-setup']);
  assert.deepEqual(st.welcome_urls, ['http://192.168.1.50:3000/welcome']);
  assert.deepEqual(st.chromebook_urls, ['http://192.168.1.50:3000/chromebook'], 'Chromebooks (students only): straight to the student catalog, by name when possible');
  const fp = st.ca_fingerprint;
  process.env.LIBRARY_LAN_ADDRESSES = '192.168.1.77';  // e.g. the home router handed out a new address
  assert.equal(connectStatus(3000).needs_certificate_update, true);
  await enablePhoneAccess('Test School');
  st = connectStatus(3000);
  assert.equal(st.needs_certificate_update, false);
  assert.equal(st.name_url, 'https://applesprings-library.local:3000/', 'certificate covers the friendly name');
  assert.equal(st.ca_fingerprint, fp, 'same certificate authority: phones do not need setting up again');
  disablePhoneAccess();
  assert.equal(readEnv(path.join(tmp, '.env')).HOST, '127.0.0.1');
});

test('one port serves https to devices and plain http to this computer; phone setup page and certificate download', async () => {
  const { db } = setup();
  db.prepare(`UPDATE staff_accounts SET password_hash = ? WHERE username = 'admin'`).run(hashPassword('admin-pass-123'));
  const tls = { cert: fs.readFileSync(process.env.TLS_CERT_FILE!), key: fs.readFileSync(process.env.TLS_KEY_FILE!) };
  const srv = createListener(createApp(db), tls, 0);
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as AddressInfo).port;
  const ca = fs.readFileSync(path.join(tmp, 'secrets', 'ca', 'school-library-ca.crt'));
  try {
    const login = JSON.stringify({ username: 'admin', password: 'admin-pass-123' });
    const headers = { 'Content-Type': 'application/json', 'X-Requested-With': 'library-app' };
    // Plain HTTP from this computer: full app, cookie not marked Secure
    const plain = await fetch(`http://127.0.0.1:${port}/api/auth/login`, { method: 'POST', headers, body: login });
    assert.equal(plain.status, 200);
    assert.doesNotMatch(plain.headers.get('set-cookie')!, /Secure/);
    // HTTPS (what phones use): full app, cookie marked Secure, certificate trusted via the school CA
    const tlsRes = await new Promise<{ status: number; cookie: string }>((resolve, reject) => {
      const rq = https.request({ host: '127.0.0.1', port, servername: 'localhost', path: '/api/auth/login', method: 'POST', ca, headers }, res => {
        res.resume(); resolve({ status: res.statusCode!, cookie: String(res.headers['set-cookie']) });
      });
      rq.on('error', reject); rq.end(login);
    });
    assert.equal(tlsRes.status, 200); assert.match(tlsRes.cookie, /Secure/);
    // Phone setup page + CA certificate download
    const page = await (await fetch(`http://127.0.0.1:${port}/phone-setup`)).text();
    assert.match(page, /Download certificate/); assert.match(page, /href="https:\/\/applesprings-library\.local:3000\/">Open the library/);
    assert.match(page, /data-lib="https:\/\/127\.0\.0\.1:3000\/" data-name="https:\/\/applesprings-library\.local:3000\/"/, 'friendly name first, number address as fallback');
    assert.match(page, /<script src="\/phone-setup\/check.js">/); assert.match(page, /data-lib="https:\/\/127\.0\.0\.1:3000\/"/);
    // The trust check: a small https image any page may load, and the script that uses it
    const probe = await fetch(`http://127.0.0.1:${port}/phone-setup/probe.png`);
    assert.equal(probe.headers.get('cross-origin-resource-policy'), 'cross-origin'); assert.equal(probe.headers.get('content-type'), 'image/png');
    assert.match(await (await fetch(`http://127.0.0.1:${port}/phone-setup/check.js`)).text(), /phone-setup\/probe\.png/);
    assert.match((await (await fetch(`http://127.0.0.1:${port}/phone-setup`, { headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) CriOS/120.0 Mobile' } })).text()), /Open this page in Safari/);
    // Staff laptops and desktops get their own steps, opened first; phones are unchanged.
    const setupFor = async (ua: string) => (await fetch(`http://127.0.0.1:${port}/phone-setup`, { headers: { 'User-Agent': ua } })).text();
    const win = await setupFor('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0');
    assert.match(win, /<title>Set up this computer<\/title>/);
    assert.match(win, /<details open id="windows-steps">[\s\S]*Trusted Root Certification Authorities[\s\S]*<details id="mac-steps">/, 'Windows steps open and first');
    assert.match(win, /Don’t leave it on “Automatically select”/);
    const mac = await setupFor('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15');
    assert.match(mac, /<details open id="mac-steps">[\s\S]*Always Trust[\s\S]*<details id="windows-steps">/);
    const android = await setupFor('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36');
    assert.match(android, /<title>Set up this phone<\/title>/); assert.match(android, /<details open><summary><b>Android/); assert.match(android, /<details id="windows-steps">/);
    // The Chromebook QR page goes straight on to the student catalog (by name if this device can use it).
    const cbPage = await (await fetch(`http://127.0.0.1:${port}/chromebook`)).text();
    assert.match(cbPage, /data-go="catalog"/); assert.match(cbPage, /<a href="\/catalog">Open it now<\/a>/);
    assert.match(cbPage, /data-plain-name="http:\/\/applesprings-library\.local:3000\/"/);
    const crt = await fetch(`http://127.0.0.1:${port}/phone-setup/school-library-ca.crt`);
    assert.equal(crt.headers.get('content-type'), 'application/x-x509-ca-cert');
    assert.equal(Buffer.from(await crt.arrayBuffer()).toString(), ca.toString(), 'serves the CA certificate, never a private key');
    // QR code endpoint: admin only, library URLs only
    const cookie = plain.headers.get('set-cookie')!.split(';')[0];
    const qr = await fetch(`http://127.0.0.1:${port}/api/qr.svg?text=${encodeURIComponent('https://192.168.1.77:3000/')}`, { headers: { Cookie: cookie } });
    assert.equal(qr.status, 200); assert.match(await qr.text(), /<svg/);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/qr.svg?text=javascript:alert(1)`, { headers: { Cookie: cookie } })).status, 400);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/qr.svg?text=${encodeURIComponent('https://x/')}`)).status, 401);
    // Posters: phone and Chromebook (admins only)
    const cbPoster = await fetch(`http://127.0.0.1:${port}/qr-poster?for=chromebook`, { headers: { Cookie: cookie } });
    assert.equal(cbPoster.status, 200);
    const cbPosterText = await cbPoster.text();
    assert.match(cbPosterText, /On a Chromebook[\s\S]*\/catalog[\s\S]*<svg/); assert.doesNotMatch(cbPosterText, /staff/i);
    assert.equal((await fetch(`http://127.0.0.1:${port}/qr-poster?for=chromebook`)).status, 401);
    // Status page data
    const st = await (await fetch(`http://127.0.0.1:${port}/api/connect`, { headers: { Cookie: cookie } })).json();
    assert.equal(st.on_host, true);
  } finally { srv.close(); srv.destroyAll(); }
});

test('short address: typing just the name (no port) is sent on to the library, same name and page', async () => {
  assert.deepEqual(shortAddressRedirect({ url: '/', headers: { host: 'applesprings-library.local' } }, 3000), { status: 302, location: 'http://applesprings-library.local:3000/' });
  assert.deepEqual(shortAddressRedirect({ url: '/catalog?q=x', headers: { host: 'applesprings-library.local:80' } }, 3000), { status: 302, location: 'http://applesprings-library.local:3000/catalog?q=x' });
  assert.equal(shortAddressRedirect({ url: '/', headers: { host: 'evil"host' } }, 3000).status, 400);
  assert.equal(shortAddressRedirect({ url: '//evil.example/', headers: { host: 'applesprings-library.local' } }, 3000).status, 400);
  const srv = createShortAddressServer(3000);
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()));
  try {
    const res = await new Promise<{ status: number; location?: string }>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: (srv.address() as AddressInfo).port, path: '/catalog', headers: { Host: 'applesprings-library.local' } },
        r => { r.resume(); resolve({ status: r.statusCode!, location: r.headers.location }); }).on('error', reject);
    });
    assert.equal(res.status, 302); assert.equal(res.location, 'http://applesprings-library.local:3000/catalog');
  } finally { srv.close(); }
  // The app shows the short address only while it is really running.
  process.env.LIBRARY_LAN_ADDRESSES = '192.168.1.50';
  assert.equal(connectStatus(3000).short_url, null);
  process.env.LIBRARY_SHORT_ADDRESS_ACTIVE = '1';
  assert.equal(connectStatus(3000).short_url, 'http://applesprings-library.local/');
  delete process.env.LIBRARY_SHORT_ADDRESS_ACTIVE;
});

