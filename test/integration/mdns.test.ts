import { test } from 'node:test';
import assert from 'node:assert/strict';
import multicastDns from 'multicast-dns';
import { startNameAnnouncer, mdnsReply } from '../../src/services/mdns.js';
import { libraryHostName } from '../../src/services/connect.js';

test('friendly name: tidy default, safe custom names', () => {
  const old = process.env.LIBRARY_HOSTNAME;
  delete process.env.LIBRARY_HOSTNAME; assert.equal(libraryHostName(), 'applesprings-library.local');
  process.env.LIBRARY_HOSTNAME = 'Elementary Library!.local'; assert.equal(libraryHostName(), 'elementarylibrary.local');
  process.env.LIBRARY_HOSTNAME = '--'; assert.equal(libraryHostName(), 'applesprings-library.local');
  if (old === undefined) delete process.env.LIBRARY_HOSTNAME; else process.env.LIBRARY_HOSTNAME = old;
});

test('the library computer answers when a phone asks for applesprings-library.local', async (t) => {
  process.env.LIBRARY_LAN_ADDRESSES = '192.168.1.50';
  const a = startNameAnnouncer(() => {});
  assert.ok(a);
  const client = multicastDns({ reuseAddr: true, loopback: true });
  try {
    const ip = await new Promise<string | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), 4000);
      client.on('response', (r: any) => {
        const ans = r.answers?.find((x: any) => x.name === 'applesprings-library.local' && x.type === 'A');
        if (ans) { clearTimeout(timer); resolve(ans.data); }
      });
      client.query({ questions: [{ name: 'applesprings-library.local', type: 'A' }] });
    });
    if (ip === null) { t.skip('multicast is not available on this test machine'); return; }
    assert.equal(ip, '192.168.1.50');
  } finally { client.destroy(); a!.stop(); delete process.env.LIBRARY_LAN_ADDRESSES; }
});

const NAME = 'applesprings-library.local';

test('only IPv4 (A) answers — never an NSEC “no IPv6” record, which made Windows think the name didn’t exist (0.34.2)', () => {
  const r = mdnsReply([{ name: NAME, type: 'A' }], NAME, ['192.168.1.50'])!;
  assert.deepEqual(r, { answers: [{ name: NAME, type: 'A', ttl: 120, flush: true, data: '192.168.1.50' }] });
  assert.ok(!JSON.stringify(r).includes('NSEC'));
  assert.equal(mdnsReply([{ name: NAME, type: 'AAAA' }], NAME, ['192.168.1.50']), null, 'IPv6 questions: no reply at all (as in 0.34.1, which worked on Windows)');
  assert.equal(mdnsReply([{ name: NAME, type: 'A' }, { name: NAME, type: 'AAAA' }], NAME, ['192.168.1.50', '10.0.0.5'])!.answers.length, 2);
  assert.equal(mdnsReply([{ name: 'printer.local', type: 'A' }], NAME, ['192.168.1.50']), null, 'other names: not ours');
  assert.equal(mdnsReply([{ name: NAME.toUpperCase(), type: 'A' }], NAME, ['192.168.1.50'])!.answers.length, 1, 'names are not case-sensitive');
});

test('live: the announcer never sends NSEC, even when asked for IPv6', async (t) => {
  process.env.LIBRARY_LAN_ADDRESSES = '192.168.1.50';
  const a = startNameAnnouncer(() => {});
  assert.ok(a);
  const client = multicastDns({ reuseAddr: true, loopback: true });
  const seen: any[] = [];
  try {
    client.on('response', (r: any) => seen.push(...(r.answers ?? []), ...(r.additionals ?? [])));
    client.query({ questions: [{ name: NAME, type: 'AAAA' }] });
    client.query({ questions: [{ name: NAME, type: 'A' }] });
    await new Promise(r => setTimeout(r, 1500));
    const ours = seen.filter(x => x.name === NAME);
    if (!ours.length) { t.skip('multicast is not available on this test machine'); return; }
    assert.ok(ours.every(x => x.type === 'A'), `only A records: ${ours.map(x => x.type).join(',')}`);
  } finally { client.destroy(); a!.stop(); delete process.env.LIBRARY_LAN_ADDRESSES; }
});
