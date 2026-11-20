// - run: npx esbuild src/webview/canvas/markLists.ts --bundle --format=esm --platform=node --outfile=tests/.build/markLists.mjs && node --test tests/mark-lists.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { addMark, nextMark, readMarkLists, removeMark } from './.build/markLists.mjs';

const v = (zoom = 1) => ({ x: 0, y: 0, zoom });
const mk = (nodeId, zoom) => ({ nodeId, viewport: v(zoom) });
const ids = list => list.map(m => m.nodeId);
const all = () => true;

test('m{x} adds to the list of x; a node already in it keeps its place and takes the new view', () => {
  let l = addMark({}, 'a', mk('A'));
  l = addMark(l, 'a', mk('B'));
  l = addMark(l, 'a', mk('C'));
  l = addMark(l, 'a', mk('A', 0.5));
  assert.deepEqual(ids(l.a), ['A', 'B', 'C']);
  assert.equal(l.a[0].viewport.zoom, 0.5);
});

test('`{x} goes to the first with the focus elsewhere, then on through the list and round to the start', () => {
  const list = [mk('A'), mk('B'), mk('C')];
  assert.equal(nextMark(list, 'Z', all).nodeId, 'A');
  assert.equal(nextMark(list, null, all).nodeId, 'A');
  assert.equal(nextMark(list, 'A', all).nodeId, 'B');
  assert.equal(nextMark(list, 'B', all).nodeId, 'C');
  assert.equal(nextMark(list, 'C', all).nodeId, 'A');
});

test('a mark whose node is gone is passed over; none left gives none', () => {
  const list = [mk('A'), mk('B'), mk('C')];
  const alive = id => id !== 'B';
  assert.equal(nextMark(list, 'A', alive).nodeId, 'C');
  assert.equal(nextMark([mk('B')], null, alive), null);
});

test('dm{x} takes the node out of the list; an emptied list goes', () => {
  let l = { a: [mk('A'), mk('B')], b: [mk('C')] };
  l = removeMark(l, 'a', 'A');
  assert.deepEqual(ids(l.a), ['B']);
  l = removeMark(l, 'b', 'C');
  assert.equal('b' in l, false);
});

test('a bookmarks file from before the lists reads as lists of one; the previous-node register is left out', () => {
  const l = readMarkLists({ a: mk('A'), b: [mk('B'), mk('C')], '`': mk('P'), junk: 3 });
  assert.deepEqual(Object.keys(l).sort(), ['a', 'b']);
  assert.deepEqual(ids(l.a), ['A']);
  assert.deepEqual(ids(l.b), ['B', 'C']);
});
