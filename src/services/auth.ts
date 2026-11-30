import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import type { DB } from '../db/database.js';
import { audit } from './audit.js';
import { AppError, badRequest, conflict, notFound } from '../lib/errors.js';

const BCRYPT_COST = 12;
const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
export const SESSION_HOURS = 8;

export function hashPassword(pw: string): string { return bcrypt.hashSync(pw, BCRYPT_COST); }

export function validatePassword(pw: unknown): string {
  if (typeof pw !== 'string' || pw.length < 10) throw badRequest('Passwords must be at least 10 characters long.');
  if (pw.length > 200) throw badRequest('Password is too long.');
  return pw;
}

const hashToken = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

export interface StaffUser {
  id: number; username: string; display_name: string; role_id: number; role_name: string;
  must_change_pw: number; checkout_mode: string; permissions: Set<string>;
  kiosk?: boolean;                 // self-service return station: can only process returns
}
const KIOSK_PERMISSIONS = new Set(['circulation.return']);

export function loadPermissions(db: DB, roleId: number): Set<string> {
  const rows = db.prepare(`SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
                           WHERE rp.role_id = ?`).all(roleId) as { code: string }[];
  return new Set(rows.map(r => r.code));
}

let dummyHash: string | undefined;

export function login(db: DB, username: string, password: string, ip: string | null, ua: string | null): { token: string; user: StaffUser } {
  const generic = new AppError(401, 'bad_credentials', 'Incorrect username or password.', 'Check your typing and try again.');
  const acct = db.prepare('SELECT * FROM staff_accounts WHERE username = ?').get(String(username ?? '')) as any;
  if (!acct) {
    dummyHash ??= hashPassword(crypto.randomBytes(16).toString('hex'));
    bcrypt.compareSync(String(password ?? ''), dummyHash); // equalize timing so usernames can't be probed
    audit(db, { staffId: null, action: 'login.failed', details: { reason: 'unknown_user' }, ip });
    throw generic;
  }
  if (acct.locked_until && new Date(acct.locked_until) > new Date()) {
    audit(db, { staffId: acct.id, action: 'login.blocked_locked', ip });
    throw new AppError(429, 'locked', 'This account is temporarily locked after repeated failed sign-ins.',
      `Wait ${LOCK_MINUTES} minutes or ask an administrator to unlock it.`);
  }
  if (!acct.is_active) {
    audit(db, { staffId: acct.id, action: 'login.blocked_disabled', ip });
    throw new AppError(403, 'disabled', 'This account has been disabled.', 'Contact a library administrator.');
  }
  if (!acct.password_hash.startsWith('$2') || !bcrypt.compareSync(String(password ?? ''), acct.password_hash)) {
    const failed = acct.failed_logins + 1;
    const lock = failed >= MAX_FAILED ? new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString() : null;
    db.prepare('UPDATE staff_accounts SET failed_logins = ?, locked_until = ? WHERE id = ?').run(lock ? 0 : failed, lock, acct.id);
    audit(db, { staffId: acct.id, action: lock ? 'login.locked' : 'login.failed', ip });
    throw generic;
  }
  return createSession(db, acct.id, ip, ua, 'password');
}

/** Start a session for an account that has already been authenticated (password or Google). */
export function createSession(db: DB, staffId: number, ip: string | null, ua: string | null, method: 'password' | 'google') {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_HOURS * 3600_000).toISOString();
  db.transaction(() => {
    db.prepare(`UPDATE staff_accounts SET failed_logins = 0, locked_until = NULL, last_login_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`).run(staffId);
    db.prepare('INSERT INTO sessions (id, staff_id, expires_at, ip_address, user_agent, method) VALUES (?, ?, ?, ?, ?, ?)')
      .run(hashToken(token), staffId, expires, ip, ua?.slice(0, 200) ?? null, method);
    audit(db, { staffId, action: 'login.success', details: { method }, ip });
  })();
  return { token, user: getSessionUser(db, token)! };
}

