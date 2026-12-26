import { GRID, NODE_SIZE, CODE_MIN_H, CODE_MAX_H, CODE_H_STEP, CODE_LINE_H_ESTIMATE, CODE_CHROME_ESTIMATE, OUTPUT_MIN_W, OUTPUT_MAX_H, OUTPUT_DEFAULT_H, NOTE_LINE_H_ESTIMATE, NOTE_CHARS_PER_LINE_ESTIMATE, NOTE_MATH_LINES_ESTIMATE, NOTE_CHROME_ESTIMATE } from './constants';
import { snapGrid } from './grid';
import { deriveLanes, isGroup, type SectionLane } from './sectionLanes';
import { mosaicSection, isMosaic } from './mosaicLayout';
import type { CanvasData } from './types';

/**
 * The layout engine of one section (spec 2026-09-08-layout-engine-design.md).
 * A column = every node of the section sharing a snapped x, whatever its type, ordered by y; the two
 * exceptions are an output cell, which rides with the code cell that names it in `outputNodeId`, and
 * a kernel badge, which is a marker the user parks anywhere. A pair = a column + its output column
 * (only a code cell has an output). Every function is pure and returns only what changed.
 */

export interface EngineNode { id: string; type: string; x: number; y: number; w: number; h: number; outputNodeId?: string }
// - `w`/`h`: only the mosaic layout (mosaicLayout.ts) sends a size
export interface Patch { x: number; y: number; w?: number; h?: number }
export type Patches = Record<string, Patch>;
export interface Column { x: number; width: number; cellIds: string[] }
export interface Pair { column: Column; outputX: number; outputW: number; right: number; hasOutput: boolean }
// - `report` is filled in by the call: `capped` says the bump walk stopped with overlaps still
//   there (a dense section), so the caller can tell the user to reflow. `maxSteps` overrides how
//   many steps that walk gets (default `nodes.length * 4 + 32`), which is how the cap is tested.
// - `riders` is the anchoring of §3.5: target id → source id, one entry per node that keeps
//   another node's row. Every caller builds it from the canvas edges with `ridersOf` below.
// - `hanging` = the nodes that move down with a node (§3.5): source id → target ids. Every caller
//   builds it from the canvas edges with `hangingBelow` below.
// - `draggedFrom` = where each node the user dragged sat before the drag. The call sees them already
//   moved, so without it the nodes hanging below a node dragged down would stay where they are.
// - `resized` = the movers whose size changed, by hand or by typing in them. A resized node does not
//   move, nor does the code cell of a resized output: the user is typing in it or holding its edge, so
//   what it now reaches moves instead. It does not go to a row an edge holds it on, does not pack up its
//   column, and does not yield to a bump. A resized output is not a moved output (§3.5): it pushes what
//   it grows onto with the ordinary bumps, and no column moves right to make room for it.
// - `insertedIds`: movers the operation put right under the node they were added from (`insertAfter`:
//   `o`, a downward add, an MCP add with `after`). On a y tie with a node held to another row they go
//   first, as a node the user dropped there does (§3.5).
// - `kept`: new nodes that keep the x and y they were put at, as a resized node does: what they cover
//   moves instead (a code cell with its output). A node added from another one (`o`, beside, a paste)
//   lands exactly where it was put; without this, an output of another column on the slot sent it
//   past every output below it (decided by the user 2026-11-22: every new node is placed predictably).
// - `mosaic`: the canvas has `layout: "mosaic"`; mosaicLayout.ts lays the section out instead
export interface LayoutOpts { moverIds?: Iterable<string>; columnX?: number; riders?: Map<string, string>; hanging?: Map<string, string[]>; draggedFrom?: Map<string, { x: number; y: number }>; insertedIds?: Iterable<string>; resized?: Iterable<string>; kept?: Iterable<string>; report?: { capped?: boolean }; maxSteps?: number; mosaic?: boolean }

// - what a column pack needs from the call around it (§3.5): `held` = the movers, their pair partners
//   and the riders of the packed columns (a rider goes under these); `noBump` = the nodes no bump
//   will move in this call; `placed` = the riders this call has already put on their rows;
//   `headY` = where a column head starts each round, the y it had when these rounds began (none: its
//   current y); `reflow` = the pack is Reflow's, where no bump runs after it (§3.4); `movedOutputs` =
//   the output cells among the movers, bar the resized ones (a new output is one): each goes under a
//   node held to another cell's row in a packed column, with its code cell; `wentUnder` = the held
//   nodes such a code cell went under in this call, whose columns keep their x (§3.5); `hanging` = the
//   nodes that move down with a node (`LayoutOpts.hanging`); `movers` = the call's movers, `dropped` = those
//   the user dropped (`LayoutOpts.draggedFrom`), `startY` = every node's y when the call began,
//   `stays` = the resized nodes and the code cells of resized outputs, which keep x and y.
interface PackSets { held: Set<string>; noBump: Set<string>; placed: Set<string>; headY?: Map<string, number>; reflow?: boolean; movedOutputs?: Set<string>; wentUnder?: Set<string>; hanging?: Map<string, string[]>; movers?: Set<string>; dropped?: Set<string>; startY?: Map<string, number>; stays?: Set<string> }

const byId = (nodes: EngineNode[]) => new Map(nodes.map(n => [n.id, n] as const));

// - a column x the engine computes is always rounded UP to the grid: deriveColumns snaps x back on
//   the next call, so an off-grid column (a code or output cell of off-grid width puts one there)
//   would move its cells again and a second run would not be a no-op. Up, never down: the gap holds.
const gridUp = (v: number) => Math.ceil(v / GRID) * GRID;

/**
 * Height of a code cell whose content needs `neededPx` (the editor's content height plus the
 * header, border and status bar around it): CODE_H_STEP steps from CODE_MIN_H up to
 * CODE_MAX_H. The caller measures the need, so the cell only grows once the text really no
 * longer fits, and by 50px rather than a whole grid row.
 */
export function codeCellHeight(neededPx: number): number {
  const raw = Math.ceil(Math.max(0, neededPx) / CODE_H_STEP) * CODE_H_STEP;
  return Math.min(CODE_MAX_H, Math.max(CODE_MIN_H, raw));
}

/**
 * What a code cell's text needs in px, for a caller with no editor to measure it: the line count
 * times a line height, plus the chrome the cell puts around the editor (both estimated, see
 * CODE_LINE_H_ESTIMATE in ./constants.ts). The webview measures the real numbers off the live DOM
 * (`CodeNode.reportHeight`) and that replaces this on the user's first edit, so only the CODE_H_STEP
 * of `codeCellHeight` has to absorb the difference. A trailing newline counts as a line, as Monaco
 * shows it.
 */
export function estimateCodeNeedPx(code: string): number {
  const lines = code.split('\n').length;
  return lines * CODE_LINE_H_ESTIMATE + CODE_CHROME_ESTIMATE;
}

/**
 * Height of a text note whose markdown needs `neededPx`: rounded up to the grid, no shorter than a new
 * note (NODE_SIZE.text.h) and no taller than an output cell's cap (OUTPUT_MAX_H). A longer note scrolls.
 */
export function noteHeight(neededPx: number): number {
  return Math.min(OUTPUT_MAX_H, Math.max(NODE_SIZE.text.h, gridUp(neededPx)));
}

/**
 * What a text note's markdown needs in px, for a caller with nothing rendered to measure (see
 * NOTE_LINE_H_ESTIMATE in ./constants.ts). A source line wraps every NOTE_CHARS_PER_LINE_ESTIMATE
 * characters, a blank line counts half a line (the paragraph margin), and a display-math block —
 * `$$ … $$`, or typst's `%%` lines — counts NOTE_MATH_LINES_ESTIMATE lines.
 */
export function estimateNoteNeedPx(text: string): number {
  let lines = 0;
  let closeWith: string | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (closeWith !== null) { if (line.endsWith(closeWith)) closeWith = null; continue; }
    const math = line.startsWith('$$') ? '$$' : line === '%%' ? '%%' : null;
    if (math) {
      lines += NOTE_MATH_LINES_ESTIMATE;
      // - `$$x$$` on one line closes itself
      if (line.length < 4 || !line.endsWith(math)) closeWith = math;
      continue;
    }
    lines += line ? Math.ceil(line.length / NOTE_CHARS_PER_LINE_ESTIMATE) : 0.5;
  }
  return Math.ceil(lines * NOTE_LINE_H_ESTIMATE) + NOTE_CHROME_ESTIMATE;
}

/** Ids of output cells owned by a code cell (the nodes that ride with a cell instead of a column). */
export function outputOwners(nodes: EngineNode[]): Map<string, string> {
  const owners = new Map<string, string>();
  const ids = new Set(nodes.map(n => n.id));
  for (const n of nodes) if (n.type === 'code' && n.outputNodeId && ids.has(n.outputNodeId)) owners.set(n.outputNodeId, n.id);
  return owners;
}

// - a kernel badge is a 140×160 marker the user parks where they like, so it is no column member:
//   as the head of a column it would drag the first code cell up to its own y. It is still a plain
//   box, so the bumps still move it, on its own, to keep it clear of what lands on it.
const isMember = (n: EngineNode, owners: Map<string, string>) => !owners.has(n.id) && n.type !== 'kernel';

/**
 * Which nodes keep another node's row (§3.5): target id → source id. An edge counts when it carries
 * `keepRow: true`, leaves the source's right border and enters the target's left one (a side the file
 * leaves out is that border), and the source's column is strictly left of the target's. An edge with
 * no `keepRow`, or `keepRow: false`, holds nothing. Any two node types count, with
 * these exceptions: the target is a column member — an output cell already takes its code cell's
 * row, a kernel badge is in no column — and the source is not a kernel badge. An output cell as the
 * source stands for its code cell: its row is that cell's
 * row, so the map names the code cell, and that cell's column too has to be left of the target's.
 * Everything else — a bottom-to-top edge down one column, an edge drawn back to the left — stays a
 * drawing and moves nothing. A target several edges point at takes the leftmost source, ties going
 * to the lower id, so the result does not depend on the edge order in the file.
 */
export function ridersOf(nodes: EngineNode[], edges: { fromNode: string; toNode: string; fromSide?: string; toSide?: string; keepRow?: boolean }[]): Map<string, string> {
  const map = byId(nodes);
  const owners = outputOwners(nodes);
  const best = new Map<string, EngineNode>();
  for (const e of edges) {
    if (e.keepRow !== true) continue;
    if ((e.fromSide ?? 'right') !== 'right' || (e.toSide ?? 'left') !== 'left') continue;
    const from = map.get(e.fromNode);
    const to   = map.get(e.toNode);
    if (!from || !to || !isMember(to, owners) || from.type === 'kernel') continue;
    const source = map.get(owners.get(from.id) ?? '') ?? from;
    if (snapGrid(from.x) >= snapGrid(to.x) || snapGrid(source.x) >= snapGrid(to.x)) continue;
    const held = best.get(to.id);
    if (!held || snapGrid(source.x) < snapGrid(held.x) || (snapGrid(source.x) === snapGrid(held.x) && source.id < held.id)) best.set(to.id, source);
  }
  return new Map([...best].map(([target, source]) => [target, source.id] as const));
}

