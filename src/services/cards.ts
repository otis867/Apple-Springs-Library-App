/**
 * Student library cards (credit-card size, 10 per letter sheet) with a Code 128 barcode of the library ID and, for
 * student sign-in, the student's username and a new starting password. Passwords are random, shown only on the printed
 * card, and stored salted+hashed; printing new ones replaces the old ones (students can change theirs after signing in).
 */
import crypto from 'crypto';
import type { DB } from '../db/database.js';
import { audit } from './audit.js';
import { getSetting } from './settings.js';
import { barcodeSvg } from './labels.js';

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';          // no 0/O or 1/I/L, so codes are easy to type
export function newPortalCode(): string {
  const bytes = crypto.randomBytes(8);
  return [...bytes].map(b => ALPHABET[b % ALPHABET.length]).join('').replace(/^(.{4})/, '$1-');
}
export function hashPortalCode(code: string, salt = crypto.randomBytes(16).toString('hex')): string {
  const clean = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return `${salt}:${crypto.createHash('sha256').update(`${salt}:${clean}`).digest('hex')}`;
}
export function checkPortalCode(code: string, stored: string | null): boolean {
  if (!stored || !stored.includes(':')) return false;
  const [salt] = stored.split(':');
  const a = Buffer.from(hashPortalCode(code, salt)), b = Buffer.from(stored);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

export function selectBorrowers(db: DB, f: { ids?: number[]; grade?: string; all?: boolean }) {
  const where = [`status = 'active'`], args: unknown[] = [];
  if (f.ids?.length) { where.push(`id IN (${f.ids.map(() => '?').join(',')})`); args.push(...f.ids); }
  else if (f.grade) { where.push('grade = ?'); args.push(f.grade); }
  else if (!f.all) return [];
  return db.prepare(`SELECT id, library_id, first_name, last_name, grade, student_username FROM borrowers WHERE ${where.join(' AND ')}
    ORDER BY grade COLLATE NOCASE, last_name COLLATE NOCASE, first_name COLLATE NOCASE LIMIT 2000`).all(...args) as any[];
}

export function libraryCardsHtml(db: DB, staffId: number, borrowers: any[], opts: { withCodes: boolean; signInAt?: string | null }) {
  const lib = getSetting(db, 'library_name', 'Library');
  let codes = new Map<number, string>();
  // Only students with a username get a password: without one they can't sign in yet.
  const noUsername = opts.withCodes ? borrowers.filter(b => !b.student_username).length : 0;
  if (opts.withCodes) {
    codes = new Map(borrowers.filter(b => b.student_username).map(b => [b.id, newPortalCode()]));
    const upd = db.prepare('UPDATE borrowers SET portal_code_hash = ?, portal_failed = 0, portal_locked_until = NULL WHERE id = ?');
    db.transaction(() => { for (const [id, code] of codes) upd.run(hashPortalCode(code), id); })();
    if (codes.size) db.prepare('DELETE FROM student_sessions WHERE borrower_id IN (' + [...codes.keys()].map(() => '?').join(',') + ')').run(...codes.keys());
  }
  audit(db, { staffId, action: opts.withCodes ? 'cards.printed_with_codes' : 'cards.printed', details: { count: borrowers.length } });
  const cards = borrowers.map(b => `<div class="card">
    <div class="lib">${esc(lib)}</div>
    <div class="name">${esc(b.first_name)} ${esc(b.last_name)}</div>
    <div class="meta">${b.grade ? `Grade ${esc(b.grade)}` : ''}</div>
    <div class="bc">${barcodeSvg(b.library_id, 'code128')}</div>
    <div class="id">${esc(b.library_id)}</div>
    ${codes.has(b.id) ? `<div class="code">Username: <b>${esc(b.student_username)}</b> &nbsp; Password: <b>${codes.get(b.id)}</b></div>` : ''}
    ${codes.has(b.id) && opts.signInAt ? `<div class="at">Sign in at ${esc(opts.signInAt)}</div>` : ''}
  </div>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Library cards (${borrowers.length})</title><style>
  @page { size: letter; margin: 0.5in 0.75in; } body { margin: 0; font-family: Arial, sans-serif; }
  .sheet { display: grid; grid-template-columns: repeat(2, 3.375in); gap: 0.15in 0.25in; }
  .card { width: 3.375in; height: 2.125in; box-sizing: border-box; border: 1px dashed #999; border-radius: 0.12in; padding: 0.12in 0.18in;
          display: flex; flex-direction: column; align-items: center; justify-content: center; page-break-inside: avoid; }
  .lib { font-size: 8pt; color: #1e4d8c; font-weight: bold; } .name { font-size: 14pt; font-weight: bold; margin-top: 2px; }
  .meta { font-size: 8pt; color: #444; } .bc svg { height: 0.5in; width: auto; max-width: 2.9in; margin-top: 4px; }
  .id { font: bold 10pt monospace; letter-spacing: 1px; } .code { font-size: 7.5pt; margin-top: 3px; } .at { font-size: 6.5pt; color: #444; }
  .bar { padding: 12px; background: #eef; font-size: 14px; } @media print { .bar { display: none; } }
  </style></head><body><div class="bar">${borrowers.length} card(s). Print at 100% / “Actual size”, then cut along the dashed lines.
  ${codes.size ? '<b>These cards contain new passwords — older passwords for these students no longer work. Keep the printout private until handed out.</b>' : ''}
  ${noUsername ? `<p><b>${noUsername} student${noUsername === 1 ? ' has' : 's have'} no username yet</b>, so ${noUsername === 1 ? 'that card has' : 'those cards have'} no sign-in details. Add a username on the student’s page, then print their card again.</p>` : ''}
  <button type="button" data-print>Print</button><script src="/print.js"></script></div><div class="sheet">${cards || '<p>No students match.</p>'}</div></body></html>`;
}
