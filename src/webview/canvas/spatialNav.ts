/**
 * Spatial navigation and the reveal pan. Pure: CanvasView maps its refs into these, so both are
 * testable without React Flow. `findNearestNode` picks the node a direction key lands on;
 * `focusAfterDelete` picks the one that takes the focus when the focused node goes away;
 * `revealPan` returns the smallest viewport move that shows a node (with its output when the pair
 * fits); `edgesOnSide` orders the edges of one border and `connectionLabels` gives every connection
 * of a node the key that follows it.
 */

import { GRID } from '../../shared/constants';
import { facingSide, sideOfHandle, type Point, type Side } from '../../shared/edgeRouting';
import { snapGrid } from '../../shared/grid';
import { laneIndexForNode, pinnedLaneIndex, sortLanes, type SectionLane } from '../../shared/sectionLanes';

export type NavDir = 'left' | 'right' | 'up' | 'down';
export interface NavNode { id: string; x: number; y: number; w: number; h: number }
export interface NavEdge { id?: string; source: string; target: string; sourceHandle?: string | null; targetHandle?: string | null }
/**
 * - `skipSections`: j/k pass over a section with nothing in reach instead of stopping there; `anyLast`: when all of
 *   that finds nothing, the node anywhere that way with the best navScore (both for the looking glass)
 */
export interface NavContext { nodes: NavNode[]; lanes: SectionLane[]; skipSections?: boolean; anyLast?: boolean }

// - ranking: aligned beats near
const CROSS_WEIGHT = 2.5;
// - a target whose near edge sits at most half a grid behind the source's far edge still counts
const BEHIND_SLACK = GRID / 2;
// - a node just off from's span wins over the nearest one in it when it is more than this much nearer (canvas
//   px): aligned beats near, but not across the canvas
const NEARER_BY = 10 * GRID;

/**
 * The three distances between the boxes along `dir`, in flow units. `gap` runs from `from`'s far
 * edge to `to`'s near edge, and is negative when the two overlap on the pressed axis. `overlap` is
 * the length the two spans share on the other axis — 0 when they only touch, negative when they
 * miss. `off` is that miss, 0 from a touch upwards.
 */
function boxDelta(from: NavNode, to: NavNode, dir: NavDir): { gap: number; off: number; overlap: number } {
  const horiz = dir === 'left' || dir === 'right';
  const gap =
    dir === 'right' ? to.x - (from.x + from.w) :
    dir === 'left'  ? from.x - (to.x + to.w) :
    dir === 'down'  ? to.y - (from.y + from.h) :
                      from.y - (to.y + to.h);
  const aNear = horiz ? from.y : from.x, aFar = aNear + (horiz ? from.h : from.w);
  const bNear = horiz ? to.y : to.x,     bFar = bNear + (horiz ? to.h : to.w);
  const overlap = Math.min(aFar, bFar) - Math.max(aNear, bNear);
  return { gap, off: Math.max(0, -overlap), overlap };
}

/**
 * How far `to` sits from `from` along `dir`: the gap between the two boxes on the pressed axis plus
 * their off-axis miss weighted up, so an aligned node beats one off to the side. Measured edge to
 * edge, never centre to centre — a tall node beside a short one has a far-off centre but no gap.
 * A candidate that does not share any of the source's span on the other axis pays one grid on top
 * of the miss. `findNearestNode` drops such a candidate before scoring, so there the score is the
 * gap.
 */
export function navScore(from: NavNode, to: NavNode, dir: NavDir): number {
  const { gap, off, overlap } = boxDelta(from, to, dir);
  return gap + CROSS_WEIGHT * (overlap > 0 ? 0 : GRID + off);
}

/**
 * The winner among `nodes`, scored by `scoreOf`: lowest score wins. A tied score goes to the
 * candidate whose near edge (top for `h`/`l`, left for `j`/`k`) sits closest to `from`'s, then to
 * the wider overlap, then to the first node in canvas order.
 */
