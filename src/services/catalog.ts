import type { DB } from '../db/database.js';
import { audit } from './audit.js';
import { getSetting } from './settings.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { checkEditionSafely } from './flags.js';
import { shelfOf, shelfIdOrNull } from './shelves.js';

export const EDITION_FIELDS = ['title', 'subtitle', 'authors', 'isbn', 'upc', 'publisher', 'pub_year', 'pages', 'edition_info', 'description',
  'format_id', 'language', 'primary_genre_id', 'age_range', 'reading_level', 'staff_notes', 'is_public'] as const;

export function normalizeIsbn(raw: unknown): string | null {
  if (raw == null || String(raw).trim() === '') return null;
  const s = stripIsbnAddOn(String(raw).toUpperCase().replace(/[^0-9X]/g, ''));
  if (asStoreCode(s)) throw badRequest(`${raw} is the store barcode (UPC), not the ISBN.`,
    'Type the ISBN printed on the book (near the barcode or on the copyright page), or scan the ISBN barcode — on many paperbacks it is inside the front cover.');
  if (!(s.length === 10 && /^\d{9}[\dX]$/.test(s)) && !(s.length === 13 && /^\d{13}$/.test(s)))
    throw badRequest(`"${raw}" is not a valid ISBN. ISBNs have 10 or 13 digits.`, 'Check the number on the back cover or leave ISBN blank.');
  return s;
}

const eanOk = (d: string) => { let sum = 0; for (let i = 0; i < d.length; i++) sum += +d[d.length - 1 - i] * (i % 2 ? 3 : 1); return sum % 10 === 0; };
/** Expand an 8-digit UPC-E code to its 12-digit UPC-A form. */
function upcEtoA(e: string): string {
  const [ns, d, chk] = [e[0], e.slice(1, 7), e[7]];
  const last = d[5];
  const body = last <= '2' ? `${d[0]}${d[1]}${last}0000${d[2]}${d[3]}${d[4]}`
    : last === '3' ? `${d[0]}${d[1]}${d[2]}00000${d[3]}${d[4]}`
    : last === '4' ? `${d[0]}${d[1]}${d[2]}${d[3]}00000${d[4]}`
    : `${d[0]}${d[1]}${d[2]}${d[3]}${d[4]}0000${last}`;
  return ns + body + chk;
}
/**
 * A store barcode — UPC-A (12 digits), UPC-E (8 digits) or a non-book EAN-13 — that is not an ISBN, as a 13-digit code
 * (UPC-A gets a leading 0, as scanners report it). null for ISBNs, library labels and anything else.
 */
export function asStoreCode(raw: unknown): string | null {
  const parts = splitAddOn(raw);
  if (!parts) return null;
  const d = parts.main;
  let ean: string | null = null;
  if (d.length === 12) ean = '0' + d;
  else if (d.length === 13) ean = d;
  else if (d.length === 8 && /^[01]/.test(d)) ean = '0' + upcEtoA(d);
  if (!ean || !eanOk(ean) || /^97[89]/.test(ean)) return null;
  return parts.addon ? `${ean}+${parts.addon}` : ean;
}

/**
 * Split a scan into the main barcode and the small 2- or 5-digit add-on printed to its right, if it was read too
 * ("0718310035080 6974", "…+06974", or run together as scanners send it). Older paperbacks' store barcodes encode
 * only the publisher and price, so the add-on is what tells two books apart.
 */
export function splitAddOn(raw: unknown): { main: string; addon: string | null } | null {
  const s = String(raw ?? '').trim().replace(/-/g, '');
  const sep = /^(\d{8}|\d{12,13})[\s+]+(\d{2}|\d{5})$/.exec(s);
  if (sep) return { main: sep[1], addon: sep[2] };
  const d = s.replace(/\s/g, '');
  if (!/^\d+$/.test(d)) return null;
  if ([8, 12, 13].includes(d.length)) return { main: d, addon: null };
  if (d.length === 14 || d.length === 17) return { main: d.slice(0, 12), addon: d.slice(12) };
  if (d.length === 15 || d.length === 18) return { main: d.slice(0, 13), addon: d.slice(13) };
  return null;
}
/** An ISBN barcode with a price add-on (e.g. 9780545349239 51299) → just the ISBN. */
export function stripIsbnAddOn(digits: string): string {
  return (digits.length === 15 || digits.length === 18) && /^97[89]/.test(digits) && eanOk(digits.slice(0, 13)) ? digits.slice(0, 13) : digits;
}
/** True when only the big barcode was read, but books are known by big + small barcode together. */
export function storeCodeNeedsAddOn(db: DB, code: string): boolean {
  return !code.includes('+') && !!db.prepare(`SELECT 1 FROM editions WHERE upc LIKE ? AND is_archived = 0`).get(`${code}+%`);
}
export function normalizeStoreCode(raw: unknown): string | null {
  if (raw == null || String(raw).trim() === '') return null;
  const c = asStoreCode(raw);
  if (!c) throw badRequest(`"${raw}" is not a store barcode (UPC). Leave it blank, or scan the barcode again.`);
  return c;
}
export function editionIdsForStoreCode(db: DB, code: string): number[] {
  return (db.prepare('SELECT id FROM editions WHERE upc = ? AND is_archived = 0 ORDER BY id').all(code) as { id: number }[]).map(r => r.id);
}
export function isbnChecksumOk(isbn: string): boolean {
  if (isbn.length === 10) {
    let sum = 0;
    for (let i = 0; i < 10; i++) sum += (isbn[i] === 'X' ? 10 : +isbn[i]) * (10 - i);
    return sum % 11 === 0;
  }
  let sum = 0;
  for (let i = 0; i < 13; i++) sum += +isbn[i] * (i % 2 ? 3 : 1);
  return sum % 10 === 0;
}

