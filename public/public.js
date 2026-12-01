// Public catalog: talks only to /api/public/*, which returns an allow-listed set of bibliographic fields.
import { h, clear, pager, api } from './lib.js';

const results = document.getElementById('results');
const form = document.getElementById('search');
let page = 1;

async function getJson(url) { const r = await fetch(url); if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error?.message ?? 'The catalog is unavailable.'); return r.json(); }

async function init() {
  try {
    const m = await getJson('/api/public/meta');
    document.getElementById('title').textContent = `${m.library_name} — Catalog`;
    document.title = `${m.library_name} Catalog`;
    for (const g of m.genres) form.genre_id.append(h('option', { value: g.id }, g.name));
    for (const f of m.formats) form.format_id.append(h('option', { value: f.id }, f.name));
    await initStudent(); drawGradeBar(); showHome(); run();
  } catch (e) { clear(results).append(h('div', { class: 'alert warn' }, e.message)); }
}
// Before anyone searches: featured books and new arrivals as cover tiles. Tapping one searches for it.
const home = document.getElementById('home');
async function showHome() {
  const r = await getJson('/api/public/home').catch(() => null);
  if (!r) return;
  // Books for the reader's grade first (and only those, when that box is ticked).
  const fit = (list) => { const l = onlyMine() ? list.filter(b => !forOlder(b)) : list; return [...l.filter(b => !forOlder(b)), ...l.filter(forOlder)]; };
  const tiles = (books) => h('div', { class: 'tiles' }, fit(books).map(b => h('button', { type: 'button', class: 'tile', onclick: () => { form.q.value = b.title; page = 1; run(); } },
    b.has_cover ? h('img', { class: 'cover', src: `/api/public/covers/${b.id}`, alt: '' }) : h('div', { class: 'cover', 'aria-hidden': 'true' }, 'No cover'),
    h('span', { class: 'tile-title' }, b.title), b.authors ? h('span', { class: 'small muted' }, b.authors) : null, ageBadge(b, true),
    h('span', { class: `badge ${b.copies_available ? 'b-ok' : 'b-info'}` }, b.copies_available ? 'On the shelf' : 'Checked out'))));
  clear(home).append(r.featured.length ? [h('h2', {}, '★ Featured'), tiles(r.featured)] : null,
    r.new_arrivals.length ? [h('h2', {}, 'New arrivals'), tiles(r.new_arrivals)] : null);
}
// ------------------------------------------------------------------ books for my grade
// The reader's age comes from their grade (grade + 5: 7th grade → 12): from their account when signed in, otherwise
// the grade they pick here. Books rated for that age come first; others are marked.
// The choice is NOT remembered: computers and Chromebooks are shared, so the next student starts fresh (reloading the
// page clears it too). Choices saved by version 0.32.0 are removed.
const GRADE_KEY = 'asl-my-grade', ONLY_KEY = 'asl-only-my-grade';
try { localStorage.removeItem(GRADE_KEY); localStorage.removeItem(ONLY_KEY); } catch { /* storage blocked */ }
const choice = { [GRADE_KEY]: '', [ONLY_KEY]: '' };
const stored = (k) => choice[k] ?? '';
const store = (k, v) => { choice[k] = v; };
const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
const gradeAge = (g) => /^\d{1,2}$/.test(String(g)) && +g >= 1 && +g <= 12 ? +g + 5 : null;
const myGrade = () => (me?.age ? me.grade : stored(GRADE_KEY)) || '';
const myAge = () => me?.age ?? gradeAge(stored(GRADE_KEY));
const onlyMine = () => !!myAge() && stored(ONLY_KEY) === '1';
const ageNum = (r) => r ? parseInt(r, 10) : 0;
const forOlder = (b) => myAge() != null && ageNum(b.age_rating) > myAge();
/** The rating badge: “12+”, or “16+ · for older readers” when it's above the reader's age. */
const ageBadge = (b, short = false) => b.age_rating ? h('span', { class: `badge ${forOlder(b) ? 'b-warn' : 'b-info'}`, title: forOlder(b) ? 'Age rating — for older readers' : 'Age rating' },
  forOlder(b) && !short ? `${b.age_rating} · for older readers` : b.age_rating) : null;
