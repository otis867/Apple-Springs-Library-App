import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asl-v03-'));
process.env.DATA_DIR = tmp;
process.env.BACKUP_KEY_FILE = path.join(tmp, 'keys', 'backup.key');
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const { setup, book, student, at } = await import('../helpers.js');
const { openDb, migrate } = await import('../../src/db/database.js');
const imports = await import('../../src/services/imports.js');
const { previewMerge, mergeEditions } = await import('../../src/services/merge.js');
const { parsePolicy, retentionCandidates, applyRetention, previewRetention } = await import('../../src/services/retention.js');
const { createBackup, restoreFromFile, BACKUP_DIR } = await import('../../src/services/backup.js');
const { retryPendingLookups } = await import('../../src/services/lookup.js');
const { onceForClientTxn } = await import('../../src/services/idempotency.js');
const { placeHold } = await import('../../src/services/holds.js');
const { checkout, returnCopy } = await import('../../src/services/circulation.js');
const { setArchived } = await import('../../src/services/borrowers.js');
const { recordPayment } = await import('../../src/services/ledger.js');
const { runReport, reportPdf, prepareReminders, reminderQueue, decideReminder } = await import('../../src/services/reports.js');
const inventory = await import('../../src/services/inventory.js');
const { saveRole } = await import('../../src/services/auth.js');
const { default: writeExcelFile } = await import('write-excel-file/node');
const { AppError } = await import('../../src/lib/errors.js');
const err = (code: string) => (e: unknown) => e instanceof AppError && e.code === code;

// ------------------------------------------------------------------ catalog import
test('catalog import: add, add copies by ISBN, flag likely duplicate, reject bad rows, commit once', async () => {
  const { db } = setup();
  book(db, 'Holes', 1, { isbn: '9780440414803' });
  book(db, 'Frindle', 1, { authors: 'Andrew Clements' });
  const csv = [
    'Title,Author,ISBN,Format,Genre,Copies,Shelf location,Replacement cost,Series,Series number',
    'Holes,Louis Sachar,978-0-440-41480-3,Paperback,Fiction,2,S-SAC,8.99,,',
    'Frindle,Andrew Clements,,Paperback,Fiction,1,,,,',
    'Wings of Fire,Tui Sutherland,9780545349239,Paperback,Fantasy,3,S-SUT,$10,Wings of Fire,1',
    'Bad Format Book,X,,Scroll,,1,,,,',
    'Bad ISBN,X,12345,,,1,,,,',
    'Wings of Fire,Tui Sutherland,9780545349239,,,1,,,,',
    ',No title,,,,1,,,,',
  ].join('\n');
  const p = await imports.previewCatalogImport(db, 1, { file_name: 'books.csv', csv });
  assert.deepEqual(p.rows.map(r => r.action), ['add_copies', 'flag', 'add', 'error', 'error', 'error', 'error']);
  const c = imports.commitCatalogImport(db, 1, p.job_id, {});
  assert.equal(c.editions_added, 1); assert.equal(c.copies_added, 5); assert.equal(c.flagged_left, 1); assert.equal(c.errors, 4);
  assert.equal((db.prepare(`SELECT COUNT(*) n FROM copies c JOIN editions e ON e.id = c.edition_id WHERE e.title = 'Holes'`).get() as any).n, 3);
  const w = db.prepare(`SELECT e.*, (SELECT series_order FROM edition_series WHERE edition_id = e.id) so FROM editions e WHERE title = 'Wings of Fire'`).get() as any;
  assert.equal(w.so, 1); assert.equal(w.lookup_status, 'pending');
  assert.throws(() => imports.commitCatalogImport(db, 1, p.job_id, {}), err('already_processed'));
  // The identical file again: warned at preview, refused at commit unless explicitly allowed
  const again = await imports.previewCatalogImport(db, 1, { file_name: 'books.csv', csv });
  assert.ok(again.already_imported);
  assert.throws(() => imports.commitCatalogImport(db, 1, again.job_id, {}), err('already_imported'));
});

test('catalog import never changes existing edition details', async () => {
  const { db } = setup();
  book(db, 'Holes', 1, { isbn: '9780440414803', publisher: 'Corrected Publisher' });
  const p = await imports.previewCatalogImport(db, 1, { csv: 'Title,ISBN,Publisher,Copies\nHoles,9780440414803,Wrong Publisher,1' });
  imports.commitCatalogImport(db, 1, p.job_id, {});
  assert.equal((db.prepare(`SELECT publisher FROM editions WHERE title = 'Holes'`).get() as any).publisher, 'Corrected Publisher');
});

