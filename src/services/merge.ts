import type { DB } from '../db/database.js';
import { audit } from './audit.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';

/** What an edition merge would change. Nothing is modified. */
export function previewMerge(db: DB, fromId: number, intoId: number) {
  if (fromId === intoId) throw badRequest('Choose two different editions.');
  const from = db.prepare('SELECT id, title, authors, isbn, publisher, pub_year, is_archived FROM editions WHERE id = ?').get(fromId) as any;
  const into = db.prepare('SELECT id, title, authors, isbn, publisher, pub_year, is_archived FROM editions WHERE id = ?').get(intoId) as any;
  if (!from || !into) throw notFound('Edition');
  if (from.is_archived || into.is_archived) throw conflict('archived', 'Archived or already-merged editions cannot be merged.');
  const q = (sql: string, ...a: unknown[]) => db.prepare(sql).all(...a) as any[];
  const holdConflicts = q(`SELECT a.id from_hold, b.id into_hold, a.borrower_id, a.placed_at from_placed, b.placed_at into_placed
      FROM holds a JOIN holds b ON b.borrower_id = a.borrower_id AND b.edition_id = ? AND b.status IN ('waiting','ready')
      WHERE a.edition_id = ? AND a.status IN ('waiting','ready')`, intoId, fromId);
  return {
    from, into,
    copies: q('SELECT copy_code, status FROM copies WHERE edition_id = ? ORDER BY id', fromId),
    active_loans: q(`SELECT l.id, c.copy_code, l.due_date FROM loans l JOIN copies c ON c.id = l.copy_id WHERE c.edition_id = ? AND l.status = 'active'`, fromId).length,
    total_loans: (db.prepare('SELECT COUNT(*) n FROM loans l JOIN copies c ON c.id = l.copy_id WHERE c.edition_id = ?').get(fromId) as any).n,
    holds: q(`SELECT id, status, placed_at FROM holds WHERE edition_id = ? AND status IN ('waiting','ready')`, fromId).length,
    hold_conflicts: holdConflicts,
    note: 'Copies keep their IDs, loans and history. Holds move to the kept edition in their original placement order. If a student has a hold on both, the later hold is cancelled. The merged edition is archived (not deleted) and points to the kept one.',
  };
}

/** Merge edition `fromId` into `intoId` in one transaction. Any failure rolls everything back. */
export function mergeEditions(db: DB, staffId: number, fromId: number, intoId: number, reason: string) {
  if (!reason?.trim()) throw badRequest('Give a reason for the merge.');
  return db.transaction(() => {
    const p = previewMerge(db, fromId, intoId);
    const now = new Date().toISOString();
    for (const c of p.hold_conflicts) {
      // Keep the earlier placement (FIFO fairness); cancel the other. A 'ready' hold always wins so an assigned copy isn't disturbed.
      const fromH = db.prepare('SELECT * FROM holds WHERE id = ?').get(c.from_hold) as any;
      const intoH = db.prepare('SELECT * FROM holds WHERE id = ?').get(c.into_hold) as any;
      const keepFrom = fromH.status === 'ready' || (intoH.status !== 'ready' && fromH.placed_at < intoH.placed_at);
      const loser = keepFrom ? intoH : fromH;
      if (loser.status === 'ready') throw conflict('both_ready', 'The same student has copies held on both editions. Resolve one hold first.');
      db.prepare(`UPDATE holds SET status = 'cancelled', closed_at = ?, closed_reason = ? WHERE id = ?`).run(now, `Duplicate after edition merge #${fromId}→#${intoId}`, loser.id);
      db.prepare(`INSERT INTO hold_events (hold_id, event, notes, staff_id) VALUES (?, 'cancelled', 'Duplicate hold after edition merge', ?)`).run(loser.id, staffId);
    }
    const movedHolds = (db.prepare(`SELECT id FROM holds WHERE edition_id = ? AND status IN ('waiting','ready')`).all(fromId) as any[]).map(h => h.id);
    const moved = {
      copies: db.prepare('UPDATE copies SET edition_id = ?, version = version + 1 WHERE edition_id = ?').run(intoId, fromId).changes,
      holds: db.prepare(`UPDATE holds SET edition_id = ? WHERE edition_id = ?`).run(intoId, fromId).changes,
    };
    db.prepare('INSERT OR IGNORE INTO edition_genres SELECT ?, genre_id FROM edition_genres WHERE edition_id = ?').run(intoId, fromId);
    db.prepare('INSERT OR IGNORE INTO edition_tags SELECT ?, tag_id FROM edition_tags WHERE edition_id = ?').run(intoId, fromId);
    db.prepare('INSERT OR IGNORE INTO edition_series SELECT ?, series_id, series_order, order_notes FROM edition_series WHERE edition_id = ?').run(intoId, fromId);
    db.prepare(`UPDATE editions SET is_archived = 1, merged_into_id = ?, version = version + 1, updated_at = ? WHERE id = ?`).run(intoId, now, fromId);
    for (const id of movedHolds) db.prepare(`INSERT INTO hold_events (hold_id, event, notes, staff_id) VALUES (?, 'merged', ?, ?)`).run(id, `Moved from edition #${fromId} to #${intoId}`, staffId);
    audit(db, { staffId, action: 'edition.merged', entityType: 'edition', entityId: fromId,
      details: { into: intoId, reason, ...moved, cancelled_duplicate_holds: p.hold_conflicts.length, copy_codes: p.copies.map((c: any) => c.copy_code) } });
    return { ...moved, cancelled_duplicate_holds: p.hold_conflicts.length };
  }).immediate();
}
