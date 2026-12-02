import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, book, student, at } from '../helpers.js';
import { checkout, returnCopy, renewLoan, declareLost, recordRepair, clearRepaired, markMissing, recoverCopy, correctReturnDate } from '../../src/services/circulation.js';
import { placeHold, cancelHold, expireHolds, holdQueue } from '../../src/services/holds.js';
import { balanceCents, recordPayment, requestAdjustment, decideAdjustment } from '../../src/services/ledger.js';
import { addCopies } from '../../src/services/catalog.js';
import { AppError } from '../../src/lib/errors.js';

const err = (code: string) => (e: unknown) => e instanceof AppError && e.code === code;

test('checkout and return with overdue fee recorded once', () => {
  const { db, staff } = setup();
  const { codes } = book(db, 'Hatchet');
  const b = student(db);
  const r = checkout(db, staff, b, codes, at('2026-11-02'));
  assert.equal(r.due_date, '2026-11-16');
  assert.throws(() => checkout(db, staff, b, codes, at('2026-11-02')), err('checkout_blocked'));
  const ret = returnCopy(db, staff, codes[0], {}, at('2026-11-19'));
  assert.equal(ret.overdue_charge_cents, 150);
  assert.equal(balanceCents(db, b), 150);
  assert.throws(() => returnCopy(db, staff, codes[0], {}, at('2026-11-19')), err('return_exception'));
  assert.equal(balanceCents(db, b), 150, 'duplicate return must not double charge');
  assert.equal((db.prepare(`SELECT status FROM copies WHERE copy_code = ?`).get(codes[0]) as any).status, 'available');
});

test('batch checkout is all-or-nothing and respects the limit of 3', () => {
  const { db, staff } = setup();
  const { codes } = book(db, 'Wonder', 4);
  const b = student(db);
  assert.throws(() => checkout(db, staff, b, codes, at('2026-11-02')), err('checkout_blocked'));
  assert.equal((db.prepare('SELECT COUNT(*) n FROM loans').get() as any).n, 0, 'no partial batch');
  checkout(db, staff, b, codes.slice(0, 2), at('2026-11-02'));
  // Separate "workstation" request approaching the limit
  assert.throws(() => checkout(db, staff, b, codes.slice(2, 4), at('2026-11-02')), err('checkout_blocked'));
  checkout(db, staff, b, [codes[2]], at('2026-11-02'));
  assert.equal((db.prepare(`SELECT COUNT(*) n FROM loans WHERE status='active'`).get() as any).n, 3);
});

test('duplicate scans in a batch are rejected', () => {
  const { db, staff } = setup();
  const { codes } = book(db, 'Holes', 1);
  const b = student(db);
  assert.throws(() => checkout(db, staff, b, [codes[0], codes[0]], at('2026-11-02')), (e: any) =>
    e.details.items[1].problem.includes('Duplicate'));
});

test('borrower with an overdue book is blocked; fines alone do not block', () => {
  const { db, staff } = setup();
  const { codes } = book(db, 'Dog Man', 3);
  const b = student(db);
  checkout(db, staff, b, [codes[0]], at('2026-11-02'));
  assert.throws(() => checkout(db, staff, b, [codes[1]], at('2026-11-20')), err('checkout_blocked'));
  returnCopy(db, staff, codes[0], {}, at('2026-11-20'));
  assert.ok(balanceCents(db, b) > 0);
  checkout(db, staff, b, [codes[1]], at('2026-11-20')); // has balance but nothing overdue
});

test('database rejects a second active loan for the same copy', () => {
  const { db, staff } = setup();
  const { codes } = book(db, 'Matilda');
  const b1 = student(db, 'A', 'One'), b2 = student(db, 'B', 'Two');
  checkout(db, staff, b1, codes, at('2026-11-02'));
  const copyId = (db.prepare('SELECT id FROM copies').get() as any).id;
  assert.throws(() => db.prepare(`INSERT INTO loans (copy_id, borrower_id, checked_out_at, checkout_date, original_due_date, due_date, policy_snapshot, fee_per_day_cents)
    VALUES (?, ?, 'x', '2026-11-02', '2026-11-16', '2026-11-16', '{}', 50)`).run(copyId, b2), /UNIQUE/);
});

