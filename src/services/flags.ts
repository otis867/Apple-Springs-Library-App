/**
 * Flagged books. A book is flagged for review when its catalog details — subject headings, categories and the
 * publisher's description from the ISBN lookup, its title, tags and genres, or Google Books' "mature" rating — contain
 * a word from the school's list. Staff can also flag a book by hand. Flags only list books for a person to review:
 * nothing is hidden or removed until someone decides. A book already reviewed is not flagged again for the same words.
 */
import type { DB } from '../db/database.js';
import type { StaffUser } from './auth.js';
import { audit } from './audit.js';
import { getSetting } from './settings.js';
import { ageOf, type AgeRating } from './ageRating.js';
import { withdrawCopy } from './circulation.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';

export type Reason = { category: string; word: string; where: string };
export type ContentInfo = { subjects?: string[]; description?: string | null; maturity?: string | null; age?: AgeRating | null };
type Rule = { category: string; words: string[] };

/** "Category: word, word" lines → rules. Lines without a category go under "Flag words". */
export function parseRules(text: string): Rule[] {
  const rules: Rule[] = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const m = line.match(/^([^:]{1,60}):(.*)$/);
    const category = (m ? m[1] : 'Flag words').trim(), words = (m ? m[2] : line).split(',').map(w => w.trim()).filter(Boolean);
    if (words.length) rules.push({ category, words });
  }
  return rules;
}

