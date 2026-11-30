import crypto from 'crypto';
import { parse } from 'csv-parse/sync';
import { readSheet } from 'read-excel-file/node';
import type { DB } from '../db/database.js';
import { audit } from './audit.js';
import { createBorrower, cleanUsername, studentCategoryId } from './borrowers.js';
import { addCopies, createEdition, findDuplicateCandidates, normalizeIsbn } from './catalog.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';

export interface UploadedTable { file_name?: string; csv?: string; xlsx_base64?: string }

/**
 * Read an uploaded CSV or Excel (.xlsx, first sheet) file into header-keyed rows.
 * Headers are mapped through `aliases`; unknown columns are kept with a "?" prefix and ignored.
 */
export async function readTable(input: UploadedTable, aliases: Record<string, string>): Promise<{ records: Record<string, string>[]; sha: string }> {
  const map = (h: unknown) => aliases[String(h ?? '').trim().toLowerCase()] ?? `?${h}`;
  if (input.xlsx_base64) {
    const buf = Buffer.from(input.xlsx_base64, 'base64');
    if (buf.length > 5_000_000) throw badRequest('File is too large (5 MB maximum).');
    if (buf.subarray(0, 2).toString() !== 'PK') throw badRequest('That file is not a valid .xlsx workbook.', 'Save it from Excel as “Excel Workbook (.xlsx)” or as “CSV UTF-8”.');
    let rows: unknown[][];
    try { rows = await readSheet(buf) as unknown[][]; }
    catch (e: any) { throw badRequest(`Could not read the Excel file: ${e.message}`, 'Save it as “CSV UTF-8” and try again.'); }
    if (rows.length < 2) throw badRequest('No data rows found.');
    const headers = rows[0].map(map);
    const cell = (v: unknown) => v == null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).trim();
    const records = rows.slice(1).filter(r => r.some(v => cell(v) !== ''))
      .map(r => Object.fromEntries(headers.map((h, i) => [h, cell(r[i])])));
    return { records, sha: crypto.createHash('sha256').update(buf).digest('hex') };
  }
  const csvText = input.csv ?? '';
  if (!csvText.trim()) throw badRequest('The file is empty.');
  if (csvText.length > 5_000_000) throw badRequest('File is too large (5 MB maximum).');
  let records: Record<string, string>[];
  try { records = parse(csvText, { columns: (h: string[]) => h.map(map), skip_empty_lines: true, trim: true, bom: true, relax_column_count: true }); }
  catch (e: any) { throw badRequest(`Could not read the CSV file: ${e.message}`, 'Save the spreadsheet as “CSV UTF-8” and try again.'); }
  return { records, sha: crypto.createHash('sha256').update(csvText).digest('hex') };
}

/** Warn if this exact file was already committed (protects against double imports after an interruption). */
function priorCommit(db: DB, kind: string, sha: string) {
  return db.prepare(`SELECT id, committed_at FROM import_jobs WHERE kind = ? AND file_sha256 = ? AND status = 'committed' ORDER BY id DESC LIMIT 1`).get(kind, sha) as { id: number; committed_at: string } | undefined;
}

const HEADER_ALIASES: Record<string, string> = {
  'student id': 'school_id', 'school id': 'school_id', 'id': 'school_id', 'studentid': 'school_id', 'school_id': 'school_id',
  'first name': 'first_name', 'first': 'first_name', 'first_name': 'first_name', 'firstname': 'first_name',
  'last name': 'last_name', 'last': 'last_name', 'last_name': 'last_name', 'lastname': 'last_name',
  // (Homeroom, parent/guardian contacts and text-message consent are not kept; such columns are ignored.)
  'grade': 'grade', 'email': 'student_email',
  'student email': 'student_email', 'school email': 'student_email', 'student_email': 'student_email', 'google email': 'student_email',
  'username': 'student_username', 'user name': 'student_username', 'login': 'student_username', 'student username': 'student_username',
};
const FIELDS = ['first_name', 'last_name', 'grade', 'student_email', 'student_username'] as const;

export interface PreviewRow {
  row: number; action: 'add' | 'update' | 'unchanged' | 'skip' | 'error' | 'flag';
  school_id?: string; first_name?: string; last_name?: string; changes?: Record<string, { from: unknown; to: unknown }>;
  messages: string[]; borrower_id?: number; data?: Record<string, unknown>;
}

