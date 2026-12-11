import { api, get, post, put, h, clear, announce, money, fmtDate, fmtTime, uid, badge, alertBox, errorBox, field, input, textarea, select,
  formData, table, dialog, confirmDialog, scanInput, cameraScanButton, uploadCover, pager, ApiError, OfflineError, photoButton, pictureButton, pictureDataUrl } from './lib.js';
import { offlineQueue } from './offline.js';

const root = document.getElementById('root');
let me = null, meta = null;
const can = (p) => me?.permissions.includes(p);

// ------------------------------------------------------------------ shell
const NAV = [
  ['Daily work', [['#/', 'Dashboard', 'dashboard.view'], ['#/checkout', 'Check out', 'circulation.checkout'], ['#/return', 'Return', 'circulation.return'],
    ['#/holds', 'Holds', 'holds.manage'], ['#/borrowers', 'Students', 'borrowers.view']]],
  ['Collection', [['#/catalog', 'Catalog', 'catalog.view'], ['#/catalog/new', 'Add a book', 'catalog.edit'], ['#/catalog/quick', 'Quick add', 'catalog.edit'], ['#/copies', 'All copies', 'catalog.view'],
    ['#/comics', 'Comics', 'catalog.view'], ['#/inventory', 'Inventory', 'inventory.scan'], ['#/shelves', 'Shelves & locations', 'catalog.view'], ['#/not-on-a-shelf', 'Not on a shelf', 'catalog.view'], ['#/flags', 'Flagged books', 'flags.review']]],
  ['Office', [['#/reports', 'Reports', 'reports.view'], ['#/charts', 'Charts', 'reports.view'], ['#/reminders', 'Overdue reminders', 'reports.view'], ['#/finance', 'Approvals', 'finance.approve'], ['#/reviews', 'Student reviews', 'reviews.moderate'], ['#/year-end', 'End of year', 'borrowers.archive'],
    ['#/import', 'Import', 'borrowers.import', 'catalog.edit']]],
  ['Administration', [['#/admin', 'Settings', 'settings.manage'], ['#/accounts', 'Staff & roles', 'accounts.manage'], ['#/connect', 'Connect a phone', 'settings.manage'], ['#/chromebooks', 'Connect student Chromebooks', 'settings.manage'], ['#/backups', 'Backups', 'backup.manage'],
    ['#/sync', 'Sync conflicts', 'sync.resolve'], ['#/audit', 'Audit log', 'audit.view'], ['#/status', 'System status', 'dashboard.view'], ['#/network', 'Network check', 'catalog.view']]],
];

