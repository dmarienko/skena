// - run: npx esbuild src/extension/llm-adapters/harness.ts --bundle --format=esm --platform=node --packages=external --alias:vscode=./tests/fixtures/vscode-stub.mjs --outfile=tests/.build/harness.mjs --log-level=error && node --test tests/harness-stop.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HarnessAdapter } from './.build/harness.mjs';
import { testConfig } from './fixtures/vscode-stub.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
testConfig.harnessPath = path.join(here, 'fixtures', 'fake-claude.mjs');

// - a workspace the harness accepts: it needs .vscode/skena-mcp.js to exist
function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skena-harness-'));
  fs.mkdirSync(path.join(dir, '.vscode'));
  fs.writeFileSync(path.join(dir, '.vscode', 'skena-mcp.js'), '');
  return dir;
}
function recorder() {
  const r = { text: '', done: 0, errors: [], tools: [] };
  r.cb = { onText: t => { r.text += t; }, onDone: () => { r.done++; }, onError: e => { r.errors.push(e); }, onToolEvent: e => { r.tools.push(e); } };
  return r;
}
const until = async (ok, ms) => { const end = Date.now() + ms; while (!ok()) { if (Date.now() > end) return false; await new Promise(r => setTimeout(r, 20)); } return true; };
const send = (h, ws, canvas, text, r) => h.chat('system', [{ role: 'user', content: text }], [], r.cb, { canvasPath: path.join(ws, canvas), workspaceDir: ws });

test('Stop during a long tool call ends the turn in claude, and the next message is answered at once', async () => {
  const ws = workspace();
  process.env.FAKE_LOG = path.join(ws, 'fake.log');
  const h = new HarnessAdapter();
  try {
    const first = recorder();
    await send(h, ws, 'a.canvas', 'LONG run', first);
    assert.ok(await until(() => first.tools.length > 0, 5000), 'the tool call started');
    h.abort(path.join(ws, 'a.canvas'));
    const second = recorder();
    await send(h, ws, 'a.canvas', 'hi', second);
    assert.ok(await until(() => second.done > 0, 3000), 'the next message got an answer');
    assert.equal(second.text, 'HELLO');
    assert.deepEqual(second.errors, []);
    assert.equal(first.done, 1);
    assert.deepEqual(first.errors, []);
    assert.match(fs.readFileSync(process.env.FAKE_LOG, 'utf8'), /"subtype":"interrupt"/);
  } finally { h.disposeAll(); }
});

test('Stop on one canvas leaves the turn on another canvas running', async () => {
  const ws = workspace();
  process.env.FAKE_LOG = path.join(ws, 'fake.log');
  const h = new HarnessAdapter();
  try {
    const a = recorder(), b = recorder();
    await send(h, ws, 'a.canvas', 'LONG a', a);
    await send(h, ws, 'b.canvas', 'LONG b', b);
    assert.ok(await until(() => a.tools.length > 0 && b.tools.length > 0, 5000));
    h.abort(path.join(ws, 'a.canvas'));
    await new Promise(r => setTimeout(r, 300));
    assert.equal(a.done, 1);
    assert.equal(b.done, 0, 'the other canvas is still working');
    assert.equal(fs.readFileSync(process.env.FAKE_LOG, 'utf8').match(/"subtype":"interrupt"/g)?.length, 1);
  } finally { h.disposeAll(); }
});