export function getSessionUser(db: DB, token: string | undefined): StaffUser | null {
  if (!token) return null;
  const row = db.prepare(`SELECT s.id sid, s.expires_at, s.method, s.kiosk, a.id, a.username, a.display_name, a.role_id, a.must_change_pw,
                                 a.checkout_mode, a.is_active, r.name role_name
                          FROM sessions s JOIN staff_accounts a ON a.id = s.staff_id JOIN roles r ON r.id = a.role_id
                          WHERE s.id = ?`).get(hashToken(token)) as any;
  if (!row) return null;
  if (!row.is_active || new Date(row.expires_at) < new Date()) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(row.sid);
    return null;
  }
  // Sliding expiry
  db.prepare(`UPDATE sessions SET last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), expires_at = ? WHERE id = ?`)
    .run(new Date(Date.now() + SESSION_HOURS * 3600_000).toISOString(), row.sid);
  return { id: row.id, username: row.username, display_name: row.display_name, role_id: row.role_id, role_name: row.role_name,
           must_change_pw: row.method === 'google' || row.kiosk ? 0 : row.must_change_pw, checkout_mode: row.checkout_mode,
           permissions: row.kiosk ? new Set(KIOSK_PERMISSIONS) : loadPermissions(db, row.role_id), kiosk: !!row.kiosk };
}

export function logout(db: DB, token: string, staffId: number) {
  db.prepare('DELETE FROM sessions WHERE id = ?').run(hashToken(token));
  audit(db, { staffId, action: 'logout' });
}

/** Re-check the signed-in person's password before a sensitive step. Accounts that only use Google sign-in have none to check. */
export function confirmOwnPassword(db: DB, staffId: number, password: unknown) {
  const acct = db.prepare('SELECT password_hash FROM staff_accounts WHERE id = ?').get(staffId) as any;
  if (acct?.password_hash?.startsWith('$2') && !bcrypt.compareSync(String(password ?? ''), acct.password_hash)) throw badRequest('Your password is incorrect.');
}

export function changeOwnPassword(db: DB, staffId: number, current: string, next: string, keepToken: string) {
  validatePassword(next);
  const acct = db.prepare('SELECT password_hash FROM staff_accounts WHERE id = ?').get(staffId) as any;
  const hasPw = acct.password_hash.startsWith('$2');
  if (hasPw && !bcrypt.compareSync(String(current ?? ''), acct.password_hash)) throw badRequest('Your current password is incorrect.');
  if (hasPw && bcrypt.compareSync(next, acct.password_hash)) throw badRequest('Choose a password different from your current one.');
  db.transaction(() => {
    db.prepare(`UPDATE staff_accounts SET password_hash = ?, must_change_pw = 0, password_changed_at = datetime('now'),
                updated_at = datetime('now') WHERE id = ?`).run(hashPassword(next), staffId);
    db.prepare('DELETE FROM sessions WHERE staff_id = ? AND id <> ?').run(staffId, hashToken(keepToken));
    audit(db, { staffId, action: 'password.changed', entityType: 'staff_account', entityId: staffId });
  })();
}

// ------------------------------------------------------------- account & role administration

/** Accounts that can still administer the system (active + role has accounts.manage). */
function usableAdminCount(db: DB, excludingAccountId?: number, roleOverride?: { roleId: number; perms: Set<string> }): number {
  const accts = db.prepare('SELECT id, role_id FROM staff_accounts WHERE is_active = 1').all() as { id: number; role_id: number }[];
  return accts.filter(a => a.id !== excludingAccountId).filter(a => {
    const perms = roleOverride && roleOverride.roleId === a.role_id ? roleOverride.perms : loadPermissions(db, a.role_id);
    return perms.has('accounts.manage');
  }).length;
}

const cleanEmail = (v: unknown) => {
  const e = String(v ?? '').trim().toLowerCase();
  if (!e) return null;
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw badRequest('That email address does not look valid.');
  return e;
};

