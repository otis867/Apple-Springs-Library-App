/**
 * A friendly address for the library: https://applesprings-library.local:3000 instead of a number like 192.168.1.50.
 * The library computer answers "who is applesprings-library.local?" on the Wi-Fi (multicast DNS / Bonjour), which
 * iPhones, Macs, Windows 10+, Chromebooks and most Linux computers understand without any setup. Only runs when
 * phone access is on, and only on the local network (multicast DNS never leaves it).
 *
 * Only A (IPv4 address) questions are answered, with the addresses. IPv6 (AAAA) questions get no reply.
 * Do NOT add an NSEC (“no IPv6 address”) record: version 0.34.2 did, and Windows then decided the name didn't exist
 * at all (Edge: DNS_PROBE_FINISHED_NXDOMAIN), so the library wouldn't open on the library computer.
 */
import multicastDns from 'multicast-dns';
import { lanAddresses, libraryHostName } from './connect.js';
export { libraryHostName };

type Q = { name: string; type: string };
type RR = { name: string; type: string; ttl: number; flush: boolean; data: unknown };

/** The reply to a query for our name's address (or null if it isn't one). Pure, so it can be tested. */
export function mdnsReply(questions: Q[], name: string, ips: string[]): { answers: RR[] } | null {
  const asked = (questions ?? []).some(x => String(x.name).toLowerCase() === name && ['A', 'ANY'].includes(x.type));
  if (!asked || !ips.length) return null;
  return { answers: ips.map(ip => ({ name, type: 'A', ttl: 120, flush: true, data: ip })) };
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
