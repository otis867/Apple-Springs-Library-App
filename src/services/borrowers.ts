import type { DB } from '../db/database.js';
import { audit } from './audit.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { today } from '../lib/dates.js';

export interface BorrowerInput {
  first_name?: string; last_name?: string; school_id?: string | null; grade?: string | null;
  category_id?: number; student_email?: string | null; student_username?: string | null;
}

export function nextLibraryId(db: DB): string {
  const { v } = db.prepare(`UPDATE id_sequences SET next_value = next_value + 1 WHERE name = 'borrower' RETURNING next_value - 1 AS v`).get() as { v: number };
  return 'STU' + String(v).padStart(5, '0');
}

/** A library ID as scanned or typed. Cards printed before IDs changed say B000012: that is STU00012 now. */
export function normalizeLibraryId(raw: unknown): string {
  const v = String(raw ?? '').trim().toUpperCase();
  const old = v.match(/^B(\d{6})$/);
  return old ? 'STU' + String(Number(old[1])).padStart(5, '0') : v;
}

/** Usernames for student sign-in: 3–40 letters, numbers, dots, dashes or underscores; not case-sensitive. */
export function cleanUsername(raw: unknown): string | null {
  const v = String(raw ?? '').trim().toLowerCase();
  if (!v) return null;
  if (!/^[a-z0-9._-]{3,40}$/.test(v)) throw badRequest('A username needs 3–40 letters or numbers (dots, dashes and underscores are fine; no spaces).');
  return v;
}

function clean(input: BorrowerInput, partial: boolean) {
  const out: Record<string, unknown> = {};
  // Kept for each student: name, school ID, grade, category, school email (used for everything) and username.
  for (const k of ['first_name', 'last_name', 'school_id', 'grade', 'student_email'] as const) {
    if (k in input) { const v = input[k]; out[k] = v == null || String(v).trim() === '' ? null : String(v).trim(); }
  }
  if (out.student_email) out.student_email = String(out.student_email).toLowerCase();
  if ('student_username' in input) out.student_username = cleanUsername(input.student_username);
  if (out.student_email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(out.student_email))) throw badRequest('That school email does not look valid.');
  if ('category_id' in input) out.category_id = Number(input.category_id);
  if (!partial || 'first_name' in out) if (!out.first_name) throw badRequest('First name is required.');
  if (!partial || 'last_name' in out) if (!out.last_name) throw badRequest('Last name is required.');
  // (Students are added as students: the category comes from the default when it isn't given.)
  return out;
}

/** The “Students” category (the first active category if it was renamed). */
export function studentCategoryId(db: DB): number {
  const c = (db.prepare(`SELECT id FROM borrower_categories WHERE name = 'Students' COLLATE NOCASE AND is_active = 1`).get()
    ?? db.prepare(`SELECT id FROM borrower_categories WHERE is_active = 1 AND name <> 'Staff' COLLATE NOCASE ORDER BY id`).get()
    ?? db.prepare(`SELECT id FROM borrower_categories WHERE is_active = 1 ORDER BY id`).get()) as any;
  if (!c) throw badRequest('There is no active borrowing category. An administrator can add one in Settings.');
  return c.id;
}

export function createBorrower(db: DB, staffId: number, input: BorrowerInput, auditAction = 'borrower.created') {
  const data = clean(input, false);
  if (!data.category_id) data.category_id = studentCategoryId(db);
  if (!db.prepare('SELECT 1 FROM borrower_categories WHERE id = ? AND is_active = 1').get(data.category_id)) throw badRequest('Unknown student category.');
  if (data.school_id && db.prepare('SELECT 1 FROM borrowers WHERE school_id = ?').get(data.school_id))
    throw conflict('duplicate_school_id', 'A student with that school ID already exists.', 'Search for the existing record (include archived).');
  if (data.student_username && db.prepare('SELECT 1 FROM borrowers WHERE student_username = ? COLLATE NOCASE').get(data.student_username))
    throw conflict('duplicate_username', `The username “${data.student_username}” is already taken. Choose another one.`);
  const run = () => {
    const lib = nextLibraryId(db);
    const cols = Object.keys(data);
    const r = db.prepare(`INSERT INTO borrowers (library_id, ${cols.join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})`).run(lib, ...cols.map(c => data[c]));
    audit(db, { staffId, action: auditAction, entityType: 'borrower', entityId: lib });
    return { id: Number(r.lastInsertRowid), library_id: lib };
  };
  return db.inTransaction ? run() : db.transaction(run).immediate();
}