/**
 * Which nodes move down with another node (§3.5): source id → target ids. An edge counts when it
 * leaves the source's bottom border and enters the target's top border, the target's top is at or
 * below the source's bottom, the two x-spans cross, and the two are in different columns (a target in
 * the source's own column packs under it anyway). The target is a column member; the source is not
 * a kernel badge. A pair is left out when the source is held, directly or up
 * the chain, to the target or to a node under the target in its column: the source would then follow
 * the target's row while the target follows the source down.
 * `draggedFrom` (the call's `LayoutOpts.draggedFrom`) puts the dragged nodes back where they were, so
 * the edges are read as they stood before the drag: a node dragged down onto or past a node hanging
 * below it still takes that node along. Which node is held to which stays read from where the nodes
 * are now, as the call reads it.
 */
export function hangingBelow(input: EngineNode[], edges: { fromNode: string; toNode: string; fromSide?: string; toSide?: string; keepRow?: boolean }[], draggedFrom?: Map<string, { x: number; y: number }>): Map<string, string[]> {
  const nodes = draggedFrom ? input.map(n => { const was = draggedFrom.get(n.id); return was ? { ...n, x: was.x, y: was.y } : n; }) : input;
  const map = byId(nodes);
  const now = byId(input);
  const owners = outputOwners(nodes);
  const riders = ridersOf(input, edges);
  const out = new Map<string, string[]>();
  for (const e of edges) {
    if (e.fromSide !== 'bottom' || e.toSide !== 'top') continue;
    const from = map.get(e.fromNode);
    const to = map.get(e.toNode);
    if (!from || !to || !isMember(to, owners) || from.type === 'kernel') continue;
    if (snapGrid(from.x) === snapGrid(to.x) || to.y < from.y + from.h) continue;
    if (from.x >= to.x + to.w || to.x >= from.x + from.w) continue;
    const at = now.get(to.id)!;
    const under = input.filter(n => isMember(n, owners) && snapGrid(n.x) === snapGrid(at.x) && n.y >= at.y);
    if (under.some(n => sourceOf(n.id, from.id, riders))) continue;
    const list = out.get(from.id) ?? [];
    if (!list.includes(to.id)) list.push(to.id);
    out.set(from.id, list);
  }
  return out;
}

/** An edge as `holdsInPlace` reads it: `keepRow` is the field the file stores on the edge (§3.5). */
export interface HoldEdge { id: string; fromNode: string; toNode: string; fromSide?: string; toSide?: string; keepRow?: boolean }

/**
 * Which of the edges named in `tested` can hold their target on the source's row without moving it
 * (§3.5). Every tested edge is read as `keepRow: true`, every other edge as it is stored. A tested edge
 * passes when `ridersOf` then picks its source for the target, and a pack of the target's column with
 * those holds leaves the target's y where it is, and leaves every node of that column the stored edges
 * hold where the same pack without the tested holds leaves it: a node already held to a row keeps it
 * against a new hold. `nodes` = one section.
 */
export function holdsInPlace(nodes: EngineNode[], edges: HoldEdge[], tested: Set<string>, mosaic = false): Set<string> {
  const probe = edges.map(e => (tested.has(e.id) ? { ...e, keepRow: true } : e));
  const riders = ridersOf(nodes, probe);
  const hanging = hangingBelow(nodes, probe);
  const without = edges.map(e => (tested.has(e.id) ? { ...e, keepRow: false } : e));
  const stored = ridersOf(nodes, without);
  const storedHanging = hangingBelow(nodes, without);
  const map = byId(nodes);
  const yIn = (p: Patches, n: EngineNode) => p[n.id]?.y ?? n.y;
  // - the pack without the tested holds, per column
  const bases = new Map<number, Patches>();
  const stays = new Map<string, boolean>();
  const out = new Set<string>();
  for (const e of probe) {
    if (!tested.has(e.id)) continue;
    const source = ridersOf(nodes, [e]).get(e.toNode);
    if (source === undefined || riders.get(e.toNode) !== source) continue;
    let ok = stays.get(e.toNode);
    if (ok === undefined) {
      const t = map.get(e.toNode)!;
      const p = layoutSection(nodes, { columnX: t.x, riders, hanging, mosaic });
      ok = yIn(p, t) === t.y;
      // - only the target's column: a held node elsewhere also moves when its source does
      const x = snapGrid(t.x);
      const mates = [...stored.keys()].map(id => map.get(id)!).filter(n => n.id !== t.id && snapGrid(n.x) === x);
      if (ok && mates.length > 0) {
        const base = bases.get(x) ?? layoutSection(nodes, { columnX: x, riders: stored, hanging: storedHanging, mosaic });
        bases.set(x, base);
        ok = mates.every(n => yIn(p, n) === yIn(base, n));
      }
      stays.set(e.toNode, ok);
    }
    if (ok) out.add(e.id);
  }
  return out;
}

/**
 * `keepRow` for an edge being created, or whose sides changed (§3.5): true only when holding its target
 * moves nothing (`holdsInPlace`), the other edges read as stored. `nodes` = the target's section.
 */
export function keepRowOf(nodes: EngineNode[], edges: HoldEdge[], edge: HoldEdge, mosaic = false): boolean {
  return holdsInPlace(nodes, [...edges.filter(e => e.id !== edge.id), edge], new Set([edge.id]), mosaic).has(edge.id);
}

/**
 * What §3.5 gives a canvas as it is opened: an edge the file stores with no `keepRow`, or with
 * `keepRow: true`, is tested, all such edges read as holding at once, section by section. One that can
 * hold its target where it is, with the target on the source's row, gets (or keeps) `keepRow: true`; a stored `true` that would move its target
 * onto the source's row (the target is off that row: moved by the user before, or pushed by a node above
 * it that grew) becomes `false`, so no later call pulls the target there and pushes its column around.
 * An edge with no field that fails keeps no field. `false` is left alone. A canvas with no sections is
 * read as one. Returns `edges` itself when no edge changes.
 */
export function markKeepRowOnLoad<E extends HoldEdge>(nodes: CanvasShapedNode[], sections: SectionLane[], edges: E[], mosaic = false): E[] {
  const tested = new Set(edges.filter(e => e.keepRow === undefined || e.keepRow === true).map(e => e.id));
  if (tested.size === 0) return edges;
  const groups = sections.length ? deriveLanes(nodes, sections).map(l => new Set(l.memberIds)) : [new Set(nodes.map(n => n.id))];
  const keep = new Set<string>();
  for (const ids of groups) {
    const section = toEngineNodes(nodes.filter(n => ids.has(n.id)));
    const map = byId(section);
    for (const id of holdsInPlace(section, edges, tested, mosaic)) {
      // - a held target off its source's row stays put in a pack, but the next call that moves the source
      //   pulls it onto the row: only a target already on it is held
      const e = edges.find(x => x.id === id)!;
      const source = map.get(ridersOf(section, [{ ...e, keepRow: true }]).get(e.toNode) ?? '');
      const target = map.get(e.toNode);
      if (source && target && snapGrid(source.y) === snapGrid(target.y)) keep.add(id);
    }
  }
  const next = (e: E): E => (e.keepRow === undefined && keep.has(e.id) ? { ...e, keepRow: true } : e.keepRow === true && !keep.has(e.id) ? { ...e, keepRow: false } : e);
  return edges.some(e => next(e) !== e) ? edges.map(next) : edges;
}

/**
 * Columns of a section, left to right; cells top to bottom, a mover first on a tie. Every node type
 * is a column member — a note, a file and a code cell at the same snapped x are one column and pack
 * together. Two are not: an output cell takes its code cell's row (`packColumn`), and a kernel badge
 * is a marker that belongs to no column.
 */
export function deriveColumns(nodes: EngineNode[], movers = new Set<string>()): Column[] {
  const owners = outputOwners(nodes);
  const groups = new Map<number, EngineNode[]>();
  for (const n of nodes) {
    if (!isMember(n, owners)) continue;
    const x = snapGrid(n.x);
    const g = groups.get(x);
    if (g) g.push(n); else groups.set(x, [n]);
  }
  const columns = [...groups.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([x, cells]) => {
      cells.sort((a, b) => a.y - b.y || Number(movers.has(b.id)) - Number(movers.has(a.id)) || a.id.localeCompare(b.id));
      return { x, cells };
    });
  // - a member that reaches over the next column, or stops short of it by less than a gap, does not
  //   set this column's width (§3.4): it is an obstacle that column packs around, not a reason to
  //   send it further right. The width is the widest member that stays clear; a column whose members
  //   all reach over keeps its widest, as before, there being no narrower one to read the pair off.
  return columns.map((c, i) => {
    const nextX = columns[i + 1]?.x;
    const inside = nextX === undefined ? c.cells : c.cells.filter(m => c.x + m.w + GRID <= nextX);
    const widths = (inside.length > 0 ? inside : c.cells).map(m => m.w);
    return { x: c.x, width: Math.max(...widths), cellIds: c.cells.map(m => m.id) };
  });
}

/**
 * Pairs = columns with their output column: x one gap right of the column's width and of every code
 * cell in the column, width = the widest output the column holds, at its REAL width (never clamped: a
 * wide output must not overlap the pair to its right — OUTPUT_MAX_W is for the callers that create or
 * resize an output), floored at OUTPUT_MIN_W. Every column gets a pair; the output column only means
 * something for a column that holds a code cell, since nothing else has an output.
 * `right` is the far edge of the pair as it really sits: the modelled slot (kept for a code column
 * whose cells have not run yet, so a fork clears the outputs to come), or an output the user has
 * parked further right than it. A column with no code cell ends at its own right edge.
 * `hasOutput` says whether any cell of the column has an output node in the section: Reflow keeps
 * the output slot only for such a column (§3.4).
 */
export function derivePairs(nodes: EngineNode[], columns: Column[]): Pair[] {
  const map = byId(nodes);
  return columns.map(column => {
    let outputW = OUTPUT_MIN_W;
    let parked = 0;
    let hasCode = false;
    let hasOutput = false;
    let codeW = 0;
    for (const id of column.cellIds) {
      const cell = map.get(id);
      if (cell?.type === 'code') { hasCode = true; codeW = Math.max(codeW, cell.w); }
      const out = map.get(cell?.outputNodeId ?? '');
      if (out) { hasOutput = true; outputW = Math.max(outputW, out.w); parked = Math.max(parked, out.x + out.w); }
    }
    // - a code cell too wide to set the width (§3.4) still sets the slot: an output never touches its own
    //   code cell
    const outputX = column.x + Math.max(column.width, codeW) + GRID;
    const right = hasCode ? Math.max(outputX + outputW, parked) : column.x + column.width;
    return { column, outputX, outputW, right, hasOutput };
  });
}

