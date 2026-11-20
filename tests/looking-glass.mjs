// - run: npx esbuild src/webview/canvas/glassLayout.ts --bundle --format=esm --platform=node --outfile=tests/.build/glassLayout.mjs && node --test tests/looking-glass.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { glassLayout, glassProjection, placeTags, routeInBand, squeeze, spread, tagAt, GLASS_DEFAULTS } from './.build/glassLayout.mjs';

// - a 1600 x 1000 pane at zoom 0.5 showing canvas x 0..3200, y 0..2000; the middle is 320..1280 x 200..800 px,
//   canvas 640..2560 x 400..1600
const VIEW = { width: 1600, height: 1000, tx: 0, ty: 0, zoom: 0.5 };
const node = (id, x, y, w = 400, h = 200) => ({ id, x, y, w, h });
const byId = (layout, id) => layout.markers.find(m => m.id === id);

test('a node reaching into the middle is drawn where the canvas puts it, and gets no marker', () => {
  const l = glassLayout([node('a', 1000, 800), node('far', 30000, 30000)], VIEW);
  assert.deepEqual(l.inView, [{ id: 'a', x: 500, y: 400, w: 200, h: 100 }]);
  assert.deepEqual(l.markers.map(m => m.id), ['far']);
  // - nothing beyond the screen left and above: no band there
  assert.deepEqual(l.middle, { x: 0, y: 0, w: 1280, h: 800 });
});

test('with all of the canvas on screen there is no band at all', () => {
  const l = glassLayout([node('a', 1000, 800)], VIEW);
  assert.deepEqual(l.middle, { x: 0, y: 0, w: 1600, h: 1000 });
});

test('nodes right of the view keep their order and their row, and the nearer one is bigger', () => {
  const l = glassLayout([node('mid', 1000, 800), node('near', 3000, 800), node('far', 9000, 800), node('farthest', 20000, 800)], VIEW);
  const near = byId(l, 'near'), far = byId(l, 'far'), farthest = byId(l, 'farthest');
  assert.ok(near.x < far.x && far.x < farthest.x, `x order ${near.x} ${far.x} ${farthest.x}`);
  assert.ok(near.scale > far.scale && far.scale > farthest.scale);
  // - one row: the same y on the canvas, the same marker centre on the screen
  const mid = y => y.y + y.h / 2;
  assert.ok(Math.abs(mid(near) - mid(far)) < 1e-6 && Math.abs(mid(far) - mid(farthest)) < 1e-6);
});

test('a band holding much canvas starts at a quarter of the zoom, and the canvas edge lands on the pane edge', () => {
  const band = 320, zoom = 0.5, edgeZoom = zoom * GLASS_DEFAULTS.start;
  // - the first canvas px beyond the edge: edgeZoom screen px of a band `band` px wide
  assert.ok(Math.abs(squeeze(1, 20000, band, edgeZoom, zoom) * band - edgeZoom) < 0.01);
  assert.equal(squeeze(20000, 20000, band, edgeZoom, zoom), 1);
});

test('canvas that fits the band at the view zoom is shown as it is; one that fits shrunk fills the band evenly', () => {
  const band = 320, zoom = 0.5, edgeZoom = zoom * GLASS_DEFAULTS.start;
  // - 600 canvas px beyond the edge: 300 px at zoom 0.5, inside the band: as it is
  assert.equal(squeeze(400, 600, band, edgeZoom, zoom), 400 * zoom / band);
  // - 1000 beyond: too much at 0.5, fits at 0.125: shrunk evenly to fill the band
  assert.equal(squeeze(400, 1000, band, edgeZoom, zoom), 0.4);
});

test('near the canvas corner the sides with nothing beyond the screen take no band: a node there stays live', () => {
  // - the view at the canvas origin: left of and above the middle all the canvas is on screen
  const l = glassLayout([node('w1', 100, 100, 300, 150), node('far', 20000, 20000)], VIEW);
  assert.deepEqual([l.middle.x, l.middle.y], [0, 0]);
  assert.deepEqual([l.middle.x + l.middle.w, l.middle.y + l.middle.h], [1280, 800]);
  assert.deepEqual(l.inView.map(r => r.id), ['w1']);
  assert.deepEqual(l.markers.map(m => m.id), ['far']);
});

