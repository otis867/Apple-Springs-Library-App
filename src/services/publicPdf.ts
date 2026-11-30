import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import type { DB } from '../db/database.js';
import { getSetting } from './settings.js';
import { audit } from './audit.js';
import { COVER_DIR } from './lookup.js';
import { FILING_TITLE } from './catalog.js';
import { shelfOf } from './shelves.js';

/**
 * Public, print-friendly book directory. Built ONLY from an explicit allow-list of bibliographic fields.
 * No circulation status, borrower data, staff notes or audit data is ever read here.
 */
export function publicDirectoryPdf(db: DB, staffId: number): Promise<Buffer> {
  const showShelf = getSetting(db, 'public_show_shelf_location', 'true') === 'true';
  const showLevel = getSetting(db, 'public_show_reading_level', 'true') === 'true';
  const rows = db.prepare(`SELECT e.id, e.title, e.subtitle, e.authors, e.isbn, e.publisher, e.pub_year, e.age_range, e.reading_level, e.cover_file,
      f.name format, g.name genre,
      (SELECT group_concat(s.name || COALESCE(' #' || es.series_order, ''), '; ') FROM edition_series es JOIN series s ON s.id = es.series_id WHERE es.edition_id = e.id) series,
      (SELECT group_concat(DISTINCT ${shelfOf('c')}) FROM copies c WHERE c.edition_id = e.id AND c.status <> 'withdrawn') shelf,
      (SELECT COUNT(*) FROM copies c WHERE c.edition_id = e.id AND c.status <> 'withdrawn') n
      FROM editions e LEFT JOIN formats f ON f.id = e.format_id LEFT JOIN genres g ON g.id = e.primary_genre_id
      WHERE e.is_public = 1 AND e.is_archived = 0 ORDER BY ${FILING_TITLE}`).all() as any[];
  const listed = rows.filter(r => r.n > 0);
  const school = getSetting(db, 'school_name', 'School');
  const doc = new PDFDocument({ size: 'LETTER', margin: 54, info: { Title: `${school} Library Book Directory`, Author: school } });
  const chunks: Buffer[] = [];
  doc.on('data', c => chunks.push(c));
  const done = new Promise<Buffer>(res => doc.on('end', () => res(Buffer.concat(chunks))));

  doc.font('Helvetica-Bold').fontSize(26).text(school, { align: 'center' }).moveDown(0.5);
  doc.fontSize(20).text('Library Book Directory', { align: 'center' }).moveDown(2);
  doc.font('Helvetica').fontSize(12)
    .text(`Exported ${new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}`, { align: 'center' })
    .text(`${listed.length} titles · ${listed.reduce((s, r) => s + r.n, 0)} books in the collection`, { align: 'center' }).moveDown(2)
    .fontSize(10).text('Titles are listed alphabetically. Availability changes daily — please ask library staff.', { align: 'center' });

  doc.addPage();
  for (const r of listed) {
    if (doc.y > 680) doc.addPage();
    const top = doc.y;
    let textX = 54;
    if (r.cover_file) {
      const f = path.join(COVER_DIR, path.basename(r.cover_file));
      try { if (fs.existsSync(f)) { doc.image(f, 54, top, { fit: [40, 60] }); textX = 104; } } catch { /* broken image: skip it */ }
    }
    doc.font('Helvetica-Bold').fontSize(11).text(r.title + (r.subtitle ? `: ${r.subtitle}` : ''), textX, top, { width: 504 - (textX - 54) });
    const lines = [
      r.authors && `by ${r.authors}`,
      [r.format, r.genre].filter(Boolean).join(' · '),
      r.series && `Series: ${r.series}`,
      [r.publisher, r.pub_year].filter(Boolean).join(', '),
      showLevel && (r.reading_level || r.age_range) && `Level/ages: ${[r.reading_level, r.age_range].filter(Boolean).join(' · ')}`,
      showShelf && r.shelf && `Shelf: ${r.shelf}`,
    ].filter(Boolean);
    doc.font('Helvetica').fontSize(9).text(lines.join('\n'), textX, doc.y, { width: 504 - (textX - 54) });
    doc.y = Math.max(doc.y, r.cover_file ? top + 62 : doc.y) + 8;
    doc.x = 54;
  }
  if (!listed.length) doc.fontSize(12).text('No titles are currently in the public catalog.');
  doc.end();
  audit(db, { staffId, action: 'public_pdf.generated', details: { titles: listed.length } });
  return done;
}