// - bottom of a column member's row = the taller of the node and its output (a note has none). An output
//   below its cell's row is left out: a held cell's output that went under the output above it (§3.5)
//   does not push the cells under that cell down.

// - two boxes need a full grid gap between them on at least one axis
function overlaps(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): boolean {
  const sepX = a.x + a.w + GRID <= b.x || b.x + b.w + GRID <= a.x;
  const sepY = a.y + a.h + GRID <= b.y || b.y + b.h + GRID <= a.y;
  return !(sepX || sepY);
}

// - what a column packs around (§3.4): every node of the section that is not one of its members —
//   a wide cell of the column left of it, a note parked across it, another column's output. Three
//   are not obstacles: the members themselves, the outputs of those members (this same pack puts
//   them on their cells' rows, so their old y says nothing), and a kernel badge, which the user
//   parks where they like and the bumps keep clear, as before.
function obstaclesOf(pair: Pair, nodes: EngineNode[], owners: Map<string, string>): EngineNode[] {
  const members = new Set(pair.column.cellIds);
  return nodes.filter(n => !members.has(n.id) && n.type !== 'kernel' && !members.has(owners.get(n.id) ?? ''));
}

/**
 * The row a member takes: `start`, moved under every obstacle it would sit in. `obstacles` comes in
 * y order, so one pass down skips a whole stack of them.
 * An obstacle is in the way when its x-span crosses the member's, and one coming from the LEFT also
 * when it stops within a gap of the column — the same line `deriveColumns` draws for a member that
 * is too wide to set its column's width. A node at or right of the column that merely touches it is
 * not an obstacle: the bumps move it right rather than sending the column under it (§3.2).
 * On y the row has to clear the obstacle by a full grid gap, the distance the bumps ask for
 * everywhere else, so the pack never leaves behind an overlap of its own making.
 * `near` = the nodes no bump will move in this call: these count within a gap on the right too,
 * since the bumps would leave the two where they are.
 */
function rowStart(start: number, x: number, member: EngineNode, obstacles: EngineNode[], near?: Set<string>): number {
  let y = start;
  for (const o of obstacles) {
    const both = near?.has(o.id) ?? false;
    if (o.x + o.w + (o.x < x || both ? GRID : 0) <= x || x + member.w + (both ? GRID : 0) <= o.x) continue;
    if (o.y + o.h + GRID <= y || y + member.h + GRID <= o.y) continue;
    y = o.y + o.h + GRID;
  }
  return y;
}

// - whether a column member reaches over the next column on its right, or ends less than a gap before
//   it: such a member does not set its column's width (§3.4)
function spansNext(node: EngineNode, nodes: EngineNode[], owners: Map<string, string>): boolean {
  const x = snapGrid(node.x);
  const next = Math.min(...nodes.filter(n => isMember(n, owners) && snapGrid(n.x) > x).map(n => snapGrid(n.x)));
  return x + node.w + GRID > next;
}

// - whether `node` is held to a source in another column (§3.5): one held to a member of its own
//   column is held to nothing there
function heldElsewhere(node: EngineNode, riders: Map<string, string>, map: Map<string, EngineNode>): boolean {
  const source = map.get(riders.get(node.id) ?? '');
  return source !== undefined && snapGrid(source.x) !== snapGrid(node.x);
}

// - whether `node` keeps its row against the output of `cellId` when that output is a mover (§3.5):
//   it is held to a source in another column, and `cellId` is not that source, directly or up the
//   chain — a node held to the cell itself moves with the cell, so the cell cannot go under it. Nor is
//   a source up the chain a member under the cell in the cell's column: it goes down with the cell too.
function keepsRowAgainst(node: EngineNode, cellId: string, riders: Map<string, string>, map: Map<string, EngineNode>): boolean {
  const source = map.get(riders.get(node.id) ?? '');
  if (source === undefined || snapGrid(source.x) === snapGrid(node.x) || sourceOf(cellId, node.id, riders)) return false;
  const cell = map.get(cellId);
  if (!cell) return true;
  const seen = new Set<string>();
  for (let up = riders.get(node.id); up !== undefined && !seen.has(up); up = riders.get(up)) {
    seen.add(up);
    const s = map.get(up);
    if (s && snapGrid(s.x) === snapGrid(cell.x) && s.y > cell.y) return false;
  }
  return true;
}

