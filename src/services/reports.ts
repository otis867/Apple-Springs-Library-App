import PDFDocument from 'pdfkit';
import type { DB } from '../db/database.js';
import { today, daysBetween, isValidDate, addDays } from '../lib/dates.js';
import { badRequest } from '../lib/errors.js';
import { fmtMoney } from './ledger.js';
import { feePerDayCents } from './settings.js';
import { certificateInfo } from '../tools/certs.js';
import { shelfOf } from './shelves.js';

export interface Section { heading: string; columns: { key: string; label: string }[]; rows: Record<string, unknown>[] }
export interface Report { key: string; title: string; filters: Record<string, unknown>; sections: Section[]; generated_at: string; contains_personal_data: boolean }

const cols = (...pairs: string[]) => pairs.map(p => { const [key, label] = p.split(':'); return { key, label: label ?? key }; });

function range(f: Record<string, any>, now: Date) {
  const to = f.to || today(now), from = f.from || addDays(to, -30);
  if (!isValidDate(from) || !isValidDate(to) || from > to) throw badRequest('Choose a valid start and end date (start on or before end).');
  return { from, to };
}

export const REPORTS: Record<string, { title: string; personal: boolean; run: (db: DB, f: Record<string, any>, now: Date) => Section[] }> = {
  overdue: { title: 'Overdue books', personal: true, run: (db, _f, now) => {
    const t = today(now);
    const rows = (db.prepare(`SELECT b.library_id, b.last_name || ', ' || b.first_name borrower, b.grade, e.title, c.copy_code, l.due_date, l.fee_per_day_cents,
        (SELECT COALESCE(SUM(amount_cents),0) FROM ledger_entries le WHERE le.borrower_id = b.id) balance
        FROM loans l JOIN borrowers b ON b.id = l.borrower_id JOIN copies c ON c.id = l.copy_id JOIN editions e ON e.id = c.edition_id AND e.erased = 0
        WHERE l.status = 'active' AND l.due_date < ? ORDER BY l.due_date, b.last_name`).all(t) as any[])
      .map(r => ({ ...r, days_overdue: daysBetween(r.due_date, t), accrued: fmtMoney(daysBetween(r.due_date, t) * r.fee_per_day_cents), balance: fmtMoney(r.balance) }));
    return [{ heading: `${rows.length} overdue loan(s) as of ${t}`, rows,
      columns: cols('borrower:Student', 'library_id:Library ID', 'grade:Grade', 'title:Title', 'copy_code:Copy ID', 'due_date:Due', 'days_overdue:Days overdue', 'accrued:Fee so far', 'balance:Posted balance') }];
  } },
  inventory: { title: 'Inventory and missing items', personal: false, run: (db, f) => {
    const s = (f.session_id ? db.prepare('SELECT * FROM inventory_sessions WHERE id = ?').get(f.session_id)
      : db.prepare(`SELECT * FROM inventory_sessions WHERE status <> 'open' ORDER BY id DESC LIMIT 1`).get()) as any;
    const out: Section[] = [];
    if (s) {
      const scanned = (db.prepare('SELECT COUNT(*) n FROM inventory_scans WHERE session_id = ? AND copy_id IS NOT NULL').get(s.id) as any).n;
      out.push({ heading: `Session #${s.id} “${s.name}” — ${s.status}`, columns: cols('metric:Measure', 'value:Value'), rows: [
        { metric: 'Started', value: s.started_at }, { metric: 'Completed', value: s.completed_at ?? '—' },
        { metric: 'Copies in scope', value: s.expected_json ? JSON.parse(s.expected_json).length : '—' }, { metric: 'Copies scanned', value: scanned }] });
      out.push({ heading: 'Discrepancies', columns: cols('kind:Type', 'scanned_code:Copy ID', 'title:Title', 'details:Details', 'resolution:Resolution', 'resolution_reason:Reason'),
        rows: db.prepare(`SELECT d.kind, d.scanned_code, e.title, d.details, COALESCE(d.resolution, 'needs review') resolution, d.resolution_reason
          FROM inventory_discrepancies d LEFT JOIN copies c ON c.id = d.copy_id LEFT JOIN editions e ON e.id = c.edition_id WHERE d.session_id = ? ORDER BY d.kind`).all(s.id) as any[] });
    }
    out.push({ heading: 'Copies currently missing, damaged, under repair or lost', columns: cols('copy_code:Copy ID', 'title:Title', 'status:Status', 'shelf_location:Shelf', 'updated_at:Since'),
      rows: db.prepare(`SELECT c.copy_code, e.title, c.status, ${shelfOf('c')} shelf_location, c.updated_at FROM copies c JOIN editions e ON e.id = c.edition_id AND e.erased = 0
        WHERE c.status IN ('missing','damaged','under_repair','lost') ORDER BY c.status, e.title`).all() as any[] });
    return out;
  } },
  collection: { title: 'Collection statistics', personal: false, run: (db) => {
    const q = (sql: string) => db.prepare(sql).all() as any[];
    return [
      { heading: 'Totals', columns: cols('metric:Measure', 'value:Count'), rows: [
        { metric: 'Title/edition records', value: (db.prepare('SELECT COUNT(*) n FROM editions WHERE is_archived = 0').get() as any).n },
        { metric: 'Physical copies (excluding withdrawn)', value: (db.prepare(`SELECT COUNT(*) n FROM copies WHERE status <> 'withdrawn'`).get() as any).n },
        ...q(`SELECT 'Copies: ' || replace(status, '_', ' ') metric, COUNT(*) value FROM copies GROUP BY status ORDER BY status`)] },
      { heading: 'By primary genre', columns: cols('name:Genre', 'titles:Titles', 'copies:Copies'),
        rows: q(`SELECT COALESCE(g.name, 'Not specified') name, COUNT(DISTINCT e.id) titles, COUNT(c.id) copies FROM editions e LEFT JOIN genres g ON g.id = e.primary_genre_id
                 LEFT JOIN copies c ON c.edition_id = e.id AND c.status <> 'withdrawn' WHERE e.is_archived = 0 GROUP BY 1 ORDER BY 1`) },
      { heading: 'By format', columns: cols('name:Format', 'titles:Titles', 'copies:Copies'),
        rows: q(`SELECT COALESCE(f.name, 'Not specified') name, COUNT(DISTINCT e.id) titles, COUNT(c.id) copies FROM editions e LEFT JOIN formats f ON f.id = e.format_id
                 LEFT JOIN copies c ON c.edition_id = e.id AND c.status <> 'withdrawn' WHERE e.is_archived = 0 GROUP BY 1 ORDER BY 1`) },
      { heading: 'By publication decade', columns: cols('decade:Decade', 'titles:Titles'),
        rows: q(`SELECT COALESCE((pub_year / 10 * 10) || 's', 'Unknown') decade, COUNT(*) titles FROM editions WHERE is_archived = 0 GROUP BY 1 ORDER BY 1`) },
    ];
  } },
  activity: { title: 'Checkout and return activity', personal: false, run: (db, f, now) => {
    const { from, to } = range(f, now);
    const filt = filterSql(f);
    return [
      { heading: `Daily activity ${from} to ${to}`, columns: cols('day:Date', 'checkouts:Checkouts', 'returns:Returns'),
        rows: db.prepare(`WITH d AS (SELECT checkout_date day, 1 co, 0 rt, copy_id, borrower_id FROM loans UNION ALL SELECT effective_return_date, 0, 1, copy_id, borrower_id FROM loans WHERE effective_return_date IS NOT NULL)
          SELECT day, SUM(co) checkouts, SUM(rt) returns FROM d JOIN copies c ON c.id = d.copy_id JOIN editions e ON e.id = c.edition_id AND e.erased = 0 JOIN borrowers b ON b.id = d.borrower_id
          WHERE day BETWEEN ? AND ? ${filt.sql} GROUP BY day ORDER BY day`).all(from, to, ...filt.args) as any[] },
      { heading: 'Most borrowed titles', columns: cols('title:Title', 'authors:Author', 'checkouts:Checkouts'),
        rows: db.prepare(`SELECT e.title, e.authors, COUNT(*) checkouts FROM loans l JOIN copies c ON c.id = l.copy_id JOIN editions e ON e.id = c.edition_id AND e.erased = 0 JOIN borrowers b ON b.id = l.borrower_id
          WHERE l.checkout_date BETWEEN ? AND ? ${filt.sql} GROUP BY e.id ORDER BY checkouts DESC, e.title LIMIT 25`).all(from, to, ...filt.args) as any[] },
    ];
  } },
  fees: { title: 'Fees and payments', personal: true, run: (db, f, now) => {
    const { from, to } = range(f, now);
    const money = (rows: any[], ...keys: string[]) => rows.map(r => { for (const k of keys) r[k] = fmtMoney(r[k]); return r; });
    return [
      { heading: 'Totals in period', columns: cols('kind:Type', 'entries:Entries', 'total:Total'),
        rows: money(db.prepare(`SELECT kind, COUNT(*) entries, SUM(amount_cents) total FROM ledger_entries WHERE substr(created_at,1,10) BETWEEN ? AND ? GROUP BY kind ORDER BY kind`).all(from, to) as any[], 'total') },
      { heading: 'Outstanding balances (all time)', columns: cols('borrower:Student', 'library_id:Library ID', 'balance:Balance'),
        rows: money(db.prepare(`SELECT b.last_name || ', ' || b.first_name borrower, b.library_id, SUM(le.amount_cents) balance FROM ledger_entries le JOIN borrowers b ON b.id = le.borrower_id
          GROUP BY b.id HAVING balance <> 0 ORDER BY balance DESC`).all() as any[], 'balance') },
      { heading: 'Payments, refunds, waivers and adjustments in period', columns: cols('created_at:When', 'library_id:Library ID', 'kind:Type', 'amount:Amount', 'related_entry_id:Linked to', 'reason:Reason', 'staff:Recorded by', 'approver:Approved by'),
        rows: money(db.prepare(`SELECT le.created_at, b.library_id, le.kind, le.amount_cents amount, le.related_entry_id, le.reason, a.display_name staff, ap.display_name approver
          FROM ledger_entries le JOIN borrowers b ON b.id = le.borrower_id LEFT JOIN staff_accounts a ON a.id = le.staff_id LEFT JOIN staff_accounts ap ON ap.id = le.approved_by
          WHERE le.kind IN ('payment','refund','waiver','correction') AND substr(le.created_at,1,10) BETWEEN ? AND ? ORDER BY le.id`).all(from, to) as any[], 'amount') },
    ];
  } },
  lost_damaged: { title: 'Lost and damaged books', personal: false, run: (db) => [{
    heading: 'Copies needing repair, replacement or follow-up', columns: cols('copy_code:Copy ID', 'title:Title', 'status:Status', 'replacement:Replacement cost', 'last_note:Latest note', 'last_note_at:Noted'),
    rows: (db.prepare(`SELECT c.copy_code, e.title, c.status, c.replacement_cost_cents,
        (SELECT notes FROM condition_reports r WHERE r.copy_id = c.id ORDER BY r.id DESC LIMIT 1) last_note,
        (SELECT occurred_at FROM condition_reports r WHERE r.copy_id = c.id ORDER BY r.id DESC LIMIT 1) last_note_at
        FROM copies c JOIN editions e ON e.id = c.edition_id AND e.erased = 0 WHERE c.status IN ('damaged','under_repair','lost','missing') ORDER BY c.status, e.title`).all() as any[])
      .map(r => ({ ...r, replacement: r.replacement_cost_cents == null ? 'Not recorded' : fmtMoney(r.replacement_cost_cents) })) }] },
  unused: { title: 'Books nobody reads', personal: false, run: (db, f, now) => {
    const months = Math.min(Math.max(Number(f.months) || 12, 1), 120);
    const cutoff = new Date(now); cutoff.setMonth(cutoff.getMonth() - months);
    const c = cutoff.toISOString().slice(0, 10);
    const rows = (db.prepare(`SELECT e.title, e.authors, g.name genre, fo.name format,
        COUNT(c.id) copies, group_concat(DISTINCT ${shelfOf('c')}) shelf, MIN(c.created_at) added,
        (SELECT MAX(l.checkout_date) FROM loans l JOIN copies c2 ON c2.id = l.copy_id WHERE c2.edition_id = e.id) last_borrowed,
        (SELECT COUNT(*) FROM loans l JOIN copies c2 ON c2.id = l.copy_id WHERE c2.edition_id = e.id) times_borrowed
        FROM editions e JOIN copies c ON c.edition_id = e.id AND c.status <> 'withdrawn'
        LEFT JOIN genres g ON g.id = e.primary_genre_id LEFT JOIN formats fo ON fo.id = e.format_id
        WHERE e.is_archived = 0 GROUP BY e.id
        HAVING substr(MIN(c.created_at), 1, 10) < ? AND (last_borrowed IS NULL OR last_borrowed < ?)
        ORDER BY last_borrowed IS NOT NULL, last_borrowed, e.title COLLATE NOCASE`).all(c, c) as any[])
      .map(r => ({ ...r, added: String(r.added).slice(0, 10), last_borrowed: r.last_borrowed ?? 'Never' }));
    return [{ heading: `${rows.length} title(s) not borrowed in the last ${months} month(s) (books added since ${c} are not listed yet)`,
      columns: cols('title:Title', 'authors:Author', 'genre:Genre', 'format:Format', 'copies:Copies', 'shelf:Shelf', 'added:Added', 'last_borrowed:Last borrowed', 'times_borrowed:Times borrowed'), rows }];
  } },
  out_by_grade: { title: 'Books still out (by grade)', personal: true, run: (db, f, now) => {
    const t = today(now);
    const where = [`l.status = 'active'`], args: unknown[] = [t];
    if (f.grade) { where.push('b.grade = ?'); args.push(String(f.grade)); }
    const rows = db.prepare(`SELECT COALESCE('Grade ' || b.grade, 'No grade') grp, b.last_name || ', ' || b.first_name borrower, b.library_id,
        e.title, c.copy_code, l.due_date, CASE WHEN l.due_date < ? THEN 'Overdue' ELSE '' END overdue
        FROM loans l JOIN borrowers b ON b.id = l.borrower_id JOIN copies c ON c.id = l.copy_id JOIN editions e ON e.id = c.edition_id AND e.erased = 0
        WHERE ${where.join(' AND ')} ORDER BY b.grade IS NULL, CAST(b.grade AS INTEGER), b.grade, b.last_name COLLATE NOCASE, b.first_name COLLATE NOCASE`).all(...args) as any[];
    const groups = new Map<string, any[]>();
    for (const r of rows) { if (!groups.has(r.grp)) groups.set(r.grp, []); groups.get(r.grp)!.push(r); }
    if (!groups.size) return [{ heading: 'No books are checked out.', columns: cols('borrower:Student'), rows: [] }];
    return [...groups].map(([grp, list]) => ({ heading: `${grp} — ${list.length} book(s) out`,
      columns: cols('borrower:Student', 'library_id:Library ID', 'title:Title', 'copy_code:Copy ID', 'due_date:Due', 'overdue:'), rows: list }));
  } },
  year_end: { title: 'Year-end summary', personal: false, run: (db, f, now) => {
    const t = today(now);
    // Default: the school year so far (from August 1).
    const y = Number(t.slice(0, 4)), aug = `${Number(t.slice(5, 7)) >= 8 ? y : y - 1}-08-01`;
    const { from, to } = range({ from: f.from || aug, to: f.to || t }, now);
    const one = (sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as any).n;
    const totals = [
      { metric: 'Books checked out', value: one(`SELECT COUNT(*) n FROM loans WHERE checkout_date BETWEEN ? AND ?`, from, to) },
      { metric: 'Books returned', value: one(`SELECT COUNT(*) n FROM loans WHERE effective_return_date BETWEEN ? AND ?`, from, to) },
      { metric: 'Different students and staff who borrowed', value: one(`SELECT COUNT(DISTINCT borrower_id) n FROM loans WHERE checkout_date BETWEEN ? AND ?`, from, to) },
      { metric: 'Different titles borrowed', value: one(`SELECT COUNT(DISTINCT c.edition_id) n FROM loans l JOIN copies c ON c.id = l.copy_id WHERE l.checkout_date BETWEEN ? AND ?`, from, to) },
      { metric: 'Copies added to the library', value: one(`SELECT COUNT(*) n FROM copies WHERE substr(created_at, 1, 10) BETWEEN ? AND ?`, from, to) },
      { metric: 'Copies withdrawn, lost or missing', value: one(`SELECT COUNT(*) n FROM copies WHERE status IN ('withdrawn', 'lost', 'missing') AND substr(updated_at, 1, 10) BETWEEN ? AND ?`, from, to) },
      { metric: 'Books still checked out today', value: one(`SELECT COUNT(*) n FROM loans WHERE status = 'active'`) },
      { metric: 'Copies in the collection today', value: one(`SELECT COUNT(*) n FROM copies WHERE status NOT IN ('withdrawn', 'lost')`) },
    ];
    const top = db.prepare(`SELECT e.title, e.authors, COUNT(*) checkouts FROM loans l JOIN copies c ON c.id = l.copy_id JOIN editions e ON e.id = c.edition_id AND e.erased = 0
        WHERE l.checkout_date BETWEEN ? AND ? GROUP BY e.id ORDER BY checkouts DESC, e.title COLLATE NOCASE LIMIT 20`).all(from, to) as any[];
    const byGenre = db.prepare(`SELECT COALESCE(g.name, '(no genre)') genre, COUNT(*) checkouts FROM loans l JOIN copies c ON c.id = l.copy_id JOIN editions e ON e.id = c.edition_id AND e.erased = 0
        LEFT JOIN genres g ON g.id = e.primary_genre_id WHERE l.checkout_date BETWEEN ? AND ? GROUP BY genre ORDER BY checkouts DESC`).all(from, to) as any[];
    const byGrade = db.prepare(`SELECT COALESCE(b.grade, '(none)') grade, COUNT(*) checkouts, COUNT(DISTINCT l.borrower_id) borrowers FROM loans l JOIN borrowers b ON b.id = l.borrower_id
        WHERE l.checkout_date BETWEEN ? AND ? GROUP BY grade ORDER BY grade`).all(from, to) as any[];
    return [
      { heading: `${from} to ${to}`, columns: cols('metric:Measure', 'value:Number'), rows: totals },
      { heading: 'Most borrowed titles', columns: cols('title:Title', 'authors:Author', 'checkouts:Checkouts'), rows: top },
      { heading: 'Checkouts by genre', columns: cols('genre:Genre', 'checkouts:Checkouts'), rows: byGenre },
      { heading: 'Checkouts by grade', columns: cols('grade:Grade', 'checkouts:Checkouts', 'borrowers:Different students'), rows: byGrade },
    ];
  } },
  custom: { title: 'Custom date-range circulation', personal: false, run: (db, f, now) => {
    const { from, to } = range(f, now);
    const filt = filterSql(f);
    return [{ heading: `Loans started ${from} to ${to}`, columns: cols('checkout_date:Checked out', 'title:Title', 'copy_code:Copy ID', 'genre:Genre', 'format:Format', 'category:Student category', 'status:Loan status', 'due_date:Due', 'effective_return_date:Returned'),
      rows: db.prepare(`SELECT l.checkout_date, e.title, c.copy_code, g.name genre, fo.name format, bc.name category, l.status, l.due_date, l.effective_return_date
        FROM loans l JOIN copies c ON c.id = l.copy_id JOIN editions e ON e.id = c.edition_id AND e.erased = 0 JOIN borrowers b ON b.id = l.borrower_id JOIN borrower_categories bc ON bc.id = b.category_id
        LEFT JOIN genres g ON g.id = e.primary_genre_id LEFT JOIN formats fo ON fo.id = e.format_id
        WHERE l.checkout_date BETWEEN ? AND ? ${filt.sql} ORDER BY l.checkout_date, l.id LIMIT 5000`).all(from, to, ...filt.args) as any[] }];
  } },
};

