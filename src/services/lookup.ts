/**
 * ISBN metadata lookup. Sources (all free, no account):
 *  - Open Library (Books API + edition + work records; data CC0; covers per Open Library terms)
 *  - Google Books (optional, setting `metadata_googlebooks`; shown with "Google Books" attribution)
 *  - Apple Books (optional, setting `metadata_applebooks`; the public iTunes Search API: publisher description, genres, cover art)
 * Every cover picture the sources have is offered (best first) so staff can pick; the first is used by Quick add.
 * Returns ONLY details the sources actually returned — nothing is guessed — as proposals for staff review.
 * Genre and format are mapped from the sources' own subject/format words to this library's lists. Never blocks saving.
 */
import fs from 'fs';
import path from 'path';
import type { DB } from '../db/database.js';
import { DATA_DIR } from '../db/database.js';
import { getSetting } from './settings.js';
import { normalizeIsbn } from './catalog.js';
import { rememberContentInfo } from './flags.js';
import { ageRating } from './ageRating.js';

export const COVER_DIR = path.join(DATA_DIR, 'covers');
let lastStatus: { ok: boolean; at: string; error?: string; google?: string } | null = null;
let googleNote: string | undefined;
export const lookupStatus = () => lastStatus && { ...lastStatus, google: googleNote };

// Base URLs can point at a local mirror (or a test server).
const OL = () => (process.env.OPENLIBRARY_BASE || 'https://openlibrary.org').replace(/\/$/, '');
const OL_COVERS = () => (process.env.OPENLIBRARY_COVERS_BASE || 'https://covers.openlibrary.org').replace(/\/$/, '');
const GB = () => (process.env.GOOGLE_BOOKS_BASE || 'https://www.googleapis.com').replace(/\/$/, '');
const APPLE = () => (process.env.APPLE_BOOKS_BASE || 'https://itunes.apple.com').replace(/\/$/, '');
export const UA = { 'User-Agent': 'AppleSpringsISDLibrary/1.0 (school library catalog)' };

export interface Proposal {
  title?: string; subtitle?: string; authors?: string; publisher?: string; pub_year?: number; pages?: number;
  description?: string; language?: string; edition_info?: string; format_id?: number; primary_genre_id?: number;
  tags?: string[]; series?: { name: string; order: number | null }[]; cover_url?: string; age_range?: string;
}
export interface CoverChoice { url: string; source: string; note?: string }
export type LookupResult = { found: boolean; proposal: Proposal; sources: Record<string, string>; covers?: CoverChoice[] } | { error: string };

const LANGS: Record<string, string> = { eng: 'English', en: 'English', spa: 'Spanish', es: 'Spanish', fre: 'French', fra: 'French', fr: 'French',
  ger: 'German', deu: 'German', de: 'German', ita: 'Italian', it: 'Italian', por: 'Portuguese', pt: 'Portuguese', chi: 'Chinese', zho: 'Chinese',
  zh: 'Chinese', jpn: 'Japanese', ja: 'Japanese', kor: 'Korean', ko: 'Korean', vie: 'Vietnamese', vi: 'Vietnamese', ara: 'Arabic', ar: 'Arabic',
  rus: 'Russian', ru: 'Russian', hin: 'Hindi', hi: 'Hindi', tgl: 'Tagalog', tl: 'Tagalog', lat: 'Latin', la: 'Latin' };
export const languageName = (code: string) => LANGS[code.toLowerCase()] ?? code.toUpperCase();

