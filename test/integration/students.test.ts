import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { setup, student } from '../helpers.js';
import { createBorrower, updateBorrower, searchBorrowers, getBorrower, normalizeLibraryId } from '../../src/services/borrowers.js';
import { libraryCardsHtml, selectBorrowers } from '../../src/services/cards.js';
import { studentLogin, studentFromToken, changeStudentPassword } from '../../src/services/student.js';
import { previewBorrowerImport, commitBorrowerImport } from '../../src/services/imports.js';

const cardPassword = (html: string) => /Password: <b>([A-Z2-9]{4}-[A-Z2-9]{4})<\/b>/.exec(html)?.[1];

test('new students get IDs like STU00001; cards printed with the old B numbers still find the student', () => {
  const { db } = setup();
  const a = createBorrower(db, 1, { first_name: 'Ann', last_name: 'Able', category_id: 1 });
  const b = createBorrower(db, 1, { first_name: 'Ben', last_name: 'Baker', category_id: 1 });
  assert.deepEqual([a.library_id, b.library_id], ['STU00001', 'STU00002']);
  assert.equal(normalizeLibraryId('b000002'), 'STU00002');
  assert.equal(normalizeLibraryId('stu00002'), 'STU00002');
  assert.deepEqual(searchBorrowers(db, 'B000002').map((r: any) => r.first_name), ['Ben'], 'old card scan');
  assert.deepEqual(searchBorrowers(db, 'STU00001').map((r: any) => r.first_name), ['Ann']);
});

test('upgrading: existing B000001-style IDs become STU00001-style', () => {
  const db = new Database(':memory:');
  const dir = path.join(process.cwd(), 'migrations');
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
    if (f.startsWith('013')) {
      db.exec(`INSERT INTO borrowers (library_id, first_name, last_name, category_id) VALUES ('B000001', 'A', 'A', 1), ('B000123', 'B', 'B', 1), ('B100000', 'C', 'C', 1)`);
    }
    db.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
  }
  assert.deepEqual(db.prepare('SELECT library_id FROM borrowers ORDER BY id').all().map((r: any) => r.library_id), ['STU00001', 'STU00123', 'STU100000']);
});

test('usernames are typed by staff: checked, not case-sensitive, never shared', () => {
  const { db } = setup();
  const a = createBorrower(db, 1, { first_name: 'Ann', last_name: 'Able', category_id: 1, student_username: '  AAble ' });
  assert.equal(getBorrower(db, a.id).student_username, 'aable', 'stored in lower case, spaces trimmed');
  assert.throws(() => createBorrower(db, 1, { first_name: 'Al', last_name: 'Able', category_id: 1, student_username: 'AABLE' }), /already taken/);
  assert.throws(() => createBorrower(db, 1, { first_name: 'Al', last_name: 'Able', category_id: 1, student_username: 'a b' }), /3–40 letters/);
  const b = createBorrower(db, 1, { first_name: 'Ben', last_name: 'Baker', category_id: 1 });
  assert.throws(() => updateBorrower(db, 1, b.id, { student_username: 'aable' }), /already taken/);
  updateBorrower(db, 1, b.id, { student_username: 'ben.b' });
  assert.equal(getBorrower(db, b.id).student_username, 'ben.b');
  assert.deepEqual(searchBorrowers(db, 'ben.b').map((r: any) => r.first_name), ['Ben'], 'staff can find a student by username');
});

test('cards print the username and a starting password; a student without a username gets no password', () => {
  const { db } = setup();
  const withName = createBorrower(db, 1, { first_name: 'Ann', last_name: 'Able', category_id: 1, student_username: 'aable' });
  const without = createBorrower(db, 1, { first_name: 'Ben', last_name: 'Baker', category_id: 1 });
  const html = libraryCardsHtml(db, 1, selectBorrowers(db, { ids: [withName.id, without.id] }), { withCodes: true, signInAt: 'applesprings-library.local/catalog' });
  assert.match(html, /Username: <b>aable<\/b>/);
  assert.equal((html.match(/Password: <b>/g) ?? []).length, 1, 'only the student with a username');
  assert.match(html, /1 student has no username yet/);
  assert.match(html, /STU00001/);
  assert.equal(getBorrower(db, without.id).has_portal_code, false);
  // The printed password signs in, with the username (not the library ID)
  const pw = cardPassword(html)!;
  const token = studentLogin(db, 'AABLE', pw.toLowerCase(), null);
  assert.equal(studentFromToken(db, token)?.first_name, 'Ann');
  assert.throws(() => studentLogin(db, withName.library_id, pw, null), /username and password don’t match/);
});

test('a signed-in student changes their password: the card password stops working, other devices are signed out', () => {
  const { db } = setup();
  const kid = createBorrower(db, 1, { first_name: 'Cy', last_name: 'Cole', category_id: 1, student_username: 'ccole' });
  const pw = cardPassword(libraryCardsHtml(db, 1, selectBorrowers(db, { ids: [kid.id] }), { withCodes: true }))!;
  const phone = studentLogin(db, 'ccole', pw, null), laptop = studentLogin(db, 'ccole', pw, null);
  assert.throws(() => changeStudentPassword(db, kid.id, 'WRONG-PASS', 'dragons42', laptop), /current password is not right/);
  assert.throws(() => changeStudentPassword(db, kid.id, pw, 'abc', laptop), /at least 6 characters/);
  changeStudentPassword(db, kid.id, pw, 'Dragons42', laptop);
  assert.ok(studentFromToken(db, laptop), 'stays signed in where it was changed');
  assert.equal(studentFromToken(db, phone), null, 'signed out elsewhere');
  assert.throws(() => studentLogin(db, 'ccole', pw, null), /don’t match/);
  assert.throws(() => studentLogin(db, 'ccole', 'dragons42', null), /don’t match/, 'a chosen password is case-sensitive');
  assert.ok(studentLogin(db, 'ccole', 'Dragons42', null));
  assert.equal(getBorrower(db, kid.id).has_own_password, true);
});

test('roster import can bring in usernames', async () => {
  const { db } = setup();
  student(db, 'Old', 'Name');
  const csv = 'Student ID,First Name,Last Name,Username\nS1,Dee,Diaz,ddiaz\nS2,Eve,Eng,ddiaz\nS3,Fay,Fox,bad name\n';
  const p: any = await previewBorrowerImport(db, 1, { file_name: 'roster.csv', csv });
  assert.deepEqual(p.rows.map((r: any) => r.action), ['add', 'error', 'error']);
  assert.match(p.rows[1].messages.join(' '), /also appears on row/);
  commitBorrowerImport(db, 1, p.job_id, { apply_updates: true });
  assert.equal((db.prepare(`SELECT student_username FROM borrowers WHERE school_id = 'S1'`).get() as any).student_username, 'ddiaz');
});
