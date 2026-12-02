// Shared UI helpers. All text is inserted with textContent — never innerHTML with data — to prevent XSS.

export class ApiError extends Error {
  constructor(status, body) {
    const e = body?.error ?? {};
    super(e.message || `Request failed (${status})`);
    this.status = status; this.code = e.code; this.action = e.action; this.details = e.details;
  }
}
export class OfflineError extends Error {}

export async function api(method, url, body, opts = {}) {
  let res;
  try {
    res = await fetch(url, {
      method, credentials: 'same-origin',
      headers: { 'X-Requested-With': 'library-app', ...(body !== undefined && !opts.raw ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers ?? {}) },
      body: body === undefined ? undefined : opts.raw ? body : JSON.stringify(body),
    });
  } catch {
    throw new OfflineError('Cannot reach the library server. Check the network connection.');
  }
  const json = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) {
    const err = new ApiError(res.status, json);
    if (err.code === 'signed_out' && !opts.quiet) window.dispatchEvent(new Event('signed-out'));
    if (err.code === 'must_change_password') window.dispatchEvent(new Event('must-change-password'));
    throw err;
  }
  return json;
}
export const get = (u) => api('GET', u);
export const post = (u, b = {}) => api('POST', u, b);
export const put = (u, b = {}) => api('PUT', u, b);

/** h('div', {class: 'x', onclick: fn}, 'text', child, [children]) */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}
function append(el, c) {
  if (c == null || c === false) return;
  if (Array.isArray(c)) c.forEach(x => append(el, x));
  else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
}
/** Empty an element; the returned appender flattens arrays and skips null/false. */
export const clear = (el) => { el.replaceChildren(); return { el, append: (...c) => { append(el, c); return el; } }; };
export const announce = (msg) => { const l = document.getElementById('live'); l.textContent = ''; setTimeout(() => (l.textContent = msg), 50); };

export const money = (c) => (c < 0 ? '-' : '') + '$' + (Math.abs(c ?? 0) / 100).toFixed(2);
export const fmtDate = (d) => d ? new Date(d.length === 10 ? d + 'T12:00:00' : d).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—';
export const fmtTime = (d) => d ? new Date(d.endsWith('Z') || d.includes('T') ? d : d.replace(' ', 'T') + 'Z').toLocaleString() : '—';
export const uid = () => (crypto.randomUUID?.() ?? (Date.now().toString(36) + Math.random().toString(36).slice(2))).replace(/[^A-Za-z0-9-]/g, '');

const STATUS = {
  available: ['Available', 'b-ok'], checked_out: ['Checked out', 'b-info'], overdue: ['Overdue', 'b-err'], damaged: ['Damaged', 'b-err'],
  lost: ['Lost', 'b-err'], missing: ['Missing', 'b-warn'], under_repair: ['Under repair', 'b-warn'], held_for_pickup: ['Held for pickup', 'b-warn'],
  withdrawn: ['Withdrawn', ''], active: ['Active', 'b-ok'], archived: ['Archived', ''], returned: ['Returned', ''], waiting: ['Waiting', 'b-info'],
  ready: ['Ready for pickup', 'b-warn'], fulfilled: ['Fulfilled', 'b-ok'], cancelled: ['Cancelled', ''], expired: ['Expired', 'b-err'],
  open: ['Open', 'b-info'], completed: ['Needs review', 'b-warn'], reconciled: ['Reconciled', 'b-ok'], queued: ['Queued', 'b-info'], approved: ['Approved', 'b-ok'],
  pending: ['Pending sync', 'b-warn'], conflict: ['Conflict', 'b-err'], confirmed: ['Confirmed by host', 'b-ok'], failed: ['Failed', 'b-err'],
};
/** Status label: text + color, never color alone. */
export const badge = (s) => { const [t, c] = STATUS[s] ?? [String(s ?? '').replace(/_/g, ' '), '']; return h('span', { class: `badge ${c}` }, t); };