// - pack one column tight top → bottom, whatever the node types in it, around whatever crosses it;
//   outputs take their code cell's y and are placed here rather than as members, and a rider takes
//   its source's row (§3.5) rather than a slot in the stack. `toSlot` decides whether an output also
//   goes back to the pair's x slot: Reflow (the explicit tidy) takes every one of them, a regular
//   call only the ones whose pair the operation itself broke. An output the user parked overlaps
//   nothing where it is, so pulling it left starts a bump the section never needed.
function packColumn(pair: Pair, nodes: EngineNode[], map: Map<string, EngineNode>, riders: Map<string, string>, owners: Map<string, string>, out?: Patches, toSlot: (cellId: string, output: EngineNode, wasY: number) => boolean = () => true, sets: PackSets = { held: new Set(), noBump: new Set(), placed: new Set() }): void {
  const { held, noBump, placed } = sets;
  // - `out` is shadowed in the member loop below by a member's output
  const patches = out;
  const x = pair.column.x;
  const outX = (cell: EngineNode, o: EngineNode, wasY: number) => (toSlot(cell.id, o, wasY) ? pair.outputX : Math.max(o.x, pair.outputX));
  // - `oy` = the output's y, the cell's row unless the output goes under the output above it (§3.5)
  const place = (cell: EngineNode, y: number, oy = y) => {
    const wasY = cell.y;
    if (x !== cell.x || y !== cell.y) { if (out) out[cell.id] = { x, y }; cell.x = x; cell.y = y; }
    const o = map.get(cell.outputNodeId ?? '');
    const ox = o ? outX(cell, o, wasY) : 0;
    if (o && (o.x !== ox || o.y !== oy)) { if (out) out[o.id] = { x: ox, y: oy }; o.x = ox; o.y = oy; }
  };
  const members = pair.column.cellIds.map(id => map.get(id)!);
  const own = new Set(pair.column.cellIds);
  // - the riders first, each on the row of the node its edge comes from (§3.5), two on one row
  //   stacking in the column's order: the one higher now stays on top. A rider whose source is not in
  //   this section is no rider: it packs. Nor is one whose source is a member of THIS column: Reflow
  //   snaps columns before it packs and can put the two in one, and reading a column-mate's y as a
  //   fixed row walks the column down.
  // - a node that stays is held to no row: it keeps its own. Nor does any member above it in its column
  //   move: nothing above it changed, and a member going down (a head snapped to the grid, a held node
  //   going to its row) would land on it.
  const stays = new Set<string>(sets.reflow ? [] : sets.stays ?? []);
  const firstStay = pair.column.cellIds.findIndex(id => stays.has(id));
  for (const id of pair.column.cellIds.slice(0, Math.max(firstStay, 0))) stays.add(id);
  const rowOf = (cell: EngineNode) => { const s = riders.get(cell.id); return s !== undefined && !own.has(s) && !stays.has(cell.id) ? map.get(s)?.y : undefined; };
  const byRow = (a: EngineNode, b: EngineNode) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id);
  const around = obstaclesOf(pair, nodes, owners);
  // - a rider goes under an output of another pair, a `held` node and its own source (§3.5). A plain
  //   member of a packed column packs around the rider instead; the source cannot, since the rider
  //   follows its row.
  const blocking = around.filter(n => owners.has(n.id) || held.has(n.id)).sort(byRow);
  // - an output that is a mover does not send a node held to another cell down: its code cell goes
  //   under that node instead, and takes the output along
  const movedOuts = sets.movedOutputs ?? new Set<string>();
  const blocks = (node: EngineNode) => (o: EngineNode) => !(movedOuts.has(o.id) && keepsRowAgainst(node, owners.get(o.id) ?? '', riders, map));
  const belowHeld = (cell: EngineNode, y: number, list: EngineNode[]): number => {
    const o = map.get(cell.outputNodeId ?? '');
    if (!o || !movedOuts.has(o.id)) return y;
    const ox = toSlot(cell.id, o, cell.y) ? pair.outputX : Math.max(o.x, pair.outputX);
    // - only a node held in this call, one in a packed column. Elsewhere a bump can move it back onto
    //   the output after the cell went under it, and the cell goes under it again (test 108).
    const keep = around.filter(n => held.has(n.id) && keepsRowAgainst(n, cell.id, riders, map)).sort(byRow);
    const start = y;
    for (let guard = 0; guard < 16; guard++) {
      // - once moved down, the cell and its output also clear what sits above their new row in a column
      //   no pack of this call moves: the bumps would make them go under it anyway, onto what lies there
      const above = y > start ? around.filter(n => !noBump.has(n.id) && n.y < y) : [];
      // - the held node stays, and so does what the cell went under: they count within a gap on either
      //   side, as a node no bump moves does
      const near = new Set([...noBump, ...keep.map(n => n.id), ...above.map(n => n.id)]);
      const oy = rowStart(y, ox, o, [...keep, ...above].sort(byRow), near);
      const my = rowStart(oy, x, cell, [...list, ...above].sort(byRow), near);
      if (my === y) break;
      y = my;
    }
    if (y > start) for (const n of keep) if (n.y < y && n.x < ox + o.w + GRID && ox < n.x + n.w + GRID) sets.wentUnder?.add(n.id);
    return y;
  };
  // - above = higher before the call, or level with it and dropped by the user. A node the operation put
  //   at the held node's own y (a new node, a paste) goes under it.
  const startY = (n: EngineNode) => sets.startY?.get(n.id) ?? n.y;
  const above = (m: EngineNode, r: EngineNode) => startY(m) < startY(r) || (startY(m) === startY(r) && sets.dropped?.has(m.id) === true);
  // - a held node does not let a plain member above it in the column pass it (§3.5): it takes the first
  //   row under that member instead, and its own row once nothing above reaches that row. `under` = those
  //   held nodes; a pack that sends such a member past one is run again with it in `under`. Nor does a
  //   plain member below a held node pass it upward: it packs no higher than one gap under that node's
  //   row. Reflow applies neither: there every held node takes its row.
  // - where each plain member's own box put it in the last pack, before its output cleared the held rows
  const boxY = new Map<string, number>();
  const packOnce = (under: Set<string>) => {
    const anchored = members
      .map((cell, order) => ({ cell, order, at: under.has(cell.id) ? undefined : rowOf(cell) }))
      .filter((a): a is { cell: EngineNode; order: number; at: number } => a.at !== undefined)
      .sort((a, b) => a.at - b.at || a.order - b.order);
    const anchoredIds = new Set(anchored.map(a => a.cell.id));
    // - in a regular call the output of a held cell goes one gap under the outputs of the members above
    //   the cell that it would sit on, and the cell keeps its row (§3.5): the pair above never goes down
    //   for it. Those members are read where they are now; the next round reads them again.
    const outputRow = (cell: EngineNode, y: number): number => {
      const o = map.get(cell.outputNodeId ?? '');
      if (!o || sets.reflow) return y;
      const over = members.filter(m => !anchoredIds.has(m.id) && above(m, cell) && m.y < y)
        .map(m => map.get(m.outputNodeId ?? '')).filter((n): n is EngineNode => n !== undefined).sort(byRow);
      return rowStart(y, outX(cell, o, cell.y), o, over, noBump);
    };
    // - the members that stay and their outputs: every other member of the column packs around them
    const stayRows = members.filter(m => stays.has(m.id))
      .flatMap(m => [m, map.get(m.outputNodeId ?? '')])
      .filter((n): n is EngineNode => n !== undefined);
    // - a member packs one gap under the code cell above it, beside that cell's output when the output is
    //   taller; only its own output has to clear the outputs above, and the member goes down for that
    //   (decided by the user 2026-11-06). Outside Reflow a member already under such an output stays
    //   there: the pack pulls it up no higher than one gap under the output, so a pack never moves it up
    //   beside the output and its first output then moves it back down.
    const clearOutputs = (cell: EngineNode, y: number, list: EngineNode[], outs: EngineNode[]): number => {
      const o = map.get(cell.outputNodeId ?? '');
      if (!o || outs.length === 0) return y;
      const ox = outX(cell, o, cell.y);
      for (let guard = 0; guard < 16; guard++) {
        const oy = rowStart(y, ox, o, outs, noBump);
        const my = rowStart(oy, x, cell, list, noBump);
        if (my === y) break;
        y = my;
      }
      return y;
    };
    const outputOf = (cell: EngineNode) => map.get(cell.outputNodeId ?? '');
    let prevRider: number | null = null;
    const riderOuts: EngineNode[] = [];
    for (const a of anchored) {
      const source = map.get(riders.get(a.cell.id)!)!;
      const inWay = [...[...new Set([...blocking, source, ...stayRows])].filter(blocks(a.cell)), ...riderOuts].sort(byRow);
      const from = prevRider === null ? a.at : Math.max(a.at, prevRider + GRID);
      let start = rowStart(from, x, a.cell, inWay, noBump);
      // - one that cannot take its row waits under what is in the way, and outside Reflow no higher than
      //   one gap under the output of a member there, as a plain member
      if (!sets.reflow && start > a.at) {
        const deep = inWay.map(n => { const o = outputOf(n); return o && own.has(n.id) && o.y <= n.y ? { ...n, h: Math.max(n.h, o.y + o.h - n.y) } : n; }).sort(byRow);
        start = Math.max(start, Math.min(startY(a.cell), rowStart(from, x, a.cell, deep, noBump)));
      }
      const y = belowHeld(a.cell, clearOutputs(a.cell, start, inWay, riderOuts), inWay);
      place(a.cell, y, outputRow(a.cell, y));
      placed.add(a.cell.id);
      prevRider = a.cell.y + a.cell.h;
      const o = outputOf(a.cell); if (o) riderOuts.push(o);
    }
    // - in y order, and nothing else this pack moves is in the list, so one ordering serves every
    //   member. The riders join it, with their outputs: fixed rows the rest of the column packs around.
    const taken = new Set(anchored.map(a => a.cell.id));
    const fixed = anchored.flatMap(a => [a.cell, outputOf(a.cell)].filter((n): n is EngineNode => n !== undefined));
    const obstacles = [...around, ...fixed, ...stayRows].sort(byRow);
    const otherRiders = around.filter(n => riders.has(n.id) && held.has(n.id));
    const others = new Set(otherRiders.map(n => n.id));
    // - the head clears only riders this call has put on their rows, not one still at its old y
    const riderRows = [...fixed, ...otherRiders.filter(n => placed.has(n.id))].sort(byRow);
    // - what the head clears in a regular call: this column's riders and every node no bump will move
    //   (§3.4), a rider of another column only once it is on its row. A node a bump can move is left to
    //   the bumps.
    const headRows = [...fixed, ...stayRows, ...around.filter(n => noBump.has(n.id) && (!others.has(n.id) || placed.has(n.id)))].sort(byRow);
    let prevBottom: number | null = null;
    // - the outputs of the members this pack has stacked so far
    const prevOuts: EngineNode[] = [];
    // - and the bottom of the cell above with its output when that is on the cell's row and taller
    let prevRowBottom = 0;
    const stacked = (cell: EngineNode) => {
      prevBottom = cell.y + cell.h;
      const o = outputOf(cell); if (o) prevOuts.push(o);
      prevRowBottom = Math.max(prevBottom, o && o.y <= cell.y ? o.y + o.h : 0);
    };
    for (const cell of members) {
      if (taken.has(cell.id)) continue;
      if (under.has(cell.id)) {
        const source = map.get(riders.get(cell.id)!)!;
        const inWay = [...new Set([...blocking, source, ...fixed, ...stayRows])].sort(byRow).filter(blocks(cell));
        // - no higher than one gap under the output above, as a plain member
        const start = prevBottom === null ? rowOf(cell)! : Math.max(rowOf(cell)!, prevBottom + GRID, sets.reflow ? -Infinity : Math.min(startY(cell), prevRowBottom + GRID));
        const way = [...inWay, ...prevOuts].sort(byRow);
        place(cell, belowHeld(cell, clearOutputs(cell, rowStart(start, x, cell, way, noBump), way, prevOuts), way));
        placed.add(cell.id);
        stacked(cell);
        continue;
      }
      // - a node that stays keeps x and y; its output moves right only off the cell, and keeps its y
      if (stays.has(cell.id)) {
        const o = map.get(cell.outputNodeId ?? '');
        if (o && !stays.has(o.id)) {
          const ox = outX(cell, o, cell.y);
          if (o.x !== ox) { if (patches) patches[o.id] = { x: ox, y: o.y }; o.x = ox; }
        }
        boxY.set(cell.id, cell.y);
        stacked(cell);
        continue;
      }
      // - a member clears what no bump will move by a gap on either side, and a plain member packs
      //   around the riders of other packed columns too. A held member does not: those riders go under
      //   it. No member packs around its own rider.
      // - nor around a node hanging below it, or what sits under that node in its column (§3.5): they
      //   follow it down, or pack under it in their own packed column. One held to another node's row
      //   keeps that row, so the member packs around it.
      const isHeld = held.has(cell.id);
      const below = new Set<string>();
      for (const id of sets.hanging?.get(cell.id) ?? []) {
        const t = map.get(id);
        if (t && !others.has(id)) for (const n of bumpGroup(t, nodes, owners, map, true)) if (!others.has(n.id)) below.add(n.id);
      }
      const keep = (o: EngineNode) => riders.get(o.id) !== cell.id && !below.has(o.id) && !(isHeld && others.has(o.id));
      // - the head keeps its own y against a node a bump can still move (§3.4), and starts from `headY`
      //   each round, so it comes back up once what it cleared has moved on
      // - on Reflow every member clears obstacles: no bump runs after this pack
      // - and every member clears the outputs of the members above it: one wider than its column reaches
      //   under them
      const list = [...(prevBottom === null && !sets.reflow ? headRows : obstacles).filter(keep), ...prevOuts].sort(byRow);
      // - the member stays under every held node it sat under, even one that is a mover or whose source
      //   moved: it goes down with that node as with a plain member over it
      const floor = sets.reflow ? -Infinity : Math.max(...anchored.filter(a => !above(cell, a.cell)).map(a => a.cell.y + a.cell.h + GRID));
      const from = prevBottom === null
        ? Math.max(snapGrid(sets.headY?.get(cell.id) ?? cell.y), floor)
        : Math.max(prevBottom + GRID, floor, sets.reflow ? -Infinity : Math.min(startY(cell), prevRowBottom + GRID));
      // - a member's output clears them too, at the member's row and the x `place` gives it: on Reflow
      //   all of them, in a regular call the held rows of this column, since no bump parts two nodes of
      //   a packed column; and always the outputs of the members stacked above it
      // - not the output of a held cell below this member: that output goes under this one's instead
      const theirs = new Set(anchored.filter(a => above(cell, a.cell)).map(a => a.cell.outputNodeId ?? ''));
      const outRows = [...(sets.reflow ? list : fixed.filter(keep).filter(n => !theirs.has(n.id))), ...prevOuts].sort(byRow);
      const rowIn = (around: EngineNode[]) => belowHeld(cell, clearOutputs(cell, rowStart(from, x, cell, around, noBump), around, outRows), around);
      let y = rowIn(list);
      // - outside Reflow a member this call moves down does not go under a wide member of a column on the
      //   left reaching into this one that a bump can move: the bumps move that node down instead, as the
      //   wide node gives way on Reflow (decided by the user 2026-09-24 for Reflow, 2026-11-06 here). A
      //   member moving up, or one the user put there, still stops under it.
      if (!sets.reflow && y > startY(cell) && !sets.movers?.has(cell.id)) {
        const givesWay = (o: EngineNode) => isMember(o, owners) && snapGrid(o.x) < x && !noBump.has(o.id);
        if (list.some(givesWay)) {
          const pushed = rowIn(list.filter(o => !givesWay(o)));
          if (pushed >= startY(cell)) y = pushed;
        }
      }
      boxY.set(cell.id, rowStart(from, x, cell, list, noBump));
      place(cell, y);
      stacked(cell);
    }
  };
  // - except a held node that is a mover, or whose source moved in this call: it takes its row, and the
  //   member above goes under it
  const sourceMoved = (r: EngineNode) => { const s = riders.get(r.id)!; return sets.movers?.has(s) === true || map.get(s)!.y !== sets.startY?.get(s); };
  const under = new Set<string>();
  const saved = [...members, ...members.map(m => map.get(m.outputNodeId ?? '')).filter((n): n is EngineNode => n !== undefined)];
  for (let guard = 0; ; guard++) {
    const at = saved.map(n => ({ n, x: n.x, y: n.y, p: out?.[n.id] }));
    const wasPlaced = new Set(placed), wasUnder = new Set(sets.wentUnder ?? []);
    packOnce(under);
    if (sets.reflow || guard >= members.length) return;
    // - a member that passes a held node only because its output meets the held row sends that node under
    //   it even when the node or its source moved: the pair above never goes down for a held pair (§3.5).
    //   A held node that moved, or whose source did, keeps the place it took only when that place is its
    //   row: one that could not reach the row (a column-mate already on it) does not pass the members above
    const onRow = (r: EngineNode) => snapGrid(r.y) === snapGrid(rowOf(r) ?? Number.NaN);
    const passed = members.filter((r, i) => !under.has(r.id) && rowOf(r) !== undefined
      && members.slice(0, i).some(m => rowOf(m) === undefined && m.y > r.y && above(m, r)
        && ((boxY.get(m.id) ?? m.y) < r.y || !((sets.movers?.has(r.id) || sourceMoved(r)) && onRow(r)))));
    if (passed.length === 0) return;
    for (const r of passed) under.add(r.id);
    for (const b of at) { b.n.x = b.x; b.n.y = b.y; if (out) { if (b.p) out[b.n.id] = b.p; else delete out[b.n.id]; } }
    placed.clear(); for (const id of wasPlaced) placed.add(id);
    if (sets.wentUnder) { sets.wentUnder.clear(); for (const id of wasUnder) sets.wentUnder.add(id); }
  }
}

