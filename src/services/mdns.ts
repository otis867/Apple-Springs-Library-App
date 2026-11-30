/**
 * A friendly address for the library: https://applesprings-library.local:3000 instead of a number like 192.168.1.50.
 * The library computer answers "who is applesprings-library.local?" on the Wi-Fi (multicast DNS / Bonjour), which
 * iPhones, Macs, Windows 10+, Chromebooks and most Linux computers understand without any setup. Only runs when
 * phone access is on, and only on the local network (multicast DNS never leaves it).
 */
import multicastDns from 'multicast-dns';
import { lanAddresses, libraryHostName } from './connect.js';
export { libraryHostName };

export function startNameAnnouncer(log: (m: string) => void) {
  const name = libraryHostName();
  let mdns: ReturnType<typeof multicastDns>;
  try { mdns = multicastDns({ reuseAddr: true, loopback: true }); } catch (e: any) { log(`Could not announce ${name}: ${e.message}`); return null; }
  const answers = () => lanAddresses().map(ip => ({ name, type: 'A', ttl: 120, flush: true, data: ip }));
  mdns.on('query', (q: any) => {
    if (!q.questions?.some((x: any) => String(x.name).toLowerCase() === name && ['A', 'ANY'].includes(x.type))) return;
    const a = answers();
    if (a.length) mdns.respond({ answers: a });
  });
  mdns.on('error', (e: Error) => log(`Name announcer: ${e.message}`));
  const announce = () => { const a = answers(); if (a.length) mdns.respond({ answers: a }); };
  announce(); setTimeout(announce, 1000).unref();
  log(`Phones and laptops on this Wi-Fi can use the name ${name}.`);
  return { name, stop: () => mdns.destroy() };
}