function shell(content) {
  const hash = location.hash || '#/';
  // On phones the menu folds away behind a "Menu" button so the page content comes first.
  const menuBtn = h('button', { type: 'button', class: 'menu-toggle', 'aria-expanded': 'false', 'aria-controls': 'navlinks', onclick: () => {
    const open = nav.classList.toggle('open'); menuBtn.setAttribute('aria-expanded', String(open)); menuBtn.textContent = open ? 'Close menu' : 'Menu';
  } }, 'Menu');
  const nav = h('nav', { class: 'side', 'aria-label': 'Main' }, h('div', { class: 'brand-row' }, h('div', { class: 'brand' }, meta?.settings.library_name ?? 'Library',
      meta?.address ? h('div', { class: 'address', title: 'Phones and laptops on this Wi-Fi can open the library at this address' }, meta.address) : null), menuBtn),
    h('div', { class: 'links', id: 'navlinks' }, NAV.map(([g, links]) => {
      const vis = links.filter(l => l.slice(2).some(can));
      return vis.length ? [h('div', { class: 'grp' }, g), vis.map(([href, label]) => h('a', { href, 'aria-current': hash === href || (href !== '#/' && hash.startsWith(href + '/') && href !== '#/catalog') || (href === '#/catalog' && /^#\/catalog(\?|$|\/\d)/.test(hash)) ? 'page' : null }, label))] : null;
    })));
  const theme = select('theme', [['system', 'Theme: system'], ['light', 'Theme: light'], ['dark', 'Theme: dark']], localStorage.getItem('theme') ?? 'system',
    { 'aria-label': 'Appearance', style: 'width:auto', onchange: (e) => { const v = e.target.value; try { localStorage.setItem('theme', v); } catch {} if (v === 'system') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = v; } });
  const top = h('header', { class: 'top' }, h('span', { class: 'muted small' }, `Signed in as ${me.display_name} (${me.role})`),
    h('div', { class: 'row' }, theme, h('button', { onclick: changePassword }, 'Change password'), me.on_host ? h('button', { onclick: stopLibrary }, 'Stop library') : null, h('button', { onclick: async () => { await post('/api/auth/logout'); location.hash = '#/'; boot(); } }, 'Sign out')));
  const navScroll = document.querySelector('nav.side')?.scrollTop ?? 0;      // keep the menu where it was when changing pages
  clear(root).append(h('div', { class: 'layout' }, nav, h('main', { id: 'main', tabindex: '-1' }, top, content)), h('div', { id: 'net' }));
  nav.scrollTop = navScroll;
  offlineQueue.renderIndicator();
}

async function changePassword(forced) {
  const r = await dialog(forced === true ? 'Choose a new password' : 'Change password', h('div', {},
    forced === true ? h('p', {}, 'You are using a temporary password. Choose your own before continuing.') : null,
    field('Current password', input('current', '', { type: 'password', required: true, autocomplete: 'current-password' })),
    field('New password', input('next', '', { type: 'password', required: true, minlength: 10, autocomplete: 'new-password' }), 'at least 10 characters'),
    field('Repeat new password', input('again', '', { type: 'password', required: true, autocomplete: 'new-password' }))), { submit: 'Change password' });
  if (!r) { if (forced === true) boot(); return; }
  if (r.next !== r.again) { alert('The new passwords do not match.'); return changePassword(forced); }
  try { await post('/api/auth/password', { current: r.current, next: r.next }); announce('Password changed.'); boot(); }
  catch (e) { alert(`${e.message} ${e.action ?? ''}`); changePassword(forced); }
}

function setupView(onHost) {
  if (!onHost) {
    clear(root).append(h('main', { id: 'main', class: 'login' }, h('div', { class: 'card' }, h('h1', {}, 'Library not set up yet'),
      h('p', {}, 'The first administrator account must be created on the library computer itself. Open the library there to finish setup.'))));
    return;
  }
  const err = h('div');
  const form = h('form', { class: 'card', onsubmit: async (e) => {
    e.preventDefault(); clear(err);
    try { await post('/api/setup', formData(form)); boot(); } catch (x) { err.append(errorBox(x)); }
  } }, h('h1', {}, 'Welcome — set up your library'),
    h('p', {}, 'Create the first administrator account. You will use it to add other staff, set loan rules and make backups.'),
    field('Your name', input('display_name', '', { required: true, autocomplete: 'name' })),
    field('Username', input('username', '', { required: true, autocomplete: 'username' }), 'e.g. jsmith'),
    field('Password', input('password', '', { type: 'password', required: true, minlength: 10, autocomplete: 'new-password' }), 'at least 10 characters'),
    field('Repeat password', input('password_again', '', { type: 'password', required: true, autocomplete: 'new-password' })),
    alertBox('warn', 'Write this password down and keep it somewhere safe.', 'If it is lost, see “Emergency administrator recovery” in the Administrator guide.'),
    err, h('button', { class: 'primary', type: 'submit' }, 'Create administrator and start'));
  clear(root).append(h('main', { id: 'main', class: 'login' }, form, moveInCard()));
  form.display_name.focus();
}

/** On a brand-new copy: bring in a library exported from the old computer (“Move to another computer”). */
function moveInCard() {
  const out = h('div');
  const file = h('input', { type: 'file', accept: '.aslmove', required: true, id: 'move-file' });
  const pass = input('passphrase', '', { type: 'password', required: true, autocomplete: 'off' });
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault(); clear(out);
    const f = file.files?.[0];
    if (!f) return;
    const btn = form.querySelector('button'); btn.disabled = true;
    out.append(alertBox('info', 'Checking the file…', 'Large libraries can take a minute.'));
    try {
      const r = await api('POST', '/api/transfer/import', f, { raw: true, headers: { 'Content-Type': 'application/octet-stream', 'X-Transfer-Passphrase': encodeURIComponent(pass.value) } });
      const n = r.counts ?? {};
      clear(out).append(alertBox('ok', 'Library checked and ready.', `${n.editions ?? 0} titles, ${n.copies ?? 0} copies, ${n.borrowers ?? 0} students and ${r.covers} covers from version ${r.from_version}.`));
      if (!r.restarting) return out.append(alertBox('warn', 'Now restart the library (Stop, then Start) to finish the move.'));
      out.append(alertBox('info', 'Restarting with your library…', 'Sign in with your usual username and password when the sign-in page appears.'));
      let tries = 0;
      const tick = async () => { tries++; try { const h2 = await fetch('/health', { cache: 'no-store' }); if (h2.ok && tries > 2) return location.reload(); } catch { /* restarting */ }
        if (tries < 60) setTimeout(tick, 1000); else out.append(alertBox('err', 'The library did not come back by itself.', 'Double-click “Start Library” on this computer.')); };
      setTimeout(tick, 2000);
    } catch (x) { clear(out).append(errorBox(x)); btn.disabled = false; }
  } },
    h('div', { class: 'field' }, h('label', { for: 'move-file' }, 'Library move file (.aslmove)'), file),
    field('Passphrase chosen when the file was made', pass),
    h('button', { type: 'submit' }, 'Bring in my library'));
  return h('details', { class: 'card' }, h('summary', {}, h('strong', {}, 'Moving from another computer?')),
    h('p', {}, 'On the old computer: Backups → “Move to another computer”. Copy that file here (USB drive), then choose it below. Your books, students, history, covers, staff accounts and phone settings all come with it.'),
    form, out);
}

async function loginView(msg) {
  const ssoErr = new URLSearchParams(location.search).get('sso_error');
  if (ssoErr) history.replaceState(null, '', '/' + location.hash);
  const err = h('div', {}, msg ? alertBox('info', msg) : null, ssoErr ? alertBox('err', ssoErr) : null);
  let opts = { google: false };
  try { opts = await get('/api/auth/options'); } catch { /* offline: password form still shown */ }
  const form = h('form', { class: 'card', onsubmit: async (e) => {
    e.preventDefault(); clear(err);
    try { await post('/api/auth/login', formData(form)); boot(); }
    catch (x) { err.append(errorBox(x)); form.password.value = ''; form.password.focus(); }
  } }, h('h1', {}, 'Library staff sign-in'),
    opts.google ? [h('a', { class: 'btn primary', href: '/auth/google/start', style: 'display:block;text-align:center;margin-bottom:14px' }, `Sign in with Google (@${opts.google_domain})`),
      h('p', { class: 'small muted', style: 'text-align:center' }, 'or use a library username and password')] : null,
    field('Username', input('username', '', { required: true, autocomplete: 'username' })),
    field('Password', input('password', '', { type: 'password', required: true, autocomplete: 'current-password' })),
    err, h('button', { class: 'primary', type: 'submit' }, 'Sign in'),
    h('p', { class: 'small muted' }, 'Looking for books? ', h('a', { href: '/catalog' }, 'Search the public catalog')));
  clear(root).append(h('main', { id: 'main', class: 'login' }, form));
  if (!opts.google) form.username.focus();
}

// ------------------------------------------------------------------ router
const routes = [
  [/^#\/?$/, dashboardView], [/^#\/checkout$/, checkoutView], [/^#\/return$/, returnView], [/^#\/holds$/, holdsView],
  [/^#\/borrowers(\?.*)?$/, borrowersView], [/^#\/borrowers\/(\d+)$/, borrowerView], [/^#\/catalog\/new(\?.*)?$/, newEditionView], [/^#\/catalog\/quick$/, quickAddView], [/^#\/catalog\/(\d+)$/, editionView],
  [/^#\/catalog(\?.*)?$/, catalogView], [/^#\/comics$/, () => catalogView('?comics=1')], [/^#\/copies$/, copiesView], [/^#\/copy\/([A-Za-z0-9]+)$/, copyView],
  [/^#\/series\/(\d+)$/, seriesView], [/^#\/inventory$/, inventoryListView], [/^#\/inventory\/(\d+)$/, inventoryView],
  [/^#\/reports$/, reportsView], [/^#\/reports\/(\w+)(\?.*)?$/, reportView], [/^#\/reminders$/, remindersView], [/^#\/finance$/, approvalsView],
  [/^#\/import$/, importView], [/^#\/admin$/, adminView], [/^#\/erase-books$/, () => page('Erase all books', eraseAllBox())], [/^#\/accounts$/, accountsView], [/^#\/backups$/, backupsView], [/^#\/connect$/, () => connectView('phone')], [/^#\/chromebooks$/, () => connectView('chromebook')], [/^#\/sync$/, syncView],
  [/^#\/audit$/, auditView], [/^#\/year-end$/, yearEndView], [/^#\/charts$/, chartsView], [/^#\/reviews(\?.*)?$/, reviewsView], [/^#\/flags(\?.*)?$/, flagsView], [/^#\/shelves$/, shelvesView], [/^#\/not-on-a-shelf$/, unshelvedView], [/^#\/status$/, statusView], [/^#\/network$/, networkView],
];
let navigated = false;
let pagesVisited = 0;      // pages opened in this window: “← Back” returns to the last one when there is one
/** Pages one level down get “← Back” (the library's own window has no browser back button): their parent page. */
const PARENTS = [[/^#\/reports\/\w+/, '#/reports'], [/^#\/catalog\/\d+$/, '#/catalog'], [/^#\/copy\//, '#/copies'], [/^#\/borrowers\/\d+$/, '#/borrowers'],
  [/^#\/series\/\d+$/, '#/catalog'], [/^#\/inventory\/\d+$/, '#/inventory']];
function backButton(hash) {
  const parent = PARENTS.find(([re]) => re.test(hash))?.[1];
  if (!parent) return null;
  return h('a', { class: 'back-link noprint', href: parent, onclick: (e) => { if (pagesVisited > 1) { e.preventDefault(); history.back(); } } }, '← Back');
}
let flash = null;          // a message to show on the next page, e.g. “Deleted …” after leaving a deleted book
async function route() {
  if (!me) return;
  const hash = location.hash || '#/';
  for (const [re, view] of routes) {
    const m = hash.match(re);
    if (m) {
      // A window (dialog) left open belongs to the page being left: close it.
      document.querySelectorAll('dialog[open]').forEach(d => d.close());
      const box = h('div', {}, h('p', { class: 'muted' }, 'Loading…'));
      shell(box);
      pagesVisited++;
      try {
        const content = await view(...m.slice(1)); clear(box).append(content);
        const back = backButton(hash); if (back) box.querySelector('h1')?.before(back);
        if (flash) { box.querySelector('h1')?.after(flash); flash = null; }
      }
      catch (e) { clear(box).append(e instanceof ApiError || e instanceof OfflineError ? errorBox(e) : alertBox('err', 'This page could not be displayed.', String(e.message))); }
      if (navigated) document.getElementById('main')?.focus({ preventScroll: true }); // move focus for screen readers on navigation
      navigated = true;
      return;
    }
  }
  shell(alertBox('warn', 'Page not found.'));
}

async function boot() {
  try { me = (await api('GET', '/api/auth/me', undefined, { quiet: true })).user; } catch (e) { me = null; if (e instanceof OfflineError) return clear(root).append(errorBox(e)); }
  if (!me) {
    let setup = null;
    try { setup = await get('/api/setup'); } catch { /* fall through to sign-in */ }
    if (setup?.needs_setup) return setupView(setup.on_host);
    return loginView();
  }
  if (me.kiosk) return kioskView();
  if (me.must_change_pw) { clear(root).append(h('main', { id: 'main', class: 'login' }, h('p', {}, 'Password change required.'))); return changePassword(true); }
  meta = await get('/api/meta');
  route();
}
window.addEventListener('hashchange', route);
window.addEventListener('signed-out', () => { me = null; loginView('Your session ended. Please sign in again.'); });
window.addEventListener('must-change-password', () => boot());
boot();

const page = (title, ...content) => h('div', {}, h('h1', {}, title), ...content);
const reload = () => route();
const link = (href, text) => h('a', { href }, text);
/** Shelf picker for copies (shelves are made on the Shelves page or in Quick add). */
const shelfLabel = (s) => `${s.name}${s.storage ? ' (storage)' : ''}${s.full ? ' (full)' : ''}`;
const shelfSelect = (name, value = '') => select(name, [['', 'Not on a shelf'], ...(meta.shelves ?? []).map(s => [String(s.id), shelfLabel(s)])], value == null ? '' : String(value));

// ------------------------------------------------------------------ dashboard
async function dashboardView() {
  const d = await get('/api/dashboard');
  const s = d.stats;
  const stat = (n, l, href) => h('a', { class: 'stat', href: href ?? '#/' }, h('div', { class: 'n' }, n), h('div', { class: 'l' }, l));
  // Every August, on the library computer: time to move grades up for the new school year.
  const reminder = d.year_end_reminder ? h('div', { class: 'alert warn year-end-reminder', role: 'status' },
    h('strong', {}, '📅 New school year'), h('div', {}, d.year_end_reminder.text),
    h('div', { class: 'row', style: 'margin-top:8px' },
      h('a', { class: 'btn primary', href: '#/year-end' }, 'Open End of year'),
      h('button', { type: 'button', onclick: async () => { await post('/api/year-end/reminder', { action: 'snooze' }); reload(); } }, 'Remind me next week'),
      h('button', { type: 'button', onclick: async () => { await post('/api/year-end/reminder', { action: 'done' }); reload(); } }, 'Already done this year'))) : null;
  return page('Dashboard', reminder,
    h('div', { class: 'grid' }, stat(s.copies_total, 'Physical copies', '#/copies'), stat(s.editions_total, 'Titles / editions', '#/catalog'),
      stat(s.copies_available, 'Available copies', '#/copies'), stat(s.copies_checked_out, 'Checked out', '#/reports/overdue'),
      stat(s.loans_overdue, 'Overdue loans', '#/reports/overdue'), stat(money(s.fines_outstanding_cents), 'Outstanding fines', '#/reports/fees'),
      stat(s.holds_ready, 'Holds awaiting pickup', '#/holds'), stat(s.inventory_discrepancies, 'Inventory items to review', '#/inventory'), d.flags_open != null ? stat(d.flags_open, 'Flagged books to review', '#/flags') : null),
    h('h2', {}, 'Quick actions'),
    h('div', { class: 'actions' }, [['#/catalog/new', 'Add a book', 'catalog.edit'], ['#/catalog/quick', 'Quick add', 'catalog.edit'], ['#/copies', 'Scan a barcode', 'catalog.view'], ['#/checkout', 'Check out books', 'circulation.checkout'],
      ['#/return', 'Process a return', 'circulation.return'], ['#/catalog', 'Search the catalog', 'catalog.view'], ['#/holds', 'Manage holds', 'holds.manage'],
      ['#/inventory', 'Run inventory', 'inventory.scan'], ['#/reports', 'View reports', 'reports.view']].filter(a => can(a[2])).map(([href, t]) => h('a', { href }, t))),
    h('h2', {}, 'Needs attention'),
    d.attention.length ? d.attention.map(a => alertBox(a.level === 'error' ? 'err' : a.level, a.text, a.link ? link(a.link, 'Open') : null)) : alertBox('ok', 'Nothing needs attention right now.'),
    h('h2', {}, 'Recent activity'),
    table([{ key: 'occurred_at', label: 'When', render: r => fmtTime(r.occurred_at) }, { key: 'action', label: 'Action', render: r => r.action.replace(/[._]/g, ' ') },
      { key: 'entity_id', label: 'Record' }, { key: 'staff', label: 'Staff' }], d.recent, { empty: 'No activity yet.' }));
}

// ------------------------------------------------------------------ borrower picker (name search)
/**
 * Pick one of the cover pictures the book services found (or none). Each shows where it came from and how big it is;
 * pictures that fail to load are dropped. `value()` is the chosen URL or null.
 */
function coverChooser(covers, { selected = 0, noneLabel = 'No cover picture' } = {}) {
  const name = `cover-${Math.random().toString(36).slice(2)}`;
  const status = h('p', { class: 'small muted' });
  const choices = covers.map((c, i) => {
    const radio = h('input', { type: 'radio', name, value: c.url, checked: i === selected });
    const size = h('span', { class: 'small muted' });
    const img = h('img', { src: c.url, alt: `Cover from ${c.source}`, loading: 'lazy',
      onload: () => { size.textContent = `${img.naturalWidth}×${img.naturalHeight}`; },
      onerror: () => { const wasChecked = radio.checked; label.remove(); if (wasChecked) box.querySelector('input')?.click(); } });
    const label = h('label', { class: 'cover-choice' }, img, h('span', {}, radio, ' ', c.source, c.note ? ` (${c.note})` : ''), size);
    return label;
  });
  const none = h('label', { class: 'cover-choice cover-none' }, h('div', { class: 'cover-blank', 'aria-hidden': 'true' }, '—'),
    h('span', {}, h('input', { type: 'radio', name, value: '', checked: selected < 0 || !covers.length }), ' ', noneLabel));
  const box = h('div', { class: 'cover-choices', role: 'radiogroup', 'aria-label': 'Cover picture' }, choices, none);
  return { el: h('div', {}, box, status), value: () => box.querySelector('input:checked')?.value || null };
}

/**
 * Check out: borrowing for a student or for a staff member (the people in Staff & roles). Staff get their own
 * borrowing record the first time, with staff loan rules; they never appear in the Students list.
 */
function whoPicker(onPick) {
  const KEY = 'asl-checkout-who';
  let who = 'students';
  try { if (localStorage.getItem(KEY) === 'staff') who = 'staff'; } catch { /* default */ }
  const body = h('div');
  const tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Borrowing for' });
  const staffList = async () => {
    const people = await get('/api/checkout/staff');
    const q = input('staffq', '', { placeholder: 'Type part of a name', autocomplete: 'off' });
    const list = h('div');
    const show = () => {
      const t = q.value.trim().toLowerCase();
      const rows = people.filter(p => !t || `${p.display_name} ${p.username} ${p.role}`.toLowerCase().includes(t));
      clear(list).append(table([
        { key: 'display_name', label: 'Name' }, { key: 'role', label: 'Role' },
        { key: 'active_loans', label: 'Books out', render: p => [String(p.active_loans), p.overdue_loans ? h('span', {}, ' ', badge('overdue')) : null] },
        { key: 'x', label: '', sort: false, render: p => h('button', { class: 'primary', onclick: async () => {
          try { const b = await post(`/api/checkout/staff/${p.id}`); onPick({ id: b.id }); } catch (x) { alert(x.message); }
        } }, 'Select') }], rows, { empty: people.length ? 'No staff member matches.' : 'No staff yet. Add them in Staff & roles.' }));
    };
    q.addEventListener('input', show); show();
    setTimeout(() => q.focus(), 0);
    return h('div', {}, field('Find staff member', q), list,
      h('p', { class: 'small muted' }, 'These are the people in Staff & roles. Staff loan rules apply (an administrator can change them in Settings → Borrowing rules → Staff).'));
  };
  const draw = async () => {
    try { localStorage.setItem(KEY, who); } catch { /* remembered for this visit only */ }
    clear(tabs).append(...[['students', 'Students'], ['staff', 'Staff']].map(([k, label]) =>
      h('button', { type: 'button', role: 'tab', 'aria-selected': String(who === k), class: who === k ? 'tab active' : 'tab', onclick: () => { who = k; draw(); } }, label)));
    clear(body).append(who === 'staff' ? await staffList() : borrowerPicker(onPick));
  };
  draw();
  return h('div', {}, tabs, body);
}

function borrowerPicker(onPick, { includeArchived = false } = {}) {
  const results = h('div');
  const inp = input('q', '', { placeholder: 'First or last name', autocomplete: 'off' });
  let t;
  const search = async () => {
    const q = inp.value.trim();
    if (q.length < 2) return clear(results);
    const rows = await get(`/api/borrowers?q=${encodeURIComponent(q)}${includeArchived ? '&archived=1' : ''}`);
    clear(results).append(table([
      { key: 'last_name', label: 'Name', render: r => `${r.last_name}, ${r.first_name}` }, { key: 'grade', label: 'Grade' },
      { key: 'library_id', label: 'Library ID' }, { key: 'active_loans', label: 'Books out', render: r => [String(r.active_loans), r.overdue_loans ? h('span', {}, ' ', badge('overdue')) : null] },
      { key: 'status', label: 'Status', render: r => badge(r.status) },
      { key: 'x', label: '', sort: false, render: r => h('button', { class: 'primary', onclick: () => onPick(r) }, 'Select') }], rows, { empty: 'No matching students.' }));
  };
  inp.addEventListener('input', () => { clearTimeout(t); t = setTimeout(search, 200); });
  // A scanned library card (USB scanners type the ID and press Enter) selects the student straight away.
  const pickCard = async (id) => {
    const rows = await get(`/api/borrowers?q=${encodeURIComponent(id)}${includeArchived ? '&archived=1' : ''}`);
    // Cards printed before IDs changed say B000012: that is STU00012 now.
    const old = id.toUpperCase().match(/^B(\d{6})$/), want = old ? 'STU' + String(Number(old[1])).padStart(5, '0') : id.toUpperCase();
    const hit = rows.find(r => r.library_id === want);
    if (hit) onPick(hit); else clear(results).append(alertBox('warn', `No active student has library card ${id}.`));
  };
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); const v = inp.value.trim(); if (/^(STU\d{5,}|B\d{6})$/i.test(v)) pickCard(v); else search(); } });
  const cam = cameraScanButton('Scan library card', (v) => pickCard(v), { once: true, accept: (v) => /^(STU\d{5,}|B\d{6})$/.test(v),
    hint: 'Point the camera at the barcode on the student’s library card.', rejectHint: 'That isn’t a library card barcode.' });
  setTimeout(() => inp.focus(), 0);
  return h('div', {}, field('Find student by name (or scan a library card)', inp), cam ? h('div', {}, cam.button, cam.box) : null, results);
}

async function printCards() {
  const g = await get('/api/borrowers/groups');
  const portalOn = meta.settings.student_portal_enabled === 'true';
  const d = await dialog('Print library cards', h('div', {},
    field('Which students?', select('who', [['all', 'All active students'], ...g.grades.map(x => [`grade:${x}`, `Grade ${x}`])])),
    can('portal.manage') && portalOn ? h('label', { style: 'font-weight:400' }, h('input', { type: 'checkbox', name: 'codes', value: '1', checked: true }),
      ' Include usernames and new passwords (older passwords for these students stop working)') : null,
    h('p', { class: 'small muted' }, 'Cards are credit-card size, 10 per letter sheet. Cardstock works best.')), { submit: 'Open printable cards' });
  if (!d) return;
  const [kind, val] = d.who === 'all' ? ['all', '1'] : [d.who.split(':')[0], d.who.slice(d.who.indexOf(':') + 1)];
  window.open(`/library-cards?${kind}=${encodeURIComponent(val)}${d.codes ? '&codes=1' : ''}`, '_blank');
}

// ------------------------------------------------------------------ checkout
const wsMode = () => { try { return localStorage.getItem('asl-checkout-mode'); } catch { return null; } };
/** “Are you sure?” for books rated older than the student (from their grade). True = check out anyway. */
async function confirmAgeCheck(e) {
  const d = e.details ?? {};
  const body = h('div', {},
    h('p', {}, h('strong', {}, `${d.student} is in ${d.items?.[0]?.grade} (about ${d.items?.[0]?.student_age}).`)),
    h('ul', {}, (d.items ?? []).map(i => h('li', {}, h('strong', {}, i.title ?? i.copy_code), ` is rated `, h('span', { class: 'badge b-warn age-badge' }, i.rating), '.'))),
    h('p', {}, 'Check it out anyway? This is noted in the activity log.'));
  return !!(await dialog('Are you sure?', body, { submit: 'Check it out anyway' }));
}
async function checkoutView() {
  let borrower = null, mode = wsMode() ?? me.checkout_mode, pending = [];
  const box = h('div');
  const draw = async () => {
    clear(box);
    if (!borrower) { box.append(h('div', { class: 'card' }, h('h2', {}, '1. Who is borrowing?'), whoPicker(b => { borrower = b; draw(); }))); return; }
    const full = await get(`/api/borrowers/${borrower.id}`);
    const out = h('div', { 'aria-live': 'polite' });
    const header = h('div', { class: 'card' }, h('div', { class: 'row', style: 'justify-content:space-between' },
      h('div', {}, h('div', { class: 'result-big' }, h('strong', {}, `${full.first_name} ${full.last_name}`)),
        h('div', { class: 'muted' }, full.staff_account_id ? 'Staff' : `${full.library_id} · ${full.category}${full.grade ? ' · Grade ' + full.grade : ''}`),
        h('div', {}, `${full.loans.filter(l => l.status === 'active').length} of ${full.checkout_limit} books checked out`,
          full.loans.some(l => l.is_overdue) ? h('span', {}, ' ', badge('overdue'), ' Has overdue books — checkout is blocked until they are returned.') : null)),
      h('div', { class: 'row' }, h('button', { onclick: () => { borrower = null; pending = []; draw(); } }, full.staff_account_id ? 'Change person' : 'Change student'),
        select('mode', [['immediate', 'Immediate checkout'], ['batch', 'Batch: review then confirm']], mode, { 'aria-label': 'Checkout mode (remembered on this computer)', style: 'width:auto',
          onchange: (e) => { mode = e.target.value; try { localStorage.setItem('asl-checkout-mode', mode); } catch {} pending = []; draw(); } }))));
    box.append(header);
    if (full.status !== 'active') { box.append(alertBox('err', 'This student is archived and cannot check out books.')); return; }
    if (mode === 'immediate') {
      let scannedFn = null;
      box.append(h('div', { class: 'card' }, h('h2', {}, '2. Scan books'), scanInput(scannedFn = async function scanned(code, picture) {
        const body = { borrower_id: borrower.id, codes: [code], client_txn_id: uid(), client_time: new Date().toISOString() };
        try {
          let r;
          try { r = await post('/api/checkout', body); }
          catch (e) {
            if (e.code !== 'age_check') throw e;
            if (!await confirmAgeCheck(e)) { out.prepend(alertBox('info', `Not checked out: ${e.details?.items?.[0]?.title ?? code}.`)); return; }
            Object.assign(body, { client_txn_id: uid(), confirm_age: true });
            r = await post('/api/checkout', body);
          }
          const l = r.loans[0];
          out.prepend(alertBox('ok', `Checked out ${l.copy_code}: ${l.title}`, `Due ${fmtDate(l.due_date)}${l.fulfilled_hold ? ' · hold fulfilled' : ''}${l.via_isbn ? ' · matched by ISBN' : ''}`));
          announce(`Checked out ${l.title}. Due ${fmtDate(l.due_date)}`);
        } catch (e) {
          if (e instanceof OfflineError) {
            offlineQueue.add('checkout', '/api/checkout', body, `Checkout ${code} to ${full.first_name} ${full.last_name}`);
            out.prepend(alertBox('warn', `Server unreachable — checkout of ${code} saved as PENDING SYNCHRONIZATION.`, 'It is NOT confirmed: the host will recheck limits, holds and availability when it is back, and may refuse it. Write the copy ID on the paper backup sheet.'));
          } else {
            const store = e.details?.items?.[0]?.store_unlinked;
            if (store && await linkStoreCodeDialog(store, picture)) return scanned(code);
            out.prepend(errorBox(e)); announce(e.message);
          }
        }
      }), coverFinder('checkout', (code) => scannedFn(code)), out));
    } else {
      const list = h('div');
      const pictures = new Map();          // camera pictures of scanned books (to read an older paperback's ISBN)
      const confirmBtn = h('button', { class: 'primary', disabled: true }, 'Confirm checkout');
      const validate = async () => {
        if (!pending.length) { clear(list).append(h('p', { class: 'muted' }, 'No books scanned yet.')); confirmBtn.disabled = true; return; }
        const v = await post('/api/checkout/validate', { borrower_id: borrower.id, codes: pending });
        clear(list).append(
          v.borrower_problems.map(p => alertBox('err', p)),
          table([{ key: 'copy_code', label: 'Copy ID', render: r => r.via_isbn ? [r.ok ? r.copy_code : '—', h('div', { class: 'small muted' }, `scanned ISBN ${r.scanned}`)] : r.copy_code }, { key: 'title', label: 'Title' },
            { key: 'ok', label: 'Check', render: r => !r.ok ? h('span', {}, badge('failed'), ' ', r.problem)
              : r.age_check ? h('span', {}, h('span', { class: 'badge b-warn age-badge' }, r.age_check.rating), ` older than ${r.age_check.grade} — you’ll be asked to confirm`)
              : h('span', {}, badge('available'), ' OK') },
            { key: 'x', label: '', sort: false, render: r => h('div', { class: 'row' }, r.store_unlinked ? h('button', { class: 'primary', onclick: async () => { if (await linkStoreCodeDialog(r.store_unlinked, pictures.get(String(r.scanned ?? '').toUpperCase()))) validate(); } }, 'Link') : null,
              h('button', { onclick: () => { pending.splice(r.idx, 1); validate(); } }, 'Remove')) }], v.items.map((it, idx) => ({ ...it, idx })), { sortable: false }));
        confirmBtn.disabled = !v.ok;
      };
      confirmBtn.onclick = async () => {
        try {
          let r;
          try { r = await post('/api/checkout', { borrower_id: borrower.id, codes: pending, client_txn_id: uid() }); }
          catch (e) {
            if (e.code !== 'age_check') throw e;
            if (!await confirmAgeCheck(e)) return;
            r = await post('/api/checkout', { borrower_id: borrower.id, codes: pending, client_txn_id: uid(), confirm_age: true });
          }
          out.prepend(alertBox('ok', `Checked out ${r.loans.length} book(s). Due ${fmtDate(r.due_date)}.`, h('ul', {}, r.loans.map(l => h('li', {}, `${l.copy_code}: ${l.title}`)))));
          announce(`Checked out ${r.loans.length} books`); pending = []; validate();
        } catch (e) { out.prepend(errorBox(e)); }
      };
      box.append(h('div', { class: 'card' }, h('h2', {}, '2. Scan all books, then confirm'),
        scanInput((code, picture) => { pending.push(code); if (picture) pictures.set(code.toUpperCase(), picture); validate(); }),
        coverFinder('checkout', (code) => { pending.push(code); validate(); }), list, h('div', { class: 'row', style: 'margin-top:10px' }, confirmBtn,
          h('button', { onclick: () => { pending = []; validate(); } }, 'Clear list')), out));
      validate();
    }
  };
  await draw();
  return page('Check out', box, offlineQueue.panel());
}

// ------------------------------------------------------------------ returns (works offline: queued with a unique ID)
// Stop the whole library program (library computer only). Phones and other computers disconnect too.
async function stopLibrary() {
  if (!await confirmDialog('Stop the library?', 'This turns the library program off. Phones, tablets and other computers using it will disconnect. Everything is already saved. To start it again, click the Apple Springs Library icon.', 'Stop library')) return;
  try { await post('/api/system/stop'); } catch (e) { return alert(e.message); }
  clear(root).append(h('main', { id: 'main', class: 'login' }, h('div', { class: 'card' }, h('h1', {}, 'The library is stopped'),
    h('p', {}, 'Everything is saved. You can close this window.'), h('p', {}, 'To start it again, click the Apple Springs Library icon on the desktop or in the applications menu.'))));
  setTimeout(() => window.close(), 1500);
}

// ------------------------------------------------------------------ self-service return station
function kioskView() {
  const result = h('div', { class: 'kiosk-result', 'aria-live': 'assertive' });
  let clearTimer;
  const show = (kind, title, ...lines) => {
    clear(result).append(h('div', { class: `alert ${kind}` }, h('div', { class: 'kiosk-big' }, title), ...lines.filter(Boolean).map(l => h('div', { class: 'kiosk-line' }, l))));
    clearTimeout(clearTimer); clearTimer = setTimeout(() => clear(result), 10000);
  };
  const doReturn = async (code) => {
    try {
      const r = await post('/api/return', { copy_code: code });
      show(r.give_to_librarian || r.late ? 'warn' : 'ok', r.message, `“${r.title}”`, r.instruction);
      navigator.vibrate?.(80);
    } catch (e) { show('err', e.message, e.action); }
  };
  const exit = async () => {
    const d = await dialog('Staff: close the return station', h('div', {}, field('Staff username', input('username', '', { required: true, autocomplete: 'off' })),
      field('Password', input('password', '', { type: 'password', required: true, autocomplete: 'off' }))), { submit: 'Close station' });
    if (!d) return;
    try { await post('/api/kiosk/exit', d); location.hash = '#/return'; boot(); } catch (e) { show('err', e.message, e.action); }
  };
  clear(root).append(h('main', { id: 'main', class: 'kiosk' },
    h('h1', {}, `${meta?.settings.library_name ?? 'Library'} — return your books here`),
    h('p', { class: 'kiosk-line' }, 'Scan the barcode on the back of the book, or on its library label. One book at a time.'),
    h('div', { class: 'card' }, scanInput(doReturn, { label: 'Scan a book to return it', placeholder: '' })), result,
    h('button', { class: 'kiosk-exit', onclick: exit }, 'Staff')));
}

async function returnView() {
  const out = h('div', { 'aria-live': 'polite' });
  const damaged = h('input', { type: 'checkbox', id: 'dmg' });
  const show = (r) => {
    const p = r.placement;
    out.prepend(alertBox(p.status === 'held_for_pickup' || p.status === 'damaged' ? 'warn' : 'ok', `Returned ${r.copy_code}: ${r.title}${r.via_isbn ? ' (matched by ISBN)' : ''}`,
      h('div', {}, `Effective return date ${fmtDate(r.effective_return_date)} · due ${fmtDate(r.due_date)} · `,
        r.overdue_charge_cents ? h('strong', {}, `${r.days_overdue} day(s) late — overdue charge ${money(r.overdue_charge_cents)}`) : 'on time, no charge'),
      p.status === 'held_for_pickup' ? h('div', { class: 'result-big' }, h('strong', {}, `➜ Place on the HOLDS SHELF for ${p.borrower.name} (${p.borrower.library_id}). Pickup by ${fmtDate(p.pickup_deadline)}.`)) : null,
      p.status === 'damaged' ? h('div', {}, 'Marked damaged — set aside for repair review.') : null,
      p.status === 'available' ? h('div', {}, 'Return to shelf.') : null, r.replayed ? h('div', {}, '(Already confirmed earlier — not applied twice.)') : null));
    announce(`Returned ${r.title}`);
  };
  const doReturn = async (code, picture) => {
    const body = { copy_code: code, damaged: damaged.checked, client_txn_id: uid(), client_time: new Date().toISOString() };
    if (damaged.checked) {
      const r = await dialog('Describe the damage', field('Damage notes', textarea('notes', '', { required: true })), { submit: 'Return as damaged' });
      if (!r) return; body.damage_notes = r.notes;
    }
    try { show(await post('/api/return', body)); }
    catch (e) {
      if (e.code === 'store_unlinked' && await linkStoreCodeDialog(e.details.store_code, picture)) return doReturn(code);
      if (e.code === 'choose_loan') {
        const box = alertBox('warn', e.message, e.action, h('div', {}, e.details.candidates.map(c => h('div', { class: 'row', style: 'margin:6px 0;align-items:center' },
          h('button', { class: 'primary', onclick: () => { box.remove(); doReturn(c.copy_code); } }, `${c.borrower}${c.grade ? ' (grade ' + c.grade + ')' : ''}`),
          h('span', { class: 'small muted' }, `due ${fmtDate(c.due_date)} · copy ${c.copy_code}`)))),
          h('button', { onclick: () => box.remove() }, 'Cancel'));
        out.prepend(box); return;
      }
      if (e instanceof OfflineError) { offlineQueue.add('return', '/api/return', body, `Return ${code}`); out.prepend(alertBox('warn', `Server unreachable — return of ${code} saved on this computer as PENDING SYNCHRONIZATION.`, 'It is not confirmed until the host accepts it. Keep the book aside until then.')); }
      else out.prepend(errorBox(e));
    }
    damaged.checked = false;
  };
  const kioskBtn = can('kiosk.start') ? h('button', { onclick: async () => {
    const d = await confirmDialog('Start the self-service return station', 'This computer will only accept returns until a staff member signs in to close it. Students will see book titles and simple instructions only — never other students’ names or fines. You will be signed out on this computer.', 'Start return station');
    if (!d) return;
    try { await post('/api/kiosk/start'); boot(); } catch (e) { alert(e.message); }
  } }, 'Start self-service return station') : null;
  return page('Return books', h('div', { class: 'row noprint', style: 'margin-bottom:8px' }, kioskBtn), h('div', { class: 'card' }, scanInput(doReturn), coverFinder('return', (code) => doReturn(code)),
    h('div', { class: 'row', style: 'margin-top:8px' }, h('label', { for: 'dmg', style: 'font-weight:400' }, damaged, ' This book is damaged')), out),
    offlineQueue.panel());
}

// ------------------------------------------------------------------ holds
async function holdsView() {
  const ready = await get('/api/holds/ready');
  return page('Holds',
    h('p', {}, 'To place a hold, open a title in the ', link('#/catalog', 'catalog'), '. Notifications are manual: contact the student and record the attempt.'),
    h('h2', {}, 'Ready for pickup (holds shelf)'),
    table([{ key: 'copy_code', label: 'Copy ID' }, { key: 'title', label: 'Title' },
      { key: 'last_name', label: 'For', render: r => link(`#/borrowers/${r.borrower_id}`, `${r.last_name}, ${r.first_name}`) }, { key: 'grade', label: 'Grade' },
      { key: 'pickup_deadline', label: 'Pick up by', render: r => [fmtDate(r.pickup_deadline), r.is_expired ? h('span', {}, ' ', badge('expired')) : null] },
      { key: 'contact_attempts', label: 'Contact attempts' },
      { key: 'x', label: '', sort: false, render: r => h('div', { class: 'row' },
        meta.messaging_enabled.length && can('messages.send') ? h('button', { onclick: async () => {
          try { const x = await post(`/api/holds/${r.id}/notify`); alert(x.outcomes.map(o => `${o.channel}: ${o.status === 'unconfirmed' ? 'accepted by mail server (delivery not confirmed)' : o.status}${o.error ? ' — ' + o.error : ''}`).join('\n')); reload(); }
          catch (e) { alert(`${e.message} ${e.action ?? ''}`); }
        } }, 'Send pickup notice') : null,
        h('button', { onclick: async () => { const d = await dialog('Record contact attempt', field('What was done', textarea('notes', '', { required: true, placeholder: 'e.g. Told the student’s teacher' }))); if (d) { await post(`/api/holds/${r.id}/contact`, d); reload(); } } }, 'Record contact'),
        h('button', { onclick: async () => { const d = await confirmDialog('Cancel hold', 'The copy will go to the next person in the queue, or back to the shelf.', 'Cancel hold', true); if (d) { await post(`/api/holds/${r.id}/cancel`, d).catch(e => alert(e.message)); reload(); } } }, 'Cancel')) }],
      ready, { empty: 'No holds are waiting for pickup.' }),
    h('p', { class: 'small muted' }, 'Expired holds are released automatically every hour (and at startup). To pick up: go to Check out, choose the student and scan the held copy.'));
}

// ------------------------------------------------------------------ borrowers
// The Students page: everyone in a list (A–Z by last name), narrowed as you type. The search, grade and page are kept
// in the address, so coming back from a student's page shows the same list.
async function borrowersView(qs = '') {
  const params = new URLSearchParams(qs.replace(/^\?/, ''));
  const add = can('borrowers.edit') ? h('button', { class: 'primary', onclick: async () => {
    const r = await dialog('Add student', borrowerForm({}), { submit: 'Add student' });
    if (r) { try { const b = await post('/api/borrowers', borrowerPayload(r)); location.hash = `#/borrowers/${b.id}`; } catch (e) { alert(`${e.message} ${e.action ?? ''}`); } }
  } }, 'Add student') : null;
  const q = input('q', params.get('q') ?? '', { type: 'search', placeholder: 'Name, ID, username or email', autocomplete: 'off' });
  // Until the grade list arrives, the grade from the address is the only choice, so it survives coming back here.
  const startGrade = params.get('grade') ?? '';
  const grade = select('grade', [['', 'All grades'], ...(startGrade ? [[startGrade, startGrade === '-' ? 'No grade' : `Grade ${startGrade}`]] : [])], startGrade);
  const archived = can('borrowers.archive') ? h('input', { type: 'checkbox', name: 'archived', checked: params.get('archived') === '1' }) : null;
  // Current students, or Graduates (each graduating class, kept after they're archived).
  let show = params.get('show') === 'graduates' ? 'graduates' : 'current';
  const startClass = params.get('class') ?? '';
  const klass = select('class', [['', 'All classes'], ...(startClass ? [[startClass, `Class of ${startClass}`]] : [])], startClass);
  const tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Which students' });
  const gradeField = field('Grade', grade), classField = field('Class', klass), archivedField = archived ? h('label', { style: 'font-weight:400' }, archived, ' Include archived') : null;
  const drawTabs = () => {
    clear(tabs).append(...[['current', 'Current students'], ['graduates', 'Graduates']].map(([k, label]) =>
      h('button', { type: 'button', role: 'tab', 'aria-selected': String(show === k), onclick: () => { if (show !== k) { show = k; drawTabs(); again(); } } }, label)));
    gradeField.hidden = show === 'graduates'; classField.hidden = show !== 'graduates';
    if (archivedField) archivedField.hidden = show === 'graduates';
  };
  const count = h('p', { class: 'small muted', role: 'status' }), list = h('div');
  let pageNo = Math.max(1, Number(params.get('page')) || 1), seq = 0, t;
  const open = (id) => { location.hash = `#/borrowers/${id}`; };
  const load = async () => {
    const mine = ++seq;
    const p = new URLSearchParams();
    if (show === 'graduates') p.set('show', 'graduates');
    if (q.value.trim()) p.set('q', q.value.trim());
    if (show === 'graduates') { if (klass.value) p.set('class', klass.value); }
    else { if (grade.value) p.set('grade', grade.value); if (archived?.checked) p.set('archived', '1'); }
    if (pageNo > 1) p.set('page', String(pageNo));
    history.replaceState(null, '', `#/borrowers${String(p) ? '?' + p : ''}`);   // remember the list without reloading the page
    const r = await get(`/api/borrowers/list?${p}`);
    if (mine !== seq) return;                                                // a newer search finished first
    if (grade.options.length !== r.grades.length + 2) {
      const want = grade.value;
      clear(grade).append(...[['', 'All grades'], ...r.grades.map(g => [g, `Grade ${g}`]), ['-', 'No grade']].map(([v, l]) => h('option', { value: v }, l)));
      grade.value = want;
    }
    if (klass.options.length !== r.classes.length + 1) {
      const want = klass.value;
      clear(klass).append(...[['', 'All classes'], ...r.classes.map(c => [c, `Class of ${c}`])].map(([v, l]) => h('option', { value: v }, l)));
      klass.value = want;
    }
    if (show === 'graduates') {
      const filteredG = q.value.trim() || klass.value;
      count.textContent = r.total === 0 ? '' : `${r.total} graduate(s)${filteredG ? ' match' : ''}. Graduates are archived; those who still have a library book stay active until it’s returned.`;
      clear(list).append(table([
        { key: 'last_name', label: 'Name', render: s => link(`#/borrowers/${s.id}`, `${s.last_name}, ${s.first_name}`) },
        { key: 'graduated_class', label: 'Class of' }, { key: 'grade', label: 'Last grade' }, { key: 'library_id', label: 'Library ID' },
        { key: 'active_loans', label: 'Books out', render: s => [String(s.active_loans), s.overdue_loans ? h('span', {}, ' ', badge('overdue')) : null] },
        { key: 'status', label: 'Status', render: s => s.status === 'archived' ? badge('archived') : h('span', { class: 'badge b-warn' }, 'still has books') },
      ], r.rows, { empty: filteredG ? 'No graduates match.' : 'No graduates yet. At the end of the year, set the top grade to “Graduated” on the End of year page.' }),
        r.total > r.page_size ? pager(r.page, r.total, r.page_size, (n) => { pageNo = n; load(); }) : null);
      list.querySelectorAll('tbody tr').forEach((tr, i) => { const s = r.rows[i]; if (s) { tr.classList.add('clickable'); tr.addEventListener('click', (e) => { if (!e.target.closest('a,button')) open(s.id); }); } });
      return;
    }
    const filtered = q.value.trim() || grade.value;
    count.textContent = r.total === 0 ? '' : filtered ? `${r.total} student(s) match.` : `${r.total} student(s)${archived?.checked ? ', including archived' : ''}.`;
    clear(list).append(
      table([
        { key: 'last_name', label: 'Name', render: s => link(`#/borrowers/${s.id}`, `${s.last_name}, ${s.first_name}`) },
        { key: 'grade', label: 'Grade' }, { key: 'library_id', label: 'Library ID' },
        { key: 'student_username', label: 'Username' }, { key: 'student_email', label: 'School email' },
        { key: 'active_loans', label: 'Books out', render: s => [String(s.active_loans), s.overdue_loans ? h('span', {}, ' ', badge('overdue')) : null] },
        archived?.checked ? { key: 'status', label: 'Status', render: s => badge(s.status) } : null,
      ].filter(Boolean), r.rows, { empty: filtered ? 'No students match. Try fewer letters, or another grade.' : 'No students yet. Use Add student, or import a class list (Imports).' }),
      r.total > r.page_size ? pager(r.page, r.total, r.page_size, (n) => { pageNo = n; load(); }) : null);
    list.querySelectorAll('tbody tr').forEach((tr, i) => { const s = r.rows[i]; if (s) { tr.classList.add('clickable'); tr.addEventListener('click', (e) => { if (!e.target.closest('a,button')) open(s.id); }); } });
  };
  const again = () => { pageNo = 1; load(); };
  q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(again, 200); });
  // A scanned library card (USB scanners type the ID and press Enter) opens that student.
  q.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault(); clearTimeout(t);
    const v = q.value.trim();
    if (/^(STU\d{5,}|B\d{6})$/i.test(v)) {
      const rows = await get(`/api/borrowers?q=${encodeURIComponent(v)}${archived?.checked ? '&archived=1' : ''}`);
      const old = v.toUpperCase().match(/^B(\d{6})$/), want = old ? 'STU' + String(Number(old[1])).padStart(5, '0') : v.toUpperCase();
      const hit = rows.find(s => s.library_id === want);
      if (hit) return open(hit.id);
    }
    again();
  });
  grade.addEventListener('change', again);
  klass.addEventListener('change', again);
  archived?.addEventListener('change', again);
  drawTabs();
  await load();
  setTimeout(() => q.focus(), 0);
  return page('Students', h('div', { class: 'row' }, add, h('button', { onclick: printCards }, 'Print library cards')),
    tabs,
    h('div', { class: 'row card noprint', style: 'align-items:flex-end' },
      h('div', { style: 'flex:1 1 280px' }, field('Search students', q)), gradeField, classField, archivedField),
    count, list);
}
function borrowerForm(b) {
  return h('div', { class: 'form-grid' },
    field('First name', input('first_name', b.first_name, { required: true })), field('Last name', input('last_name', b.last_name, { required: true })),
    field('School student ID', input('school_id', b.school_id), 'private; used for roster matching'),
    field('Grade', input('grade', b.grade)),
    field('School email', input('student_email', b.student_email, { type: 'email' }), 'used for reminders, hold notices and Google sign-in'),
    meta.settings.student_portal_enabled === 'true' ? field('Username (for student sign-in)', input('student_username', b.student_username, { autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', placeholder: 'e.g. arivera' }), 'letters and numbers; the password is printed on their library card') : null,
  );
}
const borrowerPayload = (r) => ({ ...r });
async function borrowerView(id) {
  const b = await get(`/api/borrowers/${id}`);
  const actions = h('div', { class: 'row noprint' },
    b.status === 'active' ? h('button', { onclick: () => window.open(`/library-cards?ids=${b.id}${can('portal.manage') && meta.settings.student_portal_enabled === 'true' ? '&codes=1' : ''}`, '_blank') }, 'Print library card') : null,
    can('borrowers.edit') ? h('button', { onclick: async () => {
      const r = await dialog('Edit student', borrowerForm(b));
      if (r) { if (String(r.category_id) === String(b.category_id)) delete r.category_id; try { await put(`/api/borrowers/${id}`, borrowerPayload(r)); reload(); } catch (e) { alert(e.message); } }
    } }, 'Edit') : null,
    can('borrowers.archive') ? h('button', { onclick: async () => {
      const archive = b.status === 'active';
      const r = await confirmDialog(archive ? 'Archive student' : 'Restore student', archive ? 'Archived students keep all history but are hidden from normal search and cannot borrow.' : 'Only restore after verifying this is the same person.', archive ? 'Archive' : 'Restore', true);
      if (r) { await post(`/api/borrowers/${id}/archive`, { archived: archive, reason: r.reason }); reload(); }
    } }, b.status === 'active' ? 'Archive' : 'Restore') : null);
  const ledgerBox = h('div');
  if (can('finance.view')) loadLedger(id, ledgerBox);
  return page(`${b.first_name} ${b.last_name}`,
    h('div', { class: 'card' }, h('dl', { class: 'kv' }, h('dt', {}, 'Library ID'), h('dd', {}, b.library_id), h('dt', {}, 'Status'), h('dd', {}, badge(b.status),
        b.graduated_class ? h('span', {}, ' ', h('span', { class: 'badge b-ok' }, `Graduated — Class of ${b.graduated_class}`), b.status === 'active' ? ' (archived when their last book comes back)' : '') : null,
        b.status === 'archived' && b.archive_reason && !b.graduated_class ? h('span', { class: 'small muted' }, ` — ${b.archive_reason}`) : null),
      h('dt', {}, 'Category'), h('dd', {}, b.category), h('dt', {}, 'Grade'), h('dd', {}, b.grade || '—'),
      h('dt', {}, 'School ID'), h('dd', {}, b.school_id ?? '—'),
      h('dt', {}, 'School email'), h('dd', {}, b.student_email || '—'), b.balance_cents != null ? [h('dt', {}, 'Balance'), h('dd', {}, money(b.balance_cents))] : null,
      meta.settings.student_portal_enabled === 'true' ? [h('dt', {}, 'Student sign-in'), h('dd', {}, [
        b.student_username ? `Username: ${b.student_username}` : 'No username yet (click Edit to add one)',
        b.student_username ? (b.has_own_password ? 'chose their own password' : b.has_portal_code ? 'starting password printed on card' : 'no password yet (print their library card)') : null,
      ].filter(Boolean).join(' · '))] : null), actions),
    h('h2', {}, 'Loans'),
    table([{ key: 'title', label: 'Title', render: r => link(`#/catalog/${r.edition_id}`, r.title) }, { key: 'copy_code', label: 'Copy', render: r => link(`#/copy/${r.copy_code}`, r.copy_code) },
      { key: 'checkout_date', label: 'Out', render: r => fmtDate(r.checkout_date) }, { key: 'due_date', label: 'Due', render: r => fmtDate(r.due_date) },
      { key: 'status', label: 'Status', render: r => r.is_overdue ? badge('overdue') : badge(r.status) },
      { key: 'x', label: '', sort: false, render: r => r.status === 'active' && can('circulation.renew') ? h('button', { onclick: async () => {
        const body = { client_txn_id: uid(), client_time: new Date().toISOString() };
        try { const x = await post(`/api/loans/${r.id}/renew`, body); alert(`Renewed. New due date ${fmtDate(x.new_due)}.`); reload(); }
        catch (e) {
          if (e instanceof OfflineError) { offlineQueue.add('renew', `/api/loans/${r.id}/renew`, body, `Renew ${r.copy_code}`); alert('Server unreachable. The renewal is saved as PENDING — it is not confirmed until the host checks eligibility.'); }
          else alert(`${e.message}\n${e.action ?? ''}`);
        }
      } }, `Renew (${r.renewal_count} used)`) : r.status === 'returned' && can('charges.correct') ? h('button', { onclick: async () => {
        const d = await dialog('Correct return date', h('div', {}, h('p', {}, 'The overdue charge will be adjusted with a linked correction entry.'), field('Correct effective return date', input('date', r.effective_return_date, { type: 'date', required: true })), field('Reason', input('reason', '', { required: true }))));
        if (d) { try { await post(`/api/loans/${r.id}/correct-return-date`, d); reload(); } catch (e) { alert(e.message); } }
      } }, 'Correct date') : '' }], b.loans, { empty: 'No loans.' }),
    h('h2', {}, 'Holds'),
    table([{ key: 'title', label: 'Title' }, { key: 'status', label: 'Status', render: r => badge(r.status) }, { key: 'placed_at', label: 'Placed', render: r => fmtTime(r.placed_at) },
      { key: 'assigned_copy', label: 'Held copy' }, { key: 'pickup_deadline', label: 'Pick up by', render: r => fmtDate(r.pickup_deadline) }], b.holds, { empty: 'No holds.' }),
    can('finance.view') ? [h('h2', {}, 'Fees and payments'), ledgerBox] : null);
}
async function loadLedger(id, box) {
  const l = await get(`/api/borrowers/${id}/ledger`);
  const charges = l.entries.filter(e => ['overdue', 'replacement', 'other_charge'].includes(e.kind));
  clear(box).append(
    h('p', { class: 'result-big' }, 'Balance owed: ', h('strong', {}, money(l.balance_cents)), l.balance_cents > 0 ? h('span', { class: 'muted small' }, ' (unpaid fines do not block checkout)') : null),
    h('div', { class: 'row noprint' },
      can('payments.record') && l.balance_cents > 0 ? h('button', { class: 'primary', onclick: async () => {
        const d = await dialog('Record payment', h('div', {}, field('Amount ($)', input('amount', (l.balance_cents / 100).toFixed(2), { required: true, inputmode: 'decimal' })), field('Note', input('note', '', { placeholder: 'e.g. cash' }))));
        if (d) { try { await post(`/api/borrowers/${id}/payments`, d); loadLedger(id, box); } catch (e) { alert(e.message); } }
      } }, 'Record payment') : null,
      (can('fees.waive') || can('charges.correct')) && charges.length ? h('button', { onclick: async () => {
        const kinds = [can('fees.waive') && ['waiver', 'Waive (reduce a charge)'], can('charges.correct') && ['correction', 'Correction (increase a charge)'], can('charges.correct') && ['correction-', 'Correction (decrease a charge)']].filter(Boolean);
        const d = await dialog('Adjust a charge', h('div', {}, field('Type', select('kind', kinds)), field('Charge', select('related_entry_id', charges.map(c => [c.id, `#${c.id} ${c.kind} ${money(c.amount_cents)} ${c.title ?? ''}`]))),
          field('Amount ($)', input('amount', '', { required: true, inputmode: 'decimal' })), field('Reason', input('reason', '', { required: true }))));
        if (d) { try { const neg = d.kind === 'correction-'; const r = await post(`/api/borrowers/${id}/adjustments`, { ...d, kind: d.kind.replace('-', ''), negative: neg }); if (r.status === 'pending_approval') alert('Sent for approval by a second staff member.'); loadLedger(id, box); } catch (e) { alert(`${e.message} ${e.action ?? ''}`); } }
      } }, 'Waive / correct') : null,
      can('payments.refund') && l.balance_cents < 0 ? h('button', { onclick: async () => {
        const d = await dialog('Refund credit', h('div', {}, field('Amount ($)', input('amount', (-l.balance_cents / 100).toFixed(2), { required: true })), field('Reason', input('reason', '', { required: true }))));
        if (d) { try { await post(`/api/borrowers/${id}/adjustments`, { ...d, kind: 'refund' }); loadLedger(id, box); } catch (e) { alert(e.message); } }
      } }, 'Issue refund') : null),
    l.pending.length ? alertBox('info', `${l.pending.length} adjustment(s) awaiting approval.`) : null,
    table([{ key: 'id', label: '#' }, { key: 'created_at', label: 'When', render: r => fmtTime(r.created_at) }, { key: 'kind', label: 'Type' },
      { key: 'amount_cents', label: 'Amount', render: r => money(r.amount_cents) }, { key: 'title', label: 'Item', render: r => r.copy_code ? `${r.copy_code} ${r.title}` : '' },
      { key: 'related_entry_id', label: 'Linked' }, { key: 'reason', label: 'Reason / details', render: r => r.reason ?? (r.calc_details ? (() => { const c = JSON.parse(r.calc_details); return c.days_overdue != null ? `${c.days_overdue} day(s) × ${money(c.fee_per_day_cents)} (due ${c.due_date})` : ''; })() : '') },
      { key: 'staff', label: 'Staff', render: r => [r.staff, r.approver ? ` (approved: ${r.approver})` : ''] }], l.entries, { empty: 'No charges or payments.' }));
}

// ------------------------------------------------------------------ catalog
async function catalogView(qs = '') {
  const params = new URLSearchParams(qs.replace(/^\?/, ''));
  const comics = params.get('comics') === '1';
  const results = h('div');
  const form = h('form', { class: 'card', role: 'search', onsubmit: (e) => { e.preventDefault(); params.set('page', '1'); run(); } },
    h('div', { class: 'row' }, h('div', { style: 'flex:3;min-width:240px' }, field('Search title, author, ISBN, series, tag, publisher or copy ID', input('q', params.get('q') ?? '', { type: 'search' }))),
      field('Genre', select('genre_id', [['', 'Any'], ...meta.genres.filter(g => g.is_active).map(g => [g.id, g.name])], params.get('genre_id'))),
      field('Format', select('format_id', [['', 'Any'], ...meta.formats.filter(f => f.is_active).map(f => [f.id, f.name])], params.get('format_id'))),
      field('Series', select('series_id', [['', 'Any'], ...meta.series.map(s => [s.id, s.name])], params.get('series_id'))),
      field('Year from', input('year_from', params.get('year_from') ?? '', { inputmode: 'numeric', size: 5 })), field('to', input('year_to', params.get('year_to') ?? '', { inputmode: 'numeric', size: 5 })),
      field('Sort', select('sort', [['title', 'Title A–Z'], ['author', 'Author'], ['genre', 'Genre'], ['year', 'Newest'], ['shelf', 'Shelf location']], params.get('sort') ?? 'title')),
      h('button', { class: 'primary', type: 'submit' }, 'Search'), h('button', { type: 'button', onclick: saveSearch }, 'Save search')),
    h('div', { id: 'saved', class: 'small' }));
  async function saveSearch() {
    const d = await dialog('Save this search', field('Name', input('name', '', { required: true })));
    if (d) { await post('/api/saved-searches', { name: d.name, query: formData(form) }); loadSaved(); }
  }
  async function loadSaved() {
    const s = await get('/api/saved-searches');
    const box = form.querySelector('#saved');
    clear(box).append(s.length ? ['Saved: ', s.map(x => h('button', { type: 'button', style: 'margin-right:6px', onclick: () => { const q = JSON.parse(x.query_json); for (const [k, v] of Object.entries(q)) if (form[k]) form[k].value = v; run(); } }, x.name))] : null);
  }
  async function run() {
    const f = formData(form);
    for (const [k, v] of Object.entries(f)) { if (v) params.set(k, v); else params.delete(k); }
    if (comics) params.set('comics', '1');
    history.replaceState(null, '', comics ? '#/comics' : `#/catalog?${params}`);
    const r = await get(`/api/editions?${params}`);
    clear(results).append(r.fuzzy ? alertBox('info', 'No exact matches — showing close spellings.') : null,
      table([{ key: 'cover', label: '', sort: false, render: x => x.has_cover ? h('img', { src: `/api/editions/${x.id}/cover`, alt: '', width: 32, height: 46, style: 'object-fit:cover' }) : '' },
        { key: 'title', label: 'Title', render: x => [link(`#/catalog/${x.id}`, x.title), x.is_archived ? ' (archived)' : ''] }, { key: 'authors', label: 'Author' },
        { key: 'series', label: 'Series' }, { key: 'genre', label: 'Genre' }, { key: 'format', label: 'Format' }, { key: 'pub_year', label: 'Year' },
        { key: 'copies_available', label: 'Available', render: x => `${x.copies_available} of ${x.copies_total}` }], r.rows, { empty: 'No books match. Try fewer words.' }),
      pager(r.page, r.total, r.page_size, (p) => { params.set('page', p); run(); }));
  }
  loadSaved(); run();
  return page(comics ? 'Comics collection' : 'Catalog', comics ? h('p', {}, 'Comic books and graphic novels. Every issue and duplicate has its own copy ID. Use ', link('#/inventory', 'Inventory'), ' with “Comics only” to count this collection.') : null, form, results,
    !comics && can('catalog.edit') && can('copies.manage') ? h('p', { class: 'small muted noprint', style: 'margin-top:24px' }, 'Starting over after testing? ', link('#/erase-books', 'Erase all books…')) : null);
}

/** A scanned/typed value that is an ISBN barcode (978/979…), or a store barcode (UPC/EAN) some paperbacks have instead. */
// Either may carry the small 2- or 5-digit add-on barcode printed to its right (a price on ISBN barcodes; the title
// number on older paperbacks' store barcodes).
const isIsbnScan = (v) => /^97[89]\d{10}(\d{2}|\d{5})?$/.test(v);
const isbnOf = (v) => v.slice(0, 13);
const isStoreScan = (v) => /^(\d{8}|\d{12,13})(\d{2}|\d{5})?$/.test(v) && !isIsbnScan(v);
const STORE_HINT = 'That’s the store barcode (UPC), not the ISBN. Scan the ISBN barcode — on many paperbacks it is inside the front cover — or type the ISBN printed on the book. The store barcode will be remembered for this book.';

/** A banner that says what the app is busy with (reading a picture can take a few seconds). Returns a function to hide it. */
function busy(text) {
  const el = h('div', { class: 'busy', role: 'status' }, text);
  document.body.append(el);
  return () => el.remove();
}
/** Read the ISBN printed on a book from a picture (on the library computer). Resolves to the ISBN or null. */
async function isbnFromPicture(blob) {
  const done = busy('Reading the ISBN printed on the back…');
  try { return (await api('POST', '/api/isbn-from-photo', blob, { raw: true, headers: { 'Content-Type': 'image/jpeg' } })).isbn; }
  catch { return null; }
  finally { done(); }
}
/**
 * Which book is this? Reads a photo of the front cover or spine, then shows matches — this catalog first, and (when
 * `online`) books found by Open Library / Google Books — to choose from. Resolves { kind: 'catalog'|'online', book } or null.
 */
async function findBookFromPhoto(blob, { online }) {
  const done = busy('Reading the cover…');
  let r;
  try { r = await post('/api/identify-book', { images: [await pictureDataUrl(blob)], online, lang: 'en' }); }
  catch (e) { done(); alert(e.message); return null; }
  done();
  return chooseBook(r, online);
}
function chooseBook(first, online, { typed = false } = {}) {
  return new Promise(resolve => {
    const words = input('words', first.query, { placeholder: 'Title and author', 'aria-label': 'Words to search for' });
    const list = h('div');
    // Online results: English editions unless another language is chosen (the school's books are mostly English).
    let lang = first.lang ?? 'en';
    const langTabs = h('div', { class: 'tabs lang-tabs', role: 'tablist', 'aria-label': 'Language of books found online' });
    const drawTabs = () => clear(langTabs).append(...[['en', 'English'], ['es', 'Spanish (Español)'], ['all', 'All languages']].map(([k, t]) =>
      h('a', { href: '#', role: 'tab', 'aria-selected': String(k === lang), onclick: (e) => { e.preventDefault(); if (k === lang) return; lang = k; drawTabs(); if (words.value.trim()) again(); } }, t)));
    drawTabs();
    const dlg = h('dialog', { 'aria-labelledby': 'cb-t', class: 'choose-book' });
    let finished = false;
    const finish = (v) => { if (finished) return; finished = true; if (dlg.open) dlg.close(); dlg.remove(); resolve(v); };
    const item = (b, kind) => h('div', { class: 'row pick', style: 'align-items:center;margin:6px 0' },
      kind === 'online' ? (b.cover_url ? h('img', { class: 'cover small-cover', src: b.cover_url, alt: '', onerror: (e) => e.target.replaceWith(h('div', { class: 'cover small-cover', 'aria-hidden': 'true' }, '—')) }) : h('div', { class: 'cover small-cover', 'aria-hidden': 'true' }, '—')) : null,
      h('div', { style: 'flex:1;min-width:180px' }, h('strong', {}, b.title), b.authors ? h('div', {}, b.authors) : null,
        h('div', { class: 'small muted' }, kind === 'catalog' ? `In your library · ${b.available} of ${b.copies} on the shelf${b.checked_out ? ` · ${b.checked_out} out` : ''}`
          : [b.year, b.publisher, b.isbn ? `ISBN ${b.isbn}` : 'no ISBN listed', b.source].filter(Boolean).join(' · '))),
      h('button', { type: 'button', class: 'primary', onclick: () => finish({ kind, book: b }) }, 'This one'));
    const draw = (r) => {
      clear(list).append(
        r.message ? alertBox('warn', r.message) : null,
        r.catalog.length ? [h('h3', {}, 'In your library'), ...r.catalog.map(b => item(b, 'catalog'))] : (r.query ? h('p', { class: 'muted' }, 'Not found in your library.') : null),
        online ? [h('h3', {}, 'Found online'), langTabs, r.online.error ? alertBox('warn', h('span', {}, r.online.error, ' ', h('a', { href: '#/network', onclick: () => finish(null) }, 'Run a network check'))) : null,
          r.online.notice ? h('p', { class: 'small muted' }, r.online.notice) : null,
          ...(r.online.books.length ? r.online.books.map(b => item(b, 'online')) : r.query && !r.online.error ? [h('p', { class: 'muted' }, lang === 'all' ? 'Nothing found online. Try fewer or different words — just the title often works best.'
            : `No ${lang === 'en' ? 'English' : 'Spanish'} editions found online. Try fewer words, or the ${lang === 'en' ? 'Spanish or All languages' : 'English or All languages'} tab.`)] : [])] : null);
    };
    // Only the newest search is shown (an older, slower answer can't replace it); a slow search says so.
    let seq = 0;
    const again = async () => {
      const mine = ++seq;
      const status = h('p', { role: 'status' }, 'Searching…');
      clear(list).append(status);
      const slow = online ? setTimeout(() => { if (mine === seq) status.textContent = 'Still searching — the online book services can be slow. Please wait…'; }, 5000) : null;
      try { const r = await post('/api/identify-book', { query: words.value, online, lang }); if (mine === seq) draw(r); }
      catch (e) { if (mine === seq) clear(list).append(errorBox(e)); }
      finally { clearTimeout(slow); }
    };
    words.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); again(); } });
    dlg.append(h('h2', { id: 'cb-t' }, typed ? 'Search by title' : 'Which book is it?'),
      h('p', { class: 'small muted' }, typed ? 'Type the title, and the author if you know it, then press Enter or Search.' : 'Words read from the picture — fix any mistakes and search again if needed.'),
      h('div', { class: 'row' }, h('div', { style: 'flex:1' }, words), h('button', { type: 'button', class: typed ? 'primary' : null, onclick: again }, typed ? 'Search' : 'Search again')),
      list, h('div', { class: 'row', style: 'justify-content:flex-end;margin-top:12px' }, h('button', { type: 'button', onclick: () => finish(null) }, 'None of these')));
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(null); });
    dlg.addEventListener('close', () => finish(null));
    document.body.append(dlg); dlg.showModal();
    if (typed) words.focus(); else draw(first);
  });
}
/** Search by title (when the ISBN won't scan and a photo doesn't work): type words, choose the book. */
function findBookByTitle({ online }) {
  return chooseBook({ query: '', lines: [], catalog: [], online: { books: [] } }, online, { typed: true });
}
/** At the desk: "Find by cover or spine photo" → choose the book in this library → handled as if it had been scanned. */
function coverFinder(kind, onCode) {
  const box = h('div');
  const use = (pick) => {
    if (!pick) return;
    const code = kind === 'return' ? pick.book.return_code : pick.book.checkout_code;
    if (!code) return alert(kind === 'return' ? `Several copies of “${pick.book.title}” are checked out. Scan the copy’s library label, or find the student’s loans on their page.`
      : `No copy of “${pick.book.title}” is on the shelf right now.`);
    onCode(code);
  };
  const btn = pictureButton('Find by cover or spine photo', box, async (blob) => use(await findBookFromPhoto(blob, { online: false })));
  const byTitle = h('button', { type: 'button', onclick: async () => use(await findBookByTitle({ online: false })) }, 'Search by title');
  return h('div', { class: 'noprint', style: 'margin-top:8px' }, h('div', { class: 'row' }, btn, byTitle, h('span', { class: 'small muted' }, 'when a book has no barcode that works')), box);
}

const PHOTO_TIP = 'Get close to the line that says “ISBN …”, so it fills most of the picture, and hold steady.';

/**
 * First scan of an older paperback's store barcode at the desk: find its ISBN — read from the camera picture (or a
 * photo) when possible, otherwise typed — show which book that is, and link them. Resolves true when linked.
 */
async function linkStoreCodeDialog(storeCode, picture) {
  const confirmBook = async (isbn) => {
    try {
      const p = await post('/api/editions/link-store-code', { store_code: storeCode, isbn, preview: true });
      const ok = await dialog('Is this the book?', h('div', {}, h('p', {}, `ISBN ${isbn}`), h('p', { class: 'result-big' }, h('strong', {}, p.title), p.authors ? ` — ${p.authors}` : '')), { submit: 'Yes, link it' });
      if (!ok) return false;
      const r = await post('/api/editions/link-store-code', { store_code: storeCode, isbn });
      announce(`Linked to ${r.title}`);
      return true;
    } catch (e) { alert(`${e.message}${e.action ? '\n' + e.action : ''}`); return false; }
  };
  if (picture) { const isbn = await isbnFromPicture(picture); if (isbn && await confirmBook(isbn)) return true; }
  for (;;) {
    const isbnInput = input('isbn', '', { required: true, inputmode: 'numeric', autocomplete: 'off' });
    const status = h('p', { class: 'small muted' });
    const photo = photoButton('Take a photo of the ISBN', async (blob) => {
      status.textContent = 'Reading…';
      const isbn = await isbnFromPicture(blob);
      if (isbn) { isbnInput.value = isbn; status.textContent = `Read ISBN ${isbn} — click “Link and continue”.`; }
      else status.textContent = `Couldn’t read it. ${PHOTO_TIP} Or type it.`;
    });
    const d = await dialog('Link this store barcode', h('div', {},
      h('p', {}, 'This paperback’s barcode doesn’t contain its ISBN. Take a photo of the ISBN printed on the back, or type it — only once. From then on, scanning works.'),
      h('div', { class: 'row', style: 'margin-bottom:8px' }, photo), status,
      field('ISBN', isbnInput, 'e.g. 0425067947 or 978…')), { submit: 'Link and continue' });
    if (!d) return false;
    if (await confirmBook(d.isbn)) return true;
  }
}

function editionForm(e = {}) {
  const genres = meta.genres.filter(g => g.is_active);
  const extra = h('select', { name: 'genre_ids', multiple: true, size: 4 }, genres.map(g => h('option', { value: g.id, selected: e.genres?.some(x => x.id === g.id) }, g.name)));
  const seriesRows = h('div', {}, ...(e.series?.length ? e.series : [{}]).map(seriesRow));
  function seriesRow(s = {}) {
    return h('div', { class: 'row series-row' }, field('Series name', input('series_name', s.name)), field('Number', input('series_order', s.order ?? '', { inputmode: 'decimal', size: 5 }), 'blank if unknown'),
      field('Order notes', input('series_notes', s.notes)));
  }
  const form = h('form', {},
    h('div', { class: 'form-grid' },
      field('ISBN', input('isbn', e.isbn, { inputmode: 'numeric' }), 'from the back cover'),
      field('Store barcode (UPC)', input('upc', e.upc, { inputmode: 'numeric' }), 'only for paperbacks with a store barcode on the back — filled in when you scan it'),
      field('Title', input('title', e.title, { required: true })), field('Subtitle', input('subtitle', e.subtitle)),
      field('Author(s)', input('authors', e.authors), 'separate with ;'),
      field('Publisher', input('publisher', e.publisher)), field('Publication year', input('pub_year', e.pub_year, { inputmode: 'numeric' })),
      field('Pages', input('pages', e.pages, { inputmode: 'numeric' })),
      field('Edition', input('edition_info', e.edition_info), 'e.g. 2nd, illustrated'),
      field('Format', select('format_id', [['', 'Not specified'], ...meta.formats.filter(f => f.is_active).map(f => [f.id, f.name])], e.format_id)),
      field('Primary genre', select('primary_genre_id', [['', 'Not specified'], ...genres.map(g => [g.id, g.name])], e.primary_genre_id)),
      field('Additional genres', extra, 'Ctrl+click for several'), field('Tags', input('tags', (e.tags ?? []).join(', ')), 'comma separated'),
      field('Language', input('language', e.language)), field('Reading level', input('reading_level', e.reading_level), 'only if known'),
      field('Age rating', input('age_range', e.age_range, { placeholder: 'e.g. 12+, 15+, 16+' }), 'filled in from the book services; type your own to change it')),
    h('h3', {}, 'Series'), seriesRows, h('button', { type: 'button', onclick: () => seriesRows.append(seriesRow()) }, 'Add another series'),
    field('Description', textarea('description', e.description)),
    field('Staff-only notes', textarea('staff_notes', e.staff_notes), 'private: never shown publicly'),
    h('label', { style: 'font-weight:400' }, h('input', { type: 'checkbox', name: 'is_public', checked: e.is_public !== 0 }), ' Show in public catalog'));
  form.collect = () => {
    const d = formData(form);
    d.genre_ids = [...extra.selectedOptions].map(o => Number(o.value));
    d.tags = (d.tags || '').split(',').map(s => s.trim()).filter(Boolean);
    d.is_public = form.is_public.checked;
    d.series = [...form.querySelectorAll('.series-row')].map(r => ({ name: r.querySelector('[name=series_name]').value, order: r.querySelector('[name=series_order]').value, notes: r.querySelector('[name=series_notes]').value })).filter(s => s.name.trim());
    for (const k of ['series_name', 'series_order', 'series_notes']) delete d[k];
    return d;
  };
  return form;
}

const QUICK_NEEDS = 'asl-quick-needs';
const loadNeeds = () => { try { return JSON.parse(localStorage.getItem(QUICK_NEEDS) ?? '[]'); } catch { return []; } };
const saveNeeds = (list) => { try { localStorage.setItem(QUICK_NEEDS, JSON.stringify(list.slice(0, 500))); } catch { /* storage blocked */ } };

async function quickAddView() {
  const results = h('div', { 'aria-live': 'polite' });
  const counter = h('div', { class: 'row', style: 'align-items:center;margin:8px 0' });
  const cost = input('cost', '', { inputmode: 'decimal', placeholder: 'optional' });
  const added = [];
  let needs = loadNeeds();
  const needsBox = h('div');
  const inp = h('input', { class: 'scan', autocomplete: 'off', inputmode: 'numeric', placeholder: '978…', 'aria-label': 'Scan or type an ISBN' });

  // The shelf being filled: remembered on this computer, so a break (or a reload) carries on with the same shelf.
  const SHELF_KEY = 'asl.quickadd.shelf';
  const remembered = (() => { try { return localStorage.getItem(SHELF_KEY) ?? ''; } catch { return ''; } })();
  let shelfId = (meta.shelves ?? []).some(s => String(s.id) === remembered) ? remembered : '';
  // Filling a shelf, or a storage cabinet: the same steps, with only cabinets (or only shelves) to pick from.
  let kind = (meta.shelves ?? []).find(s => String(s.id) === shelfId)?.storage ? 'cabinet' : 'shelf';
  const word = () => kind === 'cabinet' ? 'cabinet' : 'shelf';
  const places = () => (meta.shelves ?? []).filter(s => !!s.storage === (kind === 'cabinet'));
  const onIn = (id) => (meta.shelves ?? []).find(s => String(s.id) === String(id))?.storage ? 'in' : 'on';
  const scannedHere = new Map();                                   // shelf → books scanned onto it this session
  // Two ways to work: fill one shelf at a time, or sort a pile (e.g. a big donation) — each book scanned shows its genre
  // and the shelf set up for it, with one click (or automatically) to put it there.
  let mode = 'shelf';
  const autoShelve = h('input', { type: 'checkbox', id: 'auto-shelve' });
  const sorted = new Map();                                        // genre → count, this donation
  const sortedShelves = new Map();                                 // shelf name → count, this donation
  const tally = h('div', { class: 'small', 'aria-live': 'polite' });
  const drawTally = () => {
    const n = [...sorted.values()].reduce((a, b) => a + b, 0);
    clear(tally).append(n ? [h('strong', {}, `${n} book${n === 1 ? '' : 's'} sorted so far. `),
      'By genre: ', [...sorted].sort((a, b) => b[1] - a[1]).map(([g, c]) => `${g} ${c}`).join(' · '),
      sortedShelves.size ? h('div', {}, sortInto === 'cabinets' ? 'Put in: ' : 'Put on: ', [...sortedShelves].sort((a, b) => b[1] - a[1]).map(([s, c]) => `${s} ${c}`).join(' · ')) : null] : 'Nothing scanned yet.');
  };
  const modeTabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'How are you adding books?' });
  const shelfCard = h('div');
  // Sort into shelves (cabinets only for full shelves), or straight into storage cabinets — remembered on this computer.
  const SORT_KEY = 'asl.quickadd.sortinto';
  let sortInto = (() => { try { return localStorage.getItem(SORT_KEY) === 'cabinets' ? 'cabinets' : 'shelves'; } catch { return 'shelves'; } })();
  const sortPick = h('div', { class: 'fill-kind', role: 'radiogroup', 'aria-label': 'Sort the books into' });
  const autoText = h('span');
  const sortHelp = h('p', { class: 'small muted', style: 'margin:6px 0' });
  const drawSortInto = () => {
    clear(sortPick).append(h('span', { class: 'small muted' }, 'Sort into: '),
      ...[['shelves', 'Shelves'], ['cabinets', 'Cabinets']].map(([k, label]) => h('label', { class: 'fill-kind-opt' },
        h('input', { type: 'radio', name: 'sortinto', value: k, checked: sortInto === k, onchange: () => {
          sortInto = k; try { localStorage.setItem(SORT_KEY, k); } catch { /* this visit only */ }
          drawSortInto(); announce(k === 'cabinets' ? 'Sorting into cabinets' : 'Sorting onto shelves'); inp.focus();
        } }), ' ', label)));
    autoText.textContent = sortInto === 'cabinets' ? ' Put each book in its cabinet automatically' : ' Put each book on its shelf automatically';
    sortHelp.textContent = sortInto === 'cabinets'
      ? 'Each book goes to the cabinet with its genre ticked (Shelves & locations → Edit name, notes and genres), or else to a cabinet with no genres ticked, such as a Misc. cabinet. Regular shelves are skipped.'
      : 'Shelves are matched by the genres ticked for them (Shelves & locations → Edit name, notes and genres). When a book’s shelf is marked full, it goes to a storage cabinet instead.';
  };
  drawSortInto();
  const donationCard = h('div', { class: 'card donation-card' },
    h('div', { class: 'shelf-name' }, 'This donation'), sortPick,
    h('label', { for: 'auto-shelve', style: 'font-weight:400' }, autoShelve, autoText),
    sortHelp, tally,
    h('p', { class: 'small', style: 'margin:6px 0 0' }, 'Books that didn’t get a place are listed under ', h('a', { href: '#/not-on-a-shelf' }, 'Not on a shelf'), '.'));
  // The top of the page describes the tab you're on.
  const intro = h('p', { class: 'quickadd-intro' });
  // On a phone the explanation folds away (tap to read it); on a computer it's open.
  const introBox = h('details', { class: 'quickadd-help', open: !matchMedia('(max-width: 700px)').matches }, h('summary', {}, 'How this works'), intro);
  const INTRO = {
    shelf: ['Fill your shelves one at a time: pick a shelf, scan every book on it, then click “Done with this shelf” and carry on with the next. Filling a storage cabinet instead? Choose “A cabinet” below. ',
      'Each new book is saved straight away with everything the lookup finds, plus one copy on the shelf. If you scan a book that’s already in the library, it asks whether to move that copy here or add another copy. ',
      'Books with no details found go to “Needs details” — nothing is saved with made-up information.'],
    donation: ['Got a box of donated books? Scan each one: it’s added to the catalog with everything the lookup finds, and you see its genre in big letters and the shelf it goes on — click “Put it on …”, or tick “Put each book on its shelf automatically”. Choose “Sort into: Cabinets” to put every book in a storage cabinet instead. ',
      'If you already have the book, it asks before adding another copy. Books with no details found go to “Needs details” — nothing is saved with made-up information.'],
  };
  const drawMode = () => {
    clear(intro).append(...INTRO[mode]);
    const h1 = intro.closest('div')?.querySelector('h1');
    if (h1) h1.textContent = mode === 'donation' ? 'Quick add: sort a donation' : 'Quick add';
    clear(modeTabs).append(...[['shelf', 'Fill a shelf'], ['donation', 'Sort a donation']].map(([k, label]) =>
      h('button', { type: 'button', role: 'tab', 'aria-selected': String(mode === k), onclick: () => { mode = k; drawMode(); inp.focus(); } }, label)));
    shelfCard.hidden = mode !== 'shelf'; donationCard.hidden = mode !== 'donation';
    drawTally();
  };
  const shelfName = (id) => (meta.shelves ?? []).find(s => String(s.id) === String(id))?.name ?? null;
  const shelfSel = h('select', { id: 'fillshelf', onchange: () => setShelf(shelfSel.value) });
  const banner = h('div', { class: 'shelf-banner', 'aria-live': 'polite' });
  const nextBtn = h('button', { class: 'primary', type: 'button', onclick: () => nextShelf() });
  const pickLabel = h('label', { for: 'fillshelf' });
  const newBtn = h('button', { type: 'button', onclick: () => newShelf() });
  const kindPick = h('div', { class: 'fill-kind', role: 'radiogroup', 'aria-label': 'What are you filling?' });
  const drawKind = () => clear(kindPick).append(h('span', { class: 'small muted' }, 'What are you filling? '),
    ...[['shelf', 'A shelf'], ['cabinet', 'A cabinet']].map(([k, label]) => h('label', { class: 'fill-kind-opt' },
      h('input', { type: 'radio', name: 'fillkind', value: k, checked: kind === k, onchange: () => setKind(k) }), ' ', label)));
  const drawShelves = () => {
    // Shelves (or cabinets) only — plus the one being filled, so a remembered choice is never hidden.
    const list = (meta.shelves ?? []).filter(s => !!s.storage === (kind === 'cabinet') || String(s.id) === shelfId);
    clear(shelfSel).append(h('option', { value: '' }, kind === 'cabinet' ? 'Not in a cabinet' : 'Not on a shelf'),
      ...list.map(s => h('option', { value: String(s.id) }, kind === 'cabinet' ? `${s.name}${s.full ? ' (full)' : ''}` : shelfLabel(s))));
    shelfSel.value = shelfId;
    pickLabel.textContent = `Or pick a ${word()}`;
    newBtn.textContent = `New ${word()}…`;
    drawKind();
  };
  const drawBanner = () => {
    const n = scannedHere.get(shelfId) ?? 0, list = places(), i = list.findIndex(s => String(s.id) === shelfId), w = word();
    const cur = (meta.shelves ?? []).find(s => String(s.id) === shelfId);
    clear(banner).append(shelfId
      ? [h('div', { class: 'small muted' }, 'Now filling'), h('div', { class: 'shelf-name' }, shelfName(shelfId)),
         h('div', { class: 'small' }, cur?.genres?.length ? `For: ${cur.genres.join(', ')} — other genres get a “wrong shelf?” warning` : 'Any genre'),
         cur?.full ? h('div', { class: 'small', style: 'color:var(--warn);font-weight:600' }, `⚠ This ${w} is marked full.`) : null,
         h('div', {}, `${n} book${n === 1 ? '' : 's'} ${cur?.storage ? 'put in this cabinet' : 'scanned onto this shelf'} so far`)]
      : [h('div', { class: 'shelf-name' }, `No ${w} picked`), h('div', { class: 'small' }, kind === 'cabinet'
          ? 'Books scanned now won’t be in a cabinet. Pick a cabinet, or add one, to start filling it.'
          : 'Books scanned now won’t be on a shelf. Pick a shelf, or add one, to start filling it.')]);
    nextBtn.textContent = !shelfId || i < 0 ? (list.length ? `Start the first ${w}` : `Add your first ${w}`) : i < list.length - 1 ? `Done with this ${w} → ${list[i + 1].name}` : `Done with this ${w} → new ${w}`;
  };
  const setShelf = (id) => {
    shelfId = String(id ?? '');
    try { localStorage.setItem(SHELF_KEY, shelfId); } catch { /* remembered for this visit only */ }
    // Picking a cabinet means filling cabinets (and a shelf, shelves).
    const picked = (meta.shelves ?? []).find(s => String(s.id) === shelfId);
    if (picked) kind = picked.storage ? 'cabinet' : 'shelf';
    drawShelves(); drawBanner();
    announce(shelfId ? `Now filling ${shelfName(shelfId)}` : `Not filling a ${word()}`);
    inp.focus();
  };
  // Switching between shelves and cabinets: carry on with the first one (or none yet).
  const setKind = (k) => {
    if (k === kind) return;
    kind = k;
    const list = places();
    shelfId = list.some(s => String(s.id) === shelfId) ? shelfId : '';
    drawShelves();
    setShelf(shelfId || (list[0]?.id ?? ''));
  };
  // "Shelf 3" → "Shelf 4", "Shelf B" → "Shelf C": a suggestion for the next new shelf's name.
  const nextName = (name) => { const m = name.match(/^(.*?)(\d+)(\D*)$/); if (m) return `${m[1]}${Number(m[2]) + 1}${m[3]}`; const l = name.match(/^(.*[\s-])([A-Ya-y])$/); return l ? l[1] + String.fromCharCode(l[2].charCodeAt(0) + 1) : ''; };
  const newShelf = async (suggest = '') => {
    const cabinet = kind === 'cabinet';
    const d = await dialog(cabinet ? 'New cabinet' : 'New shelf', shelfFields({ name: suggest || (cabinet ? nextCabinetName() : ''), is_storage: cabinet ? 1 : 0 }), { submit: 'Add and start filling it' });
    if (!d) { inp.focus(); return; }
    try { const r = await post('/api/shelves', d); meta = await get('/api/meta'); drawShelves(); setShelf(r.id); } catch (x) { alert(x.message); }
  };
  // A name for a new cabinet: one more than the highest “Cabinet N”.
  const nextCabinetName = () => `Cabinet ${Math.max(0, ...(meta.shelves ?? []).map(s => Number(s.name.match(/^cabinet\s*(\d+)$/i)?.[1] ?? 0))) + 1}`;
  const nextShelf = () => {
    const list = places(), i = list.findIndex(s => String(s.id) === shelfId);
    if ((!shelfId || i < 0) && list.length) return setShelf(list[0].id);
    if (i >= 0 && i < list.length - 1) return setShelf(list[i + 1].id);
    return newShelf(i >= 0 ? nextName(list[i].name) : kind === 'cabinet' ? nextCabinetName() : 'Shelf 1');
  };
  const bump = (id) => { scannedHere.set(String(id ?? ''), (scannedHere.get(String(id ?? '')) ?? 0) + 1); drawBanner(); };

  const updateCounter = () => clear(counter).append(h('strong', {}, `${added.length} cop${added.length === 1 ? 'y' : 'ies'} added this session`),
    added.length ? h('a', { class: 'btn primary', href: `/labels?ids=${added.join(',')}`, target: '_blank' }, `Print labels for these ${added.length}`) : null);
  const drawNeeds = () => clear(needsBox).append(needs.length ? h('div', { class: 'card' }, h('h2', { style: 'margin-top:0' }, `Needs details (${needs.length})`),
    h('p', { class: 'small muted' }, 'These were not saved because no details were found (or the internet was down). Fill them in by hand, or try again later.'),
    table([{ key: 'isbn', label: 'ISBN' }, { key: 'reason', label: 'Why' },
      { key: 'x', label: '', sort: false, render: n => h('div', { class: 'row' }, h('a', { class: 'btn', href: `#/catalog/new?isbn=${encodeURIComponent(n.isbn)}${n.upc ? `&upc=${encodeURIComponent(n.upc)}` : ''}` }, 'Fill in details'),
        h('button', { onclick: () => { needs = needs.filter(x => x !== n); saveNeeds(needs); drawNeeds(); } }, 'Remove')) }], needs, { sortable: false })) : null);
  let chain = Promise.resolve();
  let pendingStore = null;            // store barcode waiting for its book's ISBN (the next scan)
  const handle = (raw, picture) => { chain = chain.then(() => processScan(raw, picture)); };
  const where = (id) => id ? ` · ${onIn(id)} ${shelfName(id)}` : '';
  const showAdded = (r, here, replace) => {
    added.push(r.copy_id); updateCounter(); bump(here);
    const undo = h('button', { onclick: async () => {
      try { const u = await post('/api/quick-add/undo', { copy_code: r.copy_code, copy_id: r.copy_id }); added.splice(added.indexOf(r.copy_id), 1); updateCounter();
            scannedHere.set(here, Math.max(0, (scannedHere.get(here) ?? 1) - 1)); drawBanner();
            replace(alertBox('info', `Undone: “${r.title}” — ${u.erased ? (u.edition_removed ? 'the book and its copy were removed' : `copy ${r.copy_code} was removed`) : `copy ${r.copy_code} was withdrawn`}.`)); }
      catch (e) { alert(`${e.message} ${e.action ?? ''}`); }
    } }, 'Undo');
    const done = alertBox('ok', r.status === 'created' || r.first_copy ? `Added “${r.title}”` : `Another copy of “${r.title}”`,
      `${r.authors ? r.authors + ' · ' : ''}copy ${r.copy_code}${where(here)}${r.status === 'created' ? ` · ${r.details} details filled in` : ''}`,
      h('div', { class: 'row', style: 'margin-top:4px' }, h('a', { class: 'btn', href: `#/catalog/${r.edition_id}` }, 'Open'), undo));
    if (mode === 'donation') { replace(h('div', {}, done, placementBox(r, [r.copy_code]))); return; }
    // The book's genre doesn't match this shelf's: say so right under it, with a way to fix it.
    replace(r.shelf_warning ? h('div', {}, done, shelfWarningBox(r.shelf_warning, r.copy_code, { onMoved: (f) => { scannedHere.set(here, Math.max(0, (scannedHere.get(here) ?? 1) - 1)); bump(String(f.id)); } })) : done);
    announce(r.shelf_warning ? `Added ${r.title}. Wrong shelf? ${r.shelf_warning.message}` : `Added ${r.title}`);
  };
  // Sorting a donation: the book's genre in big letters and where it goes, with one click (or automatically) to shelve it.
  const placementBox = (r, codes) => {
    const p = r.placement ?? { genre: null, shelves: [], goes: null };
    const genre = p.genre ?? 'Genre not known';
    sorted.set(genre, (sorted.get(genre) ?? 0) + 1);
    const status = h('div', { class: 'small' });
    const putOn = async (s, auto = false) => {
      try {
        for (const c of codes) await put(`/api/copies/${c}/shelf`, { shelf_id: s.id });
        sortedShelves.set(s.name, (sortedShelves.get(s.name) ?? 0) + 1); drawTally();
        clear(status).append(h('span', { class: 'badge b-ok' }, s.storage ? `✓ Put in ${s.name}` : `✓ Put on ${s.name}`), auto ? ' (automatically)' : '');
        announce(`${r.title}: ${genre}. ${s.storage ? 'Put in' : 'Put on'} ${s.name}.`);
      } catch (x) { alert(x.message); }
    };
    // Where it goes: a shelf for its genre with room; if they're all full, a storage cabinet.
    const goes = p.goes;
    const others = p.shelves.filter(s => !s.full && s.id !== goes?.id);
    const allFull = p.shelves.length && p.shelves.every(s => s.full);
    const box = h('div', { class: `placement${goes?.storage ? ' to-storage' : ''}` },
      h('div', { class: 'placement-genre' }, genre),
      goes && !goes.storage ? h('div', { class: 'placement-shelf' }, 'Goes on ', h('strong', {}, goes.name),
          others.length ? h('span', { class: 'small muted' }, ` (also fits: ${others.map(s => s.name).join(', ')})`) : null)
        : goes?.storage ? h('div', { class: 'placement-shelf' }, goes.why ? h('div', { class: 'small' }, `${goes.why} —`) : null, 'Put it in ', h('strong', {}, goes.name), goes.why ? h('span', { class: 'small muted' }, ' (storage)') : null)
        : p.into === 'cabinets' ? h('div', { class: 'small' }, p.genre ? `No cabinet with room is set up for ${p.genre}, and there’s no cabinet with room for any genre. Tick ${p.genre} on a cabinet, or add a Misc. cabinet with no genres ticked (Shelves & locations).` : 'The book services didn’t say its genre, so no cabinet was picked. Set its genre on the book’s page (Open → Edit details).')
        : allFull ? h('div', { class: 'small' }, `${p.shelves.map(s => s.name).join(' and ')} ${p.shelves.length === 1 ? 'is' : 'are'} full, and no storage cabinet has room. Add one under Shelves & locations (tick “This is a storage cabinet”).`)
        : h('div', { class: 'small' }, p.genre ? `No shelf is set up for ${p.genre} yet. Tick ${p.genre} on a shelf under Shelves & locations, or put it on any shelf later.` : 'The book services didn’t say. Set its genre on the book’s page (Open → Edit details).'),
      goes ? h('div', { class: 'row', style: 'margin-top:6px' },
        h('button', { type: 'button', class: 'primary', onclick: () => putOn(goes) }, goes.storage ? `Put it in ${goes.name}` : `Put it on ${goes.name}`),
        others.slice(0, 2).map(s => h('button', { type: 'button', onclick: () => putOn(s) }, `Put it on ${s.name}`))) : null,
      status);
    drawTally();
    if (autoShelve.checked && goes) putOn(goes, true);
    else announce(`${r.title}: ${genre}.${goes ? (goes.storage ? ` ${goes.why}. Put it in ${goes.name}.` : ` Goes on ${goes.name}.`) : ''}`);
    return box;
  };
  // A book already in the library: add this one as another copy, or cancel.
  const asking = new Map();                                       // book → its unanswered “already in the library” question
  const askAlreadyHave = (r, raw, store, here, replace) => {
    // The same book scanned again while its question is still waiting: don't ask twice — point at the first one.
    const open = asking.get(r.edition_id);
    if (open?.isConnected) {
      // One note per book (the newest), not a pile of them.
      results.querySelectorAll(`[data-again="${r.edition_id}"]`).forEach(n => n.remove());
      replace(h('div', { class: 'small muted', 'data-again': String(r.edition_id) }, `“${r.title}” scanned again — answer the question about it below.`));
      open.classList.remove('flash'); void open.offsetWidth; open.classList.add('flash');
      return;
    }
    const answered = (node) => { asking.delete(r.edition_id); replace(node); };
    // Filling a shelf, and our only copy isn't on it yet: offer to shelve ours instead of adding a duplicate.
    const ours = r.copies.length === 1 ? r.copies[0] : null;
    const putOurs = mode !== 'donation' && here && ours && String(ours.shelf_id ?? '') !== here ? h('button', { onclick: async () => {
      try {
        const m = await put(`/api/copies/${ours.copy_code}/shelf`, { shelf_id: here }); bump(here);
        const moved = alertBox('ok', `Put “${r.title}” ${onIn(here)} ${shelfName(here)}`, 'No new copy was added.');
        answered(m.shelf_warning ? h('div', {}, moved, shelfWarningBox(m.shelf_warning, ours.copy_code)) : moved);
        announce(`Put ${r.title} ${onIn(here)} ${shelfName(here)}`);
      } catch (x) { alert(`${x.message} ${x.action ?? ''}`); }
    } }, `Put ours ${onIn(here)} ${shelfName(here)}`) : null;
    const n = r.copies.length;
    const box = alertBox('warn', `Already in the library: “${r.title}”`,
      h('div', { style: 'margin:2px 0 6px' }, `You already have ${n} cop${n === 1 ? 'y' : 'ies'}. Add this one as another copy?`),
      h('div', { class: 'row answer-row' },
        h('button', { class: 'primary', onclick: async () => {
          try { asking.delete(r.edition_id); const r2 = await post('/api/quick-add', { isbn: raw, store_code: store, shelf_id: here, replacement_cost: cost.value, add_copy: true, sort_into: mode === 'donation' ? sortInto : undefined }); showAdded(r2, here, replace); }
          catch (x) { alert(`${x.message} ${x.action ?? ''}`); }
        } }, 'Add as a copy'),
        h('button', { onclick: () => { answered(alertBox('info', `Cancelled — “${r.title}” wasn’t added.`)); announce('Cancelled'); inp.focus(); } }, 'Cancel'),
        putOurs));
    asking.set(r.edition_id, box);
    replace(box);
    announce(`${r.title} is already in the library. Add as a copy, or cancel.`);
  };
  async function processScan(raw, picture) {
    let row = h('div', { class: 'alert info' }, `Looking up ${raw}…`);
    results.prepend(row);
    const replace = (node) => { row.replaceWith(node); row = node; };
    const here = mode === 'donation' ? '' : shelfId;               // the shelf when this book was scanned (none when sorting)
    // Only the store barcode was seen: the ISBN printed on the book says exactly which book it is (many paperbacks
    // share one store barcode), so read that from the camera picture first.
    if (picture && isStoreScan(raw)) {
      const isbn = await isbnFromPicture(picture);
      if (isbn) { row.remove(); results.prepend(alertBox('info', `ISBN ${isbn} read from the back cover`)); return processScan(isbn); }
      picture = null;                                                // tried: don't read it again below
    }
    try {
      const store = isIsbnScan(raw.replace(/\D/g, '')) || /^\d{9}[\dXx]$/.test(raw.replace(/[^\dXx]/g, '')) ? pendingStore : null;
      const r = await post('/api/quick-add', { isbn: raw, store_code: store, shelf_id: here, replacement_cost: cost.value, sort_into: mode === 'donation' ? sortInto : undefined });
      if (store) pendingStore = null;
      if (r.status === 'needs_isbn') {
        pendingStore = r.store_code;
        // Older paperback: read the ISBN printed on the back from the camera picture, then carry on by itself.
        replace(alertBox('info', 'Store barcode', picture === null ? 'The ISBN printed on the book couldn’t be read from the camera picture. ' : '', r.reason,
          h('div', { class: 'row' }, photoButton('Take a photo of the ISBN', async (blob) => {
            const found = await isbnFromPicture(blob);
            if (found) handle(found); else alert(`Couldn’t read the ISBN. ${PHOTO_TIP} Or type it.`);
          }))));
        return;
      }
      if (r.status === 'created' || r.status === 'copy_added') showAdded(r, here, replace);
      else if (r.status === 'already_have') askAlreadyHave(r, raw, store, here, replace);
      else {
        if (!needs.some(n => n.isbn === r.isbn)) { needs.unshift({ isbn: r.isbn, upc: r.store_code, reason: r.reason }); saveNeeds(needs); drawNeeds(); }
        replace(alertBox('warn', `${r.isbn}: ${r.reason}`, r.status === 'needs_review' ? `Possible match: ${r.candidates.map(c => c.title).join(', ')}. ` : '', 'Added to “Needs details” below.'));
      }
    } catch (e) {
      if (e instanceof OfflineError) { needs.unshift({ isbn: raw, reason: 'The library computer could not be reached.' }); saveNeeds(needs); drawNeeds(); }
      replace(errorBox(e));
    }
  }
  const form = h('form', { class: 'row', onsubmit: (e) => { e.preventDefault(); const v = inp.value.trim(); if (v) { inp.value = ''; handle(v); } inp.focus(); } },
    h('div', { style: 'flex:1;min-width:220px' }, h('label', { for: 'quickisbn' }, 'Scan or type an ISBN'), Object.assign(inp, { id: 'quickisbn' })),
    h('button', { class: 'primary', type: 'submit' }, 'Add'));
  const cam = cameraScanButton('Scan with camera (keeps scanning)', handle, { accept: (v) => isIsbnScan(v) || isStoreScan(v), repeatMs: 2000,
    hint: 'Hold each book’s back-cover barcode up to the camera, one at a time.', rejectHint: 'That barcode isn’t a book barcode — use the main barcode on the back cover.' });
  if (cam) form.append(cam.button);
  // No barcode that works: search by title, then carry on as if its ISBN had been scanned.
  form.append(h('button', { type: 'button', onclick: async () => {
    const pick = await findBookByTitle({ online: true });
    inp.focus();
    if (!pick) return;
    if (pick.book.isbn) return handle(pick.book.isbn);
    results.prepend(pick.kind === 'catalog'
      ? alertBox('warn', `“${pick.book.title}” is already in your library but has no ISBN.`, h('div', { class: 'row', style: 'margin-top:4px' }, h('a', { class: 'btn', href: `#/catalog/${pick.book.id}` }, 'Open it to add a copy')))
      : alertBox('warn', `No ISBN is listed for “${pick.book.title}” (${pick.book.source}).`, 'Add it on Add a book instead: search by title there and the details are filled in for you.'));
  } }, 'Search by title'));
  drawShelves(); drawBanner();
  setTimeout(() => inp.focus(), 0);
  updateCounter(); drawNeeds();
  shelfCard.append(kindPick, banner, h('div', { class: 'row', style: 'margin-top:10px' }, nextBtn,
    h('div', { class: 'field', style: 'margin:0' }, pickLabel, shelfSel), newBtn));
  drawMode();
  return page('Quick add',
    introBox,
    modeTabs,
    Object.assign(shelfCard, { className: 'card shelf-card' }), donationCard,
    h('div', { class: 'card quickadd-scan' }, form, cam ? cam.box : null, counter,
      h('details', { class: 'more-options' }, h('summary', {}, 'More options'), h('div', { class: 'row', style: 'margin-top:8px' }, field('Replacement cost ($)', cost)))),
    needsBox, results);
}

