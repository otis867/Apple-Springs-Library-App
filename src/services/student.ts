import crypto from 'crypto';
import { ageForGrade } from './ageRating.js';
import type { DB } from '../db/database.js';
import { audit } from './audit.js';
import bcrypt from 'bcryptjs';
import { checkPortalCode } from './cards.js';
import { getSetting } from './settings.js';
import { placeHold, cancelHold } from './holds.js';
import { AppError, badRequest, notFound } from '../lib/errors.js';
import { today } from '../lib/dates.js';

/**
 * Student accounts (off until the school turns them on). A student sees only their own books, holds and
 * history, can place holds, and can review books they have borrowed. Reviews appear publicly only after
 * staff approval and never with the student's name.
 */
export const STUDENT_SESSION_HOURS = 8;
/** Shared computers: signed out after this long without activity. */
export const STUDENT_IDLE_MINUTES = 15;
const MAX_FAILS = 5, LOCK_MINUTES = 15;
const sha = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

export const portalOn = (db: DB) => getSetting(db, 'student_portal_enabled', 'false') === 'true';
export const reviewsOn = (db: DB) => portalOn(db) && getSetting(db, 'student_reviews_enabled', 'false') === 'true';
const requirePortal = (db: DB) => { if (!portalOn(db)) throw new AppError(404, 'portal_off', 'Student accounts are not turned on at this library.'); };

export function createStudentSession(db: DB, borrowerId: number, method: 'code' | 'google', ip: string | null) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare(`INSERT INTO student_sessions (id, borrower_id, method, expires_at, ip_address) VALUES (?, ?, ?, ?, ?)`)
    .run(sha(token), borrowerId, method, new Date(Date.now() + STUDENT_SESSION_HOURS * 3600_000).toISOString(), ip);
  return token;
}

/**
 * The student's password: either the starting password printed on their library card (stored like the old card codes,
 * not case-sensitive) or one they chose themselves (stored like staff passwords).
 */
function passwordMatches(pw: string, stored: string | null) {
  if (stored?.startsWith('$2')) return bcrypt.compareSync(pw, stored);
  return checkPortalCode(pw, stored);
}
const DUMMY = bcrypt.hashSync('not-a-real-password', 10);

/** Sign in with the username staff gave the student and their password. */
export function studentLogin(db: DB, username: unknown, password: unknown, ip: string | null) {
  requirePortal(db);
  const generic = () => new AppError(401, 'bad_login', 'That username and password don’t match.', 'Check your library card, or ask the librarian.');
  const pw = String(password ?? '');
  const b = db.prepare(`SELECT id, status, portal_code_hash, portal_failed, portal_locked_until FROM borrowers WHERE student_username = ? COLLATE NOCASE`)
    .get(String(username ?? '').trim()) as any;
  if (!b || b.status !== 'active' || !b.portal_code_hash) { bcrypt.compareSync(pw, DUMMY); throw generic(); }   // same time either way: usernames can't be probed
  if (b.portal_locked_until && b.portal_locked_until > new Date().toISOString())
    throw new AppError(429, 'locked', 'Too many wrong passwords. Try again in a few minutes, or ask the librarian.');
  if (!passwordMatches(pw, b.portal_code_hash)) {
    const fails = b.portal_failed + 1;
    db.prepare('UPDATE borrowers SET portal_failed = ?, portal_locked_until = ? WHERE id = ?')
      .run(fails >= MAX_FAILS ? 0 : fails, fails >= MAX_FAILS ? new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString() : null, b.id);
    if (fails >= MAX_FAILS) audit(db, { staffId: null, action: 'student.portal_locked', entityType: 'borrower', entityId: b.id, ip });
    throw generic();
  }
  db.prepare('UPDATE borrowers SET portal_failed = 0, portal_locked_until = NULL WHERE id = ?').run(b.id);
  return createStudentSession(db, b.id, 'code', ip);
}

/** A signed-in student changes their password (at least 6 characters). Other devices are signed out. */
export function changeStudentPassword(db: DB, borrowerId: number, current: unknown, next: unknown, keepToken: string) {
  requirePortal(db);
  const b = db.prepare('SELECT portal_code_hash FROM borrowers WHERE id = ?').get(borrowerId) as any;
  if (!b || !passwordMatches(String(current ?? ''), b.portal_code_hash)) throw badRequest('Your current password is not right.');
  const pw = String(next ?? '');
  if (pw.length < 6) throw badRequest('Choose a password with at least 6 characters.');
  if (pw.length > 100) throw badRequest('That password is too long.');
  db.prepare('UPDATE borrowers SET portal_code_hash = ?, portal_failed = 0, portal_locked_until = NULL WHERE id = ?').run(bcrypt.hashSync(pw, 10), borrowerId);
  db.prepare('DELETE FROM student_sessions WHERE borrower_id = ? AND id <> ?').run(borrowerId, sha(keepToken));
  audit(db, { staffId: null, action: 'student.password_changed', entityType: 'borrower', entityId: borrowerId });
  return { ok: true };
}