/** "Wings of Fire -- bk. 3", "Harry Potter ; 1", "Warriors (2)" → { name, order }. Order is null unless a number is stated. */
export function parseSeries(raw: string): { name: string; order: number | null } | null {
  const s = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const m = s.match(/^(.*?)\s*(?:--|[;,#(-])\s*(?:book|bk\.?|vol\.?|volume|no\.?|number|#)?\s*(\d{1,3}(?:\.\d)?)\s*\)?\.?$/i);
  if (m && m[1].trim()) return { name: m[1].trim().replace(/[.,;:-]+$/, ''), order: Number(m[2]) };
  return { name: s.replace(/[.,;:-]+$/, ''), order: null };
}

const NOISE = /^(fiction|juvenile fiction|juvenile literature|accessible book|protected daisy|in library|large type books|lending library|open library staff picks|reading level-.*|nyt:.*|.*=.*|.*:.*)$/i;
/** Subject headings → a few readable tags. */
export function subjectTags(subjects: string[]): string[] {
  const seen = new Set<string>(), out: string[] = [];
  for (const raw of subjects) {
    const t = String(raw).replace(/\s+/g, ' ').trim().replace(/\.$/, '');
    if (!t || t.length > 40 || NOISE.test(t)) continue;
    const nice = t.charAt(0).toUpperCase() + t.slice(1);
    const key = nice.toLowerCase();
    if (!seen.has(key)) { seen.add(key); out.push(nice); }
    if (out.length >= 6) break;
  }
  return out;
}

/**
 * Map the sources' own subject/category words to one of this library's genres (by name), by weighing the evidence:
 * a specific genre needs at least 2 matching subjects (1 if the source lists only a few), and "Graphic novels and comics"
 * needs the format to say so or most subjects to agree — so one subject about a comic adaptation doesn't relabel a novel.
 * Null when nothing clearly matches.
 */
const GENRE_RULES: [string, RegExp][] = [
  ['Graphic novels and comics', /comic|graphic novel|manga/], ['Science fiction', /science fiction|sci-fi/], ['Fantasy', /\bfantasy\b/],
  ['Mystery', /myster(y|ies)|detective/], ['Horror', /horror|ghost stories/], ['Romance', /romance|love stories/],
  ['Biography', /biography|autobiography|memoir/], ['History', /\bhistory\b/],
];
export function mapGenre(words: string[], formatHint = ''): string | null {
  const subs = words.map(w => String(w).toLowerCase()).filter(Boolean);
  if (!subs.length) return null;
  const need = subs.length <= 6 ? 1 : 2;
  let best: string | null = null, bestScore = 0;
  for (const [genre, re] of GENRE_RULES) {
    let score = subs.filter(w => re.test(w) && !(genre === 'History' && /fiction|novel/.test(w))).length;
    if (genre === 'Graphic novels and comics' && !/comic|graphic/i.test(formatHint) && score * 2 < subs.length) score = 0;
    if (score >= need && score > bestScore) { best = genre; bestScore = score; }
  }
  if (best) return best;
  const fiction = subs.filter(w => /fiction|novel|ficci[oó]n|novela/.test(w) && !/non-?fiction/.test(w)).length;
  const nonfiction = subs.filter(w => /non-?fiction/.test(w)).length;
  if (nonfiction > fiction) return 'Nonfiction';
  if (fiction > 0) return 'Fiction';
  return null;
}
export function mapFormat(raw: string): string | null {
  const f = String(raw ?? '').toLowerCase();
  if (/comic/.test(f)) return 'Comic book';
  if (/graphic novel/.test(f)) return 'Graphic novel';
  if (/hard ?cover|hardback|library binding|cloth/.test(f)) return 'Hardcover';
  if (/paper ?back|mass market|softcover|trade paper/.test(f)) return 'Paperback';
  if (/magazine/.test(f)) return 'Magazine';
  return null;
}
const year = (v: unknown) => { const m = String(v ?? '').match(/\b(1[5-9]\d\d|20\d\d)\b/); return m ? Number(m[1]) : undefined; };
const text = (v: unknown) => typeof v === 'string' ? v : (v as any)?.value;
const stripHtml = (s: string) => s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n\n').replace(/<[^>]+>/g, '')
  .replace(/&#x([0-9a-f]{1,6});/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d{1,7});/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&nbsp;/g, ' ').replace(/\u00a0/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
/** Apple's generic shelf words aren't subjects. */
const APPLE_NOISE = /^(books|kids|ebooks?)$/i;
/** Largest Google cover link: https, no page-curl effect, asking for a big image. */
export function googleCover(links: any): string | undefined {
  const raw = links?.extraLarge ?? links?.large ?? links?.medium ?? links?.small ?? links?.thumbnail;
  if (typeof raw !== 'string' || !/^https?:\/\/books\.google(usercontent)?\.com\//.test(raw)) return undefined;
  const u = new URL(raw.replace(/^http:/, 'https:'));
  u.searchParams.delete('edge');
  if (u.hostname === 'books.google.com') { u.searchParams.set('zoom', '0'); u.searchParams.set('fife', 'w800'); }
  return u.toString();
}
/** Apple artwork links end in 100x100bb.jpg; the same picture is available much larger. */
export function appleCover(url: unknown): string | undefined {
  if (typeof url !== 'string' || !/^https:\/\/is\d-ssl\.mzstatic\.com\//.test(url)) return undefined;
  return url.replace(/\/\d+x\d+(bb)?\.(jpg|png)$/, '/1000x1000bb.jpg');
}

/** A book service answered, but with an error (so the internet itself is working). */
export class ServiceHttpError extends Error { constructor(public status: number) { super(`HTTP ${status}`); } }
/** Worth trying again: no answer at all, a timeout, or the service's own trouble (5xx) — not “not found” or “too many requests”. */
const retryable = (e: unknown) => !(e instanceof ServiceHttpError) || e.status >= 500;

/**
 * A service that said “too many requests” (HTTP 429 — Google Books limits free use) is left alone for a while
 * instead of failing every search.
 */
const busyUntil = new Map<string, number>();
export const serviceBusy = (service: string) => (busyUntil.get(service) ?? 0) > Date.now();
/** The last outcomes per book service (for the network check): when, worked or not, how long, what went wrong. */
export type ServiceOutcome = { at: string; service: string; ok: boolean; ms: number; error?: string };
const recent: ServiceOutcome[] = [];
export const recentServiceOutcomes = () => [...recent];
/** For tests: forget busy services and past outcomes. */
export const resetServiceState = () => { busyUntil.clear(); recent.length = 0; };
export function describeFetchError(e: unknown): string {
  if (e instanceof ServiceHttpError) return e.status === 429 ? 'too many requests (busy)' : `answered with error ${e.status}`;
  const name = (e as any)?.name, code = (e as any)?.cause?.code ?? (e as any)?.code;
  if (name === 'TimeoutError' || name === 'AbortError') return 'no answer in time';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'name not found (DNS) — no internet?';
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'ETIMEDOUT' || code === 'ENETUNREACH' || code === 'EHOSTUNREACH') return `connection failed (${code})`;
  if (/certificate|CERT|SSL|TLS/i.test(String(code ?? (e as any)?.cause?.message ?? (e as any)?.message))) return 'secure connection blocked (a school web filter?)';
  return String((e as any)?.cause?.message ?? (e as any)?.message ?? 'network error').slice(0, 120);
}

/**
 * Start a request; if it hasn't answered after `after` ms (or failed in a way worth retrying), start a second one, and
 * take whichever answers first. Open Library is often slow (2–15 s) or drops a request now and then.
 */
function hedged<T>(fn: () => Promise<T>, after: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false, running = 0, second = false;
    const startSecond = () => { if (second || settled) return; second = true; run(); };
    const timer = setTimeout(startSecond, after); timer.unref?.();
    const run = () => {
      running++;
      fn().then(v => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } }, e => {
        running--;
        if (settled) return;
        if (!second && retryable(e)) startSecond();
        else if (running === 0) { settled = true; clearTimeout(timer); reject(e); }
      });
    };
    run();
  });
}

async function getJson(fetchImpl: typeof fetch, url: string, o: { service?: string; timeoutMs?: number; hedgeMs?: number } = {}): Promise<any | null> {
  const once = async () => {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(o.timeoutMs ?? 8000), headers: UA, redirect: 'follow' });
    if (res.status === 404) return null;
    if (!res.ok) throw new ServiceHttpError(res.status);
    return res.json();
  };
  const t0 = Date.now();
  try {
    const v = o.hedgeMs ? await hedged(once, o.hedgeMs) : await once();
    if (o.service) noteOutcome(o.service, true, Date.now() - t0);
    return v;
  } catch (e) {
    if (o.service) {
      noteOutcome(o.service, false, Date.now() - t0, describeFetchError(e));
      if (e instanceof ServiceHttpError && e.status === 429) busyUntil.set(o.service, Date.now() + 10 * 60_000);
    }
    throw e;
  }
}
function noteOutcome(service: string, ok: boolean, ms: number, error?: string) {
  recent.push({ at: new Date().toISOString(), service, ok, ms, ...(error ? { error } : {}) });
  if (recent.length > 60) recent.shift();
}
// Open Library: up to 15 s per try, a second try after 5 s. Google Books and Apple Books answer quickly or not at all.
const OL_OPTS = { service: 'Open Library', timeoutMs: 15_000, hedgeMs: 5_000 };
const GB_OPTS = { service: 'Google Books' };
const AP_OPTS = { service: 'Apple Books' };
export const SERVICE_BASES = () => ({ openLibrary: OL(), covers: OL_COVERS(), google: GB(), apple: APPLE() });