test('hold blocks renewal; return fulfils hold; pickup by right borrower only', () => {
  const { db, staff } = setup();
  const { id: ed, codes } = book(db, 'Smile');
  const a = student(db, 'Ann', 'A'), c = student(db, 'Cal', 'C');
  const loan = checkout(db, staff, a, codes, at('2026-11-02')).loans[0];
  placeHold(db, 2, ed, c, at('2026-11-03'));
  assert.throws(() => renewLoan(db, staff, loan.loan_id, at('2026-11-05')), err('renewal_blocked'));
  const ret = returnCopy(db, staff, codes[0], {}, at('2026-11-06'));  // Friday
  assert.equal(ret.placement.status, 'held_for_pickup');
  assert.equal(ret.placement.pickup_deadline, '2026-11-13');          // 5 school days
  assert.throws(() => checkout(db, staff, a, codes, at('2026-11-06')), err('checkout_blocked'));
  const r = checkout(db, staff, c, codes, at('2026-11-09'));
  assert.ok(r.loans[0].fulfilled_hold);
  assert.equal(holdQueue(db, ed).length, 0);
});

test('renewal: one allowed by default, history recorded', () => {
  const { db, staff } = setup();
  const { codes } = book(db, 'Ghost');
  const a = student(db);
  const loan = checkout(db, staff, a, codes, at('2026-11-02')).loans[0];
  const r = renewLoan(db, staff, loan.loan_id, at('2026-11-10'));
  assert.equal(r.old_due, '2026-11-16'); assert.equal(r.new_due, '2026-11-30');
  assert.throws(() => renewLoan(db, staff, loan.loan_id, at('2026-11-11')), err('renewal_blocked'));
  assert.equal((db.prepare('SELECT COUNT(*) n FROM renewals').get() as any).n, 1);
});

test('hold queue is FIFO, duplicate holds rejected, expiry releases to next', () => {
  const { db, staff } = setup();
  const { id: ed, codes } = book(db, 'Wings of Fire');
  const [x, y, z] = [student(db, 'X', 'X'), student(db, 'Y', 'Y'), student(db, 'Z', 'Z')];
  checkout(db, staff, x, codes, at('2026-11-02'));
  placeHold(db, 2, ed, y, at('2026-11-03'));
  assert.throws(() => placeHold(db, 2, ed, y, at('2026-11-03')), err('duplicate_hold'));
  placeHold(db, 2, ed, z, at('2026-11-04'));
  returnCopy(db, staff, codes[0], {}, at('2026-11-05'));
  const q = holdQueue(db, ed) as any[];
  assert.equal(q[0].borrower_id, y); assert.equal(q[0].status, 'ready');
  assert.equal(expireHolds(db, at('2026-11-12')).length, 0, 'deadline day itself is still valid');
  assert.equal(expireHolds(db, at('2026-11-20')).length, 1);
  assert.equal(expireHolds(db, at('2026-11-20')).length, 0, 'expiry is idempotent');
  const q2 = holdQueue(db, ed) as any[];
  assert.equal(q2[0].borrower_id, z); assert.equal(q2[0].status, 'ready');
  // Z's deadline counts from when it became ready (Nov 20), not extended by downtime.
  assert.equal(q2[0].pickup_deadline, '2026-11-27');
  cancelHold(db, 2, q2[0].id, 'No longer wanted', at('2026-11-21'));
  assert.equal((db.prepare('SELECT status FROM copies').get() as any).status, 'available');
});

test('damage, repair, clear; damaged copies cannot circulate', () => {
  const { db, staff, admin } = setup();
  const { codes } = book(db, 'Bone');
  const a = student(db);
  checkout(db, staff, a, codes, at('2026-11-02'));
  returnCopy(db, staff, codes[0], { damaged: true, damage_notes: 'Water damage' }, at('2026-11-03'));
  assert.throws(() => checkout(db, staff, a, codes, at('2026-11-03')), err('checkout_blocked'));
  recordRepair(db, staff, codes[0], 'Dried and pressed');
  clearRepaired(db, admin, codes[0], 'fair', 'OK', at('2026-11-04'));
  assert.equal((db.prepare('SELECT status, condition FROM copies').get() as any).status, 'available');
});

test('declare lost: fees stop at lost date, replacement charged, recovery needs review', () => {
  const { db, staff, admin } = setup();
  const { codes } = book(db, 'Lost Book');
  const a = student(db);
  checkout(db, staff, a, codes, at('2026-11-02'));        // due 11-16
  const r = declareLost(db, admin, codes[0], { reason: 'Student reports lost', lost_date: '2026-11-20', apply_replacement: true }, at('2026-11-25'));
  assert.equal(r.overdue_charge_cents, 200);              // 4 days, not 9
  assert.equal(r.replacement_charge_cents, 1250);
  assert.equal(balanceCents(db, a), 1450);
  assert.throws(() => declareLost(db, staff, codes[0], { reason: 'x', apply_replacement: true }), err('forbidden'));
  const rec = recoverCopy(db, admin, codes[0], { reason: 'Found in locker', to: 'available' });
  assert.ok(rec.note);
  assert.equal(balanceCents(db, a), 1450, 'recovery never silently rewrites charges');
});

