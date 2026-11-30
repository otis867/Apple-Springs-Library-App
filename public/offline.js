// Limited offline queue for returns and inventory scans. Items keep a unique transaction ID so that
// retries can never be applied twice; nothing is shown as confirmed until the host says so.
import { api, h, clear, badge, fmtTime, OfflineError, ApiError } from './lib.js';

const KEY = 'asl-offline-queue-v1';
const load = () => { try { return JSON.parse(localStorage.getItem(KEY) ?? '[]'); } catch { return []; } };
const save = (q) => { try { localStorage.setItem(KEY, JSON.stringify(q)); } catch { alert('This browser cannot store offline transactions. Write the copy IDs down and process them when the network returns.'); } };
const listeners = new Set();
const changed = () => { listeners.forEach(fn => fn()); renderIndicator(); };
let syncing = false;

function renderIndicator() {
  const el = document.getElementById('net');
  if (!el) return;
  const pending = load().filter(i => i.status === 'pending').length;
  const conflicts = load().filter(i => i.status === 'conflict').length;
  clear(el).append(pending || conflicts ? h('a', { href: '#/return', class: `badge ${conflicts ? 'b-err' : 'b-warn'}`, style: 'padding:6px 12px;font-size:.9rem' },
    `${pending} pending synchronization${conflicts ? ` · ${conflicts} conflict(s)` : ''}`) : '');
}

export const offlineQueue = {
  items: () => load().filter(i => i.status !== 'confirmed'),
  add(kind, url, body, label) {
    const q = load();
    q.push({ id: body.client_txn_id, kind, url, body, label, status: 'pending', at: new Date().toISOString() });
    save(q); changed();
  },
  async sync() {
    if (syncing) return; syncing = true;
    try {
      for (const item of load().filter(i => i.status === 'pending')) {
        let status = 'pending', message = '';
        try { await api('POST', item.url, item.body, { quiet: true }); status = 'confirmed'; message = 'Confirmed by host'; }
        catch (e) {
          if (e instanceof OfflineError) break;
          if (e instanceof ApiError && e.code === 'signed_out') break;  // sign in again, then retry
          status = 'conflict'; message = `${e.message} ${e.action ?? ''}`;
        }
        const q = load(); const it = q.find(x => x.id === item.id);
        if (it) { it.status = status; it.message = message; it.synced_at = new Date().toISOString(); save(q); }
      }
      // Drop confirmed items after a day
      save(load().filter(i => i.status !== 'confirmed' || Date.now() - new Date(i.synced_at) < 86400000));
    } finally { syncing = false; changed(); }
  },
  dismiss(id) { save(load().filter(i => i.id !== id)); changed(); },
  panel() {
    const box = h('div');
    const draw = () => {
      const items = load();
      clear(box).append(items.length ? h('div', { class: 'card' }, h('h2', {}, 'Transactions saved on this computer'),
        h('p', { class: 'small' }, 'Pending items are NOT confirmed until the host accepts them. Conflicts were refused by the host and are listed for staff review under Sync conflicts.'),
        h('button', { onclick: () => offlineQueue.sync() }, 'Retry now'),
        h('ul', {}, items.map(i => h('li', {}, badge(i.status), ` ${i.label} — saved ${fmtTime(i.at)} ${i.message ? '— ' + i.message : ''} `,
          i.status !== 'pending' ? h('button', { onclick: () => offlineQueue.dismiss(i.id) }, 'Dismiss') : null)))) : '');
    };
    listeners.add(draw); draw();
    return box;
  },
  renderIndicator,
};
window.addEventListener('online', () => offlineQueue.sync());
setInterval(() => { if (load().some(i => i.status === 'pending')) offlineQueue.sync(); }, 30000);
