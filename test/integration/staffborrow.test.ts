import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, book, at } from '../helpers.js';
import { createBorrower, borrowerForStaff, staffForCheckout, searchBorrowers, listBorrowers, getBorrower } from '../../src/services/borrowers.js';
import { checkout } from '../../src/services/circulation.js';

test('staff borrow under their staff account: one record each, staff rules, never in student lists', () => {
  const { db, staff, admin } = setup();
  const before = staffForCheckout(db) as any[];
  const me = before.find(p => p.id === staff.id);
  assert.equal(me.borrower_id, null, 'no record until they borrow');
  const b1 = borrowerForStaff(db, admin.id, staff.id), b2 = borrowerForStaff(db, admin.id, staff.id);
  assert.equal(b1.id, b2.id, 'the same record every time');
  const rec = getBorrower(db, b1.id);
  assert.equal(rec.category, 'Staff'); assert.equal(rec.checkout_limit, 10);
  const { codes } = book(db, 'Staff Read', 1);
  checkout(db, staff, b1.id, codes, at('2026-11-02'));
  assert.equal((staffForCheckout(db) as any[]).find(p => p.id === staff.id).active_loans, 1);
  assert.equal(searchBorrowers(db, rec.first_name).length, 0, 'not in the student picker');
  assert.equal(listBorrowers(db, {}).total, 0, 'not in the Students list');
  // Renamed staff account → the record follows the name.
  db.prepare(`UPDATE staff_accounts SET display_name = 'Pat Q. Smith' WHERE id = ?`).run(staff.id);
  borrowerForStaff(db, admin.id, staff.id);
  const r2 = getBorrower(db, b1.id);
  assert.deepEqual([r2.first_name, r2.last_name], ['Pat Q.', 'Smith']);
  // A deactivated staff member can't be chosen.
  db.prepare('UPDATE staff_accounts SET is_active = 0 WHERE id = ?').run(staff.id);
  assert.throws(() => borrowerForStaff(db, admin.id, staff.id), /not found/i);
  assert.ok(!(staffForCheckout(db) as any[]).some(p => p.id === staff.id));
});

test('students are added as students: no category needed', () => {
  const { db, admin } = setup();
  const s = createBorrower(db, admin.id, { first_name: 'Ana', last_name: 'Lee' } as any);
  assert.equal(getBorrower(db, s.id).category, 'Students');
});
