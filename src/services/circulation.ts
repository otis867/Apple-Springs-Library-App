import type { DB } from '../db/database.js';
import { audit } from './audit.js';
import { isbnChecksumOk, editionIdsForIsbn, asStoreCode, editionIdsForStoreCode, stripIsbnAddOn, storeCodeNeedsAddOn } from './catalog.js';
import { feePerDayCents, getCalendar } from './settings.js';
import { setCopyStatus, type CopyStatus } from './copyStatus.js';
import { assignCopyOrRelease } from './holds.js';
import { archiveFinishedGraduates } from './yearend.js';
import { ageOf, ageForGrade, gradeName } from './ageRating.js';
import { postEntry, balanceCents, fmtMoney } from './ledger.js';
import { borrowerCheckoutProblems, calcDueDate, overdueDays, overdueFeeCents, renewalProblems, type CategoryPolicy } from './policy.js';
import { today, isValidDate } from '../lib/dates.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import type { StaffUser } from './auth.js';

const STATUS_HELP: Record<string, string> = {
  checked_out: 'This copy is already checked out. Process its return first if it is in your hands.',
  damaged: 'This copy is marked damaged. It must be repaired and cleared before it can circulate.',
  under_repair: 'This copy is under repair. Clear it as repaired before checking it out.',
  lost: 'This copy is declared lost. Use “Recover copy” after review if it has been found.',
  missing: 'This copy is marked missing. Use “Recover copy” after review if it has been found.',
  held_for_pickup: 'This copy is on the holds shelf for another student.',
  withdrawn: 'This copy has been withdrawn from the collection.',
};

export interface ItemCheck { copy_code: string; ok: boolean; problem?: string; store_unlinked?: string; title?: string; fulfills_hold?: number; scanned?: string; via_isbn?: boolean;
  age_check?: { rating: string; student_age: number; grade: string } }

/** A scanned value that is a valid ISBN (not a library copy ID) → normalized ISBN, else null. */
export function asIsbn(code: string): string | null {
  const digits = stripIsbnAddOn(String(code ?? '').toUpperCase().replace(/[^0-9X]/g, ''));
  if (!/^(\d{9}[\dX]|97[89]\d{10})$/.test(digits) || !isbnChecksumOk(digits)) return null;
  return digits;
}

const STORE_UNKNOWN = 'This store barcode (UPC) isn’t linked to a book yet. Scan the ISBN barcode (on many paperbacks it is inside the front cover) or the library label. To link it, open the book in the catalog → Edit → Store barcode.';
const STORE_NEEDS_ADDON = 'Several paperbacks share this store barcode. Scan again so the small barcode on its right is read too, or type the ISBN.';
/** A scanned ISBN or store barcode → the matching books, with how to describe the code in messages. Null for other codes. */
function booksForCode(db: DB, code: string): { eds: number[]; label: string; unknown: string; store?: string } | null {
  const isbn = asIsbn(code);
  if (isbn) return { eds: editionIdsForIsbn(db, isbn), label: `ISBN ${isbn}`, unknown: `No book with ISBN ${isbn} is in the catalog. Add it first (Add a book).` };
  const store = asStoreCode(code);
  if (store) {
    const eds = editionIdsForStoreCode(db, store);
    // Only the big barcode was read, but several paperbacks share it: never guess, and never link it on its own.
    if (!eds.length && storeCodeNeedsAddOn(db, store)) return { eds, label: `store barcode ${store}`, unknown: STORE_NEEDS_ADDON };
    return { eds, label: `store barcode ${store}`, unknown: STORE_UNKNOWN, store };
  }
  return null;
}