async function newEditionView(qs = '') {
  const prefillIsbn = new URLSearchParams(String(qs).replace(/^\?/, '')).get('isbn');
  const form = editionForm();
  const out = h('div');
  const copies = input('copies', '1', { type: 'number', min: 1, max: 200 });
  // Cover photo taken with the phone camera (or chosen from the photo library); uploaded when the book is saved.
  let photo = null;
  const photoPreview = h('div');
  const photoInput = h('input', { type: 'file', accept: 'image/*', class: 'file-hidden', onchange: (ev) => {
    photo = ev.target.files[0] ?? null;
    clear(photoPreview).append(photo ? h('div', { class: 'row', style: 'align-items:center' }, h('img', { src: URL.createObjectURL(photo), alt: 'Your cover photo', height: 120 }),
      h('span', {}, 'This photo will be saved as the cover.'), h('button', { type: 'button', onclick: () => { photo = null; photoInput.value = ''; clear(photoPreview); } }, 'Remove')) : null);
    const use = document.getElementById('usecover'); if (use && photo) use.checked = false;
  } });
  const photoBox = h('div', {}, h('h3', {}, 'Cover picture'), h('p', { class: 'small muted' }, 'Found automatically by the ISBN lookup when available. Otherwise take a photo of the front cover.'),
    h('label', { class: 'btn' }, 'Take a photo of the cover', photoInput), photoPreview);
  const shelf = shelfSelect('shelf_id');
  const cost = input('cost', '', { inputmode: 'decimal' });
  let lookedUp = null;
  // Fill a form field from a lookup suggestion (handles text boxes, lists, tags and the first series row).
  const seriesRow = () => form.querySelector('.series-row');
  const readField = (f) => f === 'tags' ? form.tags.value : f === 'series' ? JSON.stringify([seriesRow().querySelector('[name=series_name]').value, seriesRow().querySelector('[name=series_order]').value]) : (form[f]?.value ?? '');
  const writeField = (f, v) => {
    if (f === 'tags') form.tags.value = Array.isArray(v) ? v.join(', ') : v;
    else if (f === 'series') {
      const [name, order] = Array.isArray(v) && typeof v[0] === 'object' ? [v[0].name, v[0].order ?? ''] : JSON.parse(v);
      seriesRow().querySelector('[name=series_name]').value = name; seriesRow().querySelector('[name=series_order]').value = order;
    } else if (form[f]) form[f].value = v;
  };
  const isEmpty = (f) => f === 'series' ? !seriesRow().querySelector('[name=series_name]').value.trim() : !String(readField(f)).trim();
  const lookup = h('button', { type: 'button', onclick: async () => {
    clear(out);
    if (!form.isbn.value.trim()) return out.append(alertBox('warn', 'Enter or scan an ISBN first.'));
    lookup.disabled = true; lookup.textContent = 'Looking up…';
    try {
      const r = await post('/api/lookup/isbn', { isbn: form.isbn.value });
      if (r.error) out.append(alertBox('warn', r.error));
      else if (!r.found) out.append(alertBox('info', 'No record found for this ISBN. Please enter the details by hand.', 'You can still take a photo of the cover below.'));
      else {
        lookedUp = r;
        const rows = r.fields.map(f => {
          const before = readField(f.field), auto = isEmpty(f.field);
          if (auto) writeField(f.field, f.value);
          return h('div', { style: 'margin:4px 0' }, h('label', { style: 'font-weight:400' },
            h('input', { type: 'checkbox', checked: auto, onchange: (e) => writeField(f.field, e.target.checked ? f.value : before) }),
            ' ', h('strong', {}, `${f.label}: `), f.display, ' ', h('span', { class: 'small muted' }, `(${f.source})`)));
        });
        out.append(alertBox('info', `Found ${r.fields.length} detail(s) from ${r.sources.join(' and ')}. Ticked ones are filled in below — untick anything that is wrong.`,
          h('div', {}, rows),
          r.sources.includes('Google Books') ? h('p', { class: 'small' }, 'Some details powered by ', h('a', { href: `https://books.google.com/books?vid=ISBN${encodeURIComponent(form.isbn.value.replace(/[^0-9Xx]/g, ''))}`, target: '_blank', rel: 'noopener' }, 'Google Books'), '.') : null,
          (r.covers ?? []).length ? h('div', { style: 'margin-top:8px' }, h('strong', {}, (r.covers.length > 1 ? `${r.covers.length} cover pictures found — pick one:` : 'Cover picture found:')),
            (lookedUp.chooser = coverChooser(r.covers, { selected: photo ? -1 : 0, noneLabel: photo ? 'Keep my photo' : 'No cover picture' })).el)
            : h('p', {}, 'No cover picture was found — you can take a photo of the cover below.')));
      }
    } catch (e) { out.append(errorBox(e)); }
    lookup.disabled = false; lookup.textContent = 'Look up ISBN';
  } }, 'Look up ISBN');
  form.isbn.after(lookup);
  // Scan the ISBN barcode on the back cover with the phone/laptop camera, then look it up automatically.
  // A store barcode (UPC) goes in its own field; the ISBN still has to come from the book (text, or the barcode inside).
  const storeNote = h('div');
  const gotStore = async (code, picture) => {
    form.upc.value = code; form.isbn.value = '';
    const readPhoto = async (blob) => {
      const isbn = await isbnFromPicture(blob);
      if (isbn) {
        form.isbn.value = isbn;
        clear(storeNote).append(alertBox('ok', `ISBN ${isbn} read from the back cover`, 'Check the details below are this book, then save.'));
        lookup.click();
      } else clear(storeNote).append(alertBox('warn', 'Couldn’t read the ISBN from the picture', PHOTO_TIP, h('div', { class: 'row' }, photoButton('Take a photo of the ISBN', readPhoto))));
      return isbn;
    };
    clear(storeNote).append(alertBox('info', 'Store barcode saved for this book', STORE_HINT, h('div', { class: 'row' }, photoButton('Take a photo of the ISBN', readPhoto))));
    if (picture && await readPhoto(picture)) return;
    try {
      const r = await get(`/api/editions/by-store-code?code=${encodeURIComponent(code)}`);
      if (r.editions.length) clear(storeNote).append(alertBox('warn', 'This store barcode is already in the catalog:',
        h('div', {}, ...r.editions.map(e => h('div', {}, h('a', { href: `#/catalog/${e.id}` }, e.title), e.authors ? ` — ${e.authors}` : ''))), 'Open it to add another copy instead.'));
    } catch { /* offline: the note above still helps */ }
  };
  const isbnCam = cameraScanButton('Scan ISBN with camera', (v, picture) => {
    if (isStoreScan(v)) return gotStore(v, picture);
    form.isbn.value = isbnOf(v); clear(storeNote); announce(`ISBN ${isbnOf(v)} scanned`); lookup.click();
  }, {
    once: true,
    accept: (v) => isIsbnScan(v) || isStoreScan(v),
    hint: 'Point the camera at the barcode on the back cover (the one with the ISBN number).',
    rejectHint: 'That barcode isn’t a book barcode. Use the main barcode on the back cover.',
  });
  if (isbnCam) { isbnCam.button.classList.add('primary'); lookup.after(isbnCam.button); form.isbn.closest('.field').after(isbnCam.box); }
  form.isbn.closest('.field').after(storeNote);
  // No barcode that works? Find the book from a photo of its front cover or spine.
  const coverBox = h('div');
  const usePick = (pick) => {
    if (!pick) return;
    if (pick.kind === 'catalog') {
      clear(storeNote).append(alertBox('warn', `“${pick.book.title}” is already in your library.`, h('div', {}, h('a', { class: 'btn primary', href: `#/catalog/${pick.book.id}` }, 'Open it to add a copy'))));
      return;
    }
    const b = pick.book;
    if (b.isbn) {
      form.isbn.value = b.isbn;
      clear(storeNote).append(alertBox('info', `Found “${b.title}” (${b.source})`, 'The details below come from one edition of this book. Check the publisher and year match the copy in your hand, and change anything that differs.'));
      lookup.click();
    } else {
      form.title.value = b.title; form.authors.value = b.authors ?? ''; if (b.year) form.pub_year.value = b.year; if (b.publisher) form.publisher.value = b.publisher;
      clear(storeNote).append(alertBox('info', `Filled in “${b.title}” from ${b.source}`, 'No ISBN was listed — check the details and add anything missing.'));
    }
  };
  const coverBtn = pictureButton('Photo of the cover or spine', coverBox, async (blob) => usePick(await findBookFromPhoto(blob, { online: true })));
  const titleBtn = h('button', { type: 'button', onclick: async () => usePick(await findBookByTitle({ online: true })) }, 'Search by title');
  storeNote.after(h('div', { class: 'row', style: 'margin:4px 0 8px' }, coverBtn, titleBtn, h('span', { class: 'small muted' }, 'no barcode, or it won’t scan?')), coverBox);
  const prefillUpc = new URLSearchParams(String(qs).replace(/^\?/, '')).get('upc');
  if (prefillUpc) form.upc.value = prefillUpc;
  if (prefillIsbn) { form.isbn.value = prefillIsbn; setTimeout(() => lookup.click(), 0); }
  form.isbn.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const v = form.isbn.value.replace(/\s|-/g, '');
    if (isStoreScan(v)) return gotStore(v);       // a USB scanner read the store barcode into the ISBN box
    lookup.click();
  });
  const save = async (reason) => {
    const data = { ...form.collect(), source: lookedUp ? 'lookup' : 'manual' };
    if (reason) data.confirm_distinct_reason = reason;
    try {
      const { id } = await post('/api/editions', data);
      if (Number(copies.value) > 0) await post(`/api/editions/${id}/copies`, { count: Number(copies.value), shelf_id: shelf.value, replacement_cost: cost.value });
      if (photo) await uploadCover(id, photo).catch(x => alert(`The book was saved, but the cover photo could not be uploaded: ${x.message}`));
      else if (lookedUp?.chooser?.value()) await post(`/api/editions/${id}/cover-from-url`, { url: lookedUp.chooser.value() }).catch(() => {});
      if (data.isbn) saveNeeds(loadNeeds().filter(n => n.isbn.replace(/[^0-9X]/gi, '') !== String(data.isbn).replace(/[^0-9X]/gi, '')));
      location.hash = `#/catalog/${id}`;
    } catch (e) {
      if (e.code === 'possible_duplicate') {
        clear(out).append(alertBox('warn', 'This book may already be in the catalog:', table([{ key: 'title', label: 'Title', render: c => link(`#/catalog/${c.id}`, c.title) }, { key: 'authors', label: 'Author' },
          { key: 'isbn', label: 'ISBN' }, { key: 'publisher', label: 'Publisher' }, { key: 'pub_year', label: 'Year' }, { key: 'reasons', label: 'Why', render: c => c.reasons.join(', ') },
          { key: 'x', label: '', sort: false, render: c => h('button', { class: 'primary', onclick: async () => { const codes = await post(`/api/editions/${c.id}/copies`, { count: Number(copies.value) || 1, shelf_id: shelf.value, replacement_cost: cost.value }); alert(`Added copies ${codes.codes.join(', ')} to the existing edition.`); location.hash = `#/catalog/${c.id}`; } }, 'Same edition — add copies to it') }], e.details.candidates),
          h('button', { onclick: async () => { const d = await dialog('Create a separate edition', field('Why is this a different edition?', input('reason', '', { required: true, placeholder: 'e.g. different cover / publisher / year' }))); if (d) save(d.reason); } }, 'It is a different edition…')));
        out.scrollIntoView();
      } else { clear(out).append(errorBox(e)); out.scrollIntoView(); }
    }
  };
  return page('Add a book', h('p', {}, 'Scan the ISBN barcode on the back cover (with a USB scanner, or “Scan ISBN with camera” on a phone), or type the details. Saving never requires the internet.'),
    h('div', { class: 'card' }, form, photoBox, h('h3', {}, 'Physical copies'), h('div', { class: 'row' }, field('Number of copies', copies), field('Shelf', shelf, 'optional'), field('Replacement cost ($)', cost, 'optional')),
      out, h('button', { class: 'primary', onclick: () => form.reportValidity() && save() }, 'Save book')));
}

