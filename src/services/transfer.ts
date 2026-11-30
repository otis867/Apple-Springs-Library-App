import { fileURLToPath } from 'url';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import Database from 'better-sqlite3';
import type { DB } from '../db/database.js';
import { DB_PATH } from '../db/database.js';
import { COVER_DIR } from './lookup.js';
import { KEY_FILE, validateSnapshot } from './backup.js';
import { certDir } from './connect.js';
import { audit } from './audit.js';
import { AppError, badRequest } from '../lib/errors.js';

/**
 * "Move to another computer": one file holding the whole library — database, book covers, encryption key,
 * phone certificate and network settings — locked with a passphrase the librarian chooses
 * (scrypt + AES-256-GCM). Imported only into a brand-new copy (no accounts yet), from the computer itself.
 */
const MAGIC = Buffer.from('ASLMOVE1');
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const STAGING = () => path.join(process.cwd(), 'transfer-staging');
const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'migrations');

type Entry = { kind: 'db' | 'cover' | 'secret' | 'env'; name: string; data: string };

export function checkPassphrase(p: unknown): string {
  const s = String(p ?? '');
  if (s.length < 10) throw badRequest('Choose a passphrase of at least 10 characters (a short sentence works well).');
  return s;
}

const secretDirs = () => [...new Set([path.dirname(KEY_FILE), certDir()])];
const listFiles = (dir: string) => fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isFile()).map(d => d.name) : [];

export async function exportTransfer(db: DB, staffId: number, passphrase: string, appVersion: string): Promise<{ file: Buffer; name: string }> {
  checkPassphrase(passphrase);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aslmove-'));
  try {
    await db.backup(path.join(tmp, 'library.db'));
    const entries: Entry[] = [{ kind: 'db', name: 'library.db', data: fs.readFileSync(path.join(tmp, 'library.db')).toString('base64') }];
    for (const n of listFiles(COVER_DIR)) entries.push({ kind: 'cover', name: n, data: fs.readFileSync(path.join(COVER_DIR, n)).toString('base64') });
    for (const dir of secretDirs()) for (const n of listFiles(dir)) entries.push({ kind: 'secret', name: n, data: fs.readFileSync(path.join(dir, n)).toString('base64') });
    const env = path.join(process.cwd(), '.env');
    if (fs.existsSync(env)) entries.push({ kind: 'env', name: '.env', data: fs.readFileSync(env).toString('base64') });
    const manifest = { format: 1, app_version: appVersion, created_at: new Date().toISOString(), from_dir: process.cwd(), entries };
    const plain = zlib.gzipSync(Buffer.from(JSON.stringify(manifest)));
    const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
    const key = crypto.scryptSync(passphrase, salt, 32, SCRYPT);
    const c = crypto.createCipheriv('aes-256-gcm', key, iv);
    c.setAAD(MAGIC);
    const body = Buffer.concat([c.update(plain), c.final()]);
    audit(db, { staffId, action: 'transfer.exported', entityType: 'system', entityId: null, details: { covers: entries.filter(e => e.kind === 'cover').length, bytes: body.length } });
    return { file: Buffer.concat([MAGIC, salt, iv, c.getAuthTag(), body]), name: `library-move-${new Date().toISOString().slice(0, 10)}.aslmove` };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

/** Decrypt and check a transfer file, then stage it to be applied when the library restarts. Nothing live is touched. */
export function stageTransfer(file: Buffer, passphrase: string) {
  if (file.length < 52 || !file.subarray(0, 8).equals(MAGIC)) throw new AppError(400, 'not_transfer', 'That is not a library move file (it should end in .aslmove).');
  const salt = file.subarray(8, 24), iv = file.subarray(24, 36), tag = file.subarray(36, 52);
  let manifest: { format: number; app_version: string; created_at: string; from_dir: string; entries: Entry[] };
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', crypto.scryptSync(String(passphrase ?? ''), salt, 32, SCRYPT), iv);
    d.setAAD(MAGIC); d.setAuthTag(tag);
    manifest = JSON.parse(zlib.gunzipSync(Buffer.concat([d.update(file.subarray(52)), d.final()])).toString('utf8'));
  } catch { throw new AppError(400, 'wrong_passphrase', 'The passphrase is wrong, or the file is damaged.', 'Check the passphrase (capital letters and spaces matter) and try again.'); }
  if (manifest.format !== 1) throw badRequest('This move file was made by a newer version. Update this copy of the library first.');
  const dir = STAGING();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'covers'), { recursive: true }); fs.mkdirSync(path.join(dir, 'secrets'), { recursive: true });
  const safe = (n: string) => { if (!/^[A-Za-z0-9._-]{1,120}$/.test(n) || n.startsWith('..')) throw badRequest('The move file contains an unexpected file name.'); return n; };
  try {
    for (const e of manifest.entries) {
      const data = Buffer.from(e.data, 'base64');
      if (e.kind === 'db') fs.writeFileSync(path.join(dir, 'library.db'), data, { mode: 0o600 });
      else if (e.kind === 'cover') fs.writeFileSync(path.join(dir, 'covers', safe(e.name)), data);
      else if (e.kind === 'secret') fs.writeFileSync(path.join(dir, 'secrets', safe(e.name)), data, { mode: 0o600 });
      else if (e.kind === 'env') fs.writeFileSync(path.join(dir, 'env'), data.toString('utf8').split(manifest.from_dir).join(process.cwd()), { mode: 0o600 });
    }
    if (!fs.existsSync(path.join(dir, 'library.db'))) throw badRequest('The move file has no library database in it.');
    const counts = validateSnapshot(path.join(dir, 'library.db'));
    const snap = new Database(path.join(dir, 'library.db'), { readonly: true });
    const applied = (snap.prepare('SELECT name FROM _migrations').all() as { name: string }[]).map(r => r.name);
    snap.close();
    const known = new Set(fs.readdirSync(MIGRATIONS_DIR));
    if (applied.some(m => !known.has(m))) throw badRequest(`This library came from a newer version (${manifest.app_version}). Install that version (or newer) here first, then move it.`);
    fs.writeFileSync(path.join(dir, 'READY'), JSON.stringify({ from_version: manifest.app_version, created_at: manifest.created_at }));
    return { counts, from_version: manifest.app_version, created_at: manifest.created_at, covers: manifest.entries.filter(e => e.kind === 'cover').length };
  } catch (e) { fs.rmSync(dir, { recursive: true, force: true }); throw e; }
}

