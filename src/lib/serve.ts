/**
 * Build the network listener. Without TLS: plain HTTP. With TLS: HTTPS and HTTP on the same port, where plain HTTP
 * serves the full app only to this computer (localhost); other devices get the phone-setup page or a redirect to https.
 */
import http from 'http';
import https from 'https';
import type { RequestListener } from 'http';
import { dualProtocolServer } from './listener.js';
import { isThisComputer } from '../services/connect.js';

// The library computer itself (by localhost or by its own Wi-Fi address, e.g. via its .local name).
const isLocalAddress = (a: string | undefined) => isThisComputer(a);

const STUDENT_PATHS = /^\/(catalog|api\/public\/.*|api\/student\/.*|public\.js|lib\.js|theme\.js|app\.css|catalog\.webmanifest|favicon\.ico|icons\/[\w.-]+)$/;

/** What to do with a plain-HTTP request when HTTPS is on: serve it, or redirect it to the https:// address. */
export function plainHttpDecision(req: { url?: string; headers: { host?: string }; socket: { remoteAddress?: string } }, port: number):
  { action: 'serve' } | { action: 'redirect'; location: string } | { action: 'reject' } {
  const url = req.url ?? '/';
  const p = url.split('?')[0];
  if (isLocalAddress(req.socket.remoteAddress) || /^\/(phone-setup(\/|$)|welcome(\.js)?$|chromebook$|health$)/.test(p)) return { action: 'serve' };
  // Students' own devices usually don't have the library certificate, so the student catalog (and only that — never
  // staff pages) also works over plain http on the local network. LIBRARY_STUDENT_HTTP=no turns this off.
  if (process.env.LIBRARY_STUDENT_HTTP !== 'no' && STUDENT_PATHS.test(p) && !/\.\.|%2e|\\/i.test(p)) return { action: 'serve' };

  const host = (req.headers.host ?? '').replace(/:\d+$/, '');
  if (!/^[a-z0-9.-]+$/i.test(host) || !url.startsWith('/')) return { action: 'reject' };
  if (p === '/') return { action: 'redirect', location: '/welcome' };     // typed the address: ask "student or staff?"
  return { action: 'redirect', location: `https://${host}${port === 443 ? '' : ':' + port}${url}` };
}

export function createListener(app: RequestListener, tls: { cert: Buffer; key: Buffer } | null, port: number) {
  if (!tls) {
    const s = http.createServer(app);
    return Object.assign(s, { destroyAll: () => s.closeAllConnections() });
  }
  const plain = http.createServer((req, res) => {
    const d = plainHttpDecision(req, port);
    if (d.action === 'serve') return app(req, res);
    if (d.action === 'reject') { res.statusCode = 400; return res.end(); }
    res.writeHead(301, { Location: d.location }).end();
  });
  return dualProtocolServer(https.createServer(tls, app), plain);
}

/**
 * The short address: typing just the name (http://applesprings-library.local, no ":3000") reaches the standard web
 * port (80). This tiny server there sends every visit on to the library's own port, same name and page.
 */
export function shortAddressRedirect(req: { url?: string; headers: { host?: string } }, port: number): { status: number; location?: string } {
  const host = (req.headers.host ?? '').replace(/:\d+$/, '');
  const url = req.url ?? '/';
  if (!/^[a-z0-9.-]+$/i.test(host) || !url.startsWith('/') || url.startsWith('//')) return { status: 400 };
  return { status: 302, location: `http://${host}:${port}${url}` };
}
export function createShortAddressServer(port: number) {
  return http.createServer((req, res) => {
    const d = shortAddressRedirect(req, port);
    res.writeHead(d.status, d.location ? { Location: d.location, 'Cache-Control': 'no-store' } : {}).end();
  });
}

