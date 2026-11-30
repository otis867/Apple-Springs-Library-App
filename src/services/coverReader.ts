/**
 * Reads book covers and spines (and printed ISBN lines) from photos, on this computer — PaddleOCR models run with
 * ONNX Runtime (models/paddleocr/README.txt says which and why). Steps: find where text is (DB text detection), read
 * each piece (CTC text recognition), then pick search words. Spines are tried turned both ways and upside down; the
 * clearest reading wins. Any failure just means "nothing read" — it never affects the rest of the library.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import ort from 'onnxruntime-node';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';

const MODELS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'models', 'paddleocr');
type Img = { w: number; h: number; d: Uint8Array };
export type TextLine = { text: string; conf: number; h: number; w: number };

export function decodeImage(buf: Buffer): Img {
  if (buf[0] === 0x89 && buf[1] === 0x50) { const p = PNG.sync.read(buf); return { w: p.width, h: p.height, d: p.data }; }
  const j = jpeg.decode(buf, { useTArray: true, maxMemoryUsageInMB: 512, formatAsRGBA: true });
  return { w: j.width, h: j.height, d: j.data };
}
/** Shrink so the longest side is at most `max` (phone photos can be 12 megapixels). */
function shrink(img: Img, max: number): Img {
  const s = max / Math.max(img.w, img.h);
  if (s >= 1) return img;
  const W = Math.round(img.w * s), H = Math.round(img.h * s), o = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 4; c++) o[(y * W + x) * 4 + c] = sample(img, x / s, y / s, c);
  return { w: W, h: H, d: o };
}
export function rotate(img: Img, deg: 0 | 90 | 180 | 270): Img {
  if (!deg) return img;
  const { w, h, d } = img, W = deg % 180 ? h : w, H = deg % 180 ? w : h, o = new Uint8Array(W * H * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [X, Y] = deg === 90 ? [h - 1 - y, x] : deg === 180 ? [w - 1 - x, h - 1 - y] : [y, w - 1 - x];
    const s = (y * w + x) * 4, t = (Y * W + X) * 4; o[t] = d[s]; o[t + 1] = d[s + 1]; o[t + 2] = d[s + 2]; o[t + 3] = 255;
  }
  return { w: W, h: H, d: o };
}
function sample(img: Img, x: number, y: number, c: number) {
  const x0 = Math.max(0, Math.min(img.w - 1, Math.floor(x))), y0 = Math.max(0, Math.min(img.h - 1, Math.floor(y)));
  const x1 = Math.min(img.w - 1, x0 + 1), y1 = Math.min(img.h - 1, y0 + 1), fx = Math.max(0, x - x0), fy = Math.max(0, y - y0);
  const g = (xx: number, yy: number) => img.d[(yy * img.w + xx) * 4 + c];
  return g(x0, y0) * (1 - fx) * (1 - fy) + g(x1, y0) * fx * (1 - fy) + g(x0, y1) * (1 - fx) * fy + g(x1, y1) * fx * fy;
}

let sessions: Promise<{ det: ort.InferenceSession; rec: ort.InferenceSession; keys: string[] }> | null = null;
function load() {
  if (!sessions) sessions = (async () => {
    const keys = ['', ...fs.readFileSync(path.join(MODELS, 'ppocrv5_en_dict.txt'), 'utf8').split('\n').map(s => s.replace(/\r$/, '')).filter((s, i, a) => !(i === a.length - 1 && s === '')), ' '];
    const opts = { executionProviders: ['cpu'], graphOptimizationLevel: 'all' as const };
    return { det: await ort.InferenceSession.create(path.join(MODELS, 'PP-OCRv4_det.onnx'), opts), rec: await ort.InferenceSession.create(path.join(MODELS, 'en_PP-OCRv5_mobile_rec.onnx'), opts), keys };
  })().catch(e => { sessions = null; throw e; });
  return sessions;
}

/** Load the reading models now (the helper process does this first, to report whether it can run here). */
export async function loadCoverReader() { await load(); }

