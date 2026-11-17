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

export class NodeChannel {
  private waiting = new Map<string, NodeMessage[]>();
  private events = new Map<string, NodeEvent[]>();
  private seq = 0;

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
    return event;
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

// - a base64 data: URL of an image a model can be shown
const IMAGE_URL = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/;

/**
 * `data` with each string in it that is a base64 data: URL of an image (png, jpeg, gif, webp) replaced by
 * what `save` returns for it, called in document order; everything else is kept as it is. An event can
 * carry a picture (the whiteboard's snapshot) that canvas_events hands over as a file, not as text.
 */
export function replaceImages(data: unknown, save: (mimeType: string, base64: string) => string): unknown {
  if (typeof data === 'string') {
    const m = IMAGE_URL.exec(data);
    return m ? save(m[1], m[2]) : data;
  }
  if (Array.isArray(data)) return data.map(v => replaceImages(v, save));
  if (data !== null && typeof data === 'object') {
    return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, replaceImages(v, save)]));
  }
  return data;
}

export const nodeChannel = new NodeChannel();
