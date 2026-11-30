import type { DB } from '../db/database.js';
import { AppError } from '../lib/errors.js';

/**
 * Run `fn` at most once per client transaction ID. Retries (network blips, offline queue replays)
 * get the original result back instead of applying the operation twice.
 * Rule violations are stored as 'conflict' for staff review rather than silently dropped.
 */
export function onceForClientTxn<T>(db: DB, clientTxnId: string | undefined, kind: string, payload: unknown, staffId: number,
  meta: { workstation?: string; clientTime?: string }, fn: () => T): T & { replayed?: boolean } {
  if (!clientTxnId) return fn() as any;
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(clientTxnId)) throw new AppError(400, 'invalid', 'Invalid transaction ID.');
  const prev = db.prepare('SELECT * FROM client_transactions WHERE client_txn_id = ?').get(clientTxnId) as any;
  if (prev) {
    if (prev.kind !== kind) throw new AppError(409, 'txn_reuse', 'This transaction ID was already used for a different operation.');
    const result = JSON.parse(prev.result);
    if (prev.status === 'confirmed' || prev.status === 'resolved') return { ...result, replayed: true };
    throw new AppError(409, result.code ?? 'conflict', result.message, result.action, { ...result.details, replayed: true, sync_status: prev.status });
  }
  try {
    return db.transaction(() => {
      const r = fn();
      db.prepare(`INSERT INTO client_transactions (client_txn_id, workstation, kind, payload, client_time, status, result, staff_id)
                  VALUES (?, ?, ?, ?, ?, 'confirmed', ?, ?)`)
        .run(clientTxnId, meta.workstation ?? null, kind, JSON.stringify(payload), meta.clientTime ?? null, JSON.stringify(r), staffId);
      return r;
    }).immediate() as any;
  } catch (e) {
    if (e instanceof AppError && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 403) {
      db.prepare(`INSERT OR IGNORE INTO client_transactions (client_txn_id, workstation, kind, payload, client_time, status, result, staff_id)
                  VALUES (?, ?, ?, ?, ?, 'conflict', ?, ?)`)
        .run(clientTxnId, meta.workstation ?? null, kind, JSON.stringify(payload), meta.clientTime ?? null,
             JSON.stringify({ code: e.code, message: e.message, action: e.action, details: e.details }), staffId);
    }
    throw e;
  }
}
