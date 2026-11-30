import type { DB } from '../db/database.js';

export type CopyStatus = 'available' | 'checked_out' | 'damaged' | 'lost' | 'missing' | 'under_repair' | 'held_for_pickup' | 'withdrawn';

/** Statuses from which a copy may be checked out as an ordinary available item. */
export const CHECKOUTABLE: CopyStatus[] = ['available'];

/** Allowed transitions; anything else is a bug or needs a dedicated review workflow. */
const TRANSITIONS: Record<CopyStatus, CopyStatus[]> = {
  available:        ['checked_out', 'damaged', 'missing', 'lost', 'under_repair', 'held_for_pickup', 'withdrawn'],
  checked_out:      ['available', 'held_for_pickup', 'damaged', 'lost'],
  held_for_pickup:  ['checked_out', 'available', 'held_for_pickup', 'damaged', 'missing', 'lost'],
  damaged:          ['under_repair', 'available', 'held_for_pickup', 'lost', 'withdrawn'],
  under_repair:     ['available', 'held_for_pickup', 'damaged', 'withdrawn', 'lost'],
  missing:          ['available', 'lost', 'under_repair', 'withdrawn', 'damaged'],
  lost:             ['available', 'under_repair', 'withdrawn', 'damaged'],
  withdrawn:        [],
};

export function canTransition(from: CopyStatus, to: CopyStatus): boolean {
  return TRANSITIONS[from]?.includes(to) ?? false;
}

/** Change a copy's status inside the caller's transaction; records history. */
export function setCopyStatus(db: DB, copyId: number, to: CopyStatus, reason: string, staffId: number | null, expectedFrom?: CopyStatus[]) {
  const cur = db.prepare('SELECT status FROM copies WHERE id = ?').get(copyId) as { status: CopyStatus };
  if (expectedFrom && !expectedFrom.includes(cur.status)) throw new Error(`Copy status is ${cur.status}, expected ${expectedFrom.join('/')}`);
  if (!canTransition(cur.status, to)) throw new Error(`Invalid copy status change ${cur.status} → ${to}`);
  db.prepare(`UPDATE copies SET status = ?, version = version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`).run(to, copyId);
  db.prepare('INSERT INTO copy_status_history (copy_id, from_status, to_status, reason, staff_id) VALUES (?, ?, ?, ?, ?)').run(copyId, cur.status, to, reason, staffId);
}