/** Validate a proposed checkout without changing anything. Used for batch review and inside the commit. */
export function validateCheckout(db: DB, borrowerId: number, codes: string[], now = new Date()) {
  const t = today(now);
  const b = db.prepare('SELECT * FROM borrowers WHERE id = ?').get(borrowerId) as any;
  if (!b) throw notFound('Student');
  const borrowerProblems: string[] = [];
  if (b.status !== 'active') borrowerProblems.push('This student is archived. An administrator must restore the record before checkout.');
  else if (b.graduated_class) borrowerProblems.push(`This student graduated (Class of ${b.graduated_class}). They can return books but not check out new ones.`);
  const policy = db.prepare('SELECT * FROM borrower_categories WHERE id = ?').get(b.category_id) as CategoryPolicy;
  const { active, overdue } = db.prepare(`SELECT COUNT(*) active, SUM(due_date < ?) overdue FROM loans WHERE borrower_id = ? AND status = 'active'`).get(t, borrowerId) as any;

  const seen = new Set<string>();
  const items: ItemCheck[] = codes.map(raw => {
    let code = String(raw ?? '').trim().toUpperCase();
    if (!code) return { copy_code: code, ok: false, problem: 'Empty copy ID.' };
    // Scanned the ISBN on the back cover instead of a library label: pick a copy of that book — the borrower's
    // ready hold if there is one, otherwise the first available copy not already in this checkout.
    const found = !db.prepare('SELECT 1 FROM copies WHERE copy_code = ?').get(code) ? booksForCode(db, code) : null;
    if (found) {
      const eds = found.eds;
      if (!eds.length) return { copy_code: code, scanned: code, ok: false, problem: found.unknown, ...(found.store ? { store_unlinked: found.store } : {}) };
      const inList = (cc: string) => seen.has(cc);
      const cands = db.prepare(`SELECT c.copy_code, c.status, e.title, h.borrower_id hold_borrower, h.id hold_id FROM copies c JOIN editions e ON e.id = c.edition_id AND e.erased = 0
          LEFT JOIN holds h ON h.assigned_copy_id = c.id AND h.status = 'ready'
          WHERE c.edition_id IN (${eds.map(() => '?').join(',')}) ORDER BY c.id`).all(...eds) as any[];
      const pick = cands.find(c => c.status === 'held_for_pickup' && c.hold_borrower === borrowerId && !inList(c.copy_code))
        ?? cands.find(c => c.status === 'available' && !inList(c.copy_code));
      if (!pick) {
        const title = cands[0]?.title ?? 'this book';
        const out = cands.filter(c => c.status === 'checked_out').length, held = cands.filter(c => c.status === 'held_for_pickup').length;
        return { copy_code: code, scanned: code, via_isbn: true, ok: false, title,
                 problem: cands.length ? `No copy of “${title}” is available (${cands.length} total: ${out} checked out${held ? `, ${held} on the holds shelf for others` : ''}). Place a hold instead.`
                   : `“${title}” has no physical copies yet. Add a copy on the book’s page.` };
      }
      code = pick.copy_code;
      seen.add(code);
      return pick.status === 'held_for_pickup' ? { copy_code: code, scanned: raw, via_isbn: true, ok: true, title: pick.title, fulfills_hold: pick.hold_id }
        : { copy_code: code, scanned: raw, via_isbn: true, ok: true, title: pick.title };
    }
    if (seen.has(code)) return { copy_code: code, ok: false, problem: 'Duplicate scan — this copy is already in the list.' };
    seen.add(code);
    const c = db.prepare(`SELECT c.*, e.title FROM copies c JOIN editions e ON e.id = c.edition_id AND e.erased = 0 WHERE c.copy_code = ?`).get(code) as any;
    if (!c) return { copy_code: code, ok: false, problem: `No copy with ID ${code} exists. Check the label or enter the ID manually.` };
    if (c.status === 'held_for_pickup') {
      const h = db.prepare(`SELECT id, borrower_id FROM holds WHERE assigned_copy_id = ? AND status = 'ready'`).get(c.id) as any;
      if (h && h.borrower_id === borrowerId) return { copy_code: code, ok: true, title: c.title, fulfills_hold: h.id };
      return { copy_code: code, ok: false, title: c.title, problem: STATUS_HELP.held_for_pickup };
    }
    if (c.status !== 'available') return { copy_code: code, ok: false, title: c.title, problem: STATUS_HELP[c.status] ?? `Copy status is ${c.status}.` };
    return { copy_code: code, ok: true, title: c.title };
  });
  borrowerProblems.push(...borrowerCheckoutProblems({ activeLoans: active, overdueLoans: overdue ?? 0, limit: policy.checkout_limit,
                                                      requested: items.filter(i => i.ok).length }));
  // Age check: a book rated above the student's age (from their grade) needs an “Are you sure?” before checkout.
  // Not for staff, or students without a grade.
  const studentAge = b.staff_account_id ? null : ageForGrade(b.grade);
  if (studentAge != null) for (const it of items) {
    if (!it.ok) continue;
    const e = db.prepare(`SELECT e.age_range FROM copies c JOIN editions e ON e.id = c.edition_id WHERE c.copy_code = ?`).get(it.copy_code) as any;
    const rating = ageOf(e?.age_range);
    if (rating != null && rating > studentAge) it.age_check = { rating: `${rating}+`, student_age: studentAge, grade: gradeName(b.grade) };
  }
  return { ok: !borrowerProblems.length && items.every(i => i.ok), borrower_problems: borrowerProblems, items, policy,
           active_loans: active, limit: policy.checkout_limit, student: `${b.first_name} ${b.last_name}` };
}

