import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overdueFeeCents, overdueDays, calcDueDate, borrowerCheckoutProblems, renewalProblems } from '../../src/services/policy.js';
import { addSchoolDays, isSchoolDay } from '../../src/lib/dates.js';
import { formatCopyCode, normalizeIsbn, isbnChecksumOk } from '../../src/services/catalog.js';
import { canTransition } from '../../src/services/copyStatus.js';

test('overdue fee: due Nov 1, returned Nov 4 = 3 days = $1.50', () => {
  assert.equal(overdueDays('2026-11-01', '2026-11-04'), 3);
  assert.equal(overdueFeeCents('2026-11-01', '2026-11-04', 50), 150);
});
test('overdue fee counts weekends, holidays and breaks (calendar days)', () => {
  // Fri Dec 18 2026 due, returned Mon Jan 4 2027 across winter break = 17 days
  assert.equal(overdueFeeCents('2026-12-18', '2027-01-04', 50), 17 * 50);
});
test('no fee when returned on or before due date', () => {
  assert.equal(overdueFeeCents('2026-11-04', '2026-11-04', 50), 0);
  assert.equal(overdueFeeCents('2026-11-04', '2026-11-01', 50), 0);
});
test('calendar-day due date', () => {
  assert.equal(calcDueDate('2026-11-02', 14, 'calendar', new Map()), '2026-11-16');
});
test('school-day due date skips weekends and configured holidays', () => {
  const cal = new Map<string, 'open' | 'closed'>([['2026-11-25', 'closed'], ['2026-11-26', 'closed'], ['2026-11-27', 'closed']]);
  // Mon Nov 23 + 5 school days: Tue24, (Wed-Fri closed), Mon30, Tue1, Wed2, Thu3
  assert.equal(addSchoolDays('2026-11-23', 5, cal), '2026-12-03');
  assert.equal(calcDueDate('2026-11-23', 5, 'school', cal), '2026-12-03');
});
test('weekend override as school day', () => {
  const cal = new Map<string, 'open' | 'closed'>([['2026-11-07', 'open']]);
  assert.equal(isSchoolDay('2026-11-07', cal), true);
  assert.equal(isSchoolDay('2026-11-08', cal), false);
});
test('checkout limit counts overdue books; overdue blocks; fines do not', () => {
  assert.deepEqual(borrowerCheckoutProblems({ activeLoans: 2, overdueLoans: 0, limit: 3, requested: 1 }), []);
  assert.equal(borrowerCheckoutProblems({ activeLoans: 2, overdueLoans: 0, limit: 3, requested: 2 }).length, 1);
  assert.equal(borrowerCheckoutProblems({ activeLoans: 1, overdueLoans: 1, limit: 3, requested: 1 }).length, 1);
});
test('renewal eligibility', () => {
  assert.deepEqual(renewalProblems({ renewalCount: 0, maxRenewals: 1, isOverdue: false, otherHolds: 0 }), []);
  assert.equal(renewalProblems({ renewalCount: 1, maxRenewals: 1, isOverdue: false, otherHolds: 0 }).length, 1);
  assert.equal(renewalProblems({ renewalCount: 0, maxRenewals: 1, isOverdue: false, otherHolds: 1 }).length, 1);
});
test('copy IDs continue past AS9999', () => {
  assert.equal(formatCopyCode('AS', 1), 'AS0001');
  assert.equal(formatCopyCode('AS', 9999), 'AS9999');
  assert.equal(formatCopyCode('AS', 10000), 'AS10000');
});
test('ISBN normalization and checksum', () => {
  assert.equal(normalizeIsbn('978-0-306-40615-7'), '9780306406157');
  assert.equal(isbnChecksumOk('9780306406157'), true);
  assert.equal(isbnChecksumOk('0306406152'), true);
  assert.equal(normalizeIsbn(''), null);
  assert.throws(() => normalizeIsbn('12345'));
});
test('copy status transitions', () => {
  assert.ok(canTransition('available', 'checked_out'));
  assert.ok(!canTransition('damaged', 'checked_out'));
  assert.ok(!canTransition('lost', 'checked_out'));
  assert.ok(!canTransition('missing', 'checked_out'));
  assert.ok(!canTransition('withdrawn', 'available'));
});

test('catalog sorts titles ignoring leading articles', async () => {
  const { setup, book } = await import('../helpers.js');
  const { searchEditions } = await import('../../src/services/catalog.js');
  const { db } = setup();
  for (const t of ['The Zebra', 'Apple Pie', 'A Mango', 'An Owl']) book(db, t, 0);
  assert.deepEqual(searchEditions(db, {}).rows.map((r: any) => r.title), ['Apple Pie', 'A Mango', 'An Owl', 'The Zebra']);
});
