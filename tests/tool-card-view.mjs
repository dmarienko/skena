// tests/tool-card-view.mjs
// - run: npx esbuild src/webview/canvas/chat/toolCardView.ts --bundle --format=esm --outfile=tests/.build/toolCardView.mjs && node --test tests/tool-card-view.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { toolCardView } from './.build/toolCardView.mjs';

test('Edit → basename title, result shown', () => {
  const v = toolCardView('Edit', { file_path: '/home/u/proj/src/app.ts' });
  assert.equal(v.title, 'Edit app.ts');
  assert.equal(v.hidden, false);
  assert.equal(v.showResult, true);
});

test('Write and MultiEdit behave like Edit', () => {
  assert.equal(toolCardView('Write', { file_path: '/a/b.py' }).title, 'Edit b.py');
  assert.equal(toolCardView('MultiEdit', { file_path: '/a/c.md' }).title, 'Edit c.md');
});

test('Bash → truncated command', () => {
  const v = toolCardView('Bash', { command: 'git status --porcelain' });
  assert.equal(v.title, 'Bash: git status --porcelain');
  const long = toolCardView('Bash', { command: 'x'.repeat(80) });
  assert.ok(long.title.length <= 6 + 60 + 1, 'command truncated to ~60');
  assert.ok(long.title.endsWith('…'));
});

test('Read → hidden', () => {
  assert.equal(toolCardView('Read', { file_path: '/a/b' }).hidden, true);
});

test('TodoWrite → todo kind with items, result hidden', () => {
  const v = toolCardView('TodoWrite', { todos: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'pending' }] });
  assert.equal(v.kind, 'todo');
  assert.equal(v.showResult, false);
  assert.deepEqual(v.todos, [{ text: 'a', status: 'completed' }, { text: 'b', status: 'pending' }]);
});

test('mcp__skena__canvas_add_node → friendly canvas label', () => {
  assert.equal(toolCardView('mcp__skena__canvas_add_node', {}).title, 'canvas: add node');
});

test('unknown tool → raw name', () => {
  assert.equal(toolCardView('Grep', { pattern: 'x' }).title, 'Grep');
});

import { turnRows } from './.build/toolCardView.mjs';

const call = (id, name, input = {}, status = 'ok') => ({ kind: 'tool', id, name, input, status });

test('calls in a row to the same tool are one row with a count; one call stays as it is', () => {
  const rows = turnRows([
    call('a', 'mcp__skena__canvas_read', { ref: 'N1' }), call('b', 'mcp__skena__canvas_read', { ref: 'N2' }), call('c', 'mcp__skena__canvas_read', { ref: 'N3' }),
    call('d', 'ToolSearch'),
    { kind: 'text', role: 'assistant', content: 'x' },
    call('e', 'Bash', { command: 'ls' }), call('f', 'Bash', { command: 'cat a' }),
  ]);
  assert.deepEqual(rows.map(r => (r.kind === 'run' ? `${r.title} x${r.calls.length}` : r.item.kind === 'tool' ? r.item.name : r.item.kind)), ['canvas: read x3', 'ToolSearch', 'text', 'Bash x2']);
  assert.deepEqual(rows[0].calls.map(c => c.input.ref), ['N1', 'N2', 'N3']);
});

test('a canvas call names the node it is about', () => {
  assert.equal(toolCardView('mcp__skena__canvas_read', { ref: 'E5' }).title, 'canvas: read E5');
});

test("a run is running while one of its calls runs, failed if one failed; a hidden Read does not end it", () => {
  const [r] = turnRows([call('a', 'Bash', { command: 'ls' }), call('r', 'Read', { file_path: '/x' }), call('b', 'Bash', { command: 'pwd' }, 'running')]);
  assert.equal(r.kind, 'run');
  assert.equal(r.status, 'running');
  assert.equal(r.calls.length, 2);
  assert.equal(turnRows([call('a', 'Bash', {}, 'ok'), call('b', 'Bash', {}, 'error')])[0].status, 'error');
});
