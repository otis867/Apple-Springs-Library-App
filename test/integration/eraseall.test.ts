import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, book, student, at } from '../helpers.js';
import { eraseAllBooks, eraseAllPreview } from '../../src/services/deleteBook.js';
import { checkout, returnCopy } from '../../src/services/circulation.js';
import { placeHold } from '../../src/services/holds.js';
import * as shelves from '../../src/services/shelves.js';

test('Erase all books: needs the words and the password, makes a backup first, erases every book and keeps everything else', async () => {
  const { db, admin, staff } = setup();
  const shelf = shelves.createShelf(db, admin.id, { name: 'Shelf 1' }).id;
  const a = book(db, 'Test Book A', 2), b = book(db, 'Test Book B', 1);
  shelves.shelveCopy(db, admin.id, a.codes[0], shelf);
  const kid = student(db, 'Zoe', 'Test');
  checkout(db, staff, kid, [b.codes[0]], at('2026-11-02'));                     // a test book checked out
  placeHold(db, 2, a.id, student(db, 'Ivy', 'Test'), at('2026-11-03'));
  assert.deepEqual(eraseAllPreview(db), { password_set: false, books: 2, copies: 3, checked_out: 1, holds: 1, first_code: 'AS0001' });
  let backups = 0;
  const deps = { checkPassword: (pw: unknown) => { if (pw !== 'right-password') throw new Error('Your password is incorrect.'); },
    backup: async () => { backups++; return { id: 7, verified: true }; } };
  await assert.rejects(eraseAllBooks(db, admin, { password: 'right-password', confirm: 'erase books' }, deps), /Type ERASE ALL BOOKS/);
  await assert.rejects(eraseAllBooks(db, admin, { password: 'wrong', confirm: 'ERASE ALL BOOKS' }, deps), /password is incorrect/);
  await assert.rejects(eraseAllBooks(db, admin, { password: 'right-password', confirm: 'ERASE ALL BOOKS' },
    { ...deps, backup: async () => ({ id: 8, verified: false }) }), /backup .* could not be checked, so nothing was erased/);
  assert.equal(eraseAllPreview(db).books, 2, 'nothing erased yet');
  const r = await eraseAllBooks(db, admin, { password: 'right-password', confirm: ' erase all books ' }, deps);
  assert.deepEqual(r, { erased: 2, copies: 3, backup_id: 7, first_code: 'AS0001' });
  assert.equal(backups, 1, 'one backup, before erasing');
  assert.deepEqual(eraseAllPreview(db), { password_set: false, books: 0, copies: 0, checked_out: 0, holds: 0, first_code: 'AS0001' });
  assert.equal((db.prepare(`SELECT COUNT(*) n FROM loans WHERE status = 'active'`).get() as any).n, 0, 'the test checkout is gone');
  // Kept: students, shelves, staff.
  assert.equal((db.prepare('SELECT COUNT(*) n FROM borrowers').get() as any).n, 2);
  assert.equal(shelves.listShelves(db).length, 1);
  assert.ok(db.prepare(`SELECT 1 FROM audit_events WHERE action = 'catalog.erased_all'`).get());
  assert.deepEqual(await eraseAllBooks(db, admin, { password: 'right-password', confirm: 'ERASE ALL BOOKS' }, deps), { erased: 0, copies: 0, backup_id: null, first_code: 'AS0001' }, 'nothing left: nothing to do');
});

test('the erase password: set by an administrator, stored scrambled, never listed in Settings, checked exactly', async () => {
  const { db, admin } = setup();
  const { setErasePassword, checkErasePassword, erasePasswordSet } = await import('../../src/services/deleteBook.js');
  const { getAllSettings } = await import('../../src/services/settings.js');
  assert.equal(erasePasswordSet(db), false);
  assert.throws(() => checkErasePassword(db, 'anything'), /No erase password has been set yet/);
  assert.throws(() => setErasePassword(db, admin.id, '12345'), /at least 6 characters/);
  setErasePassword(db, admin.id, 'give-me-out-42');
  assert.equal(erasePasswordSet(db), true);
  const stored = (db.prepare(`SELECT value FROM settings WHERE key = 'erase_books_password_hash'`).get() as any).value;
  assert.ok(stored.startsWith('$2') && !stored.includes('give-me-out'), 'scrambled');
  assert.ok(!Object.keys(getAllSettings(db)).some(k => k.endsWith('_hash')), 'not listed with the other settings');
  assert.doesNotThrow(() => checkErasePassword(db, 'give-me-out-42'));
  assert.throws(() => checkErasePassword(db, 'Give-Me-Out-42'), /incorrect/);
  assert.throws(() => checkErasePassword(db, ''), /incorrect/);
  setErasePassword(db, admin.id, 'a-new-one-99');
  assert.throws(() => checkErasePassword(db, 'give-me-out-42'), /incorrect/, 'changing it replaces the old one');
});

test('Erase all books starts copy numbers over at AS0001, even when a fine keeps an erased copy on record', async () => {
  const { db, admin, staff } = setup();
  const a = book(db, 'Old Test Book', 3);
  assert.deepEqual(a.codes, ['AS0001', 'AS0002', 'AS0003']);
  const kid = student(db, 'Zoe', 'Test');
  checkout(db, staff, kid, ['AS0001'], at('2026-10-01'));
  returnCopy(db, staff, 'AS0001', {}, at('2026-11-20'));                        // returned late: a fine points at AS0001
  const fines = (db.prepare('SELECT COUNT(*) n FROM ledger_entries WHERE copy_id IS NOT NULL').get() as any).n;
  assert.ok(fines > 0, 'the late return made a fine');
  await eraseAllBooks(db, admin, { password: 'p', confirm: 'ERASE ALL BOOKS' }, { checkPassword: () => {}, backup: async () => ({ id: 1, verified: true }) });
  const kept = db.prepare('SELECT copy_code FROM copies').all() as { copy_code: string }[];
  assert.ok(kept.length >= 1 && kept.every(c => c.copy_code.startsWith('ERASED-')), 'the copy kept for the fine gave up its number');
  assert.equal((db.prepare('SELECT COUNT(*) n FROM ledger_entries WHERE copy_id IS NOT NULL').get() as any).n, fines, 'the fine stays');
  const b = book(db, 'First Real Book', 2);
  assert.deepEqual(b.codes, ['AS0001', 'AS0002'], 'numbering starts over');
});

test('deleting one book: its numbers are used again only if their labels were never printed', async () => {
  const { db, staff } = setup();
  const { deleteBook } = await import('../../src/services/deleteBook.js');
  const { labelSheet } = await import('../../src/services/labels.js');
  const a = book(db, 'A', 2);
  deleteBook(db, staff, a.id);
  assert.deepEqual(book(db, 'B', 1).codes, ['AS0001'], 'no labels printed: the number is free again');
  const c = book(db, 'C', 1);                                         // AS0002
  labelSheet(db, staff.id, c.codes, { kind: 'copy' });               // its sticker is printed
  deleteBook(db, staff, c.id);
  assert.deepEqual(book(db, 'D', 1).codes, ['AS0003'], 'a printed number is never given to another book');
});