/** Google sign-in for students: the verified school email must be on an active borrower record. */
export function studentFromGoogleEmail(db: DB, email: string, ip: string | null) {
  requirePortal(db);
  const b = db.prepare(`SELECT id FROM borrowers WHERE student_email = ? COLLATE NOCASE AND status = 'active'`).get(email) as any;
  if (!b) throw new AppError(403, 'no_student', 'Your school account isn’t linked to a library card yet. Ask the librarian.');
  return createStudentSession(db, b.id, 'google', ip);
}

export function studentFromToken(db: DB, token: string | undefined, now = new Date()): { id: number; first_name: string; grade: string | null } | null {
  if (!token || !portalOn(db)) return null;
  const id = sha(token), at = now.toISOString();
  const idleSince = new Date(now.getTime() - STUDENT_IDLE_MINUTES * 60_000).toISOString();
  const s = db.prepare(`SELECT b.id, b.first_name, b.grade, coalesce(s.last_seen_at, s.created_at) seen FROM student_sessions s JOIN borrowers b ON b.id = s.borrower_id
      WHERE s.id = ? AND s.expires_at > ? AND b.status = 'active'`).get(id, at) as any;
  if (!s) return null;
  // Left alone for 15 minutes (e.g. walked away from a shared Chromebook): signed out.
  if (s.seen < idleSince) { db.prepare('DELETE FROM student_sessions WHERE id = ?').run(id); return null; }
  db.prepare('UPDATE student_sessions SET last_seen_at = ? WHERE id = ?').run(at, id);
  return { id: s.id, first_name: s.first_name, grade: s.grade };
}
export function studentLogout(db: DB, token: string) { db.prepare('DELETE FROM student_sessions WHERE id = ?').run(sha(token)); }

/** The student's own page: what they have, what's waiting, what they've read. */
export function myAccount(db: DB, borrowerId: number, now = new Date()) {
  const t = today(now);
  const b = db.prepare('SELECT first_name, library_id, grade FROM borrowers WHERE id = ?').get(borrowerId) as any;
  return {
    first_name: b.first_name, library_id: b.library_id, grade: b.grade ?? null, age: ageForGrade(b.grade), reviews_enabled: reviewsOn(db), max_holds: Number(getSetting(db, 'student_max_holds', '3')),
    loans: db.prepare(`SELECT e.id edition_id, e.title, e.authors, l.due_date, (l.due_date < ?) overdue FROM loans l JOIN copies c ON c.id = l.copy_id
        JOIN editions e ON e.id = c.edition_id AND e.erased = 0 WHERE l.borrower_id = ? AND l.status = 'active' ORDER BY l.due_date`).all(t, borrowerId),
    holds: (db.prepare(`SELECT h.id, h.edition_id, e.title, h.status, h.pickup_deadline, h.placed_at FROM holds h JOIN editions e ON e.id = h.edition_id
        WHERE h.borrower_id = ? AND h.status IN ('waiting', 'ready') ORDER BY h.placed_at`).all(borrowerId) as any[]).map(h => ({ ...h,
        position: h.status === 'waiting' ? (db.prepare(`SELECT COUNT(*) n FROM holds WHERE edition_id = ? AND status = 'waiting' AND (placed_at < ? OR (placed_at = ? AND id <= ?))`)
          .get(h.edition_id, h.placed_at, h.placed_at, h.id) as any).n : null, placed_at: undefined })),
    history: db.prepare(`SELECT e.id edition_id, e.title, e.authors, MAX(l.checkout_date) last_borrowed,
        (SELECT rating FROM reviews r WHERE r.edition_id = e.id AND r.borrower_id = ?) my_rating,
        (SELECT status FROM reviews r WHERE r.edition_id = e.id AND r.borrower_id = ?) my_review_status
        FROM loans l JOIN copies c ON c.id = l.copy_id JOIN editions e ON e.id = c.edition_id AND e.erased = 0
        WHERE l.borrower_id = ? GROUP BY e.id ORDER BY last_borrowed DESC LIMIT 100`).all(borrowerId, borrowerId, borrowerId),
  };
}

