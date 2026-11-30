import type { DB } from '../db/database.js';
import { audit } from './audit.js';
import { getCalendar, getSetting } from './settings.js';
import { setCopyStatus } from './copyStatus.js';
import { addSchoolDays, today } from '../lib/dates.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';

const QUEUE_ORDER = 'COALESCE(h.queue_override, 1e18), h.placed_at, h.id';

export function holdQueue(db: DB, editionId: number) {
  return db.prepare(`SELECT h.*, b.library_id, b.first_name, b.last_name, c.copy_code assigned_copy
      FROM holds h JOIN borrowers b ON b.id = h.borrower_id LEFT JOIN copies c ON c.id = h.assigned_copy_id
      WHERE h.edition_id = ? AND h.status IN ('waiting', 'ready') ORDER BY h.status = 'ready' DESC, ${QUEUE_ORDER}`).all(editionId);
}

export function placeHold(db: DB, staffId: number | null, editionId: number, borrowerId: number, now = new Date()) {
  return db.transaction(() => {
    const b = db.prepare('SELECT status, library_id FROM borrowers WHERE id = ?').get(borrowerId) as any;
    if (!b) throw notFound('Student');
    if (b.status !== 'active') throw conflict('borrower_archived', 'This student is archived and cannot place holds.');
    if (!db.prepare('SELECT 1 FROM editions WHERE id = ? AND is_archived = 0').get(editionId)) throw notFound('Edition');
    if (db.prepare(`SELECT 1 FROM holds WHERE edition_id = ? AND borrower_id = ? AND status IN ('waiting','ready')`).get(editionId, borrowerId))
      throw conflict('duplicate_hold', 'This student already has an active hold on this title.');
    if (db.prepare(`SELECT 1 FROM loans l JOIN copies c ON c.id = l.copy_id WHERE l.status = 'active' AND l.borrower_id = ? AND c.edition_id = ?`).get(borrowerId, editionId))
      throw conflict('already_borrowed', 'This student already has this title checked out.');
    const r = db.prepare(`INSERT INTO holds (edition_id, borrower_id, placed_at, staff_id) VALUES (?, ?, ?, ?)`)
      .run(editionId, borrowerId, now.toISOString(), staffId);
    const id = Number(r.lastInsertRowid);
    db.prepare(`INSERT INTO hold_events (hold_id, event, staff_id) VALUES (?, 'placed', ?)`).run(id, staffId);
    audit(db, { staffId, action: 'hold.placed', entityType: 'hold', entityId: id, details: { edition_id: editionId, borrower: b.library_id } });
    const pos = (holdQueue(db, editionId) as any[]).filter(h => h.status === 'waiting').findIndex(h => h.id === id) + 1;
    return { id, position: pos };
  }).immediate();
}

/**
 * A copy has become free (returned, repaired, hold cancelled/expired). Assign it to the next waiting hold
 * for its edition, or make it available. Must run inside the caller's transaction.
 */
export function assignCopyOrRelease(db: DB, copyId: number, staffId: number | null, reason: string, now = new Date()) {
  const copy = db.prepare('SELECT id, edition_id FROM copies WHERE id = ?').get(copyId) as { id: number; edition_id: number };
  const next = db.prepare(`SELECT h.*, b.first_name, b.last_name, b.library_id FROM holds h JOIN borrowers b ON b.id = h.borrower_id
      WHERE h.edition_id = ? AND h.status = 'waiting' AND b.status = 'active' ORDER BY ${QUEUE_ORDER} LIMIT 1`).get(copy.edition_id) as any;
  if (!next) {
    setCopyStatus(db, copyId, 'available', reason, staffId);
    return { status: 'available' as const };
  }
  const t = today(now);
  const deadline = addSchoolDays(t, Number(getSetting(db, 'hold_pickup_school_days', '5')), getCalendar(db));
  db.prepare(`UPDATE holds SET status = 'ready', assigned_copy_id = ?, ready_date = ?, pickup_deadline = ? WHERE id = ? AND status = 'waiting'`)
    .run(copyId, t, deadline, next.id);
  setCopyStatus(db, copyId, 'held_for_pickup', `${reason}; held for hold #${next.id}`, staffId);
  db.prepare(`INSERT INTO hold_events (hold_id, event, notes, staff_id) VALUES (?, 'ready', ?, ?)`).run(next.id, `Copy assigned; pickup by ${deadline}`, staffId);
  audit(db, { staffId, action: 'hold.ready', entityType: 'hold', entityId: next.id, details: { copy_id: copyId, pickup_deadline: deadline } });
  return { status: 'held_for_pickup' as const, hold_id: next.id, pickup_deadline: deadline,
           borrower: { library_id: next.library_id, name: `${next.first_name} ${next.last_name}` } };
}

