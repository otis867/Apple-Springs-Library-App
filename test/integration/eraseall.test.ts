import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, book, student, at } from '../helpers.js';
import { eraseAllBooks, eraseAllPreview } from '../../src/services/deleteBook.js';
import { checkout } from '../../src/services/circulation.js';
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
  assert.deepEqual(eraseAllPreview(db), { password_set: false, books: 2, copies: 3, checked_out: 1, holds: 1 });
  let backups = 0;
  const deps = { checkPassword: (pw: unknown) => { if (pw !== 'right-password') throw new Error('Your password is incorrect.'); },
    backup: async () => { backups++; return { id: 7, verified: true }; } };
  await assert.rejects(eraseAllBooks(db, admin, { password: 'right-password', confirm: 'erase books' }, deps), /Type ERASE ALL BOOKS/);
  await assert.rejects(eraseAllBooks(db, admin, { password: 'wrong', confirm: 'ERASE ALL BOOKS' }, deps), /password is incorrect/);
  await assert.rejects(eraseAllBooks(db, admin, { password: 'right-password', confirm: 'ERASE ALL BOOKS' },
    { ...deps, backup: async () => ({ id: 8, verified: false }) }), /backup .* could not be checked, so nothing was erased/);
  assert.equal(eraseAllPreview(db).books, 2, 'nothing erased yet');
  const r = await eraseAllBooks(db, admin, { password: 'right-password', confirm: ' erase all books ' }, deps);
  assert.deepEqual(r, { erased: 2, copies: 3, backup_id: 7 });
  assert.equal(backups, 1, 'one backup, before erasing');
  assert.deepEqual(eraseAllPreview(db), { password_set: false, books: 0, copies: 0, checked_out: 0, holds: 0 });
  assert.equal((db.prepare(`SELECT COUNT(*) n FROM loans WHERE status = 'active'`).get() as any).n, 0, 'the test checkout is gone');
  // Kept: students, shelves, staff.
  assert.equal((db.prepare('SELECT COUNT(*) n FROM borrowers').get() as any).n, 2);
  assert.equal(shelves.listShelves(db).length, 1);
  assert.ok(db.prepare(`SELECT 1 FROM audit_events WHERE action = 'catalog.erased_all'`).get());
  assert.deepEqual(await eraseAllBooks(db, admin, { password: 'right-password', confirm: 'ERASE ALL BOOKS' }, deps), { erased: 0, copies: 0, backup_id: null }, 'nothing left: nothing to do');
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
