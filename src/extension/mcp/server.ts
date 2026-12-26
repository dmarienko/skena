/**
 * Skena MCP Server — exposes canvas read/write tools to Claude Code.
 *
 * Bundled as a standalone CJS script (dist/mcp-server.js, no external deps).
 * Deployed to .vscode/skena-mcp.js in each workspace by the extension.
 *
 * Protocol: MCP stdio transport (JSON-RPC 2.0, newline-delimited).
 *
 * Tools: the TOOLS list below; `dispatch` routes each name to its handler.
 *
 * Jupyter servers for the run and kernel tools, first non-empty source wins (`loadKernelServers`):
 * SKENA_JUPYTER_KERNELS (set by the AI companion), then `skena.jupyter.kernels` in
 * .vscode/settings.local.json and then .vscode/settings.json of the nearest folder above the canvas
 * that has a .vscode directory, then of the one above this process's working directory, then
 * JUPYTER_SERVER_URL + JUPYTER_API_TOKEN as a server named `default`.
 */

import * as fs       from 'fs/promises';
import * as path     from 'path';
import * as os       from 'os';
import * as readline from 'readline';
import * as crypto   from 'crypto';

import { CanvasData, CanvasNode, CanvasEdge, CanvasNodeBase, CellNode, CodeNode, KernelRecord, AgentRunPersist, AgentRunPersistResult } from '../../shared/types';
import { FRAME_STATE_LIMIT, isFrameState } from '../../shared/frameState';
import { AUDIO_TYPES, VIDEO_TYPES } from '../../shared/media';
import { nextKernelColorIndex } from '../../shared/kernelPalette';
import { assignLabel, ensureLabels } from '../../shared/nodeLabels';
import { snapGrid } from '../../shared/grid';
import { NODE_SIZE, OUTPUT_MAX_W, OUTPUT_MAX_H, CODE_MIN_H, CODE_MAX_H, CODE_H_STEP, MOSAIC } from '../../shared/constants';
import { clampToOrigin } from '../../shared/bounds';
import { applyLaneFit, deriveLanes, isGroup, outputCellGeom, pinOutputToLane, pruneFoldedIds, sectionByRef, insertLaneAt, foldLane, unfoldLane, sectionTargetHeight, laneMetricOf, parkFirstLaneAtOrigin, memberCodeCellsInRunOrder, type DerivedLane, type SectionLane } from '../../shared/sectionLanes';
import { resolveCellKernel, cellKernelView, kernelById, upstreamCellsForRun, resolveKernelCellsInCanvas, type KernelLike } from '../../shared/kernelBinding';
import { layoutSection, reflowSection, insertAfter, forkOf, placeOutput, applyPatchesToCanvas, columnsOfDeleted, ridersOf, hangingBelow, sectionEngineNodes, sectionMembership, toEngineNodes, codeCellHeight, estimateCodeNeedPx, keepRowOf, markKeepRowOnLoad } from '../../shared/layoutEngine';
import { pickKernelServers, unknownServerText, type KernelServerConfig, type KernelLookup, type SettingsRead } from '../jupyter/config';
import { readSettingsSync, workspaceDirAbove } from '../settingsFiles';
import { parseNodeRef, isSectionLabel } from '../../shared/nodeRef';
import { youtubeId, YOUTUBE_NODE } from '../../shared/youtube';
import { ownedOutputId } from '../../shared/outputLink';
import { withAiTag } from '../../shared/nodeTags';
import { merge3 } from '../../shared/canvasMerge';
import { withCanvasLock, lockWasLost } from '../canvasLock';
import { writeCanvasJson, createCanvasJson, CanvasExists } from '../canvas-io';
import { executeCell, startKernel, shutdownKernel } from '../jupyter/client';
import { renderOutput, hasVisibleOutput } from '../jupyter/output';
import type { CollectedOutput } from '../jupyter/protocol';
import { readEndpoint } from '../ipcEndpoint';
import { postExport } from './exportRequest';
import { replaceImages } from '../nodeChannel';
import { loadVaults, notConfiguredText } from './vaultLookup';
import type { ExportReply } from '../../shared/types';
import { markRunEnd, dropOutput } from '../../shared/runEnd';
import { colsFor, estimateCodeRows, isMosaic, mosaicInsertAfter, mosaicOutput, mosaicSlot, NODEREF_STRIP_H, rowsFor, spanH, spanW, startMosaic } from '../../shared/mosaicLayout';

// - "port:token" from the host (SKENA_RUN_IPC) → the 127.0.0.1 relay for live agent-run output
function parseRunIpc(raw: string | undefined): { port: number; token: string } | null {
  if (!raw) return null;
  const i = raw.lastIndexOf(':');
  if (i <= 0) return null;
  const port = Number(raw.slice(0, i));
  const token = raw.slice(i + 1);
  return port && token ? { port, token } : null;
}

// - delegate the .canvas WRITE to the host over /persist so the host is the single writer while a
// - panel is open (kills the two-writer race that duplicated output nodes). handled=false — no relay,
// - no panel, or any error — means the MCP must fall back to its own writeCanvas.
async function persistViaHost(
  ipc:        { port: number; token: string } | null,
  canvasPath: string,
  payload:    AgentRunPersist,
): Promise<AgentRunPersistResult> {
  if (!ipc) return { handled: false };
  try {
    const res = await fetch(`http://127.0.0.1:${ipc.port}/persist`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-skena-token': ipc.token },
      body: JSON.stringify({ canvasPath, payload }),
    });
    if (!res.ok) return { handled: false };
    return await res.json() as AgentRunPersistResult;
  } catch { return { handled: false }; }
}

// ─── path helpers ─────────────────────────────────────────────────────────────

function resolvePath(raw: string): string {
  const expanded = raw.startsWith('~/') ? path.join(os.homedir(), raw.slice(2)) : raw;
  return path.resolve(expanded);
}

function expandHome(p: string): string {
  return p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p;
}

/**
 * A vault:// uri's file, or why it names none. The vault list comes from vaultLookup.loadVaults: the
 * running extension's (over its relay), else the .vscode settings files, else the .code-workspace file.
 */
async function resolveVaultUri(uri: string, canvasPath: string): Promise<{ fsPath: string } | { notConfigured: string }> {
  const rest   = uri.slice('vault://'.length);    // - "name/rel/path.md"
  const slash  = rest.indexOf('/');
  const name   = slash === -1 ? rest : rest.slice(0, slash);
  const rel    = slash === -1 ? ''   : rest.slice(slash + 1);
  const lookup = await loadVaults(canvasPath, { relay: extensionRelay(canvasPath), cwd: process.cwd(), home: os.homedir() });
  const vault  = lookup.vaults.find(v => v.name === name);
  return vault ? { fsPath: path.join(vault.path, rel) } : { notConfigured: notConfiguredText(name, lookup) };
}

/**
 * Normalize a file URI for storage in a canvas node.
 *
 * - vault:// URIs are kept verbatim.
 * - Absolute paths that sit under the canvas directory are converted to
 *   canvas-relative paths (e.g. `./research/foo.ipynb`).
 * - Absolute paths outside the canvas directory are kept absolute.
 * - Already-relative paths are kept as-is.
 */
function normalizeFileUri(fileUri: string, canvasPath: string): string {
  if (!fileUri || fileUri.startsWith('vault://')) return fileUri;
  if (!path.isAbsolute(fileUri)) return fileUri;

  const canvasDir = path.dirname(canvasPath);
  const rel       = path.relative(canvasDir, fileUri).replace(/\\/g, '/');

  // - path.relative returns something starting with ".." when outside canvasDir
  if (rel.startsWith('..')) return fileUri; // - keep absolute, it's outside the project
  return rel.startsWith('./') ? rel : `./${rel}`;
}

/**
 * A noderef's target canvas as the webview stores one: relative to the workspace folder, the way
 * "Copy node reference" writes it. An absolute path outside that folder stays absolute; a relative
 * one is taken as already workspace-relative. The host tries the holding canvas's folder first,
 * then each workspace folder, so all three resolve.
 */
function noderefCanvasPath(target: string, canvasPath: string): string {
  const abs = expandHome(target);
  if (!path.isAbsolute(abs)) return target;
  const root = workspaceDirAbove(path.dirname(canvasPath));
  const rel  = root ? path.relative(root, abs) : '';
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : abs;
}

// ─── per-file async lock ───────────────────────────────────────────────────────
//
// - All read-modify-write operations on the same canvas file must be serialized.
// - Without this, two concurrent tool calls (e.g. canvas_add_node + canvas_add_edge)
// - both readCanvas before either writes back → each overwrites the other's changes,
// - causing label collisions and silently lost edges/nodes.
//
// - Usage: wrap the entire read → mutate → write sequence:
//   return withFileLock(fsPath, async () => { ... });

const _fileLocks = new Map<string, Promise<void>>();

function withFileLock<T>(fsPath: string, fn: () => Promise<T>): Promise<T> {
  // - chain onto the previous operation for this path (or a resolved promise)
  const prev  = _fileLocks.get(fsPath) ?? Promise.resolve();
  // - a write merges against what THIS operation read, never what an earlier one did
  const run   = () => { _lastText.delete(fsPath); _lastOurs.delete(fsPath); return fn(); };
  const next  = prev.then(run, run); // - run fn regardless of prev outcome
  // - store a void chain so errors don't leak into future callers
  _fileLocks.set(fsPath, next.then(() => {}, () => {}));
  return next;
}

// ─── canvas I/O ───────────────────────────────────────────────────────────────

// - per canvas, within one locked operation: the file's text when the operation last read or wrote it,
//   and the operation's own canvas then (the two differ only after a write that merged in another
//   writer's change). A tool can hold a canvas for the length of a cell run; a write finding other text
//   in the file merges that change in (merge3) instead of writing over it.
const _lastText = new Map<string, string>();
const _lastOurs = new Map<string, string>();

async function readCanvas(fsPath: string): Promise<CanvasData> {
  const raw = await fs.readFile(fsPath, 'utf-8');
  const data = canvasFromText(raw);
  _lastText.set(fsPath, raw);
  _lastOurs.set(fsPath, raw);
  return data;
}

function canvasFromText(raw: string): CanvasData {
  const parsed = JSON.parse(raw) as Partial<CanvasData>;
  // - spread first: metadata (sections, aiModel) and any Obsidian-owned field must
  //   survive the round trip — writeCanvas serialises this object, so a dropped key is a deleted key
  const data: CanvasData = {
    ...(parsed as CanvasData),
    nodes: parsed.nodes ?? [],
    edges: parsed.edges ?? [],
  };
  // - ensure every node has a label (idempotent)
  data.nodes = ensureLabels(data.nodes);
  // - an edge stored with no `keepRow` gets true where holding its target moves nothing (§3.5); it
  //   reaches the file with the write the tool makes, if any
  data.edges = markKeepRowOnLoad(data.nodes, data.metadata?.sections ?? [], data.edges, isMosaic(data));
  return data;
}

// - the target's section, as the engine reads it, for `keepRowOf`
function holdSection(d: CanvasData, edge: CanvasEdge) {
  return sectionEngineNodes(d.nodes, d.metadata?.sections ?? [], edge.toNode) ?? toEngineNodes(d.nodes);
}

/**
 * Write the canvas holding its lock (canvasLock.ts), from the read to the rename. Another writer's change
 * since this operation read the file (the open editor, another agent) is merged in, not written over;
 * where both changed the same thing, the file wins. Atomic: a temp file renamed onto the canvas. Without
 * the lock nothing is written and the error reaches the agent.
 */
async function writeCanvas(fsPath: string, data: CanvasData): Promise<void> {
  // - a write whose lock was taken over before its rename is not made; it is made again holding a new lock
  for (let attempt = 1; ; attempt++) {
    try {
      return await writeCanvasLocked(fsPath, data);
    } catch (e) {
      if (!lockWasLost(e) || attempt >= 3) throw e;
    }
  }
}

async function writeCanvasLocked(fsPath: string, data: CanvasData): Promise<void> {
  const out = await withCanvasLock(fsPath, 'mcp', async held => {
    let merged = data;
    const lastText = _lastText.get(fsPath), lastOurs = _lastOurs.get(fsPath);
    if (lastText !== undefined && lastOurs !== undefined) {
      try {
        // - an earlier write of this operation merged in a change `data` does not hold: carry it
        const ours = lastOurs === lastText ? data : merge3(canvasFromText(lastOurs), data, canvasFromText(lastText)).canvas;
        const now = await fs.readFile(fsPath, 'utf-8').catch(() => null);
        merged = now !== null && now !== lastText ? merge3(canvasFromText(lastText), ours, canvasFromText(now)).canvas : ours;
      } catch { /* - a file another writer is writing in place does not parse: written as before */ }
    }
    const json = JSON.stringify(merged, null, 2);
    await writeCanvasJson(fsPath, json, held);
    _lastText.set(fsPath, json);
    _lastOurs.set(fsPath, merged === data ? json : JSON.stringify(data, null, 2));
    return merged;
  });
  // - a label the merge gave another node (the file's holder kept it) is the one this tool reports
  if (out !== data) {
    const written = new Map(out.nodes.map(n => [n.id, n.nodeLabel]));
    for (const n of data.nodes) {
      const label = written.get(n.id);
      if (label !== undefined && label !== n.nodeLabel) n.nodeLabel = label;
    }
  }
}

/**
 * skena.mosaic.default for a canvas this server creates: SKENA_MOSAIC_DEFAULT ('1' / '0', set when the canvas
 * chat starts this server), else the key in .vscode/settings.local.json then settings.json of the nearest
 * folder above the canvas with a .vscode directory, then of the one above the working directory; else on
 */
function mosaicDefaultFor(canvasPath: string): boolean {
  const env = process.env.SKENA_MOSAIC_DEFAULT;
  if (env === '1' || env === '0') return env === '1';
  const dirs = [workspaceDirAbove(path.dirname(canvasPath)), workspaceDirAbove(process.cwd())]
    .filter((d, i, all): d is string => d !== null && all.indexOf(d) === i);
  for (const d of dirs) for (const f of ['settings.local.json', 'settings.json']) {
    const v = readSettingsSync(path.join(d, '.vscode', f)).json?.['skena.mosaic.default'];
    if (typeof v === 'boolean') return v;
  }
  return true;
}

// - a canvas this server creates: empty, on the mosaic when skena.mosaic.default is on
const newCanvas = (canvasPath: string): CanvasData => {
  const empty: CanvasData = { nodes: [], edges: [] };
  return mosaicDefaultFor(canvasPath) ? startMosaic(empty) : empty;
};

// - read a canvas, or return an empty one if the file doesn't exist yet (create-on-first-write)
async function readCanvasOrEmpty(fsPath: string): Promise<CanvasData> {
  try {
    return await readCanvas(fsPath);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return newCanvas(fsPath);
    throw e;
  }
}

// ─── node helpers ─────────────────────────────────────────────────────────────

// - in the tools that change a node: why to name one by id
const ID_OVER_LABEL = 'A label can pass to another node when another writer (the open editor) adds one at the same moment; an id never changes, so name a node this session created by the id its reply printed.';

function findNode(data: CanvasData, ref: string): CanvasNode | undefined {
  // - match by nodeLabel first, then by id; a label two nodes hold names neither (the agent must use an id)
  const labelled = data.nodes.filter(n => n.nodeLabel === ref);
  if (labelled.length > 1) throw new Error(`${ref} is the label of ${labelled.length} nodes (ids ${labelled.map(n => n.id).join(', ')}): name the node by its id`);
  return labelled[0] ?? data.nodes.find(n => n.id === ref);
}

// - resolve an edge by id string, or by { from, to } node refs (labels/ids); either endpoint optional
function findEdge(data: CanvasData, ref: unknown): CanvasEdge | undefined {
  if (typeof ref === 'string') return data.edges.find(e => e.id === ref);
  if (ref && typeof ref === 'object') {
    const r = ref as { from?: string; to?: string };
    const fromId = r.from ? findNode(data, r.from)?.id : undefined;
    const toId   = r.to   ? findNode(data, r.to)?.id   : undefined;
    if (fromId === undefined && toId === undefined) return undefined;
    return data.edges.find(e =>
      (fromId === undefined || e.fromNode === fromId) &&
      (toId   === undefined || e.toNode   === toId));
  }
  return undefined;
}

function nodeSnippet(node: CanvasNode): string {
  switch (node.type) {
    case 'text':    return truncate(node.text.replace(/\n/g, ' '), 80);
    case 'file':    return node.file;
    case 'link':    return node.url;
    case 'group':   return node.label ? `"${node.label}"` : '(unnamed group)';
    case 'cell':    return `${node.format}${node.interactive ? ' interactive' : ''} (${node.content.length} chars)${node.state ? `, state: ${Object.keys(node.state).length} key(s)` : ''}`;
    case 'code':    return truncate((node.code ?? '').replace(/\n/g, ' '), 80) || '(empty code cell)';
    case 'kernel':  return `kernel: ${node.displayName ?? node.server}${node.kernelId ? ' (live)' : ''}`;
    case 'chat':    return `${node.agent}: ${node.title}`;
    case 'portal':  return `→ ${node.canvas}`;
    case 'noderef': return `→ ${node.canvas}#${node.label}${isSectionLabel(node.label) ? ' (section)' : ''}${node.title ? ` "${node.title}"` : ''}`;
    case 'knowledge': return truncate(node.title, 80);
    default:        return '(unknown)';
  }
}

function typeLabel(node: CanvasNode): string {
  if (node.type === 'group') return 'group (not shown)';
  if (node.type === 'file') {
    const f = node.file.toLowerCase();
    if (f.endsWith('.ipynb')) return 'notebook';
    if (f.endsWith('.md'))    return 'markdown';
    if (f.endsWith('.py'))    return 'python';
    if (f.endsWith('.yaml') || f.endsWith('.yml')) return 'yaml';
    if (/\.(png|jpg|jpeg|gif|svg|webp)$/.test(f))  return 'image';
    return 'file';
  }
  return node.type;
}

