import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, book } from '../helpers.js';
import { statedAges, ageRating, ageOf } from '../../src/services/ageRating.js';
import { lookupIsbn } from '../../src/services/lookup.js';
import * as flags from '../../src/services/flags.js';
import { getEdition, updateEdition } from '../../src/services/catalog.js';

test('stated ages are read from publisher text and library records', () => {
  assert.deepEqual(statedAges('A thrilling read. Ages 14 and up.'), [14]);
  assert.deepEqual(statedAges('For ages 12–18'), [12]);
  assert.deepEqual(statedAges('Grades 9-12'), [14], 'grade 9 → age 14');
  assert.deepEqual(statedAges('Reading level-Grade 8'), [13]);
  assert.deepEqual(statedAges('Ages 16+ only'), [16]);
  assert.deepEqual(statedAges('She was 15 and up the creek; it ages well'), [], 'no false hits');
  assert.equal(ageOf('15+'), 15); assert.equal(ageOf('ages 12 and up'), 12); assert.equal(ageOf('8-12'), null); assert.equal(ageOf(''), null);
});

test('age rating: stated age wins; otherwise estimated from how the book is sold; nothing when unknown', () => {
  const r = (x: Parameters<typeof ageRating>[0]) => { const a = ageRating(x); return a && [a.label, a.source, a.estimated]; };
  assert.deepEqual(r({ descriptions: [{ source: 'Apple Books', text: 'Ages 15 and up.' }], appleGenres: ['Young Adult'] }), ['15+', 'Apple Books', false]);
  assert.deepEqual(r({ appleGenres: ['Mysteries for Kids', 'Books', 'Kids', 'Young Adult'] }), ['10+', 'Apple Books', true], 'Holes');
  assert.deepEqual(r({ appleGenres: ['Books', 'Young Adult', 'Romance for Young Adults'] }), ['12+', 'Apple Books', true], 'Eclipse');
  assert.deepEqual(r({ appleGenres: ['Fiction & Literature', 'Books', 'Historical Fiction'] }), ['16+', 'Apple Books', true], 'The Four Winds');
  assert.deepEqual(r({ googleCategories: ['Juvenile Fiction / Fantasy & Magic'] }), ['8+', 'Google Books', true]);
  assert.deepEqual(r({ subjects: ['Young adult fiction', 'Dragons'] }), ['12+', 'Open Library', true]);
  assert.deepEqual(r({ subjects: ['Juvenile fiction', 'Young adult fiction'] }), ['12+', 'Open Library', true], 'library headings call teen books juvenile too');
  assert.deepEqual(r({ appleGenres: ['Young Adult'], subjects: ['Juvenile fiction'] }), ['12+', 'Apple Books', true], 'Apple first');
  assert.deepEqual(r({ subjects: ['Reading level-Grade 12'], appleGenres: ['Young Adult'] }), ['12+', 'Apple Books', true], 'library reading levels are not used');
  assert.deepEqual(r({ appleGenres: ['Erotica'] }), ['18+', 'Apple Books', true]);
  assert.deepEqual(r({ maturity: 'MATURE', appleGenres: ['Young Adult'] }), ['18+', 'Google Books', false]);
  assert.equal(ageRating({ subjects: ['Dragons'], googleCategories: ['Fiction'] }), null, 'no age information: no rating');
  assert.equal(ageRating({ appleGenres: ['Books'] }), null);
});

test('the lookup fills in the age rating; books at or above the school’s limit are flagged; the limit can change or be off', async () => {
  const { db, admin } = setup();
  const ISBN = '9781250178602';
  const fake = (async (url: string) => {
    const body = url.includes('/lookup?isbn=') ? { results: [{ kind: 'ebook', trackName: 'The Four Winds', artistName: 'Kristin Hannah', genres: ['Fiction & Literature', 'Books', 'Historical Fiction'] }] } : null;
    return body ? { ok: true, status: 200, json: async () => body } : { ok: false, status: 404, json: async () => ({}) };
  }) as any;
  const r: any = await lookupIsbn(db, ISBN, fake);
  assert.equal(r.proposal.age_range, '16+'); assert.equal(r.sources.age_range, 'Apple Books');
  const { id } = book(db, 'The Four Winds', 1, { isbn: ISBN });
  const f = flags.listFlags(db, 'open').find((x: any) => x.edition_id === id)!;
  assert.deepEqual(f.reasons[0], { category: 'Age rating', word: '16+', where: 'Apple Books sells it only as an adult book' });
  assert.equal(f.age_rating, '16+'); assert.match(f.age_basis, /adult book \(estimate\)/);
  assert.equal(getEdition(db, id).age_range, '16+', 'blank age rating filled in on the book');
  // A teen book (12+) is under the default limit (16+): not flagged.
  const teen = book(db, 'Teen Book', 1, { isbn: '9780316015844' });
  flags.rememberContentInfo(db, '9780316015844', { age: ageRating({ appleGenres: ['Young Adult'] }) });
  assert.ok(!flags.listFlags(db, 'open').some((x: any) => x.edition_id === teen.id));
  // Lower the limit to 12+: re-checking flags the teen book; off: nothing new by age.
  flags.saveFlagRules(db, admin.id, undefined, undefined, '12');
  assert.ok(flags.listFlags(db, 'open').some((x: any) => x.edition_id === teen.id));
  assert.throws(() => flags.saveFlagRules(db, admin.id, undefined, undefined, '30'), /8\+ to 18\+/);
  flags.saveFlagRules(db, admin.id, undefined, undefined, '0');
  const other = book(db, 'Typed Rating', 1, { age_range: '17+' });
  assert.ok(!flags.listFlags(db, 'open').some((x: any) => x.edition_id === other.id), 'limit off');
  // A rating typed by staff is used and never overwritten by the lookup.
  flags.saveFlagRules(db, admin.id, undefined, undefined, '16');
  assert.ok(flags.listFlags(db, 'open').some((x: any) => x.edition_id === other.id), 'typed 17+ counts');
  const v = (db.prepare('SELECT version FROM editions WHERE id = ?').get(id) as any).version;
  updateEdition(db, admin.id, id, v, { age_range: '14+' });
  await lookupIsbn(db, ISBN, fake);
  assert.equal(getEdition(db, id).age_range, '14+');
});

