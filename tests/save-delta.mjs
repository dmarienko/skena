// - run: npx esbuild src/shared/saveDelta.ts --bundle --format=esm --platform=node --outfile=tests/.build/saveDelta.mjs && node --test tests/save-delta.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { makeSaveDelta, applySaveDelta, sameNodes, onlyViewportDiffers } from './.build/saveDelta.mjs';

const big = 'x'.repeat(2_000_000);   // - an output cell's 2 MB of figure
const base = () => ({
  nodes: [
    { id: 'e1', type: 'code', code: 'a = 1', x: 0, y: 0, width: 700, height: 100, outputNodeId: 'c1', tags: ['t'] },
    { id: 'c1', type: 'cell', format: 'plotly', content: big, x: 800, y: 0, width: 900, height: 400 },
    { id: 'n1', type: 'text', text: 'note', x: 0, y: 300, width: 700, height: 300 },
  ],
  edges: [{ id: 'ed1', fromNode: 'e1', toNode: 'c1', fromSide: 'right', toSide: 'left' }],
  metadata: { sections: [{ id: 's1', y: 0, createdAt: 1 }] },
  viewport: { x: 0, y: 0, zoom: 1 },
});
const roundTrip = (b, mine) => applySaveDelta(b, makeSaveDelta(b, mine));

test('moving one node sends that node only, not the 2 MB output', () => {
  const b = base();
  const mine = { ...b, nodes: b.nodes.map(n => (n.id === 'n1' ? { ...n, y: 400 } : n)) };
  const d = makeSaveDelta(b, mine);
  assert.deepEqual(d.upsert, []);
  assert.deepEqual(d.moved, [{ id: 'n1', x: 0, y: 400, width: 700, height: 300 }]);
  assert.ok(JSON.stringify(d).length < 2_000, `${JSON.stringify(d).length} chars`);
  assert.deepEqual(roundTrip(b, mine), mine);
});

test('an unchanged node rebuilt as a new object (a reload) is not sent', () => {
  const b = base();
  const mine = { ...b, nodes: b.nodes.map(n => ({ ...n, tags: n.tags ? [...n.tags] : undefined })).map(n => { if (n.tags === undefined) delete n.tags; return n; }) };
  assert.deepEqual(makeSaveDelta(b, mine).upsert, []);
});

test('added, removed and reordered nodes, and edge, section and viewport changes, all come back', () => {
  const b = base();
  const mine = {
    nodes: [b.nodes[2], { id: 'n2', type: 'text', text: 'new', x: 0, y: 700, width: 700, height: 100 }, { ...b.nodes[0], code: 'a = 2' }],
    edges: [{ id: 'ed2', fromNode: 'n1', toNode: 'n2' }],
    metadata: { sections: [{ id: 's1', y: 0, createdAt: 1, folded: [] }] },
    viewport: { x: 10, y: 20, zoom: 0.5 },
  };
  assert.deepEqual(roundTrip(b, mine), mine);
  assert.deepEqual(makeSaveDelta(b, mine).upsert.map(n => n.id), ['n2', 'e1']);
});

test('a field removed from a node is a change', () => {
  const b = base();
  const { outputNodeId: _o, ...e1 } = b.nodes[0];
  const mine = { ...b, nodes: [e1, b.nodes[1], b.nodes[2]] };
  assert.deepEqual(makeSaveDelta(b, mine).upsert.map(n => n.id), ['e1']);
  assert.deepEqual(roundTrip(b, mine), mine);
});

test('applied to a canvas that lacks a node the order names, the delta is refused', () => {
  const b = base();
  const mine = { ...b, nodes: b.nodes.map(n => (n.id === 'n1' ? { ...n, y: 400 } : n)) };
  const other = { ...b, nodes: b.nodes.filter(n => n.id !== 'c1') };
  assert.equal(applySaveDelta(other, makeSaveDelta(b, mine)), null);
});

test('sameNodes: the same nodes in the same order, whatever objects hold them; a moved, reordered or missing node is a difference', () => {
  const b = base();
  assert.equal(sameNodes(b, { ...b, nodes: b.nodes.map(n => ({ ...n })) }), true);
  assert.equal(sameNodes(b, { ...b, nodes: b.nodes.map(n => (n.id === 'n1' ? { ...n, y: 400 } : n)) }), false);
  assert.equal(sameNodes(b, { ...b, nodes: [...b.nodes].reverse() }), false);
  assert.equal(sameNodes(b, { ...b, nodes: b.nodes.slice(1) }), false);
});

test('a node that only moved or changed size is sent as its place, not whole; applied, the delta gives the saved canvas', () => {
  const big = { id: 'c1', type: 'cell', x: 0, y: 0, width: 600, height: 300, outputs: 'x'.repeat(100000) };
  const b = { nodes: [big, { id: 'n1', type: 'text', text: 'a', x: 0, y: 400, width: 300, height: 100 }], edges: [] };
  const mine = { ...b, nodes: [{ ...big, y: 200, height: 400 }, { ...b.nodes[1], text: 'b' }] };
  const d = makeSaveDelta(b, mine);
  assert.deepEqual(d.moved, [{ id: 'c1', x: 0, y: 200, width: 600, height: 400 }]);
  assert.deepEqual(d.upsert.map(n => n.id), ['n1']);
  assert.ok(JSON.stringify(d).length < 1000, 'the big output is not sent');
  assert.deepEqual(applySaveDelta(b, d), mine);
  // - the host not holding the moved node: not the same version, refused
  assert.equal(applySaveDelta({ ...b, nodes: [b.nodes[1]] }, d), null);
});

test('onlyViewportDiffers: a pan is; a moved node, an edge or a section change is not', () => {
  const b = { nodes: [{ id: 'n1', type: 'text', text: 'a', x: 0, y: 0, width: 300, height: 100 }], edges: [{ id: 'e', fromNode: 'n1', toNode: 'n1' }], metadata: { sections: [{ id: 's', y: 0 }] }, viewport: { x: 0, y: 0, zoom: 1 } };
  assert.equal(onlyViewportDiffers({ ...b, viewport: { x: 50, y: -20, zoom: 0.5 } }, b), true);
  assert.equal(onlyViewportDiffers({ ...b, nodes: [{ ...b.nodes[0] }] }, b), true);
  assert.equal(onlyViewportDiffers({ ...b, nodes: [{ ...b.nodes[0], y: 100 }] }, b), false);
  assert.equal(onlyViewportDiffers({ ...b, edges: [] }, b), false);
  assert.equal(onlyViewportDiffers({ ...b, metadata: { sections: [{ id: 's', y: 100 }] } }, b), false);
});
