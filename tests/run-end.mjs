// - run: npx esbuild src/shared/runEnd.ts --bundle --format=esm --platform=node --outfile=tests/.build/runEnd.mjs && node --test tests/run-end.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { markRunEnd, dropOutput } from './.build/runEnd.mjs';

test('a run that ends after its running mark: status, end time, and how long it took', () => {
  const cell = { lastStatus: 'running', lastRun: 1_000 };
  markRunEnd(cell, 'ok', 8_300);
  assert.deepEqual(cell, { lastStatus: 'ok', lastRun: 8_300, lastTook: 7_300 });
});

test('a run that ends with no running mark on the cell has no duration, and an old one is dropped', () => {
  const cell = { lastStatus: 'ok', lastRun: 1_000, lastTook: 500 };
  markRunEnd(cell, 'error', 9_000);
  assert.deepEqual(cell, { lastStatus: 'error', lastRun: 9_000 });
});

// - a code cell E1 with the output O1 an earlier run left, linked both ways (outputNodeId and an edge)
const withOutput = () => ({
  nodes: [
    { id: 'E1', type: 'code', x: 0, y: 0, width: 700, height: 300, code: 'x = 1', outputNodeId: 'O1' },
    { id: 'O1', type: 'cell', x: 800, y: 0, width: 480, height: 320, format: 'markdown', content: 'NameError' },
    { id: 'N1', type: 'text', x: 0, y: 1000, width: 400, height: 200, text: 'note' },
  ],
  edges: [
    { id: 'e-O1', fromNode: 'E1', fromSide: 'right', toNode: 'O1', toSide: 'left' },
    { id: 'e-N1', fromNode: 'E1', fromSide: 'bottom', toNode: 'N1', toSide: 'top' },
  ],
});

test('a run that shows nothing removes the output an earlier run left: the node, its edge and the link', () => {
  const c = withOutput();
  assert.equal(dropOutput(c, c.nodes[0]), 'O1');
  assert.deepEqual(c.nodes.map(n => n.id), ['E1', 'N1']);
  assert.deepEqual(c.edges.map(e => e.id), ['e-N1']);
  assert.equal('outputNodeId' in c.nodes[0], false);
});

test('a cell with no output of its own: nothing is removed', () => {
  const c = withOutput();
  // - a copy made by an older paste names E1's output without an edge to it: it is not the copy's to remove
  c.nodes.push({ id: 'E2', type: 'code', x: 0, y: 400, width: 700, height: 300, code: 'y = 2', outputNodeId: 'O1' });
  assert.equal(dropOutput(c, c.nodes[3]), null);
  const bare = withOutput();
  bare.nodes[0] = { ...bare.nodes[0], outputNodeId: undefined };
  bare.edges = bare.edges.filter(e => e.toNode !== 'O1');
  assert.equal(dropOutput(bare, bare.nodes[0]), null);
  assert.equal(c.nodes.length, 4);
  assert.equal(bare.nodes.length, 3);
});

test('the removed output leaves the fold list of a folded section', () => {
  const c = { ...withOutput(), metadata: { sections: [{ id: 's1', y: -100, createdAt: 1, folded: ['E1', 'O1', 'N1'] }] } };
  dropOutput(c, c.nodes[0]);
  assert.deepEqual(c.metadata.sections[0].folded, ['E1', 'N1']);
});

test('in a section the output column closes up: the next output comes up to its own cell\'s row', () => {
  // - O1 was tall, so E2's output O2 waited under it
  const c = {
    nodes: [
      { id: 'E1', type: 'code', x: 0, y: 0, width: 700, height: 300, outputNodeId: 'O1' },
      { id: 'O1', type: 'cell', x: 800, y: 0, width: 480, height: 900 },
      { id: 'E2', type: 'code', x: 0, y: 400, width: 700, height: 300, outputNodeId: 'O2' },
      { id: 'O2', type: 'cell', x: 800, y: 1000, width: 480, height: 300 },
    ],
    edges: [{ id: 'e-O1', fromNode: 'E1', toNode: 'O1' }, { id: 'e-O2', fromNode: 'E2', toNode: 'O2' }, { id: 'a', fromNode: 'E1', toNode: 'E2' }],
    metadata: { sections: [{ id: 's1', y: -100, createdAt: 1 }] },
  };
  dropOutput(c, c.nodes[0]);
  assert.deepEqual(c.nodes.map(n => `${n.id}@${n.x},${n.y}`), ['E1@0,0', 'E2@0,400', 'O2@800,400']);
});
