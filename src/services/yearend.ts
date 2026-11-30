import type { DB } from '../db/database.js';
import { audit } from './audit.js';
import { badRequest } from '../lib/errors.js';

/** End-of-year tools: archive a grade that has left, and move everyone else up a grade. */

function groupWhere(f: { grade?: string }) {
  const where = [`b.status = 'active'`], args: unknown[] = [];
  if (f.grade) { where.push('b.grade = ?'); args.push(String(f.grade)); }
  if (args.length === 0) throw badRequest('Choose a grade.');
  return { sql: where.join(' AND '), args };
}

/** Who would be archived, and who still has books out or money owed (shown before anything changes). */
export function archivePreview(db: DB, f: { grade?: string }) {
  const w = groupWhere(f);
  const rows = db.prepare(`SELECT b.id, b.library_id, b.first_name, b.last_name, b.grade,
      (SELECT COUNT(*) FROM loans l WHERE l.borrower_id = b.id AND l.status = 'active') active_loans,
      (SELECT COALESCE(SUM(amount_cents), 0) FROM ledger_entries le WHERE le.borrower_id = b.id) balance_cents
      FROM borrowers b WHERE ${w.sql} ORDER BY b.last_name COLLATE NOCASE, b.first_name COLLATE NOCASE`).all(...w.args) as any[];
  return { count: rows.length, with_books_out: rows.filter(r => r.active_loans > 0).length, with_balance: rows.filter(r => r.balance_cents > 0).length, borrowers: rows };
}

/** Archive a whole group in one step. Borrowers with books still out are skipped unless staff chose to include them. */
export function bulkArchive(db: DB, staffId: number, f: { grade?: string; reason?: string; include_with_loans?: boolean }) {
  const reason = String(f.reason ?? '').trim();
  if (!reason) throw badRequest('Please give a reason (for example “Moved to the middle school, May 2027”).');
  const p = archivePreview(db, f);
  const chosen = p.borrowers.filter(b => f.include_with_loans || b.active_loans === 0);
  const stamp = new Date().toISOString();
  db.transaction(() => {
    const upd = db.prepare(`UPDATE borrowers SET status = 'archived', archived_at = ?, archive_reason = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND status = 'active'`);
    for (const b of chosen) upd.run(stamp, reason, b.id);
    db.prepare(`DELETE FROM student_sessions WHERE borrower_id IN (${chosen.map(() => '?').join(',') || 'NULL'})`).run(...chosen.map(b => b.id));
    audit(db, { staffId, action: 'borrower.bulk_archived', entityType: 'borrower', entityId: null,
      details: { grade: f.grade ?? null, count: chosen.length, skipped_with_loans: p.borrowers.length - chosen.length, reason } });
  }).immediate();
  return { archived: chosen.length, skipped_with_loans: p.borrowers.length - chosen.length };
}

const GRADE_ORDER = ['PK', 'K', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'];
/** What staff type in “Becomes” for the class that is leaving. */
export const GRADUATED = 'Graduated';
const isGraduated = (v: string) => /^graduated?$/i.test(v.trim());
/** Suggested next grade: PK→K→1→…→12, and 12 → “Graduated”. Unknown grades get no suggestion (left unchanged). */
export function nextGrade(g: string | null): string | null {
  if (!g) return null;
  const norm = g.trim().toUpperCase().replace(/^PRE-?K$/, 'PK').replace(/^KG$/, 'K').replace(/^0+(\d)/, '$1');
  const i = GRADE_ORDER.indexOf(norm);
  if (norm === '12') return GRADUATED;
  return i >= 0 && i < GRADE_ORDER.length - 1 ? GRADE_ORDER[i + 1] : null;
}
/** The class year for students graduating now: this year until September, after that next year. */
export const classYear = (now = new Date()) => String(now.getMonth() >= 9 ? now.getFullYear() + 1 : now.getFullYear());

/**
 * Graduates who have given back their last book are archived (their class year stays, so they show under Graduates).
 * Runs after every return, after the year-end step, and when the library starts.
 */
export function archiveFinishedGraduates(db: DB, staffId: number | null = null) {
  const done = db.prepare(`SELECT id, library_id, graduated_class FROM borrowers b WHERE graduated_class IS NOT NULL AND status = 'active'
      AND NOT EXISTS (SELECT 1 FROM loans l WHERE l.borrower_id = b.id AND l.status = 'active')`).all() as any[];
  if (!done.length) return { archived: 0 };
  const stamp = new Date().toISOString();
  const run = () => {
    const upd = db.prepare(`UPDATE borrowers SET status = 'archived', archived_at = ?, archive_reason = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`);
    for (const b of done) {
      upd.run(stamp, `Graduated — Class of ${b.graduated_class}`, b.id);
      db.prepare('DELETE FROM student_sessions WHERE borrower_id = ?').run(b.id);
      audit(db, { staffId, action: 'borrower.graduated_archived', entityType: 'borrower', entityId: b.library_id, details: { class: b.graduated_class } });
    }
  };
  if (db.inTransaction) run(); else db.transaction(run).immediate();
  return { archived: done.length };
}

export function promotionPreview(db: DB) {
  const rows = db.prepare(`SELECT grade, COUNT(*) n FROM borrowers WHERE status = 'active' AND grade IS NOT NULL AND graduated_class IS NULL AND staff_account_id IS NULL GROUP BY grade`).all() as { grade: string; n: number }[];
  const idx = (g: string) => { const i = GRADE_ORDER.indexOf(g.toUpperCase()); return i < 0 ? 99 : i; };
  return rows.sort((a, b) => idx(a.grade) - idx(b.grade) || a.grade.localeCompare(b.grade)).map(r => ({ grade: r.grade, count: r.n, suggested: nextGrade(r.grade) }));
}

/**
 * Move grades up all at once (old values are read before any change, so 3→4 and 4→5 don't collide). A grade set to
 * “Graduated” is the graduating class: they keep their last grade, are marked with this year's class, and are archived
 * — those with books still out stay active (so the books can be collected) and are archived when the last one is back.
 */
export function promoteGrades(db: DB, staffId: number, map: Record<string, string>, now = new Date()) {
  const pairs = Object.entries(map ?? {}).map(([from, to]) => [String(from), String(to ?? '').trim()] as const).filter(([from, to]) => to && to !== from);
  if (!pairs.length) throw badRequest('Nothing to change: enter a new grade for at least one grade.');
  if (pairs.some(([, to]) => to.length > 20)) throw badRequest('Grade names must be 20 characters or fewer.');
  const cls = classYear(now);
  let changed = 0, graduated = 0, archived = 0, still_have_books = 0;
  db.transaction(() => {
    const ids = new Map(pairs.map(([from]) => [from, (db.prepare(`SELECT id FROM borrowers WHERE status = 'active' AND grade = ? AND graduated_class IS NULL`).all(from) as { id: number }[]).map(r => r.id)]));
    const upd = db.prepare(`UPDATE borrowers SET grade = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`);
    const grad = db.prepare(`UPDATE borrowers SET graduated_class = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`);
    for (const [from, to] of pairs) for (const id of ids.get(from)!) {
      if (isGraduated(to)) { grad.run(cls, id); graduated++; } else { upd.run(to, id); changed++; }
    }
    archived = archiveFinishedGraduates(db, staffId).archived;
    still_have_books = graduated - archived;
    audit(db, { staffId, action: 'borrower.grades_promoted', entityType: 'borrower', entityId: null,
      details: { map: Object.fromEntries(pairs), changed, graduated, class: graduated ? cls : null, still_have_books } });
  }).immediate();
  return { changed, graduated, archived, still_have_books, class: cls };
}
