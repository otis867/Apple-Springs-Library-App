import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, book, student, at } from '../helpers.js';
import { checkout } from '../../src/services/circulation.js';
import { lookupIsbn } from '../../src/services/lookup.js';
import { createEdition, updateEdition } from '../../src/services/catalog.js';
import * as flags from '../../src/services/flags.js';

const open = (db: any) => flags.listFlags(db, 'open');

test('flag words match whole words and phrases only, in any category', () => {
  const rules = flags.parseRules('Drugs: drug abuse, alcoholism\nSexual violence: rape\n\nno category here');
  assert.deepEqual(rules.map(r => r.category), ['Drugs', 'Sexual violence', 'Flag words']);
  const find = (text: string) => flags.findReasons(rules, [{ where: 'description', text }]).map(r => r.word);
  assert.deepEqual(find('She ate grapes and drapes'), [], '"rape" never matches inside another word');
  assert.deepEqual(find('A story about Drug-abuse.'), ['drug abuse'], 'hyphens and case don’t matter');
  assert.deepEqual(find('A survivor of rape finds her voice'), ['rape']);
  assert.deepEqual(flags.findReasons(rules, [], 'MATURE').map(r => r.category), ['Rated mature']);
  assert.deepEqual(flags.findReasons(rules, [], 'NOT_MATURE'), []);
});

test('a book is flagged when saved with a flag word; clean books are not', () => {
  const { db } = setup();
  book(db, 'Charlotte’s Web', 1, { description: 'A pig and a spider become friends.' });
  const { id } = book(db, 'Crank', 1, { description: 'A girl spirals into drug addiction.' });
  const list = open(db);
  assert.equal(list.length, 1);
  assert.equal(list[0].edition_id, id);
  assert.deepEqual(list[0].reasons, [{ category: 'Drugs and alcohol', word: 'drug addiction', where: 'description' }]);
  assert.equal(flags.openCount(db), 1);
});

test('the ISBN lookup’s subject headings and Google’s mature rating flag a book when it is added', async () => {
  const { db, admin } = setup();
  const ISBN = '9780545349239';
  const fake = (async (url: string) => {
    const body = url.includes('/api/books') ? { [`ISBN:${ISBN}`]: { title: 'Grown-up Book', subjects: [{ name: 'Erotica' }, { name: 'Romance' }] } }
      : url.includes('books/v1/volumes') ? { items: [{ volumeInfo: { title: 'Grown-up Book', maturityRating: 'MATURE', industryIdentifiers: [{ type: 'ISBN_13', identifier: ISBN }] } }] }
      : null;
    return body ? { ok: true, status: 200, json: async () => body } : { ok: false, status: 404, json: async () => ({}) };
  }) as any;
  const r: any = await lookupIsbn(db, ISBN, fake);
  assert.equal(r.found, true);
  assert.equal(open(db).length, 0, 'nothing is flagged until the book is saved');
  // Staff save the book without the tags: the subject heading still counts.
  const id = createEdition(db, admin.id, { title: 'Grown-up Book', isbn: ISBN, source: 'lookup' } as any);
  const f = open(db)[0];
  assert.equal(f.edition_id, id);
  assert.deepEqual(f.reasons.map((x: any) => x.where).sort(), ['Google Books rating', 'subject headings']);
  assert.ok(f.subjects.includes('Erotica'));
});

test('reviewing: keep stops re-flagging for the same words; a new word flags it again', () => {
  const { db, admin } = setup();
  const { id } = book(db, 'Speak', 1, { description: 'A story of surviving rape.' });
  const f = open(db)[0];
  flags.decideFlag(db, admin, f.id, 'kept', 'Award-winning; fine for high school');
  assert.equal(open(db).length, 0);
  const e = db.prepare('SELECT version FROM editions WHERE id = ?').get(id) as any;
  updateEdition(db, admin.id, id, e.version, { description: 'A story of surviving rape. Updated.' });
  assert.equal(open(db).length, 0, 'same word: not asked again');
  updateEdition(db, admin.id, id, e.version + 1, { description: 'A story of surviving rape, and of suicide.' });
  const again = open(db);
  assert.equal(again.length, 1, 'a word nobody reviewed opens a new flag');
  const reviewed = flags.listFlags(db, 'reviewed');
  assert.equal(reviewed[0].status, 'kept'); assert.equal(reviewed[0].decision_note, 'Award-winning; fine for high school');
  assert.equal(reviewed[0].decided_by_name, 'Admin');
});

test('hide from students takes the book off the student catalog; remove withdraws shelf copies and lists the ones checked out', () => {
  const { db, admin, staff } = setup();
  const a = book(db, 'Book A', 1, { description: 'Contains graphic violence.' });
  flags.decideFlag(db, admin, open(db).find(f => f.edition_id === a.id)!.id, 'hidden');
  assert.equal((db.prepare('SELECT is_public, is_archived FROM editions WHERE id = ?').get(a.id) as any).is_public, 0);
  assert.equal((db.prepare('SELECT status FROM copies WHERE edition_id = ?').get(a.id) as any).status, 'available', 'hiding keeps the copies');

  const b = book(db, 'Book B', 3, { description: 'Torture scenes.' });
  checkout(db, staff, student(db), [b.codes[0]], at('2026-11-02'));
  const r = flags.decideFlag(db, admin, open(db).find(f => f.edition_id === b.id)!.id, 'removed', 'Board decision');
  assert.deepEqual(r.still_out, [b.codes[0]]);
  assert.deepEqual(r.withdrawn.sort(), [b.codes[1], b.codes[2]].sort());
  const e = db.prepare('SELECT is_public, is_archived FROM editions WHERE id = ?').get(b.id) as any;
  assert.equal(e.is_public, 0); assert.equal(e.is_archived, 0, 'kept until the last copy comes back');
  assert.throws(() => flags.decideFlag(db, admin, flags.listFlags(db, 'reviewed')[0].id, 'kept'), /already reviewed/);
  const log = db.prepare(`SELECT action FROM audit_events WHERE action IN ('edition.flag_hidden', 'edition.flag_removed', 'edition.flag_kept') ORDER BY id`).all().map((x: any) => x.action);
  assert.deepEqual(log, ['edition.flag_hidden', 'edition.flag_removed']);
});

