import { openDb, migrate, type DB } from '../src/db/database.js';
import { loadPermissions, type StaffUser } from '../src/services/auth.js';
import { createEdition, addCopies } from '../src/services/catalog.js';
import { createBorrower } from '../src/services/borrowers.js';

/** Fresh migrated in-memory database with an admin and a staff account. Synthetic data only. */
export function setup(file = ':memory:') {
  const db = openDb(file);
  migrate(db);
  const hash = '$2a$04$C6UzMDM.H6dfI/f/IKcEeO0p5QZ2E9u6r0N7Y0KqK0bq9w3e3Wn9a'; // never used to sign in
  db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id) VALUES ('admin', 'Admin', ?, 1), ('staff', 'Staff Member', ?, 2)`).run(hash, hash);
  const user = (id: number): StaffUser => {
    const a = db.prepare('SELECT a.*, r.name role_name FROM staff_accounts a JOIN roles r ON r.id = a.role_id WHERE a.id = ?').get(id) as any;
    return { ...a, permissions: loadPermissions(db, a.role_id) };
  };
  return { db, admin: user(1), staff: user(2), user };
}

export function book(db: DB, title: string, copies = 1, extra: Record<string, unknown> = {}) {
  const id = createEdition(db, 1, { title, authors: 'Test Author', ...extra, confirm_distinct_reason: 'test' });
  const codes = copies ? addCopies(db, 1, id, copies, { replacement_cost: 12.5 }) : [];
  return { id, codes };
}

export function student(db: DB, first = 'Alex', last = 'Rivera', school_id?: string) {
  return createBorrower(db, 1, { first_name: first, last_name: last, category_id: 1, school_id }).id;
}

export const at = (d: string) => new Date(`${d}T12:00:00`);
export type { DB };