/** Editions with this ISBN (also matching the 10-digit form of a 13-digit ISBN and vice versa). */
export function editionIdsForIsbn(db: DB, isbn: string): number[] {
  const forms = new Set([isbn]);
  if (isbn.length === 13 && isbn.startsWith('978')) {
    const core = isbn.slice(3, 12); let sum = 0;
    for (let i = 0; i < 9; i++) sum += +core[i] * (10 - i);
    const check = (11 - (sum % 11)) % 11; forms.add(core + (check === 10 ? 'X' : String(check)));
  } else if (isbn.length === 10) {
    const core = '978' + isbn.slice(0, 9); let sum = 0;
    for (let i = 0; i < 12; i++) sum += +core[i] * (i % 2 ? 3 : 1);
    forms.add(core + String((10 - (sum % 10)) % 10));
  }
  return (db.prepare(`SELECT id FROM editions WHERE isbn IN (${[...forms].map(() => '?').join(',')}) AND is_archived = 0`).all(...forms) as any[]).map(r => r.id);
}

/** Copy IDs: prefix + number padded to at least 4 digits. AS0001 … AS9999, AS10000 … */
export function formatCopyCode(prefix: string, n: number): string {
  return prefix + String(n).padStart(4, '0');
}
/** The number in a copy code (“AS0042” → 42), or null. */
export function copyNumber(code: string): number | null {
  const m = /^[A-Za-z]*0*(\d+)$/.exec(code); return m ? Number(m[1]) : null;
}
/** Numbers in use (by any copy, withdrawn ones too) or retired (a printed label for a copy that's gone). */
function takenCopyNumbers(db: DB): Set<number> {
  const taken = new Set<number>();
  for (const { copy_code } of db.prepare('SELECT copy_code FROM copies').all() as { copy_code: string }[]) { const n = copyNumber(copy_code); if (n != null) taken.add(n); }
  for (const { n } of db.prepare('SELECT n FROM retired_copy_numbers').all() as { n: number }[]) taken.add(n);
  return taken;
}
/**
 * The next copy code: the lowest number not in use — so a number left by an Undo in Quick add or a deleted book is
 * used again, and the highest number keeps matching the number of copies. Never a retired number (one whose label was
 * printed). Must run inside a transaction.
 */
export function nextCopyCode(db: DB): string { return nextCopyCodes(db, 1)[0]; }
/** The next `count` copy codes (lowest unused numbers first), worked out in one pass. Must run inside a transaction. */
export function nextCopyCodes(db: DB, count: number): string[] {
  const prefix = getSetting(db, 'copy_id_prefix', 'AS');
  const taken = takenCopyNumbers(db);
  const has = db.prepare('SELECT 1 FROM copies WHERE copy_code = ?');
  const out: string[] = [];
  let n = 1;
  while (out.length < count) {
    if (!taken.has(n) && !has.get(formatCopyCode(prefix, n))) { out.push(formatCopyCode(prefix, n)); taken.add(n); }
    n++;
  }
  // Kept up to date for older code and backups: the number after the highest one given out.
  db.prepare(`UPDATE id_sequences SET next_value = MAX(next_value, ?) WHERE name = 'copy'`).run(Math.max(...taken) + 1);
  return out;
}
/** A copy that's going away: if its label was printed, its number is retired (never given out again). */
export function retireCopyNumberIfLabelled(db: DB, copyId: number) {
  const c = db.prepare('SELECT copy_code, label_printed_at FROM copies WHERE id = ?').get(copyId) as { copy_code: string; label_printed_at: string | null } | undefined;
  const n = c ? copyNumber(c.copy_code) : null;
  if (c?.label_printed_at && n != null) db.prepare('INSERT OR IGNORE INTO retired_copy_numbers (n, copy_code) VALUES (?, ?)').run(n, c.copy_code);
}
/**
 * Close the gaps: the highest-numbered copies whose labels haven't been printed move into the unused numbers below
 * them, so the highest number matches the number of copies. Copies with printed labels never move.
 */
export function tidyCopyNumbers(db: DB, staffId: number | null) {
  return db.transaction(() => {
    const prefix = getSetting(db, 'copy_id_prefix', 'AS');
    const taken = takenCopyNumbers(db);
    const movable = (db.prepare(`SELECT id, copy_code FROM copies WHERE label_printed_at IS NULL`).all() as { id: number; copy_code: string }[])
      .map(c => ({ ...c, n: copyNumber(c.copy_code) })).filter(c => c.n != null).sort((a, b) => b.n! - a.n!);
    const moves: { from: string; to: string }[] = [];
    let free = 1;
    for (const c of movable) {
      while (taken.has(free)) free++;
      if (free >= c.n!) break;                                       // no lower number free: everything is tidy
      const to = formatCopyCode(prefix, free);
      db.prepare('UPDATE copies SET copy_code = ? WHERE id = ?').run(to, c.id);
      taken.delete(c.n!); taken.add(free);
      moves.push({ from: c.copy_code, to });
    }
    const highest = Math.max(0, ...taken);
    db.prepare(`UPDATE id_sequences SET next_value = ? WHERE name = 'copy'`).run(highest + 1);
    if (moves.length) audit(db, { staffId, action: 'copies.renumbered', entityType: 'copy', details: { moves } });
    return { moves };
  }).immediate();
}

const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export interface EditionInput {
  title?: string; subtitle?: string; authors?: string; isbn?: string; publisher?: string; pub_year?: number | string | null;
  edition_info?: string; description?: string; format_id?: number | null; language?: string; primary_genre_id?: number | null;
  age_range?: string; reading_level?: string; staff_notes?: string; is_public?: boolean;
  genre_ids?: number[]; tags?: string[]; series?: { name: string; order?: number | string | null; notes?: string }[];
}

