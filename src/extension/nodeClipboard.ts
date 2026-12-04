import * as path from 'path';
import type { CanvasEdge, CanvasNode } from '../shared/types';

/**
 * The nodes last copied (yy, Ctrl+C) in any canvas of this window. Each canvas is its own webview, so the host
 * keeps them and sends them to every canvas, which can then paste them; `fromDir` is the folder of the canvas
 * they were copied in.
 */
export interface NodeClipboard {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  fromDir: string;
  /** - the system clipboard's text when the nodes were copied: a Ctrl+V of that text pastes the nodes */
  osText?: string;
  /** - the last copy was a node reference (c,c), this one: p pastes it as Ctrl+V does; `nodes` is empty */
  reference?: string;
}

/** - a path relative to the canvas: not absolute, not a URI (`vault://`, `https:`), not `#`, `~` or `/` led */
const relativePath = (p: string) => p !== '' && !path.isAbsolute(p) && !/^[a-z][\w+.-]*:/i.test(p) && !/^[#~/]/.test(p);

/** - a markdown link's or image's target: `](target` up to a space or `)`, or `](<target>` */
const LINK_TARGET = /(\]\()(<[^>\n]+>|[^)\s]+)/g;

/**
 * The nodes as a canvas in `toDir` has to have them: a file node's path and the targets of markdown links in a
 * text node, where relative to the canvas, rewritten from `fromDir` to `toDir` (a #fragment kept); anything else
 * as it is.
 */
export function rebaseNodePaths(nodes: CanvasNode[], fromDir: string, toDir: string): CanvasNode[] {
  if (path.resolve(fromDir) === path.resolve(toDir)) return nodes;
  const moved = (p: string) => path.relative(toDir, path.resolve(fromDir, p)).split(path.sep).join('/');
  const target = (t: string) => {
    const angled = t.startsWith('<') && t.endsWith('>');
    const raw = angled ? t.slice(1, -1) : t;
    const cut = raw.search(/[#?]/);
    const file = cut < 0 ? raw : raw.slice(0, cut);
    if (!relativePath(file)) return t;
    const out = moved(file) + (cut < 0 ? '' : raw.slice(cut));
    return angled ? `<${out}>` : out;
  };
  return nodes.map(n => {
    if (n.type === 'file' && relativePath(n.file)) return { ...n, file: moved(n.file) };
    if (n.type === 'text') return { ...n, text: n.text.replace(LINK_TARGET, (_, open: string, t: string) => open + target(t)) };
    return n;
  });
}