function truncate(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n - 1) + '…';
}

function nowLabel(): string {
  const d   = new Date();
  const yy  = String(d.getFullYear()).slice(2);
  const mm  = String(d.getMonth() + 1).padStart(2, '0');
  const dd  = String(d.getDate()).padStart(2, '0');
  const hh  = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yy}-${mm}-${dd} ${hh}:${min}`;
}

function stampLabel(ms: number): string {
  const d   = new Date(ms);
  const mm  = String(d.getMonth() + 1).padStart(2, '0');
  const dd  = String(d.getDate()).padStart(2, '0');
  const hh  = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd} ${hh}:${min}`;
}

function uid(): string {
  return `ai-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
}

// - compute placement for a new node: right of all existing nodes, vertically centred. A group is
//   not shown, so it takes no room.
function autoPlace(all: CanvasNode[], w: number, h: number): { x: number; y: number } {
  const nodes = all.filter(n => !isGroup(n));
  if (nodes.length === 0) return { x: 100, y: 100 };
  const GAP      = 60;
  const rightmost = Math.max(...nodes.map(n => n.x + n.width));
  const midY      = (Math.min(...nodes.map(n => n.y)) + Math.max(...nodes.map(n => n.y + n.height))) / 2;
  return { x: Math.round(rightmost + GAP), y: Math.round(midY - h / 2) };
}

// - what every reply says when the bump walk ran out of steps with overlaps still on the section
const CAPPED_NOTE = 'some overlaps could not be resolved; run canvas_reflow_section';

/**
 * Run the layout engine over the sections a write touched and apply what it moved. `movers` are the
 * nodes the write added, moved or resized; `holes` name a section plus the snapped x of a column a
 * removed cell left a gap in. One call per section: a push never crosses a section boundary.
 *
 * Returns the touched sections' membership as it stood BEFORE any job ran, for `applyLaneFit`'s
 * `own`: a cell a pack pushed past its section's bottom edge still counts for that section, so the
 * section grows and the ones below move down instead of adopting it. Every job's member list is
 * read from that same pre-engine derivation, so job N cannot change job N+1's slice.
 *
 * `anchor` names the node a write created its new nodes FROM (`after`, `forkOf`, the code cell of a
 * run's output) plus those `joining` ids: they are laid out with the anchor's section and counted
 * for it whatever their y, so a node placed past its bottom edge grows that section instead of
 * being adopted by the one below. `inserted` = the movers put right under the anchor (`after`): see
 * LayoutOpts.insertedIds. `draggedFrom` = where the moved nodes sat before the write (LayoutOpts.draggedFrom);
 * each section's job gets only the entries whose old y lies in that section. `existing` = movers that were on
 * the canvas before the write (a move or a resize); only the mosaic reads it.
 */
function applyEngine(d: CanvasData, movers: string[], holes: { sectionId: string; columnX: number }[] = [], report?: { capped?: boolean }, anchor?: { id: string; joining: string[] }, inserted: string[] = [], kept: string[] = [], draggedFrom?: Map<string, { x: number; y: number }>, existing: string[] = []): Map<string, number> {
  const own = new Map<string, number>();
  const lanes = d.metadata?.sections ?? [];
  if (lanes.length === 0) return own;
  const derived = deriveLanes(d.nodes, lanes);
  const home    = anchor ? derived.find(l => l.memberIds.includes(anchor.id)) : undefined;
  // - the ids that leave the lane their y puts them in for the anchor's
  const joined  = new Set(home && anchor ? anchor.joining.filter(id => !home.memberIds.includes(id)) : []);
  const jobs: { members: Set<string>; moverIds?: string[]; columnX?: number; draggedFrom?: Map<string, { x: number; y: number }> }[] = [];
  const take = (laneId: string) => {
    const lane = derived.find(l => l.id === laneId);
    if (!lane) return null;
    const ids = lane.memberIds.filter(id => !joined.has(id));
    if (lane.id === home?.id) ids.push(...joined);
    for (const id of ids) own.set(id, lane.index);
    return new Set(ids);
  };

  const byLane = new Map<string, string[]>();
  for (const id of movers) {
    const lane = joined.has(id) ? home : derived.find(l => l.memberIds.includes(id));
    if (!lane) continue;
    const list = byLane.get(lane.id);
    if (list) list.push(id); else byLane.set(lane.id, [id]);
  }
  // - a node that came from another section must not count: its old row is in that section
  const fromLane = (laneId: string) => {
    const lane = derived.find(l => l.id === laneId);
    return draggedFrom && lane ? new Map([...draggedFrom].filter(([, p]) => p.y >= lane.top && p.y < lane.bottom)) : undefined;
  };
  for (const [laneId, moverIds] of byLane) { const members = take(laneId); if (members) jobs.push({ members, moverIds, draggedFrom: fromLane(laneId) }); }
  for (const h of holes) { const members = take(h.sectionId); if (members) jobs.push({ members, columnX: h.columnX }); }

  for (const job of jobs) {
    const members = toEngineNodes(d.nodes.filter(n => job.members.has(n.id)));
    // - the cells a sequence edge holds on another cell's row, and the nodes hanging below another node
    //   (§3.5), as the webview reads them
    const patches = layoutSection(members, { moverIds: job.moverIds, columnX: job.columnX, insertedIds: inserted, kept, riders: ridersOf(members, d.edges), hanging: hangingBelow(members, d.edges), draggedFrom: job.draggedFrom, report, mosaic: isMosaic(d), ...(isMosaic(d) && existing.length ? { resized: existing } : {}) });
    if (Object.keys(patches).length === 0) continue;
    d.nodes = applyPatchesToCanvas(d.nodes, patches);
  }
  return own;
}

/**
 * - mosaic canvas: the sections the moved nodes left, as hole entries for applyEngine (the mosaic layout
 *   re-stacks the whole section and does not read `columnX`), so a section that lost its first column
 *   starts at x 0 again. `lanesBefore` = the sections derived before the move, as the webview reads the
 *   old y; a section a mover sits in now is laid out by the mover's job already.
 */
function sectionsLeft(d: CanvasData, lanesBefore: DerivedLane[], movers: string[], from: Map<string, { x: number; y: number }>): { sectionId: string; columnX: number }[] {
  const now = deriveLanes(d.nodes, d.metadata?.sections ?? []);
  const jobs = new Set(movers.map(id => now.find(l => l.memberIds.includes(id))?.id));
  const left = new Map<string, number>();
  for (const [, p] of from) {
    const l = lanesBefore.find(x => p.y >= x.top && p.y < x.bottom);
    if (l && !jobs.has(l.id) && !left.has(l.id)) left.set(l.id, p.x);
  }
  return [...left].map(([sectionId, columnX]) => ({ sectionId, columnX }));
}

// - x,y of every node, to diff a write against afterwards
function geomOf(d: CanvasData): Map<string, string> {
  return new Map(d.nodes.map(n => [n.id, `${n.x},${n.y}`] as const));
}

// - the labels of the nodes a write moved, in file order, without the ones the caller itself named.
//   Read it AFTER the lane fit: the fit's shifts are moves the caller should hear about too.
function movedLabels(d: CanvasData, before: Map<string, string>, exclude: string[] = []): string[] {
  return d.nodes
    .filter(n => !exclude.includes(n.id) && before.has(n.id) && before.get(n.id) !== `${n.x},${n.y}`)
    .map(n => n.nodeLabel ?? n.id);
}

// - no NODE_SIZE entry for these two: the webview's pin (`addCellNode`) and paste of a reference
//   (`insertPastedNode`) write these numbers
const CELL_SIZE    = { w: 480, h: 320 } as const;
const NODEREF_SIZE = { w: 400, h: NODEREF_STRIP_H } as const;

// - the height a code cell with content gets (`codeCellHeight`), for the tool descriptions
const CODE_HEIGHT_RANGE = `${CODE_MIN_H} to ${CODE_MAX_H} px in ${CODE_H_STEP} px steps`;

const KERNEL_SERVERS_TEXT = 'Jupyter servers are looked up on every call, and the first non-empty list wins: SKENA_JUPYTER_KERNELS (set when the canvas AI companion starts this server); then skena.jupyter.kernels in .vscode/settings.local.json and then .vscode/settings.json of the nearest folder above the canvas that has a .vscode directory, then of the one above this server\'s working directory; then JUPYTER_SERVER_URL + JUPYTER_API_TOKEN from the environment, as a server named "default". An unknown server name is answered with the names found and where they came from, or with every place looked in.';

// - the types canvas_add_node makes; a kernel node and a knowledge node have tools of their own
const ADD_NODE_TYPES = ['text', 'code', 'cell', 'file', 'link', 'portal', 'noderef'];

// - the size the webview gives a new node of this type, so a node the agent adds lays out as one the
//   user adds
function defaultDims(type: string, url?: string): { w: number; h: number } {
  switch (type) {
    case 'code':    return NODE_SIZE.code;
    case 'cell':    return CELL_SIZE;
    case 'file':    return NODE_SIZE.file;
    case 'link':    return url && youtubeId(url) ? YOUTUBE_NODE : NODE_SIZE.link;
    case 'portal':  return NODE_SIZE.portal;
    case 'noderef': return NODEREF_SIZE;
    default:        return NODE_SIZE.text;
  }
}

// ─── file node content reader ─────────────────────────────────────────────────

const BINARY_EXTS  = new Set(['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.pdf', '.zip', '.7z', ...Object.keys(VIDEO_TYPES), ...Object.keys(AUDIO_TYPES)]);
const MAX_READ_BYTES = 64 * 1024; // - 64 KB cap so CC context stays manageable

/**
 * Resolve a file node's URI to an absolute path, read it, and return the
 * content as a string ready for CC to consume.
 *
 * Handles:
 *   vault://name/rel/path   → resolved with the vault list of resolveVaultUri
 *   ./relative/path         → resolved relative to the canvas file's directory
 *   /absolute/path          → used as-is
 */
async function readFileNodeContent(uri: string, canvasPath: string): Promise<string> {
  // - 1. resolve URI → absolute path
  let fsPath: string;
  if (uri.startsWith('vault://')) {
    const resolved = await resolveVaultUri(uri, canvasPath);
    if ('notConfigured' in resolved) return `vault URI: ${uri}\n${resolved.notConfigured}`;
    fsPath = resolved.fsPath;
  } else if (path.isAbsolute(uri)) {
    fsPath = uri;
  } else {
    // - canvas-relative path (strip leading ./ if present)
    fsPath = path.resolve(path.dirname(canvasPath), uri);
  }

  // - 2. header line always included
  const header = `File: ${fsPath}`;

  // - 3. skip binary files — just report the path
  const ext = path.extname(fsPath).toLowerCase();
  if (BINARY_EXTS.has(ext)) {
    return `${header}\n(binary file — content not shown)`;
  }

  // - 4. read text content with size cap
  try {
    const stat = await fs.stat(fsPath);
    if (stat.size > MAX_READ_BYTES) {
      // - read first MAX_READ_BYTES, trim to last newline
      const buf = Buffer.alloc(MAX_READ_BYTES);
      const fd  = await fs.open(fsPath, 'r');
      try {
        const { bytesRead } = await fd.read(buf, 0, MAX_READ_BYTES, 0);
        let text = buf.slice(0, bytesRead).toString('utf-8');
        const lastNl = text.lastIndexOf('\n');
        if (lastNl > 0) text = text.slice(0, lastNl + 1);
        return `${header}\n(truncated — showing first ${MAX_READ_BYTES / 1024} KB of ${Math.round(stat.size / 1024)} KB)\n\n${text}`;
      } finally {
        await fd.close();
      }
    }
    const text = await fs.readFile(fsPath, 'utf-8');
    return `${header}\n\n${text}`;
  } catch (e) {
    return `${header}\n(error reading file: ${e})`;
  }
}

// ─── tools ────────────────────────────────────────────────────────────────────

// - which cell is a code cell's output, both ways: the output a run of the code cell writes into
function outputLinks(d: CanvasData): { output: Map<string, CanvasNode>; outputOf: Map<string, CanvasNode> } {
  const byId = new Map(d.nodes.map(n => [n.id, n]));
  const output = new Map<string, CanvasNode>(), outputOf = new Map<string, CanvasNode>();
  for (const n of d.nodes) {
    if (n.type !== 'code') continue;
    const o = byId.get(ownedOutputId(d.nodes, d.edges, n) ?? '');
    if (!o) continue;
    output.set(n.id, o); outputOf.set(o.id, n);
  }
  return { output, outputOf };
}

async function canvasList(args: Record<string, unknown>): Promise<string> {
  const p = resolvePath(args.canvasPath as string);
  const d = await readCanvas(p);

  const lines: string[] = [
    `Canvas: ${p}`,
    `${d.nodes.length} node(s), ${d.edges.length} edge(s)`,
    '',
    'Nodes:',
  ];

  const links = outputLinks(d);
  for (const n of d.nodes) {
    const ext    = n as CanvasNodeBase & { createdBy?: string; tags?: string[] };
    const aiMark = ext.createdBy === 'ai' ? ' 🤖' : '';
    const tags   = ext.tags?.length ? `  [${ext.tags.join(', ')}]` : '';
    const out    = links.output.get(n.id), of = links.outputOf.get(n.id);
    const link   = out ? `  (output: ${out.nodeLabel ?? out.id})` : of ? `  (output of: ${of.nodeLabel ?? of.id})` : '';
    lines.push(`  ${(n.nodeLabel ?? n.id).padEnd(4)}  ${typeLabel(n).padEnd(10)}  ${nodeSnippet(n)}${aiMark}${tags}${link}`);
  }

  if (d.metadata?.sections?.length) {
    lines.push('', 'Sections:');
    for (const l of deriveLanes(d.nodes, d.metadata.sections)) {
      // - a record has no nodeLabel; a node's displayName is usually unset, so its label is the fallback
      const kRec  = l.kernelId ? kernelById(d, l.kernelId) : null;
      const kernel = kRec ? (kRec.displayName ?? (kRec as { nodeLabel?: string }).nodeLabel ?? kRec.id) : '-';
      const title  = l.title ? `"${l.title}"` : `(untitled, ${stampLabel(l.createdAt)})`;
      // - the member count includes the ones a fold hides
      const fold   = l.folded ? ' folded' : '';
      lines.push(`  ${l.label.padEnd(4)}${`y=${l.top}`.padEnd(8)}${`kernel=${kernel}`.padEnd(11)}${title}${fold} nodes=${l.memberIds.length}`);
    }
  }

  if (d.metadata?.kernels?.length) {
    lines.push('', 'Kernels:');
    for (const k of d.metadata.kernels) {
      const live = k.kernelId ? k.kernelId.slice(0, 8) : '-';
      lines.push(`  ${k.id.padEnd(11)}${(k.displayName ?? '-').padEnd(12)}${`server=${k.server}`.padEnd(16)}live=${live}`);
    }
  }

  if (d.edges.length > 0) {
    lines.push('', 'Edges:');
    const labelMap = new Map(d.nodes.map(n => [n.id, n.nodeLabel ?? n.id.slice(0, 8)]));
    for (const e of d.edges) {
      const from = labelMap.get(e.fromNode) ?? e.fromNode;
      const to   = labelMap.get(e.toNode)   ?? e.toNode;
      const lbl  = e.label ? `  "${e.label}"` : '';
      lines.push(`  ${from} → ${to}${lbl}`);
    }
  }

  return lines.join('\n');
}

async function canvasRead(args: Record<string, unknown>): Promise<string> {
  const p = resolvePath(args.canvasPath as string);
  const d = await readCanvas(p);
  const n = findNode(d, args.ref as string);
  if (!n) return `Node not found: ${args.ref}`;

  const labelMap = new Map(d.nodes.map(nd => [nd.id, nd.nodeLabel ?? nd.id.slice(0, 8)]));
  const outgoing = d.edges.filter(e => e.fromNode === n.id).map(e => `→ ${labelMap.get(e.toNode) ?? e.toNode}${e.label ? ` "${e.label}"` : ''}`);
  const incoming = d.edges.filter(e => e.toNode   === n.id).map(e => `← ${labelMap.get(e.fromNode) ?? e.fromNode}${e.label ? ` "${e.label}"` : ''}`);

  const meta: string[] = [
    `Node ${n.nodeLabel ?? '?'} (id: ${n.id})`,
    `Type: ${typeLabel(n)}`,
  ];
  const ext = n as CanvasNodeBase & { createdBy?: string; tags?: string[] };
  if (ext.createdBy) meta.push(`Created by: ${ext.createdBy}`);
  if (ext.tags?.length) meta.push(`Tags: [${ext.tags.join(', ')}]`);
  meta.push(`Position: (${n.x}, ${n.y})  Size: ${n.width}×${n.height}`);
  const lane = deriveLanes(d.nodes, d.metadata?.sections ?? []).find(l => l.memberIds.includes(n.id));
  if (lane) meta.push(`Section: ${lane.label}${lane.folded?.includes(n.id) ? ' hidden (folded)' : ''}`);
  const links = outputLinks(d);
  const out = links.output.get(n.id), of = links.outputOf.get(n.id);
  if (out) meta.push(`Output: ${out.nodeLabel ?? '?'} (id: ${out.id})`);
  if (of)  meta.push(`Output of: ${of.nodeLabel ?? '?'} (id: ${of.id})`);
  if (n.type === 'cell' && n.interactive) meta.push('Interactive: yes (its page runs its scripts in a sandboxed frame)');
  // - what the page kept in its localStorage: key → string, as the page wrote it
  if ((n.type === 'cell' || n.type === 'file') && n.state) meta.push(`State: ${JSON.stringify(n.state)}`);
  // - the key(s) the user types in the looking glass (leader leader a) to jump to this node
  if (n.jumpTag) meta.push(`Jump tag: ${n.jumpTag}`);
  if (incoming.length || outgoing.length) {
    meta.push(`Connections: ${[...incoming, ...outgoing].join('  ')}`);
  }

  let content = '';
  switch (n.type) {
    case 'text':   content = n.text; break;
    case 'file':   content = await readFileNodeContent(n.file, p); break;
    case 'link':   content = `URL: ${n.url}`; break;
    case 'group':  content = `Label: ${n.label ?? '(none)'}`; break;
    case 'cell':   content = `Format: ${n.format}\n\n${n.content}`; break;
    case 'code':   content = `Language: ${n.language ?? 'python'}  Status: ${n.lastStatus ?? 'never run'}\n\n${n.code ?? ''}`; break;
    case 'kernel': content = `Kernel: ${n.displayName ?? 'kernel'}  Server: ${n.server}  ${n.kernelId ? `Live id: ${n.kernelId}` : '(not started)'}`; break;
    case 'chat':   content = `Agent: ${n.agent}  Model: ${n.model ?? 'default'}\nTitle: ${n.title}`; break;
    case 'portal': content = `Sub-canvas: ${n.canvas}`; break;
    case 'noderef': content = `Reference: ${n.canvas}#${n.label}${isSectionLabel(n.label) ? ' (section)' : ''}${n.title ? `\nTitle: ${n.title}` : ''}`; break;
    case 'knowledge': content = `Format: knowledge\nServer: ${n.server}\nSource: ${n.uri}\nFetched: ${n.fetchedAt}${n.error ? `\nLast refresh failed: ${n.error}` : ''}\n\n${n.text}`; break;
  }

  return [
    ...meta,
    '',
    '─'.repeat(60),
    content,
    '─'.repeat(60),
  ].join('\n');
}

