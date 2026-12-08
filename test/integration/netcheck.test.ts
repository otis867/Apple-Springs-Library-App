import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from '../helpers.js';
import { searchBooksOnline, recentServiceOutcomes, resetServiceState, serviceBusy, describeFetchError, ServiceHttpError } from '../../src/services/lookup.js';
import { runNetworkCheck } from '../../src/services/netcheck.js';

beforeEach(() => resetServiceState());

type Reply = { status?: number; body?: unknown; delayMs?: number; down?: string };
const json = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body, arrayBuffer: async () => new ArrayBuffer(0) });
/** A fake internet: each URL part maps to a list of answers, used in turn (the last one repeats). */
function fakeNet(routes: Record<string, Reply[]>) {
  const calls: string[] = [];
  const seen: Record<string, number> = {};
  const f = (async (url: string, init?: { signal?: AbortSignal }) => {
    calls.push(url);
    const key = Object.keys(routes).find(k => url.includes(k));
    if (!key) return json(404, {});
    const i = seen[key] = (seen[key] ?? -1) + 1;
    const r = routes[key][Math.min(i, routes[key].length - 1)];
    if (r.delayMs) await new Promise<void>((res, rej) => {
      const t = setTimeout(res, r.delayMs);
      init?.signal?.addEventListener('abort', () => { clearTimeout(t); rej(Object.assign(new Error('timed out'), { name: 'TimeoutError' })); });
    });
    if (r.down) throw Object.assign(new TypeError('fetch failed'), { cause: { code: r.down } });
    return json(r.status ?? 200, r.body ?? {});
  }) as any;
  return Object.assign(f, { calls });
}
const OL_HIT = { docs: [{ key: '/works/W1', title: 'Holes', author_name: ['Louis Sachar'], isbn: ['9780440414803'], language: ['eng'], editions: { docs: [{ title: 'Holes', isbn: ['9780440414803'], language: ['eng'] }] } }] };
const APPLE_HIT = { results: [{ trackName: 'Holes', artistName: 'Louis Sachar', releaseDate: '2011-05-10T07:00:00Z', artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/a/b/c.jpg/100x100bb.jpg' },
  { trackName: 'Small Steps', artistName: 'Louis Sachar', releaseDate: '2006-01-10T08:00:00Z' }] };

test('Open Library dropping a request: a second try is made and its answer used', async () => {
  const { db } = setup();
  const net = fakeNet({ '/search.json': [{ down: 'ECONNRESET' }, { body: OL_HIT }], 'books/v1/volumes': [{ body: {} }], '/search?term=': [{ body: {} }] });
  const r = await searchBooksOnline(db, 'holes', net);
  assert.equal(r.error, undefined);
  assert.deepEqual(r.books.map(b => b.isbn), ['9780440414803']);
  assert.equal(net.calls.filter(u => u.includes('/search.json')).length, 2, 'tried twice');
});

test('Open Library slow: a second request starts after 5 seconds and the first answer wins', async () => {
  const { db } = setup();
  const net = fakeNet({ '/search.json': [{ delayMs: 7000, body: OL_HIT }, { body: OL_HIT }], 'books/v1/volumes': [{ body: {} }], '/search?term=': [{ body: {} }] });
  const t0 = Date.now();
  const r = await searchBooksOnline(db, 'holes', net);
  const ms = Date.now() - t0;
  assert.equal(r.books.length, 1);
  assert.ok(ms >= 4900 && ms < 6900, `answered by the second try (${ms} ms)`);
});

test('Google Books “too many requests”: skipped for a while, and the search still works', async () => {
  const { db } = setup();
  const net = fakeNet({ '/search.json': [{ body: OL_HIT }], 'books/v1/volumes': [{ status: 429 }], '/search?term=': [{ body: {} }] });
  const r1 = await searchBooksOnline(db, 'holes', net);
  assert.equal(r1.books.length, 1);
  assert.ok(serviceBusy('Google Books'));
  const before = net.calls.filter(u => u.includes('books/v1/volumes')).length;
  await searchBooksOnline(db, 'holes', net);
  assert.equal(net.calls.filter(u => u.includes('books/v1/volumes')).length, before, 'Google not asked again while busy');
  assert.ok(recentServiceOutcomes().some(o => o.service === 'Google Books' && !o.ok && /too many/.test(o.error!)));
});

test('Open Library down: Apple Books results still come back, with a notice', async () => {
  const { db } = setup();
  const net = fakeNet({ '/search.json': [{ status: 503 }], 'books/v1/volumes': [{ status: 429 }], '/search?term=': [{ body: APPLE_HIT }] });
  const r = await searchBooksOnline(db, 'holes', net);
  assert.equal(r.error, undefined);
  assert.deepEqual(r.books.map(b => [b.title, b.authors, b.year, b.source]), [['Holes', 'Louis Sachar', 2011, 'Apple Books'], ['Small Steps', 'Louis Sachar', 2006, 'Apple Books']]);
  assert.equal(r.books[0].cover_url, 'https://is1-ssl.mzstatic.com/image/thumb/a/b/c.jpg/200x200bb.jpg');
  assert.match(r.notice!, /Open Library didn’t answer/);
});

test('error messages: busy services vs no internet', async () => {
  const { db } = setup();
  const busy = await searchBooksOnline(db, 'holes', fakeNet({ '/search.json': [{ status: 503 }], 'books/v1/volumes': [{ status: 429 }], '/search?term=': [{ status: 503 }] }));
  assert.match(busy.error!, /busy or slow.*internet connection is working/);
  resetServiceState();
  const off = await searchBooksOnline(db, 'holes', fakeNet({ '/search.json': [{ down: 'ENOTFOUND' }], 'books/v1/volumes': [{ down: 'ENOTFOUND' }], '/search?term=': [{ down: 'ENOTFOUND' }] }));
  assert.match(off.error!, /couldn’t reach the online book services/);
  assert.equal(describeFetchError(new ServiceHttpError(429)), 'too many requests (busy)');
  assert.match(describeFetchError(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } })), /DNS/);
});

