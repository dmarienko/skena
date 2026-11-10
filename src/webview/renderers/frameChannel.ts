/**
 * Where a message for a node's page goes in the webview (canvas_post_message, nodeChannel.ts): to the page,
 * once its frame said it is ready; until then, and while its node is not drawn (a folded section), it waits
 * here, per node, and goes out in order when the frame is ready again.
 */

type Send = (data: unknown) => void;

// - the most messages waiting per node; older ones are dropped first
const WAITING = 200;
const waiting = new Map<string, unknown[]>();
const frames = new Map<string, Send>();

export function deliverToFrame(nodeId: string, data: unknown): void {
  const send = frames.get(nodeId);
  if (send) { send(data); return; }
  const q = waiting.get(nodeId) ?? [];
  q.push(data);
  if (q.length > WAITING) q.splice(0, q.length - WAITING);
  waiting.set(nodeId, q);
}

/** - the node's page is ready: what waited goes to it, and later messages go straight to it */
export function frameReady(nodeId: string, send: Send): void {
  frames.set(nodeId, send);
  const q = waiting.get(nodeId);
  waiting.delete(nodeId);
  q?.forEach(send);
}

/** - the page went away (restarted, unmounted): messages wait again */
export function frameGone(nodeId: string, send: Send): void {
  if (frames.get(nodeId) === send) frames.delete(nodeId);
}
