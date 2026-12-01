// An Android phone with several back cameras: the browser first gives the wide-angle one (fixed focus, can't read a
// barcode up close). The scanner must switch to the main camera, turn continuous autofocus on, and offer Switch camera.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { chromium, type Browser } from 'playwright';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asl-e2e-android-'));
process.env.DATA_DIR = tmp;
process.env.BACKUP_KEY_FILE = path.join(tmp, 'keys', 'backup.key');
const { openDb, migrate } = await import('../../src/db/database.js');
const { createApp } = await import('../../src/app.js');
const { hashPassword } = await import('../../src/services/auth.js');
const db = openDb(path.join(tmp, 'library.db'));
migrate(db);
db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id, must_change_pw) VALUES ('admin', 'E2E Admin', ?, 1, 0)`).run(hashPassword('my-own-password-1'));

let server: any, base = '', browser: Browser;
before(async () => {
  server = createApp(db).listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

// A pretend phone camera system: four cameras; asking for “the back camera” gives the wide-angle one.
const fakeCameras = () => {
  const devices = [
    { kind: 'videoinput', deviceId: 'front', label: 'camera2 1, facing front', groupId: 'g' },
    { kind: 'videoinput', deviceId: 'wide', label: 'camera2 2, facing back', groupId: 'g' },
    { kind: 'videoinput', deviceId: 'main', label: 'camera2 0, facing back', groupId: 'g' },
    { kind: 'videoinput', deviceId: 'tele', label: 'camera2 3, facing back', groupId: 'g' },
  ];
  const log: any = (window as any).__cam = { opened: [], focus: [] };
  navigator.mediaDevices.enumerateDevices = async () => devices.map(d => ({ ...d, toJSON() { return d; } })) as any;
  navigator.mediaDevices.getUserMedia = async (c: any) => {
    const id = c?.video?.deviceId?.exact ?? 'wide';
    log.opened.push(id);
    const canvas = Object.assign(document.createElement('canvas'), { width: 640, height: 480 });
    const ctx = canvas.getContext('2d')!; ctx.fillStyle = '#888'; ctx.fillRect(0, 0, 640, 480);
    const stream = canvas.captureStream(5);
    const track: any = stream.getVideoTracks()[0];
    track.getSettings = () => ({ deviceId: id });
    track.getCapabilities = () => ({ deviceId: id, focusMode: id === 'wide' ? ['fixed'] : ['continuous', 'manual'] });
    const orig = track.applyConstraints.bind(track);
    track.applyConstraints = async (k: any) => { log.focus.push([id, k?.advanced?.[0]?.focusMode]); try { await orig({}); } catch { /* fake */ } };
    return stream;
  };
};

test('Android: the scanner switches from the wide-angle camera to the main one, keeps it focusing, and Switch camera works', async () => {
  const ctx = await browser.newContext({ userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36', viewport: { width: 412, height: 915 } });
  await ctx.addInitScript(fakeCameras);
  const page = await ctx.newPage();
  const errs: string[] = []; page.on('pageerror', e => errs.push(e.message));
  await page.goto(base);
  await page.getByLabel('Username').fill('admin'); await page.getByLabel('Password').fill('my-own-password-1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
  await page.goto(`${base}/#/return`);
  await page.getByRole('button', { name: 'Use camera' }).click();
  await page.getByRole('button', { name: 'Stop camera' }).waitFor();
  let cam = await page.evaluate(() => (window as any).__cam);
  assert.deepEqual(cam.opened, ['wide', 'main'], 'got the wide-angle camera first, then switched to the main one');
  assert.deepEqual(cam.focus, [['main', 'continuous']], 'continuous autofocus turned on');
  // Tap the picture: refocus.
  await page.locator('video.cam').click();
  await page.getByText(/Refocusing/).waitFor();
  // Switch camera goes to the next back camera, and that choice is remembered on this phone.
  await page.getByRole('button', { name: 'Switch camera' }).click();
  await page.getByRole('button', { name: 'Stop camera' }).waitFor();
  cam = await page.evaluate(() => (window as any).__cam);
  assert.equal(cam.opened.at(-1), 'tele');
  assert.equal(await page.evaluate(() => localStorage.getItem('asl-camera')), 'tele');
  await page.getByRole('button', { name: 'Stop camera' }).click();
  await page.getByRole('button', { name: 'Use camera' }).click();
  await page.getByRole('button', { name: 'Stop camera' }).waitFor();
  cam = await page.evaluate(() => (window as any).__cam);
  assert.equal(cam.opened.at(-1), 'tele', 'the remembered camera is used next time');
  assert.deepEqual(errs, []);
  await ctx.close();
});
