import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Server } from 'http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asl-http-'));
process.env.DATA_DIR = tmp;
process.env.BACKUP_KEY_FILE = path.join(tmp, 'keys', 'backup.key');

const { openDb, migrate } = await import('../../src/db/database.js');
const { createApp } = await import('../../src/app.js');
const { hashPassword } = await import('../../src/services/auth.js');

const db = openDb(path.join(tmp, 'library.db'));
migrate(db);
const pw = hashPassword('correct-horse-1');
db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id) VALUES ('admin', 'Admin', ?, 1), ('staff', 'Staff', ?, 2)`).run(pw, pw);
let server: Server, base = '';
before(async () => { server = createApp(db).listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r)); base = `http://127.0.0.1:${(server.address() as any).port}`; });
after(() => { server.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

async function session(username: string) {
  const res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'library-app' }, body: JSON.stringify({ username, password: 'correct-horse-1' }) });
  assert.equal(res.status, 200, `login ${username}`);
  const cookie = res.headers.get('set-cookie')!.split(';')[0];
  const call = async (method: string, url: string, body?: unknown) => {
    const r = await fetch(base + url, { method, headers: { Cookie: cookie, 'X-Requested-With': 'library-app', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const ct = r.headers.get('content-type') ?? '';
    return { status: r.status, body: ct.includes('json') ? await r.json() : await r.text() };
  };
  return { cookie, call };
}

let A: Awaited<ReturnType<typeof session>>, S: Awaited<ReturnType<typeof session>>;
let editionId = 0, codes: string[] = [], borrowerId = 0;

test('sign in; unauthenticated requests are refused', async () => {
  A = await session('admin'); S = await session('staff');
  assert.equal((await fetch(`${base}/api/editions`)).status, 401);
  const bad = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'library-app' }, body: JSON.stringify({ username: 'admin', password: 'nope' }) });
  assert.equal(bad.status, 401);
});

test('CSRF: state-changing requests without the custom header are refused', async () => {
  const r = await fetch(`${base}/api/borrowers`, { method: 'POST', headers: { Cookie: A.cookie, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 403);
});

test('account lockout after repeated failures', async () => {
  db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id) VALUES ('victim', 'V', ?, 2)`).run(pw);
  for (let i = 0; i < 5; i++) await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'library-app' }, body: JSON.stringify({ username: 'victim', password: 'wrong' }) });
  const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'library-app' }, body: JSON.stringify({ username: 'victim', password: 'correct-horse-1' }) });
  assert.equal(r.status, 429);
});

test('catalog: create edition, duplicate review, copies', async () => {
  const e = await A.call('POST', '/api/editions', { title: 'The Westing Game', authors: 'Ellen Raskin', isbn: '978-0-14-240120-7', staff_notes: 'PRIVATE NOTE' });
  assert.equal(e.status, 200); editionId = e.body.id;
  const dup = await A.call('POST', '/api/editions', { title: 'The Westing Game', authors: 'Ellen Raskin', isbn: '9780142401207' });
  assert.equal(dup.status, 409); assert.equal(dup.body.error.code, 'possible_duplicate');
  const c = await S.call('POST', `/api/editions/${editionId}/copies`, { count: 3, shelf_location: 'R-RAS' });
  codes = c.body.codes; assert.deepEqual(codes, ['AS0001', 'AS0002', 'AS0003']);
  const b = await S.call('POST', '/api/borrowers', { first_name: 'Test', last_name: 'Student', category_id: 1, school_id: 'S123' });
  borrowerId = b.body.id;
});

test('role enforcement on backend endpoints (staff lacks admin permissions)', async () => {
  for (const [m, u, body] of [['GET', '/api/accounts'], ['PUT', '/api/settings', { changes: { overdue_fee_per_day: '5' }, reason: 'x' }], ['POST', '/api/backups'],
    ['GET', '/api/audit'], ['POST', `/api/borrowers/${borrowerId}/archive`, { archived: true, reason: 'x' }], ['POST', `/api/copies/${'AS0001'}/lost`, { reason: 'x' }],
    ['GET', '/api/public-directory.pdf'], ['POST', '/api/imports/borrowers/preview', { csv: 'a' }], ['POST', '/api/roles', { name: 'Super', permissions: ['accounts.manage'] }]] as any[]) {
    const r = await S.call(m, u, body);
    assert.equal(r.status, 403, `${m} ${u} should be forbidden for staff`);
  }
});

test('staff cannot grant themselves privileges; last admin protected', async () => {
  const self = await A.call('PUT', '/api/accounts/1', { role_id: 2 });
  assert.equal(self.status, 409);
  const off = await A.call('PUT', '/api/accounts/1', { is_active: false });
  assert.equal(off.status, 409);
});

test('disabling an account invalidates its sessions', async () => {
  db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id) VALUES ('leaver', 'Leaver', ?, 2)`).run(pw);
  const L = await session('leaver');
  assert.equal((await L.call('GET', '/api/editions')).status, 200);
  const id = (db.prepare(`SELECT id FROM staff_accounts WHERE username = 'leaver'`).get() as any).id;
  assert.equal((await A.call('PUT', `/api/accounts/${id}`, { is_active: false })).status, 200);
  assert.equal((await L.call('GET', '/api/editions')).status, 401);
});

