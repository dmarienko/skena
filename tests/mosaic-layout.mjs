// - run: npx esbuild src/shared/mosaicLayout.ts --bundle --format=esm --platform=node --outfile=tests/.build/mosaicLayout.mjs --log-level=error && node --test tests/mosaic-layout.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { PITCH_X, PITCH_Y, spanW, spanH, colsFor, rowsFor, nearestCols, nearestRows, colOf, rowOf, codeRowsFor, estimateCodeRows, isMosaic } from './.build/mosaicLayout.mjs';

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