async function editionView(id) {
  const e = await get(`/api/editions/${id}`);
  const cover = e.cover_file ? h('img', { class: 'cover', src: `/api/editions/${id}/cover?v=${encodeURIComponent(e.cover_file)}`, alt: `Cover of ${e.title}` }) : h('div', { class: 'cover', role: 'img', 'aria-label': 'No cover' }, 'No cover');
  const copySel = new Set();
  const out = h('div');
  const editBtn = can('catalog.edit') ? h('button', { onclick: async () => {
    const f = editionForm(e);
    const d = await dialog(`Edit “${e.title}”`, f);
    if (!d) return;
    try { await put(`/api/editions/${id}`, { ...f.collect(), version: e.version }); reload(); } catch (x) { alert(`${x.message} ${x.action ?? ''}`); }
  } }, 'Edit details') : null;
  const lookupBtn = can('catalog.edit') && e.isbn ? h('button', { onclick: async () => {
    const r = await post(`/api/editions/${id}/lookup`);
    if (r.error) return clear(out).append(alertBox('warn', r.error));
    const covers = r.covers ?? [];
    if (!r.fields.length && !covers.length) return clear(out).append(alertBox('info', r.found ? 'Lookup found nothing new.' : 'No record found for this ISBN.'));
    // A book with a cover keeps it unless a new one is picked; one without gets the best picture found.
    const chooser = covers.length ? coverChooser(covers, { selected: r.has_cover ? -1 : 0, noneLabel: r.has_cover ? 'Keep the current cover' : 'No cover picture' }) : null;
    const shown = (v) => v == null || v === '' ? '(blank)' : Array.isArray(v) ? v.map(x => typeof x === 'object' ? x.name + (x.order != null ? ` #${x.order}` : '') : x).join(', ') : String(v).slice(0, 120);
    const boxes = r.fields.map(f => h('div', { style: 'margin:4px 0' }, h('label', { style: 'font-weight:400' }, h('input', { type: 'checkbox', 'data-k': f.field, checked: !f.manually_edited && (f.current == null || f.current === '' || (Array.isArray(f.current) && !f.current.length)) }),
      ' ', h('strong', {}, `${f.label}: `), `“${shown(f.current)}” → `, h('strong', {}, f.display), ' ', h('span', { class: 'small muted' }, `(${f.source})`), f.manually_edited ? h('span', {}, ' ', badge('manually edited')) : null)));
    clear(out).append(alertBox('info', 'Suggested changes — tick the ones to accept. Manually edited fields are unticked by default and are never overwritten silently.', h('div', {}, boxes),
      chooser ? h('div', {}, h('strong', {}, covers.length > 1 ? `${covers.length} cover pictures found:` : 'Cover picture found:'), chooser.el) : null,
      h('div', { class: 'row' }, h('button', { class: 'primary', onclick: async () => {
        const accept = {}; out.querySelectorAll('input[data-k]:checked').forEach(c => { accept[c.dataset.k] = r.fields.find(f => f.field === c.dataset.k).value; });
        if (Object.keys(accept).length) await put(`/api/editions/${id}`, { ...accept, version: r.version, from_lookup: true });
        if (chooser?.value()) await post(`/api/editions/${id}/cover-from-url`, { url: chooser.value() }).catch(x => alert(x.message));
        reload();
      } }, 'Apply selected'), h('button', { onclick: () => clear(out) }, 'Reject all'))));
  } }, 'Look up details and covers online') : null;
  const coverBtn = can('catalog.edit') ? h('label', { class: 'btn' }, e.cover_file ? 'Replace cover photo' : 'Add cover photo', h('input', { type: 'file', accept: 'image/*', class: 'file-hidden', onchange: async (ev) => {
    const file = ev.target.files[0]; if (!file) return;
    try { await uploadCover(id, file); reload(); } catch (x) { alert(x.message); }
  } })) : null;
  const holdBtn = can('holds.manage') ? h('button', { onclick: async () => {
    let picked = null;
    const box = h('div', {}, borrowerPicker(b => { picked = b; box.closest('form').requestSubmit(); }));
    const ok = await dialog('Place a hold', box, { submit: 'Close' });
    if (ok && picked) {
      const body = { edition_id: id, borrower_id: picked.id, client_txn_id: uid(), client_time: new Date().toISOString() };
      try { const r = await post('/api/holds', body); alert(`Hold placed. Queue position ${r.position}.`); reload(); }
      catch (x) {
        if (x instanceof OfflineError) { offlineQueue.add('hold', '/api/holds', body, `Hold on “${e.title}” for ${picked.first_name} ${picked.last_name}`); alert('Server unreachable. The hold is saved as PENDING. Its queue position is assigned by the host when it syncs.'); }
        else alert(`${x.message} ${x.action ?? ''}`);
      }
    }
  } }, 'Place hold') : null;
  // Put this book's copies on a shelf (all, or the ones ticked below), or make a new shelf for them on the spot.
  const shelfable = e.copies.filter(c => c.status !== 'withdrawn');
  const shelveBtn = can('copies.manage') ? h('button', { onclick: async () => {
    if (!shelfable.length) {
      const d = await dialog('Put this book on a shelf', h('div', {}, h('p', {}, 'This book has no copies yet. Add the copies that are going on the shelf:'),
        field('How many copies', input('count', '1', { type: 'number', min: 1, max: 200, required: true })), field('Shelf', shelfSelect('shelf_id'))), { submit: 'Add to shelf' });
      if (!d) return;
      try {
        const r = await post(`/api/editions/${id}/copies`, { count: Number(d.count), shelf_id: d.shelf_id });
        flash = h('div', {}, alertBox('ok', `Added ${r.codes.length === 1 ? `copy ${r.codes[0]}` : `${r.codes.length} copies (${r.codes.join(', ')})`}${d.shelf_id ? ` on “${(meta.shelves ?? []).find(s => String(s.id) === d.shelf_id)?.name}”` : ''}.`),
          r.shelf_warning ? shelfWarningBox(r.shelf_warning, r.codes[0], { onMoved: () => reload() }) : null);
        reload();
      } catch (x) { alert(`${x.message} ${x.action ?? ''}`); }
      return;
    }
    const picked = new Set(copySel.size ? [...copySel] : shelfable.map(c => c.copy_code));
    const sel = shelfSelect('shelf_id', shelfable.find(c => c.shelf_id != null)?.shelf_id ?? meta.shelves?.[0]?.id ?? '');
    const genres = h('p', { class: 'small muted', style: 'margin:4px 0 0' });
    const showGenres = () => { const s = (meta.shelves ?? []).find(x => String(x.id) === sel.value); genres.textContent = !sel.value ? 'Not on a shelf.' : s?.genres?.length ? `For: ${s.genres.join(', ')}` : 'Any genre'; };
    sel.addEventListener('change', showGenres); showGenres();
    const d = await dialog(`Put “${e.title}” on a shelf`, h('div', {},
      h('div', { class: 'field' }, h('label', { for: 'shelvesel' }, 'Shelf'), Object.assign(sel, { id: 'shelvesel' }), genres),
      field('Or make a new shelf', input('new_shelf', '', { placeholder: 'New shelf name, e.g. Shelf 7', maxlength: 60 }), 'leave blank to use the shelf above'),
      shelfable.length > 1 ? h('fieldset', { class: 'genre-picks' }, h('legend', {}, 'Which copies?'),
        h('div', { class: 'genre-pick-list' }, shelfable.map(c => h('label', { class: 'genre-pick' }, h('input', { type: 'checkbox', checked: picked.has(c.copy_code),
          onchange: (ev) => ev.target.checked ? picked.add(c.copy_code) : picked.delete(c.copy_code) }), ` ${c.copy_code}`, h('span', { class: 'small muted' }, ` (${c.shelf ?? 'no shelf'})`))))) : null),
      { submit: 'Put on shelf' });
    if (!d) return;
    if (!picked.size) return alert('Tick at least one copy.');
    try {
      const r = await post(`/api/editions/${id}/shelve`, { shelf_id: d.shelf_id, new_shelf: d.new_shelf, codes: [...picked] });
      if (d.new_shelf) meta = await get('/api/meta');
      const what = r.codes.length === 1 ? `Copy ${r.codes[0]}` : `${r.codes.length} copies`;
      flash = h('div', {}, alertBox('ok', r.shelf ? `${what} put on “${r.shelf}”.` : `${what} taken off the shelf.`),
        r.shelf_warning ? shelfWarningBox(r.shelf_warning, r.codes[0], { onMoved: () => reload(), codes: r.codes, editionId: id }) : null);
      reload();
    } catch (x) { alert(`${x.message} ${x.action ?? ''}`); }
  } }, 'Put on a shelf') : null;
  const addCopiesBtn = can('copies.manage') ? h('button', { onclick: async () => {
    const d = await dialog('Add copies', h('div', {}, field('How many', input('count', '1', { type: 'number', min: 1, max: 200, required: true })), field('Shelf', shelfSelect('shelf_id')), field('Replacement cost ($)', input('replacement_cost'))));
    if (d) { const r = await post(`/api/editions/${id}/copies`, { ...d, count: Number(d.count) }); alert(`New copy IDs: ${r.codes.join(', ')}${r.shelf_warning ? `\n\nWrong shelf? ${r.shelf_warning.message}` : ''}`); reload(); }
  } }, 'Add copies') : null;
  // Delete: the book and everything about it is erased (money records stay on students' balances, without the book's name).
  const deleteBtn = can('catalog.edit') && can('copies.manage') && !e.is_archived ? h('button', { class: 'danger', onclick: async () => {
    try {
      const p = await get(`/api/editions/${id}/delete-plan`);
      if (p.mode === 'blocked') return alert(`“${p.title}” can’t be deleted yet: ${p.checked_out.length} cop${p.checked_out.length === 1 ? 'y is' : 'ies are'} checked out (${p.checked_out.join(', ')}). Delete it after ${p.checked_out.length === 1 ? 'it is' : 'they are'} returned.`);
      const what = [h('p', {}, `“${p.title}” will be deleted completely, with nothing left anywhere in the library:`),
        h('ul', {}, h('li', {}, `its ${p.copies} cop${p.copies === 1 ? 'y' : 'ies'}${p.checkouts ? ` and ${p.checkouts} past checkout${p.checkouts === 1 ? '' : 's'}` : ''}`),
          p.holds ? h('li', {}, `${p.holds} hold${p.holds === 1 ? '' : 's'} (cancelled)`) : null,
          h('li', {}, 'it disappears from the catalog, All copies, the student catalog, reports and students’ history')),
        h('p', { class: 'small muted' }, 'Fines or payments a student had for it stay on their balance, without the book’s name.'),
        h('p', {}, h('strong', {}, 'This can’t be undone.'), ' To have it again, add it again.')];
      const d = await dialog(`Delete “${p.title}”?`, h('div', {}, ...what), { submit: 'Delete book', danger: true });
      if (!d) return;
      const r = await post(`/api/editions/${id}/delete`, d);
      announce(`Deleted ${r.title}`);
      flash = alertBox('ok', `Deleted “${r.title}”.`);
      location.hash = '#/catalog';
    } catch (x) { alert(`${x.message} ${x.action ?? ''}`); }
  } }, 'Delete book') : null;
  const mergeBtn = can('catalog.edit') && can('copies.manage') && !e.is_archived ? h('button', { onclick: async () => {
    const results = h('div'); let target = null;
    const q = input('q', '', { type: 'search', placeholder: 'Title, author or ISBN of the edition to KEEP' });
    q.addEventListener('input', async () => {
      if (q.value.trim().length < 2) return clear(results);
      const r = await get(`/api/editions?q=${encodeURIComponent(q.value)}&page_size=10`);
      clear(results).append(table([{ key: 'title', label: 'Title' }, { key: 'authors', label: 'Author' }, { key: 'isbn', label: 'ISBN' }, { key: 'pub_year', label: 'Year' },
        { key: 'x', label: '', sort: false, render: x => x.id === Number(id) ? '(this one)' : h('button', { type: 'button', onclick: () => { target = x; results.closest('form').requestSubmit(); } }, 'Keep this one') }], r.rows));
    });
    const ok = await dialog(`Merge “${e.title}” into another edition`, h('div', {}, h('p', {}, 'Use this only when two records describe the SAME edition. This record’s copies, loans, holds and history move to the edition you keep.'), field('Find the edition to keep', q), results), { submit: 'Close' });
    if (!ok || !target) return;
    const p = await get(`/api/editions/${id}/merge-preview?into=${target.id}`);
    const d = await dialog('Confirm merge', h('div', {},
      h('p', {}, `Merge #${p.from.id} “${p.from.title}” → keep #${p.into.id} “${p.into.title}”.`),
      h('ul', {}, h('li', {}, `${p.copies.length} copies move (IDs unchanged): ${p.copies.map(c => c.copy_code).join(', ') || 'none'}`), h('li', {}, `${p.active_loans} active loan(s), ${p.total_loans} loan(s) in history stay attached to their copies`),
        h('li', {}, `${p.holds} active hold(s) move to the kept edition`), p.hold_conflicts.length ? h('li', {}, `${p.hold_conflicts.length} student(s) have holds on both — the later hold will be cancelled`) : null),
      h('p', { class: 'small' }, p.note), field('Reason', input('reason', '', { required: true }))), { submit: 'Merge editions', danger: true });
    if (!d) return;
    try { const r = await post(`/api/editions/${id}/merge`, { into: target.id, reason: d.reason }); alert(`Merged. ${r.copies} copies and ${r.holds} holds moved.`); location.hash = `#/catalog/${target.id}`; }
    catch (x) { alert(`${x.message} ${x.action ?? ''}`); }
  } }, 'Merge duplicate…') : null;
  const labels = (kind) => () => { const codes = copySel.size ? [...copySel] : e.copies.filter(c => c.status !== 'withdrawn').map(c => c.copy_code); window.open(`/labels?kind=${kind}&codes=${codes.join(',')}`, '_blank'); };
  return page(e.title + (e.subtitle ? `: ${e.subtitle}` : ''),
    h('div', { class: 'card' }, h('div', { class: 'row', style: 'align-items:flex-start;gap:18px' }, cover,
      h('dl', { class: 'kv', style: 'flex:1' }, ...[['Author', e.authors], ['ISBN', e.isbn], ['Store barcode', e.upc], ['Publisher', e.publisher], ['Year', e.pub_year], ['Pages', e.pages], ['Edition', e.edition_info], ['Format', e.format_name],
        ['Genre', [e.primary_genre_name, ...e.genres.map(g => g.name)].filter(Boolean).join(', ')], ['Tags', e.tags.join(', ')], ['Language', e.language],
        ['Reading level', e.reading_level || 'Not specified'], ['Age rating', e.age_range ? [h('span', { class: 'badge b-warn age-badge' }, e.age_range), ageBasis(e) ? h('span', { class: 'small muted' }, ` ${ageBasis(e)}`) : null] : 'Not known'], ['Public catalog', e.is_public ? 'Shown' : 'Hidden'], ['Metadata source', e.metadata_source]]
        .map(([k, v]) => [h('dt', {}, k), h('dd', {}, v ?? '—')]),
        e.series.length ? [h('dt', {}, 'Series'), h('dd', {}, e.series.map((s, i) => [i ? '; ' : '', link(`#/series/${s.id}`, s.name), s.order != null ? ` #${s.order}` : ' (number unknown)', s.notes ? ` — ${s.notes}` : '']))] : null,
        e.staff_notes ? [h('dt', {}, 'Staff-only notes'), h('dd', {}, e.staff_notes)] : null)),
      e.description ? h('p', {}, e.description) : null,
      e.merged_into_id ? alertBox('info', 'This edition was merged into another record.', link(`#/catalog/${e.merged_into_id}`, 'Open the kept edition')) : null,
      e.flag?.open ? alertBox('warn', 'This book is flagged for review.', can('flags.review') ? link('#/flags', 'Review flagged books') : 'Someone who reviews flagged books will look at it.') : null,
      !e.flag?.open && e.flag?.last_decision ? h('p', { class: 'small muted' }, `Flag reviewed ${fmtTime(e.flag.last_decision.decided_at)} by ${e.flag.last_decision.decided_by_name ?? 'staff'}: ${FLAG_DECISIONS[e.flag.last_decision.status][0].toLowerCase()}`,
        e.flag.last_decision.decision_note ? ` — “${e.flag.last_decision.decision_note}”` : '', '.') : null,
      e.has_lookup_proposal ? alertBox('info', 'ISBN lookup found suggested details for this book.', 'Click “Look up details and covers online” to review and accept or reject them.') : null,
      e.lookup_status === 'failed' && !e.has_lookup_proposal ? h('p', { class: 'small muted' }, 'ISBN lookup has not succeeded yet; it will be retried automatically when the internet is available.') : null,
      h('div', { class: 'row noprint' }, editBtn, lookupBtn, coverBtn, shelveBtn, addCopiesBtn, holdBtn, mergeBtn,
        can('catalog.edit') && !e.flag?.open ? h('button', { onclick: async () => {
          const d = await dialog('Flag this book for review', h('div', {}, h('p', {}, 'The book goes on the Flagged books list for review. Nothing changes until someone reviews it.'),
            field('Why should it be reviewed?', textarea('note', '', { required: true }))), { submit: 'Flag for review' });
          if (d) { try { await post(`/api/editions/${id}/flag`, d); reload(); } catch (x) { alert(x.message); } }
        } }, 'Flag for review') : null,
        can('catalog.edit') && e.is_public ? h('button', { onclick: async () => { await post(`/api/editions/${id}/feature`, { featured: !e.featured }); reload(); } },
          e.featured ? '★ Featured — remove' : '☆ Feature on student catalog') : null, deleteBtn), out),
    h('h2', {}, `Physical copies (${e.copies.length})`),
    h('div', { class: 'row noprint', style: 'margin-bottom:8px' }, can('copies.manage') ? [h('button', { onclick: labels('copy') }, 'Print copy labels'), h('button', { onclick: labels('isbn') }, 'Print ISBN labels'),
      h('span', { class: 'small muted' }, 'Tick copies to print only those; otherwise all are printed. Reprinting never changes IDs.')] : null),
    table([{ key: 'sel', label: '', sort: false, render: c => h('input', { type: 'checkbox', 'aria-label': `Select ${c.copy_code}`, onchange: (ev) => ev.target.checked ? copySel.add(c.copy_code) : copySel.delete(c.copy_code) }) },
      { key: 'copy_code', label: 'Copy ID', render: c => link(`#/copy/${c.copy_code}`, c.copy_code) }, { key: 'status', label: 'Status', render: c => [badge(c.status), c.due_date ? ` due ${fmtDate(c.due_date)}` : ''] },
      { key: 'condition', label: 'Condition' }, { key: 'shelf', label: 'Shelf', render: shelfText }, { key: 'replacement_cost_cents', label: 'Replacement', render: c => c.replacement_cost_cents == null ? '—' : money(c.replacement_cost_cents) }], e.copies, { empty: 'No copies yet.' }),
    h('h2', {}, 'Hold queue'),
    table([{ key: 'pos', label: 'Position', sort: false, render: (r) => String(e.holds.indexOf(r) + 1) }, { key: 'status', label: 'Status', render: r => badge(r.status) },
      { key: 'last_name', label: 'Student', render: r => r.last_name ? `${r.last_name}, ${r.first_name} (${r.library_id})` : '(hidden)' }, { key: 'placed_at', label: 'Placed', render: r => fmtTime(r.placed_at) },
      { key: 'x', label: '', sort: false, render: r => can('holds.manage') ? h('button', { onclick: async () => { const d = await confirmDialog('Cancel hold', 'Cancel this hold?', 'Cancel hold', true); if (d) { await post(`/api/holds/${r.id}/cancel`, d); reload(); } } }, 'Cancel') : '' }],
      e.holds, { sortable: false, empty: 'No active holds.' }),
    can('holds.reorder') && e.holds.filter(x => x.status === 'waiting').length > 1 ? h('button', { onclick: async () => {
      const waiting = e.holds.filter(x => x.status === 'waiting');
      const d = await dialog('Correct queue order', h('div', {}, h('p', {}, 'Enter hold numbers in the new order, separated by commas: ' + waiting.map(w => `#${w.id} ${w.last_name}`).join(', ')),
        field('New order', input('order', waiting.map(w => w.id).join(', '), { required: true })), field('Reason', input('reason', '', { required: true }))));
      if (d) { try { await post(`/api/editions/${id}/holds/reorder`, { order: d.order.split(/[,\s]+/).filter(Boolean).map(Number), reason: d.reason }); reload(); } catch (x) { alert(x.message); } }
    } }, 'Correct queue order…') : null);
}

