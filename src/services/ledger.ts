import type { DB } from '../db/database.js';
import { audit } from './audit.js';
import { getSetting } from './settings.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import type { StaffUser } from './auth.js';

export const fmtMoney = (c: number) => (c < 0 ? '-' : '') + '$' + (Math.abs(c) / 100).toFixed(2);

export function parseCents(v: unknown): number {
  const s = String(v ?? '').trim().replace(/^\$/, '');
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(s)) throw badRequest('Enter a dollar amount such as 1.50.');
  return Math.round(parseFloat(s) * 100);
}

export function balanceCents(db: DB, borrowerId: number): number {
  return (db.prepare('SELECT COALESCE(SUM(amount_cents), 0) b FROM ledger_entries WHERE borrower_id = ?').get(borrowerId) as { b: number }).b;
}

export function ledger(db: DB, borrowerId: number) {
  return {
    balance_cents: balanceCents(db, borrowerId),
    entries: db.prepare(`SELECT le.*, a.display_name staff, ap.display_name approver, c.copy_code, e.title
        FROM ledger_entries le LEFT JOIN staff_accounts a ON a.id = le.staff_id LEFT JOIN staff_accounts ap ON ap.id = le.approved_by
        LEFT JOIN copies c ON c.id = le.copy_id LEFT JOIN editions e ON e.id = c.edition_id
        WHERE le.borrower_id = ? ORDER BY le.id`).all(borrowerId),
    pending: db.prepare(`SELECT * FROM pending_adjustments WHERE borrower_id = ? AND status = 'pending' ORDER BY id`).all(borrowerId),
  };
}