async function canvasSearch(args: Record<string, unknown>): Promise<string> {
  const p     = resolvePath(args.canvasPath as string);
  const d     = await readCanvas(p);
  const query = (args.query as string).toLowerCase();
  const type  = args.type as string | undefined;

  const results: CanvasNode[] = [];
  for (const n of d.nodes) {
    if (type && n.type !== type) continue;
    const haystack = [
      n.nodeLabel ?? '',
      (n as { tags?: string[] }).tags?.join(' ') ?? '',
      n.type === 'text'   ? n.text     : '',
      n.type === 'file'   ? n.file     : '',
      n.type === 'link'   ? n.url      : '',
      n.type === 'group'  ? (n.label ?? '') : '',
      n.type === 'cell'   ? n.content  : '',
      n.type === 'code'   ? (n.code ?? '') : '',
      n.type === 'chat'   ? n.title    : '',
      n.type === 'portal' ? n.canvas   : '',
      n.type === 'knowledge' ? `${n.title} ${n.text}` : '',
      d.edges.filter(e => e.fromNode === n.id || e.toNode === n.id).map(e => e.label ?? '').join(' '),
    ].join(' ').toLowerCase();

    if (haystack.includes(query)) results.push(n);
  }

  if (results.length === 0) return `No nodes match "${args.query}"`;

  const lines = [`Found ${results.length} node(s) matching "${args.query}":`, ''];
  for (const n of results) {
    lines.push(`  ${(n.nodeLabel ?? n.id).padEnd(4)}  ${typeLabel(n).padEnd(10)}  ${nodeSnippet(n)}`);
  }
  return lines.join('\n');
}

async function canvasEdges(args: Record<string, unknown>): Promise<string> {
  const p = resolvePath(args.canvasPath as string);
  const d = await readCanvas(p);
  const n = findNode(d, args.ref as string);
  if (!n) return `Node not found: ${args.ref}`;

  const labelMap = new Map(d.nodes.map(nd => [nd.id, nd.nodeLabel ?? nd.id.slice(0, 8)]));
  const lines    = [`Edges for ${n.nodeLabel ?? n.id}:`, ''];
  const out      = d.edges.filter(e => e.fromNode === n.id);
  const inn      = d.edges.filter(e => e.toNode   === n.id);
  if (!out.length && !inn.length) return `No edges for ${n.nodeLabel ?? n.id}`;
  for (const e of inn) lines.push(`  ←  ${(labelMap.get(e.fromNode) ?? e.fromNode).padEnd(6)}  ${e.label ? `"${e.label}"` : '(no label)'}  [${e.fromSide ?? '?'} → ${e.toSide ?? '?'}]`);
  for (const e of out) lines.push(`  →  ${(labelMap.get(e.toNode)   ?? e.toNode  ).padEnd(6)}  ${e.label ? `"${e.label}"` : '(no label)'}  [${e.fromSide ?? '?'} → ${e.toSide ?? '?'}]`);
  return lines.join('\n');
}

async function canvasFollow(args: Record<string, unknown>): Promise<string> {
  const p = resolvePath(args.canvasPath as string);
  const d = await readCanvas(p);
  const n = findNode(d, args.ref as string);
  if (!n) return `Node not found: ${args.ref}`;

  if (n.type === 'file') {
    // - canvas_follow just resolves the path (no content) — use canvas_read for content
    if (n.file.startsWith('vault://')) {
      const resolved = await resolveVaultUri(n.file, p);
      if ('notConfigured' in resolved) return `Vault URI: ${n.file}\n${resolved.notConfigured}`;
      return `File path: ${resolved.fsPath}\nVault URI: ${n.file}`;
    }
    const abs = path.isAbsolute(n.file) ? n.file : path.resolve(path.dirname(p), n.file);
    return `File path: ${abs}`;
  }
  if (n.type === 'portal') {
    if (n.canvas.startsWith('vault://')) {
      const resolved = await resolveVaultUri(n.canvas, p);
      if ('notConfigured' in resolved) return `Vault URI: ${n.canvas}\n${resolved.notConfigured}`;
      return `Sub-canvas path: ${resolved.fsPath}\nVault URI: ${n.canvas}`;
    }
    const abs = path.isAbsolute(n.canvas) ? n.canvas : path.resolve(path.dirname(p), n.canvas);
    return `Sub-canvas path: ${abs}`;
  }
  if (n.type === 'link') {
    return `URL: ${n.url}`;
  }
  return `Node ${n.nodeLabel ?? n.id} (${n.type}) is not a file, portal, or link node`;
}

async function canvasAddNode(args: Record<string, unknown>): Promise<string> {
  const p = resolvePath(args.canvasPath as string);
  if (args.type !== undefined && !ADD_NODE_TYPES.includes(args.type as string)) {
    const elsewhere = args.type === 'knowledge' ? ' (a knowledge node: canvas_add_knowledge)'
      : args.type === 'kernel' ? ' (a kernel: canvas_add_kernel adds a kernel record)'
      : args.type === 'group' ? ' (the canvas does not show groups; a section holds a set of nodes: canvas_add_section)' : '';
    return `error: unknown node type "${String(args.type)}" — canvas_add_node makes ${ADD_NODE_TYPES.join(', ')}${elsewhere}`;
  }
  // - a reference is `<path>.canvas#<LABEL>` whether it comes in one piece or as canvas + label
  const ref = args.type === 'noderef'
    ? parseNodeRef(args.label === undefined ? String(args.canvas ?? '') : `${String(args.canvas ?? '')}#${String(args.label)}`)
    : null;
  if (args.type === 'noderef' && !ref) return 'error: a noderef needs canvas (a path ending in .canvas) and label (the target node\'s label, e.g. N3, or a section\'s label, e.g. S3), or canvas as path.canvas#N3';
  return withFileLock(p, async () => {
  const d    = await readCanvasOrEmpty(p);   // - create-on-first-add: empty canvas if the file is new
  // - `after` and `forkOf` both let the engine place the new node, so a supplied x/y is ignored (the
  //   reply says so). `after` takes any node; `forkOf` names a code cell, since its slot is read off
  //   the cell's output column and only a code cell has one. Without an explicit `type`, a node made
  //   off a code cell is a code cell and anything else gets a note.
  const anchorRef = (args.after as string | undefined) ?? (args.forkOf as string | undefined);
  const anchor    = anchorRef !== undefined ? findNode(d, anchorRef) : undefined;
  if (anchorRef !== undefined && !anchor) return `Node not found: ${anchorRef}`;

  const type = (args.type as string | undefined) ?? (anchor?.type === 'code' ? 'code' : 'text');
  const dims = defaultDims(type, args.url as string | undefined);
  // - on a mosaic canvas a size the caller gives is a hand size: whole cells, rounded up from the argument
  //   (not from its 100 px grid snap), kept from auto-fit
  const handSized = isMosaic(d) && (args.width !== undefined || args.height !== undefined);
  // - a supplied size is snapped; a default one is the webview's as it stands (a YouTube link's 320,
  //   a cell's 480×320 are off the grid there too)
  const w    = handSized ? spanW(colsFor((args.width as number | undefined) ?? dims.w))
    : args.width !== undefined ? snapGrid(args.width as number) : dims.w;
  // - a code cell written here is as tall as its text needs, the way the webview sizes one the user
  //   edits; an explicit height still wins. `codeCellHeight` steps by 50, off the 100 grid; on a mosaic
  //   canvas the height is whole rows.
  const sized = type === 'code' && args.height === undefined && typeof args.content === 'string';
  // - on a mosaic canvas a note or a file starts one row tall; the webview's content fit gives it its rows
  const startH = isMosaic(d) && (type === 'text' || type === 'file') ? spanH(1) : dims.h;
  const fit   = sized ? (isMosaic(d) ? spanH(estimateCodeRows(args.content as string)) : codeCellHeight(estimateCodeNeedPx(args.content as string))) : (args.height !== undefined ? snapGrid(args.height as number) : startH);
  const h     = handSized ? spanH(rowsFor((args.height as number | undefined) ?? fit)) : fit;

  let placed: { x: number; y: number } | null = null;
  if (anchor) {
    if (args.forkOf !== undefined && anchor.type !== 'code') return 'forkOf must be a code cell';
    // - the anchor's own section; a canvas that has no sections yet still gets a position out of this
    const around = sectionEngineNodes(d.nodes, d.metadata?.sections ?? [], anchor.id) ?? toEngineNodes(d.nodes);
    placed = args.after !== undefined
      ? (isMosaic(d) ? mosaicInsertAfter(around, anchor.id) : insertAfter(around, anchor.id))
      : isMosaic(d) ? mosaicSlot(around, anchor.id, (args.side as string | undefined) === 'left' ? 'H' : 'L')
      : forkOf(around, anchor.id, (args.side as 'right' | 'left' | undefined) ?? 'right', w);
    // - the anchor is a node of the section either way, so the only refusal left is a left fork off
    //   the edge
    if (!placed) return 'a left fork does not fit before the origin';
  }

  const pos  = placed ?? ((args.x !== undefined && args.y !== undefined)
    ? { x: args.x as number, y: args.y as number }
    : autoPlace(d.nodes, w, h));

  // - never off the canvas, as the webview's creation funnel. A slot the engine gave keeps its y: code
  //   heights step by 50, and rounded up the new node would start under a cell waiting at that y (§3.5)
  const at = clampToOrigin(snapGrid(pos.x), placed ? pos.y : snapGrid(pos.y));

  // - build the shared base fields for all node types
  const base = {
    id:        uid(),
    type:      type as CanvasNode['type'],
    x:         at.x,
    y:         at.y,
    width:     w,
    height:    h,
    createdBy: 'ai' as const,
    ...(handSized ? { handSized: true } : {}),
    ...(args.color ? { color: args.color as CanvasNodeBase['color'] } : {}),
    tags:      withAiTag(args.tags as string[] | undefined),
  };

  let newNode: CanvasNode;
  switch (type) {
    case 'text':
      newNode = { ...base, type: 'text', text: (args.content as string | undefined) ?? '' } as CanvasNode;
      break;
    case 'cell': {
      // - interactive: an html page whose scripts run in a sandboxed frame; it implies html
      const interactive = args.interactive === true;
      const format = interactive ? 'html' : (args.format as 'html' | 'markdown' | 'image' | undefined) ?? 'markdown';
      if (interactive && args.format !== undefined && args.format !== 'html') return `interactive needs format html, not ${String(args.format)}`;
      newNode = { ...base, type: 'cell', format, content: (args.content as string | undefined) ?? '', ...(interactive ? { interactive: true } : {}) } as CanvasNode;
      break;
    }
    case 'code':
      newNode = { ...base, type: 'code', code: (args.content as string | undefined) ?? '', language: 'python' } as CanvasNode;
      break;
    case 'file': {
      // - normalize absolute paths to canvas-relative (vault:// URIs are kept as-is)
      const rawFile = (args.file as string | undefined) ?? '';
      const fileUri = normalizeFileUri(rawFile, p);
      newNode = { ...base, type: 'file', file: fileUri } as CanvasNode;
      break;
    }
    case 'link':
      newNode = { ...base, type: 'link', url: (args.url as string | undefined) ?? '' } as CanvasNode;
      break;
    case 'portal':
      newNode = { ...base, type: 'portal', canvas: (args.canvas as string | undefined) ?? '' } as CanvasNode;
      break;
    case 'noderef':
      newNode = { ...base, type: 'noderef', canvas: noderefCanvasPath(ref!.canvas, p), label: ref!.label, ...(args.title ? { title: args.title as string } : {}) } as CanvasNode;
      break;
    default:
      newNode = { ...base, type: 'text', text: (args.content as string | undefined) ?? '' } as CanvasNode;
  }

  const labeled = assignLabel(newNode, d.nodes);
  const before  = geomOf(d);
  d.nodes.push(labeled);
  // - a cell inserted into a FOLDED section is a hidden member of it, like a run's output: it stays
  //   pinned to that lane until the user unfolds, rather than being adopted by the lane below
  if (anchor && d.metadata?.sections) d.metadata = { ...d.metadata, sections: pinOutputToLane(d.metadata.sections, anchor.id, labeled.id) };
  const report: { capped?: boolean } = {};
  const own = applyEngine(d, [labeled.id], [], report, anchor ? { id: anchor.id, joining: [labeled.id] } : undefined, anchor && args.after !== undefined ? [labeled.id] : [], anchor ? [labeled.id] : []);
  Object.assign(d, applyLaneFit(d, Date.now(), own));   // - every write fits the sections
  const moved = movedLabels(d, before, [labeled.id]);
  await writeCanvas(p, d);

  // - the engine and the fit may both have moved the new node: report where the file has it
  const final = d.nodes.find(n => n.id === labeled.id) ?? labeled;
  const lines = [
    `Created node ${labeled.nodeLabel} (id: ${labeled.id})`,
    `Type: ${type}`,
    `Position: (${final.x}, ${final.y})  Size: ${final.width}×${final.height}`,
  ];
  if (anchor && (args.x !== undefined || args.y !== undefined)) lines.push(`x/y ignored: placed ${args.after !== undefined ? 'after' : 'as a fork of'} ${anchor.nodeLabel ?? anchor.id}`);
  if (moved.length) lines.push(`Moved: ${moved.join(', ')}`);
  if (report.capped) lines.push(CAPPED_NOTE);
  lines.push(`Canvas: ${p}`);
  return lines.join('\n');
  }); // - withFileLock
}

