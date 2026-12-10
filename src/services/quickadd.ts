/**
 * Quick add (fast cataloging, one shelf at a time): one ISBN scan → saved with every detail the lookup found and one
 * new copy on the shelf being filled. A book already in the library is not added again by itself: the answer lists its
 * copies so staff can move the one in their hand to this shelf, or confirm it's another copy (add_copy). Nothing is
 * ever saved with made-up details: when the lookup finds nothing (or is offline) the ISBN is handed back as "needs details".
 */
import type { DB } from '../db/database.js';
import { retireCopyNumberIfLabelled, addCopies, createEdition, editionIdsForIsbn, normalizeIsbn, asStoreCode, editionIdsForStoreCode, normalizeStoreCode, storeCodeNeedsAddOn } from './catalog.js';
import fs from 'fs';
import path from 'path';
import { lookupIsbn, fetchCover, COVER_DIR } from './lookup.js';
import { withdrawCopy } from './circulation.js';
import { eraseBook } from './deleteBook.js';
import { audit } from './audit.js';
import { AppError } from '../lib/errors.js';
import { shelfOf, shelfIdOrNull, shelfWarning, bookPlacement, type ShelfWarning } from './shelves.js';
import type { StaffUser } from './auth.js';

export type QuickAddResult =
  | { status: 'copy_added' | 'created'; edition_id: number; title: string; authors: string | null; copy_code: string; copy_id: number; details?: number; first_copy?: boolean; shelf_warning?: ShelfWarning | null; placement?: Placement }
  | { status: 'needs_details'; isbn: string; reason: string; store_code?: string }
  | { status: 'needs_isbn'; store_code: string; reason: string }
  | { status: 'needs_review'; isbn: string; reason: string; candidates: { id: number; title: string }[] }
  | { status: 'already_have'; edition_id: number; title: string; authors: string | null; copies: { copy_code: string; status: string; shelf: string | null; shelf_id: number | null }[]; placement?: Placement };
/** The book's genre and the shelves set up for it (for sorting a donation). */
type Placement = ReturnType<typeof bookPlacement>;
/** Sorting a donation into cabinets only (Quick add → Sort a donation → Cabinets), or shelves first (the default). */
const sortInto = (input: Input) => input.sort_into === 'cabinets' ? 'cabinets' as const : 'shelves' as const;

type Input = { isbn: string; store_code?: string | null; shelf_id?: number | string | null; shelf_location?: string; replacement_cost?: string | number | null; add_copy?: boolean; sort_into?: 'shelves' | 'cabinets' };

/** A book already in the library: add a copy only when staff said it's another copy; otherwise list its copies. */
function existingBook(db: DB, staff: StaffUser, editionId: number, input: Input): QuickAddResult {
  const e = db.prepare('SELECT id, title, authors FROM editions WHERE id = ?').get(editionId) as any;
  const copies = db.prepare(`SELECT c.copy_code, c.status, c.shelf_id, ${shelfOf('c')} shelf FROM copies c WHERE c.edition_id = ? AND c.status <> 'withdrawn' ORDER BY length(c.copy_code), c.copy_code`).all(e.id) as any[];
  if (copies.length && !input.add_copy) return { status: 'already_have', edition_id: e.id, title: e.title, authors: e.authors, copies, placement: bookPlacement(db, e.id, { into: sortInto(input) }) };
  const [code] = addCopies(db, staff.id, e.id, 1, { shelf_id: input.shelf_id, shelf_location: input.shelf_location, replacement_cost: input.replacement_cost ?? null });
  return { status: 'copy_added', edition_id: e.id, title: e.title, authors: e.authors, copy_code: code, copy_id: copyIdOf(db, code), first_copy: !copies.length,
    shelf_warning: shelfWarning(db, e.id, shelfIdOrNull(db, input.shelf_id)), placement: bookPlacement(db, e.id, { into: sortInto(input) }) };
}