const flat = (s: string) => s.toLowerCase().replace(/[-‐–—_/]+/g, ' ').replace(/\s+/g, ' ');
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The word as a whole word or phrase ("rape" never matches "grapes"; "drug abuse" matches "Drug-abuse"). */
export const wordPattern = (word: string) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(flat(word))}(?![\\p{L}\\p{N}])`, 'iu');

export function findReasons(rules: Rule[], texts: { where: string; text: string | null | undefined }[], maturity?: string | null): Reason[] {
  const out: Reason[] = [], seen = new Set<string>();
  if (maturity === 'MATURE') { out.push({ category: 'Rated mature', word: 'Mature', where: 'Google Books rating' }); seen.add('rated mature|mature'); }
  for (const r of rules) for (const word of r.words) {
    const key = `${r.category}|${word}`.toLowerCase();
    if (seen.has(key)) continue;
    const re = wordPattern(word);
    const hit = texts.find(t => t.text && re.test(flat(t.text)));
    if (hit) { seen.add(key); out.push({ category: r.category, word, where: hit.where }); }
  }
  return out;
}

const keyOf = (r: Reason) => `${r.category}|${r.word}`.toLowerCase();

// Details from recent ISBN lookups of books not saved yet (the flag check runs when the book is saved).
const recent = new Map<string, ContentInfo>();
export function rememberContentInfo(db: DB, isbn: string, info: ContentInfo) {
  recent.delete(isbn); recent.set(isbn, info);
  if (recent.size > 500) recent.delete(recent.keys().next().value!);
  const at = new Date().toISOString();
  const ids = db.prepare('SELECT id FROM editions WHERE isbn = ?').all(isbn) as { id: number }[];
  for (const { id } of ids) {
    db.prepare('UPDATE editions SET content_info = ?, content_checked_at = ? WHERE id = ?').run(JSON.stringify(info), at, id);
    // A book without an age rating gets the one the book services gave (one typed by staff is never changed).
    if (info.age) db.prepare(`UPDATE editions SET age_range = ? WHERE id = ? AND coalesce(trim(age_range), '') = ''`).run(info.age.label, id);
    checkEditionSafely(db, id);
  }
}

/** Check one book against the flag words; opens (or adds to) an automatic flag when something new matches. */
export function checkEdition(db: DB, id: number): Reason[] {
  const e = db.prepare('SELECT id, isbn, title, subtitle, description, content_info, is_archived, age_range FROM editions WHERE id = ?').get(id) as any;
  if (!e || e.is_archived) return [];
  let info: ContentInfo = e.content_info ? JSON.parse(e.content_info) : {};
  if (e.isbn && recent.has(e.isbn) && !e.content_info) {
    info = recent.get(e.isbn)!;
    db.prepare('UPDATE editions SET content_info = ?, content_checked_at = ? WHERE id = ?').run(JSON.stringify(info), new Date().toISOString(), id);
    if (info.age && !String(e.age_range ?? '').trim()) { db.prepare('UPDATE editions SET age_range = ? WHERE id = ?').run(info.age.label, id); e.age_range = info.age.label; }
  }
  if (getSetting(db, 'content_flags_auto', 'true') !== 'true') return [];
  const names = (sql: string) => (db.prepare(sql).all(...Array(sql.split('?').length - 1).fill(id)) as { name: string }[]).map(r => r.name).join('; ');
  const reasons = findReasons(parseRules(getSetting(db, 'content_flag_words')), [
    { where: 'title', text: [e.title, e.subtitle].filter(Boolean).join(': ') },
    { where: 'subject headings', text: (info.subjects ?? []).join('; ') },
    { where: 'tags', text: names('SELECT t.name FROM edition_tags et JOIN tags t ON t.id = et.tag_id WHERE et.edition_id = ?') },
    { where: 'genre', text: names(`SELECT g.name FROM genres g WHERE g.id IN (SELECT primary_genre_id FROM editions WHERE id = ?)
                                   OR g.id IN (SELECT genre_id FROM edition_genres WHERE edition_id = ?)`) },
    { where: 'description', text: e.description },
    { where: 'publisher description (online)', text: info.description },
  ], info.maturity);
  // Age rating at or above the school's limit (Flagged books → What gets flagged). The book's own rating (typed or
  // filled in) counts; otherwise the rating the book services gave.
  const limit = Number(getSetting(db, 'content_flag_age', '16')) || 0;
  const own = ageOf(e.age_range), age = own ?? info.age?.age ?? null;
  const fromServices = own == null || (!!info.age && info.age.age === own);
  // (Google's “mature” rating is already its own reason: not repeated as “18+”.)
  if (limit && age != null && age >= limit && !(fromServices && info.maturity === 'MATURE'))
    reasons.unshift({ category: 'Age rating', word: `${age}+`, where: fromServices ? info.age!.basis : 'the book’s age rating' });
  if (!reasons.length) return [];
  const open = db.prepare(`SELECT id, reasons FROM content_flags WHERE edition_id = ? AND status = 'open' AND source = 'automatic'`).get(id) as any;
  if (open) {
    const had: Reason[] = JSON.parse(open.reasons), keys = new Set(had.map(keyOf));
    const added = reasons.filter(r => !keys.has(keyOf(r)));
    if (added.length) db.prepare('UPDATE content_flags SET reasons = ? WHERE id = ?').run(JSON.stringify([...had, ...added]), open.id);
    return reasons;
  }
  // Already reviewed for these words: don't ask again. Only words nobody has reviewed for this book open a new flag.
  const reviewed = new Set((db.prepare(`SELECT reasons FROM content_flags WHERE edition_id = ? AND status <> 'open'`).all(id) as any[])
    .flatMap(f => (JSON.parse(f.reasons) as Reason[]).map(keyOf)));
  if (reasons.every(r => reviewed.has(keyOf(r)))) return reasons;
  const r = db.prepare(`INSERT INTO content_flags (edition_id, source, reasons) VALUES (?, 'automatic', ?)`).run(id, JSON.stringify(reasons));
  audit(db, { staffId: null, action: 'edition.flagged', entityType: 'edition', entityId: id, details: { flag_id: Number(r.lastInsertRowid), reasons: reasons.map(x => x.word) } });
  return reasons;
}

/** The flag check must never stop a book from being saved. */
export function checkEditionSafely(db: DB, id: number) {
  try { checkEdition(db, id); }
  catch (e: any) { console.error(JSON.stringify({ level: 'error', at: new Date().toISOString(), msg: `Flag check failed for book ${id}: ${String(e?.message ?? e).slice(0, 200)}` })); }
}

/** Check every book with what is already stored (fast, no internet): after the word list changes, and at start-up. */
export function checkAllBooks(db: DB) {
  const before = openCount(db);
  for (const { id } of db.prepare('SELECT id FROM editions WHERE is_archived = 0').all() as { id: number }[]) checkEditionSafely(db, id);
  return { new_flags: openCount(db) - before };
}

/**
 * Fetch the online details (subject headings, maturity rating) for books that don't have them yet — books added
 * before flagging existed — a few at a time, gently. `lookup` is the ISBN lookup, which stores what it finds.
 */
let online = { running: false, done: 0, total: 0, last_error: null as string | null };
export const onlineCheckStatus = () => ({ ...online });
export function booksWithoutOnlineCheck(db: DB) {
  return (db.prepare(`SELECT COUNT(*) n FROM editions WHERE isbn IS NOT NULL AND is_archived = 0 AND content_checked_at IS NULL`).get() as any).n as number;
}
export async function checkOnline(db: DB, lookup: (isbn: string) => Promise<any>, limit = 40, pauseMs = 3200) {   // ≈ 20 a minute: Apple Books' limit
  if (online.running || getSetting(db, 'metadata_lookup_enabled', 'true') !== 'true' || getSetting(db, 'content_flags_auto', 'true') !== 'true') return;
  const due = db.prepare(`SELECT id, isbn FROM editions WHERE isbn IS NOT NULL AND is_archived = 0 AND content_checked_at IS NULL ORDER BY id LIMIT ?`).all(limit) as any[];
  if (!due.length) return;
  online = { running: true, done: 0, total: booksWithoutOnlineCheck(db), last_error: null };
  try {
    for (const e of due) {
      const r = await lookup(e.isbn).catch((x: any) => ({ error: String(x?.message ?? x) }));
      if (r?.error && /reach/.test(r.error)) { online.last_error = 'No internet connection — will try again later.'; break; }
      // Nothing found online: remember that it was tried, so it isn't asked again every time.
      db.prepare('UPDATE editions SET content_checked_at = ? WHERE id = ? AND content_checked_at IS NULL').run(new Date().toISOString(), e.id);
      online.done++;
      await new Promise(ok => setTimeout(ok, pauseMs).unref());
    }
  } finally { online.running = false; }
}

// ------------------------------------------------------------------ staff review
export const openCount = (db: DB) => (db.prepare(`SELECT COUNT(DISTINCT edition_id) n FROM content_flags WHERE status = 'open'`).get() as any).n as number;

export function flagBook(db: DB, staffId: number, editionId: number, note: string) {
  if (!String(note ?? '').trim()) throw badRequest('Say briefly why this book should be reviewed.');
  if (!db.prepare('SELECT 1 FROM editions WHERE id = ?').get(editionId)) throw notFound('Book');
  const r = db.prepare(`INSERT INTO content_flags (edition_id, source, note, flagged_by) VALUES (?, 'staff', ?, ?)`).run(editionId, String(note).trim().slice(0, 1000), staffId);
  audit(db, { staffId, action: 'edition.flagged', entityType: 'edition', entityId: editionId, details: { flag_id: Number(r.lastInsertRowid), by: 'staff' } });
  return { id: Number(r.lastInsertRowid) };
}

export function listFlags(db: DB, which: string) {
  const rows = db.prepare(`SELECT f.*, e.title, e.subtitle, e.authors, e.isbn, e.description, e.is_public, e.is_archived, e.age_range, e.reading_level,
        e.cover_file IS NOT NULL has_cover, fb.display_name flagged_by_name, db.display_name decided_by_name,
        (SELECT COUNT(*) FROM copies c WHERE c.edition_id = e.id AND c.status <> 'withdrawn') copies,
        (SELECT COUNT(*) FROM copies c WHERE c.edition_id = e.id AND c.status = 'checked_out') checked_out
      FROM content_flags f JOIN editions e ON e.id = f.edition_id
      LEFT JOIN staff_accounts fb ON fb.id = f.flagged_by LEFT JOIN staff_accounts db ON db.id = f.decided_by
      WHERE ${which === 'reviewed' ? `f.status <> 'open'` : `f.status = 'open'`}
      ORDER BY ${which === 'reviewed' ? 'f.decided_at DESC' : 'f.created_at'} LIMIT 500`).all() as any[];
  const info = (id: number) => { const c = (db.prepare('SELECT content_info FROM editions WHERE id = ?').get(id) as any)?.content_info; return c ? JSON.parse(c) : {}; };
  return rows.map(r => {
    const ci = info(r.edition_id);
    return { ...r, reasons: JSON.parse(r.reasons), subjects: (ci.subjects ?? []).slice(0, 30), online_description: r.description ? null : ci.description ?? null,
      age_rating: r.age_range || ci.age?.label || null, age_basis: ci.age && (!r.age_range || r.age_range === ci.age.label) ? `${ci.age.basis}${ci.age.estimated ? ' (estimate)' : ''}` : r.age_range ? 'set on the book' : null };
  });
}

const DECISIONS = { kept: 'edition.flag_kept', hidden: 'edition.flag_hidden', removed: 'edition.flag_removed' } as const;

/**
 * Decide a flag: keep the book as it is, hide it from students (student catalog and student holds), or remove it from
 * the library (copies on the shelf are withdrawn; copies that are checked out are listed so they can be withdrawn
 * when they come back). Every open flag on the same book is closed with the same decision.
 */
export function decideFlag(db: DB, actor: StaffUser, flagId: number, decision: string, note?: string) {
  if (!(decision in DECISIONS)) throw badRequest('Choose keep, hide from students, or remove.');
  const f = db.prepare('SELECT * FROM content_flags WHERE id = ?').get(flagId) as any;
  if (!f) throw notFound('Flag');
  if (f.status !== 'open') throw conflict('already_decided', 'Someone has already reviewed this flag.', 'Reload the page.');
  const reasonText = `Flag review${note?.trim() ? `: ${note.trim()}` : ''}`;
  const result = { withdrawn: [] as string[], still_out: [] as string[] };
  db.transaction(() => {
    if (decision === 'hidden' || decision === 'removed')
      db.prepare('UPDATE editions SET is_public = 0, featured = 0, version = version + 1 WHERE id = ?').run(f.edition_id);
    if (decision === 'removed') {
      const copies = db.prepare(`SELECT copy_code, status FROM copies WHERE edition_id = ? AND status <> 'withdrawn'`).all(f.edition_id) as any[];
      for (const c of copies) {
        if (['checked_out', 'held_for_pickup'].includes(c.status)) { result.still_out.push(c.copy_code); continue; }
        withdrawCopy(db, actor, c.copy_code, reasonText);
        result.withdrawn.push(c.copy_code);
      }
      if (!result.still_out.length) db.prepare('UPDATE editions SET is_archived = 1 WHERE id = ?').run(f.edition_id);
    }
    db.prepare(`UPDATE content_flags SET status = ?, decided_by = ?, decided_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), decision_note = ?
                WHERE edition_id = ? AND status = 'open'`).run(decision, actor.id, note?.trim() || null, f.edition_id);
    audit(db, { staffId: actor.id, action: DECISIONS[decision as keyof typeof DECISIONS], entityType: 'edition', entityId: f.edition_id,
                details: { flag_id: flagId, note: note?.trim() || undefined, withdrawn: result.withdrawn.length || undefined, still_out: result.still_out.length ? result.still_out : undefined } });
  }).immediate();
  return result;
}

/** Put a reviewed book back on the review list (the earlier decision's effects stay until changed). */
export function reopenFlag(db: DB, staffId: number, flagId: number) {
  const f = db.prepare('SELECT * FROM content_flags WHERE id = ?').get(flagId) as any;
  if (!f) throw notFound('Flag');
  if (f.status === 'open') return { ok: true };
  db.prepare(`UPDATE content_flags SET status = 'open', decided_by = NULL, decided_at = NULL, decision_note = NULL WHERE id = ?`).run(flagId);
  audit(db, { staffId, action: 'edition.flag_reopened', entityType: 'edition', entityId: f.edition_id, details: { flag_id: flagId, was: f.status } });
  return { ok: true };
}

/** For the book's page: is it waiting for review, and what was decided last. */
export function bookFlagStatus(db: DB, editionId: number) {
  const open = db.prepare(`SELECT COUNT(*) n FROM content_flags WHERE edition_id = ? AND status = 'open'`).get(editionId) as any;
  const last = db.prepare(`SELECT f.status, f.decided_at, f.decision_note, a.display_name decided_by_name FROM content_flags f
                           LEFT JOIN staff_accounts a ON a.id = f.decided_by WHERE f.edition_id = ? AND f.status <> 'open' ORDER BY f.decided_at DESC LIMIT 1`).get(editionId) as any;
  return { open: open.n > 0, last_decision: last ?? null };
}

/** Change the flag words and/or automatic flagging, then re-check every book with the new list. */
export function saveFlagRules(db: DB, staffId: number, words: string | undefined, auto: boolean | undefined, ageLimit?: string | number) {
  const changes: Record<string, string> = {};
  if (ageLimit !== undefined) {
    const v = String(ageLimit).trim();
    if (v !== '0' && v !== '' && !/^(1[0-8]|[89])$/.test(v)) throw badRequest('Choose an age from 8+ to 18+, or off.');
    changes.content_flag_age = v === '' ? '0' : v;
  }
  if (words !== undefined) {
    if (!parseRules(words).length) throw badRequest('Add at least one flag word, or turn automatic flagging off instead.');
    changes.content_flag_words = String(words).slice(0, 20000);
  }
  if (auto !== undefined) changes.content_flags_auto = auto ? 'true' : 'false';
  db.transaction(() => {
    for (const [k, v] of Object.entries(changes)) {
      const old = getSetting(db, k);
      if (old === v) continue;
      db.prepare(`UPDATE settings SET value = ?, updated_at = datetime('now'), updated_by = ? WHERE key = ?`).run(v, staffId, k);
      audit(db, { staffId, action: 'settings.changed', entityType: 'setting', entityId: k, details: { from: old, to: v, reason: 'Flagged books settings' } });
    }
  }).immediate();
  return checkAllBooks(db);
}

// ------------------------------------------------------------------ missing details
const MISSING: [string, string][] = [
  ['cover', 'e.cover_file IS NULL'], ['author', "coalesce(trim(e.authors), '') = ''"], ['genre', 'e.primary_genre_id IS NULL'],
  ['description', "coalesce(trim(e.description), '') = ''"], ['year', 'e.pub_year IS NULL'],
];
const MISSING_WHERE = `e.is_archived = 0 AND e.erased = 0 AND e.details_ok = 0 AND (${MISSING.map(([, sql]) => sql).join(' OR ')})`;

/** Books on the Missing details list that have an ISBN, so the book services can be asked about them. */
export const missingWithIsbn = (db: DB) => db.prepare(`SELECT e.id FROM editions e WHERE ${MISSING_WHERE} AND e.isbn IS NOT NULL ORDER BY e.created_at DESC, e.id DESC`).pluck().all() as number[];
export const missingDetailsCount = (db: DB) => (db.prepare(`SELECT COUNT(*) n FROM editions e WHERE ${MISSING_WHERE}`).get() as any).n as number;

/** Books missing a cover, author, genre, description or year, to fix (newest first). */
export function missingDetails(db: DB, page = 1) {
  const rows = db.prepare(`SELECT e.id, e.title, e.authors, e.isbn, e.cover_file IS NOT NULL has_cover, ${MISSING.map(([k, sql]) => `(${sql}) missing_${k}`).join(', ')}
      FROM editions e WHERE ${MISSING_WHERE} ORDER BY e.created_at DESC, e.id DESC LIMIT 50 OFFSET ?`).all((Math.max(1, page) - 1) * 50) as any[];
  return { total: missingDetailsCount(db), page, rows: rows.map(r => ({ id: r.id, title: r.title, authors: r.authors, isbn: r.isbn, has_cover: !!r.has_cover,
    missing: MISSING.map(([k]) => k).filter(k => r[`missing_${k}`]) })) };
}

/** “Looks fine”: stop listing this book under Missing details (or list it again). */
export function setDetailsOk(db: DB, staffId: number, editionId: number, ok: boolean) {
  if (!db.prepare('UPDATE editions SET details_ok = ? WHERE id = ? AND erased = 0').run(ok ? 1 : 0, editionId).changes) throw notFound('Book');
  audit(db, { staffId, action: ok ? 'edition.details_ok' : 'edition.details_check', entityType: 'edition', entityId: editionId });
  return { ok: true };
}