test('checkout asks “are you sure?” when a book is rated older than the student’s grade; staff and no-grade students aren’t asked', async () => {
  const { db, staff, admin } = setup();
  const { createBorrower, borrowerForStaff } = await import('../../src/services/borrowers.js');
  const { checkout, validateCheckout } = await import('../../src/services/circulation.js');
  const { ageForGrade, gradeName } = await import('../../src/services/ageRating.js');
  assert.equal(ageForGrade('7'), 12); assert.equal(ageForGrade('12'), 17); assert.equal(ageForGrade('K'), 5); assert.equal(ageForGrade('7th'), 12); assert.equal(ageForGrade(''), null);
  assert.equal(gradeName('7'), '7th grade'); assert.equal(gradeName('2'), '2nd grade'); assert.equal(gradeName('11'), '11th grade');
  const seventh = createBorrower(db, 1, { first_name: 'Mia', last_name: 'Lee', grade: '7' }).id;
  const senior = createBorrower(db, 1, { first_name: 'Sam', last_name: 'Ray', grade: '12' }).id;
  const noGrade = createBorrower(db, 1, { first_name: 'Nia', last_name: 'Ng' }).id;
  const adult = book(db, 'Adult Book', 4, { age_range: '18+' }), teen = book(db, 'Teen Book', 2, { age_range: '12+' }), older = book(db, 'Older Teen', 2, { age_range: '16+' });
  assert.deepEqual(validateCheckout(db, seventh, [adult.codes[0]]).items[0].age_check, { rating: '18+', student_age: 12, grade: '7th grade' });
  assert.throws(() => checkout(db, staff, seventh, [adult.codes[0], teen.codes[0]]), (e: any) => {
    assert.equal(e.code, 'age_check'); assert.match(e.message, /Are you sure\? This book is rated older than Mia Lee/);
    assert.deepEqual(e.details.items.map((i: any) => [i.title, i.rating]), [['Adult Book', '18+']], 'only the book rated older');
    return true;
  });
  assert.equal((db.prepare(`SELECT COUNT(*) n FROM loans`).get() as any).n, 0, 'nothing checked out until confirmed');
  const r: any = checkout(db, staff, seventh, [adult.codes[0], teen.codes[0]], new Date(), { confirmAge: true });
  assert.equal(r.loans.length, 2);
  assert.ok(db.prepare(`SELECT 1 FROM audit_events WHERE action = 'loan.age_confirmed' AND entity_id = ?`).get(adult.codes[0]));
  // A senior (about 17) is asked about 18+ but not 16+; no grade or staff: never asked.
  assert.equal(validateCheckout(db, senior, [older.codes[0]]).items[0].age_check, undefined);
  assert.ok(validateCheckout(db, senior, [adult.codes[1]]).items[0].age_check);
  assert.equal(validateCheckout(db, noGrade, [adult.codes[1]]).items[0].age_check, undefined);
  const s = borrowerForStaff(db, admin.id, staff.id).id;
  assert.equal(checkout(db, staff, s, [adult.codes[2]]).loans.length, 1);
});

test('student catalog: books for the reader’s age come first; “only my grade” hides older-rated books; unrated books always show', async () => {
  const { db } = setup();
  const { searchEditions } = await import('../../src/services/catalog.js');
  for (const [t, a] of [['A Adult Novel', '18+'], ['B Teen Book', '12+'], ['C Unrated Book', null], ['D Older Teen', '15+'], ['E Kids Book', '8+']] as const)
    book(db, t, 1, a ? { age_range: a } : {});
  db.prepare('UPDATE editions SET is_public = 1').run();
  const titles = (p: any) => searchEditions(db, { sort: 'title', ...p }, true).rows.map((r: any) => r.title);
  assert.deepEqual(titles({}), ['A Adult Novel', 'B Teen Book', 'C Unrated Book', 'D Older Teen', 'E Kids Book'], 'no grade: plain order');
  assert.deepEqual(titles({ for_age: 12 }), ['B Teen Book', 'C Unrated Book', 'E Kids Book', 'A Adult Novel', 'D Older Teen'], '7th grade: their books first');
  assert.deepEqual(titles({ for_age: 12, only_for_age: true }), ['B Teen Book', 'C Unrated Book', 'E Kids Book']);
  assert.deepEqual(titles({ for_age: 15, only_for_age: true }), ['B Teen Book', 'C Unrated Book', 'D Older Teen', 'E Kids Book'], '10th grade');
  assert.deepEqual(searchEditions(db, { for_age: 12, only_for_age: true }, false).total, 5, 'staff catalog is never filtered');
});