test('missing is not lost: no charge, not available', () => {
  const { db, admin } = setup();
  const { codes } = book(db, 'Shelf Book');
  markMissing(db, admin, codes[0], 'Not found during inventory');
  assert.equal((db.prepare('SELECT status FROM copies').get() as any).status, 'missing');
  assert.equal((db.prepare('SELECT COUNT(*) n FROM ledger_entries').get() as any).n, 0);
});

test('ledger: partial payments, waiver, refund of credit, no overpayment, append-only', () => {
  const { db, staff, admin } = setup();
  const { codes } = book(db, 'Fees');
  const a = student(db);
  checkout(db, staff, a, codes, at('2026-11-02'));
  returnCopy(db, staff, codes[0], {}, at('2026-11-26'));  // 10 days = $5.00
  assert.equal(balanceCents(db, a), 500);
  recordPayment(db, staff, a, '2.00');
  recordPayment(db, staff, a, '3.00');
  assert.equal(balanceCents(db, a), 0);
  assert.throws(() => recordPayment(db, staff, a, '1.00'), err('overpayment'));
  const charge = db.prepare(`SELECT id FROM ledger_entries WHERE kind = 'overdue'`).get() as any;
  assert.throws(() => requestAdjustment(db, staff, { kind: 'waiver', borrower_id: a, related_entry_id: charge.id, amount: '1', reason: 'x' }), err('forbidden'));
  requestAdjustment(db, admin, { kind: 'waiver', borrower_id: a, related_entry_id: charge.id, amount: '1.50', reason: 'Book drop was closed' });
  assert.equal(balanceCents(db, a), -150);
  requestAdjustment(db, admin, { kind: 'refund', borrower_id: a, amount: '1.50', reason: 'Refund credit' });
  assert.equal(balanceCents(db, a), 0);
  assert.throws(() => db.prepare('DELETE FROM ledger_entries').run(), /append-only/);
  assert.throws(() => db.prepare('UPDATE ledger_entries SET amount_cents = 0').run(), /append-only/);
});

