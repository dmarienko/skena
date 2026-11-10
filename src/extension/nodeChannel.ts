/**
 * The live channel between an agent (over MCP, through the relay) and the page of an interactive html node
 * (an html cell with `interactive`, an .html file node) on an open canvas. Messages to a node go to the
 * canvas's webview, which hands them to the node's frame; while the canvas is not open they wait here, per
 * canvas, and go out when it opens. Events a page sends come back through the webview and are kept here
 * per canvas, numbered, for canvas_events to read. All of it lives in this extension's memory: a window
 * reload drops what waits and what was kept. No vscode import.
 */

export interface NodeMessage { nodeId: string; data: unknown }
export interface NodeEvent { seq: number; at: string; nodeId: string; label?: string; data: unknown }

/** - the most events kept per canvas; older ones are dropped first */
export const EVENTS_KEPT = 1000;
/** - the most messages waiting per canvas for it to open; older ones are dropped first */
export const MESSAGES_WAITING = 200;
/** - the largest message or event, as JSON */
export const DATA_LIMIT = 256 * 1024;

/** - the longest a reader waits for an event (canvas_events wait) */
export const WAIT_LIMIT_MS = 300_000;

export class NodeChannel {
  private waiting = new Map<string, NodeMessage[]>();
  private events = new Map<string, NodeEvent[]>();
  private seq = 0;
  // - readers waiting for the next event of a canvas: each checks the new event against its filter
  private readers = new Map<string, Set<(e: NodeEvent) => void>>();

  /**
   * A message for `nodeId` on the canvas at `canvasPath`: handed to `send` when the canvas is open (its
   * webview is given), else kept until `flush` runs for that canvas.
   */
  post(canvasPath: string, msg: NodeMessage, send?: (m: NodeMessage) => void): 'delivered' | 'queued' {
    if (send) { send(msg); return 'delivered'; }
    const q = this.waiting.get(canvasPath) ?? [];
    q.push(msg);
    if (q.length > MESSAGES_WAITING) q.splice(0, q.length - MESSAGES_WAITING);
    this.waiting.set(canvasPath, q);
    return 'queued';
  }

  /** - the canvas opened: what waited for it goes out, in the order it came */
  flush(canvasPath: string, send: (m: NodeMessage) => void): number {
    const q = this.waiting.get(canvasPath) ?? [];
    this.waiting.delete(canvasPath);
    q.forEach(send);
    return q.length;
  }

  /** - an event a page sent; numbered across all canvases, so a number is never reused */
  record(canvasPath: string, e: Omit<NodeEvent, 'seq' | 'at'>, now = new Date()): NodeEvent {
    const event: NodeEvent = { seq: ++this.seq, at: now.toISOString(), ...e };
    const list = this.events.get(canvasPath) ?? [];
    list.push(event);
    if (list.length > EVENTS_KEPT) list.splice(0, list.length - EVENTS_KEPT);
    this.events.set(canvasPath, list);
    for (const r of [...(this.readers.get(canvasPath) ?? [])]) r(event);
    return event;
  }

  /**
   * As `read`, but with nothing to read yet it waits, up to `ms` (at most WAIT_LIMIT_MS), for the next
   * event that matches, and answers as soon as one comes; at the end of the wait it answers with none.
   */
  wait(canvasPath: string, since = 0, nodeId: string | undefined, ms: number): Promise<{ events: NodeEvent[]; last: number }> {
    const now = this.read(canvasPath, since, nodeId);
    if (now.events.length > 0 || ms <= 0) return Promise.resolve(now);
    return new Promise(resolve => {
      const set = this.readers.get(canvasPath) ?? new Set();
      this.readers.set(canvasPath, set);
      const done = () => {
        clearTimeout(timer);
        set.delete(reader);
        if (set.size === 0) this.readers.delete(canvasPath);
        resolve(this.read(canvasPath, since, nodeId));
      };
      const reader = (e: NodeEvent) => { if (nodeId === undefined || e.nodeId === nodeId) done(); };
      const timer = setTimeout(done, Math.min(ms, WAIT_LIMIT_MS));
      set.add(reader);
    });
  }

  /** - the events of a canvas after `since` (all of them without it), optionally of one node only */
  read(canvasPath: string, since = 0, nodeId?: string): { events: NodeEvent[]; last: number } {
    const all = this.events.get(canvasPath) ?? [];
    const events = all.filter(e => e.seq > since && (nodeId === undefined || e.nodeId === nodeId));
    return { events, last: this.seq };
  }
}

/** - whether `data` is plain JSON within the limit (what a message or an event may carry) */
export function channelData(data: unknown): boolean {
  try {
    const json = JSON.stringify(data);
    return json !== undefined && json.length <= DATA_LIMIT;
  } catch { return false; }
}

export const nodeChannel = new NodeChannel();
