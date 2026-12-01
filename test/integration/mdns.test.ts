import { test } from 'node:test';
import assert from 'node:assert/strict';
import multicastDns from 'multicast-dns';
import dnsPacket from 'dns-packet';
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
const roundTrip = (r: any) => dnsPacket.decode(dnsPacket.encode({ type: 'response', flags: dnsPacket.AUTHORITATIVE_ANSWER, ...r })) as any;

test('iPhones get an immediate “no IPv6 address” (NSEC) instead of waiting: in reply to AAAA and alongside every A answer', () => {
  const a = roundTrip(mdnsReply([{ name: NAME, type: 'A' }], NAME, ['192.168.1.50'])!);
  assert.deepEqual(a.answers.map((x: any) => [x.type, x.data]), [['A', '192.168.1.50']]);
  assert.equal(a.additionals[0].type, 'NSEC');
  assert.deepEqual(a.additionals[0].data.rrtypes, ['A'], 'only an A record exists — no AAAA to wait for');
  const aaaa = roundTrip(mdnsReply([{ name: NAME, type: 'AAAA' }], NAME, ['192.168.1.50'])!);
  assert.equal(aaaa.answers[0].type, 'NSEC', 'AAAA question: answered right away');
  assert.equal(aaaa.answers[0].flush, true);
  assert.deepEqual(aaaa.additionals.map((x: any) => [x.type, x.data]), [['A', '192.168.1.50']]);
  const both = mdnsReply([{ name: NAME, type: 'A' }, { name: NAME, type: 'AAAA' }], NAME, ['192.168.1.50', '10.0.0.5'])!;
  assert.equal(both.answers.length, 2);
  assert.equal(mdnsReply([{ name: 'printer.local', type: 'A' }], NAME, ['192.168.1.50']), null, 'other names: not ours');
  assert.equal(mdnsReply([{ name: NAME.toUpperCase(), type: 'A' }], NAME, ['192.168.1.50'])!.answers.length, 1, 'names are not case-sensitive');
});

test('live: the library computer answers an iPhone’s IPv6 (AAAA) question at once', async (t) => {
  process.env.LIBRARY_LAN_ADDRESSES = '192.168.1.50';
  const a = startNameAnnouncer(() => {});
  assert.ok(a);
  const client = multicastDns({ reuseAddr: true, loopback: true });
  try {
    const started = Date.now();
    const got = await new Promise<any[] | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), 4000);
      client.on('response', (r: any) => {
        const all = [...(r.answers ?? []), ...(r.additionals ?? [])];
        if (all.some((x: any) => x.name === NAME && x.type === 'NSEC')) { clearTimeout(timer); resolve(all); }
      });
      client.query({ questions: [{ name: NAME, type: 'AAAA' }] });
    });
    if (got === null) { t.skip('multicast is not available on this test machine'); return; }
    assert.ok(Date.now() - started < 1000, 'answered right away');
    assert.deepEqual(got.find((x: any) => x.type === 'NSEC').data.rrtypes, ['A']);
    assert.equal(got.find((x: any) => x.type === 'A').data, '192.168.1.50');
  } finally { client.destroy(); a!.stop(); delete process.env.LIBRARY_LAN_ADDRESSES; }
});