/**
 * Put the moved library's network settings (.env) in place right away, so the restarted copy reads them
 * when it starts (settings are loaded before anything else). The new copy's own .env is kept as .env.before-move.
 */
export function installStagedEnv() {
  const staged = path.join(STAGING(), 'env'), env = path.join(process.cwd(), '.env');
  if (!fs.existsSync(staged)) return false;
  if (fs.existsSync(env)) fs.copyFileSync(env, env + '.before-move');
  fs.copyFileSync(staged, env); fs.chmodSync(env, 0o600);
  return true;
}

/** Called at startup before the database is opened: put a staged library in place. Returns true if applied. */
export function applyStagedTransfer(log: (m: string) => void, dbPath = DB_PATH): boolean {
  const dir = STAGING();
  if (!fs.existsSync(path.join(dir, 'READY'))) { fs.rmSync(dir, { recursive: true, force: true }); return false; }
  // Keep whatever was here (an empty new library) just in case.
  const aside = path.join(path.dirname(dbPath), `replaced-by-move-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  fs.mkdirSync(aside, { recursive: true });
  for (const ext of ['', '-wal', '-shm']) if (fs.existsSync(dbPath + ext)) fs.renameSync(dbPath + ext, path.join(aside, path.basename(dbPath) + ext));
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  fs.copyFileSync(path.join(dir, 'library.db'), dbPath);
  fs.mkdirSync(COVER_DIR, { recursive: true });
  for (const n of listFiles(path.join(dir, 'covers'))) fs.copyFileSync(path.join(dir, 'covers', n), path.join(COVER_DIR, n));
  const sdir = path.dirname(KEY_FILE);
  fs.mkdirSync(sdir, { recursive: true, mode: 0o700 });
  for (const n of listFiles(path.join(dir, 'secrets'))) {
    const target = path.join(n === path.basename(KEY_FILE) ? sdir : certDir(), n);
    if (fs.existsSync(target)) fs.copyFileSync(target, path.join(aside, n));
    fs.copyFileSync(path.join(dir, 'secrets', n), target); fs.chmodSync(target, 0o600);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  log(`Moved library put in place (the previous empty library was kept in ${aside}).`);
  return true;
}
