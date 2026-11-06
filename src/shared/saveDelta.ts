/**
 * What a webview save sends: the nodes that differ from the canvas version the save is based on, and
 * everything else in full. A canvas's weight is in its nodes (an output cell can hold megabytes), so a
 * save that moved one node sends one node. The host applies it to its own canvas at that version
 * (`applySaveDelta`); edges, metadata and the viewport are small and sent whole. No vscode or DOM import.
 */
import type { CanvasData, CanvasNode } from './types';

export interface SaveDelta {
  /** - every node whose content differs from the base's, or that the base does not have */
  upsert: CanvasNode[];
  /** - the ids of all the canvas's nodes, in order: a base node missing from it was removed */
  order: string[];
  /** - the canvas without its nodes: edges, metadata, viewport and any other field, in full */
  rest: Omit<CanvasData, 'nodes'>;
}

// - two values of one field, compared without walking a large string: the same object or the same
//   primitive is equal; a small object or array is compared by its JSON
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

function sameNode(a: CanvasNode, b: CanvasNode): boolean {
  if (a === b) return true;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  const ra = a as unknown as Record<string, unknown>, rb = b as unknown as Record<string, unknown>;
  return ka.every(k => Object.prototype.hasOwnProperty.call(rb, k) && same(ra[k], rb[k]));
}

/** The delta that turns `base` into `mine`. */
export function makeSaveDelta(base: CanvasData, mine: CanvasData): SaveDelta {
  const was = new Map(base.nodes.map(n => [n.id, n]));
  const upsert = mine.nodes.filter(n => { const b = was.get(n.id); return !b || !sameNode(b, n); });
  const { nodes: _nodes, ...rest } = mine;
  return { upsert, order: mine.nodes.map(n => n.id), rest };
}

/** Whether `b` holds the nodes of `a`, in the same order and with the same fields. */
export function sameNodes(a: CanvasData, b: CanvasData): boolean {
  return a.nodes.length === b.nodes.length && a.nodes.every((n, i) => b.nodes[i].id === n.id && sameNode(n, b.nodes[i]));
}

/**
 * `host` with `delta` applied: the canvas the webview saved, when `host` is the version its delta was
 * made from. Null when the order names a node neither `host` nor the delta has: the two are not the
 * same version, and the save has to be refused.
 */
export function applySaveDelta(host: CanvasData, delta: SaveDelta): CanvasData | null {
  const byId = new Map(host.nodes.map(n => [n.id, n]));
  for (const n of delta.upsert) byId.set(n.id, n);
  const nodes: CanvasNode[] = [];
  for (const id of delta.order) {
    const n = byId.get(id);
    if (!n) return null;
    nodes.push(n);
  }
  return { ...delta.rest, nodes };
}
