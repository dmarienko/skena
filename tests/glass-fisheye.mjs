// - run: npx esbuild src/webview/canvas/glassLayout.ts --bundle --format=esm --platform=node --outfile=tests/.build/glassLayout.mjs && node --test tests/glass-fisheye.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { fisheye, FISHEYE_DEFAULTS } from './.build/glassLayout.mjs';

const node = (id, x, y, w = 600, h = 300) => ({ id, x, y, w, h });
// - six columns of eight, 700 apart across and 400 down, a second block far below
const GRID = [];
for (let c = 0; c < 6; c++) for (let r = 0; r < 8; r++) GRID.push(node(`n${c}-${r}`, c * 700, r * 400));
for (let c = 0; c < 3; c++) for (let r = 0; r < 4; r++) GRID.push(node(`f${c}-${r}`, c * 700, 20000 + r * 400));
const AT = GRID.find(n => n.id === 'n2-3');
const box = (f, id) => f.boxes.find(b => b.id === id);

test('nodes apart on the canvas stay apart, and every pair keeps its order on each axis', () => {
  const f = fisheye(GRID, AT, 1600, 1000);
  for (const a of GRID) for (const b of GRID) {
    if (a === b) continue;
    const A = box(f, a.id), B = box(f, b.id);
    if (a.x + a.w <= b.x) assert.ok(A.x + A.w <= B.x + 1e-6, `${a.id} left of ${b.id}`);
    if (a.y + a.h <= b.y) assert.ok(A.y + A.h <= B.y + 1e-6, `${a.id} above ${b.id}`);
  }
});

test('the canvas fills the pane edge to edge', () => {
  const f = fisheye(GRID, AT, 1600, 1000);
  assert.ok(Math.abs(Math.min(...f.boxes.map(b => b.x))) < 1e-6);
  assert.ok(Math.abs(Math.max(...f.boxes.map(b => b.x + b.w)) - 1600) < 1e-3);
  assert.ok(Math.abs(Math.max(...f.boxes.map(b => b.y + b.h)) - 1000) < 1e-3);
});

test('a node next to the focus is drawn bigger than a node of the same size far from it', () => {
  const f = fisheye(GRID, AT, 1600, 1000);
  const near = box(f, 'n3-3'), far = box(f, 'f0-3');
  assert.ok(near.w > far.w && near.h > far.h, JSON.stringify({ near, far }));
  // - the focus itself is the biggest of its size
  const focus = box(f, 'n2-3');
  for (const b of f.boxes) assert.ok(b.w * b.h <= focus.w * focus.h + 1e-6, b.id);
});

test('every node gets at least the least size, and a long empty stretch at most gapPx', () => {
  const f = fisheye(GRID, AT, 1600, 1000);
  for (const b of f.boxes) assert.ok(b.w >= FISHEYE_DEFAULTS.minW - 1e-6 && b.h >= FISHEYE_DEFAULTS.minH - 1e-6, b.id);
  // - between the bottom of the first block (y 3100) and the top of the second (y 20000) no node lies
  const gap = box(f, 'f0-0').y - (box(f, 'n0-7').y + box(f, 'n0-7').h);
  assert.ok(gap <= FISHEYE_DEFAULTS.gapPx + 1e-6, `gap ${gap}`);
});