export async function quickAdd(db: DB, staff: StaffUser, input: Input, opts: { awaitCover?: boolean } = {}): Promise<QuickAddResult> {
  shelfIdOrNull(db, input.shelf_id);     // a shelf that no longer exists is reported before anything is saved
  // A store barcode (UPC) instead of an ISBN: a book we already know by it gets a copy; otherwise ask for the ISBN
  // once — the next scan (with store_code) links the store barcode to the book.
  const store = asStoreCode(input.isbn);
  if (store) {
    const known = editionIdsForStoreCode(db, store);
    if (known.length) return existingBook(db, staff, known[0], input);
    if (storeCodeNeedsAddOn(db, store)) return { status: 'needs_isbn', store_code: '', reason: 'Several paperbacks share this store barcode. Type the ISBN printed on the book, or take a photo of it.' };
    return { status: 'needs_isbn', store_code: store, reason: 'That’s the store barcode (UPC), not the ISBN. Now scan the ISBN barcode — on many paperbacks it is inside the front cover — or type the ISBN printed on the book. The store barcode will be remembered for this book.' };
  }
  const linkStore = normalizeStoreCode(input.store_code ?? null);
  const remember = (id: number) => { if (linkStore) db.prepare('UPDATE editions SET upc = COALESCE(upc, ?) WHERE id = ?').run(linkStore, id); };
  const isbn = normalizeIsbn(input.isbn);
  if (!isbn) throw new AppError(400, 'invalid', 'Scan or type an ISBN.');
  const copyOpts = { shelf_id: input.shelf_id, shelf_location: input.shelf_location, replacement_cost: input.replacement_cost ?? null };
  const existing = editionIdsForIsbn(db, isbn);
  if (existing.length) { remember(existing[0]); return existingBook(db, staff, existing[0], input); }
  const r = await lookupIsbn(db, isbn);
  if ('error' in r) return { status: 'needs_details', isbn, reason: r.error, ...(linkStore ? { store_code: linkStore } : {}) } as QuickAddResult;
  if (!r.found || !r.proposal.title) return { status: 'needs_details', isbn, reason: 'No details were found for this ISBN.', ...(linkStore ? { store_code: linkStore } : {}) } as QuickAddResult;
  const { cover_url, ...fields } = r.proposal;
  let id: number;
  try {
    id = createEdition(db, staff.id, { ...fields, isbn, upc: linkStore, source: 'lookup' } as any);
  } catch (e: any) {
    if (e instanceof AppError && e.code === 'possible_duplicate')
      return { status: 'needs_review', isbn, reason: 'This may already be in the catalog under a record without an ISBN.', candidates: (e.details as any)?.candidates ?? [] };
    throw e;
  }
  const [code] = addCopies(db, staff.id, id, 1, copyOpts);
  const coverUrls = (r.covers ?? []).map(c => c.url);
  if (!coverUrls.length && cover_url) coverUrls.push(cover_url);
  if (coverUrls.length) {
    // Covers download in the background (the next scan doesn't wait): the best picture that actually downloads.
    const p = (async () => { for (const url of coverUrls) { try { return await fetchCover(db, id, url); } catch { /* try the next */ } } return null; })();
    if (opts.awaitCover) await p;
  }
  return { status: 'created', edition_id: id, title: fields.title!, authors: fields.authors ?? null, copy_code: code, copy_id: copyIdOf(db, code), details: Object.keys(fields).length,
    shelf_warning: shelfWarning(db, id, shelfIdOrNull(db, input.shelf_id)), placement: bookPlacement(db, id, { into: sortInto(input) }) };
}

/** The database id of a copy (it never changes, even when its number is put in order). */
const copyIdOf = (db: DB, code: string) => (db.prepare('SELECT id FROM copies WHERE copy_code = ?').get(code) as { id: number }).id;

/** Undo a quick add: the copy is withdrawn (IDs are never reused); an edition left with no copies is archived. */
/**
 * Undo a quick add (a scan by mistake): the copy is erased — it was never really in the library. A book that this scan
 * added and that has nothing else (no other copies, never used) is erased with it. A copy that has been used since
 * (borrowed, held, counted, charged) is only withdrawn, so its history stays right.
 */