// - what one bump moves with `node`: its column — every node at that snapped x, outputs riding with
//   their code cells; an output is taken through the cell that owns it. `downward` keeps only the
//   ones at or under the anchor, which is what a downward bump takes; a sideways bump takes the
//   whole column, so the columns stay aligned. A kernel badge is in no column and moves alone.
function bumpGroup(node: EngineNode, nodes: EngineNode[], owners: Map<string, string>, map: Map<string, EngineNode>, downward: boolean): EngineNode[] {
  const anchor = map.get(owners.get(node.id) ?? '') ?? node;
  if (anchor.type === 'kernel') return [anchor];
  const x = snapGrid(anchor.x);
  const column = nodes.filter(n => isMember(n, owners) && snapGrid(n.x) === x);
  const taken = downward ? column.filter(n => n.y >= anchor.y) : column;
  const group = [...taken];
  for (const c of taken) { const o = map.get(c.outputNodeId ?? ''); if (o) group.push(o); }
  return group;
}

// - whether `id` is the source of `of`, directly or up the chain of riders
function sourceOf(id: string, of: string, riders: Map<string, string>): boolean {
  const seen = new Set<string>();
  for (let up = riders.get(of); up !== undefined && !seen.has(up); up = riders.get(up)) {
    if (up === id) return true;
    seen.add(up);
  }
  return false;
}

// - the nodes a downward bump moves, plus the riders of every one of them and those riders' outputs
//   (§3.5): a source that drops without its riders leaves them off the row they are anchored to. A
//   rider outside the packed columns that is a source, directly or up the chain, of the node doing
//   the bumping stays: following, it would land on that node and push it on, for ever. The nodes
//   hanging below a moving node come too, outside the packed columns, with what sits under them in
//   their own column. The list grows as it is walked, so a rider of a rider comes too.
function withRiders(moving: EngineNode[], nodes: EngineNode[], owners: Map<string, string>, riders: Map<string, string>, hanging: Map<string, string[]>, map: Map<string, EngineNode>, pinned: Set<string>, bumper: EngineNode): EngineNode[] {
  const out = [...moving];
  const seen = new Set(out.map(n => n.id));
  for (let i = 0; i < out.length; i++) {
    for (const [target, source] of riders) {
      if (source !== out[i].id || seen.has(target)) continue;
      const rider = map.get(target);
      // - a node giving way never takes along the node it gives way to: it would land on it again
      if (!rider || target === bumper.id) continue;
      if (!pinned.has(target) && sourceOf(target, bumper.id, riders)) continue;
      seen.add(target); out.push(rider);
      const o = map.get(rider.outputNodeId ?? '');
      if (o && !seen.has(o.id)) { seen.add(o.id); out.push(o); }
    }
    for (const target of hanging.get(out[i].id) ?? []) {
      const t = map.get(target);
      if (!t || seen.has(target) || pinned.has(target) || target === bumper.id) continue;
      for (const n of bumpGroup(t, nodes, owners, map, true)) {
        if (seen.has(n.id) || pinned.has(n.id) || n.id === bumper.id) continue;
        seen.add(n.id); out.push(n);
      }
    }
  }
  return out;
}

// - the overlap to resolve next: the nodes this call moved, in id order, against every other node by
//   (y, x). A pinned node never moves, so when it is the one in the way the two swap roles; two
//   pinned nodes on top of each other are the caller's placement and are left alone. A code cell and
//   its own output are one row, placed by `packColumn`: how close they sit is not a bump.
function nextBump(nodes: EngineNode[], owners: Map<string, string>, pinned: Set<string>, active: Set<string>): { mover: EngineNode; other: EngineNode } | null {
  const moved = nodes.filter(n => active.has(n.id)).sort((a, b) => a.id.localeCompare(b.id));
  const rest = [...nodes].sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id));
  for (const mover of moved) {
    for (const other of rest) {
      if (other.id === mover.id || owners.get(other.id) === mover.id || owners.get(mover.id) === other.id) continue;
      if (!overlaps(mover, other)) continue;
      if (!pinned.has(other.id)) return { mover, other };
      if (!pinned.has(mover.id)) return { mover: other, other: mover };
    }
  }
  return null;
}

/**
 * Bumps (spec §3.2). While a node this call moved overlaps another one, that other node moves by
 * exactly the overlap — right or down, never left and never up. Sitting left of the mover, its only
 * move is down, past the mover's row; sitting at or right of it, it takes the smaller of right and
 * down, a tie going right. A column never changes order, so a node ABOVE the one in hand does not
 * move past it: it steps aside, or — when that is the smaller move, or there is nowhere to step —
 * the node in hand YIELDS and drops below it, with whatever sits under it in its own column. The
 * node in hand yields when the operation placed it, or when it is pinned only because this call
 * packs its column (`keepPlace` holds the others: the movers, their pair partners, the held nodes).
 * A held node does not yield; the node above it steps aside, and falls past it only when it cannot.
 * Two exceptions: a column never steps aside because one of its outputs is in the way (that output's
 * row goes down), and a column a moved output lands on steps aside even when down is the smaller move.
 * Everything a bump moved is checked again, so a bump cascades — through real overlaps and by
 * overlap amounts only, never by a modelled distance, which is why a hand-placed section an edit
 * does not actually reach is left alone. `report.capped` is set when the walk ran out of steps with
 * overlaps still on the section.
 */
// - `stays` = the nodes that keep their place whatever happens (`LayoutOpts.resized`): no step moves them,
//   so a node does not yield when what it would take down with it holds one, and a bump does not carry one
function resolveBumps(nodes: EngineNode[], owners: Map<string, string>, riders: Map<string, string>, pinned: Set<string>, placed: Set<string>, keepPlace: Set<string>, active: Set<string>, movedOutputs: Set<string>, hanging: Map<string, string[]>, stays: Set<string>, opts: { report?: { capped?: boolean }; maxSteps?: number } = {}): void {
  const map = byId(nodes);
  const before = nodes.map(n => ({ node: n, x: n.x, y: n.y }));
  // - the cap is a real limit, not a formality: a dense section (a diagonal staircase, a tight grid)
  //   holds more overlaps than this many steps resolve, and the walk then stops with some of them
  //   still there. `capped` tells the caller, who can offer a Reflow.
  for (let guard = opts.maxSteps ?? nodes.length * 4 + 32; guard > 0; guard--) {
    const hit = nextBump(nodes, owners, pinned, active);
    if (!hit) return;
    const { mover, other } = hit;
    const column = bumpGroup(other, nodes, owners, map, false);
    // - an output the operation placed or moved that lands on a member of a column at or right of it,
    //   held to no other column's row, moves that column right, even when down is the smaller move
    //   (§3.5). A member that reaches into the next column goes down by the ordinary bump instead.
    const makesRoom = movedOutputs.has(mover.id) && isMember(other, owners) && !heldElsewhere(other, riders, map) && snapGrid(other.x) >= snapGrid(mover.x) && !spansNext(other, nodes, owners);
    // - a sideways step is RIGHT only, and is the overlap rounded UP to the grid: the whole column
    //   moves by the same grid multiple, so it still shares one snapped x and the next call reads
    //   the same column. A node left of the mover has no sideways move at all — a left step is not
    //   monotone, so a walk that allows one can return to a position it has already been in and
    //   never settle (H4, N11 created on M1: N8 slid left into E6's column, and round again).
    //   A column slides only as one, so it does not slide at all while a pinned node sits in it, nor
    //   while the node doing the bumping does: that one would ride along and the overlap would come
    //   out the same, step after step — 20 000 identical right steps, measured. It goes down instead.
    //   Nor does a column slide because one of its outputs is in the way: the output's row goes down,
    //   so code cells never slide onto another column for an output (§3.2).
    const dx = (other.x < mover.x && !makesRoom) || owners.has(other.id) || column.some(n => pinned.has(n.id) || n.id === mover.id) ? 0
      : gridUp(mover.x + mover.w + GRID - other.x);
    const dy = mover.y + mover.h + GRID - other.y;    // - the other node clears the mover, downward
    const drop = other.y + other.h + GRID - mover.y;   // - the mover clears the other node, downward
    // - a node ABOVE the node in hand does not move down past it: that would reorder the column the
    //   user is looking at. It steps aside if its column can slide, and otherwise the node in hand
    //   YIELDS — it drops below the one in its way, taking what sits under it in its own column. The
    //   smaller of the two wins, ties sideways, the same comparison the other direction uses. A node
    //   the operation placed yields, and so does a cell pinned only because this call packs its column.
    //   A held node keeps its place, and so does a node no pack of this call laid out.
    const yields = other.y < mover.y && (placed.has(mover.id) || (pinned.has(mover.id) && !keepPlace.has(mover.id)))
      && !bumpGroup(mover, nodes, owners, map, true).some(n => stays.has(n.id));
    const sideways = dx !== 0 && (makesRoom || (yields ? dx <= drop : other.y < mover.y || dx <= dy));
    // - the down group is the node in the way and what sits under it in its column, and that can
    //   hold the node doing the bumping too, which then rides down with them and leaves the overlap
    //   exactly as it was — the same walk that never closes as a column sliding with it. It is held
    //   back, and its pair partner with it, so a code cell and its output stay on one row.
    const held = new Set([mover.id, owners.get(mover.id) ?? mover.outputNodeId ?? '']);
    // - a node anchored by an edge moves when its SOURCE does, which is what keeps it on that source's
    //   row. A sideways step leaves every y alone, so those nodes stay where they are; a downward one
    //   takes them, and their outputs, with the source. In a column this call did not pack, such a
    //   node is otherwise a plain node here: a bump can push it off the row it is anchored to.
    if (sideways) for (const n of column) { n.x += dx; active.add(n.id); }
    // - the nodes hanging below a node that yields stay: a pack puts that node back up on its row in the
    //   next turn or the next call, and they would go down again with every yield
    else if (yields) for (const n of withRiders(bumpGroup(mover, nodes, owners, map, true), nodes, owners, riders, new Map(), map, pinned, other)) { n.y += drop; active.add(n.id); }
    else {
      const group = bumpGroup(other, nodes, owners, map, true).filter(n => !pinned.has(n.id) && !held.has(n.id));
      for (const n of withRiders(group, nodes, owners, riders, hanging, map, pinned, mover).filter(n => !held.has(n.id) && !stays.has(n.id))) { n.y += dy; active.add(n.id); }
    }
  }
  // - the last allowed step may be the one that cleared the section: out of steps is not out of
  //   overlaps, so ask once more before undoing anything
  if (!nextBump(nodes, owners, pinned, active)) return;
  // - out of steps with overlaps still there: undo the walk. A half-bumped section can hold MORE
  //   overlaps than it started with, and the user's hand-placed layout is not ours to shuffle for
  //   nothing — the caller says to run Reflow instead.
  for (const b of before) { b.node.x = b.x; b.node.y = b.y; }
  if (opts.report) opts.report.capped = true;
}

