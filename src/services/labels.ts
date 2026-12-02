import bwipjs from 'bwip-js';
import type { DB } from '../db/database.js';
import { getSetting } from './settings.js';
import { audit } from './audit.js';

export interface LabelLayout {
  columns: number; labelWidthIn: number; labelHeightIn: number; marginTopIn: number; marginLeftIn: number;
  gapXIn: number; gapYIn: number; symbology: 'code128' | 'qrcode'; thermal?: boolean;
}
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

export function barcodeSvg(text: string, symbology: 'code128' | 'qrcode' | 'ean13' = 'code128'): string {
  // QR codes are square: bwip-js rejects an explicit height for them, so only linear barcodes get one.
  const opts: Record<string, unknown> = { bcid: symbology, text, scale: 2, includetext: false };
  if (symbology !== 'qrcode') opts.height = 10;
  return bwipjs.toSVG(opts as any);
}

/**
 * Printable label sheet (HTML; use the browser's print preview). Reprinting never creates copies or changes IDs.
 * kind = 'copy' prints copy IDs; kind = 'isbn' prints ISBN labels for the editions of those copies.
 */
export function labelSheet(db: DB, staffId: number, codes: string[], opts: { kind?: 'copy' | 'isbn'; layout?: Partial<LabelLayout>; skip?: number }) {
  const layout: LabelLayout = { ...JSON.parse(getSetting(db, 'label_layout', '{}')), ...(opts.layout ?? {}) };
  const school = getSetting(db, 'library_name', 'Library');
  const rows = codes.slice(0, 500).map(code => db.prepare(`SELECT c.copy_code, e.title, e.isbn FROM copies c JOIN editions e ON e.id = c.edition_id AND e.erased = 0 WHERE c.copy_code = ?`).get(code.trim()) as any).filter(Boolean);
  const labels = rows.map(r => {
    if (opts.kind === 'isbn') {
      if (!r.isbn) return `<div class="label"><div class="t">${esc(r.title)}</div><div class="hr">No ISBN recorded</div></div>`;
      const sym = r.isbn.length === 13 && /^97[89]/.test(r.isbn) ? 'ean13' : 'code128';
      return `<div class="label"><div class="bc">${barcodeSvg(r.isbn, sym as any)}</div><div class="hr">ISBN ${esc(r.isbn)}</div></div>`;
    }
    return `<div class="label"><div class="t">${esc(school)}</div><div class="bc">${barcodeSvg(r.copy_code, layout.symbology)}</div>
      <div class="hr">${esc(r.copy_code)}</div><div class="t">${esc(r.title.slice(0, 40))}</div></div>`;
  });
  const blanks = Array.from({ length: Math.max(0, Math.min(opts.skip ?? 0, 100)) }, () => '<div class="label blank"></div>');
  // From now on these copies keep their numbers (the stickers carry them): see tidyCopyNumbers.
  if (opts.kind !== 'isbn') for (const r of rows) db.prepare(`UPDATE copies SET label_printed_at = COALESCE(label_printed_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE copy_code = ?`).run(r.copy_code);
  audit(db, { staffId, action: 'labels.printed', details: { kind: opts.kind ?? 'copy', count: rows.length } });
  const L = layout;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Labels (${rows.length})</title><style>
  @page { size: ${L.thermal ? `${L.labelWidthIn}in ${L.labelHeightIn}in` : 'letter'}; margin: 0; }
  body { margin: 0; font-family: Arial, sans-serif; }
  .sheet { padding: ${L.thermal ? 0 : L.marginTopIn}in 0 0 ${L.thermal ? 0 : L.marginLeftIn}in; display: grid;
           grid-template-columns: repeat(${L.thermal ? 1 : L.columns}, ${L.labelWidthIn}in); column-gap: ${L.gapXIn}in; row-gap: ${L.gapYIn}in; }
  .label { width: ${L.labelWidthIn}in; height: ${L.labelHeightIn}in; box-sizing: border-box; padding: 0.05in 0.1in; overflow: hidden;
           display: flex; flex-direction: column; align-items: center; justify-content: center; ${L.thermal ? 'page-break-after: always;' : ''} }
  .bc svg { height: ${Math.max(0.3, L.labelHeightIn * 0.45)}in; width: auto; max-width: ${L.labelWidthIn - 0.2}in; }
  .hr { font: bold 11pt monospace; letter-spacing: 1px; } .t { font-size: 6.5pt; white-space: nowrap; max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
  .bar { padding: 12px; background: #eef; font-size: 14px; } @media print { .bar { display: none; } }
  </style></head><body><div class="bar">Print preview: ${rows.length} label(s). Use your browser’s Print (Ctrl+P), set scale to 100% / “Actual size”, margins “None”.
  <button type="button" data-print>Print</button><script src="/print.js"></script></div><div class="sheet">${blanks.join('')}${labels.join('')}</div></body></html>`;
}