/** Remaining amount of a charge after waivers/corrections linked to it. */
function chargeRemaining(db: DB, chargeId: number): number {
  const c = db.prepare('SELECT amount_cents FROM ledger_entries WHERE id = ?').get(chargeId) as { amount_cents: number };
  const adj = (db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) s FROM ledger_entries WHERE related_entry_id = ? AND kind IN ('waiver', 'correction')`).get(chargeId) as any).s;
  return c.amount_cents + adj;
}

export function postEntry(db: DB, e: { borrower_id: number; kind: string; amount_cents: number; loan_id?: number | null; copy_id?: number | null;
  related_entry_id?: number | null; reason?: string | null; calc_details?: unknown; staff_id: number | null; approved_by?: number | null }) {
  const r = db.prepare(`INSERT INTO ledger_entries (borrower_id, kind, amount_cents, loan_id, copy_id, related_entry_id, reason, calc_details, staff_id, approved_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(e.borrower_id, e.kind, e.amount_cents, e.loan_id ?? null, e.copy_id ?? null, e.related_entry_id ?? null, e.reason ?? null,
         e.calc_details ? JSON.stringify(e.calc_details) : null, e.staff_id, e.approved_by ?? null);
  const id = Number(r.lastInsertRowid);
  audit(db, { staffId: e.staff_id, action: `finance.${e.kind}`, entityType: 'ledger_entry', entityId: id,
              details: { amount_cents: e.amount_cents, related_entry_id: e.related_entry_id ?? null, reason: e.reason ?? null } });
  return id;
}

export function recordPayment(db: DB, actor: StaffUser, borrowerId: number, amount: unknown, note?: string) {
  const cents = parseCents(amount);
  if (cents <= 0) throw badRequest('Payment must be more than $0.00.');
  return db.transaction(() => {
    if (!db.prepare('SELECT 1 FROM borrowers WHERE id = ?').get(borrowerId)) throw notFound('Student');
    const bal = balanceCents(db, borrowerId);
    if (cents > bal) throw conflict('overpayment', `Payment is more than the balance owed (${fmtMoney(bal)}).`, 'Enter an amount up to the balance.');
    const id = postEntry(db, { borrower_id: borrowerId, kind: 'payment', amount_cents: -cents, reason: note || null, staff_id: actor.id });
    return { id, balance_cents: balanceCents(db, borrowerId) };
  }).immediate();
}

const ADJ_PERM: Record<string, string> = { refund: 'payments.refund', waiver: 'fees.waive', correction: 'charges.correct' };

/**
 * Waive (reduce a charge), correct (signed change to a charge) or refund (pay back a credit balance).
 * When two-person approval is on, this creates a pending adjustment instead of posting.
 */
export function requestAdjustment(db: DB, actor: StaffUser, input: { kind: 'refund' | 'waiver' | 'correction'; borrower_id: number;
  related_entry_id?: number; amount: unknown; reason: string; negative?: boolean }) {
  const perm = ADJ_PERM[input.kind];
  if (!perm) throw badRequest('Unknown adjustment type.');
  if (!actor.permissions.has(perm)) throw forbidden(perm);
  if (!input.reason?.trim()) throw badRequest('A reason is required for every financial adjustment.');
  const cents = parseCents(input.amount);
  if (cents === 0) throw badRequest('Amount must be more than $0.00.');
  return db.transaction(() => {
    if (!db.prepare('SELECT 1 FROM borrowers WHERE id = ?').get(input.borrower_id)) throw notFound('Student');
    let signed: number;
    if (input.kind === 'refund') {
      const credit = -balanceCents(db, input.borrower_id);
      if (cents > credit) throw conflict('refund_exceeds_credit', `Refunds can only return a credit balance (currently ${fmtMoney(Math.max(credit, 0))}).`,
        'Waive or correct the charge first, which creates the credit.');
      signed = cents;
    } else {
      const charge = db.prepare(`SELECT * FROM ledger_entries WHERE id = ? AND borrower_id = ? AND kind IN ('overdue','replacement','other_charge')`)
        .get(input.related_entry_id, input.borrower_id) as any;
      if (!charge) throw badRequest('Choose the charge this adjustment applies to.');
      const remaining = chargeRemaining(db, charge.id);
      if (input.kind === 'waiver' || input.negative) {
        if (cents > remaining) throw conflict('exceeds_charge', `Only ${fmtMoney(remaining)} of this charge remains.`);
        signed = -cents;
      } else signed = cents;
    }
    const twoPerson = getSetting(db, 'finance_two_person_approval', 'false') === 'true';
    if (twoPerson) {
      const r = db.prepare(`INSERT INTO pending_adjustments (borrower_id, kind, amount_cents, related_entry_id, reason, requested_by) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(input.borrower_id, input.kind, signed, input.related_entry_id ?? null, input.reason, actor.id);
      audit(db, { staffId: actor.id, action: 'finance.adjustment_requested', entityType: 'pending_adjustment', entityId: Number(r.lastInsertRowid),
                  details: { kind: input.kind, amount_cents: signed } });
      return { pending_id: Number(r.lastInsertRowid), status: 'pending_approval' };
    }
    const id = postEntry(db, { borrower_id: input.borrower_id, kind: input.kind, amount_cents: signed, related_entry_id: input.related_entry_id ?? null,
                               reason: input.reason, staff_id: actor.id });
    return { id, status: 'posted', balance_cents: balanceCents(db, input.borrower_id) };
  }).immediate();
}

export function decideAdjustment(db: DB, actor: StaffUser, pendingId: number, approve: boolean) {
  return db.transaction(() => {
    const p = db.prepare(`SELECT * FROM pending_adjustments WHERE id = ?`).get(pendingId) as any;
    if (!p) throw notFound('Pending adjustment');
    if (p.status !== 'pending') throw conflict('already_decided', `This adjustment was already ${p.status}.`);
    if (p.requested_by === actor.id) throw conflict('self_approval', 'You cannot approve your own adjustment.', 'Ask another authorized staff member.');
    let entryId: number | null = null;
    if (approve) entryId = postEntry(db, { borrower_id: p.borrower_id, kind: p.kind, amount_cents: p.amount_cents, related_entry_id: p.related_entry_id,
                                           reason: p.reason, staff_id: p.requested_by, approved_by: actor.id });
    db.prepare(`UPDATE pending_adjustments SET status = ?, decided_by = ?, decided_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), ledger_entry_id = ? WHERE id = ?`)
      .run(approve ? 'approved' : 'rejected', actor.id, entryId, pendingId);
    audit(db, { staffId: actor.id, action: approve ? 'finance.adjustment_approved' : 'finance.adjustment_rejected', entityType: 'pending_adjustment', entityId: pendingId });
    return { status: approve ? 'approved' : 'rejected', ledger_entry_id: entryId };
  }).immediate();
}
