/**
 * Read the ISBN printed on a book ("ISBN 0-425-06794-7") from a photo, on this computer (no internet): used when a
 * book's barcode doesn't contain the ISBN (older paperbacks' store barcodes). An answer is only returned when the
 * ISBN's check digit is right, so a misread is reported as "not found" — never saved as a wrong ISBN.
 */
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { createWorker, type Worker } from 'tesseract.js';
import { isbnChecksumOk } from './catalog.js';
import { searchesFromLines, type TextLine } from './coverReader.js';
import { readPhotoTextIsolated, stopPhotoReader } from './coverReaderProcess.js';

const require_ = createRequire(import.meta.url);
const LANG_DIR = path.join(path.dirname(require_.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int');

let worker: Promise<Worker> | null = null, idle: NodeJS.Timeout | null = null;
function getWorker() {
  // errorHandler: a failure inside the reader must never stop the library (it would otherwise be thrown process-wide).
  if (!worker) worker = createWorker('eng', 1, { langPath: LANG_DIR, cachePath: path.join(os.tmpdir(), 'asl-ocr'), gzip: true,
    errorHandler: (e: unknown) => console.error(JSON.stringify({ level: 'error', at: new Date().toISOString(), msg: `ISBN reader: ${String((e as any)?.message ?? e).slice(0, 200)}` })) })
    .catch(e => { worker = null; throw e; });
  if (idle) clearTimeout(idle);
  idle = setTimeout(() => { const w = worker; worker = null; w?.then(x => x.terminate()).catch(() => {}); }, 3 * 60_000);
  idle.unref();
  return worker;
}

// Letters text recognition commonly confuses with digits in ISBN fonts.
const LOOKALIKE: Record<string, string> = { O: '0', D: '0', Q: '0', o: '0', I: '1', l: '1', i: '1', '|': '1', Z: '2', z: '2', S: '5', s: '5', b: '6', k: '6', G: '6', B: '8', g: '9', q: '9' };

/** Find a valid ISBN (old 10-digit or new 13-digit, with or without an “ISBN-13:” / “ISBN-10:” label) after the word "ISBN" in recognised text. At most one unreadable character is repaired by the check digit. */
export function isbnFromText(text: string): string | null {
  for (const m of text.matchAll(/I\s?S\s?B\s?N(?:[\s-]?10(?=[\s:])|[\s-]?13(?=[\s:]|97[89]))?[^0-9A-Za-z]{0,4}([0-9A-Za-z|][0-9A-Za-z|\- ]{8,20})/g)) {
    const raw = m[1].replace(/[\s-]/g, '');
    for (const len of [13, 10]) {
      if (raw.length < len) continue;
      // The number must end exactly here: never the first 10 digits of a longer run (a misread extra digit).
      const next = raw[len];
      if (next !== undefined && (/\d/.test(next) || next in LOOKALIKE)) continue;
      let s = raw.slice(0, len).split('').map((c, i) => (i === len - 1 && len === 10 && /[xX]/.test(c)) ? 'X' : /\d/.test(c) ? c : (LOOKALIKE[c] ?? '?')).join('');
      if (len === 13 && !/^97[89]/.test(s)) continue;
      const unknown = [...s].filter(c => c === '?').length;
      if (unknown > 1) continue;
      if (unknown === 1) {
        const fixes = '0123456789'.split('').map(d => s.replace('?', d)).filter(c => isbnChecksumOk(c));
        if (fixes.length !== 1) continue;
        s = fixes[0];
      }
      if (/^\d{9}[\dX]$|^\d{13}$/.test(s) && isbnChecksumOk(s)) return s;
    }
  }
  return null;
}

/** The ISBN printed in a photo of a book, or null. Two passes: ISBN characters only (most accurate), then any text. */
let queue: Promise<unknown> = Promise.resolve();
export function readIsbnFromImage(image: Buffer): Promise<{ isbn: string | null; text: string }> {
  // One photo at a time (the reader's settings are shared). Any failure or a stuck reader just means "not found".
  const run = queue.then(() => readNow(image)).catch(async () => { await stopIsbnReader(); return { isbn: null, text: '' }; });
  queue = run.catch(() => {});
  return run;
}
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: NodeJS.Timeout;
  return Promise.race([p, new Promise<T>((_, bad) => { t = setTimeout(() => bad(new Error('timed out')), ms); t.unref(); })]).finally(() => clearTimeout(t));
}

// Different layouts suit different photos; stop at the first reading with a valid ISBN.
const PASSES: [string, boolean][] = [['6', true], ['11', true], ['3', true], ['6', false], ['11', false]];
async function readNow(image: Buffer): Promise<{ isbn: string | null; text: string }> {
  // First the photo text reader (PaddleOCR) — good with real-world photos — then Tesseract's passes as a backup.
  try {
    const lines = await readPhotoTextIsolated(image, 30_000, 'isbn');
    const text = lines.map(l => l.text).join('\n');
    const isbn = isbnFromText(text);
    if (isbn) return { isbn, text };
  } catch { /* fall back below */ }
  return withTimeout(tesseractIsbn(image), 45_000);
}
async function tesseractIsbn(image: Buffer): Promise<{ isbn: string | null; text: string }> {
  const w = await getWorker();
  let text = '';
  for (const [psm, digitsOnly] of PASSES) {
    await w.setParameters({ tessedit_char_whitelist: digitsOnly ? 'ISBN0123456789-X: ' : '', tessedit_pageseg_mode: psm as any });
    text = (await w.recognize(image)).data.text;
    const isbn = isbnFromText(text);
    if (isbn) return { isbn, text };
  }
  return { isbn: null, text };
}

/** Stop the background reader (at shutdown, and in tests). */
export async function stopIsbnReader() {
  await stopPhotoReader();
  if (idle) clearTimeout(idle);
  const w = worker; worker = null;
  if (w) await w.then(x => x.terminate()).catch(() => {});
}

// ------------------------------------------------------------------ cover / spine
/**
 * Read a photo of a cover or spine and return the searches to try (title + author first) and the lines read, so staff
 * can adjust them. Uses the photo text reader (PaddleOCR), which turns spines whichever way reads best.
 */
export function readCoverText(images: Buffer[]): Promise<{ query: string; queries: string[]; lines: string[] }> {
  const run = queue.then(async () => {
    // The photo text reader (separate helper process); if it can't run here, the older reader (Tesseract) instead.
    const lines = await readPhotoTextIsolated(images[0]).catch(() => withTimeout(tesseractLines(images[0]), 45_000));
    const queries = searchesFromLines(lines);
    return { query: queries[0] ?? '', queries, lines: lines.filter(l => l.conf > 0.5).sort((a, b) => b.h - a.h).map(l => l.text).slice(0, 12) };
  }).catch(() => ({ query: '', queries: [] as string[], lines: [] as string[] }));
  queue = run.catch(() => {});
  return run;
}

/** Backup cover reading with Tesseract: text lines with their height, in the photo reader's format. */
async function tesseractLines(image: Buffer): Promise<TextLine[]> {
  const w = await getWorker();
  await w.setParameters({ tessedit_char_whitelist: '', tessedit_pageseg_mode: '11' as any });
  const { data } = await w.recognize(image, {}, { blocks: true, text: false } as any) as any;
  const out: TextLine[] = [];
  for (const b of data.blocks ?? []) for (const p of b.paragraphs ?? []) for (const l of p.lines ?? [])
    if (String(l.text).trim()) out.push({ text: String(l.text).trim(), conf: l.confidence / 100, h: l.bbox.y1 - l.bbox.y0, w: l.bbox.x1 - l.bbox.x0 });
  return out;
}