export function updateBorrower(db: DB, staffId: number, id: number, input: BorrowerInput, reason?: string) {
  const data = clean(input, true);
  const cur = db.prepare('SELECT * FROM borrowers WHERE id = ?').get(id) as any;
  if (!cur) throw notFound('Student');
  const changed = Object.keys(data).filter(k => data[k] !== cur[k]);
  if (!changed.length) return;
  if (data.school_id && db.prepare('SELECT 1 FROM borrowers WHERE school_id = ? AND id <> ?').get(data.school_id, id))
    throw conflict('duplicate_school_id', 'Another student already has that school ID.');
  if (data.student_email && db.prepare('SELECT 1 FROM borrowers WHERE student_email = ? COLLATE NOCASE AND id <> ?').get(data.student_email, id))
    throw conflict('duplicate_student_email', 'Another student already has that student email.');
  if (data.student_username && db.prepare('SELECT 1 FROM borrowers WHERE student_username = ? COLLATE NOCASE AND id <> ?').get(data.student_username, id))
    throw conflict('duplicate_username', `The username “${data.student_username}” is already taken. Choose another one.`);
  db.transaction(() => {
    db.prepare(`UPDATE borrowers SET ${changed.map(c => `${c} = ?`).join(', ')}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`)
      .run(...changed.map(c => data[c]), id);
    // Field names only — not values — keep student data out of the audit log.
    audit(db, { staffId, action: 'borrower.corrected', entityType: 'borrower', entityId: cur.library_id, details: { fields: changed, reason } });
  }).immediate();
}

export function setArchived(db: DB, staffId: number, id: number, archived: boolean, reason: string) {
  if (!reason?.trim()) throw badRequest('Please give a reason.');
  const cur = db.prepare('SELECT * FROM borrowers WHERE id = ?').get(id) as any;
  if (!cur) throw notFound('Student');
  if (archived === (cur.status === 'archived')) throw conflict('no_change', archived ? 'This student is already archived.' : 'This student is already active.');
  db.transaction(() => {
    // Restoring a graduate makes them a current student again (e.g. graduated by mistake).
    db.prepare(`UPDATE borrowers SET status = ?, archived_at = ?, archive_reason = ?, graduated_class = CASE WHEN ? THEN graduated_class ELSE NULL END,
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`)
      .run(archived ? 'archived' : 'active', archived ? new Date().toISOString() : null, archived ? reason : null, archived ? 1 : 0, id);
    audit(db, { staffId, action: archived ? 'borrower.archived' : 'borrower.restored', entityType: 'borrower', entityId: cur.library_id, details: { reason } });
  }).immediate();
}

/** Name search for staff. Shows only what is needed to tell similar names apart. */
export function searchBorrowers(db: DB, q: string, includeArchived = false, now = new Date()) {
  const terms = String(q ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 4);
  const where = [includeArchived ? '1=1' : "b.status = 'active'", 'b.staff_account_id IS NULL'], args: unknown[] = [];
  for (const t of terms) {
    where.push('(b.first_name LIKE ? OR b.last_name LIKE ? OR b.library_id = ? OR b.school_id = ? OR b.student_username = ? COLLATE NOCASE)');
    args.push(`${t}%`, `${t}%`, normalizeLibraryId(t), t, t);
  }
  return db.prepare(`SELECT b.id, b.library_id, b.first_name, b.last_name, b.grade, b.status, c.name category,
      (SELECT COUNT(*) FROM loans l WHERE l.borrower_id = b.id AND l.status = 'active') active_loans,
      (SELECT COUNT(*) FROM loans l WHERE l.borrower_id = b.id AND l.status = 'active' AND l.due_date < ?) overdue_loans
      FROM borrowers b JOIN borrower_categories c ON c.id = b.category_id WHERE ${where.join(' AND ')}
      ORDER BY b.last_name COLLATE NOCASE, b.first_name COLLATE NOCASE LIMIT 50`).all(today(now), ...args);
}

