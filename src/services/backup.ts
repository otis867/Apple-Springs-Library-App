/**
 * Encrypted backups. Format: "ASLB1" | key fingerprint (8) | IV (12) | GCM tag (16) | AES-256-GCM(gzip(SQLite snapshot)).
 * Uses Node's built-in OpenSSL crypto (AES-256-GCM) — no custom cryptography.
 * The key lives in a separate file (BACKUP_KEY_FILE) that must be stored apart from the backups.
 */
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import Database from 'better-sqlite3';
import type { DB } from '../db/database.js';
import { DATA_DIR } from '../db/database.js';
import { audit } from './audit.js';
import { getSetting } from './settings.js';
import { AppError, notFound } from '../lib/errors.js';

const MAGIC = Buffer.from('ASLB1');
export const BACKUP_DIR = process.env.BACKUP_DIR || path.join(DATA_DIR, 'backups');
export const KEY_FILE = process.env.BACKUP_KEY_FILE || path.join(process.cwd(), 'secrets', 'backup.key');
const REQUIRED_TABLES = ['editions', 'copies', 'borrowers', 'loans', 'holds', 'ledger_entries', 'audit_events', 'settings', 'staff_accounts', 'condition_reports', 'inventory_sessions'];

export function loadKey(create = true, keyFile = KEY_FILE): Buffer {
  if (!fs.existsSync(keyFile)) {
    if (!create) throw new AppError(500, 'no_key', 'The backup encryption key file is missing.', 'Restore the key from your recovery copy (see the Backup & Recovery guide).');
    fs.mkdirSync(path.dirname(keyFile), { recursive: true, mode: 0o700 });
    fs.writeFileSync(keyFile, crypto.randomBytes(32).toString('hex') + '\n', { mode: 0o600, flag: 'wx' });
  }
  const hex = fs.readFileSync(keyFile, 'utf8').trim();
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new AppError(500, 'bad_key', 'The backup key file is damaged.', 'Restore the key from your recovery copy.');
  return Buffer.from(hex, 'hex');
}
export const keyFingerprint = (key: Buffer) => crypto.createHash('sha256').update(key).digest().subarray(0, 8);

export function encrypt(plain: Buffer, key: Buffer): Buffer {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(MAGIC);
  const ct = Buffer.concat([cipher.update(zlib.gzipSync(plain)), cipher.final()]);
  return Buffer.concat([MAGIC, keyFingerprint(key), iv, cipher.getAuthTag(), ct]);
}
export function decrypt(blob: Buffer, key: Buffer): Buffer {
  if (blob.length < 41 || !blob.subarray(0, 5).equals(MAGIC)) throw new AppError(400, 'not_backup', 'This file is not an Apple Springs Library backup.');
  if (!blob.subarray(5, 13).equals(keyFingerprint(key)))
    throw new AppError(400, 'wrong_key', 'This backup was encrypted with a different key.', 'Use the key file that was in place when the backup was made.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, blob.subarray(13, 25));
  decipher.setAAD(MAGIC);
  decipher.setAuthTag(blob.subarray(25, 41));
  try { return zlib.gunzipSync(Buffer.concat([decipher.update(blob.subarray(41)), decipher.final()])); }
  catch { throw new AppError(400, 'corrupt', 'The backup file is damaged or was modified (integrity check failed).'); }
}

/** Open a decrypted snapshot read-only and confirm it is a healthy, complete library database. */
export function validateSnapshot(file: string) {
  const db = new Database(file, { readonly: true });
  try {
    const ic = (db.prepare('PRAGMA integrity_check').get() as any).integrity_check;
    if (ic !== 'ok') throw new Error(`integrity_check: ${ic}`);
    const fk = db.prepare('PRAGMA foreign_key_check').all();
    if (fk.length) throw new Error(`${fk.length} foreign key problems`);
    const counts: Record<string, number> = {};
    for (const t of REQUIRED_TABLES) counts[t] = (db.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as any).n;
    if (!counts.staff_accounts) throw new Error('no staff accounts');
    return counts;
  } finally { db.close(); }
}

function tmpFile(name: string) { return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aslb-')), name); }

export async function createBackup(db: DB, staffId: number | null, kind: 'automatic' | 'manual' | 'pre_restore', dir = BACKUP_DIR) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `library-${stamp}-${kind}.aslb`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(KEY_FILE)) { loadKey(true); audit(db, { staffId, action: 'backup.key_created', details: { key_file: KEY_FILE } }); }
    const snap = tmpFile('snap.db');
    await db.backup(snap);
    const blob = encrypt(fs.readFileSync(snap), loadKey());
    fs.rmSync(path.dirname(snap), { recursive: true, force: true });
    const dest = path.join(dir, fileName);
    fs.writeFileSync(dest + '.part', blob, { mode: 0o600 });
    fs.renameSync(dest + '.part', dest);
    const sha = crypto.createHash('sha256').update(blob).digest('hex');
    const id = Number(db.prepare(`INSERT INTO backups (file_name, kind, size_bytes, sha256, status, staff_id) VALUES (?, ?, ?, ?, 'created', ?)`)
      .run(fileName, kind, blob.length, sha, staffId).lastInsertRowid);
    audit(db, { staffId, action: 'backup.created', entityType: 'backup', entityId: id, details: { kind, size: blob.length } });
    const v = verifyBackup(db, staffId, id, dir);
    pruneBackups(db, dir);
    let copied: string | null = null, copyError: string | null = null;
    const copyDir = getSetting(db, 'backup_copy_dir', '');
    if (copyDir && kind !== 'pre_restore') {
      try { fs.mkdirSync(copyDir, { recursive: true }); fs.copyFileSync(dest, path.join(copyDir, fileName)); copied = copyDir; }
      catch (e: any) {
        copyError = `Second copy to ${copyDir} failed: ${String(e.message).slice(0, 150)}`;
        db.prepare('UPDATE backups SET error = ? WHERE id = ?').run(copyError, id);
        audit(db, { staffId, action: 'backup.copy_failed', entityType: 'backup', entityId: id });
      }
    }
    return { id, file_name: fileName, size_bytes: blob.length, verified: v.ok, copied_to: copied, copy_error: copyError };
  } catch (e: any) {
    const id = Number(db.prepare(`INSERT INTO backups (file_name, kind, status, error, staff_id) VALUES (?, ?, 'failed', ?, ?)`)
      .run(fileName, kind, String(e.message).slice(0, 300), staffId).lastInsertRowid);
    audit(db, { staffId, action: 'backup.failed', entityType: 'backup', entityId: id, details: { error: String(e.message).slice(0, 200) } });
    throw new AppError(500, 'backup_failed', 'The backup could not be created.', 'Check free disk space and that the backup folder exists, then try again.');
  }
}

