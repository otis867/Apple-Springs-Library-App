import 'dotenv/config';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { spawn } from 'child_process';
import { createListener, createShortAddressServer } from './lib/serve.js';
import { readEnv } from './lib/envfile.js';
import { openDb, migrate, pendingMigrations, DB_PATH } from './db/database.js';
import { createApp, APP_VERSION } from './app.js';
import { expireHolds } from './services/holds.js';
import { scheduleBackups, snapshotBeforeUpgrade, recordUpgradeBackup, rememberAppVersion } from './services/backup.js';
import { retryPendingLookups, lookupIsbn } from './services/lookup.js';
import { checkAllBooks, checkOnline } from './services/flags.js';
import { eraseBooksRemovedEarlier } from './services/deleteBook.js';
import { eraseEarlierUndos } from './services/quickadd.js';
import { tidyCopyNumbers } from './services/catalog.js';
import { archiveFinishedGraduates } from './services/yearend.js';
import { pollSmsStatus } from './services/messaging.js';
import { prepareReminders } from './services/reports.js';
import { getSetting } from './services/settings.js';
import { applyStagedTransfer } from './services/transfer.js';
import { startNameAnnouncer } from './services/mdns.js';
import { libraryHostName } from './services/connect.js';
import { stopIsbnReader } from './services/isbnOcr.js';

const log = (msg: string) => console.log(JSON.stringify({ level: 'info', at: new Date().toISOString(), msg }));
const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '127.0.0.1';      // set HOST=0.0.0.0 (or the host's LAN IP) to serve other workstations

// A library moved in from another computer is put in place before anything opens the database.
try { applyStagedTransfer(log); } catch (e: any) { log(`Could not put the moved library in place: ${e.message}`); }
const db = openDb();
// Upgrading? Save an encrypted copy of the library before the new version changes anything.
const upgrade = await snapshotBeforeUpgrade(db, APP_VERSION, pendingMigrations(db)).catch((e: any) => { log(`Pre-upgrade backup FAILED: ${e.message}`); return null; });
const applied = migrate(db, log);
if (upgrade) { const v = recordUpgradeBackup(db, upgrade); log(`Saved a backup before upgrading ${upgrade.from ?? 'an older version'} → ${upgrade.to} (${v.ok ? 'verified' : 'NOT verified'}).`); }
rememberAppVersion(db, APP_VERSION);
if (applied.length) log(`Applied migrations: ${applied.join(', ')}`);
if (!db.prepare('SELECT 1 FROM staff_accounts').get()) log('No staff accounts yet. Open the library in a browser on this computer to create the first administrator (or run "npm run seed").');

const tls = process.env.TLS_CERT_FILE && process.env.TLS_KEY_FILE
  ? { cert: fs.readFileSync(process.env.TLS_CERT_FILE), key: fs.readFileSync(process.env.TLS_KEY_FILE) } : null;
// Key for the launcher's "Stop Library" (read only by this user; replaced at every start).
const localStopToken = process.env.LIBRARY_PACKAGED === '1' ? crypto.randomBytes(24).toString('hex') : undefined;
if (localStopToken) fs.writeFileSync(path.join(process.cwd(), 'server.token'), localStopToken, { mode: 0o600 });
const app = createApp(db, { onRestart: () => restart(), onStop: () => shutdown(), localStopToken });

// With HTTPS on, the same port also answers plain HTTP for this computer (no certificate warning) — see lib/serve.ts.
const server = createListener(app, tls, PORT);

// Hold expiry: on startup (catches up safely after downtime) and hourly.
// Books deleted with an earlier version were only hidden: erase them completely now (does nothing once done).
try { const n = eraseBooksRemovedEarlier(db); if (n) log(`Erased ${n} book(s) deleted with an earlier version.`); } catch (e: any) { log(`Could not erase earlier deleted books: ${e.message}`); }
// Quick add “Undo” used to keep the mistaken copy as withdrawn: erase those leftovers too.
try { const g = archiveFinishedGraduates(db); if (g.archived) log(`Archived ${g.archived} graduate(s) whose last book has come back.`); } catch (e: any) { log(`Could not check graduates: ${e.message}`); }
try { const r = eraseEarlierUndos(db); if (r.copies) log(`Erased ${r.copies} copy/copies (and ${r.books} book(s)) left over from earlier Quick add undos.`); } catch (e: any) { log(`Could not erase earlier undos: ${e.message}`); }
// Once, with the update that keeps copy numbers tidy: close the gaps left by earlier Undos and deleted books, so the
// highest copy number matches the number of copies (no labels have been printed with the numbers that move).
try {
  if (!db.prepare(`SELECT 1 FROM settings WHERE key = 'copy_numbers_tidied'`).get()) {
    const t = tidyCopyNumbers(db, null);
    db.prepare(`INSERT INTO settings (key, value) VALUES ('copy_numbers_tidied', ?)`).run(new Date().toISOString());
    if (t.moves.length) log(`Tidied copy numbers: ${t.moves.map(m => `${m.from} → ${m.to}`).join(', ')}.`);
  }
} catch (e: any) { log(`Could not tidy copy numbers: ${e.message}`); }
const runExpiry = () => { try { const n = expireHolds(db).length; if (n) log(`Expired ${n} hold(s) past their pickup deadline.`); } catch (e: any) { log(`Hold expiry failed: ${e.message}`); } };
runExpiry();
setInterval(runExpiry, 3600_000).unref();
scheduleBackups(db, log);
const runMessaging = async () => {
  try {
    await pollSmsStatus(db);
    if (getSetting(db, 'reminder_auto_prepare', 'false') === 'true') prepareReminders(db, null);   // prepared for staff review only; never auto-sent
  } catch (e: any) { log(`Messaging job error: ${e.message}`); }
};
setInterval(runMessaging, 10 * 60_000).unref();
const runLookups = () => retryPendingLookups(db).then(r => { if (r.found) log(`ISBN lookup retry: ${r.found} suggestion(s) ready for review.`); }).catch(() => {});
setTimeout(runLookups, 30_000).unref();
setInterval(runLookups, 15 * 60_000).unref();
// Flagged books: check every book once at start-up (after a word-list change or an upgrade), then fetch online details
// for older books a few at a time.
const runFlagCheck = () => checkOnline(db, isbn => lookupIsbn(db, isbn), 100).catch(() => {});
setTimeout(() => { try { const r = checkAllBooks(db); if (r.new_flags) log(`Flagged books: ${r.new_flags} book(s) to review.`); } catch (e: any) { log(`Flag check failed: ${e.message}`); } runFlagCheck(); }, 45_000).unref();
setInterval(runFlagCheck, 15 * 60_000).unref();

