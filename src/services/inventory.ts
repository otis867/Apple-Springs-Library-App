import type { DB } from '../db/database.js';
import { audit } from './audit.js';
import { setCopyStatus } from './copyStatus.js';
import { assignCopyOrRelease } from './holds.js';
import { asIsbn } from './circulation.js';
import { asStoreCode } from './catalog.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { shelfOf } from './shelves.js';

interface Scope { format_id?: number; genre_id?: number; shelf_id?: number; shelf_prefix?: string; comics?: boolean }

function scopeSql(scope: Scope) {
  const w = [`c.status <> 'withdrawn'`], a: unknown[] = [];
  if (scope.format_id) { w.push('e.format_id = ?'); a.push(scope.format_id); }
  if (scope.genre_id) { w.push('e.primary_genre_id = ?'); a.push(scope.genre_id); }
  if (scope.comics) w.push('f.is_comic = 1');
  if (scope.shelf_id) { w.push('c.shelf_id = ?'); a.push(scope.shelf_id); }
  if (scope.shelf_prefix) { w.push(`${shelfOf('c')} LIKE ?`); a.push(`${scope.shelf_prefix}%`); }
  return { where: w.join(' AND '), args: a };
}

export function startSession(db: DB, staffId: number, name: string, scope: Scope = {}) {
  if (!name?.trim()) throw badRequest('Give the inventory session a name, e.g. “Fall 2026 full inventory”.');
  const r = db.prepare('INSERT INTO inventory_sessions (name, scope, started_by) VALUES (?, ?, ?)').run(name.trim(), JSON.stringify(scope), staffId);
  audit(db, { staffId, action: 'inventory.started', entityType: 'inventory_session', entityId: Number(r.lastInsertRowid), details: { scope } });
  return Number(r.lastInsertRowid);
}

function openSession(db: DB, id: number) {
  const s = db.prepare('SELECT * FROM inventory_sessions WHERE id = ?').get(id) as any;
  if (!s) throw notFound('Inventory session');
  return s;
}

/** Record a scan. Duplicate scans increase scan_count but are never double counted. Idempotent per client_txn_id. */
export function recordScan(db: DB, staffId: number, sessionId: number, code: string, method: 'scan' | 'manual' = 'scan', clientTxnId?: string) {
  const s = openSession(db, sessionId);
  if (s.status !== 'open') throw conflict('session_closed', 'This inventory session is no longer open for scanning.');
  const c = String(code ?? '').trim().toUpperCase();
  if (!c) throw badRequest('Empty scan.');
  return db.transaction(() => {
    if (clientTxnId && db.prepare('SELECT 1 FROM inventory_scans WHERE client_txn_id = ?').get(clientTxnId))
      return { code: c, duplicate: true, replayed: true };
    const copy = db.prepare(`SELECT c.id, c.status, e.title FROM copies c JOIN editions e ON e.id = c.edition_id AND e.erased = 0 WHERE c.copy_code = ?`).get(c) as any;
    if (!copy && asStoreCode(c)) throw badRequest('That is the book’s store barcode, which can’t tell copies apart.', 'Scan the library label, or tick the book off in the manual checklist below.');
    if (!copy && asIsbn(c)) throw badRequest('That is the book’s ISBN, which can’t tell copies apart.', 'Scan the library label, or tick the book off in the manual checklist below.');
    const existing = db.prepare('SELECT id FROM inventory_scans WHERE session_id = ? AND scanned_code = ?').get(sessionId, c) as any;
    if (existing) {
      db.prepare('UPDATE inventory_scans SET scan_count = scan_count + 1 WHERE id = ?').run(existing.id);
      return { code: c, duplicate: true, known: !!copy, title: copy?.title };
    }
    db.prepare('INSERT INTO inventory_scans (session_id, scanned_code, copy_id, method, client_txn_id, staff_id) VALUES (?, ?, ?, ?, ?, ?)')
      .run(sessionId, c, copy?.id ?? null, method, clientTxnId ?? null, staffId);
    return { code: c, duplicate: false, known: !!copy, title: copy?.title, status: copy?.status,
             warning: !copy ? 'Unknown ID — not in the catalog.' : copy.status !== 'available' ? `Catalog says this copy is ${copy.status.replace(/_/g, ' ')}.` : undefined };
  }).immediate();
}

