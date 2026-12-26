// - run: npx esbuild src/shared/mosaicLayout.ts --bundle --format=esm --platform=node --outfile=tests/.build/mosaicLayout.mjs --log-level=error && node --test tests/mosaic-layout.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { PITCH_X, PITCH_Y, spanW, spanH, colsFor, rowsFor, nearestCols, nearestRows, colOf, rowOf, codeRowsFor, estimateCodeRows, isMosaic, mosaicSection, mosaicInsertAfter, mosaicSlot, mosaicOutput, mosaicStep, convertToMosaic, NODEREF_STRIP_H, startMosaic } from './.build/mosaicLayout.mjs';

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
  // - O1 has just grown to two columns; N1's column stood right of it at one
  const nodes = [
    box('E1', 'code', 0, 0, 1, 1, { outputNodeId: 'O1' }),
    box('O1', 'cell', 1, 0, 2, 1),
    box('N1', 'text', 2, 3),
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

test('the first column starts at x 0: with column 0 emptied, the next two columns move to 0 and 1', () => {
  const laid = [box('A', 'code', 0, 0), box('B', 'text', 1, 0), box('C', 'text', 2, 0)];
  const nodes = laid.filter(n => n.id !== 'A');
  const after = apply(nodes, mosaicSection(nodes));
  assert.deepEqual(cell(after, 'B'), [0, 0, 1, 1]);
  assert.deepEqual(cell(after, 'C'), [1, 0, 1, 1]);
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

test('a kernel node is in no column: it gets no patch, and the code cell under it heads column 0', () => {
  const nodes = [{ id: 'K1', type: 'kernel', x: 0, y: 0, w: 140, h: 160 }, box('E1', 'code', 0, 1)];
  assert.deepEqual(mosaicSection(nodes), {});
  const c = convertToMosaic({
    nodes: [
      { id: 'K1', type: 'kernel', x: 0, y: 0, width: 140, height: 160 },
      { id: 'E1', type: 'code', x: 0, y: 300, width: 700, height: 200, code: 'a' },
    ],
    edges: [], metadata: { sections: [{ id: 's1', y: 0, createdAt: 1 }] },
  });
  assert.deepEqual(c.nodes.map(n => [n.id, n.x, n.y, n.width, n.height]), [['K1', 0, 0, 140, 160], ['E1', 0, 0, 766, 216]]);
});

test('sizes snap to whole cells: a 700 x 300 note takes 1 column and 2 rows', () => {
  const nodes = [{ id: 'N', type: 'text', x: 0, y: 0, w: 700, h: 300 }];
  assert.deepEqual(mosaicSection(nodes), { N: { x: 0, y: 0, w: 766, h: 456 } });
});

test('under a cell: the row under the taller of the cell and its output', () => {
  const nodes = [box('E1', 'code', 0, 0, 1, 1, { outputNodeId: 'O1' }), box('O1', 'cell', 1, 0, 1, 3)];
  assert.deepEqual(mosaicInsertAfter(nodes, 'E1'), { x: 0, y: 3 * R });
});

test('above a node: its own corner, so the new node goes first on the tie', () => {
  const nodes = [box('E1', 'code', 0, 0), box('E2', 'code', 0, 3)];
  assert.deepEqual(mosaicSlot(nodes, 'E2', 'K'), { x: 0, y: 3 * R });
});

test('beside to the right: the next column\'s x on the anchor\'s row, or a new column past the anchor\'s outputs', () => {
  const withRight = [box('E1', 'code', 0, 2, 1, 1, { outputNodeId: 'O1' }), box('O1', 'cell', 1, 2), box('N1', 'text', 2, 0)];
  assert.deepEqual(mosaicSlot(withRight, 'E1', 'L'), { x: 2 * P, y: 2 * R });
  const alone = [box('E1', 'code', 0, 2, 1, 1, { outputNodeId: 'O1' }), box('O1', 'cell', 1, 2)];
  assert.deepEqual(mosaicSlot(alone, 'E1', 'L'), { x: 2 * P, y: 2 * R });
});

test('beside to the left: the previous column, or none left of the first column at the origin', () => {
  const nodes = [box('E1', 'code', 0, 0), box('N1', 'text', 2, 1)];
  assert.deepEqual(mosaicSlot(nodes, 'N1', 'H'), { x: 0, y: R });
  assert.equal(mosaicSlot(nodes, 'E1', 'H'), null);
});

test('a slot taken from an output is the slot of its code cell', () => {
  const nodes = [box('E1', 'code', 0, 0, 1, 1, { outputNodeId: 'O1' }), box('O1', 'cell', 1, 0, 1, 2), box('E2', 'code', 0, 2), box('N9', 'text', 2, 0)];
  assert.deepEqual(mosaicSlot(nodes, 'O1', 'J'), { x: 0, y: 2 * R });
  assert.deepEqual(mosaicSlot(nodes, 'O1', 'L'), { x: 2 * P, y: 0 });
  assert.deepEqual(mosaicInsertAfter(nodes, 'O1'), mosaicInsertAfter(nodes, 'E1'));
  assert.deepEqual(mosaicStep(nodes, 'O1', 'J'), mosaicStep(nodes, 'E1', 'J'));
  assert.deepEqual(mosaicStep(nodes, 'O1', 'L'), { x: 2 * P, y: 0 });
});

test('an output goes right of its column\'s widest member, on the cell\'s row', () => {
  const nodes = [box('E1', 'code', 0, 2), box('N1', 'text', 0, 3, 2, 1)];
  assert.deepEqual(mosaicOutput(nodes, 'E1'), { x: 2 * P, y: 2 * R, width: 766, height: 216 });
  assert.deepEqual(mosaicOutput(nodes, 'E1', { w: 1556, h: 456 }), { x: 2 * P, y: 2 * R, width: 1556, height: 456 });
});

test('Shift+J swaps a node with the one below it; Shift+K with the one above', () => {
  const nodes = [box('E1', 'code', 0, 0), box('E2', 'code', 0, 1), box('E3', 'code', 0, 2)];
  const down = nodes.map(n => (n.id === 'E1' ? { ...n, ...mosaicStep(nodes, 'E1', 'J') } : n));
  const after = apply(down, mosaicSection(down, { moverIds: ['E1'], draggedFrom: new Map([['E1', { x: 0, y: 0 }]]) }));
  assert.deepEqual(['E1', 'E2', 'E3'].map(id => cell(after, id)[1]), [1, 0, 2]);
  const up = nodes.map(n => (n.id === 'E3' ? { ...n, ...mosaicStep(nodes, 'E3', 'K') } : n));
  const after2 = apply(up, mosaicSection(up, { moverIds: ['E3'] }));
  assert.deepEqual(['E1', 'E2', 'E3'].map(id => cell(after2, id)[1]), [0, 2, 1]);
  assert.equal(mosaicStep(nodes, 'E3', 'J'), null);
});

const canvasOf = () => ({
  nodes: [
    { id: 'E1', type: 'code', x: 0, y: 0, width: 700, height: 200, code: 'a\nb\nc\nd\ne', outputNodeId: 'O1' },
    { id: 'O1', type: 'cell', x: 800, y: 0, width: 600, height: 300, format: 'html', content: '' },
    { id: 'N1', type: 'text', x: 0, y: 300, width: 700, height: 300, text: 'n' },
    { id: 'N2', type: 'text', x: 2000, y: 300, width: 700, height: 100, text: 'm' },
    { id: 'E2', type: 'code', x: 0, y: 2000, width: 700, height: 100, code: 'x' },
  ],
  edges: [{ id: 'e-O1', fromNode: 'E1', fromSide: 'right', toNode: 'O1', toSide: 'left' }],
  metadata: { sections: [{ id: 's1', y: 0, createdAt: 1 }, { id: 's2', y: 2000, createdAt: 2 }] },
});
const geom = (c, id) => { const n = c.nodes.find(q => q.id === id); return [n.x, n.y, n.width, n.height]; };

test('converting: rule A in each section, sizes in whole cells, sections stacked on row lines, the flag and the mosaic section spacing set', () => {
  const c = convertToMosaic(canvasOf());
  assert.equal(c.metadata.layout, 'mosaic');
  assert.equal(c.metadata.sectionSpacing, 'mosaic');
  assert.deepEqual(geom(c, 'E1'), [0, 0, 766, 216]);
  assert.deepEqual(geom(c, 'O1'), [790, 0, 766, 456]);
  assert.deepEqual(geom(c, 'N1'), [0, 480, 766, 456]);
  // - level with N1, the placed node nearest at or above it today; right of column 0 and its output
  assert.deepEqual(geom(c, 'N2'), [1580, 480, 766, 216]);
  // - s1 holds 4 rows of content (E1's two-row output, then N1's two rows)
  assert.equal(c.metadata.sections.find(s => s.id === 's2').y, 960);
  assert.deepEqual(geom(c, 'E2'), [0, 960, 766, 216]);
});

test('a converted canvas is laid out already: re-stacking it moves nothing', () => {
  const c = convertToMosaic(canvasOf());
  const s1 = c.nodes.filter(n => n.y < 960).map(n => ({ id: n.id, type: n.type, x: n.x, y: n.y, w: n.width, h: n.height, outputNodeId: n.outputNodeId }));
  assert.deepEqual(mosaicSection(s1), {});
});

test('converting holds a held node on its source\'s row also when it is not the head of its column', () => {
  const c = convertToMosaic({
    nodes: [
      { id: 'E1', type: 'code', x: 0, y: 0, width: 700, height: 200, code: 'a', outputNodeId: 'O1' },
      { id: 'O1', type: 'cell', x: 800, y: 0, width: 600, height: 650 },
      { id: 'E2', type: 'code', x: 0, y: 700, width: 700, height: 200, code: 'b' },
      { id: 'N1', type: 'text', x: 1500, y: 0, width: 600, height: 200, text: 'n1' },
      { id: 'N2', type: 'text', x: 1500, y: 700, width: 600, height: 200, text: 'n2' },
    ],
    edges: [
      { id: 'eo', fromNode: 'E1', fromSide: 'right', toNode: 'O1', toSide: 'left' },
      { id: 'k', fromNode: 'E2', fromSide: 'right', toNode: 'N2', toSide: 'left', keepRow: true },
    ],
    metadata: { sections: [{ id: 's1', y: 0, createdAt: 1 }] },
  });
  const s1 = c.nodes.map(n => ({ id: n.id, type: n.type, x: n.x, y: n.y, w: n.width, h: n.height, outputNodeId: n.outputNodeId }));
  assert.deepEqual(mosaicSection(s1, { riders: new Map([['N2', 'E2']]) }), {});
});

test('converting again keeps a hand size, in whole cells and past the auto-fit caps', () => {
  const c = convertToMosaic({
    nodes: [
      { id: 'E1', type: 'code', x: 0, y: 0, width: 766, height: spanH(4), code: 'x = 1\n'.repeat(30), handSized: true },
      { id: 'N1', type: 'text', x: 0, y: 2000, width: 766, height: spanH(7), text: 'note', handSized: true },
    ],
    edges: [], metadata: { sections: [{ id: 's1', y: 0, createdAt: 1 }] },
  });
  assert.deepEqual(geom(c, 'E1').slice(2), [766, spanH(4)]);
  assert.deepEqual(geom(c, 'N1').slice(2), [766, spanH(7)]);
});

test('a node reference is a strip: one cell wide, 64 px tall at the top of its cell, and it holds one row', () => {
  const nodes = [
    box('D1', 'noderef', 0, 0, 1, 2, { handSized: true }),
    box('N1', 'text', 0, 3),
  ];
  const after = apply(nodes, mosaicSection(nodes));
  const d = after.find(n => n.id === 'D1');
  assert.equal(NODEREF_STRIP_H, 64);
  assert.deepEqual([d.x, d.y, d.w, d.h], [0, 0, 766, 64]);
  assert.deepEqual(cell(after, 'N1'), [0, 1, 1, 1]);
  assert.deepEqual(mosaicSection(after), {});
});

test('converting draws a node reference as a strip', () => {
  const canvas = { nodes: [
    { id: 'D1', type: 'noderef', canvas: 'a.canvas', label: 'N13', x: 0, y: 0, width: 200, height: 120 },
    { id: 'N1', type: 'text', text: 'x', x: 0, y: 200, width: 400, height: 200 },
  ], edges: [] };
  const out = convertToMosaic(canvas);
  const d = out.nodes.find(n => n.id === 'D1'), t = out.nodes.find(n => n.id === 'N1');
  assert.deepEqual([d.width, d.height], [766, 64]);
  assert.equal(t.y - d.y, 240);
});

test('Shift+K on the top node of a column steps the column up one row, as far as the section\'s first row', () => {
  // - a section whose first row is 19; the column starts on row 20, a 2-row cell with one under it
  const nodes = [box('M1', 'file', 0, 19, 1, 5), box('E12', 'code', 5, 20, 1, 2), box('E13', 'code', 5, 22)];
  const p = mosaicStep(nodes, 'E12', 'K', 19);
  assert.deepEqual(p, { x: 5 * P, y: 19 * R });
  const moved = nodes.map(n => (n.id === 'E12' ? { ...n, ...p } : n));
  const after = apply(moved, mosaicSection(moved, { moverIds: ['E12'], draggedFrom: new Map([['E12', { x: 5 * P, y: 20 * R }]]) }));
  assert.deepEqual(['M1', 'E12', 'E13'].map(id => cell(after, id)[1]), [19, 19, 21]);
  assert.equal(mosaicStep(after, 'E12', 'K', 19), null);
});

test('a new canvas starts with the mosaic: an empty one with no flags gets both; one with nodes, or turned on or off before, does not change', () => {
  const on = startMosaic({ nodes: [], edges: [] });
  assert.equal(on.metadata.layout, 'mosaic');
  assert.equal(on.metadata.sectionSpacing, 'mosaic');
  const withNode = { nodes: [box('N1', 'text', 0, 0)], edges: [] };
  assert.equal(startMosaic(withNode), withNode);
  const turnedOff = { nodes: [], edges: [], metadata: { sectionSpacing: 'mosaic' } };
  assert.equal(startMosaic(turnedOff), turnedOff);
});

// - section S1 of the dart 1.2.0 canvas: notes in columns 0 and 1; E1, E2, E3 in column 2, E3's output C4 in column 3; a column in 4
const dart = () => [
  box('N1', 'text', 0, 0),
  box('N3', 'text', 1, 0),
  box('E1', 'code', 2, 0, 1, 2),
  box('E2', 'code', 2, 2),
  box('E3', 'code', 2, 3, 1, 2, { outputNodeId: 'C4' }),
  box('C4', 'cell', 3, 3, 1, 2),
  box('E4', 'code', 2, 5),
  box('E6', 'code', 4, 0),
];
const addAt = (nodes, id, at) => [...nodes, { id, type: 'code', x: at.x, y: at.y, w: 700, h: 100 }];

test('Ctrl+Shift+L on E2 puts the new node in the free cell right of it, above E3\'s output', () => {
  assert.deepEqual(mosaicSlot(dart(), 'E2', 'L'), { x: 3 * P, y: 2 * R });
});

test('a node added in the free cell of an output column stays there; the output and the column right of it do not move', () => {
  const nodes = addAt(dart(), 'E10', mosaicSlot(dart(), 'E2', 'L'));
  const after = apply(nodes, mosaicSection(nodes, { moverIds: ['E10'] }));
  assert.deepEqual(cell(after, 'E10'), [3, 2, 1, 1]);
  assert.deepEqual(cell(after, 'C4'), [3, 3, 1, 2]);
  assert.deepEqual(cell(after, 'E6'), [4, 0, 1, 1]);
  assert.deepEqual(mosaicSection(after), {});
});

test('a node added under it goes right under it, and the output moves down alone', () => {
  const base = addAt(dart(), 'E10', mosaicSlot(dart(), 'E2', 'L'));
  const laid = apply(base, mosaicSection(base, { moverIds: ['E10'] }));
  const nodes = addAt(laid, 'E11', mosaicSlot(laid, 'E10', 'J'));
  const after = apply(nodes, mosaicSection(nodes, { moverIds: ['E11'] }));
  assert.deepEqual(cell(after, 'E11'), [3, 3, 1, 1]);
  assert.deepEqual(cell(after, 'C4'), [3, 4, 1, 2]);
  assert.deepEqual(['E1', 'E2', 'E3', 'E4'].map(id => cell(after, id).slice(0, 2)), [[2, 0], [2, 2], [2, 3], [2, 5]]);
  assert.deepEqual(cell(after, 'E6'), [4, 0, 1, 1]);
  assert.deepEqual(mosaicSection(after), {});
  // - with both deleted the output goes back up to its cell's row
  const gone = after.filter(n => n.id !== 'E10' && n.id !== 'E11');
  assert.deepEqual(cell(apply(gone, mosaicSection(gone)), 'C4'), [3, 3, 1, 2]);
});

test('an output that grows under a column sharing its output column grows down; the column stays', () => {
  const base = addAt(dart(), 'E10', mosaicSlot(dart(), 'E2', 'L'));
  const laid = apply(base, mosaicSection(base, { moverIds: ['E10'] }));
  const grown = laid.map(n => (n.id === 'C4' ? { ...n, h: spanH(3) } : n));
  const after = apply(grown, mosaicSection(grown, { moverIds: ['C4'], resized: ['C4'] }));
  assert.deepEqual(cell(after, 'E10'), [3, 2, 1, 1]);
  assert.deepEqual(cell(after, 'C4'), [3, 3, 1, 3]);
  assert.deepEqual(cell(after, 'E6'), [4, 0, 1, 1]);
});

test('Ctrl+Shift+L on a cell whose output is right of it goes past the outputs, as before', () => {
  assert.deepEqual(mosaicSlot(dart(), 'E3', 'L'), { x: 4 * P, y: 3 * R });
  const noRight = dart().filter(n => n.id !== 'E6');
  assert.deepEqual(mosaicSlot(noRight, 'E3', 'L'), { x: 4 * P, y: 3 * R });
  // - also past a column that took a free cell of that output column
  const base = addAt(dart(), 'E10', mosaicSlot(dart(), 'E2', 'L'));
  const laid = apply(base, mosaicSection(base, { moverIds: ['E10'] }));
  assert.deepEqual(mosaicSlot(laid, 'E3', 'L'), { x: 4 * P, y: 3 * R });
});

test('a column in an output column\'s free cells gets its own outputs on its right, and the next column starts past them', () => {
  // - E10 is run for the first time: its output C9 comes in right of it
  const nodes = [...dart(), box('E10', 'code', 3, 2, 1, 1, { outputNodeId: 'C9' }), box('C9', 'cell', 4, 2)];
  const after = apply(nodes, mosaicSection(nodes, { moverIds: ['C9'] }));
  assert.deepEqual(cell(after, 'E10'), [3, 2, 1, 1]);
  assert.deepEqual(cell(after, 'C9'), [4, 2, 1, 1]);
  assert.deepEqual(cell(after, 'C4'), [3, 3, 1, 2]);
  assert.deepEqual(cell(after, 'E6'), [5, 0, 1, 1]);
  assert.deepEqual(mosaicSection(after), {});
});

test('a new output that lands on a node in its output column moves that node\'s column past the outputs', () => {
  // - E1 is run for the first time: its output comes in on N3, which stood right next to E1
  const nodes = [box('E1', 'code', 0, 0, 1, 1, { outputNodeId: 'O1' }), box('O1', 'cell', 1, 0), box('N3', 'text', 1, 0)];
  const after = apply(nodes, mosaicSection(nodes, { moverIds: ['O1'] }));
  assert.deepEqual(cell(after, 'O1'), [1, 0, 1, 1]);
  assert.deepEqual(cell(after, 'N3'), [2, 0, 1, 1]);
});