async function copiesView() {
  const out = h('div'), list = h('div');
  const load = async (q = '', status = '', p = 1) => {
    const r = await get(`/api/copies?q=${encodeURIComponent(q)}&status=${status}&page=${p}`);
    clear(list).append(table([{ key: 'copy_code', label: 'Copy ID', render: c => link(`#/copy/${c.copy_code}`, c.copy_code) }, { key: 'title', label: 'Title', render: c => link(`#/catalog/${c.edition_id}`, c.title) },
      { key: 'status', label: 'Status', render: c => [badge(c.status), c.due_date ? ` due ${fmtDate(c.due_date)}` : ''] }, { key: 'condition', label: 'Condition' }, { key: 'shelf_location', label: 'Shelf' }, { key: 'format', label: 'Format' }], r.rows),
      pager(p, r.total, 50, (n) => load(q, status, n)),
      r.withdrawn_hidden ? h('p', { class: 'small muted' }, `${r.withdrawn_hidden} withdrawn cop${r.withdrawn_hidden === 1 ? 'y is' : 'ies are'} not shown (no longer in the library). Choose “withdrawn” in the status filter to see them.`) : null);
  };
  const statusSel = select('status', [['', 'All copies in the library'], ...['available', 'checked_out', 'held_for_pickup', 'damaged', 'under_repair', 'missing', 'lost', 'withdrawn'].map(s => [s, s.replace(/_/g, ' ')])], '', { onchange: () => load('', statusSel.value) });
  load();
  // Highest copy number ≠ number of copies? Say which numbers aren't in use and why, and offer to tidy them.
  const gapsBox = h('div'), msg = h('div');   // msg stays after tidying closes the panel
  const drawGaps = () => get('/api/copies/number-gaps').then(g => {
    clear(gapsBox);
    if (!g.highest || g.numbers_used === g.in_library) return;
    const summary = `Copy numbers go up to ${g.highest}. In the library: ${g.in_library}.` +
      (g.withdrawn ? ` Withdrawn (kept on record): ${g.withdrawn}.` : '') + (g.unused ? ` Not in use: ${g.unused}.` : '');
    gapsBox.append(h('details', { class: 'card', open: g.tidyable ? '' : null }, h('summary', {}, 'Why does the highest copy number not match the number of copies?'),
      h('p', {}, summary),
      h('p', { class: 'small muted' }, 'New copies take the lowest unused number first. Until a copy’s label is printed, its number can still be tidied; once its label is printed, its number never changes and is never given to another book.'),
      g.tidyable && can('copies.manage') ? h('div', { class: 'row' }, h('button', { class: 'primary', onclick: async () => {
        try {
          const r = await post('/api/copies/tidy-numbers', {});
          clear(msg).append(alertBox('ok', r.moves.length ? `Tidied ${r.moves.length} copy number${r.moves.length === 1 ? '' : 's'}` : 'Nothing to tidy', r.moves.map(m => `${m.from} → ${m.to}`).join(', ')));
          load(); setTimeout(drawGaps, 0);
        } catch (x) { clear(msg).append(errorBox(x)); }
      } }, 'Tidy up the numbers now'), h('span', { class: 'small muted' }, 'The highest-numbered copies without printed labels move into the unused numbers.')) : null,
      g.rows.length ? table([{ key: 'copy_code', label: 'Unused number' }, { key: 'reason', label: 'Why' },
        { key: 'when', label: 'When', render: r => r.when ? fmtTime(r.when) : '—' }, { key: 'staff', label: 'By', render: r => r.staff ?? '—' }], g.rows) : null,
      g.unused > g.rows.length ? h('p', { class: 'small muted' }, `…and ${g.unused - g.rows.length} more.`) : null));
  }).catch(() => {});
  drawGaps();
  return page('All physical copies', h('div', { class: 'card' }, scanInput(async code => {
    const r = await get(`/api/scan/${encodeURIComponent(code)}`).catch(() => ({ type: 'none' }));
    if (r.type === 'edition') location.hash = `#/catalog/${r.id}`;
    else if (r.type === 'copy') location.hash = `#/copy/${r.code}`;
    else clear(out).append(alertBox('warn', `Nothing matches ${code}.`, 'Scan a library label or the ISBN on the back cover.'));
  }, { label: 'Scan a library label or ISBN to open it' }), out),
    h('div', { class: 'row' }, field('Filter by status', statusSel)), list, msg, gapsBox);
}

async function copyView(code) {
  const r = await get(`/api/copies/${encodeURIComponent(code)}`);
  const c = r.copy;
  const act = (label, perm, fn) => can(perm) ? h('button', { onclick: async () => { try { const x = await fn(); if (x?.note) alert(x.note); reload(); } catch (e) { if (e) alert(`${e.message} ${e.action ?? ''}`); } } }, label) : null;
  const ask = async (title, extra = []) => { const d = await dialog(title, h('div', {}, ...extra, field('Reason / notes', textarea('reason', '', { required: true })))); if (!d) throw null; return d; };
  return page(`Copy ${c.copy_code}`,
    r.shelf_warning ? shelfWarningBox(r.shelf_warning, c.copy_code, { onMoved: () => reload() }) : null,
    h('div', { class: 'card' }, h('dl', { class: 'kv' }, h('dt', {}, 'Title'), h('dd', {}, link(`#/catalog/${c.edition_id}`, c.title)), h('dt', {}, 'Status'), h('dd', {}, badge(c.status)),
      h('dt', {}, 'Condition'), h('dd', {}, c.condition), h('dt', {}, 'Shelf'), h('dd', {}, shelfText(c)), h('dt', {}, 'Replacement cost'), h('dd', {}, c.replacement_cost_cents == null ? 'Not recorded' : money(c.replacement_cost_cents))),
      h('div', { class: 'row noprint', style: 'margin-top:10px' },
        act('Edit', 'copies.manage', async () => { const d = await dialog('Edit copy', h('div', {}, field('Shelf', shelfSelect('shelf_id', c.shelf_id)), field('Other location', input('shelf_location', c.shelf_location), 'only used when the copy isn’t on a shelf, e.g. “Display case”'), field('Replacement cost ($)', input('replacement_cost', c.replacement_cost_cents == null ? '' : (c.replacement_cost_cents / 100).toFixed(2))),
          c.condition !== 'damaged' ? field('Condition', select('condition', [['new', 'New'], ['good', 'Good'], ['fair', 'Fair'], ['poor', 'Poor']], c.condition)) : null)); if (!d) throw null; return put(`/api/copies/${c.copy_code}`, d); }),
        act('Reprint label', 'copies.manage', async () => { window.open(`/labels?codes=${c.copy_code}`, '_blank'); }),
        act('Report damage', 'damage.report', async () => post(`/api/copies/${c.copy_code}/damage`, { notes: (await ask('Report damage')).reason })),
        ['damaged', 'under_repair'].includes(c.status) ? act('Record repair', 'repair.record', async () => post(`/api/copies/${c.copy_code}/repair`, { notes: (await ask('Record repair')).reason })) : null,
        ['damaged', 'under_repair'].includes(c.status) ? act('Clear as repaired', 'repair.clear', async () => { const d = await ask('Clear repaired copy', [field('Condition now', select('condition', [['good', 'Good'], ['fair', 'Fair'], ['poor', 'Poor']], 'good'))]); return post(`/api/copies/${c.copy_code}/clear`, { condition: d.condition, notes: d.reason }); }) : null,
        !['missing', 'lost', 'checked_out', 'withdrawn'].includes(c.status) ? act('Mark missing', 'lost.declare', async () => post(`/api/copies/${c.copy_code}/missing`, await ask('Mark missing (no charge)'))) : null,
        !['lost', 'withdrawn'].includes(c.status) ? act('Declare lost', 'lost.declare', async () => {
          const d = await ask('Declare lost', [field('Lost date', input('lost_date', new Date().toISOString().slice(0, 10), { type: 'date' })),
            c.status === 'checked_out' && can('charges.replacement') ? h('div', {}, h('label', { style: 'font-weight:400' }, h('input', { type: 'checkbox', name: 'apply_replacement', value: 'yes' }), ' Charge the student the replacement cost (approved)'),
              field('Replacement amount ($)', input('replacement_amount', c.replacement_cost_cents == null ? '' : (c.replacement_cost_cents / 100).toFixed(2)))) : null,
            h('p', { class: 'small' }, 'Overdue fees stop at the lost date. Previous charges and history are kept.')]);
          return post(`/api/copies/${c.copy_code}/lost`, { ...d, apply_replacement: d.apply_replacement === 'yes' });
        }) : null,
        ['missing', 'lost'].includes(c.status) ? act('Recover copy', 'lost.declare', async () => { const d = await ask('Recover a found copy', [field('Send to', select('to', [['available', 'Back to circulation'], ['under_repair', 'Repair first']]))]); return post(`/api/copies/${c.copy_code}/recover`, d); }) : null,
        !['checked_out', 'held_for_pickup', 'withdrawn'].includes(c.status) ? act('Withdraw', 'copies.manage', async () => post(`/api/copies/${c.copy_code}/withdraw`, await ask('Withdraw copy permanently (ID will never be reused)'))) : null)),
    h('h2', {}, 'Condition history'),
    table([{ key: 'occurred_at', label: 'When', render: x => fmtTime(x.occurred_at) }, { key: 'kind', label: 'Type' }, { key: 'condition', label: 'Condition' }, { key: 'notes', label: 'Notes' }, { key: 'staff', label: 'Staff' }], r.condition, { empty: 'No condition records.' }),
    h('h2', {}, 'Status history'),
    table([{ key: 'occurred_at', label: 'When', render: x => fmtTime(x.occurred_at) }, { key: 'from_status', label: 'From', render: x => x.from_status ? badge(x.from_status) : '—' }, { key: 'to_status', label: 'To', render: x => badge(x.to_status) }, { key: 'reason', label: 'Reason' }, { key: 'staff', label: 'Staff' }], r.status),
    h('h2', {}, 'Recent loans'),
    table([{ key: 'checkout_date', label: 'Out', render: x => fmtDate(x.checkout_date) }, { key: 'due_date', label: 'Due', render: x => fmtDate(x.due_date) }, { key: 'effective_return_date', label: 'Returned', render: x => fmtDate(x.effective_return_date) },
      { key: 'status', label: 'Status', render: x => badge(x.status) }, { key: 'library_id', label: 'Student', render: x => x.library_id ? `${x.last_name}, ${x.first_name}` : '(hidden)' }], r.loans, { empty: 'Never borrowed.' }));
}

async function seriesView(id) {
  const s = await get(`/api/series/${id}`);
  return page(`Series: ${s.series.name}`, table([{ key: 'order', label: '#', render: b => b.order ?? 'Unnumbered' }, { key: 'title', label: 'Title', render: b => link(`#/catalog/${b.id}`, b.title) },
    { key: 'authors', label: 'Author' }, { key: 'pub_year', label: 'Year' }, { key: 'notes', label: 'Order notes' }, { key: 'copies_available', label: 'Available' }], s.books, { sortable: false }));
}

// ------------------------------------------------------------------ inventory
async function inventoryListView() {
  const rows = await get('/api/inventory');
  return page('Inventory', h('p', {}, 'Inventory never changes the catalog by itself. Unscanned copies are only flagged; an authorized person reviews each discrepancy.'),
    h('button', { class: 'primary', onclick: async () => {
      const d = await dialog('Start inventory session', h('div', {}, field('Name', input('name', `Inventory ${new Date().toLocaleDateString()}`, { required: true })),
        field('Scope', select('scope', [['all', 'Entire collection'], ['comics', 'Comics & graphic novels only'], ['format', 'One format'], ...((meta.shelves ?? []).length ? [['one_shelf', 'One shelf']] : []), ['shelf', 'Location starting with…']])),
        (meta.shelves ?? []).length ? field('Shelf (if one shelf)', select('shelf_id', meta.shelves.map(s => [s.id, s.name]))) : null,
        field('Format (if one format)', select('format_id', meta.formats.map(f => [f.id, f.name]))), field('Shelf prefix (if shelf)', input('shelf_prefix'))), { submit: 'Start' });
      if (!d) return;
      const scope = d.scope === 'comics' ? { comics: true } : d.scope === 'format' ? { format_id: Number(d.format_id) } : d.scope === 'one_shelf' ? { shelf_id: Number(d.shelf_id) } : d.scope === 'shelf' ? { shelf_prefix: d.shelf_prefix } : {};
      const r = await post('/api/inventory', { name: d.name, scope }); location.hash = `#/inventory/${r.id}`;
    } }, 'Start new session'),
    h('h2', {}, 'Sessions'), table([{ key: 'id', label: '#' }, { key: 'name', label: 'Name', render: s => link(`#/inventory/${s.id}`, s.name) }, { key: 'status', label: 'Status', render: s => badge(s.status) },
      { key: 'started_at', label: 'Started', render: s => fmtTime(s.started_at) }, { key: 'staff', label: 'By' }, { key: 'scans', label: 'Scanned' }, { key: 'open_discrepancies', label: 'To review' }], rows, { empty: 'No inventory sessions yet.' }));
}
function checklistBox(id, scan) {
  const box = h('div'), list = h('div');
  const q = input('q', '', { type: 'search', placeholder: 'Filter by title, copy ID or shelf' });
  const load = async (p = 1) => {
    const r = await get(`/api/inventory/${id}/checklist?q=${encodeURIComponent(q.value)}&page=${p}`);
    clear(list).append(table([{ key: 'shelf_location', label: 'Shelf' }, { key: 'title', label: 'Title' }, { key: 'copy_code', label: 'Copy ID' }, { key: 'status', label: 'Catalog status', render: c => badge(c.status) },
      { key: 'x', label: '', sort: false, render: c => h('button', { onclick: async () => { const m = document.getElementById('manual'); if (m) m.checked = true; await scan(c.copy_code); load(p); } }, 'Found on shelf') }],
      r.rows, { empty: 'Every expected copy has been counted.' }), pager(p, r.total, 50, load));
  };
  q.addEventListener('input', () => load());
  load();
  box.append(h('p', { class: 'small' }, 'Tick off books by hand when labels are unreadable or no scanner is available. Each is recorded as a manual confirmation.'), field('Filter', q), list);
  return box;
}
async function inventoryView(id) {
  const p = await get(`/api/inventory/${id}`);
  const s = p.session;
  if (s.status === 'open') {
    const log = h('div', { 'aria-live': 'polite' });
    const progress = h('p', { class: 'result-big' });
    const upd = (x) => progress.replaceChildren(`Scanned ${x.scanned} · expected on shelf about ${x.expected_on_shelf} · unknown IDs ${x.unknown} · duplicate scans ${x.duplicate_scans}`);
    upd(p);
    const manual = h('input', { type: 'checkbox', id: 'manual' });
    const scan = async (code) => {
      const body = { code, method: manual.checked ? 'manual' : 'scan', client_txn_id: uid() };
      try {
        const r = await post(`/api/inventory/${id}/scan`, body);
        log.prepend(r.duplicate ? alertBox('info', `${r.code} already counted (duplicate scan ignored).`) : r.known ? alertBox(r.warning ? 'warn' : 'ok', `${r.code}: ${r.title}`, r.warning ?? null) : alertBox('err', `${r.code}: ${r.warning}`));
        upd(await get(`/api/inventory/${id}`));
      } catch (e) {
        if (e instanceof OfflineError) { offlineQueue.add('inventory', `/api/inventory/${id}/scan`, body, `Inventory scan ${code}`); log.prepend(alertBox('warn', `${code} saved on this computer — pending synchronization.`)); }
        else log.prepend(errorBox(e));
      }
    };
    return page(`Inventory: ${s.name}`, h('div', { class: 'card' }, progress, scanInput(scan, { label: 'Scan the library label (AS…)', placeholder: 'AS0001' }),
      h('label', { for: 'manual', style: 'font-weight:400' }, manual, ' Manual confirmation (label unreadable — typed from the book)'), log),
      h('p', {}, 'You can stop and come back later; scans are saved as you go.'),
      h('details', { class: 'card' }, h('summary', {}, 'Manual checklist (copies not yet counted)'), checklistBox(id, scan)),
      h('button', { class: 'primary', onclick: async () => { const d = await confirmDialog('Finish scanning', 'This compares scans with the catalog and lists discrepancies for review. Nothing is changed automatically.', 'Finish'); if (d) { await post(`/api/inventory/${id}/complete`); reload(); } } }, 'Finish scanning & review'),
      offlineQueue.panel());
  }
  const ds = await get(`/api/inventory/${id}/discrepancies`);
  const LABEL = { not_scanned: 'Not scanned', unexpected_id: 'Unknown ID', status_mismatch: 'Status mismatch' };
  return page(`Inventory review: ${s.name}`, h('p', {}, badge(s.status), ` Completed ${fmtTime(s.completed_at)}. `, link(`#/reports/inventory?session_id=${id}`, 'Printable report')),
    table([{ key: 'kind', label: 'Type', render: d => LABEL[d.kind] }, { key: 'scanned_code', label: 'Copy ID' }, { key: 'title', label: 'Title' }, { key: 'details', label: 'Details', render: d => [d.details, d.on_loan_to ? ' · on loan' : ''] },
      { key: 'current_status', label: 'Now', render: d => d.current_status ? badge(d.current_status) : '—' },
      { key: 'resolution', label: 'Decision', render: d => d.resolution ? `${d.resolution.replace('_', ' ')} — ${d.resolution_reason}` : can('inventory.reconcile') ? h('div', { class: 'row' },
        d.copy_id && d.kind === 'not_scanned' ? h('button', { onclick: () => decide(d, 'mark_missing') }, 'Mark missing') : null,
        d.copy_id && d.kind === 'status_mismatch' && d.current_status !== 'checked_out' ? h('button', { onclick: () => decide(d, 'mark_available') }, 'Found — restore') : null,
        h('button', { onclick: () => decide(d, 'no_change') }, 'No change')) : 'Needs review' }], ds, { empty: 'No discrepancies — everything matched.' }));
  async function decide(d, resolution) {
    const r = await dialog('Reconcile', field('Reason', input('reason', '', { required: true })), { submit: 'Approve' });
    if (r) { try { await post(`/api/discrepancies/${d.id}/resolve`, { resolution, reason: r.reason }); reload(); } catch (e) { alert(`${e.message} ${e.action ?? ''}`); } }
  }
}

// ------------------------------------------------------------------ reports
const REPORTS = [['overdue', 'Overdue books'], ['inventory', 'Inventory and missing items'], ['collection', 'Collection statistics'], ['activity', 'Checkout and return activity'],
  ['fees', 'Fees and payments'], ['lost_damaged', 'Lost and damaged books'], ['custom', 'Custom date-range report'], ['unused', 'Books nobody reads'], ['out_by_grade', 'Books still out (by grade)'], ['year_end', 'Year-end summary']];
// ------------------------------------------------------------------ student reviews
async function reviewsView(qs = '') {
  const status = new URLSearchParams(qs.replace(/^\?/, '')).get('status') ?? 'pending';
  const rows = await get(`/api/reviews?status=${status}`);
  const on = meta.settings.student_reviews_enabled === 'true' && meta.settings.student_portal_enabled === 'true';
  const decide = (r, approve) => async () => { await post(`/api/reviews/${r.id}/decide`, { approve }); reload(); };
  return page('Student reviews', on ? null : alertBox('info', 'Student reviews are turned off.', 'An administrator can turn on student accounts and reviews in Settings.'),
    h('p', { class: 'muted' }, 'Nothing a student writes is shown in the catalog until someone approves it. Approved reviews show the student’s grade, never their name.'),
    h('div', { class: 'tabs', role: 'tablist' }, [['pending', 'Waiting'], ['approved', 'Approved'], ['rejected', 'Not approved']].map(([k, t]) =>
      h('a', { href: `#/reviews?status=${k}`, role: 'tab', 'aria-selected': String(k === status) }, t))),
    rows.length ? rows.map(r => h('div', { class: 'card' },
      h('div', { class: 'row', style: 'justify-content:space-between;align-items:center' },
        h('div', {}, h('a', { href: `#/catalog/${r.edition_id}` }, h('strong', {}, r.title)), ' ', h('span', { class: 'stars', 'aria-label': `${r.rating} of 5 stars` }, '★'.repeat(r.rating) + '☆'.repeat(5 - r.rating))),
        h('span', { class: 'small muted' }, `${r.first_name} ${r.last_name}${r.grade ? `, grade ${r.grade}` : ''} · ${fmtTime(r.created_at)}`)),
      r.body ? h('p', { style: 'white-space:pre-wrap' }, r.body) : h('p', { class: 'muted' }, '(stars only, no comment)'),
      h('div', { class: 'row' }, r.status !== 'approved' ? h('button', { class: 'primary', onclick: decide(r, true) }, 'Approve') : null,
        r.status !== 'rejected' ? h('button', { onclick: decide(r, false) }, r.status === 'approved' ? 'Remove from catalog' : 'Don’t approve') : null)))
      : h('p', {}, status === 'pending' ? 'No reviews are waiting.' : 'None.'));
}

// ------------------------------------------------------------------ shelves
const shelfText = (c) => c.shelf || '—';
/** Where a book's age rating came from, when it's the one the book services gave (sent by the server). */
const ageBasis = (e) => e.age_basis ?? null;
/** Name, notes and genres for a shelf (Add a shelf / Edit / New shelf in Quick add). The genres go in as a comma list. */
function shelfFields(s = {}) {
  const chosen = new Set((s.genres ?? []).map(g => String(g.id ?? meta.genres.find(x => x.name === g)?.id)));
  const hidden = h('input', { type: 'hidden', name: 'genre_ids', value: [...chosen].join(',') });
  const boxes = meta.genres.filter(g => g.is_active !== 0 || chosen.has(String(g.id))).map(g => h('label', { class: 'genre-pick' },
    h('input', { type: 'checkbox', value: g.id, checked: chosen.has(String(g.id)), onchange: (e) => {
      if (e.target.checked) chosen.add(String(g.id)); else chosen.delete(String(g.id));
      hidden.value = [...chosen].join(',');
    } }), ' ', g.name));
  return h('div', {}, field('Shelf name', input('name', s.name, { required: true, maxlength: 60, placeholder: 'e.g. Shelf 1, Fiction A, Back wall' })),
    field('Notes (optional)', input('notes', s.notes, { placeholder: 'e.g. left of the front desk, bottom two rows' })),
    h('fieldset', { class: 'genre-picks' }, h('legend', {}, 'Genres that go on this shelf (optional)'),
      h('p', { class: 'small muted', style: 'margin:0 0 6px' }, 'A book of another genre put on this shelf gets a “wrong shelf?” warning. Leave them all unticked for a shelf that holds anything.'),
      h('div', { class: 'genre-pick-list' }, boxes)), hidden,
    // Full / storage: each checkbox keeps a hidden 1/0 so that unticking is saved too.
    ...[['is_full', 'This shelf is full', 'New books for it are sent to a storage cabinet instead (Quick add → Sort a donation).', s.is_full ?? s.full],
        ['is_storage', 'This is a storage cabinet (e.g. in the back room)', 'Takes books whose shelf is full. Tick genres above to keep a cabinet for certain genres, or none for anything. Students see “In storage — ask the librarian”.', s.is_storage ?? s.storage]]
      .map(([name, label, hint, on]) => {
        const v = h('input', { type: 'hidden', name, value: on ? '1' : '0' });
        return h('div', { class: 'field' }, h('label', { style: 'font-weight:400' },
          h('input', { type: 'checkbox', checked: !!on, onchange: (e) => { v.value = e.target.checked ? '1' : '0'; } }), ' ', h('strong', {}, label)),
          h('div', { class: 'hint' }, hint), v);
      }));
}
/** A “maybe the wrong shelf” notice with one-click fixes: move the copy to a shelf it fits, or say it belongs here. */
function shelfWarningBox(w, code, { onMoved, codes = [code], editionId = null } = {}) {
  const many = codes.length > 1, what = many ? `${codes.length} copies` : `copy ${code}`;
  const box = alertBox('warn', 'Wrong shelf?', w.message, h('div', { class: 'row', style: 'margin-top:6px' },
    can('copies.manage') ? w.fits.slice(0, 3).map(f => h('button', { type: 'button', onclick: async () => {
      try {
        if (editionId && many) await post(`/api/editions/${editionId}/shelve`, { shelf_id: f.id, codes });
        else await put(`/api/copies/${code}/shelf`, { shelf_id: f.id });
        box.replaceWith(alertBox('ok', `Moved ${what} to “${f.name}”.`)); announce(`Moved to ${f.name}`); onMoved?.(f);
      } catch (x) { alert(x.message); }
    } }, `Move ${many ? 'them' : 'it'} to “${f.name}”`)) : null,
    can('copies.manage') ? h('button', { type: 'button', onclick: async () => {
      try { for (const c of codes) await post(`/api/copies/${c}/shelf-ok`); box.replaceWith(alertBox('info', `OK — ${what} stay${many ? '' : 's'} on “${w.shelf}”.`)); } catch (x) { alert(x.message); }
    } }, many ? 'They belong here' : 'It belongs here') : null));
  return box;
}