function drawGradeBar() {
  const box = document.getElementById('for-grade');
  const g = myGrade(), age = myAge();
  const only = h('input', { type: 'checkbox', id: 'only-mine', checked: onlyMine(), disabled: !age, onchange: (e) => { store(ONLY_KEY, e.target.checked ? '1' : '0'); page = 1; run(); showHome(); } });
  clear(box).append(
    me?.age ? h('span', {}, `Books for `, h('strong', {}, `${ordinal(+g)} grade`), ` (rated up to ${age}+) come first.`)
      : h('div', { class: 'field', style: 'margin:0' }, h('label', { for: 'mygrade' }, 'My grade'),
          h('select', { id: 'mygrade', onchange: (e) => { store(GRADE_KEY, e.target.value); drawGradeBar(); page = 1; run(); showHome(); } },
            [['', 'Choose…'], ...[6, 7, 8, 9, 10, 11, 12].map(n => [String(n), `${ordinal(n)} grade`])].map(([v, l]) => h('option', { value: v, selected: v === String(g) }, l)))),
    h('label', { for: 'only-mine', style: 'font-weight:400' }, only, ' Only show books for my grade'),
    age && !me?.age ? h('span', { class: 'small muted' }, `Books rated up to ${age}+ come first.`) : null);
}

async function run() {
  const p = new URLSearchParams(new FormData(form)); p.set('page', page);
  if (myAge()) { p.set('age', String(myAge())); if (onlyMine()) p.set('only_for_age', '1'); }
  const searching = [...new FormData(form).entries()].some(([k, v]) => k !== 'sort' && String(v).trim());
  home.hidden = searching || page > 1;
  const r = await getJson(`/api/public/search?${p}`);
  clear(results).append(r.fuzzy ? h('p', { class: 'muted' }, 'No exact matches — showing close spellings.') : null,
    myAge() && r.rows.some(forOlder) && !onlyMine() ? h('p', { class: 'small muted' }, `Books for your grade are listed first. Books marked “for older readers” are rated above ${myAge()}+.`) : null,
    r.rows.length ? r.rows.map(b => h('div', { class: 'card row', style: 'align-items:flex-start' },
      b.has_cover ? h('img', { class: 'cover', src: `/api/public/covers/${b.id}`, alt: '' }) : h('div', { class: 'cover', role: 'img', 'aria-label': 'No cover available' }, 'No cover'),
      h('div', { style: 'flex:1;min-width:0' }, h('h2', { style: 'margin-top:0' }, b.title, b.subtitle ? `: ${b.subtitle}` : ''), b.authors ? h('div', {}, `by ${b.authors}`) : null,
        h('div', { class: 'small muted' }, ageBadge(b), b.age_rating ? ' ' : '', [b.format, b.genre, b.series && `Series: ${b.series}`, b.pub_year, b.publisher].filter(Boolean).join(' · ')),
        b.reading_level && b.reading_level !== 'Not specified' ? h('div', { class: 'small' }, `Reading level: ${b.reading_level}`) : null,
        b.shelf ? h('div', { class: 'small' }, `Shelf: ${b.shelf}`) : null,
        h('div', {}, h('span', { class: `badge ${b.copies_available ? 'b-ok' : 'b-info'}` }, b.copies_available ? `${b.copies_available} of ${b.copies_total} on the shelf` : me ? 'All copies are checked out' : 'All copies are checked out — ask about a hold')),
        holdButton(b), reviewsLine(b)))) : h('p', {}, onlyMine() ? 'No books for your grade match your search. Untick “Only show books for my grade” to see all books.' : 'No books match your search.'),
    pager(r.page, r.total, r.page_size, (n) => { page = n; run(); }));
}
form.addEventListener('submit', (e) => { e.preventDefault(); page = 1; run(); });
init();

// ------------------------------------------------------------------ student accounts (only when the library turns them on)
let opts = { enabled: false }, me = null;
const bar = document.getElementById('student-bar'), mine = document.getElementById('student');
const stars = (n) => h('span', { class: 'stars', 'aria-label': `${n} out of 5 stars` }, '★'.repeat(Math.round(n)) + '☆'.repeat(5 - Math.round(n)));
const note = (kind, text) => h('div', { class: `alert ${kind}` }, text);

async function initStudent() {
  opts = await getJson('/api/student/options').catch(() => ({ enabled: false }));
  const err = new URLSearchParams(location.search).get('sso_error');
  if (err) { mine.append(note('err', err)); history.replaceState(null, '', '/catalog'); }
  if (!opts.enabled) return;
  me = await api('GET', '/api/student/me', undefined, { quiet: true }).catch(() => null);
  drawStudent(location.hash === '#me');
}