export function alertBox(kind, title, ...body) { return h('div', { class: `alert ${kind}`, role: kind === 'err' ? 'alert' : 'status' }, h('strong', {}, title), body.length ? h('div', {}, ...body) : null); }

/** Render an error from the API in a helpful way: what happened + what to do. */
export function errorBox(e) {
  const items = [];
  if (e.details?.borrower_problems?.length) items.push(h('ul', {}, e.details.borrower_problems.map(p => h('li', {}, p))));
  if (e.details?.items) items.push(h('ul', {}, e.details.items.filter(i => !i.ok).map(i => h('li', {}, h('strong', {}, i.copy_code), i.title ? ` (${i.title})` : '', ': ', i.problem))));
  if (e.details?.problems?.length && !e.action) items.push(h('ul', {}, e.details.problems.map(p => h('li', {}, p))));
  return alertBox('err', e.message, e.action ? h('div', {}, e.action) : null, ...items,
    e instanceof OfflineError ? h('div', {}, 'Nothing was saved on the server.') : null);
}

export function field(label, input, hint) {
  const id = input.id || (input.id = 'f' + Math.random().toString(36).slice(2, 8));
  return h('div', { class: 'field' }, h('label', { for: id }, label, hint ? h('span', { class: 'hint' }, ` — ${hint}`) : null), input);
}
export const input = (name, value = '', attrs = {}) => h('input', { name, value: value ?? '', ...attrs });
export const textarea = (name, value = '', attrs = {}) => { const t = h('textarea', { name, ...attrs }); t.value = value ?? ''; return t; };
export function select(name, options, value, attrs = {}) {
  const s = h('select', { name, ...attrs }, options.map(([v, l]) => h('option', { value: v }, l)));
  s.value = value == null ? '' : String(value);
  return s;
}
export const formData = (form) => Object.fromEntries([...new FormData(form).entries()].map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]));

/** Sortable table. columns: [{key, label, render?, sort?}] */
export function table(columns, rows, opts = {}) {
  let sortKey = opts.sortKey, dir = 1;
  const tbody = h('tbody');
  const draw = () => {
    const data = [...rows];
    if (sortKey) data.sort((a, b) => { const x = a[sortKey] ?? '', y = b[sortKey] ?? ''; return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * dir; });
    clear(tbody).append(...(data.length ? data.map(r => h('tr', {}, columns.map(c => {
      const v = c.render ? c.render(r) : (r[c.key] ?? '—');
      // Phones show rows as cards: the title/name is the card's heading, and empty values are left out.
      const cls = [['title', 'name'].includes(c.key) ? 'cell-main' : null, v === '—' || v === '' || v == null ? 'cell-empty' : null].filter(Boolean).join(' ') || null;
      return h('td', { 'data-label': typeof c.label === 'string' ? c.label : '', class: cls }, v);
    })))
      : [h('tr', {}, h('td', { colspan: columns.length, class: 'muted' }, opts.empty ?? 'Nothing to show.'))]));
  };
  const head = h('tr', {}, columns.map(c => h('th', { scope: 'col', 'aria-sort': 'none' },
    c.sort === false || opts.sortable === false ? c.label : h('button', { class: 'sort', type: 'button', onclick: (ev) => {
      dir = sortKey === c.key ? -dir : 1; sortKey = c.key;
      head.querySelectorAll('th').forEach(th => th.setAttribute('aria-sort', 'none'));
      ev.currentTarget.parentElement.setAttribute('aria-sort', dir > 0 ? 'ascending' : 'descending'); draw();
    } }, c.label))));
  draw();
  return h('div', { class: 'table-wrap' }, h('table', { class: opts.stack === false ? 'no-stack' : null }, opts.caption ? h('caption', { class: 'sr-only' }, opts.caption) : null, h('thead', {}, head), tbody));
}

