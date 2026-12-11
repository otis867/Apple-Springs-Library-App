import crypto from 'crypto';
import { fileURLToPath } from 'url';
import compression from 'compression';
import express, { type Request, type Response, type NextFunction } from 'express';
import helmet from 'helmet';
import path from 'path';
import fs from 'fs';
import type { DB } from './db/database.js';
import { AppError, forbidden, badRequest, notFound } from './lib/errors.js';
import { networkGuard, csrfGuard, rateLimit, parseCookies } from './middleware/security.js';
import * as auth from './services/auth.js';
import * as catalog from './services/catalog.js';
import * as borrowers from './services/borrowers.js';
import * as yearend from './services/yearend.js';
import { exportTransfer, stageTransfer, checkPassphrase, installStagedEnv } from './services/transfer.js';
import { readEnv } from './lib/envfile.js';
import * as circ from './services/circulation.js';
import * as holds from './services/holds.js';
import * as ledger from './services/ledger.js';
import * as inventory from './services/inventory.js';
import * as imports from './services/imports.js';
import * as backup from './services/backup.js';
import * as reports from './services/reports.js';
import { ageOf } from './services/ageRating.js';
import * as fillDetails from './services/fillDetails.js';
import { lookupIsbn, lookupStatus, saveCover, fetchCover, describeProposal, COVER_DIR } from './services/lookup.js';
import { labelSheet, barcodeSvg } from './services/labels.js';
import { connectStatus, enablePhoneAccess, disablePhoneAccess, caCertPath, isThisComputer } from './services/connect.js';
import { publicDirectoryPdf } from './services/publicPdf.js';
import { onceForClientTxn } from './services/idempotency.js';
import { getAllSettings, getSetting, updateSettings } from './services/settings.js';
import { audit } from './services/audit.js';
import { previewMerge, mergeEditions } from './services/merge.js';
import { quickAdd, undoQuickAdd } from './services/quickadd.js';
import { libraryCardsHtml, selectBorrowers } from './services/cards.js';
import { previewRetention, applyRetention } from './services/retention.js';
import { isValidDate } from './lib/dates.js';
import { certificateInfo } from './tools/certs.js';
import { googleConfigured, startGoogleSignIn, verifyGoogleCallback, staffSessionForEmail } from './services/sso.js';
import * as student from './services/student.js';
import { readIsbnFromImage, readCoverText } from './services/isbnOcr.js';
import { searchBooksOnlineMulti, bookLanguage } from './services/lookup.js';
import { runNetworkCheck } from './services/netcheck.js';
import * as messaging from './services/messaging.js';
import * as flags from './services/flags.js';
import { deletePlan, deleteBook, eraseAllPreview, eraseAllBooks, setErasePassword, checkErasePassword } from './services/deleteBook.js';
import * as shelves from './services/shelves.js';
import { shelfOf } from './services/shelves.js';
const messagingStatus = messaging.messagingStatus;

const COOKIE = 'asl_session';
const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
export const APP_VERSION = '0.38.0';

declare global { namespace Express { interface Request { user?: auth.StaffUser; token?: string } } }

const errors: { at: string; code: string; path: string }[] = [];
export const recentErrors = () => errors.slice(-20).reverse();

