/**
 * Retention: applies the school's approved policy. Nothing runs automatically — an authorized person previews
 * and then applies it, with a reason. The default policy keeps everything.
 * Anonymization removes personal fields from ARCHIVED borrowers but keeps the (now anonymous) loan, hold and
 * ledger records so collection statistics and financial history stay intact.
 */
import type { DB } from '../db/database.js';
import { audit } from './audit.js';
import { getSetting } from './settings.js';
import { badRequest } from '../lib/errors.js';

export interface RetentionPolicy { archived_borrowers: { action: 'keep' } | { action: 'anonymize'; after_years: number } }

export function parsePolicy(json: string): RetentionPolicy {
  let p: any;
  try { p = JSON.parse(json); } catch { throw badRequest('Retention policy is not valid JSON.'); }
  const ab = p?.archived_borrowers ?? { action: 'keep' };
  if (ab.action === 'keep') return { archived_borrowers: { action: 'keep' } };
  if (ab.action === 'anonymize' && Number.isInteger(ab.after_years) && ab.after_years >= 1 && ab.after_years <= 50)
    return { archived_borrowers: { action: 'anonymize', after_years: ab.after_years } };
  throw badRequest('archived_borrowers must be {"action":"keep"} or {"action":"anonymize","after_years":N} with N between 1 and 50.');
}

/** Archived borrowers eligible under the policy: archived long enough, nothing on loan, zero balance, not already anonymized. */
export function retentionCandidates(db: DB, policy: RetentionPolicy, now = new Date()) {
  if (policy.archived_borrowers.action !== 'anonymize') return [];
  const cutoff = new Date(now); cutoff.setFullYear(cutoff.getFullYear() - policy.archived_borrowers.after_years);
  return db.prepare(`SELECT b.id, b.library_id, b.archived_at FROM borrowers b
      WHERE b.status = 'archived' AND b.anonymized_at IS NULL AND b.archived_at < ?
        AND NOT EXISTS (SELECT 1 FROM loans l WHERE l.borrower_id = b.id AND l.status = 'active')
        AND NOT EXISTS (SELECT 1 FROM holds h WHERE h.borrower_id = b.id AND h.status IN ('waiting','ready'))
        AND COALESCE((SELECT SUM(amount_cents) FROM ledger_entries le WHERE le.borrower_id = b.id), 0) = 0
      ORDER BY b.archived_at`).all(cutoff.toISOString()) as { id: number; library_id: string; archived_at: string }[];
}

export function previewRetention(db: DB, now = new Date()) {
  const policy = parsePolicy(getSetting(db, 'retention_policy', '{}'));
  const c = retentionCandidates(db, policy, now);
  return { policy, eligible: c.length, sample: c.slice(0, 20).map(x => ({ library_id: x.library_id, archived_at: x.archived_at })) };
}

export function applyRetention(db: DB, staffId: number, reason: string, now = new Date()) {
  if (!reason?.trim()) throw badRequest('A reason is required (e.g. the board approval reference).');
  return db.transaction(() => {
    const policy = parsePolicy(getSetting(db, 'retention_policy', '{}'));
    const c = retentionCandidates(db, policy, now);
    const ts = now.toISOString();
    for (const b of c) db.prepare(`UPDATE borrowers SET first_name = 'Former', last_name = 'Student', school_id = NULL, grade = NULL, homeroom = NULL,
        contact_email = NULL, contact_phone = NULL, sms_consent_at = NULL, sms_consent_source = NULL, student_email = NULL, portal_code_hash = NULL, archive_reason = NULL, anonymized_at = ?, updated_at = ? WHERE id = ?`).run(ts, ts, b.id);
    db.prepare(`DELETE FROM student_sessions WHERE borrower_id IN (${c.map(() => '?').join(',') || 'NULL'})`).run(...c.map(b => b.id));
    db.prepare(`UPDATE reminders SET message = '[removed by retention policy]' WHERE borrower_id IN (${c.map(() => '?').join(',') || 'NULL'})`).run(...c.map(b => b.id));
    audit(db, { staffId, action: 'retention.applied', details: { policy, anonymized: c.length, library_ids: c.map(b => b.library_id), reason } });
    return { anonymized: c.length };
  }).immediate();
}