async function canvasUpdateNode(args: Record<string, unknown>): Promise<string> {
  const fields = Object.keys(args).filter(k => k !== 'canvasPath' && k !== 'ref');
  if (fields.length === 0) return `Nothing changed: canvas_update_node got no field to change (${changeFields('canvas_update_node')})`;
  const p = resolvePath(args.canvasPath as string);
  return withFileLock(p, async () => {
  const d = await readCanvas(p);
  const n = findNode(d, args.ref as string);
  if (!n) return `Node not found: ${args.ref}`;
  // - content is the text of a note or a cell and the code of a code cell; no other type has any
  if (args.content !== undefined && n.type !== 'text' && n.type !== 'cell' && n.type !== 'code' && n.type !== 'knowledge') {
    return `Nothing changed: a ${n.type} node has no content to set`;
  }

  const idx     = d.nodes.indexOf(n);
  const updated = { ...n } as CanvasNode & { tags?: string[] };

  if (args.content !== undefined) {
    // - a knowledge node's text is a cached copy of the server's; editing it here would make the
    //   node disagree with its source and a refresh would silently undo the edit
    if (n.type === 'knowledge') return 'content is not settable on a knowledge node — use canvas_add_knowledge';
    if (n.type === 'text') (updated as typeof n & { text: string }).text = args.content as string;
    if (n.type === 'cell') (updated as typeof n & { content: string }).content = args.content as string;
    if (n.type === 'code') (updated as typeof n & { code: string }).code = args.content as string;
  }
  if (args.interactive !== undefined) {
    if (n.type !== 'cell' || n.format !== 'html') return 'interactive is settable on an html cell only';
    if (args.interactive === true) (updated as CellNode).interactive = true;
    else delete (updated as CellNode).interactive;
  }
  if (args.state !== undefined) {
    if (n.type !== 'cell' && n.type !== 'file') return 'state is settable on an html cell or an .html file node only';
    if (args.state === null) delete (updated as CellNode).state;
    else if (!isFrameState(args.state)) return 'state must be an object of string values (key → string), or null';
    else if (JSON.stringify(args.state).length > FRAME_STATE_LIMIT) return `state is over ${FRAME_STATE_LIMIT / 1024} KB`;
    else (updated as CellNode).state = args.state;
  }
  if (args.tags  !== undefined) updated.tags  = args.tags  as string[];
  if (args.color !== undefined) updated.color = args.color as CanvasNodeBase['color'];
  if (args.label !== undefined) updated.nodeLabel = args.label as string;
  // - move / resize (absolute coords, partial — only supplied fields change)
  // - never off the canvas, as the webview's creation funnel
  const at = clampToOrigin(
    args.x !== undefined ? snapGrid(args.x as number) : updated.x,
    args.y !== undefined ? snapGrid(args.y as number) : updated.y,
  );
  if (args.x      !== undefined) updated.x      = at.x;
  if (args.y      !== undefined) updated.y      = at.y;
  if (args.width  !== undefined) updated.width  = snapGrid(args.width  as number);
  if (args.height !== undefined) updated.height = snapGrid(args.height as number);
  // - on a mosaic canvas a size the caller sets is a hand size: whole cells, rounded up from the argument
  //   (not from its 100 px grid snap), kept from auto-fit
  if (isMosaic(d) && (args.width !== undefined || args.height !== undefined)) {
    updated.width  = spanW(colsFor((args.width  as number | undefined) ?? updated.width));
    updated.height = spanH(rowsFor((args.height as number | undefined) ?? updated.height));
    updated.handSized = true;
  }
  // - text that really CHANGED, no explicit height: the cell is re-sized to what it now needs,
  //   growing or shrinking as the webview does on an edit. Re-sending the same text changes nothing,
  //   so a cell given a height by hand keeps it. A new height re-packs the column, as a resize does.
  //   On a mosaic canvas the height is whole rows, and a hand-sized cell keeps its height whatever the text.
  let resized = false;
  if (n.type === 'code' && args.height === undefined && args.content !== undefined && (args.content as string) !== n.code && !(isMosaic(d) && updated.handSized)) {
    updated.height = isMosaic(d) ? spanH(estimateCodeRows(args.content as string)) : codeCellHeight(estimateCodeNeedPx(args.content as string));
    resized = updated.height !== n.height;
  }

  // - an output cell's column is the pair's, so an oversized one would overlap the pair to its right
  //   On a mosaic canvas the columns to its right move aside, and a hand size has no cap (as a webview resize).
  const clampOutput = !isMosaic(d) && d.nodes.some(o => o.type === 'code' && o.outputNodeId === n.id);
  const clamped: string[] = [];
  if (clampOutput && updated.width  > OUTPUT_MAX_W) { updated.width  = OUTPUT_MAX_W; clamped.push(`width to ${OUTPUT_MAX_W}`); }
  if (clampOutput && updated.height > OUTPUT_MAX_H) { updated.height = OUTPUT_MAX_H; clamped.push(`height to ${OUTPUT_MAX_H}`); }

  const before = geomOf(d);
  // - where the node sat before a move: on a mosaic canvas the move is a drop, as a drag is, so the column it
  //   left keeps its top row
  const from = isMosaic(d) && (args.x !== undefined || args.y !== undefined) ? new Map([[n.id, { x: n.x, y: n.y }]]) : undefined;
  const lanesBefore = from ? deriveLanes(d.nodes, d.metadata?.sections ?? []) : [];
  d.nodes[idx] = updated;
  // - a move or a resize re-packs the node's column and bumps whatever it now really overlaps
  const geom = args.x !== undefined || args.y !== undefined || args.width !== undefined || args.height !== undefined || resized;
  // - a section too dense for the bump walk to clear is reported, not silently left overlapping
  const report: { capped?: boolean } = {};
  const holes = from ? sectionsLeft(d, lanesBefore, [updated.id], from) : [];
  const own  = geom ? applyEngine(d, [updated.id], holes, report, undefined, [], [], from, [updated.id]) : new Map<string, number>();
  Object.assign(d, applyLaneFit(d, Date.now(), own));   // - every write fits the sections
  const moved = geom ? movedLabels(d, before, [updated.id]) : [];
  await writeCanvas(p, d);
  return `Updated node ${updated.nodeLabel ?? updated.id}`
    + (clamped.length ? ` — output cell clamped: ${clamped.join(', ')}` : '')
    + (moved.length ? ` — moved ${moved.join(', ')}` : '')
    + (report.capped ? ` — ${CAPPED_NOTE}` : '');
  }); // - withFileLock
}

// - the text comes from the caller: the MCP process holds no knowledge-server token, so an agent
// - that searched the server itself passes what it read back in here
async function canvasAddKnowledge(args: Record<string, unknown>): Promise<string> {
  const p = resolvePath(args.canvasPath as string);
  return withFileLock(p, async () => {
  const d = await readCanvasOrEmpty(p);   // - create-on-first-add, as canvas_add_node does
  const anchorRef = args.after as string | undefined;
  const anchor    = anchorRef !== undefined ? findNode(d, anchorRef) : undefined;
  if (anchorRef !== undefined && !anchor) return `Node not found: ${anchorRef}`;

  const w = NODE_SIZE.knowledge.w;
  // - on a mosaic canvas it starts one row tall; the webview's content fit gives it its rows
  const h = isMosaic(d) ? spanH(1) : NODE_SIZE.knowledge.h;
  const server = (args.server as string | undefined) ?? '';
  const uri    = (args.uri    as string | undefined) ?? '';

  // - `after` lets the engine place the node, so a supplied x/y is ignored (the reply says so)
  let placed: { x: number; y: number } | null = null;
  if (anchor) {
    const around = sectionEngineNodes(d.nodes, d.metadata?.sections ?? [], anchor.id) ?? toEngineNodes(d.nodes);
    placed = isMosaic(d) ? mosaicInsertAfter(around, anchor.id) : insertAfter(around, anchor.id);
  }
  const pos = placed ?? ((args.x !== undefined && args.y !== undefined)
    ? { x: args.x as number, y: args.y as number }
    : autoPlace(d.nodes, w, h));
  const at = clampToOrigin(snapGrid(pos.x), placed ? pos.y : snapGrid(pos.y));

  // - no `changed`: a node that was just fetched has nothing to compare against
  const node: CanvasNode = {
    id:        uid(),
    type:      'knowledge',
    x:         at.x,
    y:         at.y,
    width:     w,
    height:    h,
    server,
    uri,
    title:     (args.title as string | undefined) ?? '',
    text:      (args.text  as string | undefined) ?? '',
    fetchedAt: new Date().toISOString(),
    createdBy: 'ai',
    tags:      withAiTag(undefined),
  } as CanvasNode;

  const labeled = assignLabel(node, d.nodes);
  const before  = geomOf(d);
  d.nodes.push(labeled);
  // - a node added under a member of a FOLDED section is a hidden member of it too, not adopted by
  //   the section below
  if (anchor && d.metadata?.sections) d.metadata = { ...d.metadata, sections: pinOutputToLane(d.metadata.sections, anchor.id, labeled.id) };
  const report: { capped?: boolean } = {};
  const own = applyEngine(d, [labeled.id], [], report, anchor ? { id: anchor.id, joining: [labeled.id] } : undefined, anchor ? [labeled.id] : [], anchor ? [labeled.id] : []);
  Object.assign(d, applyLaneFit(d, Date.now(), own));   // - every write fits the sections
  const moved = movedLabels(d, before, [labeled.id]);
  await writeCanvas(p, d);

  const final = d.nodes.find(n => n.id === labeled.id) ?? labeled;
  const lines = [
    `Created node ${labeled.nodeLabel} (id: ${labeled.id})`,
    'Type: knowledge',
    `Source: ${server} ${uri}`,
    `Position: (${final.x}, ${final.y})  Size: ${final.width}×${final.height}`,
  ];
  if (anchor && (args.x !== undefined || args.y !== undefined)) lines.push(`x/y ignored: placed after ${anchor.nodeLabel ?? anchor.id}`);
  if (moved.length) lines.push(`Moved: ${moved.join(', ')}`);
  if (report.capped) lines.push(CAPPED_NOTE);
  lines.push(`Canvas: ${p}`);
  return lines.join('\n');
  }); // - withFileLock
}

// - older than any refreshAfterHours window, so the host's staleness check picks the node up
const KNOWLEDGE_EPOCH = '1970-01-01T00:00:00.000Z';

async function canvasRefreshKnowledge(args: Record<string, unknown>): Promise<string> {
  const p = resolvePath(args.canvasPath as string);
  return withFileLock(p, async () => {
  const d = await readCanvas(p);
  const n = findNode(d, args.ref as string);
  if (!n) return `Node not found: ${args.ref}`;
  if (n.type !== 'knowledge') return `Node ${n.nodeLabel ?? n.id} is not a knowledge node`;
  // - this process has no token for the knowledge server, so it only ages the node out; the host
  //   fetches the new text when the canvas is next opened
  n.fetchedAt = KNOWLEDGE_EPOCH;
  await writeCanvas(p, d);
  return `Marked ${n.nodeLabel ?? n.id} for refresh on the next open`;
  }); // - withFileLock
}

async function canvasRemoveNode(args: Record<string, unknown>): Promise<string> {
  const p = resolvePath(args.canvasPath as string);
  return withFileLock(p, async () => {
  const d    = await readCanvas(p);
  const refs = Array.isArray(args.ref) ? args.ref as string[] : [args.ref as string];

  const toRemove = new Set<string>();
  const labels: string[] = [];
  for (const ref of refs) {
    const n = findNode(d, ref);
    if (n) { toRemove.add(n.id); labels.push(n.nodeLabel ?? n.id); }
  }
  if (toRemove.size === 0) return `No nodes found for: ${refs.join(', ')}`;

  // - read the holes while the doomed nodes are still there; the engine closes them after
  const holes  = columnsOfDeleted(d.nodes, d.metadata?.sections ?? [], toRemove);
  const before = geomOf(d);
  d.nodes = d.nodes.filter(n => !toRemove.has(n.id));
  d.edges = d.edges.filter(e => !toRemove.has(e.fromNode) && !toRemove.has(e.toNode));
  // - a removed node must not stay in a fold list, pinning its lane to an id that is gone
  if (d.metadata?.sections) d.metadata = { ...d.metadata, sections: pruneFoldedIds(d.metadata.sections, toRemove) };
  const report: { capped?: boolean } = {};
  const own = applyEngine(d, [], holes, report);
  Object.assign(d, applyLaneFit(d, Date.now(), own));   // - every write fits the sections
  const moved = movedLabels(d, before);
  await writeCanvas(p, d);
  return `Removed ${toRemove.size} node(s): ${labels.join(', ')}`
    + (moved.length ? ` — moved ${moved.join(', ')}` : '')
    + (report.capped ? ` — ${CAPPED_NOTE}` : '');
  }); // - withFileLock
}

async function canvasAddEdge(args: Record<string, unknown>): Promise<string> {
  const p = resolvePath(args.canvasPath as string);
  return withFileLock(p, async () => {
  const d  = await readCanvas(p);
  const fn = findNode(d, args.from as string);
  const tn = findNode(d, args.to   as string);
  if (!fn) return `Source node not found: ${args.from}`;
  if (!tn) return `Target node not found: ${args.to}`;

  const edge: CanvasEdge = {
    id:       `edge-${uid()}`,
    fromNode: fn.id,
    fromSide: (args.fromSide as CanvasEdge['fromSide']) ?? 'right',
    toNode:   tn.id,
    toSide:   (args.toSide   as CanvasEdge['toSide'])   ?? 'left',
    toEnd:    'arrow',
    ...(args.label ? { label: args.label as string } : {}),
    ...(args.color ? { color: args.color as CanvasEdge['color'] } : {}),
  };
  // - connecting moves nothing: the edge keeps its target on the source's row only where holding it
  //   moves nothing (§3.5), as when the user draws one
  d.edges.push({ ...edge, keepRow: keepRowOf(holdSection(d, edge), d.edges, edge, isMosaic(d)) });
  await writeCanvas(p, d);
  return `Connected ${fn.nodeLabel ?? fn.id} → ${tn.nodeLabel ?? tn.id}  (edge id: ${edge.id})`;
  }); // - withFileLock
}

async function canvasUpdateEdge(args: Record<string, unknown>): Promise<string> {
  if (Object.keys(args).every(k => k === 'canvasPath' || k === 'ref')) return `Nothing changed: canvas_update_edge got no field to change (${changeFields('canvas_update_edge')})`;
  const p = resolvePath(args.canvasPath as string);
  return withFileLock(p, async () => {
    const d = await readCanvas(p);
    const e = findEdge(d, args.ref);
    if (!e) return `Edge not found: ${JSON.stringify(args.ref)}`;
    // - new sides test `keepRow` again, as for a new edge (§3.5). An edge that stops holding its target
    //   releases it, and its column packs, as when the edge is removed; one that starts moves nothing.
    const around = holdSection(d, e);
    const was = ridersOf(around, [e]).has(e.toNode);
    // - a side passed with the value already stored is no new side; an absent side reads as the
    //   engine reads it, right → left
    const newSides = (args.fromSide !== undefined && args.fromSide !== (e.fromSide ?? 'right'))
                  || (args.toSide   !== undefined && args.toSide   !== (e.toSide   ?? 'left'));
    if (args.label    !== undefined) e.label    = args.label as string;
    if (args.color    !== undefined) e.color    = args.color as CanvasEdge['color'];
    if (args.fromSide !== undefined) e.fromSide = args.fromSide as CanvasEdge['fromSide'];
    if (args.toSide   !== undefined) e.toSide   = args.toSide as CanvasEdge['toSide'];
    if (newSides) e.keepRow = keepRowOf(around, d.edges, e, isMosaic(d));
    const before = geomOf(d);
    const report: { capped?: boolean } = {};
    if (was && !ridersOf(around, [e]).has(e.toNode)) {
      Object.assign(d, applyLaneFit(d, Date.now(), applyEngine(d, [e.toNode], [], report)));
    }
    const moved = movedLabels(d, before);
    await writeCanvas(p, d);
    return `Updated edge ${e.id}`
      + (moved.length ? ` — moved ${moved.join(', ')}` : '')
      + (report.capped ? ` — ${CAPPED_NOTE}` : '');
  }); // - withFileLock
}

async function canvasRemoveEdge(args: Record<string, unknown>): Promise<string> {
  const p = resolvePath(args.canvasPath as string);
  return withFileLock(p, async () => {
    const d = await readCanvas(p);
    const e = findEdge(d, args.ref);
    if (!e) return `Edge not found: ${JSON.stringify(args.ref)}`;
    // - read it before the edge goes: afterwards nothing says the target was ever held on that row
    const around = sectionEngineNodes(d.nodes, d.metadata?.sections ?? [], e.toNode) ?? toEngineNodes(d.nodes);
    const released = ridersOf(around, [e]).has(e.toNode);
    d.edges = d.edges.filter(x => x.id !== e.id);
    const before = geomOf(d);
    const report: { capped?: boolean } = {};
    if (released) Object.assign(d, applyLaneFit(d, Date.now(), applyEngine(d, [e.toNode], [], report)));
    const moved = movedLabels(d, before);
    await writeCanvas(p, d);
    return `Removed edge ${e.id}`
      + (moved.length ? ` — moved ${moved.join(', ')}` : '')
      + (report.capped ? ` — ${CAPPED_NOTE}` : '');
  }); // - withFileLock
}

// - batch move/resize: one file write for many nodes (partial, absolute coords per item)
async function canvasLayout(args: Record<string, unknown>): Promise<string> {
  const p = resolvePath(args.canvasPath as string);
  return withFileLock(p, async () => {
    const d     = await readCanvas(p);
    const items = Array.isArray(args.nodes) ? args.nodes as Array<Record<string, unknown>> : [];
    const done: string[] = [];
    const missing: string[] = [];
    const movers: string[] = [];
    const before = geomOf(d);
    // - where each moved node sat before the call: on a mosaic canvas a move is a drop, as a drag is
    const from = new Map<string, { x: number; y: number }>();
    const lanesBefore = isMosaic(d) ? deriveLanes(d.nodes, d.metadata?.sections ?? []) : [];
    for (const it of items) {
      const n = findNode(d, it.ref as string);
      if (!n) { missing.push(String(it.ref)); continue; }
      if ((it.x !== undefined || it.y !== undefined) && !from.has(n.id)) from.set(n.id, { x: n.x, y: n.y });
      // - never off the canvas, as the webview's creation funnel
      const at = clampToOrigin(
        it.x !== undefined ? snapGrid(it.x as number) : n.x,
        it.y !== undefined ? snapGrid(it.y as number) : n.y,
      );
      if (it.x      !== undefined) n.x      = at.x;
      if (it.y      !== undefined) n.y      = at.y;
      if (it.width  !== undefined) n.width  = snapGrid(it.width  as number);
      if (it.height !== undefined) n.height = snapGrid(it.height as number);
      // - on a mosaic canvas a size the caller sets is a hand size: whole cells, rounded up from the argument
      if (isMosaic(d) && (it.width !== undefined || it.height !== undefined)) {
        n.width  = spanW(colsFor((it.width  as number | undefined) ?? n.width));
        n.height = spanH(rowsFor((it.height as number | undefined) ?? n.height));
        n.handSized = true;
      }
      if (it.x !== undefined || it.y !== undefined || it.width !== undefined || it.height !== undefined) movers.push(n.id);
      done.push(n.nodeLabel ?? n.id);
    }
    const report: { capped?: boolean } = {};
    const holes = isMosaic(d) ? sectionsLeft(d, lanesBefore, movers, from) : [];
    Object.assign(d, applyLaneFit(d, Date.now(), applyEngine(d, movers, holes, report, undefined, [], [], isMosaic(d) ? from : undefined, movers)));   // - every write fits the sections
    const moved = movedLabels(d, before, movers);
    await writeCanvas(p, d);
    return `Laid out ${done.length} node(s): ${done.join(', ')}` +
      (moved.length ? ` — moved ${moved.join(', ')}` : '') +
      (missing.length ? ` — not found: ${missing.join(', ')}` : '') +
      (report.capped ? ` — ${CAPPED_NOTE}` : '');
  }); // - withFileLock
}

