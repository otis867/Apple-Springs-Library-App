import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import https from 'https';
import { X509Certificate } from 'crypto';
import type { AddressInfo } from 'net';
import * as jose from 'jose';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asl-v04-'));
process.env.DATA_DIR = tmp;
process.env.BACKUP_KEY_FILE = path.join(tmp, 'keys', 'backup.key');

const { setup, book, student, at } = await import('../helpers.js');
const { issueHostCert, certificateInfo } = await import('../../src/tools/certs.js');
const messaging = await import('../../src/services/messaging.js');
const { prepareReminders, decideReminder, reminderQueue } = await import('../../src/services/reports.js');
const { checkout, returnCopy } = await import('../../src/services/circulation.js');
const { placeHold } = await import('../../src/services/holds.js');
const { createAccount, login } = await import('../../src/services/auth.js');
const { updateBorrower } = await import('../../src/services/borrowers.js');
const imports = await import('../../src/services/imports.js');
const { _resetSsoForTests } = await import('../../src/services/sso.js');
const { createApp } = await import('../../src/app.js');
const { AppError } = await import('../../src/lib/errors.js');

const servers: { close(): void }[] = [];
after(() => { servers.forEach(s => s.close()); fs.rmSync(tmp, { recursive: true, force: true }); });
const listen = (srv: http.Server | https.Server) => new Promise<number>(r => { servers.push(srv); srv.listen(0, '127.0.0.1', () => r((srv.address() as AddressInfo).port)); });

// ------------------------------------------------------------------ HTTPS certificate
test('certificate tool: school CA + host certificate that a client trusting the CA accepts', async () => {
  const dir = path.join(tmp, 'certs');
  const r = await issueHostCert(dir, 'Apple Springs ISD', ['library.example.org', 'localhost'], ['127.0.0.1']);
  assert.ok(r.ca_created);
  const ca = new X509Certificate(fs.readFileSync(r.ca_crt)), host = new X509Certificate(fs.readFileSync(r.crt));
  assert.ok(host.checkIssued(ca)); assert.ok(host.verify(ca.publicKey));
  assert.match(host.subjectAltName!, /DNS:library\.example\.org/); assert.match(host.subjectAltName!, /IP Address:127\.0\.0\.1/);
  assert.ok(ca.ca); assert.ok(!host.ca);
  assert.equal(fs.statSync(r.key).mode & 0o077, 0, 'private key not readable by others');
  const again = await issueHostCert(dir, 'Apple Springs ISD', ['library.example.org', 'localhost'], ['127.0.0.1']);
  assert.equal(again.ca_created, false, 'renewal reuses the CA so devices stay trusted');
  const info = certificateInfo(r.crt)!;
  assert.ok((info as any).days_left > 390);
  // A real TLS handshake with only the school CA trusted
  const port = await listen(https.createServer({ cert: fs.readFileSync(r.crt), key: fs.readFileSync(r.key) }, (_q, s) => s.end('ok')));
  const body = await new Promise<string>((res, rej) => https.get({ host: '127.0.0.1', port, servername: 'localhost', ca: fs.readFileSync(r.ca_crt) },
    s => { let d = ''; s.on('data', c => d += c); s.on('end', () => res(d)); }).on('error', rej));
  assert.equal(body, 'ok');
  await assert.rejects(new Promise((res, rej) => https.get({ host: '127.0.0.1', port }, res).on('error', rej)), 'untrusted without the school CA');
  await assert.rejects(issueHostCert(dir, 'X', ['bad host!'], []));
});

// ------------------------------------------------------------------ messaging
const sentMail: any[] = [];
let mailFail = false;
const twilio: { sent: any[]; status: Record<string, string>; fail?: boolean } = { sent: [], status: {} };
function useFakeProviders() {
  process.env.TWILIO_ACCOUNT_SID = 'ACtest'; process.env.TWILIO_AUTH_TOKEN = 'secret'; process.env.TWILIO_FROM = '+15550000000';
  messaging._setTransports({
    mail: { sendMail: async (m: any) => { if (mailFail) return { messageId: null, accepted: [], rejected: [m.to] }; sentMail.push(m); return { messageId: `<m${sentMail.length}@test>`, accepted: [m.to], rejected: [] }; } },
    fetch: (async (url: string, init?: any) => {
      if (init?.method === 'POST') {
        if (twilio.fail) return { ok: false, status: 400, json: async () => ({ code: 21211, message: 'Invalid To number' }) };
        const sid = `SM${twilio.sent.length + 1}`; twilio.sent.push(Object.fromEntries(new URLSearchParams(init.body)));
        twilio.status[sid] = 'queued'; return { ok: true, json: async () => ({ sid, status: 'queued' }) };
      }
      const sid = String(url).match(/Messages\/(\w+)\.json/)![1];
      return { ok: true, json: async () => ({ sid, status: twilio.status[sid] }) };
    }) as any,
  });
}

