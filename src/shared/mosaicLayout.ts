import type { EngineNode, Patches } from './layoutEngine';
import { MOSAIC, CODE_LINE_H_ESTIMATE, CODE_CHROME_ESTIMATE } from './constants';
import { snapGrid } from './grid';
import { deriveLanes, sortLanes, isGroup } from './sectionLanes';
import type { CanvasData, CanvasNode } from './types';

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

/**
 * A new canvas under skena.mosaic.default: one with no nodes on which the mosaic was never turned on or off
 * gets both flags; any other canvas comes back as it is (the same object)
 */
export function startMosaic(c: CanvasData): CanvasData {
  if (c.nodes.length > 0 || c.metadata?.layout !== undefined || c.metadata?.sectionSpacing !== undefined) return c;
  return { ...c, metadata: { ...c.metadata, layout: 'mosaic', sectionSpacing: 'mosaic' } };
}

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

// - as layoutEngine's isMember: an output rides with its cell, and a kernel node is parked by hand
const isMember = (n: { id: string; type: string }, owners: Map<string, string>): boolean => !owners.has(n.id) && n.type !== 'kernel';

/**
 * Lay out one section on the mosaic by rule A with one x per column. Returns a patch (x, y, w, h) for every
 * node whose box changes; an empty object when the section is laid out already.
 */