// Shared computers: after 15 minutes with nobody using the page, a signed-in student is signed out (the server
// does the same), and the page starts fresh for the next student.
const IDLE_MS = 15 * 60_000;
let lastUse = Date.now();
for (const ev of ['pointerdown', 'keydown', 'scroll', 'touchstart']) addEventListener(ev, () => { lastUse = Date.now(); }, { passive: true });
setInterval(async () => {
  if (!me || Date.now() - lastUse < IDLE_MS) return;
  await api('POST', '/api/student/logout').catch(() => {});
  me = null; store(GRADE_KEY, ''); store(ONLY_KEY, ''); form.reset();
  clear(mine).append(note('info', 'You were signed out because nobody used this computer for 15 minutes.'));
  drawStudent(); drawGradeBar(); showHome(); page = 1; run();
}, 30_000);

function drawStudent(open = false) {
  clear(bar);
  if (!me) return bar.append(h('button', { type: 'button', onclick: signInForm }, 'Student sign-in'));
  bar.append(h('span', { class: 'muted' }, `Hi, ${me.first_name}! `), h('button', { type: 'button', onclick: () => { clear(mine).append(myBooks()); mine.scrollIntoView(); } }, 'My books'), ' ',
    h('button', { type: 'button', onclick: async () => { await api('POST', '/api/student/logout'); me = null; store(GRADE_KEY, ''); store(ONLY_KEY, ''); clear(mine); drawStudent(); drawGradeBar(); showHome(); run(); } }, 'Sign out'));
  if (open) clear(mine).append(myBooks());
}

