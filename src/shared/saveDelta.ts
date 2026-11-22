/**
 * What a webview save sends: the nodes that differ from the canvas version the save is based on, and
 * everything else in full. A canvas's weight is in its nodes (an output cell can hold megabytes), so a
 * save that changed one node sends one node, and a node that only moved or changed size is sent as its
 * place alone (`moved`): an `o` that pushed 45 nodes of factors-essentials down sent 4.4 MB before. The
 * host applies it to its own canvas at that version (`applySaveDelta`); edges, metadata and the viewport
 * are small and sent whole. No vscode or DOM import.
 */
import type { CanvasData, CanvasNode } from './types';

/** - where a node is and its size: what `moved` carries */
export interface NodePlace { id: string; x: number; y: number; width: number; height: number }

export interface SaveDelta {
  /** - every node whose content differs from the base's, or that the base does not have */
  upsert: CanvasNode[];
  /** - every node that differs from the base's only in where it is or its size */
  moved?: NodePlace[];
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

const PLACE = new Set(['x', 'y', 'width', 'height']);

// - `a` and `b` have the same fields and differ in none but the place ones
function placeOnly(a: CanvasNode, b: CanvasNode): boolean {
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  const ra = a as unknown as Record<string, unknown>, rb = b as unknown as Record<string, unknown>;
  return ka.every(k => Object.prototype.hasOwnProperty.call(rb, k) && (PLACE.has(k) || same(ra[k], rb[k])));
}

/** The delta that turns `base` into `mine`. */
export function makeSaveDelta(base: CanvasData, mine: CanvasData): SaveDelta {
  const was = new Map(base.nodes.map(n => [n.id, n]));
  const upsert: CanvasNode[] = [];
  const moved: NodePlace[] = [];
  for (const n of mine.nodes) {
    const b = was.get(n.id);
    if (b && sameNode(b, n)) continue;
    if (b && placeOnly(b, n)) moved.push({ id: n.id, x: n.x, y: n.y, width: n.width, height: n.height });
    else upsert.push(n);
  }
  const { nodes: _nodes, ...rest } = mine;
  return { upsert, ...(moved.length ? { moved } : {}), order: mine.nodes.map(n => n.id), rest };
}

/**
 * Whether `a` and `b` differ in nothing but the viewport: the same nodes, edges and metadata. Such a save
 * (a pan, a focus move that panned) need not be written at once (CanvasFile.save).
 */
export function onlyViewportDiffers(a: CanvasData, b: CanvasData): boolean {
  if (a.nodes.length !== b.nodes.length || a.nodes.some((n, i) => n !== b.nodes[i] && !sameNode(n, b.nodes[i]))) return false;
  const ra = a as unknown as Record<string, unknown>, rb = b as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(ra), ...Object.keys(rb)]);
  for (const k of keys) {
    if (k === 'nodes' || k === 'viewport') continue;
    if (JSON.stringify(ra[k]) !== JSON.stringify(rb[k])) return false;
  }
  return true;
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
  for (const m of delta.moved ?? []) {
    const n = byId.get(m.id);
    if (!n) return null;
    byId.set(m.id, { ...n, x: m.x, y: m.y, width: m.width, height: m.height });
  }
  const nodes: CanvasNode[] = [];
  for (const id of delta.order) {
    const n = byId.get(id);
    if (!n) return null;
    nodes.push(n);
  }
  return { ...delta.rest, nodes };
}
