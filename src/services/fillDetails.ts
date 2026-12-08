/**
 * Flagged books → Missing details → “Fill in missing details online”: for every listed book with an ISBN, ask the
 * book services (Open Library, Google Books, Apple Books) and fill in ONLY what is blank — a cover, author, genre,
 * description, year, publisher, pages, subtitle, language, format, tags and series. Nothing already there is changed. Runs in the background, gently (Apple allows about 20 lookups a
 * minute), and can be watched from any page.
 */
import type { DB } from '../db/database.js';
import { getEdition, updateEdition } from './catalog.js';
import { lookupIsbn, fetchCover, type LookupResult } from './lookup.js';
import { missingWithIsbn } from './flags.js';
import { audit } from './audit.js';

export interface FillStatus {
  running: boolean; total: number; done: number; filled: number; covers: number; not_found: number; failed: number;
  started_at: string | null; finished_at: string | null; stopped?: string; last?: string;
}
let status: FillStatus = { running: false, total: 0, done: 0, filled: 0, covers: 0, not_found: 0, failed: 0, started_at: null, finished_at: null };
let cancel = false;
export const fillStatus = (): FillStatus => ({ ...status });
export function stopFill() { if (status.running) cancel = true; return fillStatus(); }

const FIELDS = ['subtitle', 'authors', 'publisher', 'pub_year', 'pages', 'description', 'language', 'format_id', 'primary_genre_id', 'age_range'] as const;
const blank = (v: unknown) => v == null || (typeof v === 'string' && !v.trim());

/** Fill one book's blanks from a lookup result. Returns what was filled. */
export async function fillOne(db: DB, staffId: number, id: number, r: LookupResult, coverFetch = fetchCover) {
  if ('error' in r || !r.found) return { fields: [] as string[], cover: false };
  const e = getEdition(db, id);
  // Only blanks: anything with a value (typed by staff or from an earlier lookup) is never changed.
  const p = r.proposal as Record<string, any>, fill: Record<string, unknown> = {};
  for (const f of FIELDS) if (blank(e[f]) && !blank(p[f])) fill[f] = p[f];
  if (!e.tags.length && p.tags?.length) fill.tags = p.tags;
  if (!e.series.length && p.series?.length) fill.series = p.series;
  if (Object.keys(fill).length) updateEdition(db, staffId, id, e.version, fill as any, { fromLookup: true });
  let cover = false;
  if (!e.cover_file) {
    const urls = (r.covers ?? []).map(c => c.url);
    if (!urls.length && r.proposal.cover_url) urls.push(r.proposal.cover_url);
    for (const url of urls) {                      // the best picture that actually downloads
      try { await coverFetch(db, id, url); cover = true; break; } catch { /* try the next one */ }
    }
  }
  return { fields: Object.keys(fill), cover };
}

export function startFill(db: DB, staffId: number, opts: { lookup?: (isbn: string) => Promise<LookupResult>; coverFetch?: typeof fetchCover; pauseMs?: number } = {}) {
  if (status.running) return fillStatus();
  const ids = missingWithIsbn(db);
  cancel = false;
  status = { running: true, total: ids.length, done: 0, filled: 0, covers: 0, not_found: 0, failed: 0, started_at: new Date().toISOString(), finished_at: null };
  const lookup = opts.lookup ?? ((isbn: string) => lookupIsbn(db, isbn));
  const pause = opts.pauseMs ?? 3200;
  const finished = (async () => {
    for (const id of ids) {
      if (cancel) { status.stopped = 'Stopped.'; break; }
      try {
        const row = db.prepare('SELECT isbn, title FROM editions WHERE id = ? AND erased = 0').get(id) as any;
        if (row?.isbn) {
          status.last = row.title;
          const r = await lookup(row.isbn);
          if ('error' in r) {
            if (/reach|busy|turned off/i.test(r.error)) { status.stopped = r.error; break; }   // offline, services busy, or lookups off: stop, try again later
            status.failed++;
          } else if (!r.found) status.not_found++;
          else {
            const f = await fillOne(db, staffId, id, r, opts.coverFetch);
            if (f.fields.length || f.cover) status.filled++;
            if (f.cover) status.covers++;
          }
        }
      } catch { status.failed++; }
      status.done++;
      if (pause && status.done < ids.length && !cancel) await new Promise(res => setTimeout(res, pause));
    }
    status.running = false; status.finished_at = new Date().toISOString();
    audit(db, { staffId, action: 'catalog.missing_filled', entityType: 'edition', entityId: null,
      details: { checked: status.done, filled: status.filled, covers: status.covers, not_found: status.not_found, failed: status.failed } });
  })();
  return Object.assign(fillStatus(), { finished });
}
