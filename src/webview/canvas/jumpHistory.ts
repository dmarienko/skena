/**
 * The canvas's focus history: Ctrl+O goes back one node at a time through every node the focus was on,
 * Ctrl+I forward again. Every move of the focus is an entry: h/j/k/l, a mark, `` ` ``, search, a jump
 * tag, the looking glass, gg / G, a reference, a click. A move made after going back drops the entries
 * ahead, as a browser does; at most HISTORY_MAX are kept, the oldest dropped first; a node met twice in a
 * row is one entry. When the focus is on a node the history does not end at (a selection made by a
 * modifier click or a drag), going back first adds that node, so Ctrl+I returns to it. Nodes deleted
 * since are passed over.
 */

export interface JumpHistory {
  list: string[];
  /** - the entry the focus is at; -1 with none */
  i: number;
}

export const HISTORY_MAX = 100;

export const emptyHistory = (): JumpHistory => ({ list: [], i: -1 });

function capped(list: string[], i: number): JumpHistory {
  const drop = Math.max(0, list.length - HISTORY_MAX);
  return { list: list.slice(drop), i: i - drop };
}

function pushed(list: string[], id: string): string[] {
  return list[list.length - 1] === id ? list : [...list, id];
}

/** - a jump from `from` (the node focused before; null with none) to `to` */
export function recordJump(h: JumpHistory, from: string | null, to: string): JumpHistory {
  if (from === to) return h;
  let list = h.list.slice(0, h.i + 1);
  if (from) list = pushed(list, from);
  list = pushed(list, to);
  return capped(list, list.length - 1);
}

/** - Ctrl+O from the focused node `current`: the history after it, and the node to go to (null: none) */
export function stepBack(h: JumpHistory, current: string | null, exists: (id: string) => boolean): { h: JumpHistory; to: string | null } {
  let { list, i } = h;
  // - moved on since the entry it is at: that node first, so Ctrl+I comes back to it
  if (current && list[i] !== current) {
    list = pushed(list.slice(0, i + 1), current);
    i = list.length - 1;
    ({ list, i } = capped(list, i));
  }
  for (let k = i - 1; k >= 0; k--) {
    if (exists(list[k]) && list[k] !== current) return { h: { list, i: k }, to: list[k] };
  }
  return { h: { list, i }, to: null };
}

/** - Ctrl+I: the history after it, and the node to go to (null: none) */
export function stepForward(h: JumpHistory, exists: (id: string) => boolean): { h: JumpHistory; to: string | null } {
  for (let k = h.i + 1; k < h.list.length; k++) {
    if (exists(h.list[k])) return { h: { list: h.list, i: k }, to: h.list[k] };
  }
  return { h, to: null };
}
