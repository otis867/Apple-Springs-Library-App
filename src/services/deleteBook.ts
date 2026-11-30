/**
 * Delete a book from the catalog completely: the book, its copies, past checkouts, holds, reviews and flags are erased,
 * with nothing left in the catalog, All copies, reports or students' history. Fines and payments are permanent records,
 * so a student's balance never changes; the few records they point at are blanked out (no title, author, cover or ISBN)
 * and hidden everywhere. A book with a copy checked out can't be deleted until the copy is returned.
 */
import fs from 'fs';
import path from 'path';
import type { DB } from '../db/database.js';
import type { StaffUser } from './auth.js';
import { audit } from './audit.js';
import { COVER_DIR } from './lookup.js';
import { conflict, notFound } from '../lib/errors.js';

export type DeletePlan = { id: number; title: string; mode: 'delete' | 'blocked'; copies: number; checked_out: string[]; holds: number; checkouts: number };

export function deletePlan(db: DB, editionId: number): DeletePlan {
  const e = db.prepare('SELECT id, title, is_archived, erased FROM editions WHERE id = ?').get(editionId) as any;
  if (!e || e.is_archived || e.erased) throw notFound('Book');
  const n = (sql: string) => (db.prepare(sql).get(editionId) as any).n as number;
  const checkedOut = (db.prepare(`SELECT copy_code FROM copies WHERE edition_id = ? AND status = 'checked_out' ORDER BY id`).all(editionId) as any[]).map(c => c.copy_code);
  return { id: e.id, title: e.title, mode: checkedOut.length ? 'blocked' : 'delete', checked_out: checkedOut,
    copies: n(`SELECT COUNT(*) n FROM copies WHERE edition_id = ? AND status <> 'withdrawn'`),
    holds: n(`SELECT COUNT(*) n FROM holds WHERE edition_id = ? AND status IN ('waiting', 'ready')`),
    checkouts: n(`SELECT COUNT(*) n FROM loans l JOIN copies c ON c.id = l.copy_id WHERE c.edition_id = ?`) };
}