export function createAccount(db: DB, actor: StaffUser, input: { username: string; display_name: string; role_id: number; password?: string; email?: string }) {
  const username = String(input.username ?? '').trim();
  if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username)) throw badRequest('Usernames must be 3–40 letters, numbers, dots, dashes or underscores.');
  if (!String(input.display_name ?? '').trim()) throw badRequest('Please enter the staff member’s name.');
  const email = cleanEmail(input.email);
  const googleOnly = !input.password;
  if (googleOnly && !email) throw badRequest('Give either a temporary password, or a school email address for Google sign-in.');
  if (!googleOnly) validatePassword(input.password);
  if (email && db.prepare('SELECT 1 FROM staff_accounts WHERE email = ?').get(email)) throw conflict('duplicate', 'Another account already uses that email.');
  if (!db.prepare('SELECT 1 FROM roles WHERE id = ?').get(input.role_id)) throw notFound('Role');
  if (db.prepare('SELECT 1 FROM staff_accounts WHERE username = ?').get(username)) throw conflict('duplicate', 'That username is already taken.');
  return db.transaction(() => {
    // Google-only accounts get an unusable password marker ('!'): no local password sign-in is possible.
    const r = db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id, must_change_pw, email) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(username, input.display_name.trim(), googleOnly ? '!' : hashPassword(input.password!), input.role_id, googleOnly ? 0 : 1, email);
    audit(db, { staffId: actor.id, action: 'account.created', entityType: 'staff_account', entityId: Number(r.lastInsertRowid),
                details: { username, role_id: input.role_id, google_only: googleOnly } });
    return Number(r.lastInsertRowid);
  })();
}

export function updateAccount(db: DB, actor: StaffUser, id: number,
  input: { display_name?: string; role_id?: number; is_active?: boolean; checkout_mode?: string; reset_password?: string; unlock?: boolean; email?: string }) {
  const acct = db.prepare('SELECT * FROM staff_accounts WHERE id = ?').get(id) as any;
  if (!acct) throw notFound('Staff account');
  if (input.role_id !== undefined && input.role_id !== acct.role_id) {
    if (id === actor.id) throw conflict('self_privilege', 'You cannot change your own role.', 'Ask another administrator.');
    if (!db.prepare('SELECT 1 FROM roles WHERE id = ?').get(input.role_id)) throw notFound('Role');
  }
  if (input.is_active === false && id === actor.id) throw conflict('self_disable', 'You cannot disable your own account.');
  if (input.checkout_mode && !['immediate', 'batch'].includes(input.checkout_mode)) throw badRequest('Checkout mode must be immediate or batch.');
  if (input.reset_password !== undefined) validatePassword(input.reset_password);
  return db.transaction(() => {
    const changes: Record<string, unknown> = {};
    if (input.display_name !== undefined && input.display_name.trim()) { db.prepare('UPDATE staff_accounts SET display_name = ? WHERE id = ?').run(input.display_name.trim(), id); changes.display_name = true; }
    if (input.role_id !== undefined && input.role_id !== acct.role_id) { db.prepare('UPDATE staff_accounts SET role_id = ? WHERE id = ?').run(input.role_id, id); changes.role = { from: acct.role_id, to: input.role_id }; }
    if (input.is_active !== undefined && !!input.is_active !== !!acct.is_active) { db.prepare('UPDATE staff_accounts SET is_active = ? WHERE id = ?').run(input.is_active ? 1 : 0, id); changes.is_active = input.is_active; }
    if (input.checkout_mode) { db.prepare('UPDATE staff_accounts SET checkout_mode = ? WHERE id = ?').run(input.checkout_mode, id); changes.checkout_mode = input.checkout_mode; }
    if (input.email !== undefined) {
      const email = cleanEmail(input.email);
      if (email !== (acct.email ?? null)) {
        if (email && db.prepare('SELECT 1 FROM staff_accounts WHERE email = ? AND id <> ?').get(email, id)) throw conflict('duplicate', 'Another account already uses that email.');
        db.prepare('UPDATE staff_accounts SET email = ? WHERE id = ?').run(email, id); changes.email = true;
        if (!email && !acct.password_hash.startsWith('$2')) throw conflict('no_sign_in', 'This account has no password, so removing its email would make it unusable.', 'Set a password first.');
      }
    }
    if (input.unlock) { db.prepare('UPDATE staff_accounts SET failed_logins = 0, locked_until = NULL WHERE id = ?').run(id); changes.unlocked = true; }
    if (input.reset_password !== undefined) {
      db.prepare(`UPDATE staff_accounts SET password_hash = ?, must_change_pw = 1, password_changed_at = datetime('now') WHERE id = ?`)
        .run(hashPassword(input.reset_password), id);
      changes.password_reset = true;
    }
    if (usableAdminCount(db) < 1) throw conflict('last_admin', 'This change would leave no active administrator.', 'Make another account an administrator first.');
    if (changes.role || changes.is_active === false || changes.password_reset || changes.email) db.prepare('DELETE FROM sessions WHERE staff_id = ?').run(id);
    db.prepare(`UPDATE staff_accounts SET updated_at = datetime('now') WHERE id = ?`).run(id);
    audit(db, { staffId: actor.id, action: 'account.updated', entityType: 'staff_account', entityId: id, details: changes });
  }).immediate();
}

