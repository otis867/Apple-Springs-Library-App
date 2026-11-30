/**
 * Guided restore from an encrypted backup. STOP THE SERVER FIRST.
 *   npm run restore -- path/to/library-....aslb   (add --yes to skip the confirmation prompt)
 */
import fs from 'fs';
import readline from 'readline/promises';
import { DB_PATH, openDb, migrate } from './database.js';
import { decrypt, loadKey, validateSnapshot, restoreFromFile } from '../services/backup.js';
import { audit } from '../services/audit.js';

const file = process.argv[2];
if (!file || !fs.existsSync(file)) { console.error('Usage: npm run restore -- <backup file>'); process.exit(1); }
try {
  const preview = DB_PATH + '.preview-tmp';
  fs.writeFileSync(preview, decrypt(fs.readFileSync(file), loadKey(false)));
  const counts = validateSnapshot(preview);
  fs.rmSync(preview);
  console.log('Backup is valid. It contains:');
  for (const [t, n] of Object.entries(counts)) console.log(`  ${t.padEnd(20)} ${n}`);
  if (!process.argv.includes('--yes')) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const a = await rl.question('\nReplace the current library database with this backup? Type RESTORE to continue: ');
    rl.close();
    if (a.trim() !== 'RESTORE') { console.log('Cancelled. Nothing was changed.'); process.exit(0); }
  }
  const r = restoreFromFile(file, DB_PATH);
  if (r.safety) console.log(`Safety copy of the previous database saved: ${r.safety}`);
  const db = openDb(DB_PATH);
  migrate(db, console.log);
  validateSnapshot(DB_PATH);
  db.prepare('DELETE FROM sessions').run();
  audit(db, { staffId: null, action: 'backup.restored', details: { file: file.split(/[\\/]/).pop() } });
  db.close();
  console.log('Restore complete. All users must sign in again. Start the server and check System Status.');
} catch (e: any) {
  console.error(`Restore failed: ${e.message}${e.action ? ' — ' + e.action : ''}`);
  console.error('The current database was NOT changed.');
  process.exit(1);
}
