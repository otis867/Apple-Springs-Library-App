import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asl-move-'));
const repo = process.cwd();
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.BACKUP_KEY_FILE = path.join(tmp, 'secrets', 'backup.key');
process.env.CERT_DIR = path.join(tmp, 'secrets');
process.chdir(tmp);
after(() => { process.chdir(repo); fs.rmSync(tmp, { recursive: true, force: true }); });

const { openDb, migrate } = await import('../../src/db/database.js');
const { hashPassword } = await import('../../src/services/auth.js');
const { exportTransfer, stageTransfer, applyStagedTransfer, installStagedEnv, STAGING } = await import('../../src/services/transfer.js');
const { COVER_DIR } = await import('../../src/services/lookup.js');

test('move file: locked by passphrase, checked, then put in place on restart', async () => {
  const db = openDb(path.join(tmp, 'old.db')); migrate(db);
  db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id) VALUES ('librarian', 'L', ?, 1)`).run(hashPassword('correct-horse-1'));
  fs.mkdirSync(COVER_DIR, { recursive: true }); fs.writeFileSync(path.join(COVER_DIR, '7.jpg'), 'JPEGDATA');
  fs.mkdirSync(path.join(tmp, 'secrets'), { recursive: true }); fs.writeFileSync(process.env.BACKUP_KEY_FILE!, 'KEY');
  fs.writeFileSync(path.join(tmp, '.env'), `PORT=3443\nTLS_CERT_FILE=${tmp}/secrets/server.crt\n`);
  await assert.rejects(exportTransfer(db, 1, 'short', '0.11.0'), /at least 10/);
  const { file, name } = await exportTransfer(db, 1, 'a long secret phrase', '0.11.0');
  db.close();
  assert.match(name, /\.aslmove$/);
  assert.ok(!file.includes(Buffer.from('librarian')), 'contents are encrypted');
  assert.throws(() => stageTransfer(file, 'the wrong phrase'), /passphrase is wrong/);
  assert.throws(() => stageTransfer(Buffer.from('hello'), 'x'), /not a library move file/);
  const tampered = Buffer.from(file); tampered[tampered.length - 5] ^= 1;
  assert.throws(() => stageTransfer(tampered, 'a long secret phrase'), /damaged/);
  // Simulate the new computer: no covers, empty library.
  fs.rmSync(COVER_DIR, { recursive: true }); fs.writeFileSync(path.join(tmp, '.env'), 'PORT=3000\n');
  const r = stageTransfer(file, 'a long secret phrase');
  assert.equal(r.counts.staff_accounts, 1); assert.equal(r.covers, 1);
  assert.ok(installStagedEnv());
  assert.match(fs.readFileSync(path.join(tmp, '.env'), 'utf8'), /PORT=3443/);
  const target = path.join(tmp, 'data', 'library.db');
  const fresh = openDb(target); migrate(fresh); fresh.close();
  assert.equal(applyStagedTransfer(() => {}, target), true);
  assert.ok(!fs.existsSync(STAGING()));
  const moved = openDb(target);
  assert.equal((moved.prepare('SELECT username FROM staff_accounts').get() as any).username, 'librarian');
  moved.close();
  assert.equal(fs.readFileSync(path.join(COVER_DIR, '7.jpg'), 'utf8'), 'JPEGDATA');
  assert.equal(applyStagedTransfer(() => {}, target), false, 'nothing staged the second time');
});