export async function lookupIsbn(db: DB, rawIsbn: string, fetchImpl: typeof fetch = fetch): Promise<LookupResult> {
  if (getSetting(db, 'metadata_lookup_enabled', 'true') !== 'true') return { error: 'ISBN lookup is turned off in Settings. Enter details manually.' };
  const isbn = normalizeIsbn(rawIsbn);
  if (!isbn) return { error: 'Enter an ISBN first.' };
  const useGoogle = getSetting(db, 'metadata_googlebooks', 'true') === 'true' && !serviceBusy('Google Books');
  const useApple = getSetting(db, 'metadata_applebooks', 'true') === 'true';
  const settle = <T>(p: Promise<T>) => p.then(v => ({ ok: true as const, v }), e => ({ ok: false as const, e }));
  const gbKey = process.env.GOOGLE_BOOKS_API_KEY ? `&key=${encodeURIComponent(process.env.GOOGLE_BOOKS_API_KEY)}` : '';
  const none = Promise.resolve({ ok: true as const, v: null });
  const [dataR, edR, gbR, apR] = await Promise.all([
    settle(getJson(fetchImpl, `${OL()}/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`, OL_OPTS)),
    settle(getJson(fetchImpl, `${OL()}/isbn/${isbn}.json`, OL_OPTS)),
    useGoogle ? settle(getJson(fetchImpl, `${GB()}/books/v1/volumes?q=isbn:${isbn}${gbKey}`, GB_OPTS)) : none,
    useApple ? settle(getJson(fetchImpl, `${APPLE()}/lookup?isbn=${isbn}&country=US`, AP_OPTS)) : none,
  ]);
  if (!dataR.ok && !edR.ok && (!useGoogle || !gbR.ok) && (!useApple || !apR.ok)) {          // every source we asked was unreachable
    lastStatus = { ok: false, at: new Date().toISOString(), error: String((dataR as any).e?.message ?? 'network') };
    const answered = [dataR, edR, gbR, apR].some((r: any) => r.e instanceof ServiceHttpError);
    return { error: answered
      ? 'The online book services are busy or slow right now (the internet is working). You can save the book now and retry the lookup later.'
      : 'Could not reach the ISBN lookup services (the network may be offline). You can save the book now and retry the lookup later.' };
  }
  lastStatus = { ok: true, at: new Date().toISOString() };
  const d = dataR.ok ? dataR.v?.[`ISBN:${isbn}`] ?? null : null;
  const ed = edR.ok ? edR.v : null;
  // Only trust a Google result that lists this exact ISBN.
  const gbItem = (gbR.ok ? gbR.v?.items ?? [] : []).find((i: any) =>
    (i?.volumeInfo?.industryIdentifiers ?? []).some((x: any) => String(x.identifier).replace(/[^0-9X]/gi, '').toUpperCase() === isbn)) ?? null;
  if (useGoogle) googleNote = gbR.ok ? 'working' : /429/.test(String((gbR as any).e?.message)) ? 'daily limit reached — add a free GOOGLE_BOOKS_API_KEY' : 'unreachable';
  // Apple looks the ISBN up itself; it answers with the matching ebook (same book, its publisher's description and art).
  const ap = (apR.ok ? apR.v?.results ?? [] : []).find((r: any) => r?.kind === 'ebook' && r.trackName) ?? null;
  // Second round: the Open Library work (description, subjects, covers of other editions) and Google's full record
  // (longer description, bigger cover links, more specific categories).
  const workKey = ed?.works?.[0]?.key;
  const [work, gbFull] = await Promise.all([
    typeof workKey === 'string' && /^\/works\/OL\d+W$/.test(workKey) ? getJson(fetchImpl, `${OL()}${workKey}.json`, OL_OPTS).catch(() => null) : null,
    gbItem?.id && /^[\w-]{4,40}$/.test(gbItem.id) ? getJson(fetchImpl, `${GB()}/books/v1/volumes/${gbItem.id}${gbKey ? '?' + gbKey.slice(1) : ''}`, GB_OPTS).catch(() => null) : null,
  ]);
  const gb = gbItem ? { ...gbItem.volumeInfo, ...(gbFull?.volumeInfo ?? {}), categories: [...new Set([...(gbFull?.volumeInfo?.categories ?? []), ...(gbItem.volumeInfo?.categories ?? [])])] } : null;
  if (!d && !ed && !gb && !ap) return { found: false, proposal: {}, sources: {} };

  const p: Proposal = {}, sources: Record<string, string> = {};
  const set = <K extends keyof Proposal>(k: K, v: Proposal[K] | undefined | null | '', src: string) => {
    if (p[k] !== undefined || v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) return;
    p[k] = v as Proposal[K]; sources[k] = src;
  };
  const OLN = 'Open Library', GBN = 'Google Books', APN = 'Apple Books';
  set('title', d?.title ?? ed?.title, OLN); set('title', gb?.title, GBN); set('title', ap?.trackName, APN);
  set('subtitle', d?.subtitle ?? ed?.subtitle, OLN); set('subtitle', gb?.subtitle, GBN);
  set('authors', (d?.authors ?? []).map((a: any) => a.name).filter(Boolean).join('; '), OLN); set('authors', (gb?.authors ?? []).join('; '), GBN);
  set('authors', typeof ap?.artistName === 'string' ? ap.artistName.split(/\s*(?:&|,| and )\s*/).filter(Boolean).join('; ') : undefined, APN);
  set('publisher', ((d?.publishers ?? []).map((x: any) => x.name).filter(Boolean).join('; ')) || (ed?.publishers ?? []).join('; '), OLN); set('publisher', gb?.publisher, GBN);
  set('pub_year', year(d?.publish_date) ?? year(ed?.publish_date), OLN); set('pub_year', year(gb?.publishedDate), GBN);
  const olPages = Number(d?.number_of_pages ?? ed?.number_of_pages);
  set('pages', olPages > 0 && olPages < 20000 ? olPages : undefined, OLN); set('pages', gb?.pageCount > 0 && gb.pageCount < 20000 ? gb.pageCount : undefined, GBN);
  // Google Books descriptions are usually the publisher's blurb; Open Library's are community-written, so Google goes first.
  set('description', gb?.description ? stripHtml(gb.description).slice(0, 4000) : undefined, GBN);
  set('description', ap?.description ? stripHtml(String(ap.description)).slice(0, 4000) : undefined, APN);
  const olDesc = text(work?.description) ?? text(ed?.description);
  set('description', olDesc ? String(olDesc).trim().slice(0, 4000) : undefined, OLN);
  const langKey = String(ed?.languages?.[0]?.key ?? '').split('/').pop();
  set('language', langKey ? languageName(langKey) : undefined, OLN); set('language', gb?.language ? languageName(gb.language) : undefined, GBN);
  set('edition_info', ed?.edition_name, OLN);
  const byName = (table: string, name: string | null) => name ? (db.prepare(`SELECT id FROM ${table} WHERE name = ? AND is_active = 1`).get(name) as any)?.id : undefined;
  set('format_id', byName('formats', mapFormat(ed?.physical_format)), OLN);
  if (gb?.printType === 'MAGAZINE') set('format_id', byName('formats', 'Magazine'), GBN);
  const olSubjects = [...(d?.subjects ?? []).map((s: any) => s.name ?? s), ...(work?.subjects ?? [])].map(String);
  set('primary_genre_id', byName('genres', mapGenre(olSubjects, ed?.physical_format ?? '')), OLN);
  set('primary_genre_id', byName('genres', mapGenre(gb?.categories ?? [])), GBN);
  const apGenres = (Array.isArray(ap?.genres) ? ap.genres : []).map(String).filter((g: string) => !APPLE_NOISE.test(g));
  set('primary_genre_id', byName('genres', mapGenre(apGenres)), APN);
  // Google's categories look like "Juvenile Fiction / Action & Adventure / General": each part is its own tag.
  const gbTags = (gb?.categories ?? []).flatMap((c: string) => String(c).split(/\s*\/\s*/)).filter((t: string) => !/^general$/i.test(t));
  set('tags', subjectTags(olSubjects), OLN); set('tags', subjectTags(gbTags), GBN); set('tags', subjectTags(apGenres), APN);
  const series = (ed?.series ?? []).map((s: string) => parseSeries(s)).filter(Boolean).slice(0, 3) as { name: string; order: number | null }[];
  // A subtitle like "Wings of Fire #1" states the number when the series record doesn't.
  const sub = String(p.subtitle ?? '').match(/^(.*?)\s*(?:#|book|bk\.?|vol\.?|volume)\s*(\d{1,3})$/i);
  for (const sr of series) if (sr.order == null && sub && sub[1].trim().toLowerCase().replace(/[,:]$/, '') === sr.name.toLowerCase()) sr.order = Number(sub[2]);
  set('series', series, OLN);
  const coverId = Array.isArray(ed?.covers) ? ed.covers.find((c: number) => c > 0) : undefined;
  // For the flag check (flagged books): everything the sources say about the content, including what isn't proposed.
  // Age rating (“12+”, “16+”…): what the publisher states, otherwise estimated from the store categories.
  const rating = ageRating({
    descriptions: [{ source: GBN, text: gb?.description ? stripHtml(gb.description) : null }, { source: APN, text: ap?.description ? stripHtml(String(ap.description)) : null },
      { source: OLN, text: olDesc ? String(olDesc) : null }],
    subjects: olSubjects, appleGenres: Array.isArray(ap?.genres) ? ap.genres.map(String) : null, googleCategories: gb?.categories ?? null, maturity: gb?.maturityRating ?? null,
  });
  set('age_range', rating?.label, rating?.source ?? OLN);
  rememberContentInfo(db, isbn, { subjects: [...new Set([...olSubjects, ...(gb?.categories ?? []).map(String), ...apGenres])].slice(0, 80),
    description: p.description ?? null, maturity: gb?.maturityRating ?? null, age: rating });
  // Every cover picture the sources have, best first: this exact edition's, then the publisher's art from Apple and
  // Google, then a picture of another edition of the same book (Open Library) as a last resort.
  const covers: CoverChoice[] = [];
  const addCover = (url: string | undefined, source: string, note?: string) => { if (url && !covers.some(c => c.url === url)) covers.push({ url, source, ...(note ? { note } : {}) }); };
  addCover(d?.cover?.large ?? d?.cover?.medium ?? (coverId ? `${OL_COVERS()}/b/id/${coverId}-L.jpg` : undefined), OLN);
  addCover(appleCover(ap?.artworkUrl100 ?? ap?.artworkUrl60), APN);
  addCover(googleCover(gb?.imageLinks), GBN);
  // (The edition's own picture can come back under either address: skip it by its picture number too.)
  const usedIds = new Set([coverId, ...covers.map(c => Number(c.url.match(/\/b\/id\/(\d+)-/)?.[1]))].filter(Boolean));
  const workCover = Array.isArray(work?.covers) ? work.covers.find((c: number) => c > 0 && !usedIds.has(c)) : undefined;
  addCover(workCover ? `${OL_COVERS()}/b/id/${workCover}-L.jpg` : undefined, OLN, 'another edition');
  if (covers.length) { p.cover_url = covers[0].url; sources.cover_url = covers[0].source; }
  return { found: true, proposal: p, sources, covers };
}

/** Human-readable proposal rows for review screens (labels, display text, and where each came from). */
export function describeProposal(db: DB, p: Proposal, sources: Record<string, string>) {
  const LABELS: Record<string, string> = { title: 'Title', subtitle: 'Subtitle', authors: 'Author(s)', publisher: 'Publisher', pub_year: 'Year',
    pages: 'Pages', description: 'Description', language: 'Language', edition_info: 'Edition', format_id: 'Format', primary_genre_id: 'Genre', age_range: 'Age rating',
    tags: 'Tags', series: 'Series' };
  const nameOf = (table: string, id: number) => (db.prepare(`SELECT name FROM ${table} WHERE id = ?`).get(id) as any)?.name ?? String(id);
  return Object.entries(p).filter(([k]) => k !== 'cover_url' && k in LABELS).map(([field, value]) => ({
    field, label: LABELS[field], value, source: sources[field] ?? 'Open Library',
    display: field === 'format_id' ? nameOf('formats', value as number) : field === 'primary_genre_id' ? nameOf('genres', value as number)
      : field === 'tags' ? (value as string[]).join(', ') : field === 'series' ? (value as Proposal['series'])!.map(s => s.name + (s.order != null ? ` #${s.order}` : ' (number unknown)')).join('; ')
      : field === 'description' ? String(value).slice(0, 220) + (String(value).length > 220 ? '…' : '') : String(value),
  }));
}

const IMG_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png' };

export function saveCover(db: DB, editionId: number, data: Buffer, contentType: string) {
  const ext = IMG_TYPES[contentType.split(';')[0].trim()];
  if (!ext) throw new Error('Covers must be JPEG or PNG images.');
  if (data.length > 3_000_000) throw new Error('Cover image is too large (3 MB maximum).');
  const sig = ext === 'png' ? data.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) : data[0] === 0xff && data[1] === 0xd8;
  if (!sig) throw new Error('That file does not look like a valid image.');
  fs.mkdirSync(COVER_DIR, { recursive: true });
  const name = `${editionId}-${Date.now()}.${ext}`;
  fs.writeFileSync(path.join(COVER_DIR, name), data);
  const old = db.prepare('SELECT cover_file FROM editions WHERE id = ?').get(editionId) as any;
  db.prepare(`UPDATE editions SET cover_file = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`).run(name, editionId);
  if (old?.cover_file) fs.rmSync(path.join(COVER_DIR, path.basename(old.cover_file)), { force: true });
  return name;
}

/** Download a cover that staff accepted from lookup, so it works offline and in the PDF. */
/** Cover pictures may only be downloaded from the book services' own picture servers. */
export function coverUrlAllowed(url: string) {
  if (url.includes('..')) return false;
  if (url.startsWith(OL_COVERS() + '/')) return true;
  let u: URL; try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:' || u.port || u.username) return false;
  return /^is\d-ssl\.mzstatic\.com$/.test(u.hostname) || u.hostname === 'books.google.com' || u.hostname === 'books.googleusercontent.com';
}
export async function fetchCover(db: DB, editionId: number, url: string, fetchImpl: typeof fetch = fetch) {
  if (!coverUrlAllowed(url)) throw new Error('Cover pictures can only be downloaded from Open Library, Apple Books or Google Books.');
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(15000), headers: UA });
  if (!res.ok) throw new Error(`Cover download failed (HTTP ${res.status}).`);
  if (res.url && res.url !== url && !coverUrlAllowed(res.url) && !/^https:\/\/[\w.-]+\.(archive\.org|googleusercontent\.com)\//.test(res.url)) throw new Error('Cover download was redirected somewhere unexpected.');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1000) throw new Error('No cover image available.');   // Open Library returns a 1x1 placeholder for missing covers
  return saveCover(db, editionId, buf, res.headers.get('content-type') ?? 'image/jpeg');
}