function cleanEdition(input: EditionInput, partial: boolean) {
  const out: Record<string, unknown> = {};
  for (const f of EDITION_FIELDS) {
    if (!(f in input)) continue;
    let v: any = (input as any)[f];
    if (typeof v === 'string') v = v.trim() === '' ? null : v.trim();
    if (f === 'isbn') v = normalizeIsbn(v);
    if (f === 'upc') v = normalizeStoreCode(v);
    if (f === 'pub_year' && v != null) {
      if (!/^\d{4}$/.test(String(v))) throw badRequest('Publication year must be a 4-digit year, or blank if unknown.');
      v = Number(v);
    }
    if ((f === 'format_id' || f === 'primary_genre_id') && v != null) v = Number(v);
    if (f === 'pages' && v != null) {
      if (!/^\d{1,5}$/.test(String(v)) || Number(v) < 1) throw badRequest('Pages must be a whole number, or blank if unknown.');
      v = Number(v);
    }
    if (f === 'is_public') v = v === false || v === 0 ? 0 : 1;
    out[f] = v;
  }
  if (!partial && !out.title) throw badRequest('Title is required.');
  if ('title' in out && !out.title) throw badRequest('Title cannot be blank.');
  return out;
}

export function findDuplicateCandidates(db: DB, input: EditionInput, excludeId?: number) {
  const isbn = input.isbn ? normalizeIsbn(input.isbn) : null;
  const upc = (input as any).upc ? asStoreCode((input as any).upc) : null;
  const rows = db.prepare(`SELECT id, title, authors, isbn, upc, publisher, pub_year, edition_info FROM editions
                           WHERE is_archived = 0 AND id <> ? AND (isbn = ? OR upc = ? OR lower(title) LIKE ?)`)
    .all(excludeId ?? -1, isbn, upc, `%${norm(input.title).split(' ')[0] ?? ''}%`) as any[];
  const t = norm(input.title), a = norm(input.authors);
  return rows.flatMap(r => {
    const reasons: string[] = [];
    if (isbn && r.isbn === isbn) reasons.push('Same ISBN');
    else if (upc && r.upc === upc && !(isbn && r.isbn && r.isbn !== isbn)) reasons.push('Same store barcode');
    else if (norm(r.title) === t && (!a || !r.authors || norm(r.authors) === a)) {
      if (isbn && r.isbn && r.isbn !== isbn) return [];             // different ISBNs = different editions
      reasons.push('Same title and author');
      if (input.publisher && r.publisher && norm(input.publisher) !== norm(r.publisher)) reasons.push('but different publisher');
      if (input.pub_year && r.pub_year && Number(input.pub_year) !== r.pub_year) reasons.push('but different year');
    }
    return reasons.length ? [{ ...r, reasons }] : [];
  });
}

function setRelations(db: DB, editionId: number, input: EditionInput) {
  if (input.genre_ids) {
    db.prepare('DELETE FROM edition_genres WHERE edition_id = ?').run(editionId);
    for (const g of new Set(input.genre_ids.map(Number))) db.prepare('INSERT INTO edition_genres VALUES (?, ?)').run(editionId, g);
  }
  if (input.tags) {
    db.prepare('DELETE FROM edition_tags WHERE edition_id = ?').run(editionId);
    for (const name of new Set(input.tags.map(t => String(t).trim()).filter(Boolean))) {
      db.prepare('INSERT OR IGNORE INTO tags (name) VALUES (?)').run(name);
      const tag = db.prepare('SELECT id FROM tags WHERE name = ?').get(name) as { id: number };
      db.prepare('INSERT OR IGNORE INTO edition_tags VALUES (?, ?)').run(editionId, tag.id);
    }
  }
  if (input.series) {
    db.prepare('DELETE FROM edition_series WHERE edition_id = ?').run(editionId);
    for (const s of input.series) {
      const name = String(s.name ?? '').trim();
      if (!name) continue;
      const order = s.order === '' || s.order == null ? null : Number(s.order);
      if (order !== null && !Number.isFinite(order)) throw badRequest(`Series number for "${name}" must be a number, or blank if unknown.`);
      db.prepare('INSERT OR IGNORE INTO series (name) VALUES (?)').run(name);
      const sr = db.prepare('SELECT id FROM series WHERE name = ?').get(name) as { id: number };
      db.prepare('INSERT OR REPLACE INTO edition_series VALUES (?, ?, ?, ?)').run(editionId, sr.id, order, s.notes?.trim() || null);
    }
  }
}

export function createEdition(db: DB, staffId: number, input: EditionInput & { confirm_distinct_reason?: string; source?: string }) {
  const data = cleanEdition(input, false);
  const dupes = findDuplicateCandidates(db, input);
  if (dupes.length && !input.confirm_distinct_reason?.trim())
    throw conflict('possible_duplicate', 'This may already be in the catalog.',
      'Add a copy to the existing edition, or confirm this is a different edition and give a reason.', { candidates: dupes });
  const run = () => {
    const cols = Object.keys(data);
    const manual = input.source === 'lookup' ? [] : cols.filter(c => c !== 'is_public');
    const lookupStatus = data.isbn ? (input.source === 'lookup' ? 'done' : 'pending') : 'none';
    const r = db.prepare(`INSERT INTO editions (${cols.join(', ')}, manual_fields, metadata_source, distinct_reason, lookup_status)
                          VALUES (${cols.map(() => '?').join(', ')}, ?, ?, ?, ?)`)
      .run(...cols.map(c => data[c]), JSON.stringify(manual), input.source ?? 'manual', dupes.length ? input.confirm_distinct_reason!.trim() : null, lookupStatus);
    const id = Number(r.lastInsertRowid);
    setRelations(db, id, input);
    audit(db, { staffId, action: 'edition.created', entityType: 'edition', entityId: id,
                details: dupes.length ? { approved_distinct_from: dupes.map(d => d.id), reason: input.confirm_distinct_reason } : undefined });
    return id;
  };
  const id = db.inTransaction ? run() : db.transaction(run).immediate();
  checkEditionSafely(db, id);
  return id;
}