/** Accessible modal using <dialog>. Resolves with form data, or null if cancelled. */
export function dialog(title, body, { submit = 'Save', danger = false } = {}) {
  return new Promise(resolve => {
    const err = h('div');
    const form = h('form', { method: 'dialog' }, h('h2', { id: 'dlg-t' }, title), body, err,
      h('div', { class: 'row', style: 'justify-content:flex-end;margin-top:12px' },
        h('button', { type: 'button', onclick: () => { d.close(); } }, 'Cancel'),
        h('button', { type: 'submit', class: danger ? 'danger' : 'primary' }, submit)));
    const d = h('dialog', { 'aria-labelledby': 'dlg-t' }, form);
    let result = null;
    form.addEventListener('submit', (ev) => {
      if (!form.checkValidity()) { ev.preventDefault(); return; }
      result = formData(form);
    });
    d.addEventListener('close', () => { d.remove(); resolve(result); });
    document.body.append(d);
    d.showModal();
    form.querySelector('input,select,textarea,button')?.focus();
  });
}
export async function confirmDialog(title, message, submit = 'Confirm', needReason = false) {
  const r = await dialog(title, h('div', {}, h('p', {}, message), needReason ? field('Reason', textarea('reason', '', { required: true })) : null), { submit, danger: true });
  return r;
}

/**
 * Barcode input that works with USB keyboard-wedge scanners (they type then press Enter), manual typing,
 * and the device camera. The camera uses the browser's built-in BarcodeDetector where available (Chrome on
 * Android/macOS/ChromeOS) and otherwise a bundled ZXing decoder (iPhone, Firefox, Windows/Linux browsers),
 * served from this host — no outside internet needed. Camera access requires the https:// address.
 */
export function scanInput(onScan, { label = 'Scan or type copy ID or ISBN', placeholder = 'AS0001 or ISBN' } = {}) {
  const inp = h('input', { class: 'scan', autocomplete: 'off', placeholder, 'aria-label': label, autocapitalize: 'characters' });
  const form = h('form', { class: 'row', onsubmit: (e) => { e.preventDefault(); const v = inp.value.trim(); if (v) { inp.value = ''; onScan(v.toUpperCase()); } inp.focus(); } },
    h('div', { style: 'flex:1;min-width:220px' }, h('label', { for: inp.id = 'scan' + Math.random().toString(36).slice(2, 6) }, label), inp),
    h('button', { class: 'primary', type: 'submit' }, 'Enter'));
  const camBox = h('div');
  if (navigator.mediaDevices?.getUserMedia) {
    form.append(h('button', { type: 'button', onclick: () => startCamera(camBox, onScan) }, 'Use camera'));
  } else if (!window.isSecureContext && /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)) {
    camBox.append(h('p', { class: 'small muted' }, 'Camera scanning needs the secure https:// address of the library. Ask your administrator.'));
  } else if (!window.isSecureContext && location.hostname.endsWith('.local')) {
    // The library computer opened by its friendly name over plain http: browsers only allow the camera on localhost.
    camBox.append(h('p', { class: 'small muted' }, 'To scan with this computer’s camera, ',
      h('a', { href: `http://localhost:${location.port}/${location.hash}` }, 'open the library at localhost'), ' (you may need to sign in again).'));
  }
  setTimeout(() => inp.focus(), 0);
  return h('div', {}, form, camBox);
}

// UPC-A / UPC-E: the store barcode some paperbacks have instead of an ISBN barcode.
const SCAN_FORMATS = ['code_128', 'qr_code', 'ean_13', 'upc_a', 'upc_e'];
let fallbackApi = null;
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.onload = resolve; s.onerror = () => reject(new Error(`Could not load ${src}`));
    document.head.append(s);
  });
}
/** The bundled ZXing scanner (loaded on first use), on every device: it reads the same way on every phone. */
export async function createBarcodeDetector() {
  if (!fallbackApi) {
    await loadScript('/vendor/barcode-detector-ponyfill.js');
    fallbackApi = window.BarcodeDetectionAPI;
    fallbackApi.prepareZXingModule({
      overrides: { locateFile: (path, prefix) => path.endsWith('.wasm') ? '/vendor/zxing_reader.wasm' : prefix + path },
      fireImmediately: true,
    });
  }
  return new fallbackApi.BarcodeDetector({ formats: SCAN_FORMATS });
}

