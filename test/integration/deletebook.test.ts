import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { setup, book, student, at } from '../helpers.js';
import { checkout, returnCopy } from '../../src/services/circulation.js';
import { placeHold } from '../../src/services/holds.js';
import { searchEditions, listCopies, getEdition } from '../../src/services/catalog.js';
import { getBorrower } from '../../src/services/borrowers.js';
import { myAccount } from '../../src/services/student.js';
import { runReport } from '../../src/services/reports.js';
import { balanceCents } from '../../src/services/ledger.js';
import { COVER_DIR, saveCover } from '../../src/services/lookup.js';
import { deletePlan, deleteBook, eraseBooksRemovedEarlier } from '../../src/services/deleteBook.js';
import { audit } from '../../src/services/audit.js';

const count = (db: any, sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as any).n as number;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

test('a book is deleted completely: book, copies, tags and cover — nothing left anywhere', () => {
  const { db, admin } = setup();
  const { id } = book(db, 'Oops Book', 2, { tags: ['Mistake'] });
  const file = saveCover(db, id, PNG, 'image/png');
  assert.deepEqual(deleteBook(db, admin, id), { mode: 'delete', title: 'Oops Book' });
  assert.equal(count(db, 'SELECT COUNT(*) n FROM editions WHERE id = ?', id), 0);
  assert.equal(count(db, 'SELECT COUNT(*) n FROM copies WHERE edition_id = ?', id), 0);
  assert.equal(count(db, 'SELECT COUNT(*) n FROM edition_tags WHERE edition_id = ?', id), 0);
  assert.equal(fs.existsSync(path.join(COVER_DIR, file)), false, 'cover picture removed');
  const a = db.prepare(`SELECT details, entity_id FROM audit_events WHERE action = 'edition.deleted'`).get() as any;
  assert.ok(a, 'the audit log notes that a book was deleted');
  assert.doesNotMatch(JSON.stringify(a), /Oops/, '…but not which book');
  assert.throws(() => deleteBook(db, admin, id), /not found/);
});

test('a book with checkout history is erased with its history: not in All copies, reports or the student’s books', () => {
  const { db, admin, staff } = setup();
  const { id, codes } = book(db, 'Well Read', 2);
  const kid = student(db);
  checkout(db, staff, kid, [codes[0]], at('2026-09-01'));
  returnCopy(db, staff, codes[0], {}, at('2026-09-05'));
  assert.equal(deletePlan(db, id).checkouts, 1);
  deleteBook(db, admin, id);
  assert.equal(count(db, 'SELECT COUNT(*) n FROM editions WHERE id = ?', id), 0);
  assert.equal(count(db, 'SELECT COUNT(*) n FROM loans WHERE borrower_id = ?', kid), 0, 'the checkout is erased too');
  assert.equal(listCopies(db, { q: '' }).rows.length, 0, 'nothing in All copies');
  assert.equal(searchEditions(db, { q: 'Well Read', include_archived: true } as any).rows.length, 0);
  assert.doesNotMatch(JSON.stringify(runReport(db, 'activity', { from: '2026-09-01', to: '2026-09-30' }, at('2026-10-01'))), /Well Read/);
  assert.equal(myAccount(db, kid, at('2026-10-01')).history.length, 0);
});

test('fines stay on the student’s balance; the records they point at are blanked and hidden everywhere', () => {
  const { db, admin, staff } = setup();
  const { id, codes } = book(db, 'Late Book', 1, { isbn: '9780440414803' });
  const kid = student(db);
  checkout(db, staff, kid, codes, at('2026-11-02'));
  returnCopy(db, staff, codes[0], {}, at('2026-11-19'));            // 3 days late: a fine
  const owed = balanceCents(db, kid);
  assert.ok(owed > 0);
  deleteBook(db, admin, id);
  assert.equal(balanceCents(db, kid), owed, 'the balance doesn’t change');
  const e = db.prepare('SELECT title, authors, isbn, erased FROM editions WHERE id = ?').get(id) as any;
  assert.deepEqual(e, { title: 'Deleted book', authors: null, isbn: null, erased: 1 }, 'blanked: no title, author or ISBN');
  assert.throws(() => getEdition(db, id), /not found/);
  assert.equal(listCopies(db, { q: '' }).rows.length, 0, 'not in All copies');
  assert.equal(searchEditions(db, { q: 'Deleted', include_archived: true } as any).rows.length, 0, 'not in the catalog, even with archived');
  assert.equal(getBorrower(db, kid, at('2026-11-20')).loans.length, 0, 'not in the student’s loans on their page');
  assert.equal(myAccount(db, kid, at('2026-11-20')).history.length, 0, 'not in the student’s “books I’ve read”');
});

test('a book with a copy checked out can’t be deleted until it comes back', () => {
  const { db, admin, staff } = setup();
  const { id, codes } = book(db, 'Out Now', 2);
  checkout(db, staff, student(db), [codes[1]], at('2026-09-01'));
  assert.equal(deletePlan(db, id).mode, 'blocked');
  assert.throws(() => deleteBook(db, admin, id), /checked out \(AS0002\)/);
  assert.equal(count(db, 'SELECT COUNT(*) n FROM copies WHERE edition_id = ?', id), 2, 'nothing changed');
});

test('holds are erased too, including a copy waiting on the holds shelf', () => {
  const { db, admin, staff } = setup();
  const { id, codes } = book(db, 'Popular', 1);
  const a = student(db, 'Ann', 'Able'), b = student(db, 'Ben', 'Baker');
  checkout(db, staff, a, [codes[0]], at('2026-09-01'));
  placeHold(db, staff.id, id, b, at('2026-09-02'));
  returnCopy(db, staff, codes[0], {}, at('2026-09-04'));             // on the holds shelf for Ben
  deleteBook(db, admin, id);
  assert.equal(count(db, 'SELECT COUNT(*) n FROM holds WHERE edition_id = ?', id), 0);
  assert.equal(count(db, 'SELECT COUNT(*) n FROM copies WHERE copy_code = ?', codes[0]), 0);
});

test('books deleted with the earlier version (only hidden) are erased at start-up', () => {
  const { db } = setup();
  const { id, codes } = book(db, 'Hidden Before', 1);
  db.prepare(`UPDATE copies SET status = 'withdrawn' WHERE edition_id = ?`).run(id);
  db.prepare('UPDATE editions SET is_archived = 1, is_public = 0 WHERE id = ?').run(id);
  audit(db, { staffId: 1, action: 'edition.removed', entityType: 'edition', entityId: id });
  assert.equal(listCopies(db, { q: codes[0], status: 'withdrawn' }).rows.length, 1, 'was still there as a withdrawn copy');
  assert.equal(eraseBooksRemovedEarlier(db), 1);
  assert.equal(listCopies(db, { q: codes[0], status: 'withdrawn' }).rows.length, 0);
  assert.equal(count(db, 'SELECT COUNT(*) n FROM editions WHERE id = ?', id), 0);
  assert.equal(eraseBooksRemovedEarlier(db), 0, 'nothing to do the next time');
});
