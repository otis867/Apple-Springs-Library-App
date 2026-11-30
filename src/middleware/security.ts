import type { Request, Response, NextFunction } from 'express';
import { AppError } from '../lib/errors.js';

/** Only loopback and private (RFC 1918 / link-local / ULA) addresses may connect unless ALLOW_ANY_NETWORK=true. */
export function isPrivateAddress(ip: string): boolean {
  const v4 = ip.replace(/^::ffff:/, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v4)) {
    const [a, b] = v4.split('.').map(Number);
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  return ip === '::1' || /^f[cd]/i.test(ip) || /^fe80:/i.test(ip);
}
export function networkGuard(req: Request, res: Response, next: NextFunction) {
  if (process.env.ALLOW_ANY_NETWORK === 'true' || isPrivateAddress(req.socket.remoteAddress ?? '')) return next();
  res.status(403).type('text').send('This library system is only available on the school network.');
}

/**
 * CSRF defence: state-changing API requests must carry a custom header, which browsers will not let
 * another site send without a CORS preflight (and we never grant CORS).
 */
export function csrfGuard(req: Request, _res: Response, next: NextFunction) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('X-Requested-With') !== 'library-app') return next(new AppError(403, 'csrf', 'Request blocked for security reasons.', 'Reload the page and try again.'));
  next();
}

/** Simple fixed-window limiter (per IP) for sign-in, on top of per-account lockout. */
const hits = new Map<string, { n: number; reset: number }>();
export function rateLimit(max: number, windowMs: number) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const key = `${req.path}|${req.ip}`;
    const now = Date.now();
    const h = hits.get(key);
    if (!h || h.reset < now) hits.set(key, { n: 1, reset: now + windowMs });
    else if (++h.n > max) return next(new AppError(429, 'rate_limited', 'Too many attempts from this computer.', 'Wait a few minutes and try again.'));
    next();
  };
}
export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