/** Books scanned in but not on any shelf or in any cabinet: find them, and put them away one at a time or in a batch. */
async function unshelvedView() {
  const r = await get('/api/shelves/not-on-a-shelf');
  const edit = can('copies.manage');
  let rows = r.copies;
  const ticked = new Set();
  const q = input('q', '', { placeholder: 'Title, author, copy ID or ISBN', 'aria-label': 'Find a book that isn’t on a shelf', autocomplete: 'off' });
  // Separate genres: a button for each (with how many), and the list split into one section per genre.
  const NONE = 'Genre not known';
  const genreOf = (c) => c.genre ?? NONE;
  const genreOrder = (a, b) => (a === NONE) - (b === NONE) || a.localeCompare(b);
  let genre = '';
  const genreBar = h('div', { class: 'genre-bar noprint', role: 'group', 'aria-label': 'Show one genre' });
  const WHEN = [['', 'Any time'], ['today', 'Added today'], ['week', 'Added this week']];
  const whenSel = select('when', WHEN, '');
  const out = h('div'), count = h('p', { 'aria-live': 'polite' }), msg = h('div', { 'aria-live': 'polite' });
  const day = (d) => new Date(d).toDateString();
  const shown = () => {
    const words = q.value.trim().toLowerCase(), w = whenSel.value, now = Date.now();
    return rows.filter(c => (!words || [c.title, c.authors, c.copy_code, c.isbn].some(x => String(x ?? '').toLowerCase().includes(words)))
      && (!genre || genreOf(c) === genre)
      && (!w || (w === 'today' ? day(c.created_at) === day(now) : now - new Date(c.created_at) < 7 * 86400_000)));
  };
  // Put copies away; each one leaves the list once it's on a shelf.
  const putAway = async (codes, shelf) => {
    clear(msg);
    let done = 0;
    for (const code of codes) {
      try { await put(`/api/copies/${code}/shelf`, { shelf_id: shelf.id }); done++; rows = rows.filter(c => c.copy_code !== code); ticked.delete(code); }
      catch (x) { msg.append(alertBox('err', `${code}: ${x.message}`)); break; }
    }
    if (done) { msg.prepend(alertBox('ok', `${done === 1 ? '1 book' : `${done} books`} put ${shelf.storage ? 'in' : 'on'} ${shelf.name}.`)); announce(`${done} put ${shelf.storage ? 'in' : 'on'} ${shelf.name}`); }
    draw();
  };
  const tick = (code, on) => { if (on) ticked.add(code); else ticked.delete(code); };
  const bulkSel = shelfSelect('bulk_shelf');
  bulkSel.setAttribute('aria-label', 'Shelf or cabinet for the ticked books');
  bulkSel.style.cssText = 'width:auto;max-width:320px;flex:0 1 320px';
  bulkSel.querySelector('option[value=""]').textContent = 'Choose a shelf or cabinet…';
  const bulkBtn = h('button', { type: 'button', class: 'primary', onclick: async () => {
    const shelf = (meta.shelves ?? []).find(s => String(s.id) === bulkSel.value);
    if (!shelf) return alert('Choose the shelf or cabinet first.');
    if (!ticked.size) return alert('Tick the books to put there first.');
    await putAway([...ticked], shelf);
  } }, 'Put the ticked books there');
  const tickAll = h('button', { type: 'button', onclick: () => { const list = shown(), all = list.every(c => ticked.has(c.copy_code)); for (const c of list) tick(c.copy_code, !all); draw(); } });
  const bulk = edit ? h('div', { class: 'card row', style: 'align-items:center' }, tickAll, h('strong', { class: 'ticked-count' }), bulkSel, bulkBtn) : null;
  const draw = () => {
    if (genre && !rows.some(c => genreOf(c) === genre)) genre = '';     // that genre's books are all put away
    const list = shown();
    count.textContent = rows.length
      ? `${rows.length} book${rows.length === 1 ? ' isn’t' : 's aren’t'} on a shelf or in a cabinet yet${list.length !== rows.length ? ` — showing ${list.length}` : ''}.`
      : '';
    // Genre buttons: All, then each genre with its count.
    const counts = new Map();
    for (const c of rows) counts.set(genreOf(c), (counts.get(genreOf(c)) ?? 0) + 1);
    clear(genreBar).append(...(rows.length ? [['', `All (${rows.length})`], ...[...counts.keys()].sort(genreOrder).map(g => [g, `${g} (${counts.get(g)})`])] : [])
      .map(([g, label]) => h('button', { type: 'button', class: g === genre ? 'primary' : null, 'aria-pressed': String(g === genre), onclick: () => { genre = g; draw(); } }, label)));
    if (bulk) {
      bulk.querySelector('.ticked-count').textContent = `${ticked.size} ticked →`;
      tickAll.textContent = list.length && list.every(c => ticked.has(c.copy_code)) ? 'Untick all shown' : `Tick all shown (${list.length})`;
      bulk.hidden = !rows.length;
    }
    if (!rows.length) return clear(out).append(alertBox('ok', 'Every book is on a shelf or in a cabinet.'));
    if (!list.length) return clear(out).append(h('p', { class: 'muted' }, 'No books match. Clear the search to see them all.'));
    const columns = [
      ...(edit ? [{ key: 'tick', label: '', sort: false,
        render: c => h('input', { type: 'checkbox', 'aria-label': `Tick ${c.title} (${c.copy_code})`, checked: ticked.has(c.copy_code), onchange: (e) => { tick(c.copy_code, e.target.checked); draw(); } }) }] : []),
      { key: 'title', label: 'Book', render: c => [link(`#/catalog/${c.edition_id}`, c.title), c.authors ? h('div', { class: 'small muted' }, c.authors) : null] },
      { key: 'copy_code', label: 'Copy ID', render: c => link(`#/copy/${c.copy_code}`, c.copy_code) },
      { key: 'created_at', label: 'Added', render: c => fmtTime(c.created_at) },
      { key: 'status', label: 'Status', render: c => badge(c.status) },
      ...(edit ? [{ key: 'goes', label: 'Put it away', sort: false, render: c => {
        const choices = [c.goes, c.cabinet && c.cabinet.id !== c.goes?.id ? c.cabinet : null].filter(Boolean);
        return choices.length ? h('div', { class: 'row' }, choices.map((p, i) => h('button', { type: 'button', class: i ? null : 'primary', onclick: () => putAway([c.copy_code], p) }, `${p.storage ? 'Put in' : 'Put on'} ${p.name}`)))
          : h('span', { class: 'small muted' }, c.genre ? `No shelf or cabinet for ${c.genre} — tick it and choose one above` : 'Genre not known — tick it and choose a place above');
      } }] : [])];
    // One section per genre, each with its own count and a way to tick the whole genre at once.
    const groups = new Map();
    for (const c of list) { const g = genreOf(c); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(c); }
    clear(out).append(...[...groups.keys()].sort(genreOrder).map(g => {
      const books = groups.get(g), all = books.every(c => ticked.has(c.copy_code));
      return h('section', { class: 'genre-group', 'aria-label': g },
        h('div', { class: 'row', style: 'align-items:center;justify-content:space-between' },
          h('h2', { style: 'margin:0' }, g, h('span', { class: 'muted', style: 'font-weight:400' }, ` · ${books.length} book${books.length === 1 ? '' : 's'}`)),
          edit ? h('button', { type: 'button', onclick: () => { for (const c of books) tick(c.copy_code, !all); draw(); } }, all ? `Untick ${g}` : `Tick all ${g} (${books.length})`) : null),
        table(columns, books, { sortable: false }));
    }));
  };
  for (const el of [q, whenSel]) el.addEventListener(el === q ? 'input' : 'change', draw);
  draw();
  return page('Not on a shelf',
    h('p', { class: 'muted' }, 'Books you’ve scanned in that aren’t on a shelf or in a cabinet yet, sorted by genre, newest first. Click the shelf or cabinet a book should go in — or tick several (or a whole genre) and put them all in one place.'),
    genreBar,
    h('div', { class: 'row noprint', style: 'align-items:flex-end' }, h('div', { style: 'flex:1;min-width:200px' }, q), field('When', whenSel)),
    count, bulk, msg, out);
}

async function shelvesView() {
  const o = await get('/api/shelves');
  const edit = can('copies.manage');
  const shelfForm = (s = {}) => shelfFields(s);
  const save = (fn) => async () => { try { await fn(); meta = await get('/api/meta'); reload(); } catch (x) { if (x) alert(`${x.message} ${x.action ?? ''}`); } };
  const addBtn = edit ? h('button', { onclick: save(async () => { const d = await dialog('Add a shelf', shelfForm(), { submit: 'Add shelf' }); if (!d) throw null; await post('/api/shelves', d); }) }, 'Add a shelf') : null;
  // Each shelf opens to show the books on it.
  const shelfCard = (s) => {
    const list = h('div');
    const box = h('details', { class: 'card shelf-row' },
      h('summary', {}, h('strong', {}, s.name), ` · ${s.copies} book${s.copies === 1 ? '' : 's'}`,
        s.is_storage ? h('span', {}, ' ', h('span', { class: 'badge b-info' }, 'Storage cabinet')) : null,
        s.is_full ? h('span', {}, ' ', h('span', { class: 'badge b-warn' }, 'Full')) : null,
        s.genres.length ? h('span', {}, ' · for ', s.genres.map(g => g.name).join(', ')) : h('span', { class: 'muted' }, ' · any genre'),
        s.misplaced ? h('span', {}, ' ', h('span', { class: 'badge b-warn' }, `${s.misplaced} may be on the wrong shelf`)) : null,
        s.notes ? h('span', { class: 'muted' }, ` · ${s.notes}`) : null),
      list,
      edit ? h('div', { class: 'row', style: 'margin-top:8px' },
        h('button', { onclick: save(async () => { const d = await dialog(`Edit “${s.name}”`, shelfForm(s)); if (!d) throw null; await put(`/api/shelves/${s.id}`, d); }) }, 'Edit name, notes and genres'),
        h('button', { onclick: save(async () => put(`/api/shelves/${s.id}`, { is_full: s.is_full ? '0' : '1' })) }, s.is_full ? 'Not full any more' : 'Mark full'),
        h('button', { onclick: save(async () => {
          const d = await confirmDialog(`Delete “${s.name}”`, `${s.copies ? `Its ${s.copies} book${s.copies === 1 ? '' : 's'} stay in the library, just not on a shelf. ` : ''}This can’t be undone.`, 'Delete shelf');
          if (!d) throw null; await api('DELETE', `/api/shelves/${s.id}`);
        }) }, 'Delete')) : null);
    box.addEventListener('toggle', async () => {
      if (!box.open || list.childElementCount) return;
      list.append(h('p', { class: 'muted' }, 'Loading…'));
      try {
        const r = await get(`/api/shelves/${s.id}`);
        clear(list).append(table([{ key: 'title', label: 'Title', render: c => link(`#/catalog/${c.edition_id}`, c.title) }, { key: 'authors', label: 'Author' },
          { key: 'genre', label: 'Genre', render: c => [c.genre ?? '—', c.misplaced ? h('span', {}, ' ', h('span', { class: 'badge b-warn' }, 'wrong shelf?')) : null] },
          { key: 'copy_code', label: 'Copy ID', render: c => link(`#/copy/${c.copy_code}`, c.copy_code) }, { key: 'status', label: 'Status', render: c => badge(c.status) }], r.copies,
          { empty: 'No books on this shelf yet. Fill it in Quick add.' }));
      } catch (x) { clear(list).append(errorBox(x)); }
    });
    return box;
  };
  return h('div', { class: 'shelves' }, page('Shelves & locations',
    h('p', { class: 'muted' }, 'Your library’s shelves and the books on each. To fill shelves, open ', link('#/catalog/quick', 'Quick add'),
      ', pick a shelf and scan its books, then move on to the next shelf. A book’s shelf shows on its page, in the student catalog, in reports and in inventory.'),
    h('div', { class: 'row', style: 'margin-bottom:12px' }, can('catalog.edit') ? h('a', { class: 'btn primary', href: '#/catalog/quick' }, 'Fill shelves in Quick add') : null, addBtn),
    o.misplaced.length ? h('details', { class: 'card misplaced', open: true },
      h('summary', {}, h('strong', {}, `${o.misplaced.length} book${o.misplaced.length === 1 ? '' : 's'} may be on the wrong shelf`)),
      h('p', { class: 'small muted' }, 'Their genre isn’t one of their shelf’s genres. Put the book on the right shelf and click “Move to …” so the library knows, or click “It belongs here” if it’s meant to be there. Change a shelf’s genres with “Edit name, notes and genres”.'),
      table([{ key: 'title', label: 'Book', render: m => [link(`#/catalog/${m.edition_id}`, m.title), m.authors ? h('span', { class: 'small muted' }, ` — ${m.authors}`) : null] },
        { key: 'genre', label: 'Genre' }, { key: 'shelf', label: 'On shelf' }, { key: 'copy_code', label: 'Copy ID', render: m => link(`#/copy/${m.copy_code}`, m.copy_code) },
        { key: 'fits', label: 'Fits on', sort: false, render: m => m.fits.length ? m.fits.map(f => f.name).join(', ') : h('span', { class: 'muted' }, 'no shelf for its genre yet') },
        edit ? { key: 'x', label: '', sort: false, render: m => h('div', { class: 'row' },
          m.fits.slice(0, 2).map(f => h('button', { onclick: save(async () => put(`/api/copies/${m.copy_code}/shelf`, { shelf_id: f.id })) }, `Move to ${f.name}`)),
          h('button', { onclick: save(async () => post(`/api/copies/${m.copy_code}/shelf-ok`)) }, 'It belongs here')) } : null].filter(Boolean), o.misplaced)) : null,
    o.shelves.length ? o.shelves.map(shelfCard) : h('div', { class: 'card' }, h('p', { style: 'margin:0' }, 'No shelves yet. Add them here, or as you go in Quick add.')),
    o.copies_not_on_a_shelf ? h('p', {}, `${o.copies_not_on_a_shelf} book${o.copies_not_on_a_shelf === 1 ? ' isn’t' : 's aren’t'} on a shelf or in a cabinet yet. `, h('a', { class: 'btn', href: '#/not-on-a-shelf' }, 'See them and put them away')) : null));
}

// ------------------------------------------------------------------ flagged books
const FLAG_DECISIONS = { kept: ['Kept', 'b-ok'], hidden: ['Hidden from students', 'b-warn'], removed: ['Removed from the library', 'b-err'] };
const flagWordRe = (word) => new RegExp(`(?<![\\p{L}\\p{N}])${word.toLowerCase().replace(/[-‐–—_/]+/g, ' ').replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[\\s\\-‐–—_/]+')}(?![\\p{L}\\p{N}])`, 'giu');
/** Text with the flag words marked, so the reviewer sees the context at a glance. */
function markWords(text, words) {
  const spans = [];
  for (const w of words) for (const m of String(text).matchAll(flagWordRe(w))) spans.push([m.index, m.index + m[0].length]);
  spans.sort((a, b) => a[0] - b[0]);
  const out = []; let at = 0;
  for (const [s, e] of spans) { if (s < at) continue; out.push(text.slice(at, s), h('mark', {}, text.slice(s, e))); at = e; }
  out.push(text.slice(at));
  return out;
}

/** Flagged books → Missing details: books without a cover, author, genre, description or year, each with a way to fix it. */
async function missingDetailsList(page = 1) {
  const r = await get(`/api/flags/missing?page=${page}`);
  const LABEL = { cover: 'No cover', author: 'No author', genre: 'No genre', description: 'No description', year: 'No year' };
  const box = h('div');
  // “Fill in missing details online”: the book services are asked about every listed book with an ISBN, in the
  // background; only blanks are filled. Progress shows here (and keeps going if you leave the page).
  const fill = h('div', { class: 'card noprint', role: 'status' });
  let timer = null, wasRunning = false;
  const drawFill = (st) => {
    const line = st.running
      ? [h('strong', {}, `Checking books online… ${st.done} of ${st.total}`), st.last ? h('span', { class: 'small muted' }, ` (now: ${st.last})`) : null, h('br'),
         `Filled in ${st.filled} book(s) so far, ${st.covers} with a cover picture. About ${Math.max(1, Math.ceil((st.total - st.done) * 3.4 / 60))} minute(s) left — you can keep working.`]
      : st.finished_at ? [h('strong', {}, `Done: checked ${st.done} book(s).`), ` Filled in ${st.filled} (${st.covers} got a cover picture).`,
         st.not_found ? ` ${st.not_found} weren’t found online — fix those by hand.` : '', st.failed ? ` ${st.failed} couldn’t be checked.` : '', st.stopped ? ` ${st.stopped}` : '']
      : [];
    const canFill = can('catalog.edit') && st.with_isbn > 0;
    clear(fill).append(
      h('div', { class: 'row', style: 'align-items:center' },
        st.running ? h('button', { type: 'button', onclick: async () => drawFill({ ...(await post('/api/flags/missing/fill/stop')), with_isbn: st.with_isbn }) }, 'Stop')
          : canFill ? h('button', { type: 'button', class: 'primary', onclick: async (e) => { e.target.disabled = true; wasRunning = true; drawFill({ ...(await post('/api/flags/missing/fill')), with_isbn: st.with_isbn }); poll(); } },
            `Fill in missing details online (${st.with_isbn} book${st.with_isbn === 1 ? '' : 's'} with an ISBN)`) : null,
        h('span', { class: 'small muted', style: 'flex:1;min-width:220px' }, 'Asks Open Library, Google Books and Apple Books about each book and fills in only what’s blank — cover picture, author, genre, description, year and more. Nothing you typed is changed.')),
      line.length ? h('p', { style: 'margin:8px 0 0' }, line) : null);
  };
  const poll = () => {
    clearInterval(timer);
    timer = setInterval(async () => {
      if (!fill.isConnected) return clearInterval(timer);
      const st = await get('/api/flags/missing/fill').catch(() => null);
      if (!st) return;
      drawFill(st);
      if (wasRunning && !st.running) { clearInterval(timer); draw(await get(`/api/flags/missing?page=1`)); }
      wasRunning = st.running;
    }, 2000);
  };
  const st0 = await get('/api/flags/missing/fill');
  drawFill(st0); wasRunning = st0.running; if (st0.running) poll();
  const draw = (data) => clear(box).append(
    h('p', { class: 'muted' }, 'Books missing a cover, author, genre, description or year. Open one to fix it: ',
      h('strong', {}, 'Look up details and covers online'), ' fills in what the book services know and offers their cover pictures, ', h('strong', {}, 'Add cover photo'), ' takes a picture of the cover, and ',
      h('strong', {}, 'Edit'), ' lets you type the rest. A book leaves this list as soon as it’s complete. Some books really have no description: click ', h('strong', {}, 'Looks fine'), ' to stop listing them.'),
    data.rows.length ? data.rows.map(b => h('div', { class: 'card flag missing' },
      h('div', { class: 'row', style: 'align-items:center;gap:14px' },
        b.has_cover ? h('img', { src: `/api/editions/${b.id}/cover`, alt: '', width: 56, style: 'border-radius:4px' }) : h('div', { class: 'cover small-cover', 'aria-hidden': 'true' }, '—'),
        h('div', { style: 'flex:1;min-width:0' }, h('a', { href: `#/catalog/${b.id}` }, h('strong', {}, b.title)), b.authors ? ` — ${b.authors}` : '',
          h('div', { class: 'row', style: 'gap:6px;margin-top:4px' }, b.missing.map(k => h('span', { class: 'badge b-warn' }, LABEL[k])))),
        h('div', { class: 'row' }, h('a', { class: 'btn primary', href: `#/catalog/${b.id}` }, 'Fix it'),
          h('button', { type: 'button', onclick: async (e) => { await post(`/api/editions/${b.id}/details-ok`, { ok: true }); e.target.closest('.card').remove(); announce(`${b.title}: looks fine`); } }, 'Looks fine')))))
      : h('p', {}, 'Every book has its cover, author, genre, description and year. Nice!'),
    pager(data.page, data.total, 50, async (n) => draw(await get(`/api/flags/missing?page=${n}`))));
  draw(r);
  return h('div', {}, fill, box);
}

async function flagsView(qs = '') {
  const want = new URLSearchParams(qs.replace(/^\?/, '')).get('status');
  const status = want === 'reviewed' || want === 'missing' ? want : 'open';
  const [rows, st] = await Promise.all([status === 'missing' ? [] : get(`/api/flags?status=${status}`), get('/api/flags/status')]);
  const decide = (f, decision) => async () => {
    const title = { kept: `Keep “${f.title}”`, hidden: `Hide “${f.title}” from students`, removed: `Remove “${f.title}” from the library` }[decision];
    const msg = {
      kept: 'The book stays as it is. It won’t be flagged again for these same words.',
      hidden: 'The book stays in the library for staff, but students won’t see it in the student catalog and can’t place holds on it. You can show it again later by editing the book (“Show in public catalog”).',
      removed: `Every copy on the shelf is withdrawn and the book is hidden from students.${f.checked_out ? ` ${f.checked_out} cop${f.checked_out === 1 ? 'y is' : 'ies are'} checked out — withdraw ${f.checked_out === 1 ? 'it' : 'them'} when ${f.checked_out === 1 ? 'it comes' : 'they come'} back (you’ll get the list).` : ''} The record and its history are kept.`,
    }[decision];
    const d = await dialog(title, h('div', {}, h('p', {}, msg), field('Note (optional, kept with the decision)', textarea('note', ''))),
      { submit: { kept: 'Keep it', hidden: 'Hide from students', removed: 'Remove from library' }[decision], danger: decision === 'removed' });
    if (!d) return;
    try {
      const r = await post(`/api/flags/${f.id}/decide`, { decision, note: d.note });
      if (r.still_out?.length) alert(`Withdrawn: ${r.withdrawn.length}. Still checked out: ${r.still_out.join(', ')} — withdraw these when they are returned (open the copy and choose Withdraw).`);
      reload();
    } catch (x) { alert(`${x.message} ${x.action ?? ''}`); }
  };
  const card = (f) => {
    const words = f.reasons.map(r => r.word);
    const byCat = {};
    for (const r of f.reasons) (byCat[r.category] ??= []).push(r);
    const desc = f.description || f.online_description;
    return h('div', { class: 'card flag' },
      h('div', { class: 'row', style: 'align-items:flex-start;gap:14px' },
        f.has_cover ? h('img', { src: `/api/editions/${f.edition_id}/cover`, alt: '', width: 70, style: 'border-radius:4px' }) : null,
        h('div', { style: 'flex:1;min-width:0' },
          h('div', { class: 'row', style: 'justify-content:space-between;align-items:center' },
            h('div', {}, h('a', { href: `#/catalog/${f.edition_id}` }, h('strong', {}, f.title + (f.subtitle ? `: ${f.subtitle}` : ''))), f.authors ? ` — ${f.authors}` : ''),
            f.status === 'open' ? h('span', { class: 'badge b-warn' }, 'Needs review') : h('span', { class: `badge ${FLAG_DECISIONS[f.status][1]}` }, FLAG_DECISIONS[f.status][0])),
          f.age_rating ? h('div', { style: 'margin:4px 0' }, h('span', { class: 'badge b-warn age-badge' }, `Age rating ${f.age_rating}`),
            f.age_basis ? h('span', { class: 'small muted' }, ` ${f.age_basis}`) : null) : null,
          h('div', { class: 'small muted' }, [f.isbn ? `ISBN ${f.isbn}` : null, f.reading_level ? `Level ${f.reading_level}` : null,
            `${f.copies} cop${f.copies === 1 ? 'y' : 'ies'}${f.checked_out ? ` (${f.checked_out} checked out)` : ''}`, f.is_public ? 'shown to students' : 'hidden from students'].filter(Boolean).join(' · ')),
          f.source === 'staff'
            ? h('p', {}, h('strong', {}, `Flagged by ${f.flagged_by_name ?? 'staff'}: `), f.note)
            : h('ul', { class: 'reasons' }, Object.entries(byCat).map(([cat, rs]) => h('li', {}, h('strong', {}, cat), ' — ',
                rs.map((r, i) => [i ? '; ' : '', r.where === 'Google Books rating' ? 'Google Books rates this book “Mature”'
                  : cat === 'Age rating' ? `rated ${r.word} (${r.where}) — at or above your limit` : [`“${r.word}” in the `, r.where]])))),
          desc ? h('details', { open: f.status === 'open' }, h('summary', {}, f.description ? 'Description' : 'Publisher’s description (from the ISBN lookup)'), h('p', { class: 'small' }, markWords(desc, words))) : null,
          f.subjects?.length ? h('details', {}, h('summary', {}, 'Subject headings'), h('p', { class: 'small' }, markWords(f.subjects.join(' · '), words))) : null,
          h('div', { class: 'small muted' }, `Flagged ${fmtTime(f.created_at)}`, f.decided_at ? ` · Reviewed by ${f.decided_by_name ?? 'staff'} ${fmtTime(f.decided_at)}` : '', f.decision_note ? ` — “${f.decision_note}”` : ''),
          h('div', { class: 'row', style: 'margin-top:8px' }, f.status === 'open' ? [
            h('button', { class: 'primary', onclick: decide(f, 'kept') }, 'Keep — it’s fine'),
            f.is_public ? h('button', { onclick: decide(f, 'hidden') }, 'Hide from students') : null,
            h('button', { class: 'danger', onclick: decide(f, 'removed') }, 'Remove from library')]
            : h('button', { onclick: async () => { await post(`/api/flags/${f.id}/reopen`); reload(); } }, 'Review again')))));
  };

  // What gets flagged: the word list (one category per line) and the on/off switch.
  const words = textarea('words', st.words, { rows: 9, style: 'width:100%;font-family:inherit' });
  const auto = h('input', { type: 'checkbox', checked: st.auto });
  const ageLimit = select('age_limit', [['0', 'Don’t flag by age rating'], ...[12, 13, 14, 15, 16, 17, 18].map(a => [String(a), `Flag books rated ${a}+ and up`])], String(st.age_limit ?? 16));
  const saveRules = h('button', { class: 'primary', onclick: async () => {
    try { const r = await put('/api/flags/rules', { words: words.value, auto: auto.checked, age_limit: ageLimit.value }); alert(`Saved. Every book was checked again${r.new_flags ? ` — ${r.new_flags} new book(s) to review.` : '.'}`); reload(); }
    catch (x) { alert(x.message); }
  } }, 'Save and re-check all books');
  const o = st.online;
  const progress = o.running ? `Checking older books online: ${o.done} of ${o.total} done…` : st.not_checked_online
    ? `${st.not_checked_online} older book(s) haven’t had their online details (subject headings, maturity rating) checked yet. This happens automatically in the background${st.online_lookup ? '' : ' — but ISBN lookup is turned off in Settings'}.`
    : 'Every book with an ISBN has had its online details checked.';
  const rules = h('details', { class: 'card' }, h('summary', {}, h('strong', {}, 'What gets flagged')),
    h('p', { class: 'small' }, 'When a book is added, looked up or edited, its title, subject headings, tags, genre and description are checked for these words, along with its age rating and Google Books’ “mature” rating. ',
      'One category per line: the category name, a colon, then words or phrases separated by commas. Whole words only (“rape” never matches “grapes”). Add or remove words to suit your school.'),
    words,
    h('div', { class: 'field', style: 'margin-top:10px;max-width:420px' }, h('label', { for: 'agelimit' }, 'Age rating'), Object.assign(ageLimit, { id: 'agelimit' }),
      h('div', { class: 'hint' }, 'Each book gets an age rating like 12+, 15+ or 16+: the age the publisher states (“Ages 14 and up”, “Grades 9–12”), otherwise an estimate from how it’s sold — teen books 12+, adult-only books 16+, “mature” 18+.')),
    h('label', { style: 'font-weight:400;display:block;margin:8px 0' }, auto, ' Flag books automatically'),
    h('div', { class: 'row' }, saveRules,
      h('button', { onclick: async () => { const r = await post('/api/flags/check-library'); alert(`Checked every book${r.new_flags ? ` — ${r.new_flags} new book(s) to review` : ''}. Older books’ online details are being fetched in the background; new flags will appear here.`); reload(); } }, 'Check the whole library now')),
    h('p', { class: 'small muted' }, progress));

  return page('Flagged books',
    h('p', { class: 'muted' }, 'Books whose details suggest they may not suit your students. Nothing is hidden or removed until you decide. ',
      'Flags come from the catalog details (subject headings, descriptions, ratings) — not from reading the book — so some books are flagged that are fine, and some books are missed. Staff can also flag a book from its page.'),
    st.auto ? null : alertBox('info', 'Automatic flagging is off.', 'Only books flagged by staff appear here. Turn it on under “What gets flagged”.'),
    h('div', { class: 'tabs', role: 'tablist' }, [['open', `Needs review (${st.open})`], ['reviewed', 'Reviewed'], ['missing', `Missing details (${st.missing})`]].map(([k, t]) =>
      h('a', { href: `#/flags?status=${k}`, role: 'tab', 'aria-selected': String(k === status) }, t))),
    status === 'missing' ? await missingDetailsList()
      : [rows.length ? rows.map(card) : h('p', {}, status === 'open' ? 'No books need review.' : 'No books have been reviewed yet.'), rules]);
}

// ------------------------------------------------------------------ charts
const SVGNS = 'http://www.w3.org/2000/svg';
const sv = (tag, attrs = {}, ...kids) => { const el = document.createElementNS(SVGNS, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); el.append(...kids); return el; };
/** Axis top with four even, whole-number steps. */
const niceMax = (v) => { const raw = Math.max(v, 4) / 4, p = 10 ** Math.floor(Math.log10(raw)); return 4 * [1, 2, 5, 10].map(m => m * p).find(m => m >= raw); };
/** Path for a bar with a 4px rounded data end and a square base. */
const barPath = (x, y, w, hgt, horizontal) => {
  const r = Math.min(4, horizontal ? hgt / 2 : w / 2, horizontal ? w : hgt);
  if (r <= 0) return '';
  return horizontal
    ? `M${x},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + hgt - r}Q${x + w},${y + hgt} ${x + w - r},${y + hgt}H${x}Z`
    : `M${x},${y + hgt}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + hgt}Z`;
};
/** One-series bar chart (single hue, no legend — the heading names it), with hover tooltip and a table view. */
function barChart(title, rows, { unit = 'checkouts', horizontal = false, note } = {}) {
  const tip = h('div', { class: 'chart-tip', role: 'status', hidden: true });
  const max = niceMax(Math.max(0, ...rows.map(r => r.value)));
  const W = Math.round(Math.min(640, Math.max(320, window.innerWidth - 64))), PAD_L = horizontal ? Math.min(190, W * 0.38) : 34, PAD_R = horizontal ? 40 : 8, PAD_T = 14, PAD_B = horizontal ? 22 : 26;
  const band = horizontal ? 30 : 0, H = horizontal ? PAD_T + rows.length * band + PAD_B : 240;
  const pw = W - PAD_L - PAD_R, ph = H - PAD_T - PAD_B;
  const g = sv('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': `${title}. Values are in the table below.` });
  const ticks = [0, 0.25, 0.5, 0.75, 1].map(f => Math.round(max * f));
  for (const tv of ticks) {
    const pos = (tv / max) * (horizontal ? pw : ph);
    g.append(horizontal
      ? sv('line', { x1: PAD_L + pos, x2: PAD_L + pos, y1: PAD_T, y2: H - PAD_B, class: 'grid' })
      : sv('line', { x1: PAD_L, x2: W - PAD_R, y1: PAD_T + ph - pos, y2: PAD_T + ph - pos, class: 'grid' }));
    g.append(horizontal
      ? sv('text', { x: PAD_L + pos, y: H - 6, 'text-anchor': 'middle', class: 'axis' }, String(tv))
      : sv('text', { x: PAD_L - 6, y: PAD_T + ph - pos + 4, 'text-anchor': 'end', class: 'axis' }, String(tv)));
  }
  const slot = horizontal ? band : pw / Math.max(rows.length, 1);
  const thick = Math.min(horizontal ? 18 : 24, slot - 2);
  const peak = Math.max(...rows.map(r => r.value));
  rows.forEach((r, i) => {
    const len = (r.value / max) * (horizontal ? pw : ph);
    const c = (horizontal ? PAD_T : PAD_L) + i * slot + (slot - thick) / 2;
    const hit = horizontal ? sv('rect', { x: 0, y: PAD_T + i * slot, width: W, height: slot, class: 'hit' })
      : sv('rect', { x: PAD_L + i * slot, y: PAD_T, width: slot, height: ph + PAD_B, class: 'hit' });
    const bar = sv('path', { d: horizontal ? barPath(PAD_L, c, len, thick, true) : barPath(c, PAD_T + ph - len, thick, len, false), class: 'bar' });
    const show = (ev) => {
      bar.classList.add('on'); tip.hidden = false; clear(tip).append(h('strong', {}, r.label), h('div', {}, `${r.value} ${unit}`));
      const box = g.getBoundingClientRect(); const x = (ev.clientX ?? box.left + box.width / 2) - box.left, y = (ev.clientY ?? box.top) - box.top;
      tip.style.left = `${Math.min(x + 12, box.width - 160)}px`; tip.style.top = `${Math.max(y - 40, 0)}px`;
    };
    const hide = () => { bar.classList.remove('on'); tip.hidden = true; };
    hit.addEventListener('pointermove', show); hit.addEventListener('pointerleave', hide);
    g.append(bar, hit);
    if (horizontal) {
      g.append(sv('text', { x: PAD_L - 8, y: c + thick / 2 + 4, 'text-anchor': 'end', class: 'label' }, r.label.length > PAD_L / 7 ? r.label.slice(0, Math.floor(PAD_L / 7) - 1) + '…' : r.label));
      g.append(sv('text', { x: PAD_L + len + 6, y: c + thick / 2 + 4, class: 'value' }, String(r.value)));
    } else {
      if (slot >= 34 || i % 2 === 0) g.append(sv('text', { x: c + thick / 2, y: H - 8, 'text-anchor': 'middle', class: 'axis' }, r.label));
      if (r.value === peak && peak > 0) g.append(sv('text', { x: c + thick / 2, y: PAD_T + ph - len - 5, 'text-anchor': 'middle', class: 'value' }, String(r.value)));
    }
  });
  const empty = !rows.some(r => r.value);
  return h('section', { class: 'card chart-card' }, h('h2', { style: 'margin-top:0' }, title), note ? h('p', { class: 'muted small' }, note) : null,
    empty ? h('p', { class: 'muted' }, 'Nothing to show yet.') : h('div', { class: 'chart-wrap' }, g, tip),
    h('details', {}, h('summary', { class: 'small' }, 'Show as a table'),
      table([{ key: 'label', label: horizontal ? '' : 'When' }, { key: 'value', label: unit[0].toUpperCase() + unit.slice(1) }], rows, { sortable: false })));
}

