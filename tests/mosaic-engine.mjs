// - run: npx esbuild src/shared/layoutEngine.ts --bundle --format=esm --platform=node --outfile=tests/.build/layoutEngineM.mjs --log-level=error && node --test tests/mosaic-engine.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { layoutSection, reflowSection, keepRowOf, markKeepRowOnLoad } from './.build/layoutEngineM.mjs';

const nodes = [
  { id: 'E1', type: 'code', x: 0, y: 0, w: 766, h: 216, outputNodeId: 'O1' },
  { id: 'O1', type: 'cell', x: 790, y: 480, w: 766, h: 696 },
  { id: 'E2', type: 'code', x: 0, y: 240, w: 766, h: 216 },
];

test('on a mosaic canvas the engine lays the section out by rule A', () => {
  const p = layoutSection(nodes, { mosaic: true });
  assert.deepEqual(p.O1, { x: 790, y: 0, w: 766, h: 696 });
  assert.deepEqual(p.E2, { x: 0, y: 720, w: 766, h: 216 });
  assert.deepEqual(reflowSection(nodes, { mosaic: true }), p);
});

test('on a mosaic canvas a cell level with its source in the next column is held there, and stays held on load', () => {
  const nodes = [
    { id: 'E1', type: 'code', x: 0, y: 0, w: 766, h: 216 },
    { id: 'F', type: 'text', x: 790, y: 0, w: 766, h: 216 },
  ];
  const edge = { id: 'e', fromNode: 'E1', fromSide: 'right', toNode: 'F', toSide: 'left' };
  assert.equal(keepRowOf(nodes, [], edge, true), true);
  const shaped = nodes.map(n => ({ id: n.id, type: n.type, x: n.x, y: n.y, width: n.w, height: n.h }));
  assert.equal(markKeepRowOnLoad(shaped, [{ id: 's', y: 0, createdAt: 1 }], [{ ...edge, keepRow: true }], true)[0].keepRow, true);
});