function bestOf(from: NavNode, dir: NavDir, horiz: boolean, nodes: NavNode[], scoreOf: (n: NavNode) => number): string | null {
  let best: string | null = null;
  let bestScore = Infinity;
  let bestNear = Infinity;
  let bestOverlap = -Infinity;
  for (const n of nodes) {
    const { overlap } = boxDelta(from, n, dir);
    const s = scoreOf(n);
    const near = horiz ? Math.abs(n.y - from.y) : Math.abs(n.x - from.x);
    const better = s < bestScore || (s === bestScore && (near < bestNear || (near === bestNear && overlap > bestOverlap)));
    if (better) { bestScore = s; bestNear = near; bestOverlap = overlap; best = n.id; }
  }
  return best;
}

/**
 * The node to focus when `dir` is pressed on `from`, or null when nothing qualifies. A direction key
 * moves inside one section: first a candidate that shares part of `from`'s span on the other axis —
 * its row band for `h`/`l`, its column for `j`/`k` — wired or not (a node connected elsewhere is
 * reached with `g`, never with a direction key). When that band holds nothing in `dir`, the next band
 * over on either side is tried — the neighbouring column for `j`/`k`, the neighbouring row for
 * `h`/`l` — never a band beyond that. A band is a grid-snapped x (`j`/`k`) or y (`h`/`l`) of a node of
 * the section that itself lies in `dir`; a node behind `from` draws no band; a fallback candidate sits
 * exactly on one of those two bands, lies in `dir`, and is within one grid gap (`GRID`) of `from`'s
 * span on the side axis. Picked by gap alone, then by the same tie rules as the first pass. When the band does
 * hold a candidate, the nearest node just off `from`'s span (at most one grid to the side, on any band, its
 * gap at most `NEARER_BY`) wins over it when its gap is more than `NEARER_BY` smaller (an aligned node across
 * the canvas loses to a neighbour just off the row).
 * `h`/`l` never leave `from`'s section. `j`/`k` leave it only when it holds nothing that way, and then
 * only for the next section in `dir` that shows a node (a folded or empty one is passed over), where
 * the same two passes run; nothing there means no move, never a section beyond it, unless
 * `skipSections` is set: then on to the next section that way with a node in reach. With `anyLast`, when
 * nothing is found that way, any shown node that lies that way, more that way than across (within 45 degrees,
 * centre to centre), by navScore, in any section.
 */
