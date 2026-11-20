// - run: npx esbuild src/webview/canvas/jumpHistory.ts --bundle --format=esm --platform=node --outfile=tests/.build/jumpHistory.mjs && node --test tests/jump-history.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { HISTORY_MAX, emptyHistory, recordJump, stepBack, stepForward } from './.build/jumpHistory.mjs';

const all = () => true;

test('jumps A -> B -> C: Ctrl+O goes to B then A, Ctrl+I to B then C, and no further either way', () => {
  let h = recordJump(emptyHistory(), 'A', 'B');
  h = recordJump(h, 'B', 'C');
  let r = stepBack(h, 'C', all); assert.equal(r.to, 'B'); h = r.h;
  r = stepBack(h, 'B', all); assert.equal(r.to, 'A'); h = r.h;
  r = stepBack(h, 'A', all); assert.equal(r.to, null);
  r = stepForward(h, all); assert.equal(r.to, 'B'); h = r.h;
  r = stepForward(h, all); assert.equal(r.to, 'C'); h = r.h;
  assert.equal(stepForward(h, all).to, null);
});

test('a jump made after going back drops the entries ahead', () => {
  let h = recordJump(recordJump(emptyHistory(), 'A', 'B'), 'B', 'C');
  h = stepBack(h, 'C', all).h;                // - at B
  h = recordJump(h, 'B', 'D');
  assert.deepEqual(h.list, ['A', 'B', 'D']);
  assert.equal(stepForward(h, all).to, null);
  assert.equal(stepBack(h, 'D', all).to, 'B');
});

test('moved on by h/j/k/l since the last jump: Ctrl+O comes back to the jump target, Ctrl+I returns to where the focus was', () => {
  let h = recordJump(emptyHistory(), 'A', 'B');
  // - the focus walked from B to E with h/j/k/l: not jumps
  let r = stepBack(h, 'E', all);
  assert.equal(r.to, 'B'); h = r.h;
  r = stepForward(h, all);
  assert.equal(r.to, 'E');
});

test('a deleted node is passed over both ways', () => {
  let h = recordJump(recordJump(emptyHistory(), 'A', 'B'), 'B', 'C');
  const alive = id => id !== 'B';
  let r = stepBack(h, 'C', alive);
  assert.equal(r.to, 'A'); h = r.h;
  assert.equal(stepForward(h, alive).to, 'C');
});

test('at most HISTORY_MAX entries, the oldest dropped; a jump to the node already on is none', () => {
  let h = emptyHistory();
  for (let k = 0; k < HISTORY_MAX + 30; k++) h = recordJump(h, `n${k}`, `n${k + 1}`);
  assert.equal(h.list.length, HISTORY_MAX);
  assert.equal(h.list.at(-1), `n${HISTORY_MAX + 30}`);
  assert.equal(h.i, HISTORY_MAX - 1);
  assert.deepEqual(recordJump(h, 'x', 'x'), h);
});