export function mosaicSection(input: EngineNode[], opts: MosaicOpts = {}): Patches {
  const owners = ownersOf(input);
  const outputIdOf = new Map([...owners].map(([o, c]) => [c, o] as const));
  const byId = new Map(input.map(n => [n.id, n] as const));
  const movers = new Set(opts.moverIds ?? []);
  const members = input.filter(n => isMember(n, owners));
  if (members.length === 0) return {};
  const cols = (n: EngineNode) => colsFor(n.w);
  const rows = (n: EngineNode) => (n.type === 'noderef' ? 1 : rowsFor(n.h));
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
  let start = 0;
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
      put(n, start * PITCH_X, row * PITCH_Y, spanW(cols(n)), heightOf(n.type, r));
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

// - the column `id` stands in: its start index, its members' width and its widest output, in columns
function columnAround(nodes: EngineNode[], id: string): { start: number; memberCols: number; outCols: number; starts: number[] } | null {
  const owners = ownersOf(nodes);
  const node = nodes.find(n => n.id === id);
  if (!node || !isMember(node, owners)) return null;
  const members = nodes.filter(n => isMember(n, owners));
  const start = colOf(node.x);
  const list = members.filter(n => colOf(n.x) === start);
  const byId = new Map(nodes.map(n => [n.id, n] as const));
  const outCols = Math.max(0, ...list.map(n => { const o = n.outputNodeId ? byId.get(n.outputNodeId) : undefined; return o && owners.get(o.id) === n.id ? colsFor(o.w) : 0; }));
  const starts = [...new Set(members.map(n => colOf(n.x)))].sort((a, b) => a - b);
  return { start, memberCols: Math.max(...list.map(n => colsFor(n.w))), outCols, starts };
}

/** Where a node added under `fromId` goes: the row under the taller of that node and its output. An output stands for its code cell. */
export function mosaicInsertAfter(nodes: EngineNode[], fromId: string): { x: number; y: number } | null {
  const owners = ownersOf(nodes);
  const afterId = owners.get(fromId) ?? fromId;
  const after = nodes.find(n => n.id === afterId);
  if (!after) return null;
  const outId = [...owners].find(([, c]) => c === afterId)?.[0];
  const out = outId ? nodes.find(n => n.id === outId) : undefined;
  const taken = Math.max(rowsFor(after.h), out ? rowsFor(out.h) : 0);
  return { x: colOf(after.x) * PITCH_X, y: (rowOf(after.y) + taken) * PITCH_Y };
}

/**
 * Where a node added from `anchorId` in direction `dir` goes (`Alt+X`, Ctrl+Shift+hjkl, `O`, a fork, a chat
 * note): J under it, K above it, L in the next column on its row (a new column past its outputs when there
 * is none), H in the previous column on its row (none left of the first column at the origin). An output
 * stands for its code cell.
 */
export function mosaicSlot(nodes: EngineNode[], fromId: string, dir: 'H' | 'J' | 'K' | 'L'): { x: number; y: number } | null {
  const anchorId = ownersOf(nodes).get(fromId) ?? fromId;
  const a = nodes.find(n => n.id === anchorId);
  if (!a) return null;
  if (dir === 'J') return mosaicInsertAfter(nodes, anchorId);
  const y = rowOf(a.y) * PITCH_Y;
  if (dir === 'K') return { x: colOf(a.x) * PITCH_X, y };
  const col = columnAround(nodes, anchorId);
  if (!col) return null;
  if (dir === 'L') {
    const right = col.starts.find(s => s > col.start);
    return { x: (right ?? col.start + col.memberCols + col.outCols) * PITCH_X, y };
  }
  const left = [...col.starts].reverse().find(s => s < col.start);
  if (left !== undefined) return { x: left * PITCH_X, y };
  return col.start > 0 ? { x: (col.start - 1) * PITCH_X, y } : null;
}

/** The box of a code cell's output: right of its column's widest member, on the cell's row. */
export function mosaicOutput(nodes: EngineNode[], codeId: string, existing?: { w: number; h: number }): { x: number; y: number; width: number; height: number } | null {
  const code = nodes.find(n => n.id === codeId);
  const col = columnAround(nodes, codeId);
  if (!code || !col) return null;
  return { x: (col.start + col.memberCols) * PITCH_X, y: rowOf(code.y) * PITCH_Y, width: existing?.w ?? spanW(1), height: existing?.h ?? spanH(1) };
}

/**
 * Shift+hjkl on a pinned node: the point to move it to before re-stacking. J/K: past the member below /
 * onto the member above, so the two swap; K on a column's top member: one row up, the column following,
 * down to `topRow` (the section's first row); H/L: the previous / next column, on its row. Null when there
 * is nothing to swap with or no row or column that way. An output stands for its code cell.
 */
export function mosaicStep(nodes: EngineNode[], fromId: string, key: 'H' | 'J' | 'K' | 'L', topRow = 0): { x: number; y: number } | null {
  const owners = ownersOf(nodes);
  const id = owners.get(fromId) ?? fromId;
  const n = nodes.find(q => q.id === id);
  if (!n) return null;
  if (key === 'H' || key === 'L') return mosaicSlot(nodes, id, key);
  const column = nodes.filter(q => isMember(q, owners) && colOf(q.x) === colOf(n.x)).sort((p, q) => p.y - q.y);
  const i = column.findIndex(q => q.id === id);
  if (i < 0) return null;
  const other = column[key === 'J' ? i + 1 : i - 1];
  if (!other) return key === 'K' && rowOf(n.y) > topRow ? { x: n.x, y: (rowOf(n.y) - 1) * PITCH_Y } : null;
  return { x: n.x, y: (rowOf(other.y) + (key === 'J' ? 1 : 0)) * PITCH_Y };
}

const ONE_CELL = new Set(['link', 'noderef', 'portal']);

// - a node reference holds one row of its column but is drawn this tall at the top of its cell
export const NODEREF_STRIP_H = 64;
const heightOf = (type: string, rows: number): number => (type === 'noderef' ? NODEREF_STRIP_H : spanH(rows));

// - the size a node takes when a canvas is converted, in cells
function convertedSize(n: CanvasNode, isOutput: boolean): { cols: number; rows: number } {
  // - a size set by hand on an earlier mosaic: its own, in whole cells, without the auto-fit caps
  if (n.handSized === true) return { cols: colsFor(n.width), rows: n.type === 'noderef' ? 1 : rowsFor(n.height) };
  if (n.type === 'code') return { cols: 1, rows: estimateCodeRows((n as { code?: string }).code ?? '') };
  if (isOutput) return { cols: colsFor(n.width, OUTPUT_MAX_COLS), rows: rowsFor(n.height, FIT_MAX_ROWS) };
  if (ONE_CELL.has(n.type)) return { cols: 1, rows: 1 };
  return { cols: colsFor(n.width), rows: rowsFor(n.height, FIT_MAX_ROWS) };
}

/**
 * Turn a canvas into a mosaic canvas (spec section 3): every section laid out by rule A with one x per
 * column, sections stacked on row lines, `metadata.layout` and `metadata.sectionSpacing` set. Returns a new
 * canvas; edges are unchanged.
 */
export function convertToMosaic(canvas: CanvasData): CanvasData {
  const now = Date.now();
  const lanes = sortLanes(canvas.metadata?.sections?.length ? canvas.metadata.sections : [{ id: `sec-${now.toString(36)}`, y: 0, createdAt: now }]);
  const shaped = canvas.nodes.filter(n => !isGroup(n));
  const owners = ownersOf(shaped.map(n => ({ id: n.id, type: n.type, x: n.x, y: n.y, w: n.width, h: n.height, outputNodeId: (n as { outputNodeId?: string }).outputNodeId })));
  const outputIdOf = new Map([...owners].map(([o, c]) => [c, o] as const));
  const byId = new Map(shaped.map(n => [n.id, n] as const));
  const placed = new Map<string, { x: number; y: number; width: number; height: number }>();
  const derived = deriveLanes(shaped, lanes);
  let topRow = 0;
  const laneY = new Map<string, number>();

  for (const lane of derived) {
    laneY.set(lane.id, topRow * PITCH_Y);
    const members = lane.memberIds.map(id => byId.get(id)!).filter(n => n && isMember(n, owners));
    const groups = new Map<number, CanvasNode[]>();
    for (const n of members) { const k = snapGrid(n.x); const g = groups.get(k); if (g) g.push(n); else groups.set(k, [n]); }
    const columns = [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([, list]) => list.sort((a, b) => a.y - b.y || a.id.localeCompare(b.id)));
    // - row inside this section of every node placed so far in it, with its y today
    const rowInSection = new Map<string, number>();
    const today: { id: string; y: number }[] = [];
    // - nodes of the columns already placed: as in ridersOf, only a source left of the target's column holds it
    const done = new Set<string>();
    // - the row an edge holds `n` on: the leftmost source, ties to the lower id, as ridersOf picks it
    const heldRow = (n: CanvasNode): number | undefined => {
      let best: string | undefined;
      for (const e of canvas.edges) {
        if (e.keepRow !== true || e.toNode !== n.id || (e.fromSide ?? 'right') !== 'right' || (e.toSide ?? 'left') !== 'left') continue;
        const src = owners.get(e.fromNode) ?? e.fromNode;
        if (!done.has(src)) continue;
        const x = placed.get(src)!.x, bx = best === undefined ? Infinity : placed.get(best)!.x;
        if (x < bx || (x === bx && src < best!)) best = src;
      }
      return best === undefined ? undefined : rowInSection.get(best);
    };
    let start = 0, contentRows = 0;
    for (const list of columns) {
      const sizes = list.map(n => convertedSize(n, false));
      const memberCols = Math.max(...sizes.map(s => s.cols));
      let outCols = 0, row = 0;
      list.forEach((n, i) => {
        const held = heldRow(n);
        if (i === 0) {
          if (held !== undefined) row = held;
          else {
            const level = today.filter(t => t.y <= n.y).sort((a, b) => b.y - a.y)[0];
            row = level ? rowInSection.get(level.id)! : 0;
          }
        } else if (held !== undefined) row = Math.max(row, held);
        const s = sizes[i];
        placed.set(n.id, { x: start * PITCH_X, y: (topRow + row) * PITCH_Y, width: spanW(s.cols), height: heightOf(n.type, s.rows) });
        rowInSection.set(n.id, row);
        today.push({ id: n.id, y: n.y });
        let taken = s.rows;
        const o = byId.get(outputIdOf.get(n.id) ?? '');
        if (o) {
          const os = convertedSize(o, true);
          placed.set(o.id, { x: (start + memberCols) * PITCH_X, y: (topRow + row) * PITCH_Y, width: spanW(os.cols), height: spanH(os.rows) });
          rowInSection.set(o.id, row);
          today.push({ id: o.id, y: o.y });
          outCols = Math.max(outCols, os.cols);
          taken = Math.max(taken, os.rows);
        }
        row += taken;
        contentRows = Math.max(contentRows, row);
      });
      for (const n of list) done.add(n.id);
      start += memberCols + outCols;
    }
    topRow += lane.folded ? 1 : Math.max(2, contentRows);
  }

  const nodes = canvas.nodes.map(n => { const p = placed.get(n.id); return p ? { ...n, ...p } : n; });
  const sections = lanes.map(l => ({ ...l, y: laneY.get(l.id) ?? l.y }));
  return { ...canvas, nodes, metadata: { ...canvas.metadata, sections, layout: 'mosaic', sectionSpacing: 'mosaic' } };
}
