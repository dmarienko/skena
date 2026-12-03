// - run: npx esbuild src/shared/runEnd.ts --bundle --format=esm --platform=node --outfile=tests/.build/runEnd.mjs && node --test tests/run-end.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { markRunEnd } from './.build/runEnd.mjs';

test('a run that ends after its running mark: status, end time, and how long it took', () => {
  const cell = { lastStatus: 'running', lastRun: 1_000 };
  markRunEnd(cell, 'ok', 8_300);
  assert.deepEqual(cell, { lastStatus: 'ok', lastRun: 8_300, lastTook: 7_300 });
});

test('a run that ends with no running mark on the cell has no duration, and an old one is dropped', () => {
  const cell = { lastStatus: 'ok', lastRun: 1_000, lastTook: 500 };
  markRunEnd(cell, 'error', 9_000);
  assert.deepEqual(cell, { lastStatus: 'error', lastRun: 9_000 });
});