/**
 * The Students page: every student in a list (100 a page), narrowed as staff type. Each word must appear somewhere in
 * the name, library ID, username, school ID or school email (anywhere, not just at the start), so "ann" finds Joanna.
 */
export function listBorrowers(db: DB, opts: { q?: string; grade?: string; archived?: boolean; graduates?: boolean; class?: string; page?: number }, now = new Date()) {
  const PAGE = 100;
  const page = Math.max(1, Math.floor(Number(opts.page) || 1));
  // Current students (graduates who still owe a book are listed under Graduates), everyone incl. archived, or Graduates.
  const where = [opts.graduates ? 'b.graduated_class IS NOT NULL' : opts.archived ? '1=1' : "b.status = 'active' AND b.graduated_class IS NULL", 'b.staff_account_id IS NULL'], args: unknown[] = [];
  if (opts.graduates && opts.class) { where.push('b.graduated_class = ?'); args.push(String(opts.class)); }
  const like = (t: string) => `%${t.replace(/[\\%_]/g, m => '\\' + m)}%`;
  for (const t of String(opts.q ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 6)) {
    where.push(`(b.first_name LIKE ? ESCAPE '\\' OR b.last_name LIKE ? ESCAPE '\\' OR b.library_id LIKE ? ESCAPE '\\' OR b.library_id = ?
      OR b.student_username LIKE ? ESCAPE '\\' OR b.school_id LIKE ? ESCAPE '\\' OR b.student_email LIKE ? ESCAPE '\\')`);
    const l = like(t); args.push(l, l, l, normalizeLibraryId(t), l, l, l);
  }
  if (opts.grade === '-') where.push(`(b.grade IS NULL OR b.grade = '')`);
  else if (opts.grade) { where.push('b.grade = ?'); args.push(String(opts.grade)); }
  const w = where.join(' AND ');
  const total = (db.prepare(`SELECT COUNT(*) n FROM borrowers b WHERE ${w}`).get(...args) as any).n;
  const rows = db.prepare(`SELECT b.id, b.library_id, b.first_name, b.last_name, b.grade, b.status, b.student_username, b.student_email, b.graduated_class, c.name category,
      (SELECT COUNT(*) FROM loans l WHERE l.borrower_id = b.id AND l.status = 'active') active_loans,
      (SELECT COUNT(*) FROM loans l WHERE l.borrower_id = b.id AND l.status = 'active' AND l.due_date < ?) overdue_loans
      FROM borrowers b JOIN borrower_categories c ON c.id = b.category_id WHERE ${w}
      ORDER BY b.last_name COLLATE NOCASE, b.first_name COLLATE NOCASE, b.id LIMIT ? OFFSET ?`).all(today(now), ...args, PAGE, (page - 1) * PAGE);
  const grades = db.prepare(`SELECT DISTINCT grade FROM borrowers WHERE grade IS NOT NULL AND grade <> '' AND staff_account_id IS NULL`).pluck().all() as string[];
  const rank = (g: string) => /^(pre-?k|pk)$/i.test(g) ? -2 : /^k/i.test(g) ? -1 : /^\d+$/.test(g) ? Number(g) : 100;
  grades.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const classes = db.prepare(`SELECT DISTINCT graduated_class FROM borrowers WHERE graduated_class IS NOT NULL ORDER BY graduated_class DESC`).pluck().all() as string[];
  return { rows, total, page, page_size: PAGE, grades, classes };
}

