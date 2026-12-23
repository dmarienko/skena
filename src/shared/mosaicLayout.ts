import type { EngineNode, Patches } from './layoutEngine';
import { MOSAIC, CODE_LINE_H_ESTIMATE, CODE_CHROME_ESTIMATE } from './constants';

/**
 * The mosaic layout of a canvas whose metadata has `layout: "mosaic"` (spec 2026-12-23-mosaic-grid-design.md):
 * every node sits on a cell corner and is a whole number of cells wide and tall. Pure functions over node
 * arrays, shared by the webview, the host and the MCP server.
 */

export const PITCH_X = MOSAIC.cellW + MOSAIC.gap;
export const PITCH_Y = MOSAIC.cellH + MOSAIC.gap;
// - auto-fit caps; a size set by hand has none
export const FIT_MAX_ROWS = 5;
export const OUTPUT_MAX_COLS = 3;

export const isMosaic = (c: { metadata?: { layout?: string } } | undefined): boolean => c?.metadata?.layout === 'mosaic';

export const spanW = (cols: number): number => cols * MOSAIC.cellW + (cols - 1) * MOSAIC.gap;
export const spanH = (rows: number): number => rows * MOSAIC.cellH + (rows - 1) * MOSAIC.gap;

export function colsFor(px: number, max = Infinity): number {
  let n = 1;
  while (n < max && spanW(n) < px) n++;
  return n;
}

export function rowsFor(px: number, max = Infinity): number {
  let n = 1;
  while (n < max && spanH(n) < px) n++;
  return n;
}

export const nearestCols = (px: number): number => Math.max(1, Math.round((px + MOSAIC.gap) / PITCH_X));
export const nearestRows = (px: number): number => Math.max(1, Math.round((px + MOSAIC.gap) / PITCH_Y));

export const colOf = (x: number): number => Math.max(0, Math.round(x / PITCH_X));
export const rowOf = (y: number): number => Math.max(0, Math.round(y / PITCH_Y));

// - `needPx` is what the cell reports through skena:codeHeight: its lines plus header and status bar
export const codeRowsFor = (needPx: number): number => rowsFor(needPx, FIT_MAX_ROWS);

export const estimateCodeRows = (code: string): number =>
  codeRowsFor(code.split('\n').length * CODE_LINE_H_ESTIMATE + CODE_CHROME_ESTIMATE);

export interface MosaicOpts {
  /** - target id → source id: the nodes an edge holds on another node's row (layoutEngine's ridersOf) */
  riders?: Map<string, string>;
  /** - nodes just dropped, added or moved: they choose their column by where they are */
  moverIds?: Iterable<string>;
  /** - where the moved nodes were before the move: a column whose top node moved keeps its top row */
  draggedFrom?: Map<string, { x: number; y: number }>;
}

// - output id → code cell id, as layoutEngine's outputOwners
export function ownersOf(nodes: EngineNode[]): Map<string, string> {
  const ids = new Set(nodes.map(n => n.id));
  const owners = new Map<string, string>();
  for (const n of nodes) if (n.type === 'code' && n.outputNodeId && ids.has(n.outputNodeId)) owners.set(n.outputNodeId, n.id);
  return owners;
}

/**
 * Lay out one section on the mosaic by rule A with one x per column. Returns a patch (x, y, w, h) for every
 * node whose box changes; an empty object when the section is laid out already.
 */
export function mosaicSection(input: EngineNode[], opts: MosaicOpts = {}): Patches {
  const owners = ownersOf(input);
  const outputIdOf = new Map([...owners].map(([o, c]) => [c, o] as const));
  const byId = new Map(input.map(n => [n.id, n] as const));
  const movers = new Set(opts.moverIds ?? []);
  const members = input.filter(n => !owners.has(n.id));
  if (members.length === 0) return {};
  const cols = (n: EngineNode) => colsFor(n.w);
  const rows = (n: EngineNode) => rowsFor(n.h);
  const outputOf = (n: EngineNode) => { const id = outputIdOf.get(n.id); return id ? byId.get(id) : undefined; };

  const groups = new Map<number, EngineNode[]>();
  const join = (key: number, n: EngineNode) => { const g = groups.get(key); if (g) g.push(n); else groups.set(key, [n]); };
  for (const n of members) if (!movers.has(n.id)) join(colOf(n.x), n);
  const spans = [...groups.entries()].map(([start, list]) => {
    const memberEnd = start + Math.max(...list.map(cols));
    const outCols = Math.max(0, ...list.map(n => { const o = outputOf(n); return o ? cols(o) : 0; }));
    return { start, memberEnd, end: memberEnd + outCols };
  });
  for (const n of members) {
    if (!movers.has(n.id)) continue;
    const c = colOf(n.x);
    const hit = spans.find(s => c >= s.start && c < s.end);
    // - on a column's members: join it; on its outputs: a new column right after it; elsewhere: a column of its own
    join(!hit ? c : c < hit.memberEnd ? hit.start : hit.start + 0.5, n);
  }

  const order = (a: EngineNode, b: EngineNode) =>
    rowOf(a.y) - rowOf(b.y) || Number(movers.has(b.id)) - Number(movers.has(a.id)) || a.y - b.y || a.id.localeCompare(b.id);
  const columns = [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([key, list]) => ({ key, list: [...list].sort(order) }));
  // - the rows the movers left, per column: a column a node moved out of, or down within, still starts there
  const leftRow = new Map<number, number>();
  for (const [id, from] of opts.draggedFrom ?? []) {
    if (!movers.has(id)) continue;
    const c = colOf(from.x), r = rowOf(from.y);
    leftRow.set(c, Math.min(leftRow.get(c) ?? r, r));
  }

  const patches: Patches = {};
  const put = (n: EngineNode, x: number, y: number, w: number, h: number) => {
    if (n.x !== x || n.y !== y || n.w !== w || n.h !== h) patches[n.id] = { x, y, w, h };
  };
  const rowAt = new Map<string, number>();
  let start = Math.floor(columns[0].key);
  for (const { key, list } of columns) {
    const memberCols = Math.max(...list.map(cols));
    let outCols = 0;
    let row = 0;
    list.forEach((n, i) => {
      const src = opts.riders?.get(n.id);
      const held = src !== undefined ? rowAt.get(src) : undefined;
      if (i === 0) row = held ?? Math.min(rowOf(n.y), leftRow.get(key) ?? Infinity);
      else if (held !== undefined) row = Math.max(row, held);
      const r = rows(n);
      put(n, start * PITCH_X, row * PITCH_Y, spanW(cols(n)), spanH(r));
      rowAt.set(n.id, row);
      let taken = r;
      const o = outputOf(n);
      if (o) {
        const oc = cols(o), or = rows(o);
        put(o, (start + memberCols) * PITCH_X, row * PITCH_Y, spanW(oc), spanH(or));
        rowAt.set(o.id, row);
        outCols = Math.max(outCols, oc);
        taken = Math.max(taken, or);
      }
      row += taken;
    });
    start += memberCols + outCols;
  }
  return patches;
}
