// - run: npx esbuild src/webview/canvas/glassLayout.ts --bundle --format=esm --platform=node --outfile=tests/.build/glassLayout.mjs && node --test tests/glass-fisheye.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { connector, fisheye, focusedScale, glassMap, FISHEYE_DEFAULTS } from './.build/glassLayout.mjs';

const node = (id, x, y, w = 600, h = 300) => ({ id, x, y, w, h });
// - six columns of eight, 700 apart across and 400 down, a second block far below
const GRID = [];
for (let c = 0; c < 6; c++) for (let r = 0; r < 8; r++) GRID.push(node(`n${c}-${r}`, c * 700, r * 400));
for (let c = 0; c < 3; c++) for (let r = 0; r < 4; r++) GRID.push(node(`f${c}-${r}`, c * 700, 20000 + r * 400));
const AT = GRID.find(n => n.id === 'n2-3');
const box = (f, id) => f.boxes.find(b => b.id === id);
const overlap = (a, b) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1e-6 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 1e-6;
const PANES = [[1600, 1000], [2000, 700], [700, 1400]];

test('the focused node is in the middle of the pane', () => {
  for (const [W, H] of PANES) for (const id of ['n2-3', 'n0-0', 'n5-7', 'f2-3']) {
    const at = GRID.find(n => n.id === id);
    const c = box(fisheye(GRID, at, W, H), id);
    assert.ok(Math.abs(c.x + c.w / 2 - W / 2) < 1e-6 && Math.abs(c.y + c.h / 2 - H / 2) < 1e-6, `${id} on ${W}x${H}`);
  }
});

test('no two nodes overlap, all stay on the pane, and every node keeps its shape', () => {
  for (const [W, H] of PANES) for (const id of ['n2-3', 'n0-0', 'f2-3']) {
    const f = fisheye(GRID, GRID.find(n => n.id === id), W, H);
    for (let i = 0; i < f.boxes.length; i++) for (let j = i + 1; j < f.boxes.length; j++) assert.ok(!overlap(f.boxes[i], f.boxes[j]), `${f.boxes[i].id} ${f.boxes[j].id}`);
    for (const b of f.boxes) {
      const n = GRID.find(x => x.id === b.id);
      assert.ok(b.x >= -1e-6 && b.y >= -1e-6 && b.x + b.w <= W + 1e-6 && b.y + b.h <= H + 1e-6, `${b.id} inside ${W}x${H}`);
      assert.ok(Math.abs(b.h / b.w - n.h / n.w) < 1e-9, `${b.id} shape`);
    }
  }
});

test('whichever node is focused, nodes that share rows keep their left-to-right order and nodes in one column their top-to-bottom order', () => {
  const map = glassMap(GRID);
  for (const id of ['n2-3', 'n2-4', 'n0-0', 'n5-7', 'f1-2']) {
    const f = fisheye(GRID, GRID.find(n => n.id === id), 1600, 1000, FISHEYE_DEFAULTS, map);
    for (const a of GRID) for (const b of GRID) {
      const A = box(f, a.id), B = box(f, b.id);
      if (a.x + a.w <= b.x && a.y < b.y + b.h && b.y < a.y + a.h) assert.ok(A.x + A.w <= B.x + 1e-6, `${a.id} left of ${b.id} with ${id} focused`);
      if (a.y + a.h <= b.y && a.x === b.x) assert.ok(A.y + A.h <= B.y + 1e-6, `${a.id} above ${b.id} with ${id} focused`);
    }
  }
});

test('a stretch empty in one column is packed out though a node in another column spans it', () => {
  // - a0 and a1 in one column 2700 apart; b, in the next column, spans the whole stretch
  const nodes = [node('a0', 0, 0), node('a1', 0, 3000), node('b', 800, 0, 600, 3300)];
  const at = glassMap(nodes).at;
  assert.equal(at.get('a1').y - (at.get('a0').y + 300), FISHEYE_DEFAULTS.gapCanvas);
});

