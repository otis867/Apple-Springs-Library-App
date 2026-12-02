import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, book } from '../helpers.js';
import { copyNumberGaps, tidyCopyNumbers } from '../../src/services/catalog.js';
import { labelSheet } from '../../src/services/labels.js';
import { undoQuickAdd } from '../../src/services/quickadd.js';
import { deleteBook } from '../../src/services/deleteBook.js';
import { withdrawCopy } from '../../src/services/circulation.js';

test('why the highest copy number is more than the number of copies: each unused number and why', () => {
  const { db, staff } = setup();
  assert.equal(copyNumberGaps(db).highest, null, 'no copies yet');
  const a = book(db, 'Kept', 3);                       // AS0001-3
  const b = book(db, 'Scanned twice by mistake', 2);   // AS0004-5
  const c = book(db, 'Test book', 1);                  // AS0006
  const d = book(db, 'Worn out', 1);                   // AS0007
  undoQuickAdd(db, staff, b.codes[1]);                 // AS0005: Undo in Quick add
  deleteBook(db, staff, c.id);                         // AS0006: its book deleted
  withdrawCopy(db, staff, d.codes[0], 'worn out');     // AS0007: withdrawn, still on record
  const g = copyNumberGaps(db);
  assert.equal(g.highest, 'AS0007');
  assert.equal(g.numbers_used, 7);
  assert.equal(g.in_library, 4);
  assert.equal(g.withdrawn, 1);
  assert.equal(g.unused, 2);
  assert.deepEqual(g.rows.map(r => [r.copy_code, r.reason]), [
    ['AS0005', 'Undo in Quick add (a scan by mistake)'],
    ['AS0006', 'Removed — its book was deleted or erased'],
  ]);
  assert.equal(g.rows[0].staff, 'Staff Member');
  assert.ok(a.codes.length === 3);
});

test('Tidy: the highest copies without printed labels move into the unused numbers; printed ones never move', () => {
  const { db, staff } = setup();
  const a = book(db, 'A', 5);                                          // AS0001-5
  undoQuickAdd(db, staff, 'AS0002');
  undoQuickAdd(db, staff, 'AS0003');
  labelSheet(db, staff.id, ['AS0005'], { kind: 'copy' });               // AS0005's sticker is printed
  assert.equal(copyNumberGaps(db).tidyable, true);
  const t = tidyCopyNumbers(db, staff.id);
  assert.deepEqual(t.moves, [{ from: 'AS0004', to: 'AS0002' }], 'AS0005 has a printed label, so it stays');
  const codes = (db.prepare('SELECT copy_code FROM copies WHERE edition_id = ? ORDER BY copy_code').all(a.id) as any[]).map(r => r.copy_code);
  assert.deepEqual(codes, ['AS0001', 'AS0002', 'AS0005']);
  assert.equal(copyNumberGaps(db).tidyable, false, 'nothing more can move');
  assert.deepEqual(book(db, 'B', 2).codes, ['AS0003', 'AS0004'], 'new copies fill the rest');
  assert.equal(copyNumberGaps(db).highest, 'AS0005');
  assert.equal(copyNumberGaps(db).in_library, 5);
  assert.ok(db.prepare(`SELECT 1 FROM audit_events WHERE action = 'copies.renumbered'`).get());
});

test('“AS0101 but 99 copies”: after the update’s tidy, the highest number is the number of copies; Undo then reuses the number', () => {
  const { db, staff } = setup();
  for (let i = 0; i < 101; i++) book(db, `Book ${i + 1}`, 1);
  undoQuickAdd(db, staff, 'AS0017'); undoQuickAdd(db, staff, 'AS0054');
  assert.equal(copyNumberGaps(db).highest, 'AS0101');
  tidyCopyNumbers(db, null);
  const g = copyNumberGaps(db);
  assert.equal(g.highest, 'AS0099'); assert.equal(g.in_library, 99); assert.equal(g.unused, 0);
  const b = book(db, 'Scanned by mistake', 1);
  assert.deepEqual(b.codes, ['AS0100']);
  undoQuickAdd(db, staff, 'AS0100');
  assert.deepEqual(book(db, 'The right book', 1).codes, ['AS0100'], 'the number from the Undo is used by the next scan');
});

test('copies are listed by number — AS0001, AS0002, AS0003 … — even after tidying moved the last ones into gaps', async () => {
  const { db, staff } = setup();
  const { listCopies, getEdition } = await import('../../src/services/catalog.js');
  const a = book(db, 'A', 6);                                                // AS0001-6
  undoQuickAdd(db, staff, 'AS0002');
  tidyCopyNumbers(db, null);                                                // AS0006 → AS0002 (added last, now second)
  assert.deepEqual(listCopies(db, {}).rows.map((c: any) => c.copy_code), ['AS0001', 'AS0002', 'AS0003', 'AS0004', 'AS0005']);
  assert.deepEqual((getEdition(db, a.id) as any).copies.map((c: any) => c.copy_code), ['AS0001', 'AS0002', 'AS0003', 'AS0004', 'AS0005']);
  // Past AS9999 the numbers get longer: AS10000 still comes after AS9999.
  db.prepare(`UPDATE copies SET copy_code = 'AS10000' WHERE copy_code = 'AS0001'`).run();
  db.prepare(`UPDATE copies SET copy_code = 'AS9999' WHERE copy_code = 'AS0005'`).run();
  assert.deepEqual(listCopies(db, {}).rows.map((c: any) => c.copy_code), ['AS0002', 'AS0003', 'AS0004', 'AS9999', 'AS10000']);
});

test('Quick add Undo by the copy’s own id: after tidying moved its number, Undo still removes the right copy', () => {
  const { db, staff } = setup();
  book(db, 'First', 1); const second = book(db, 'Second', 1); const third = book(db, 'Third', 1);   // AS0001-3
  const thirdId = (db.prepare('SELECT id FROM copies WHERE copy_code = ?').get(third.codes[0]) as any).id;
  undoQuickAdd(db, staff, second.codes[0]);
  tidyCopyNumbers(db, null);                                                // Third is now AS0002
  undoQuickAdd(db, staff, 'AS0003', thirdId);                              // the screen still says AS0003
  const left = (db.prepare(`SELECT e.title FROM copies c JOIN editions e ON e.id = c.edition_id`).all() as any[]).map(r => r.title);
  assert.deepEqual(left, ['First']);
});
