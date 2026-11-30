// Shared helpers for the Windows launchers (Start Library.exe / Stop Library.exe run these with the bundled node.exe,
// without a console window). Only Node built-ins: this runs before anything else is set up.
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { spawn, spawnSync } from 'child_process';
import { fileURLToPath } from 'url';

export const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');   // ...\app
export const NODE = process.execPath;
export const LIB_HOME = process.env.LIBRARY_HOME || path.join(os.homedir(), 'AppleSpringsLibrary');
export const LOG = path.join(LIB_HOME, 'logs', 'server.log');
export const PIDFILE = path.join(LIB_HOME, 'server.pid');
export const TOKENFILE = path.join(LIB_HOME, 'server.token');
fs.mkdirSync(path.join(LIB_HOME, 'logs'), { recursive: true });

export function envValues() {
  const out = {};
  try {
    for (const line of fs.readFileSync(path.join(LIB_HOME, '.env'), 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
      if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* no settings yet */ }
  return out;
}
export const PORT = () => Number(envValues().PORT || 3000);
// 127.0.0.1 rather than localhost: Windows may try ::1 first, and the library listens on 127.0.0.1 when private.
export const URL_LOCAL = () => `http://127.0.0.1:${PORT()}/`;

/** Run a PowerShell snippet; values are passed in environment variables, never pasted into the script. */
function ps(script, env = {}) {
  return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { env: { ...process.env, ...env }, windowsHide: true, encoding: 'utf8' });
}
export function message(kind, title, text) {
  if (process.env.LIBRARY_NO_DIALOGS) { console.log(`[${kind}] ${title}: ${text}`); return; }
  ps(`Add-Type -AssemblyName PresentationFramework; [void][System.Windows.MessageBox]::Show($env:ASL_TEXT, $env:ASL_TITLE, 'OK', '${kind === 'error' ? 'Error' : 'Information'}')`,
    { ASL_TEXT: text, ASL_TITLE: title });
}
/** Yes/No question. LIBRARY_ASK_ANSWER=yes|no answers without a window (tests). */
export function askYesNo(title, text) {
  if (process.env.LIBRARY_ASK_ANSWER) return process.env.LIBRARY_ASK_ANSWER === 'yes';
  const r = ps(`Add-Type -AssemblyName PresentationFramework; $r = [System.Windows.MessageBox]::Show($env:ASL_TEXT, $env:ASL_TITLE, 'YesNo', 'Question'); if ($r -eq 'Yes') { exit 0 } else { exit 1 }`,
    { ASL_TEXT: text, ASL_TITLE: title });
  return r.status === 0;
}
export { ps };

/** Small HTTP request to the local library (plain http module: dependable everywhere, no proxy settings involved). */
function request(method, url, headers = {}, ms = 2000) {
  return new Promise(resolve => {
    const req = http.request(url, { method, headers, timeout: ms }, res => {
      let body = ''; res.setEncoding('utf8'); res.on('data', c => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('timeout', () => req.destroy()); req.on('error', () => resolve(null)); req.end();
  });
}
export async function health(base = URL_LOCAL(), ms = 2000) {
  const r = await request('GET', base + 'health', {}, ms);
  try { return r && r.status === 200 ? JSON.parse(r.body) : null; } catch { return null; }
}
export const sleep = (ms) => new Promise(r => setTimeout(r, ms));
export function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }

/** Ask the running library to shut down (key written by the server at start-up); fall back to ending the process. */
export async function stopServer() {
  let token = '';
  try { token = fs.readFileSync(TOKENFILE, 'utf8').trim(); } catch { /* older version or not started by the launcher */ }
  if (token) await request('POST', URL_LOCAL() + 'api/system/local-stop', { 'X-Requested-With': 'library-app', 'X-Library-Token': token }, 3000);
  for (let i = 0; i < 20 && await health(); i++) await sleep(500);
  let pid = 0; try { pid = Number(fs.readFileSync(PIDFILE, 'utf8')); } catch { /* none */ }
  if (await health() && pid && pidAlive(pid)) { try { process.kill(pid); } catch { /* already gone */ } await sleep(1000); }   // SQLite is crash-safe
  fs.rmSync(PIDFILE, { force: true });
  return !(await health());
}

export function phoneAccess(cmd) {
  const r = spawnSync(NODE, [path.join(APP, 'dist', 'tools', 'phone-access.js'), cmd], { cwd: LIB_HOME, windowsHide: true, encoding: 'utf8' });
  try { fs.appendFileSync(LOG, r.stderr ?? ''); } catch { /* ignore */ }
  try { return JSON.parse((r.stdout ?? '').trim().split(/\r?\n/).pop() || '{}'); } catch { return {}; }
}

/** The friendly address when phone access is on and this computer can look its own name up. */
export async function friendlyUrl() {
  const env = envValues();
  if (env.PHONE_ACCESS !== 'yes') return null;
  const n = `${(env.LIBRARY_HOSTNAME || '').toLowerCase().replace(/\.local$/, '').replace(/[^a-z0-9-]/g, '').replace(/^-+|-+$/g, '').slice(0, 63) || 'applesprings-library'}.local`;
  const u = `http://${n}:${PORT()}/`;
  return (await health(u, 4000)) ? u : null;
}

/** Open the library in its own app window (Edge is on every Windows 10/11 computer), else the default browser. */
export function openApp(url) {
  const pf = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
  const browsers = ['Microsoft\\Edge\\Application\\msedge.exe', 'Google\\Chrome\\Application\\chrome.exe', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'];
  if (envValues().APP_WINDOW !== 'no') {
    for (const b of browsers) for (const dir of pf) {
      const exe = path.join(dir, b);
      if (fs.existsSync(exe)) { spawn(exe, [`--app=${url}`], { detached: true, stdio: 'ignore', windowsHide: false }).on('error', () => {}).unref(); return; }
    }
  }
  spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref();
}

// ------------------------------------------------------------------ automatic updates
const VERSION_DIR = /^AppleSpringsLibrary-(\d+)\.(\d+)\.(\d+)-windows-x64$/i;
const VERSION_ZIP = /^AppleSpringsLibrary-(\d+)\.(\d+)\.(\d+)-windows-x64(?: ?\(\d+\))?\.zip$/i;
const verOf = (m) => [Number(m[1]), Number(m[2]), Number(m[3])];
export const cmpVersions = (a, b) => { for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return Math.sign((a[i] || 0) - (b[i] || 0)); return 0; };

/** Folders where people usually put a download: this copy's own folder's parent, Downloads, Documents, Desktop (incl. OneDrive). */
function searchFolders() {
  const home = os.homedir(), one = process.env.OneDrive;
  const dirs = [path.resolve(APP, '..', '..'), path.join(home, 'Downloads'), path.join(home, 'Documents'), path.join(home, 'Desktop'),
    one && path.join(one, 'Documents'), one && path.join(one, 'Desktop'), path.join(LIB_HOME, 'versions')];
  return [...new Set(dirs.filter(Boolean).map(d => path.resolve(d)))].filter(d => { try { return fs.statSync(d).isDirectory(); } catch { return false; } });
}

/**
 * The newest copy of the library on this computer: an extracted folder (also one level down, as "Extract All" makes
 * Folder\Folder), or a downloaded zip not yet extracted. Returns null when this copy is the newest.
 */
export function findNewerCopy(mine) {
  let best = null;
  const consider = (cand) => { if (cmpVersions(cand.version, mine) > 0 && (!best || cmpVersions(cand.version, best.version) > 0 || (cmpVersions(cand.version, best.version) === 0 && best.zip && !cand.zip))) best = cand; };
  const lookIn = (dir, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        const m = VERSION_DIR.exec(e.name);
        if (m && fs.existsSync(path.join(full, 'Start Library.exe')) && fs.existsSync(path.join(full, 'app', 'launcher', 'win', 'start.mjs'))) consider({ version: verOf(m), dir: full });
        else if (depth > 0 && /^AppleSpringsLibrary-/i.test(e.name)) lookIn(full, depth - 1);
      } else if (e.isFile()) {
        const m = VERSION_ZIP.exec(e.name);
        if (m) consider({ version: verOf(m), zip: full });
      }
    }
  };
  for (const d of searchFolders()) lookIn(d, 1);
  return best;
}

/** Extract a downloaded update next to this copy (or into the data folder) and return the new folder, or null. */
export function extractUpdate(zip) {
  const name = path.basename(zip).replace(/(?: ?\(\d+\))?\.zip$/i, '');
  const parents = [path.resolve(APP, '..', '..'), path.join(LIB_HOME, 'versions')];
  for (const parent of parents) {
    try {
      fs.mkdirSync(parent, { recursive: true });
      const tmp = fs.mkdtempSync(path.join(parent, '.update-'));
      // Windows 10/11 include tar.exe, which reads zip files quickly; PowerShell's Expand-Archive is the fallback.
      const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'bsdtar';
      let ok = spawnSync(tar, ['-xf', zip, '-C', tmp], { windowsHide: true }).status === 0;
      if (!ok && process.platform === 'win32') ok = ps(`Expand-Archive -LiteralPath $env:ASL_ZIP -DestinationPath $env:ASL_DEST -Force`, { ASL_ZIP: zip, ASL_DEST: tmp }).status === 0;
      const inner = path.join(tmp, name);
      if (ok && fs.existsSync(path.join(inner, 'Start Library.exe')) && fs.existsSync(path.join(inner, 'app', 'runtime', 'node.exe'))) {
        const dest = path.join(parent, name);
        fs.rmSync(dest, { recursive: true, force: true });
        fs.renameSync(inner, dest);
        fs.rmSync(tmp, { recursive: true, force: true });
        return dest;
      }
      fs.rmSync(tmp, { recursive: true, force: true });
      if (!ok) return null;             // damaged or incomplete download: don't try elsewhere
    } catch { /* not writable here: try the next place */ }
  }
  return null;
}

/** A message that doesn't wait for OK (used while an update is being unpacked). */
export function notify(title, text) {
  if (process.env.LIBRARY_NO_DIALOGS) { console.log(`[notice] ${title}: ${text}`); return; }
  spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Add-Type -AssemblyName PresentationFramework; [void][System.Windows.MessageBox]::Show($env:ASL_TEXT, $env:ASL_TITLE)`],
    { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, ASL_TEXT: text, ASL_TITLE: title } }).on('error', () => {}).unref();
}