/** Erase a book and everything about it (inside the caller's transaction). Returns whether anything had to be kept. */
export function eraseBook(db: DB, editionId: number): { kept: boolean } {
  const ids = (sql: string, ...a: unknown[]) => (db.prepare(sql).all(...a) as { id: number }[]).map(r => r.id);
  const inList = (xs: number[]) => xs.length ? xs.join(',') : 'NULL';          // ids are integers from the database
  const copies = ids('SELECT id FROM copies WHERE edition_id = ?', editionId);
  const loans = ids(`SELECT id FROM loans WHERE copy_id IN (${inList(copies)})`);
  // Loans a fine, payment or pending money decision points at must stay (those records are permanent).
  const moneyLoans = new Set(ids(`SELECT DISTINCT loan_id id FROM ledger_entries WHERE loan_id IN (${inList(loans)})
                                  UNION SELECT DISTINCT loan_id FROM pending_adjustments WHERE loan_id IN (${inList(loans)})`));
  const goneLoans = loans.filter(l => !moneyLoans.has(l));
  const reminders = ids(`SELECT id FROM reminders WHERE loan_id IN (${inList(goneLoans)})`);
  db.prepare(`DELETE FROM message_deliveries WHERE ref_type = 'reminder' AND ref_id IN (${inList(reminders)})`).run();
  db.prepare(`DELETE FROM reminders WHERE id IN (${inList(reminders)})`).run();
  db.prepare(`DELETE FROM renewals WHERE loan_id IN (${inList(goneLoans)})`).run();
  db.prepare(`DELETE FROM condition_reports WHERE loan_id IN (${inList(goneLoans)})`).run();
  db.prepare(`DELETE FROM loans WHERE id IN (${inList(goneLoans)})`).run();
  db.prepare(`UPDATE loans SET hold_id = NULL WHERE id IN (${inList([...moneyLoans])})`).run();
  const holds = ids('SELECT id FROM holds WHERE edition_id = ?', editionId);
  db.prepare(`DELETE FROM message_deliveries WHERE ref_type = 'hold' AND ref_id IN (${inList(holds)})`).run();
  db.prepare(`DELETE FROM hold_events WHERE hold_id IN (${inList(holds)})`).run();
  db.prepare(`DELETE FROM holds WHERE id IN (${inList(holds)})`).run();
  // Copies still pointed at by a kept loan or a money record stay (blanked); the rest are erased.
  const keptCopies = new Set(ids(`SELECT DISTINCT copy_id id FROM loans WHERE copy_id IN (${inList(copies)})
                                  UNION SELECT DISTINCT copy_id FROM ledger_entries WHERE copy_id IN (${inList(copies)})`));
  const goneCopies = copies.filter(c => !keptCopies.has(c));
  for (const t of ['copy_status_history', 'condition_reports', 'inventory_scans', 'inventory_discrepancies'])
    db.prepare(`DELETE FROM ${t} WHERE copy_id IN (${inList(goneCopies)})`).run();
  db.prepare(`DELETE FROM copies WHERE id IN (${inList(goneCopies)})`).run();
  db.prepare(`UPDATE copies SET status = 'withdrawn', shelf_id = NULL, shelf_location = NULL, replacement_cost_cents = NULL WHERE id IN (${inList([...keptCopies])})`).run();
  for (const t of ['edition_genres', 'edition_tags', 'edition_series', 'content_flags', 'reviews']) db.prepare(`DELETE FROM ${t} WHERE edition_id = ?`).run(editionId);
  db.prepare('UPDATE editions SET merged_into_id = NULL WHERE merged_into_id = ?').run(editionId);
  if (!keptCopies.size) { db.prepare('DELETE FROM editions WHERE id = ?').run(editionId); return { kept: false }; }
  db.prepare(`UPDATE editions SET title = 'Deleted book', subtitle = NULL, authors = NULL, isbn = NULL, upc = NULL, publisher = NULL, pub_year = NULL,
      edition_info = NULL, description = NULL, format_id = NULL, language = NULL, primary_genre_id = NULL, age_range = NULL, reading_level = NULL,
      staff_notes = NULL, cover_file = NULL, lookup_proposal = NULL, content_info = NULL, pages = NULL, is_public = 0, is_archived = 1, featured = 0, erased = 1,
      version = version + 1 WHERE id = ?`).run(editionId);
  return { kept: true };
}

export function deleteBook(db: DB, actor: StaffUser, editionId: number, _reason?: string) {
  const plan = deletePlan(db, editionId);
  if (plan.mode === 'blocked')
    throw conflict('copies_out', `“${plan.title}” has ${plan.checked_out.length} cop${plan.checked_out.length === 1 ? 'y' : 'ies'} checked out (${plan.checked_out.join(', ')}).`,
      'Delete it after they are returned.');
  const coverFile = (db.prepare('SELECT cover_file FROM editions WHERE id = ?').get(editionId) as any).cover_file as string | null;
  db.transaction(() => {
    eraseBook(db, editionId);
    // Who deleted a book and when — never which book: nothing about it is kept.
    audit(db, { staffId: actor.id, action: 'edition.deleted', entityType: 'edition' });
  }).immediate();
  if (coverFile) fs.rmSync(path.join(COVER_DIR, path.basename(coverFile)), { force: true });
  return { mode: 'delete' as const, title: plan.title };
}

/**
 * Books deleted with version 0.23/0.24 were only hidden (their copies still showed in All copies). Erase them the same
 * way now. Safe to run at every start: it only finds books still waiting to be erased.
 */
export function eraseBooksRemovedEarlier(db: DB) {
  const ids = (db.prepare(`SELECT DISTINCT e.id FROM editions e JOIN audit_events a ON a.action = 'edition.removed' AND a.entity_type = 'edition' AND a.entity_id = CAST(e.id AS TEXT)
                           WHERE e.is_archived = 1 AND e.erased = 0`).all() as { id: number }[]).map(r => r.id);
  for (const id of ids) {
    const cover = (db.prepare('SELECT cover_file FROM editions WHERE id = ?').get(id) as any)?.cover_file;
    db.transaction(() => eraseBook(db, id)).immediate();
    if (cover) fs.rmSync(path.join(COVER_DIR, path.basename(cover)), { force: true });
  }
  return ids.length;
}