/**
 * A "scan with camera" button plus the area where the camera preview appears.
 * opts.accept(value) → true to use a scan (others are ignored with opts.rejectHint); opts.once closes the camera after one scan.
 * Returns null when the browser can't use a camera (e.g. not on the secure https:// address).
 */
export function cameraScanButton(label, onScan, opts = {}) {
  if (!navigator.mediaDevices?.getUserMedia) return null;
  const box = h('div');
  const button = h('button', { type: 'button', onclick: () => startCamera(box, onScan, opts) }, label);
  return { button, box };
}

/**
 * The back camera that can focus up close. Phones with several back cameras (most Androids) often hand the browser the
 * wide-angle one, which has a fixed focus and can't read a barcode held near it. Android names them like
 * “camera2 0, facing back” (the main camera) and “camera2 2, facing back” (wide-angle), so the main one is the back
 * camera with the lowest number, skipping any named wide/ultra/tele/macro/depth. Exported for tests.
 */
export function pickBackCamera(devices) {
  const cams = devices.filter(d => d.kind === 'videoinput');
  const back = cams.filter(d => /back|rear|environment/i.test(d.label));
  const usable = back.filter(d => !/ultra|wide|tele|macro|depth|infrared|\bir\b/i.test(d.label));
  const list = usable.length ? usable : back;
  if (!list.length) return null;
  const num = (d) => { const m = d.label.match(/camera2?\s*(\d+)/i) ?? d.label.match(/(\d+)/); return m ? Number(m[1]) : 99; };
  return [...list].sort((a, b) => num(a) - num(b))[0];
}
const CAM_KEY = 'asl-camera';
/** Keep refocusing (continuous autofocus) where the camera allows it. */
async function keepFocusing(track) {
  try {
    const caps = track.getCapabilities?.() ?? {};
    if (caps.focusMode?.includes('continuous')) await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
  } catch { /* the browser or camera can't: it focuses by itself */ }
}
/** The back camera with autofocus on; `deviceId` to use a particular one (Switch camera). */
async function openBackCamera(deviceId) {
  const size = { width: { ideal: 1920 }, height: { ideal: 1080 } };
  let stream = await navigator.mediaDevices.getUserMedia({ video: deviceId ? { deviceId: { exact: deviceId }, ...size } : { facingMode: 'environment', ...size }, audio: false });
  if (!deviceId && /Android/i.test(navigator.userAgent)) {
    // Now that camera access is allowed, the cameras have names: switch to the main back camera if we got another.
    try {
      const saved = (() => { try { return localStorage.getItem(CAM_KEY); } catch { return null; } })();
      const devices = await navigator.mediaDevices.enumerateDevices();
      const want = devices.find(d => d.kind === 'videoinput' && d.deviceId === saved) ?? pickBackCamera(devices);
      const have = stream.getVideoTracks()[0]?.getSettings?.().deviceId;
      if (want && want.deviceId && want.deviceId !== have) {
        stream.getTracks().forEach(t => t.stop());
        stream = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: want.deviceId }, ...size }, audio: false });
      }
    } catch { /* keep the camera we have */ }
  }
  const track = stream.getVideoTracks()[0];
  if (track) await keepFocusing(track);
  return stream;
}