function signInForm() {
  const out = h('div');
  const form = h('form', { class: 'card', onsubmit: async (e) => {
    e.preventDefault(); clear(out);
    try {
      await api('POST', '/api/student/login', { username: form.username.value, password: form.password.value });
      me = await api('GET', '/api/student/me'); drawStudent(true); drawGradeBar(); showHome(); run();
    } catch (x) { out.append(note('err', x.message)); }
  } }, h('h2', { style: 'margin-top:0' }, 'Student sign-in'),
    h('div', { class: 'row' },
      h('div', { class: 'field' }, h('label', { for: 'username' }, 'Username'), h('input', { id: 'username', name: 'username', required: true, autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false' })),
      h('div', { class: 'field' }, h('label', { for: 'password' }, 'Password'), h('input', { id: 'password', name: 'password', type: 'password', required: true, autocomplete: 'current-password' })),
      h('button', { class: 'primary', type: 'submit' }, 'Sign in')),
    opts.google ? h('p', {}, h('a', { class: 'btn', href: '/auth/google/start?for=student' }, 'Sign in with your school Google account')) : null,
    h('p', { class: 'small muted' }, 'Your username and first password are on your library card. Forgot your password? Ask the librarian for a new card.'), out);
  clear(mine).append(form);
  form.username.focus();
}

/** Signed in: change the password (e.g. from the one printed on the card to one the student picks). */
function passwordForm(box) {
  box.querySelector('form.pw')?.remove();
  const out = h('div');
  const form = h('form', { class: 'pw', style: 'margin-top:8px', onsubmit: async (e) => {
    e.preventDefault(); clear(out);
    if (form.next.value !== form.again.value) return out.append(note('warn', 'The two new passwords don’t match.'));
    try {
      await api('POST', '/api/student/password', { current: form.current.value, next: form.next.value });
      form.replaceWith(note('ok', 'Your password is changed. Use your new password next time you sign in.'));
    } catch (x) { out.append(note('err', x.message)); }
  } },
    h('div', { class: 'row' },
      h('div', { class: 'field' }, h('label', { for: 'pw-current' }, 'Current password'), h('input', { id: 'pw-current', name: 'current', type: 'password', required: true, autocomplete: 'current-password' })),
      h('div', { class: 'field' }, h('label', { for: 'pw-next' }, 'New password (at least 6 characters)'), h('input', { id: 'pw-next', name: 'next', type: 'password', required: true, minlength: 6, autocomplete: 'new-password' })),
      h('div', { class: 'field' }, h('label', { for: 'pw-again' }, 'New password again'), h('input', { id: 'pw-again', name: 'again', type: 'password', required: true, minlength: 6, autocomplete: 'new-password' })),
      h('button', { class: 'primary', type: 'submit' }, 'Change password')), out);
  box.append(form);
  form.current.focus();
}

function myBooks() {
  const box = h('div', { class: 'card' });
  const due = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  box.append(h('h2', { style: 'margin-top:0' }, 'My books'),
    me.loans.length ? h('ul', {}, me.loans.map(l => h('li', {}, h('strong', {}, l.title), ` — due ${due(l.due_date)}`, l.overdue ? h('span', { class: 'badge b-err', style: 'margin-left:6px' }, 'Overdue') : null)))
      : h('p', { class: 'muted' }, 'You don’t have any books checked out.'),
    h('h3', {}, `My holds (${me.holds.length} of ${me.max_holds})`),
    me.holds.length ? h('ul', {}, me.holds.map(x => h('li', {}, h('strong', {}, x.title), ' — ',
      x.status === 'ready' ? h('span', { class: 'badge b-ok' }, `Ready! Pick it up by ${due(x.pickup_deadline)}`) : `waiting (number ${x.position} in line)`, ' ',
      h('button', { type: 'button', onclick: async () => { await api('POST', `/api/student/holds/${x.id}/cancel`); me = await api('GET', '/api/student/me'); drawStudent(true); } }, 'Cancel'))))
      : h('p', { class: 'muted' }, 'No holds. Search for a book that’s checked out to get in line for it.'),
    h('h3', {}, 'Books I’ve read'),
    me.history.length ? h('ul', { class: 'history' }, me.history.map(x => h('li', {}, h('strong', {}, x.title), x.authors ? ` by ${x.authors}` : '', ' ',
      me.reviews_enabled ? (x.my_rating ? h('span', {}, stars(x.my_rating), h('span', { class: 'small muted' }, x.my_review_status === 'approved' ? ' (shown in the catalog)' : x.my_review_status === 'pending' ? ' (waiting for the librarian)' : ' (not approved)'), ' ',
        h('button', { type: 'button', onclick: (e) => reviewForm(e.target.closest('li'), x) }, 'Edit'))
        : h('button', { type: 'button', onclick: (e) => reviewForm(e.target.closest('li'), x) }, 'Rate this book')) : null)))
      : h('p', { class: 'muted' }, 'Books you borrow will show up here.'),
    h('p', { style: 'margin-top:16px' }, h('button', { type: 'button', onclick: () => passwordForm(box) }, 'Change my password')));
  return box;
}

function reviewForm(li, book) {
  li.querySelector('form')?.remove();
  let rating = book.my_rating ?? 0;
  const out = h('div');
  const picker = h('div', { role: 'radiogroup', 'aria-label': 'Stars', class: 'star-picker' });
  const draw = () => clear(picker).append(...[1, 2, 3, 4, 5].map(n => h('button', { type: 'button', role: 'radio', 'aria-checked': String(n === rating), 'aria-label': `${n} star${n > 1 ? 's' : ''}`,
    class: n <= rating ? 'on' : '', onclick: () => { rating = n; draw(); } }, n <= rating ? '★' : '☆')));
  draw();
  const text = h('textarea', { name: 'body', maxlength: 1000, placeholder: 'What did you think? (optional — don’t give away the ending!)' });
  const form = h('form', { class: 'card', style: 'margin-top:8px', onsubmit: async (e) => {
    e.preventDefault(); clear(out);
    if (!rating) return out.append(note('warn', 'Choose 1 to 5 stars.'));
    try { await api('PUT', `/api/student/reviews/${book.edition_id}`, { rating, body: text.value }); me = await api('GET', '/api/student/me'); drawStudent(true); }
    catch (x) { out.append(note('err', x.message)); }
  } }, picker, text, h('p', { class: 'small muted' }, 'The librarian reads every review before it appears. Your name is never shown — only your grade.'),
    h('div', { class: 'row' }, h('button', { class: 'primary', type: 'submit' }, 'Send'), h('button', { type: 'button', onclick: () => form.remove() }, 'Cancel')), out);
  li.append(form);
}

function holdButton(b) {
  if (!me || b.copies_available) return null;
  const out = h('span');
  const btn = h('button', { type: 'button', style: 'margin-top:6px', onclick: async () => {
    btn.disabled = true;
    try { const r = await api('POST', '/api/student/holds', { edition_id: b.id }); clear(out).append(note('ok', `You’re number ${r.position} in line. We’ll hold it for you when it comes back.`)); me = await api('GET', '/api/student/me'); }
    catch (x) { clear(out).append(note('warn', x.message)); btn.disabled = false; }
  } }, 'Place a hold');
  return h('div', {}, btn, out);
}

function reviewsLine(b) {
  if (!b.review_count) return null;
  const more = h('div');
  return h('div', { class: 'small', style: 'margin-top:6px' }, stars(b.review_avg), ` ${b.review_avg} · `,
    h('button', { type: 'button', class: 'linkish', onclick: async (e) => {
      e.target.remove();
      const r = await getJson(`/api/public/editions/${b.id}/reviews`);
      more.append(...r.reviews.map(x => h('blockquote', { class: 'review' }, stars(x.rating), x.body ? h('p', {}, x.body) : null, h('footer', { class: 'muted' }, `— ${x.who}`))));
    } }, `Read ${b.review_count} student review${b.review_count > 1 ? 's' : ''}`), more);
}