/** Update with optimistic concurrency: caller passes the version they loaded. */
export function updateEdition(db: DB, staffId: number, id: number, version: number, input: EditionInput, opts: { fromLookup?: boolean } = {}) {
  const data = cleanEdition(input, true);
  db.transaction(() => {
    const cur = db.prepare('SELECT * FROM editions WHERE id = ?').get(id) as any;
    if (!cur) throw notFound('Edition');
    if (cur.version !== Number(version))
      throw conflict('edit_conflict', 'Someone else changed this record while you were editing.', 'Reload the record, then re-apply your changes.');
    const changed = Object.keys(data).filter(k => data[k] !== cur[k]);
    const manual = new Set<string>(JSON.parse(cur.manual_fields));
    if (!opts.fromLookup) changed.forEach(c => c !== 'is_public' && manual.add(c));
    const sets = changed.map(c => `${c} = ?`).concat(['manual_fields = ?', 'version = version + 1', `updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`]);
    db.prepare(`UPDATE editions SET ${sets.join(', ')} WHERE id = ?`).run(...changed.map(c => data[c]), JSON.stringify([...manual]), id);
    setRelations(db, id, input);
    audit(db, { staffId, action: opts.fromLookup ? 'edition.lookup_applied' : 'edition.updated', entityType: 'edition', entityId: id, details: { fields: changed } });
  }).immediate();
  checkEditionSafely(db, id);
}

export function getEdition(db: DB, id: number) {
  const e = db.prepare(`SELECT e.*, f.name format_name, g.name primary_genre_name FROM editions e
                        LEFT JOIN formats f ON f.id = e.format_id LEFT JOIN genres g ON g.id = e.primary_genre_id WHERE e.id = ?`).get(id) as any;
  if (!e || e.erased) throw notFound('Edition');
  e.manual_fields = JSON.parse(e.manual_fields);
  e.has_lookup_proposal = !!e.lookup_proposal;
  delete e.lookup_proposal;
  e.genres = db.prepare('SELECT g.id, g.name FROM edition_genres eg JOIN genres g ON g.id = eg.genre_id WHERE eg.edition_id = ?').all(id);
  e.tags = (db.prepare('SELECT t.name FROM edition_tags et JOIN tags t ON t.id = et.tag_id WHERE et.edition_id = ? ORDER BY t.name').all(id) as any[]).map(t => t.name);
  e.series = db.prepare(`SELECT s.id, s.name, es.series_order "order", es.order_notes notes FROM edition_series es
                         JOIN series s ON s.id = es.series_id WHERE es.edition_id = ?`).all(id);
  e.copies = db.prepare(`SELECT c.*, ${shelfOf('c')} shelf, (SELECT due_date FROM loans l WHERE l.copy_id = c.id AND l.status = 'active') due_date
                         FROM copies c WHERE edition_id = ? ORDER BY length(c.copy_code), c.copy_code`).all(id);
  e.holds = db.prepare(`SELECT h.id, h.status, h.placed_at, h.pickup_deadline, h.assigned_copy_id, b.first_name, b.last_name, b.library_id
                        FROM holds h JOIN borrowers b ON b.id = h.borrower_id
                        WHERE h.edition_id = ? AND h.status IN ('waiting','ready')
                        ORDER BY COALESCE(h.queue_override, 1e18), h.placed_at, h.id`).all(id);
  return e;
}

export function addCopies(db: DB, staffId: number, editionId: number, count: number,
  opts: { shelf_id?: number | string | null; shelf_location?: string; condition?: string; replacement_cost?: number | string | null } = {}) {
  if (!Number.isInteger(count) || count < 1 || count > 200) throw badRequest('Add between 1 and 200 copies at a time.');
  // A shelf picked from the list; a typed location that is exactly a shelf's name (e.g. from an import) goes on that shelf.
  let shelfId = shelfIdOrNull(db, opts.shelf_id);
  let location = opts.shelf_location?.trim() || null;
  if (shelfId == null && location) shelfId = (db.prepare('SELECT id FROM shelves WHERE name = ?').get(location) as any)?.id ?? null;
  if (shelfId != null) location = null;
  if (!db.prepare('SELECT 1 FROM editions WHERE id = ?').get(editionId)) throw notFound('Edition');
  const cost = opts.replacement_cost == null || opts.replacement_cost === '' ? null : Math.round(Number(opts.replacement_cost) * 100);
  if (cost !== null && (!Number.isFinite(cost) || cost < 0)) throw badRequest('Replacement cost must be a dollar amount.');
  const run = () => {
    const codes: string[] = [];
    const fresh = nextCopyCodes(db, count);
    for (let i = 0; i < count; i++) {
      const code = fresh[i];
      const r = db.prepare('INSERT INTO copies (copy_code, edition_id, condition, shelf_id, shelf_location, replacement_cost_cents) VALUES (?, ?, ?, ?, ?, ?)')
        .run(code, editionId, opts.condition || 'good', shelfId, location, cost);
      db.prepare(`INSERT INTO copy_status_history (copy_id, from_status, to_status, reason, staff_id) VALUES (?, NULL, 'available', 'Copy added', ?)`)
        .run(r.lastInsertRowid, staffId);
      codes.push(code);
    }
    audit(db, { staffId, action: 'copies.added', entityType: 'edition', entityId: editionId, details: { codes } });
    return codes;
  };
  return db.inTransaction ? run() : db.transaction(run).immediate();
}

