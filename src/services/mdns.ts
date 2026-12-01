/**
 * A friendly address for the library: https://applesprings-library.local:3000 instead of a number like 192.168.1.50.
 * The library computer answers "who is applesprings-library.local?" on the Wi-Fi (multicast DNS / Bonjour), which
 * iPhones, Macs, Windows 10+, Chromebooks and most Linux computers understand without any setup. Only runs when
 * phone access is on, and only on the local network (multicast DNS never leaves it).
 *
 * iPhones (and Macs) ask for the IPv6 address (AAAA) as well as the normal one (A), and wait for an answer to both.
 * The library has no IPv6 address to give, so it says so straight away with an NSEC record (“this name only has an
 * A record”, RFC 6762 §6.1) — in reply to AAAA questions and alongside every A answer. Without that, an iPhone waits
 * several seconds each time it looks the name up, which made the library feel slow on iPhones but not on laptops.
 */
import multicastDns from 'multicast-dns';
import { lanAddresses, libraryHostName } from './connect.js';
export { libraryHostName };

type Q = { name: string; type: string };
type RR = { name: string; type: string; ttl: number; flush: boolean; data: unknown };

/** The reply to a query for our name (or null if it isn't about us). Pure, so it can be tested. */
export function mdnsReply(questions: Q[], name: string, ips: string[]): { answers: RR[]; additionals: RR[] } | null {
  const ours = (questions ?? []).filter(x => String(x.name).toLowerCase() === name);
  if (!ours.length || !ips.length) return null;
  const a: RR[] = ips.map(ip => ({ name, type: 'A', ttl: 120, flush: true, data: ip }));
  const nsec: RR = { name, type: 'NSEC', ttl: 120, flush: true, data: { nextDomain: name, rrtypes: ['A'] } };
  const wantsA = ours.some(x => ['A', 'ANY'].includes(x.type));
  // Asked for A (or anything): the addresses, plus “no other kinds of address”. Asked only for something else (AAAA):
  // “no such record” right away, with the addresses alongside so the next step needs no second question.
  return wantsA ? { answers: a, additionals: [nsec] } : { answers: [nsec], additionals: a };
}

export function startNameAnnouncer(log: (m: string) => void) {
  const name = libraryHostName();
  let mdns: ReturnType<typeof multicastDns>;
  try { mdns = multicastDns({ reuseAddr: true, loopback: true }); } catch (e: any) { log(`Could not announce ${name}: ${e.message}`); return null; }
  mdns.on('query', (q: any) => {
    const r = mdnsReply(q.questions, name, lanAddresses());
    if (r) mdns.respond(r);
  });
  mdns.on('error', (e: Error) => log(`Name announcer: ${e.message}`));
  const announce = () => { const r = mdnsReply([{ name, type: 'A' }], name, lanAddresses()); if (r) mdns.respond(r); };
  announce(); setTimeout(announce, 1000).unref();
  log(`Phones and laptops on this Wi-Fi can use the name ${name}.`);
  return { name, stop: () => mdns.destroy() };
}