test('Spanish searches do not use Apple Books (it has no language filter)', async () => {
  const { db } = setup();
  const net = fakeNet({ '/search.json': [{ body: { docs: [] } }], 'books/v1/volumes': [{ body: {} }], '/search?term=': [{ body: APPLE_HIT }] });
  const r = await searchBooksOnline(db, 'holes', net, { lang: 'es' });
  assert.equal(r.books.length, 0);
  assert.ok(!net.calls.some(u => u.includes('/search?term=')));
});

test('network check: plain-language verdict for each service', async () => {
  const ok = fakeNet({ '/search.json': [{ body: {} }], '/isbn/': [{ body: {} }], '/b/isbn/': [{ status: 404 }], 'books/v1/volumes': [{ body: {} }], '/search?term=': [{ body: {} }] });
  const good = await runNetworkCheck(ok, { lookupHost: async () => ({}) });
  assert.ok(good.services.every(s => s.verdict === 'ok'), JSON.stringify(good.services));
  assert.match(good.summary, /Everything is working/);

  const mixed = fakeNet({ '/search.json': [{ delayMs: 4200, body: {} }], '/isbn/': [{ body: {} }], '/b/isbn/': [{ body: {} }], 'books/v1/volumes': [{ status: 429 }], '/search?term=': [{ body: {} }] });
  const m = await runNetworkCheck(mixed, { lookupHost: async () => ({}) });
  const by = Object.fromEntries(m.services.map(s => [s.name, s.verdict]));
  assert.equal(by['Open Library — title search'], 'slow');
  assert.equal(by['Google Books'], 'busy');
  assert.match(m.summary, /internet connection is working/);
  assert.ok(m.advice.some(a => /Google Books says “too many requests”/.test(a)));
  assert.ok(m.advice.some(a => /Open Library is slow/.test(a)));

  const none = fakeNet({ '/': [{ down: 'ENOTFOUND' }] });
  const n = await runNetworkCheck(none, { lookupHost: async () => { throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }); } });
  assert.ok(n.services.every(s => s.verdict === 'unreachable'));
  assert.equal(n.dns.verdict, 'unreachable');
  assert.match(n.summary, /can’t reach the internet/);

  const filtered = fakeNet({ 'openlibrary.org': [{ down: 'ECONNRESET' }], '/search?term=': [{ body: {} }], 'books/v1/volumes': [{ body: {} }] });
  const f = await runNetworkCheck(filtered, { lookupHost: async () => ({}) });
  assert.ok(f.advice.some(a => /web filter/.test(a)), JSON.stringify(f));
});
