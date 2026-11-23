// - run: npx esbuild src/webview/canvas/glassLayout.ts --bundle --format=esm --platform=node --outfile=tests/.build/glassLayout.mjs && node --test tests/glass-fisheye.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { connector, fisheye, FISHEYE_DEFAULTS } from './.build/glassLayout.mjs';

const node = (id, x, y, w = 600, h = 300) => ({ id, x, y, w, h });
// - six columns of eight, 700 apart across and 400 down, a second block far below
const GRID = [];
for (let c = 0; c < 6; c++) for (let r = 0; r < 8; r++) GRID.push(node(`n${c}-${r}`, c * 700, r * 400));
for (let c = 0; c < 3; c++) for (let r = 0; r < 4; r++) GRID.push(node(`f${c}-${r}`, c * 700, 20000 + r * 400));
const AT = GRID.find(n => n.id === 'n2-3');
const box = (f, id) => f.boxes.find(b => b.id === id);
const overlap = (a, b) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1e-6 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 1e-6;
const CROSS = [{ dir: 'up', id: 'n2-2' }, { dir: 'down', id: 'n2-4' }, { dir: 'left', id: 'n1-3' }, { dir: 'right', id: 'n3-3' }];

test('the focused node is in the middle of the pane, and the four targets straight above, below, left and right of it', () => {
  for (const [W, H] of [[1600, 1000], [2000, 700]]) {
    const f = fisheye(GRID, AT, W, H, CROSS);
    const c = box(f, AT.id), mx = c.x + c.w / 2, my = c.y + c.h / 2;
    assert.ok(Math.abs(mx - W / 2) < 1e-6 && Math.abs(my - H / 2) < 1e-6);
    const at = id => { const b = box(f, id); return [b.x + b.w / 2, b.y + b.h / 2, b]; };
    const [ux, , ub] = at('n2-2'), [dx, , db] = at('n2-4'), [, ly, lb] = at('n1-3'), [, ry, rb] = at('n3-3');
    assert.ok(Math.abs(ux - mx) < 1e-6 && ub.y + ub.h < c.y, 'up');
    assert.ok(Math.abs(dx - mx) < 1e-6 && db.y > c.y + c.h, 'down');
    assert.ok(Math.abs(ly - my) < 1e-6 && lb.x + lb.w < c.x, 'left');
    assert.ok(Math.abs(ry - my) < 1e-6 && rb.x > c.x + c.w, 'right');
  }
});

test('no two nodes overlap, all stay on the pane, and every node keeps its shape', () => {
  for (const [W, H] of [[1600, 1000], [2000, 700], [700, 1400]]) {
    const f = fisheye(GRID, AT, W, H, CROSS);
    for (let i = 0; i < f.boxes.length; i++) for (let j = i + 1; j < f.boxes.length; j++) assert.ok(!overlap(f.boxes[i], f.boxes[j]), `${f.boxes[i].id} ${f.boxes[j].id}`);
    for (const b of f.boxes) {
      const n = GRID.find(x => x.id === b.id);
      assert.ok(b.x >= -1e-6 && b.y >= -1e-6 && b.x + b.w <= W + 1e-6 && b.y + b.h <= H + 1e-6, `${b.id} inside ${W}x${H}`);
      assert.ok(Math.abs(b.h / b.w - n.h / n.w) < 1e-9, `${b.id} shape`);
    }
  }
});

test('a node far right of the focus lands right of it, one far below lands below it', () => {
  const f = fisheye(GRID, AT, 1600, 1000, CROSS);
  const c = box(f, AT.id);
  assert.ok(box(f, 'n5-3').x > c.x + c.w, 'right');
  assert.ok(box(f, 'f1-3').y > c.y + c.h, 'below');
  assert.ok(box(f, 'n0-0').x + box(f, 'n0-0').w < c.x && box(f, 'n0-0').y + box(f, 'n0-0').h < c.y, 'up left');
});

test('a node next to the focus is drawn bigger than a node of the same size farther out', () => {
  const f = fisheye(GRID, AT, 1600, 1000, CROSS);
  assert.ok(box(f, 'n3-3').w > box(f, 'n5-7').w && box(f, 'n5-7').w > box(f, 'f0-3').w);
});

test('a connector leaves and enters square to the sides', () => {
  const a = { x: 0, y: 0, w: 100, h: 50 }, b = { x: 300, y: 200, w: 100, h: 50 };
  assert.deepEqual(connector(a, 'right', b, 'left'), [[100, 25], [200, 25], [200, 225], [300, 225]]);
  assert.deepEqual(connector(a, 'bottom', b, 'top'), [[50, 50], [50, 125], [350, 125], [350, 200]]);
  assert.deepEqual(connector(a, 'right', b, 'top'), [[100, 25], [350, 25], [350, 200]]);
});

test('the four around the focused node never overlap each other or it, however big they are', () => {
  // - a wide tall node above, tall ones left and right, a small focused node
  const at = node('at', 5000, 5000, 700, 100);
  const nodes = [at, node('up', 3500, 2000, 4000, 2900), node('left', 3000, 4000, 1800, 2500), node('right', 5800, 4000, 1800, 2500), node('down', 5000, 5200, 900, 600), ...GRID];
  const cross = [{ dir: 'up', id: 'up' }, { dir: 'left', id: 'left' }, { dir: 'right', id: 'right' }, { dir: 'down', id: 'down' }];
  for (const [W, H] of [[1960, 1100], [1600, 1000], [1200, 1200]]) {
    const f = fisheye(nodes, at, W, H, cross);
    const five = ['at', 'up', 'left', 'right', 'down'].map(id => box(f, id));
    for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) assert.ok(!overlap(five[i], five[j]), `${five[i].id} ${five[j].id} on ${W}x${H}`);
  }
});

test('the focused node is drawn focusBoost times the scale of its neighbours in the middle', () => {
  const f = fisheye(GRID, AT, 1600, 1000, CROSS);
  // - n1-2 is up and left of the focus, inside the middle rectangle, not in the cross: the middle's own scale
  const ratio = box(f, AT.id).w / box(f, 'n1-2').w;
  assert.ok(Math.abs(ratio - FISHEYE_DEFAULTS.focusBoost) < 1e-6, `${ratio}`);
});