async function canvasCreate(args: Record<string, unknown>): Promise<string> {
  const p = resolvePath(args.canvasPath as string);
  return withFileLock(p, async () => {
    await fs.mkdir(path.dirname(p), { recursive: true });
    // - never over an existing canvas, not even one created after a check: the create itself refuses
    try {
      await withCanvasLock(p, 'mcp', () => createCanvasJson(p, JSON.stringify(newCanvas(p), null, 2)));
    } catch (e) {
      if (e instanceof CanvasExists) return `Canvas already exists: ${p}`;
      throw e;
    }
    return `Created empty canvas: ${p}`;
  }); // - withFileLock
}

async function canvasPinOutput(args: Record<string, unknown>): Promise<string> {
  const p = resolvePath(args.canvasPath as string);
  return withFileLock(p, async () => {
  const d       = await readCanvas(p);
  const format  = (args.format as 'html' | 'markdown' | 'image' | undefined) ?? 'html';
  const content = (args.content as string | undefined) ?? '';
  const W: number = CELL_SIZE.w, H: number = CELL_SIZE.h;

  // - a pin onto a code cell with no output yet IS that cell's output: same slot as a run, so the
  //   engine keeps the pair together. Off a code cell, or onto one whose output already fills that
  //   slot, it stays a free node placed by the old free-slot search — the engine would otherwise put
  //   it exactly on the existing output, and nothing moves it off (the mover is skipped by the free
  //   settle, and an output cell is not something a free node pushes).
  let geom = { x: 0, y: 0, width: W, height: H };
  let sourceNode: CanvasNode | undefined;
  if (args.sourceRef) {
    sourceNode = findNode(d, args.sourceRef as string);
    if (sourceNode) {
      const around = sourceNode.type === 'code' && !ownedOutputId(d.nodes, d.edges, sourceNode)
        ? sectionEngineNodes(d.nodes, d.metadata?.sections ?? [], sourceNode.id)
        : null;
      const slot   = around && (isMosaic(d) ? mosaicOutput(around, sourceNode.id) : placeOutput(around, sourceNode.id));
      geom = slot ?? { ...outputCellGeom(d.metadata?.sections ?? [], sourceNode, 60), width: W, height: H };   // - W/H match outputCellGeom's 480x320; a manual pin keeps its 60px gap
    }
  }
  if (!sourceNode) geom = { ...autoPlace(d.nodes, W, H), width: W, height: H };

  const cell: CanvasNode = {
    id:        uid(),
    type:      'cell',
    ...geom,
    format,
    content,
    createdBy: 'ai',
    tags:      withAiTag(args.tags as string[] | undefined),
  } as CanvasNode;

  const labeled = assignLabel(cell, d.nodes);
  const before  = geomOf(d);
  d.nodes.push(labeled);

  let edgeId = '';
  let pinEdge: CanvasEdge | undefined;
  if (sourceNode) {
    const edge: CanvasEdge = {
      id:       `edge-pin-${uid()}`,
      fromNode: sourceNode.id,
      fromSide: 'right',
      toNode:   labeled.id,
      toSide:   'left',
      toEnd:    'arrow',
      label:    (args.edgeLabel as string | undefined) ?? nowLabel(),
    };
    edgeId = edge.id;
    pinEdge = edge;
  }

  // - the cell adopts the pinned node as its output, which is what keeps the two in one pair. A cell
  //   that already has an output keeps it, and the pin stays a free node.
  const adopted = sourceNode?.type === 'code' && !ownedOutputId(d.nodes, d.edges, sourceNode);
  if (adopted) (sourceNode as CodeNode).outputNodeId = labeled.id;
  if (sourceNode && d.metadata?.sections) d.metadata = { ...d.metadata, sections: pinOutputToLane(d.metadata.sections, sourceNode.id, labeled.id) };   // - an output of a folded cell stays folded
  // - a free pin is a column member its edge could hold: `keepRow` as for any new edge, read in the
  //   source's section with the pin joining it (§3.5)
  if (pinEdge) d.edges.push({ ...pinEdge, keepRow: keepRowOf(sectionEngineNodes(d.nodes, d.metadata?.sections ?? [], sourceNode!.id, [labeled.id]) ?? toEngineNodes(d.nodes), d.edges, pinEdge, isMosaic(d)) });
  // - an adopted pin is the mover, as a run's output is. A free one is NOT: it starts beside a code
  //   cell that already has an output, so it has to be the node the settle pushes down and clear,
  //   not the one that stays put — the code cell is what the engine is asked to lay out around.
  const report: { capped?: boolean } = {};
  const own = applyEngine(d, [adopted || !sourceNode ? labeled.id : sourceNode.id], [], report, sourceNode ? { id: sourceNode.id, joining: [labeled.id] } : undefined);
  Object.assign(d, applyLaneFit(d, Date.now(), own));   // - every write fits the sections
  const moved = movedLabels(d, before, [labeled.id]);
  await writeCanvas(p, d);

  const lines = [`Pinned output as cell node ${labeled.nodeLabel} (id: ${labeled.id})`];
  if (sourceNode) lines.push(`Connected from ${sourceNode.nodeLabel ?? sourceNode.id} with edge "${d.edges.find(e => e.id === edgeId)?.label}"`);
  if (moved.length) lines.push(`Moved: ${moved.join(', ')}`);
  if (report.capped) lines.push(CAPPED_NOTE);
  lines.push(`Canvas: ${p}`);
  return lines.join('\n');
  }); // - withFileLock
}

/**
 * The Jupyter servers this process can reach, read fresh on every call so an edited settings file
 * applies at once. An agent that starts this server from the workspace `.mcp.json` gets no
 * SKENA_JUPYTER_KERNELS, so the workspace settings are read here: those of the nearest folder above
 * the canvas that has a .vscode directory, then those above the working directory.
 */
function loadKernelServers(canvasPath: string): KernelLookup {
  const dirs = [workspaceDirAbove(path.dirname(canvasPath)), workspaceDirAbove(process.cwd())]
    .filter((d, i, all): d is string => d !== null && all.indexOf(d) === i);
  const settings: SettingsRead[] = dirs.length
    ? dirs.flatMap(d => ['settings.local.json', 'settings.json'].map(f => readSettingsSync(path.join(d, '.vscode', f))))
    : [{ file: '.vscode settings', problem: `no .vscode folder at or above ${path.dirname(canvasPath)} or ${process.cwd()}` }];
  return pickKernelServers(process.env.SKENA_JUPYTER_KERNELS, settings, process.env);
}

// - run ONE code cell on its kernel: mark running (stripe via soft-reload), stream live output to
// - the host webview via the relay, persist the output cell + status. Mutates `d`; writes the canvas.
async function runCellCore(
  d:      CanvasData,
  cell:   CodeNode,
  kernel: KernelLike,
  kernelId: string,
  server: KernelServerConfig,
  p:      string,
  ipc:    { port: number; token: string } | null,
): Promise<{ status: 'ok' | 'error'; outLabel: string; streamText: string; moved: string[]; capped: boolean; error?: string }> {
  // - single-writer: when a panel is open the host owns the .canvas write (no MCP write → no
  // - watcher reload race). It returns the authoritative output-node id. No panel → hostOwns is
  // - false and the MCP writes the file itself, as before.
  const startRes = await persistViaHost(ipc, p, { phase: 'start', cellNodeId: cell.id, kernelNodeId: kernel.id, kernelId });
  const hostOwns = startRes.handled;
  const owned    = ownedOutputId(d.nodes, d.edges, cell);
  const outId    = hostOwns ? (startRes.outputNodeId ?? owned ?? uid()) : (owned ?? uid());
  if (!hostOwns) { cell.lastStatus = 'running'; cell.lastRun = Date.now(); await writeCanvas(p, d); }

  // - the engine's slot for this cell's output: its pair's output column, the cell's y. The fallback
  //   covers a canvas with no sections; a code cell inside one is always in a column.
  const around  = sectionEngineNodes(d.nodes, d.metadata?.sections ?? [], cell.id);
  const outPrev = d.nodes.find(n => n.id === outId && n.type === 'cell');
  const outGeom = (around && (isMosaic(d) ? mosaicOutput(around, cell.id, outPrev ? { w: outPrev.width, h: outPrev.height } : undefined) : placeOutput(around, cell.id, outPrev ? { w: outPrev.width, h: outPrev.height } : undefined)))
    ?? outputCellGeom(d.metadata?.sections ?? [], cell);
  // - same edge-id scheme as the host persist (`e-${outId}`), so a streaming run's live-delta edge and
  // - the host's persisted edge are ONE edge, not two with different ids
  const outEdge = { id: `e-${outId}`, fromNode: cell.id, fromSide: 'right' as const, toNode: outId, toSide: 'left' as const, toEnd: 'arrow' as const };

  let lastPost = 0;
  const postFrame = (partial: CollectedOutput) => {
    if (!ipc) return;
    if (!hasVisibleOutput(partial)) return;   // - skip style/script-only + whitespace: no empty node
    const { format, content } = renderOutput(partial);
    const message = {
      type: 'runOutput', codeNodeId: cell.id, lastStatus: 'running',
      kernelNodeId: kernel.id, kernelId, source: 'mcp',
      outputNode: { id: outId, type: 'cell', format, content, ...outGeom, createdBy: 'ai', tags: withAiTag(undefined) },
      edge: outEdge,
    };
    void fetch(`http://127.0.0.1:${ipc.port}/delta`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-skena-token': ipc.token },
      body: JSON.stringify({ canvasPath: p, message }),
    }).catch(() => { /* - relay is best-effort */ });
  };
  const onDelta = (partial: CollectedOutput) => {
    const now = Date.now();
    if (now - lastPost >= 350) { lastPost = now; postFrame(partial); }   // - coalesce fast frames
  };

  const ids = { msgId: crypto.randomUUID(), session: crypto.randomUUID(), date: new Date().toISOString() };
  let out: CollectedOutput;
  try {
    out = await executeCell(server, kernelId, cell.code, ids, onDelta);
  } catch (e) {
    // - transport/kernel failure: persist error status so the cell isn't left stuck 'running' on disk
    if (hostOwns) {
      await persistViaHost(ipc, p, { phase: 'done', cellNodeId: cell.id, kernelNodeId: kernel.id, kernelId, outputNodeId: outId, status: 'error', output: null });
    } else {
      markRunEnd(cell, 'error');
      await writeCanvas(p, d);
    }
    return { status: 'error', outLabel: '(error)', streamText: '', moved: [], capped: false, error: e instanceof Error ? e.message : String(e) };
  }

  const { format, content } = renderOutput(out);
  const hasOutput = hasVisibleOutput(out);
  let outLabel = '(no output)';
  let moved: string[] = [];
  const report: { capped?: boolean } = {};

  if (hostOwns) {
    // - host is the single writer: it applies the output node, writes with self-save suppression,
    // - and sends the final runOutput to the webview. Keep local status/label right for the return.
    await persistViaHost(ipc, p, {
      phase: 'done', cellNodeId: cell.id, kernelNodeId: kernel.id, kernelId,
      outputNodeId: outId, status: out.status === 'error' ? 'error' : 'ok',
      output: hasOutput ? { format, content } : null,
      ...(hasOutput ? {} : { noOutput: true as const }),
    });
    cell.lastStatus = out.status === 'error' ? 'error' : 'ok';
    cell.lastRun    = Date.now();
    // - keep the MCP's in-memory canvas in sync with what the host committed, so if a LATER cell in
    //   this run falls back to a direct writeCanvas(d) it can't wipe this cell's output-node id
    if (hasOutput) cell.outputNodeId = outId;
    outLabel        = hasOutput ? outId : '(no output)';
  } else {
    // - before the engine: it replaces every node it moves, and this cell may be one of them
    markRunEnd(cell, out.status === 'error' ? 'error' : 'ok');
    const ended = { lastRun: cell.lastRun, lastTook: cell.lastTook };
    const before = geomOf(d);
    let own = new Map<string, number>();
    if (hasOutput) {
      // - persist to the SAME node id the live frames streamed to (outId), so a re-run updates in place
      const existing = d.nodes.find(n => n.id === outId && n.type === 'cell') as CellNode | undefined;
      if (existing) {
        // - content only; keep the node where it is (the user may have dragged it — don't snap it)
        existing.format  = format;
        existing.content = content;
        // - ensure the connecting edge exists (a stale reload may have dropped it); match by node
        //   pair so an old `edge-out-` edge on a pre-fix canvas isn't duplicated by a new `e-` one
        if (!d.edges.some(e => e.fromNode === cell.id && e.toNode === outId)) d.edges.push(outEdge);
        outLabel = existing.nodeLabel ?? existing.id;
      } else {
        const outNode: CellNode = { id: outId, type: 'cell', format, content, ...outGeom, createdBy: 'ai', tags: withAiTag(undefined) };
        const labeled = assignLabel(outNode, d.nodes);
        d.nodes.push(labeled);
        d.edges.push(outEdge);
        cell.outputNodeId = outId;   // - before the engine: the link is what makes the new cell this code cell's output rather than a free node
        // - only a NEW output node is pinned (same rule as the host): a re-run must not re-pin an
        //   output the user has since dragged out of the folded section
        if (d.metadata?.sections) d.metadata = { ...d.metadata, sections: pinOutputToLane(d.metadata.sections, cell.id, outId) };
        own = applyEngine(d, [outId], [], report, { id: cell.id, joining: [outId] });
        outLabel = labeled.nodeLabel ?? labeled.id;
      }
    }
    // - nothing shown: an earlier output (an error) would read as this run's result
    const removedOutputId = hasOutput ? null : dropOutput(d, cell);

    Object.assign(d, applyLaneFit(d, Date.now(), own));   // - every write fits the sections; d is reused for the next cell of a chain, so a discarded result would be undone by that cell's write
    moved = movedLabels(d, before);
    await writeCanvas(p, d);

    // - deterministic final frame so the result doesn't depend on the (racy) soft-reload winning
    if (ipc) {
      const message = hasOutput
        ? { type: 'runOutput', codeNodeId: cell.id, lastStatus: cell.lastStatus, ...ended, kernelNodeId: kernel.id, kernelId, source: 'mcp', outputNode: { id: outId, type: 'cell', format, content, ...outGeom, createdBy: 'ai', tags: withAiTag(undefined) }, edge: outEdge }
        : { type: 'runOutput', codeNodeId: cell.id, lastStatus: cell.lastStatus, ...ended, kernelNodeId: kernel.id, kernelId, source: 'mcp', ...(removedOutputId ? { removedOutputId } : {}) };
      void fetch(`http://127.0.0.1:${ipc.port}/delta`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-skena-token': ipc.token },
        body: JSON.stringify({ canvasPath: p, message }),
      }).catch(() => { /* - best-effort */ });
    }
  }

  return { status: out.status === 'error' ? 'error' : 'ok', outLabel, moved, capped: report.capped === true, streamText: out.streamText, error: out.error };
}

// - resolve kernelRef against a KernelRecord (by id or displayName) or a kernel node (label or id)
function kernelByRef(d: CanvasData, ref: string): KernelLike | null {
  const n = findNode(d, ref);
  return kernelById(d, ref)
    ?? (d.metadata?.kernels?.find(k => k.displayName === ref) ?? null)
    ?? (n?.type === 'kernel' ? kernelById(d, n.id) : null);
}

interface RunContext { kernel: KernelLike; kernelId: string; server: KernelServerConfig; ipc: { port: number; token: string } | null }

// - everything one run needs, or the error text explaining why it cannot start: an explicit kernelRef
// - (a kernel record id/name, or a kernel node label/id), else the cell's kernel — edge-bound kernel,
// - else the kernel bound to the cell's section.
function prepareRun(d: CanvasData, p: string, cell: CanvasNode, kernelRef?: string): RunContext | string {
  let kernel: KernelLike | null = kernelRef ? kernelByRef(d, kernelRef) : null;
  if (kernelRef && !kernel) return `error: no kernel matches "${kernelRef}" — a record id or display name, or a kernel node label/id`;
  if (!kernel) {
    const kid = resolveCellKernel(cell.id, cellKernelView(d));
    kernel = kid ? kernelById(d, kid) : null;
  }
  if (!kernel) return 'error: no kernel bound to this cell — connect it to a kernel node, or bind a kernel to its section from the rail';

  const lookup = loadKernelServers(p);
  const server = lookup.servers.find(s => s.name === kernel.server);
  if (!server) return unknownServerText(kernel.server, lookup);
  if (!kernel.kernelId) return 'error: kernel has no live kernelId (open the canvas so Skena starts it)';

  // - the relay of the window that has this workspace open, also for an agent started from .mcp.json
  return { kernel, kernelId: kernel.kernelId, server, ipc: extensionRelay(p) };
}

async function canvasRunCell(args: Record<string, unknown>): Promise<string> {
  const p = resolvePath(args.canvasPath as string);
  return withFileLock(p, async () => {
    const d = await readCanvas(p);

    const cell = findNode(d, args.cellRef as string);
    if (!cell || cell.type !== 'code') return `error: ${args.cellRef} is not a code node`;

    const prep = prepareRun(d, p, cell, args.kernelRef as string | undefined);
    if (typeof prep === 'string') return prep;
    const { kernel, kernelId, server, ipc } = prep;

    // - run-with-upstream: run each upstream cell (closer to the kernel) whose flag is clear, in
    // - dependency order, then the requested cell. Already-run ('ok') cells are skipped; a failed
    // - upstream cell aborts the chain.
    const upstream = upstreamCellsForRun(cell.id, cellKernelView(d));
    const ran: string[] = [];
    for (const upId of upstream) {
      const up = d.nodes.find(n => n.id === upId && n.type === 'code') as CodeNode | undefined;
      if (!up || up.lastStatus === 'ok') continue;   // - already run (and unchanged) → skip
      const r = await runCellCore(d, up, kernel, kernelId, server, p, ipc);
      ran.push(`${up.nodeLabel ?? up.id}:${r.status}`);
      if (r.status === 'error') {
        return `error: upstream ${up.nodeLabel ?? up.id} failed — ${r.error ?? ''} (ran ${ran.join(', ')})`;
      }
    }

    // - the upstream loop may have re-fitted sections and replaced d.nodes: read the target and kernel again
    const cellNow   = d.nodes.find(n => n.id === cell.id) as CodeNode | undefined;
    const kernelNow = kernelById(d, kernel.id);
    if (!cellNow || !kernelNow) return 'error: cell or kernel vanished during the upstream run';

    const res    = await runCellCore(d, cellNow, kernelNow, kernelId, server, p, ipc);
    const prefix = ran.length ? `(upstream ${ran.join(', ')}) ` : '';
    return `${prefix}ran ${cellNow.nodeLabel ?? cellNow.id} on ${kernelNow.server} → ${res.outLabel}: ${res.status}` +
      `${res.moved.length ? ` — moved ${res.moved.join(', ')}` : ''}` +
      `${res.capped ? ` — ${CAPPED_NOTE}` : ''}` +
      `${res.error ? ' — ' + res.error : ''}\n${res.streamText.slice(0, 500)}`;
  }); // - withFileLock
}