test('Excel (.xlsx) roster and catalog imports', async () => {
  const { db } = setup();
  const roster = await writeExcelFile([[{ value: 'Student ID' }, { value: 'First Name' }, { value: 'Last Name' }, { value: 'Grade' }],
    [{ value: 10001 }, { value: 'Ana' }, { value: 'Lopez' }, { value: 4 }]] as any).toBuffer();
  const p = await imports.previewBorrowerImport(db, 1, { file_name: 'roster.xlsx', xlsx_base64: roster.toString('base64') });
  assert.equal(p.rows[0].action, 'add'); assert.equal(p.rows[0].school_id, '10001');
  imports.commitBorrowerImport(db, 1, p.job_id, { apply_updates: true });
  assert.equal((db.prepare(`SELECT grade FROM borrowers WHERE school_id = '10001'`).get() as any).grade, '4');
  const cat = await writeExcelFile([[{ value: 'Title' }, { value: 'ISBN' }, { value: 'Copies' }], [{ value: 'Excel Book' }, { value: '9780306406157' }, { value: 2 }]] as any).toBuffer();
  const c = await imports.previewCatalogImport(db, 1, { file_name: 'b.xlsx', xlsx_base64: cat.toString('base64') });
  assert.equal(imports.commitCatalogImport(db, 1, c.job_id, {}).copies_added, 2);
  await assert.rejects(imports.previewCatalogImport(db, 1, { file_name: 'x.xlsx', xlsx_base64: Buffer.from('not a zip').toString('base64') }), /not a valid \.xlsx/);
});

// ------------------------------------------------------------------ edition merge
test('edition merge: preview, moves copies/holds/history, cancels duplicate hold, archives source', () => {
  const { db, staff } = setup();
  const a = book(db, 'Hatchet', 2, { isbn: '9781416936473' });
  const b = book(db, 'Hatchet (dup)', 1, { genre_ids: [2], tags: ['survival'] });
  const [x, y, z] = [student(db, 'X', 'X'), student(db, 'Y', 'Y'), student(db, 'Z', 'Z')];
  checkout(db, staff, x, [b.codes[0]], at('2026-11-02'));
  checkout(db, staff, z, a.codes, at('2026-11-02'));
  placeHold(db, 2, b.id, y, at('2026-11-03'));         // y holds both editions:
  placeHold(db, 2, a.id, y, at('2026-11-04'));         //   later one (on a) must be cancelled
  placeHold(db, 2, a.id, x, at('2026-11-05'));
  const p = previewMerge(db, b.id, a.id);
  assert.equal(p.copies.length, 1); assert.equal(p.active_loans, 1); assert.equal(p.holds, 1); assert.equal(p.hold_conflicts.length, 1);
  const r = mergeEditions(db, 1, b.id, a.id, 'Same ISBN edition entered twice');
  assert.equal(r.copies, 1); assert.equal(r.cancelled_duplicate_holds, 1);
  const src = db.prepare('SELECT is_archived, merged_into_id FROM editions WHERE id = ?').get(b.id) as any;
  assert.equal(src.is_archived, 1); assert.equal(src.merged_into_id, a.id);
  const q = db.prepare(`SELECT borrower_id FROM holds WHERE edition_id = ? AND status = 'waiting' ORDER BY placed_at`).all(a.id) as any[];
  assert.deepEqual(q.map(h => h.borrower_id), [y, x], 'earlier placement kept, FIFO preserved');
  assert.ok(db.prepare('SELECT 1 FROM edition_tags et JOIN tags t ON t.id = et.tag_id WHERE et.edition_id = ? AND t.name = ?').get(a.id, 'survival'));
  assert.equal((db.prepare(`SELECT COUNT(*) n FROM loans l JOIN copies c ON c.id = l.copy_id WHERE c.edition_id = ?`).get(a.id) as any).n, 3);
  assert.throws(() => mergeEditions(db, 1, b.id, a.id, 'again'), err('archived'));
});

