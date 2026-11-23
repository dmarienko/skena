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

test('every node keeps its shape', () => {
  const f = fisheye([...GRID, node('wide', 5000, 0, 2000, 100), node('tall', 5000, 400, 300, 2500)], AT, 1600, 1000);
  for (const n of [...GRID, { id: 'wide', w: 2000, h: 100 }, { id: 'tall', w: 300, h: 2500 }]) {
    const b = box(f, n.id);
    assert.ok(Math.abs(b.h / b.w - n.h / n.w) < 1e-9, `${n.id} ${b.w} x ${b.h}`);
  }
});

test('the canvas fills the pane edge to edge on both axes', () => {
  for (const [W, H] of [[1600, 1000], [2000, 700], [700, 1400]]) {
    const f = fisheye(GRID, AT, W, H);
    assert.ok(Math.abs(f.mapX(0)) < 1e-6 && Math.abs(f.mapX(4100) - W) < 1e-3, `${W}x${H} x`);
    assert.ok(Math.abs(f.mapY(0)) < 1e-6 && Math.abs(f.mapY(21500) - H) < 1e-3, `${W}x${H} y`);
    assert.ok(f.boxes.every(b => b.x >= -1e-6 && b.y >= -1e-6 && b.x + b.w <= W + 1e-6 && b.y + b.h <= H + 1e-6));
  }
});

test('the empty canvas between the two blocks takes at most gapPx', () => {
  const f = fisheye(GRID, AT, 1600, 1000);
  assert.ok(f.mapY(20000) - f.mapY(3100) <= FISHEYE_DEFAULTS.gapPx + 1e-6);
});

test('a node next to the focus is drawn bigger than a node of the same size farther out, and that one bigger than one far away', () => {
  const f = fisheye(GRID, AT, 1600, 1000);
  const near = box(f, 'n3-3'), mid = box(f, 'n5-7'), far = box(f, 'f0-3');
  assert.ok(near.w > mid.w && mid.w > far.w, JSON.stringify({ near, mid, far }));
});