const ISBN_SCAN = /^97[89]\d{10}$/;
const STORE_SCAN = /^(\d{8}|\d{12,13})$/;
/** The big barcode only: the small 2- or 5-digit add-on barcode printed to its right is left off (it confuses scans). */
export function mainBarcode(v) {
  if (!/^\d+$/.test(v)) return v;
  // By length: UPC-A (12) or EAN/ISBN (13) with a 2-digit (14, 15) or 5-digit (17, 18) add-on; UPC-E (8) + 2 (10).
  const main = { 14: 12, 15: 13, 17: 12, 18: 13, 10: 8 }[v.length];
  return main ? v.slice(0, main) : v;
}
/**
 * Decides which barcode in the camera's view to use, frame by frame (exported for tests). Many books have a store
 * barcode (UPC) as well as the ISBN barcode above or below it, and a small add-on barcode to the right:
 *  - only the big barcodes count: the small add-on is ignored;
 *  - the ISBN barcode always wins when it's in view;
 *  - a store barcode alone waits a moment (STORE_WAIT_MS) for an ISBN barcode, and is only used if none turns up
 *    (then the app reads the ISBN printed on the book from the picture);
 *  - a book still in view (any of its barcodes) isn't scanned again until it has left the view for GONE_MS.
 * Returns { value } to scan, { status } to show, or {}.
 */
export function scanPicker(opts = {}, { STORE_WAIT_MS = 2000, GONE_MS = 1500 } = {}) {
  let last = '', lastAt = 0, lastSeen = 0, book = new Set(), storeSince = 0, storeBest = '', storeLast = 0;
  return (raw, now) => {
    const vals = [...new Set(raw.map(v => mainBarcode(String(v).trim().toUpperCase())).filter(Boolean))];
    if (!vals.length) return {};                     // the camera misses frames now and then: keep waiting
    // Still the book we just scanned? (Any of its barcodes in view.)
    if (now - lastSeen < GONE_MS && vals.some(v => book.has(v))) { vals.forEach(v => book.add(v)); lastSeen = now; return {}; }
    const isbns = vals.filter(v => ISBN_SCAN.test(v));
    const stores = vals.filter(v => STORE_SCAN.test(v) && !ISBN_SCAN.test(v));
    const others = vals.filter(v => !ISBN_SCAN.test(v) && !STORE_SCAN.test(v));
    let v = isbns[0] ?? others[0] ?? '';
    if (!v && stores.length) {
      const best = stores[0];
      // A new wait when the store barcode was out of view for a while, or it's a different book's.
      if (!storeSince || now - storeLast > GONE_MS || storeBest !== best) { storeSince = now; storeBest = best; }
      storeLast = now;
      if (now - storeSince < STORE_WAIT_MS) return { status: 'Found the store barcode — looking for the ISBN… hold still' };
      v = storeBest;
    }
    storeSince = 0; storeBest = '';
    if (opts.accept && !opts.accept(v)) return { status: opts.rejectHint ?? `Ignored ${v}` };
    if (v === last && now - lastAt <= (opts.repeatMs ?? 3000)) { lastSeen = now; return {}; }
    last = v; lastAt = lastSeen = now; book = new Set(vals);
    return { value: v };
  };
}