function closeHold(db: DB, staffId: number | null, holdId: number, status: 'cancelled' | 'expired', reason: string, now: Date) {
  const h = db.prepare('SELECT * FROM holds WHERE id = ?').get(holdId) as any;
  if (!h) throw notFound('Hold');
  if (!['waiting', 'ready'].includes(h.status)) throw conflict('hold_closed', `This hold is already ${h.status}.`);
  db.prepare(`UPDATE holds SET status = ?, closed_at = ?, closed_reason = ? WHERE id = ?`).run(status, now.toISOString(), reason, holdId);
  db.prepare(`INSERT INTO hold_events (hold_id, event, notes, staff_id) VALUES (?, ?, ?, ?)`).run(holdId, status, reason, staffId);
  audit(db, { staffId, action: `hold.${status}`, entityType: 'hold', entityId: holdId, details: { reason } });
  let copy: unknown = null;
  if (h.status === 'ready' && h.assigned_copy_id) copy = assignCopyOrRelease(db, h.assigned_copy_id, staffId, `Hold #${holdId} ${status}`, now);
  return { id: holdId, released_copy: copy };
}

export function cancelHold(db: DB, staffId: number | null, holdId: number, reason: string, now = new Date()) {
  if (!reason?.trim()) throw badRequest('Please give a reason for cancelling the hold.');
  return db.transaction(() => closeHold(db, staffId, holdId, 'cancelled', reason, now)).immediate();
}

/**
 * Expire ready holds whose pickup deadline has passed. Safe to run any number of times, including
 * after downtime: deadlines are fixed dates, so being offline never extends them.
 */
export function expireHolds(db: DB, now = new Date()) {
  const t = today(now);
  return db.transaction(() => {
    const due = db.prepare(`SELECT id FROM holds WHERE status = 'ready' AND pickup_deadline < ? ORDER BY pickup_deadline, id`).all(t) as { id: number }[];
    return due.map(h => closeHold(db, null, h.id, 'expired', 'Pickup deadline passed', now));
  }).immediate();
}

export function recordContactAttempt(db: DB, staffId: number, holdId: number, notes: string) {
  if (!db.prepare('SELECT 1 FROM holds WHERE id = ?').get(holdId)) throw notFound('Hold');
  db.prepare(`INSERT INTO hold_events (hold_id, event, notes, staff_id) VALUES (?, 'contact_attempt', ?, ?)`).run(holdId, String(notes ?? '').slice(0, 500), staffId);
}

/** Authorized queue correction: provide the full new order of waiting hold IDs. */
export function reorderQueue(db: DB, staffId: number, editionId: number, orderedIds: number[], reason: string) {
  if (!reason?.trim()) throw badRequest('Please give a reason for changing the queue order.');
  db.transaction(() => {
    const waiting = (db.prepare(`SELECT id FROM holds h WHERE edition_id = ? AND status = 'waiting' ORDER BY ${QUEUE_ORDER}`).all(editionId) as any[]).map(r => r.id);
    if (waiting.length !== orderedIds.length || !waiting.every(id => orderedIds.includes(id)))
      throw conflict('queue_changed', 'The hold queue changed while you were editing it.', 'Reload and try again.');
    orderedIds.forEach((id, i) => db.prepare('UPDATE holds SET queue_override = ? WHERE id = ?').run(i + 1, id));
    for (const id of orderedIds) db.prepare(`INSERT INTO hold_events (hold_id, event, notes, staff_id) VALUES (?, 'reordered', ?, ?)`).run(id, reason, staffId);
    audit(db, { staffId, action: 'hold.queue_reordered', entityType: 'edition', entityId: editionId, details: { before: waiting, after: orderedIds, reason } });
  }).immediate();
}

export function readyForPickup(db: DB, now = new Date()) {
  const t = today(now);
  return db.prepare(`SELECT h.id, h.ready_date, h.pickup_deadline, e.title, c.copy_code, b.id borrower_id, b.library_id, b.first_name, b.last_name, b.grade,
      (h.pickup_deadline < ?) is_expired,
      (SELECT COUNT(*) FROM hold_events he WHERE he.hold_id = h.id AND he.event = 'contact_attempt') contact_attempts
      FROM holds h JOIN editions e ON e.id = h.edition_id JOIN borrowers b ON b.id = h.borrower_id JOIN copies c ON c.id = h.assigned_copy_id
      WHERE h.status = 'ready' ORDER BY h.pickup_deadline, h.id`).all(t);
}
