/**
 * The looking glass's jump tags: one per node, kept in the .canvas file as the node's `jumpTag`, so a
 * node keeps its tag from one opening to the next. Tags are made of the jump-label keys (skena.vim.
 * jumpLabels without the leader and without h/j/k/l, which move the focus in the glass), one or two of them, and no tag starts with another (typing one is never
 * the start of typing another).
 *
 * Every opening hands out tags to the nodes that have none, in reading order (top to bottom, then left to
 * right), each the shortest one free; a deleted node's tag is free again. One-key tags are handed out
 * only while enough two-key tags are left for every node: with n keys and N nodes at most
 * (n^2 - N) / (n - 1) of them, so on a growing canvas the last nodes in reading order that hold one give it
 * up for two keys. A tag that is not made of the keys, held by an earlier node too, or that another tag
 * starts with, is replaced.
 */

export interface TagNode { id: string; x: number; y: number; tag?: string }

/** - the most one-key tags `n` keys allow with `count` nodes to tag, each node one tag */
export function oneKeyLimit(n: number, count: number): number {
  if (n < 2) return n;
  return Math.max(0, Math.min(n, Math.floor((n * n - count) / (n - 1))));
}

/**
 * A tag for every node, as many as the keys allow (n^2 with n keys; nodes past that get none): the ones
 * they hold where those can stay, else `remembered`'s (a tag a node had earlier this session, for a node an
 * undo brought back without it) when free, else the shortest free one.
 */
export function assignJumpTags(nodes: TagNode[], keys: string[], remembered?: ReadonlyMap<string, string>): Map<string, string> {
  const keySet = new Set(keys);
  const n = keys.length;
  const order = [...nodes].sort((a, b) => a.y - b.y || a.x - b.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const limit = oneKeyLimit(n, order.length);
  const out = new Map<string, string>();
  const singles = new Set<string>();   // - one-key tags held
  const firsts = new Map<string, number>();  // - first keys of two-key tags held, with how many
  const pairs = new Set<string>();
  const valid = (t: string | undefined): t is string =>
    !!t && (t.length === 1 || t.length === 2) && [...t].every(c => keySet.has(c));
  const free = (t: string): boolean => t.length === 1
    ? !singles.has(t) && !firsts.has(t) && singles.size < limit
    : !pairs.has(t) && !singles.has(t[0]);
  const take = (id: string, t: string): void => {
    out.set(id, t);
    if (t.length === 1) singles.add(t);
    else { pairs.add(t); firsts.set(t[0], (firsts.get(t[0]) ?? 0) + 1); }
  };
  // - the tags held, earliest node first: a duplicate, or a one-key tag past the limit, is not kept. A
  //   one-key tag is checked against the two-key tags held, the earlier node keeping its own.
  const held = order.filter(x => valid(x.tag));
  const pairFirsts = new Set(held.filter(x => x.tag!.length === 2).map(x => x.tag![0]));
  for (const x of held) {
    const t = x.tag!;
    if (t.length === 1 && pairFirsts.has(t)) {
      // - another node's two-key tag starts with it: the earliest of them all keeps its tag
      const firstPair = held.find(y => y.tag!.length === 2 && y.tag![0] === t)!;
      if (order.indexOf(firstPair) < order.indexOf(x)) continue;
    }
    if (free(t)) take(x.id, t);
  }
  // - two-key tags dropped above because a one-key tag starting them was kept stay dropped; the rest
  //   of the nodes take a remembered tag, else the shortest free one
  for (const x of order) {
    if (out.has(x.id)) continue;
    const r = remembered?.get(x.id);
    if (valid(r) && free(r)) { take(x.id, r); continue; }
    const one = keys.find(c => free(c));
    if (one) { take(x.id, one); continue; }
    let two: string | undefined;
    for (const a of keys) {
      if (singles.has(a)) continue;
      for (const b of keys) if (!pairs.has(a + b)) { two = a + b; break; }
      if (two) break;
    }
    if (two) take(x.id, two);
  }
  return out;
}
