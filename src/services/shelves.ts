/**
 * Shelves: named places in the library, and which physical copies are on each. Quick add fills one shelf after
 * another (pick a shelf, scan its books, move on to the next). A copy that isn't on a shelf shows its typed location,
 * if it has one. Renaming a shelf renames it everywhere; deleting one leaves its copies "not on a shelf".
 *
 * A shelf can be given genres. A book whose genres (its main genre and any others) don't include one of its shelf's
 * genres is pointed out as maybe on the wrong shelf, with the shelves it would fit. A shelf with no genres takes any
 * book, and a book with no genre is never flagged (there's nothing to compare). "It belongs here" silences one copy.
 */
import type { DB } from '../db/database.js';
import { audit } from './audit.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';

/** SQL for where a copy is: its shelf's name, otherwise its typed location. `c` is the copies table alias. */
export const shelfOf = (c: string) => `COALESCE((SELECT s.name FROM shelves s WHERE s.id = ${c}.shelf_id), ${c}.shelf_location)`;

/** SQL: the book `e` has a genre (main or other). */
const HAS_GENRE = (e: string) => `(${e}.primary_genre_id IS NOT NULL OR EXISTS (SELECT 1 FROM edition_genres eg WHERE eg.edition_id = ${e}.id))`;
/** SQL: one of the book `e`'s genres is a genre of shelf `shelfId`. */
const FITS = (e: string, shelfId: string) => `EXISTS (SELECT 1 FROM shelf_genres sg WHERE sg.shelf_id = ${shelfId}
    AND (sg.genre_id = ${e}.primary_genre_id OR sg.genre_id IN (SELECT eg.genre_id FROM edition_genres eg WHERE eg.edition_id = ${e}.id)))`;
/** SQL: copy `c` of book `e` is on a shelf with genres that don't include the book's (and nobody said it belongs there). */
export const MISPLACED = (c: string, e: string) => `(${c}.shelf_id IS NOT NULL AND ${c}.shelf_ok = 0 AND ${c}.status <> 'withdrawn'
    AND EXISTS (SELECT 1 FROM shelf_genres sg0 WHERE sg0.shelf_id = ${c}.shelf_id) AND ${HAS_GENRE(e)} AND NOT ${FITS(e, `${c}.shelf_id`)})`;

const natural = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

/** Shelves in a natural order ("Shelf 2" before "Shelf 10"), with their genres and how many books may be misplaced. */
export function listShelves(db: DB) {
  const rows = db.prepare(`SELECT s.id, s.name, s.notes, s.is_full, s.is_storage,
      (SELECT COUNT(*) FROM copies c WHERE c.shelf_id = s.id AND c.status <> 'withdrawn') copies,
      (SELECT COUNT(*) FROM copies c JOIN editions e ON e.id = c.edition_id AND e.erased = 0 WHERE c.shelf_id = s.id AND ${MISPLACED('c', 'e')}) misplaced
      FROM shelves s`).all() as { id: number; name: string; notes: string | null; is_full: number; is_storage: number; copies: number; misplaced: number; genres?: { id: number; name: string }[] }[];
  const genres = db.prepare(`SELECT sg.shelf_id, g.id, g.name FROM shelf_genres sg JOIN genres g ON g.id = sg.genre_id ORDER BY g.name`).all() as any[];
  for (const r of rows) r.genres = genres.filter(g => g.shelf_id === r.id).map(g => ({ id: g.id, name: g.name }));
  return rows.sort(natural);
}

/** The shelves whose genres include one of this book's genres (where it would fit). */
export function shelvesForBook(db: DB, editionId: number): { id: number; name: string }[] {
  return (db.prepare(`SELECT s.id, s.name FROM shelves s JOIN editions e ON e.id = ? WHERE ${FITS('e', 's.id')}`).all(editionId) as any[]).sort(natural);
}
/** The book's genre names (main first). */
function bookGenres(db: DB, editionId: number): string[] {
  return (db.prepare(`SELECT g.name FROM editions e JOIN genres g ON g.id = e.primary_genre_id WHERE e.id = ?
      UNION ALL SELECT g.name FROM edition_genres eg JOIN genres g ON g.id = eg.genre_id JOIN editions e ON e.id = eg.edition_id
      WHERE eg.edition_id = ? AND eg.genre_id IS NOT e.primary_genre_id`).pluck().all(editionId, editionId) as string[]);
}