async function canvasAddSection(args: Record<string, unknown>): Promise<string> {
  const p = resolvePath(args.canvasPath as string);
  return withFileLock(p, async () => {
    const d     = await readCanvasOrEmpty(p);
    const lanes = d.metadata?.sections ?? [];
    const now   = Date.now();
    // - a section starts on a whole step (a row on a mosaic canvas); the errors print the y the call used
    const step  = laneMetricOf(d).step;

    let next: SectionLane[];
    if (args.y !== undefined) {
      const y = args.y as number;
      next = insertLaneAt(lanes, y, now, undefined, step);
      if (next === lanes) {
        return y < 0 ? 'error: y must be ≥ 0' : `error: a section already starts at y=${Math.round(y / step) * step}`;
      }
    } else {
      // - append under the last section's fitted range, as the rail's + does
      const last = deriveLanes(d.nodes, lanes).at(-1);
      let y = 0;
      if (last) {
        const hidden  = new Set(last.folded ?? []);
        const visible = d.nodes.filter(n => last.memberIds.includes(n.id) && !hidden.has(n.id));
        y = last.top + sectionTargetHeight(last, visible, laneMetricOf(d));
      }
      next = insertLaneAt(lanes, y, now, undefined, step);
      if (next === lanes) return `error: a section already starts at y=${Math.round(y / step) * step}`;
    }

    const created = next.find(l => !lanes.includes(l));
    if (created && typeof args.title === 'string' && args.title) created.title = args.title as string;
    d.metadata = { ...d.metadata, sections: next };
    Object.assign(d, applyLaneFit(d, now));   // - every write fits the sections
    await writeCanvas(p, d);

    const shown = deriveLanes(d.nodes, d.metadata?.sections ?? []).find(l => l.id === created?.id);
    return `Created section ${shown?.label ?? 'S?'} (id ${created?.id}) at y=${shown?.top ?? created?.y}`;
  }); // - withFileLock
}

async function canvasRemoveSection(args: Record<string, unknown>): Promise<string> {
  const p = resolvePath(args.canvasPath as string);
  return withFileLock(p, async () => {
    const d     = await readCanvas(p);
    const lanes = d.metadata?.sections ?? [];
    const lane  = sectionByRef(lanes, args.ref as string);
    if (!lane) return `error: no section matches ${args.ref}`;

    const derived = deriveLanes(d.nodes, lanes).find(l => l.id === lane.id);
    const label   = derived?.label ?? lane.id;
    // - the pinned members of a fold count too: they are the section's, they go with it
    const doomed  = new Set(derived?.memberIds ?? []);
    d.nodes = d.nodes.filter(n => !doomed.has(n.id));
    d.edges = d.edges.filter(e => !doomed.has(e.fromNode) && !doomed.has(e.toNode));
    const kept = parkFirstLaneAtOrigin(pruneFoldedIds(lanes.filter(l => l.id !== lane.id), doomed));
    // - the last section gone: drop the key rather than persisting an empty list
    if (kept.length) d.metadata = { ...d.metadata, sections: kept };
    else { const { sections: _none, ...rest } = d.metadata ?? {}; d.metadata = rest; }
    Object.assign(d, applyLaneFit(d, Date.now()));   // - every write fits the sections
    await writeCanvas(p, d);
    return `Removed section ${label} and ${doomed.size} node(s)`;
  }); // - withFileLock
}

async function canvasUpdateSection(args: Record<string, unknown>): Promise<string> {
  const p = resolvePath(args.canvasPath as string);
  return withFileLock(p, async () => {
    const d     = await readCanvas(p);
    let lanes   = d.metadata?.sections ?? [];
    const lane  = sectionByRef(lanes, args.ref as string);
    if (!lane) return `error: no section matches ${args.ref}`;
    const label = deriveLanes(d.nodes, lanes).find(l => l.id === lane.id)?.label ?? lane.id;
    const changed: string[] = [];

    if (typeof args.title === 'string') {
      const t = args.title as string;
      // - an empty title is not stored: the rail shows the creation datetime instead
      lanes = lanes.map(l => { if (l.id !== lane.id) return l; const { title: _drop, ...rest } = l; return t ? { ...rest, title: t } : rest; });
      changed.push(t ? `title "${t}"` : 'title cleared');
    }

    if (args.kernelRef !== undefined) {
      if (args.kernelRef === null) {
        lanes = lanes.map(l => { if (l.id !== lane.id) return l; const { kernelId: _unbound, ...rest } = l; return rest; });
        changed.push('kernel unbound');
      } else {
        const k = kernelByRef(d, args.kernelRef as string);
        if (!k) return `error: no kernel matches "${args.kernelRef}" — a record id or display name, or a kernel node label/id`;
        lanes = lanes.map(l => (l.id === lane.id ? { ...l, kernelId: k.id } : l));
        changed.push(`kernel ${k.displayName ?? k.id}`);
      }
    }

    let foldNoop = false;
    if (args.folded !== undefined) {
      if (args.folded) {
        const next = foldLane(lanes, d.nodes, lane.id);
        foldNoop = next === lanes;
        changed.push(foldNoop ? 'already folded' : `folded (${next.find(l => l.id === lane.id)?.folded?.length ?? 0} node(s) hidden)`);
        lanes = next;
      } else {
        // - grow the lane back before the members are released, or the one below adopts them
        const u = unfoldLane(lanes, d.nodes, lane.id, laneMetricOf(d));
        foldNoop = u.lanes === lanes;
        if (foldNoop) changed.push('already unfolded');
        else {
          d.nodes = d.nodes.map(n => (u.nodeShifts[n.id] ? { ...n, y: n.y + u.nodeShifts[n.id] } : n));
          lanes = u.lanes;
          changed.push('unfolded');
        }
      }
    }

    if (changed.length === 0) return 'error: nothing to update — supply title, kernelRef or folded';
    // - the section is already in the state asked for and nothing else changed: no file write
    if (foldNoop && changed.length === 1) return `Section ${label}: ${changed[0]}`;
    d.metadata = { ...d.metadata, sections: lanes };
    Object.assign(d, applyLaneFit(d, Date.now()));   // - every write fits the sections
    await writeCanvas(p, d);
    return `Updated section ${label}: ${changed.join(', ')}`;
  }); // - withFileLock
}

async function canvasReflowSection(args: Record<string, unknown>): Promise<string> {
  const p = resolvePath(args.canvasPath as string);
  return withFileLock(p, async () => {
    const d     = await readCanvas(p);
    const lanes = d.metadata?.sections ?? [];
    const lane  = sectionByRef(lanes, args.ref as string);
    if (!lane) return `error: no section matches ${args.ref}`;
    const derived = deriveLanes(d.nodes, lanes).find(l => l.id === lane.id);
    const label   = derived?.label ?? lane.id;

    const members = new Set(derived?.memberIds ?? []);
    const around  = toEngineNodes(d.nodes.filter(n => members.has(n.id)));
    const patches = reflowSection(around, { riders: ridersOf(around, d.edges), mosaic: isMosaic(d) });
    const count   = Object.keys(patches).length;
    // - nothing moved: no write, so a reflow of a packed section leaves the file's mtime alone
    if (count === 0) return `Reflowed ${label}: nothing moved`;
    const own = sectionMembership(d.nodes, lanes, { sectionId: lane.id });
    d.nodes = applyPatchesToCanvas(d.nodes, patches);
    Object.assign(d, applyLaneFit(d, Date.now(), own));   // - every write fits the sections
    await writeCanvas(p, d);
    return `Reflowed ${label}: ${count} node(s) moved`;
  }); // - withFileLock
}

async function canvasRunSection(args: Record<string, unknown>): Promise<string> {
  const p = resolvePath(args.canvasPath as string);
  return withFileLock(p, async () => {
    const d     = await readCanvas(p);
    const lanes = d.metadata?.sections ?? [];
    const lane  = sectionByRef(lanes, args.ref as string);
    if (!lane) return `error: no section matches ${args.ref}`;
    const label = deriveLanes(d.nodes, lanes).find(l => l.id === lane.id)?.label ?? lane.id;

    const order = memberCodeCellsInRunOrder(d.nodes as (CanvasNode & { type: string })[], lanes, lane.id);
    if (order.length === 0) return `error: no code cells in ${label}`;

    const ran: string[] = [];
    const moved: string[] = [];
    let capped = false;
    for (const cellId of order) {
      // - a previous cell's run re-fits the sections and replaces d.nodes: read this one again
      const cell = d.nodes.find(n => n.id === cellId && n.type === 'code') as CodeNode | undefined;
      if (!cell) continue;
      const prep = prepareRun(d, p, cell);
      if (typeof prep === 'string') return `${prep}${ran.length ? ` (ran ${ran.join(', ')})` : ''}`;
      const r = await runCellCore(d, cell, prep.kernel, prep.kernelId, prep.server, p, prep.ipc);
      ran.push(`${cell.nodeLabel ?? cell.id}:${r.status}`);
      for (const m of r.moved) if (!moved.includes(m)) moved.push(m);
      capped ||= r.capped;
      if (r.status === 'error') return `error: ${cell.nodeLabel ?? cell.id} failed — ${r.error ?? ''} (ran ${ran.join(', ')})`;
    }
    return `ran ${ran.join(', ')}`
      + (moved.length ? ` — moved ${moved.join(', ')}` : '')
      + (capped ? ` — ${CAPPED_NOTE}` : '');
  }); // - withFileLock
}

async function canvasAddKernel(args: Record<string, unknown>): Promise<string> {
  const p = resolvePath(args.canvasPath as string);
  return withFileLock(p, async () => {
    const d       = await readCanvas(p);
    const lookup = loadKernelServers(p);
    const server = lookup.servers.find(s => s.name === args.server);
    if (!server) return unknownServerText(String(args.server), lookup);

    const spec = args.spec as string | undefined;
    let kernelId: string | undefined;
    if (args.start !== false) {
      try { kernelId = (await startKernel(server, spec ?? 'python3')).id; }
      catch (e) { return `error: failed to start kernel on ${server.name}: ${e instanceof Error ? e.message : String(e)}`; }
    }

    // - a kernel node and a kernel record share the palette, so both count towards the next colour
    const existing = (d.metadata?.kernels?.length ?? 0) + d.nodes.filter(n => n.type === 'kernel').length;
    const record: KernelRecord = {
      id:          `k-${Date.now().toString(36)}`,
      server:      server.name,
      ...(spec ? { spec } : {}),
      displayName: (args.displayName as string | undefined) ?? spec ?? 'kernel',
      ...(kernelId ? { kernelId } : {}),
      colorIndex:  nextKernelColorIndex(existing),
    };

    let bound = '';
    let sections = d.metadata?.sections;
    if (args.bindSection !== undefined) {
      const lane = sectionByRef(sections ?? [], args.bindSection as string);
      if (!lane) return `error: no section matches ${args.bindSection}`;
      sections = (sections ?? []).map(l => (l.id === lane.id ? { ...l, kernelId: record.id } : l));
      bound = `, bound to ${deriveLanes(d.nodes, sections).find(l => l.id === lane.id)?.label ?? lane.id}`;
    }

    d.metadata = { ...d.metadata, kernels: [...(d.metadata?.kernels ?? []), record], ...(sections ? { sections } : {}) };
    Object.assign(d, applyLaneFit(d, Date.now()));   // - every write fits the sections
    await writeCanvas(p, d);
    return `Added kernel ${record.id} (${record.displayName}) on ${server.name}, live id ${kernelId ?? '(not started)'}${bound}`;
  }); // - withFileLock
}

async function canvasRemoveKernel(args: Record<string, unknown>): Promise<string> {
  const p = resolvePath(args.canvasPath as string);
  return withFileLock(p, async () => {
    const d   = await readCanvas(p);
    const ref = args.ref as string;
    const rec = d.metadata?.kernels?.find(k => k.id === ref || k.displayName === ref);
    if (!rec) {
      const n = findNode(d, ref);
      if (n?.type === 'kernel') return `error: ${ref} is a kernel node; remove it with canvas_remove_node`;
      return `error: no kernel record matches ${ref} — a record id or display name`;
    }

    const server = loadKernelServers(p).servers.find(s => s.name === rec.server);
    if (server && rec.kernelId) {
      try { await shutdownKernel(server, rec.kernelId); } catch { /* - already gone */ }
    }
    // - its namespace dies with it, so every cell that ran on it is un-run. Resolved BEFORE the
    //   rewrite below, while the lanes still name this kernel.
    const bound = new Set(resolveKernelCellsInCanvas(rec.id, cellKernelView(d)));
    for (const n of d.nodes) {
      if (n.type === 'code' && bound.has(n.id)) (n as CodeNode).lastStatus = undefined;
    }
    d.metadata = {
      ...d.metadata,
      kernels:  d.metadata?.kernels?.filter(k => k.id !== rec.id),
      // - drop the key rather than persisting `kernelId: undefined` on the lane
      sections: d.metadata?.sections?.map(l => { if (l.kernelId !== rec.id) return l; const { kernelId: _unbound, ...rest } = l; return rest; }),
    };
    Object.assign(d, applyLaneFit(d, Date.now()));   // - every write fits the sections
    await writeCanvas(p, d);
    return `Removed kernel ${rec.id} (${rec.displayName ?? 'kernel'}); ${bound.size} cell(s) un-run`;
  }); // - withFileLock
}

const NO_EXPORT_HOST = 'no running skena extension found for this workspace. The page is rendered by the extension, which has Typst, the code theme setting and the knowledge server token: open the workspace in VS Code, open any .canvas in it once (that starts skena), and call this again.';

// - the relay of the extension running this workspace: the AI companion passes it in SKENA_RUN_IPC;
//   an MCP server started from .mcp.json reads the endpoint file the extension wrote (ipcEndpoint.ts)
function extensionRelay(canvasPath: string): { port: number; token: string } | null {
  const fromEnv = parseRunIpc(process.env.SKENA_RUN_IPC);
  if (fromEnv) return fromEnv;
  const dirs = [workspaceDirAbove(path.dirname(canvasPath)), process.cwd()].filter((d): d is string => !!d);
  for (const dir of dirs) {
    const ipc = parseRunIpc(readEndpoint(dir) ?? undefined);
    if (ipc) return ipc;
  }
  return null;
}

// - how long the tool waits for the extension's answer; a large canvas takes minutes to render
const EXPORT_WAIT_MS = 30 * 60_000;

const NO_CHANNEL_HOST = 'no running skena extension found for this workspace. Messages and events go through the extension of the VS Code window that has this workspace open: open it there (any .canvas starts skena) and call this again.';