test('markers stay in the pane and out of the middle, and are never smaller than the least size', () => {
  const nodes = [];
  for (let i = 0; i < 12; i++) for (let j = 0; j < 12; j++) nodes.push(node(`n${i}-${j}`, i * 1500, j * 1500, 300 + 50 * (i % 3), 120));
  const l = glassLayout(nodes, { ...VIEW, tx: -3000, ty: -3000 });
  const { middle } = l;
  for (const m of l.markers) {
    assert.ok(m.x >= -0.5 && m.y >= -0.5 && m.x + m.w <= 1600.5 && m.y + m.h <= 1000.5, `${m.id} in the pane`);
    assert.ok(!(m.x < middle.x + middle.w - 0.5 && m.x + m.w > middle.x + 0.5 && m.y < middle.y + middle.h - 0.5 && m.y + m.h > middle.y + 0.5), `${m.id} out of the middle`);
    assert.ok(Math.min(m.w, m.h) >= GLASS_DEFAULTS.minPx - 1e-6, `${m.id} at least the least size`);
  }
});

test('two markers on the same spot are moved apart when there is room, the farther one keeping its place', () => {
  const middle = { x: 320, y: 200, w: 960, h: 600 };
  const a = { id: 'a', x: 1400, y: 400, w: 40, h: 20, scale: 0.1 };
  const b = { id: 'b', x: 1410, y: 405, w: 40, h: 20, scale: 0.05 };
  const out = spread([a, b], middle, 1600, 1000);
  const pa = out.find(m => m.id === 'a'), pb = out.find(m => m.id === 'b');
  assert.deepEqual([pb.x, pb.y], [1410, 405]);
  assert.ok(pb.x >= pa.x + pa.w || pb.x + pb.w <= pa.x || pb.y >= pa.y + pa.h || pb.y + pb.h <= pa.y, 'no overlap');
  assert.ok(pa.x + pa.w / 2 <= pb.x + pb.w / 2, 'a, nearer the view on the canvas, stays nearer the middle');
});

test('tags piled on one spot are laid out so that none covers another, the first keeping its place', () => {
  const tags = Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, x: 5 + i, y: 5, w: 22, h: 16, axis: 'y' }));
  const out = placeTags(tags, 1600, 1000);
  assert.deepEqual([out[0].x, out[0].y], [5, 5]);
  for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) {
    const a = out[i], b = out[j];
    assert.ok(a.x >= b.x + b.w || b.x >= a.x + a.w || a.y >= b.y + b.h || b.y >= a.y + a.h, `${a.id} and ${b.id} overlap`);
  }
  for (const t of out) assert.ok(t.x >= 0 && t.y >= 0 && t.x + t.w <= 1600 && t.y + t.h <= 1000);
});


test('a route mapped into the band keeps its square corners and ends on the marker it leaves', () => {
  const p = glassProjection([node('a', 1000, 800), node('b', 9000, 800)], VIEW);
  // - out of a's right side, across, down, across into b's left side
  const route = [[1400, 900], [5000, 900], [5000, 850], [9000, 850]];
  const marker = { x: 1500, y: 450, w: 40, h: 20 };
  // - b is 800..1000 high on the canvas: the route enters it a quarter of the way down its left side
  const out = routeInBand(route, p, undefined, { rect: marker, node: node('b', 9000, 800), side: 'left' });
  for (let i = 1; i < out.length; i++) {
    const [a, b] = [out[i - 1], out[i]];
    assert.ok(Math.abs(a[0] - b[0]) < 1e-9 || Math.abs(a[1] - b[1]) < 1e-9, `segment ${i} square`);
  }
  assert.deepEqual(out.at(-1), [1500, 455]);
  assert.deepEqual(out[0], [p.mapX(1400), p.mapY(900)]);
});

