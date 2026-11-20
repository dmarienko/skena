// - run: npx esbuild src/webview/canvas/nodeJumpTags.ts --bundle --format=esm --platform=node --outfile=tests/.build/nodeJumpTags.mjs && node --test tests/jump-tags.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { assignJumpTags, oneKeyLimit } from './.build/nodeJumpTags.mjs';

const KEYS = [...'asdfghjklqwertyuiopzxcvbnm'];
const at = (id, x, y, tag) => ({ id, x, y, ...(tag ? { tag } : {}) });
const asList = (m, nodes) => nodes.map(n => m.get(n.id));
// - no tag is the start of another, and none is held twice
const unambiguous = tags => {
  const all = [...tags];
  assert.equal(new Set(all).size, all.length, 'every tag once');
  for (const a of all) for (const b of all) if (a !== b) assert.ok(!b.startsWith(a), `${b} starts with ${a}`);
};

test('a canvas without tags gets one key each, in reading order, home row first', () => {
  const nodes = [at('c', 500, 0), at('a', 0, 0), at('b', 0, 300), at('d', 900, 300)];
  const m = assignJumpTags(nodes, KEYS);
  assert.deepEqual([m.get('a'), m.get('c'), m.get('b'), m.get('d')], ['a', 's', 'd', 'f']);
});

test('tags held are kept; a new node takes the shortest free one, a deleted node’s tag among them', () => {
  const nodes = [at('n1', 0, 0, 'a'), at('n2', 100, 0, 'd'), at('n3', 200, 0, 'f')];
  // - 's' was the tag of a node now deleted: free again
  const m = assignJumpTags([...nodes, at('new', 0, 500)], KEYS);
  assert.deepEqual(asList(m, nodes), ['a', 'd', 'f']);
  assert.equal(m.get('new'), 's');
});

test('a tag held twice stays with the node earlier in reading order; the other gets a free one', () => {
  const m = assignJumpTags([at('copy', 0, 900, 'a'), at('orig', 0, 0, 'a')], KEYS);
  assert.equal(m.get('orig'), 'a');
  assert.equal(m.get('copy'), 's');
});

test('a tag not made of the keys (the leader, an old alphabet) is replaced', () => {
  const m = assignJumpTags([at('x', 0, 0, ';'), at('y', 0, 100, 'A1')], KEYS);
  assert.deepEqual([m.get('x'), m.get('y')], ['a', 's']);
});

test('with 400 nodes there are at most 11 one-key tags, every node is tagged, and no tag starts another', () => {
  const nodes = Array.from({ length: 400 }, (_, i) => at(`n${i}`, (i % 20) * 100, Math.floor(i / 20) * 100));
  const m = assignJumpTags(nodes, KEYS);
  assert.equal(oneKeyLimit(26, 400), 11);
  assert.equal(m.size, 400);
  assert.equal([...m.values()].filter(t => t.length === 1).length, 11);
  unambiguous(m.values());
});

test('a canvas growing past the limit: the last one-key holders in reading order give theirs up', () => {
  const first = Array.from({ length: 26 }, (_, i) => at(`n${i}`, i * 100, 0));
  const m1 = assignJumpTags(first, KEYS);
  assert.equal([...m1.values()].filter(t => t.length === 1).length, 26);
  const grown = [...first.map(n => ({ ...n, tag: m1.get(n.id) })), ...Array.from({ length: 374 }, (_, i) => at(`m${i}`, (i % 20) * 100, 1000 + Math.floor(i / 20) * 100))];
  const m2 = assignJumpTags(grown, KEYS);
  // - the first 11 in reading order keep their one key
  assert.deepEqual(first.slice(0, 11).map(n => m2.get(n.id)), first.slice(0, 11).map(n => m1.get(n.id)));
  assert.ok(first.slice(11).every(n => m2.get(n.id).length === 2));
  assert.equal(m2.size, 400);
  unambiguous(m2.values());
});

test('a node an undo brought back without its tag gets the tag it had, when that is free', () => {
  const m = assignJumpTags([at('n1', 0, 0, 'a'), at('back', 0, 100)], KEYS, new Map([['back', 'k']]));
  assert.equal(m.get('back'), 'k');
});
