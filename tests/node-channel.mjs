// - run: npx esbuild src/extension/nodeChannel.ts --bundle --format=esm --platform=node --outfile=tests/.build/nodeChannel.mjs && node --test tests/node-channel.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { NodeChannel, channelData, EVENTS_KEPT, MESSAGES_WAITING, DATA_LIMIT } from './.build/nodeChannel.mjs';

test('a message for an open canvas goes out at once; for a closed one it waits, per canvas, and goes out in order when it opens', () => {
  const ch = new NodeChannel();
  const out = [];
  assert.equal(ch.post('/a.canvas', { nodeId: 'n1', data: 1 }, m => out.push(m)), 'delivered');
  assert.deepEqual(out, [{ nodeId: 'n1', data: 1 }]);
  assert.equal(ch.post('/b.canvas', { nodeId: 'n2', data: 'x' }), 'queued');
  assert.equal(ch.post('/b.canvas', { nodeId: 'n3', data: 'y' }), 'queued');
  assert.equal(ch.post('/c.canvas', { nodeId: 'n9', data: 'z' }), 'queued');
  const opened = [];
  assert.equal(ch.flush('/b.canvas', m => opened.push(m)), 2);
  assert.deepEqual(opened, [{ nodeId: 'n2', data: 'x' }, { nodeId: 'n3', data: 'y' }]);
  assert.equal(ch.flush('/b.canvas', () => assert.fail('sent twice')), 0);
});

test('only the latest messages wait, so a canvas closed for long does not hold them all', () => {
  const ch = new NodeChannel();
  for (let i = 0; i < MESSAGES_WAITING + 5; i++) ch.post('/a.canvas', { nodeId: 'n', data: i });
  const got = [];
  ch.flush('/a.canvas', m => got.push(m.data));
  assert.equal(got.length, MESSAGES_WAITING);
  assert.equal(got[0], 5);
});

test('events are numbered across canvases and read back after a number, per canvas and per node', () => {
  const ch = new NodeChannel();
  const t = new Date('2026-11-10T10:00:00Z');
  ch.record('/a.canvas', { nodeId: 'q1', label: 'C1', data: { ask: 'why?' } }, t);
  ch.record('/b.canvas', { nodeId: 'q9', data: 'b' }, t);
  ch.record('/a.canvas', { nodeId: 'q2', label: 'C2', data: { step: 3 } }, t);
  const all = ch.read('/a.canvas');
  assert.deepEqual(all.events.map(e => [e.seq, e.label, e.data]), [[1, 'C1', { ask: 'why?' }], [3, 'C2', { step: 3 }]]);
  assert.equal(all.last, 3);
  assert.equal(all.events[0].at, '2026-11-10T10:00:00.000Z');
  assert.deepEqual(ch.read('/a.canvas', 1).events.map(e => e.seq), [3]);
  assert.deepEqual(ch.read('/a.canvas', 0, 'q1').events.map(e => e.seq), [1]);
  assert.deepEqual(ch.read('/a.canvas', 3), { events: [], last: 3 });
});

test('only the latest events are kept per canvas', () => {
  const ch = new NodeChannel();
  for (let i = 0; i < EVENTS_KEPT + 3; i++) ch.record('/a.canvas', { nodeId: 'n', data: i });
  const r = ch.read('/a.canvas');
  assert.equal(r.events.length, EVENTS_KEPT);
  assert.equal(r.events[0].data, 3);
});

test('channelData: plain JSON within the limit', () => {
  assert.equal(channelData({ a: [1, 'b'] }), true);
  assert.equal(channelData('x'.repeat(DATA_LIMIT)), false);
  assert.equal(channelData(undefined), false);
  const cyclic = {}; cyclic.self = cyclic;
  assert.equal(channelData(cyclic), false);
});

test('a waiting read answers at once when there is an event, the moment a matching one comes, and with none when the wait ends', async () => {
  const ch = new NodeChannel();
  ch.record('/a.canvas', { nodeId: 'q1', data: 'old' });
  assert.deepEqual((await ch.wait('/a.canvas', 0, undefined, 5000)).events.map(e => e.data), ['old']);
  const t0 = Date.now();
  const waiting = ch.wait('/a.canvas', 1, 'q1', 5000);
  setTimeout(() => ch.record('/a.canvas', { nodeId: 'q2', data: 'other node' }), 20);
  setTimeout(() => ch.record('/b.canvas', { nodeId: 'q1', data: 'other canvas' }), 30);
  setTimeout(() => ch.record('/a.canvas', { nodeId: 'q1', data: 'asked' }), 60);
  const got = await waiting;
  assert.deepEqual(got.events.map(e => e.data), ['asked']);
  assert.ok(Date.now() - t0 < 1000, `${Date.now() - t0} ms`);
  const t1 = Date.now();
  const none = await ch.wait('/a.canvas', got.last, undefined, 120);
  assert.deepEqual(none.events, []);
  assert.ok(Date.now() - t1 >= 110, `${Date.now() - t1} ms`);
});
