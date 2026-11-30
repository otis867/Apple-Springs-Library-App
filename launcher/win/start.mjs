// "Start Library.exe": start the library (if it isn't running), then open it. Mirrors launcher/start.sh on Linux.
import fs from 'fs';
import path from 'path';
import { spawn, spawnSync } from 'child_process';
import { APP, NODE, LIB_HOME, LOG, PIDFILE, envValues, PORT, message, askYesNo, health, sleep, stopServer, phoneAccess, friendlyUrl, openApp, ps, findNewerCopy, extractUpdate, notify } from './common.mjs';

const TITLE = 'Apple Springs Library';
const mine = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8')).version;
const cmp = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return Math.sign((x[i] || 0) - (y[i] || 0)); return 0; };
let openPage = '';
const open = async () => openApp(((await friendlyUrl()) ?? `http://localhost:${PORT()}/`) + openPage);

// The bundled program must load on this computer.
const pre = spawnSync(NODE, ['-e', `require(${JSON.stringify(path.join(APP, 'node_modules', 'better-sqlite3'))})`], { windowsHide: true, encoding: 'utf8' });
if (pre.status !== 0) {
  message('error', `${TITLE} could not start`, `The program files could not run on this computer. Make sure the whole folder was unzipped (right-click the zip → Extract All), not opened inside the zip.\n\nDetails: ${(pre.stderr || '').slice(0, 400)}`);
  process.exit(1);
}

// Automatic update: if a newer copy has been downloaded (extracted or still a zip in Downloads, Documents or Desktop),
// hand over to it. It stops this version if running, saves a backup, starts, and moves the desktop icon to itself.
if (process.env.LIBRARY_NO_UPDATE_SEARCH !== '1') {
  const newer = findNewerCopy(mine.split('.').map(Number));
  const badFile = path.join(LIB_HOME, '.bad-updates');
  const bad = (() => { try { return fs.readFileSync(badFile, 'utf8').split(/\r?\n/); } catch { return []; } })();
  if (newer && !(newer.zip && bad.includes(`${newer.zip}|${fs.statSync(newer.zip).size}`))) {
    const v = newer.version.join('.');
    let dir = newer.dir;
    if (!dir) {
      notify(TITLE, `Installing the new version (${v}) that you downloaded… The library will open by itself in a minute.`);
      dir = extractUpdate(newer.zip);
      if (!dir) {
        fs.appendFileSync(badFile, `${newer.zip}|${fs.statSync(newer.zip).size}\r\n`);
        message('error', TITLE, `The downloaded update (${path.basename(newer.zip)}) is incomplete or damaged, so this version (${mine}) will keep running.\n\nDownload it again (let the download finish completely), then click the library icon.`);
      }
    }
    if (dir) {
      spawn(path.join(dir, 'app', 'runtime', 'node.exe'), [path.join(dir, 'app', 'launcher', 'win', 'start.mjs')], { cwd: dir, detached: true, windowsHide: true, stdio: 'ignore' }).on('error', () => {}).unref();
      await sleep(500);
      process.exit(0);
    }
  }
}

// Already running? Switch to this copy if it is newer; otherwise just open the running one.
let upgradedFrom = null;
const running = await health();
if (running) {
  const c = cmp(mine, running.version ?? '0.0.0');
  if (c > 0) {
    if (!(await stopServer())) { message('error', TITLE, `An older version (${running.version}) is running but could not be stopped. Restart the computer, then open “Start Library” in this folder (version ${mine}).`); process.exit(1); }
    upgradedFrom = running.version;
  } else {
    if (c < 0) message('info', TITLE, `A newer version (${running.version}) is already running, so it will be used.\nYou opened an older copy (${mine}) — you can delete that folder.`);
    await open(); process.exit(0);
  }
}

// First run: private data folder with default settings.
const envFile = path.join(LIB_HOME, '.env');
if (!fs.existsSync(envFile)) fs.writeFileSync(envFile, '# Apple Springs Library settings for this computer. Restart the library after changing.\r\nHOST=127.0.0.1\r\nPORT=3000\r\n');

// Phone access: ask once, remember; if allowed, keep the certificate current and let it through Windows Firewall.
const status = phoneAccess('status');
let choice = status.choice ?? null;
if (!choice) {
  const yes = askYesNo(TITLE, 'Let phones, tablets and laptops on the same Wi-Fi use the library?\n\nYes: devices on this Wi-Fi can open the library and scan barcodes with their camera (they still need a staff sign-in). Only choose this on a trusted network, like home or school — not public Wi-Fi.\n\nNo: only this computer can use it.\n\nYou can change this later on the “Connect a phone” page.');
  if (yes) { if (phoneAccess('enable').ok) { openPage = '#/connect'; choice = 'yes'; } else message('error', TITLE, `Phone access could not be set up. The library will start for this computer only. Details: ${LOG}`); }
  else phoneAccess('disable');
} else if (choice === 'yes') phoneAccess('refresh');
if (choice === 'yes') allowThroughFirewall();

