import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from '../helpers.js';
import { yearEndReminder, answerYearEndReminder, promoteGrades } from '../../src/services/yearend.js';
import { createBorrower } from '../../src/services/borrowers.js';

const d = (s: string) => new Date(`${s}T10:00:00`);

test('yearly reminder: from August 1st until grades are moved up, “done”, or snoozed for a week', () => {
  const { db, admin } = setup();
  db.prepare(`DELETE FROM settings WHERE key LIKE 'year_end_reminder%'`).run();   // as if installed before August
  assert.equal(yearEndReminder(db, d('2027-07-31')), null, 'not before August');
  assert.match(yearEndReminder(db, d('2027-08-01'))!.text, /move every student up a grade/);
  // Snoozed: back a week later.
  answerYearEndReminder(db, admin.id, 'snooze', d('2027-08-02'));
  assert.equal(yearEndReminder(db, d('2027-08-05')), null);
  assert.ok(yearEndReminder(db, d('2027-08-09')));
  // Moving grades up (after June 1st) ends it for the year…
  createBorrower(db, 1, { first_name: 'A', last_name: 'B', grade: '7' });
  promoteGrades(db, admin.id, { 7: '8' }, d('2027-08-10'));
  assert.equal(yearEndReminder(db, d('2027-08-11')), null);
  // …and it comes back next August.
  assert.ok(yearEndReminder(db, d('2028-08-01')));
  // “Already done this year”.
  answerYearEndReminder(db, admin.id, 'done', d('2028-08-03'));
  assert.equal(yearEndReminder(db, d('2028-09-01')), null);
  assert.ok(yearEndReminder(db, d('2029-08-01')));
  assert.throws(() => answerYearEndReminder(db, admin.id, 'nope'), /done/);
});