test('a node next to the focus is drawn bigger than a node of the same size past its reach', () => {
  const f = fisheye(GRID, AT, 1600, 1000);
  assert.ok(box(f, 'n3-3').w > box(f, 'n5-7').w && box(f, 'n3-3').w > box(f, 'f0-3').w);
});

test('the focused node is drawn focusBoost times the scale of the nodes within reach of it', () => {
  const f = fisheye(GRID, AT, 1600, 1000);
  // - n2-2: the focused node's column (drawn wider), 100 to 400 above it: within reach, the scale around it
  const ratio = box(f, AT.id).w / box(f, 'n2-2').w;
  assert.ok(Math.abs(ratio - FISHEYE_DEFAULTS.focusBoost) < 1e-6, `${ratio}`);
});

// - a tighter grid: columns 400 apart, rows 200, so the four around n2-3 lie within its reach
const NEAR = [];
for (let c = 0; c < 5; c++) for (let r = 0; r < 7; r++) NEAR.push(node(`n${c}-${r}`, c * 400, r * 200, 300, 120));
const NEAR_AT = NEAR.find(n => n.id === 'n2-3');
const TARGETS = ['n1-3', 'n3-3', 'n2-2', 'n2-4'];

test('the h/j/k/l targets are drawn nextBoost times the scale around the focused node, none overlapping', () => {
  for (const [W, H] of PANES) {
    const f = fisheye(NEAR, NEAR_AT, W, H, FISHEYE_DEFAULTS, undefined, TARGETS);
    const m = box(f, NEAR_AT.id).w / NEAR_AT.w / FISHEYE_DEFAULTS.focusBoost;
    for (const id of TARGETS) {
      const n = NEAR.find(x => x.id === id);
      assert.ok(Math.abs(box(f, id).w / n.w / m - FISHEYE_DEFAULTS.nextBoost) < 1e-9, `${id} on ${W}x${H}`);
    }
    for (let i = 0; i < f.boxes.length; i++) for (let j = i + 1; j < f.boxes.length; j++) assert.ok(!overlap(f.boxes[i], f.boxes[j]), `${f.boxes[i].id} ${f.boxes[j].id}`);
    const c = box(f, NEAR_AT.id);
    assert.ok(Math.abs(c.x + c.w / 2 - W / 2) < 1e-6 && Math.abs(c.y + c.h / 2 - H / 2) < 1e-6);
  }
});

test('focusedScale is the scale a node is drawn at when focused', () => {
  for (const [W, H] of PANES) for (const id of ['n2-3', 'f0-0']) {
    const n = GRID.find(x => x.id === id);
    const s = box(fisheye(GRID, n, W, H), id).w / n.w;
    assert.ok(Math.abs(s - focusedScale(n.w, n.h, W, H)) < 1e-9, `${id} on ${W}x${H}`);
  }
});

test('empty canvas between nodes counts at most gapCanvas', () => {
  const near = [node('a', 0, 0), node('b', 600 + FISHEYE_DEFAULTS.gapCanvas, 0)];
  const far = [node('a', 0, 0), node('b', 30000, 0)];
  const fn = fisheye(near, near[0], 1600, 1000), ff = fisheye(far, far[0], 1600, 1000);
  assert.deepEqual(box(ff, 'b'), box(fn, 'b'));
});

test('a connector leaves and enters square to the sides', () => {
  const a = { x: 0, y: 0, w: 100, h: 50 }, b = { x: 300, y: 200, w: 100, h: 50 };
  assert.deepEqual(connector(a, 'right', b, 'left'), [[100, 25], [200, 25], [200, 225], [300, 225]]);
  assert.deepEqual(connector(a, 'bottom', b, 'top'), [[50, 50], [50, 125], [350, 125], [350, 200]]);
  assert.deepEqual(connector(a, 'right', b, 'top'), [[100, 25], [350, 25], [350, 200]]);
});
