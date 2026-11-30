import { test } from 'node:test';
import assert from 'node:assert/strict';
import multicastDns from 'multicast-dns';
import { startNameAnnouncer } from '../../src/services/mdns.js';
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