function clone(nodes: EngineNode[]): EngineNode[] { return nodes.map(n => ({ ...n })); }
function diff(before: EngineNode[], after: EngineNode[]): Patches {
  const b = byId(before);
  const res: Patches = {};
  for (const n of after) { const o = b.get(n.id)!; if (o.x !== n.x || o.y !== n.y) res[n.id] = { x: n.x, y: n.y }; }
  return res;
}

/**
 * Lay out one section after an operation. `moverIds` = the nodes the operation inserted, moved or
 * resized (they win ties in their column, and move only to yield to a node above them, §3.2);
 * `columnX` = the column to pack when nothing moved (a delete). Only the touched column is packed;
 * everything else moves only where a node this call moved really overlaps it, by that overlap
 * (§3.2). Same input → same output; a second call changes nothing.
 */
export function layoutSection(input: EngineNode[], opts: LayoutOpts = {}): Patches {
  if (opts.mosaic) return mosaicSection(input, { riders: opts.riders, moverIds: opts.moverIds, draggedFrom: opts.draggedFrom, resized: opts.resized });
  return layoutCall(input, opts, true);
}

/**
 * The y for `node` at or below its own where no node that starts above it is within a grid gap of it: under
 * each such node in turn, one gap below it, rounded up to the grid. `skip`: nodes that do not count (the other
 * nodes of a pasted group); a kernel badge, parked anywhere, does not count either.
 */
export function belowNodesAbove(nodes: EngineNode[], node: EngineNode, skip: ReadonlySet<string> = new Set()): number {
  let y = node.y;
  const tooClose = (n: EngineNode) => !(node.x + node.w + GRID <= n.x || n.x + n.w + GRID <= node.x
    || y + node.h + GRID <= n.y || n.y + n.h + GRID <= y);
  for (let i = 0; i < nodes.length; i++) {
    const above = nodes.find(n => n.id !== node.id && !skip.has(n.id) && n.type !== 'kernel' && n.y < y && tooClose(n));
    if (!above) break;
    y = gridUp(above.y + above.h + GRID);
  }
  return y;
}

/**
 * An add: each kept node lands where it was put (under any node that starts above that spot, belowNodesAbove),
 * and a node it now comes within a gap of, starting at or below it, moves down by just what clears it, taking
 * its pair partner (a code cell with its output) by the same amount; each node moved does the same to the
 * nodes under it. Nothing else moves, nothing moves up, and no node is threaded past others: the column pack
 * sent a note pushed down by an add past every output held below it (Alt+X l on N57 three times put N63
 * 3300 px down). Kernel badges and the other kept nodes do not count.
 */
function insertShift(nodes: EngineNode[], keptIds: ReadonlySet<string>, riders: Map<string, string>, hanging: Map<string, string[]>): void {
  const owners = outputOwners(nodes);
  const map = byId(nodes);
  // - the nodes that go down with a node: the ones an edge holds on its row (riders, §3.5) and the ones
  //   hanging below it
  const along = new Map<string, string[]>();
  for (const [target, source] of riders) (along.get(source) ?? along.set(source, []).get(source)!).push(target);
  for (const [source, targets] of hanging) (along.get(source) ?? along.set(source, []).get(source)!).push(...targets);
  const counts = (n: EngineNode) => n.type !== 'kernel' && !keptIds.has(n.id);
  const xOverlap = (a: EngineNode, b: EngineNode) => a.x < b.x + b.w && b.x < a.x + a.w;
  for (const id of keptIds) {
    const k = map.get(id);
    if (!k) continue;
    k.y = belowNodesAbove(nodes, k, keptIds);
    // - each node that moved (the new one first) clears what starts at or below it within a gap of it
    const pushers: EngineNode[] = [k];
    for (let guard = nodes.length * nodes.length + 16; pushers.length && guard > 0; guard--) {
      const p = pushers.shift()!;
      for (const n of nodes) {
        if (n === p || !counts(n) || !xOverlap(n, p) || n.y < p.y) continue;
        const dy = p.y + p.h + GRID - n.y;
        if (dy <= 0) continue;
        // - the node, its pair partner, and what goes down with either, each once, by the same amount
        const group = new Set<EngineNode>([n]);
        for (const g of group) {
          const partner = map.get(owners.get(g.id) ?? g.outputNodeId ?? '');
          if (partner && counts(partner)) group.add(partner);
          for (const id of along.get(g.id) ?? []) { const t = map.get(id); if (t && counts(t) && t.y >= k.y) group.add(t); }
        }
        for (const m of group) { m.y += dy; pushers.push(m); }
      }
    }
  }
}