test('edition merge failure rolls back completely', () => {
  const { db, staff } = setup();
  const a = book(db, 'A', 1), b = book(db, 'B', 1);
  const [x, y] = [student(db, 'X', 'X'), student(db, 'Y', 'Y')];
  checkout(db, staff, x, a.codes, at('2026-11-02')); checkout(db, staff, x, b.codes, at('2026-11-02'));
  placeHold(db, 2, a.id, y, at('2026-11-03')); placeHold(db, 2, b.id, y, at('2026-11-03'));
  returnCopy(db, staff, a.codes[0], {}, at('2026-11-04')); returnCopy(db, staff, b.codes[0], {}, at('2026-11-04'));  // both ready for y
  assert.throws(() => mergeEditions(db, 1, b.id, a.id, 'x'), err('both_ready'));
  assert.equal((db.prepare('SELECT is_archived FROM editions WHERE id = ?').get(b.id) as any).is_archived, 0);
  assert.equal((db.prepare('SELECT edition_id FROM copies WHERE copy_code = ?').get(b.codes[0]) as any).edition_id, b.id);
});

// ------------------------------------------------------------------ retention
test('retention policy parsing and defaults', () => {
  assert.deepEqual(parsePolicy('{}'), { archived_borrowers: { action: 'keep' } });
  assert.equal(parsePolicy('{"archived_borrowers":{"action":"anonymize","after_years":3}}').archived_borrowers.action, 'anonymize');
  assert.throws(() => parsePolicy('{"archived_borrowers":{"action":"delete"}}'));
  assert.throws(() => parsePolicy('{"archived_borrowers":{"action":"anonymize","after_years":0}}'));
  const { db } = setup();
  assert.equal(previewRetention(db).eligible, 0, 'default policy keeps everything');
});

test('retention anonymizes only eligible archived borrowers and keeps history', () => {
  const { db, staff } = setup();
  const { codes } = book(db, 'R', 3);
  const old = student(db, 'Old', 'Gone', 'S1'), owes = student(db, 'Owes', 'Money', 'S2'), recent = student(db, 'Recent', 'Leaver', 'S3'), active = student(db, 'Still', 'Here', 'S4');
  checkout(db, staff, old, [codes[0]], at('2020-01-06')); returnCopy(db, staff, codes[0], {}, at('2020-01-31'));   // late → charge
  recordPayment(db, staff, old, ((db.prepare('SELECT SUM(amount_cents) s FROM ledger_entries WHERE borrower_id = ?').get(old) as any).s / 100).toFixed(2));
  checkout(db, staff, owes, [codes[1]], at('2020-01-06')); returnCopy(db, staff, codes[1], {}, at('2020-01-31'));
  for (const b of [old, owes, recent]) setArchived(db, 1, b, true, 'Left school');
  db.prepare(`UPDATE borrowers SET archived_at = '2021-06-01T00:00:00Z' WHERE id IN (?, ?)`).run(old, owes);
  const policy = parsePolicy('{"archived_borrowers":{"action":"anonymize","after_years":3}}');
  assert.deepEqual(retentionCandidates(db, policy, at('2026-11-01')).map(c => c.id), [old], 'balance owed, recent and active borrowers excluded');
  db.prepare(`UPDATE settings SET value = ? WHERE key = 'retention_policy'`).run(JSON.stringify(policy));
  assert.throws(() => applyRetention(db, 1, ''), /reason/);
  assert.equal(applyRetention(db, 1, 'Board policy 2026-04', at('2026-11-01')).anonymized, 1);
  const b = db.prepare('SELECT * FROM borrowers WHERE id = ?').get(old) as any;
  assert.equal(b.first_name, 'Former'); assert.equal(b.school_id, null); assert.ok(b.anonymized_at);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM loans WHERE borrower_id = ?').get(old) as any).n, 1, 'loan history kept');
  assert.equal((db.prepare('SELECT first_name FROM borrowers WHERE id = ?').get(active) as any).first_name, 'Still');
  assert.equal(applyRetention(db, 1, 'again', at('2026-11-01')).anonymized, 0, 'idempotent');
});

