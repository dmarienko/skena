// - run: npx esbuild src/shared/sectionLanes.ts --bundle --format=esm --platform=node --outfile=tests/.build/sectionLanesM.mjs --log-level=error && npx esbuild src/shared/mosaicLayout.ts --bundle --format=esm --platform=node --outfile=tests/.build/mosaicLayout.mjs --log-level=error && node --test tests/mosaic-lanes.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { fitLanes, sectionTargetHeight, MOSAIC_LANES, laneMetricOf, GRID_LANES, insertLaneAt } from './.build/sectionLanesM.mjs';
import { convertToMosaic } from './.build/mosaicLayout.mjs';

test('a mosaic section ends one gap under its content, on a row line', () => {
  const lanes = [{ id: 's1', y: 0, createdAt: 1 }, { id: 's2', y: 2000, createdAt: 2 }];
  const nodes = [
    { id: 'a', x: 0, y: 0, width: 766, height: 456 },
    { id: 'b', x: 0, y: 480, width: 766, height: 456 },
    { id: 'c', x: 0, y: 2000, width: 766, height: 216 },
  ];
  const f = fitLanes(lanes, nodes, undefined, MOSAIC_LANES);
  assert.equal(f.laneShifts.s2, 960 - 2000);
  assert.equal(f.nodeShifts.c, 960 - 2000);
});

test('a folded mosaic section takes one row; an empty one two', () => {
  assert.equal(sectionTargetHeight({ id: 's', y: 0, createdAt: 1, folded: [] }, [], MOSAIC_LANES), 240);
  assert.equal(sectionTargetHeight({ id: 's', y: 0, createdAt: 1 }, [], MOSAIC_LANES), 480);
});

test('the metric follows the canvas flag', () => {
  assert.equal(laneMetricOf({ metadata: { layout: 'mosaic' } }), MOSAIC_LANES);
  assert.equal(laneMetricOf({ metadata: {} }), GRID_LANES);
});

test('a section added off a row line on a mosaic canvas starts on one, and the fit keeps every node on row lines', () => {
  const nodes = [
    { id: 'A', x: 0, y: 0, width: 766, height: 456 },
    { id: 'B', x: 0, y: 720, width: 766, height: 216 },
  ];
  const lanes = insertLaneAt([{ id: 's1', y: 0, createdAt: 1 }], 600, 2, undefined, 240);
  const added = lanes.find(l => l.id !== 's1');
  assert.equal(added.y % 240, 0);
  const f = fitLanes(lanes, nodes, undefined, MOSAIC_LANES);
  for (const n of nodes) assert.equal((n.y + (f.nodeShifts[n.id] ?? 0)) % 240, 0, n.id);
});

test('a canvas the mosaic was turned off on keeps the mosaic section spacing', () => {
  assert.equal(laneMetricOf({ metadata: { sectionSpacing: 'mosaic' } }), MOSAIC_LANES);
});

test('turning the mosaic off moves no section: the fit keeps the mosaic spacing', () => {
  const canvas = {
    nodes: [
      { id: 'E1', type: 'code', x: 0, y: 0, width: 400, height: 200, code: 'a = 1' },
      { id: 'T1', type: 'text', x: 0, y: 900, width: 400, height: 200, text: 's2' },
      { id: 'T2', type: 'text', x: 0, y: 1800, width: 400, height: 200, text: 's3' },
    ],
    edges: [],
    metadata: { sections: [{ id: 'S1', y: 0, createdAt: 1 }, { id: 'S2', y: 800, createdAt: 2 }, { id: 'S3', y: 1700, createdAt: 3 }] },
  };
  const on = convertToMosaic(canvas);
  const off = { ...on, metadata: { ...on.metadata, layout: undefined } };
  const f = fitLanes(off.metadata.sections, off.nodes, undefined, laneMetricOf(off));
  assert.deepEqual(f.laneShifts, {});
  assert.deepEqual(f.nodeShifts, {});
});