export function updateCopy(db: DB, staffId: number, code: string, input: { shelf_id?: number | string | null; shelf_location?: string; replacement_cost?: number | string | null; condition?: string }) {
  const c = getCopyByCode(db, code);
  db.transaction(() => {
    if ('shelf_id' in input) {
      const to = shelfIdOrNull(db, input.shelf_id);
      db.prepare('UPDATE copies SET shelf_id = ?, shelf_ok = CASE WHEN shelf_id IS ? THEN shelf_ok ELSE 0 END WHERE id = ?').run(to, to, c.id);
    }
    if ('shelf_location' in input) db.prepare('UPDATE copies SET shelf_location = ? WHERE id = ?').run(input.shelf_location?.trim() || null, c.id);
    if ('replacement_cost' in input) {
      const cost = input.replacement_cost == null || input.replacement_cost === '' ? null : Math.round(Number(input.replacement_cost) * 100);
      if (cost !== null && (!Number.isFinite(cost) || cost < 0)) throw badRequest('Replacement cost must be a dollar amount.');
      db.prepare('UPDATE copies SET replacement_cost_cents = ? WHERE id = ?').run(cost, c.id);
    }
    if (input.condition && input.condition !== c.condition) {
      if (!['new', 'good', 'fair', 'poor'].includes(input.condition)) throw badRequest('Condition must be new, good, fair or poor. Use “Report damage” for damaged copies.');
      db.prepare('UPDATE copies SET condition = ? WHERE id = ?').run(input.condition, c.id);
      db.prepare(`INSERT INTO condition_reports (copy_id, kind, condition, staff_id) VALUES (?, 'assessment', ?, ?)`).run(c.id, input.condition, staffId);
    }
    db.prepare(`UPDATE copies SET version = version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`).run(c.id);
    audit(db, { staffId, action: 'copy.updated', entityType: 'copy', entityId: c.copy_code, details: { fields: Object.keys(input) } });
  }).immediate();
}

/** Exact, case-insensitive copy lookup (barcode lookups are never fuzzy). */
export function getCopyByCode(db: DB, code: string) {
  const c = db.prepare(`SELECT c.*, ${shelfOf('c')} shelf, e.title, e.authors FROM copies c JOIN editions e ON e.id = c.edition_id AND e.erased = 0 WHERE c.copy_code = ?`)
    .get(String(code ?? '').trim()) as any;
  if (!c) throw notFound(`Copy "${String(code ?? '').trim()}"`);
  return c;
}

export function copyHistory(db: DB, code: string) {
  const c = getCopyByCode(db, code);
  return {
    copy: c,
    status: db.prepare(`SELECT h.*, a.display_name staff FROM copy_status_history h LEFT JOIN staff_accounts a ON a.id = h.staff_id
                        WHERE copy_id = ? ORDER BY h.id DESC`).all(c.id),
    condition: db.prepare(`SELECT r.*, a.display_name staff FROM condition_reports r LEFT JOIN staff_accounts a ON a.id = r.staff_id
                           WHERE copy_id = ? ORDER BY r.id DESC`).all(c.id),
    loans: db.prepare(`SELECT l.id, l.status, l.checkout_date, l.due_date, l.effective_return_date, b.library_id, b.first_name, b.last_name
                       FROM loans l JOIN borrowers b ON b.id = l.borrower_id WHERE l.copy_id = ? ORDER BY l.id DESC LIMIT 50`).all(c.id),
  };
}

// ------------------------------------------------------------------ search

export interface SearchParams {
  q?: string; genre_id?: number; format_id?: number; series_id?: number; tag?: string; year_from?: number; year_to?: number;
  comics?: boolean; sort?: string; page?: number; page_size?: number; include_archived?: boolean;
  /** Student catalog: the reader's age (from their grade). Books rated for it come first; with only_for_age, only those. */
  for_age?: number; only_for_age?: boolean;
}
/** SQL: a book's age rating as a number (“16+” → 16); 0 when it has none (fits everyone). */
export const AGE_SQL = `(CASE WHEN e.age_range GLOB '[0-9]*' THEN CAST(e.age_range AS INTEGER) ELSE 0 END)`;
/** Library filing order: ignore a leading "The", "A" or "An". */
export const FILING_TITLE = `CASE WHEN lower(e.title) LIKE 'the %' THEN substr(e.title, 5) WHEN lower(e.title) LIKE 'an %' THEN substr(e.title, 4)
  WHEN lower(e.title) LIKE 'a %' THEN substr(e.title, 3) ELSE e.title END COLLATE NOCASE`;
const SORTS: Record<string, string> = {
  title: `${FILING_TITLE}, e.id`,
  author: 'e.authors COLLATE NOCASE, e.title COLLATE NOCASE',
  genre: 'g.name COLLATE NOCASE, e.title COLLATE NOCASE',
  year: 'e.pub_year DESC, e.title COLLATE NOCASE',
  shelf: `(SELECT MIN(${shelfOf('c')}) FROM copies c WHERE c.edition_id = e.id) COLLATE NOCASE, e.title COLLATE NOCASE`,
};

function levenshtein(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 99;
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]; dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

/**
 * Edition-level search. `publicOnly` restricts matching AND output to allow-listed bibliographic fields.
 * Returns availability counts only — never borrower identities.
 */