function layoutCall(input: EngineNode[], opts: LayoutOpts, recheck: boolean): Patches {
  const nodes = clone(input);
  const map = byId(nodes);
  // - an add (`kept`): the new nodes land where they were put and what is below moves down, nothing else
  //   (insertShift); every caller that adds gets it: the canvas's adds and pastes, the MCP adds
  const keptIds = new Set(opts.kept ?? []);
  if ([...keptIds].some(id => map.has(id))) { insertShift(nodes, keptIds, opts.riders ?? new Map(), opts.hanging ?? new Map()); return diff(input, nodes); }
  const movers = new Set(opts.moverIds ?? []);
  const resized = new Set(opts.resized ?? []);
  const owners = outputOwners(nodes);
  const riders = opts.riders ?? new Map<string, string>();
  const hanging = opts.hanging ?? new Map<string, string[]>();
  const pairs = derivePairs(nodes, deriveColumns(nodes, movers));

  // - which columns are touched: the movers' (a moved output counts for its code's column) + columnX
  const touched = new Set<number>();
  // - a mover IS placed by the pack below, snapped onto its column and stacked in it; what pinning
  //   means is that no BUMP moves it, bar the one yield in `resolveBumps`. The other half of its
  //   pair is pinned with it, an output having its code cell's y.
  const pinned = new Set(movers);
  for (const id of movers) {
    const n = map.get(id); if (!n) continue;
    const memberId = owners.get(id) ?? id;
    touched.add(snapGrid(map.get(memberId)!.x));
    pinned.add(memberId);
    if (n.outputNodeId) pinned.add(n.outputNodeId);
  }
  if (opts.columnX !== undefined) touched.add(snapGrid(opts.columnX));
  // - a resized node keeps its place, and so does the code cell of a resized output. The output of a
  //   resized code cell keeps its row but moves right when the cell grew onto it.
  const stays = new Set<string>();
  for (const id of [...resized, ...(opts.kept ?? [])]) if (map.has(id)) { stays.add(id); stays.add(owners.get(id) ?? id); }
  // - the nodes the operation itself placed, before the pack adds its column: the only ones that
  //   yield downward to a node above them. A node that stays does not yield, nor does its output.
  const placed = new Set([...pinned].filter(id => !stays.has(id) && !stays.has(owners.get(id) ?? '')));
  // - a rider sits on its source's row, so the column of every rider of a node in a touched column is
  //   touched too, and its riders in turn. The pairs run left → right below, and a source is always
  //   in a column left of its rider, so a source is packed before the rider that reads its y.
  for (let more = true; more;) {
    more = false;
    for (const [target, source] of riders) {
      const r = map.get(target), s = map.get(source);
      if (!r || !s || touched.has(snapGrid(r.x)) || !touched.has(snapGrid(s.x))) continue;
      touched.add(snapGrid(r.x)); more = true;
    }
  }
  // - a node anchored by an edge is protected only inside the columns this call packs (§3.5): there it
  //   goes where its source goes, so what it is in the way of is what moves. Anywhere else it is a
  //   normal node for the bumps and can be pushed off its source's row; the next pack of its column
  //   puts it back on that row. Protecting it section-wide left a node dropped on one of them with
  //   nowhere to go and nothing reported: both sides of the overlap were held.
  for (const target of riders.keys()) {
    const t = map.get(target);
    if (t && touched.has(snapGrid(t.x))) pinned.add(target);
  }
  // - taken before the packs add their columns to `pinned`: a plain member of a packed column does
  //   not hold a row against a rider (§3.5), its column packs around the rider instead
  const held = new Set(pinned);
  const noBump = new Set(held);
  for (const pair of pairs) if (touched.has(pair.column.x)) for (const id of pair.column.cellIds) {
    noBump.add(id);
    const outId = map.get(id)!.outputNodeId; if (outId) noBump.add(outId);
  }
  const wentUnder = new Set<string>();
  const inserted = new Set(opts.insertedIds ?? []);
  const sets: PackSets = { held, noBump, placed: new Set(), movedOutputs: new Set([...movers].filter(id => owners.has(id) && !resized.has(id))), wentUnder, hanging, movers, dropped: new Set([...movers].filter(id => opts.draggedFrom?.has(id) || inserted.has(id))), startY: new Map(input.map(n => [n.id, n.y] as const)), stays };
  const packed = new Set(pairs.filter(p => touched.has(p.column.x)));
  // - an output the operation placed or moved that lands on a member of a packed column at or right of
  //   it, held to no other column's row and clear of the next column, moves that column right before it
  //   packs, by the overlap rounded up to the grid (§3.5). A column holding a node the operation placed,
  //   or a held node the output's code cell went under, keeps its x: the column packs around the output
  //   instead.
  const makeRoom = (pair: Pair, moved: Patches) => {
    const members = pair.column.cellIds.map(id => map.get(id)!);
    if (members.some(n => placed.has(n.id) || wentUnder.has(n.id) || stays.has(n.id))) return;
    for (const id of sets.movedOutputs!) {
      const o = map.get(id)!;
      if (snapGrid(o.x) > pair.column.x || !members.some(m => !heldElsewhere(m, riders, map) && !spansNext(m, nodes, owners) && overlaps(o, m))) continue;
      const dx = gridUp(o.x + o.w + GRID - pair.column.x);
      for (const m of members) for (const n of [m, map.get(m.outputNodeId ?? '')]) if (n) { n.x += dx; moved[n.id] = { x: n.x, y: n.y }; }
      pair.column.x += dx; pair.outputX += dx; pair.right += dx;
    }
  };

  // - the packs run again until a round moves nothing: a column packed early in a round read the y
  //   of nodes that a later pack then moved (a rider, a node a wide member here packed around), so
  //   one round can leave two packed nodes overlapping, or a hole the next call closes. The cap only
  //   stops a shape that keeps changing.
  // - the heads start each round from where they were when the rounds began. A loop can keep one
  //   going up and down (a mover packed under a head that goes under a rider that goes under the
  //   mover): after 8 rounds the heads keep their current y and only move down, which settles.
  const packRounds = (): Patches => {
    const all: Patches = {};
    const headY = new Map(nodes.map(n => [n.id, n.y] as const));
    for (let round = 0; round < 16; round++) {
      sets.headY = round < 8 ? headY : undefined;
      const moved: Patches = {};
      // - left → right again once a column has moved right to make room
      pairs.sort((a, b) => a.column.x - b.column.x);
      for (const pair of pairs) if (packed.has(pair)) {
        makeRoom(pair, moved);
        // - an output goes back on the slot when the operation moved its code cell AND left it off that
        //   cell's row: the pair is broken, and a cell the user dragged takes its output with it
        packColumn(pair, nodes, map, riders, owners, moved, (id, o, wasY) => movers.has(id) && o.y !== wasY, sets);
        // - the pack owns the column it just laid out: a bump moves what is in its way, never it, so the
        //   two never fight over the same cell and the next call packs it to the same place
        for (const id of pair.column.cellIds) { pinned.add(id); const outId = map.get(id)!.outputNodeId; if (outId) pinned.add(outId); }
      }
      if (Object.keys(moved).length === 0) break;
      Object.assign(all, moved);
    }
    return all;
  };
  // - packs and bumps take turns until a turn moves nothing: a bump can move a node a pack read (a
  //   mover yielding, a node a column packed around), and the packs then read the new rows. When the
  //   turns have not settled after 4, the result is checked with a second call: if that moves nothing
  //   the result stands, else the call keeps what the first turn gave and reports it capped (§3.2)
  const positions = () => nodes.map(n => `${n.x},${n.y}`).join(';');
  // - between turns a packed column reads its width and output slot again (§3.4): a column that moved
  //   right changes which members of the column on its left stay a gap clear of it, and the next call
  //   would put the outputs on the new slot. A column whose members changed keeps what it read.
  const rereadSlots = (): boolean => {
    const now = derivePairs(nodes, deriveColumns(nodes, movers));
    let changed = false;
    for (const p of packed) {
      const q = now.find(c => c.column.x === p.column.x);
      if (!q || q.outputX === p.outputX) continue;
      if (q.column.cellIds.length !== p.column.cellIds.length || q.column.cellIds.some(id => !p.column.cellIds.includes(id))) continue;
      p.column.width = q.column.width; p.outputX = q.outputX; p.outputW = q.outputW; p.right = q.right;
      changed = true;
    }
    return changed;
  };
  let first: { node: EngineNode; x: number; y: number }[] | null = null;
  let settled = false;
  // - a node the packs moved down takes the nodes hanging below it down by the same amount, with what
  //   sits under them in their own column, outside the packed columns (§3.5). The largest move goes
  //   first, and a node follows once per turn. In the first turn a dragged node's move counts from
  //   where it was before the drag.
  const follow = (was: Map<string, number>, moved: Patches) => {
    const queue = [...hanging.keys()]
      .map(id => map.get(id))
      .filter((n): n is EngineNode => n !== undefined && n.y > (was.get(n.id) ?? n.y))
      .map(n => ({ n, d: n.y - was.get(n.id)! }))
      .sort((a, b) => b.d - a.d);
    const followed = new Set<string>();
    while (queue.length > 0) {
      const { n, d } = queue.shift()!;
      for (const id of hanging.get(n.id) ?? []) {
        const t = map.get(id);
        if (!t || pinned.has(id) || followed.has(id)) continue;
        for (const m of bumpGroup(t, nodes, owners, map, true)) {
          if (pinned.has(m.id) || followed.has(m.id)) continue;
          followed.add(m.id);
          m.y += d; moved[m.id] = { x: m.x, y: m.y };
          if (hanging.has(m.id)) queue.push({ n: m, d });
        }
      }
    }
  };
  for (let pass = 0; pass < 4 && !settled; pass++) {
    const was = new Map(nodes.map(n => [n.id, (pass === 0 ? opts.draggedFrom?.get(n.id)?.y : undefined) ?? n.y] as const));
    const moved = packRounds();
    // - read before the follow: a node that follows can be the source of a held node in a packed
    //   column, which the next turn's packs put back on that source's row
    const at = positions();
    follow(was, moved);
    if (pass > 0 && Object.keys(moved).length === 0) { settled = true; break; }
    const report: { capped?: boolean } = {};
    resolveBumps(nodes, owners, riders, pinned, placed, held, new Set([...movers, ...Object.keys(moved)]), sets.movedOutputs!, hanging, stays, { report, maxSteps: opts.maxSteps });
    if (report.capped) { if (opts.report) opts.report.capped = true; if (pass === 0) settled = true; break; }
    if (pass === 0) first = nodes.map(n => ({ node: n, x: n.x, y: n.y }));
    const reread = rereadSlots();
    if (positions() === at && !reread) settled = true;
  }
  if (!settled && first) {
    // - the second call does not check again: an unsettled second call counts as moving something
    const again = recheck ? layoutCall(nodes.map(n => ({ ...n })), { ...opts, draggedFrom: undefined, report: undefined }, false) : { unsettled: { x: 0, y: 0 } };
    if (Object.keys(again).length > 0) {
      for (const f of first) { f.node.x = f.x; f.node.y = f.y; }
      if (opts.report) opts.report.capped = true;
    }
  }
  return diff(input, nodes);
}

/**
 * Whole-section pack: every code cell snapped to its column, every column and every pair tight.
 * `riders` anchors the nodes an edge holds on another node's row (§3.5), as in `layoutSection`.
 */
export function reflowSection(input: EngineNode[], opts: { riders?: Map<string, string>; mosaic?: boolean } = {}): Patches {
  if (opts.mosaic) return mosaicSection(input, { riders: opts.riders });
  const nodes = clone(input);
  const map = byId(nodes);
  // - snap x onto columns, left → right: a node joins the nearest column found so far that reaches it,
  //   else it starts one at its own snapped x (§3.4). A column on its left reaches it while no member
  //   of that column ends a full gap before it: the tight pass below reads a column's width off the
  //   members that stay a gap clear of the next column, so a second Reflow never merges a column the
  //   first one placed. A column on its right reaches it only one grid step away.
  const owners = outputOwners(nodes);
  const sweep = (a: EngineNode, b: EngineNode) => snapGrid(a.x) - snapGrid(b.x) || a.y - b.y || a.id.localeCompare(b.id);
  const xs: number[] = [];
  const reaches = (cx: number, sx: number) => {
    if (sx < cx) return cx - sx <= GRID;
    const ms = nodes.filter(m => isMember(m, owners) && snapGrid(m.x) === cx);
    return ms.length > 0 && ms.every(m => cx + m.w + GRID > sx);
  };
  const adopt = (n: EngineNode) => {
    const sx = snapGrid(n.x);
    const near = xs.filter(x => reaches(x, sx)).sort((a, b) => Math.abs(a - sx) - Math.abs(b - sx))[0];
    if (near === undefined) xs.push(sx);
    n.x = near ?? sx;
  };
  // - the code cells alone decide where the columns are: they carry the outputs and the pair widths,
  //   so a note parked beside them must not drag a whole pair sideways.
  for (const n of nodes.filter(n => n.type === 'code').sort(sweep)) adopt(n);
  // - then every other member joins the nearest of those columns, or starts one where none is in
  //   reach — a list the later notes can join in turn. An output is no member: it keeps its x here
  //   and `packColumn` below puts it back on its pair's slot. A kernel badge is parked by hand.
  for (const n of nodes.filter(n => isMember(n, owners) && n.type !== 'code').sort(sweep)) adopt(n);
  const riders = opts.riders ?? new Map<string, string>();
  // - every column is packed and no bump runs here, so every rider keeps its row as in a regular call
  //   (§3.5) and every node counts as one no bump moves. The packs repeat until a round moves nothing.
  //   A rider the snap above put in its source's column is no rider (§3.5), so it is not held either.
  const noBump = new Set(nodes.map(n => n.id));
  // - the heads start every round, in both packs, from their rows before the Reflow (the tight pass
  //   changes x only), so a head the first pack moved down comes back once that row has moved on;
  //   after 8 rounds they only move down, as in a regular call
  const headY = new Map(nodes.map(n => [n.id, n.y] as const));
  const packAll = () => {
    const held = new Set([...riders].filter(([t, s]) => map.has(t) && map.has(s) && snapGrid(map.get(t)!.x) !== snapGrid(map.get(s)!.x)).map(([t]) => t));
    const sets: PackSets = { held, noBump, placed: new Set(), reflow: true };
    for (let round = 0; round < 16; round++) {
      sets.headY = round < 8 ? headY : undefined;
      const moved: Patches = {};
      for (const pair of derivePairs(nodes, deriveColumns(nodes))) packColumn(pair, nodes, map, riders, owners, moved, () => true, sets);
      if (Object.keys(moved).length === 0) break;
    }
  };
  packAll();
  // - pairs tight left → right, the first keeping its x; outputs re-measured after the packs. Run
  //   again while it still moves something: a column's width is read off the members that stay clear
  //   of the NEXT column (§3.4), so moving that column changes the width, and the width decides where
  //   the column goes. Two or three rounds settle it; the cap is there so a shape that keeps changing
  //   stops rather than spins, and the next Reflow finishes it.
  //   The output slot is kept only right of a column that has an output (§3.4): a column of code cells
  //   that have not run yet ends at its own right edge here. `forkOf` still reads the full slot.
  const end = (p: Pair) => (p.hasOutput ? p.right : p.column.x + p.column.width);
  for (let round = 0; round < 8; round++) {
    const tight = derivePairs(nodes, deriveColumns(nodes));
    let moved = false;
    for (let i = 1; i < tight.length; i++) {
      const want = gridUp(end(tight[i - 1]) + GRID);
      const dx = want - tight[i].column.x;
      if (dx === 0) continue;
      for (const id of tight[i].column.cellIds) {
        const cell = map.get(id)!; cell.x += dx;
        const o = map.get(cell.outputNodeId ?? ''); if (o) o.x += dx;
      }
      tight[i].column.x += dx; tight[i].outputX += dx; tight[i].right += dx;
      moved = true;
    }
    if (!moved) break;
  }
  // - and packed once more: the columns have moved sideways, so which wide cell crosses which
  //   column has changed with them. Without this the next Reflow would pack them differently.
  packAll();
  return diff(input, nodes);
}

