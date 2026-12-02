import type { DB } from '../db/database.js';
import { audit } from './audit.js';
import { badRequest } from '../lib/errors.js';
import type { CalendarOverrides } from '../lib/dates.js';
import path from 'path';
import { parsePolicy } from './retention.js';
import { emailConfigured } from './messaging.js';

export function getSetting(db: DB, key: string, fallback = ''): string {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return r ? r.value : fallback;
}
export function getAllSettings(db: DB): Record<string, string> {
  // Scrambled passwords (keys ending in _hash, e.g. the erase-all-books password) are never sent to a screen.
  const rows = db.prepare(`SELECT key, value FROM settings WHERE key NOT LIKE '%\\_hash' ESCAPE '\\'`).all() as { key: string; value: string }[];
  return Object.fromEntries(rows.map(r => [r.key, r.value]));
}
export function feePerDayCents(db: DB): number {
  return Math.round(parseFloat(getSetting(db, 'overdue_fee_per_day', '0.50')) * 100);
}
export function getCalendar(db: DB): CalendarOverrides {
  const rows = db.prepare('SELECT date, kind FROM calendar_days').all() as { date: string; kind: 'open' | 'closed' }[];
  return new Map(rows.map(r => [r.date, r.kind]));
}

const validators: Record<string, (v: string) => string | null> = {
  overdue_fee_per_day: v => /^\d{1,3}(\.\d{1,2})?$/.test(v) ? null : 'Use a dollar amount like 0.50',
  hold_pickup_school_days: v => /^\d{1,2}$/.test(v) && +v >= 1 ? null : 'Use a whole number of school days (1–99)',
  copy_id_prefix: v => /^[A-Z]{1,6}$/.test(v) ? null : 'Use 1–6 capital letters',
  backup_hour: v => /^\d{1,2}$/.test(v) && +v <= 23 ? null : 'Use an hour 0–23',
  backup_keep: v => /^\d{1,3}$/.test(v) && +v >= 1 ? null : 'Keep at least 1 backup',
  reminder_days_overdue: v => /^\d{1,3}$/.test(v) ? null : 'Use a whole number of days',
  messaging_integration: v => {
    if (!['none', 'email'].includes(v)) return 'Use none or email';
    if (v === 'email' && !emailConfigured()) return 'Email is not configured on the host yet (SMTP settings in .env)';
    return null;
  },
  reminder_auto_prepare: v => ['true', 'false'].includes(v) ? null : 'Use true or false',
  label_layout: v => { try { JSON.parse(v); return null; } catch { return 'Must be valid JSON'; } },
  retention_policy: v => { try { parsePolicy(v); return null; } catch (e: any) { return e.message; } },
  backup_copy_dir: v => v === '' || path.isAbsolute(v) ? null : 'Use a full folder path, e.g. E:\\LibraryBackups, or leave blank',
  lookup_auto_retry: v => ['true', 'false'].includes(v) ? null : 'Use true or false',
  metadata_googlebooks: v => ['true', 'false'].includes(v) ? null : 'Use true or false',
  metadata_applebooks: v => ['true', 'false'].includes(v) ? null : 'Use true or false',
  student_portal_enabled: v => ['true', 'false'].includes(v) ? null : 'Use true or false',
  student_reviews_enabled: v => ['true', 'false'].includes(v) ? null : 'Use true or false',
  student_max_holds: v => /^\d{1,2}$/.test(v) ? null : 'Use a whole number (0 turns student holds off)',
  new_arrivals_days: v => /^\d{1,3}$/.test(v) && +v >= 1 ? null : 'Use a number of days (1–999)',
};
const RETENTION_KEYS = new Set(['retention_policy']);

export function updateSettings(db: DB, changes: Record<string, string>, staffId: number, reason: string, perms: Set<string>) {
  if (!reason?.trim()) throw badRequest('Please give a reason for this settings change.');
  const known = getAllSettings(db);
  for (const [k, v] of Object.entries(changes)) {
    if (!(k in known)) throw badRequest(`Unknown setting "${k}".`);
    if (RETENTION_KEYS.has(k) && !perms.has('retention.manage'))
      throw badRequest('Changing retention requires the retention.manage permission.');
    const err = validators[k]?.(String(v));
    if (err) throw badRequest(`Setting "${k}": ${err}.`);
  }
  db.transaction(() => {
    for (const [k, v] of Object.entries(changes)) {
      if (known[k] === String(v)) continue;
      db.prepare(`UPDATE settings SET value = ?, updated_at = datetime('now'), updated_by = ? WHERE key = ?`).run(String(v), staffId, k);
      audit(db, { staffId, action: RETENTION_KEYS.has(k) ? 'retention.changed' : 'settings.changed', entityType: 'setting', entityId: k,
                  details: { from: known[k], to: String(v), reason } });
    }
  }).immediate();
}
