import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Server } from 'http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asl-v011-'));
process.env.DATA_DIR = tmp;
process.env.BACKUP_DIR = path.join(tmp, 'backups');
process.env.BACKUP_KEY_FILE = path.join(tmp, 'keys', 'backup.key');
process.env.OPENLIBRARY_BASE = 'http://127.0.0.1:9';          // lookups "offline": quick add must fall back to the needs-details list
process.env.GOOGLE_BOOKS_BASE = 'http://127.0.0.1:9';
process.env.APPLE_BOOKS_BASE = 'http://127.0.0.1:9';

const { openDb, migrate, pendingMigrations } = await import('../../src/db/database.js');
const { createApp } = await import('../../src/app.js');
const { hashPassword } = await import('../../src/services/auth.js');
const { snapshotBeforeUpgrade, recordUpgradeBackup, rememberAppVersion } = await import('../../src/services/backup.js');
const { newPortalCode, hashPortalCode, checkPortalCode } = await import('../../src/services/cards.js');
const { runReport } = await import('../../src/services/reports.js');

const db = openDb(path.join(tmp, 'library.db'));
migrate(db);
const pw = hashPassword('correct-horse-1');
db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id) VALUES ('admin', 'Admin', ?, 1), ('staff', 'Staff', ?, 2)`).run(pw, pw);
let server: Server, base = '';
before(async () => { server = createApp(db).listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r)); base = `http://127.0.0.1:${(server.address() as any).port}`; });
after(() => { server.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'library-app' };
async function session(username: string) {
  const res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: H, body: JSON.stringify({ username, password: 'correct-horse-1' }) });
  assert.equal(res.status, 200, `login ${username}`);
  let cookie = res.headers.get('set-cookie')!.split(';')[0];
  const call = async (method: string, url: string, body?: unknown) => {
    const r = await fetch(base + url, { method, headers: { Cookie: cookie, 'X-Requested-With': 'library-app', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const ct = r.headers.get('content-type') ?? '';
    return { status: r.status, body: ct.includes('json') ? await r.json() : await r.text() };
  };
  return { call };
}

test('quick add: a known ISBN asks first, then adds a copy; lookup outage goes to the needs-details list; undo withdraws', async () => {
  const S = await session('staff');
  const e = await S.call('POST', '/api/editions', { title: 'Wonder', authors: 'R. J. Palacio', isbn: '9780375869020' });
  assert.equal(e.status, 200);
  await S.call('POST', `/api/editions/${e.body.id}/copies`, { count: 1 });
  const ask = await S.call('POST', '/api/quick-add', { isbn: '978-0-375-86902-0' });
  assert.equal(ask.body.status, 'already_have'); assert.equal(ask.body.copies.length, 1);
  const r1 = await S.call('POST', '/api/quick-add', { isbn: '978-0-375-86902-0', shelf_location: 'DON', add_copy: true });
  assert.equal(r1.body.status, 'copy_added'); assert.equal(r1.body.edition_id, e.body.id);
  const r2 = await S.call('POST', '/api/quick-add', { isbn: '9780545349239' });
  assert.equal(r2.body.status, 'needs_details');
  const u = await S.call('POST', '/api/quick-add/undo', { copy_code: r1.body.copy_code });
  assert.equal(u.status, 200); assert.equal(u.body.erased, true); assert.equal(u.body.edition_removed, false, 'the book was already in the library');
  assert.equal(db.prepare('SELECT 1 FROM copies WHERE copy_code = ?').get(r1.body.copy_code), undefined, 'the mistaken copy is gone, not withdrawn');
});

test('featured books and new arrivals appear on the student catalog home (public fields only)', async () => {
  const A = await session('admin');
  await A.call('PUT', '/api/settings', { changes: { public_catalog_enabled: 'true' }, reason: 'test' });
  const e = await A.call('POST', '/api/editions', { title: 'Hatchet', authors: 'Gary Paulsen', staff_notes: 'PRIVATE NOTE' });
  await A.call('POST', `/api/editions/${e.body.id}/copies`, { count: 1 });
  assert.equal((await A.call('POST', `/api/editions/${e.body.id}/feature`, { featured: true })).status, 200);
  const home = await (await fetch(`${base}/api/public/home`)).json();
  assert.ok(home.featured.some((b: any) => b.title === 'Hatchet'));
  assert.ok(home.new_arrivals.some((b: any) => b.title === 'Hatchet'));
  assert.ok(!JSON.stringify(home).includes('PRIVATE NOTE'));
});

test('books nobody reads: lists unborrowed older books, skips recent additions', () => {
  db.prepare(`UPDATE copies SET created_at = '2024-01-01 00:00:00' WHERE edition_id = (SELECT id FROM editions WHERE title = 'Wonder')`).run();
  const r = runReport(db, 'unused', { months: 12 });
  const titles = JSON.stringify(r.sections);
  assert.ok(titles.includes('Wonder')); assert.ok(!titles.includes('Hatchet'), 'added recently');
});

test('library card codes: unambiguous format, hashed, timing-safe check', () => {
  const c = newPortalCode();
  assert.match(c, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/); assert.doesNotMatch(c, /[01OI]/);
  const h = hashPortalCode(c);
  assert.ok(!h.includes(c.replace('-', '')));
  assert.ok(checkPortalCode(c, h)); assert.ok(checkPortalCode(c.toLowerCase(), h)); assert.ok(!checkPortalCode('AAAA-AAAA', h)); assert.ok(!checkPortalCode(c, null));
});

test('library cards page prints barcodes; staff cannot print sign-in codes', async () => {
  const S = await session('staff');
  const b = await S.call('POST', '/api/borrowers', { first_name: 'Kim', last_name: 'Lee', category_id: 1, grade: '4' });
  const page = await S.call('GET', `/library-cards?ids=${b.body.id}`);
  assert.equal(page.status, 200); assert.ok(String(page.body).includes('Kim'));
  assert.equal((await S.call('GET', `/library-cards?ids=${b.body.id}&codes=1`)).status, 403);
});

test('return station: returns only, no names or fines shown, staff password needed to close', async () => {
  const S = await session('staff');
  const e = await S.call('POST', '/api/editions', { title: 'Holes', authors: 'Louis Sachar' });
  const codes = (await S.call('POST', `/api/editions/${e.body.id}/copies`, { count: 1 })).body.codes;
  const b = await S.call('POST', '/api/borrowers', { first_name: 'Secret', last_name: 'Name', category_id: 1 });
  assert.equal((await S.call('POST', '/api/checkout', { borrower_id: b.body.id, codes })).status, 200);
  assert.equal((await S.call('POST', '/api/kiosk/start')).status, 200);
  const me = await S.call('GET', '/api/auth/me');
  assert.equal(me.body.user.kiosk, true);
  for (const [m, u] of [['GET', '/api/borrowers'], ['GET', '/api/editions'], ['GET', '/api/reports/overdue'], ['POST', '/api/checkout']])
    assert.equal((await S.call(m, u, m === 'POST' ? {} : undefined)).status, 403, `${m} ${u}`);
  assert.equal((await S.call('POST', '/api/auth/password', { current: 'correct-horse-1', password: 'something-new-1' })).status, 403);
  const r = await S.call('POST', '/api/return', { copy_code: codes[0] });
  assert.equal(r.status, 200); assert.equal(r.body.title, 'Holes');
  assert.ok(!JSON.stringify(r.body).includes('Secret'));
  assert.deepEqual(Object.keys(r.body).sort(), ['give_to_librarian', 'instruction', 'late', 'message', 'title']);
  const again = await S.call('POST', '/api/return', { copy_code: codes[0] });
  assert.equal(again.status, 409); assert.ok(!JSON.stringify(again.body).includes('Secret'));
  assert.equal((await S.call('POST', '/api/kiosk/exit', { username: 'staff', password: 'wrong' })).status, 401);
  assert.equal((await S.call('POST', '/api/kiosk/exit', { username: 'staff', password: 'correct-horse-1' })).status, 200);
  assert.equal((await S.call('GET', '/api/borrowers')).status, 200, 'normal staff session again');
});

test('upgrade snapshot: saved once per new version, verified, skipped when nothing changed', async () => {
  rememberAppVersion(db, '0.10.0');
  const snap = await snapshotBeforeUpgrade(db, '9.9.9', pendingMigrations(db));
  assert.ok(snap); assert.equal(snap!.from, '0.10.0');
  assert.equal(recordUpgradeBackup(db, snap!).ok, true);
  rememberAppVersion(db, '9.9.9');
  assert.equal(await snapshotBeforeUpgrade(db, '9.9.9', pendingMigrations(db)), null);
});

test('a library can only be moved into a brand-new copy; export needs the password', async () => {
  const r = await fetch(`${base}/api/transfer/import`, { method: 'POST', headers: { 'X-Requested-With': 'library-app', 'Content-Type': 'application/octet-stream' }, body: Buffer.from('ASLMOVE1') });
  assert.equal(r.status, 409);
  const A = await session('admin');
  assert.equal((await A.call('POST', '/api/transfer/export', { password: 'wrong', passphrase: 'a long secret phrase', passphrase_again: 'a long secret phrase' })).status, 400);
  assert.equal((await (await session('staff')).call('POST', '/api/transfer/export', { password: 'correct-horse-1', passphrase: 'a long secret phrase', passphrase_again: 'a long secret phrase' })).status, 403);
  const ok = await fetch(`${base}/api/transfer/export`, { method: 'POST', headers: { ...H, Cookie: await cookieOf('admin') }, body: JSON.stringify({ password: 'correct-horse-1', passphrase: 'a long secret phrase', passphrase_again: 'a long secret phrase' }) });
  assert.equal(ok.status, 200); assert.match(ok.headers.get('content-disposition') ?? '', /\.aslmove/);
});

async function cookieOf(username: string) {
  const res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: H, body: JSON.stringify({ username, password: 'correct-horse-1' }) });
  return res.headers.get('set-cookie')!.split(';')[0];
}