test('concurrent checkouts of the same copy: exactly one succeeds', async () => {
  const b2 = (await S.call('POST', '/api/borrowers', { first_name: 'Other', last_name: 'Kid', category_id: 1 })).body.id;
  const rs = await Promise.all([A.call('POST', '/api/checkout', { borrower_id: borrowerId, codes: ['AS0001'] }), S.call('POST', '/api/checkout', { borrower_id: b2, codes: ['AS0001'] })]);
  assert.deepEqual(rs.map(r => r.status).sort(), [200, 409]);
});

test('concurrent requests cannot exceed the borrower limit', async () => {
  const e = (await A.call('POST', '/api/editions', { title: 'Limit Test', confirm_distinct_reason: 't' })).body.id;
  const cs = (await A.call('POST', `/api/editions/${e}/copies`, { count: 4 })).body.codes;
  const b = (await A.call('POST', '/api/borrowers', { first_name: 'Lim', last_name: 'It', category_id: 1 })).body.id;
  const rs = await Promise.all(cs.map((c: string) => S.call('POST', '/api/checkout', { borrower_id: b, codes: [c] })));
  assert.equal(rs.filter(r => r.status === 200).length, 3);
  assert.equal((db.prepare(`SELECT COUNT(*) n FROM loans WHERE borrower_id = ? AND status = 'active'`).get(b) as any).n, 3);
});

test('retried return with the same transaction ID is applied once', async () => {
  const body = { copy_code: 'AS0001', client_txn_id: 'txn-retry-0001' };
  const r1 = await S.call('POST', '/api/return', body);
  const r2 = await S.call('POST', '/api/return', body);
  assert.equal(r1.status, 200); assert.equal(r2.status, 200); assert.equal(r2.body.replayed, true);
  assert.equal((db.prepare(`SELECT COUNT(*) n FROM loans WHERE copy_id = 1 AND status = 'returned'`).get() as any).n, 1);
  // A queued offline return for a book already returned becomes a reviewable conflict, not a silent drop
  const r3 = await S.call('POST', '/api/return', { copy_code: 'AS0001', client_txn_id: 'txn-offline-0002' });
  assert.equal(r3.status, 409);
  const c = await A.call('GET', '/api/sync/conflicts');
  assert.equal(c.body.length, 1);
});

test('public catalog exposes only allow-listed fields and never private data', async () => {
  await S.call('POST', '/api/checkout', { borrower_id: borrowerId, codes: ['AS0002'] });
  const r = await fetch(`${base}/api/public/search?q=westing`);
  const json = await r.json();
  const text = JSON.stringify(json);
  assert.equal(json.rows.length, 1);
  for (const forbidden of ['PRIVATE NOTE', 'staff_notes', 'Student', 'S123', 'B000001', 'borrower', 'due_date'])
    assert.ok(!text.includes(forbidden), `public output must not contain ${forbidden}`);
  assert.equal(json.rows[0].reading_level, 'Not specified');
  // Copy ID search is not available publicly
  const byCopy = await (await fetch(`${base}/api/public/search?q=AS0002`)).json();
  assert.equal(byCopy.rows.length, 0);
});

test('public PDF directory generates without private data', async () => {
  const r = await fetch(`${base}/api/public-directory.pdf`, { headers: { Cookie: A.cookie } });
  assert.equal(r.status, 200);
  const buf = Buffer.from(await r.arrayBuffer());
  assert.equal(buf.subarray(0, 4).toString(), '%PDF');
  assert.ok(!buf.toString('latin1').includes('PRIVATE NOTE'));
});

test('labels render Code 128 barcodes without creating copies', async () => {
  const before = (db.prepare('SELECT COUNT(*) n FROM copies').get() as any).n;
  const r = await fetch(`${base}/labels?codes=AS0001,AS0002`, { headers: { Cookie: A.cookie } });
  const html = await r.text();
  assert.equal(r.status, 200); assert.ok(html.includes('<svg')); assert.ok(html.includes('AS0002'));
  assert.equal((db.prepare('SELECT COUNT(*) n FROM copies').get() as any).n, before);
});