/**
 * Background retry for editions saved without a successful lookup (e.g. while offline). Results are stored as a
 * proposal for staff review — the edition itself is never changed and no records are created, so retries are safe.
 */
export async function retryPendingLookups(db: DB, fetchImpl: typeof fetch = fetch, limit = 10) {
  if (getSetting(db, 'metadata_lookup_enabled', 'true') !== 'true' || getSetting(db, 'lookup_auto_retry', 'true') !== 'true') return { tried: 0, found: 0 };
  const due = db.prepare(`SELECT id, isbn FROM editions WHERE isbn IS NOT NULL AND is_archived = 0 AND lookup_status IN ('pending','failed')
      AND (lookup_attempted_at IS NULL OR lookup_attempted_at < ?) ORDER BY id LIMIT ?`).all(new Date(Date.now() - 3600_000).toISOString(), limit) as any[];
  let found = 0;
  for (const e of due) {
    const r: any = await lookupIsbn(db, e.isbn, fetchImpl);
    const at = new Date().toISOString();
    if (r.error) {
      db.prepare(`UPDATE editions SET lookup_status = 'failed', lookup_attempted_at = ? WHERE id = ?`).run(at, e.id);
      if (/reach/.test(r.error)) break;                       // offline: stop and try again next cycle
      continue;
    }
    db.prepare(`UPDATE editions SET lookup_status = 'done', lookup_attempted_at = ?, lookup_proposal = ? WHERE id = ?`)
      .run(at, r.found && Object.keys(r.proposal).length ? JSON.stringify({ proposal: r.proposal, sources: r.sources, covers: r.covers ?? [] }) : null, e.id);
    if (r.found) found++;
  }
  return { tried: due.length, found };
}

