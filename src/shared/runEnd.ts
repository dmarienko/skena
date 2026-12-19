import type { CanvasData } from './types';
import { columnsOfDeleted, layoutAround } from './layoutEngine';
import { ownedOutputId } from './outputLink';
import { applyLaneFit, pruneFoldedIds } from './sectionLanes';

/**
 * A code cell's run has ended: its status, when it ended (`lastRun`) and, when its running mark is on it, how
 * long the run took from that mark (`lastTook`, ms); without the mark there is no duration to give.
 */
export function markRunEnd(cell: { lastStatus?: 'ok' | 'error' | 'running'; lastRun?: number; lastTook?: number }, status: 'ok' | 'error', now = Date.now()): void {
  cell.lastTook = cell.lastStatus === 'running' && typeof cell.lastRun === 'number' ? Math.max(0, now - cell.lastRun) : undefined;
  if (cell.lastTook === undefined) delete cell.lastTook;
  cell.lastStatus = status;
  cell.lastRun = now;
}

/**
 * A run of `cell` showed nothing: the output cell an earlier run left (an error, say) would read as this
 * run's result, so it goes, as `xx` removes it — the node, its edges, the cell's link to it and its place in
 * a fold list — and its column closes up. Writes into `c` (the caller's canvas, as the run's other writes
 * do). Returns the removed node's id, or null when the cell has no output of its own.
 */
export function dropOutput(c: CanvasData, cell: { id: string; outputNodeId?: string }): string | null {
  const id = ownedOutputId(c.nodes, c.edges, cell);
  if (!id) return null;
  const gone = new Set([id]);
  // - read while the output is still there: it counts for its code cell's column
  const holes = columnsOfDeleted(c.nodes, c.metadata?.sections ?? [], gone);
  c.nodes = c.nodes.filter(n => n.id !== id);
  c.edges = c.edges.filter(e => e.fromNode !== id && e.toNode !== id);
  delete cell.outputNodeId;
  if (c.metadata?.sections) c.metadata = { ...c.metadata, sections: pruneFoldedIds(c.metadata.sections, gone) };
  for (const h of holes) {
    const own = layoutAround(c, cell.id, { columnX: h.columnX });
    Object.assign(c, applyLaneFit(c, Date.now(), own));
  }
  return id;
}