/**
 * Where a new node goes after `afterId`: its column, one gap below it and below every member of the
 * column at or above it, as the pack stacks the new node, which has no output yet. Null when there is no
 * such node.
 */
export function insertAfter(nodes: EngineNode[], afterId: string): { x: number; y: number } | null {
  const after = nodes.find(n => n.id === afterId);
  if (!after) return null;
  const owners = outputOwners(nodes);
  const x = snapGrid(after.x);
  // - a member above that reaches past a held cell's row (§3.5) ends lower than that cell
  const above = isMember(after, owners) ? nodes.filter(n => isMember(n, owners) && snapGrid(n.x) === x && n.y <= after.y) : [];
  return { x, y: Math.max(after.y + after.h, ...above.map(n => n.y + n.h)) + GRID };
}

/**
 * Where a directional add lands when the anchor is in a section: the column slot beside (L / H) or
 * above (K) the anchor, snapped to the grid. The engine packs that column from there, so a slot
 * another node already holds is no reason to look elsewhere. Null when the slot falls outside the
 * canvas.
 */
export function directionSlot(
  dir:    'H' | 'K' | 'L',
  anchor: { x: number; y: number; w: number },
  newW:   number,
  newH:   number,
): { x: number; y: number } | null {
  const x = dir === 'L' ? snapGrid(anchor.x + anchor.w + GRID)
          : dir === 'H' ? snapGrid(anchor.x - newW - GRID)
          :               snapGrid(anchor.x);
  const y = dir === 'K' ? snapGrid(anchor.y - newH - GRID) : snapGrid(anchor.y);
  // - refused, not clamped to 0: a clamp lands the node on a row that is not free and the pack then
  //   pushes the whole column down to open one — nodes the user never asked to move.
  return x < 0 || y < 0 ? null : { x, y };
}

/**
 * Where a fork of `cellId` starts; a row is the cell's snapped y. Null when refused.
 * Right: the first column, left to right, that starts at or past the output column of the cell's pair
 * (`Pair.outputX`) and holds at least one code cell. When a new code cell (`w` × NODE_SIZE.code.h) on
 * the cell's row there would overlap the cell's own output, the slot is one gap under that output
 * instead, rounded up to the grid. With no such column, a new pair one gap right of the cell's pair
 * (`Pair.right`), on the cell's row. A slot another node already holds is left to the engine's pack,
 * as for any placed node.
 * Left: a new pair left of the cell's column, on the cell's row, refused when it would start before x 0.
 */
export function forkOf(nodes: EngineNode[], cellId: string, side: 'right' | 'left', w: number = NODE_SIZE.code.w): { x: number; y: number } | null {
  const cell = nodes.find(n => n.id === cellId);
  if (!cell || cell.type !== 'code') return null;
  const pairs = derivePairs(nodes, deriveColumns(nodes));
  const pair = pairs.find(p => p.column.cellIds.includes(cellId));
  if (!pair) return null;
  if (side === 'right') {
    // - a column that starts before `outputX` reaches over the cell's own column: a fork there would
    //   sit on the cell itself
    const map = byId(nodes);
    const next = pairs.find(p => p.column.x >= pair.outputX && p.column.cellIds.some(id => map.get(id)?.type === 'code'));
    if (!next) return { x: gridUp(pair.right + GRID), y: snapGrid(cell.y) };
    // - that column can be the cell's own output column: the fork goes under the output rather than
    //   onto it, which would push the cell and its whole column down
    const out = map.get(cell.outputNodeId ?? '');
    const slot = { x: next.column.x, y: snapGrid(cell.y), w, h: NODE_SIZE.code.h };
    return out && overlaps(slot, out) ? { x: slot.x, y: gridUp(out.y + out.h + GRID) } : { x: slot.x, y: slot.y };
  }
  // - down, not up: the left fork keeps its full gap from the column it forks off
  const x = Math.floor((pair.column.x - GRID - (w + GRID + OUTPUT_MIN_W)) / GRID) * GRID;
  return x < 0 ? null : { x, y: snapGrid(cell.y) };
}

/** Geometry of the output cell of `codeId`: the pair's output column, the code's y; existing size kept. */
export function placeOutput(nodes: EngineNode[], codeId: string, existing?: { w: number; h: number }): { x: number; y: number; width: number; height: number } | null {
  const code = nodes.find(n => n.id === codeId);
  if (!code || code.type !== 'code') return null;
  const pairs = derivePairs(nodes, deriveColumns(nodes));
  const pair = pairs.find(p => p.column.cellIds.includes(codeId));
  if (!pair) return null;
  // - level with the cell: code heights step by 50, so a cell's y is often off the 100 grid
  return { x: pair.outputX, y: code.y, width: existing?.w ?? OUTPUT_MIN_W, height: existing?.h ?? OUTPUT_DEFAULT_H };
}

/**
 * Apply patches to canvas-shaped nodes; the same array reference when nothing changed. The `w`/`h`
 * branch is kept for content measurement: no engine function emits a size yet.
 */
export function applyPatchesToCanvas<T extends { id: string; x: number; y: number; width: number; height: number }>(nodes: T[], p: Patches): T[] {
  if (Object.keys(p).length === 0) return nodes;
  return nodes.map(n => {
    const q = p[n.id];
    return q ? { ...n, x: q.x, y: q.y, ...(q.w !== undefined ? { width: q.w } : {}), ...(q.h !== undefined ? { height: q.h } : {}) } : n;
  });
}

/** A node as the file holds it — what every caller of the section helpers below has in hand. */
export interface CanvasShapedNode { id: string; type: string; x: number; y: number; width: number; height: number; outputNodeId?: string }

/** Which section to slice: a node id, or `{ nodeId }` / `{ sectionId }` when the caller has one. */
export type SectionAnchor = string | { nodeId?: string; sectionId?: string };

// - the derived lane an anchor names
function anchorLane(nodes: CanvasShapedNode[], sections: SectionLane[], anchor: SectionAnchor) {
  const nodeId = typeof anchor === 'string' ? anchor : anchor.nodeId;
  const derived = deriveLanes(nodes, sections);
  return typeof anchor !== 'string' && anchor.sectionId !== undefined
    ? derived.find(l => l.id === anchor.sectionId)
    : derived.find(l => nodeId !== undefined && l.memberIds.includes(nodeId));
}

/**
 * One section's nodes as the engine sees them: the lane the anchor names, its folded members
 * included (deriveLanes lists them). Null when the canvas has no sections — a file written before
 * they existed — or the anchor sits in none: the engine lays out ONE section, so there is nothing
 * for it to work on and the caller leaves the geometry alone.
 * `extraIds` are nodes the operation created FROM the anchor: they are laid out with the anchor's
 * section even when their y falls in the next one, which is what keeps a new cell in the section it
 * was created from rather than handing it to the section below.
 */
export function sectionEngineNodes(nodes: CanvasShapedNode[], sections: SectionLane[], anchor: SectionAnchor, extraIds?: Iterable<string>): EngineNode[] | null {
  const lane = anchorLane(nodes, sections, anchor);
  if (!lane) return null;
  const members = new Set([...lane.memberIds, ...(extraIds ?? [])]);
  return toEngineNodes(nodes.filter(n => members.has(n.id)));
}

/**
 * That same section's members as `fitLanes`' `own`: node id → the section's lane index. A cell the
 * engine pushed past the section's bottom edge still counts for THAT section, so the section grows
 * and the ones below move down, instead of the one below adopting the cell and leaving the overlap.
 * `extraIds` (the same ones `sectionEngineNodes` took) get the anchor's lane index too, so a node
 * created below the section's bottom edge grows it instead of joining the section under it.
 * Read it BEFORE the engine runs; empty when the anchor names no section.
 */
export function sectionMembership(nodes: CanvasShapedNode[], sections: SectionLane[], anchor: SectionAnchor, extraIds?: Iterable<string>): Map<string, number> {
  const lane = anchorLane(nodes, sections, anchor);
  return new Map(lane ? [...lane.memberIds, ...(extraIds ?? [])].map(id => [id, lane.index] as const) : []);
}

/**
 * Lay out the section holding `nodeId` and apply what moved. `canvas.nodes` is replaced, `canvas`
 * itself never is: the host's document holds that reference. Returns the section's membership as it
 * stood BEFORE the engine ran; the caller hands it to `applyLaneFit`, so a cell the pack pushed past
 * the section's bottom edge grows that section instead of moving into the one below.
 * `joining` are nodes the write created from `nodeId` — a run's output cell: they belong to ITS
 * section whatever their y, so a node placed past the bottom edge grows that section too.
 */
export function layoutAround(canvas: CanvasData, nodeId: string, opts: LayoutOpts, joining?: string[]): Map<string, number> {
  const sections = canvas.metadata?.sections ?? [];
  const around   = sectionEngineNodes(canvas.nodes, sections, nodeId, joining);
  if (!around) return new Map();
  const own = sectionMembership(canvas.nodes, sections, nodeId, joining);
  // - the cells a sequence edge holds on another cell's row, and the nodes hanging below another node
  //   (§3.5), as the webview reads them
  const riders = ridersOf(around, canvas.edges);
  const hanging = hangingBelow(around, canvas.edges);
  canvas.nodes = applyPatchesToCanvas(canvas.nodes, layoutSection(around, { ...opts, riders, hanging, mosaic: isMosaic(canvas) }));
  return own;
}

/**
 * The columns a delete leaves a hole in, read BEFORE the removal so the engine can close them after:
 * every deleted node leaves one in its own column, whatever its type, except an output cell — which
 * counts for its code cell's column, so a code cell going with its output leaves one entry, not two.
 * One entry per column; empty when the canvas has no sections.
 */
export function columnsOfDeleted(nodes: CanvasShapedNode[], sections: SectionLane[], deletedIds: Set<string>): { sectionId: string; columnX: number }[] {
  if (sections.length === 0) return [];
  const derived = deriveLanes(nodes, sections);
  const seen = new Set<string>();
  const cols: { sectionId: string; columnX: number }[] = [];
  for (const n of nodes) {
    if (!deletedIds.has(n.id)) continue;
    const member = nodes.find(c => c.type === 'code' && c.outputNodeId === n.id) ?? n;
    const lane = derived.find(l => l.memberIds.includes(member.id));
    if (!lane) continue;
    const key = `${lane.id}|${snapGrid(member.x)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    cols.push({ sectionId: lane.id, columnX: snapGrid(member.x) });
  }
  return cols;
}

/** Adapter: canvas nodes → engine nodes (the file's `width`/`height` → `w`/`h`). A group is left out. */
export function toEngineNodes(nodes: CanvasShapedNode[]): EngineNode[] {
  return nodes.filter(n => !isGroup(n)).map(n => ({ id: n.id, type: n.type, x: n.x, y: n.y, w: n.width, h: n.height, ...(n.outputNodeId ? { outputNodeId: n.outputNodeId } : {}) }));
}