export function findNearestNode(from: NavNode, dir: NavDir, ctx: NavContext): string | null {
  const horiz = dir === 'left' || dir === 'right';
  const sorted = sortLanes(ctx.lanes);
  const pinned = pinnedLaneIndex(sorted);
  const laneOf = (n: NavNode) => (sorted.length ? laneIndexForNode(sorted, { id: n.id, y: n.y }, pinned) : -1);
  const fromLane = laneOf(from);
  const inDir = (gap: number) => gap >= -BEHIND_SLACK;
  const shown = ctx.nodes.filter(n => n.id !== from.id && !pinned.has(n.id));

  const inLane = (lane: number): string | null => {
    const members = shown.filter(n => laneOf(n) === lane);
    const inBand = members.filter(n => {
      const { gap, overlap } = boxDelta(from, n, dir);
      return overlap > 0 && inDir(gap);
    });
    // - the two bands next to from's own, on either side, drawn from the section's nodes that lie in the
    //   pressed direction — never a band further out than that, and never a band a node BEHIND from would
    //   draw (it is not on the way there)
    const neighbourBand = (): string | null => {
      const bandOf = (n: NavNode) => snapGrid(horiz ? n.y : n.x);
      const ownBand = bandOf(from);
      let lowerBand = -Infinity;
      let upperBand = Infinity;
      for (const n of members) {
        if (!inDir(boxDelta(from, n, dir).gap)) continue;
        const band = bandOf(n);
        if (band < ownBand && band > lowerBand) lowerBand = band;
        if (band > ownBand && band < upperBand) upperBand = band;
      }
      const neighbourBands = new Set([lowerBand, upperBand].filter(Number.isFinite));
      if (neighbourBands.size === 0) return null;
      const fallback = members.filter(n => {
        if (!neighbourBands.has(bandOf(n))) return false;
        const { gap, off } = boxDelta(from, n, dir);
        // - a neighbouring-band node still has to sit within one grid gap, side to side, of from's own
        //   span — a distant node on the same band is not a fallback target
        return inDir(gap) && off <= GRID;
      });
      return bestOf(from, dir, horiz, fallback, n => boxDelta(from, n, dir).gap);
    };
    const primary = bestOf(from, dir, horiz, inBand, n => navScore(from, n, dir));
    if (primary === null) return neighbourBand();
    // - the nearest node just off from's span (at most one grid to the side, whatever its band, at most NEARER_BY
    //   away) wins over the band's own pick when that is more than NEARER_BY farther
    const justOff = members.filter(n => {
      const { gap, overlap, off } = boxDelta(from, n, dir);
      return inDir(gap) && gap <= NEARER_BY && overlap <= 0 && off <= GRID;
    });
    const near = bestOf(from, dir, horiz, justOff, n => boxDelta(from, n, dir).gap);
    const gapOf = (id: string) => boxDelta(from, members.find(n => n.id === id)!, dir).gap;
    return near !== null && gapOf(primary) - gapOf(near) > NEARER_BY ? near : primary;
  };

  const anywhere = (): string | null => {
    if (!ctx.anyLast) return null;
    // - only a node that lies more that way than across (within 45 degrees, centre to centre): a node far to
    //   the side is not 'down' from here, and the glass would carry it into the cross from where it is drawn
    const fx = from.x + from.w / 2, fy = from.y + from.h / 2;
    const facing = (n: NavNode) => {
      const dx = n.x + n.w / 2 - fx, dy = n.y + n.h / 2 - fy;
      return horiz ? Math.abs(dx) >= Math.abs(dy) : Math.abs(dy) >= Math.abs(dx);
    };
    const ahead = shown.filter(n => inDir(boxDelta(from, n, dir).gap) && facing(n));
    return bestOf(from, dir, horiz, ahead, n => navScore(from, n, dir));
  };
  const own = inLane(fromLane);
  if (own !== null) return own;
  if (horiz || !sorted.length) return anywhere();
  // - the next section that way showing any node; a folded one shows none
  const step = dir === 'down' ? 1 : -1;
  const shownLanes = new Set(shown.map(laneOf));
  for (let lane = fromLane + step; lane >= 0 && lane < sorted.length; lane += step) {
    if (!shownLanes.has(lane)) continue;
    const hit = inLane(lane);
    if (hit !== null) return hit;
    if (!ctx.skipSections) break;
  }
  return anywhere();
}

/** The box a delete leaves behind, with the section it sat in — both read before the removal. */
export interface DeletedBox { x: number; y: number; w: number; h: number; sectionId?: string }
/** A node the focus may land on. `hidden` is true while a fold keeps it off screen. */
export interface FocusCandidate extends DeletedBox { id: string; hidden: boolean }

// - the clearance between two spans on one axis, 0 while they overlap
function spanGap(aNear: number, aLen: number, bNear: number, bLen: number): number {
  return Math.max(0, aNear - (bNear + bLen), bNear - (aNear + aLen));
}

/**
 * How far two boxes sit apart, edge to edge like `navScore`, but both axes combined and without a
 * direction: the horizontal and vertical clearances, each 0 where the two spans overlap.
 * Two boxes that overlap on both axes are 0 apart.
 */
function boxGap(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): number {
  return Math.hypot(spanGap(a.x, a.w, b.x, b.w), spanGap(a.y, a.h, b.y, b.h));
}

function nearestBox(from: DeletedBox, candidates: FocusCandidate[]): string | null {
  let best: string | null = null;
  let bestGap = Infinity;
  for (const c of candidates) {
    const d = boxGap(from, c);
    // - a tie keeps the first candidate, so the canvas order decides
    if (d < bestGap) { bestGap = d; best = c.id; }
  }
  return best;
}