// - one request to the relay's live channel (nodeChannel.ts); an extension older than these tools answers 403
async function channelCall(canvasPath: string, route: '/node-message' | '/node-events', body: Record<string, unknown>): Promise<unknown> {
  const relay = extensionRelay(canvasPath);
  if (!relay) throw new Error(NO_CHANNEL_HOST);
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${relay.port}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-skena-token': relay.token },
      body: JSON.stringify({ canvasPath, ...body }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch { throw new Error(NO_CHANNEL_HOST); }
  if (!res.ok) throw new Error(`the skena extension of this window refused the request (${res.status}); it may be older than this MCP server: install the skena VSIX this server came with and reload the window`);
  return res.json();
}

// - the nodes whose page runs in a frame and can take messages
function hasLivePage(n: CanvasNode): boolean {
  return (n.type === 'cell' && n.format === 'html' && n.interactive === true) || (n.type === 'file' && /\.html?$/i.test(n.file));
}

async function canvasPostMessage(args: Record<string, unknown>): Promise<string> {
  const p = resolvePath(args.canvasPath as string);
  const d = await readCanvas(p);
  const n = findNode(d, args.ref as string);
  if (!n) return `Node not found: ${args.ref}`;
  if (!hasLivePage(n)) return `Nothing sent: ${n.nodeLabel ?? n.id} has no live page — only an interactive html cell or an .html file node takes messages`;
  if (args.data === undefined) return 'Nothing sent: data is required';
  const r = await channelCall(p, '/node-message', { nodeId: n.id, data: args.data }) as { state?: string; error?: string };
  if (r.error) throw new Error(r.error);
  return r.state === 'delivered'
    ? `Sent to ${n.nodeLabel ?? n.id}: the canvas is open; its page gets it now, or as soon as it is drawn and ready`
    : `Queued for ${n.nodeLabel ?? n.id}: the canvas is not open; its page gets it when the canvas opens`;
}

async function canvasEvents(args: Record<string, unknown>): Promise<string> {
  const p = resolvePath(args.canvasPath as string);
  const since = typeof args.since === 'number' ? args.since : 0;
  let nodeId: string | undefined;
  if (args.ref !== undefined) {
    const n = findNode(await readCanvas(p), args.ref as string);
    if (!n) return `Node not found: ${args.ref}`;
    nodeId = n.id;
  }
  const r = await channelCall(p, '/node-events', { since, ...(nodeId ? { nodeId } : {}) }) as { events: { seq: number; at: string; nodeId: string; label?: string; data: unknown }[]; last: number };
  // - a picture in an event goes to a file the agent opens with Read: as text it is only base64
  const writes: Promise<void>[] = [];
  const lines = r.events.map(e => {
    let k = 0;
    const data = replaceImages(e.data, (mimeType, base64) => {
      const file = path.join(EVENT_IMAGE_DIR, `${path.basename(p, '.canvas')}-${e.seq}-${++k}.${mimeType.slice('image/'.length)}`);
      writes.push(fs.mkdir(EVENT_IMAGE_DIR, { recursive: true }).then(() => fs.writeFile(file, Buffer.from(base64, 'base64'))));
      return `(image file: ${file})`;
    });
    return JSON.stringify({ seq: e.seq, at: e.at, node: e.label ?? e.nodeId, data });
  });
  await Promise.all(writes);
  return [`${r.events.length} event(s) after ${since}; next since: ${r.last}`, ...lines].join('\n');
}

// - where canvas_events writes the pictures pages send; per user, as the relay's endpoint file is
const EVENT_IMAGE_DIR = path.join(os.tmpdir(), `skena-images-${os.userInfo().username}`);

async function canvasExportHtml(args: Record<string, unknown>): Promise<string> {
  const canvasPath = resolvePath(String(args.canvasPath ?? ''));
  if (!canvasPath.endsWith('.canvas')) throw new Error(`not a .canvas file: ${canvasPath}`);
  await fs.access(canvasPath);
  // - a relative page path is read from the canvas's folder, not this server's working directory
  const outPath = typeof args.outPath === 'string' && args.outPath.trim()
    ? path.resolve(path.dirname(canvasPath), expandHome(args.outPath.trim()))
    : undefined;
  if (outPath === canvasPath) throw new Error(`not writing the page to ${outPath}: it is the canvas being exported`);
  if (outPath && /\.canvas$/i.test(outPath)) throw new Error(`not writing the page to ${outPath}: that is a .canvas file`);
  const ipc = extensionRelay(canvasPath);
  if (!ipc) throw new Error(NO_EXPORT_HOST);
  const res = await postExport(ipc.port, ipc.token, { canvasPath, outPath }, EXPORT_WAIT_MS);
  if (res.kind === 'unreachable') throw new Error(NO_EXPORT_HOST);
  if (res.kind === 'closed') throw new Error(`the skena extension closed the connection before it answered (${res.message}): was the VS Code window closed or reloaded? Call this again once it is open.`);
  if (res.kind === 'timeout') {
    // - exportCanvas.ts defaultHtmlPath: next to the canvas, same name
    const target = outPath ?? path.join(path.dirname(canvasPath), `${path.basename(canvasPath, '.canvas')}.html`);
    throw new Error(`the export is still running in VS Code (no answer after ${EXPORT_WAIT_MS / 60_000} min); the page appears at ${target} when it is done.`);
  }
  // - an extension older than this script has no /export and refuses it like a wrong token
  if (res.status === 403) throw new Error('the skena extension of this workspace refused the export: it may be older than this MCP script; reload the VS Code window');
  if (res.status !== 200) throw new Error(`the skena extension answered HTTP ${res.status}`);
  const reply = JSON.parse(res.body) as ExportReply;
  if (!reply.ok) throw new Error(reply.error);
  const missing = reply.missing.length
    ? `\n${reply.missing.length} images could not be read and show their address instead:\n${reply.missing.slice(0, 20).join('\n')}`
    : '';
  return `Exported ${reply.nodes} nodes and ${reply.edges} edges to ${reply.outPath} (${(reply.bytes / 1e6).toFixed(1)} MB).${missing}`;
}

// ─── tool definitions ─────────────────────────────────────────────────────────

// - the fields a tool changes: its parameters other than the canvas and the thing it names
function changeFields(name: string): string {
  const tool = TOOLS.find(t => t.name === name);
  return Object.keys((tool?.inputSchema as unknown as ArgSchema | undefined)?.properties ?? {}).filter(k => k !== 'canvasPath' && k !== 'ref').join(', ');
}

// - a parameter a tool does not know is refused before the tool runs: ignored, it let a call that changed
//   nothing reply as if it had (canvas_update_node with text= instead of content= replied "Updated node")
interface ArgSchema { type?: unknown; properties?: Record<string, ArgSchema>; items?: ArgSchema; required?: string[] }
function unknownKeys(value: Record<string, unknown>, schema: ArgSchema, at: string): string[] {
  const known = schema.properties ?? {};
  const out: string[] = [];
  for (const [k, v] of Object.entries(value)) {
    const sub = known[k];
    if (!sub) { out.push(`${at}${k}`); continue; }
    if (sub.properties && v && typeof v === 'object' && !Array.isArray(v)) out.push(...unknownKeys(v as Record<string, unknown>, sub, `${at}${k}.`));
    if (sub.items?.properties && Array.isArray(v)) v.forEach((item, i) => { if (item && typeof item === 'object') out.push(...unknownKeys(item as Record<string, unknown>, sub.items!, `${at}${k}[${i}].`)); });
  }
  return out;
}
function checkArgs(name: string, args: Record<string, unknown>): void {
  const tool = TOOLS.find(t => t.name === name);
  if (!tool) return;   // - the dispatcher answers an unknown tool
  const schema = tool.inputSchema as unknown as ArgSchema;
  const bad = unknownKeys(args, schema, '');
  if (bad.length === 0) return;
  throw new Error(`${name} does not take ${bad.join(', ')} — nothing was changed. It takes: ${Object.keys(schema.properties ?? {}).join(', ')}`);
}

const TOOLS = [
  {
    name: 'canvas_list',
    description: 'List all nodes and edges on a canvas. Returns node labels (N1, J3, etc.), types, and content previews. Use these labels to reference nodes in other tools. A code cell that has an output ends its line with "(output: C5)", and that output cell with "(output of: E6)". Lists the sections (S1…, their y, kernel and title) when the canvas has any. Lists the kernel records (id, name, server, live id) when the canvas has any. A group entry in the file is listed as "group (not shown)", by its id when it has no label: the canvas keeps it but does not show it, lay it out or count it in a section.',
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath: { type: 'string', description: 'Absolute, workspace-relative, or ~/... path to the .canvas file' },
      },
      required: ['canvasPath'],
    },
  },
  {
    name: 'canvas_read',
    description: 'Read the full content and metadata of a canvas node by its label (e.g. N1, J3) or node ID. A code cell that has an output gets an "Output: C5 (id: …)" line naming that output cell; an output cell gets an "Output of: E6 (id: …)" line naming its code cell. An edge alone does not say which cell is an output.',
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath: { type: 'string', description: 'Path to the .canvas file' },
        ref:        { type: 'string', description: 'Node label (N1, J3, etc.) or full node ID' },
      },
      required: ['canvasPath', 'ref'],
    },
  },
  {
    name: 'canvas_search',
    description: 'Search for canvas nodes whose labels, content, filenames, tags, or the labels of their edges contain a query string (case-insensitive).',
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath: { type: 'string', description: 'Path to the .canvas file' },
        query:      { type: 'string', description: 'Search string (case-insensitive)' },
        type:       { type: 'string', description: 'Optional: filter by node type (text, file, cell, link, portal, etc.)' },
      },
      required: ['canvasPath', 'query'],
    },
  },
  {
    name: 'canvas_edges',
    description: 'List all edges (connections) going to or from a specific node.',
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath: { type: 'string', description: 'Path to the .canvas file' },
        ref:        { type: 'string', description: 'Node label or ID' },
      },
      required: ['canvasPath', 'ref'],
    },
  },
  {
    name: 'canvas_follow',
    description: 'Resolve a file or portal node to its filesystem path so you can read its contents. File nodes return their absolute path; portal nodes return the sub-canvas path; link nodes return their URL.',
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath: { type: 'string', description: 'Path to the .canvas file' },
        ref:        { type: 'string', description: 'Node label or ID of a file, portal, or link node' },
      },
      required: ['canvasPath', 'ref'],
    },
  },
  {
    name: 'canvas_add_node',
    description: `Add a new node to the canvas: text (default), code, cell, file, link, portal or noderef; any other type is refused with an error (a group too: the canvas does not show groups, a section does that job). The node is marked as AI-created (🤖 badge) and assigned a label. Default sizes are the ones the canvas UI gives a new node: text ${NODE_SIZE.text.w}×${NODE_SIZE.text.h}, code ${NODE_SIZE.code.w}×${NODE_SIZE.code.h} (a code cell with content is as tall as its lines need, ${CODE_HEIGHT_RANGE}), cell ${CELL_SIZE.w}×${CELL_SIZE.h}, file ${NODE_SIZE.file.w}×${NODE_SIZE.file.h}, link ${NODE_SIZE.link.w}×${NODE_SIZE.link.h} (a link to a YouTube video ${YOUTUBE_NODE.w}×${YOUTUBE_NODE.h}, room for its thumbnail), portal ${NODE_SIZE.portal.w}×${NODE_SIZE.portal.h}, noderef ${NODEREF_SIZE.w}×${NODEREF_SIZE.h}; a supplied width or height is snapped to the grid, and on a mosaic canvas rounded up to whole cells (a cell is ${MOSAIC.cellW} x ${MOSAIC.cellH}) and kept as given, not fitted to the content. A noderef points at a node or a section in another canvas: canvas (the target .canvas file) and label (the target node's label, e.g. N3, or a section's label, e.g. S3 — S followed by digits always names a section), or canvas alone as path.canvas#N3, plus an optional title. Opening a section reference unfolds that section and focuses its first node. Position defaults to the right of all existing nodes. after puts the new node under any node, in that node's own column (the type defaults to code under a code cell, else to a text note); forkOf names a code cell: on side right the new node goes on that cell's row in the nearest column past its output column that holds a code cell (under the cell's own output when it would overlap it), else it starts a new column pair right of the cell's pair; on side left it starts a new column pair left of the cell's column; both ignore x/y. Whatever the placement, the layout engine then packs the column the node landed in and pushes the column pairs to its right and the notes it covers out of the way — never across a section boundary. Sections fit their content: a node placed past its section's bottom edge grows it, slack shrinks it (never under the minimum), and every section and node below moves by the same grid multiple, down or up. Supplied coordinates are snapped to the grid and clamped to the canvas origin.`,
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath: { type: 'string', description: 'Path to the .canvas file' },
        type:       { type: 'string', description: `Node type: ${ADD_NODE_TYPES.join(', ')}; text is the default (code under a code cell)` },
        content:    { type: 'string', description: 'Text of a text note or a cell, or the code of a code node' },
        format:     { type: 'string', description: 'Cell format: markdown (default), html, image' },
        interactive: { type: 'boolean', description: 'cell only: an html page whose <script>s run, in a sandboxed frame (no access to the canvas, other nodes or VS Code); scripts may load from cdnjs, jsdelivr and unpkg. Its localStorage is kept in the node and shown by canvas_read as State. Implies format html' },
        file:       { type: 'string', description: 'File path for file nodes (vault:// URI, or a path; an absolute one under the canvas folder is stored relative to it)' },
        url:        { type: 'string', description: 'URL for link nodes' },
        canvas:     { type: 'string', description: 'portal: path of the target canvas relative to this canvas\'s folder, stored as given. noderef: the target .canvas — absolute (stored relative to the workspace folder, as Copy node reference writes it) or relative to the workspace folder — or the whole reference path.canvas#N3' },
        label:      { type: 'string', description: 'noderef: the target node\'s label (N3, E10) or a section\'s label (S3)' },
        title:      { type: 'string', description: 'noderef: optional text shown under the reference' },
        tags:       { type: 'array',  items: { type: 'string' }, description: 'Optional tags for search/organisation, shown as chips on the node; the tag ai is always added' },
        color:      { type: 'string', description: 'Node accent color: 1=red, 2=orange, 3=yellow, 4=green, 5=cyan, 6=purple' },
        x:          { type: 'number', description: 'X position (auto-placed if omitted; ignored with after/forkOf)' },
        y:          { type: 'number', description: 'Y position (auto-placed if omitted; ignored with after/forkOf)' },
        width:      { type: 'number', description: 'Width in canvas units, snapped to the grid (default: the UI size for the type)' },
        height:     { type: 'number', description: `Height in canvas units, snapped to the grid (default: the UI size for the type; a code cell with content is sized to the lines it holds, ${CODE_HEIGHT_RANGE})` },
        after:      { type: 'string', description: 'Label or id of any node: place the new node one gap below it in the same column (type defaults to code under a code cell, else text)' },
        forkOf:     { type: 'string', description: 'Label or id of a code cell: the new node goes on its row beside it (see the tool description; type defaults to code)' },
        side:       { type: 'string', description: 'forkOf side: right (default) or left; a left fork that would start before the canvas origin is refused' },
      },
      required: ['canvasPath'],
    },
  },
  {
    name: 'canvas_update_node',
    description: `Update an existing node: content, tags, color, label, and/or move/resize it. Partial — only supplied fields change. content sets the text of a text note, the content of a cell or the code of a code cell; other types ignore it and a knowledge node refuses it. Code content that CHANGES the cell's text, with no explicit height, re-sizes it to the lines it now holds (grows or shrinks, ${CODE_HEIGHT_RANGE}) and counts as a resize; re-sending the same text re-sizes nothing, so a height set by hand is kept. Move/resize uses absolute canvas coordinates and runs the layout engine: the node's column is packed, the column pairs to its right are pushed clear, and the notes it covers move down. An output cell is clamped to ${OUTPUT_MAX_W} wide by ${OUTPUT_MAX_H} high so it cannot overlap the pair to its right; on a mosaic canvas sizes are whole cells (a cell is ${MOSAIC.cellW} x ${MOSAIC.cellH}) and are not clamped. Sections fit their content: a node placed past its section's bottom edge grows it, slack shrinks it (never under the minimum), and every section and node below moves by the same grid multiple, down or up. Supplied coordinates and sizes are snapped to the grid (on a mosaic canvas sizes are rounded up to whole cells and kept as given, not fitted to the content, and the layout puts the node on a cell corner); coordinates are clamped to the canvas origin.`,
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath: { type: 'string', description: 'Path to the .canvas file' },
        ref:        { type: 'string', description: `Node label or ID to update. ${ID_OVER_LABEL}` },
        content:    { type: 'string', description: 'New text of a text note or a cell, or new code of a code cell' },
        tags:       { type: 'array',  items: { type: 'string' }, description: 'Replace tags list' },
        color:      { type: 'string', description: 'New accent color (1-6)' },
        label:      { type: 'string', description: 'Override the node label (e.g. rename N5 to N1); not checked against the labels already in use' },
        interactive: { type: 'boolean', description: 'html cell only: true runs its page\'s scripts in a sandboxed frame, false shows it as plain html again' },
        state:      { type: ['object', 'null'], additionalProperties: { type: 'string' }, description: 'html cell or .html file node: replace what its page keeps in localStorage (key → string); null clears it. The open page starts again with it' },
        x:          { type: 'number', description: 'Move: absolute x (left)' },
        y:          { type: 'number', description: 'Move: absolute y (top)' },
        width:      { type: 'number', description: 'Resize: width' },
        height:     { type: 'number', description: `Resize: height (omit it and code content that CHANGES the text re-sizes the cell to the lines it now holds, ${CODE_HEIGHT_RANGE})` },
      },
      required: ['canvasPath', 'ref'],
    },
  },
  {
    name: 'canvas_add_knowledge',
    description: 'Put a result you read from a knowledge server on the canvas as a knowledge node: the server name, the source URI, the title and the text you read, cached in the node so it reads offline. This server holds no knowledge-server token and never calls one — search the knowledge server yourself and pass the text you got back. The node is marked AI-created and assigned a W label; the canvas refreshes it from its server on a later open. Placement and the layout engine work as in canvas_add_node: `after` puts the node one gap below any node in that node\'s column and ignores x/y, otherwise x/y (snapped and clamped to the canvas origin) or a free slot right of everything; the column then packs, the pairs to its right are pushed clear, and the sections grow or shrink to fit.',
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath: { type: 'string', description: 'Path to the .canvas file' },
        server:     { type: 'string', description: 'Name of the knowledge server the result came from (a skena.knowledge.servers entry, e.g. crtx)' },
        uri:        { type: 'string', description: 'Source URI as the server gave it (e.g. crtx://crtx/projects/skena.md#state); the canvas refreshes the node from it' },
        title:      { type: 'string', description: 'Title shown in the node header' },
        text:       { type: 'string', description: 'The markdown text you read from the server, cached in the node' },
        after:      { type: 'string', description: 'Label or id of any node: place the new node one gap below it in the same column' },
        x:          { type: 'number', description: 'X position (auto-placed if omitted; ignored with after)' },
        y:          { type: 'number', description: 'Y position (auto-placed if omitted; ignored with after)' },
      },
      required: ['canvasPath', 'server', 'uri', 'title', 'text'],
    },
  },
  {
    name: 'canvas_refresh_knowledge',
    description: 'Mark a knowledge node stale so the canvas fetches its text again the next time it is opened. This server has no knowledge-server token, so it cannot fetch the text itself — it only dates the node back. To replace the text now, read the source yourself and add a new node with canvas_add_knowledge.',
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath: { type: 'string', description: 'Path to the .canvas file' },
        ref:        { type: 'string', description: 'Label (W1, W2…) or id of the knowledge node' },
      },
      required: ['canvasPath', 'ref'],
    },
  },
  {
    name: 'canvas_create',
    description: 'Create a new empty .canvas file (with parent directories). No-op if it already exists.',
    inputSchema: {
      type: 'object',
      properties: { canvasPath: { type: 'string', description: 'Path to the .canvas file to create' } },
      required: ['canvasPath'],
    },
  },
  {
    name: 'canvas_layout',
    description: `Batch move/resize many nodes in one file write. Each item: { ref, x?, y?, width?, height? } (partial, absolute coordinates). Every moved node runs the layout engine over its section: its column is packed, the column pairs to its right are pushed clear, and the notes it covers move down. Sections fit their content: a node placed past its section's bottom edge grows it, slack shrinks it (never under the minimum), and every section and node below moves by the same grid multiple, down or up. Supplied coordinates are snapped to the grid and clamped to the canvas origin. On a mosaic canvas a supplied width or height is rounded up to whole cells (a cell is ${MOSAIC.cellW} x ${MOSAIC.cellH}) and kept as given, not fitted to the content.`,
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath: { type: 'string', description: 'Path to the .canvas file' },
        nodes: {
          type: 'array',
          description: 'Nodes to position',
          items: {
            type: 'object',
            properties: {
              ref:    { type: 'string', description: 'Node label or ID' },
              x:      { type: 'number' }, y: { type: 'number' },
              width:  { type: 'number' }, height: { type: 'number' },
            },
            required: ['ref'],
          },
        },
      },
      required: ['canvasPath', 'nodes'],
    },
  },
  {
    name: 'canvas_update_edge',
    description: 'Update an existing edge: label, color, and/or handle sides. Partial. ref is an edge id, or { from, to } node labels/ids (either optional).',
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath: { type: 'string', description: 'Path to the .canvas file' },
        ref:        { oneOf: [{ type: 'string' }, { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } } }], description: 'Edge id, or { from, to } node refs' },
        label:      { type: 'string', description: 'New edge label' },
        color:      { type: 'string', description: 'Edge color (1-6)' },
        fromSide:   { type: 'string', description: 'Source handle: top, right, bottom, left' },
        toSide:     { type: 'string', description: 'Target handle: top, left, bottom, right' },
      },
      required: ['canvasPath', 'ref'],
    },
  },
  {
    name: 'canvas_remove_edge',
    description: 'Delete an edge. ref is an edge id, or { from, to } node labels/ids (either optional).',
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath: { type: 'string', description: 'Path to the .canvas file' },
        ref:        { oneOf: [{ type: 'string' }, { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } } }], description: 'Edge id, or { from, to } node refs' },
      },
      required: ['canvasPath', 'ref'],
    },
  },
  {
    name: 'canvas_remove_node',
    description: 'Delete one or more nodes from the canvas (also removes their connected edges). The column each deleted node sat in closes the hole it left (a deleted output counts for its code cell\'s column). A code cell\'s output is deleted only when it is named too; deleting a kernel node does not shut its kernel down. Sections fit their content.',
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath: { type: 'string', description: 'Path to the .canvas file' },
        ref:        { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], description: `Node label, node ID, or array of labels/IDs to delete. ${ID_OVER_LABEL}` },
      },
      required: ['canvasPath', 'ref'],
    },
  },
  {
    name: 'canvas_add_edge',
    description: 'Connect two canvas nodes with a directed edge.',
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath: { type: 'string', description: 'Path to the .canvas file' },
        from:       { type: 'string', description: 'Source node label or ID' },
        to:         { type: 'string', description: 'Target node label or ID' },
        label:      { type: 'string', description: 'Optional edge label text' },
        fromSide:   { type: 'string', description: 'Source handle: top, right (default), bottom, left' },
        toSide:     { type: 'string', description: 'Target handle: top, left (default), bottom, right' },
        color:      { type: 'string', description: 'Edge color (1-6)' },
      },
      required: ['canvasPath', 'from', 'to'],
    },
  },
  {
    name: 'canvas_pin_output',
    description: `Pin a content snippet (analysis result, notebook output, HTML table, image) as a cell node on the canvas. With sourceRef it is connected from that node by an edge labelled with the date and time (or edgeLabel). Pinned onto a code cell that has no output yet, it becomes that cell's output: it is placed in the pair's output column, and the column below and the pairs to the right may move. Pinned onto any other node, or a code cell that already has an output, it is a ${CELL_SIZE.w}×${CELL_SIZE.h} cell beside the source; with no source, right of all existing nodes.`,
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath: { type: 'string', description: 'Path to the .canvas file' },
        content:    { type: 'string', description: 'Content to pin (markdown text, HTML string, or base64 image data URI)' },
        format:     { type: 'string', description: 'Content format: html (default), markdown, image' },
        sourceRef:  { type: 'string', description: 'Optional: label/ID of the node this output came from (notebook, analysis). Creates an edge.' },
        edgeLabel:  { type: 'string', description: 'Label for the connecting edge (defaults to current timestamp yy-mm-dd hh:mm)' },
        tags:       { type: 'array', items: { type: 'string' }, description: 'Optional tags, shown as chips on the node; the tag ai is always added' },
      },
      required: ['canvasPath', 'content'],
    },
  },
  {
    name: 'canvas_run_section',
    description: 'Run every code cell of a section in run order (top to bottom, then left to right), each on its own resolved kernel, whether it has run before or not, stopping at the first error. Needs a live kernel on a server this process can find, as canvas_run_cell does. A new output is placed in its pair\'s output column; the column below and the pairs to the right may move.',
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath: { type: 'string', description: 'absolute path to the .canvas file' },
        ref:        { type: 'string', description: 'S1, S2 … as printed by canvas_list, or the section id' },
      },
      required: ['canvasPath', 'ref'],
    },
  },
  {
    name: 'canvas_add_kernel',
    description: `Add a kernel record to the canvas (the kind a section binds, not a kernel node). By default it starts the kernel on the Jupyter server at once, as the rail's "New kernel…" does, so cells can run on it immediately. ${KERNEL_SERVERS_TEXT}`,
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath:  { type: 'string', description: 'absolute path to the .canvas file' },
        server:      { type: 'string', description: 'name of a Jupyter server this process can find (see the tool description), e.g. a skena.jupyter.kernels[].name' },
        spec:        { type: 'string', description: 'optional: kernelspec to launch, default python3; remembered so a restart reuses the same environment' },
        displayName: { type: 'string', description: 'optional: name shown in the rail; defaults to the spec' },
        bindSection: { type: 'string', description: 'optional: section to bind it to (S1, S2 … or the section id)' },
        start:       { type: 'boolean', description: 'optional: start the kernel now, default true' },
      },
      required: ['canvasPath', 'server'],
    },
  },
  {
    name: 'canvas_remove_kernel',
    description: 'Remove a kernel record: shut it down if it is live and its server can be found, unbind every section that named it, and un-run the cells that ran on it (its namespace is gone with it). A kernel NODE is removed with canvas_remove_node instead.',
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath: { type: 'string', description: 'absolute path to the .canvas file' },
        ref:        { type: 'string', description: 'kernel record id or display name' },
      },
      required: ['canvasPath', 'ref'],
    },
  },
  {
    name: 'canvas_add_section',
    description: 'Add a section (a horizontal lane; a node belongs to the lane whose range holds its top edge). Without y it goes under the last section\'s fitted range, as the rail\'s + does; with y it is snapped to the grid and inserted there, splitting the lane it lands in — nodes stay where they are and membership follows y. The section is fitted like every other write: a y inside the empty part of the section above is pulled up to that section\'s content, and the nodes below move with it; the returned y is the final one.',
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath: { type: 'string', description: 'absolute path to the .canvas file' },
        title:      { type: 'string', description: 'optional: section title; without one the rail shows the creation datetime' },
        y:          { type: 'number', description: 'optional: canvas y where the section starts (snapped to the grid, must be ≥ 0); default is under the last section' },
      },
      required: ['canvasPath'],
    },
  },
  {
    name: 'canvas_remove_section',
    description: 'Delete a section: the nodes and edges of the section are deleted with it (including the ones a fold hides). The topmost remaining section re-parks at the canvas origin, fold lists drop the removed ids, and sections fit their content.',
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath: { type: 'string', description: 'absolute path to the .canvas file' },
        ref:        { type: 'string', description: 'S1, S2 … as printed by canvas_list, or the section id' },
      },
      required: ['canvasPath', 'ref'],
    },
  },
  {
    name: 'canvas_update_section',
    description: 'Rename a section, bind or unbind its kernel, or fold it. Folding hides its nodes (they stay in the file, pinned to the section); unfolding grows the section back before releasing them, so the section below cannot adopt one. Sections then fit their content.',
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath: { type: 'string', description: 'absolute path to the .canvas file' },
        ref:        { type: 'string', description: 'S1, S2 … as printed by canvas_list, or the section id' },
        title:      { type: 'string', description: 'optional: new title; an empty string clears it' },
        kernelRef:  { type: ['string', 'null'], description: 'optional: a kernel record id or display name, or a kernel node label/id; null unbinds' },
        folded:     { type: 'boolean', description: 'optional: true folds the section, false unfolds it' },
      },
      required: ['canvasPath', 'ref'],
    },
  },
  {
    name: 'canvas_reflow_section',
    description: 'Lay out a whole section again: the only write that moves more than the column it touches. Every node is put on a column, left to right — the code cells decide where the columns are, then every other node joins the nearest column that reaches it or starts its own (an output cell goes back to its pair\'s output slot; a kernel node stays where it is). Every column is packed (a node an edge holds on another node\'s row keeps that row), the columns are moved tight left to right one gap apart (the output slot is kept only after a column that has an output), and the columns are packed again. Sizes do not change; nothing is written when nothing moves. Sections fit their content afterwards.',
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath: { type: 'string', description: 'absolute path to the .canvas file' },
        ref:        { type: 'string', description: 'S1, S2 … as printed by canvas_list, or the section id' },
      },
      required: ['canvasPath', 'ref'],
    },
  },
  {
    name: 'canvas_run_cell',
    description: `Run a code cell node on a Jupyter kernel and write its output to a linked cell node. Resolves the kernel from kernelRef, else the code node's bound-kernel edge, else the kernel bound to the node's section; the kernel must be live. First runs, in order, the cells upstream of it that have not run successfully yet; a failed one stops the chain. The reply ends with the first 500 characters of the stream output. A new output is placed in its pair's output column; the column below and the pairs to the right may move. ${KERNEL_SERVERS_TEXT}`,
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath: { type: 'string', description: 'absolute path to the .canvas file' },
        cellRef:    { type: 'string', description: `label or id of the code node to run. ${ID_OVER_LABEL}` },
        kernelRef:  { type: 'string', description: 'optional: a kernel record id or display name, or a kernel node label/id; defaults to the resolved one' },
      },
      required: ['canvasPath', 'cellRef'],
    },
  },
  {
    name: 'canvas_export_html',
    description: 'Write the canvas as one self-contained HTML page that loads nothing from the network: every node at its canvas position and size with its label, sections as frames (folded ones drawn unfolded), edges with their labels, math (KaTeX, Typst), code cells in the skena.code.theme colours, output cells (html, images, plotly), knowledge nodes and markdown files in full, all fonts and images inlined. Read-only on the .canvas file. The page is rendered by the skena extension of the running VS Code window of this workspace; without one this tool says so.',
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath: { type: 'string', description: 'Path to the .canvas file' },
        outPath:    { type: 'string', description: 'Where to write the page: absolute, ~/..., or relative to the canvas\'s folder; default: next to the canvas, same name, .html. An existing file is overwritten; a .canvas file never is.' },
      },
      required: ['canvasPath'],
    },
  },
  {
    name: 'canvas_post_message',
    description: 'Send a message to the running page of an interactive html cell or an .html file node, without reloading it. The page receives it with skena.onMessage(fn) as fn(data) (messages that came before it called onMessage are handed to its first handler), or as a window message event whose data is { skena: "message", data } from its parent. While the canvas is not open the message waits in the skena extension of the VS Code window that has this workspace open, and goes to the page when the canvas opens; a window reload drops what waits. Needs that window running; without it this tool says so. Read-only on the .canvas file. The whiteboard of the block palette (an interactive html cell running Excalidraw) takes { type: "draw", elements: [Excalidraw element skeletons, or { type: "formula", x, y, latex }] }, { type: "clear" } and { type: "snapshot" }; it answers a snapshot with the event { type: "snapshot", image } (a PNG of everything on the board, white background), read with canvas_events a moment later, so freehand strokes can be seen. Its state key summary lists each element (type, position, size, text) for canvas_read.',
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath: { type: 'string', description: 'Path to the .canvas file' },
        ref:        { type: 'string', description: `Label or id of an interactive html cell or an .html file node. ${ID_OVER_LABEL}` },
        data:       { description: 'The message: any JSON value, at most 256 KB as JSON' },
      },
      required: ['canvasPath', 'ref', 'data'],
    },
  },
  {
    name: 'canvas_events',
    description: 'Read the events the pages of a canvas sent with skena.send(data) (interactive html cells, .html file nodes): one JSON line per event, {seq, at, node, data}, oldest first, after the number given as since. The first line gives the number to pass as since next time, so polling returns only new events. The skena extension of the VS Code window that has this workspace open keeps the last 1000 per canvas, in memory: a window reload drops them. A string in an event that is a base64 data: URL of an image (png, jpeg, gif, webp) is written to a file under the temp folder and shown as (image file: <path>): open that path with Read to see the picture. Read-only on the .canvas file.',
    inputSchema: {
      type: 'object',
      properties: {
        canvasPath: { type: 'string', description: 'Path to the .canvas file' },
        since:      { type: 'number', description: 'Only events numbered after this (default 0: all that are kept)' },
        ref:        { type: 'string', description: 'Only the events of this node (label or id)' },
      },
      required: ['canvasPath'],
    },
  },
];

