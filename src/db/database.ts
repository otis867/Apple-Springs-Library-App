import { fileURLToPath } from 'url';
import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';

export type DB = Database.Database;

export const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), 'data');
export const DB_PATH = process.env.DATABASE_PATH || path.join(DATA_DIR, 'library.db');
const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'migrations');

/** Open a database with the pragmas this application relies on. Use ':memory:' in tests. */
export function openDb(file: string = DB_PATH): DB {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = FULL');
  return db;
}

/** Names of migrations not yet applied (without applying them). */
export function pendingMigrations(db: DB): string[] {
  const hasTable = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_migrations'`).get();
  const applied = new Set(hasTable ? (db.prepare('SELECT name FROM _migrations').all() as { name: string }[]).map(r => r.name) : []);
  return fs.readdirSync(MIGRATIONS_DIR).filter(f => f.endsWith('.sql') && !applied.has(f)).sort();
}

/** Apply pending versioned migrations, each in its own transaction. Returns names applied. */
export function migrate(db: DB, log: (msg: string) => void = () => {}): string[] {
  db.exec(`CREATE TABLE IF NOT EXISTS _migrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  const applied = new Set((db.prepare('SELECT name FROM _migrations').all() as { name: string }[]).map(r => r.name));
  const files = fs.readdirSync(MIGRATIONS_DIR).filter(f => f.endsWith('.sql')).sort();
  const done: string[] = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    log(`  apply ${file}`);
    db.transaction(() => {
      db.exec(sql);
      db.prepare('INSERT INTO _migrations (name) VALUES (?)').run(file);
    }).immediate();
    done.push(file);
  }
  return done;
}