async function chartsView() {
  const d = await get('/api/stats');
  return page('Charts', h('p', { class: 'muted' }, `Counts since ${fmtDate(d.from)}. No student names are shown here.`),
    h('div', { class: 'chart-grid' },
      barChart('Checkouts by month', d.months),
      barChart('Busiest days', d.weekdays, { note: 'Checkouts on each school day of the week.' }),
      barChart('Busiest times of day', d.hours, { note: 'When books were checked out.' }),
      barChart('Most borrowed books', d.top, { horizontal: true }),
      barChart('Collection by genre', d.genres, { horizontal: true, unit: 'copies', note: 'Copies on the shelves or checked out now.' })));
}

// ------------------------------------------------------------------ end of year
async function yearEndView() {
  const groups = await get('/api/borrowers/groups');
  // 1. Archive students who have left
  const out = h('div');
  const form = h('form', { class: 'row', onsubmit: async (e) => {
    e.preventDefault();
    const f = formData(form);
    if (!f.grade) return clear(out).append(alertBox('warn', 'Choose a grade.'));
    const p = await get(`/api/year-end/archive-preview?${new URLSearchParams(f)}`);
    const reason = textarea('reason', '', { required: true, placeholder: 'For example: Moved on to the middle school, May 2027' });
    const incl = h('input', { type: 'checkbox', id: 'ye-incl' });
    clear(out).append(
      h('p', {}, `${p.count} active student(s) match. `, p.with_books_out ? h('strong', {}, `${p.with_books_out} still have books out`) : 'None have books out.',
        p.with_balance ? ` ${p.with_balance} owe money (archiving keeps the record and balance).` : ''),
      table([{ key: 'last_name', label: 'Last name' }, { key: 'first_name', label: 'First name' }, { key: 'library_id', label: 'Library ID' }, { key: 'grade', label: 'Grade' },
        { key: 'active_loans', label: 'Books out', render: r => r.active_loans ? badge('warn', String(r.active_loans)) : '0' },
        { key: 'balance_cents', label: 'Balance', render: r => money(r.balance_cents) }], p.borrowers),
      p.count ? h('div', { class: 'card', style: 'margin-top:10px' }, field('Reason (kept with each record)', reason),
        p.with_books_out ? h('label', { for: 'ye-incl', style: 'font-weight:400' }, incl, `Also archive the ${p.with_books_out} student(s) who still have books out (otherwise they stay active so you can collect the books)`) : null,
        h('button', { class: 'danger', onclick: async () => {
          if (!reason.value.trim()) return reason.focus();
          const n = incl.checked ? p.count : p.count - p.with_books_out;
          if (!await confirmDialog('Archive students', `Archive ${n} student(s)? They can’t check out books, but their history stays and each one can be restored later.`, 'Archive')) return;
          const r = await post('/api/year-end/archive', { ...f, reason: reason.value, include_with_loans: incl.checked });
          clear(out).append(alertBox('ok', `Archived ${r.archived} student(s).${r.skipped_with_loans ? ` ${r.skipped_with_loans} with books out were left active.` : ''}`));
        } }, 'Archive these students')) : null);
  } },
    field('Grade', select('grade', [['', '—'], ...groups.grades.map(g => [g, g])])),
    h('button', { class: 'primary', type: 'submit' }, 'Preview'));

  // 2. Move up a grade
  let promote = null;
  if (can('borrowers.edit')) {
    const grades = await get('/api/year-end/grades');
    const res = h('div');
    const inputs = grades.map(g => ({ g, el: input(`g_${g.grade}`, g.suggested ?? '', { placeholder: 'no change', 'aria-label': `New grade for grade ${g.grade}` }) }));
    promote = h('div', { class: 'card' }, h('h2', {}, '2. Move everyone up a grade'),
      h('p', { class: 'muted' }, 'Type “Graduated” for the class that is leaving (12 is filled in for you): they are archived and kept under Students → Graduates, and anyone who still has a library book stays active until it’s returned, then is archived by itself. Leave a box empty to keep that grade as it is. All grades change at once, so 3→4 and 4→5 don’t mix.'),
      grades.length ? table([{ key: 'grade', label: 'Now' }, { key: 'count', label: 'Students' }, { key: 'new', label: 'Becomes', sort: false, render: r => inputs.find(i => i.g === r).el }], grades, { sortable: false })
        : h('p', {}, 'No active students have a grade.'),
      grades.length ? [h('button', { class: 'primary', style: 'margin-top:8px', onclick: async () => {
          const map = Object.fromEntries(inputs.filter(i => i.el.value.trim()).map(i => [i.g.grade, i.el.value.trim()]));
          const summary = Object.entries(map).map(([a, b]) => `${a}→${b}`).join(', ');
          if (!summary) return clear(res).append(alertBox('warn', 'Enter at least one new grade.'));
          if (!await confirmDialog('Move up grades', `Change grades: ${summary}?`, 'Change grades')) return;
          const r = await post('/api/year-end/promote', { map });
          clear(res).append(alertBox('ok', `Moved ${r.changed} student(s) up a grade.${r.graduated ? ` Graduated ${r.graduated} (Class of ${r.class}): ${r.archived} archived` + (r.still_have_books ? `, ${r.still_have_books} still have books and will be archived when they bring them back.` : '.') : ''}`,
            r.graduated ? h('a', { href: `#/borrowers?show=graduates&class=${r.class}` }, 'See the graduates') : null));
        } }, 'Change grades'), res] : null);
  }
  return page('End of year',
    h('div', { class: 'card' }, h('h2', {}, 'Before you start'), h('p', {}, 'Collect books that are still out, and save a backup.'),
      h('div', { class: 'row' }, h('a', { class: 'btn', href: '#/reports/out_by_grade' }, 'Books still out, by grade'), h('a', { class: 'btn', href: '#/reports/year_end' }, 'Year-end summary report'),
        can('backup.manage') ? h('a', { class: 'btn', href: '#/backups' }, 'Backups') : null)),
    h('div', { class: 'card' }, h('h2', {}, '1. Archive students who have left'),
      h('p', { class: 'muted' }, 'Pick the grade that is leaving. You’ll see everyone first; nothing changes until you confirm. Archived students keep their history and can be restored.'),
      form, out),
    promote);
}

async function reportsView() {
  return page('Reports', h('div', { class: 'actions' }, REPORTS.map(([k, t]) => h('a', { href: `#/reports/${k}` }, t))),
    can('public_catalog.manage') ? h('div', { class: 'card', style: 'margin-top:16px' }, h('h2', {}, 'Public book directory (PDF)'),
      h('p', {}, 'Creates a printable, searchable PDF of the public catalog for an authorized person to upload to the school website. It never includes student data or checkout status.'),
      h('a', { class: 'btn primary', href: '/api/public-directory.pdf' }, 'Generate PDF')) : null);
}
async function reportView(key, qs = '') {
  if (key === 'out_by_homeroom') key = 'out_by_grade';             // old saved links
  const grades = key === 'out_by_grade' && can('borrowers.view') ? ((await get('/api/borrowers/groups').catch(() => ({}))).grades ?? []) : [];
  const params = new URLSearchParams(qs.replace(/^\?/, ''));
  const dated = ['activity', 'fees', 'custom', 'year_end'].includes(key);
  const filtered = ['activity', 'custom'].includes(key);
  const r = await get(`/api/reports/${key}?${params}`);
  const form = h('form', { class: 'row noprint card', onsubmit: (e) => { e.preventDefault(); const f = formData(form); for (const [k, v] of Object.entries(f)) { if (v) params.set(k, v); else params.delete(k); } location.hash = `#/reports/${key}?${params}`; } },
    dated ? [field('From', input('from', r.filters.from ?? '', { type: 'date' })), field('To', input('to', r.filters.to ?? '', { type: 'date' }))] : null,
    filtered ? [field('Genre', select('genre_id', [['', 'Any'], ...meta.genres.map(g => [g.id, g.name])], params.get('genre_id'))), field('Format', select('format_id', [['', 'Any'], ...meta.formats.map(f => [f.id, f.name])], params.get('format_id'))),
      field('Student category', select('category_id', [['', 'Any'], ...meta.categories.map(c => [c.id, c.name])], params.get('category_id')))] : null,
    key === 'unused' ? field('Not borrowed in the last', select('months', [['6', '6 months'], ['12', '12 months'], ['24', '2 years'], ['36', '3 years']], params.get('months') ?? '12')) : null,
    key === 'out_by_grade' ? field('Grade', select('grade', [['', 'All grades'], ...grades.map(g => [g, `Grade ${g}`])], params.get('grade') ?? '')) : null,
    dated || filtered || key === 'unused' || key === 'out_by_grade' ? h('button', { class: 'primary', type: 'submit' }, 'Apply') : null,
    h('button', { type: 'button', onclick: () => print() }, 'Print / save as PDF'),
    can('reports.export') ? h('a', { class: 'btn', href: `/api/reports/${key}/csv?${params}` }, 'Export CSV') : null,
    can('reports.export') ? h('a', { class: 'btn', href: `/api/reports/${key}/pdf?${params}` }, 'Export PDF') : null);
  return page(r.title, form, h('p', { class: 'small muted' }, `Generated ${fmtTime(r.generated_at)}. Filters: ${Object.entries(r.filters).map(([k, v]) => `${k}=${v}`).join(', ') || 'none'}.`,
    r.contains_personal_data ? ' Contains private student information — handle and dispose of printouts carefully.' : ''),
    r.sections.map(s => [h('h2', {}, s.heading), table(s.columns.map(c => ({ key: c.key, label: c.label })), s.rows, { empty: 'No records for these filters.' })]));
}
async function remindersView() {
  const [q, hist, failed] = await Promise.all([get('/api/reminders'), get('/api/reminders/history'), get('/api/deliveries/failed')]);
  const sending = meta.messaging_enabled.length > 0;
  const decide = async (r, decision, message) => { const x = await post(`/api/reminders/${r.id}/decide`, { decision, message }); if (x.note) alert(x.note); reload(); };
  const dl = (d) => `${d.channel} to ${d.recipient_masked}: ${d.status === 'unconfirmed' ? 'accepted by mail server (delivery not confirmed)' : d.status}${d.error ? ' — ' + d.error : ''}`;
  return page('Overdue reminders',
    sending ? alertBox('info', `Sending is on (${meta.messaging_enabled.join(' + ')}). Nothing is sent until you approve a reminder and click “Send approved reminders”. Each loan is rechecked right before sending.`)
      : alertBox('info', 'Email/text sending is off. Review each reminder, contact the student (for example through their teacher), then mark it handled. The loan is rechecked when you decide, so returned books are cancelled automatically.'),
    h('div', { class: 'row' }, h('button', { onclick: async () => { const r = await post('/api/reminders/prepare'); alert(`${r.prepared} new reminder(s) prepared.`); reload(); } }, 'Prepare reminders for today'),
      sending && can('messages.send') ? h('button', { class: 'primary', disabled: !q.some(r => r.status === 'approved'), onclick: async (e) => {
        e.target.disabled = true;
        try { const r = await post('/api/reminders/send'); alert(`Sent: ${r.sent} (texts awaiting carrier confirmation)\nEmail accepted by mail server: ${r.unconfirmed}\nFailed: ${r.failed}\nNo usable contact: ${r.no_contact}\nCancelled (book returned / student archived): ${r.cancelled}`); }
        catch (x) { alert(`${x.message} ${x.action ?? ''}`); }
        reload();
      } }, 'Send approved reminders') : null),
    h('h2', {}, 'Waiting for review'),
    table([{ key: 'last_name', label: 'Student', render: r => `${r.last_name}, ${r.first_name}` }, { key: 'grade', label: 'Grade' }, { key: 'due_date', label: 'Due', render: r => fmtDate(r.due_date) },
      { key: 'message', label: 'Message' }, { key: 'status', label: 'Status', render: r => badge(r.status) },
      { key: 'x', label: '', sort: false, render: r => h('div', { class: 'row' },
        h('button', { onclick: async () => { const d = await dialog('Edit reminder', field('Message', textarea('message', r.message, { required: true }))); if (d) decide(r, 'edit', d.message); } }, 'Edit'),
        sending && r.status === 'queued' ? h('button', { class: 'primary', onclick: () => decide(r, 'approve') }, 'Approve') : null,
        h('button', { onclick: () => decide(r, 'handled_manually') }, 'Contacted manually'), h('button', { onclick: () => decide(r, 'suppress') }, 'Suppress'), h('button', { onclick: () => decide(r, 'cancel') }, 'Cancel')) }],
      q, { empty: 'No reminders waiting.' }),
    failed.length ? [h('h2', {}, 'Messages that failed'), table([{ key: 'sent_at', label: 'When', render: d => fmtTime(d.sent_at) }, { key: 'ref_type', label: 'For' }, { key: 'channel', label: 'Channel' },
      { key: 'recipient_masked', label: 'To' }, { key: 'error', label: 'Problem' },
      { key: 'x', label: '', sort: false, render: d => h('button', { onclick: async () => { await post(`/api/deliveries/${d.id}/reviewed`); reload(); } }, 'Handled — dismiss') }], failed)] : null,
    h('h2', {}, 'Recent history'),
    table([{ key: 'prepared_for', label: 'Prepared', render: r => fmtDate(r.prepared_for) }, { key: 'last_name', label: 'Student', render: r => `${r.last_name}, ${r.first_name}` },
      { key: 'status', label: 'Outcome', render: r => badge(r.status) }, { key: 'deliveries', label: 'Messages', sort: false, render: r => r.deliveries.length ? h('ul', {}, r.deliveries.map(d => h('li', {}, dl(d)))) : (r.notes ?? '') },
      { key: 'decided_by_name', label: 'Staff' }], hist, { empty: 'No reminders sent or handled yet.' }));
}
async function approvalsView() {
  const p = await get('/api/adjustments/pending');
  return page('Financial approvals', h('p', {}, 'When two-person approval is turned on in Settings, waivers, refunds and corrections wait here for a different authorized staff member.'),
    table([{ key: 'created_at', label: 'Requested', render: r => fmtTime(r.created_at) }, { key: 'library_id', label: 'Student', render: r => link(`#/borrowers/${r.borrower_id}`, r.library_id) }, { key: 'kind', label: 'Type' },
      { key: 'amount_cents', label: 'Amount', render: r => money(r.amount_cents) }, { key: 'reason', label: 'Reason' }, { key: 'requested_by_name', label: 'Requested by' },
      { key: 'x', label: '', sort: false, render: r => h('div', { class: 'row' }, h('button', { class: 'primary', onclick: async () => { try { await post(`/api/adjustments/${r.id}/decide`, { approve: true }); reload(); } catch (e) { alert(e.message); } } }, 'Approve'),
        h('button', { onclick: async () => { await post(`/api/adjustments/${r.id}/decide`, { approve: false }); reload(); } }, 'Reject')) }], p, { empty: 'Nothing awaiting approval.' }));
}

