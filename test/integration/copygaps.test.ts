import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, book } from '../helpers.js';
import { copyNumberGaps } from '../../src/services/catalog.js';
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