/** Parse a roster CSV and build a preview. Nothing is written except the import job record. */
export async function previewBorrowerImport(db: DB, staffId: number, input: UploadedTable) {
  const { records, sha } = await readTable(input, HEADER_ALIASES);
  const fileName = input.file_name;
  if (!records.length) throw badRequest('No data rows found.');
  const cols = Object.keys(records[0]);
  for (const req of ['school_id', 'first_name', 'last_name']) if (!cols.includes(req))
    throw badRequest(`Missing required column: ${req.replace('_', ' ')}.`, 'Required columns: Student ID, First Name, Last Name. Optional: Grade, School Email (used for reminders and Google sign-in), Username.');
  const seen = new Map<string, number>();
  const seenNames = new Map<string, number>();
  const rows: PreviewRow[] = records.map((r, i) => {
    const row: PreviewRow = { row: i + 2, action: 'add', school_id: r.school_id, first_name: r.first_name, last_name: r.last_name, messages: [] };
    if (!r.school_id) { row.action = 'error'; row.messages.push('Missing student ID.'); return row; }
    if (!/^[A-Za-z0-9-]{1,30}$/.test(r.school_id)) { row.action = 'error'; row.messages.push('Student ID has unexpected characters.'); return row; }
    if (!r.first_name || !r.last_name) { row.action = 'error'; row.messages.push('First and last name are required.'); return row; }
    if (r.student_email) {
      r.student_email = r.student_email.toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(r.student_email)) { row.action = 'error'; row.messages.push('Invalid student email.'); return row; }
      if (db.prepare('SELECT 1 FROM borrowers WHERE student_email = ? COLLATE NOCASE AND (school_id IS NULL OR school_id <> ?)').get(r.student_email, r.school_id)) { row.action = 'error'; row.messages.push('Another student already has this student email.'); return row; }
    }
    if (r.student_username) {
      try { r.student_username = cleanUsername(r.student_username) ?? ''; } catch (e: any) { row.action = 'error'; row.messages.push(e.message); return row; }
      if (db.prepare('SELECT 1 FROM borrowers WHERE student_username = ? COLLATE NOCASE AND (school_id IS NULL OR school_id <> ?)').get(r.student_username, r.school_id)) { row.action = 'error'; row.messages.push(`Username “${r.student_username}” is already taken.`); return row; }
      if (seenNames.has(r.student_username)) { row.action = 'error'; row.messages.push(`Username “${r.student_username}” also appears on row ${seenNames.get(r.student_username)}.`); return row; }
      seenNames.set(r.student_username, row.row);
    }
    if (seen.has(r.school_id)) { row.action = 'error'; row.messages.push(`Student ID also appears on row ${seen.get(r.school_id)}.`); return row; }
    seen.set(r.school_id, row.row);
    const catId = studentCategoryId(db);                    // everyone on a class list is a student
    const data: Record<string, unknown> = { school_id: r.school_id, category_id: catId };
    for (const f of FIELDS) if (f in r) data[f] = r[f] || null;
    row.data = data;
    const existing = db.prepare('SELECT * FROM borrowers WHERE school_id = ?').get(r.school_id) as any;
    if (existing) {
      row.borrower_id = existing.id;
      const changes: PreviewRow['changes'] = {};
      for (const f of FIELDS) {
        if (f in data && (data[f] ?? null) !== (existing[f] ?? null)) changes[f] = { from: existing[f], to: data[f] };
      }
      if (existing.status === 'archived') {
        row.action = 'flag';
        row.messages.push('Matches an ARCHIVED student. It will not be reactivated by import — restore it manually after verifying.');
      } else if (Object.keys(changes).length) {
        row.action = 'update'; row.changes = changes;
        if (changes.first_name || changes.last_name) row.messages.push('Name differs from the existing record — please confirm this is the same student.');
      } else row.action = 'unchanged';
    } else {
      // Same name but different/no school ID: never merge on name alone.
      const sameName = db.prepare('SELECT library_id FROM borrowers WHERE lower(first_name) = lower(?) AND lower(last_name) = lower(?)').all(r.first_name, r.last_name) as any[];
      if (sameName.length) {
        row.action = 'flag';
        row.messages.push(`A student with the same name exists (${sameName.map(s => s.library_id).join(', ')}) with a different student ID. Review before adding.`);
      }
    }
    return row;
  });
  const summary = summarize(rows);
  const prior = priorCommit(db, 'borrowers', sha);
  const r = db.prepare(`INSERT INTO import_jobs (kind, file_name, file_sha256, preview_json, summary_json, staff_id) VALUES ('borrowers', ?, ?, ?, ?, ?)`)
    .run(fileName ?? 'roster', sha, JSON.stringify(rows), JSON.stringify(summary), staffId);
  audit(db, { staffId, action: 'import.previewed', entityType: 'import_job', entityId: Number(r.lastInsertRowid), details: { kind: 'borrowers', file_sha256: sha, summary } });
  return { job_id: Number(r.lastInsertRowid), summary, rows, already_imported: prior ?? null };
}