/** A book found by searching title/author words (e.g. read from a photo of the cover or spine). */
export interface FoundBook { title: string; authors: string | null; year: number | null; isbn: string | null; publisher: string | null; cover_url: string | null; source: string }

/**
 * Search Open Library (and Google Books when allowed) by words such as a title and author. Returns up to 8 books,
 * most relevant first; each with an ISBN where one is known so the full details can then be looked up as usual.
 */
/**
 * Several searches (e.g. title + author, title alone) combined: a book found by more of them, and nearer the top of
 * each, ranks higher. This copes with a misread or extra word in any one search.
 */
export type BookLanguage = 'en' | 'es' | 'all';
export const bookLanguage = (v: unknown): BookLanguage => v === 'es' || v === 'all' ? v : 'en';

export async function searchBooksOnlineMulti(db: DB, queries: string[], fetchImpl: typeof fetch = fetch, lang: BookLanguage = 'en'): Promise<{ books: FoundBook[]; error?: string; notice?: string }> {
  const qs = [...new Set(queries.map(q => q.trim()).filter(q => q.length >= 3))].slice(0, 3);
  if (qs.length <= 1) return searchBooksOnline(db, qs[0] ?? '', fetchImpl, { lang });
  const results = await Promise.all(qs.map((q, i) => searchBooksOnline(db, q, fetchImpl, { google: i === 0, lang })));
  const key = (b: FoundBook) => `${b.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}|${(b.authors ?? '').split(';')[0].toLowerCase().replace(/[^a-z]+/g, '')}`;
  const tally = new Map<string, { b: FoundBook; s: number }>();
  results.forEach((r, i) => r.books.forEach((b, rank) => {
    const k = key(b), t = tally.get(k) ?? { b, s: 0 };
    t.s += (qs.length - i) * (8 - rank);
    if (!t.b.isbn && b.isbn) t.b = { ...b, cover_url: t.b.cover_url ?? b.cover_url };
    tally.set(k, t);
  }));
  const books = [...tally.values()].sort((a, b) => b.s - a.s).map(t => t.b).slice(0, 8);
  return { books, error: books.length ? undefined : results.find(r => r.error)?.error, notice: results.find(r => r.notice)?.notice };
}