// ─── MCP protocol ─────────────────────────────────────────────────────────────

type JsonRpcMsg = {
  jsonrpc: '2.0';
  id?:     number | string | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?:  { code: number; message: string };
};

function send(msg: object): void {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function ok(id: number | string | null | undefined, result: unknown): void {
  send({ jsonrpc: '2.0', id: id ?? null, result });
}

function err(id: number | string | null | undefined, code: number, message: string): void {
  send({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
}

async function dispatch(msg: JsonRpcMsg): Promise<void> {
  const { id, method, params } = msg;

  if (method === 'initialize') {
    ok(id, {
      protocolVersion: '2024-11-05',
      capabilities:    { tools: {} },
      serverInfo:      { name: 'skena', version: '1.0.0' },
    });
    return;
  }

  if (method === 'notifications/initialized') return; // - no response needed

  if (method === 'tools/list') {
    ok(id, { tools: TOOLS });
    return;
  }

  if (method === 'tools/call') {
    const name = (params?.name as string | undefined) ?? '';
    const args = (params?.arguments as Record<string, unknown> | undefined) ?? {};
    try {
      checkArgs(name, args);
      let text: string;
      switch (name) {
        case 'canvas_list':        text = await canvasList(args);        break;
        case 'canvas_read':        text = await canvasRead(args);        break;
        case 'canvas_search':      text = await canvasSearch(args);      break;
        case 'canvas_edges':       text = await canvasEdges(args);       break;
        case 'canvas_follow':      text = await canvasFollow(args);      break;
        case 'canvas_add_node':    text = await canvasAddNode(args);     break;
        case 'canvas_update_node': text = await canvasUpdateNode(args);  break;
        case 'canvas_add_knowledge':     text = await canvasAddKnowledge(args);     break;
        case 'canvas_refresh_knowledge': text = await canvasRefreshKnowledge(args); break;
        case 'canvas_remove_node': text = await canvasRemoveNode(args);  break;
        case 'canvas_add_edge':    text = await canvasAddEdge(args);     break;
        case 'canvas_update_edge': text = await canvasUpdateEdge(args);  break;
        case 'canvas_remove_edge': text = await canvasRemoveEdge(args);  break;
        case 'canvas_layout':      text = await canvasLayout(args);      break;
        case 'canvas_create':      text = await canvasCreate(args);      break;
        case 'canvas_pin_output':  text = await canvasPinOutput(args);   break;
        case 'canvas_run_cell':    text = await canvasRunCell(args);     break;
        case 'canvas_add_section':    text = await canvasAddSection(args);    break;
        case 'canvas_remove_section': text = await canvasRemoveSection(args); break;
        case 'canvas_update_section': text = await canvasUpdateSection(args); break;
        case 'canvas_run_section':    text = await canvasRunSection(args);    break;
        case 'canvas_reflow_section': text = await canvasReflowSection(args); break;
        case 'canvas_add_kernel':     text = await canvasAddKernel(args);     break;
        case 'canvas_remove_kernel':  text = await canvasRemoveKernel(args);  break;
        case 'canvas_export_html':    text = await canvasExportHtml(args);    break;
        case 'canvas_post_message':   text = await canvasPostMessage(args);   break;
        case 'canvas_events':         text = await canvasEvents(args);        break;
        default: throw new Error(`Unknown tool: ${name}`);
      }
      ok(id, { content: [{ type: 'text', text }] });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      ok(id, { content: [{ type: 'text', text: `Error: ${msg}` }], isError: true });
    }
    return;
  }

  // - a notification gets no reply (JSON-RPC): notifications/cancelled after a Stop in the chat, for one.
  //   A cell run it names goes on in the kernel and its output is still written.
  if (method?.startsWith('notifications/')) return;
  // - method not found
  err(id, -32601, `Method not found: ${method}`);
}

// ─── entry point ──────────────────────────────────────────────────────────────

const rl = readline.createInterface({ input: process.stdin, terminal: false });

rl.on('line', (line: string) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg: JsonRpcMsg;
  try {
    msg = JSON.parse(trimmed) as JsonRpcMsg;
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  dispatch(msg).catch(e => {
    process.stderr.write(`Skena MCP: unhandled error: ${e}\n`);
  });
});

rl.on('close', () => process.exit(0));
process.stdin.resume();
