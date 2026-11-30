import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import os from 'os';
import type { AddressInfo } from 'net';
import { openDb, migrate } from '../../src/db/database.js';
import { createApp } from '../../src/app.js';

const db = openDb(':memory:');
migrate(db);
const server = http.createServer(createApp(db)).listen(0, '0.0.0.0');
await new Promise(r => server.once('listening', r));
const port = (server.address() as AddressInfo).port;
after(() => server.close());
const post = (base: string, body: unknown) => fetch(`${base}/api/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'library-app' }, body: JSON.stringify(body) });
const good = { display_name: 'First Admin', username: 'firstadmin', password: 'first-admin-pass', password_again: 'first-admin-pass' };

test('first-run setup is refused from other computers on the network', async (t) => {
  const lan = Object.values(os.networkInterfaces()).flat().find(i => i && i.family === 'IPv4' && !i.internal);
  if (!lan) return t.skip('no LAN interface in this environment');
  const base = `http://${lan.address}:${port}`;
  const g = await fetch(`${base}/api/setup`);
  // Either the network guard refuses a non-private address outright, or setup reports it is not on the host.
  if (g.headers.get('content-type')?.includes('json')) assert.equal((await g.json()).on_host, false); else assert.equal(g.status, 403);
  assert.equal((await post(base, good)).status, 403);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM staff_accounts').get() as any).n, 0);
});

test('first-run setup on the host creates one administrator, signs in, and cannot be repeated', async () => {
  const base = `http://127.0.0.1:${port}`;
  assert.deepEqual(await (await fetch(`${base}/api/setup`)).json(), { needs_setup: true, on_host: true });
  assert.equal((await post(base, { ...good, password_again: 'different-pass' })).status, 400);
  assert.equal((await post(base, { ...good, password: 'short', password_again: 'short' })).status, 400);
  const r = await post(base, good);
  assert.equal(r.status, 200);
  const me = await (await fetch(`${base}/api/auth/me`, { headers: { Cookie: r.headers.get('set-cookie')!.split(';')[0] } })).json();
  assert.equal(me.user.role, 'Administrator'); assert.equal(me.user.must_change_pw, false);
  assert.equal((await post(base, { ...good, username: 'second' })).status, 409);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM staff_accounts').get() as any).n, 1);
});