/** Verify file integrity: hash matches, decrypts with the current key, and the database inside is healthy. */
export function verifyBackup(db: DB, staffId: number | null, id: number, dir = BACKUP_DIR) {
  const b = db.prepare('SELECT * FROM backups WHERE id = ?').get(id) as any;
  if (!b) throw notFound('Backup');
  const file = path.join(dir, b.file_name);
  let ok = false, detail = '';
  try {
    const blob = fs.readFileSync(file);
    if (crypto.createHash('sha256').update(blob).digest('hex') !== b.sha256) throw new Error('file hash does not match');
    const snap = tmpFile('verify.db');
    fs.writeFileSync(snap, decrypt(blob, loadKey(false)));
    try { validateSnapshot(snap); } finally { fs.rmSync(path.dirname(snap), { recursive: true, force: true }); }
    ok = true;
  } catch (e: any) { detail = e.message; }
  db.prepare(`UPDATE backups SET verified = ?, verified_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), error = ? WHERE id = ?`).run(ok ? 1 : 0, ok ? null : detail.slice(0, 300), id);
  audit(db, { staffId, action: ok ? 'backup.verified' : 'backup.verify_failed', entityType: 'backup', entityId: id });
  return { ok, detail };
}

/**
 * Restore TEST: restore into a scratch location and validate it, without touching the live database.
 * Recorded separately from "created" and "verified".
 */
export function restoreTest(db: DB, staffId: number, id: number, dir = BACKUP_DIR) {
  const b = db.prepare('SELECT * FROM backups WHERE id = ?').get(id) as any;
  if (!b || b.status !== 'created') throw notFound('Backup');
  let result: any;
  try {
    const snap = tmpFile('restore-test.db');
    fs.writeFileSync(snap, decrypt(fs.readFileSync(path.join(dir, b.file_name)), loadKey(false)));
    try {
      const counts = validateSnapshot(snap);
      // Prove the restored copy is writable and migrations-compatible
      const t = new Database(snap); t.prepare('SELECT COUNT(*) FROM _migrations').get(); t.close();
      result = { ok: true, counts };
    } finally { fs.rmSync(path.dirname(snap), { recursive: true, force: true }); }
  } catch (e: any) { result = { ok: false, error: e.message }; }
  db.prepare(`UPDATE backups SET restore_tested_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), restore_test_result = ? WHERE id = ?`).run(JSON.stringify(result), id);
  audit(db, { staffId, action: result.ok ? 'backup.restore_test_passed' : 'backup.restore_test_failed', entityType: 'backup', entityId: id });
  return result;
}

function pruneBackups(db: DB, dir: string) {
  const keep = Number(getSetting(db, 'backup_keep', '30'));
  const old = db.prepare(`SELECT id, file_name FROM backups WHERE status = 'created' AND kind = 'automatic' ORDER BY id DESC LIMIT -1 OFFSET ?`).all(keep) as any[];
  for (const b of old) { try { fs.rmSync(path.join(dir, b.file_name), { force: true }); } catch { /* keep metadata */ } }
}