// ------------------------------------------------------------------ imports (borrower roster / catalog; CSV or Excel)
async function readUpload(f) {
  if (/\.xlsx$/i.test(f.name)) {
    const bytes = new Uint8Array(await f.arrayBuffer());
    let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { file_name: f.name, xlsx_base64: btoa(bin) };
  }
  if (/\.xls$/i.test(f.name)) throw new Error('Old .xls files are not supported. In Excel choose File → Save As → “Excel Workbook (.xlsx)” or “CSV UTF-8”.');
  return { file_name: f.name, csv: await f.text() };
}
async function importView() {
  const kinds = [can('borrowers.import') && 'borrowers', can('catalog.edit') && can('copies.manage') && 'catalog'].filter(Boolean);
  if (!kinds.length) return alertBox('warn', 'You do not have permission to import.');
  const out = h('div');
  const kindSel = select('kind', kinds.map(k => [k, k === 'borrowers' ? 'Student roster' : 'Catalog (books and copies)']), kinds[0], { onchange: () => { help(); clear(out); } });
  const helpBox = h('div');
  const help = () => clear(helpBox).append(kindSel.value === 'borrowers'
    ? h('p', {}, 'Columns: ', h('strong', {}, 'Student ID, First Name, Last Name'), ' (required); optional Grade, School Email, Username. Everyone imported is added as a student. Students are matched by student ID only — never by name. Archived students are never reactivated automatically.')
    : h('p', {}, 'Columns: ', h('strong', {}, 'Title'), ' (required); optional Author, ISBN, Publisher, Year, Edition, Format, Genre, Additional genres, Tags, Series, Series number, Language, Reading level, Age range, Description, Copies (default 1), Shelf location, Replacement cost. Imports only add books and copies — existing records are never changed. A row with the ISBN of an existing edition adds copies to it.'));
  help();
  const file = h('input', { type: 'file', accept: '.csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const preview = async () => {
    const f = file.files[0]; if (!f) return;
    clear(out);
    const kind = kindSel.value;
    try {
      const r = await post(`/api/imports/${kind}/preview`, await readUpload(f));
      const s = r.summary, approved = new Set();
      const applyUpdates = h('input', { type: 'checkbox', id: 'applyupd', checked: true });
      const reimport = h('input', { type: 'checkbox', id: 'reimport' });
      const pick = (x) => h('label', { style: 'font-weight:400;display:block' }, h('input', { type: 'checkbox', onchange: (e) => e.target.checked ? approved.add(x.row) : approved.delete(x.row) }),
        kind === 'borrowers' ? ' Reviewed — add as a new student' : ' Reviewed — add as a separate edition');
      const LBL = { add: 'Add', update: 'Update', unchanged: 'Unchanged', error: 'Error', flag: 'Review', add_copies: 'Add copies', skip: 'Skip' };
      const cols = kind === 'borrowers'
        ? [{ key: 'school_id', label: 'Student ID' }, { key: 'last_name', label: 'Name', render: x => `${x.last_name ?? ''}, ${x.first_name ?? ''}` },
           { key: 'changes', label: 'Changes', render: x => x.changes ? Object.entries(x.changes).map(([k, c]) => `${k}: “${c.from ?? ''}” → “${c.to ?? ''}”`).join('; ') : '' }]
        : [{ key: 'title', label: 'Title' }, { key: 'isbn', label: 'ISBN' }, { key: 'copies', label: 'Copies' }];
      out.append(
        r.already_imported ? alertBox('warn', `This exact file was already imported (job #${r.already_imported.id}, ${fmtTime(r.already_imported.committed_at)}).`, 'Importing it again could create duplicates.') : null,
        alertBox('info', 'Preview — nothing has been saved yet.', Object.entries(s).map(([k, v]) => `${LBL[k] ?? k}: ${v}`).join(' · ')),
        table([{ key: 'row', label: 'Row' }, { key: 'action', label: 'Action', render: x => badge(LBL[x.action] ?? x.action) }, ...cols,
          { key: 'messages', label: 'Notes', render: x => [x.messages.join(' '), x.candidates ? h('div', { class: 'small' }, 'Similar: ', x.candidates.map((c, i) => [i ? '; ' : '', link(`#/catalog/${c.id}`, c.title)])) : null,
            x.action === 'flag' && !x.borrower_id ? pick(x) : null] }], r.rows),
        h('div', { class: 'row', style: 'margin-top:10px' },
          kind === 'borrowers' ? h('label', { for: 'applyupd', style: 'font-weight:400' }, applyUpdates, ' Apply updates to existing students') : null,
          kind === 'catalog' && r.already_imported ? h('label', { for: 'reimport', style: 'font-weight:400' }, reimport, ' Import again anyway') : null,
          h('button', { class: 'primary', onclick: async () => {
            try {
              const c = await post(`/api/imports/${r.job_id}/commit`, { apply_updates: applyUpdates.checked, approved_flags: [...approved], allow_reimport: reimport.checked });
              clear(out).append(kind === 'borrowers'
                ? alertBox('ok', 'Import complete.', `Added ${c.added}, updated ${c.updated}, skipped ${c.skipped}, errors ${c.errors}, flagged and left for review ${c.flagged_left}, changed since preview (skipped) ${c.stale}.`)
                : alertBox('ok', 'Import complete.', `Added ${c.editions_added} edition(s) and ${c.copies_added} copies; skipped ${c.skipped}, errors ${c.errors}, flagged and left out ${c.flagged_left}.`,
                    c.new_copy_ids.length ? h('div', {}, h('a', { class: 'btn', href: `/labels?codes=${c.new_copy_ids.join(',')}`, target: '_blank' }, `Print labels for ${c.new_copy_ids.length} new copies`)) : null));
            } catch (e) { out.prepend(errorBox(e)); }
          } }, 'Commit import'),
          h('button', { onclick: async () => { await post(`/api/imports/${r.job_id}/cancel`); clear(out).append(alertBox('info', 'Import cancelled. Nothing was changed.')); } }, 'Cancel')));
    } catch (e) { out.append(e instanceof ApiError || e instanceof OfflineError ? errorBox(e) : alertBox('err', e.message)); }
  };
  return page('Import', h('div', { class: 'card' }, field('What are you importing?', kindSel), helpBox,
    h('p', { class: 'small muted' }, 'Accepts CSV or Excel (.xlsx, first sheet). Every import is previewed first; nothing is saved until you commit.'),
    field('File', file), h('button', { class: 'primary', onclick: preview }, 'Preview import')), out);
}

// Start the catalog over (e.g. after trying the app with test books): its own erase password (set by an administrator
// and given to whoever may use it) + the typed words; a backup is made first.
function eraseAllBox() {
  const out = h('div'), pwBox = h('div');
  // Administrators set or change the erase password here.
  const drawPw = async () => {
    if (!can('settings.manage')) return;
    const p = await get('/api/catalog/erase-all').catch(() => null);
    const pw = input('erase_pw', '', { type: 'password', autocomplete: 'new-password', minlength: 6 }), again = input('erase_pw2', '', { type: 'password', autocomplete: 'new-password' });
    const msg = h('div');
    clear(pwBox).append(h('div', { class: 'card' }, h('h3', { style: 'margin-top:0' }, 'Erase password'),
      h('p', { class: 'small' }, p?.password_set ? '✓ An erase password is set. Give it only to people who may erase all books. Change it any time.'
        : 'No erase password yet — nobody can erase all books until you set one. It’s separate from everyone’s sign-in password, so you can give it out.'),
      h('div', { class: 'row', style: 'align-items:flex-end' }, field(p?.password_set ? 'New erase password' : 'Erase password', pw, 'at least 6 characters'), field('Type it again', again),
        h('button', { type: 'button', class: 'primary', onclick: async () => {
          clear(msg);
          if (pw.value !== again.value) return msg.append(alertBox('warn', 'The two passwords don’t match.'));
          try { await put('/api/catalog/erase-all/password', { password: pw.value }); drawPw(); }
          catch (x) { msg.append(errorBox(x)); }
        } }, p?.password_set ? 'Change erase password' : 'Set erase password')), msg));
  };
  drawPw();
  const box = h('div', { class: 'card danger-zone' },
    h('h2', { style: 'margin-top:0' }, 'Erase all books'),
    h('p', {}, 'Start the catalog over — for example after trying the app out with test books. ',
      h('strong', {}, 'Every book and copy is erased'), ' (as with “Delete book”), including copies that are checked out and their holds. ',
      'Copy numbers start over too, so the next copy added is AS0001 again. Students, staff accounts, shelves and settings stay. Fines and payments stay on students’ balances.'),
    h('p', {}, 'It needs the ', h('strong', {}, 'erase password'), ' (an administrator sets it). A backup is made first, so a mistake can be undone (Backups → Restore).'),
    h('button', { class: 'danger', onclick: async () => {
      clear(out);
      let p;
      try { p = await get('/api/catalog/erase-all'); } catch (x) { out.append(errorBox(x)); return; }
      if (!p.password_set) { out.append(alertBox('warn', 'No erase password has been set yet.', can('settings.manage') ? 'Set one above first.' : 'Ask an administrator to set one in Settings → Erase all books.')); return; }
      if (!p.books) { out.append(alertBox('info', 'There are no books to erase.')); return; }
      const d = await dialog('Erase all books?', h('div', {},
        alertBox('warn', `This erases ${p.books} book${p.books === 1 ? '' : 's'} and ${p.copies} cop${p.copies === 1 ? 'y' : 'ies'}.`,
          [p.checked_out ? `${p.checked_out} ${p.checked_out === 1 ? 'is' : 'are'} checked out right now and will be erased too. ` : '',
           p.holds ? `${p.holds} hold${p.holds === 1 ? '' : 's'} will be cancelled. ` : '', `Copy numbers start over at ${p.first_code}. `, 'Students, staff, shelves and settings stay.'].join('')),
        field('Type ERASE ALL BOOKS', input('confirm', '', { required: true, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false' })),
        field('Erase password', input('password', '', { type: 'password', required: true, autocomplete: 'off' }), 'not your sign-in password')),
        { submit: 'Erase all books', danger: true });
      if (!d) return;
      try {
        const r = await post('/api/catalog/erase-all', d);
        out.append(alertBox('ok', `Erased ${r.erased} book${r.erased === 1 ? '' : 's'} (${r.copies} cop${r.copies === 1 ? 'y' : 'ies'}). The next copy you add will be ${r.first_code}.`,
          'A backup was made first: to undo, open Backups → Restore the newest backup.'));
        meta = await get('/api/meta');
      } catch (x) { out.append(errorBox(x)); }
    } }, 'Erase all books…'), out);
  return h('div', {}, pwBox, box);
}

// ------------------------------------------------------------------ administration
async function adminView() {
  const s = await get('/api/settings');
  const tab = h('div');
  const EDITABLE = [['school_name', 'School name'], ['library_name', 'Library name'], ['overdue_fee_per_day', 'Overdue fee per calendar day ($)'], ['hold_pickup_school_days', 'Hold pickup window (school days)'],
    ['copy_id_prefix', 'Copy ID prefix (future copies)'], ['label_layout', 'Label layout (JSON: inches)'], ['public_catalog_enabled', 'Public catalog enabled (true/false)'],
    ['public_show_shelf_location', 'Public: show shelf location'], ['public_show_reading_level', 'Public: show reading level'], ['metadata_lookup_enabled', 'ISBN lookup enabled'], ['metadata_googlebooks', 'Also use Google Books for missing details and covers (true/false)'], ['metadata_applebooks', 'Also use Apple Books for missing details and covers (true/false)'],
    ['backup_auto_enabled', 'Automatic daily backups'], ['backup_hour', 'Backup hour (0–23)'], ['backup_keep', 'Automatic backups to keep'], ['reminder_days_overdue', 'Prepare reminders after N days overdue'],
    ['backup_copy_dir', 'Second backup destination (e.g. USB drive folder; blank = none)'], ['lookup_auto_retry', 'Retry failed ISBN lookups automatically'], ['finance_two_person_approval', 'Require second person to approve waivers/refunds/corrections'],
    ['new_arrivals_days', 'Student catalog: “New arrivals” shows books added in the last N days'], ['student_portal_enabled', 'Student accounts: students can sign in to see their books and place holds (true/false)'],
    ['student_max_holds', 'Student accounts: holds a student may have at once'], ['student_reviews_enabled', 'Student book reviews and star ratings (true/false; staff approve each one)']];
  const settingsForm = h('form', { onsubmit: async (e) => {
    e.preventDefault(); const f = formData(settingsForm); const reason = f.__reason; delete f.__reason;
    const changes = Object.fromEntries(Object.entries(f).filter(([k, v]) => s[k] !== v));
    if (!Object.keys(changes).length) return alert('No changes.');
    try { await put('/api/settings', { changes, reason }); alert('Saved. Existing loans and deadlines are not changed by policy edits.'); reload(); } catch (x) { alert(x.message); }
  } }, h('div', { class: 'form-grid' }, EDITABLE.map(([k, l]) => field(l, k.endsWith('_template') || k.endsWith('policy') || k === 'label_layout' ? textarea(k, s[k]) : input(k, s[k])))),
    field('Reason for change', input('__reason', '', { required: true })), h('button', { class: 'primary' }, 'Save settings'));
  const cats = table([{ key: 'name', label: 'Category' }, { key: 'checkout_limit', label: 'Limit' }, { key: 'loan_days', label: 'Loan length', render: c => `${c.loan_days} ${c.loan_day_type} days` },
    { key: 'max_renewals', label: 'Renewals' }, { key: 'renewal_days', label: 'Renewal length' },
    { key: 'x', label: '', sort: false, render: c => h('button', { onclick: () => editCat(c) }, 'Edit') }], meta.categories);
  async function editCat(c = {}) {
    const d = await dialog(c.id ? `Edit ${c.name}` : 'New student category', h('div', { class: 'form-grid' }, field('Name', input('name', c.name, { required: true })), field('Checkout limit', input('checkout_limit', c.checkout_limit ?? 3, { type: 'number', min: 0 })),
      field('Loan length', input('loan_days', c.loan_days ?? 14, { type: 'number', min: 1 })), field('Counted in', select('loan_day_type', [['calendar', 'Calendar days'], ['school', 'School days']], c.loan_day_type)),
      field('Renewals allowed', input('max_renewals', c.max_renewals ?? 1, { type: 'number', min: 0 })), field('Renewal length', input('renewal_days', c.renewal_days ?? 14, { type: 'number', min: 1 })), field('Reason', input('reason', '', { required: true }))));
    if (d) { try { const r = await post('/api/categories', { ...d, id: c.id }); alert(r.note); meta = await get('/api/meta'); reload(); } catch (x) { alert(x.message); } }
  }
  const cal = await get('/api/calendar');
  const calBox = h('div', {}, h('p', {}, 'Weekends are non-school days by default. Mark holidays and breaks as closed; mark weekend make-up days as open.'),
    h('form', { class: 'row', onsubmit: async (e) => { e.preventDefault(); try { const r = await post('/api/calendar', formData(e.target)); alert(`${r.days} day(s) updated. ${r.note}`); reload(); } catch (x) { alert(x.message); } } },
      field('From', input('from', '', { type: 'date', required: true })), field('To', input('to', '', { type: 'date' })), field('Type', select('kind', [['closed', 'Closed (holiday/break)'], ['open', 'Open (make-up school day)'], ['clear', 'Clear (back to default)']])),
      field('Description', input('description')), h('button', { class: 'primary' }, 'Apply')),
    table([{ key: 'date', label: 'Date' }, { key: 'kind', label: 'Type' }, { key: 'description', label: 'Description' }], cal, { empty: 'No holidays configured yet.' }));
  const vocab = h('div', {},
    h('h3', {}, 'Genres'), table([{ key: 'name', label: 'Genre' }, { key: 'is_active', label: 'Status', render: g => g.is_active ? 'Active' : `Retired${g.merged_into_id ? ' (merged)' : ''}` },
      { key: 'x', label: '', sort: false, render: g => g.is_active ? h('div', { class: 'row' }, h('button', { onclick: async () => { const d = await dialog('Rename genre', field('New name', input('name', g.name, { required: true }))); if (d) { await post('/api/vocab/genres', { id: g.id, name: d.name }).catch(x => alert(x.message)); meta = await get('/api/meta'); reload(); } } }, 'Rename'),
        h('button', { onclick: async () => { const d = await dialog(`Merge “${g.name}” into…`, h('div', {}, h('p', {}, 'Every book in this genre is moved to the chosen genre, then this genre is retired.'), field('Target genre', select('to_id', meta.genres.filter(x => x.is_active && x.id !== g.id).map(x => [x.id, x.name])))), { submit: 'Merge' }); if (d) { await post('/api/genres/merge', { from_id: g.id, to_id: Number(d.to_id) }).catch(x => alert(x.message)); meta = await get('/api/meta'); reload(); } } }, 'Merge / retire')) : '' }], meta.genres),
    h('button', { onclick: async () => { const d = await dialog('Add genre', field('Name', input('name', '', { required: true }))); if (d) { await post('/api/vocab/genres', d).catch(x => alert(x.message)); meta = await get('/api/meta'); reload(); } } }, 'Add genre'),
    h('h3', {}, 'Formats'), table([{ key: 'name', label: 'Format' }, { key: 'is_comic', label: 'Comics view', render: f => f.is_comic ? 'Yes' : 'No' }, { key: 'is_active', label: 'Status', render: f => f.is_active ? 'Active' : 'Retired' },
      { key: 'x', label: '', sort: false, render: f => f.is_active ? h('button', { onclick: async () => { const d = await dialog(`Retire format “${f.name}”`, field('Move its books to', select('reassign_to', [['', '(none — only if unused)'], ...meta.formats.filter(x => x.is_active && x.id !== f.id).map(x => [x.id, x.name])])), { submit: 'Retire' }); if (d) { await post(`/api/formats/${f.id}/retire`, d).catch(x => alert(`${x.message} ${x.action ?? ''}`)); meta = await get('/api/meta'); reload(); } } }, 'Retire') : '' }], meta.formats),
    h('button', { onclick: async () => { const d = await dialog('Add format', h('div', {}, field('Name', input('name', '', { required: true })), h('label', { style: 'font-weight:400' }, h('input', { type: 'checkbox', name: 'is_comic', value: '1' }), ' Show in comics collection'))); if (d) { await post('/api/vocab/formats', { name: d.name, is_comic: !!d.is_comic }).catch(x => alert(x.message)); meta = await get('/api/meta'); reload(); } } }, 'Add format'));
  const tabs = [['General & policies', h('div', { class: 'card' }, settingsForm)], ['Borrowing rules (students and staff)', h('div', { class: 'card' }, cats, h('button', { onclick: () => editCat() }, 'Add category'))],
    ['School calendar', h('div', { class: 'card' }, calBox)], ['Genres & formats', h('div', { class: 'card' }, vocab)],
    ['Messaging', h('div', { class: 'card' }, await messagingBox(s))],
    ...(can('retention.manage') ? [['Retention', h('div', { class: 'card' }, await retentionBox())]] : []),
    ...(can('catalog.edit') && can('copies.manage') ? [['Erase all books', eraseAllBox()]] : [])];
  const bar = h('div', { class: 'tabs', role: 'tablist' });
  const show = (i) => { bar.querySelectorAll('a').forEach((a, j) => a.setAttribute('aria-selected', i === j)); clear(tab).append(tabs[i][1]); };
  tabs.forEach(([t], i) => bar.append(h('a', { href: '#/admin', role: 'tab', onclick: (e) => { e.preventDefault(); show(i); } }, t)));
  show(0);
  return page('Settings', bar, tab);
}

async function messagingBox(s) {
  const st = await get('/api/messaging/status');
  const ok = (b) => b ? h('span', { class: 'badge b-ok' }, 'Configured') : h('span', { class: 'badge' }, 'Not configured');
  // Students are reached at their school email (no phone numbers are kept, so no text messages).
  const modes = [['none', 'Off — handle reminders manually'], ['email', 'Email to the student’s school email']];
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault(); const f = formData(form); const reason = f.__reason; delete f.__reason;
    const changes = Object.fromEntries(Object.entries(f).filter(([k, v]) => s[k] !== v));
    if (!Object.keys(changes).length) return alert('No changes.');
    try { await put('/api/settings', { changes, reason }); meta = await get('/api/meta'); alert('Saved.'); reload(); } catch (x) { alert(x.message); }
  } }, field('Send reminders by', select('messaging_integration', modes, s.messaging_integration)),
    field('Prepare overdue reminders automatically each day (still need approval)', select('reminder_auto_prepare', [['false', 'No'], ['true', 'Yes']], s.reminder_auto_prepare)),
    field('Reminder email subject', input('reminder_email_subject', s.reminder_email_subject)), field('Reminder message', textarea('reminder_template', s.reminder_template), 'placeholders: {first_name} {title} {copy_id} {due_date}'),
    field('Pickup notice subject', input('hold_notice_subject', s.hold_notice_subject)), field('Pickup notice message', textarea('hold_notice_template', s.hold_notice_template), 'placeholders: {first_name} {title} {pickup_deadline}'),
    field('Reason for change', input('__reason', '', { required: true })), h('button', { class: 'primary' }, 'Save messaging settings'));
  const test = h('form', { class: 'row', onsubmit: async (e) => {
    e.preventDefault();
    try { const r = await post('/api/messaging/test', formData(test)); alert(r.outcomes.map(o => `${o.channel}: ${o.status === 'unconfirmed' ? 'accepted by mail server' : o.status}${o.error ? ' — ' + o.error : ''}`).join('\n')); }
    catch (x) { alert(`${x.message} ${x.action ?? ''}`); }
  } }, field('Test email to', input('email', '', { type: 'email' })), h('button', {}, 'Send test'));
  return h('div', {}, h('dl', { class: 'kv' }, h('dt', {}, 'Email (SMTP)'), h('dd', {}, ok(st.email_configured))),
    h('p', { class: 'small' }, 'Reminders and pickup notices go to the student’s school email. The email account is set up on the host computer in the .env file (see docs/MESSAGING_AND_SIGN_IN.md). Messages are only sent after staff approve them.'),
    form, h('h3', {}, 'Send a test message'), test);
}

async function retentionBox() {
  const p = await get('/api/retention/preview');
  const ab = p.policy.archived_borrowers;
  const mode = select('mode', [['keep', 'Keep all records (default)'], ['anonymize', 'Anonymize archived students after…']], ab.action);
  const years = input('years', ab.after_years ?? 5, { type: 'number', min: 1, max: 50, style: 'width:6em' });
  const policyForm = h('form', { class: 'card', onsubmit: async (e) => {
    e.preventDefault();
    const value = mode.value === 'keep' ? { archived_borrowers: { action: 'keep' } } : { archived_borrowers: { action: 'anonymize', after_years: Number(years.value) } };
    const reason = policyForm.querySelector('[name=reason]').value;
    try { await put('/api/settings', { changes: { retention_policy: JSON.stringify(value) }, reason }); alert('Retention policy saved. Nothing has been anonymized yet — review the preview below.'); reload(); }
    catch (x) { alert(x.message); }
  } }, h('h3', {}, 'Retention policy'), h('div', { class: 'row' }, field('Archived student records', mode), field('Years after archiving', years)),
    field('Reason / approval reference', input('reason', '', { required: true, placeholder: 'e.g. Board policy approved 2026-11-10' })), h('button', { class: 'primary' }, 'Save policy'));
  return h('div', {}, policyForm, alertBox('info', 'Retention only runs when an authorized person applies it here. The default keeps every record. Do not choose a period until the school has approved one.'),
    h('p', {}, 'Current policy for archived students: ', h('strong', {}, ab.action === 'keep' ? 'keep all records' : `anonymize ${ab.after_years} year(s) after archiving`),
      '.'),
    h('p', {}, 'Anonymizing removes the name, student ID, grade and email of archived students who have nothing on loan, no holds and a zero balance. Their loan and payment history remains for statistics, attributed to “Former Student”. This cannot be undone.'),
    h('p', {}, h('strong', {}, `${p.eligible} student(s)`), ' currently eligible.', p.sample.length ? ` Library IDs: ${p.sample.map(x => x.library_id).join(', ')}${p.eligible > p.sample.length ? '…' : ''}` : ''),
    p.eligible ? h('button', { class: 'danger', onclick: async () => {
      const d = await confirmDialog('Apply retention policy', `Permanently anonymize ${p.eligible} archived student record(s)?`, 'Anonymize', true);
      if (d) { try { const r = await post('/api/retention/apply', d); alert(`${r.anonymized} record(s) anonymized.`); reload(); } catch (x) { alert(x.message); } }
    } }, 'Apply now…') : null);
}

async function accountsView() {
  const d = await get('/api/accounts');
  const roleOpts = d.roles.map(r => [r.id, r.name]);
  const editRole = async (r = { permissions: [] }) => {
    const boxes = d.permissions.map(p => h('label', { style: 'font-weight:400;display:block' }, h('input', { type: 'checkbox', name: 'perm', value: p.code, checked: r.permissions.includes(p.code) }), ` ${p.description} `, h('code', { class: 'small muted' }, p.code)));
    const body = h('div', {}, field('Role name', input('name', r.name, { required: true, readonly: r.is_system ? true : null })), h('div', { style: 'max-height:50vh;overflow:auto' }, boxes));
    const res = await dialog(r.id ? `Edit role: ${r.name}` : 'New role', body);
    if (!res) return;
    try { await post('/api/roles', { id: r.id, name: res.name, permissions: boxes.map(b => b.querySelector('input')).filter(i => i.checked).map(i => i.value) }); reload(); } catch (x) { alert(`${x.message} ${x.action ?? ''}`); }
  };
  return page('Staff accounts & roles',
    h('p', {}, 'Every staff member needs their own account — never share passwords. When someone leaves, disable their account (history is kept).'),
    h('button', { class: 'primary', onclick: async () => {
      const r = await dialog('New staff account', h('div', {}, field('Full name', input('display_name', '', { required: true })), field('Username', input('username', '', { required: true })),
        field('School email', input('email', '', { type: 'email', required: d.google_sign_in }), d.google_sign_in ? 'used for “Sign in with Google”' : 'optional'),
        field('Role', select('role_id', roleOpts, 2)),
        field('Temporary password', input('password', '', { required: !d.google_sign_in, minlength: 10 }), d.google_sign_in ? 'leave blank for Google sign-in only' : 'they must change it at first sign-in')));
      if (r) { try { await post('/api/accounts', { ...r, role_id: Number(r.role_id) }); reload(); } catch (x) { alert(x.message); } }
    } }, 'Add staff account'),
    table([{ key: 'display_name', label: 'Name' }, { key: 'username', label: 'Username' }, { key: 'email', label: 'Sign-in', render: a => [a.email ? `Google: ${a.email}` : null, a.has_password ? 'password' : null].filter(Boolean).join(' · ') }, { key: 'role', label: 'Role' },
      { key: 'is_active', label: 'Status', render: a => [a.is_active ? badge('active') : h('span', { class: 'badge' }, 'Disabled'), a.locked_until && new Date(a.locked_until) > new Date() ? h('span', {}, ' ', h('span', { class: 'badge b-err' }, 'Locked')) : null, a.must_change_pw ? h('span', {}, ' ', h('span', { class: 'badge b-warn' }, 'Temp password')) : null] },
      { key: 'last_login_at', label: 'Last sign-in', render: a => fmtTime(a.last_login_at) },
      { key: 'x', label: '', sort: false, render: a => h('button', { onclick: async () => {
        const r = await dialog(`Edit ${a.display_name}`, h('div', {}, field('Name', input('display_name', a.display_name)), field('School email', input('email', a.email ?? '', { type: 'email' }), 'for Google sign-in'),
          field('Role', select('role_id', roleOpts, a.role_id)),
          field('Status', select('is_active', [['1', 'Active'], ['0', 'Disabled (signs out immediately)']], a.is_active ? '1' : '0')),
          field('Checkout mode', select('checkout_mode', [['immediate', 'Immediate'], ['batch', 'Batch']], a.checkout_mode)),
          field('Reset password to', input('reset_password', '', { minlength: 10 }), 'leave blank to keep'), h('label', { style: 'font-weight:400' }, h('input', { type: 'checkbox', name: 'unlock', value: '1' }), ' Unlock account')));
        if (!r) return;
        const body = { display_name: r.display_name, email: r.email, role_id: Number(r.role_id), is_active: r.is_active === '1', checkout_mode: r.checkout_mode, unlock: !!r.unlock };
        if (r.reset_password) body.reset_password = r.reset_password;
        try { await put(`/api/accounts/${a.id}`, body); reload(); } catch (x) { alert(`${x.message} ${x.action ?? ''}`); }
      } }, 'Edit') }], d.accounts),
    h('h2', {}, 'Roles'),
    table([{ key: 'name', label: 'Role' }, { key: 'permissions', label: 'Permissions', render: r => `${r.permissions.length} of ${d.permissions.length}` },
      { key: 'x', label: '', sort: false, render: r => h('button', { onclick: () => editRole(r) }, 'Edit permissions') }], d.roles),
    h('button', { onclick: () => editRole() }, 'Create role'));
}

/** "Connect a phone" and "Connect student Chromebooks": one setting (device access), one page each. */
async function connectView(kind = 'phone') {
  const chromebook = kind === 'chromebook';
  const st = await get('/api/connect');
  const out = h('div', { 'aria-live': 'polite' });
  const qr = (url, label) => h('figure', { style: 'margin:0;text-align:center' },
    h('img', { src: `/api/qr.svg?text=${encodeURIComponent(url)}`, alt: `QR code: ${label}`, width: 220, height: 220, style: 'background:#fff;padding:10px;border-radius:8px;border:1px solid var(--border)' }),
    h('figcaption', { class: 'small' }, h('code', {}, url)));
  const waitForRestart = () => {
    clear(out).append(alertBox('info', 'Restarting the library with the new settings…', 'This page will reload by itself in a few seconds.'));
    let tries = 0;
    const tick = async () => {
      tries++;
      try { const r = await fetch('/health', { cache: 'no-store' }); if (r.ok && tries > 1) return location.reload(); } catch { /* still restarting */ }
      if (tries < 40) setTimeout(tick, 1000); else clear(out).append(alertBox('err', 'The library did not come back.', 'Double-click “Start Library” on this computer.'));
    };
    setTimeout(tick, 1500);
  };
  const act = (url, confirmText) => async () => {
    if (confirmText && !confirm(confirmText)) return;
    try { const r = await post(url); if (r.restarting) waitForRestart(); else clear(out).append(alertBox('warn', r.note ?? 'Saved. Restart the library to apply.')); }
    catch (e) { clear(out).append(errorBox(e)); }
  };
  const hostOnly = st.on_host ? null : alertBox('info', 'These settings can only be changed at the library computer itself.', 'You can still use the QR codes below.');
  const parts = [];
  if (st.restart_needed && !st.can_restart_automatically) parts.push(alertBox('warn', 'Restart needed', 'Settings were changed. Stop and start the library to apply them.'));
  if (!st.ready) {
    parts.push(h('div', { class: 'card' },
      h('p', {}, 'Let phones, tablets and Chromebooks on the same Wi-Fi use the library — including scanning barcodes with the phone camera.'),
      h('ul', {}, h('li', {}, 'The device must be on the same Wi-Fi network as this computer.'),
        h('li', {}, 'This creates a secure (https) connection, which phones require for the camera.'),
        h('li', {}, 'Only devices on your local network can connect — never the internet.')),
      !st.addresses.length ? alertBox('warn', 'This computer is not connected to a network right now.') : null,
      st.on_host ? h('button', { class: 'primary', disabled: !st.addresses.length, onclick: act('/api/connect/enable') }, 'Turn on phone & Chromebook access') : hostOnly));
  } else {
    if (st.needs_certificate_update) parts.push(alertBox('warn', 'This computer’s network address changed.', 'Phones can’t connect until you update it. Phones that already installed the certificate keep working — no need to set them up again.',
      st.on_host ? h('div', {}, h('button', { class: 'primary', onclick: act('/api/connect/enable') }, 'Update for the new address')) : null));
    const bare = (u) => (u ?? '').replace(/^https?:\/\//, '').replace(/\/$/, '');
    const number = bare((st.welcome_urls[0] ?? '').replace(/\/welcome$/, ''));
    // What people type: just the name when the library answers on the standard web port, otherwise name:port.
    const typedName = st.short_url ? bare(st.short_url) : st.name_url ? `http://${bare(st.name_url)}` : null;
    parts.push(chromebook
      ? h('section', { class: 'card', 'aria-labelledby': 'dev-chromebooks' }, h('h2', { id: 'dev-chromebooks', style: 'margin-top:0' }, '💻 Chromebooks'),
        h('p', {}, 'For students. Opens the student catalog straight away, with nothing to install. Type this in Chrome:'),
        h('p', { class: 'typed-address' }, typedName ? `${typedName}/catalog` : `http://${number}/catalog`),
        typedName ? h('p', { class: 'small' }, 'If that doesn’t open, type ', h('strong', {}, `http://${number}/catalog`), ' instead (some school networks block names ending in .local).') : null,
        h('p', {}, 'Or scan this with the Chromebook’s ', h('strong', {}, 'Camera'), ' app (Scan → QR code):'),
        qr(st.chromebook_urls[0], 'Chromebooks: student catalog'),
        h('p', { class: 'small muted' }, 'The QR code uses the number address so it works everywhere; Chromebooks that can use the name switch to it by themselves.'),
        h('p', {}, h('a', { class: 'btn', href: '/qr-poster?for=chromebook', target: '_blank' }, 'Print the Chromebook poster')),
        h('ul', { class: 'small' }, h('li', {}, 'Students click “Student sign-in” and type the library ID and code from their library card.'),
          h('li', {}, 'Press Ctrl + D to bookmark it for next time.')))
      : h('section', { class: 'card', 'aria-labelledby': 'dev-phones' }, h('h2', { id: 'dev-phones', style: 'margin-top:0' }, '📱 Phones & tablets'),
        h('p', {}, 'Scan with the phone’s camera. It opens a page that asks “Student or staff?”. Students go straight to the catalog to sign in. Staff phones get a one-minute setup the first time (no warnings), then the staff sign-in.'),
        qr(st.welcome_urls[0], 'phones and tablets: library welcome page'),
        h('p', {}, h('a', { class: 'btn', href: '/qr-poster', target: '_blank' }, 'Print the phone poster')),
        h('ul', { class: 'small' }, h('li', {}, 'Staff: sign in on the phone and use “Use camera” on Check out, Return, Copies or Add a book.'),
          h('li', {}, 'Tip: Share → Add to Home Screen gives the phone a library icon.'))));
    parts.push(h('div', { class: 'card' }, h('h2', { style: 'margin-top:0' }, 'Addresses'),
        st.short_url ? h('p', {}, 'Type on any computer, phone or tablet: ', h('strong', { class: 'typed-address', style: 'display:inline-block;padding:2px 8px' }, bare(st.short_url))) : null,
        st.name_url ? h('p', {}, 'Library: ', h('strong', {}, st.name_url.replace(/\/$/, ''))) : null,
        h('p', {}, 'Student catalog: ', h('strong', {}, `${(st.name_url ?? st.library_urls[0] ?? '').replace(/^https:/, 'http:')}catalog`)),
        chromebook ? null : h('p', { class: 'small muted' }, `A few Android phones can’t use names ending in .local, so the QR code uses the number address (${number}). It works everywhere.`),
        st.own_ca ? h('p', { class: 'small' }, `Certificate check: ${st.ca_fingerprint}`) : null,
        st.addresses.length > 1 ? h('p', { class: 'small' }, `This computer has several addresses: ${st.library_urls.join(' · ')}. Use the one on the same Wi-Fi as the device.`) : null,
        h('p', { class: 'small muted' }, 'If a device can’t connect: check it is on the same Wi-Fi (not mobile data), and that this computer is awake.'),
        st.on_host ? h('button', { onclick: act('/api/connect/disable', 'Turn off access for phones and Chromebooks? Only this computer will be able to use the library.') }, 'Turn off phone & Chromebook access') : hostOnly,
        st.on_host ? h('p', { class: 'small muted' }, 'This one switch is shared by phones and Chromebooks.') : null));
  }
  return page(chromebook ? 'Connect student Chromebooks' : 'Connect a phone', ...parts, out);
}

async function moveOut() {
  const d = await dialog('Make a move file', h('div', {},
    field('Your password', input('password', '', { type: 'password', autocomplete: 'current-password' }), 'to confirm it’s you'),
    field('Choose a passphrase for the file', input('passphrase', '', { type: 'password', required: true, minlength: 10, autocomplete: 'new-password' }), 'at least 10 characters — a short sentence works well'),
    field('Repeat the passphrase', input('passphrase_again', '', { type: 'password', required: true, autocomplete: 'new-password' })),
    alertBox('warn', 'Anyone with this file and passphrase has all student records.', 'Keep the USB drive with you, tell nobody the passphrase, and delete the file once the move is done.')), { submit: 'Make file' });
  if (!d) return;
  try {
    const res = await fetch('/api/transfer/export', { method: 'POST', credentials: 'same-origin', headers: { 'X-Requested-With': 'library-app', 'Content-Type': 'application/json' }, body: JSON.stringify(d) });
    if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => null));
    const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'library.aslmove';
    const a = h('a', { href: URL.createObjectURL(await res.blob()), download: name });
    document.body.append(a); a.click(); a.remove();
    announce(`Saved ${name}. Copy it to a USB drive.`);
  } catch (x) { alert(x.message); }
}

async function backupsView() {
  const d = await get('/api/backups');
  const out = h('div');
  return page('Backups', alertBox('warn', 'Keep a copy of the backup key file somewhere separate and safe (e.g. a sealed envelope or the district office). Without it, backups cannot be restored.',
      h('div', { class: 'small' }, `Key file on the host: ${d.key_file} · Backup folder: ${d.directory}`)),
    h('div', { class: 'row' }, h('button', { class: 'primary', onclick: async (e) => { e.target.disabled = true; try { const r = await post('/api/backups'); clear(out).append(alertBox(r.verified ? 'ok' : 'err', r.verified ? 'Backup created and verified.' : 'Backup created but FAILED verification.', r.copied_to ? `Second copy saved to ${r.copied_to}.` : null, r.copy_error ?? null)); setTimeout(reload, 800); } catch (x) { clear(out).append(errorBox(x)); } e.target.disabled = false; } }, 'Back up now')),
    h('div', { class: 'card' }, h('h2', { style: 'margin-top:0' }, 'Move to another computer'),
      h('p', {}, 'Makes one file with everything — books, students, history, covers, staff accounts, the backup key and phone settings — locked with a passphrase you choose. On the new computer, unzip the library, double-click Start Library, and choose “Moving from another computer?” on the welcome page.'),
      h('button', { onclick: moveOut }, 'Make a move file')),
    h('p', { class: 'small' }, 'For a USB backup: click Download, save the file to the USB drive, and store the drive away from the library computer. To restore, follow the Backup & Recovery guide (stop the server, then run the restore command).'),
    out,
    table([{ key: 'created_at', label: 'Created', render: b => fmtTime(b.created_at) }, { key: 'kind', label: 'Type' }, { key: 'size_bytes', label: 'Size', render: b => b.size_bytes ? `${(b.size_bytes / 1024).toFixed(0)} KB` : '—' },
      { key: 'status', label: 'Created', render: b => badge(b.status === 'created' ? 'confirmed' : 'failed') }, { key: 'verified', label: 'Verified', render: b => b.status !== 'created' ? '—' : b.verified ? h('span', {}, badge('available'), ' ', fmtTime(b.verified_at)) : badge('failed') },
      { key: 'restore_tested_at', label: 'Restore test', render: b => b.restore_tested_at ? (JSON.parse(b.restore_test_result).ok ? h('span', {}, badge('fulfilled'), ' passed ', fmtTime(b.restore_tested_at)) : badge('failed')) : 'Not tested' },
      { key: 'error', label: 'Problem' },
      { key: 'x', label: '', sort: false, render: b => b.status === 'created' ? h('div', { class: 'row' }, h('a', { class: 'btn', href: `/api/backups/${b.id}/download` }, 'Download'),
        h('button', { onclick: async () => { const r = await post(`/api/backups/${b.id}/verify`); alert(r.ok ? 'Verified OK.' : `Verification failed: ${r.detail}`); reload(); } }, 'Verify'),
        h('button', { onclick: async () => { const r = await post(`/api/backups/${b.id}/restore-test`); alert(r.ok ? 'Restore test passed: the backup restores into a working database.' : `Restore test FAILED: ${r.error}`); reload(); } }, 'Test restore')) : '' }], d.backups, { empty: 'No backups yet.' }));
}

async function syncView() {
  const c = await get('/api/sync/conflicts');
  return page('Synchronization conflicts', h('p', {}, 'Transactions queued offline (or retried) that the host could not apply — for example a book returned offline that was already processed elsewhere. The original evidence is kept. Review each, fix the record by hand if needed, then mark resolved.'),
    table([{ key: 'received_at', label: 'Received', render: r => fmtTime(r.received_at) }, { key: 'client_time', label: 'Happened (workstation time)', render: r => fmtTime(r.client_time) },
      { key: 'kind', label: 'Type' }, { key: 'payload', label: 'Details', render: r => { const p = JSON.parse(r.payload); return p.copy_code ?? p.codes?.join(', ') ?? JSON.stringify(p).slice(0, 80); } },
      { key: 'result', label: 'Problem', render: r => JSON.parse(r.result).message }, { key: 'staff', label: 'Staff' },
      { key: 'x', label: '', sort: false, render: r => h('button', { onclick: async () => { const d = await dialog('Resolve conflict', field('What was done', textarea('note', '', { required: true }))); if (d) { await post(`/api/sync/conflicts/${r.client_txn_id}/resolve`, d); reload(); } } }, 'Mark resolved') }],
      c, { empty: 'No conflicts.' }));
}

async function auditView() {
  const rows = await get('/api/audit');
  return page('Audit log', h('p', { class: 'muted' }, 'Append-only record of important actions. Newest first (latest 100).'),
    table([{ key: 'occurred_at', label: 'When', render: r => fmtTime(r.occurred_at) }, { key: 'staff', label: 'Staff', render: r => r.staff ?? 'System' }, { key: 'action', label: 'Action' },
      { key: 'entity_type', label: 'Record', render: r => [r.entity_type, r.entity_id].filter(Boolean).join(' ') }, { key: 'details', label: 'Details', render: r => r.details ?? '' }, { key: 'ip_address', label: 'Computer' }], rows));
}

/** Network check: tests this device → library computer, and the library computer → internet → each book service. */
async function networkView() {
  const out = h('div', { 'aria-live': 'polite' });
  const VERDICT = { ok: ['b-ok', 'Working'], slow: ['b-warn', 'Slow'], busy: ['b-warn', 'Busy'], unreachable: ['b-err', 'Can’t reach'] };
  const badgeFor = (v) => h('span', { class: `badge ${VERDICT[v][0]}` }, VERDICT[v][1]);
  const run = async () => {
    btn.disabled = true;
    clear(out).append(h('p', {}, 'Checking… this can take up to 20 seconds when a service is slow.'));
    // This device → library computer: three quick round trips.
    const trips = [];
    let reachLibrary = true;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      try { await get('/api/ping'); trips.push(performance.now() - t0); } catch { reachLibrary = false; break; }
    }
    if (!reachLibrary) { btn.disabled = false; return clear(out).append(alertBox('err', 'This device can’t reach the library computer. Check that this device is on the school network, and that the library computer is turned on and running the library app.')); }
    const best = Math.round(Math.min(...trips));
    let r;
    try { r = await get('/api/network-check'); } catch (e) { btn.disabled = false; return clear(out).append(errorBox(e)); }
    btn.disabled = false;
    const anyBad = r.services.some(s => s.verdict === 'unreachable') || r.dns.verdict !== 'ok';
    const anySlow = r.services.some(s => s.verdict !== 'ok');
    clear(out).append(
      alertBox(anyBad ? 'warn' : anySlow ? 'warn' : 'ok', r.summary),
      ...r.advice.map(a => h('p', {}, a)),
      h('div', { class: 'card' }, h('dl', { class: 'kv' },
        h('dt', {}, 'This device → library computer'), h('dd', {}, best < 1000 ? badgeFor('ok') : badgeFor('slow'), ` ${best} ms`),
        h('dt', {}, r.dns.name), h('dd', {}, badgeFor(r.dns.verdict), ' ', r.dns.detail),
        ...r.services.flatMap(s => [h('dt', {}, s.name, h('div', { class: 'small muted' }, s.what)), h('dd', {}, badgeFor(s.verdict), ' ', s.detail)]))),
      h('h2', {}, 'Recent book-service requests'),
      h('p', { class: 'small muted' }, 'The last requests the library computer made while looking books up (newest first).'),
      table([{ key: 'at', label: 'When', render: o => fmtTime(o.at) }, { key: 'service', label: 'Service' },
        { key: 'ok', label: 'Result', render: o => o.ok ? 'worked' : (o.error ?? 'failed') }, { key: 'ms', label: 'Time', render: o => `${(o.ms / 1000).toFixed(1)} s` }], r.recent, { empty: 'No lookups since the library app started.' }),
      h('p', { class: 'small muted' }, `Checked ${fmtTime(r.at)}.`));
  };
  const btn = h('button', { type: 'button', class: 'primary', onclick: run }, 'Check again');
  run();
  return page('Network check', h('p', {}, 'Tests whether the library computer can reach the internet and each online book service used to look books up by barcode or by title.'),
    h('div', { class: 'row noprint' }, btn), out);
}

async function statusView() {
  const s = await get('/api/status');
  const row = (label, ok, text) => [h('dt', {}, label), h('dd', {}, ok === null ? badge('unknown') : ok ? h('span', { class: 'badge b-ok' }, 'OK') : h('span', { class: 'badge b-err' }, 'Problem'), ' ', text ?? '')];
  const backupAge = s.last_successful_backup ? (Date.now() - new Date(s.last_successful_backup)) / 3600000 : Infinity;
  return page('System status', h('div', { class: 'card' }, h('dl', { class: 'kv' },
    row('Application', true, `version ${s.version}, running ${Math.round(s.uptime_s / 60)} min`), row('Database', s.database === 'ok', s.database),
    row('Network to host', navigator.onLine, navigator.onLine ? 'This browser is reaching the host.' : 'Offline'),
    row('Last successful backup', backupAge < 48, s.last_successful_backup ? fmtTime(s.last_successful_backup) : 'Never'),
    row('Last verified backup', !!s.last_verified_backup, s.last_verified_backup ? fmtTime(s.last_verified_backup) : 'Never'),
    row('Last restore test', s.last_restore_test ? JSON.parse(s.last_restore_test.restore_test_result).ok : null, s.last_restore_test ? fmtTime(s.last_restore_test.restore_tested_at) : 'Never — run one from Backups'),
    row('Pending offline transactions (this computer)', offlineQueue.items().length === 0, `${offlineQueue.items().length}`),
    row('Unresolved sync conflicts', s.offline_conflicts === 0, String(s.offline_conflicts)),
    row('ISBN lookup service', s.metadata_lookup.ok, s.metadata_lookup.note ?? (s.metadata_lookup.ok ? `reachable at ${fmtTime(s.metadata_lookup.at)}` : 'unreachable — manual entry still works')),
    row('Google Books (extra details)', s.metadata_lookup.google === 'working' ? true : s.metadata_lookup.google ? false : null, s.metadata_lookup.google ?? 'Not used since the library started'),
    row('Messaging', s.messaging.enabled.length ? true : null, s.messaging.enabled.length ? `Sending to students’ school email; ${s.messaging.failed_unreviewed} failed` : (s.messaging.note ?? 'Configured but turned off in Settings')),
    row('HTTPS', s.https.enabled && (s.https.certificate?.days_left ?? 0) > 30, s.https.enabled ? (s.https.certificate?.valid_to ? `certificate valid until ${fmtDate(s.https.certificate.valid_to)} (${s.https.certificate.days_left} days)` : 'certificate unreadable') : s.https.note),
    row('Google sign-in', s.google_sign_in === 'configured' ? true : null, s.google_sign_in)),
    h('p', {}, h('a', { href: '#/network' }, 'Run a network check'), ' — tests the internet connection and each online book service.')),
    h('h2', {}, 'Recent server errors'), table([{ key: 'at', label: 'When', render: r => fmtTime(r.at) }, { key: 'code', label: 'Code' }, { key: 'path', label: 'Where' }], s.recent_errors, { empty: 'No recent errors.' }));
}