/** Where is there text? Boxes (in image pixels) from the detection model's probability map. */
async function detect(det: ort.InferenceSession, img: Img, maxSide = 960) {
  const s = Math.min(1, maxSide / Math.max(img.w, img.h));
  const W = Math.max(32, Math.round(img.w * s / 32) * 32), H = Math.max(32, Math.round(img.h * s / 32) * 32);
  const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225], t = new Float32Array(3 * W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++)
    t[c * W * H + y * W + x] = (sample(img, x * img.w / W, y * img.h / H, 2 - c) / 255 - mean[c]) / std[c];   // BGR, as PaddleOCR
  const out = await det.run({ [det.inputNames[0]]: new ort.Tensor('float32', t, [1, 3, H, W]) });
  const prob = out[det.outputNames[0]].data as Float32Array, lab = new Int32Array(W * H), boxes: { x0: number; y0: number; x1: number; y1: number }[] = [];
  let n = 0;
  for (let i = 0; i < W * H; i++) if (prob[i] > 0.3 && !lab[i]) {
    n++; const st = [i]; lab[i] = n; let x0 = W, y0 = H, x1 = 0, y1 = 0, sum = 0, cnt = 0;
    while (st.length) {
      const k = st.pop()!, x = k % W, y = (k / W) | 0; sum += prob[k]; cnt++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const nb of [k - 1, k + 1, k - W, k + W]) if (nb >= 0 && nb < W * H && !lab[nb] && prob[nb] > 0.3 && Math.abs((nb % W) - x) <= 1) { lab[nb] = n; st.push(nb); }
    }
    if (cnt < 10 || sum / cnt < 0.6) continue;
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1, dist = (bw * bh * 1.5) / (2 * (bw + bh));      // "unclip", as DB does
    boxes.push({ x0: Math.max(0, (x0 - dist) * img.w / W), y0: Math.max(0, (y0 - dist) * img.h / H), x1: Math.min(img.w, (x1 + 1 + dist) * img.w / W), y1: Math.min(img.h, (y1 + 1 + dist) * img.h / H) });
  }
  return boxes;
}
/** Read one box of text: the recognition model, then CTC decoding. */
async function recognize(rec: ort.InferenceSession, keys: string[], img: Img, b: { x0: number; y0: number; x1: number; y1: number }) {
  const bw = b.x1 - b.x0, bh = b.y1 - b.y0, H = 48, W = Math.max(16, Math.min(2000, Math.round(H * bw / bh / 8) * 8)), t = new Float32Array(3 * H * W);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++)
    t[c * H * W + y * W + x] = (sample(img, b.x0 + x * bw / W, b.y0 + y * bh / H, 2 - c) / 255 - 0.5) / 0.5;
  const out = await rec.run({ [rec.inputNames[0]]: new ort.Tensor('float32', t, [1, 3, H, W]) });
  const o = out[rec.outputNames[0]], [, T, C] = o.dims as number[], data = o.data as Float32Array;
  let s = '', last = 0, conf = 0, k = 0;
  for (let i = 0; i < T; i++) {
    let best = 0, bv = -1;
    for (let j = 0; j < C; j++) { const v = data[i * C + j]; if (v > bv) { bv = v; best = j; } }
    if (best !== 0 && best !== last) { s += keys[best] ?? ''; conf += bv; k++; }
    last = best;
  }
  return { text: s.trim(), conf: k ? conf / k : 0 };
}
async function readLines(img: Img): Promise<TextLine[]> {
  const { det, rec, keys } = await load();
  const out: TextLine[] = [];
  for (const b of await detect(det, img)) { const r = await recognize(rec, keys, img, b); if (r.text) out.push({ ...r, h: b.y1 - b.y0, w: b.x1 - b.x0 }); }
  return out;
}
const clarity = (ls: TextLine[]) => ls.reduce((s, l) => s + l.text.replace(/[^A-Za-z0-9]/g, '').length * l.conf * l.conf, 0);

/**
 * All text in a photo, turned whichever way reads best: tall narrow pictures (spines) are tried turned both ways, wide
 * ones upside down too; covers are tried upright first and turned only if little was read.
 */
export async function readPhotoText(buf: Buffer): Promise<TextLine[]> {
  const img = shrink(decodeImage(buf), 1600);
  const ratio = img.h / img.w;
  const order: (0 | 90 | 180 | 270)[] = ratio > 1.8 ? [90, 270, 0] : ratio < 0.55 ? [0, 180] : [0, 180, 90, 270];
  let best: TextLine[] = [];
  for (const deg of order) {
    const ls = await readLines(rotate(img, deg));
    if (clarity(ls) > clarity(best)) best = ls;
    if (ratio >= 0.55 && ratio <= 1.8 && deg === 0 && clarity(best) > 60) break;   // a cover read well upright
  }
  return best;
}

// ------------------------------------------------------------------ search words from a cover or spine
const NOISE = new Set(['novel', 'bestseller', 'bestselling', 'author', 'new', 'york', 'times', 'edition', 'copies', 'million', 'billion', 'over', 'award',
  'winning', 'winner', 'medal', 'book', 'books', 'series', 'paperback', 'classic', 'classics', 'by', 'illustrated', 'pictures', 'newbery', 'honor',
  'caldecott', 'the', 'of', 'a', 'and', 'isbn', 'usa', 'canada']);
function tokens(text: string) {
  return text.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]{2,})([A-Z][a-z])/g, '$1 $2')            // words run together
    .split(/[\s,.;:!?"()/]+/).map(w => w.replace(/^[^A-Za-z]+|[^A-Za-z']+$/g, ''))
    .filter(w => w.length >= 2 && !(w.length <= 2 && w === w.toUpperCase()));                             // lone initials
}
/**
 * Searches to try, best first: title + author (the big and medium text, without cover noise), the title alone (the
 * biggest text), then everything readable. Books found by several of them rank highest.
 */
export function searchesFromLines(lines: TextLine[]): string[] {
  const good = lines.filter(l => l.conf > 0.5 && tokens(l.text).length).sort((a, b) => b.h - a.h);
  if (!good.length) return [];
  const max = good[0].h;
  const words = (ls: TextLine[]) => { const out: string[] = []; for (const l of ls) for (const w of tokens(l.text)) if (!out.some(x => x.toLowerCase() === w.toLowerCase())) out.push(w); return out; };
  const title = words(good.filter(l => l.h >= max * 0.7));
  const titleAuthor = words(good.filter(l => l.h >= max * 0.3)).filter(w => !NOISE.has(w.toLowerCase()) || title.includes(w));
  const qs = [titleAuthor.slice(0, 8).join(' '), title.slice(0, 6).join(' '), words(good).filter(w => !NOISE.has(w.toLowerCase())).slice(0, 8).join(' ')];
  return [...new Set(qs.filter(q => q.length >= 3))];
}

/** Stop and free the models (shutdown, tests). */
export async function stopCoverReader() {
  const s = sessions; sessions = null;
  if (s) await s.then(x => Promise.all([x.det.release(), x.rec.release()])).catch(() => {});
}