export function saveRole(db: DB, actor: StaffUser, input: { id?: number; name: string; description?: string; permissions: string[] }) {
  const name = String(input.name ?? '').trim();
  if (!name) throw badRequest('Role name is required.');
  const all = new Set((db.prepare('SELECT code FROM permissions').all() as { code: string }[]).map(r => r.code));
  const perms = new Set(input.permissions ?? []);
  for (const p of perms) if (!all.has(p)) throw badRequest(`Unknown permission "${p}".`);
  if (input.id !== undefined && input.id === actor.role_id)
    throw conflict('self_privilege', 'You cannot change the permissions of your own role.', 'Ask another administrator.');
  return db.transaction(() => {
    let id = input.id;
    if (id === undefined) {
      id = Number(db.prepare('INSERT INTO roles (name, description) VALUES (?, ?)').run(name, input.description ?? null).lastInsertRowid);
    } else {
      const role = db.prepare('SELECT * FROM roles WHERE id = ?').get(id) as any;
      if (!role) throw notFound('Role');
      db.prepare('UPDATE roles SET name = ?, description = ? WHERE id = ?').run(role.is_system ? role.name : name, input.description ?? role.description, id);
    }
    const before = [...loadPermissions(db, id)].sort();
    db.prepare('DELETE FROM role_permissions WHERE role_id = ?').run(id);
    const ins = db.prepare('INSERT INTO role_permissions (role_id, permission_id) SELECT ?, id FROM permissions WHERE code = ?');
    for (const p of perms) ins.run(id, p);
    if (usableAdminCount(db) < 1) throw conflict('last_admin', 'This change would leave no active administrator.');
    audit(db, { staffId: actor.id, action: input.id === undefined ? 'role.created' : 'role.updated', entityType: 'role', entityId: id,
                details: { name, before, after: [...perms].sort() } });
    return id;
  }).immediate();
}

/** Turn this browser into a return station: the staff session is replaced by one that can only process returns. */
export function startKiosk(db: DB, staff: StaffUser, currentToken: string, ip: string | null, ua: string | null) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.transaction(() => {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(hashToken(currentToken));
    db.prepare(`INSERT INTO sessions (id, staff_id, expires_at, ip_address, user_agent, method, kiosk) VALUES (?, ?, ?, ?, ?, 'password', 1)`)
      .run(hashToken(token), staff.id, new Date(Date.now() + 14 * 3600_000).toISOString(), ip, ua?.slice(0, 200) ?? null);
    audit(db, { staffId: staff.id, action: 'kiosk.started', ip });
  })();
  return token;
}
export function endKiosk(db: DB, kioskToken: string, staffId: number) {
  db.prepare('DELETE FROM sessions WHERE id = ? AND kiosk = 1').run(hashToken(kioskToken));
  audit(db, { staffId, action: 'kiosk.ended' });
}