test('phone normalization and masking', () => {
  assert.equal(messaging.normalizePhone('(936) 555-0142'), '+19365550142');
  assert.equal(messaging.normalizePhone('+44 20 7946 0958'), '+442079460958');
  assert.equal(messaging.normalizePhone('555-0142'), null);
  assert.equal(messaging.maskEmail('parent@example.org'), 'p***@example.org');
  assert.equal(messaging.maskPhone('+19365550142'), '***-***-0142');
});

test('sending is refused until configured and enabled', async () => {
  const { db } = setup();
  messaging._setTransports({ mail: null });
  delete process.env.TWILIO_ACCOUNT_SID; delete process.env.SMTP_HOST;
  await assert.rejects(messaging.sendApprovedReminders(db, 1), (e: any) => e instanceof AppError && e.code === 'sending_disabled');
  const { updateSettings } = await import('../../src/services/settings.js');
  assert.throws(() => updateSettings(db, { messaging_integration: 'email' }, 1, 'test', new Set()), /not configured/);
});

test('approved reminders go to the student’s school email: unconfirmed, no double send, no texts', async () => {
  useFakeProviders();
  const { db, staff } = setup();
  db.prepare(`UPDATE settings SET value = 'email' WHERE key = 'messaging_integration'`).run();
  const { codes } = book(db, 'Overdue Book', 2);
  const a = student(db, 'Ann', 'A'), b = student(db, 'Ben', 'B');
  updateBorrower(db, 1, a, { student_email: 'ann.a@applesprings.example' });          // Ben has no school email on file
  checkout(db, staff, a, [codes[0]], at('2026-10-01')); checkout(db, staff, b, [codes[1]], at('2026-10-01'));
  prepareReminders(db, null, at('2026-11-01'));
  for (const r of reminderQueue(db) as any[]) decideReminder(db, 1, r.id, 'approve');
  const [s1, s2] = await Promise.all([messaging.sendApprovedReminders(db, 1), messaging.sendApprovedReminders(db, 1)]);
  assert.equal(sentMail.length, 1, 'each reminder emailed once even with two clicks');
  assert.equal(sentMail[0].to, 'ann.a@applesprings.example');
  assert.equal(twilio.sent.length, 0, 'no text messages');
  assert.equal(s1.unconfirmed + s2.unconfirmed, 1);
  assert.equal((db.prepare(`SELECT status FROM reminders WHERE borrower_id = ?`).get(a) as any).status, 'unconfirmed', 'never "delivered" without confirmation');
  const auditText = JSON.stringify(db.prepare(`SELECT details FROM audit_events WHERE action = 'message.sent'`).all());
  assert.ok(!auditText.includes('ann.a@applesprings.example'), 'no email addresses in the audit log');
  const { updateSettings } = await import('../../src/services/settings.js');
  assert.throws(() => updateSettings(db, { messaging_integration: 'email+sms' }, 1, 'test', new Set()), /none or email/);
});