export function sessionProgress(db: DB, sessionId: number) {
  const s = openSession(db, sessionId);
  const { where, args } = scopeSql(JSON.parse(s.scope));
  const expected = (db.prepare(`SELECT COUNT(*) n FROM copies c JOIN editions e ON e.id = c.edition_id AND e.erased = 0 LEFT JOIN formats f ON f.id = e.format_id
      WHERE ${where} AND c.status NOT IN ('checked_out', 'lost')`).get(...args) as any).n;
  const scanned = (db.prepare('SELECT COUNT(*) n, SUM(copy_id IS NULL) unknown, SUM(scan_count - 1) dups FROM inventory_scans WHERE session_id = ?').get(sessionId) as any);
  return { session: s, expected_on_shelf: expected, scanned: scanned.n, unknown: scanned.unknown ?? 0, duplicate_scans: scanned.dups ?? 0,
           recent: db.prepare('SELECT scanned_code, copy_id IS NOT NULL known, scan_count, method FROM inventory_scans WHERE session_id = ? ORDER BY id DESC LIMIT 20').all(sessionId) };
}

/** Finish scanning and compute discrepancies. Nothing in the catalog is changed here. */
export function completeSession(db: DB, staffId: number, sessionId: number) {
  return db.transaction(() => {
    const s = openSession(db, sessionId);
    if (s.status !== 'open') throw conflict('session_closed', 'This session is already completed.');
    const { where, args } = scopeSql(JSON.parse(s.scope));
    const inScope = db.prepare(`SELECT c.id, c.copy_code, c.status FROM copies c JOIN editions e ON e.id = c.edition_id AND e.erased = 0
        LEFT JOIN formats f ON f.id = e.format_id WHERE ${where}`).all(...args) as any[];
    const scanned = new Map((db.prepare('SELECT copy_id, scanned_code FROM inventory_scans WHERE session_id = ?').all(sessionId) as any[]).map(r => [r.scanned_code, r.copy_id]));
    const scannedIds = new Set([...scanned.values()].filter(Boolean));
    const ins = db.prepare('INSERT INTO inventory_discrepancies (session_id, copy_id, scanned_code, kind, details, proposed_action) VALUES (?, ?, ?, ?, ?, ?)');
    for (const c of inScope) {
      const seen = scannedIds.has(c.id);
      if (!seen && !['checked_out', 'lost', 'missing'].includes(c.status))
        ins.run(sessionId, c.id, c.copy_code, 'not_scanned', `Expected on shelf (status ${c.status}) but not scanned`, 'mark_missing');
      if (seen && ['checked_out', 'lost', 'missing'].includes(c.status))
        ins.run(sessionId, c.id, c.copy_code, 'status_mismatch', `Scanned on shelf but catalog status is ${c.status}`,
          c.status === 'checked_out' ? 'no_change' : 'mark_available');
    }
    for (const [code, id] of scanned) if (!id) ins.run(sessionId, null, code, 'unexpected_id', 'Scanned ID does not exist in the catalog', 'no_change');
    db.prepare(`UPDATE inventory_sessions SET status = 'completed', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), expected_json = ? WHERE id = ?`)
      .run(JSON.stringify(inScope.map(c => c.copy_code)), sessionId);
    const n = (db.prepare('SELECT COUNT(*) n FROM inventory_discrepancies WHERE session_id = ?').get(sessionId) as any).n;
    audit(db, { staffId, action: 'inventory.completed', entityType: 'inventory_session', entityId: sessionId, details: { in_scope: inScope.length, discrepancies: n } });
    return { discrepancies: n };
  }).immediate();
}

export function discrepancies(db: DB, sessionId: number) {
  return db.prepare(`SELECT d.*, c.status current_status, e.title,
      (SELECT b.library_id FROM loans l JOIN borrowers b ON b.id = l.borrower_id WHERE l.copy_id = d.copy_id AND l.status = 'active') on_loan_to
      FROM inventory_discrepancies d LEFT JOIN copies c ON c.id = d.copy_id LEFT JOIN editions e ON e.id = c.edition_id
      WHERE d.session_id = ? ORDER BY d.kind, d.scanned_code`).all(sessionId);
}

