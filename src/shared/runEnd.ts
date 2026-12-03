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
