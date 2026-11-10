// - run: npm run build && node --test tests/mcp-channel.mjs
// - canvas_post_message and canvas_events against a stand-in relay (the extension's /node-message and
//   /node-events): what the MCP server sends, and how it words what comes back. Scratch canvases under /tmp.
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strict as assert } from 'node:assert';
import { test, before, after } from 'node:test';

const REPO = new URL('..', import.meta.url).pathname;
const DIR = mkdtempSync(join(tmpdir(), 'skena-channel-'));
const CANVAS = join(DIR, 'live.canvas');
writeFileSync(CANVAS, JSON.stringify({ nodes: [
  { id: 'quiz', nodeLabel: 'C1', type: 'cell', format: 'html', interactive: true, content: '<p>q</p>', x: 0, y: 0, width: 600, height: 300 },
  { id: 'page', nodeLabel: 'F1', type: 'file', file: 'lesson.html', x: 700, y: 0, width: 600, height: 300 },
  { id: 'plain', nodeLabel: 'C2', type: 'cell', format: 'html', content: '<p>out</p>', x: 0, y: 400, width: 600, height: 300 },
  { id: 'note', nodeLabel: 'N1', type: 'text', text: 'n', x: 700, y: 400, width: 600, height: 300 },
], edges: [] }));

// - the stand-in relay: records each request, answers what the test set for its route
const seen = [];
const answer = {};
let answerAfterMs = 0;
const relay = createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    const b = JSON.parse(body);
    seen.push({ url: req.url, token: req.headers['x-skena-token'], body: b });
    res.setHeader('content-type', 'application/json');
    // - a waiting read is answered later, as the extension holds it until an event comes
    setTimeout(() => res.end(JSON.stringify(answer[req.url] ?? {})), b.waitMs ? answerAfterMs : 0);
  });
});

let proc, call;
before(async () => {
  await new Promise(r => relay.listen(0, '127.0.0.1', r));
  const port = relay.address().port;
  proc = spawn('node', [join(REPO, 'dist/mcp-server.js')], { cwd: DIR, env: { ...process.env, SKENA_RUN_IPC: `${port}:tok` }, stdio: ['pipe', 'pipe', 'inherit'] });
  const pending = new Map();
  let buf = '', id = 0;
  proc.stdout.on('data', d => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      pending.get(msg.id)?.(msg); pending.delete(msg.id);
    }
  });
  const rpc = (method, params) => new Promise(res => { const n = ++id; pending.set(n, res); proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); });
  await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'probe', version: '0' } });
  call = async (name, args) => (await rpc('tools/call', { name, arguments: args })).result.content[0].text;
});
after(() => { proc?.kill(); relay.close(); });

test('canvas_post_message sends the node\'s id and the data to the relay, and says whether the page gets it now or when the canvas opens', async () => {
  answer['/node-message'] = { state: 'queued' };
  const out = await call('canvas_post_message', { canvasPath: CANVAS, ref: 'C1', data: { slide: 3, highlight: 'eq-2' } });
  assert.match(out, /^Queued for C1: the canvas is not open/);
  const last = seen.at(-1);
  assert.deepEqual([last.url, last.token, last.body], ['/node-message', 'tok', { canvasPath: CANVAS, nodeId: 'quiz', data: { slide: 3, highlight: 'eq-2' } }]);
  answer['/node-message'] = { state: 'delivered' };
  assert.match(await call('canvas_post_message', { canvasPath: CANVAS, ref: 'F1', data: 'next' }), /^Sent to F1: the canvas is open/);
  answer['/node-message'] = { error: 'data must be JSON of at most 256 KB' };
  assert.match(await call('canvas_post_message', { canvasPath: CANVAS, ref: 'C1', data: 1 }), /^Error: data must be JSON/);
});

test('a node with no live page, or no data, is refused before anything is sent', async () => {
  const before = seen.length;
  assert.match(await call('canvas_post_message', { canvasPath: CANVAS, ref: 'C2', data: 1 }), /^Nothing sent: C2 has no live page/);
  assert.match(await call('canvas_post_message', { canvasPath: CANVAS, ref: 'N1', data: 1 }), /^Nothing sent: N1 has no live page/);
  assert.match(await call('canvas_post_message', { canvasPath: CANVAS, ref: 'C1' }), /^Nothing sent: data is required/);
  assert.equal(seen.length, before);
});

test('canvas_events asks for the events after since, of one node when named, and prints one JSON line each with the next since', async () => {
  answer['/node-events'] = { last: 7, events: [
    { seq: 5, at: '2026-11-10T10:00:00.000Z', nodeId: 'quiz', label: 'C1', data: { ask: 'why 1/3?', step: 2 } },
    { seq: 7, at: '2026-11-10T10:00:05.000Z', nodeId: 'quiz', label: 'C1', data: 'pause' },
  ] };
  const out = await call('canvas_events', { canvasPath: CANVAS, since: 4, ref: 'C1' });
  assert.deepEqual(seen.at(-1).body, { canvasPath: CANVAS, since: 4, waitMs: 0, nodeId: 'quiz' });
  assert.deepEqual(out.split('\n'), [
    '2 event(s) after 4; next since: 7',
    '{"seq":5,"at":"2026-11-10T10:00:00.000Z","node":"C1","data":{"ask":"why 1/3?","step":2}}',
    '{"seq":7,"at":"2026-11-10T10:00:05.000Z","node":"C1","data":"pause"}',
  ]);
  answer['/node-events'] = { last: 7, events: [] };
  assert.equal(await call('canvas_events', { canvasPath: CANVAS, since: 7 }), '0 event(s) after 7; next since: 7');
  assert.deepEqual(seen.at(-1).body, { canvasPath: CANVAS, since: 7, waitMs: 0 });
});

test('canvas_events with wait asks the extension to hold the reply, stays open until it comes, and caps the wait at 300 s', async () => {
  answer['/node-events'] = { last: 9, events: [{ seq: 9, at: '2026-11-10T10:01:00.000Z', nodeId: 'quiz', label: 'C1', data: { ask: 'why?' } }] };
  answerAfterMs = 1500;
  const t0 = Date.now();
  const out = await call('canvas_events', { canvasPath: CANVAS, since: 8, wait: 2 });
  assert.ok(Date.now() - t0 >= 1400, `${Date.now() - t0} ms`);
  assert.deepEqual(seen.at(-1).body, { canvasPath: CANVAS, since: 8, waitMs: 2000 });
  assert.match(out, /^1 event\(s\) after 8; next since: 9\n\{"seq":9/);
  answerAfterMs = 0;
  await call('canvas_events', { canvasPath: CANVAS, since: 9, wait: 900 });
  assert.equal(seen.at(-1).body.waitMs, 300000);
});