export function searchEditions(db: DB, p: SearchParams, publicOnly = false) {
  const where: string[] = [publicOnly ? 'e.is_archived = 0 AND e.is_public = 1' : (p.include_archived ? 'e.erased = 0' : 'e.is_archived = 0')];
  const args: unknown[] = [];
  const q = String(p.q ?? '').trim();
  const fields = ['e.title', 'e.subtitle', 'e.authors', 'e.publisher', 'e.isbn', 'CAST(e.pub_year AS TEXT)', 'g.name', 'f.name',
    '(SELECT group_concat(s.name) FROM edition_series es JOIN series s ON s.id = es.series_id WHERE es.edition_id = e.id)',
    '(SELECT group_concat(t.name) FROM edition_tags et JOIN tags t ON t.id = et.tag_id WHERE et.edition_id = e.id)',
    '(SELECT group_concat(g2.name) FROM edition_genres eg JOIN genres g2 ON g2.id = eg.genre_id WHERE eg.edition_id = e.id)'];
  if (q) {
    const terms = q.split(/\s+/).slice(0, 8);
    for (const t of terms) {
      const like = `%${t.replace(/[%_\\]/g, m => '\\' + m)}%`;
      const parts = fields.map(f => `${f} LIKE ? ESCAPE '\\'`);
      args.push(...fields.map(() => like));
      const isbnDigits = t.replace(/[^0-9Xx]/g, '');
      if (isbnDigits.length >= 10) { parts.push('e.isbn = ?'); args.push(isbnDigits.toUpperCase()); }
      if (!publicOnly) { parts.push('EXISTS (SELECT 1 FROM copies c2 WHERE c2.edition_id = e.id AND c2.copy_code = ?)'); args.push(t); }
      where.push(`(${parts.join(' OR ')})`);
    }
  }
  if (p.genre_id) { where.push('(e.primary_genre_id = ? OR EXISTS (SELECT 1 FROM edition_genres eg WHERE eg.edition_id = e.id AND eg.genre_id = ?))'); args.push(p.genre_id, p.genre_id); }
  if (p.format_id) { where.push('e.format_id = ?'); args.push(p.format_id); }
  if (p.comics) where.push('f.is_comic = 1');
  if (p.series_id) { where.push('EXISTS (SELECT 1 FROM edition_series es WHERE es.edition_id = e.id AND es.series_id = ?)'); args.push(p.series_id); }
  if (p.tag) { where.push('EXISTS (SELECT 1 FROM edition_tags et JOIN tags t ON t.id = et.tag_id WHERE et.edition_id = e.id AND t.name = ?)'); args.push(p.tag); }
  if (p.year_from) { where.push('e.pub_year >= ?'); args.push(p.year_from); }
  if (p.year_to) { where.push('e.pub_year <= ?'); args.push(p.year_to); }
  const forAge = publicOnly && p.for_age && p.for_age >= 4 && p.for_age <= 18 ? Math.floor(p.for_age) : null;
  if (forAge && p.only_for_age) { where.push(`${AGE_SQL} <= ?`); args.push(forAge); }

  const pageSize = Math.min(Math.max(Number(p.page_size) || 25, 1), 200);
  const page = Math.max(Number(p.page) || 1, 1);
  // Books rated for the reader's age come first (then the chosen order); older-rated books follow.
  const order = (forAge ? `(${AGE_SQL} > ${forAge}), ` : '') + (SORTS[p.sort ?? 'title'] ?? SORTS.title);
  const base = `FROM editions e LEFT JOIN genres g ON g.id = e.primary_genre_id LEFT JOIN formats f ON f.id = e.format_id WHERE ${where.join(' AND ')}`;
  const total = (db.prepare(`SELECT COUNT(*) n ${base}`).get(...args) as { n: number }).n;
  const select = publicOnly
    ? `e.id, e.title, e.subtitle, e.authors, e.isbn, e.publisher, e.pub_year, e.edition_info, e.language, e.age_range, e.reading_level,
       e.cover_file IS NOT NULL has_cover, g.name genre, f.name format`
    : `e.id, e.title, e.subtitle, e.authors, e.isbn, e.publisher, e.pub_year, e.is_archived, e.cover_file IS NOT NULL has_cover, g.name genre, f.name format`;
  const rows = db.prepare(`SELECT ${select},
      (SELECT COUNT(*) FROM copies c WHERE c.edition_id = e.id AND c.status <> 'withdrawn') copies_total,
      (SELECT COUNT(*) FROM copies c WHERE c.edition_id = e.id AND c.status = 'available') copies_available,
      (SELECT group_concat(s.name || COALESCE(' #' || es.series_order, ''), '; ') FROM edition_series es JOIN series s ON s.id = es.series_id WHERE es.edition_id = e.id) series
      ${base} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, pageSize, (page - 1) * pageSize) as any[];

  // Typo tolerance: if nothing matched a plain word query, compare words against titles/authors.
  if (!rows.length && q && q.length >= 4 && page === 1 && !p.genre_id && !p.format_id && !p.series_id && !p.tag) {
    const qWords = norm(q).split(' ').filter(w => w.length >= 3);
    const cands = db.prepare(`SELECT e.id, e.title, e.authors FROM editions e WHERE ${where[0]}`).all() as any[];
    const ids = cands.filter(c => {
      const words = norm(`${c.title} ${c.authors ?? ''}`).split(' ');
      return qWords.every(qw => words.some(w => w.startsWith(qw) || levenshtein(qw, w) <= (qw.length > 6 ? 2 : 1)));
    }).slice(0, pageSize).map(c => c.id);
    if (ids.length) {
      const fuzzy = searchEditionsByIds(db, ids, select);
      return { total: fuzzy.length, page: 1, page_size: pageSize, rows: fuzzy, fuzzy: true };
    }
  }
  return { total, page, page_size: pageSize, rows, fuzzy: false };
}
function searchEditionsByIds(db: DB, ids: number[], select: string) {
  return db.prepare(`SELECT ${select},
      (SELECT COUNT(*) FROM copies c WHERE c.edition_id = e.id AND c.status <> 'withdrawn') copies_total,
      (SELECT COUNT(*) FROM copies c WHERE c.edition_id = e.id AND c.status = 'available') copies_available,
      (SELECT group_concat(s.name || COALESCE(' #' || es.series_order, ''), '; ') FROM edition_series es JOIN series s ON s.id = es.series_id WHERE es.edition_id = e.id) series
      FROM editions e LEFT JOIN genres g ON g.id = e.primary_genre_id LEFT JOIN formats f ON f.id = e.format_id
      WHERE e.id IN (${ids.map(() => '?').join(',')}) ORDER BY ${FILING_TITLE}`).all(...ids);
}

export function listCopies(db: DB, p: { q?: string; status?: string; page?: number; comics?: boolean }) {
  const where = ['1=1'], args: unknown[] = [];
  if (p.q) { where.push(`(c.copy_code LIKE ? OR e.title LIKE ? OR ${shelfOf('c')} LIKE ?)`); args.push(`%${p.q}%`, `%${p.q}%`, `%${p.q}%`); }
  // Withdrawn copies (no longer in the library) are left out unless asked for by choosing that status.
  if (p.status) { where.push('c.status = ?'); args.push(p.status); } else where.push(`c.status <> 'withdrawn'`);
  if (p.comics) where.push('f.is_comic = 1');
  const page = Math.max(Number(p.page) || 1, 1);
  const from = `FROM copies c JOIN editions e ON e.id = c.edition_id AND e.erased = 0 LEFT JOIN formats f ON f.id = e.format_id`;
  const base = `${from} WHERE ${where.join(' AND ')}`;
  return {
    total: (db.prepare(`SELECT COUNT(*) n ${base}`).get(...args) as any).n,
    withdrawn_hidden: p.status ? 0 : (db.prepare(`SELECT COUNT(*) n ${from} WHERE c.status = 'withdrawn'`).get() as any).n as number,
    rows: db.prepare(`SELECT c.copy_code, c.status, c.condition, ${shelfOf('c')} shelf_location, c.edition_id, e.title, e.authors, f.name format,
                      (SELECT due_date FROM loans l WHERE l.copy_id = c.id AND l.status = 'active') due_date
                      ${base} ORDER BY length(c.copy_code), c.copy_code LIMIT 50 OFFSET ?`).all(...args, (page - 1) * 50),
  };
}

// ------------------------------------------------------------------ vocabularies

export function seriesPage(db: DB, seriesId: number, publicOnly = false) {
  const s = db.prepare('SELECT * FROM series WHERE id = ?').get(seriesId);
  if (!s) throw notFound('Series');
  const books = db.prepare(`SELECT e.id, e.title, e.authors, e.pub_year, es.series_order "order", es.order_notes notes,
      (SELECT COUNT(*) FROM copies c WHERE c.edition_id = e.id AND c.status = 'available') copies_available
      FROM edition_series es JOIN editions e ON e.id = es.edition_id
      WHERE es.series_id = ? AND e.is_archived = 0 ${publicOnly ? 'AND e.is_public = 1' : ''}
      ORDER BY es.series_order IS NULL, es.series_order, e.title COLLATE NOCASE`).all(seriesId);
  return { series: s, books };
}

export function renameVocab(db: DB, staffId: number, table: 'genres' | 'formats' | 'series', id: number, name: string) {
  name = String(name ?? '').trim();
  if (!name) throw badRequest('Name is required.');
  const cur = db.prepare(`SELECT name FROM ${table} WHERE id = ?`).get(id) as any;
  if (!cur) throw notFound('Record');
  try {
    db.prepare(`UPDATE ${table} SET name = ? WHERE id = ?`).run(name, id);
  } catch { throw conflict('duplicate', `“${name}” already exists.`, 'Use merge instead.'); }
  audit(db, { staffId, action: `${table}.renamed`, entityType: table, entityId: id, details: { from: cur.name, to: name } });
}

/** Merge genre `fromId` into `toId`: every assignment is migrated explicitly, then `fromId` is retired. */
export function mergeGenre(db: DB, staffId: number, fromId: number, toId: number) {
  if (fromId === toId) throw badRequest('Choose two different genres.');
  db.transaction(() => {
    const from = db.prepare('SELECT * FROM genres WHERE id = ?').get(fromId) as any;
    const to = db.prepare('SELECT * FROM genres WHERE id = ? AND is_active = 1').get(toId) as any;
    if (!from || !to) throw notFound('Genre');
    const primary = db.prepare('UPDATE editions SET primary_genre_id = ? WHERE primary_genre_id = ?').run(toId, fromId).changes;
    db.prepare('INSERT OR IGNORE INTO edition_genres SELECT edition_id, ? FROM edition_genres WHERE genre_id = ?').run(toId, fromId);
    const extra = db.prepare('DELETE FROM edition_genres WHERE genre_id = ?').run(fromId).changes;
    db.prepare('UPDATE genres SET is_active = 0, merged_into_id = ? WHERE id = ?').run(toId, fromId);
    audit(db, { staffId, action: 'genre.merged', entityType: 'genre', entityId: fromId, details: { into: toId, primary_moved: primary, additional_moved: extra } });
  }).immediate();
}

/** Link a store barcode to the book with this ISBN (used at the desk the first time a store barcode is scanned). */
export function linkStoreCode(db: DB, staffId: number, storeCode: unknown, isbn: unknown, opts: { preview?: boolean } = {}) {
  const code = normalizeStoreCode(storeCode);
  if (!code) throw badRequest('Scan the store barcode again.');
  if (storeCodeNeedsAddOn(db, code)) throw badRequest('Several paperbacks share this store barcode, so it can’t be linked on its own.', 'Scan again so the small barcode on its right is read too.');
  const i = normalizeIsbn(isbn);
  if (!i) throw badRequest('Type the ISBN printed on the book.');
  const eds = editionIdsForIsbn(db, i);
  if (!eds.length) throw notFound(`Book with ISBN ${i}`);
  if (opts.preview) { const e = db.prepare('SELECT id, title, authors FROM editions WHERE id = ?').get(eds[0]) as any; return { edition_id: e.id, title: e.title, authors: e.authors, isbn: i, store_code: code, preview: true }; }
  db.transaction(() => {
    db.prepare(`UPDATE editions SET upc = ?, version = version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id IN (${eds.map(() => '?').join(',')}) AND (upc IS NULL OR upc = ?)`).run(code, ...eds, code);
    audit(db, { staffId, action: 'edition.store_code_linked', entityType: 'edition', entityId: eds[0], details: { store_code: code, isbn: i } });
  }).immediate();
  const e = db.prepare('SELECT id, title FROM editions WHERE id = ?').get(eds[0]) as any;
  return { edition_id: e.id, title: e.title, store_code: code };
}

/**
 * Books in this catalog matching title/author words (e.g. read from a cover photo, so some words may be misread):
 * ranked by how many of the words appear in the title and authors. Includes the code to use at the desk.
 */
export function catalogMatchesForWords(db: DB, words: string, limit = 6) {
  const all = words.toLowerCase().split(/[^a-z0-9']+/).filter(Boolean);
  let terms = [...new Set(all.filter(w => w.length >= 3 && !['the', 'and', 'for', 'with'].includes(w)))].slice(0, 8);
  if (!terms.length) terms = [...new Set(all)].slice(0, 8);      // short titles like “It” or “Up”
  if (!terms.length) return [];
  const rows = db.prepare(`SELECT id, title, authors, isbn FROM editions WHERE is_archived = 0 AND (${terms.map(() => `(lower(title) LIKE ? OR lower(coalesce(authors, '')) LIKE ?)`).join(' OR ')}) LIMIT 400`)
    .all(...terms.flatMap(t => [`%${t}%`, `%${t}%`])) as any[];
  return rows.map(r => {
    const hay = `${r.title} ${r.authors ?? ''}`.toLowerCase();
    const titleHits = terms.filter(t => r.title.toLowerCase().includes(t)).length;
    return { ...r, score: terms.filter(t => hay.includes(t)).length / terms.length + titleHits * 0.01 };
  }).filter(r => r.score >= 0.34).sort((a, b) => b.score - a.score).slice(0, limit).map(r => {
    const copies = db.prepare(`SELECT copy_code, status FROM copies WHERE edition_id = ? AND status <> 'withdrawn' ORDER BY length(copy_code), copy_code`).all(r.id) as { copy_code: string; status: string }[];
    const out = copies.filter(c => c.status === 'checked_out');
    return { id: r.id, title: r.title, authors: r.authors, isbn: r.isbn,
      copies: copies.length, available: copies.filter(c => c.status === 'available').length, checked_out: out.length,
      // What to "scan" at the desk for this book: its ISBN when it has one, otherwise a suitable copy.
      checkout_code: r.isbn ?? copies.find(c => c.status === 'available')?.copy_code ?? null,
      return_code: r.isbn ?? (out.length === 1 ? out[0].copy_code : null) };
  });
}

/**
 * Why copy numbers run higher than the number of copies: numbers are never reused, so a copy that's gone leaves its
 * number unused. Lists each unused number with the reason found in the audit log (Undo in Quick add, a deleted book,
 * Erase all books), plus how many copies are withdrawn (kept on record, hidden from the normal list).
 */
export function copyNumberGaps(db: DB, limit = 200) {
  const prefix = getSetting(db, 'copy_id_prefix', 'AS');
  const used = new Set<number>();
  for (const { copy_code } of db.prepare('SELECT copy_code FROM copies').all() as { copy_code: string }[]) { const n = copyNumber(copy_code); if (n != null) used.add(n); }
  const retired = new Map((db.prepare('SELECT n, retired_at FROM retired_copy_numbers').all() as { n: number; retired_at: string }[]).map(r => [r.n, r.retired_at]));
  const highest = Math.max(0, ...used, ...retired.keys());
  const missing: number[] = [];
  for (let n = 1; n <= highest; n++) if (!used.has(n)) missing.push(n);
  const undo = db.prepare(`SELECT e.occurred_at, a.display_name staff FROM audit_events e LEFT JOIN staff_accounts a ON a.id = e.staff_id
                           WHERE e.action = 'quickadd.undone' AND e.entity_id = ? COLLATE NOCASE ORDER BY e.id DESC LIMIT 1`);
  const added = db.prepare(`SELECT e.occurred_at FROM audit_events e WHERE e.action = 'copies.added' AND e.details LIKE ? ORDER BY e.id DESC LIMIT 1`);
  const rows = missing.slice(0, limit).map(n => {
    const code = formatCopyCode(prefix, n);
    if (retired.has(n)) return { copy_code: code, reason: 'Its label was printed, then the copy was removed — never used again', when: retired.get(n)!, staff: null };
    const u = undo.get(code) as { occurred_at: string; staff: string | null } | undefined;
    if (u) return { copy_code: code, reason: 'Undo in Quick add (a scan by mistake)', when: u.occurred_at, staff: u.staff };
    const a = added.get(`%"${code}"%`) as { occurred_at: string } | undefined;
    if (a) return { copy_code: code, reason: 'Removed — its book was deleted or erased', when: null, staff: null };
    return { copy_code: code, reason: 'Not in use (no record of why)', when: null, staff: null };
  });
  const withdrawn = (db.prepare(`SELECT COUNT(*) n FROM copies WHERE status = 'withdrawn'`).get() as { n: number }).n;
  const inLibrary = (db.prepare(`SELECT COUNT(*) n FROM copies WHERE status <> 'withdrawn'`).get() as { n: number }).n;
  // Gaps that tidying could close (unused numbers below a copy whose label hasn't been printed).
  const tidyable = (db.prepare('SELECT copy_code FROM copies WHERE label_printed_at IS NULL').all() as { copy_code: string }[])
    .some(c => { const n = copyNumber(c.copy_code); return n != null && missing.some(m => m < n && !retired.has(m)); });
  return { highest: highest > 0 ? formatCopyCode(prefix, highest) : null, numbers_used: highest, in_library: inLibrary, withdrawn, unused: missing.length, tidyable, rows };
}