function summarize(rows: PreviewRow[]) {
  const s: Record<string, number> = { add: 0, update: 0, unchanged: 0, skip: 0, error: 0, flag: 0 };
  rows.forEach(r => s[r.action]++);
  return s;
}

/**
 * Apply an approved preview. `approved_flags` lists flagged rows staff have reviewed and want ADDED as new
 * borrowers. Rows whose database state changed since preview are skipped. A job can be committed only once.
 */
export function commitBorrowerImport(db: DB, staffId: number, jobId: number, opts: { apply_updates: boolean; approved_flags?: number[] }) {
  return db.transaction(() => {
    const job = db.prepare('SELECT * FROM import_jobs WHERE id = ?').get(jobId) as any;
    if (!job || job.kind !== 'borrowers') throw notFound('Import job');
    if (job.status !== 'preview') throw conflict('already_processed', `This import was already ${job.status}.`, 'Start a new import if needed.');
    const rows: PreviewRow[] = JSON.parse(job.preview_json);
    const approved = new Set(opts.approved_flags ?? []);
    const result = { added: 0, updated: 0, skipped: 0, errors: 0, flagged_left: 0, stale: 0 };
    for (const row of rows) {
      if (row.action === 'error') { result.errors++; continue; }
      if (row.action === 'unchanged') { result.skipped++; continue; }
      if (row.action === 'flag' && !(approved.has(row.row) && !row.borrower_id)) { result.flagged_left++; continue; }
      const existing = db.prepare('SELECT * FROM borrowers WHERE school_id = ?').get(row.school_id) as any;
      if (row.action === 'add' || row.action === 'flag') {
        if (existing) { result.stale++; continue; }
        createBorrower(db, staffId, row.data as any, 'borrower.imported');
        result.added++;
      } else if (row.action === 'update') {
        if (!opts.apply_updates) { result.skipped++; continue; }
        if (!existing || existing.id !== row.borrower_id || existing.status !== 'active') { result.stale++; continue; }
        const cur = (f: string) => existing[f] ?? null;
        const stale = Object.entries(row.changes!).some(([f, c]) => cur(f) !== (c.from ?? null));
        if (stale) { result.stale++; continue; }
        const sets = Object.keys(row.changes!);
        const assign = sets.map(s => `${s} = ?`), vals: unknown[] = sets.map(s => row.changes![s].to);
        db.prepare(`UPDATE borrowers SET ${assign.join(', ')}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`).run(...vals, existing.id);
        const setsAll = Object.keys(row.changes!);
        audit(db, { staffId, action: 'borrower.import_updated', entityType: 'borrower', entityId: existing.library_id, details: { fields: setsAll, import_job: jobId } });
        result.updated++;
      }
    }
    db.prepare(`UPDATE import_jobs SET status = 'committed', committed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), summary_json = ? WHERE id = ?`)
      .run(JSON.stringify({ preview: JSON.parse(job.summary_json), result }), jobId);
    audit(db, { staffId, action: 'import.committed', entityType: 'import_job', entityId: jobId, details: result });
    return result;
  }).immediate();
}

export function cancelImport(db: DB, staffId: number, jobId: number) {
  const r = db.prepare(`UPDATE import_jobs SET status = 'cancelled' WHERE id = ? AND status = 'preview'`).run(jobId);
  if (!r.changes) throw conflict('already_processed', 'This import is not awaiting review.');
  audit(db, { staffId, action: 'import.cancelled', entityType: 'import_job', entityId: jobId });
}

// ------------------------------------------------------------------ catalog import

const CATALOG_ALIASES: Record<string, string> = {
  'title': 'title', 'subtitle': 'subtitle', 'author': 'authors', 'authors': 'authors', 'author(s)': 'authors', 'isbn': 'isbn',
  'publisher': 'publisher', 'year': 'pub_year', 'publication year': 'pub_year', 'pub_year': 'pub_year', 'edition': 'edition_info',
  'format': 'format', 'genre': 'genre', 'primary genre': 'genre', 'additional genres': 'genres', 'tags': 'tags', 'series': 'series',
  'series number': 'series_order', 'series order': 'series_order', 'language': 'language', 'reading level': 'reading_level',
  'age range': 'age_range', 'description': 'description', 'copies': 'copies', 'shelf': 'shelf_location', 'shelf location': 'shelf_location',
  'replacement cost': 'replacement_cost', 'staff notes': 'staff_notes',
};