/**
 * Check out one or more copies atomically. Either every copy is checked out, or none are.
 * Runs in an IMMEDIATE transaction so concurrent workstations are serialized; the unique
 * active-loan index is a second line of defence against double checkout.
 */
export function checkout(db: DB, actor: StaffUser, borrowerId: number, codes: string[], now = new Date(), opts: { confirmAge?: boolean } = {}) {
  if (!Array.isArray(codes) || !codes.length) throw badRequest('Scan or enter at least one copy ID.');
  if (codes.length > 50) throw badRequest('Too many items in one checkout.');
  const run = () => {
    const v = validateCheckout(db, borrowerId, codes, now);
    if (!v.ok) throw new AppError(409, 'checkout_blocked', 'Checkout was not completed. Nothing was checked out.',
      'Fix the problems listed below, then try again.', { borrower_problems: v.borrower_problems, items: v.items });
    const older = v.items.filter(i => i.age_check);
    if (older.length && !opts.confirmAge) throw new AppError(409, 'age_check', `Are you sure? ${older.length === 1 ? 'This book is' : 'These books are'} rated older than ${v.student}.`,
      'Check with the student, then confirm to check it out anyway — or put it back.', { student: v.student, items: older.map(i => ({ copy_code: i.copy_code, title: i.title, ...i.age_check })) });
    for (const i of older) audit(db, { staffId: actor.id, action: 'loan.age_confirmed', entityType: 'copy', entityId: i.copy_code,
      details: { borrower_id: borrowerId, rating: i.age_check!.rating, grade: i.age_check!.grade } });
    const t = today(now);
    const p = v.policy;
    const due = calcDueDate(t, p.loan_days, p.loan_day_type, getCalendar(db));
    const fee = feePerDayCents(db);
    const snapshot = JSON.stringify({ category: p.name, loan_days: p.loan_days, loan_day_type: p.loan_day_type, max_renewals: p.max_renewals,
                                      renewal_days: p.renewal_days, checkout_limit: p.checkout_limit, fee_per_day_cents: fee });
    const loans = v.items.map(item => {
      const c = db.prepare('SELECT id, edition_id FROM copies WHERE copy_code = ?').get(item.copy_code) as any;
      const r = db.prepare(`INSERT INTO loans (copy_id, borrower_id, checked_out_at, checkout_date, original_due_date, due_date, policy_snapshot,
                            fee_per_day_cents, checkout_staff_id, hold_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(c.id, borrowerId, now.toISOString(), t, due, due, snapshot, fee, actor.id, item.fulfills_hold ?? null);
      setCopyStatus(db, c.id, 'checked_out', `Loan #${r.lastInsertRowid}`, actor.id);
      // Fulfil this borrower's hold on the title (the assigned one, or a waiting one satisfied by a shelf copy).
      const h = db.prepare(`SELECT id FROM holds WHERE edition_id = ? AND borrower_id = ? AND status IN ('ready','waiting') ORDER BY status = 'ready' DESC LIMIT 1`)
        .get(c.edition_id, borrowerId) as any;
      if (h) {
        db.prepare(`UPDATE holds SET status = 'fulfilled', closed_at = ?, closed_reason = 'Checked out', assigned_copy_id = ? WHERE id = ?`).run(now.toISOString(), c.id, h.id);
        db.prepare(`INSERT INTO hold_events (hold_id, event, staff_id) VALUES (?, 'fulfilled', ?)`).run(h.id, actor.id);
      }
      audit(db, { staffId: actor.id, action: 'loan.checkout', entityType: 'loan', entityId: Number(r.lastInsertRowid), details: { copy: item.copy_code } });
      return { loan_id: Number(r.lastInsertRowid), copy_code: item.copy_code, title: item.title, due_date: due, fulfilled_hold: h?.id ?? null, via_isbn: !!item.via_isbn };
    });
    return { loans, due_date: due };
  };
  return db.inTransaction ? run() : db.transaction(run).immediate();
}

export interface ReturnOptions { damaged?: boolean; damage_notes?: string; effective_date?: string }

export function returnCopy(db: DB, actor: StaffUser, code: string, opts: ReturnOptions = {}, now = new Date()) {
  const run = () => {
    let viaIsbn = false;
    const scanned = String(code ?? '').trim().toUpperCase();
    if (!db.prepare('SELECT 1 FROM copies WHERE copy_code = ?').get(scanned)) {
      const found = booksForCode(db, scanned);
      if (found) {
        // ISBN (or store barcode) instead of a library label: only return automatically when exactly one copy is out.
        const eds = found.eds;
        const out = eds.length ? db.prepare(`SELECT c.copy_code, e.title, l.due_date, b.first_name, b.last_name, b.library_id, b.grade
            FROM loans l JOIN copies c ON c.id = l.copy_id JOIN editions e ON e.id = c.edition_id AND e.erased = 0 JOIN borrowers b ON b.id = l.borrower_id
            WHERE l.status = 'active' AND c.edition_id IN (${eds.map(() => '?').join(',')}) ORDER BY l.due_date`).all(...eds) as any[] : [];
        if (!eds.length && found.store) throw new AppError(404, 'store_unlinked', 'This store barcode isn’t linked to a book yet.', 'Type the book’s ISBN once to link it.', { store_code: found.store });
        if (!eds.length && found.unknown === STORE_NEEDS_ADDON) throw new AppError(409, 'store_needs_addon', 'Several paperbacks share this store barcode.', 'Scan again so the small barcode on its right is read too, or type the ISBN.');
        if (!eds.length) throw new AppError(404, 'unknown_copy', found.label.startsWith('ISBN') ? `No book with ${found.label} is in the catalog.` : 'This store barcode isn’t linked to a book yet.',
          found.label.startsWith('ISBN') ? 'Check the book, or add it with “Add a book”.' : 'Scan the ISBN barcode (often inside the front cover) or the library label.');
        if (!out.length) throw new AppError(409, 'return_exception', 'No copy of this book is checked out.', 'No changes were made. Put the book aside for review if you are unsure where it belongs.');
        if (out.length > 1) throw new AppError(409, 'choose_loan', `${out.length} copies of “${out[0].title}” are checked out. Which student is returning it?`,
          'Choose the student below. (A printed library label on each copy avoids this question.)', { candidates: out.map(o => ({ copy_code: o.copy_code, title: o.title,
            borrower: `${o.last_name}, ${o.first_name}`, library_id: o.library_id, grade: o.grade, due_date: o.due_date })) });
        code = out[0].copy_code; viaIsbn = true;
      }
    }
    const c = db.prepare(`SELECT c.*, e.title FROM copies c JOIN editions e ON e.id = c.edition_id AND e.erased = 0 WHERE c.copy_code = ?`).get(String(code ?? '').trim()) as any;
    if (!c) throw new AppError(404, 'unknown_copy', `No copy with ID ${String(code ?? '').trim()} exists.`, 'Check the label. If the label is unreadable, look up the book in the catalog.');
    const loan = db.prepare(`SELECT l.*, b.first_name, b.last_name, b.library_id FROM loans l JOIN borrowers b ON b.id = l.borrower_id
                             WHERE l.copy_id = ? AND l.status = 'active'`).get(c.id) as any;
    if (!loan) {
      // Exception: never guess which loan to change.
      const last = db.prepare(`SELECT status, effective_return_date FROM loans WHERE copy_id = ? ORDER BY id DESC LIMIT 1`).get(c.id) as any;
      const why = last?.status === 'returned' ? `It was already returned on ${last.effective_return_date}.`
        : last?.status === 'lost' ? 'Its last loan was closed when the copy was declared lost. Use “Recover copy”.'
        : `Its current status is “${c.status.replace(/_/g, ' ')}”.`;
      throw new AppError(409, 'return_exception', `Copy ${c.copy_code} (${c.title}) is not checked out. ${why}`,
        'No changes were made. Put the book aside for review if you are unsure where it belongs.', { copy_status: c.status, title: c.title });
    }
    const t = today(now);
    let eff = t;
    if (opts.effective_date && opts.effective_date !== t) {
      if (!actor.permissions.has('charges.correct')) throw forbidden('charges.correct');
      if (!isValidDate(opts.effective_date) || opts.effective_date > t || opts.effective_date < loan.checkout_date)
        throw badRequest('Effective return date must be between the checkout date and today.');
      eff = opts.effective_date;
    }
    db.prepare(`UPDATE loans SET status = 'returned', returned_at = ?, effective_return_date = ?, return_staff_id = ? WHERE id = ? AND status = 'active'`)
      .run(now.toISOString(), eff, actor.id, loan.id);
    const days = overdueDays(loan.due_date, eff);
    const fee = overdueFeeCents(loan.due_date, eff, loan.fee_per_day_cents);
    if (fee > 0) postEntry(db, { borrower_id: loan.borrower_id, kind: 'overdue', amount_cents: fee, loan_id: loan.id, copy_id: c.id, staff_id: actor.id,
      calc_details: { due_date: loan.due_date, effective_return_date: eff, days_overdue: days, fee_per_day_cents: loan.fee_per_day_cents } });
    let placement: any;
    if (opts.damaged) {
      setCopyStatus(db, c.id, 'damaged', `Returned damaged (loan #${loan.id})`, actor.id);
      db.prepare(`UPDATE copies SET condition = 'damaged' WHERE id = ?`).run(c.id);
      db.prepare(`INSERT INTO condition_reports (copy_id, kind, condition, notes, loan_id, staff_id) VALUES (?, 'damage', 'damaged', ?, ?, ?)`)
        .run(c.id, opts.damage_notes?.slice(0, 1000) || null, loan.id, actor.id);
      placement = { status: 'damaged' };
    } else {
      placement = assignCopyOrRelease(db, c.id, actor.id, `Returned (loan #${loan.id})`, now);
    }
    audit(db, { staffId: actor.id, action: 'loan.return', entityType: 'loan', entityId: loan.id,
                details: { copy: c.copy_code, effective_return_date: eff, overdue_cents: fee, damaged: !!opts.damaged } });
    archiveFinishedGraduates(db, actor.id);          // a graduate's last book back: they're archived now
    return { loan_id: loan.id, copy_code: c.copy_code, title: c.title, via_isbn: viaIsbn, effective_return_date: eff, due_date: loan.due_date,
             days_overdue: days, overdue_charge_cents: fee, overdue_charge: fmtMoney(fee), placement,
             borrower: { library_id: loan.library_id, name: `${loan.first_name} ${loan.last_name}` } };
  };
  return db.inTransaction ? run() : db.transaction(run).immediate();
}

export function renewLoan(db: DB, actor: StaffUser, loanId: number, now = new Date()) {
  const run = () => {
    const l = db.prepare(`SELECT l.*, c.edition_id, c.copy_code FROM loans l JOIN copies c ON c.id = l.copy_id WHERE l.id = ?`).get(loanId) as any;
    if (!l) throw notFound('Loan');
    if (l.status !== 'active') throw conflict('not_active', 'This loan is not active.');
    const t = today(now);
    const pol = JSON.parse(l.policy_snapshot);
    const otherHolds = (db.prepare(`SELECT COUNT(*) n FROM holds WHERE edition_id = ? AND status IN ('waiting','ready') AND borrower_id <> ?`)
      .get(l.edition_id, l.borrower_id) as any).n;
    const problems = renewalProblems({ renewalCount: l.renewal_count, maxRenewals: pol.max_renewals, isOverdue: l.due_date < t, otherHolds });
    if (problems.length) throw new AppError(409, 'renewal_blocked', 'This loan cannot be renewed.', problems.join(' '), { problems });
    const base = l.due_date > t ? l.due_date : t;
    const newDue = calcDueDate(base, pol.renewal_days, pol.loan_day_type, getCalendar(db));
    // Conditional update guards against two simultaneous renewals.
    const r = db.prepare(`UPDATE loans SET due_date = ?, renewal_count = renewal_count + 1 WHERE id = ? AND status = 'active' AND renewal_count = ?`)
      .run(newDue, loanId, l.renewal_count);
    if (!r.changes) throw conflict('renewal_conflict', 'This loan changed while renewing.', 'Reload and try again.');
    db.prepare('INSERT INTO renewals (loan_id, old_due, new_due, staff_id) VALUES (?, ?, ?, ?)').run(loanId, l.due_date, newDue, actor.id);
    audit(db, { staffId: actor.id, action: 'loan.renewed', entityType: 'loan', entityId: loanId, details: { old_due: l.due_date, new_due: newDue } });
    return { loan_id: loanId, copy_code: l.copy_code, old_due: l.due_date, new_due: newDue };
  };
  return db.inTransaction ? run() : db.transaction(run).immediate();
}

/**
 * Authorized correction of a returned loan's effective return date. The original charge is kept;
 * the difference is posted as a linked correction entry.
 */
export function correctReturnDate(db: DB, actor: StaffUser, loanId: number, newDate: string, reason: string) {
  if (!reason?.trim()) throw badRequest('A reason is required.');
  return db.transaction(() => {
    const l = db.prepare('SELECT * FROM loans WHERE id = ?').get(loanId) as any;
    if (!l) throw notFound('Loan');
    if (l.status !== 'returned') throw conflict('not_returned', 'Only returned loans can have their return date corrected.');
    if (!isValidDate(newDate) || newDate < l.checkout_date) throw badRequest('Enter a valid date on or after the checkout date.');
    const oldFee = overdueFeeCents(l.due_date, l.effective_return_date, l.fee_per_day_cents);
    const newFee = overdueFeeCents(l.due_date, newDate, l.fee_per_day_cents);
    db.prepare('UPDATE loans SET effective_return_date = ? WHERE id = ?').run(newDate, loanId);
    let entry: number | null = null;
    if (newFee !== oldFee) {
      const charge = db.prepare(`SELECT id FROM ledger_entries WHERE loan_id = ? AND kind = 'overdue'`).get(loanId) as any;
      if (charge) entry = postEntry(db, { borrower_id: l.borrower_id, kind: 'correction', amount_cents: newFee - oldFee, loan_id: loanId, related_entry_id: charge.id,
        reason, staff_id: actor.id, calc_details: { old_return_date: l.effective_return_date, new_return_date: newDate, old_fee: oldFee, new_fee: newFee } });
      else entry = postEntry(db, { borrower_id: l.borrower_id, kind: 'overdue', amount_cents: newFee, loan_id: loanId, copy_id: l.copy_id, reason, staff_id: actor.id,
        calc_details: { due_date: l.due_date, effective_return_date: newDate, fee_per_day_cents: l.fee_per_day_cents, corrected: true } });
    }
    audit(db, { staffId: actor.id, action: 'loan.return_date_corrected', entityType: 'loan', entityId: loanId,
                details: { from: l.effective_return_date, to: newDate, reason } });
    return { loan_id: loanId, fee_change_cents: newFee - oldFee, ledger_entry_id: entry, balance_cents: balanceCents(db, l.borrower_id) };
  }).immediate();
}

// ------------------------------------------------------------- damage, repair, lost, missing

function copyFor(db: DB, code: string) {
  const c = db.prepare(`SELECT c.*, e.title FROM copies c JOIN editions e ON e.id = c.edition_id AND e.erased = 0 WHERE c.copy_code = ?`).get(String(code ?? '').trim()) as any;
  if (!c) throw notFound(`Copy "${code}"`);
  return c;
}
function report(db: DB, copyId: number, kind: string, notes: string | undefined, staffId: number, condition: string | null = null, loanId: number | null = null) {
  db.prepare(`INSERT INTO condition_reports (copy_id, kind, condition, notes, loan_id, staff_id) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(copyId, kind, condition, notes?.slice(0, 1000) || null, loanId, staffId);
}

export function reportDamage(db: DB, actor: StaffUser, code: string, notes: string) {
  if (!notes?.trim()) throw badRequest('Describe the damage.');
  return db.transaction(() => {
    const c = copyFor(db, code);
    const loan = db.prepare(`SELECT id FROM loans WHERE copy_id = ? AND status = 'active'`).get(c.id) as any;
    report(db, c.id, 'damage', notes, actor.id, 'damaged', loan?.id ?? null);
    if (loan) {
      audit(db, { staffId: actor.id, action: 'copy.damage_reported', entityType: 'copy', entityId: c.copy_code, details: { on_loan: true } });
      return { copy_code: c.copy_code, status: c.status, note: 'Damage recorded. The copy is still on loan; mark it damaged when it is returned.' };
    }
    if (c.status === 'held_for_pickup') {
      const h = db.prepare(`SELECT id FROM holds WHERE assigned_copy_id = ? AND status = 'ready'`).get(c.id) as any;
      if (h) db.prepare(`UPDATE holds SET status = 'waiting', assigned_copy_id = NULL, ready_date = NULL, pickup_deadline = NULL WHERE id = ?`).run(h.id);
    }
    if (c.status !== 'damaged') setCopyStatus(db, c.id, 'damaged', 'Damage reported', actor.id);
    db.prepare(`UPDATE copies SET condition = 'damaged' WHERE id = ?`).run(c.id);
    audit(db, { staffId: actor.id, action: 'copy.damage_reported', entityType: 'copy', entityId: c.copy_code });
    return { copy_code: c.copy_code, status: 'damaged' };
  }).immediate();
}

export function recordRepair(db: DB, actor: StaffUser, code: string, notes: string) {
  return db.transaction(() => {
    const c = copyFor(db, code);
    if (!['damaged', 'under_repair'].includes(c.status)) throw conflict('not_damaged', 'Only damaged copies or copies under repair can have repairs recorded.');
    report(db, c.id, 'repair', notes, actor.id);
    if (c.status === 'damaged') setCopyStatus(db, c.id, 'under_repair', 'Repair started', actor.id);
    audit(db, { staffId: actor.id, action: 'copy.repair_recorded', entityType: 'copy', entityId: c.copy_code });
    return { copy_code: c.copy_code, status: 'under_repair' };
  }).immediate();
}

export function clearRepaired(db: DB, actor: StaffUser, code: string, condition: string, notes?: string, now = new Date()) {
  if (!['new', 'good', 'fair', 'poor'].includes(condition)) throw badRequest('Choose the condition after repair (good, fair or poor).');
  return db.transaction(() => {
    const c = copyFor(db, code);
    if (!['damaged', 'under_repair'].includes(c.status)) throw conflict('not_damaged', `This copy is ${c.status.replace(/_/g, ' ')}, not damaged or under repair.`);
    db.prepare('UPDATE copies SET condition = ? WHERE id = ?').run(condition, c.id);
    report(db, c.id, 'clearance', notes, actor.id, condition);
    const placement = assignCopyOrRelease(db, c.id, actor.id, 'Cleared after repair', now);
    audit(db, { staffId: actor.id, action: 'copy.repair_cleared', entityType: 'copy', entityId: c.copy_code, details: { condition } });
    return { copy_code: c.copy_code, placement };
  }).immediate();
}

/** Missing ≠ lost: no charge, never becomes available automatically. */
export function markMissing(db: DB, actor: StaffUser, code: string, reason: string) {
  if (!reason?.trim()) throw badRequest('A reason is required.');
  return db.transaction(() => {
    const c = copyFor(db, code);
    if (!['available', 'held_for_pickup', 'damaged', 'under_repair'].includes(c.status))
      throw conflict('bad_status', `A ${c.status.replace(/_/g, ' ')} copy cannot be marked missing.`, c.status === 'checked_out' ? 'It is on loan; use Declare lost if the student lost it.' : undefined);
    if (c.status === 'held_for_pickup') {
      const h = db.prepare(`SELECT id FROM holds WHERE assigned_copy_id = ? AND status = 'ready'`).get(c.id) as any;
      if (h) db.prepare(`UPDATE holds SET status = 'waiting', assigned_copy_id = NULL, ready_date = NULL, pickup_deadline = NULL WHERE id = ?`).run(h.id);
    }
    setCopyStatus(db, c.id, 'missing', reason, actor.id);
    report(db, c.id, 'missing', reason, actor.id);
    audit(db, { staffId: actor.id, action: 'copy.marked_missing', entityType: 'copy', entityId: c.copy_code, details: { reason } });
    return { copy_code: c.copy_code, status: 'missing' };
  }).immediate();
}

/**
 * Officially declare a copy lost. If on loan: overdue fees stop at the lost date (posted once),
 * the loan is closed as lost, and — only if authorized — the recorded replacement cost is charged.
 */
export function declareLost(db: DB, actor: StaffUser, code: string, input: { reason: string; lost_date?: string; apply_replacement?: boolean; replacement_amount?: unknown }, now = new Date()) {
  if (!input.reason?.trim()) throw badRequest('A reason is required.');
  if (input.apply_replacement && !actor.permissions.has('charges.replacement')) throw forbidden('charges.replacement');
  return db.transaction(() => {
    const c = copyFor(db, code);
    if (['lost', 'withdrawn'].includes(c.status)) throw conflict('bad_status', `This copy is already ${c.status}.`);
    const t = today(now);
    const lostDate = input.lost_date || t;
    if (!isValidDate(lostDate) || lostDate > t) throw badRequest('Lost date must be a valid date, not in the future.');
    const loan = db.prepare(`SELECT * FROM loans WHERE copy_id = ? AND status = 'active'`).get(c.id) as any;
    const result: any = { copy_code: c.copy_code, status: 'lost', overdue_charge_cents: 0, replacement_charge_cents: 0 };
    if (loan) {
      if (lostDate < loan.checkout_date) throw badRequest('Lost date cannot be before the checkout date.');
      const fee = overdueFeeCents(loan.due_date, lostDate, loan.fee_per_day_cents);
      if (fee > 0) postEntry(db, { borrower_id: loan.borrower_id, kind: 'overdue', amount_cents: fee, loan_id: loan.id, copy_id: c.id, staff_id: actor.id,
        calc_details: { due_date: loan.due_date, lost_date: lostDate, days_overdue: overdueDays(loan.due_date, lostDate), fee_per_day_cents: loan.fee_per_day_cents } });
      db.prepare(`UPDATE loans SET status = 'lost', lost_date = ? WHERE id = ?`).run(lostDate, loan.id);
      result.overdue_charge_cents = fee;
      if (input.apply_replacement) {
        const amt = input.replacement_amount != null && input.replacement_amount !== '' ? Math.round(Number(input.replacement_amount) * 100) : c.replacement_cost_cents;
        if (amt == null || !Number.isFinite(amt) || amt <= 0) throw badRequest('This copy has no recorded replacement cost. Enter the approved amount.');
        postEntry(db, { borrower_id: loan.borrower_id, kind: 'replacement', amount_cents: amt, loan_id: loan.id, copy_id: c.id, staff_id: actor.id,
                        approved_by: actor.id, reason: input.reason });
        result.replacement_charge_cents = amt;
      }
    } else if (input.apply_replacement) {
      throw badRequest('This copy is not on loan, so there is no student to charge. Declare it lost without a charge.');
    }
    if (c.status === 'held_for_pickup') {
      const h = db.prepare(`SELECT id FROM holds WHERE assigned_copy_id = ? AND status = 'ready'`).get(c.id) as any;
      if (h) db.prepare(`UPDATE holds SET status = 'waiting', assigned_copy_id = NULL, ready_date = NULL, pickup_deadline = NULL WHERE id = ?`).run(h.id);
    }
    setCopyStatus(db, c.id, 'lost', input.reason, actor.id);
    report(db, c.id, 'lost', `${input.reason} (lost date ${lostDate})`, actor.id, null, loan?.id ?? null);
    audit(db, { staffId: actor.id, action: 'copy.declared_lost', entityType: 'copy', entityId: c.copy_code,
                details: { lost_date: lostDate, loan_id: loan?.id ?? null, replacement_cents: result.replacement_charge_cents } });
    return result;
  }).immediate();
}

/** A lost/missing copy was found. Requires review: staff choose whether it goes back to circulation or to repair. */
export function recoverCopy(db: DB, actor: StaffUser, code: string, input: { reason: string; to: 'available' | 'under_repair' }, now = new Date()) {
  if (!input.reason?.trim()) throw badRequest('A reason is required.');
  return db.transaction(() => {
    const c = copyFor(db, code);
    if (!['lost', 'missing'].includes(c.status)) throw conflict('bad_status', `This copy is ${c.status.replace(/_/g, ' ')}, not lost or missing.`);
    report(db, c.id, 'recovered', input.reason, actor.id);
    let placement: any;
    if (input.to === 'under_repair') { setCopyStatus(db, c.id, 'under_repair', `Recovered: ${input.reason}`, actor.id); placement = { status: 'under_repair' }; }
    else placement = assignCopyOrRelease(db, c.id, actor.id, `Recovered: ${input.reason}`, now);
    const lostLoan = db.prepare(`SELECT l.id, l.borrower_id FROM loans l WHERE l.copy_id = ? AND l.status = 'lost' ORDER BY l.id DESC LIMIT 1`).get(c.id) as any;
    audit(db, { staffId: actor.id, action: 'copy.recovered', entityType: 'copy', entityId: c.copy_code, details: { from: c.status, reason: input.reason } });
    return { copy_code: c.copy_code, placement,
             note: lostLoan ? 'This copy had been declared lost while on loan. Review the student’s replacement charge — waive or refund it if appropriate.' : undefined,
             lost_loan_borrower_id: lostLoan?.borrower_id };
  }).immediate();
}

export function withdrawCopy(db: DB, actor: StaffUser, code: string, reason: string) {
  if (!reason?.trim()) throw badRequest('A reason is required.');
  return db.transaction(() => {
    const c = copyFor(db, code);
    const s = c.status as CopyStatus;
    if (['checked_out', 'held_for_pickup', 'withdrawn'].includes(s)) throw conflict('bad_status', `A ${s.replace(/_/g, ' ')} copy cannot be withdrawn.`);
    setCopyStatus(db, c.id, 'withdrawn', reason, actor.id);
    audit(db, { staffId: actor.id, action: 'copy.withdrawn', entityType: 'copy', entityId: c.copy_code, details: { reason } });
    return { copy_code: c.copy_code, status: 'withdrawn' };
  }).immediate();
}
