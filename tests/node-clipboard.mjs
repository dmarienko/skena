// - run: npx esbuild src/extension/nodeClipboard.ts --bundle --format=esm --platform=node --outfile=tests/.build/nodeClipboard.mjs && node --test tests/node-clipboard.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { rebaseNodePaths } from './.build/nodeClipboard.mjs';

const FROM = '/w/research/dart', TO = '/w/research/review/deep';

test("a file node's relative path and a text node's relative links point at the same files from the other canvas", () => {
  const [f, t] = rebaseNodePaths([
    { id: 'f', type: 'file', file: '../../src/dart/model.py', x: 0, y: 0, width: 1, height: 1 },
    { id: 't', type: 'text', text: 'see [`fit`](../../src/dart/model.py#L305) and ![p](img/a.png) and [x](<notes/a b.md>)', x: 0, y: 0, width: 1, height: 1 },
  ], FROM, TO);
  assert.equal(f.file, '../../../src/dart/model.py');
  assert.equal(t.text, 'see [`fit`](../../../src/dart/model.py#L305) and ![p](../../dart/img/a.png) and [x](<../../dart/notes/a b.md>)');
});

test('absolute paths, URIs, anchors and the same folder are left as they are', () => {
  const nodes = [
    { id: 'f', type: 'file', file: '/abs/x.py', x: 0, y: 0, width: 1, height: 1 },
    { id: 'v', type: 'file', file: 'vault://crtx/log.md', x: 0, y: 0, width: 1, height: 1 },
    { id: 't', type: 'text', text: '[a](https://x.org/p) [b](#sec) [c](/abs/y.md) [d](~/z.md)', x: 0, y: 0, width: 1, height: 1 },
  ];
  assert.deepEqual(rebaseNodePaths(nodes, FROM, TO), nodes);
  const rel = [{ id: 'f', type: 'file', file: 'a.py', x: 0, y: 0, width: 1, height: 1 }];
  assert.equal(rebaseNodePaths(rel, FROM, FROM), rel);
});
