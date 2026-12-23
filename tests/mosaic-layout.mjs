// - run: npx esbuild src/shared/mosaicLayout.ts --bundle --format=esm --platform=node --outfile=tests/.build/mosaicLayout.mjs --log-level=error && node --test tests/mosaic-layout.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { PITCH_X, PITCH_Y, spanW, spanH, colsFor, rowsFor, nearestCols, nearestRows, colOf, rowOf, codeRowsFor, estimateCodeRows, isMosaic, mosaicSection } from './.build/mosaicLayout.mjs';

test('cell corners are 790 px across and 240 px down; n cells span n cells and n-1 gaps', () => {
  assert.equal(PITCH_X, 790);
  assert.equal(PITCH_Y, 240);
  assert.equal(spanW(1), 766);
  assert.equal(spanW(2), 1556);
  assert.equal(spanH(1), 216);
  assert.equal(spanH(2), 456);
  assert.equal(spanH(5), 1176);
});

test('a size takes the fewest cells that hold it, within a cap', () => {
  assert.equal(colsFor(700), 1);
  assert.equal(colsFor(766), 1);
  assert.equal(colsFor(767), 2);
  assert.equal(colsFor(5000, 3), 3);
  assert.equal(rowsFor(216), 1);
  assert.equal(rowsFor(217), 2);
  assert.equal(rowsFor(9000, 5), 5);
});

test('a hand resize goes to the nearest whole cells, never below one', () => {
  assert.equal(nearestCols(1000), 1);
  assert.equal(nearestCols(1300), 2);
  assert.equal(nearestCols(10), 1);
  assert.equal(nearestRows(400), 2);
  assert.equal(nearestRows(300), 1);
});

test('a code cell of 9 lines fits 1 row, 10 lines take 2, 24 lines take 3, and 5 rows is the cap', () => {
  assert.equal(estimateCodeRows(Array(9).fill('x').join('\n')), 1);
  assert.equal(estimateCodeRows(Array(10).fill('x').join('\n')), 2);
  assert.equal(estimateCodeRows(Array(23).fill('x').join('\n')), 2);
  assert.equal(estimateCodeRows(Array(24).fill('x').join('\n')), 3);
  assert.equal(estimateCodeRows(Array(200).fill('x').join('\n')), 5);
  assert.equal(codeRowsFor(201), 1);
});

test('a position maps to the nearest cell corner, never left of or above the origin', () => {
  assert.equal(colOf(800), 1);
  assert.equal(colOf(-40), 0);
  assert.equal(rowOf(500), 2);
  assert.equal(rowOf(200), 1);
});

test('only a canvas whose metadata says mosaic is one', () => {
  assert.equal(isMosaic({ metadata: { layout: 'mosaic' } }), true);
  assert.equal(isMosaic({ metadata: {} }), false);
  assert.equal(isMosaic(undefined), false);
});

const P = 790, R = 240;
const box = (id, type, c, r, cols = 1, rows = 1, extra = {}) => ({ id, type, x: c * P, y: r * R, w: spanW(cols), h: spanH(rows), ...extra });
const apply = (nodes, p) => nodes.map(n => (p[n.id] ? { ...n, ...p[n.id] } : n));
const cell = (nodes, id) => { const n = nodes.find(q => q.id === id); return [n.x / P, n.y / R, colsFor(n.w), rowsFor(n.h)]; };

test('rule A: the output sits beside its cell, and the next node starts under the taller of the two', () => {
  const nodes = [
    box('E1', 'code', 0, 0, 1, 1, { outputNodeId: 'O1' }),
    box('O1', 'cell', 1, 2, 1, 3),
    box('E2', 'code', 0, 1),
    box('N1', 'text', 0, 5),
  ];
  const after = apply(nodes, mosaicSection(nodes));
  assert.deepEqual(cell(after, 'O1'), [1, 0, 1, 3]);
  assert.deepEqual(cell(after, 'E2'), [0, 3, 1, 1]);
  assert.deepEqual(cell(after, 'N1'), [0, 4, 1, 1]);
  assert.deepEqual(mosaicSection(after), {});
});

test('a column starts right of the column to its left and that column\'s widest output', () => {
  const nodes = [
    box('E1', 'code', 0, 0, 1, 1, { outputNodeId: 'O1' }),
    box('O1', 'cell', 1, 0, 2, 1),
    box('N1', 'text', 1, 3),
  ];
  const after = apply(nodes, mosaicSection(nodes));
  assert.equal(cell(after, 'N1')[0], 3);
  // - the output narrows to one column: the column right of it moves left by one
  const narrow = after.map(n => (n.id === 'O1' ? { ...n, w: spanW(1) } : n));
  assert.equal(cell(apply(narrow, mosaicSection(narrow)), 'N1')[0], 2);
});

test('a column held by an edge starts on its source\'s row and follows it down', () => {
  const nodes = [
    box('E1', 'code', 0, 0, 1, 1, { outputNodeId: 'O1' }),
    box('O1', 'cell', 1, 0, 1, 2),
    box('E2', 'code', 0, 2),
    box('N1', 'text', 2, 0),
  ];
  const after = apply(nodes, mosaicSection(nodes, { riders: new Map([['N1', 'E2']]) }));
  assert.deepEqual(cell(after, 'N1'), [2, 2, 1, 1]);
});

test('a node added under E1 goes between E1 and E2, and E2 moves down', () => {
  const nodes = [box('E1', 'code', 0, 0), box('E2', 'code', 0, 1), { ...box('M', 'text', 0, 1), y: 230 }];
  const after = apply(nodes, mosaicSection(nodes, { moverIds: ['M'] }));
  assert.deepEqual(cell(after, 'M'), [0, 1, 1, 1]);
  assert.deepEqual(cell(after, 'E2'), [0, 2, 1, 1]);
});

test('a gap left by a delete closes: the column moves up', () => {
  const nodes = [box('E1', 'code', 0, 0), box('E3', 'code', 0, 4)];
  assert.deepEqual(cell(apply(nodes, mosaicSection(nodes)), 'E3'), [0, 1, 1, 1]);
});

test('a node dropped on a column\'s outputs starts a new column right after that column', () => {
  const nodes = [
    box('E1', 'code', 0, 0, 1, 1, { outputNodeId: 'O1' }),
    box('O1', 'cell', 1, 0),
    box('N2', 'text', 2, 0),
    box('M', 'text', 1, 0),
  ];
  const after = apply(nodes, mosaicSection(nodes, { moverIds: ['M'] }));
  assert.equal(cell(after, 'M')[0], 2);
  assert.equal(cell(after, 'N2')[0], 3);
});

test('a node dropped right of the last column starts a column right after it', () => {
  const nodes = [box('E1', 'code', 0, 0), box('M', 'text', 9, 0)];
  assert.equal(cell(apply(nodes, mosaicSection(nodes, { moverIds: ['M'] })), 'M')[0], 1);
});

test('sizes snap to whole cells: a 700 x 300 note takes 1 column and 2 rows', () => {
  const nodes = [{ id: 'N', type: 'text', x: 0, y: 0, w: 700, h: 300 }];
  assert.deepEqual(mosaicSection(nodes), { N: { x: 0, y: 0, w: 766, h: 456 } });
});