export interface CatalogPreviewRow {
  row: number; action: 'add' | 'add_copies' | 'flag' | 'error' | 'skip'; title?: string; isbn?: string | null; copies: number;
  messages: string[]; edition_id?: number; candidates?: { id: number; title: string; reasons: string[] }[]; data?: Record<string, unknown>;
}

/**
 * Catalog import preview. Imports only ADD editions and copies; existing edition metadata is never overwritten.
 * Same-ISBN rows add copies to the existing edition; likely duplicates without matching ISBN are flagged for review.
 */
export async function previewCatalogImport(db: DB, staffId: number, input: UploadedTable) {
  const { records, sha } = await readTable(input, CATALOG_ALIASES);
  if (!records.length) throw badRequest('No data rows found.');
  if (!Object.keys(records[0]).includes('title')) throw badRequest('Missing required column: Title.',
    'Columns: Title (required), Author, ISBN, Publisher, Year, Edition, Format, Genre, Additional genres, Tags, Series, Series number, Language, Reading level, Age range, Description, Copies, Shelf location, Replacement cost.');
  const byName = (table: string) => new Map((db.prepare(`SELECT id, name FROM ${table} WHERE is_active = 1`).all() as any[]).map(r => [r.name.toLowerCase(), r.id]));
  const formats = byName('formats'), genres = byName('genres');
  const seenIsbn = new Map<string, number>(), seenKey = new Map<string, number>();
  const rows: CatalogPreviewRow[] = records.map((r, i) => {
    const row: CatalogPreviewRow = { row: i + 2, action: 'add', title: r.title, copies: 0, messages: [] };
    const err = (m: string) => { row.action = 'error'; row.messages.push(m); return row; };
    if (!r.title) return err('Title is required.');
    let isbn: string | null = null;
    try { isbn = normalizeIsbn(r.isbn); } catch { return err(`Invalid ISBN “${r.isbn}”.`); }
    row.isbn = isbn;
    if (r.pub_year && !/^\d{4}$/.test(r.pub_year)) return err('Year must be 4 digits (or blank).');
    const copies = r.copies === undefined || r.copies === '' ? 1 : Number(r.copies);
    if (!Number.isInteger(copies) || copies < 0 || copies > 200) return err('Copies must be a whole number from 0 to 200.');
    row.copies = copies;
    if (r.replacement_cost && !/^\$?\d{1,5}(\.\d{1,2})?$/.test(r.replacement_cost)) return err('Replacement cost must be a dollar amount.');
    if (r.series_order && !Number.isFinite(Number(r.series_order))) return err('Series number must be a number (or blank if unknown).');
    const format_id = r.format ? formats.get(r.format.toLowerCase()) : null;
    if (r.format && !format_id) return err(`Unknown format “${r.format}”. Add it in Settings first, or fix the spelling.`);
    const primary_genre_id = r.genre ? genres.get(r.genre.toLowerCase()) : null;
    if (r.genre && !primary_genre_id) return err(`Unknown genre “${r.genre}”. Add it in Settings first, or fix the spelling.`);
    const genre_ids: number[] = [];
    for (const g of (r.genres ?? '').split(/[;,]/).map(x => x.trim()).filter(Boolean)) {
      const id = genres.get(g.toLowerCase()); if (!id) return err(`Unknown genre “${g}”.`); genre_ids.push(id);
    }
    row.data = {
      title: r.title, subtitle: r.subtitle, authors: r.authors, isbn, publisher: r.publisher, pub_year: r.pub_year || null, edition_info: r.edition_info,
      format_id, primary_genre_id, genre_ids, language: r.language, reading_level: r.reading_level, age_range: r.age_range,
      description: r.description, staff_notes: r.staff_notes, tags: (r.tags ?? '').split(/[;,]/).map(t => t.trim()).filter(Boolean),
      series: r.series ? [{ name: r.series, order: r.series_order || null }] : [],
      copy_opts: { shelf_location: r.shelf_location, replacement_cost: r.replacement_cost?.replace('$', '') || null },
    };
    if (isbn && seenIsbn.has(isbn)) return err(`Same ISBN as row ${seenIsbn.get(isbn)} — put the total in one row’s Copies column.`);
    if (isbn) seenIsbn.set(isbn, row.row);
    const key = `${r.title}|${r.authors ?? ''}`.toLowerCase().replace(/[^a-z0-9|]+/g, ' ').trim();
    if (!isbn && seenKey.has(key)) return err(`Same title and author as row ${seenKey.get(key)} — put the total in one row’s Copies column.`);
    seenKey.set(key, row.row);
    const cands = findDuplicateCandidates(db, row.data as any);
    const sameIsbn = cands.find(c => isbn && c.isbn === isbn);
    if (sameIsbn) {
      row.edition_id = sameIsbn.id;
      if (!copies) { row.action = 'skip'; row.messages.push('Already in the catalog; no copies to add.'); }
      else { row.action = 'add_copies'; row.messages.push(`Same ISBN as existing “${sameIsbn.title}” — ${copies} new copy ID(s) will be added. Its details are not changed.`); }
    } else if (cands.length) {
      row.action = 'flag'; row.candidates = cands.map(c => ({ id: c.id, title: c.title, reasons: c.reasons }));
      row.messages.push('Possible duplicate of an existing edition. Tick to add as a separate edition, or leave unticked to skip.');
    }
    return row;
  });
  const summary: Record<string, number> = { add: 0, add_copies: 0, flag: 0, error: 0, skip: 0 };
  rows.forEach(r => summary[r.action]++);
  const prior = priorCommit(db, 'catalog', sha);
  const r = db.prepare(`INSERT INTO import_jobs (kind, file_name, file_sha256, preview_json, summary_json, staff_id) VALUES ('catalog', ?, ?, ?, ?, ?)`)
    .run(input.file_name ?? 'catalog', sha, JSON.stringify(rows), JSON.stringify(summary), staffId);
  audit(db, { staffId, action: 'import.previewed', entityType: 'import_job', entityId: Number(r.lastInsertRowid), details: { kind: 'catalog', file_sha256: sha, summary } });
  return { job_id: Number(r.lastInsertRowid), summary, rows, already_imported: prior ?? null };
}