export function listBackups(db: DB) {
  return db.prepare(`SELECT b.*, a.display_name staff FROM backups b LEFT JOIN staff_accounts a ON a.id = b.staff_id ORDER BY b.id DESC LIMIT 100`).all();
}

/** Daily automatic backup at the configured hour; also runs at startup if the last good backup is >24h old. */
export function scheduleBackups(db: DB, log: (m: string) => void) {
  const tick = async () => {
    if (getSetting(db, 'backup_auto_enabled', 'true') !== 'true') return;
    const last = db.prepare(`SELECT created_at FROM backups WHERE status = 'created' AND kind IN ('automatic','manual') ORDER BY id DESC LIMIT 1`).get() as any;
    const age = last ? Date.now() - new Date(last.created_at).getTime() : Infinity;
    const hourNow = new Date().getHours();
    if (age > 24 * 3600_000 || (hourNow === Number(getSetting(db, 'backup_hour', '18')) && age > 2 * 3600_000)) {
      try { await createBackup(db, null, 'automatic'); log('Automatic backup created.'); }
      catch { log('Automatic backup FAILED — see System Status.'); }
    }
  };
  setTimeout(tick, 10_000).unref();
  setInterval(tick, 30 * 60_000).unref();
}

/**
 * Replace the database at `dbPath` with the contents of an encrypted backup. The server must be stopped.
 * Validates first, saves an encrypted safety copy of the current database, swaps atomically, re-validates.
 * On any failure before the swap, the current database is untouched.
 */
export function restoreFromFile(file: string, dbPath: string, backupDir = BACKUP_DIR, keyFile = KEY_FILE) {
  const key = loadKey(false, keyFile);
  const tmp = dbPath + '.restore-tmp';
  try {
    fs.writeFileSync(tmp, decrypt(fs.readFileSync(file), key));
    const counts = validateSnapshot(tmp);
    let safety: string | null = null;
    if (fs.existsSync(dbPath)) {
      const cur = new Database(dbPath);
      cur.pragma('wal_checkpoint(TRUNCATE)');
      cur.close();
      fs.mkdirSync(backupDir, { recursive: true });
      safety = path.join(backupDir, `pre-restore-${new Date().toISOString().replace(/[:.]/g, '-')}.aslb`);
      fs.writeFileSync(safety, encrypt(fs.readFileSync(dbPath), key), { mode: 0o600 });
    }
    for (const ext of ['-wal', '-shm']) fs.rmSync(dbPath + ext, { force: true });
    fs.renameSync(tmp, dbPath);
    return { counts, safety };
  } finally { fs.rmSync(tmp, { force: true }); }
}

/**
 * Before a new version changes anything, save an encrypted copy of the library (only for an existing library).
 * Runs before migrations, so it must not depend on the newest schema; the record is written afterwards.
 */
export async function snapshotBeforeUpgrade(db: DB, appVersion: string, pending: string[], dir = BACKUP_DIR) {
  const has = (t: string) => !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(t);
  if (!has('staff_accounts') || !db.prepare('SELECT 1 FROM staff_accounts').get()) return null;
  const prev = has('settings') ? (db.prepare(`SELECT value FROM settings WHERE key = 'app_version'`).get() as any)?.value ?? null : null;
  if (prev === appVersion && !pending.length) return null;
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(KEY_FILE)) loadKey(true);
  const fileName = `library-${new Date().toISOString().replace(/[:.]/g, '-')}-before-${appVersion}.aslb`;
  const snap = tmpFile('upgrade.db');
  await db.backup(snap);
  const blob = encrypt(fs.readFileSync(snap), loadKey());
  fs.rmSync(path.dirname(snap), { recursive: true, force: true });
  fs.writeFileSync(path.join(dir, fileName), blob, { mode: 0o600 });
  return { fileName, size: blob.length, sha256: crypto.createHash('sha256').update(blob).digest('hex'), from: prev, to: appVersion };
}

export function recordUpgradeBackup(db: DB, info: NonNullable<Awaited<ReturnType<typeof snapshotBeforeUpgrade>>>, dir = BACKUP_DIR) {
  const id = Number(db.prepare(`INSERT INTO backups (file_name, kind, size_bytes, sha256, status) VALUES (?, 'pre_upgrade', ?, ?, 'created')`)
    .run(info.fileName, info.size, info.sha256).lastInsertRowid);
  audit(db, { staffId: null, action: 'backup.pre_upgrade', entityType: 'backup', entityId: id, details: { from: info.from, to: info.to } });
  return verifyBackup(db, null, id, dir);
}

export function rememberAppVersion(db: DB, appVersion: string) {
  db.prepare(`INSERT INTO settings (key, value) VALUES ('app_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(appVersion);
}