test('stale reminders are cancelled, not sent; failures are recorded', async () => {
  useFakeProviders();
  sentMail.length = 0; twilio.sent.length = 0;
  const { db, staff } = setup();
  db.prepare(`UPDATE settings SET value = 'email' WHERE key = 'messaging_integration'`).run();
  const { codes } = book(db, 'B', 2);
  const a = student(db, 'Returned', 'Already'), c = student(db, 'Bad', 'Address');
  updateBorrower(db, 1, a, { student_email: 'a@applesprings.example' });
  updateBorrower(db, 1, c, { student_email: 'bad@applesprings.example' });
  checkout(db, staff, a, [codes[0]], at('2026-10-01')); checkout(db, staff, c, [codes[1]], at('2026-10-01'));
  prepareReminders(db, null, at('2026-11-01'));
  for (const r of reminderQueue(db) as any[]) decideReminder(db, 1, r.id, 'approve');
  returnCopy(db, staff, codes[0], {}, at('2026-11-02'));
  mailFail = true;
  const s = await messaging.sendApprovedReminders(db, 1);
  mailFail = false;
  assert.equal(s.cancelled, 1); assert.equal(s.failed, 1); assert.equal(sentMail.length, 0);
  assert.match((db.prepare(`SELECT error FROM message_deliveries WHERE status = 'failed'`).get() as any).error, /rejected/);
});

test('pickup notice goes to the school email and is recorded as a contact attempt', async () => {
  useFakeProviders();
  sentMail.length = 0;
  const { db, staff } = setup();
  db.prepare(`UPDATE settings SET value = 'email' WHERE key = 'messaging_integration'`).run();
  const { id, codes } = book(db, 'Held', 1);
  const a = student(db, 'Reader', 'One'), b = student(db, 'Waiter', 'Two');
  updateBorrower(db, 1, b, { student_email: 'waiter@applesprings.example' });
  checkout(db, staff, a, codes, at('2026-11-02')); const h = placeHold(db, 2, id, b, at('2026-11-03'));
  await assert.rejects(messaging.sendHoldNotice(db, 1, h.id), /ready/);
  returnCopy(db, staff, codes[0], {}, at('2026-11-04'));
  const r = await messaging.sendHoldNotice(db, 1, h.id);
  assert.equal(r.outcomes[0].status, 'unconfirmed');
  assert.equal(sentMail[0].to, 'waiter@applesprings.example');
  assert.match((db.prepare(`SELECT notes FROM hold_events WHERE hold_id = ? AND event = 'contact_attempt'`).get(h.id) as any).notes, /delivery not confirmed/);
});

test('roster import: "Email" is the school email; homeroom, phone and consent columns are ignored', async () => {
  const { db } = setup();
  const p = await imports.previewBorrowerImport(db, 1, { csv: 'Student ID,First Name,Last Name,Grade,Homeroom,Email,Guardian Phone,Text Consent\nS1,Al,One,4,Smith,al.one@applesprings.example,(936) 555-0110,Yes\nS2,Bo,Two,5,Jones,not-an-email,123,Maybe\n' });
  assert.deepEqual(p.rows.map(r => r.action), ['add', 'error'], 'only the bad school email is an error');
  imports.commitBorrowerImport(db, 1, p.job_id, { apply_updates: true });
  const b = db.prepare(`SELECT grade, student_email, homeroom, contact_phone, sms_consent_at FROM borrowers WHERE school_id = 'S1'`).get() as any;
  assert.deepEqual(b, { grade: '4', student_email: 'al.one@applesprings.example', homeroom: null, contact_phone: null, sms_consent_at: null });
});

// ------------------------------------------------------------------ Google sign-in against a local mock OpenID provider
let provider = '', appBase = '', nextClaims: Record<string, unknown> = {};
const codes = new Map<string, { nonce: string; claims: Record<string, unknown> }>();
const { db: ssoDb, admin } = setup(path.join(tmp, 'sso.db'));

