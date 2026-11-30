/**
 * Creates the initial Administrator account (run once after migrations: npm run seed).
 * A random temporary password is generated and printed once; it must be changed at first sign-in.
 */
import crypto from 'crypto';
import { openDb, migrate } from './database.js';
import { hashPassword } from '../services/auth.js';

const db = openDb();
migrate(db);
const username = process.argv[2] || 'admin';
if (db.prepare('SELECT 1 FROM staff_accounts').get()) {
  console.log('Staff accounts already exist. Seed skipped (use "npm run reset-admin" for recovery).');
} else {
  const password = process.env.INITIAL_ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64url');
  const role = db.prepare("SELECT id FROM roles WHERE name = 'Administrator'").get() as { id: number };
  db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id, must_change_pw)
              VALUES (?, 'System Administrator', ?, ?, 1)`).run(username, hashPassword(password), role.id);
  console.log('Created initial administrator account:');
  console.log(`  username: ${username}`);
  console.log(`  temporary password: ${password}`);
  console.log('  Write this down now. You must choose a new password at first sign-in.');
}
db.close();