test('the focused node, on screen but outside the middle, stays live where it is and the markers keep out of it', () => {
  // - e60 sits in the top band; 'near' would get a marker on top of it
  const nodes = [node('mid', 1000, 800), node('e60', 1200, 20, 600, 100), node('near', 1300, -400, 400, 200), node('far', 20000, 20000)];
  const l = glassLayout(nodes, { ...VIEW, ty: 100 }, GLASS_DEFAULTS, new Set(['e60']));
  const hole = l.holes.find(h => h.id === 'e60');
  assert.deepEqual([hole.x, hole.y, hole.w, hole.h], [600, 110, 300, 50]);
  assert.ok(!l.markers.some(m => m.id === 'e60'));
  for (const m of l.markers) assert.ok(m.x >= hole.x + hole.w || m.x + m.w <= hole.x || m.y >= hole.y + hole.h || m.y + m.h <= hole.y, `${m.id} clear of the hole`);
});

test('markers and their tags above the view keep the canvas left-to-right order, however crowded', () => {
  // - a row of nodes far above the view, the further right ones bigger: they pile up in the top band
  const nodes = [node('mid', 1000, 800)];
  for (let i = 0; i < 14; i++) nodes.push(node(`r${i}`, 600 + i * 260, -9000 - (i % 3) * 400, 200 + i * 40, 150));
  nodes.push(node('far', 20000, 20000));
  const l = glassLayout(nodes, { ...VIEW, ty: 100 });
  const row = l.markers.filter(m => m.id.startsWith('r')).sort((a, b) => +a.id.slice(1) - +b.id.slice(1));
  for (let i = 1; i < row.length; i++) {
    const c = m => m.x + m.w / 2;
    assert.ok(c(row[i]) >= c(row[i - 1]) - 1e-6, `${row[i].id} not left of ${row[i - 1].id}`);
  }
  const tags = placeTags(row.map(m => ({ id: m.id, ...tagAt(m, l.middle, 22, 16) })), 1600, 1000, l.middle);
  for (let i = 1; i < tags.length; i++) assert.ok(tags[i].x >= tags[i - 1].x - 1e-6, `tag ${tags[i].id} not left of ${tags[i - 1].id}`);
});

test('a column of nodes far above the view keeps its top-to-bottom order in the band, markers and tags', () => {
  // - the reported case: one column at x 0, the topmost node far above the rest, all piled near the band's edge
  const ys = [100, 5000, 6100, 13100, 13300, 15600];
  const nodes = [node('mid', 1000, 29500), node('far', 20000, 40000)];
  ys.forEach((y, i) => nodes.push(node(`c${i}`, 0, y, 700, i === 3 ? 100 : 1000)));
  const view = { width: 1600, height: 1000, tx: 300, ty: 200 - 29500 * 0.63, zoom: 0.63 };
  const l = glassLayout(nodes, view);
  const col = ys.map((_, i) => l.markers.find(m => m.id === `c${i}`));
  const cy = m => m.y + m.h / 2;
  for (let i = 1; i < col.length; i++) assert.ok(cy(col[i]) >= cy(col[i - 1]) - 1e-6, `c${i} (y ${ys[i]}) not above c${i - 1} (y ${ys[i - 1]})`);
  for (const m of col) assert.ok(m.y + m.h <= l.middle.y + 0.5, `${m.id} out of the middle`);
  // - tags given shortest first, as the canvas does: c0 has the one-key tag
  const order = [0, 5, 4, 3, 2, 1];
  const tags = placeTags(order.map(i => ({ id: `c${i}`, ...tagAt(col[i], l.middle, 22, 16) })), 1600, 1000, l.middle);
  const ty = id => tags.find(t => t.id === id).y;
  for (let i = 1; i < col.length; i++) assert.ok(ty(`c${i}`) >= ty(`c${i - 1}`) - 1e-6, `tag c${i} not above tag c${i - 1}`);
});
