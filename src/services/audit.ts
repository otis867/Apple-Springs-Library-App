import type { DB } from '../db/database.js';

export interface AuditInput {
  staffId: number | null;
  action: string;
  entityType?: string;
  entityId?: string | number | null;
  details?: Record<string, unknown>;
  ip?: string | null;
}
/** Append an audit event. Never pass passwords, tokens or unnecessary student data in details. */
export function audit(db: DB, a: AuditInput): void {
  db.prepare(`INSERT INTO audit_events (occurred_at, staff_id, action, entity_type, entity_id, details, ip_address)
              VALUES (strftime('%Y-%m-%dT%H:%M:%fZ','now'), ?, ?, ?, ?, ?, ?)`)
    .run(a.staffId, a.action, a.entityType ?? null, a.entityId == null ? null : String(a.entityId),
         a.details ? JSON.stringify(a.details) : null, a.ip ?? null);
}