before(async () => {
  const { privateKey, publicKey } = await jose.generateKeyPair('RS256');
  const jwk = { ...(await jose.exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const port = await listen(http.createServer(async (req, res) => {
    const u = new URL(req.url!, provider);
    const json = (o: unknown) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
    if (u.pathname === '/.well-known/openid-configuration') return json({ issuer: provider, authorization_endpoint: `${provider}/authorize`, token_endpoint: `${provider}/token`,
      jwks_uri: `${provider}/jwks`, response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'],
      token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'], code_challenge_methods_supported: ['S256'] });
    if (u.pathname === '/jwks') return json({ keys: [jwk] });
    if (u.pathname === '/authorize') {
      assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
      const code = `c${codes.size + 1}`;
      codes.set(code, { nonce: u.searchParams.get('nonce')!, claims: nextClaims });
      res.writeHead(302, { Location: `${u.searchParams.get('redirect_uri')}?code=${code}&state=${u.searchParams.get('state')}` }); return res.end();
    }
    if (u.pathname === '/token') {
      let body = ''; for await (const c of req) body += c;
      const c = codes.get(new URLSearchParams(body).get('code')!)!;
      const id_token = await new jose.SignJWT({ nonce: c.nonce, ...c.claims }).setProtectedHeader({ alg: 'RS256', kid: 'k1' })
        .setIssuer(provider).setAudience('test-client').setSubject('g-123').setIssuedAt().setExpirationTime('5m').sign(privateKey);
      return json({ access_token: 'at', token_type: 'Bearer', expires_in: 300, id_token });
    }
    res.statusCode = 404; res.end();
  }));
  provider = `http://127.0.0.1:${port}`;
  const appPort = await listen(http.createServer(createApp(ssoDb)));
  appBase = `http://127.0.0.1:${appPort}`;
  Object.assign(process.env, { GOOGLE_ISSUER: provider, GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'shh', GOOGLE_ALLOWED_DOMAIN: 'applesprings.example', PUBLIC_BASE_URL: appBase });
  _resetSsoForTests();
  createAccount(ssoDb, admin, { username: 'jlibrarian', display_name: 'J Librarian', role_id: 2, email: 'jlib@applesprings.example' });
});

async function googleSignIn(claims: Record<string, unknown>, opts: { dropStateCookie?: boolean } = {}) {
  nextClaims = claims;
  const start = await fetch(`${appBase}/auth/google/start`, { redirect: 'manual' });
  const stateCookie = start.headers.get('set-cookie')!.split(';')[0];
  const authz = await fetch(start.headers.get('location')!, { redirect: 'manual' });
  const cb = await fetch(authz.headers.get('location')!, { redirect: 'manual', headers: opts.dropStateCookie ? {} : { Cookie: stateCookie } });
  const session = (cb.headers.getSetCookie?.() ?? []).find(c => c.startsWith('asl_session=') && !c.startsWith('asl_session=;'));
  return { location: cb.headers.get('location')!, session: session?.split(';')[0] };
}
const ok = { email: 'jlib@applesprings.example', email_verified: true, hd: 'applesprings.example' };

test('Google sign-in: verified school account with a staff account signs in', async () => {
  const opts = await (await fetch(`${appBase}/api/auth/options`)).json();
  assert.equal(opts.google, true);
  const r = await googleSignIn(ok);
  assert.equal(r.location, '/'); assert.ok(r.session);
  const me = await (await fetch(`${appBase}/api/auth/me`, { headers: { Cookie: r.session! } })).json();
  assert.equal(me.user.username, 'jlibrarian'); assert.equal(me.user.must_change_pw, false);
});

test('Google sign-in is refused for other domains, unverified email, unknown staff, missing state, disabled accounts', async () => {
  for (const [claims, opts, msg] of [
    [{ ...ok, email: 'jlib@gmail.com', hd: undefined }, {}, /school account/],
    [{ ...ok, email_verified: false }, {}, /not verified/],
    [{ ...ok, email: 'stranger@applesprings.example' }, {}, /no library staff account/],
    [ok, { dropStateCookie: true }, /did not start on this computer/],
  ] as const) {
    const r = await googleSignIn(claims as any, opts);
    assert.equal(r.session, undefined);
    assert.match(decodeURIComponent(r.location), msg as RegExp);
  }
  ssoDb.prepare(`UPDATE staff_accounts SET is_active = 0 WHERE username = 'jlibrarian'`).run();
  assert.match(decodeURIComponent((await googleSignIn(ok)).location), /disabled/);
  ssoDb.prepare(`UPDATE staff_accounts SET is_active = 1 WHERE username = 'jlibrarian'`).run();
  assert.ok(ssoDb.prepare(`SELECT 1 FROM audit_events WHERE action = 'login.sso_failed'`).get());
});

test('Google-only accounts have no usable local password', () => {
  assert.throws(() => login(ssoDb, 'jlibrarian', '!', null, null), (e: any) => e.code === 'bad_credentials');
  assert.throws(() => createAccount(ssoDb, admin, { username: 'nobody', display_name: 'N', role_id: 2 }), /password, or a school email/);
});
