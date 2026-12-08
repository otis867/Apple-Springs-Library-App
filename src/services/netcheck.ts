/**
 * Network check: can this library computer reach each online book service, and how quickly?
 * Used by the “Network check” page so staff can see whether a failed title search was the internet,
 * a school web filter, or just a busy/slow book service.
 */
import { promises as dns } from 'dns';
import { SERVICE_BASES, UA, describeFetchError, recentServiceOutcomes, serviceBusy, ServiceHttpError } from './lookup.js';

export type Verdict = 'ok' | 'slow' | 'busy' | 'unreachable';
export interface CheckResult { name: string; what: string; verdict: Verdict; ms: number; detail: string }

const SLOW_MS = 4000;
const SAMPLE_ISBN = '9780064400558'; // Charlotte's Web

async function timed(fetchImpl: typeof fetch, url: string, timeoutMs: number): Promise<{ ms: number; status?: number; error?: unknown }> {
  const t0 = Date.now();
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: UA, redirect: 'follow' });
    await res.arrayBuffer().catch(() => undefined);
    return { ms: Date.now() - t0, status: res.status };
  } catch (error) { return { ms: Date.now() - t0, error }; }
}

function verdictFor(r: { ms: number; status?: number; error?: unknown }, okStatuses: number[] = [200]): { verdict: Verdict; detail: string } {
  if (r.error !== undefined) return { verdict: 'unreachable', detail: describeFetchError(r.error) };
  if (r.status === 429) return { verdict: 'busy', detail: describeFetchError(new ServiceHttpError(429)) };
  if (r.status !== undefined && r.status >= 500) return { verdict: 'busy', detail: describeFetchError(new ServiceHttpError(r.status)) };
  if (r.status !== undefined && !okStatuses.includes(r.status)) return { verdict: 'unreachable', detail: describeFetchError(new ServiceHttpError(r.status)) };
  const secs = (r.ms / 1000).toFixed(1);
  return r.ms >= SLOW_MS ? { verdict: 'slow', detail: `answered, but slowly (${secs} seconds)` } : { verdict: 'ok', detail: r.ms < 1000 ? 'answered in under a second' : `answered in ${secs} seconds` };
}

export async function runNetworkCheck(fetchImpl: typeof fetch = fetch, opts: { timeoutMs?: number; lookupHost?: (h: string) => Promise<unknown> } = {}) {
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const b = SERVICE_BASES();
  const lookupHost = opts.lookupHost ?? ((h: string) => dns.lookup(h));
  const host = new URL(b.openLibrary).hostname;

  // 1. Can this computer look up internet names at all?
  const t0 = Date.now();
  let dnsResult: CheckResult;
  try {
    await lookupHost(host);
    dnsResult = { name: 'Internet names (DNS)', what: `Finding ${host}`, verdict: 'ok', ms: Date.now() - t0, detail: 'working' };
  } catch (e) {
    dnsResult = { name: 'Internet names (DNS)', what: `Finding ${host}`, verdict: 'unreachable', ms: Date.now() - t0, detail: describeFetchError(e) };
  }

  // 2. Each book service, all at once.
  const gbKey = process.env.GOOGLE_BOOKS_API_KEY ? `&key=${encodeURIComponent(process.env.GOOGLE_BOOKS_API_KEY)}` : '';
  const tests: { name: string; what: string; url: string; okStatuses?: number[] }[] = [
    { name: 'Open Library — title search', what: 'Used by “Search by title”', url: `${b.openLibrary}/search.json?q=charlotte+web&limit=1&fields=key,title` },
    { name: 'Open Library — ISBN lookup', what: 'Used when a barcode is scanned', url: `${b.openLibrary}/isbn/${SAMPLE_ISBN}.json` },
    { name: 'Open Library — covers', what: 'Cover pictures', url: `${b.covers}/b/isbn/${SAMPLE_ISBN}-S.jpg?default=false`, okStatuses: [200, 404] },
    { name: 'Google Books', what: 'Extra details and covers', url: `${b.google}/books/v1/volumes?q=isbn:${SAMPLE_ISBN}&maxResults=1${gbKey}` },
    { name: 'Apple Books', what: 'Backup title search, descriptions and covers', url: `${b.apple}/search?term=charlotte%27s+web&media=ebook&limit=1&country=US` },
  ];
  const services: CheckResult[] = await Promise.all(tests.map(async t => {
    const r = await timed(fetchImpl, t.url, timeoutMs);
    return { name: t.name, what: t.what, ms: r.ms, ...verdictFor(r, t.okStatuses) };
  }));

  // 3. Plain-language summary.
  const any = (v: Verdict) => services.some(s => s.verdict === v);
  const reached = services.filter(s => s.verdict !== 'unreachable').length;
  const google = services.find(s => s.name === 'Google Books')!;
  const olSearch = services[0];
  const advice: string[] = [];
  let summary: string;
  if (reached === 0) {
    summary = dnsResult.verdict === 'unreachable'
      ? 'This library computer can’t reach the internet right now (it can’t even look up internet names). Check its network cable or Wi-Fi, or ask the school’s tech staff.'
      : 'This library computer can’t reach any of the online book services. The internet may be down, or the school’s web filter may be blocking them — ask the tech staff to allow openlibrary.org, covers.openlibrary.org, www.googleapis.com and itunes.apple.com.';
  } else if (services.every(s => s.verdict === 'ok')) {
    summary = 'Everything is working. The internet connection and all the book services answered quickly.';
  } else {
    summary = 'The internet connection is working. ' + (any('unreachable') && reached < services.length
      ? 'Some book services can’t be reached — see below.'
      : 'Some book services are slow or busy, which is on their end, not yours.');
  }
  if (olSearch.verdict === 'slow' || olSearch.verdict === 'busy') advice.push('Open Library is slow or busy right now. Title searches wait longer for it and try twice, and Apple Books fills in meanwhile. Scanning the barcode is usually faster.');
  if (olSearch.verdict === 'unreachable' && reached > 0) advice.push('Open Library can’t be reached, but other services can. If this keeps happening, the school’s web filter may be blocking openlibrary.org — ask the tech staff to allow it.');
  if (google.verdict === 'busy') advice.push('Google Books says “too many requests”. It limits free use that comes without a key, so the app skips Google for 10 minutes at a time; the other services still work. (A free Google Books API key, set as GOOGLE_BOOKS_API_KEY, removes this limit.)');
  if (serviceBusy('Google Books') && google.verdict !== 'busy') advice.push('Google Books was busy earlier, so the app is giving it a rest for a few minutes.');

  const outcomes = recentServiceOutcomes().slice(-20).reverse();
  return { at: new Date().toISOString(), summary, advice, dns: dnsResult, services, recent: outcomes };
}