export function undoQuickAdd(db: DB, staff: StaffUser, copyCode: string, copyId?: number | null) {
  // By the copy's own id when given (its number may have been put in order since it was scanned).
  const c = (copyId ? db.prepare('SELECT id, edition_id, created_at, copy_code FROM copies WHERE id = ?').get(copyId)
    : db.prepare('SELECT id, edition_id, created_at, copy_code FROM copies WHERE copy_code = ?').get(copyCode)) as any;
  if (!c) throw new AppError(404, 'not_found', 'Copy not found.');
  copyCode = c.copy_code;
  if (db.prepare('SELECT 1 FROM loans WHERE copy_id = ?').get(c.id)) throw new AppError(409, 'has_history', 'This copy has already been borrowed, so it can’t be undone. Withdraw it from its page instead.');
  const used = ['SELECT 1 FROM holds WHERE assigned_copy_id = ?', 'SELECT 1 FROM inventory_scans WHERE copy_id = ?', 'SELECT 1 FROM inventory_discrepancies WHERE copy_id = ?',
    'SELECT 1 FROM ledger_entries WHERE copy_id = ?', 'SELECT 1 FROM condition_reports WHERE copy_id = ?'].some(sql => db.prepare(sql).get(c.id));
  if (used) {
    withdrawCopy(db, staff, copyCode, 'Added by mistake (quick add undo)');
    return { ok: true, erased: false, edition_removed: false };
  }
  let editionRemoved = false;
  const cover = (db.prepare('SELECT cover_file FROM editions WHERE id = ?').get(c.edition_id) as any)?.cover_file as string | null;
  db.transaction(() => {
    db.prepare('DELETE FROM copy_status_history WHERE copy_id = ?').run(c.id);
    retireCopyNumberIfLabelled(db, c.id);
    db.prepare('DELETE FROM copies WHERE id = ?').run(c.id);
    // The book itself, if this scan added it (created together with the copy) and nothing else is left of it.
    const e = db.prepare('SELECT id, created_at FROM editions WHERE id = ?').get(c.edition_id) as any;
    const sameScan = Math.abs(Date.parse(e.created_at) - Date.parse(c.created_at)) < 60_000;
    const nothingElse = !db.prepare('SELECT 1 FROM copies WHERE edition_id = ?').get(e.id) && !db.prepare('SELECT 1 FROM holds WHERE edition_id = ?').get(e.id)
      && !db.prepare('SELECT 1 FROM reviews WHERE edition_id = ?').get(e.id);
    if (sameScan && nothingElse) { eraseBook(db, e.id); editionRemoved = true; }
    audit(db, { staffId: staff.id, action: 'quickadd.undone', entityType: 'copy', entityId: copyCode, details: { book_removed: editionRemoved } });
  }).immediate();
  if (editionRemoved && cover) fs.rmSync(path.join(COVER_DIR, path.basename(cover)), { force: true });
  return { ok: true, erased: true, edition_removed: editionRemoved };
}

/**
 * Quick add undos from earlier versions only withdrew the mistaken copy (and archived a book left without copies).
 * Erase those leftovers the same way an undo does now. Safe to run at every start; copies used since are left alone.
 */
export function eraseEarlierUndos(db: DB) {
  const leftovers = db.prepare(`SELECT c.id, c.edition_id FROM copies c WHERE c.status = 'withdrawn'
      AND (SELECT h.reason FROM copy_status_history h WHERE h.copy_id = c.id ORDER BY h.id DESC LIMIT 1) = 'Added by mistake (quick add undo)'`).all() as { id: number; edition_id: number }[];
  let copies = 0, books = 0;
  for (const c of leftovers) {
    const used = ['SELECT 1 FROM loans WHERE copy_id = ?', 'SELECT 1 FROM holds WHERE assigned_copy_id = ?', 'SELECT 1 FROM inventory_scans WHERE copy_id = ?',
      'SELECT 1 FROM inventory_discrepancies WHERE copy_id = ?', 'SELECT 1 FROM ledger_entries WHERE copy_id = ?', 'SELECT 1 FROM condition_reports WHERE copy_id = ?'].some(sql => db.prepare(sql).get(c.id));
    if (used) continue;
    const cover = (db.prepare('SELECT cover_file FROM editions WHERE id = ?').get(c.edition_id) as any)?.cover_file as string | null;
    let bookGone = false;
    db.transaction(() => {
      db.prepare('DELETE FROM copy_status_history WHERE copy_id = ?').run(c.id);
      retireCopyNumberIfLabelled(db, c.id);
    db.prepare('DELETE FROM copies WHERE id = ?').run(c.id);
      // A book the undo had archived because it was left with no copies, and that has nothing else.
      const e = db.prepare('SELECT is_archived, erased FROM editions WHERE id = ?').get(c.edition_id) as any;
      if (e && e.is_archived && !e.erased && !db.prepare('SELECT 1 FROM copies WHERE edition_id = ?').get(c.edition_id)
        && !db.prepare('SELECT 1 FROM holds WHERE edition_id = ?').get(c.edition_id) && !db.prepare('SELECT 1 FROM reviews WHERE edition_id = ?').get(c.edition_id)) {
        eraseBook(db, c.edition_id); bookGone = true;
      }
    }).immediate();
    copies++;
    if (bookGone) { books++; if (cover) fs.rmSync(path.join(COVER_DIR, path.basename(cover)), { force: true }); }
  }
  return { copies, books };
}