// Language of the editions offered: English by default (the school's books are mostly English), Spanish, or any.
const OL_LANG: Record<BookLanguage, string | null> = { en: 'eng', es: 'spa', all: null };
const GB_LANG: Record<BookLanguage, string | null> = { en: 'en', es: 'es', all: null };
/** ISBNs from English-language publishers start 978-0 / 978-1 (ISBN-10: 0 / 1). */
const englishIsbn = (isbn: string | null) => !!isbn && /^(97[89][01]|[01])/.test(isbn);

export async function searchBooksOnline(db: DB, words: string, fetchImpl: typeof fetch = fetch, opts: { google?: boolean; lang?: BookLanguage } = {}): Promise<{ books: FoundBook[]; error?: string; notice?: string }> {
  const lang = opts.lang ?? 'en';
  if (getSetting(db, 'metadata_lookup_enabled', 'true') !== 'true') return { books: [], error: 'Book lookup is turned off in Settings.' };
  const q = words.replace(/\s+/g, ' ').trim().slice(0, 200);
  if (q.length < 3) return { books: [] };
  // Google Books is skipped for a while after it says “too many requests”.
  const useGoogle = opts.google !== false && getSetting(db, 'metadata_googlebooks', 'true') === 'true' && !serviceBusy('Google Books');
  // Apple Books (fast and reliable, but without ISBNs) backs up the others; it has no Spanish filter.
  const useApple = opts.google !== false && lang !== 'es' && getSetting(db, 'metadata_applebooks', 'true') === 'true';
  const gbKey = process.env.GOOGLE_BOOKS_API_KEY ? `&key=${encodeURIComponent(process.env.GOOGLE_BOOKS_API_KEY)}` : '';
  const settle = <T>(p: Promise<T>) => p.then(v => ({ ok: true as const, v, e: null }), (e: unknown) => ({ ok: false as const, v: null, e }));
  const skipped = Promise.resolve({ ok: true as const, v: null, e: null });
  const [ol, gb, ap] = await Promise.all([
    // With a language, Open Library answers with the edition in that language (its own title, ISBN and cover).
    // (Open Library only matches editions when “language:eng” is sent as is, not with the colon encoded.)
    settle(getJson(fetchImpl, `${OL()}/search.json?q=${encodeURIComponent(q).replace(/%20/g, '+')}${OL_LANG[lang] ? `+language:${OL_LANG[lang]}` : ''}&limit=8`
      // (…and only includes the matching edition when the work's “key” is asked for too.)
      + `&fields=key,title,author_name,first_publish_year,isbn,cover_i,publisher,language${OL_LANG[lang] ? ',editions,editions.key,editions.title,editions.isbn,editions.language,editions.cover_i,editions.publisher,editions.publish_date' : ''}`, OL_OPTS)),
    useGoogle ? settle(getJson(fetchImpl, `${GB()}/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=8&printType=books${GB_LANG[lang] ? `&langRestrict=${GB_LANG[lang]}` : ''}${gbKey}`, GB_OPTS)) : skipped,
    useApple ? settle(getJson(fetchImpl, `${APPLE()}/search?term=${encodeURIComponent(q)}&media=ebook&entity=ebook&limit=8&country=US`, AP_OPTS)) : skipped,
  ]);
  const asked = [ol, ...(useGoogle ? [gb] : []), ...(useApple ? [ap] : [])];
  if (asked.every(r => !r.ok)) {
    // Did any service answer at all (even with “busy”)? Then the internet works and the services are the trouble.
    const answered = asked.some(r => r.e instanceof ServiceHttpError);
    return { books: [], error: answered
      ? 'The online book services are busy or slow right now — your internet connection is working. Try again in a minute, or scan the book’s barcode instead. Your own catalog was still searched.'
      : 'The library computer couldn’t reach the online book services — its internet connection may be down. Your own catalog was still searched. (Network check, under Administration, shows what’s wrong.)' };
  }
  const notice = !ol.ok ? 'Open Library didn’t answer in time, so these results may be incomplete — search again for more.' : undefined;
  const pickIsbn = (list: unknown): string | null => {
    const all = (Array.isArray(list) ? list : []).map(String).filter(s => /^(97[89]\d{10}|\d{9}[\dX])$/.test(s));
    return all.find(s => /^978/.test(s)) ?? all[0] ?? null;
  };
  const books: FoundBook[] = [];
  for (const d of (ol.v?.docs ?? []) as any[]) {
    const code = OL_LANG[lang];
    if (!code) {
      const isbn = pickIsbn(d.isbn);
      books.push({ title: String(d.title ?? '').slice(0, 300), authors: d.author_name?.slice(0, 3).join('; ') ?? null, year: d.first_publish_year ?? null,
        isbn, publisher: d.publisher?.[0] ?? null, cover_url: d.cover_i ? `${OL_COVERS()}/b/id/${Number(d.cover_i)}-M.jpg` : null, source: 'Open Library' });
      continue;
    }
    // The matching edition: in that language — for English, only an English-only edition or one from an English-language publisher.
    const ed = (d.editions?.docs ?? [])[0];
    const langs: string[] = ed?.language ?? [];
    const isbn = pickIsbn(ed?.isbn);
    if (!ed || !langs.includes(code) || (lang === 'en' && !(langs.length === 1 || englishIsbn(isbn)))) {
      // English: when the matching edition isn't clearly English, use one of the book's editions from an English-language publisher.
      const english = lang === 'en' && (d.language ?? []).includes('eng') ? (Array.isArray(d.isbn) ? d.isbn.map(String) : []).find((s: string) => /^97[89][01]\d{9}$/.test(s)) : null;
      if (english) books.push({ title: String(d.title ?? '').slice(0, 300), authors: d.author_name?.slice(0, 3).join('; ') ?? null, year: d.first_publish_year ?? null,
        isbn: english, publisher: null, cover_url: `${OL_COVERS()}/b/isbn/${english}-M.jpg?default=false`, source: 'Open Library' });
      continue;
    }
    books.push({ title: String(ed.title ?? d.title ?? '').slice(0, 300), authors: d.author_name?.slice(0, 3).join('; ') ?? null,
      year: year(ed.publish_date?.[0]) ?? d.first_publish_year ?? null, isbn, publisher: ed.publisher?.[0] ?? null,
      cover_url: ed.cover_i ? `${OL_COVERS()}/b/id/${Number(ed.cover_i)}-M.jpg` : null, source: 'Open Library' });
  }
  for (const i of (gb.v?.items ?? []) as any[]) {
    const v = i.volumeInfo ?? {};
    if (GB_LANG[lang] && v.language !== GB_LANG[lang]) continue;     // only books Google says are in that language
    const isbn = pickIsbn((v.industryIdentifiers ?? []).map((x: any) => x.identifier));
    // Covers are never taken from Google Books; Open Library's cover for the ISBN is shown when it has one.
    books.push({ title: [v.title, v.subtitle].filter(Boolean).join(': ').slice(0, 300), authors: v.authors?.slice(0, 3).join('; ') ?? null,
      year: year(v.publishedDate) ?? null, isbn, publisher: v.publisher ?? null, cover_url: isbn ? `${OL_COVERS()}/b/isbn/${isbn}-M.jpg?default=false` : null, source: 'Google Books' });
  }
  for (const r of (ap.v?.results ?? []) as any[]) {
    if (!r?.trackName) continue;
    // Apple Books doesn't list ISBNs: the title, author, year and cover help fill in the book by hand.
    books.push({ title: String(r.trackName).slice(0, 300), authors: r.artistName ? String(r.artistName).slice(0, 200) : null, year: year(r.releaseDate) ?? null,
      isbn: null, publisher: null, cover_url: typeof r.artworkUrl100 === 'string' && /^https:\/\/is\d-ssl\.mzstatic\.com\//.test(r.artworkUrl100) ? r.artworkUrl100.replace(/\/\d+x\d+(bb)?\.(jpg|png)$/, '/200x200bb.jpg') : null, source: 'Apple Books' });
  }
  // One entry per title + first author (Open Library first), books with an ISBN preferred.
  const seen = new Map<string, FoundBook>();
  for (const b of books) {
    if (!b.title) continue;
    const key = `${b.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}|${(b.authors ?? '').split(';')[0].toLowerCase().replace(/[^a-z]+/g, '')}`;
    const prev = seen.get(key);
    if (!prev || (!prev.isbn && b.isbn)) seen.set(key, prev && !b.cover_url ? { ...b, cover_url: prev.cover_url } : b);
  }
  return { books: [...seen.values()].slice(0, 8), ...(notice ? { notice } : {}) };
}