async function startCamera(box, onScan, opts = {}, deviceId = null) {
  clear(box);
  let stream;
  try { stream = await openBackCamera(deviceId); }
  catch { box.append(alertBox('warn', 'Camera unavailable or permission denied. Type the ID instead.', 'On a phone, allow camera access for this site in the browser settings.')); return; }
  const stopTracks = () => stream.getTracks().forEach(t => t.stop());
  let det;
  try { det = await createBarcodeDetector(); }
  catch { stopTracks(); box.append(alertBox('warn', 'The camera scanner could not start in this browser. Type the ID instead.')); return; }
  const video = h('video', { class: 'cam', autoplay: true, playsinline: true, muted: true, 'aria-label': 'Camera preview — point it at the barcode' });
  video.muted = true;                    // iOS requires the property, not just the attribute, for inline autoplay
  video.srcObject = stream;
  const status = h('p', { class: 'small muted', 'aria-live': 'polite' }, opts.hint ?? 'Point the camera at the barcode and hold steady.');
  const stop = () => { stopTracks(); clear(box); };
  // Blurry? Tap the picture to refocus; or try the next back camera (remembered on this device).
  const track = stream.getVideoTracks()[0];
  video.addEventListener('click', () => { if (track) keepFocusing(track); status.textContent = 'Refocusing… hold the barcode about a hand’s width from the camera.'; });
  const cams = (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter(d => d.kind === 'videoinput' && d.deviceId);
  const backs = cams.filter(d => /back|rear|environment/i.test(d.label));
  const choices = backs.length > 1 ? backs : cams.length > 1 ? cams : [];
  const switchBtn = choices.length > 1 ? h('button', { type: 'button', onclick: () => {
    const cur = track?.getSettings?.().deviceId, i = choices.findIndex(d => d.deviceId === cur);
    const next = choices[(i + 1) % choices.length];
    try { localStorage.setItem(CAM_KEY, next.deviceId); } catch { /* this visit only */ }
    stopTracks(); startCamera(box, onScan, opts, next.deviceId);
  } }, 'Switch camera') : null;
  box.append(...[video, status, h('div', { class: 'row' }, h('button', { type: 'button', onclick: stop }, 'Stop camera'), switchBtn),
    switchBtn ? h('p', { class: 'small muted' }, 'Blurry? Tap the picture to refocus, or press Switch camera to try another camera.') : null].filter(Boolean));
  video.play().catch(() => {});
  // The same book counts again only after it has left the camera's view (put that book down, pick up the next copy) —
  // never just because it stayed in view. Every barcode seen together with the scanned one (a paperback's store barcode
  // next to its ISBN barcode) counts as that same book.
  const pick = scanPicker(opts);
  const loop = async () => {
    if (!video.isConnected) { stopTracks(); return; }     // page changed: turn the camera off
    try {
      const codes = await det.detect(video);
      const r = pick(codes.map(c => c.rawValue), Date.now());
      if (r.status) status.textContent = r.status;
      if (r.value) {
        const v = r.value;
        status.textContent = `Scanned ${v}`; navigator.vibrate?.(80);
        // Keep the picture too: for older paperbacks the app reads the printed ISBN from it.
        const frame = await pictureForReading(video).catch(() => null);
        if (opts.once) { stop(); onScan(v, frame); return; }
        onScan(v, frame);
      }
    } catch { /* frame not ready */ }
    setTimeout(loop, 200);
  };
  if (video.readyState >= 2) loop(); else video.addEventListener('loadeddata', loop, { once: true });
}

/**
 * A picture (camera frame, photo or image) prepared for reading printed text: at most 1600 px wide, with a white margin
 * (text right at the edge reads poorly). Resolves to a JPEG Blob.
 */
export async function pictureForReading(source) {
  const w0 = source.videoWidth || source.naturalWidth || source.width, h0 = source.videoHeight || source.naturalHeight || source.height;
  if (!w0 || !h0) throw new Error('no picture');
  const scale = Math.min(1, 1600 / Math.max(w0, h0)), w = Math.round(w0 * scale), h = Math.round(h0 * scale), pad = Math.round(Math.max(w, h) * 0.04);
  const c = document.createElement('canvas'); c.width = w + pad * 2; c.height = h + pad * 2;
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(source, pad, pad, w, h);
  return new Promise((ok, bad) => c.toBlob(b => b ? ok(b) : bad(new Error('no picture')), 'image/jpeg', 0.9));
}

/** The picture as a JPEG data URL (at most 1600 px), for reading text. The library computer turns it whichever way reads best. */
export async function pictureDataUrl(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.9);
  } finally { URL.revokeObjectURL(url); }
}