test('student accounts: username + password sign-in (password printed on the card); own books only; holds; reviews need approval and hide names', async () => {
  const A = await session('admin');
  const opt = await (await fetch(`${base}/api/student/options`)).json();
  assert.equal(opt.enabled, true, 'on out of the box (school approved)');
  const sl = (username: string, password: string) => fetch(`${base}/api/student/login`, { method: 'POST', headers: H, body: JSON.stringify({ username, password }) });
  await A.call('PUT', '/api/settings', { changes: { student_portal_enabled: 'false' }, reason: 'test' });
  assert.equal((await sl('nobody', 'AAAA-AAAA')).status, 404, 'can still be switched off');
  await A.call('PUT', '/api/settings', { changes: { student_portal_enabled: 'true', student_reviews_enabled: 'true', student_max_holds: '1' }, reason: 'test' });
  // Two students; a book Mia has read, and a checked-out book she can hold.
  const mia = (await A.call('POST', '/api/borrowers', { first_name: 'Mia', last_name: 'Private', category_id: 1, grade: '5', student_username: 'mia.p' })).body;
  assert.match(mia.library_id, /^STU\d{5}$/, 'library IDs look like STU00001');
  const other = (await A.call('POST', '/api/borrowers', { first_name: 'Otto', last_name: 'Other', category_id: 1 })).body;
  const read = (await A.call('POST', '/api/editions', { title: 'Frindle', authors: 'Andrew Clements' })).body.id;
  const readCodes = (await A.call('POST', `/api/editions/${read}/copies`, { count: 1 })).body.codes;
  const busy = (await A.call('POST', '/api/editions', { title: 'Matilda', authors: 'Roald Dahl' })).body.id;
  const busyCodes = (await A.call('POST', `/api/editions/${busy}/copies`, { count: 1 })).body.codes;
  await A.call('POST', '/api/checkout', { borrower_id: mia.id, codes: readCodes });
  await A.call('POST', '/api/return', { copy_code: readCodes[0] });
  await A.call('POST', '/api/checkout', { borrower_id: other.id, codes: busyCodes });
  // Print Mia's card with a sign-in code; read the code from the printed page.
  const page = String((await A.call('GET', `/library-cards?ids=${mia.id}&codes=1`)).body);
  const code = /([A-Z2-9]{4}-[A-Z2-9]{4})/.exec(page)![1];
  assert.match(page, /Username: <b>mia\.p<\/b>/, 'the card shows the username and the starting password');
  assert.equal((await sl('mia.p', 'ZZZZ-ZZZZ')).status, 401);
  assert.equal((await sl(mia.library_id, code)).status, 401, 'the library ID is not the username');
  const ok = await sl('MIA.P', code.toLowerCase());
  assert.equal(ok.status, 200);
  const cookie = ok.headers.get('set-cookie')!.split(';')[0];
  assert.ok(cookie.startsWith('asl_student='));
  assert.ok(!/Max-Age/i.test(ok.headers.get('set-cookie')!), 'shared computers: the student sign-in ends when the browser closes');
  const st = async (method: string, url: string, body?: unknown) => {
    const r = await fetch(base + url, { method, headers: { ...H, Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };
  assert.equal((await st('GET', '/api/borrowers')).status, 401, 'student cookie never unlocks staff APIs');
  const meRes = await st('GET', '/api/student/me');
  assert.equal(meRes.body.first_name, 'Mia'); assert.equal(meRes.body.history[0].title, 'Frindle');
  assert.ok(!JSON.stringify(meRes.body).includes('Private') && !JSON.stringify(meRes.body).includes('Otto'));
  assert.equal((await st('POST', '/api/student/holds', { edition_id: read })).body.error.code, 'on_shelf');
  const hold = await st('POST', '/api/student/holds', { edition_id: busy });
  assert.equal(hold.status, 200); assert.equal(hold.body.position, 1);
  assert.equal((await st('POST', '/api/student/holds', { edition_id: read })).body.error.code, 'hold_limit');
  // Reviews: only books she has borrowed; hidden until approved; shown with grade, not name.
  assert.equal((await st('PUT', `/api/student/reviews/${busy}`, { rating: 5 })).status, 403);
  assert.equal((await st('PUT', `/api/student/reviews/${read}`, { rating: 4, body: 'Funny and clever.' })).status, 200);
  const pub = async () => (await fetch(`${base}/api/public/editions/${read}/reviews`)).json();
  assert.equal((await pub()).count, 0);
  const queue = await A.call('GET', '/api/reviews');
  assert.equal(queue.body.length, 1);
  assert.equal((await S2()).status, 200);
  await A.call('POST', `/api/reviews/${queue.body[0].id}/decide`, { approve: true });
  const p = await pub();
  assert.equal(p.count, 1); assert.equal(p.average, 4); assert.equal(p.reviews[0].who, 'A student in grade 5');
  assert.ok(!JSON.stringify(p).includes('Mia'));
  const search = await (await fetch(`${base}/api/public/search?q=Frindle`)).json();
  assert.equal(search.rows[0].review_avg, 4);
  // Lockout after repeated wrong codes.
  for (let i = 0; i < 5; i++) await sl('mia.p', 'WRNG-CODE');
  assert.equal((await sl('mia.p', code)).status, 429);
  // Signing out ends the session.
  await st('POST', '/api/student/logout');
  assert.equal((await st('GET', '/api/student/me')).status, 401);
  async function S2() { return (await session('staff')).call('GET', '/api/reviews'); }
});

test('Stop library button: library computer only, signed-in staff, not the return station', async () => {
  let stopped = 0;
  const s2 = createApp(db, { onStop: () => { stopped++; } }).listen(0, '127.0.0.1');
  await new Promise(r => s2.once('listening', r));
  const b2 = `http://127.0.0.1:${(s2.address() as any).port}`;
  try {
    const login = await fetch(`${b2}/api/auth/login`, { method: 'POST', headers: H, body: JSON.stringify({ username: 'staff', password: 'correct-horse-1' }) });
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    const me = await (await fetch(`${b2}/api/auth/me`, { headers: { Cookie: cookie } })).json();
    assert.equal(me.user.on_host, true);
    assert.equal((await fetch(`${b2}/api/system/stop`, { method: 'POST', headers: H })).status, 401, 'must be signed in');
    const r = await fetch(`${b2}/api/system/stop`, { method: 'POST', headers: { ...H, Cookie: cookie } });
    assert.equal(r.status, 200);
    await new Promise(res => setTimeout(res, 400));
    assert.equal(stopped, 1);
    const login2 = await fetch(`${b2}/api/auth/login`, { method: 'POST', headers: H, body: JSON.stringify({ username: 'staff', password: 'correct-horse-1' }) });
    const k = await fetch(`${b2}/api/kiosk/start`, { method: 'POST', headers: { ...H, Cookie: login2.headers.get('set-cookie')!.split(';')[0] } });
    const kioskCookie = k.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await fetch(`${b2}/api/system/stop`, { method: 'POST', headers: { ...H, Cookie: kioskCookie } })).status, 403, 'return station cannot stop it');
    assert.equal(stopped, 1);
  } finally { s2.close(); }
  assert.equal((await A_stop()).status, 501, 'the test server has no stop hook');
  async function A_stop() { const c = await cookieOf('admin'); return fetch(`${base}/api/system/stop`, { method: 'POST', headers: { ...H, Cookie: c } }); }
});