// With HTTPS on, optionally answer plain-HTTP visits with a redirect so old bookmarks keep working.
const redirectPort = Number(process.env.HTTP_REDIRECT_PORT || 0);
if (tls && redirectPort) {
  http.createServer((req, res) => {
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    if (!/^[a-z0-9.-]+$/i.test(host)) { res.statusCode = 400; return res.end(); }
    res.writeHead(301, { Location: `https://${host}${PORT === 443 ? '' : ':' + PORT}${req.url ?? '/'}` }).end();
  }).listen(redirectPort, HOST, () => log(`Redirecting http://${HOST}:${redirectPort} to HTTPS.`));
}

const announcer = HOST !== '127.0.0.1' && HOST !== 'localhost' && process.env.LIBRARY_ANNOUNCE_NAME !== 'no' ? startNameAnnouncer(log) : null;

// The short address: with other devices allowed, also answer on the standard web port (80), so typing just
// applesprings-library.local (no ":3000") opens the library. If this computer doesn't allow it, the address with
// the port keeps working and the app shows that one instead.
if (HOST !== '127.0.0.1' && HOST !== 'localhost' && PORT !== 80 && redirectPort !== 80 && process.env.LIBRARY_SHORT_ADDRESS !== 'no') {
  const short = createShortAddressServer(PORT);
  short.on('error', (e: any) => log(`The short address (without :${PORT}) is not available: ${e.code === 'EACCES' ? 'this computer needs administrator rights for port 80' : e.code === 'EADDRINUSE' ? 'another program is using port 80' : e.message}. Use the address with :${PORT}.`));
  short.listen(80, HOST, () => { process.env.LIBRARY_SHORT_ADDRESS_ACTIVE = '1'; log('Short address on: http://' + libraryHostName() + ' opens the library.'); });
  short.unref();
}
server.listen(PORT, HOST, () => {
  log(`Apple Springs Library ${APP_VERSION} on ${tls ? 'https (and http for this computer)' : 'http'}://${HOST}:${PORT} (database ${DB_PATH})`);
  if (HOST === '127.0.0.1') log('Only this computer can connect. Set HOST=0.0.0.0 in .env to allow other school workstations.');
});
const pidFile = path.join(process.cwd(), 'server.pid');
const shutdown = () => {
  log('Shutting down…');
  announcer?.stop();
  void stopIsbnReader();
  try { if (fs.readFileSync(pidFile, 'utf8').trim() === String(process.pid)) fs.rmSync(pidFile); } catch { /* not started by the launcher */ }
  server.close(() => { db.close(); process.exit(0); }); server.destroyAll(); setTimeout(() => process.exit(0), 5000).unref();
};

/**
 * Apply changed .env settings by starting a fresh copy of this server and exiting (double-click package only).
 * Settings that came from .env are removed from the child's environment so it reads the updated file.
 */
function restart() {
  log('Restarting to apply new network settings…');
  const env = { ...process.env };
  for (const k of Object.keys(readEnv(path.join(process.cwd(), '.env')))) delete env[k];
  server.close(() => {
    db.close();
    const logFile = path.join(process.cwd(), 'logs', 'server.log');
    const out = fs.existsSync(path.dirname(logFile)) ? fs.openSync(logFile, 'a') : 'ignore';
    const child = spawn(process.execPath, process.argv.slice(1), { cwd: process.cwd(), env, detached: true, windowsHide: true, stdio: ['ignore', out, out] });
    if (fs.existsSync(path.join(process.cwd(), 'server.pid'))) fs.writeFileSync(path.join(process.cwd(), 'server.pid'), String(child.pid));
    child.unref();
    process.exit(0);
  });
  server.destroyAll();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