/** Staff explicitly approve each correction. Never charges anyone, never touches an active loan. */
export function resolveDiscrepancy(db: DB, staffId: number, id: number, resolution: 'mark_missing' | 'mark_available' | 'no_change', reason: string) {
  if (!reason?.trim()) throw badRequest('A reason is required for each reconciliation decision.');
  return db.transaction(() => {
    const d = db.prepare('SELECT * FROM inventory_discrepancies WHERE id = ?').get(id) as any;
    if (!d) throw notFound('Discrepancy');
    if (d.resolution) throw conflict('already_resolved', 'This discrepancy was already resolved.');
    if (resolution !== 'no_change') {
      if (!d.copy_id) throw badRequest('Unknown IDs can only be resolved as “no change”. Add the book to the catalog separately if needed.');
      const c = db.prepare('SELECT status FROM copies WHERE id = ?').get(d.copy_id) as any;
      if (c.status === 'checked_out') throw conflict('on_loan', 'This copy has an active loan. Inventory cannot change it; process a return instead.');
      if (resolution === 'mark_missing') {
        if (['missing', 'lost'].includes(c.status)) throw conflict('no_change', `Copy is already ${c.status}.`);
        if (c.status === 'held_for_pickup') db.prepare(`UPDATE holds SET status = 'waiting', assigned_copy_id = NULL, ready_date = NULL, pickup_deadline = NULL WHERE assigned_copy_id = ? AND status = 'ready'`).run(d.copy_id);
        setCopyStatus(db, d.copy_id, 'missing', `Inventory #${d.session_id}: ${reason}`, staffId);
      } else {
        if (!['missing', 'lost'].includes(c.status)) throw conflict('no_change', `Copy is ${c.status}; nothing to restore.`);
        assignCopyOrRelease(db, d.copy_id, staffId, `Inventory #${d.session_id}: ${reason}`);
      }
    }
    db.prepare(`UPDATE inventory_discrepancies SET resolution = ?, resolution_reason = ?, resolved_by = ?, resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`)
      .run(resolution, reason, staffId, id);
    const open = (db.prepare('SELECT COUNT(*) n FROM inventory_discrepancies WHERE session_id = ? AND resolution IS NULL').get(d.session_id) as any).n;
    if (!open) db.prepare(`UPDATE inventory_sessions SET status = 'reconciled' WHERE id = ?`).run(d.session_id);
    audit(db, { staffId, action: 'inventory.reconciled_item', entityType: 'inventory_discrepancy', entityId: id, details: { resolution, reason, copy_id: d.copy_id } });
    return { id, resolution, remaining: open };
  }).immediate();
}

/** Manual checklist: copies in scope that are expected on the shelf and not yet counted in this session. */
export function checklist(db: DB, sessionId: number, q = '', page = 1) {
  const s = openSession(db, sessionId);
  const { where, args } = scopeSql(JSON.parse(s.scope));
  const extra = q ? `AND (c.copy_code LIKE ? OR e.title LIKE ? OR ${shelfOf('c')} LIKE ?)` : '';
  const qa = q ? [`%${q}%`, `%${q}%`, `%${q}%`] : [];
  const base = `FROM copies c JOIN editions e ON e.id = c.edition_id AND e.erased = 0 LEFT JOIN formats f ON f.id = e.format_id
    WHERE ${where} AND c.status NOT IN ('checked_out','lost') ${extra}
    AND NOT EXISTS (SELECT 1 FROM inventory_scans x WHERE x.session_id = ? AND x.copy_id = c.id)`;
  return {
    total: (db.prepare(`SELECT COUNT(*) n ${base}`).get(...args, ...qa, sessionId) as any).n,
    rows: db.prepare(`SELECT c.copy_code, e.title, ${shelfOf('c')} shelf_location, c.status ${base}
      ORDER BY ${shelfOf('c')} COLLATE NOCASE, e.title COLLATE NOCASE LIMIT 50 OFFSET ?`).all(...args, ...qa, sessionId, (Math.max(1, page) - 1) * 50),
  };
}
