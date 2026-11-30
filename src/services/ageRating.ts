/**
 * Age rating for a book, like “12+”, “15+” or “16+”, from what the book services say about it.
 *
 * 1. What the publisher states in its description wins: “Ages 14 and up”, “ages 12–18”, “Grades 7–9” (grade + 5 = age).
 *    The highest stated age is used (the cautious choice for a school). (Library “Reading level” headings aren't used:
 *    they come from many different library records and often contradict each other.)
 * 2. Otherwise it's estimated from the store category the book is sold under — Apple Books' if it has the book (the
 *    most consistent), otherwise Google Books', otherwise Open Library's subject headings:
 *      mature (Google Books' “mature” rating, or an erotica category)            → 18+
 *      Apple Books sells it only in adult categories                            → 16+
 *      young adult / teen                                                        → 12+
 *      children's and young adult (e.g. Holes; in library headings this means teen) → 10+
 *      children's only                                                           → 8+
 * Nothing is guessed when the sources say nothing. Every rating says where it came from.
 */
/** source: which book service it came from (Open Library, Google Books or Apple Books). */
export interface AgeRating { age: number; label: string; basis: string; estimated: boolean; source: string }

const KIDS = /\bkids?\b|children|juvenile/i;
const TEEN = /young adult|\bteens?\b|\bya\b/i;
const EROTIC = /erotic/i;
const APPLE_NOISE = /^(books|ebooks?)$/i;

/** Ages stated in text (“ages 14 and up”, “Ages 12–18”, “grades 7-9”, “Reading level-Grade 8”). */
export function statedAges(text: string): number[] {
  const out: number[] = [];
  const s = String(text ?? '');
  for (const m of s.matchAll(/\bages?\s*:?\s*(\d{1,2})\s*(?:\+|-|–|—|to\b|and\s+(?:up|older)|&\s*up|or\s+older|years?\s+and\s+(?:up|older))/gi)) out.push(Number(m[1]));
  for (const m of s.matchAll(/\b(?:for\s+)?(\d{1,2})\s*\+\s*(?:readers|years)/gi)) out.push(Number(m[1]));
  for (const m of s.matchAll(/\bgrades?\s*(?:level\s*)?:?\s*(\d{1,2})\s*(?:\+|-|–|—|to\b|and\s+up)/gi)) out.push(Number(m[1]) + 5);
  for (const m of s.matchAll(/reading level[-\s]+grade\s*(\d{1,2})/gi)) out.push(Number(m[1]) + 5);
  return out.filter(a => a >= 3 && a <= 18);
}

export function ageRating(src: {
  descriptions?: { source: string; text: string | null | undefined }[];
  subjects?: string[]; appleGenres?: string[] | null; googleCategories?: string[] | null; maturity?: string | null;
}): AgeRating | null {
  // 1. Stated by the publisher (descriptions) or the library record (subject headings).
  let best: { age: number; source: string } | null = null;
  for (const d of src.descriptions ?? []) for (const a of statedAges(d.text ?? '')) if (!best || a > best.age) best = { age: a, source: d.source };
  const apple = (src.appleGenres ?? []).filter(g => !APPLE_NOISE.test(g));
  const lists: [string, string[]][] = [['Apple Books', apple], ['Google Books', src.googleCategories ?? []], ['Open Library', src.subjects ?? []]];
  const from = (re: RegExp) => lists.find(([, l]) => l.some(g => re.test(g)))?.[0] ?? null;
  const r = (age: number, basis: string, estimated: boolean, source: string): AgeRating => ({ age, label: `${age}+`, basis, estimated, source });
  // Mature content outranks a stated age.
  if (src.maturity === 'MATURE') return r(18, 'Google Books rates it “mature”', false, 'Google Books');
  const erotic = from(EROTIC);
  if (erotic) return r(18, `listed under erotica (${erotic})`, true, erotic);
  if (best) return r(best.age, `stated by the publisher (${best.source})`, false, best.source);
  // 2. Estimated from the categories of the first source that says anything about age.
  for (const [source, list] of lists) {
    const kids = list.some(g => KIDS.test(g)), teen = list.some(g => TEEN.test(g));
    // (Library subject headings call every book for young people “Juvenile”, teen books included.)
    if (kids && teen && source === 'Open Library') return r(12, 'listed as a young-adult (teen) book (Open Library)', true, source);
    if (kids && teen) return r(10, `sold as a children’s and young-adult book (${source})`, true, source);
    if (teen) return r(12, `sold as a young-adult (teen) book (${source})`, true, source);
    if (kids) return r(8, `sold as a children’s book (${source})`, true, source);
    if (source === 'Apple Books' && list.length) return r(16, 'Apple Books sells it only as an adult book', true, 'Apple Books');
  }
  return null;
}

/** “16+” → 16 (a staff-typed rating like “16+” or “ages 16 and up” counts too). */
export function ageOf(v: unknown): number | null {
  const s = String(v ?? '').trim();
  const m = s.match(/^(\d{1,2})\s*\+$/) ?? s.match(/^(\d{1,2})\s*(?:and up|or older)$/i);
  if (m) return Number(m[1]);
  const st = statedAges(s);
  return st.length ? Math.max(...st) : null;
}

/** A student's age from their grade (the youngest a student in that grade usually is): 7th grade → 12, K → 5. */
export function ageForGrade(grade: unknown): number | null {
  const g = String(grade ?? '').trim().toUpperCase().replace(/^GRADE\s*/, '').replace(/(ST|ND|RD|TH)$/, '');
  if (/^(PK|PRE-?K)$/.test(g)) return 4;
  if (/^(K|KG|KINDER(GARTEN)?)$/.test(g)) return 5;
  if (/^\d{1,2}$/.test(g) && Number(g) >= 1 && Number(g) <= 12) return Number(g) + 5;
  return null;
}
const ORD = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
/** “7th grade” / “kindergarten” for messages. */
export function gradeName(grade: unknown): string {
  const g = String(grade ?? '').trim();
  if (/^\d{1,2}$/.test(g)) return `${ORD(Number(g))} grade`;
  if (/^k(g|indergarten)?$/i.test(g)) return 'kindergarten';
  return `grade ${g}`;
}
