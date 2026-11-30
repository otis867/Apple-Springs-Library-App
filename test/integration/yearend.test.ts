import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, book, at } from '../helpers.js';
import { createBorrower } from '../../src/services/borrowers.js';
import { checkout } from '../../src/services/circulation.js';
import { archivePreview, bulkArchive, promoteGrades, promotionPreview, nextGrade } from '../../src/services/yearend.js';
import { runReport } from '../../src/services/reports.js';

const kid = (db: any, first: string, grade: string) => createBorrower(db, 1, { first_name: first, last_name: 'Test', category_id: 1, grade }).id;

test('archive a grade: preview first, students with books out are kept unless chosen', () => {
  const { db, staff } = setup();
  const a = kid(db, 'Ana', '5'), b = kid(db, 'Ben', '5'); kid(db, 'Cy', '4');
  const { codes } = book(db, 'Hatchet');
  checkout(db, staff, b, codes, at('2027-05-01'));
  const p = archivePreview(db, { grade: '5' });
  assert.equal(p.count, 2); assert.equal(p.with_books_out, 1);
  assert.throws(() => bulkArchive(db, 1, { grade: '5' }), /reason/);
  assert.throws(() => archivePreview(db, {}), /Choose a grade/);
  const r = bulkArchive(db, 1, { grade: '5', reason: 'Moved to middle school' });
  assert.deepEqual(r, { archived: 1, skipped_with_loans: 1 });
  assert.equal((db.prepare('SELECT status FROM borrowers WHERE id = ?').get(a) as any).status, 'archived');
  assert.equal((db.prepare('SELECT status FROM borrowers WHERE id = ?').get(b) as any).status, 'active');
  const out = runReport(db, 'out_by_grade', {}, at('2027-05-02'));
  assert.equal(out.sections[0].heading, 'Grade 5 — 1 book(s) out', 'books still out, grouped by grade');
});

test('grade promotion changes all grades at once without collisions', () => {
  const { db } = setup();
  const k = kid(db, 'Kay', 'K'), t = kid(db, 'Tom', '3'), f = kid(db, 'Fay', '4'), top = kid(db, 'Top', '12');
  assert.equal(nextGrade('k'), '1'); assert.equal(nextGrade('Pre-K'), 'K'); assert.equal(nextGrade('05'), '6'); assert.equal(nextGrade('12'), 'Graduated'); assert.equal(nextGrade('Staff'), null);
  assert.deepEqual(promotionPreview(db).map(g => g.grade), ['K', '3', '4', '12']);
  const r = promoteGrades(db, 1, { K: '1', 3: '4', 4: '5' });
  assert.equal(r.changed, 3);
  const g = (id: number) => (db.prepare('SELECT grade FROM borrowers WHERE id = ?').get(id) as any).grade;
  assert.equal(g(k), '1'); assert.equal(g(t), '4'); assert.equal(g(f), '5'); assert.equal(g(top), '12');
  assert.throws(() => promoteGrades(db, 1, {}), /Nothing to change/);
});

test('year-end summary counts the school year', () => {
  const { db, staff } = setup();
  const s = kid(db, 'Ana', '5', 'Smith');
  const { codes } = book(db, 'Holes', 2, { });
  checkout(db, staff, s, [codes[0]], at('2026-09-10'));
  const r = runReport(db, 'year_end', {}, at('2027-05-20'));
  assert.equal(r.sections[0].heading, '2026-08-01 to 2027-05-20');
  const m = Object.fromEntries((r.sections[0].rows as any[]).map(x => [x.metric, x.value]));
  assert.equal(m['Books checked out'], 1); assert.equal(m['Books still checked out today'], 1);
  assert.equal((r.sections[1].rows as any[])[0].title, 'Holes');
});

test('graduating class: archived and kept under Graduates; a graduate with a book is archived when it comes back', async () => {
  const { db, staff } = setup();
  const { createBorrower, listBorrowers, setArchived } = await import('../../src/services/borrowers.js');
  const { checkout, returnCopy, validateCheckout } = await import('../../src/services/circulation.js');
  const { archiveFinishedGraduates } = await import('../../src/services/yearend.js');
  const kid = (first: string, grade: string) => createBorrower(db, 1, { first_name: first, last_name: 'Senior', grade }).id;
  const done = kid('Ada', '12'), owes = kid('Bo', '12'), junior = kid('Cy', '11');
  const { codes } = book(db, 'Senior Book', 2);
  checkout(db, staff, owes, [codes[0]], at('2027-05-01'));
  const r = promoteGrades(db, 1, { 11: '12', 12: 'graduated' }, at('2027-06-01'));
  assert.deepEqual(r, { changed: 1, graduated: 2, archived: 1, still_have_books: 1, class: '2027' });
  const row = (id: number) => db.prepare('SELECT status, grade, graduated_class, archive_reason FROM borrowers WHERE id = ?').get(id) as any;
  assert.deepEqual(row(done), { status: 'archived', grade: '12', graduated_class: '2027', archive_reason: 'Graduated — Class of 2027' });
  assert.deepEqual(row(owes), { status: 'active', grade: '12', graduated_class: '2027', archive_reason: null });
  assert.equal(row(junior).grade, '12');
  // Visible under Graduates (archived or not); not among current students.
  const grads = listBorrowers(db, { graduates: true });
  assert.deepEqual(grads.rows.map((s: any) => s.first_name).sort(), ['Ada', 'Bo']);
  assert.deepEqual(grads.classes, ['2027']);
  assert.deepEqual(listBorrowers(db, {}).rows.map((s: any) => s.first_name), ['Cy']);
  assert.equal(listBorrowers(db, { graduates: true, class: '2026' }).total, 0);
  // The graduate can't borrow more, but returning the last book archives them.
  assert.match(JSON.stringify(validateCheckout(db, owes, [codes[1]])), /graduated \(Class of 2027\)/);
  returnCopy(db, staff, codes[0], {}, at('2027-06-05'));
  assert.equal(row(owes).status, 'archived');
  assert.equal(archiveFinishedGraduates(db).archived, 0);
  // Next year's promotion leaves graduates alone; restoring a graduate makes them a current student again.
  assert.deepEqual(promotionPreview(db).map(g => g.grade), ['12']);
  setArchived(db, 1, done, false, 'Graduated by mistake');
  assert.equal(row(done).graduated_class, null);
});