test('staff can flag any book by hand; review again reopens it', () => {
  const { db, staff, admin } = setup();
  const { id } = book(db, 'Plain Book');
  assert.throws(() => flags.flagBook(db, staff.id, id, ' '), /why/);
  flags.flagBook(db, staff.id, id, 'A parent raised a concern about chapter 4');
  const f = open(db)[0];
  assert.equal(f.source, 'staff'); assert.equal(f.flagged_by_name, 'Staff Member');
  assert.equal(flags.bookFlagStatus(db, id).open, true);
  flags.decideFlag(db, admin, f.id, 'kept');
  assert.equal(flags.bookFlagStatus(db, id).last_decision.status, 'kept');
  flags.reopenFlag(db, admin.id, f.id);
  assert.equal(open(db).length, 1);
});

test('changing the word list re-checks every book; automatic flagging can be turned off', () => {
  const { db, admin } = setup();
  book(db, 'Dragon Tales', 1, { description: 'A dragon story.' });
  assert.equal(open(db).length, 0);
  assert.throws(() => flags.saveFlagRules(db, admin.id, '   ', undefined), /at least one/);
  const r = flags.saveFlagRules(db, admin.id, 'Test: dragon', undefined);
  assert.equal(r.new_flags, 1);
  flags.saveFlagRules(db, admin.id, undefined, false);
  book(db, 'Another Dragon', 1);
  assert.equal(open(db).length, 1, 'off: no new automatic flags');
});

test('older books get their online details fetched in the background, gently', async () => {
  const { db } = setup();
  const one = book(db, 'Old Book', 1, { isbn: '9780439023481' });
  book(db, 'No ISBN');
  assert.equal(flags.booksWithoutOnlineCheck(db), 1);
  const seen: string[] = [];
  await flags.checkOnline(db, async (isbn) => { seen.push(isbn); flags.rememberContentInfo(db, isbn, { subjects: ['Substance abuse'] }); return { found: true }; }, 10, 0);
  assert.deepEqual(seen, ['9780439023481']);
  assert.equal(flags.booksWithoutOnlineCheck(db), 0);
  assert.equal(open(db)[0].edition_id, one.id);
  // Offline: stops and tries again later, leaving the book unchecked.
  const two = book(db, 'Old Book 2', 1, { isbn: '9781416936473' });
  await flags.checkOnline(db, async () => ({ error: 'Could not reach the ISBN lookup services' }), 10, 0);
  assert.equal((db.prepare('SELECT content_checked_at FROM editions WHERE id = ?').get(two.id) as any).content_checked_at, null);
});

test('Missing details lists books without a cover, author, genre, description or year; fixing or “Looks fine” removes them', async () => {
  const { db, admin } = setup();
  const { updateEdition } = await import('../../src/services/catalog.js');
  const genre = (db.prepare(`SELECT id FROM genres WHERE name = 'Fiction'`).get() as any).id;
  const done = book(db, 'Complete', 1, { description: 'A story.', primary_genre_id: genre, pub_year: 2001 });
  db.prepare(`UPDATE editions SET cover_file = 'x.jpg' WHERE id = ?`).run(done.id);
  const bare = book(db, 'Bare Book', 1, { authors: '' });
  const noDesc = book(db, 'Picture Book', 1, { primary_genre_id: genre, pub_year: 2010 });
  db.prepare(`UPDATE editions SET cover_file = 'y.jpg' WHERE id = ?`).run(noDesc.id);
  let r = flags.missingDetails(db);
  assert.equal(r.total, 2);
  assert.deepEqual(r.rows.find(x => x.id === bare.id)!.missing, ['cover', 'author', 'genre', 'description', 'year']);
  assert.deepEqual(r.rows.find(x => x.id === noDesc.id)!.missing, ['description']);
  flags.setDetailsOk(db, admin.id, noDesc.id, true);                   // “Looks fine”
  r = flags.missingDetails(db);
  assert.deepEqual(r.rows.map(x => x.title), ['Bare Book']);
  const v = (db.prepare('SELECT version FROM editions WHERE id = ?').get(bare.id) as any).version;
  updateEdition(db, admin.id, bare.id, v, { authors: 'Some Author', description: 'Now described.', primary_genre_id: genre, pub_year: 1999 });
  db.prepare(`UPDATE editions SET cover_file = 'z.jpg' WHERE id = ?`).run(bare.id);
  assert.equal(flags.missingDetailsCount(db), 0, 'fixed books leave the list by themselves');
});