/** Commit a catalog preview in ONE transaction: an interruption leaves nothing half-imported, and a job commits once. */
export function commitCatalogImport(db: DB, staffId: number, jobId: number, opts: { approved_flags?: number[]; allow_reimport?: boolean }) {
  return db.transaction(() => {
    const job = db.prepare('SELECT * FROM import_jobs WHERE id = ?').get(jobId) as any;
    if (!job || job.kind !== 'catalog') throw notFound('Import job');
    if (job.status !== 'preview') throw conflict('already_processed', `This import was already ${job.status}.`);
    if (priorCommit(db, 'catalog', job.file_sha256) && !opts.allow_reimport)
      throw conflict('already_imported', 'This exact file has already been imported.', 'Tick “Import again anyway” only if you really want duplicate copies.');
    const approved = new Set(opts.approved_flags ?? []);
    const result = { editions_added: 0, copies_added: 0, skipped: 0, errors: 0, flagged_left: 0, new_copy_ids: [] as string[] };
    for (const row of JSON.parse(job.preview_json) as CatalogPreviewRow[]) {
      if (row.action === 'error') { result.errors++; continue; }
      if (row.action === 'skip') { result.skipped++; continue; }
      if (row.action === 'flag' && !approved.has(row.row)) { result.flagged_left++; continue; }
      const { copy_opts, ...data } = row.data as any;
      let editionId = row.edition_id;
      if (row.action !== 'add_copies') {
        editionId = createEdition(db, staffId, { ...data, source: 'import',
          confirm_distinct_reason: row.action === 'flag' ? `Approved as distinct during import job #${jobId}` : undefined });
        result.editions_added++;
      }
      if (row.copies) { const codes = addCopies(db, staffId, editionId!, row.copies, copy_opts); result.copies_added += codes.length; result.new_copy_ids.push(...codes); }
    }
    db.prepare(`UPDATE import_jobs SET status = 'committed', committed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), summary_json = ? WHERE id = ?`)
      .run(JSON.stringify({ preview: JSON.parse(job.summary_json), result: { ...result, new_copy_ids: undefined } }), jobId);
    audit(db, { staffId, action: 'import.committed', entityType: 'import_job', entityId: jobId, details: { kind: 'catalog', ...result, new_copy_ids: undefined } });
    return result;
  }).immediate();
}