export function studentPlaceHold(db: DB, borrowerId: number, editionId: number) {
  requirePortal(db);
  if (!db.prepare('SELECT 1 FROM editions WHERE id = ? AND is_public = 1 AND is_archived = 0').get(editionId)) throw notFound('Book');
  const max = Number(getSetting(db, 'student_max_holds', '3'));
  const n = (db.prepare(`SELECT COUNT(*) n FROM holds WHERE borrower_id = ? AND status IN ('waiting', 'ready')`).get(borrowerId) as any).n;
  if (n >= max) throw new AppError(409, 'hold_limit', `You can have ${max} hold(s) at a time.`, 'Cancel one first, or pick up a book that is ready.');
  if (db.prepare(`SELECT 1 FROM copies WHERE edition_id = ? AND status = 'available'`).get(editionId))
    throw new AppError(409, 'on_shelf', 'This book is on the shelf right now — come and get it!');
  const r = placeHold(db, null, editionId, borrowerId);
  return { ok: true, position: r.position };
}

export function studentCancelHold(db: DB, borrowerId: number, holdId: number) {
  requirePortal(db);
  if (!db.prepare('SELECT 1 FROM holds WHERE id = ? AND borrower_id = ?').get(holdId, borrowerId)) throw notFound('Hold');
  cancelHold(db, null, holdId, 'Cancelled by the student');
  return { ok: true };
}

/** A review of a book the student has borrowed. Editing sends it back for approval. */
export function saveReview(db: DB, borrowerId: number, editionId: number, rating: unknown, body: unknown) {
  if (!reviewsOn(db)) throw new AppError(404, 'reviews_off', 'Book reviews are not turned on at this library.');
  const r = Number(rating);
  if (!Number.isInteger(r) || r < 1 || r > 5) throw badRequest('Choose 1 to 5 stars.');
  const text = String(body ?? '').trim().replace(/\s+\n/g, '\n').slice(0, 1000) || null;
  if (!db.prepare(`SELECT 1 FROM loans l JOIN copies c ON c.id = l.copy_id WHERE l.borrower_id = ? AND c.edition_id = ?`).get(borrowerId, editionId))
    throw new AppError(403, 'not_borrowed', 'You can review books you have borrowed.');
  db.prepare(`INSERT INTO reviews (edition_id, borrower_id, rating, body) VALUES (?, ?, ?, ?)
      ON CONFLICT (edition_id, borrower_id) DO UPDATE SET rating = excluded.rating, body = excluded.body, status = 'pending',
      created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), decided_by = NULL, decided_at = NULL`).run(editionId, borrowerId, r, text);
  return { ok: true, status: 'pending' };
}

export function deleteMyReview(db: DB, borrowerId: number, editionId: number) {
  db.prepare('DELETE FROM reviews WHERE edition_id = ? AND borrower_id = ?').run(editionId, borrowerId);
  return { ok: true };
}

// ---- staff side
export function reviewQueue(db: DB, status = 'pending') {
  if (!['pending', 'approved', 'rejected'].includes(status)) throw badRequest('Unknown status.');
  return db.prepare(`SELECT r.id, r.rating, r.body, r.status, r.created_at, e.id edition_id, e.title, b.id borrower_id, b.first_name, b.last_name, b.grade
      FROM reviews r JOIN editions e ON e.id = r.edition_id JOIN borrowers b ON b.id = r.borrower_id WHERE r.status = ? ORDER BY r.created_at ${status === 'pending' ? 'ASC' : 'DESC'} LIMIT 200`).all(status);
}
export function decideReview(db: DB, staffId: number, id: number, approve: boolean) {
  const r = db.prepare(`UPDATE reviews SET status = ?, decided_by = ?, decided_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`).run(approve ? 'approved' : 'rejected', staffId, id);
  if (!r.changes) throw notFound('Review');
  audit(db, { staffId, action: approve ? 'review.approved' : 'review.rejected', entityType: 'review', entityId: id });
  return { ok: true };
}

/** Approved reviews for the public catalog: the student's grade only, never a name. */
export function publicReviews(db: DB, editionId: number) {
  if (!reviewsOn(db)) return { average: null, count: 0, reviews: [] };
  const rows = db.prepare(`SELECT r.rating, r.body, b.grade, substr(r.decided_at, 1, 10) date FROM reviews r JOIN borrowers b ON b.id = r.borrower_id
      WHERE r.edition_id = ? AND r.status = 'approved' ORDER BY r.decided_at DESC LIMIT 50`).all(editionId) as any[];
  const avg = rows.length ? Math.round(rows.reduce((s, r) => s + r.rating, 0) / rows.length * 10) / 10 : null;
  return { average: avg, count: rows.length, reviews: rows.map(r => ({ rating: r.rating, body: r.body, date: r.date, who: r.grade ? `A student in grade ${r.grade}` : 'A student' })) };
}