export interface ShelfWarning { message: string; book_genres: string[]; shelf: string; shelf_genres: string[]; fits: { id: number; name: string }[] }
/**
 * Does this book fit on this shelf? Null when it does, or when we can't tell (the shelf has no genres, or the book has
 * no genre). Otherwise a plain warning naming the shelves it would fit.
 */
export function shelfWarning(db: DB, editionId: number, shelfId: number | null | undefined): ShelfWarning | null {
  if (shelfId == null) return null;
  const shelf = db.prepare('SELECT id, name FROM shelves WHERE id = ?').get(shelfId) as any;
  if (!shelf) return null;
  const shelfGenres = db.prepare(`SELECT g.name FROM shelf_genres sg JOIN genres g ON g.id = sg.genre_id WHERE sg.shelf_id = ? ORDER BY g.name`).pluck().all(shelfId) as string[];
  const genres = bookGenres(db, editionId);
  if (!shelfGenres.length || !genres.length) return null;
  if (db.prepare(`SELECT 1 FROM editions e WHERE e.id = ? AND ${FITS('e', '?')}`).get(editionId, shelfId)) return null;
  const fits = shelvesForBook(db, editionId);
  const list = (a: string[]) => a.length <= 2 ? a.join(' and ') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`;
  const message = `This book is ${list(genres)}, but “${shelf.name}” is for ${list(shelfGenres)}.`
    + (fits.length ? ` It fits on ${list(fits.map(f => `“${f.name}”`))}.` : ' No shelf is set up for its genre yet.');
  return { message, book_genres: genres, shelf: shelf.name, shelf_genres: shelfGenres, fits };
}

/** Every copy that may be on the wrong shelf, with the shelves it would fit. */
export function misplacedCopies(db: DB) {
  const rows = db.prepare(`SELECT c.copy_code, c.edition_id, c.shelf_id, s.name shelf, e.title, e.authors, g.name genre
      FROM copies c JOIN editions e ON e.id = c.edition_id AND e.erased = 0 JOIN shelves s ON s.id = c.shelf_id LEFT JOIN genres g ON g.id = e.primary_genre_id
      WHERE ${MISPLACED('c', 'e')} ORDER BY s.name, e.title COLLATE NOCASE, length(c.copy_code), c.copy_code LIMIT 500`).all() as any[];
  return rows.map(r => ({ ...r, genre: r.genre ?? bookGenres(db, r.edition_id)[0] ?? null, fits: shelvesForBook(db, r.edition_id) }));
}

/** "It belongs here": stop pointing this copy out until it's moved to another shelf. */
export function copyBelongsHere(db: DB, staffId: number, code: string) {
  const c = db.prepare('SELECT id, copy_code FROM copies WHERE copy_code = ?').get(String(code ?? '').trim().toUpperCase()) as any;
  if (!c) throw notFound('Copy');
  db.prepare('UPDATE copies SET shelf_ok = 1 WHERE id = ?').run(c.id);
  audit(db, { staffId, action: 'copy.shelf_ok', entityType: 'copy', entityId: c.copy_code });
  return { ok: true };
}

export function shelvesOverview(db: DB) {
  const notShelved = (db.prepare(`SELECT COUNT(*) n FROM copies c JOIN editions e ON e.id = c.edition_id AND e.erased = 0
      WHERE c.shelf_id IS NULL AND c.status <> 'withdrawn' AND e.is_archived = 0`).get() as any).n as number;
  return { shelves: listShelves(db), copies_not_on_a_shelf: notShelved, misplaced: misplacedCopies(db) };
}

/** The copies on one shelf (for the Shelves page and printing a shelf list). */
export function shelfCopies(db: DB, id: number) {
  const s = db.prepare('SELECT id, name, notes FROM shelves WHERE id = ?').get(id) as any;
  if (!s) throw notFound('Shelf');
  s.copies = db.prepare(`SELECT c.copy_code, c.status, c.edition_id, e.title, e.authors, g.name genre, ${MISPLACED('c', 'e')} misplaced
      FROM copies c JOIN editions e ON e.id = c.edition_id AND e.erased = 0 LEFT JOIN genres g ON g.id = e.primary_genre_id
      WHERE c.shelf_id = ? AND c.status <> 'withdrawn' ORDER BY e.authors COLLATE NOCASE, e.title COLLATE NOCASE, length(c.copy_code), c.copy_code`).all(id);
  s.genres = db.prepare(`SELECT g.id, g.name FROM shelf_genres sg JOIN genres g ON g.id = sg.genre_id WHERE sg.shelf_id = ? ORDER BY g.name`).all(id);
  return s;
}

const cleanName = (name: unknown) => {
  const n = String(name ?? '').replace(/\s+/g, ' ').trim();
  if (!n) throw badRequest('Give the shelf a name, e.g. “Shelf 1”, “Fiction A” or “Back wall, bottom”.');
  if (n.length > 60) throw badRequest('Keep the shelf name under 60 characters; put extra details in the notes.');
  return n;
};
const taken = (db: DB, name: string, except = -1) => {
  if (db.prepare('SELECT 1 FROM shelves WHERE name = ? AND id <> ?').get(name, except)) throw conflict('duplicate', `There is already a shelf called “${name}”.`);
};

type ShelfInput = { name?: string; notes?: string; genre_ids?: unknown; is_full?: unknown; is_storage?: unknown };
/** Checkbox values from forms ('on', 'true', '1', true) → 1/0; undefined stays undefined (not changed). */
const flag = (v: unknown) => v === undefined ? undefined : (v === true || v === 1 || ['on', 'true', '1', 'yes'].includes(String(v).toLowerCase()) ? 1 : 0);
/** The shelf's genres from a list of genre IDs (or a single ID / comma list from a form). Unknown IDs are refused. */
function genreIds(db: DB, v: unknown): number[] | undefined {
  if (v === undefined) return undefined;
  const list = (Array.isArray(v) ? v : String(v ?? '').split(',')).map(x => String(x).trim()).filter(Boolean).map(Number);
  for (const g of list) if (!Number.isInteger(g) || !db.prepare('SELECT 1 FROM genres WHERE id = ?').get(g)) throw badRequest('One of the chosen genres no longer exists. Reload and try again.');
  return [...new Set(list)];
}
function setGenres(db: DB, id: number, ids: number[] | undefined) {
  if (!ids) return;
  db.prepare('DELETE FROM shelf_genres WHERE shelf_id = ?').run(id);
  for (const g of ids) db.prepare('INSERT INTO shelf_genres (shelf_id, genre_id) VALUES (?, ?)').run(id, g);
}

export function createShelf(db: DB, staffId: number, input: ShelfInput) {
  const name = cleanName(input.name);
  taken(db, name);
  const ids = genreIds(db, input.genre_ids);
  let id = 0;
  db.transaction(() => {
    id = Number(db.prepare('INSERT INTO shelves (name, notes, is_full, is_storage) VALUES (?, ?, ?, ?)')
      .run(name, String(input.notes ?? '').trim() || null, flag(input.is_full) ?? 0, flag(input.is_storage) ?? 0).lastInsertRowid);
    setGenres(db, id, ids);
    audit(db, { staffId, action: 'shelf.created', entityType: 'shelf', entityId: id, details: { name, genre_ids: ids ?? [] } });
  }).immediate();
  return { id, name };
}

export function updateShelf(db: DB, staffId: number, id: number, input: ShelfInput) {
  const cur = db.prepare('SELECT * FROM shelves WHERE id = ?').get(id) as any;
  if (!cur) throw notFound('Shelf');
  const name = input.name === undefined ? cur.name : cleanName(input.name);
  taken(db, name, id);
  const notes = input.notes === undefined ? cur.notes : String(input.notes ?? '').trim() || null;
  const ids = genreIds(db, input.genre_ids);
  db.transaction(() => {
    db.prepare('UPDATE shelves SET name = ?, notes = ?, is_full = ?, is_storage = ? WHERE id = ?')
      .run(name, notes, flag(input.is_full) ?? cur.is_full, flag(input.is_storage) ?? cur.is_storage, id);
    setGenres(db, id, ids);
    audit(db, { staffId, action: 'shelf.updated', entityType: 'shelf', entityId: id, details: { from: cur.name, to: name, ...(ids ? { genre_ids: ids } : {}),
      ...(input.is_full !== undefined ? { full: !!flag(input.is_full) } : {}), ...(input.is_storage !== undefined ? { storage: !!flag(input.is_storage) } : {}) } });
  }).immediate();
  return { ok: true };
}

/** Delete a shelf: its copies stay in the library, just not on a shelf. */
export function deleteShelf(db: DB, staffId: number, id: number) {
  const cur = db.prepare('SELECT * FROM shelves WHERE id = ?').get(id) as any;
  if (!cur) throw notFound('Shelf');
  let moved = 0;
  db.transaction(() => {
    moved = db.prepare('UPDATE copies SET shelf_id = NULL WHERE shelf_id = ?').run(id).changes;
    db.prepare('UPDATE genres SET shelf_id = NULL WHERE shelf_id = ?').run(id);
    db.prepare('DELETE FROM shelf_genres WHERE shelf_id = ?').run(id);
    db.prepare('DELETE FROM shelves WHERE id = ?').run(id);
    audit(db, { staffId, action: 'shelf.deleted', entityType: 'shelf', entityId: id, details: { name: cur.name, copies: moved } });
  }).immediate();
  return { ok: true, copies: moved };
}

/** A valid shelf ID (or null for "no shelf"). */
export function shelfIdOrNull(db: DB, v: unknown): number | null {
  if (v === undefined || v === null || v === '') return null;
  const id = Number(v);
  if (!Number.isInteger(id) || !db.prepare('SELECT 1 FROM shelves WHERE id = ?').get(id)) throw notFound('Shelf');
  return id;
}

/** Put a copy on a shelf (or take it off, with null). Its typed location is cleared: the shelf says where it is. */
export function shelveCopy(db: DB, staffId: number, code: string, shelfId: unknown) {
  const c = db.prepare(`SELECT c.id, c.copy_code, c.shelf_id, c.edition_id, ${shelfOf('c')} shelf FROM copies c WHERE c.copy_code = ?`).get(String(code ?? '').trim().toUpperCase()) as any;
  if (!c) throw notFound('Copy');
  const id = shelfIdOrNull(db, shelfId);
  // Moving it to another shelf starts the genre check afresh (“it belongs here” was about the old shelf).
  db.prepare(`UPDATE copies SET shelf_id = ?, shelf_location = CASE WHEN ? IS NULL THEN shelf_location ELSE NULL END,
      shelf_ok = CASE WHEN shelf_id IS ? THEN shelf_ok ELSE 0 END WHERE id = ?`).run(id, id, id, c.id);
  const to = id == null ? null : (db.prepare('SELECT name FROM shelves WHERE id = ?').get(id) as any).name;
  audit(db, { staffId, action: 'copy.shelved', entityType: 'copy', entityId: c.copy_code, details: { from: c.shelf, to } });
  return { copy_code: c.copy_code, shelf: to, shelf_warning: shelfWarning(db, c.edition_id, id) };
}

/**
 * Put copies of a book on a shelf from the book's page (all of its copies, or the ones picked). Copies that are
 * withdrawn can't be shelved. The genre check is the same as for one copy.
 */
export function shelveBook(db: DB, staffId: number, editionId: number, shelfId: unknown, codes?: unknown) {
  const all = db.prepare(`SELECT copy_code FROM copies WHERE edition_id = ? AND status <> 'withdrawn' ORDER BY length(copy_code), copy_code`).pluck().all(editionId) as string[];
  if (!all.length) throw badRequest('This book has no copies to put on a shelf yet.', 'Use “Add copies” and choose the shelf there.');
  const wanted = Array.isArray(codes) && codes.length ? [...new Set(codes.map(c => String(c).trim().toUpperCase()))] : all;
  const stray = wanted.filter(c => !all.includes(c));
  if (stray.length) throw badRequest(`Not a copy of this book: ${stray.join(', ')}.`);
  const id = shelfIdOrNull(db, shelfId);
  let shelf: string | null = null;
  db.transaction(() => { for (const c of wanted) shelf = shelveCopy(db, staffId, c, id).shelf; }).immediate();
  return { codes: wanted, shelf, shelf_warning: shelfWarning(db, editionId, id) };
}

/**
 * Where a book goes (Quick add “donation” sorting): its genres and the shelves set up for one of them. Shelves whose
 * genres include the book's main genre come first.
 */
export function bookPlacement(db: DB, editionId: number, opts: { into?: 'shelves' | 'cabinets' } = {}) {
  // Sorting into cabinets only: regular shelves are left out, so every book goes to a cabinet.
  const cabinetsOnly = opts.into === 'cabinets';
  const genres = bookGenres(db, editionId);
  const main = (db.prepare('SELECT primary_genre_id FROM editions WHERE id = ?').get(editionId) as any)?.primary_genre_id ?? null;
  const info = (id: number) => db.prepare('SELECT is_full, is_storage FROM shelves WHERE id = ?').get(id) as { is_full: number; is_storage: number };
  const fits = shelvesForBook(db, editionId).map(s => ({ ...s, ...info(s.id),
    main: main != null && !!db.prepare('SELECT 1 FROM shelf_genres WHERE shelf_id = ? AND genre_id = ?').get(s.id, main),
    copies: (db.prepare(`SELECT COUNT(*) n FROM copies WHERE shelf_id = ? AND status <> 'withdrawn'`).get(s.id) as any).n as number }));
  fits.sort((a, b) => Number(b.main) - Number(a.main));
  // Shelves for the book (not storage), with room first; then where it goes: a shelf with room, else a storage cabinet.
  const shelves = fits.filter(s => !s.is_storage && !cabinetsOnly).sort((a, b) => a.is_full - b.is_full)
    .map(({ id, name, copies, is_full }) => ({ id, name, copies, full: !!is_full }));
  const open = shelves.find(s => !s.full);
  let storage: { id: number; name: string } | null = null, why: string | null = null;
  if (!open) {
    // A cabinet set up for the book's genre, else one for any genre (no genres ticked); never a full one.
    const forGenre = fits.find(s => s.is_storage && !s.is_full);
    const anyGenre = (db.prepare(`SELECT s.id, s.name FROM shelves s WHERE s.is_storage = 1 AND s.is_full = 0
        AND NOT EXISTS (SELECT 1 FROM shelf_genres sg WHERE sg.shelf_id = s.id)`).all() as { id: number; name: string }[]).sort(natural)[0];
    const c = forGenre ?? (genres.length || shelves.length ? anyGenre : null);
    if (c) {
      storage = { id: c.id, name: c.name };
      why = cabinetsOnly ? null : shelves.length ? `${shelves.map(s => s.name).join(' and ')} ${shelves.length === 1 ? 'is' : 'are'} full` : `No shelf is set up for ${genres[0] ?? 'this book'}`;
    }
  }
  const goes = open ? { id: open.id, name: open.name, storage: false, why: null } : storage ? { ...storage, storage: true, why } : null;
  return { genre: genres[0] ?? null, genres, shelves, goes, into: cabinetsOnly ? 'cabinets' as const : 'shelves' as const };
}

/**
 * Every copy in the library that isn't on a shelf or in a cabinet (withdrawn copies and archived books left out),
 * newest first, with where it would go: a shelf for its genre (cabinet if full), and a cabinet for it.
 */
export function unshelvedCopies(db: DB) {
  const rows = db.prepare(`SELECT c.copy_code, c.status, c.edition_id, c.created_at, e.title, e.authors, e.isbn, g.name genre
      FROM copies c JOIN editions e ON e.id = c.edition_id AND e.erased = 0 AND e.is_archived = 0 LEFT JOIN genres g ON g.id = e.primary_genre_id
      WHERE c.shelf_id IS NULL AND c.status <> 'withdrawn'
      ORDER BY c.created_at DESC, length(c.copy_code) DESC, c.copy_code DESC LIMIT 2000`).all() as any[];
  const seen = new Map<number, { shelf: ReturnType<typeof bookPlacement>['goes']; cabinet: ReturnType<typeof bookPlacement>['goes']; genre: string | null }>();
  const where = (id: number) => {
    let w = seen.get(id);
    if (!w) {
      const onShelf = bookPlacement(db, id), inCabinet = bookPlacement(db, id, { into: 'cabinets' });
      w = { shelf: onShelf.goes, cabinet: inCabinet.goes, genre: onShelf.genre };
      seen.set(id, w);
    }
    return w;
  };
  const copies = rows.map(r => { const w = where(r.edition_id); return { ...r, genre: r.genre ?? w.genre, goes: w.shelf, cabinet: w.cabinet }; });
  return { copies, total: (db.prepare(`SELECT COUNT(*) n FROM copies c JOIN editions e ON e.id = c.edition_id AND e.erased = 0 AND e.is_archived = 0
      WHERE c.shelf_id IS NULL AND c.status <> 'withdrawn'`).get() as any).n as number };
}