/**
 * "Take a picture": on phones and tablets the camera app opens; on a computer with a webcam, a live picture with a
 * "Take picture" button appears in `box`; otherwise a file picker. Calls onPicture(blob).
 */
export function pictureButton(label, box, onPicture) {
  const mobile = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
  if (mobile || !navigator.mediaDevices?.getUserMedia) {
    const file = h('input', { type: 'file', accept: 'image/*', capture: 'environment', class: 'file-hidden', onchange: () => { const f = file.files?.[0]; file.value = ''; if (f) onPicture(f); } });
    return h('label', { class: 'btn' }, label, file);
  }
  return h('button', { type: 'button', onclick: async () => {
    clear(box);
    let stream;
    try { stream = await openBackCamera(); }
    catch { box.append(alertBox('warn', 'Camera unavailable or permission denied.')); return; }
    const video = h('video', { class: 'cam', autoplay: true, playsinline: true, muted: true, 'aria-label': 'Camera preview' });
    video.muted = true; video.srcObject = stream; video.play().catch(() => {});
    const close = () => { stream.getTracks().forEach(t => t.stop()); clear(box); };
    box.append(video, h('p', { class: 'small muted' }, 'Hold the cover (or spine) so its title fills most of the picture, then take the picture.'),
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'primary', disabled: true, id: 'take-picture', onclick: async () => {
        if (!video.videoWidth) return;
        const c = document.createElement('canvas'); c.width = video.videoWidth; c.height = video.videoHeight;
        c.getContext('2d').drawImage(video, 0, 0);
        const blob = await new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.92));
        close(); if (blob) onPicture(blob);
      } }, 'Take picture'), h('button', { type: 'button', onclick: close }, 'Cancel')));
    // "Take picture" works once the camera is showing a picture.
    const ready = () => { const b = box.querySelector('#take-picture'); if (b) b.disabled = false; };
    if (video.readyState >= 2) ready(); else video.addEventListener('loadeddata', ready, { once: true });
  } }, label);
}

/** A "Take a photo" button (phone camera or file picker); calls onPicture(blob) with the photo prepared for reading. */
export function photoButton(label, onPicture) {
  const file = h('input', { type: 'file', accept: 'image/*', capture: 'environment', class: 'file-hidden', onchange: async () => {
    const f = file.files?.[0]; file.value = '';
    if (!f) return;
    const url = URL.createObjectURL(f);
    try { const img = new Image(); img.src = url; await img.decode(); onPicture(await pictureForReading(img)); }
    finally { URL.revokeObjectURL(url); }
  } });
  return h('label', { class: 'btn' }, label, file);
}

/** Shrink a photo (e.g. a 12-megapixel phone picture) to a JPEG no larger than `max` pixels on its longest side. */
export async function resizeImage(file, max = 1000) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image(); i.onload = () => resolve(i); i.onerror = () => reject(new Error('That file is not a picture this browser can open.')); i.src = url;
    });
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * scale)); c.height = Math.max(1, Math.round(img.naturalHeight * scale));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return await new Promise((resolve, reject) => c.toBlob(b => b ? resolve(b) : reject(new Error('Could not process the picture.')), 'image/jpeg', 0.85));
  } finally { URL.revokeObjectURL(url); }
}
/** Upload a cover picture for an edition (resized first so phone photos upload quickly). */
export async function uploadCover(editionId, file) {
  const blob = await resizeImage(file);
  return api('POST', `/api/editions/${editionId}/cover`, blob, { raw: true, headers: { 'Content-Type': 'image/jpeg' } });
}

export function pager(page, total, size, go) {
  const pages = Math.max(1, Math.ceil(total / size));
  return h('div', { class: 'pager' },
    h('button', { disabled: page <= 1, onclick: () => go(page - 1) }, '‹ Previous'),
    h('span', {}, `Page ${page} of ${pages} · ${total} result(s)`),
    h('button', { disabled: page >= pages, onclick: () => go(page + 1) }, 'Next ›'));
}