// ------------------------------------------------------------------ restore
test('full restore: safety copy, data returned to backup state; wrong key leaves database untouched', async () => {
  const file = path.join(tmp, 'live.db');
  let db = openDb(file); migrate(db);
  db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id) VALUES ('a', 'A', 'x', 1)`).run();
  book(db, 'Before Backup', 1);
  const bk = await createBackup(db, 1, 'manual');
  book(db, 'After Backup', 1);
  db.close();
  const r = restoreFromFile(path.join(BACKUP_DIR, bk.file_name), file);
  assert.ok(r.safety && fs.existsSync(r.safety));
  db = openDb(file);
  assert.deepEqual((db.prepare('SELECT title FROM editions ORDER BY id').all() as any[]).map(e => e.title), ['Before Backup']);
  db.close();
  // Restoring the safety copy brings back the newer state
  restoreFromFile(r.safety!, file);
  db = openDb(file);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM editions').get() as any).n, 2);
  db.close();
  const otherKey = path.join(tmp, 'other.key');
  fs.writeFileSync(otherKey, 'ab'.repeat(32));
  assert.throws(() => restoreFromFile(path.join(BACKUP_DIR, bk.file_name), file, BACKUP_DIR, otherKey), /different key/);
  db = openDb(file);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM editions').get() as any).n, 2, 'untouched after failed restore');
  db.close();
});

// ------------------------------------------------------------------ lookup retry
test('background ISBN retry stores a proposal for review and never edits the record', async () => {
  const { db } = setup();
  const { id } = book(db, 'Typed By Hand', 0, { isbn: '9780306406157' });
  assert.equal((await retryPendingLookups(db, (async () => { throw new Error('offline'); }) as any)).found, 0);
  assert.equal((db.prepare('SELECT lookup_status FROM editions WHERE id = ?').get(id) as any).lookup_status, 'failed');
  db.prepare('UPDATE editions SET lookup_attempted_at = NULL').run();
  const fake = (async () => ({ ok: true, json: async () => ({ 'ISBN:9780306406157': { title: 'Official Title', authors: [{ name: 'Real Author' }], publish_date: '1999' } }) })) as any;
  assert.equal((await retryPendingLookups(db, fake)).found, 1);
  const e = db.prepare('SELECT title, lookup_status, lookup_proposal FROM editions WHERE id = ?').get(id) as any;
  assert.equal(e.title, 'Typed By Hand');
  assert.equal(JSON.parse(e.lookup_proposal).proposal.title, 'Official Title');
  assert.equal((await retryPendingLookups(db, fake)).tried, 0, 'not retried once done');
  assert.equal((db.prepare('SELECT COUNT(*) n FROM editions').get() as any).n, 1, 'no records created');
});

// ------------------------------------------------------------------ misc
test('offline-queued hold synced twice is placed once, with server-assigned position', () => {
  const { db, staff } = setup();
  const { id, codes } = book(db, 'Queue', 1);
  const a = student(db, 'A', 'A'), b = student(db, 'B', 'B');
  checkout(db, staff, a, codes, at('2026-11-02'));
  const place = () => onceForClientTxn(db, 'hold-offline-0001', 'hold', { id, b }, 2, {}, () => placeHold(db, 2, id, b, at('2026-11-03')));
  const r1 = place(), r2 = place();
  assert.equal(r1.position, 1); assert.equal((r2 as any).replayed, true);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM holds').get() as any).n, 1);
});

test('labels: Code 128 and QR code symbologies both render', async () => {
  const { labelSheet } = await import('../../src/services/labels.js');
  const { db } = setup();
  const { codes } = book(db, 'Label Me', 1);
  for (const symbology of ['code128', 'qrcode'] as const) {
    const html = labelSheet(db, 1, codes, { layout: { symbology } });
    assert.match(html, /<svg/); assert.match(html, new RegExp(codes[0]));
  }
});

test('report PDF export and inventory checklist', async () => {
  const { db } = setup();
  const { codes } = book(db, 'Shelf One', 3);
  const pdf = await reportPdf(runReport(db, 'collection', {}), 'Test School');
  assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
  const s = inventory.startSession(db, 2, 'Check');
  assert.equal(inventory.checklist(db, s).total, 3);
  inventory.recordScan(db, 2, s, codes[0], 'manual');
  assert.equal(inventory.checklist(db, s).total, 2);
});

test('reminders: edit keeps queue status; stale reminders cancel instead of being marked handled', () => {
  const { db, staff } = setup();
  const { codes } = book(db, 'Late', 1);
  const a = student(db);
  checkout(db, staff, a, codes, at('2026-10-01'));
  assert.equal(prepareReminders(db, 2, at('2026-11-01')).prepared, 1);
  assert.equal(prepareReminders(db, 2, at('2026-11-01')).prepared, 0, 'no duplicate reminder for the same day');
  const r = (reminderQueue(db) as any[])[0];
  assert.equal(decideReminder(db, 2, r.id, 'edit', 'Please return Late').status, 'queued');
  returnCopy(db, staff, codes[0], {}, at('2026-11-02'));
  const d = decideReminder(db, 2, r.id, 'handled_manually');
  assert.equal(d.status, 'cancelled'); assert.ok(d.note);
});

test('permissions: a staff member cannot edit their own role', () => {
  const { db, staff } = setup();
  assert.throws(() => saveRole(db, staff, { id: staff.role_id, name: 'Staff', permissions: ['accounts.manage'] }), err('self_privilege'));
});
