import type { CanvasMark } from '../../shared/types';

/**
 * The canvas's bookmarks: a list of marks per key. m{x} adds the focused node to list x (a node already in it
 * keeps its place and takes the view it is marked with now); `{x} goes to the next node in it, after the
 * focused one when that is in the list, else to the first, round to the start after the last; dm{x} takes
 * the focused node out. A file written before the lists holds one mark per key: it reads as a list of one.
 */

export type MarkLists = Record<string, CanvasMark[]>;

const isMark = (v: unknown): v is CanvasMark =>
  typeof v === 'object' && v !== null && 'viewport' in v && typeof (v as CanvasMark).viewport === 'object';

/** - the lists in a saved bookmarks map, old single marks as lists of one; `` ` `` and anything else dropped */
export function readMarkLists(saved: Record<string, unknown> | null | undefined): MarkLists {
  const out: MarkLists = {};
  for (const [key, v] of Object.entries(saved ?? {})) {
    if (key === '`') continue;
    const list = (Array.isArray(v) ? v : [v]).filter(isMark);
    if (list.length) out[key] = list;
  }
  return out;
}

/** - `mark` added to list `key`: at its end, or in its own place when its node is in the list already */
export function addMark(lists: MarkLists, key: string, mark: CanvasMark): MarkLists {
  const list = lists[key] ?? [];
  const at = mark.nodeId === null ? -1 : list.findIndex(m => m.nodeId === mark.nodeId);
  const next = at >= 0 ? list.map((m, i) => (i === at ? mark : m)) : [...list, mark];
  return { ...lists, [key]: next };
}

/** - node `nodeId` taken out of list `key`; a list left empty goes */
export function removeMark(lists: MarkLists, key: string, nodeId: string | null): MarkLists {
  const list = (lists[key] ?? []).filter(m => m.nodeId !== nodeId);
  const { [key]: _gone, ...rest } = lists;
  return list.length ? { ...rest, [key]: list } : rest;
}

/**
 * The mark `{x} goes to in `list`: the next one after the focused node's (`focused`, when it is in the list),
 * round to the start, else the first; a mark whose node is gone (`exists` false) is passed over. Null when
 * none is left.
 */
export function nextMark(list: CanvasMark[], focused: string | null, exists: (id: string) => boolean): CanvasMark | null {
  const usable = (m: CanvasMark) => m.nodeId === null || exists(m.nodeId);
  const at = focused === null ? -1 : list.findIndex(m => m.nodeId === focused);
  for (let k = 1; k <= list.length; k++) {
    const m = list[(at + k + list.length) % list.length];
    if (usable(m) && !(at >= 0 && m.nodeId === focused && list.length > 1)) return m;
  }
  return null;
}
