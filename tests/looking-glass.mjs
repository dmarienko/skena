// - run: npx esbuild src/webview/canvas/glassLayout.ts --bundle --format=esm --platform=node --outfile=tests/.build/glassLayout.mjs && node --test tests/looking-glass.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { glassLayout, placeTags, squeeze, spread, GLASS_DEFAULTS } from './.build/glassLayout.mjs';

// - a 1600 x 1000 pane at zoom 0.5 showing canvas x 0..3200, y 0..2000; the middle is 320..1280 x 200..800 px,
//   canvas 640..2560 x 400..1600
const VIEW = { width: 1600, height: 1000, tx: 0, ty: 0, zoom: 0.5 };
const node = (id, x, y, w = 400, h = 200) => ({ id, x, y, w, h });
const byId = (layout, id) => layout.markers.find(m => m.id === id);

test('a node reaching into the middle is drawn where the canvas puts it, and gets no marker', () => {
  const l = glassLayout([node('a', 1000, 800)], VIEW);
  assert.deepEqual(l.inView, [{ id: 'a', x: 500, y: 400, w: 200, h: 100 }]);
  assert.equal(l.markers.length, 0);
  assert.deepEqual(l.middle, { x: 320, y: 200, w: 960, h: 600 });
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

test('the band starts at a quarter of the zoom and the canvas edge lands on the pane edge', () => {
  const band = 320, edgeZoom = 0.5 * GLASS_DEFAULTS.start;
  // - the first canvas px beyond the edge: edgeZoom screen px of a band `band` px wide
  assert.ok(Math.abs(squeeze(1, 20000, band, edgeZoom) * band - edgeZoom) < 0.01);
  assert.equal(squeeze(20000, 20000, band, edgeZoom), 1);
  // - little canvas beyond the edge: no squeeze, it takes only part of the band
  assert.equal(squeeze(400, 1000, band, edgeZoom), 400 * edgeZoom / band);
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

test('two markers on the same spot are moved apart when there is room, the nearer one keeping its place', () => {
  const middle = { x: 320, y: 200, w: 960, h: 600 };
  const a = { id: 'a', x: 1400, y: 400, w: 40, h: 20, scale: 0.1 };
  const b = { id: 'b', x: 1410, y: 405, w: 40, h: 20, scale: 0.05 };
  const out = spread([b, a], middle, 1600, 1000);
  const pa = out.find(m => m.id === 'a'), pb = out.find(m => m.id === 'b');
  assert.deepEqual([pa.x, pa.y], [1400, 400]);
  assert.ok(pb.x >= pa.x + pa.w || pb.x + pb.w <= pa.x || pb.y >= pa.y + pa.h || pb.y + pb.h <= pa.y, 'no overlap');
});

test('tags piled on one spot are laid out so that none covers another, the first keeping its place', () => {
  const tags = Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, x: 5 + i, y: 5, w: 22, h: 16 }));
  const out = placeTags(tags, 1600, 1000);
  assert.deepEqual([out[0].x, out[0].y], [5, 5]);
  for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) {
    const a = out[i], b = out[j];
    assert.ok(a.x >= b.x + b.w || b.x >= a.x + a.w || a.y >= b.y + b.h || b.y >= a.y + a.h, `${a.id} and ${b.id} overlap`);
  }
  for (const t of out) assert.ok(t.x >= 0 && t.y >= 0 && t.x + t.w <= 1600 && t.y + t.h <= 1000);
});