export function getBorrower(db: DB, id: number, now = new Date()) {
  const b = db.prepare(`SELECT b.*, c.name category, c.checkout_limit FROM borrowers b JOIN borrower_categories c ON c.id = b.category_id WHERE b.id = ?`).get(id) as any;
  if (!b) throw notFound('Student');
  b.has_portal_code = !!b.portal_code_hash; b.has_own_password = !!b.portal_code_hash?.startsWith('$2'); delete b.portal_code_hash;
  const t = today(now);
  b.loans = db.prepare(`SELECT l.id, l.status, l.checkout_date, l.due_date, l.original_due_date, l.renewal_count, l.effective_return_date,
      c.copy_code, e.title, e.id edition_id, (l.status = 'active' AND l.due_date < ?) is_overdue
      FROM loans l JOIN copies c ON c.id = l.copy_id JOIN editions e ON e.id = c.edition_id AND e.erased = 0
      WHERE l.borrower_id = ? ORDER BY l.status = 'active' DESC, l.id DESC LIMIT 100`).all(t, id);
  b.holds = db.prepare(`SELECT h.id, h.status, h.placed_at, h.pickup_deadline, e.title, c.copy_code assigned_copy
      FROM holds h JOIN editions e ON e.id = h.edition_id LEFT JOIN copies c ON c.id = h.assigned_copy_id
      WHERE h.borrower_id = ? ORDER BY h.id DESC LIMIT 50`).all(id);
  return b;
}

// ------------------------------------------------------------------ staff borrowing
/** Staff accounts for the checkout “Staff” tab, with how many books each has out. */
export function staffForCheckout(db: DB, now = new Date()) {
  return db.prepare(`SELECT a.id, a.display_name, a.username, r.name role, b.id borrower_id,
      (SELECT COUNT(*) FROM loans l WHERE l.borrower_id = b.id AND l.status = 'active') active_loans,
      (SELECT COUNT(*) FROM loans l WHERE l.borrower_id = b.id AND l.status = 'active' AND l.due_date < ?) overdue_loans
      FROM staff_accounts a JOIN roles r ON r.id = a.role_id LEFT JOIN borrowers b ON b.staff_account_id = a.id
      WHERE a.is_active = 1 ORDER BY a.display_name COLLATE NOCASE`).all(today(now));
}

/**
 * The borrowing record for a staff member (made the first time they borrow), in the “Staff” category so staff loan
 * rules apply. Its name follows the staff account's display name.
 */
export function borrowerForStaff(db: DB, actorId: number, staffAccountId: number) {
  const a = db.prepare('SELECT id, display_name, is_active FROM staff_accounts WHERE id = ?').get(staffAccountId) as any;
  if (!a || !a.is_active) throw notFound('Staff member');
  const parts = String(a.display_name).trim().split(/\s+/);
  const first = parts.length > 1 ? parts.slice(0, -1).join(' ') : parts[0], last = parts.length > 1 ? parts[parts.length - 1] : '(staff)';
  const cat = (db.prepare(`SELECT id FROM borrower_categories WHERE name = 'Staff' COLLATE NOCASE`).get() as any)?.id ?? studentCategoryId(db);
  return db.transaction(() => {
    const cur = db.prepare('SELECT id, first_name, last_name, status FROM borrowers WHERE staff_account_id = ?').get(a.id) as any;
    if (cur) {
      if (cur.first_name !== first || cur.last_name !== last || cur.status !== 'active')
        db.prepare(`UPDATE borrowers SET first_name = ?, last_name = ?, status = 'active', archived_at = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`).run(first, last, cur.id);
      return { id: cur.id as number };
    }
    const r = createBorrower(db, actorId, { first_name: first, last_name: last, category_id: cat } as BorrowerInput, 'borrower.staff_created');
    db.prepare('UPDATE borrowers SET staff_account_id = ? WHERE id = ?').run(a.id, r.id);
    return { id: r.id };
  }).immediate();
}