test('two-person approval for adjustments', () => {
  const { db, staff, admin, user } = setup();
  db.prepare(`UPDATE settings SET value = 'true' WHERE key = 'finance_two_person_approval'`).run();
  db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id) VALUES ('admin2', 'Admin Two', 'x', 1)`).run();
  const admin2 = user(3);
  const { codes } = book(db, 'Approve');
  const a = student(db);
  checkout(db, staff, a, codes, at('2026-11-02'));
  returnCopy(db, staff, codes[0], {}, at('2026-11-18'));
  const charge = db.prepare(`SELECT id FROM ledger_entries WHERE kind = 'overdue'`).get() as any;
  const p = requestAdjustment(db, admin, { kind: 'waiver', borrower_id: a, related_entry_id: charge.id, amount: '1.00', reason: 'Hardship' });
  assert.equal(p.status, 'pending_approval');
  assert.equal(balanceCents(db, a), 100);
  assert.throws(() => decideAdjustment(db, admin, p.pending_id!, true), err('self_approval'));
  decideAdjustment(db, admin2, p.pending_id!, true);
  assert.equal(balanceCents(db, a), 0);
});

test('return date correction posts a linked correction, keeping history', () => {
  const { db, staff, admin } = setup();
  const { codes } = book(db, 'Correct');
  const a = student(db);
  const l = checkout(db, staff, a, codes, at('2026-11-02')).loans[0];
  returnCopy(db, staff, codes[0], {}, at('2026-11-20'));  // 4 days = 200
  const r = correctReturnDate(db, admin, l.loan_id, '2026-11-16', 'Was in book drop on due date');
  assert.equal(r.fee_change_cents, -200);
  assert.equal(balanceCents(db, a), 0);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM ledger_entries').get() as any).n, 2);
});

test('copy IDs are sequential and unique; a withdrawn copy keeps its number; past AS9999 comes AS10000', () => {
  const { db } = setup();
  const { id, codes } = book(db, 'Big', 3);
  assert.deepEqual(codes, ['AS0001', 'AS0002', 'AS0003']);
  db.prepare(`UPDATE copies SET status = 'withdrawn' WHERE copy_code = 'AS0003'`).run();
  assert.deepEqual(addCopies(db, 1, id, 1), ['AS0004'], 'a withdrawn copy is still on record: its number is taken');
  // Numbers 1–9999 all taken: the next is AS10000.
  db.prepare(`WITH RECURSIVE n(x) AS (SELECT 5 UNION ALL SELECT x + 1 FROM n WHERE x < 9999)
              INSERT INTO copies (copy_code, edition_id) SELECT 'AS' || substr('0000' || x, -4), ? FROM n`).run(id);
  assert.deepEqual(addCopies(db, 1, id, 2), ['AS10000', 'AS10001']);
});

// ------------------------------------------------------------------ no printed labels: circulation by ISBN
test('checkout by ISBN picks an available copy; scanning the same ISBN twice takes two different copies', () => {
  const { db, staff } = setup();
  const { codes } = book(db, 'Wonder', 3, { isbn: '9780375869020' });
  const a = student(db);
  const r = checkout(db, staff, a, ['9780375869020', '978-0-375-86902-0'], at('2026-11-02'));
  assert.deepEqual(r.loans.map(l => l.copy_code), [codes[0], codes[1]]);
  assert.ok(r.loans.every(l => l.via_isbn));
  const b = student(db, 'B', 'B'), c = student(db, 'C', 'C');
  checkout(db, staff, b, ['9780375869020'], at('2026-11-02'));
  assert.throws(() => checkout(db, staff, c, ['9780375869020'], at('2026-11-02')), (e: any) =>
    e.code === 'checkout_blocked' && /No copy of “Wonder” is available \(3 total: 3 checked out\)/.test(e.details.items[0].problem));
});

test('checkout by ISBN gives the borrower their copy from the holds shelf', () => {
  const { db, staff } = setup();
  const { id, codes } = book(db, 'Smile', 2, { isbn: '9780545132060' });
  const [a, b, c] = [student(db, 'A', 'A'), student(db, 'B', 'B'), student(db, 'C', 'C')];
  checkout(db, staff, a, codes, at('2026-11-02'));
  placeHold(db, 2, id, b, at('2026-11-03'));
  returnCopy(db, staff, codes[1], {}, at('2026-11-04'));            // held for B
  assert.throws(() => checkout(db, staff, c, ['9780545132060'], at('2026-11-04')), err('checkout_blocked'), 'not handed to someone else');
  const r = checkout(db, staff, b, ['9780545132060'], at('2026-11-04'));
  assert.equal(r.loans[0].copy_code, codes[1]); assert.ok(r.loans[0].fulfilled_hold);
});

test('return by ISBN: automatic when one copy is out, asks which borrower when several are', () => {
  const { db, staff } = setup();
  const { codes } = book(db, 'Holes', 2, { isbn: '9780440414803' });
  const [a, b] = [student(db, 'Ann', 'A'), student(db, 'Ben', 'B')];
  checkout(db, staff, a, [codes[0]], at('2026-11-02'));
  const r = returnCopy(db, staff, '9780440414803', {}, at('2026-11-03'));
  assert.equal(r.copy_code, codes[0]); assert.equal(r.via_isbn, true);
  checkout(db, staff, a, [codes[0]], at('2026-11-03')); checkout(db, staff, b, [codes[1]], at('2026-11-03'));
  assert.throws(() => returnCopy(db, staff, '9780440414803', {}, at('2026-11-04')), (e: any) =>
    e.code === 'choose_loan' && e.details.candidates.length === 2 && e.details.candidates.some((c: any) => c.borrower === 'B, Ben'));
  assert.equal((db.prepare(`SELECT COUNT(*) n FROM loans WHERE status = 'active'`).get() as any).n, 2, 'nothing returned while ambiguous');
  returnCopy(db, staff, codes[1], {}, at('2026-11-04'));               // staff picked Ben's copy
  assert.throws(() => returnCopy(db, staff, '9780000000002', {}, at('2026-11-04')), err('unknown_copy'));
});

test('inventory explains that an ISBN cannot count copies', async () => {
  const { db } = setup();
  book(db, 'Count Me', 1, { isbn: '9780306406157' });
  const inventory = await import('../../src/services/inventory.js');
  const s = inventory.startSession(db, 2, 'Test');
  assert.throws(() => inventory.recordScan(db, 2, s, '9780306406157'), /can’t tell copies apart/);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM inventory_scans').get() as any).n, 0);
});
