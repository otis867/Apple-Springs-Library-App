/**
 * Emergency administrator recovery. Requires shell access to the host computer.
 *   npm run reset-admin -- <username>
 * Sets a random temporary password, re-enables and unlocks the account, gives it the
 * Administrator role, signs out all its sessions and writes an audit record.
 */
import crypto from 'crypto';
import { openDb, migrate } from './database.js';
import { hashPassword } from '../services/auth.js';
import { audit } from '../services/audit.js';

const username = process.argv[2];
if (!username) { console.error('Usage: npm run reset-admin -- <username>'); process.exit(1); }
const db = openDb();
migrate(db);
const role = db.prepare("SELECT id FROM roles WHERE name = 'Administrator'").get() as { id: number };
const password = crypto.randomBytes(9).toString('base64url');
db.transaction(() => {
  let acct = db.prepare('SELECT id FROM staff_accounts WHERE username = ?').get(username) as { id: number } | undefined;
  if (!acct) {
    const r = db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id, must_change_pw)
                          VALUES (?, ?, ?, ?, 1)`).run(username, username, hashPassword(password), role.id);
    acct = { id: Number(r.lastInsertRowid) };
  } else {
    db.prepare(`UPDATE staff_accounts SET password_hash = ?, role_id = ?, is_active = 1, must_change_pw = 1,
                failed_logins = 0, locked_until = NULL, updated_at = datetime('now') WHERE id = ?`)
      .run(hashPassword(password), role.id, acct.id);
    db.prepare('DELETE FROM sessions WHERE staff_id = ?').run(acct.id);
  }
  audit(db, { staffId: null, action: 'security.emergency_admin_recovery', entityType: 'staff_account', entityId: acct.id,
              details: { username, via: 'host command line' } });
})();
console.log(`Account "${username}" reset. Temporary password: ${password}`);
console.log('Sign in and choose a new password immediately.');
db.close();