// Start the server in the background (no window).
fs.appendFileSync(LOG, `---- starting ${new Date().toString()} from ${APP}\r\n`);
const out = fs.openSync(LOG, 'a');
const child = spawn(NODE, [path.join(APP, 'dist', 'server.js')], { cwd: LIB_HOME, detached: true, windowsHide: true, stdio: ['ignore', out, out], env: { ...process.env, LIBRARY_PACKAGED: '1' } });
fs.writeFileSync(PIDFILE, String(child.pid));
child.unref();
let ok = false;
for (let i = 0; i < 60 && !(ok = !!(await health())); i++) await sleep(500);
if (!ok) {
  const tail = fs.readFileSync(LOG, 'utf8').split(/\r?\n/).slice(-15).map(l => (/"msg":"([^"]*)"/.exec(l)?.[1] ?? l)).join('\n');
  const why = /EADDRINUSE/.test(tail) ? `Another program is already using port ${envValues().PORT || 3000}. Change PORT in ${envFile} (for example PORT=3010) and try again.` : tail;
  message('error', `${TITLE} could not start`, `${why}\n\nFull log: ${LOG}`);
  process.exit(1);
}
await open();
if (upgradedFrom) message('info', `${TITLE} updated`, `Updated from version ${upgradedFrom} to ${mine}. A backup of your library was saved first.`);
makeShortcuts();
process.exit(0);

/**
 * Windows Firewall: let devices on the local network (only) reach the library. Asks for administrator permission once
 * per version (the program path changes with each version); if declined, Windows shows its own "Allow access" box instead.
 */
function allowThroughFirewall() {
  const env = envValues();
  if (env.FIREWALL_DONE_FOR === NODE) return;
  const script = `$n = 'Apple Springs Library'; Get-NetFirewallRule -DisplayName $n -ErrorAction SilentlyContinue | Remove-NetFirewallRule;
    New-NetFirewallRule -DisplayName $n -Direction Inbound -Program $env:ASL_NODE -Action Allow -Profile Any -RemoteAddress LocalSubnet | Out-Null`;
  // The elevated window doesn't inherit our environment, so the path goes into the script itself, which is passed
  // encoded (no quoting problems with spaces in folder names).
  const full = script.replace(/\$env:ASL_NODE/, `'${NODE.replace(/'/g, "''")}'`);
  const r = ps(`try { $p = Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand', $env:ASL_B64); exit $p.ExitCode } catch { exit 1 }`,
    { ASL_B64: Buffer.from(full, 'utf16le').toString('base64') });
  if (r.status === 0) fs.appendFileSync(path.join(LIB_HOME, '.env'), `FIREWALL_DONE_FOR=${NODE}\r\n`);
}

/** Desktop shortcut (first time only — if deleted it stays deleted) and a Start menu entry, both with the library icon. */
function makeShortcuts() {
  const marker = path.join(LIB_HOME, '.desktop-shortcut-added');
  const script = `$sh = New-Object -ComObject WScript.Shell
    function Make($file) { $l = $sh.CreateShortcut($file); $l.TargetPath = $env:ASL_EXE; $l.WorkingDirectory = $env:ASL_DIR; $l.IconLocation = $env:ASL_ICON; $l.Description = 'Apple Springs Library'; $l.Save() }
    $menu = Join-Path ([Environment]::GetFolderPath('Programs')) 'Apple Springs Library.lnk'; Make $menu
    $stop = Join-Path ([Environment]::GetFolderPath('Programs')) 'Stop Apple Springs Library.lnk'; $l = $sh.CreateShortcut($stop); $l.TargetPath = $env:ASL_STOP; $l.IconLocation = $env:ASL_ICON; $l.Save()
    $desk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Apple Springs Library.lnk'
    if ((Test-Path $desk) -or -not (Test-Path $env:ASL_MARKER)) { Make $desk; New-Item -ItemType File -Force $env:ASL_MARKER | Out-Null }`;
  const top = path.resolve(APP, '..');
  ps(script, { ASL_EXE: path.join(top, 'Start Library.exe'), ASL_STOP: path.join(top, 'Stop Library.exe'), ASL_DIR: top, ASL_ICON: path.join(APP, 'launcher', 'icon.ico'), ASL_MARKER: marker });
}