export function createApp(db: DB, opts: { clock?: () => Date; onRestart?: () => void; onStop?: () => void; localStopToken?: string } = {}) {
  const now = opts.clock ?? (() => new Date());
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);
  app.use(networkGuard);
  // CSP: 'wasm-unsafe-eval' lets the bundled (same-origin) WebAssembly barcode decoder run; no other scripts are allowed.
  app.use(helmet({
    contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], imgSrc: ["'self'", 'data:', 'blob:', 'https://covers.openlibrary.org', 'https://*.mzstatic.com', 'https://books.google.com', 'https://books.googleusercontent.com',
                                            // a local Open Library mirror's pictures (OPENLIBRARY_COVERS_BASE), if one is set
                                            ...(process.env.OPENLIBRARY_COVERS_BASE ? [new URL(process.env.OPENLIBRARY_COVERS_BASE).origin] : [])], styleSrc: ["'self'", "'unsafe-inline'"],
                                            scriptSrc: ["'self'", "'wasm-unsafe-eval'"], connectSrc: ["'self'"], objectSrc: ["'none'"], frameAncestors: ["'none'"], upgradeInsecureRequests: null } },
    hsts: false,
  }));
  // Pages, scripts and lists are sent compressed (the main app script: ~230 KB → ~50 KB) — quicker on phones' Wi-Fi.
  app.use(compression());
  app.use(express.json({ limit: '8mb' }));

  // ----------------------------------------------------------- helpers
  type H = (req: Request, res: Response) => unknown;
  const wrap = (fn: H) => async (req: Request, res: Response, next: NextFunction) => {
    try { const out = await fn(req, res); if (out !== undefined && !res.headersSent) res.json(out); } catch (e) { next(e); }
  };
  const needs = (...perms: string[]) => (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(new AppError(401, 'signed_out', 'Your session has ended.', 'Please sign in again.'));
    for (const p of perms) if (!req.user.permissions.has(p)) return next(forbidden(p));
    next();
  };
  const num = (v: unknown, what = 'ID') => { const n = Number(v); if (!Number.isInteger(n) || n < 1) throw badRequest(`Invalid ${what}.`); return n; };
  const ip = (req: Request) => req.socket.remoteAddress ?? null;
  // Cookies are marked Secure whenever the request itself arrived over HTTPS.
  const isTls = (req: Request) => !!(req.socket as any).encrypted;
  const setCookie = (req: Request, res: Response, token: string, maxAge: number) =>
    res.append('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${isTls(req) ? '; Secure' : ''}`);
  // Students have their own cookie, which only ever unlocks /api/student/* (never staff pages).
  const STUDENT_COOKIE = 'asl_student';
  // No Max-Age: the student sign-in ends when the browser closes (shared computers). Clearing it still sends Max-Age=0.
  const setStudentCookie = (req: Request, res: Response, token: string, maxAge: number) =>
    res.append('Set-Cookie', `${STUDENT_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax${maxAge <= 0 ? '; Max-Age=0' : ''}${isTls(req) ? '; Secure' : ''}`);

  app.get('/favicon.ico', (_req, res) => res.redirect(301, '/icons/icon-32.png'));
  // ----------------------------------------------------------- health (no private data)
  app.get('/health', (_req, res) => {
    try { db.prepare('SELECT 1').get(); res.json({ status: 'ok', database: 'connected', version: APP_VERSION }); }
    catch { res.status(503).json({ status: 'error', database: 'unavailable' }); }
  });

  // ----------------------------------------------------------- public catalog (allow-listed fields only)
  const publicOn = (_req: Request, _res: Response, next: NextFunction) =>
    getSetting(db, 'public_catalog_enabled', 'true') === 'true' ? next() : next(new AppError(404, 'disabled', 'The public catalog is not enabled.'));
  app.get('/api/public/search', publicOn, wrap(req => {
    const q = req.query as any;
    const r = catalog.searchEditions(db, { q: q.q, genre_id: Number(q.genre_id) || undefined, format_id: Number(q.format_id) || undefined,
      series_id: Number(q.series_id) || undefined, sort: q.sort, page: Number(q.page) || 1, page_size: 25,
      for_age: Number(q.age) || undefined, only_for_age: q.only_for_age === '1' }, true);
    const showShelf = getSetting(db, 'public_show_shelf_location', 'true') === 'true';
    const showLevel = getSetting(db, 'public_show_reading_level', 'true') === 'true';
    r.rows = (r.rows as any[]).map(x => publicRow(x, showShelf, showLevel));
    return r;
  }));
  const publicRow = (x: any, showShelf: boolean, showLevel: boolean) => {
    const out: any = { id: x.id, title: x.title, subtitle: x.subtitle, authors: x.authors, isbn: x.isbn, publisher: x.publisher, pub_year: x.pub_year,
      format: x.format, genre: x.genre, series: x.series, has_cover: !!x.has_cover, copies_total: x.copies_total, copies_available: x.copies_available };
    if (showLevel) { out.reading_level = x.reading_level || 'Not specified'; out.age_range = x.age_range || 'Not specified'; }
    out.age_rating = ageOf(x.age_range) != null ? `${ageOf(x.age_range)}+` : null;     // shown to students (“12+”, “16+”)
    if (student.reviewsOn(db)) Object.assign(out, db.prepare(`SELECT ROUND(AVG(rating), 1) review_avg, COUNT(*) review_count FROM reviews WHERE edition_id = ? AND status = 'approved'`).get(x.id));
    // Students see the shelf; a copy in a storage cabinet shows as “In storage — ask the librarian”.
    if (showShelf) out.shelf = (db.prepare(`SELECT group_concat(DISTINCT CASE WHEN EXISTS (SELECT 1 FROM shelves st WHERE st.id = c.shelf_id AND st.is_storage = 1)
        THEN 'In storage — ask the librarian' ELSE ${shelfOf('c')} END) s FROM copies c WHERE c.edition_id = ? AND c.status <> 'withdrawn'`).get(x.id) as any).s;
    return out;
  };
  // Student catalog home: staff-featured books and new arrivals (allow-listed fields only).
  app.get('/api/public/home', publicOn, wrap(() => {
    const cols = `e.id, e.title, e.authors, e.cover_file IS NOT NULL has_cover, CASE WHEN e.age_range GLOB '[0-9]*' THEN CAST(e.age_range AS INTEGER) || '+' END age_rating,
      (SELECT COUNT(*) FROM copies c WHERE c.edition_id = e.id AND c.status <> 'withdrawn') copies_total,
      (SELECT COUNT(*) FROM copies c WHERE c.edition_id = e.id AND c.status = 'available') copies_available`;
    const visible = `e.is_public = 1 AND e.is_archived = 0 AND EXISTS (SELECT 1 FROM copies c WHERE c.edition_id = e.id AND c.status <> 'withdrawn')`;
    const days = Number(getSetting(db, 'new_arrivals_days', '60'));
    return {
      featured: db.prepare(`SELECT ${cols} FROM editions e WHERE ${visible} AND e.featured = 1 ORDER BY e.title COLLATE NOCASE LIMIT 12`).all(),
      new_arrivals: db.prepare(`SELECT ${cols}, (SELECT MIN(created_at) FROM copies c WHERE c.edition_id = e.id) added FROM editions e
        WHERE ${visible} AND (SELECT MIN(created_at) FROM copies c WHERE c.edition_id = e.id) >= ? ORDER BY added DESC LIMIT 12`)
        .all(new Date(Date.now() - days * 86400_000).toISOString()).map((r: any) => { delete r.added; return r; }),
    };
  }));
  app.get('/api/public/editions/:id/reviews', publicOn, wrap(req => student.publicReviews(db, num(req.params.id))));
  app.get('/api/public/meta', publicOn, wrap(() => ({
    library_name: getSetting(db, 'library_name'), school_name: getSetting(db, 'school_name'),
    genres: db.prepare('SELECT id, name FROM genres WHERE is_active = 1 ORDER BY name').all(),
    formats: db.prepare('SELECT id, name FROM formats WHERE is_active = 1 ORDER BY name').all(),
  })));
  app.get('/api/public/covers/:id', publicOn, (req, res) => {
    const e = db.prepare('SELECT cover_file FROM editions WHERE id = ? AND is_public = 1 AND is_archived = 0').get(Number(req.params.id)) as any;
    sendCover(res, e?.cover_file);
  });
  const sendCover = (res: Response, file?: string) => {
    if (!file) return res.status(404).end();
    const f = path.join(COVER_DIR, path.basename(file));
    if (!fs.existsSync(f)) return res.status(404).end();
    res.set('Cache-Control', 'max-age=3600').sendFile(f);
  };

  // ----------------------------------------------------------- phone setup (public: just the school CA certificate + instructions)
  app.get('/phone-setup/school-library-ca.crt', (_req, res) => {
    const ca = caCertPath();
    if (!ca) return res.status(404).type('text').send('Phone setup is not turned on.');
    res.type('application/x-x509-ca-cert').set('Content-Disposition', 'attachment; filename="school-library-ca.crt"').sendFile(ca);
  });
  // One QR code for phones: this plain-http page never shows a certificate warning. Its script checks whether the phone
  // already trusts the library certificate (by loading a tiny https image); if so it goes straight to the library,
  // otherwise it shows the steps and continues by itself once the certificate is installed.
  // "Student or staff?" — what the QR code opens. Students go to the catalog (secure if this device trusts the library
  // certificate, otherwise plain http on the local network); staff go through the one-time phone setup to the staff app.
  app.get('/welcome.js', (_req, res) => res.type('application/javascript').set('Cache-Control', 'no-store').send(`
    const d = document.body.dataset;
    const test = (url) => new Promise(ok => { const i = new Image(); i.onload = () => ok(true); i.onerror = () => ok(false); i.src = url + 'phone-setup/probe.png?t=' + Date.now(); setTimeout(() => ok(false), 4000); });
    // QR codes use the number address (it works on every device). Devices that can use the library's name switch to it,
    // so the address bar shows applesprings-library.local instead of a number.
    let leaving = false;
    const nameHost = d.plainName ? new URL(d.plainName).hostname : '';
    const target = document.body.dataset.go;            // a page that goes straight on (e.g. the Chromebook catalog)
    if (nameHost && location.hostname !== nameHost) test(d.plainName).then(ok => {
      if (leaving) return;
      if (ok) { leaving = true; location.replace(d.plainName + (target || location.pathname.slice(1) + location.search)); }
      else if (target) location.replace('/' + target);
    });
    else if (target) location.replace('/' + target);
    const student = document.getElementById('student');
    if (student) student.addEventListener('click', async (e) => {
      e.preventDefault(); leaving = true; e.currentTarget.textContent = 'Opening…';
      // Check every address at once (at most 4 seconds), then use the best one that works.
      const bases = [d.secureName, d.secureNumber, d.plainName].filter(Boolean);
      const ok = await Promise.all(bases.map(test));
      const i = ok.indexOf(true);
      location.assign(i >= 0 ? bases[i] + 'catalog' : '/catalog');
    });
  `));
  // "Student or staff?" — what the phone QR code opens.
  app.get('/welcome', (req, res) => {
    const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
    const st = connectStatus(Number(process.env.PORT || 3000));
    const host = String(req.headers.host ?? '').replace(/:\d+$/, '');
    const okHost = /^[a-z0-9.-]+$/i.test(host);
    const secureNumber = st.ready && okHost ? `https://${host}:${st.port}/` : '';
    const secureName = st.name_url ?? '';
    const plainName = st.name_url ? st.name_url.replace(/^https:/, 'http:') : '';
    const origins = [secureNumber, secureName, plainName].filter(Boolean).map(u => u.replace(/\/$/, '')).join(' ');
    res.set('Content-Security-Policy', `default-src 'self'; img-src 'self' ${origins}; script-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
    res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
      <title>${esc(getSetting(db, 'library_name', 'Library'))}</title><link rel="icon" href="/icons/icon-32.png"><link rel="apple-touch-icon" href="/phone-setup/icon.png">
      <style>body{font:18px/1.5 system-ui,sans-serif;max-width:520px;margin:0 auto;padding:24px 16px;color:#1b2430;background:#f5f6f8;text-align:center}
      img.logo{width:96px;height:96px;margin-top:8px} h1{font-size:26px;margin:12px 0 4px} p{color:#556170;margin:0 0 24px}
      a.choice{display:block;text-decoration:none;border-radius:14px;padding:22px 18px;margin:14px 0;font-weight:700;font-size:22px}
      a.choice small{display:block;font-weight:400;font-size:15px;margin-top:4px;opacity:.9}
      #student{background:#1e4d8c;color:#fff} #staff{background:#fff;color:#1e4d8c;border:2px solid #1e4d8c}
      @media (prefers-color-scheme: dark){body{background:#12161c;color:#e6ebf1} p{color:#a3afbd} #staff{background:#1b2129;color:#8fb9f3;border-color:#8fb9f3} #student{background:#2a63ad}}</style></head>
      <body data-secure-name="${esc(secureName)}" data-secure-number="${esc(secureNumber)}" data-plain-name="${esc(plainName)}">
      <img class="logo" src="/phone-setup/icon.png" alt=""><h1>${esc(getSetting(db, 'library_name', 'Library'))}</h1><p>Who are you?</p>
      <a class="choice" id="student" href="/catalog">I’m a student<small>Find books, see what you have checked out, place holds</small></a>
      <a class="choice" id="staff" href="${st.ready && st.own_ca ? '/phone-setup' : esc(secureNumber || '/')}">I’m staff<small>Sign in to check out and manage the library</small></a>
      <script src="/welcome.js"></script></body></html>`);
  });
  // Chromebooks are for students only: straight to the student catalog, by name when the Chromebook can use it.
  app.get('/chromebook', (_req, res) => {
    const st = connectStatus(Number(process.env.PORT || 3000));
    const plainName = st.name_url ? st.name_url.replace(/^https:/, 'http:') : '';
    if (!plainName) return res.redirect(302, '/catalog');
    const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
    res.set('Content-Security-Policy', `default-src 'self'; img-src 'self' ${plainName.replace(/\/$/, '')}; script-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
    res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
      <title>${esc(getSetting(db, 'library_name', 'Library'))}</title><link rel="icon" href="/icons/icon-32.png">
      <style>body{font:18px/1.5 system-ui,sans-serif;text-align:center;padding:60px 16px;color:#1b2430;background:#f5f6f8}</style></head>
      <body data-plain-name="${esc(plainName)}" data-go="catalog"><p>Opening the library catalog…</p><p><a href="/catalog">Open it now</a></p>
      <script src="/welcome.js"></script></body></html>`);
  });
  app.get('/phone-setup/check.js', (_req, res) => res.type('application/javascript').set('Cache-Control', 'no-store').send(`
    // Prefer the friendly name (https://applesprings-library.local:3000/); phones that can't look up .local names
    // (some Android phones) use the number address instead.
    const box = document.getElementById('steps'), ok = document.getElementById('ok');
    const name = document.body.dataset.name, lib = document.body.dataset.lib;
    let done = false, numberWorks = false;
    const go = (url) => { if (done) return; done = true; box.hidden = true; ok.hidden = false; setTimeout(() => location.replace(url), 800); };
    const test = (url, onOk, onFail) => { const img = new Image(); img.onload = onOk; img.onerror = onFail; img.src = url + 'phone-setup/probe.png?t=' + Date.now(); };
    function probe() {
      if (done) return;
      let nameFailed = !name;
      if (name) test(name, () => go(name), () => { nameFailed = true; if (numberWorks) go(lib); });
      test(lib, () => { numberWorks = true; if (nameFailed) go(lib); else setTimeout(() => go(lib), 2500); }, () => { if (nameFailed) box.hidden = false; });
    }
    probe(); setInterval(probe, 3000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) probe(); });
    const copy = document.getElementById('copy');
    if (copy) copy.onclick = () => navigator.clipboard?.writeText(location.href).then(() => { copy.textContent = 'Copied — now paste it in Safari'; });
  `));
  app.get('/phone-setup/icon.png', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'icons', 'icon-180.png')));
  // Loaded over https by the setup page (an http page) to see whether this phone trusts the certificate yet.
  app.get('/phone-setup/probe.png', (_req, res) => { res.set({ 'Cross-Origin-Resource-Policy': 'cross-origin', 'Cache-Control': 'no-store' }); res.sendFile(path.join(PUBLIC_DIR, 'icons', 'icon-32.png')); });
  app.get('/phone-setup', (req, res) => {
    const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
    const st = connectStatus(Number(process.env.PORT || 3000));
    const host = String(req.headers.host ?? '').replace(/:\d+$/, '');
    const libUrl = /^[a-z0-9.-]+$/i.test(host) ? `https://${host}:${st.port}/` : st.library_urls[0];
    const ua = req.get('user-agent') ?? '';
    const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && /Mobile/.test(ua));
    const notSafari = ios && /CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(ua);
    // Staff laptops and desktops (e.g. a Windows ThinkPad) need the certificate too, with their own steps.
    const windows = /Windows NT/.test(ua), mac = /Macintosh/.test(ua) && !ios;
    const device = windows || mac ? 'computer' : 'phone';
    // The certificate's own name (what the phone shows), not today's school name — it may have changed since.
    const caName = esc(st.ca_name ?? `${getSetting(db, 'school_name', 'School')} Library Root CA`);
    const windowsSteps = `<details${windows ? ' open' : ''} id="windows-steps"><summary><b>Windows computer</b> (Edge or Chrome)</summary><ol>
            <li>Click <b>Download certificate</b>, then open the downloaded <b>school-library-ca.crt</b> (Downloads folder) → <b>Open</b>.</li>
            <li>Click <b>Install Certificate…</b> → choose <b>Current User</b> → <b>Next</b>.</li>
            <li>Choose <b>Place all certificates in the following store</b> → <b>Browse…</b> → <b>Trusted Root Certification Authorities</b> → <b>OK</b> → <b>Next</b> → <b>Finish</b>.
              <br><b>Don’t leave it on “Automatically select”</b>: that puts it in the wrong place and this page keeps asking.</li>
            <li>Windows asks <b>“Do you want to install this certificate?”</b> → <b>Yes</b>.</li>
            <li><b>Close every Edge/Chrome window</b>, open it again and go back to the library address. It opens the staff sign-in.</li></ol></details>`;
    const macSteps = `<details${mac ? ' open' : ''} id="mac-steps"><summary><b>Mac</b></summary><ol>
            <li>Click <b>Download certificate</b>, then open the downloaded <b>school-library-ca.crt</b>. <b>Keychain Access</b> opens and adds it.</li>
            <li>In Keychain Access, double-click <b>${caName}</b> → open <b>Trust</b> → set <b>When using this certificate</b> to <b>Always Trust</b>.</li>
            <li>Close the window and enter your Mac password to save.</li>
            <li>Quit the browser, open it again and go back to the library address.</li></ol></details>`;
    const iphone = `<details ${ios ? 'open' : ''}><summary><b>iPhone / iPad</b> (use Safari)</summary><ol>
            <li>Tap <b>Download certificate</b>, then <b>Allow</b>.</li>
            <li>Open <b>Settings</b> → tap <b>Profile Downloaded</b> near the top → <b>Install</b> → enter your passcode → <b>Install</b>.</li>
            <li><b>Don’t skip this one:</b> <b>Settings → General → About → Certificate Trust Settings</b> → turn on <b>${caName}</b>.</li>
            <li>Come back to this page — it continues by itself.</li></ol></details>`;
    const android = `<details ${ios || windows || mac ? '' : 'open'}><summary><b>Android</b></summary><ol>
            <li>Tap <b>Download certificate</b>.</li>
            <li>Open <b>Settings</b> → search <b>“CA certificate”</b> (Security → Encryption &amp; credentials → Install a certificate → CA certificate).</li>
            <li>Tap <b>Install anyway</b> and choose <b>school-library-ca.crt</b> from Downloads.</li>
            <li>Come back to this page — it continues by itself.</li></ol></details>`;
    const body = !st.ready || !st.own_ca ? '<p>Phone access is not turned on yet. On the library computer, open <b>Connect a phone</b>.</p>' : `
      <div id="ok" hidden><p class="big">✓ This ${device} is set up. Opening the library…</p><p><a class="btn" href="${esc(st.name_url ?? libUrl)}">Open the library</a></p></div>
      <div id="steps">
        ${notSafari ? `<div class="warn"><b>Open this page in Safari.</b> On iPhone, the library certificate can only be installed from Safari.
          <p><button id="copy" class="btn" type="button">Copy this page’s link</button></p><p class="small">Then open Safari, tap the address bar, and paste.</p></div>` : ''}
        <p><b>One-time setup for this ${device}</b> (about a minute). After this, the library opens without any warnings.</p>
        <p><a class="btn" href="/phone-setup/school-library-ca.crt">Download certificate</a></p>
        ${windows ? windowsSteps + macSteps + iphone + android : mac ? macSteps + windowsSteps + iphone + android : ios ? iphone + android + windowsSteps + macSteps : android + iphone + windowsSteps + macSteps}
        <p class="small">Check it matches the library computer: <code>${esc(st.ca_fingerprint)}</code></p>
        <p class="small">Already did this on this ${device}? This page checks every few seconds and opens the library when it’s ready.</p>
        ${st.needs_certificate_update ? `<div class="warn"><b>The library computer’s address has changed</b>, so its certificate doesn’t match yet.
          On the library computer, open <b>Connect a phone</b> → <b>Update for the new address</b>, then come back here.</div>` : ''}
        <details id="stuck"><summary><b>Still stuck on this page?</b></summary>
          <ul>
            ${ios ? `<li><b>Check the switch:</b> Settings → General → About → <b>Certificate Trust Settings</b> → <b>${caName}</b> must be <b>on</b> (green). Installing the profile alone isn’t enough.</li>` : ''}
            <li>If you installed a library certificate before, it may be an old one. Compare the code above with the one on the library computer’s <b>Connect a phone</b> page; if they differ, delete the old one${ios ? ' (Settings → General → VPN &amp; Device Management)' : ''} and download it again.</li>
            <li>Close the browser completely, open it again, and scan the QR code again.</li>
          </ul>
          <p><a class="btn" id="try" href="${esc(libUrl)}">Try opening the staff sign-in anyway</a></p>
          <p class="small">If the ${device} trusts the certificate, the staff sign-in opens. If it shows “This connection is not private”, one of the steps above isn’t done yet.</p>
        </details>
      </div>`;
    // Allow the https check image from this same computer (different scheme, so it needs naming here).
    const httpsOrigin = [/^[a-z0-9.-]+$/i.test(host) ? `https://${host}:${st.port}` : '', st.name_url ? st.name_url.replace(/\/$/, '') : ''].join(' ');
    res.set('Content-Security-Policy', `default-src 'self'; img-src 'self' ${httpsOrigin}; script-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
    res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
      <title>Set up this ${device}</title><link rel="apple-touch-icon" href="/phone-setup/icon.png"><style>body{font:17px/1.5 system-ui,sans-serif;max-width:560px;margin:0 auto;padding:16px;color:#1b2430;background:#f5f6f8}
      .btn{display:inline-block;background:#1e4d8c;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:600;border:0;font-size:16px}
      .small{font-size:14px;color:#556170} code{word-break:break-all} li{margin-bottom:8px} details{margin:12px 0;background:#fff;border-radius:8px;padding:8px 12px}
      .big{font-size:22px;font-weight:700;color:#1d6b3a} .warn{background:#fff2d6;border-left:5px solid #7a4b00;padding:10px 14px;border-radius:8px;margin-bottom:12px}</style></head>
      <body data-lib="${esc(libUrl)}" data-name="${esc(st.name_url ?? '')}"><h1>${esc(getSetting(db, 'library_name', 'Library'))}</h1>${body}
      ${st.ready && st.own_ca ? '<script src="/phone-setup/check.js"></script>' : ''}</body></html>`);
  });

  // ----------------------------------------------------------- Google sign-in (OpenID Connect)
  const OIDC_COOKIE = 'asl_oidc';
  app.get('/auth/google/start', rateLimit(30, 15 * 60_000), async (_req, res, next) => {
    try {
      const forStudent = _req.query.for === 'student';
      if (forStudent && !student.portalOn(db)) throw new AppError(404, 'portal_off', 'Student accounts are not turned on at this library.');
      const { url, state } = await startGoogleSignIn(forStudent ? 'student' : 'staff');
      res.append('Set-Cookie', `${OIDC_COOKIE}=${state}; Path=/auth/google; HttpOnly; SameSite=Lax; Max-Age=600${isTls(_req) ? '; Secure' : ''}`);
      res.redirect(302, url);
    } catch (e: any) { if (e instanceof AppError) return res.redirect(302, `/?sso_error=${encodeURIComponent(e.message)}`); next(e); }
  });
  app.get('/auth/google/callback', rateLimit(30, 15 * 60_000), async (req, res) => {
    res.append('Set-Cookie', `${OIDC_COOKIE}=; Path=/auth/google; HttpOnly; SameSite=Lax; Max-Age=0`);
    try {
      const v = await verifyGoogleCallback(db, new URL(req.originalUrl, 'http://placeholder'), parseCookies(req.headers.cookie)[OIDC_COOKIE], ip(req));
      if (v.purpose === 'student') {
        try { setStudentCookie(req, res, student.studentFromGoogleEmail(db, v.email, ip(req)), student.STUDENT_SESSION_HOURS * 3600); res.redirect(302, '/catalog#me'); }
        catch (e: any) { res.redirect(302, `/catalog?sso_error=${encodeURIComponent(e instanceof AppError ? e.message : 'Google sign-in failed.')}`); }
        return;
      }
      const { token } = staffSessionForEmail(db, v.email, ip(req), req.get('user-agent') ?? null);
      setCookie(req, res, token, auth.SESSION_HOURS * 3600);
      res.redirect(302, '/');
    } catch (e: any) {
      const msg = e instanceof AppError ? e.message : 'Google sign-in failed. Please try again or use your library password.';
      if (!(e instanceof AppError)) console.error(JSON.stringify({ level: 'error', at: new Date().toISOString(), path: '/auth/google/callback', message: String(e?.message ?? e).slice(0, 200) }));
      res.redirect(302, `/?sso_error=${encodeURIComponent(msg)}`);
    }
  });

  // ----------------------------------------------------------- session
  app.use('/api', csrfGuard);
  app.use((req, _res, next) => {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    const user = auth.getSessionUser(db, token);
    if (user) { req.user = user; req.token = token; }
    next();
  });

  app.post('/api/auth/login', rateLimit(30, 15 * 60_000), wrap((req, res) => {
    const { token, user } = auth.login(db, req.body?.username, req.body?.password, ip(req), req.get('user-agent') ?? null);
    setCookie(req, res, token, auth.SESSION_HOURS * 3600);
    return { user: publicUser(user) };
  }));
  app.post('/api/auth/logout', wrap((req, res) => {
    if (req.user && req.token) auth.logout(db, req.token, req.user.id);
    setCookie(req, res, '', 0);
    return { ok: true };
  }));
  // First-run setup: create the first administrator from a browser ON THE HOST ITSELF (loopback only).
  const isLoopback = (req: Request) => isThisComputer(req.socket.remoteAddress);
  const noAccounts = () => !db.prepare('SELECT 1 FROM staff_accounts').get();
  app.get('/api/setup', wrap(req => ({ needs_setup: noAccounts(), on_host: isLoopback(req) })));
  app.post('/api/setup', rateLimit(10, 15 * 60_000), wrap((req, res) => {
    if (!isLoopback(req)) throw new AppError(403, 'setup_remote', 'First-time setup can only be done on the library computer itself.');
    const b = req.body ?? {};
    const username = String(b.username ?? '').trim(), name = String(b.display_name ?? '').trim();
    if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username)) throw badRequest('Usernames must be 3–40 letters, numbers, dots, dashes or underscores.');
    if (!name) throw badRequest('Please enter your name.');
    auth.validatePassword(b.password);
    if (b.password !== b.password_again) throw badRequest('The two passwords do not match.');
    const id = db.transaction(() => {
      if (!noAccounts()) throw new AppError(409, 'already_setup', 'Setup has already been completed.', 'Sign in instead.');
      const role = db.prepare("SELECT id FROM roles WHERE name = 'Administrator'").get() as { id: number };
      const r = db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id, must_change_pw, password_changed_at)
                            VALUES (?, ?, ?, ?, 0, datetime('now'))`).run(username, name, auth.hashPassword(b.password), role.id);
      audit(db, { staffId: Number(r.lastInsertRowid), action: 'setup.first_admin_created', entityType: 'staff_account', entityId: Number(r.lastInsertRowid), ip: ip(req) });
      return Number(r.lastInsertRowid);
    }).immediate();
    const { token, user } = auth.createSession(db, id, ip(req), req.get('user-agent') ?? null, 'password');
    setCookie(req, res, token, auth.SESSION_HOURS * 3600);
    return { user: publicUser(user) };
  }));
  app.post('/api/transfer/import', rateLimit(10, 15 * 60_000), express.raw({ type: 'application/octet-stream', limit: '1gb' }), wrap((req, res) => {
    if (!isLoopback(req)) throw new AppError(403, 'host_only', 'A library can only be moved in at the new library computer itself.');
    if (!noAccounts()) throw new AppError(409, 'already_setup', 'This copy of the library is already in use, so a library can’t be moved into it.', 'Move into a brand-new copy instead.');
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw badRequest('Choose the .aslmove file.');
    const envFile = path.join(process.cwd(), '.env');
    const oldKeys = Object.keys(readEnv(envFile));
    const r = stageTransfer(req.body, decodeURIComponent(String(req.get('x-transfer-passphrase') ?? '')));
    audit(db, { staffId: null, action: 'transfer.staged', details: { from_version: r.from_version, created_at: r.created_at }, ip: ip(req) });
    installStagedEnv();
    if (opts.onRestart && process.env.LIBRARY_PACKAGED === '1') for (const k of oldKeys) delete process.env[k];   // the restarted copy reads the moved library's settings
    restartOrAsk(res, { ok: true, ...r });
  }));
  // "Stop Library" on Windows: the launcher proves it runs on this computer, as this user, with the key the server
  // wrote to its private data folder at start-up (Windows has no polite stop signal like Linux's SIGTERM).
  app.post('/api/system/local-stop', wrap((req, res) => {
    const given = Buffer.from(String(req.get('x-library-token') ?? '')), want = Buffer.from(opts.localStopToken ?? '');
    if (!isThisComputer(req.socket.remoteAddress) || !want.length || given.length !== want.length || !crypto.timingSafeEqual(given, want) || !opts.onStop)
      throw new AppError(403, 'forbidden', 'Not allowed.');
    audit(db, { staffId: null, action: 'system.stopped', details: { by: 'Stop Library' }, ip: ip(req) });
    res.json({ ok: true });
    setTimeout(opts.onStop, 200);
  }));
  app.get('/api/auth/options', wrap(() => ({ google: googleConfigured(), google_domain: googleConfigured() ? process.env.GOOGLE_ALLOWED_DOMAIN : null })));
  app.get('/api/auth/me', wrap(req => ({ user: req.user ? { ...publicUser(req.user), on_host: isLoopback(req) } : null })));
  // "Stop library" button: only on the library computer itself, by signed-in staff (not the return station).
  app.post('/api/system/stop', needs(), wrap((req, res) => {
    if (!isLoopback(req)) throw new AppError(403, 'host_only', 'The library can only be stopped at the library computer itself.');
    if (req.user!.kiosk) throw forbidden('staff sign-in');
    if (!opts.onStop) throw new AppError(501, 'not_available', 'Stop the library from the computer’s Stop Library icon.');
    audit(db, { staffId: req.user!.id, action: 'system.stopped', ip: ip(req) });
    res.json({ ok: true });
    setTimeout(opts.onStop, 300);
  }));
  app.post('/api/auth/password', needs(), wrap(req => { if (req.user!.kiosk) throw forbidden('staff sign-in'); auth.changeOwnPassword(db, req.user!.id, req.body?.current, req.body?.next, req.token!); return { ok: true }; }));
  const publicUser = (u: auth.StaffUser) => ({ id: u.id, username: u.username, display_name: u.display_name, role: u.role_name, kiosk: !!u.kiosk,
    must_change_pw: !!u.must_change_pw, checkout_mode: u.checkout_mode, permissions: [...u.permissions].sort() });

  // ----------------------------------------------------------- student accounts (off unless the school turns them on)
  app.get('/api/student/options', publicOn, wrap(() => ({ enabled: student.portalOn(db), reviews: student.reviewsOn(db), google: googleConfigured() })));
  app.post('/api/student/login', publicOn, rateLimit(20, 15 * 60_000), wrap((req, res) => {
    setStudentCookie(req, res, student.studentLogin(db, req.body?.username, req.body?.password, ip(req)), student.STUDENT_SESSION_HOURS * 3600);
    return { ok: true };
  }));
  app.post('/api/student/password', publicOn, rateLimit(20, 15 * 60_000), wrap(req => {
    const s = me(req);
    return student.changeStudentPassword(db, s.id, req.body?.current, req.body?.next, parseCookies(req.headers.cookie)[STUDENT_COOKIE] ?? '');
  }));
  const me = (req: Request) => {
    const s = student.studentFromToken(db, parseCookies(req.headers.cookie)[STUDENT_COOKIE]);
    if (!s) throw new AppError(401, 'student_signed_out', 'Please sign in with your username and password.');
    return s;
  };
  app.post('/api/student/logout', wrap((req, res) => {
    const t = parseCookies(req.headers.cookie)[STUDENT_COOKIE];
    if (t) student.studentLogout(db, t);
    setStudentCookie(req, res, '', 0);
    return { ok: true };
  }));
  app.get('/api/student/me', publicOn, wrap(req => student.myAccount(db, me(req).id, now())));
  app.post('/api/student/holds', publicOn, wrap(req => student.studentPlaceHold(db, me(req).id, num(req.body?.edition_id))));
  app.post('/api/student/holds/:id/cancel', publicOn, wrap(req => student.studentCancelHold(db, me(req).id, num(req.params.id))));
  app.put('/api/student/reviews/:editionId', publicOn, wrap(req => student.saveReview(db, me(req).id, num(req.params.editionId), req.body?.rating, req.body?.body)));
  app.delete('/api/student/reviews/:editionId', publicOn, wrap(req => student.deleteMyReview(db, me(req).id, num(req.params.editionId))));

  // Everything below requires a signed-in user who has set their own password.
  app.use('/api', (req, _res, next) => {
    if (!req.user) return next(new AppError(401, 'signed_out', 'Please sign in.'));
    if (req.user.must_change_pw) return next(new AppError(403, 'must_change_password', 'You must choose a new password before continuing.'));
    next();
  });

  // ----------------------------------------------------------- dashboard & status
  app.get('/api/dashboard', needs('dashboard.view'), wrap(req => ({ ...reports.dashboard(db, now()), flags_open: req.user!.permissions.has('flags.review') ? flags.openCount(db) : null,
    // The yearly “move grades up” reminder: only on the library computer itself, for staff who can do it.
    year_end_reminder: isLoopback(req) && req.user!.permissions.has('borrowers.edit') ? yearend.yearEndReminder(db, now()) : null })));
  app.post('/api/year-end/reminder', needs('borrowers.edit'), wrap(req => {
    if (!isLoopback(req)) throw new AppError(403, 'host_only', 'The yearly reminder is answered at the library computer itself.');
    return yearend.answerYearEndReminder(db, req.user!.id, req.body?.action, now());
  }));
  app.get('/api/status', needs('dashboard.view'), wrap(() => {
    let dbOk = true; try { db.prepare('PRAGMA quick_check').get(); } catch { dbOk = false; }
    const q = (sql: string) => db.prepare(sql).get() as any;
    return {
      version: APP_VERSION, database: dbOk ? 'ok' : 'error', uptime_s: Math.round(process.uptime()), server_time: now().toISOString(),
      last_backup: q(`SELECT id, created_at, status, verified, error FROM backups WHERE kind <> 'pre_restore' ORDER BY id DESC LIMIT 1`) ?? null,
      last_successful_backup: q(`SELECT created_at FROM backups WHERE status = 'created' ORDER BY id DESC LIMIT 1`)?.created_at ?? null,
      last_verified_backup: q(`SELECT verified_at FROM backups WHERE verified = 1 ORDER BY verified_at DESC LIMIT 1`)?.verified_at ?? null,
      last_restore_test: q(`SELECT restore_tested_at, restore_test_result FROM backups WHERE restore_tested_at IS NOT NULL ORDER BY restore_tested_at DESC LIMIT 1`) ?? null,
      offline_conflicts: q(`SELECT COUNT(*) n FROM client_transactions WHERE status = 'conflict'`).n,
      metadata_lookup: getSetting(db, 'metadata_lookup_enabled') === 'true' ? (lookupStatus() ?? { ok: null, note: 'Not used since server start' }) : { ok: null, note: 'Disabled' },
      messaging: messagingStatus(db),
      https: process.env.TLS_CERT_FILE ? { enabled: true, certificate: certificateInfo(process.env.TLS_CERT_FILE) } : { enabled: false, note: 'HTTPS is off. Run “npm run make-cert” and set TLS_CERT_FILE/TLS_KEY_FILE.' },
      google_sign_in: googleConfigured() ? 'configured' : 'not configured',
      recent_errors: recentErrors(),
    };
  }));

  // ----------------------------------------------------------- catalog
  app.get('/api/meta', needs(), wrap(() => ({
    // Shown under the library name, so the address is visible even in the app window (which has no address bar).
    address: (() => { const st = connectStatus(Number(process.env.PORT || 3000)); return (st.name_url ?? st.library_urls[0] ?? null)?.replace(/^https?:\/\//, '').replace(/\/$/, '') ?? null; })(),
    genres: db.prepare('SELECT * FROM genres ORDER BY is_active DESC, name').all(),
    formats: db.prepare('SELECT * FROM formats ORDER BY is_active DESC, name').all(),
    series: db.prepare('SELECT id, name FROM series ORDER BY name').all(),
    shelves: shelves.listShelves(db).map(s => ({ id: s.id, name: s.name, genres: (s.genres ?? []).map(g => g.name), full: !!s.is_full, storage: !!s.is_storage })),
    tags: db.prepare('SELECT name FROM tags ORDER BY name').pluck().all(),
    categories: db.prepare('SELECT * FROM borrower_categories ORDER BY id').all(),
    messaging_enabled: messaging.enabledChannels(db),
    settings: Object.fromEntries(Object.entries(getAllSettings(db)).filter(([k]) => ['library_name', 'school_name', 'copy_id_prefix', 'appearance_default', 'overdue_fee_per_day', 'messaging_integration', 'student_portal_enabled', 'student_reviews_enabled'].includes(k))),
  })));
  app.get('/api/editions', needs('catalog.view'), wrap(req => {
    const q = req.query as any;
    return catalog.searchEditions(db, { q: q.q, genre_id: Number(q.genre_id) || undefined, format_id: Number(q.format_id) || undefined, series_id: Number(q.series_id) || undefined,
      tag: q.tag || undefined, year_from: Number(q.year_from) || undefined, year_to: Number(q.year_to) || undefined, comics: q.comics === '1',
      sort: q.sort, page: Number(q.page) || 1, page_size: Number(q.page_size) || 25, include_archived: q.include_archived === '1' });
  }));
  // Read the ISBN printed on the back of a book from a camera picture (for barcodes that don't contain it).
  app.post('/api/isbn-from-photo', needs(), rateLimit(120, 15 * 60_000), express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '8mb' }), wrap(async req => {
    if (!['circulation.checkout', 'circulation.return', 'catalog.edit'].some(p => req.user!.permissions.has(p)) || req.user!.kiosk) throw forbidden('catalog.edit');
    if (!Buffer.isBuffer(req.body) || req.body.length < 100) throw badRequest('Send a photo of the back of the book.');
    const { isbn } = await readIsbnFromImage(req.body);
    return { isbn };
  }));
  // Find a book from a photo of its front cover or spine (or from words typed/edited by staff): this catalog first,
  // then the online book services (Add a book only).
  // Network check: can this computer reach the internet and each online book service? (Any staff member can run it.)
  app.get('/api/network-check', needs('catalog.view'), rateLimit(30, 15 * 60_000), wrap(async req => {
    if (req.user!.kiosk) throw forbidden('catalog.view');
    return runNetworkCheck(fetch);
  }));
  // A tiny answer for timing the trip from this device to the library computer.
  app.get('/api/ping', needs(), wrap(() => ({ ok: true, at: Date.now() })));
  app.post('/api/identify-book', needs('catalog.view'), rateLimit(120, 15 * 60_000), wrap(async req => {
    if (!['circulation.checkout', 'circulation.return', 'catalog.edit'].some(p => req.user!.permissions.has(p)) || req.user!.kiosk) throw forbidden('catalog.edit');
    const images = (Array.isArray(req.body?.images) ? req.body.images : []).slice(0, 3)
      .map((d: unknown) => Buffer.from(String(d ?? '').replace(/^data:image\/\w+;base64,/, ''), 'base64')).filter((b: Buffer) => b.length > 100);
    let query = String(req.body?.query ?? '').trim().slice(0, 200), queries = query ? [query] : [], lines: string[] = [];
    if (!query && images.length) ({ query, queries, lines } = await readCoverText(images));
    if (!query) return { query: '', lines, catalog: [], online: { books: [] }, message: 'No words could be read. Take the photo straight on, in good light, so the title fills most of the picture — or type the title.' };
    // This library first (best match over the searches), then online.
    const seen = new Map<number, any>();
    for (const q of queries.slice(0, 2)) for (const m of catalog.catalogMatchesForWords(db, q)) if (!seen.has(m.id)) seen.set(m.id, m);
    const inCatalog = [...seen.values()].slice(0, 6);
    const lang = bookLanguage(req.body?.lang);
    const online = req.body?.online && req.user!.permissions.has('catalog.edit') ? await searchBooksOnlineMulti(db, queries, fetch, lang) : { books: [] };
    return { query, lines, catalog: inCatalog, online, lang };
  }));
  // First scan of a store barcode at the desk: link it to the book by its ISBN (anyone who checks out, returns or catalogs).
  app.post('/api/editions/link-store-code', needs(), wrap(req => {
    if (!['circulation.checkout', 'circulation.return', 'catalog.edit'].some(p => req.user!.permissions.has(p)) || req.user!.kiosk) throw forbidden('catalog.edit');
    return catalog.linkStoreCode(db, req.user!.id, req.body?.store_code, req.body?.isbn, { preview: !!req.body?.preview });
  }));
  // Which book has this store barcode (UPC)? Used by Add a book when a store barcode is scanned.
  app.get('/api/editions/by-store-code', needs('catalog.view'), wrap(req => {
    const code = catalog.asStoreCode(req.query.code);
    if (!code) return { store_code: null, editions: [] };
    const ids = catalog.editionIdsForStoreCode(db, code);
    return { store_code: code, editions: ids.length ? db.prepare(`SELECT id, title, authors FROM editions WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids) : [] };
  }));
  app.get('/api/editions/:id', needs('catalog.view'), wrap(req => {
    const e = catalog.getEdition(db, num(req.params.id));
    if (!req.user!.permissions.has('borrowers.view')) e.holds = e.holds.map((h: any) => ({ id: h.id, status: h.status, placed_at: h.placed_at }));
    e.flag = flags.bookFlagStatus(db, e.id);
    // Only where the age rating came from is sent (the rest of the online details stays on the Flagged books page).
    try { const a = e.content_info ? JSON.parse(e.content_info).age : null; e.age_basis = a && a.label === e.age_range ? `${a.basis}${a.estimated ? ' (estimate)' : ''}` : null; } catch { e.age_basis = null; }
    delete e.content_info;
    return e;
  }));
  app.post('/api/editions/check-duplicates', needs('catalog.edit'), wrap(req => ({ candidates: catalog.findDuplicateCandidates(db, req.body ?? {}) })));
  app.post('/api/editions', needs('catalog.edit'), wrap(req => ({ id: catalog.createEdition(db, req.user!.id, req.body ?? {}) })));
  app.put('/api/editions/:id', needs('catalog.edit'), wrap(req => { catalog.updateEdition(db, req.user!.id, num(req.params.id), req.body?.version, req.body ?? {}, { fromLookup: !!req.body?.from_lookup }); return { ok: true }; }));
  app.post('/api/quick-add', needs('catalog.edit', 'copies.manage'), wrap(async req => quickAdd(db, req.user!, req.body ?? {})));
  app.post('/api/quick-add/undo', needs('catalog.edit', 'copies.manage'), wrap(req => undoQuickAdd(db, req.user!, String(req.body?.copy_code ?? ''), Number(req.body?.copy_id) || null)));
  app.post('/api/editions/:id/feature', needs('catalog.edit'), wrap(req => {
    const id = num(req.params.id), on = !!req.body?.featured;
    if (!db.prepare('UPDATE editions SET featured = ? WHERE id = ?').run(on ? 1 : 0, id).changes) throw notFound('Edition');
    audit(db, { staffId: req.user!.id, action: on ? 'edition.featured' : 'edition.unfeatured', entityType: 'edition', entityId: id });
    return { ok: true };
  }));
  app.post('/api/editions/:id/archive', needs('catalog.edit'), wrap(req => {
    const id = num(req.params.id);
    const active = (db.prepare(`SELECT COUNT(*) n FROM copies WHERE edition_id = ? AND status NOT IN ('withdrawn','lost')`).get(id) as any).n;
    if (req.body?.archived && active) throw new AppError(409, 'has_copies', 'This edition still has copies in the collection.', 'Withdraw its copies first.');
    db.prepare('UPDATE editions SET is_archived = ?, version = version + 1 WHERE id = ?').run(req.body?.archived ? 1 : 0, id);
    audit(db, { staffId: req.user!.id, action: req.body?.archived ? 'edition.archived' : 'edition.unarchived', entityType: 'edition', entityId: id });
    return { ok: true };
  }));
  // “Erase all books” (start the catalog over): its own password (set by an administrator, given to whoever may use it),
  // the typed words, and a backup first. Anyone who can edit the catalog and knows the password can do it.
  app.get('/api/catalog/erase-all', needs('catalog.edit', 'copies.manage'), wrap(() => eraseAllPreview(db)));
  app.put('/api/catalog/erase-all/password', needs('settings.manage'), wrap(req => setErasePassword(db, req.user!.id, req.body?.password)));
  app.post('/api/catalog/erase-all', rateLimit(10, 15 * 60_000), needs('catalog.edit', 'copies.manage'), wrap(req => eraseAllBooks(db, req.user!, req.body ?? {}, {
    checkPassword: (pw) => checkErasePassword(db, pw),
    backup: () => backup.createBackup(db, req.user!.id, 'manual'),
  })));
  app.get('/api/editions/:id/delete-plan', needs('catalog.edit', 'copies.manage'), wrap(req => deletePlan(db, num(req.params.id))));
  app.post('/api/editions/:id/delete', needs('catalog.edit', 'copies.manage'), wrap(req => deleteBook(db, req.user!, num(req.params.id), req.body?.reason)));
  app.get('/api/editions/:id/merge-preview', needs('catalog.edit'), wrap(req => previewMerge(db, num(req.params.id), num(req.query.into, 'target edition'))));
  app.post('/api/editions/:id/merge', needs('catalog.edit', 'copies.manage'), wrap(req => mergeEditions(db, req.user!.id, num(req.params.id), num(req.body?.into, 'target edition'), req.body?.reason)));
  app.post('/api/lookup/isbn', needs('catalog.edit'), wrap(async req => {
    const r = await lookupIsbn(db, req.body?.isbn);
    if ('error' in r || !r.found) return r;
    return { found: true, fields: describeProposal(db, r.proposal, r.sources), cover_url: r.proposal.cover_url ?? null, covers: r.covers ?? [],
             sources: [...new Set(Object.values(r.sources).filter(s => s))] };
  }));
  app.post('/api/editions/:id/lookup', needs('catalog.edit'), wrap(async req => {
    const e = catalog.getEdition(db, num(req.params.id));
    if (!e.isbn) throw badRequest('This edition has no ISBN to look up.');
    const stored = (db.prepare('SELECT lookup_proposal FROM editions WHERE id = ?').get(e.id) as any).lookup_proposal;
    let r: any = await (async () => {
      if (!stored) return lookupIsbn(db, e.isbn);
      const j = JSON.parse(stored);
      return j.proposal ? { found: true, ...j } : { found: true, proposal: j, sources: {} };   // older stored proposals had no sources
    })();
    db.prepare(`UPDATE editions SET lookup_status = ?, lookup_attempted_at = ?, lookup_proposal = NULL WHERE id = ?`).run(r.error ? 'failed' : 'done', new Date().toISOString(), e.id);
    if (r.error || !r.found) return r;
    // Compare with current values. Tags/series are only offered when the record has none (never silently replaced).
    const current = (f: string) => f === 'tags' ? e.tags : f === 'series' ? e.series.map((x: any) => ({ name: x.name, order: x.order })) : e[f] ?? null;
    const fields = describeProposal(db, r.proposal, r.sources ?? {})
      .filter(f => !(f.field === 'tags' && e.tags.length) && !(f.field === 'series' && e.series.length))
      .filter(f => JSON.stringify(f.value) !== JSON.stringify(current(f.field)))
      .map(f => ({ ...f, current: f.field === 'format_id' ? e.format_name : f.field === 'primary_genre_id' ? e.primary_genre_name : current(f.field),
                   manually_edited: e.manual_fields.includes(f.field) }));
    // Every cover found is offered; a book that already has one keeps it unless staff pick a new one.
    r = { found: true, fields, cover_url: e.cover_file ? null : r.proposal.cover_url ?? null, covers: r.covers ?? (r.proposal.cover_url ? [{ url: r.proposal.cover_url, source: r.sources?.cover_url ?? 'Open Library' }] : []),
          has_cover: !!e.cover_file, version: e.version, sources: [...new Set(Object.values(r.sources ?? {}))] };
    return r;
  }));
  app.post('/api/editions/:id/cover-from-url', needs('catalog.edit'), wrap(async req => {
    try { return { file: await fetchCover(db, num(req.params.id), String(req.body?.url ?? '')) }; }
    catch (e: any) { throw badRequest(e.message, 'You can upload a cover image instead.'); }
  }));
  app.post('/api/editions/:id/cover', needs('catalog.edit'), express.raw({ type: ['image/jpeg', 'image/png'], limit: '3mb' }), wrap(req => {
    const id = num(req.params.id);
    if (!db.prepare('SELECT 1 FROM editions WHERE id = ?').get(id)) throw notFound('Edition');
    if (!Buffer.isBuffer(req.body)) throw badRequest('Upload a JPEG or PNG image.');
    try { const f = saveCover(db, id, req.body, req.get('content-type') ?? ''); audit(db, { staffId: req.user!.id, action: 'edition.cover_uploaded', entityType: 'edition', entityId: id }); return { file: f }; }
    catch (e: any) { throw badRequest(e.message); }
  }));
  app.get('/api/editions/:id/cover', needs('catalog.view'), (req, res) => {
    sendCover(res, (db.prepare('SELECT cover_file FROM editions WHERE id = ?').get(Number(req.params.id)) as any)?.cover_file);
  });
  app.post('/api/editions/:id/copies', needs('copies.manage'), wrap(req => {
    const id = num(req.params.id);
    const codes = catalog.addCopies(db, req.user!.id, id, Number(req.body?.count ?? 1), req.body ?? {});
    return { codes, shelf_warning: shelves.shelfWarning(db, id, shelves.shelfIdOrNull(db, req.body?.shelf_id)) };
  }));
  app.get('/api/copies/number-gaps', needs('catalog.view'), wrap(() => catalog.copyNumberGaps(db)));
  app.post('/api/copies/tidy-numbers', needs('copies.manage'), wrap(req => catalog.tidyCopyNumbers(db, req.user!.id)));
  app.get('/api/copies', needs('catalog.view'), wrap(req => catalog.listCopies(db, { q: String(req.query.q ?? ''), status: String(req.query.status ?? '') || undefined, page: Number(req.query.page) || 1, comics: req.query.comics === '1' })));
  app.get('/api/scan/:code', needs('catalog.view'), wrap(req => {
    const code = String(req.params.code).trim().toUpperCase();
    if (db.prepare('SELECT 1 FROM copies c JOIN editions e ON e.id = c.edition_id AND e.erased = 0 WHERE c.copy_code = ?').get(code)) return { type: 'copy', code };
    const isbn = circ.asIsbn(code);
    const ed = isbn ? db.prepare('SELECT id FROM editions WHERE isbn = ? AND is_archived = 0').get(isbn) as any : null;
    return ed ? { type: 'edition', id: ed.id } : { type: 'none' };
  }));
  app.get('/api/copies/:code', needs('catalog.view'), wrap(req => {
    const h: any = catalog.copyHistory(db, String(req.params.code));
    h.shelf_warning = h.copy.shelf_ok || h.copy.status === 'withdrawn' ? null : shelves.shelfWarning(db, h.copy.edition_id, h.copy.shelf_id);
    if (!req.user!.permissions.has('borrowers.view')) h.loans = (h.loans as any[]).map(l => ({ ...l, first_name: undefined, last_name: undefined, library_id: undefined }));
    return h;
  }));
  app.put('/api/copies/:code', needs('copies.manage'), wrap(req => {
    catalog.updateCopy(db, req.user!.id, String(req.params.code), req.body ?? {});
    const c = catalog.getCopyByCode(db, String(req.params.code));
    return { ok: true, shelf_warning: 'shelf_id' in (req.body ?? {}) && !c.shelf_ok ? shelves.shelfWarning(db, c.edition_id, c.shelf_id) : null };
  }));
  app.get('/api/series/:id', needs('catalog.view'), wrap(req => catalog.seriesPage(db, num(req.params.id))));
  app.post('/api/vocab/:table', needs('catalog.edit'), wrap(req => {
    const t = String(req.params.table);
    if (!['genres', 'formats', 'series'].includes(t)) throw badRequest('Unknown list.');
    if ((t === 'genres' || t === 'formats') && !req.user!.permissions.has('settings.manage')) throw forbidden('settings.manage');
    const name = String(req.body?.name ?? '').trim();
    if (!name) throw badRequest('Name is required.');
    if (req.body?.id) { catalog.renameVocab(db, req.user!.id, t as any, num(req.body.id), name); return { ok: true }; }
    try {
      const id = t === 'formats' ? db.prepare('INSERT INTO formats (name, is_comic) VALUES (?, ?)').run(name, req.body?.is_comic ? 1 : 0).lastInsertRowid
        : db.prepare(`INSERT INTO ${t} (name) VALUES (?)`).run(name).lastInsertRowid;
      audit(db, { staffId: req.user!.id, action: `${t}.created`, entityType: t, entityId: Number(id), details: { name } });
      return { id: Number(id) };
    } catch { throw new AppError(409, 'duplicate', `“${name}” already exists.`); }
  }));
  // Shelves: named places, and which copies are on each (Quick add fills them one shelf at a time).
  app.get('/api/shelves', needs('catalog.view'), wrap(() => shelves.shelvesOverview(db)));
  app.post('/api/shelves', needs('copies.manage'), wrap(req => shelves.createShelf(db, req.user!.id, req.body ?? {})));
  app.put('/api/shelves/:id', needs('copies.manage'), wrap(req => shelves.updateShelf(db, req.user!.id, num(req.params.id), req.body ?? {})));
  app.delete('/api/shelves/:id', needs('copies.manage'), wrap(req => shelves.deleteShelf(db, req.user!.id, num(req.params.id))));
  // Books scanned in but not on any shelf or in any cabinet yet (the “Not on a shelf” page).
  app.get('/api/shelves/not-on-a-shelf', needs('catalog.view'), wrap(() => shelves.unshelvedCopies(db)));
  app.get('/api/shelves/:id', needs('catalog.view'), wrap(req => shelves.shelfCopies(db, num(req.params.id))));
  app.post('/api/editions/:id/shelve', needs('copies.manage'), wrap(req => {
    // A new shelf can be made right here (by name); otherwise an existing shelf, or none.
    const name = String(req.body?.new_shelf ?? '').trim();
    const shelfId = name ? shelves.createShelf(db, req.user!.id, { name }).id : req.body?.shelf_id;
    return shelves.shelveBook(db, req.user!.id, num(req.params.id), shelfId, req.body?.codes);
  }));
  app.post('/api/copies/:code/shelf-ok', needs('copies.manage'), wrap(req => shelves.copyBelongsHere(db, req.user!.id, String(req.params.code))));
  app.put('/api/copies/:code/shelf', needs('copies.manage'), wrap(req => shelves.shelveCopy(db, req.user!.id, String(req.params.code), req.body?.shelf_id)));
  app.post('/api/genres/merge', needs('settings.manage'), wrap(req => { catalog.mergeGenre(db, req.user!.id, num(req.body?.from_id), num(req.body?.to_id)); return { ok: true }; }));
  app.post('/api/formats/:id/retire', needs('settings.manage'), wrap(req => {
    const id = num(req.params.id), to = req.body?.reassign_to ? num(req.body.reassign_to) : null;
    const used = (db.prepare('SELECT COUNT(*) n FROM editions WHERE format_id = ?').get(id) as any).n;
    if (used && !to) throw new AppError(409, 'in_use', `${used} edition(s) use this format.`, 'Choose a format to move them to.');
    db.transaction(() => {
      if (to) db.prepare('UPDATE editions SET format_id = ? WHERE format_id = ?').run(to, id);
      db.prepare('UPDATE formats SET is_active = 0 WHERE id = ?').run(id);
      audit(db, { staffId: req.user!.id, action: 'format.retired', entityType: 'format', entityId: id, details: { moved: used, to } });
    })();
    return { ok: true };
  }));
  app.get('/labels', needs('copies.manage'), (req, res, next) => {
    try {
      // ids= (copies' own ids, e.g. from a Quick add session: they never change) or codes=.
      const ids = String(req.query.ids ?? '').split(/[\s,]+/).filter(x => /^\d+$/.test(x)).map(Number);
      const codes = ids.length ? ids.map(id => (db.prepare('SELECT copy_code FROM copies WHERE id = ?').get(id) as any)?.copy_code).filter(Boolean)
        : String(req.query.codes ?? '').split(/[\s,]+/).filter(Boolean);
      const layout = req.query.thermal === '1' ? { thermal: true, labelWidthIn: 2, labelHeightIn: 1 } : {};
      if (req.query.symbology === 'qrcode') (layout as any).symbology = 'qrcode';
      res.type('html').send(labelSheet(db, req.user!.id, codes, { kind: req.query.kind === 'isbn' ? 'isbn' : 'copy', layout, skip: Number(req.query.skip) || 0 }));
    } catch (e) { next(e); }
  });
  app.get('/library-cards', needs('borrowers.view'), (req, res, next) => {
    try {
      const q = req.query as any;
      const withCodes = q.codes === '1';
      if (withCodes && !req.user!.permissions.has('portal.manage')) throw forbidden('portal.manage');
      if (withCodes && getSetting(db, 'student_portal_enabled', 'false') !== 'true') throw badRequest('Turn on student accounts in Settings before printing passwords.');
      const ids = String(q.ids ?? '').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0);
      const list = selectBorrowers(db, { ids, grade: q.grade || undefined, all: q.all === '1' });
      res.type('html').set('Cache-Control', 'no-store').send(libraryCardsHtml(db, req.user!.id, list, { withCodes,
        signInAt: (() => {
          const st = connectStatus(Number(process.env.PORT || 3000));
          if (st.short_url) return `${st.short_url.replace(/^https?:\/\//, '').replace(/\/$/, '')}/catalog`;
          const u = st.name_url ?? st.library_urls[0]; return u ? `http://${u.replace(/^https?:\/\//, '').replace(/\/$/, '')}/catalog` : null;
        })() }));
    } catch (e) { next(e); }
  });
  app.get('/api/borrowers/groups', needs('borrowers.view'), wrap(() => ({
    grades: db.prepare(`SELECT DISTINCT grade FROM borrowers WHERE status = 'active' AND grade IS NOT NULL ORDER BY grade`).pluck().all(),
  })));
  // End of year: archive a grade that has left; move everyone else up a grade.
  const group = (q: any) => ({ grade: q?.grade ? String(q.grade) : undefined });
  app.get('/api/year-end/archive-preview', needs('borrowers.archive'), wrap(req => yearend.archivePreview(db, group(req.query))));
  app.post('/api/year-end/archive', needs('borrowers.archive'), wrap(req => yearend.bulkArchive(db, req.user!.id, { ...group(req.body), reason: req.body?.reason, include_with_loans: !!req.body?.include_with_loans })));
  app.get('/api/year-end/grades', needs('borrowers.edit'), wrap(() => yearend.promotionPreview(db)));
  app.post('/api/year-end/promote', needs('borrowers.edit'), wrap(req => yearend.promoteGrades(db, req.user!.id, req.body?.map)));
  // Charts page: counts only (no student data).
  app.get('/api/stats', needs('reports.view'), wrap(() => {
    const t = new Date(now()); const start = new Date(t.getFullYear(), t.getMonth() - 11, 1);
    const from = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-01`;
    const byMonth = new Map((db.prepare(`SELECT substr(checkout_date, 1, 7) m, COUNT(*) n FROM loans WHERE checkout_date >= ? GROUP BY m`).all(from) as any[]).map(r => [r.m, r.n]));
    const months = Array.from({ length: 12 }, (_, i) => { const d = new Date(start.getFullYear(), start.getMonth() + i, 1); const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      return { label: d.toLocaleString('en-US', { month: 'short' }) + (d.getMonth() === 0 || i === 0 ? ` ${d.getFullYear()}` : ''), value: byMonth.get(k) ?? 0 }; });
    const wd = new Map((db.prepare(`SELECT CAST(strftime('%w', checkout_date) AS INTEGER) d, COUNT(*) n FROM loans WHERE checkout_date >= ? GROUP BY d`).all(from) as any[]).map(r => [r.d, r.n]));
    const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].map((label, i) => ({ label, value: wd.get(i + 1) ?? 0 }));
    const hr = new Map((db.prepare(`SELECT CAST(strftime('%H', checked_out_at, 'localtime') AS INTEGER) h, COUNT(*) n FROM loans WHERE checkout_date >= ? GROUP BY h`).all(from) as any[]).map(r => [r.h, r.n]));
    const used = [...hr.keys()];
    const lo = Math.min(7, ...used), hi = Math.max(16, ...used);
    const hours = Array.from({ length: hi - lo + 1 }, (_, i) => { const h24 = lo + i; return { label: `${h24 % 12 || 12}${h24 < 12 ? 'a' : 'p'}`, value: hr.get(h24) ?? 0 }; });
    const top = (db.prepare(`SELECT e.title label, COUNT(*) value FROM loans l JOIN copies c ON c.id = l.copy_id JOIN editions e ON e.id = c.edition_id AND e.erased = 0
        WHERE l.checkout_date >= ? GROUP BY e.id ORDER BY value DESC, e.title COLLATE NOCASE LIMIT 10`).all(from));
    const genres = (db.prepare(`SELECT COALESCE(g.name, 'No genre') label, COUNT(*) value FROM copies c JOIN editions e ON e.id = c.edition_id AND e.erased = 0 LEFT JOIN genres g ON g.id = e.primary_genre_id
        WHERE c.status NOT IN ('withdrawn', 'lost') GROUP BY label ORDER BY value DESC LIMIT 12`).all());
    return { from, months, weekdays, hours, top, genres };
  }));
  // Student reviews: staff approve before anything is shown publicly.
  // Flagged books: listed for review only — a person decides what happens to each book.
  app.get('/api/flags', needs('flags.review'), wrap(req => flags.listFlags(db, String(req.query.status ?? 'open'))));
  app.get('/api/flags/status', needs('flags.review'), wrap(() => ({ open: flags.openCount(db), missing: flags.missingDetailsCount(db), auto: getSetting(db, 'content_flags_auto', 'true') === 'true',
    words: getSetting(db, 'content_flag_words'), age_limit: Number(getSetting(db, 'content_flag_age', '16')) || 0, online_lookup: getSetting(db, 'metadata_lookup_enabled', 'true') === 'true',
    online: flags.onlineCheckStatus(), not_checked_online: flags.booksWithoutOnlineCheck(db) })));
  app.put('/api/flags/rules', needs('flags.review'), wrap(req => flags.saveFlagRules(db, req.user!.id, req.body?.words, req.body?.auto, req.body?.age_limit)));
  app.post('/api/flags/check-library', needs('flags.review'), wrap(() => {
    const r = flags.checkAllBooks(db);
    flags.checkOnline(db, isbn => lookupIsbn(db, isbn), 100_000).catch(() => {});      // books added earlier: fetch their online details in the background
    return r;
  }));
  app.post('/api/flags/:id/decide', needs('flags.review'), wrap(req => flags.decideFlag(db, req.user!, num(req.params.id), String(req.body?.decision ?? ''), req.body?.note)));
  app.get('/api/flags/missing', needs('flags.review'), wrap(req => flags.missingDetails(db, Number(req.query.page) || 1)));
  // Fill in what's blank on the Missing details list from the book services, in the background.
  app.get('/api/flags/missing/fill', needs('flags.review'), wrap(() => ({ ...fillDetails.fillStatus(), with_isbn: flags.missingWithIsbn(db).length })));
  app.post('/api/flags/missing/fill', needs('flags.review', 'catalog.edit'), wrap(req => { const { finished: _f, ...st } = fillDetails.startFill(db, req.user!.id, process.env.FILL_PAUSE_MS ? { pauseMs: Number(process.env.FILL_PAUSE_MS) } : {}) as any; return st; }));
  app.post('/api/flags/missing/fill/stop', needs('flags.review', 'catalog.edit'), wrap(() => fillDetails.stopFill()));
  app.post('/api/editions/:id/details-ok', needs('catalog.edit'), wrap(req => flags.setDetailsOk(db, req.user!.id, num(req.params.id), req.body?.ok !== false)));
  app.post('/api/flags/:id/reopen', needs('flags.review'), wrap(req => flags.reopenFlag(db, req.user!.id, num(req.params.id))));
  app.post('/api/editions/:id/flag', needs('catalog.edit'), wrap(req => flags.flagBook(db, req.user!.id, num(req.params.id), req.body?.note)));
  app.get('/api/reviews', needs('reviews.moderate'), wrap(req => student.reviewQueue(db, String(req.query.status ?? 'pending'))));
  app.post('/api/reviews/:id/decide', needs('reviews.moderate'), wrap(req => student.decideReview(db, req.user!.id, num(req.params.id), !!req.body?.approve)));
  app.get('/api/saved-searches', needs('catalog.view'), wrap(req => db.prepare('SELECT id, name, query_json FROM saved_searches WHERE staff_id = ? ORDER BY name').all(req.user!.id)));
  app.post('/api/saved-searches', needs('catalog.view'), wrap(req => {
    const name = String(req.body?.name ?? '').trim().slice(0, 60);
    if (!name) throw badRequest('Name the search.');
    db.prepare('INSERT OR REPLACE INTO saved_searches (staff_id, name, query_json) VALUES (?, ?, ?)').run(req.user!.id, name, JSON.stringify(req.body?.query ?? {}));
    return { ok: true };
  }));

  // ----------------------------------------------------------- borrowers
  app.get('/api/borrowers', needs('borrowers.view'), wrap(req => {
    if (req.query.archived === '1' && !req.user!.permissions.has('borrowers.archive')) throw forbidden('borrowers.archive');
    return borrowers.searchBorrowers(db, String(req.query.q ?? ''), req.query.archived === '1', now());
  }));
  app.get('/api/borrowers/list', needs('borrowers.view'), wrap(req => {
    const archived = req.query.archived === '1';
    if (archived && !req.user!.permissions.has('borrowers.archive')) throw forbidden('borrowers.archive');
    return borrowers.listBorrowers(db, { q: String(req.query.q ?? ''), grade: String(req.query.grade ?? ''), archived, page: Number(req.query.page) || 1,
      graduates: req.query.show === 'graduates', class: String(req.query.class ?? '') }, now());
  }));
  app.get('/api/borrowers/:id', needs('borrowers.view'), wrap(req => {
    const b = borrowers.getBorrower(db, num(req.params.id), now());
    if (req.user!.permissions.has('finance.view')) b.balance_cents = ledger.balanceCents(db, b.id);
    return b;
  }));
  app.post('/api/borrowers', needs('borrowers.edit'), wrap(req => borrowers.createBorrower(db, req.user!.id, req.body ?? {})));
  app.put('/api/borrowers/:id', needs('borrowers.edit'), wrap(req => {
    // (No reason is asked for: every change is still recorded in the activity log with who made it and when.)
    borrowers.updateBorrower(db, req.user!.id, num(req.params.id), req.body ?? {}, req.body?.reason); return { ok: true };
  }));
  app.post('/api/borrowers/:id/archive', needs('borrowers.archive'), wrap(req => { borrowers.setArchived(db, req.user!.id, num(req.params.id), !!req.body?.archived, req.body?.reason); return { ok: true }; }));
  app.post('/api/imports/borrowers/preview', needs('borrowers.import'), wrap(req => imports.previewBorrowerImport(db, req.user!.id, req.body ?? {})));
  app.post('/api/imports/catalog/preview', needs('catalog.edit', 'copies.manage'), wrap(req => imports.previewCatalogImport(db, req.user!.id, req.body ?? {})));
  const importPerm = (req: Request) => {
    const job = db.prepare('SELECT kind FROM import_jobs WHERE id = ?').get(Number(req.params.id)) as any;
    if (!job) throw notFound('Import job');
    for (const p of job.kind === 'catalog' ? ['catalog.edit', 'copies.manage'] : ['borrowers.import']) if (!req.user!.permissions.has(p)) throw forbidden(p);
    return job.kind as string;
  };
  app.post('/api/imports/:id/commit', needs(), wrap(req => importPerm(req) === 'catalog'
    ? imports.commitCatalogImport(db, req.user!.id, num(req.params.id), { approved_flags: req.body?.approved_flags, allow_reimport: !!req.body?.allow_reimport })
    : imports.commitBorrowerImport(db, req.user!.id, num(req.params.id), { apply_updates: !!req.body?.apply_updates, approved_flags: req.body?.approved_flags })));
  app.post('/api/imports/:id/cancel', needs(), wrap(req => { importPerm(req); imports.cancelImport(db, req.user!.id, num(req.params.id)); return { ok: true }; }));
  app.get('/api/imports', needs(), wrap(req => db.prepare(`SELECT id, kind, file_name, status, summary_json, created_at, committed_at FROM import_jobs
      WHERE (kind = 'borrowers' AND ?) OR (kind = 'catalog' AND ?) ORDER BY id DESC LIMIT 50`).all(req.user!.permissions.has('borrowers.import') ? 1 : 0, req.user!.permissions.has('catalog.edit') ? 1 : 0)));

  // ----------------------------------------------------------- circulation
  const txnMeta = (req: Request) => ({ workstation: String(req.body?.workstation ?? '').slice(0, 60) || undefined, clientTime: req.body?.client_time });
  app.post('/api/checkout/validate', needs('circulation.checkout'), wrap(req => {
    const v = circ.validateCheckout(db, num(req.body?.borrower_id), req.body?.codes ?? [], now());
    return { ok: v.ok, borrower_problems: v.borrower_problems, items: v.items, active_loans: v.active_loans, limit: v.limit };
  }));
  // Checkout for staff: the people in Staff & roles.
  app.get('/api/checkout/staff', needs('circulation.checkout'), wrap(() => borrowers.staffForCheckout(db, now())));
  app.post('/api/checkout/staff/:id', needs('circulation.checkout'), wrap(req => borrowers.borrowerForStaff(db, req.user!.id, num(req.params.id))));
  app.post('/api/checkout', needs('circulation.checkout'), wrap(req =>
    onceForClientTxn(db, req.body?.client_txn_id, 'checkout', req.body, req.user!.id, txnMeta(req), () => circ.checkout(db, req.user!, num(req.body?.borrower_id), req.body?.codes, now(), { confirmAge: req.body?.confirm_age === true }))));
  app.post('/api/return', needs('circulation.return'), wrap(req => {
    if (req.user!.kiosk) return kioskReturn(req);
    return onceForClientTxn(db, req.body?.client_txn_id, 'return', req.body, req.user!.id, txnMeta(req), () => circ.returnCopy(db, req.user!, req.body?.copy_code, req.body ?? {}, now()));
  }));
  // Return station: same return rules, but students only see the title and simple instructions —
  // never other students' names, holds or fine amounts.
  const kioskReturn = (req: Request) => {
    try {
      const r: any = circ.returnCopy(db, req.user!, req.body?.copy_code, {}, now());
      const toLibrarian = r.placement?.status === 'held_for_pickup';
      return { title: r.title, message: 'Thank you! Your book is returned.',
               instruction: toLibrarian ? 'Please give this book to the librarian (someone is waiting for it).' : r.overdue_charge_cents > 0 ? 'This book was late — please see the librarian.' : 'You can put it in the return bin.',
               give_to_librarian: toLibrarian, late: r.overdue_charge_cents > 0 };
    } catch (e: any) {
      if (e instanceof AppError && e.code === 'choose_loan') throw new AppError(409, 'see_librarian', 'Please give this book to the librarian.', 'More than one copy of this book is checked out, so the librarian needs to return it.');
      if (e instanceof AppError) throw new AppError(e.status, e.code, e.message.replace(/ \(.*?\)/, ''), 'Please give this book to the librarian.');
      throw e;
    }
  };
  app.post('/api/kiosk/start', needs('kiosk.start'), wrap((req, res) => {
    const token = auth.startKiosk(db, req.user!, req.token!, ip(req), req.get('user-agent') ?? null);
    setCookie(req, res, token, 14 * 3600);
    return { ok: true };
  }));
  app.post('/api/kiosk/exit', rateLimit(30, 15 * 60_000), wrap((req, res) => {
    if (!req.user?.kiosk) throw badRequest('This computer is not a return station.');
    const { token, user } = auth.login(db, req.body?.username, req.body?.password, ip(req), req.get('user-agent') ?? null);
    if (!user.permissions.has('kiosk.start')) { auth.logout(db, token, user.id); throw forbidden('kiosk.start'); }
    auth.endKiosk(db, req.token!, user.id);
    setCookie(req, res, token, auth.SESSION_HOURS * 3600);
    return { ok: true };
  }));
  app.post('/api/loans/:id/renew', needs('circulation.renew'), wrap(req =>
    onceForClientTxn(db, req.body?.client_txn_id, 'renew', { loan: req.params.id }, req.user!.id, txnMeta(req), () => circ.renewLoan(db, req.user!, num(req.params.id), now()))));
  app.post('/api/loans/:id/correct-return-date', needs('charges.correct'), wrap(req => circ.correctReturnDate(db, req.user!, num(req.params.id), req.body?.date, req.body?.reason)));
  app.post('/api/copies/:code/damage', needs('damage.report'), wrap(req => circ.reportDamage(db, req.user!, String(req.params.code), req.body?.notes)));
  app.post('/api/copies/:code/repair', needs('repair.record'), wrap(req => circ.recordRepair(db, req.user!, String(req.params.code), req.body?.notes)));
  app.post('/api/copies/:code/clear', needs('repair.clear'), wrap(req => circ.clearRepaired(db, req.user!, String(req.params.code), req.body?.condition, req.body?.notes, now())));
  app.post('/api/copies/:code/missing', needs('lost.declare'), wrap(req => circ.markMissing(db, req.user!, String(req.params.code), req.body?.reason)));
  app.post('/api/copies/:code/lost', needs('lost.declare'), wrap(req => circ.declareLost(db, req.user!, String(req.params.code), req.body ?? {}, now())));
  app.post('/api/copies/:code/recover', needs('lost.declare'), wrap(req => circ.recoverCopy(db, req.user!, String(req.params.code), req.body ?? {}, now())));
  app.post('/api/copies/:code/withdraw', needs('copies.manage'), wrap(req => circ.withdrawCopy(db, req.user!, String(req.params.code), req.body?.reason)));
  app.put('/api/me/checkout-mode', needs('circulation.checkout'), wrap(req => {
    if (!['immediate', 'batch'].includes(req.body?.mode)) throw badRequest('Mode must be immediate or batch.');
    db.prepare('UPDATE staff_accounts SET checkout_mode = ? WHERE id = ?').run(req.body.mode, req.user!.id); return { ok: true };
  }));

  // ----------------------------------------------------------- holds
  app.get('/api/holds/ready', needs('holds.manage'), wrap(() => holds.readyForPickup(db, now())));
  app.get('/api/editions/:id/holds', needs('holds.manage'), wrap(req => holds.holdQueue(db, num(req.params.id))));
  // Queue position always comes from the server's timestamp at the moment the request is applied (also for synced offline holds).
  app.post('/api/holds', needs('holds.manage'), wrap(req => onceForClientTxn(db, req.body?.client_txn_id, 'hold', req.body, req.user!.id, txnMeta(req),
    () => holds.placeHold(db, req.user!.id, num(req.body?.edition_id), num(req.body?.borrower_id), now()))));
  app.post('/api/holds/:id/cancel', needs('holds.manage'), wrap(req => holds.cancelHold(db, req.user!.id, num(req.params.id), req.body?.reason, now())));
  app.post('/api/holds/:id/contact', needs('holds.manage'), wrap(req => { holds.recordContactAttempt(db, req.user!.id, num(req.params.id), req.body?.notes); return { ok: true }; }));
  app.post('/api/editions/:id/holds/reorder', needs('holds.reorder'), wrap(req => { holds.reorderQueue(db, req.user!.id, num(req.params.id), req.body?.order ?? [], req.body?.reason); return { ok: true }; }));
  app.post('/api/holds/expire', needs('holds.manage'), wrap(() => ({ expired: holds.expireHolds(db, now()).length })));

  // ----------------------------------------------------------- finance
  app.get('/api/borrowers/:id/ledger', needs('finance.view'), wrap(req => ledger.ledger(db, num(req.params.id))));
  app.post('/api/borrowers/:id/payments', needs('payments.record'), wrap(req => ledger.recordPayment(db, req.user!, num(req.params.id), req.body?.amount, req.body?.note)));
  app.post('/api/borrowers/:id/adjustments', needs('finance.view'), wrap(req => ledger.requestAdjustment(db, req.user!, { ...req.body, borrower_id: num(req.params.id) })));
  app.post('/api/borrowers/:id/charges', needs('charges.correct'), wrap(req => {
    const cents = ledger.parseCents(req.body?.amount);
    if (!req.body?.reason?.trim()) throw badRequest('A reason is required.');
    const id = db.transaction(() => ledger.postEntry(db, { borrower_id: num(req.params.id), kind: 'other_charge', amount_cents: cents, reason: req.body.reason, staff_id: req.user!.id })).immediate();
    return { id };
  }));
  app.get('/api/adjustments/pending', needs('finance.approve'), wrap(() => db.prepare(`SELECT p.*, b.library_id, a.display_name requested_by_name FROM pending_adjustments p
      JOIN borrowers b ON b.id = p.borrower_id JOIN staff_accounts a ON a.id = p.requested_by WHERE p.status = 'pending' ORDER BY p.id`).all()));
  app.post('/api/adjustments/:id/decide', needs('finance.approve'), wrap(req => ledger.decideAdjustment(db, req.user!, num(req.params.id), !!req.body?.approve)));

  // ----------------------------------------------------------- inventory
  app.get('/api/inventory', needs('inventory.scan'), wrap(() => db.prepare(`SELECT s.*, a.display_name staff,
      (SELECT COUNT(*) FROM inventory_scans x WHERE x.session_id = s.id) scans,
      (SELECT COUNT(*) FROM inventory_discrepancies d WHERE d.session_id = s.id AND d.resolution IS NULL) open_discrepancies
      FROM inventory_sessions s LEFT JOIN staff_accounts a ON a.id = s.started_by ORDER BY s.id DESC LIMIT 50`).all()));
  app.post('/api/inventory', needs('inventory.scan'), wrap(req => ({ id: inventory.startSession(db, req.user!.id, req.body?.name, req.body?.scope ?? {}) })));
  app.get('/api/inventory/:id', needs('inventory.scan'), wrap(req => inventory.sessionProgress(db, num(req.params.id))));
  app.post('/api/inventory/:id/scan', needs('inventory.scan'), wrap(req => inventory.recordScan(db, req.user!.id, num(req.params.id), req.body?.code, req.body?.method === 'manual' ? 'manual' : 'scan', req.body?.client_txn_id)));
  app.get('/api/inventory/:id/checklist', needs('inventory.scan'), wrap(req => inventory.checklist(db, num(req.params.id), String(req.query.q ?? ''), Number(req.query.page) || 1)));
  app.post('/api/inventory/:id/complete', needs('inventory.scan'), wrap(req => inventory.completeSession(db, req.user!.id, num(req.params.id))));
  app.get('/api/inventory/:id/discrepancies', needs('inventory.scan'), wrap(req => inventory.discrepancies(db, num(req.params.id))));
  app.post('/api/discrepancies/:id/resolve', needs('inventory.reconcile'), wrap(req => inventory.resolveDiscrepancy(db, req.user!.id, num(req.params.id), req.body?.resolution, req.body?.reason)));

  // ----------------------------------------------------------- reports
  app.get('/api/reports/:key', needs('reports.view'), wrap(req => {
    const r = reports.runReport(db, String(req.params.key), req.query as any, now());
    if (r.contains_personal_data && !req.user!.permissions.has('borrowers.view')) throw forbidden('borrowers.view');
    return r;
  }));
  app.get('/api/reports/:key/csv', needs('reports.view', 'reports.export'), (req, res, next) => {
    try {
      const r = reports.runReport(db, String(req.params.key), req.query as any, now());
      if (r.contains_personal_data && !req.user!.permissions.has('borrowers.view')) throw forbidden('borrowers.view');
      audit(db, { staffId: req.user!.id, action: 'report.exported', entityType: 'report', entityId: r.key, details: { filters: r.filters, format: 'csv' } });
      res.type('text/csv').set('Content-Disposition', `attachment; filename="${r.key}-${new Date().toISOString().slice(0, 10)}.csv"`).send('﻿' + reports.reportCsv(r));
    } catch (e) { next(e); }
  });
  app.get('/api/reports/:key/pdf', needs('reports.view', 'reports.export'), async (req, res, next) => {
    try {
      const r = reports.runReport(db, String(req.params.key), req.query as any, now());
      if (r.contains_personal_data && !req.user!.permissions.has('borrowers.view')) throw forbidden('borrowers.view');
      audit(db, { staffId: req.user!.id, action: 'report.exported', entityType: 'report', entityId: r.key, details: { filters: r.filters, format: 'pdf' } });
      const pdf = await reports.reportPdf(r, getSetting(db, 'school_name'));
      res.type('application/pdf').set('Content-Disposition', `attachment; filename="${r.key}-${new Date().toISOString().slice(0, 10)}.pdf"`).send(pdf);
    } catch (e) { next(e); }
  });
  app.get('/api/public-directory.pdf', needs('public_catalog.manage'), async (req, res, next) => {
    try { const pdf = await publicDirectoryPdf(db, req.user!.id); res.type('application/pdf').set('Content-Disposition', 'attachment; filename="library-book-directory.pdf"').send(pdf); }
    catch (e) { next(e); }
  });
  app.post('/api/reminders/prepare', needs('reports.view', 'borrowers.view'), wrap(req => reports.prepareReminders(db, req.user!.id, now())));
  app.get('/api/reminders', needs('reports.view', 'borrowers.view'), wrap(() => reports.reminderQueue(db)));
  app.post('/api/reminders/send', needs('reports.view', 'borrowers.view', 'messages.send'), wrap(req => messaging.sendApprovedReminders(db, req.user!.id)));
  app.get('/api/reminders/history', needs('reports.view', 'borrowers.view'), wrap(() => (db.prepare(`SELECT r.id, r.status, r.notes, r.decided_at, r.prepared_for, b.library_id, b.first_name, b.last_name,
      a.display_name decided_by_name FROM reminders r JOIN borrowers b ON b.id = r.borrower_id LEFT JOIN staff_accounts a ON a.id = r.decided_by
      WHERE r.status NOT IN ('queued','approved') ORDER BY r.id DESC LIMIT 100`).all() as any[]).map(r => ({ ...r, deliveries: messaging.deliveriesFor(db, 'reminder', r.id) }))));
  app.post('/api/deliveries/:id/reviewed', needs('reports.view'), wrap(req => { db.prepare(`UPDATE message_deliveries SET reviewed_at = ? WHERE id = ?`).run(new Date().toISOString(), num(req.params.id)); return { ok: true }; }));
  app.get('/api/deliveries/failed', needs('reports.view', 'borrowers.view'), wrap(() => db.prepare(`SELECT id, ref_type, ref_id, channel, recipient_masked, error, sent_at FROM message_deliveries WHERE status = 'failed' AND reviewed_at IS NULL ORDER BY id DESC LIMIT 100`).all()));
  app.post('/api/holds/:id/notify', needs('holds.manage', 'messages.send'), wrap(req => messaging.sendHoldNotice(db, req.user!.id, num(req.params.id))));
  app.get('/api/messaging/status', needs('settings.manage'), wrap(() => messaging.messagingStatus(db)));
  app.post('/api/messaging/test', needs('settings.manage'), wrap(req => messaging.sendTestMessage(db, req.user!.id, req.body ?? {})));
  app.post('/api/reminders/:id/decide', needs('reports.view', 'borrowers.view'), wrap(req => reports.decideReminder(db, req.user!.id, num(req.params.id), req.body?.decision, req.body?.message)));

  // ----------------------------------------------------------- offline sync review
  app.get('/api/sync/conflicts', needs('sync.resolve'), wrap(() => db.prepare(`SELECT c.*, a.display_name staff FROM client_transactions c LEFT JOIN staff_accounts a ON a.id = c.staff_id
      WHERE c.status = 'conflict' ORDER BY c.received_at`).all()));
  app.post('/api/sync/conflicts/:id/resolve', needs('sync.resolve'), wrap(req => {
    if (!req.body?.note?.trim()) throw badRequest('Describe how this was resolved.');
    const r = db.prepare(`UPDATE client_transactions SET status = 'resolved', resolved_by = ?, resolution_note = ? WHERE client_txn_id = ? AND status = 'conflict'`)
      .run(req.user!.id, req.body.note, String(req.params.id));
    if (!r.changes) throw notFound('Conflict');
    audit(db, { staffId: req.user!.id, action: 'sync.conflict_resolved', entityType: 'client_transaction', entityId: String(req.params.id), details: { note: req.body.note } });
    return { ok: true };
  }));

  // ----------------------------------------------------------- administration
  app.get('/api/settings', needs('settings.manage'), wrap(() => getAllSettings(db)));
  app.put('/api/settings', needs('settings.manage'), wrap(req => { updateSettings(db, req.body?.changes ?? {}, req.user!.id, req.body?.reason, req.user!.permissions); return { ok: true }; }));
  app.get('/api/calendar', needs('dashboard.view'), wrap(() => db.prepare('SELECT * FROM calendar_days ORDER BY date').all()));
  app.post('/api/calendar', needs('settings.manage'), wrap(req => {
    const { from, to, kind, description } = req.body ?? {};
    if (!isValidDate(from) || !isValidDate(to ?? from) || (to && to < from)) throw badRequest('Enter a valid date or date range.');
    if (!['open', 'closed', 'clear'].includes(kind)) throw badRequest('Choose closed (holiday/break), open (make-up day) or clear.');
    let d = from, n = 0;
    db.transaction(() => {
      while (d <= (to || from) && n < 366) {
        if (kind === 'clear') db.prepare('DELETE FROM calendar_days WHERE date = ?').run(d);
        else db.prepare('INSERT OR REPLACE INTO calendar_days (date, kind, description) VALUES (?, ?, ?)').run(d, kind, description ?? null);
        d = new Date(Date.parse(d + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10); n++;
      }
      audit(db, { staffId: req.user!.id, action: 'calendar.changed', details: { from, to, kind, description } });
    })();
    return { days: n, note: 'Existing loans and hold deadlines keep their recorded dates.' };
  }));
  app.post('/api/categories', needs('settings.manage'), wrap(req => {
    const b = req.body ?? {};
    const vals = [String(b.name ?? '').trim(), Number(b.checkout_limit), Number(b.loan_days), b.loan_day_type, Number(b.max_renewals), Number(b.renewal_days)];
    if (!vals[0] || [1, 2, 4, 5].some(i => !Number.isInteger(vals[i]) || (vals[i] as number) < 0) || !['calendar', 'school'].includes(b.loan_day_type) || (vals[2] as number) < 1 || (vals[5] as number) < 1)
      throw badRequest('Fill in every field with whole numbers (loan and renewal days at least 1).');
    if (!b.reason?.trim()) throw badRequest('Give a reason for this policy change.');
    const id = db.transaction(() => {
      let id = b.id ? num(b.id) : 0;
      if (id) db.prepare('UPDATE borrower_categories SET name = ?, checkout_limit = ?, loan_days = ?, loan_day_type = ?, max_renewals = ?, renewal_days = ? WHERE id = ?').run(...vals, id);
      else id = Number(db.prepare('INSERT INTO borrower_categories (name, checkout_limit, loan_days, loan_day_type, max_renewals, renewal_days) VALUES (?, ?, ?, ?, ?, ?)').run(...vals).lastInsertRowid);
      audit(db, { staffId: req.user!.id, action: 'policy.category_saved', entityType: 'borrower_category', entityId: id, details: { values: vals, reason: b.reason } });
      return id;
    })();
    return { id, note: 'Existing loans keep the policy and due date recorded when they were checked out.' };
  }));
  app.get('/api/accounts', needs('accounts.manage'), wrap(() => ({
    google_sign_in: googleConfigured(),
    accounts: db.prepare(`SELECT a.id, a.username, a.display_name, a.email, a.password_hash LIKE '$2%' has_password, a.role_id, r.name role, a.is_active, a.must_change_pw, a.checkout_mode, a.last_login_at, a.locked_until,
      (SELECT COUNT(*) FROM sessions s WHERE s.staff_id = a.id) sessions FROM staff_accounts a JOIN roles r ON r.id = a.role_id ORDER BY a.username`).all(),
    roles: (db.prepare('SELECT * FROM roles ORDER BY id').all() as any[]).map(r => ({ ...r, permissions: [...auth.loadPermissions(db, r.id)] })),
    permissions: db.prepare('SELECT code, description FROM permissions ORDER BY code').all(),
  })));
  app.post('/api/accounts', needs('accounts.manage'), wrap(req => ({ id: auth.createAccount(db, req.user!, req.body ?? {}) })));
  app.put('/api/accounts/:id', needs('accounts.manage'), wrap(req => { auth.updateAccount(db, req.user!, num(req.params.id), req.body ?? {}); return { ok: true }; }));
  app.post('/api/roles', needs('accounts.manage'), wrap(req => ({ id: auth.saveRole(db, req.user!, req.body ?? {}) })));
  app.get('/api/audit', needs('audit.view'), wrap(req => {
    const page = Math.max(Number(req.query.page) || 1, 1);
    const where = req.query.action ? 'WHERE e.action LIKE ?' : '';
    const args = req.query.action ? [`${req.query.action}%`] : [];
    return db.prepare(`SELECT e.*, a.display_name staff FROM audit_events e LEFT JOIN staff_accounts a ON a.id = e.staff_id ${where} ORDER BY e.id DESC LIMIT 100 OFFSET ?`).all(...args, (page - 1) * 100);
  }));
  app.get('/api/retention/preview', needs('retention.manage'), wrap(() => previewRetention(db, now())));
  app.post('/api/retention/apply', needs('retention.manage'), wrap(req => applyRetention(db, req.user!.id, req.body?.reason, now())));
  // "Connect a phone" / "Connect student Chromebooks": status for any admin; changing network settings only from the library computer itself.
  const port = Number(process.env.PORT || 3000);
  const restartOrAsk = (res: Response, payload: Record<string, unknown>) => {
    if (opts.onRestart && process.env.LIBRARY_PACKAGED === '1') { res.json({ ...payload, restarting: true }); setTimeout(opts.onRestart, 300); }
    else res.json({ ...payload, restarting: false, note: 'Restart the library (Stop, then Start) to apply this change.' });
  };
  // Move to another computer: export everything in one passphrase-locked file; import only into a brand-new copy, at that computer.
  app.post('/api/transfer/export', needs('backup.manage'), rateLimit(10, 15 * 60_000), async (req, res, next) => {
    try {
      if (req.user!.kiosk) throw forbidden('backup.manage');
      auth.confirmOwnPassword(db, req.user!.id, req.body?.password);
      if (req.body?.passphrase !== req.body?.passphrase_again) throw badRequest('The two passphrases do not match.');
      const { file, name } = await exportTransfer(db, req.user!.id, checkPassphrase(req.body?.passphrase), APP_VERSION);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
      res.send(file);
    } catch (e) { next(e); }
  });
  app.get('/api/connect', needs('settings.manage'), wrap(req => ({ ...connectStatus(port), on_host: isLoopback(req) })));
  app.post('/api/connect/enable', needs('settings.manage'), async (req, res, next) => {
    try {
      if (!isLoopback(req)) throw new AppError(403, 'host_only', 'Phone access can only be turned on at the library computer itself.');
      const r = await enablePhoneAccess(getSetting(db, 'school_name'));
      audit(db, { staffId: req.user!.id, action: 'network.phone_access_enabled', details: { addresses: r.addresses }, ip: ip(req) });
      restartOrAsk(res, r);
    } catch (e: any) { next(e instanceof AppError ? e : badRequest(e.message)); }
  });
  app.post('/api/connect/disable', needs('settings.manage'), (req, res, next) => {
    try {
      if (!isLoopback(req)) throw new AppError(403, 'host_only', 'Network settings can only be changed at the library computer itself.');
      disablePhoneAccess();
      audit(db, { staffId: req.user!.id, action: 'network.phone_access_disabled', ip: ip(req) });
      restartOrAsk(res, {});
    } catch (e) { next(e); }
  });
  // A printable poster with the QR code for students (and staff) to scan.
  app.get('/qr-poster', needs('settings.manage'), (req, res) => {
    const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
    const st = connectStatus(Number(process.env.PORT || 3000));
    const chromebook = req.query.for === 'chromebook';
    const url = (chromebook ? st.chromebook_urls : st.welcome_urls)[0];
    if (!url) return res.status(409).type('html').send('<p style="font:18px system-ui;padding:2rem">Turn on phone &amp; Chromebook access first (Connect a phone, or Connect student Chromebooks), then print the poster.</p>');
    const bare = (u: string | null | undefined) => (u ?? '').replace(/^https?:\/\//, '').replace(/\/$/, '');
    const typed = st.short_url ? `${bare(st.short_url)}/catalog` : `http://${bare(st.name_url ?? st.library_urls[0])}/catalog`;
    if (chromebook) {
      // Chromebooks (students only): the address opens the student catalog; the Camera app can read the QR code instead.
      const name = st.short_url ? `${bare(st.short_url)}/catalog` : st.name_url ? `http://${bare(st.name_url)}/catalog` : null, number = url.replace(/\/chromebook$/, '/catalog');
      return res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Library QR poster for Chromebooks</title>
      <style>body{font-family:system-ui,sans-serif;text-align:center;color:#1b2430;margin:0;padding:32px}
      h1{font-size:44px;margin:8px 0} .sub{font-size:26px;color:#333;margin:0 0 18px} .qr svg{width:380px;height:380px}
      .how{font-size:20px;max-width:680px;margin:18px auto;text-align:left} .how li{margin:8px 0}
      .addr{font-size:30px;font-weight:700;font-family:ui-monospace,monospace;margin:4px 0 2px;word-break:break-all} .small{font-size:17px;color:#444}
      .logo{width:100px;height:100px} button{font-size:18px;padding:10px 20px;margin-top:16px} @media print{button{display:none}}</style></head>
      <body><img class="logo" src="/icons/icon-512.png" alt=""><h1>${esc(getSetting(db, 'library_name', 'Library'))}</h1>
      <p class="sub">On a Chromebook</p>
      <p class="small">Type this in Chrome:</p><p class="addr">${esc(name ?? number)}</p>
      ${name ? `<p class="small">If that doesn’t open, type: <b>${esc(number)}</b></p>` : ''}
      <p class="small" style="margin-top:22px">Or scan this with the Chromebook’s <b>Camera</b> app (choose <b>Scan</b>, then <b>QR code</b>):</p>
      <div class="qr">${barcodeSvg(url, 'qrcode')}</div>
      <ol class="how"><li>Click <b>Student sign-in</b> and type the library ID and code from your library card.</li>
      <li>Find books, see what you have checked out, and get in line for books that are out.</li>
      <li>Press <b>Ctrl + D</b> to bookmark it for next time.</li></ol>
      <p class="small">The Chromebook must be on the school Wi-Fi.</p>
      <button type="button" data-print>Print this poster</button><script src="/print.js"></script></body></html>`);
    }
    res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Library QR poster</title>
      <style>body{font-family:system-ui,sans-serif;text-align:center;color:#1b2430;margin:0;padding:32px}
      h1{font-size:44px;margin:8px 0} .sub{font-size:24px;color:#333;margin:0 0 18px} .qr svg{width:420px;height:420px}
      .how{font-size:20px;max-width:640px;margin:18px auto;text-align:left} .how li{margin:8px 0} .typed{font-size:18px;color:#444}
      .logo{width:110px;height:110px} button{font-size:18px;padding:10px 20px;margin-top:16px} @media print{button{display:none}}</style></head>
      <body><img class="logo" src="/icons/icon-512.png" alt=""><h1>${esc(getSetting(db, 'library_name', 'Library'))}</h1>
      <p class="sub">Scan with your phone or tablet camera</p><div class="qr">${barcodeSvg(url, 'qrcode')}</div>
      <ol class="how"><li><b>Students:</b> tap <b>I’m a student</b>, then <b>Student sign-in</b>, and type the library ID and code from your library card.</li>
      <li>See what you have checked out, when it’s due, and get in line for books that are out.</li>
      <li><b>Staff:</b> tap <b>I’m staff</b>.</li></ol>
      <p class="typed">On a school computer, type: <b>${esc(typed)}</b><br>(you must be on the school Wi-Fi)</p>
      <button type="button" data-print>Print this poster</button><script src="/print.js"></script></body></html>`);
  });
  app.get('/api/qr.svg', needs('settings.manage'), (req, res) => {
    const text = String(req.query.text ?? '');
    if (!/^https?:\/\/[\w.-]+(:\d+)?\/[\w\-/]*$/.test(text) || text.length > 200) return res.status(400).end();
    res.type('image/svg+xml').send(barcodeSvg(text, 'qrcode'));
  });
  app.get('/api/backups', needs('backup.manage'), wrap(() => ({ backups: backup.listBackups(db), directory: backup.BACKUP_DIR, key_file: backup.KEY_FILE })));
  app.post('/api/backups', needs('backup.manage'), wrap(req => backup.createBackup(db, req.user!.id, 'manual')));
  app.post('/api/backups/:id/verify', needs('backup.manage'), wrap(req => backup.verifyBackup(db, req.user!.id, num(req.params.id))));
  app.post('/api/backups/:id/restore-test', needs('backup.manage'), wrap(req => backup.restoreTest(db, req.user!.id, num(req.params.id))));
  app.get('/api/backups/:id/download', needs('backup.manage'), (req, res, next) => {
    const b = db.prepare(`SELECT file_name FROM backups WHERE id = ? AND status = 'created'`).get(Number(req.params.id)) as any;
    if (!b) return next(notFound('Backup'));
    const f = path.join(backup.BACKUP_DIR, path.basename(b.file_name));
    if (!fs.existsSync(f)) return next(notFound('Backup file'));
    audit(db, { staffId: req.user!.id, action: 'backup.downloaded', entityType: 'backup', entityId: Number(req.params.id) });
    res.download(f);
  });

  // ----------------------------------------------------------- static frontend
  app.use(express.static(PUBLIC_DIR, { index: 'index.html' }));
  app.get('/catalog', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'public.html')));

  // ----------------------------------------------------------- errors
  app.use('/api', (_req: Request, _res: Response, next: NextFunction) => next(new AppError(404, 'not_found', 'Unknown API endpoint.')));
  app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      if (err.status >= 500) errors.push({ at: new Date().toISOString(), code: err.code, path: req.path });
      return res.status(err.status).json({ error: { code: err.code, message: err.message, action: err.action, details: err.details } });
    }
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: { code: 'too_large', message: 'That file or request is too large.' } });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'bad_json', message: 'The request could not be read.' } });
    if (err?.code === 'SQLITE_BUSY') return res.status(503).json({ error: { code: 'busy', message: 'The library database is busy.', action: 'Wait a moment and try again. Nothing was saved.' } });
    if (/UNIQUE constraint failed/.test(err?.message)) return res.status(409).json({ error: { code: 'conflict', message: 'This record conflicts with an existing one (it may have just been saved by another computer).', action: 'Reload and check before trying again.' } });
    errors.push({ at: new Date().toISOString(), code: 'internal', path: req.path });
    console.error(JSON.stringify({ level: 'error', at: new Date().toISOString(), path: req.path, message: String(err?.message ?? err).slice(0, 300) }));
    res.status(500).json({ error: { code: 'internal', message: 'The server could not complete this action. Nothing was saved.', action: 'Try again. If it keeps happening, note the time and tell the administrator.' } });
  });
  return app;
}