test('roster import: preview, flags, commit once', async () => {
  const csv = 'Student ID,First Name,Last Name,Grade\nS123,Test,Student,6\nS200,New,Kid,5\nS201,Test,Student,7\n,No,Id,5\nS200,Dup,Row,5\n';
  const p = await A.call('POST', '/api/imports/borrowers/preview', { file_name: 'roster.csv', csv });
  assert.equal(p.status, 200);
  const acts = p.body.rows.map((r: any) => r.action);
  assert.deepEqual(acts, ['update', 'add', 'flag', 'error', 'error']);
  const c = await A.call('POST', `/api/imports/${p.body.job_id}/commit`, { apply_updates: true });
  assert.equal(c.body.added, 1); assert.equal(c.body.updated, 1); assert.equal(c.body.flagged_left, 1);
  assert.equal((await A.call('POST', `/api/imports/${p.body.job_id}/commit`, { apply_updates: true })).status, 409);
});

test('inventory: duplicates not double counted, nothing auto-changed, explicit reconciliation', async () => {
  const s = (await S.call('POST', '/api/inventory', { name: 'Test inventory' })).body.id;
  await S.call('POST', `/api/inventory/${s}/scan`, { code: 'AS0003' });
  await S.call('POST', `/api/inventory/${s}/scan`, { code: 'AS0003' });
  await S.call('POST', `/api/inventory/${s}/scan`, { code: 'ZZ9999' });
  const prog = (await S.call('GET', `/api/inventory/${s}`)).body;
  assert.equal(prog.scanned, 2); assert.equal(prog.duplicate_scans, 1);
  await S.call('POST', `/api/inventory/${s}/complete`);
  const ds = (await S.call('GET', `/api/inventory/${s}/discrepancies`)).body;
  assert.ok(ds.some((d: any) => d.kind === 'unexpected_id'));
  const missing = ds.find((d: any) => d.kind === 'not_scanned');
  assert.ok(missing);
  assert.equal((db.prepare('SELECT status FROM copies WHERE id = ?').get(missing.copy_id) as any).status, 'available', 'not changed automatically');
  assert.equal((await S.call('POST', `/api/discrepancies/${missing.id}/resolve`, { resolution: 'mark_missing', reason: 'x' })).status, 403);
  assert.equal((await A.call('POST', `/api/discrepancies/${missing.id}/resolve`, { resolution: 'mark_missing', reason: 'Not on shelf' })).status, 200);
  assert.equal((db.prepare('SELECT status FROM copies WHERE id = ?').get(missing.copy_id) as any).status, 'missing');
});

test('reports run and export CSV (export is audited)', async () => {
  for (const k of ['overdue', 'inventory', 'collection', 'activity', 'fees', 'lost_damaged', 'custom']) {
    const r = await A.call('GET', `/api/reports/${k}?from=2020-01-01`);
    assert.equal(r.status, 200, k);
  }
  const csv = await A.call('GET', '/api/reports/collection/csv');
  assert.ok(String(csv.body).includes('Title/edition records'));
  assert.ok(db.prepare(`SELECT 1 FROM audit_events WHERE action = 'report.exported'`).get());
});

test('backup: create, verify, restore test; tampered file fails verification', async () => {
  const r = await A.call('POST', '/api/backups');
  assert.equal(r.status, 200); assert.equal(r.body.verified, true);
  const t = await A.call('POST', `/api/backups/${r.body.id}/restore-test`);
  assert.equal(t.body.ok, true); assert.ok(t.body.counts.editions >= 1);
  const file = path.join(tmp, 'backups', r.body.file_name);
  const buf = fs.readFileSync(file); buf[buf.length - 5] ^= 0xff; fs.writeFileSync(file, buf);
  const v = await A.call('POST', `/api/backups/${r.body.id}/verify`);
  assert.equal(v.body.ok, false);
  assert.equal((await A.call('GET', '/api/status')).body.database, 'ok'); // live DB untouched
});

test('settings changes require reason and are audited; must-change-password gate works', async () => {
  assert.equal((await A.call('PUT', '/api/settings', { changes: { overdue_fee_per_day: '0.25' } })).status, 400);
  assert.equal((await A.call('PUT', '/api/settings', { changes: { overdue_fee_per_day: '0.25' }, reason: 'Board decision' })).status, 200);
  db.prepare(`UPDATE staff_accounts SET must_change_pw = 1 WHERE username = 'staff'`).run();
  assert.equal((await S.call('GET', '/api/editions')).body.error.code, 'must_change_password');
});
