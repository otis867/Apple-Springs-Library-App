// Phone-width check: no page (and no table) should need sideways scrolling on a 360px-wide phone.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { chromium, type Browser, type Page } from 'playwright';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asl-e2e-phone-'));
process.env.DATA_DIR = tmp;
process.env.BACKUP_KEY_FILE = path.join(tmp, 'keys', 'backup.key');
const { openDb, migrate } = await import('../../src/db/database.js');
const { createApp } = await import('../../src/app.js');
const { hashPassword, loadPermissions } = await import('../../src/services/auth.js');
const { createEdition, addCopies } = await import('../../src/services/catalog.js');
const { createBorrower } = await import('../../src/services/borrowers.js');
const { checkout } = await import('../../src/services/circulation.js');

const db = openDb(path.join(tmp, 'library.db'));
migrate(db);
db.prepare(`INSERT INTO staff_accounts (username, display_name, password_hash, role_id, must_change_pw) VALUES ('admin', 'E2E Administrator With A Long Name', ?, 1, 0)`).run(hashPassword('my-own-password-1'));
const admin: any = { ...(db.prepare('SELECT * FROM staff_accounts WHERE id = 1').get() as object), permissions: loadPermissions(db, 1) };
const id = createEdition(db, 1, { title: 'An Extraordinarily Long Book Title That Goes On And On', authors: 'Somebody With A Very Long Name', isbn: '9780439023481',
  publisher: 'Scholastic Press International', confirm_distinct_reason: 'test' });
const codes = addCopies(db, 1, id, 3, { shelf_location: 'BACK CORNER BOTTOM SHELF' });
const kid = createBorrower(db, 1, { first_name: 'Alexandria', last_name: 'Montgomery-Richardson', category_id: 1, grade: '5' });
checkout(db, admin, kid.id, [codes[0]], new Date('2026-09-01T12:00:00'));

let server: any, base = '', browser: Browser, page: Page;
before(async () => {
  server = createApp(db).listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true });
  page.on('pageerror', e => { throw e; });
});
after(async () => { await browser?.close(); server?.close(); db.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const OVERFLOW = `(() => {
  const W = document.documentElement.clientWidth, out = [];
  if (document.documentElement.scrollWidth > W + 1) out.push('page ' + document.documentElement.scrollWidth + 'px');
  for (const t of document.querySelectorAll('.table-wrap')) if (t.scrollWidth > t.clientWidth + 1) out.push('table: ' + [...t.querySelectorAll('th')].map(x => x.textContent).join('|'));
  return out;
})()`;

test('staff pages fit a phone screen without sideways scrolling', async () => {
  await page.goto(base);
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('my-own-password-1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
  const bad: string[] = [];
  for (const hash of ['#/', '#/catalog', `#/catalog/${id}`, '#/copies', `#/copy/${codes[0]}`, `#/borrowers/${kid.id}`, '#/holds', '#/reports/overdue', '#/accounts', '#/audit', '#/status', '#/shelves', '#/flags', '#/flags?status=missing']) {
    await page.goto(`${base}/#/blank`); await page.goto(`${base}/${hash}`);
    await page.waitForFunction(() => !document.querySelector('main')?.textContent?.includes('Loading…'));
    await page.waitForTimeout(150);
    for (const x of await page.evaluate(OVERFLOW) as string[]) bad.push(`${hash} ${x}`);
  }
  assert.deepEqual(bad, []);
  // The menu opens as grouped buttons and fits too.
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByRole('link', { name: 'Shelves & locations' }).waitFor();
  assert.deepEqual(await page.evaluate(OVERFLOW), []);
});

test('the student catalog fits a phone screen', async () => {
  await page.goto(`${base}/catalog`);
  await page.locator('#q').fill('Extraordinarily');
  await page.locator('#q').press('Enter');
  await page.getByRole('heading', { name: /Extraordinarily Long/ }).waitFor();
  assert.deepEqual(await page.evaluate(OVERFLOW), []);
});

test('photo buttons: the hidden file picker never shows on the page, and clicking the button still opens it', async () => {
  for (const hash of ['#/catalog/new', `#/catalog/${id}`]) {
    await page.goto(`${base}/#/blank`); await page.goto(`${base}/${hash}`);
    await page.waitForFunction(() => !document.querySelector('main')?.textContent?.includes('Loading…'));
    const boxes = await page.evaluate(`[...document.querySelectorAll('label.btn input[type=file]')].map(i => {
      const r = i.getBoundingClientRect(), b = i.closest('label').getBoundingClientRect();
      return { w: r.width, h: r.height, inside: r.x >= b.x - 1 && r.right <= b.right + 1 && r.y >= b.y - 1 && r.bottom <= b.bottom + 1 };
    })`) as { w: number; h: number; inside: boolean }[];
    assert.ok(boxes.length > 0, `${hash} has a photo button`);
    for (const b of boxes) assert.deepEqual(b, { w: 1, h: 1, inside: true }, `${hash}: picker is a hidden 1×1 dot inside its button`);
    const button = page.locator('label.btn:has(input[type=file])').first();
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button.click()]);
    assert.ok(chooser, 'the button opens the photo/file chooser');
  }
});