// - the nearest of `column` above or below the hole; at an equal distance the one above wins
function nearestInColumn(from: DeletedBox, column: FocusCandidate[]): string | null {
  let best: string | null = null;
  let bestGap = Infinity;
  let bestAbove = false;
  for (const c of column) {
    const d = spanGap(from.y, from.h, c.y, c.h);
    const above = c.y < from.y;
    if (d < bestGap || (d === bestGap && above && !bestAbove)) { bestGap = d; best = c.id; bestAbove = above; }
  }
  return best;
}

/**
 * The node to focus once `deleted` is gone, from the section the deleted node sat in (else from
 * anywhere on screen): the nearest node above or below it in its own column — one sharing part of
 * its x-span — and only when the column has none, the nearest box in any direction. Else null.
 * Staying in the section comes first whatever the distance, so a delete never throws the focus into
 * a neighbouring section while the current one still has content. Folded nodes are never chosen;
 * the caller leaves band nodes and kernel badges out of `candidates` altogether.
 */
export function focusAfterDelete(deleted: DeletedBox, candidates: FocusCandidate[]): string | null {
  const onScreen = candidates.filter(c => !c.hidden);
  const sameSection = onScreen.filter(c => c.sectionId === deleted.sectionId);
  const pool = sameSection.length ? sameSection : onScreen;
  const column = pool.filter(c => Math.min(deleted.x + deleted.w, c.x + c.w) - Math.max(deleted.x, c.x) > 0);
  return column.length ? nearestInColumn(deleted, column) : nearestBox(deleted, pool);
}

export interface Box { x1: number; y1: number; x2: number; y2: number }
export interface Rect { left: number; top: number; right: number; bottom: number }
export interface Viewport { x: number; y: number; zoom: number }

export const REVEAL_MARGIN = 24;

/**
 * The smallest pan that shows `node` — or `pair` (node + output) when that box fits inside `area`
 * at the current zoom — with `margin` px kept clear. Null when nothing has to move. Zoom is kept;
 * a box wider/taller than the area is aligned on its near edge (top, left) instead, so that edge
 * always lands inside the view even though the far one still overflows.
 * `node`/`pair` are flow coordinates; `area` and the result are pane pixels.
 */
export function revealPan(node: Box, pair: Box | null, area: Rect, vp: Viewport, margin = REVEAL_MARGIN): { x: number; y: number } | null {
  const usableW = area.right - area.left - 2 * margin;
  const usableH = area.bottom - area.top - 2 * margin;
  const fits = (b: Box) => (b.x2 - b.x1) * vp.zoom <= usableW && (b.y2 - b.y1) * vp.zoom <= usableH;
  const box = pair && fits(pair) ? pair : node;
  const sx1 = box.x1 * vp.zoom + vp.x, sy1 = box.y1 * vp.zoom + vp.y;
  const sx2 = box.x2 * vp.zoom + vp.x, sy2 = box.y2 * vp.zoom + vp.y;
  const fitsW = sx2 - sx1 <= usableW;
  const fitsH = sy2 - sy1 <= usableH;
  let dx = 0, dy = 0;
  // - wider than the area: aligning the far edge would push the near edge out, so the near edge wins
  if (!fitsW) dx = area.left + margin - sx1;
  else if (sx1 < area.left + margin) dx = area.left + margin - sx1;
  else if (sx2 > area.right - margin) dx = area.right - margin - sx2;
  if (!fitsH) dy = area.top + margin - sy1;
  else if (sy1 < area.top + margin) dy = area.top + margin - sy1;
  else if (sy2 > area.bottom - margin) dy = area.bottom - margin - sy2;
  if (dx === 0 && dy === 0) return null;
  return { x: vp.x + dx, y: vp.y + dy };
}

// - the follow keys read the routing pass, which orders the edges of one border and hands each end a
//   slot: 0 is the topmost (a left / right border) or leftmost (a top / bottom border) exit point
export interface NavRoute { variant: number; variantIn: number; points: Point[] }
export interface EdgeSideContext {
  /** - the nodes a follow may land on: the caller drops band nodes and folded members */
  nodes: NavNode[];
  edges: NavEdge[];
  routes: ReadonlyMap<string, NavRoute>;
}
export interface SideCandidate {
  /** - the node `g` lands on */
  nodeId: string;
  edgeId?: string;
  /** - where the edge meets the border, from the route; absent while the edge has no route */
  at?: Point;
}