function filterSql(f: Record<string, any>) {
  const parts: string[] = [], args: unknown[] = [];
  if (f.genre_id) { parts.push('AND e.primary_genre_id = ?'); args.push(Number(f.genre_id)); }
  if (f.format_id) { parts.push('AND e.format_id = ?'); args.push(Number(f.format_id)); }
  if (f.category_id) { parts.push('AND b.category_id = ?'); args.push(Number(f.category_id)); }
  return { sql: parts.join(' '), args };
}

export function runReport(db: DB, key: string, filters: Record<string, any>, now = new Date()): Report {
  if (key === 'out_by_homeroom') key = 'out_by_grade';            // old saved links (homerooms are no longer kept)
  const r = REPORTS[key];
  if (!r) throw badRequest('Unknown report.');
  const clean = Object.fromEntries(Object.entries(filters).filter(([k, v]) => ['from', 'to', 'genre_id', 'format_id', 'category_id', 'session_id', 'months', 'grade'].includes(k) && v !== '' && v != null));
  return { key, title: r.title, filters: clean, sections: r.run(db, clean, now), generated_at: new Date().toISOString(), contains_personal_data: r.personal };
}

const csvCell = (v: unknown) => {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;              // spreadsheet formula-injection guard
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function reportCsv(r: Report): string {
  const lines = [csvCell(r.title), `Generated,${csvCell(r.generated_at)}`, `Filters,${csvCell(JSON.stringify(r.filters))}`, ''];
  for (const s of r.sections) {
    lines.push(csvCell(s.heading), s.columns.map(c => csvCell(c.label)).join(','));
    for (const row of s.rows) lines.push(s.columns.map(c => csvCell(row[c.key])).join(','));
    lines.push('');
  }
  return lines.join('\r\n');
}

// ----------------------------------------------------------------- dashboard

export function dashboard(db: DB, now = new Date()) {
  const t = today(now);
  const one = (sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as any).n;
  const soon = addDays(t, 2);
  const lastBackup = db.prepare(`SELECT * FROM backups ORDER BY id DESC LIMIT 1`).get() as any;
  const lastGood = db.prepare(`SELECT created_at FROM backups WHERE status = 'created' ORDER BY id DESC LIMIT 1`).get() as any;
  const attention: { level: 'warning' | 'info' | 'error'; text: string; link?: string }[] = [];
  const expiring = one(`SELECT COUNT(*) n FROM holds WHERE status = 'ready' AND pickup_deadline BETWEEN ? AND ?`, t, soon);
  if (expiring) attention.push({ level: 'warning', text: `${expiring} hold(s) on the pickup shelf expire within 2 days`, link: '#/holds' });
  const damaged = one(`SELECT COUNT(*) n FROM copies WHERE status IN ('damaged','under_repair')`);
  if (damaged) attention.push({ level: 'info', text: `${damaged} damaged / under-repair copies need attention`, link: '#/reports/lost_damaged' });
  if (!lastGood) attention.push({ level: 'error', text: 'No successful backup has been made yet', link: '#/backups' });
  else if (Date.now() - new Date(lastGood.created_at).getTime() > 48 * 3600_000) attention.push({ level: 'error', text: 'Last successful backup is more than 2 days old', link: '#/backups' });
  if (lastBackup?.status === 'failed') attention.push({ level: 'error', text: 'The most recent backup FAILED', link: '#/backups' });
  if (lastBackup?.status === 'created' && !lastBackup.verified) attention.push({ level: 'error', text: 'The most recent backup did not pass verification', link: '#/backups' });
  const conflicts = one(`SELECT COUNT(*) n FROM client_transactions WHERE status = 'conflict'`);
  if (conflicts) attention.push({ level: 'warning', text: `${conflicts} offline/retried transaction(s) need review`, link: '#/sync' });
  const pendingAdj = one(`SELECT COUNT(*) n FROM pending_adjustments WHERE status = 'pending'`);
  if (pendingAdj) attention.push({ level: 'info', text: `${pendingAdj} financial adjustment(s) await approval`, link: '#/finance' });
  const reminders = one(`SELECT COUNT(*) n FROM reminders WHERE status = 'queued'`);
  if (reminders) attention.push({ level: 'info', text: `${reminders} overdue reminder(s) await review`, link: '#/reminders' });
  const cert = certificateInfo(process.env.TLS_CERT_FILE);
  if (cert && 'days_left' in cert && cert.days_left! < 30) attention.push({ level: cert.days_left! < 7 ? 'error' : 'warning', text: `The HTTPS certificate expires in ${cert.days_left} day(s). Run “npm run make-cert” on the host.`, link: '#/status' });
  const failedMsgs = one(`SELECT COUNT(*) n FROM message_deliveries WHERE status = 'failed' AND reviewed_at IS NULL`);
  if (failedMsgs) attention.push({ level: 'warning', text: `${failedMsgs} reminder message(s) failed to send`, link: '#/reminders' });
  const admin = one(`SELECT COUNT(*) n FROM staff_accounts WHERE must_change_pw = 1 AND is_active = 1`);
  if (admin) attention.push({ level: 'info', text: `${admin} staff account(s) still have a temporary password` });

  return {
    stats: {
      copies_total: one(`SELECT COUNT(*) n FROM copies WHERE status <> 'withdrawn'`),
      editions_total: one(`SELECT COUNT(*) n FROM editions WHERE is_archived = 0`),
      copies_available: one(`SELECT COUNT(*) n FROM copies WHERE status = 'available'`),
      copies_checked_out: one(`SELECT COUNT(*) n FROM copies WHERE status = 'checked_out'`),
      loans_overdue: one(`SELECT COUNT(*) n FROM loans WHERE status = 'active' AND due_date < ?`, t),
      fines_outstanding_cents: (db.prepare(`SELECT COALESCE(SUM(b), 0) n FROM (SELECT SUM(amount_cents) b FROM ledger_entries GROUP BY borrower_id HAVING b > 0)`).get() as any).n,
      holds_ready: one(`SELECT COUNT(*) n FROM holds WHERE status = 'ready'`),
      inventory_discrepancies: one(`SELECT COUNT(*) n FROM inventory_discrepancies WHERE resolution IS NULL`),
    },
    attention,
    recent: db.prepare(`SELECT a.occurred_at, a.action, a.entity_type, a.entity_id, s.display_name staff FROM audit_events a LEFT JOIN staff_accounts s ON s.id = a.staff_id
      WHERE a.action IN ('loan.checkout','loan.return','loan.renewed','edition.created','copies.added','hold.placed','hold.ready','copy.declared_lost','copy.damage_reported')
      ORDER BY a.id DESC LIMIT 15`).all(),
  };
}

// ----------------------------------------------------------------- reminders (manual workflow; no messaging integration yet)

export function prepareReminders(db: DB, _staffId: number | null, now = new Date()) {
  const t = today(now);
  const minDays = Number(db.prepare(`SELECT value FROM settings WHERE key = 'reminder_days_overdue'`).pluck().get() ?? 3);
  const tpl = String(db.prepare(`SELECT value FROM settings WHERE key = 'reminder_template'`).pluck().get());
  const loans = db.prepare(`SELECT l.id, l.borrower_id, l.due_date, b.first_name, e.title, c.copy_code FROM loans l JOIN borrowers b ON b.id = l.borrower_id
      JOIN copies c ON c.id = l.copy_id JOIN editions e ON e.id = c.edition_id AND e.erased = 0
      WHERE l.status = 'active' AND l.due_date <= ? AND b.status = 'active'`).all(addDays(t, -minDays)) as any[];
  const ins = db.prepare(`INSERT OR IGNORE INTO reminders (loan_id, borrower_id, message, prepared_for) VALUES (?, ?, ?, ?)`);
  let n = 0;
  db.transaction(() => {
    for (const l of loans) n += ins.run(l.id, l.borrower_id, tpl.replace('{first_name}', l.first_name).replace('{title}', l.title).replace('{copy_id}', l.copy_code).replace('{due_date}', l.due_date), t).changes;
  })();
  return { prepared: n, fee_per_day_cents: feePerDayCents(db) };
}

export function reminderQueue(db: DB) {
  return db.prepare(`SELECT r.*, l.status loan_status, l.due_date, b.library_id, b.first_name, b.last_name, b.grade, b.student_email IS NOT NULL has_contact
      FROM reminders r JOIN loans l ON l.id = r.loan_id JOIN borrowers b ON b.id = r.borrower_id
      WHERE r.status IN ('queued','approved') ORDER BY r.id`).all();
}

/** Decide a reminder. Loan status is rechecked immediately; stale reminders are cancelled, never delivered. */
export function decideReminder(db: DB, staffId: number, id: number, decision: 'approve' | 'suppress' | 'cancel' | 'handled_manually' | 'edit', message?: string) {
  if (!['approve', 'suppress', 'cancel', 'handled_manually', 'edit'].includes(decision)) throw badRequest('Unknown decision.');
  if (decision === 'edit' && !message?.trim()) throw badRequest('Enter the reminder message.');
  return db.transaction(() => {
    const r = db.prepare(`SELECT r.*, l.status loan_status FROM reminders r JOIN loans l ON l.id = r.loan_id WHERE r.id = ?`).get(id) as any;
    if (!r) throw badRequest('Reminder not found.');
    if (!['queued', 'approved'].includes(r.status)) throw badRequest(`This reminder is already ${r.status}.`);
    let status: string = { approve: 'approved', suppress: 'suppressed', cancel: 'cancelled', handled_manually: 'handled_manually', edit: r.status }[decision]!;
    let note: string | null = null;
    if (r.loan_status !== 'active' && (decision === 'approve' || decision === 'handled_manually')) { status = 'cancelled'; note = 'Loan no longer active — reminder cancelled automatically'; }
    db.prepare(`UPDATE reminders SET status = ?, message = COALESCE(?, message), decided_by = ?, decided_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), notes = ? WHERE id = ?`)
      .run(status, message?.trim() || null, staffId, note, id);
    db.prepare(`INSERT INTO audit_events (staff_id, action, entity_type, entity_id, details) VALUES (?, 'reminder.decided', 'reminder', ?, ?)`)
      .run(staffId, String(id), JSON.stringify({ status }));
    return { id, status, note };
  }).immediate();
}

/** Print-friendly PDF of any report, with the filters shown on the first page. Landscape; long tables flow across pages. */
export function reportPdf(r: Report, schoolName: string): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'LETTER', layout: 'landscape', margin: 36, info: { Title: r.title, Author: schoolName } });
  const chunks: Buffer[] = [];
  doc.on('data', c => chunks.push(c));
  const done = new Promise<Buffer>(res => doc.on('end', () => res(Buffer.concat(chunks))));
  const width = 720, bottom = 612 - 36;
  doc.font('Helvetica-Bold').fontSize(16).text(`${schoolName} — ${r.title}`);
  doc.font('Helvetica').fontSize(9).fillColor('#444')
    .text(`Generated ${new Date(r.generated_at).toLocaleString('en-US')} · Filters: ${Object.entries(r.filters).map(([k, v]) => `${k}=${v}`).join(', ') || 'none'}`)
    .text(r.contains_personal_data ? 'CONFIDENTIAL — contains student information. Store and dispose of securely.' : '').fillColor('black').moveDown(0.5);
  for (const s of r.sections) {
    if (doc.y > bottom - 60) doc.addPage();
    doc.font('Helvetica-Bold').fontSize(11).text(s.heading).moveDown(0.2);
    const colW = width / Math.max(1, s.columns.length);
    const drawRow = (vals: string[], bold: boolean) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8);
      const h = Math.max(...vals.map(v => doc.heightOfString(v, { width: colW - 4 }))) + 4;
      if (doc.y + h > bottom) { doc.addPage(); if (!bold) drawRow(s.columns.map(c => c.label), true); }
      const y = doc.y;
      vals.forEach((v, i) => doc.text(v, 36 + i * colW, y + 2, { width: colW - 4 }));
      doc.moveTo(36, y + h).lineTo(36 + width, y + h).strokeColor('#ccc').stroke();
      doc.x = 36; doc.y = y + h;
    };
    drawRow(s.columns.map(c => c.label), true);
    if (!s.rows.length) doc.font('Helvetica-Oblique').fontSize(8).text('No records for these filters.');
    for (const row of s.rows) drawRow(s.columns.map(c => row[c.key] == null ? '' : String(row[c.key])), false);
    doc.moveDown(0.8);
  }
  doc.end();
  return done;
}