/**
 * The candidates `g` can land on from `from` through `side`: the other end of every edge attached to
 * that border, ordered by the slot the routing pass gave that end — the order the exit points are
 * drawn in, topmost / leftmost first. An edge the pass did not route (its two ends sit in different
 * sections, or the canvas has no sections) has no slot: those go after the slotted ones, ordered by
 * the y of the node at the other end.
 * Two edges may join the same pair on one border; the node is one candidate, taking the first slot.
 */
export function edgesOnSide(from: NavNode, side: Side, ctx: EdgeSideContext): SideCandidate[] {
  const byId = new Map(ctx.nodes.map(n => [n.id, n]));
  interface Ranked extends SideCandidate { slot: number | null; y: number; x: number }
  const best = new Map<string, Ranked>();
  for (const e of ctx.edges) {
    const fromIsSource = e.source === from.id;
    const otherId = fromIsSource ? e.target : e.target === from.id ? e.source : null;
    if (otherId === null || otherId === from.id) continue;
    const other = byId.get(otherId);
    if (!other) continue;
    const handle = sideOfHandle(fromIsSource ? e.sourceHandle : e.targetHandle);
    if ((handle ?? facingSide(from, other)) !== side) continue;
    const route = e.id === undefined ? undefined : ctx.routes.get(e.id);
    const ends = route?.points ?? [];
    const cand: Ranked = {
      nodeId: otherId,
      edgeId: e.id,
      at: ends.length ? (fromIsSource ? ends[0] : ends[ends.length - 1]) : undefined,
      slot: route ? (fromIsSource ? route.variant : route.variantIn) : null,
      y: other.y, x: other.x,
    };
    const held = best.get(otherId);
    if (!held || rank(cand, held) < 0) best.set(otherId, cand);
  }
  return [...best.values()].sort(rank).map(({ nodeId, edgeId, at }) => ({ nodeId, edgeId, at }));
}

// - a slotted candidate always precedes an unslotted one; ties among the unslotted go by position
function rank(a: { slot: number | null; y: number; x: number }, b: { slot: number | null; y: number; x: number }): number {
  if (a.slot !== null && b.slot !== null) return a.slot - b.slot;
  if (a.slot !== null) return -1;
  if (b.slot !== null) return 1;
  return a.y - b.y || a.x - b.x;
}

// - the first connection of a border takes that border's vim key
const SIDE_KEY: Record<Side, string> = { left: 'h', top: 'k', right: 'l', bottom: 'j' };
// - and the borders are walked in that order, so the labels of a given node never move
const LABEL_SIDES: Side[] = ['left', 'top', 'right', 'bottom'];
// - one sequence for every connection past the first of its border, shared by all four borders.
//   g is out (it re-arms the chord) and so are h j k l (already a border's first label).
const OVERFLOW = '123456789abcdefimnopqrstuvwxyz';

export interface ConnectionLabel { label: string; side: Side; nodeId: string; edgeId?: string; at?: Point }

/**
 * The key to press for every connection of `from`, in and out, on all four borders. The first
 * connection of a border is its own vim key — left `h`, top `k`, right `l`, bottom `j` — and every
 * further one takes the next symbol of OVERFLOW, walked left, top, right, bottom, in the drawn
 * (exit-slot) order inside each border. So two connections left and three right read `h 1` and
 * `l 2 3`. A border with no connection contributes nothing, and a node with more connections than
 * the sequence has symbols leaves the last ones unlabelled.
 */
export function connectionLabels(from: NavNode, ctx: EdgeSideContext): ConnectionLabel[] {
  const out: ConnectionLabel[] = [];
  let next = 0;
  for (const side of LABEL_SIDES) {
    edgesOnSide(from, side, ctx).forEach((c, i) => {
      const label = i === 0 ? SIDE_KEY[side] : OVERFLOW[next++];
      if (label === undefined) return;
      out.push({ label, side, nodeId: c.nodeId, edgeId: c.edgeId, at: c.at });
    });
  }
  return out;
}
