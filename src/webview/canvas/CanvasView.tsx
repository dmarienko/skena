/**
 * CanvasView — React Flow setup.
 * Converts CanvasData (JSON Canvas spec) to React Flow nodes + edges,
 * handles user interactions (drag, connect, delete) and saves back to host.
 */

import { makeSaveDelta, sameNodes } from '../../shared/saveDelta';
import React, { useCallback, useState, useEffect, useLayoutEffect, useRef, useMemo, useSyncExternalStore } from 'react';
import { timingMark, timingNote, timingOn } from '../timingLog';
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  Controls,
  ControlButton,
  MiniMap,
  Node,
  Edge,
  Connection,
  ConnectionMode,
  OnConnectEnd,
  NodeChange,
  NodePositionChange,
  NodeProps,
  useNodesState,
  useEdgesState,
  useReactFlow,
  useStoreApi,
  useNodesInitialized,
  getViewportForBounds,
  addEdge,
  NodeTypes,
  EdgeTypes,
  BackgroundVariant,
  MarkerType,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import { CanvasData, CanvasNode, CanvasEdge, CanvasViewport, KernelNode, KernelRecord, KnowledgeNode, MsgAddNodeRequest, MsgAddNodeResult, MsgKernelAdded, MsgKernelRemoved, MsgKnowledgeFetchResult, MsgKnowledgeRefresh, MsgKnowledgeRefreshed, MsgKnowledgeServersResult, MsgCanvasSaved, MsgKernelProgress, MsgNodeClipboard, MsgRunOutput, MsgSectionRun, MsgSubCanvasCreated, MsgVerifyPathResult, NodeSide, CanvasMark, ViewportSnapshot } from '../../shared/types';
import type { KnowledgeHit, KnowledgeText } from '../../shared/knowledge/types';
import type { RefreshOutcome, RefreshTarget } from '../../shared/knowledge/refresh';
import { staleTargets } from '../../shared/knowledge/refresh';
import { classifyClipboard } from './paste-classify';
import { ContextMenu } from './ContextMenu';
import { CANVAS_COLORS, NODE_SIZE, NEW_NODE, OUTPUT_MAX_W, OUTPUT_MAX_H, READABLE_ZOOM, CAMERA_MS } from '../../shared/constants';
import { GRID, snapGrid } from '../../shared/grid';
import { ORIGIN_GUTTER, clampToOrigin, clampCameraToOrigin } from '../../shared/bounds';
import { ensureLabels, assignLabel } from './nodeLabels';
import { ZoomLevelProvider } from '../context/ZoomLevelContext';

import { GRID_FINE, GRID_FINE_STEP, GRID_MAJOR, GRID_MAJOR_STEP, nextKernelColorIndex } from './palette';
import { FileNodeComponent }  from './nodes/FileNode';
import { TextNodeComponent }  from './nodes/TextNode';
import { LinkNodeComponent }  from './nodes/LinkNode';
import { CellNodeComponent }  from './nodes/CellNode';
import { ChatNodeComponent }  from './nodes/ChatNode';
import { PortalNodeComponent } from './nodes/PortalNode';
import { NoderefNodeComponent } from './nodes/NoderefNode';
import { KernelNodeComponent } from './nodes/KernelNode';
import { CodeNodeComponent }   from './nodes/CodeNode';
import { noteInCell } from './nodes/cellDefinition';
import { KnowledgeNodeComponent } from './nodes/KnowledgeNode';
import { LabeledEdgeComponent } from './edges/LabeledEdge';
import { useZoomVar } from './nodes/nodeShared';
import { MOSAIC_ATTR, type ContentSizeDetail } from './nodes/contentSize';
import { HelperLines } from './HelperLines';
import { SectionSeparators } from './SectionSeparators';
import { bandStep, drawnLanes, laneDisplay, toDisplayY, toStoredY, type LaneDisplay } from './displayOffset';
import { EdgeFollowHints, type EdgeHint, type ShownHints } from './EdgeFollowHints';
import { cardContent, type CardContent } from './cardContent';
import { invalidateFileCache, loadedFileText } from '../hooks/useFileContent';
import { newFileNodeUris } from './newFileNodes';
import { G_BADGES_ATTR, gChordStep } from './gChord';
import { WHEEL_IDLE_MS, createGestureTracker, type GestureTracker } from './gestureTracker';
import { JumpTags, type ShownTags } from './JumpTags';
import { LookingGlass, type GlassShown } from './LookingGlass';
import { ProgressBox } from './ProgressBox';
import { cellKernelView, resolveCellKernel } from '../../shared/kernelBinding';
import { connector, fisheye, focusedScale, glassMap, placeTags, FISHEYE_DEFAULTS, type GlassMap, type GlassNode, type GlassRect } from './glassLayout';
import { glassSettings } from './glassSettings';
import { FocusFrame } from './FocusFrame';
import { assignJumpTags } from './nodeJumpTags';
import { emptyHistory, recordJump, stepBack, stepForward, type JumpHistory } from './jumpHistory';
import { addMark, nextMark, readMarkLists, removeMark, type MarkLists } from './markLists';
import { watchNodes } from './nodeSnapshots';
import { DEFAULT_JUMP_LABELS, MODIFIER_KEYS, assignLabels, labelKey, leaderStep, nodesInDirection, usableChars, type JumpDir, type LeaderState } from './jumpLabels';
import { vimSettings } from './vimSettings';
import { SectionRail, type RailKernel } from '../rail/SectionRail';
import { fmtDateTime } from '../rail/RailSegment';
import { parseNodeRef, refTitle } from '../../shared/nodeRef';
import { allFolded, deriveLanes, fitLanes, groupIdsByLane, isGroup, laneHidingNode, sortLanes, insertLaneAt, parkFirstLaneAtOrigin, pinOutputToLane, pruneFoldedIds, sectionTargetHeight, laneMetricOf, unfoldLane, type DerivedLane, type SectionLane, type LaneGrowth } from '../../shared/sectionLanes';
import { applyPatchesToCanvas, codeCellHeight, columnsOfDeleted as columnsOfDeletedIn, directionSlot, forkOf, hangingBelow, insertAfter, keepRowOf, layoutSection, reflowSection, ridersOf, sectionEngineNodes, sectionMembership, toEngineNodes, type EngineNode, type LayoutOpts, type Patches } from '../../shared/layoutEngine';
import { codeRowsFor, colsFor, convertToMosaic, FIT_MAX_ROWS, isMosaic, mosaicInsertAfter, mosaicSlot, mosaicStep, nearestCols, nearestRows, NODEREF_STRIP_H, OUTPUT_MAX_COLS, PITCH_Y, rowOf, rowsFor, spanH, spanW } from '../../shared/mosaicLayout';
import { youtubeId, YOUTUBE_NODE } from '../../shared/youtube';
import { copyNode, ownedOutputId } from '../../shared/outputLink';
import { useLaneFit, flowGeom } from '../rail/useLaneFit';
import { connectionLabels, findNearestNode, focusAfterDelete, revealPan, type ConnectionLabel, type EdgeSideContext, type NavDir, type NavNode, type Rect } from './spatialNav';
import { bandNavBox, focusAfterFold, nearestBand, nearestVisibleNode, sectionIndexAtY, stepSection, viewIsEmpty } from '../../shared/sectionNav';
import { focusAreaBottom } from './chat/consoleLayout';
import { setCanvasWords } from './canvasWordCompletion';
import { CanvasSearch } from './CanvasSearch';
import { KnowledgeSearch } from './KnowledgeSearch';
import { BlockPalette, BLOCK_MIME, type BlockKind } from './BlockPalette';
import WHITEBOARD_HTML from '../assets/whiteboard.html';
import { MarksPanel, type SectionEntry } from './MarksPanel';
import { LanesContext } from './LanesContext';
import { KernelsContext } from './KernelsContext';
import { EdgeRoutesContext } from './EdgeRoutesContext';
import { MosaicContext } from './MosaicContext';
import { CanvasTagsContext } from './CanvasTagsContext';
import { canvasTags } from '../../shared/nodeTags';
import { merge3, rebaseHistory, uniqueLabels, labelsOf } from '../../shared/canvasMerge';
import { borderPoint, facingSide, LANE_STEP, routeMetricOf, routeSection, sideOfHandle, type RouteEdge, type RouteNode, type RoutedEdge, type Side } from '../../shared/edgeRouting';
import { routeOrthogonal } from '../../shared/orthogonalRoute';
import { dropStrayCaret } from './strayCaret';

// - no node component reads its position: one that only moved (dragged, or drawn lower under a folded
//   band) is not rendered again. React Flow's wrapper still moves it.
function samePropsButPosition(a: NodeProps, b: NodeProps): boolean {
  for (const k of Object.keys(a) as (keyof NodeProps)[]) {
    if (k !== 'positionAbsoluteX' && k !== 'positionAbsoluteY' && a[k] !== b[k]) return false;
  }
  return Object.keys(b).length === Object.keys(a).length;
}
const unmoved = (c: React.ComponentType<NodeProps>) => React.memo(c, samePropsButPosition);

const NODE_TYPES: NodeTypes = {
  file:   unmoved(FileNodeComponent),
  text:   unmoved(TextNodeComponent),
  link:   unmoved(LinkNodeComponent),
  cell:   unmoved(CellNodeComponent),
  chat:   unmoved(ChatNodeComponent),
  portal: unmoved(PortalNodeComponent),
  noderef: unmoved(NoderefNodeComponent),
  kernel: unmoved(KernelNodeComponent),
  code:   unmoved(CodeNodeComponent),
  knowledge: unmoved(KnowledgeNodeComponent),
};

// - the title is pinned outside the canvas area now, so no zoom is unsafe: back to the original floor
const MIN_ZOOM = 0.05;
// - no zooming in past the readable scale: node text already matches the editor at 1
const MAX_ZOOM = READABLE_ZOOM;

// - pan bounds: one grid left of the origin, flush at the top (the rail is outside the flow)
const TRANSLATE_EXTENT: [[number, number], [number, number]] = [[-ORIGIN_GUTTER, 0], [1e7, 1e7]];

// - the mount camera. React Flow applies defaultViewport verbatim, so a file saved above the origin
//   would paint one frame there before the load effect clamps it — clamp it here instead.
function initialViewport(viewport: CanvasViewport | undefined): CanvasViewport {
  if (!viewport) return { x: 0, y: 0, zoom: 1 };
  const zoom = Math.min(MAX_ZOOM, Math.max(viewport.zoom, MIN_ZOOM));
  const c    = clampCameraToOrigin(viewport.x, viewport.y, zoom);
  return { x: c.x, y: c.y, zoom };
}

const EDGE_TYPES: EdgeTypes = {
  labeled: LabeledEdgeComponent,
};

/**
 * The area a focused node has to land in, in PANE pixels: the React Flow pane above the top of the
 * chat console, which is docked at the bottom. That top is the conversation panel's, or the input
 * bar's when there is no conversation; a folded conversation keeps its header line. The area keeps
 * at least a quarter of the pane's height (focusAreaBottom). The pane sits right of the rail, so the
 * console's viewport rect is shifted into pane coordinates.
 * Takes the pane element: without it there are no pane coordinates, and the caller does not pan.
 */
// - a React commit of the canvas slower than a frame, in the timing log (React reports it only in development builds)
function onCanvasRender(_id: string, phase: string, actualMs: number): void {
  if (actualMs > 16 && timingOn()) timingNote(`react ${phase}: ${Math.round(actualMs)} ms`);
}

// - paneArea's last answer, until the pane or the chat console changes size (a ResizeObserver says so): read
//   on every focus move, the two rect reads forced the browser to lay the canvas out first (37 ms a step far out)
let paneCache: { el: HTMLElement; chat: HTMLElement | null; area: Rect } | null = null;
let paneWatch: ResizeObserver | null = null;
/** - forget paneArea's cached answer: something changed the console that no resize reports at once */
function forgetPaneArea(): void { paneCache = null; }

function paneArea(el: HTMLElement): Rect {
  const chatEl = document.querySelector('[data-skena-chat]') as HTMLElement | null;
  if (paneCache && paneCache.el === el && paneCache.chat === chatEl) return paneCache.area;
  const pane = el.getBoundingClientRect();
  const area: Rect = { left: 0, top: 0, right: pane.width, bottom: pane.height };
  if (chatEl) area.bottom = focusAreaBottom(pane.height, chatEl.getBoundingClientRect().top - pane.top);
  if (!paneWatch) {
    paneWatch = new ResizeObserver(forgetPaneArea);
    window.addEventListener('resize', forgetPaneArea);
  }
  paneWatch.disconnect();
  paneWatch.observe(el);
  if (chatEl) paneWatch.observe(chatEl);
  paneCache = { el, chat: chatEl, area };
  return area;
}

// - the node's running page (HtmlFrame: an .html file node, an interactive html cell) takes the keyboard:
//   false when the node has none, or it is not drawn
function focusLivePage(n: Node): boolean {
  const d = n.data as { file?: string; format?: string; interactive?: boolean };
  const live = (n.type === 'file' && /\.html?$/i.test(d.file ?? '')) || (n.type === 'cell' && d.format === 'html' && d.interactive === true);
  if (!live) return false;
  const frame = document.querySelector<HTMLIFrameElement>(`.react-flow__node[data-id="${CSS.escape(n.id)}"] iframe.skena-html-frame`);
  if (!frame) return false;
  frame.focus();
  frame.contentWindow?.focus();
  return true;
}

function vscodePostMessage(msg: unknown) {
  (window as unknown as Record<string, { postMessage: (m: unknown) => void }>)['vscodeApi']?.postMessage(msg);
}

// - one engine run per key press: a held keyboard move on a section the bump walk cannot clear
//   raises the capped notice on every repeat, so the same section is told once per this window
const CAPPED_NOTICE_MS = 5000;
let lastCappedNotice: { sectionId: string; at: number } | null = null;

// - convert JSON Canvas color code to hex
function resolveColor(code?: string): string | undefined {
  if (!code) return undefined;
  return CANVAS_COLORS[code] ?? code;
}

// - canvas node → React Flow node
function toFlowNode(cn: CanvasNode): Node {
  return {
    id:       cn.id,
    type:     cn.type,
    position: { x: cn.x, y: cn.y },
    // - RF v12: set both style AND direct width/height so measured values are
    // - pre-seeded without waiting for a DOM measurement pass after reload
    style:    { width: cn.width, height: cn.height },
    width:    cn.width,
    height:   cn.height,
    data:     { ...cn, accentColor: resolveColor(cn.color) },
  };
}

// - a group stays in canvasRef, so a save writes it back as it was, but it is never a React Flow
//   node, and an edge to it is never a React Flow edge
function toFlowNodes(cns: CanvasNode[]): Node[] {
  return cns.filter(n => !isGroup(n)).map(toFlowNode);
}
function toFlowEdges(ces: CanvasEdge[], cns: CanvasNode[]): Edge[] {
  const groups = new Set(cns.filter(isGroup).map(n => n.id));
  return ces.filter(e => !groups.has(e.fromNode) && !groups.has(e.toNode)).map(toFlowEdge);
}

// - quiet time after the last canvas change before the completion word list is rebuilt

// - how long a jump waits for a node of a section it unfolds to be drawn (and go to definition for the
//   cell's editor to take the cursor) before giving up
const JUMP_WAIT_MS = 1000;

// - the label map of a disarmed chord, so disarming allocates nothing
const EMPTY_LABELS: ReadonlyMap<string, string> = new Map();

// - keydowns the window has seen, a modifier pressed alone not counted. Added at module load, before
//   any component's effect adds a keydown listener, so it counts every key, also one that a node or
//   another binding stops before the canvas handler sees it (leaderAtRef).
let keydownCount = 0;
window.addEventListener('keydown', e => { if (!MODIFIER_KEYS.has(e.key)) keydownCount++; }, { capture: true });

// - default size + gap for a NEW node created by directional-add (Alt+X / Ctrl+Shift+hjkl), an edge
//   dropped on empty canvas, or `o` below a node
const NEW_NODE_W = NEW_NODE.w, NEW_NODE_H = NEW_NODE.h, NEW_NODE_GAP = NEW_NODE.gap;
// - a whiteboard block's size: room to draw at a readable zoom
const WHITEBOARD_SIZE = { w: 900, h: 600 };

// - reconcile a freshly-loaded node array against the current one so an output-write reload doesn't
// - re-render (flicker) the whole canvas. An UNCHANGED node returns its EXACT previous object — React
// - Flow memoizes node wrappers by reference, so an identical ref means zero re-render. Only genuinely
// - changed nodes get a new object (data ref reused when only the position moved). Selection preserved.
function reconcileFlowNodes(prev: Node[], next: Node[]): Node[] {
  const prevById = new Map(prev.map(n => [n.id, n]));
  return next.map(nn => {
    const pn = prevById.get(nn.id);
    if (!pn) return nn;   // - new node
    const dataSame = JSON.stringify(pn.data) === JSON.stringify(nn.data);
    const posSame  = pn.position.x === nn.position.x && pn.position.y === nn.position.y
      && pn.width === nn.width && pn.height === nn.height;
    if (dataSame && posSame) return pn;   // - fully unchanged → exact ref → RF skips the re-render
    return { ...nn, selected: pn.selected, data: dataSame ? pn.data : nn.data };
  });
}


// - timestamp label for pin edges: yy-mm-dd hh:mm
function nowLabel(): string {
  const d   = new Date();
  const yy  = String(d.getFullYear()).slice(2);
  const mm  = String(d.getMonth() + 1).padStart(2, '0');
  const dd  = String(d.getDate()).padStart(2, '0');
  const hh  = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yy}-${mm}-${dd} ${hh}:${min}`;
}

// - canvas edge → React Flow edge. Without an explicit colour on the canvas edge neither the stroke
//   nor the arrow marker is set here: LabeledEdge then colours both from the route's kind and variant
//   (spec 2026-09-11-edges-design.md §3), which this function cannot see.
function toFlowEdge(ce: CanvasEdge): Edge {
  const stroke = resolveColor(ce.color);
  const arrow = ce.toEnd === 'arrow' || !ce.toEnd;
  return {
    id:           ce.id,
    source:       ce.fromNode,
    sourceHandle: ce.fromSide,
    target:       ce.toNode,
    targetHandle: ce.toSide,
    type:         'labeled',
    label:        ce.label,
    style:        stroke ? { stroke } : undefined,
    markerEnd:    arrow && stroke ? { type: MarkerType.ArrowClosed, color: stroke } : undefined,
    data:         { label: ce.label, arrow },
  };
}


// - a React Flow node as the navigation maths reads it
const toNav = (n: Node): NavNode => ({
  id: n.id, x: n.position.x, y: n.position.y,
  w: Number(n.style?.width ?? 200), h: Number(n.style?.height ?? 150),
});

const toRouteNode = (n: Node): RouteNode => {
  const g = flowGeom(n);
  return {
    id: g.id, type: n.type ?? '', x: g.x, y: g.y, w: g.width, h: g.height,
    outputNodeId: (n.data as { outputNodeId?: string } | undefined)?.outputNodeId,
  };
};

// - a code node's "input" is an edge FROM a code or kernel node INTO it (toNode === code).
function isBindingSourceType(t?: string): boolean {
  return t === 'code' || t === 'kernel';
}

// - a kernel edge is only allowed to a code cell or a .py file node
function kernelCanConnect(n: { type?: string; data?: unknown } | undefined): boolean {
  if (!n) return false;
  if (n.type === 'code') return true;
  if (n.type === 'file') return (((n.data as { file?: string } | undefined)?.file) ?? '').toLowerCase().endsWith('.py');
  return false;
}

// - edge ids on the path from every RUNNING code cell (lastStatus 'running') to its kernel.
// - Derived from node state (not transient messages) so it survives a canvas reopen.
function runningPathEdgeIds(nodes: Node[], edges: Edge[]): Set<string> {
  const result = new Set<string>();
  const dataOf = (n: Node | undefined) => n?.data as { lastStatus?: string; type?: string } | undefined;
  const running = nodes.filter(n => dataOf(n)?.lastStatus === 'running').map(n => n.id);
  if (!running.length) return result;
  const byId = new Map(nodes.map(n => [n.id, n]));
  const isKernel = (id: string) => dataOf(byId.get(id))?.type === 'kernel' || byId.get(id)?.type === 'kernel';
  const adj = new Map<string, { edgeId: string; other: string }[]>();
  const link = (a: string, edgeId: string, b: string) => { const l = adj.get(a) ?? []; l.push({ edgeId, other: b }); adj.set(a, l); };
  for (const ed of edges) { link(ed.source, ed.id, ed.target); link(ed.target, ed.id, ed.source); }
  for (const start of running) {
    const prevEdge = new Map<string, string>();
    const prevNode = new Map<string, string>();
    const seen = new Set<string>([start]);
    const queue = [start];
    let found: string | null = null;
    while (queue.length && !found) {
      const cur = queue.shift() as string;
      for (const { edgeId, other } of adj.get(cur) ?? []) {
        if (seen.has(other)) continue;
        seen.add(other); prevEdge.set(other, edgeId); prevNode.set(other, cur);
        if (isKernel(other)) { found = other; break; }
        queue.push(other);
      }
    }
    if (found) {
      for (let n: string = found; n !== start && prevEdge.has(n); n = prevNode.get(n) as string) {
        result.add(prevEdge.get(n) as string);
      }
    }
  }
  return result;
}

// - React Flow node → updated canvas node (position/size changed)
function patchCanvasNode(original: CanvasNode, rfNode: Node, nodes: Node[]): CanvasNode {
  // - React Flow hands onNodeDragStop the RAW (pre-snap) drag position. customOnNodesChange snapped
  // - the DISPLAY (grid + alignment guides), so re-apply the identical snap here — otherwise the saved
  // - position is up to a full grid cell off the on-screen position and the node shifts on reopen.
  const change = { id: rfNode.id, type: 'position', position: rfNode.position } as NodePositionChange;
  const { snapX, snapY } = getHelperLines(change, nodes);
  const c = clampToOrigin(
    snapX !== undefined ? snapX : snapGrid(rfNode.position.x),
    snapY !== undefined ? snapY : snapGrid(rfNode.position.y),
  );
  return {
    ...original,
    x:      Math.round(c.x),
    y:      Math.round(c.y),
    width:  Math.round(Number(rfNode.style?.width ?? original.width)),
    height: Math.round(Number(rfNode.style?.height ?? original.height)),
  };
}

// ─── alignment guide helpers ──────────────────────────────────────────────────


type HelperLinesState = { horizontal?: number; vertical?: number };

/**
 * For the node being dragged, compare its six anchors (top/center/bottom,
 * left/center/right) against the same anchors of every other node.
 * Returns the closest matching guide line and the snapped origin position.
 */
function getHelperLines(
  change: NodePositionChange,
  nodes:  Node[],
  threshold = 16,
): { horizontal?: number; vertical?: number; snapX?: number; snapY?: number } {
  const node = nodes.find(n => n.id === change.id);
  if (!node || !change.position) return {};

  const w = node.measured?.width  ?? Number(node.style?.width  ?? 200);
  const h = node.measured?.height ?? Number(node.style?.height ?? 150);
  const { x, y } = change.position;

  let horizontal: number | undefined;
  let vertical:   number | undefined;
  let snapX:      number | undefined;
  let snapY:      number | undefined;

  for (const other of nodes) {
    if (other.id === node.id) continue;

    const ow = other.measured?.width  ?? Number(other.style?.width  ?? 200);
    const oh = other.measured?.height ?? Number(other.style?.height ?? 150);
    const ox = other.position.x;
    const oy = other.position.y;

    // - [dragged anchor, static guide line, resulting snap origin y]
    const hCandidates: [number, number, number][] = [
      [y,         oy,          oy],               // - top  ↔ top
      [y + h,     oy + oh,     oy + oh - h],      // - btm  ↔ btm
      [y + h / 2, oy + oh / 2, oy + oh / 2 - h / 2], // - mid  ↔ mid
      [y,         oy + oh,     oy + oh],          // - top  ↔ other btm
      [y + h,     oy,          oy - h],           // - btm  ↔ other top
    ];
    for (const [anchor, guide, snapped] of hCandidates) {
      if (Math.abs(anchor - guide) < threshold) {
        if (horizontal === undefined || Math.abs(anchor - guide) < Math.abs(anchor - horizontal)) {
          horizontal = guide;
          snapY = snapped;
        }
      }
    }

    // - [dragged anchor, static guide line, resulting snap origin x]
    const vCandidates: [number, number, number][] = [
      [x,         ox,          ox],               // - left  ↔ left
      [x + w,     ox + ow,     ox + ow - w],      // - right ↔ right
      [x + w / 2, ox + ow / 2, ox + ow / 2 - w / 2], // - mid   ↔ mid
      [x,         ox + ow,     ox + ow],          // - left  ↔ other right
      [x + w,     ox,          ox - w],           // - right ↔ other left
    ];
    for (const [anchor, guide, snapped] of vCandidates) {
      if (Math.abs(anchor - guide) < threshold) {
        if (vertical === undefined || Math.abs(anchor - guide) < Math.abs(anchor - vertical)) {
          vertical = guide;
          snapX = snapped;
        }
      }
    }
  }

  return { horizontal, vertical, snapX, snapY };
}

// ─── layout helpers ───────────────────────────────────────────────────────────

/**
 * Starting from (x, y), move in the push direction until the proposed
 * newW × newH bounding-box doesn't overlap any existing node.
 *
 * pushX / pushY is the movement direction: -1, 0, or +1.
 * When both are 0 (no preferred direction) the function returns immediately
 * because there is nowhere to push.
 */
function findFreePosition(
  existingNodes: Node[],
  x:     number,
  y:     number,
  newW:  number,
  newH:  number,
  pushX: -1 | 0 | 1,
  pushY: -1 | 0 | 1,
  // - one grid, the gap the engine keeps: a smaller one parks a node closer than the engine allows
  //   and the next call then "fixes" a placement the user never saw as wrong
  gap = GRID,
): { x: number; y: number } {
  if (pushX === 0 && pushY === 0) {
    const c = clampToOrigin(x, y);
    return { x: Math.round(c.x), y: Math.round(c.y) };
  }

  const startX = x;
  let free = false;
  for (let iter = 0; iter < 40; iter++) {
    const hit = existingNodes.find(n => {
      const nw = Number(n.style?.width  ?? 200);
      const nh = Number(n.style?.height ?? 150);
      return x         < n.position.x + nw + gap &&
             x + newW  > n.position.x - gap      &&
             y         < n.position.y + nh + gap  &&
             y + newH  > n.position.y - gap;
    });
    if (!hit) { free = true; break; }

    // - jump past the hit node in the push direction
    const nw = Number(hit.style?.width  ?? 200);
    const nh = Number(hit.style?.height ?? 150);
    if (pushX > 0) x = hit.position.x + nw + gap;
    if (pushX < 0) x = hit.position.x - newW - gap;
    if (pushY > 0) y = hit.position.y + nh + gap;
    if (pushY < 0) y = hit.position.y - newH - gap;
  }

  // - still blocked after 40 pushes: a free slot below beats the overlapping one the search reached
  const c = free ? clampToOrigin(x, y) : clampToOrigin(startX, y + newH + gap);
  return { x: Math.round(c.x), y: Math.round(c.y) };
}

// ─── per-canvas focus memory (survives canvas reloads within a session) ──────

/**
 * Remembers the last keyboard-focused node id for each canvas file path.
 * Module-level so it outlives component remounts triggered by external reloads.
 */
const lastFocusedNodeId = new Map<string, string>();

/** - the jump history (Ctrl+O / Ctrl+I) of each canvas, kept across remounts (jumpHistory.ts) */
const jumpHistories = new Map<string, JumpHistory>();
// - set on the page while the looking glass is open
const GLASS_ATTR = 'data-skena-glass';
/** - the keys that move the focus inside the looking glass: never part of a tag */
const GLASS_NAV_KEYS = new Set(['h', 'j', 'k', 'l']);
/** - the looking glass's lens with skena.lookingGlass.reach, .focusScale and .nextScale as set */
const glassLens = () => { const s = glassSettings(); return { ...FISHEYE_DEFAULTS, ring: s.reach, focusBoost: s.focusScale, nextBoost: s.nextScale }; };

/** - the jump tag each node last had, per canvas, for a node an undo brings back without it (nodeJumpTags.ts) */
const jumpTagMemory = new Map<string, Map<string, string>>();

// - module-level copy/paste clipboard (shared across canvas reloads); a copy in another canvas comes in from the
//   host (extension/nodeClipboard.ts), as each canvas is its own webview
let clipboard: { nodes: CanvasNode[]; edges: CanvasEdge[] } | null = null;
// - the node reference copied last in the window (c,c), when that was the last copy: p pastes it, not nodes
let copiedReference: string | null = null;
window.addEventListener('skena:nodeClipboard', e => {
  const { nodes, edges, reference } = (e as CustomEvent<MsgNodeClipboard>).detail;
  if (reference !== undefined) { clipboard = null; copiedReference = reference; }
  else if (nodes.length > 0) { clipboard = { nodes, edges }; copiedReference = null; }
});

// ─── props ────────────────────────────────────────────────────────────────────

interface CanvasViewProps {
  canvas:     CanvasData;
  /** - the host's version of the file `canvas` is; a save names the version it is based on */
  canvasVersion?: number;
  canvasPath: string;
  /** - this canvas's path as a copied reference writes it; a pasted reference to it gets a title */
  refPath?:   string;
  /** - called when the keyboard-focused node changes; used by FloatingChat for context */
  onActiveNodeChange?: (nodeId: string | null, label: string | null) => void;
}

// ─── inner component (needs ReactFlowProvider context) ────────────────────────

function CanvasViewInner({ canvas, canvasVersion, canvasPath, refPath, onActiveNodeChange }: CanvasViewProps): JSX.Element {
  // - ensure every node has a reference label (N1, M3, J2 …); save if any were missing
  const initialNodes = ensureLabels(canvas.nodes);
  const [nodes, setNodes, onNodesChange] = useNodesState(toFlowNodes(initialNodes));
  const [edges, setEdges, onEdgesChange] = useEdgesState(toFlowEdges(canvas.edges, initialNodes));
  // - a file node this canvas did not have in its previous node list asks the host for its file rather
  // - than reusing a cached copy. Done while rendering: the node renders after this body, so its first
  // - look at the cache already misses. Dropping an entry twice is harmless, so a discarded render is too.
  const prevNodesRef = useRef(nodes);
  if (prevNodesRef.current !== nodes) {
    for (const uri of newFileNodeUris(prevNodesRef.current, nodes)) invalidateFileCache(uri);
    prevNodesRef.current = nodes;
  }
  // - the completion word list of the text-node editor and the chat input, built from these nodes when asked for
  useEffect(() => {
    setCanvasWords(() => nodes.map(n => n.data as unknown as CanvasNode));
  }, [nodes]);
  const [showMinimap,  setShowMinimap]  = useState(false);
  const [helperLines,  setHelperLines]  = useState<HelperLinesState>({});
  const [contextMenu,  setContextMenu]  = useState<{ screenX: number; screenY: number } | null>(null);
  const [searchOpen,   setSearchOpen]   = useState(false);
  const [knowledgeOpen, setKnowledgeOpen] = useState(false);
  // - flow coords at right-click time; stored in a ref so add-handlers don't go stale
  const contextMenuFlowPos = useRef<{ flowX: number; flowY: number }>({ flowX: 0, flowY: 0 });
  // - space-pinned node ids: Space toggles a node into/out of this set
  // - pinned nodes show an orange ring and move with hjkl instead of navigating
  const spaceSelectedRef = useRef<Set<string>>(new Set());
  // - pastes a node reference as Ctrl+V does (set where insertPastedNode is made, below the key handler)
  const pasteReferenceRef = useRef<(text: string) => void>(() => undefined);
  // - timestamp of last bare `c` / `y` / `d` keypress; used to detect double-tap sequences
  const lastCPressRef = useRef<number>(0);
  const lastYPressRef = useRef<number>(0);
  const lastDPressRef = useRef<number>(0);
  // - the moment 0 was pressed, for 00 (restart the focused node's kernel)
  const lastZeroPressRef = useRef<{ at: number; key: number }>({ at: 0, key: -1 });
  const lastXPressRef = useRef<number>(0);
  // - OS clipboard text captured at last yy; discriminates internal vs content paste (no clipboard timestamps exist)
  const yySnapshotRef      = useRef<string | null>(null);
  const awaitingYYSnapshot = useRef(false);

  // ─── vim marks (m{x} to set, `{x} to jump, `` for previous position) ────────
  // - `` ` ``, the node the focus came from: this session's only, never saved (it changes on every h/j/k/l)
  const marksRef       = useRef<Record<string, CanvasMark>>({});
  // - the bookmarks, a list per key (markLists.ts), saved to .vscode/skena-bookmarks.json
  const markListsRef   = useRef<MarkLists>({});
  // - bumped when a bookmark is taken out from the Ctrl+M panel, which reads the lists from the ref
  const [, setMarksVersion] = useState(0);
  // - the key after m (set), ` (jump) or dm (take the focused node out of that list)
  const pendingMarkRef = useRef<'set' | 'jump' | 'unset' | null>(null);
  const markTimerRef   = useRef<ReturnType<typeof setTimeout> | null>(null);
  // - node id a cross-canvas reference asked to focus; the reload effect honors it (force-center)
  // - so the just-opened canvas jumps to the target instead of restoring its last focus
  const pendingCrossFocusRef = useRef<string | null>(null);
  // - id of an empty section a cross-canvas reference asked for; the reload effect pans to its top
  const pendingCrossLaneRef = useRef<string | null>(null);
  // - true only while a real user drag is in progress, so grid-snap applies to drags (and their
  // - drop) but never to programmatic position changes (which would move nodes on their own)
  const draggingRef = useRef(false);
  // - Alt+X add-node chord: armed until the next h/j/k/l (or 2s timeout)
  const chordRef       = useRef(false);
  // - Alt+X 0: the section whose kernel picker the rail opens (a new seq opens it again)
  const [kernelPick, setKernelPick] = useState<{ laneId: string; seq: number } | null>(null);
  // - a cell run that found no kernel, while its section's picker is open ('pick'), then until the host has the
  //   binding: the save after `afterSeq` ('save'), or the new kernel's record ('added')
  const pendingRunRef = useRef<{ cellId: string; code: string; upstream: boolean; laneId: string; wait: 'pick' | 'save' | 'added'; afterSeq: number } | null>(null);
  const chordTimerRef  = useRef<ReturnType<typeof setTimeout> | null>(null);
  // - g chord: the moment g was pressed, 0 when disarmed. Badges on screen wait for the next key or
  //   click; a g that shows nothing lasts G_CHORD_MS (see gChordStep)
  const lastGPressRef  = useRef<number>(0);
  // - what each label key follows: the node at the other end of that connection
  const gLabelsRef     = useRef<ReadonlyMap<string, string>>(EMPTY_LABELS);
  // - the badges drawn over the focused node's borders and the card of the node each one leads to;
  //   only while the chord is armed
  const [gShown, setGShown] = useState<ShownHints | null>(null);
  // - gShown !== null, for the key listeners, which read refs
  const gShowingRef    = useRef(false);
  // - drop the armed chord and everything it put on screen
  const closeG = useCallback(() => {
    lastGPressRef.current = 0;
    gLabelsRef.current = EMPTY_LABELS;
    gShowingRef.current = false;
    document.documentElement.removeAttribute(G_BADGES_ATTR);
    setGShown(null);
  }, []);
  // - a click anywhere closes the badges; the click itself goes on as usual
  useEffect(() => {
    if (gShown === null) return;
    window.addEventListener('pointerdown', closeG, { capture: true });
    return () => window.removeEventListener('pointerdown', closeG, { capture: true });
  }, [gShown, closeG]);
  // - a canvas switch drops the armed chord and its badges
  useEffect(() => closeG, [canvasPath, closeG]);
  // - leader leader h/j/k/l: the leader presses held back so far (the keydown handler), and the tags
  //   on screen with the node each label leads to (jumpCapture reads the keys while they are shown)
  const leaderHeldRef = useRef<LeaderState>(0);
  // - keydownCount at the last held leader: the held leaders count only for the key right after it
  const leaderAtRef   = useRef(0);
  const jumpRef       = useRef<{ labels: string[]; ids: string[]; typed: string } | null>(null);
  const [jumpShown, setJumpShown] = useState<ShownTags | null>(null);
  // - leader leader a: the looking glass, open while this is set (its tags go through jumpRef as well)
  const [glassShown, setGlassShown] = useState<GlassShown | null>(null);
  // - a kernel restart in the middle of the pane (ProgressBox), from the host's kernelProgress
  const [kernelProgress, setKernelProgress] = useState<{ text: string; phase: 'busy' | 'done' | 'failed' } | null>(null);
  useEffect(() => {
    let hide: ReturnType<typeof setTimeout> | undefined;
    const onProgress = (e: Event) => {
      const { phase, name, error } = (e as CustomEvent<MsgKernelProgress>).detail;
      clearTimeout(hide);
      if (phase === 'restarting') { setKernelProgress({ text: `Restarting ${name}…`, phase: 'busy' }); return; }
      setKernelProgress(phase === 'restarted' ? { text: `${name} restarted`, phase: 'done' } : { text: `Restart of ${name} failed${error ? `: ${error}` : ''}`, phase: 'failed' });
      hide = setTimeout(() => setKernelProgress(null), phase === 'restarted' ? 1500 : 5000);
    };
    // - Esc hides the box (the restart goes on)
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setKernelProgress(p => (p ? null : p)); };
    window.addEventListener('skena:kernelProgress', onProgress);
    window.addEventListener('keydown', onKey, true);
    return () => { clearTimeout(hide); window.removeEventListener('skena:kernelProgress', onProgress); window.removeEventListener('keydown', onKey, true); };
  }, []);
  // - the page's loading box (editor-provider getWebviewHtml) goes once the nodes are drawn and measured
  const nodesDrawn = useNodesInitialized();
  useEffect(() => {
    if (!nodesDrawn && canvas.nodes.length > 0) return;
    requestAnimationFrame(() => document.getElementById('skena-loading')?.remove());
  }, [nodesDrawn, canvas.nodes.length]);
  // - the looking glass as it opened, and its pane size: a first key narrows it, Backspace or Esc from a
  //   preview bring this back
  // - code cells edited while they run (the code-edit handler, the runOutput handler)
  const editedWhileRunning = useRef(new Set<string>());
  const glassFullRef = useRef<{ shown: GlassShown; W: number; H: number; gnodes: GlassNode[]; map: GlassMap; at: GlassRect; labelOf: Map<string, string> } | null>(null);
  const glassOpenRef = useRef(false);
  // - a tag typed in the looking glass first previews its node (centred at zoom 1, the glass hidden):
  //   the node, and the camera to go back to on Esc
  const [glassPreview, setGlassPreview] = useState<{ id: string; rect: { x: number; y: number; w: number; h: number } } | null>(null);
  const glassPreviewRef = useRef<{ id: string; back: { x: number; y: number; zoom: number } } | null>(null);
  // - set while the looking glass moves the camera itself: that move does not close it
  const glassMovingRef = useRef(false);
  // - drop the tags and a held leader. G_BADGES_ATTR is set while the tags are shown, so a code
  //   cell's own key listener leaves the keys to them.
  const closeJump = useCallback(() => {
    leaderHeldRef.current = 0;
    jumpRef.current = null;
    document.documentElement.removeAttribute(G_BADGES_ATTR);
    document.documentElement.removeAttribute(GLASS_ATTR);
    forgetPaneArea();
    setJumpShown(null);
    glassOpenRef.current = false;
    glassFullRef.current = null;
    setGlassShown(null);
    glassPreviewRef.current = null;
    setGlassPreview(null);
  }, []);
  // - a click anywhere closes the tags; the click itself goes on as usual
  useEffect(() => {
    if (jumpShown === null) return;
    window.addEventListener('pointerdown', closeJump, { capture: true });
    return () => window.removeEventListener('pointerdown', closeJump, { capture: true });
  }, [jumpShown, closeJump]);
  useEffect(() => {
    if (glassShown === null) return;
    window.addEventListener('pointerdown', closeJump, { capture: true });
    return () => window.removeEventListener('pointerdown', closeJump, { capture: true });
  }, [glassShown, closeJump]);
  // - a canvas switch drops the tags and a held leader
  useEffect(() => closeJump, [canvasPath, closeJump]);
  // - a click on note text leaves a caret too
  useEffect(() => {
    document.addEventListener('selectionchange', dropStrayCaret);
    return () => document.removeEventListener('selectionchange', dropStrayCaret);
  }, []);
  // - a click drops a held leader. The webview losing focus (another VS Code tab, an iframe in the
  //   canvas) drops it too, with the tags and the g badges: each canvas keeps its webview while
  //   hidden, so the canvasPath cleanups above do not run on a tab switch.
  useEffect(() => {
    const dropLeader = () => { leaderHeldRef.current = 0; };
    const onBlur = () => { closeJump(); closeG(); };
    window.addEventListener('pointerdown', dropLeader, { capture: true });
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('pointerdown', dropLeader, { capture: true });
      window.removeEventListener('blur', onBlur);
    };
  }, [closeJump, closeG]);
  const [marksOpen, setMarksOpen] = useState(false);
  // - mirrored so the stable document-level paste listener sees panel state without re-subscribing
  const panelOpenRef = useRef(false);
  // - same for the keydown handler, which hands the keyboard to the knowledge dialog while it is open
  const knowledgeOpenRef = useRef(false);
  useEffect(() => {
    panelOpenRef.current     = searchOpen || marksOpen || knowledgeOpen;
    knowledgeOpenRef.current = knowledgeOpen;
  });

  // - restore marks from workspaceState (sent by host on canvas open)
  useEffect(() => {
    const handler = (e: Event) => {
      // - the bookmark lists; `` ` `` is this session's previous node, and a file written before it stopped
      //   being saved would otherwise hand back a node from another session
      markListsRef.current = readMarkLists((e as CustomEvent<Record<string, unknown>>).detail);
    };
    window.addEventListener('skena:marksRestored', handler);
    return () => window.removeEventListener('skena:marksRestored', handler);
  }, []);

  // - what the stored -> drawn conversions read between renders: the lanes and node id → lane index
  const drawRef = useRef<{ lanes: DerivedLane[]; idx: Map<string, number> }>({ lanes: [], idx: new Map() });
  // - the per-lane display at a zoom (default: the current one); cheap, a handful of lanes
  const dispAt = useCallback((zoom?: number): LaneDisplay[] =>
    laneDisplay(drawRef.current.lanes, bandStep(zoom ?? rfRef.current.getViewport().zoom)), []);
  // - a drawn flow y back to stored (screen → flow results, view bounds), and a stored y to drawn
  const storedY = useCallback((y: number): number => toStoredY(drawRef.current.lanes, dispAt(), y), [dispAt]);
  const drawnY = useCallback((y: number, zoom?: number): number => toDisplayY(drawRef.current.lanes, dispAt(zoom), y), [dispAt]);
  // - how far a node is drawn below its stored y, at a zoom (default: the current one)
  const nodeShift = useCallback((id: string, zoom?: number): number =>
    dispAt(zoom)[drawRef.current.idx.get(id) ?? 0]?.shift ?? 0, [dispAt]);
  // - the camera y that keeps the content at screen y under it across a zoom change, step change included
  const anchoredY = useCallback((sy: number, ty: number, zoom: number, newZoom: number): number => {
    const { lanes: dl } = drawRef.current;
    const stored = toStoredY(dl, dispAt(zoom), (sy - ty) / zoom);
    return sy - toDisplayY(dl, dispAt(newZoom), stored) * newZoom;
  }, [dispAt]);

  // - intercept onNodesChange to compute alignment guides + manual grid snap
  // - (snapToGrid is removed from <ReactFlow> so both can coexist cleanly)
  const customOnNodesChange = useCallback((changes: NodeChange[]) => {
    const posChanges = changes.filter(
      (c): c is NodePositionChange => c.type === 'position' && !!c.position
    );

    // - React Flow moves the nodes as drawn: back to stored y before anything reads a position
    for (const c of posChanges) c.position = { x: c.position!.x, y: storedY(c.position!.y) };
    if (posChanges.length) {
      const primary  = posChanges[0];
      const dragging = posChanges.some(c => c.dragging);
      if (dragging || draggingRef.current) {
        // - dragging, or the drop that ends a drag: snap the WHOLE moved set. The primary aligns to
        //   guides + grid; the rest of a multi-selection snap to grid only — so every dragged node
        //   lands ON the grid on screen and none reverts on reload (all are persisted at drag-stop).
        const { horizontal, vertical, snapX, snapY } = getHelperLines(primary, nodesRef.current);
        setHelperLines(dragging ? { horizontal: horizontal === undefined ? undefined : drawnY(horizontal), vertical } : {});
        primary.position = clampToOrigin(
          snapX !== undefined ? snapX : snapGrid(primary.position!.x),
          snapY !== undefined ? snapY : snapGrid(primary.position!.y),
        );
        for (let i = 1; i < posChanges.length; i++) {
          posChanges[i].position = clampToOrigin(
            snapGrid(posChanges[i].position!.x),
            snapGrid(posChanges[i].position!.y),
          );
        }
        draggingRef.current = dragging;
      } else {
        // - a programmatic / measurement position change (e.g. a cell-run status update, or a node
        // - re-measure) — do NOT snap, or a node not aligned to the current grid would jump on its own.
        setHelperLines({});
      }
    } else if (!changes.some(c => c.type === 'position' && (c as NodePositionChange).dragging)) {
      setHelperLines({});
    }

    onNodesChange(changes);
  }, [onNodesChange, storedY, drawnY]); // - nodesRef / lanesRef always current via their own useEffects

  // ─── active node tracking (for FloatingChat context) ─────────────────────────
  const activeNodeIdRef = useRef<string | null>(null);
  useEffect(() => {
    const selected = nodes.find(n => n.selected);
    const newId    = selected?.id ?? null;
    if (newId !== activeNodeIdRef.current) {
      activeNodeIdRef.current = newId;
      const label = newId
        ? (selected?.data as Record<string, unknown>)?.nodeLabel as string | null ?? null
        : null;
      onActiveNodeChange?.(newId, label);
    }
  // - intentionally depend on the selection pattern rather than the full nodes array
  // - to avoid firing on every drag position change
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes.map(n => n.selected ? n.id : '').join(','), onActiveNodeChange]);

  // - track current canvas data for save (avoid stale closures)
  // - initialNodes already has labels assigned; if any were missing, they need a save
  const canvasRef = useRef<CanvasData>({ ...canvas, nodes: initialNodes });
  // - contentSize.ts measures node content only while MOSAIC_ATTR is set; every change of the layout flag
  //   comes with a setNodes, so the render after it reads the new flag
  const mosaicOn = isMosaic(canvasRef.current);
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute(MOSAIC_ATTR, mosaicOn);
    return () => document.documentElement.removeAttribute(MOSAIC_ATTR);
  }, [mosaicOn]);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // - the file as the host last told this view it is: its version and canvas. canvasRef is this plus the
  //   view's own changes; a reload merges those into the new file content (merge3) instead of dropping
  //   them, and a save names the version so the host can refuse one based on an older file.
  const baseRef = useRef<CanvasData>(canvasRef.current);
  const baseVersionRef = useRef<number | undefined>(canvasVersion);
  // - the canvas exactly as the host holds it at baseVersionRef (baseRef has the labels this view gave
  //   nodes the file has none for). A save sends only what differs from it (saveDelta.ts).
  const hostBaseRef = useRef<CanvasData>(canvas);
  // - the canvases of the saves in flight, by number, until the host says which one it wrote
  const saveSeqRef = useRef(0);
  const postedRef = useRef<Map<number, CanvasData>>(new Map());

  // - debounced save — reads canvasRef.current and the base version at fire time, so it sends the
  //   latest state, named by the file version it is based on
  const scheduleSave = useCallback(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      const seq = ++saveSeqRef.current;
      postedRef.current.set(seq, canvasRef.current);
      // - an answer can only be for one of the last few saves; older ones are never written
      for (const k of postedRef.current.keys()) if (k <= seq - 8) postedRef.current.delete(k);
      const tSave = performance.now();
      const delta = makeSaveDelta(hostBaseRef.current, canvasRef.current);
      const built = performance.now() - tSave;
      vscodePostMessage({ type: 'saveCanvas', delta, baseVersion: baseVersionRef.current, seq, sentAt: Date.now() });
      if (timingOn()) timingNote(`save ${seq}: built in ${Math.round(built)} ms, posted in ${Math.round(performance.now() - tSave - built)} ms, ${delta.upsert.length} nodes whole (${Math.round(JSON.stringify(delta.upsert).length / 1024)} KB), ${delta.moved?.length ?? 0} as places`);
    }, 500);
  }, []); // - refs only — stable, no closure dependency

  // - the host wrote save `seq` as it was, from the version this view is based on: the view's base is now
  //   that save at the written version. Answers for older saves only drop their entries.
  useEffect(() => {
    const handler = (e: Event) => {
      const { seq, version, prevVersion } = (e as CustomEvent<MsgCanvasSaved>).detail;
      const posted = postedRef.current.get(seq);
      for (const k of postedRef.current.keys()) if (k <= seq) postedRef.current.delete(k);
      if (posted && prevVersion === baseVersionRef.current) {
        baseRef.current = posted;
        hostBaseRef.current = posted;
        baseVersionRef.current = version;
      }
    };
    window.addEventListener('skena:canvasSaved', handler);
    return () => window.removeEventListener('skena:canvasSaved', handler);
  }, []);

  // - cancel any in-flight debounced save when the component unmounts
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, []); // - cleanup only, runs on unmount

  // ─── undo / redo ──────────────────────────────────────────────────────────────
  const MAX_HISTORY = 50;
  // - no `kernels`: the records are host-owned (it creates and removes them, and writes the file
  //   itself), so undo never touches them
  type HistoryEntry = { nodes: CanvasNode[]; edges: CanvasEdge[]; sections: SectionLane[]; layout?: 'mosaic'; sectionSpacing?: 'mosaic' };
  const undoStackRef = useRef<HistoryEntry[]>([]);
  const redoStackRef = useRef<HistoryEntry[]>([]);
  const historySnapshot = (): HistoryEntry => ({
    nodes: [...canvasRef.current.nodes], edges: [...canvasRef.current.edges],
    sections: [...(canvasRef.current.metadata?.sections ?? [])], layout: canvasRef.current.metadata?.layout,
    sectionSpacing: canvasRef.current.metadata?.sectionSpacing,
  });
  // - the next geometry render comes from a restored entry, not a user edit; the fit must not re-run
  const fromHistoryRef = useRef(false);

  // - which canvasPath the camera has been initialized for; a reload of the SAME path must not
  //   re-set the viewport (see the reload effect below)
  const loadedPathRef = useRef<string | null>(null);

  // - sync when canvas reloads from host; restore focus after fitView settles
  useEffect(() => {
    // - first load of THIS path → allow the camera to be set (restore/fit/focus). A RELOAD of the
    //   same path (agent MCP edit, cell-run output, another window's save) must NOT move the camera:
    //   editing node data never changes the viewpoint. The disk viewport is also stale on a reload —
    //   hotkey nav/zoom (hjkl/z/Z) moves the camera without persisting, so restoring it would snap back.
    const isInitialLoad = loadedPathRef.current !== canvasPath;
    // - DATA-LOSS GUARD: a reload with ZERO nodes while the webview currently HAS nodes is almost
    //   always a torn/partial read of the .canvas mid-write (the file is large and written often),
    //   NOT a real "everything deleted". Reconciling to it collapses canvasRef to just the kept output
    //   cells, and the next save then truncates the file on disk — permanent loss. Ignore it entirely:
    //   don't touch nodes/edges/canvasRef and don't reschedule a save. A genuine clear-all still works
    //   on the FIRST load (isInitialLoad) and via explicit deletes (which go through their own paths).
    if (!isInitialLoad && canvas.nodes.length === 0 && nodesRef.current.length > 0) {
      console.warn(`[skena reload] IGNORED empty reload (have ${nodesRef.current.length} nodes on screen) — treating as a torn read`);
      return;
    }
    // - a file version this view is already past (the same canvas sent twice) brings nothing new. The
    //   version this view is at, with nodes its copy of the host's canvas does not have, is the answer to
    //   a save the host could not apply because that copy was wrong: it is taken as a new version is, so
    //   the copy is put right and this view's changes go out again.
    if (!isInitialLoad && canvasVersion !== undefined && baseVersionRef.current !== undefined && canvasVersion <= baseVersionRef.current
      && (canvasVersion < baseVersionRef.current || sameNodes(hostBaseRef.current, canvas))) return;
    loadedPathRef.current = canvasPath;
    const labeled = ensureLabels(canvas.nodes);
    // - TEMP INSTRUMENT (agent-run node-shift): log any node whose incoming DISK position differs from
    //   its current ON-SCREEN position on a reload. Remove once diagnosed.
    if (!isInitialLoad) {
      const screenById = new Map(nodesRef.current.map(n => [n.id, n.position]));
      const shifts = labeled
        .map(cn => {
          const s = screenById.get(cn.id);
          return s ? { id: cn.id, sx: s.x, sy: s.y, dx: cn.x, dy: cn.y } : null;
        })
        .filter((r): r is NonNullable<typeof r> => !!r && (Math.abs(r.dx - r.sx) > 0.5 || Math.abs(r.dy - r.sy) > 0.5));
      console.warn(
        `[skena reload] nodes=${labeled.length} shifted=${shifts.length}`,
        shifts.map(r => `${r.id}: screen(${Math.round(r.sx)},${Math.round(r.sy)})→disk(${r.dx},${r.dy}) Δ(${Math.round(r.dx - r.sx)},${Math.round(r.dy - r.sy)})`),
      );
    }
    // - TEMP INSTRUMENT (output identity): per code node, its outputNodeId + whether it resolves on
    //   disk; + list of output cells. Catches the "re-run doesn't replace previous output" desync.
    {
      const idset = new Set(labeled.map(n => n.id));
      const cells = labeled.filter(n => n.type === 'cell').map(n => n.id);
      const report = labeled
        .filter(n => n.type === 'code')
        .map(cn => {
          const oid = (cn as { outputNodeId?: string }).outputNodeId;
          const state = oid ? (idset.has(oid) ? 'ok' : 'MISSING') : 'none';
          return `${cn.id}→${oid ?? '∅'}[${state}]`;
        });
      console.warn(`[skena outputs] cells=${cells.length}(${cells.join(',')}) code: ${report.join(' | ')}`);
    }
    // - this view's own changes since the file version it last had (unsaved, or saved but answered by
    //   this reload) are merged into the new file content, not dropped; where the file changed the same
    //   thing, the file wins. A first load has no changes of its own: a pending save was another file's.
    const theirs: CanvasData = { ...canvas, nodes: labeled };
    const prevBase = baseRef.current;
    const { canvas: merged, kept } = isInitialLoad
      ? { canvas: theirs, kept: false }
      : merge3(prevBase, canvasRef.current, theirs);
    baseRef.current = theirs;
    hostBaseRef.current = canvas;
    baseVersionRef.current = canvasVersion;
    canvasRef.current = merged;
    // - undo restores what the user had before a step, not what the file held before another writer's change
    if (!isInitialLoad) {
      undoStackRef.current = rebaseHistory(undoStackRef.current, prevBase, theirs);
      redoStackRef.current = rebaseHistory(redoStackRef.current, prevBase, theirs);
    }
    // - reconcile (not replace) so unchanged nodes keep their exact object ref → no flicker re-render
    setNodes(prev => reconcileFlowNodes(prev, toFlowNodes(merged.nodes)));
    setEdges(toFlowEdges(merged.edges, merged.nodes));
    // - what is left of this view's changes still has to reach the file, based on the new version
    if (kept) scheduleSave();
    else if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null; }

    // - restore saved viewport ONLY on the first load of this path (defaultViewport only fires on
    //   mount). On a reload keep the user's current camera — never snap to the stale disk viewport.
    if (isInitialLoad && canvas.viewport) {
      const zoom = Math.min(MAX_ZOOM, Math.max(canvas.viewport.zoom, MIN_ZOOM));
      // - React Flow applies a restored viewport verbatim (translateExtent only bounds interactive
      //   panning), so it goes through clampCam like every other camera write
      const cRestore = clampCam(canvas.viewport.x, canvas.viewport.y, zoom);
      rfRef.current.setViewport({ x: cRestore.x, y: cRestore.y, zoom }, { duration: 0 });
    }

    // - fitView / focus: defer so the layout pass is done before we query positions
    const t = setTimeout(() => {
      if (isInitialLoad && !canvas.viewport) {
        // - first open, no saved viewport → fit so the canvas isn't off-screen
        void fitClamped();
      } else if (isInitialLoad && nodesRef.current.length > 0) {
        // - a saved viewport can point at empty space (content deleted or moved since it was written),
        //   which opens the canvas on a blank screen. If it frames no node at all, fit instead.
        const { x, y, zoom } = rfRef.current.getViewport();
        const w = wrapperRef.current?.clientWidth ?? 0;
        const h = wrapperRef.current?.clientHeight ?? 0;
        const anyVisible = nodesRef.current.some(n => {
          const sx = n.position.x * zoom + x;
          const sy = (n.position.y + nodeShift(n.id)) * zoom + y;
          const sw = Number(n.width ?? n.style?.width ?? 0) * zoom;
          const sh = Number(n.height ?? n.style?.height ?? 0) * zoom;
          return sx + sw > 0 && sx < w && sy + sh > 0 && sy < h;
        });
        if (!anyVisible) void fitClamped();
      }
      // - a cross-canvas reference opened this canvas → jump to and center its target, overriding
      // - the usual last-focus restore (which would otherwise clobber the jump on first open)
      const cross = pendingCrossFocusRef.current;
      if (cross && nodesRef.current.some(n => n.id === cross)) {
        pendingCrossFocusRef.current = null;
        revealAndFocus(cross, { forceCenter: true });
        return;
      }
      const crossLane = pendingCrossLaneRef.current;
      if (crossLane && derivedLanesRef.current.some(l => l.id === crossLane)) {
        pendingCrossLaneRef.current = null;
        revealLaneTopRef.current(crossLane);
        return;
      }
      // - a reload keeps the node that is selected now; the stored id is for when none is (a first
      //   load, a selected node the reload removed)
      const current = nodesRef.current.find(n => n.selected && !hiddenByFoldRef.current.has(n.id))?.id;
      const stored  = lastFocusedNodeId.get(canvasPath);
      const exists  = stored && nodesRef.current.some(n => n.id === stored) && !hiddenByFoldRef.current.has(stored);
      const focusId = current ?? (exists ? stored : pickViewportNode());
      if (focusId) {
        // - on any RELOAD (or when a viewport is saved) reselect WITHOUT moving the camera, so an
        //   external reload (agent edit, cell-run output write) doesn't pan / steal focus. Skip when
        //   the target is ALREADY selected — else every output-write reload re-focuses it and the
        //   ring visibly blinks. Only the very first open with no saved viewport may pan to focus.
        if (canvas.viewport || !isInitialLoad) {
          const already = nodesRef.current.find(n => n.id === focusId)?.selected === true;
          if (!already) {
            setNodes(nds => nds.map(n => ({ ...n, selected: n.id === focusId })));
            window.dispatchEvent(new CustomEvent('skena:focusNode', { detail: { id: focusId } }));
          }
        } else {
          focusNodeById(focusId);
        }
      }
    }, 80);
    return () => clearTimeout(t);
  // - focusNodeById / revealAndFocus / pickViewportNode / fitClamped are stable useCallbacks; declared below
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvas, canvasPath, setNodes, setEdges, nodeShift]);


  // - lanes live in canvas metadata; the webview owns fold/create/delete and the host merges them back
  const [lanes, setLanes] = useState<SectionLane[]>(canvas.metadata?.sections ?? []);
  // - after the reload effect above has merged the reload into canvasRef
  useEffect(() => { setLanes(canvasRef.current.metadata?.sections ?? []); }, [canvas]);
  const lanesRef = useRef<SectionLane[]>(lanes);
  useEffect(() => { lanesRef.current = lanes; }, [lanes]);

  // - kernels without a node, also in canvas metadata; created and removed by the host, mirrored here
  //   so the webview's own save carries them
  const [kernels, setKernels] = useState<KernelRecord[]>(canvas.metadata?.kernels ?? []);
  useEffect(() => { setKernels(canvasRef.current.metadata?.kernels ?? []); }, [canvas]);
  const kernelsRef = useRef<KernelRecord[]>(kernels);
  useEffect(() => { kernelsRef.current = kernels; }, [kernels]);

  // - snapshot current state BEFORE a mutation so it can be undone. The lanes come from the canvasRef
  //   mirror, which `commitLanes` writes in the same tick as the change; `lanesRef` only catches up on
  //   the next render, so a snapshot taken from it would carry a lane array missing that change.
  const pushHistory = useCallback(() => {
    undoStackRef.current = [
      ...undoStackRef.current.slice(-(MAX_HISTORY - 1)),
      historySnapshot(),
    ];
    redoStackRef.current = []; // - new action clears redo
  }, []); // - canvasRef is a ref, always current
  // - every viewport write goes through here; the rule itself lives in bounds.ts and is tested there
  const clampCam = useCallback((x: number, y: number, zoom: number) => clampCameraToOrigin(x, y, zoom), []);
  // - assigned once confirmDeleteViaHost exists (declared further down); see handleDeleteLane
  const confirmLaneDeleteRef = useRef<((ids: string[], reason: string) => Promise<boolean>) | null>(null);

  // - derived every render from the LIVE node array, so dragging a node moves its lane on the same
  //   frame. Nothing about a lane is stored except its y.
  const derivedLanes = useMemo(() => deriveLanes(nodes.map(flowGeom), lanes), [nodes, lanes]);

  // - fold is derived, never a one-shot mutation, so it survives a reload: the fold list IS the set
  //   of hidden ids, so a node dropped into a folded lane after the fold stays visible
  const hiddenByFold = useMemo(() => {
    const ids = new Set<string>();
    for (const l of lanes) for (const id of l.folded ?? []) ids.add(id);
    return ids;
  }, [lanes]);
  // - a folded band is drawn at least BAND_MIN_PX tall on screen (displayOffset.ts): below a zoom it is
  //   drawn taller and everything below it lower; stored positions stay as they are. The zoom's step is
  //   read from React Flow's store in the same render as its transform, so a step change and the camera
  //   land in the same frame (a useState set from a store listener lands one frame later).
  const flowStore = useStoreApi();
  const foldStep = useSyncExternalStore(flowStore.subscribe, () => bandStep(flowStore.getState().transform[2]));
  const laneDisp = useMemo(() => laneDisplay(derivedLanes, foldStep), [derivedLanes, foldStep]);
  const shownLanes = useMemo(() => drawnLanes(derivedLanes, laneDisp), [derivedLanes, laneDisp]);
  // - node id → index of its lane (a pinned member: the lane that pins it)
  const laneIdxOf = useMemo(() => {
    const m = new Map<string, number>();
    derivedLanes.forEach((l, i) => { for (const id of l.memberIds) m.set(id, i); });
    return m;
  }, [derivedLanes]);
  // - section id → a code cell of it that is running, for the rail's jump; the same object while that does not change
  const runningKey = nodes
    .filter(n => n.type === 'code' && (n.data as { lastStatus?: string }).lastStatus === 'running')
    .map(n => `${derivedLanes[laneIdxOf.get(n.id) ?? -1]?.id ?? ''}\u0000${n.id}`)
    .join('\u0001');
  const runningCells = useMemo(() => {
    const m = new Map<string, string>();
    for (const pair of runningKey ? runningKey.split('\u0001') : []) {
      const [laneId, cellId] = pair.split('\u0000');
      if (laneId && !m.has(laneId)) m.set(laneId, cellId);
    }
    return m as ReadonlyMap<string, string>;
  }, [runningKey]);
  const runningCellsRef = useRef(runningCells);
  runningCellsRef.current = runningCells;
  // - one drawn copy per stored node object, so a drag frame or a selection change hands React Flow new
  //   objects only for the nodes that changed
  const drawnCopies = useRef(new WeakMap<Node, Node>());
  const rfNodes = useMemo(() => nodes.map(n => {
    const hid = hiddenByFold.has(n.id);
    // - a hidden node is not drawn: leaving it where it is stored spares its wrapper a render per step
    const shift = hid ? 0 : laneDisp[laneIdxOf.get(n.id) ?? 0]?.shift ?? 0;
    if (!hid && shift === 0) return n;
    const was = drawnCopies.current.get(n);
    if (was && !!was.hidden === hid && was.position.y === n.position.y + shift) return was;
    const out = { ...n, ...(hid ? { hidden: true } : {}), position: shift ? { x: n.position.x, y: n.position.y + shift } : n.position };
    drawnCopies.current.set(n, out);
    return out;
  }), [nodes, hiddenByFold, laneDisp, laneIdxOf]);
  // - the keydown handler is registered once, so the section keys read both through a ref
  const derivedLanesRef = useRef(derivedLanes);
  useEffect(() => { derivedLanesRef.current = derivedLanes; });
  const hiddenByFoldRef = useRef(hiddenByFold);
  useEffect(() => { hiddenByFoldRef.current = hiddenByFold; });
  useEffect(() => { drawRef.current = { lanes: derivedLanes, idx: laneIdxOf }; });

  // - a folded section picked as the focus in place of a node (Ctrl+D / Ctrl+U onto it, or a fold that
  //   left no open section): its band and rail segment are highlighted and the keys act on it. The ref
  //   is written with the state so a key right after sees it.
  const [selectedBand, setSelectedBandState] = useState<string | null>(null);
  const selectedBandRef = useRef<string | null>(null);
  const setSelectedBand = useCallback((id: string | null) => {
    selectedBandRef.current = id;
    setSelectedBandState(id);
  }, []);
  const clearBand = useCallback(() => setSelectedBand(null), [setSelectedBand]);
  // - the band goes once its section is open again or gone
  useEffect(() => {
    const id = selectedBandRef.current;
    if (id !== null && !derivedLanes.some(l => l.id === id && l.folded)) setSelectedBand(null);
  }, [derivedLanes, setSelectedBand]);

  // - the last committed pass, so a drag can hand back the routes it is not recomputing
  const routesRef = useRef<Map<string, RoutedEdge>>(new Map());
  // - one routing pass per section, all of its edges together, so the lanes and the exit slots see
  //   every edge (spec §2). Folded members are left out: React Flow hides them and their edges, and a
  //   hidden node must not reserve a lane. An edge whose ends are in two different sections is not
  //   routed here at all — it stays out of the map and LabeledEdge falls back to the old router.
  // - the last pass and what it was made from: a change the router does not read (a focus move makes a new
  //   nodes array) keeps the routes, and the same map, so no edge re-renders for it
  useLayoutEffect(() => { timingMark('commit'); }, [nodes]);
  const routeCacheRef = useRef<{ key: string; routes: Map<string, RoutedEdge> } | null>(null);
  // - one of two constants: a turn of the mosaic flag changes it, and with it the memo's dependencies and cache key
  const routeMetric = routeMetricOf(canvasRef.current);
  const edgeRoutes = useMemo(() => {
    // - a drag moves nodes every frame; the pass is ~7 ms for 22 edges, far too much to pay per frame.
    //   The drop is a position change of its own, so the routes catch up one frame after the gesture.
    if (draggingRef.current) return routesRef.current;
    const key = [
      nodes.map(n => { const r = toRouteNode(n); return `${r.id},${r.type},${r.x},${r.y},${r.w},${r.h},${r.outputNodeId ?? ''}`; }).join(';'),
      edges.map(e => `${e.id},${e.source},${e.target},${e.sourceHandle ?? ''},${e.targetHandle ?? ''}`).join(';'),
      derivedLanes.map(l => l.memberIds.join(',')).join(';'),
      [...hiddenByFold].join(','),
      `${routeMetric.half},${routeMetric.laneStep},${routeMetric.laneCount}`,
    ].join('|');
    if (routeCacheRef.current?.key === key) return routeCacheRef.current.routes;
    const next = new Map<string, RoutedEdge>();
    for (const lane of derivedLanes) {
      const member = new Set(lane.memberIds);
      const routeNodes = nodes.filter(n => member.has(n.id) && !hiddenByFold.has(n.id));
      if (routeNodes.length === 0) continue;
      const ids = new Set(routeNodes.map(n => n.id));
      const sectionEdges: RouteEdge[] = edges
        .filter(e => ids.has(e.source) && ids.has(e.target))
        .map(e => ({
          id: e.id, source: e.source, target: e.target,
          sourceSide: sideOfHandle(e.sourceHandle), targetSide: sideOfHandle(e.targetHandle),
        }));
      if (sectionEdges.length === 0) continue;
      for (const r of routeSection(routeNodes.map(toRouteNode), sectionEdges, {}, routeMetric)) next.set(r.id, r);
    }
    routeCacheRef.current = { key, routes: next };
    return next;
  }, [nodes, edges, derivedLanes, hiddenByFold, routeMetric]);
  useEffect(() => { routesRef.current = edgeRoutes; });
  // - the routes as drawn: every point moved by its section's shift (a route never leaves its section).
  //   The same map while the routes and the shifts are the same, as for the routes above
  const drawnCacheRef = useRef<{ routes: Map<string, RoutedEdge>; key: string; drawn: Map<string, RoutedEdge> } | null>(null);
  const drawnRoutes = useMemo(() => {
    if (laneDisp.every(d => d.shift === 0)) return edgeRoutes;
    const key = laneDisp.map(d => d.shift).join(',') + '|' + [...laneIdxOf].map(([id, i]) => `${id}:${i}`).join(',');
    const cached = drawnCacheRef.current;
    if (cached && cached.routes === edgeRoutes && cached.key === key) return cached.drawn;
    const sourceOf = new Map(edges.map(e => [e.id, e.source]));
    const out = new Map<string, RoutedEdge>();
    for (const [id, r] of edgeRoutes) {
      const shift = laneDisp[laneIdxOf.get(sourceOf.get(id) ?? '') ?? 0]?.shift ?? 0;
      out.set(id, shift === 0 ? r : { ...r, points: r.points.map(([x, y]) => [x, y + shift] as [number, number]) });
    }
    drawnCacheRef.current = { routes: edgeRoutes, key, drawn: out };
    return out;
  }, [edgeRoutes, laneDisp, laneIdxOf, edges]);
  // - for the looking glass, which opens from the key handler
  const drawnRoutesRef = useRef(drawnRoutes);
  drawnRoutesRef.current = drawnRoutes;

  // - persist a lane edit: update local state, mirror into canvasRef, schedule the save
  const commitLanes = useCallback((next: SectionLane[]) => {
    const sorted = sortLanes(next);
    setLanes(sorted);
    canvasRef.current = {
      ...canvasRef.current,
      metadata: { ...canvasRef.current.metadata, sections: sorted },
    };
    scheduleSave();
  }, [scheduleSave]);

  // - persist a kernel-record edit: update local state, mirror into canvasRef, schedule the save
  const commitKernels = useCallback((next: KernelRecord[]) => {
    setKernels(next);
    canvasRef.current = {
      ...canvasRef.current,
      metadata: { ...canvasRef.current.metadata, kernels: next },
    };
    scheduleSave();
  }, [scheduleSave]);

  // - move nodes by a fit's shifts, in the flow and in the canvas mirror
  const shiftNodes = useCallback((nodeShifts: Record<string, number>) => {
    setNodes(nds => nds.map(n => (nodeShifts[n.id] ? { ...n, position: { x: n.position.x, y: n.position.y + nodeShifts[n.id] } } : n)));
    canvasRef.current = {
      ...canvasRef.current,
      nodes: canvasRef.current.nodes.map(n => (nodeShifts[n.id] ? { ...n, y: n.y + nodeShifts[n.id] } : n)),
    };
  }, [setNodes]);

  // - fit every section to its content: the shifts may be up or down. No history entry of its own —
  //   the action that changed the geometry pushed one. The lanes come from the canvasRef mirror,
  //   which `commitLanes` writes in the same tick as the change; `lanesRef` only catches up on the
  //   next render, so rebuilding from it would write back a lane array missing that change (an
  //   output just pinned to a folded section would lose its pin).
  const applyFit = useCallback((g: LaneGrowth) => {
    shiftNodes(g.nodeShifts);
    commitLanes((canvasRef.current.metadata?.sections ?? []).map(l => (g.laneShifts[l.id] ? { ...l, y: l.y + g.laneShifts[l.id] } : l)));
  }, [shiftNodes, commitLanes]);
  useLaneFit(nodes, lanes, draggingRef, fromHistoryRef, applyFit, laneMetricOf(canvasRef.current));

  // - one section's nodes as the layout engine sees them, nodes AND lanes read from canvasRef and not
  //   from the React state: an action mirrors into canvasRef synchronously, while `nodes` / `lanes`
  //   only catch up on the next render, so a node just added or a lane just committed (the first-node
  //   seed, an output just pinned to a folded section) would be missing.
  const engineNodesOf = useCallback((anchor: { nodeId?: string; sectionId?: string }, extraIds?: string[]): EngineNode[] | null =>
    sectionEngineNodes(canvasRef.current.nodes, canvasRef.current.metadata?.sections ?? [], anchor, extraIds),
  []); // - canvasRef is a ref, always current

  /**
   * The slot right of `anchor` (H: left of it) a new node goes into, at row `y`. Beside a code cell in a
   * section: the slot past its output column (forkOf), as the keys that add a cell beside a code cell take;
   * one gap right of the cell is where its output goes, and a node put there makes every later `o` under it
   * land below that column's outputs. Beside anything else: one gap beside it (directionSlot).
   */
  const besideSlot = useCallback((anchor: Node, side: 'L' | 'H', anchorW: number, w: number, h: number, y: number = anchor.position.y): { x: number; y: number } | null => {
    if (isMosaic(canvasRef.current)) {
      const around = engineNodesOf({ nodeId: anchor.id });
      const slot = around && mosaicSlot(around, anchor.id, side);
      // - a batch (a multi-file drop, a paste) gives each node a y further down: later nodes go after earlier ones
      return slot && { x: slot.x, y: slot.y + (y - anchor.position.y) };
    }
    const section = anchor.type === 'code' ? engineNodesOf({ nodeId: anchor.id }) : null;
    const fork = section && forkOf(section, anchor.id, side === 'L' ? 'right' : 'left', w);
    if (fork) return { x: fork.x, y: fork.y + (y - anchor.position.y) };
    return directionSlot(side, { x: anchor.position.x, y, w: anchorW }, w, h);
  }, [engineNodesOf]);

  // - move/resize nodes by an engine patch, in the flow and in the canvas mirror. No history entry of
  //   its own: the action that caused the layout pushed one (Reflow pushes through `beforeApply`).
  const applyPatches = useCallback((p: Patches) => {
    setNodes(nds => nds.map(n => {
      const q = p[n.id];
      if (!q) return n;
      // - only the mosaic engine sends a size: it snaps every node to whole cells
      return q.w !== undefined && q.h !== undefined
        ? { ...n, position: { x: q.x, y: q.y }, width: q.w, height: q.h, style: { ...n.style, width: q.w, height: q.h } }
        : { ...n, position: { x: q.x, y: q.y } };
    }));
    canvasRef.current = { ...canvasRef.current, nodes: applyPatchesToCanvas(canvasRef.current.nodes, p) };
  }, [setNodes]);

  /**
   * The single entry point to the layout engine: lay out the section holding `anchor.nodeId` (or the
   * section `anchor.sectionId`), apply what moved and save. `reflow` packs the whole section instead
   * of the touched column; `beforeApply` runs only when something actually moves.
   *
   * The fit runs here, with the section's membership as it stood before the pack: a cell the pack
   * pushed past the section's bottom edge grows that section and moves the ones below, instead of
   * dropping into the section below and overlapping what is there. `useLaneFit`'s own pass then
   * finds nothing left to move.
   *
   * `extraIds` are nodes the action just created from `anchor.nodeId`: they join its section and the
   * fit runs even when the engine moved nothing, which is what grows the section under a new node
   * placed past its bottom edge rather than leaving it to the section below.
   */
  const runEngine = useCallback((anchor: { nodeId?: string; sectionId?: string }, opts: LayoutOpts & { reflow?: boolean; beforeApply?: () => void; extraIds?: string[] } = {}) => {
    const engineNodes = engineNodesOf(anchor, opts.extraIds);
    if (!engineNodes) return;
    // - a section too dense for the bump walk to clear leaves overlaps behind: say so, as the MCP
    //   replies do, rather than leaving the user to find them
    const report: { capped?: boolean } = {};
    // - the cells a sequence edge holds on another cell's row, and the nodes hanging below another
    //   node (§3.5), read off the live edges; the latter as they stood before a drag
    const riders = ridersOf(engineNodes, canvasRef.current.edges);
    const hanging = hangingBelow(engineNodes, canvasRef.current.edges, opts.draggedFrom);
    const tEngine = performance.now();
    const mosaic = isMosaic(canvasRef.current);
    const patches = opts.reflow ? reflowSection(engineNodes, { riders, mosaic }) : layoutSection(engineNodes, { ...opts, riders, hanging, report, mosaic });
    if (timingOn()) {
      const byId = new Map(engineNodes.map(n => [n.id, n]));
      const moves = Object.entries(patches).map(([id, p]) => { const n = byId.get(id); return n ? Math.max(Math.abs(p.x - n.x), Math.abs(p.y - n.y)) : 0; });
      const what = opts.reflow ? 'reflow' : opts.kept ? 'add' : opts.resized ? 'resize' : opts.draggedFrom ? 'move' : opts.columnX !== undefined ? 'close gap' : 'other';
      timingNote(`engine ${what}: ${engineNodes.length} nodes, ${Math.round(performance.now() - tEngine)} ms, moved ${moves.length} (largest ${Math.round(Math.max(0, ...moves))} px)${report.capped ? ', capped' : ''}`);
    }
    if (report.capped) {
      const sectionId = anchor.sectionId ?? deriveLanes(canvasRef.current.nodes, canvasRef.current.metadata?.sections ?? [])
        .find(l => anchor.nodeId !== undefined && l.memberIds.includes(anchor.nodeId))?.id ?? '';
      const now = Date.now();
      if (lastCappedNotice?.sectionId !== sectionId || now - lastCappedNotice.at >= CAPPED_NOTICE_MS) {
        lastCappedNotice = { sectionId, at: now };
        vscodePostMessage({ type: 'notify', text: 'Some nodes could not be laid out without overlapping — use Reflow section' });
      }
    }
    const moved   = Object.keys(patches).length > 0;
    if (!moved && !opts.extraIds?.length) return;
    const own = sectionMembership(canvasRef.current.nodes, canvasRef.current.metadata?.sections ?? [], anchor, opts.extraIds);
    if (moved) { opts.beforeApply?.(); applyPatches(patches); }
    const fit = fitLanes(canvasRef.current.metadata?.sections ?? [], canvasRef.current.nodes, own, laneMetricOf(canvasRef.current));
    if (Object.keys(fit.laneShifts).length) applyFit(fit);
    scheduleSave();
  }, [engineNodesOf, applyPatches, applyFit, scheduleSave]);

  /**
   * The end of a node move — a mouse drop or a keyboard step. The moved nodes are the movers, and
   * the engine runs in the section their NEW y puts them in: a node moved into another section
   * changes section on purpose, so nothing pins it to the one it left.
   * A moved set spanning two sections runs the engine once per section, each with its own movers.
   * `from` = where the moved nodes sat before the move: the nodes hanging below one moved down follow it.
   * No history entry here: the drag start / the key press already pushed one for the whole move.
   */
  const runEngineAfterMove = useCallback((movedIds: Iterable<string>, from: Map<string, { x: number; y: number }>, grabbedId?: string) => {
    const ids = [...movedIds];
    // - a node the user moves lets go of the row it was held on (§3.5), unless its source moved with it:
    //   its holding edges get keepRow false, so the call leaves it where it was put
    const moved = new Set(ids);
    const lets = (e: CanvasEdge) => e.keepRow === true && moved.has(e.toNode) && !moved.has(e.fromNode);
    if (canvasRef.current.edges.some(lets)) {
      canvasRef.current = { ...canvasRef.current, edges: canvasRef.current.edges.map(e => (lets(e) ? { ...e, keepRow: false } : e)) };
    }
    const lanes = deriveLanes(canvasRef.current.nodes, canvasRef.current.metadata?.sections ?? []);
    const groups = groupIdsByLane(lanes, ids);
    for (const moverIds of groups.values()) {
      // - the grabbed node names its own section; the other groups are named by any mover in them
      const grabbed = grabbedId !== undefined && moverIds.includes(grabbedId) ? grabbedId : moverIds[0];
      // - mosaic: a column a node left keeps its top row (mosaicSection reads draggedFrom); a node that came
      //   from another section must not count, its old row is in that section
      const lane = lanes.find(l => l.memberIds.includes(grabbed));
      // - an earlier group's run can grow its section and move this one down; its old rows move with it
      const dy = lane ? (canvasRef.current.metadata?.sections?.find(s => s.id === lane.id)?.y ?? lane.y) - lane.y : 0;
      const fromHere = isMosaic(canvasRef.current) && lane
        ? new Map([...from].filter(([, p]) => p.y >= lane.top && p.y < lane.bottom).map(([id, p]) => [id, { x: p.x, y: p.y + dy }]))
        : from;
      runEngine({ nodeId: grabbed }, { moverIds, draggedFrom: fromHere });
    }
    if (!isMosaic(canvasRef.current)) return;
    // - a section a node was dragged out of may have lost its first column, which must sit at x 0.
    //   `lanes` still holds the section rows from before the loop, so a moved node's old y says which
    //   section it left; lay that section out again, with no movers, unless a group above already did
    const targetIds = new Set<string>();
    for (const moverIds of groups.values()) {
      const l = lanes.find(x => x.memberIds.includes(moverIds[0]));
      if (l) targetIds.add(l.id);
    }
    const left = new Set<string>();
    for (const [id, p] of from) {
      if (!moved.has(id)) continue;
      const l = lanes.find(x => p.y >= x.top && p.y < x.bottom);
      if (l && !targetIds.has(l.id)) left.add(l.id);
    }
    for (const sectionId of left) runEngine({ sectionId });
  }, [runEngine]);

  /**
   * Which cells these edges hold on another cell's row (§3.5). Read it with the canvas as it stands
   * — BEFORE an edge or its source goes, since afterwards nothing says the cell was ever held there.
   */
  const anchoredBy = useCallback((changed: CanvasEdge[]): string[] => {
    const held = new Set<string>();
    for (const e of changed) {
      const around = engineNodesOf({ nodeId: e.toNode });
      if (around && ridersOf(around, [e]).has(e.toNode)) held.add(e.toNode);
    }
    return [...held];
  }, [engineNodesOf]);

  // - and the run that follows the edge change: each cell moves onto its source's row, or packs up
  //   the column the edge was holding it out of
  const runEngineForCells = useCallback((ids: string[]) => {
    for (const id of ids) runEngine({ nodeId: id }, { moverIds: [id] });
  }, [runEngine]);

  /**
   * `edge` with the `keepRow` a new edge gets (§3.5): true only where holding its target on the
   * source's row moves nothing, so connecting two nodes never moves one. `edges` = the canvas's edges
   * once this one is in. `section` names the section to read when the target is a node just created
   * from another one; by default it is the target's own.
   */
  const withKeepRow = useCallback((edge: CanvasEdge, edges: CanvasEdge[], section?: { nodeId: string; extraIds: string[] }): CanvasEdge => {
    const nodes = engineNodesOf({ nodeId: section?.nodeId ?? edge.toNode }, section?.extraIds) ?? toEngineNodes(canvasRef.current.nodes);
    return { ...edge, keepRow: keepRowOf(nodes, edges, edge, isMosaic(canvasRef.current)) };
  }, [engineNodesOf]);

  // - a delete leaves a hole nothing moved into: read, BEFORE the removal, which column of which
  //   section each doomed cell sat in so the engine can close it after
  const columnsOfDeleted = useCallback((deletedIds: Set<string>) =>
    columnsOfDeletedIn(canvasRef.current.nodes, canvasRef.current.metadata?.sections ?? [], deletedIds),
  []); // - canvasRef is a ref, always current

  // - node id → the section it sits in, read BEFORE the removal: afterwards the deleted node has no
  //   section of its own left to compare the survivors against
  const sectionOfNodes = useCallback((): Map<string, string> => {
    const byId = new Map<string, string>();
    for (const l of deriveLanes(canvasRef.current.nodes, canvasRef.current.metadata?.sections ?? [])) {
      for (const id of l.memberIds) byId.set(id, l.id);
    }
    return byId;
  }, []);

  // - who takes the focus once `deleted` is gone. Kernel badges are not candidates, and a folded
  //   node is passed over: the focus must stay somewhere the user can see it.
  const nextFocusAfterDelete = useCallback((deleted: Node[], sectionOf: Map<string, string>): string | null => {
    if (deleted.length === 0) return null;
    const geom = (n: Node) => ({
      x: n.position.x, y: n.position.y,
      w: Number(n.style?.width ?? 200), h: Number(n.style?.height ?? 150),
    });
    // - a multi-select delete leaves one hole: the box around everything that went
    const boxes = deleted.map(geom);
    const x1 = Math.min(...boxes.map(b => b.x));
    const y1 = Math.min(...boxes.map(b => b.y));
    const x2 = Math.max(...boxes.map(b => b.x + b.w));
    const y2 = Math.max(...boxes.map(b => b.y + b.h));
    const deletedIds = new Set(deleted.map(n => n.id));
    const next = focusAfterDelete(
      // - a multi-section delete picks the first deleted node's section
      { x: x1, y: y1, w: x2 - x1, h: y2 - y1, sectionId: sectionOf.get(deleted[0].id) },
      nodesRef.current
        // - kernel badges are excluded here (never a focus candidate) but not from `deleted` above,
        //   so a deleted kernel badge still widens the box the next focus is picked near
        .filter(n => !deletedIds.has(n.id) && n.type !== 'kernel')
        .map(n => ({ id: n.id, ...geom(n), hidden: hiddenByFoldRef.current.has(n.id), sectionId: sectionOf.get(n.id) })),
    );
    if (timingOn()) {
      const label = (n: Node | undefined) => ((n?.data as { nodeLabel?: string } | undefined)?.nodeLabel ?? n?.id ?? '-');
      timingNote(`delete ${deleted.map(label).join(',')} -> focus ${next ? label(nodesRef.current.find(n => n.id === next)) : '-'}`);
    }
    return next;
  }, []); // - nodesRef / hiddenByFoldRef are refs, always current

  // - a deleted node must not stay in a fold list: it would pin a lane to an id that no longer exists
  const pruneFolded = useCallback((ids: Set<string>) => {
    const next = pruneFoldedIds(lanesRef.current, ids);
    if (next !== lanesRef.current) commitLanes(next);
  }, [commitLanes]);

  const handleFoldLane = useCallback((id: string) => {
    const target = derivedLanes.find(l => l.id === id);
    if (!target) return;
    if (target.folded) {
      // - unfold grows the range back in the SAME commit that drops the list: if the list were dropped
      //   first, the lane below would adopt the members sitting past its top edge
      const u = unfoldLane(lanes, nodes.map(flowGeom), id, laneMetricOf(canvasRef.current));
      pushHistory();
      shiftNodes(u.nodeShifts);
      commitLanes(u.lanes);
      return;
    }
    pushHistory();
    // - fold lists the members: they are hidden and pinned here, and the fit hook collapses the
    //   range, moving everything below up
    const newLanes = lanes.map(l => (l.id === id ? { ...l, folded: target.memberIds } : l));
    commitLanes(newLanes);
    // - a hidden node must not stay selected: keyboard nav would then start from a node nobody sees
    setNodes(nds => nds.map(n => (target.memberIds.includes(n.id) ? { ...n, selected: false } : n)));
    // - folding the last open section leaves every lane one grid tall at the top: pan so the canvas
    //   origin sits at the viewport's top-left, same zoom, instead of leaving the camera on empty space
    if (allFolded(newLanes) && rfRef.current) {
      const zoom = rfRef.current.getViewport().zoom;
      const c = clampCam(0, 0, zoom);
      rfRef.current.setViewport({ x: c.x, y: c.y, zoom }, { duration: CAMERA_MS });
    }
  }, [derivedLanes, lanes, nodes, commitLanes, pushHistory, shiftNodes, setNodes, clampCam]);
  // - Shift+( / Shift+) call the rail's own fold action; the ref keeps the keydown handler stable
  const foldLaneRef = useRef(handleFoldLane);
  useEffect(() => { foldLaneRef.current = handleFoldLane; });

  // - a new lane is APPENDED below the last one, past its content: sections are an append-only stack,
  //   so creating one is the next step in the notebook and never renumbers what already exists. The
  //   camera then pans to it, otherwise a lane created off-screen looks like nothing happened.
  useEffect(() => {
    const handler = () => {
      if (!rfRef.current) return;
      const last = derivedLanes[derivedLanes.length - 1];
      // - the new lane starts where the last one's fitted range ends (its content, or the minimum)
      const visible = last ? nodes.filter(n => last.memberIds.includes(n.id) && !(last.folded ?? []).includes(n.id)).map(flowGeom) : [];
      const flowY = last ? snapGrid(last.top + sectionTargetHeight(last, visible, laneMetricOf(canvasRef.current))) : 0;
      const now = Date.now();
      // - the shared insert snaps the y, refuses one a lane already sits on and keeps the id unique
      //   against a lane seeded in the same millisecond; same reference = nothing was added
      const next = insertLaneAt(lanesRef.current, flowY, now, undefined, laneMetricOf(canvasRef.current).step);
      if (next === lanesRef.current) return;
      pushHistory();
      commitLanes(next);
      const { x, zoom } = rfRef.current.getViewport();
      const c = clampCam(x, -drawnY(flowY) * zoom, zoom);
      rfRef.current.setViewport({ x: c.x, y: c.y, zoom }, { duration: CAMERA_MS });
    };
    window.addEventListener('skena:newSection', handler);
    return () => window.removeEventListener('skena:newSection', handler);
  }, [lanes, derivedLanes, nodes, commitLanes, pushHistory, drawnY]);

  // - "Skena: Mosaic layout for this canvas": on converts the canvas once, off clears the flag and leaves
  //   every node where it is; either way one undo step
  useEffect(() => {
    const handler = () => {
      pushHistory();
      const cur = canvasRef.current;
      const next: CanvasData = isMosaic(cur) ? { ...cur, metadata: { ...cur.metadata, layout: undefined } } : convertToMosaic(cur);
      canvasRef.current = next;
      const byId = new Map(next.nodes.map(n => [n.id, n] as const));
      setNodes(nds => nds.map(n => {
        const c = byId.get(n.id);
        return c ? { ...n, position: { x: c.x, y: c.y }, width: c.width, height: c.height, style: { ...n.style, width: c.width, height: c.height } } : n;
      }));
      setLanes(sortLanes(next.metadata?.sections ?? []));
      scheduleSave();
      vscodePostMessage({ type: 'notify', text: isMosaic(next) ? 'Skena: mosaic layout on — undo restores the old layout' : 'Skena: mosaic layout off' });
    };
    window.addEventListener('skena:toggleMosaic', handler);
    return () => window.removeEventListener('skena:toggleMosaic', handler);
  }, [pushHistory, setNodes, scheduleSave]);

  const handleDeleteLane = useCallback(async (id: string) => {
    const target = derivedLanes.find(l => l.id === id);
    if (!target) return;
    // - this also deletes every node in the lane, so never do it on a single unguarded click
    if (target.memberIds.length > 0) {
      const ok = await confirmLaneDeleteRef.current?.(
        target.memberIds,
        `Delete section ${target.label} and its ${target.memberIds.length} node(s)?`,
      );
      if (!ok) return;
    }
    pushHistory();
    const doomed = new Set(target.memberIds);
    // - a surviving cell an edge held on a deleted cell's row is released and packs up (§3.5)
    const released = anchoredBy(canvasRef.current.edges.filter(e => doomed.has(e.fromNode) || doomed.has(e.toNode)))
      .filter(id => !doomed.has(id));
    setNodes(nds => nds.filter(n => !doomed.has(n.id)));
    setEdges(eds => eds.filter(e => !doomed.has(e.source) && !doomed.has(e.target)));
    canvasRef.current = {
      ...canvasRef.current,
      nodes: canvasRef.current.nodes.filter(n => !doomed.has(n.id)),
      edges: canvasRef.current.edges.filter(e => !doomed.has(e.fromNode) && !doomed.has(e.toNode)),
    };
    commitLanes(parkFirstLaneAtOrigin(pruneFoldedIds(lanes.filter(l => l.id !== id), doomed)));
    runEngineForCells(released);
  }, [derivedLanes, lanes, commitLanes, pushHistory, setNodes, setEdges, anchoredBy, runEngineForCells]);

  const handleRunLane = useCallback((id: string) => {
    vscodePostMessage({ type: 'runSection', sectionId: id });
  }, []);

  const handleStopLane = useCallback((id: string) => {
    vscodePostMessage({ type: 'stopSection', sectionId: id });
  }, []);

  // - the sections whose run the host reports in progress: the rail shows their ■
  const [runningSections, setRunningSections] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    const handler = (e: Event) => {
      const { sectionId, running } = (e as CustomEvent<MsgSectionRun>).detail;
      setRunningSections(prev => {
        if (prev.has(sectionId) === running) return prev;
        const next = new Set(prev);
        if (running) next.add(sectionId); else next.delete(sectionId);
        return next;
      });
    };
    window.addEventListener('skena:sectionRun', handler);
    return () => window.removeEventListener('skena:sectionRun', handler);
  }, []);

  // - the only whole-section move: pack the columns and pairs tight and settle the notes. Its own
  //   history entry, pushed only if the pack actually moves something.
  const handleReflowLane = useCallback((id: string) => {
    runEngine({ sectionId: id }, { reflow: true, beforeApply: pushHistory });
  }, [runEngine, pushHistory]);

  const handleNewSectionClick = useCallback(() => {
    window.dispatchEvent(new CustomEvent('skena:newSection'));
  }, []);

  // - every kernel the rail can bind: the records in metadata first, then the kernel nodes on the canvas
  const railKernels = useMemo<RailKernel[]>(() => [
    ...kernels.map(k => ({
      id: k.id, label: k.displayName ?? 'kernel', name: k.server, colorIndex: k.colorIndex,
      server: k.server, kernelId: k.kernelId, kind: 'record' as const,
    })),
    ...nodes.filter(n => n.type === 'kernel').map(n => {
      const k = n.data as unknown as KernelNode;
      return {
        id: n.id, label: k.nodeLabel ?? 'K?', name: k.displayName ?? 'kernel', colorIndex: k.colorIndex ?? 0,
        server: k.server, kernelId: k.kernelId, kind: 'node' as const,
      };
    }),
  ], [nodes, kernels]);

  const selectedNodeId = useMemo(() => nodes.find(n => n.selected)?.id ?? null, [nodes]);
  // - a node taking the selection by any path (a click, a box select) takes it from the band
  useEffect(() => { if (selectedNodeId !== null) setSelectedBand(null); }, [selectedNodeId, setSelectedBand]);

  const handleBindKernel = useCallback((id: string, kernelId: string | null) => {
    pushHistory();
    // - the explicit undefined key is dropped by JSON.stringify, so an unbound lane saves no field
    commitLanes(lanes.map(l => (l.id === id ? { ...l, kernelId: kernelId ?? undefined } : l)));
    // - the run that asked for this picker waits for the save that carries the binding
    const p = pendingRunRef.current;
    if (p && p.laneId === id && kernelId && p.wait === 'pick') pendingRunRef.current = { ...p, wait: 'save', afterSeq: saveSeqRef.current };
  }, [lanes, commitLanes, pushHistory]);

  // - a cell run with no kernel: open its section's kernel picker; a kernel picked there runs the cell
  useEffect(() => {
    const handler = (e: Event) => {
      const { id, code, upstream } = (e as CustomEvent<{ id: string; code: string; upstream: boolean }>).detail;
      const label = canvasRef.current.nodes.find(n => n.id === id)?.nodeLabel ?? 'this cell';
      const lane = derivedLanesRef.current.find(l => l.memberIds.includes(id));
      if (!lane) {
        pendingRunRef.current = null;
        vscodePostMessage({ type: 'showWarning', text: `Skena: ${label} has no kernel and is not in a section, so there is no section kernel to pick.` });
        return;
      }
      pendingRunRef.current = { cellId: id, code, upstream, laneId: lane.id, wait: 'pick', afterSeq: 0 };
      setKernelPick(p => ({ laneId: lane.id, seq: (p?.seq ?? 0) + 1 }));
    };
    window.addEventListener('skena:needKernel', handler);
    return () => window.removeEventListener('skena:needKernel', handler);
  }, []);

  // - the picker closed with nothing picked: the run is dropped
  const handleKernelPickClosed = useCallback((laneId: string) => {
    const p = pendingRunRef.current;
    if (p && p.laneId === laneId && p.wait === 'pick') pendingRunRef.current = null;
  }, []);

  // - the host wrote the save that binds the section's kernel: run the cell that asked
  useEffect(() => {
    const handler = (e: Event) => {
      const { seq } = (e as CustomEvent<MsgCanvasSaved>).detail;
      const p = pendingRunRef.current;
      if (!p || p.wait !== 'save' || seq <= p.afterSeq) return;
      pendingRunRef.current = null;
      vscodePostMessage({ type: 'runCell', cellNodeId: p.cellId, code: p.code, upstream: p.upstream, sentAt: Date.now() });
    };
    window.addEventListener('skena:canvasSaved', handler);
    return () => window.removeEventListener('skena:canvasSaved', handler);
  }, []);

  const handleRenameLane = useCallback((id: string, title: string) => {
    const t = title.trim();
    pushHistory();
    commitLanes(lanes.map(l => (l.id === id ? { ...l, title: t || undefined } : l)));
  }, [lanes, commitLanes, pushHistory]);

  // - the host picks the server/spec, creates the record, binds the lane and writes the file; the
  //   webview learns the result from kernelAdded
  const handleNewKernel = useCallback((laneId: string) => {
    // - a new kernel from the picker a run opened: the host binds it, then the run goes (kernelAdded below)
    const p = pendingRunRef.current;
    if (p && p.laneId === laneId && p.wait === 'pick') pendingRunRef.current = { ...p, wait: 'added' };
    vscodePostMessage({ type: 'addKernel', forSection: laneId });
  }, []);

  const handleRemoveKernel = useCallback((kernelRef: string) => {
    vscodePostMessage({ type: 'removeKernel', kernelRef });
  }, []);

  const handleKernelActionForLane = useCallback((laneId: string, action: 'start' | 'interrupt' | 'restart' | 'shutdown') => {
    const l = lanesRef.current.find(x => x.id === laneId);
    if (l?.kernelId) vscodePostMessage({ type: 'kernelAction', action, kernelNodeId: l.kernelId });
  }, []);

  // - the host already created the record, bound the lane and wrote the file (self-save suppressed,
  //   so no reload arrives): mirror both here, or the next webview save would drop them. No history
  //   entry — a host write is not undoable from here.
  useEffect(() => {
    const handler = (e: Event) => {
      const { sectionId, kernel } = (e as CustomEvent<MsgKernelAdded>).detail;
      commitKernels([...kernelsRef.current, kernel]);
      commitLanes(lanesRef.current.map(l => (l.id === sectionId ? { ...l, kernelId: kernel.id } : l)));
      // - the host's file already binds it, so the waiting run can go now
      const p = pendingRunRef.current;
      if (p && p.laneId === sectionId && p.wait === 'added') {
        pendingRunRef.current = null;
        vscodePostMessage({ type: 'runCell', cellNodeId: p.cellId, code: p.code, upstream: p.upstream, sentAt: Date.now() });
      }
    };
    window.addEventListener('skena:kernelAdded', handler);
    return () => window.removeEventListener('skena:kernelAdded', handler);
  }, [commitKernels, commitLanes]);

  useEffect(() => {
    const handler = (e: Event) => {
      const { kernelRef, unranCells } = (e as CustomEvent<MsgKernelRemoved>).detail;
      commitKernels(kernelsRef.current.filter(k => k.id !== kernelRef));
      commitLanes(lanesRef.current.map(l => (l.kernelId === kernelRef ? (({ kernelId: _k, ...rest }) => rest)(l) : l)));
      // - the host cleared these under a suppressed write; mirror it or our next save writes 'ok' back
      const unran = new Set(unranCells);
      if (unran.size > 0) {
        setNodes(nds => nds.map(n => (unran.has(n.id) ? { ...n, data: { ...n.data, lastStatus: undefined } } : n)));
        canvasRef.current = {
          ...canvasRef.current,
          nodes: canvasRef.current.nodes.map(n => (unran.has(n.id) ? { ...n, lastStatus: undefined } as CanvasNode : n)),
        };
      }
    };
    window.addEventListener('skena:kernelRemoved', handler);
    return () => window.removeEventListener('skena:kernelRemoved', handler);
  }, [commitKernels, commitLanes, setNodes]);

  // - restore nodes/edges/sections from a history entry
  const applyHistoryState = useCallback((entry: HistoryEntry) => {
    fromHistoryRef.current = true;
    // - a label the file has given another node since this step is not taken back by undoing it
    const nodes = uniqueLabels(entry.nodes, labelsOf(baseRef.current.nodes));
    canvasRef.current = { ...canvasRef.current, nodes, edges: entry.edges, metadata: { ...canvasRef.current.metadata, sections: entry.sections, layout: entry.layout, sectionSpacing: entry.sectionSpacing } };
    setLanes(entry.sections);
    setNodes(toFlowNodes(nodes));
    setEdges(toFlowEdges(entry.edges, nodes));
    scheduleSave();
  }, [setNodes, setEdges, scheduleSave]);

  const undo = useCallback(() => {
    if (undoStackRef.current.length === 0) return;
    const prev = undoStackRef.current[undoStackRef.current.length - 1];
    // - same-tick mirror, see pushHistory
    redoStackRef.current = [
      historySnapshot(),
      ...redoStackRef.current.slice(0, MAX_HISTORY - 1),
    ];
    undoStackRef.current = undoStackRef.current.slice(0, -1);
    applyHistoryState(prev);
  }, [applyHistoryState]);

  const redo = useCallback(() => {
    if (redoStackRef.current.length === 0) return;
    const next = redoStackRef.current[0];
    // - same-tick mirror, see pushHistory
    undoStackRef.current = [
      ...undoStackRef.current.slice(-(MAX_HISTORY - 1)),
      historySnapshot(),
    ];
    redoStackRef.current = redoStackRef.current.slice(1);
    applyHistoryState(next);
  }, [applyHistoryState]);

  // - if labels were missing on load, persist them immediately
  useEffect(() => {
    if (initialNodes !== canvas.nodes) {
      scheduleSave();
    }
  // - run once on mount only; scheduleSave is stable
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onNodeDragStop = useCallback((_: React.MouseEvent, node: Node) => {
    // - a multi-selection drag moves several nodes, but React Flow fires this ONCE with the grabbed
    //   node. Persist the grabbed node AND every other currently-selected node — else the unsaved
    //   ones keep their old disk position and revert on the next reload (e.g. an agent edit).
    //   patchCanvasNode re-applies the display snap (RF reports the RAW drag position for the grabbed
    //   node; the others read their already-snapped display position from nodesRef).
    const rfById = new Map(nodesRef.current.map(n => [n.id, n]));
    // - React Flow's node is where it is drawn
    rfById.set(node.id, { ...node, position: { x: node.position.x, y: storedY(node.position.y) } });
    const moved = new Set<string>([node.id, ...nodesRef.current.filter(n => n.selected).map(n => n.id)]);
    const before = new Map(canvasRef.current.nodes.map(n => [n.id, n]));
    const patched = canvasRef.current.nodes.map(n => {
      const rf = moved.has(n.id) ? rfById.get(n.id) : undefined;
      return rf ? patchCanvasNode(n, rf, nodesRef.current) : n;
    });
    // - an output is part of the cell it belongs to: a dragged code cell carries it by the same
    //   delta, so a drag into another column does not leave the output behind. An output dragged in
    //   the same gesture keeps where the user put it.
    const followers = new Map<string, { x: number; y: number }>();
    for (const n of patched) {
      if (n.type !== 'code' || !n.outputNodeId || !moved.has(n.id) || moved.has(n.outputNodeId)) continue;
      const was = before.get(n.id);
      const out = before.get(n.outputNodeId);
      if (!was || !out) continue;
      const dx = n.x - was.x, dy = n.y - was.y;
      if (dx === 0 && dy === 0) continue;
      const c = clampToOrigin(out.x + dx, out.y + dy);
      followers.set(out.id, { x: Math.round(c.x), y: Math.round(c.y) });
    }
    const updated: CanvasData = {
      ...canvasRef.current,
      nodes: followers.size === 0 ? patched : patched.map(n => {
        const p = followers.get(n.id);
        return p ? { ...n, x: p.x, y: p.y } : n;
      }),
    };
    canvasRef.current = updated;
    if (followers.size > 0) {
      setNodes(nds => nds.map(n => {
        const p = followers.get(n.id);
        return p ? { ...n, position: p } : n;
      }));
    }
    scheduleSave();
    // - the drop may land on another node: the engine clears the overlap, in the section the drop
    //   position falls in
    const all = followers.size === 0 ? moved : new Set([...moved, ...followers.keys()]);
    const from = new Map([...all].flatMap(id => { const was = before.get(id); return was ? [[id, { x: was.x, y: was.y }] as const] : []; }));
    runEngineAfterMove(all, from, node.id);
  }, [scheduleSave, runEngineAfterMove, setNodes, storedY]);

  const onNodeDragStart = useCallback(() => {
    pushHistory();
  }, [pushHistory]);

  const rfInstance = useReactFlow();
  // - node borders, the focus ring and edge widths follow the zoom in CSS, not by re-rendering
  useZoomVar();
  const { screenToFlowPosition } = rfInstance;
  // - keep a ref so the stable navigation useEffect can call setCenter / getViewport
  const rfRef = useRef(rfInstance);
  useEffect(() => { rfRef.current = rfInstance; });
  // - the React Flow pane element: its rect is the usable area for a reveal pan and the origin for
  //   cursor-centred wheel zoom
  const wrapperRef = useRef<HTMLDivElement>(null);

  // - React Flow's fitView bypasses translateExtent (d3 transform, no constrain), so clamp after it lands
  //   the public fitView promise resolves after fitViewport has landed the transform in the store
  //   (d3's transform is synchronous), so the continuation reads the final viewport
  const fitClamped = useCallback(async () => {
    if (rfRef.current.getNodes().length === 0) return;   // - fitView never resolves on an empty canvas; nothing to fit anyway
    await rfRef.current.fitView({ padding: 0.1 });
    let { x, y, zoom } = rfRef.current.getViewport();
    // - fitView framed the nodes as drawn at the zoom it started from; at the zoom it lands on the bands
    //   can be drawn taller. Frame them as drawn at the new zoom, until the zoom's step stops changing.
    const { width, height } = flowStore.getState();
    const shown = nodesRef.current.filter(n => !hiddenByFoldRef.current.has(n.id));
    for (let i = 0; i < 4 && shown.length > 0; i++) {
      const xs: number[] = [], ys: number[] = [];
      for (const n of shown) {
        const g = flowGeom(n);
        const top = g.y + nodeShift(n.id, zoom);
        xs.push(g.x, g.x + g.width); ys.push(top, top + g.height);
      }
      const b = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
      const vp = getViewportForBounds(b, width, height, MIN_ZOOM, MAX_ZOOM, 0.1);
      const same = bandStep(vp.zoom) === bandStep(zoom);
      ({ x, y, zoom } = vp);
      if (same) break;
    }
    const c = clampCam(x, y, zoom);
    rfRef.current.setViewport({ x: c.x, y: c.y, zoom }, { duration: 0 });
  }, [clampCam, flowStore, nodeShift]);

  // - #4: a kernel may only connect to a code cell or a .py file node (block the drag)
  const isValidConnection = useCallback((c: Connection | Edge) => {
    if (c.source === c.target) return false;
    const nodes = rfRef.current.getNodes();
    const s = nodes.find(n => n.id === c.source);
    const t = nodes.find(n => n.id === c.target);
    if (s?.type === 'kernel' && !kernelCanConnect(t)) return false;
    if (t?.type === 'kernel' && !kernelCanConnect(s)) return false;
    return true;
  }, []);

  const onConnect = useCallback((connection: Connection) => {
    pushHistory();
    const newEdge: CanvasEdge = {
      id:       `${connection.source ?? ''}-${connection.target ?? ''}-${Date.now()}`,
      fromNode: connection.source!,
      fromSide: (connection.sourceHandle ?? undefined) as CanvasEdge['fromSide'],
      toNode:   connection.target!,
      toSide:   (connection.targetHandle ?? undefined) as CanvasEdge['toSide'],
      toEnd:    'arrow',
    };
    // - #3: a code node has at most ONE input (edge from a code/kernel into it). Adding a
    // - new one drops the previous input edge(s) — but keeps the chain (outgoing edges stay).
    const typeOf = (id: string) => rfRef.current.getNodes().find(n => n.id === id)?.type;
    let staleIds = new Set<string>();
    if (typeOf(newEdge.toNode) === 'code' && isBindingSourceType(typeOf(newEdge.fromNode))) {
      staleIds = new Set(
        canvasRef.current.edges
          .filter(e => e.toNode === newEdge.toNode && isBindingSourceType(typeOf(e.fromNode)))
          .map(e => e.id),
      );
    }
    // - the input edge this one replaces may have held a node, which packs up once it is gone: read it
    //   while the old edge is still there (§3.5). The new edge itself moves nothing.
    const released = anchoredBy(canvasRef.current.edges.filter(e => staleIds.has(e.id)));
    const kept = canvasRef.current.edges.filter(e => !staleIds.has(e.id));
    const edge = withKeepRow(newEdge, [...kept, newEdge]);
    setEdges(eds => addEdge(toFlowEdge(edge), eds.filter(e => !staleIds.has(e.id))));
    canvasRef.current = { ...canvasRef.current, edges: [...kept, edge] };
    scheduleSave();
    runEngineForCells(released);
  }, [setEdges, scheduleSave, pushHistory, anchoredBy, runEngineForCells, withKeepRow]);

  // - drop connection on node body (not on a specific handle) → connect to nearest side
  const onConnectEnd: OnConnectEnd = useCallback((event, connectionState) => {
    // - valid connections (dropped on a handle) are handled by onConnect above
    if (connectionState.isValid || !connectionState.fromNode) return;

    // - find the node element under the drop position
    const mouseEvent = 'clientX' in event ? event as MouseEvent : (event as TouchEvent).changedTouches[0];
    const el = document.elementFromPoint(mouseEvent.clientX, mouseEvent.clientY);
    const nodeEl = el?.closest<HTMLElement>('[data-id]');
    const targetNodeId = nodeEl?.dataset.id;

    // - dropped on empty canvas → create a new node there and connect to it.
    // - dragging from a kernel node makes a code cell (its natural target); else a text note.
    if (!targetNodeId) {
      const fromSide = (connectionState.fromHandle?.id ?? 'right') as NodeSide;
      const opposite: Record<NodeSide, NodeSide> = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' };
      // - dragging off a kernel OR a code cell makes another code cell (its natural chain); else a text note
      const fromType = connectionState.fromNode.type;
      const makeCode = fromType === 'kernel' || fromType === 'code';
      const nw = makeCode ? NODE_SIZE.code.w : NEW_NODE_W;
      const nh = makeCode ? NODE_SIZE.code.h : NEW_NODE_H;
      const drop = screenToFlowPosition({ x: mouseEvent.clientX, y: mouseEvent.clientY });
      const p = { x: drop.x, y: storedY(drop.y) };
      const nodeId = `${makeCode ? 'code' : 'text'}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const newNode: CanvasNode = makeCode
        ? { id: nodeId, type: 'code', code: '', language: 'python', x: Math.round(p.x), y: Math.round(p.y - nh / 2), width: nw, height: nh }
        : { id: nodeId, type: 'text', text: '', x: Math.round(p.x), y: Math.round(p.y - nh / 2), width: nw, height: nh };
      const newEdge: CanvasEdge = {
        id: `${connectionState.fromNode.id}-${nodeId}-${Date.now()}`,
        fromNode: connectionState.fromNode.id, fromSide,
        toNode: nodeId, toSide: opposite[fromSide], toEnd: 'arrow',
      };
      pushHistory();
      window.dispatchEvent(new CustomEvent('skena:addNodeResult', {
        detail: { type: 'addNodeResult', node: newNode, edge: newEdge, autoEdit: true } satisfies MsgAddNodeResult,
      }));
      return;
    }

    if (targetNodeId === connectionState.fromNode.id) return;

    // - #4: block a kernel connecting to anything but a code cell or .py file (either direction)
    const allNodes = rfRef.current.getNodes();
    const srcNode  = allNodes.find(n => n.id === connectionState.fromNode!.id);
    const tgtNode  = allNodes.find(n => n.id === targetNodeId);
    if (srcNode?.type === 'kernel' && !kernelCanConnect(tgtNode)) return;
    if (tgtNode?.type === 'kernel' && !kernelCanConnect(srcNode)) return;

    // - infer nearest side from drop point relative to node bounding box
    const rect = nodeEl!.getBoundingClientRect();
    const dx = mouseEvent.clientX - (rect.left + rect.width  / 2);
    const dy = mouseEvent.clientY - (rect.top  + rect.height / 2);
    const toSide: CanvasEdge['fromSide'] = Math.abs(dx) > Math.abs(dy)
      ? (dx > 0 ? 'right' : 'left')
      : (dy > 0 ? 'bottom' : 'top');

    const fromSide = (connectionState.fromHandle?.id ?? 'right') as CanvasEdge['fromSide'];

    const newEdge: CanvasEdge = {
      id:       `${connectionState.fromNode.id}-${targetNodeId}-${Date.now()}`,
      fromNode: connectionState.fromNode.id,
      fromSide,
      toNode:   targetNodeId,
      toSide,
      toEnd:    'arrow',
    };
    // - #3: single input for a code target — drop the previous code/kernel → this-code edge
    const typeOf = (id: string) => allNodes.find(n => n.id === id)?.type;
    let staleIds = new Set<string>();
    if (typeOf(newEdge.toNode) === 'code' && isBindingSourceType(typeOf(newEdge.fromNode))) {
      staleIds = new Set(
        canvasRef.current.edges
          .filter(e => e.toNode === newEdge.toNode && isBindingSourceType(typeOf(e.fromNode)))
          .map(e => e.id),
      );
    }
    // - as in onConnect: the replaced input edge may release a node, the new edge moves nothing (§3.5)
    const released = anchoredBy(canvasRef.current.edges.filter(e => staleIds.has(e.id)));
    const kept = canvasRef.current.edges.filter(e => !staleIds.has(e.id));
    const edge = withKeepRow(newEdge, [...kept, newEdge]);
    pushHistory();
    setEdges(eds => addEdge(toFlowEdge(edge), eds.filter(e => !staleIds.has(e.id))));
    canvasRef.current = { ...canvasRef.current, edges: [...kept, edge] };
    scheduleSave();
    runEngineForCells(released);
  }, [setEdges, scheduleSave, pushHistory, screenToFlowPosition, anchoredBy, runEngineForCells, withKeepRow, storedY]);

  const onNodesDelete = useCallback((deleted: Node[]) => {
    pushHistory();
    const deletedIds = new Set(deleted.map(n => n.id));
    // - purge deleted nodes from the space-pinned set
    for (const id of deletedIds) spaceSelectedRef.current.delete(id);
    const holes = columnsOfDeleted(deletedIds);
    const sectionOf = sectionOfNodes();
    // - a surviving cell an edge held on a deleted cell's row is released and packs up (§3.5)
    const released = anchoredBy(canvasRef.current.edges.filter(e => deletedIds.has(e.fromNode) || deletedIds.has(e.toNode)))
      .filter(id => !deletedIds.has(id));
    const updated: CanvasData = {
      ...canvasRef.current,                                                                       // - preserve viewport, metadata, etc.
      nodes: canvasRef.current.nodes.filter(n => !deletedIds.has(n.id)),
      edges: canvasRef.current.edges.filter(e => !deletedIds.has(e.fromNode) && !deletedIds.has(e.toNode)),
    };
    canvasRef.current = updated;
    pruneFolded(deletedIds);

    // - #2: deleting a code cell's OUTPUT node → focus its code node (not the nearest node),
    // - and clear the code node's outputNodeId so a re-run creates a fresh output.
    const ownerCode = nodesRef.current.find(n =>
      n.type === 'code' && !deletedIds.has(n.id) &&
      deletedIds.has((n.data as { outputNodeId?: string } | undefined)?.outputNodeId ?? ''));
    if (ownerCode) {
      const id = ownerCode.id;
      canvasRef.current = {
        ...canvasRef.current,
        nodes: canvasRef.current.nodes.map(n => n.id === id ? { ...n, outputNodeId: undefined } as CanvasNode : n),
      };
      setNodes(nds => nds.map(n => n.id === id ? { ...n, data: { ...n.data, outputNodeId: undefined } } : n));
      scheduleSave();
      for (const h of holes) runEngine({ sectionId: h.sectionId }, { columnX: h.columnX });
      runEngineForCells(released);
      requestAnimationFrame(() => focusNodeById(id));
      return;
    }
    scheduleSave();
    // - the column closes the hole the delete left; nothing else moves
    for (const h of holes) runEngine({ sectionId: h.sectionId }, { columnX: h.columnX });
    runEngineForCells(released);

    // - auto-focus the nearest surviving node so spatial navigation resumes immediately. React Flow hands
    //   over the nodes where they are drawn; the survivors are compared where they are stored.
    const bestId = nextFocusAfterDelete(deleted.map(d => nodesRef.current.find(n => n.id === d.id) ?? d), sectionOf);

    // - defer one frame so React Flow finishes removing the deleted nodes first
    if (bestId) {
      const id = bestId;
      requestAnimationFrame(() => focusNodeById(id));
    }
  // - focusNodeById is a stable useCallback declared below; nodesRef always current
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scheduleSave, pushHistory, pruneFolded, runEngine, columnsOfDeleted, sectionOfNodes, nextFocusAfterDelete, anchoredBy, runEngineForCells]);

  const onEdgesDelete = useCallback((deleted: Edge[]) => {
    pushHistory();
    const deletedIds = new Set(deleted.map(e => e.id));
    // - a cell one of these edges held on its source's row is released and packs up (§3.5)
    const held = anchoredBy(canvasRef.current.edges.filter(e => deletedIds.has(e.id)));
    const updated: CanvasData = {
      ...canvasRef.current,
      edges: canvasRef.current.edges.filter(e => !deletedIds.has(e.id)),
    };
    canvasRef.current = updated;
    scheduleSave();
    runEngineForCells(held);
  }, [scheduleSave, pushHistory, anchoredBy, runEngineForCells]);

  const onNodeDoubleClick = useCallback((_: React.MouseEvent, node: Node) => {
    // - open file in VS Code editor on Cmd+click is handled inside FileNode itself
    // - double-click on text nodes → handled by TextNode component internally
    if (node.type === 'portal') {
      vscodePostMessage({ type: 'openFile', uri: (node.data as { canvas?: string }).canvas ?? '' });
    }
  }, []);

  const onEdgeDoubleClick = useCallback((_: React.MouseEvent, edge: Edge) => {
    window.dispatchEvent(new CustomEvent('skena:editEdgeLabel', { detail: { id: edge.id } }));
  }, []);

  // ─── edge label save ─────────────────────────────────────────────────────────
  // - fired by LabeledEdge when the user commits an inline label edit (Enter / blur)

  useEffect(() => {
    const handler = (e: Event) => {
      const { id: edgeId, label } = (e as CustomEvent<{ id: string; label: string }>).detail;
      pushHistory();
      const updated: CanvasData = {
        ...canvasRef.current,
        edges: canvasRef.current.edges.map(ce =>
          ce.id === edgeId ? { ...ce, label: label || undefined } : ce
        ),
      };
      canvasRef.current = updated;
      setEdges(eds => eds.map(fe =>
        fe.id === edgeId ? { ...fe, label: label || undefined, data: { ...fe.data, label: label || undefined } } : fe
      ));
      scheduleSave();
    };
    window.addEventListener('skena:edgeLabelSave', handler);
    return () => window.removeEventListener('skena:edgeLabelSave', handler);
  }, [setEdges, scheduleSave, pushHistory]);

  // ─── file drop from VS Code Explorer ────────────────────────────────────────

  const onDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  }, []);

  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();

    // - a block from the palette: added at the drop point (the addBlock handler below)
    const block = e.dataTransfer.getData(BLOCK_MIME) as BlockKind;
    if (block) {
      const p = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      window.dispatchEvent(new CustomEvent('skena:addBlock', { detail: { kind: block, at: { x: p.x, y: storedY(p.y) } } }));
      return;
    }

    // - VS Code Explorer puts the full drop in application/vnd.code.uri-list (same \r\n-joined
    // - uri-list format); text/uri-list itself carries only the first entry, a Chromium
    // - workaround VS Code applies on every drag (src/vs/workbench/browser/dnd.ts). Fall back to
    // - text/uri-list for a non-VS-Code drag source.
    const uriList = e.dataTransfer.getData('application/vnd.code.uri-list') || e.dataTransfer.getData('text/uri-list');
    if (!uriList?.trim()) return;

    const uris = uriList
      .split(/\r?\n/)
      .map(u => u.trim())
      .filter(u => u && !u.startsWith('#'));

    if (uris.length === 0) return;

    // - convert screen coords to flow canvas coords
    const drop = screenToFlowPosition({ x: e.clientX, y: e.clientY });
    const position = { x: drop.x, y: storedY(drop.y) };
    const focused  = nodesRef.current.find(n => n.selected);
    vscodePostMessage({ type: 'dropFiles', uris, position, connectTo: focused?.id });
  }, [screenToFlowPosition, storedY]);

  // - listen for resolved nodes coming back from host after drop
  useEffect(() => {
    const handler = (e: Event) => {
      const { nodes: incoming, connectTo } =
        (e as CustomEvent<{ nodes: CanvasNode[]; connectTo?: string }>).detail;
      if (incoming.length === 0) return;
      // - placed as insertPastedNode places a paste: the column slot right of the focused node in a
      //   section, the free-slot search right of it outside one, the drop point with nothing focused.
      //   Several files stack down one column, one gap apart.
      const anchor = connectTo ? nodesRef.current.find(n => n.id === connectTo) : undefined;
      const inSection = anchor && engineNodesOf({ nodeId: anchor.id });
      const cw = Number(anchor?.style?.width ?? 400);
      let dy = 0;
      // - then added one file at a time through the addNodeResult path, as several pasted URLs are:
      //   one engine run per file, so the dropped files stay together and what already sat in the
      //   slot column moves down under them
      incoming.forEach((cn, i) => {
        let pos: { x: number; y: number };
        if (anchor) {
          const rawY = anchor.position.y + dy;
          const slot = inSection && besideSlot(anchor, 'L', cw, cn.width, cn.height, rawY);
          pos = slot ?? findFreePosition(nodesRef.current, anchor.position.x + cw + GRID, rawY, cn.width, cn.height, 1, 0);
        } else {
          pos = clampToOrigin(cn.x, cn.y + dy);
        }
        // - whole rows on a mosaic canvas: a px step under one row can round two files onto one row
        dy += isMosaic(canvasRef.current) ? rowsFor(cn.height) * PITCH_Y : cn.height + GRID;
        const node: CanvasNode = { ...cn, x: pos.x, y: pos.y };
        // - an arrow from the focused node to each new node, as a paste beside it draws
        const edge: CanvasEdge | undefined = anchor
          ? { id: `edge-drop-${Date.now()}-${i}`, fromNode: anchor.id, fromSide: 'right', toNode: cn.id, toSide: 'left', toEnd: 'arrow' }
          : undefined;
        window.dispatchEvent(new CustomEvent('skena:addNodeResult', {
          detail: { type: 'addNodeResult', node, edge, ...(anchor ? { anchorId: anchor.id } : {}) } satisfies MsgAddNodeResult,
        }));
      });
    };
    window.addEventListener('skena:nodesFromDrop', handler);
    return () => window.removeEventListener('skena:nodesFromDrop', handler);
  }, [engineNodesOf, besideSlot]); // - reads refs otherwise; neither changes identity

  // ─── keyboard navigation between nodes (hjkl / arrow keys) ──────────────────

  // - use a ref so the stable keydown handler always sees current nodes
  const nodesRef = useRef(nodes);
  useEffect(() => { nodesRef.current = nodes; });
  const edgesRef = useRef(edges);
  useEffect(() => { edgesRef.current = edges; });

  // ─── shared focus helpers ─────────────────────────────────────────────────

  /**
   * Pan so the node is visible, keeping the zoom: the smallest move that also brings its output cell
   * in when the node+output pair fits at the current zoom. `forceCenter` (a cross-canvas jump)
   * centres the pair instead and zooms out to fit it — the only path here that changes the zoom.
   */
  // - set while a focus reveal moves the camera (CAMERA_MS is 0, so its move start and end come inside the
  //   call): such a move is no gesture, and toggling data-skena-interacting for it restyled the whole canvas
  const revealingRef = useRef(false);
  const asReveal = useCallback((move: () => void) => {
    revealingRef.current = true;
    try { move(); } finally { revealingRef.current = false; }
  }, []);

  const revealNode = useCallback((id: string, forceCenter = false) => {
    // - a node added this tick is in the canvas mirror before it is in the RF array
    const lookup = (nid: string): Node | undefined => {
      const rf = nodesRef.current.find(n => n.id === nid);
      if (rf) return rf;
      const cn = canvasRef.current.nodes.find(n => n.id === nid);
      return cn ? toFlowNode(cn) : undefined;
    };
    const node = lookup(id);
    if (!node) return;
    const nw = (n: Node) => Number(n.style?.width  ?? 200);
    const nh = (n: Node) => Number(n.style?.height ?? 150);
    // - as drawn at the current zoom; `at` = as drawn at another zoom
    const box = (n: Node, at?: number) => {
      const y1 = n.position.y + nodeShift(n.id, at);
      return { x1: n.position.x, y1, x2: n.position.x + nw(n), y2: y1 + nh(n) };
    };
    const nodeBox = box(node);
    const outId = (node.data as { outputNodeId?: string } | undefined)?.outputNodeId;
    const out = outId ? lookup(outId) : undefined;
    const outBox = out ? box(out) : null;
    const pairBox = outBox && {
      x1: Math.min(nodeBox.x1, outBox.x1), y1: Math.min(nodeBox.y1, outBox.y1),
      x2: Math.max(nodeBox.x2, outBox.x2), y2: Math.max(nodeBox.y2, outBox.y2),
    };

    if (!wrapperRef.current) return;   // - before the pane mounts there is nothing to pan into
    const area = paneArea(wrapperRef.current);
    const { x: vx, y: vy, zoom } = rfRef.current.getViewport();

    if (forceCenter) {
      const sized = pairBox ?? nodeBox;
      const fit = pairBox
        ? Math.max(MIN_ZOOM, Math.min(zoom, Math.min((area.right - area.left) / (sized.x2 - sized.x1 + 160), (area.bottom - area.top) / (sized.y2 - sized.y1 + 160))))
        : zoom;
      // - the pair as drawn at the zoom the jump lands on
      const nb = box(node, fit);
      const ob = out ? box(out, fit) : null;
      const b = ob ? { x1: Math.min(nb.x1, ob.x1), y1: Math.min(nb.y1, ob.y1), x2: Math.max(nb.x2, ob.x2), y2: Math.max(nb.y2, ob.y2) } : nb;
      const cForce = clampCam(
        (area.left + area.right) / 2 - ((b.x1 + b.x2) / 2) * fit,
        (area.top + area.bottom) / 2 - ((b.y1 + b.y2) / 2) * fit,
        fit,
      );
      asReveal(() => rfRef.current.setViewport({ x: cForce.x, y: cForce.y, zoom: fit }, { duration: CAMERA_MS }));
      return;
    }

    const p = revealPan(nodeBox, pairBox, area, { x: vx, y: vy, zoom });
    if (!p) return;
    const cMin = clampCam(p.x, p.y, zoom);
    asReveal(() => rfRef.current.setViewport({ x: cMin.x, y: cMin.y, zoom }, { duration: CAMERA_MS }));
  }, [clampCam, nodeShift, asReveal]); // - nodesRef / rfRef / wrapperRef are always current

  /** Pan, keeping the zoom, by the smallest move that shows the whole box (flow coordinates). */
  const revealBox = useCallback((b: { x1: number; y1: number; x2: number; y2: number }) => {
    if (!wrapperRef.current) return;
    const area = paneArea(wrapperRef.current);
    const { x: vx, y: vy, zoom } = rfRef.current.getViewport();
    const p = revealPan(b, null, area, { x: vx, y: vy, zoom });
    if (!p) return;
    const c = clampCam(p.x, p.y, zoom);
    asReveal(() => rfRef.current.setViewport({ x: c.x, y: c.y, zoom }, { duration: CAMERA_MS }));
  }, [clampCam, asReveal]);

  /**
   * Stores the node focus is leaving in the `` ` `` register, so `` ` ` `` goes back to it.
   * Called by every focus change; re-focusing the same node is not one.
   */
  const recordPreviousPosition = useCallback((nextId: string) => {
    const previous = lastFocusedNodeId.get(canvasPath);
    if (!previous || previous === nextId) return;
    // - the viewport is the one we are leaving; only named marks restore a camera, `` ` ` `` reveals
    marksRef.current = { ...marksRef.current, '`': { nodeId: previous, viewport: rfRef.current.getViewport() } };
  }, [canvasPath]);

  // - a move of the focus to `to` from the node focused now, for Ctrl+O / Ctrl+I (jumpHistory.ts)
  const noteJump = useCallback((to: string) => {
    const from = lastFocusedNodeId.get(canvasPath) ?? null;
    jumpHistories.set(canvasPath, recordJump(jumpHistories.get(canvasPath) ?? emptyHistory(), from, to));
  }, [canvasPath]);

  /**
   * Select + DOM-focus a node by id, reveal it, and persist the id in lastFocusedNodeId for
   * restoration. Every move of the focus is a Ctrl+O / Ctrl+I entry, except Ctrl+O / Ctrl+I walking the
   * history (`noHistory`).
   */
  // - `stay`: the view does not move (the node is where the user left it)
  const focusNodeById = useCallback((id: string, forceCenter = false, noHistory = false, stay = false) => {
    if (!noHistory) noteJump(id);
    recordPreviousPosition(id);
    lastFocusedNodeId.set(canvasPath, id);
    setSelectedBand(null);
    // - new objects only for the nodes whose selection changes: React Flow rebuilds a node whose object changed
    setNodes(nds => nds.map(n => (!!n.selected === (n.id === id) ? n : { ...n, selected: n.id === id })));
    window.dispatchEvent(new CustomEvent('skena:focusNode', { detail: { id } }));
    if (!stay) revealNode(id, forceCenter);
  }, [setNodes, canvasPath, revealNode, recordPreviousPosition, setSelectedBand, noteJump]);

  /**
   * Unfold the section whose fold hides `id`, by the rail chevron's own action (its history entry, its
   * save). The fold list is read from the canvas mirror, which that action writes in the same tick, so
   * a second call before the next render does not unfold the section twice.
   */
  const unfoldHiding = useCallback((id: string) => {
    const laneId = laneHidingNode(canvasRef.current.metadata?.sections ?? [], id);
    // - the chevron's action toggles by the rendered lanes: it unfolds only what they show folded
    if (laneId !== null && derivedLanesRef.current.some(l => l.id === laneId && l.folded)) foldLaneRef.current(laneId);
  }, []); // - refs only

  // - the wait of the last jump into a folded section; a newer jump, or the canvas going away, ends it
  const revealWaitRef = useRef<(() => void) | null>(null);
  useEffect(() => () => revealWaitRef.current?.(), []);

  /**
   * Every jump to a node by id (marks, search, references, the g chord, jump tags): focus it the way
   * h/j/k/l do — selection, the smallest pan, the `` ` `` register. A node hidden by a fold has its
   * section unfolded first and is focused once React Flow draws it, tried every 30 ms up to
   * JUMP_WAIT_MS, then focused anyway. Any other node is focused at once. An id that is gone does
   * nothing and is not stored. `then(drawn)` runs right after the focus.
   */
  const revealAndFocus = useCallback((id: string, opts: { forceCenter?: boolean; then?: (drawn: boolean) => void; noHistory?: boolean } = {}) => {
    revealWaitRef.current?.();
    // - the mirror holds a node added this tick before the RF array does
    const exists = () => nodesRef.current.some(n => n.id === id) || canvasRef.current.nodes.some(n => n.id === id);
    if (!exists()) return;
    unfoldHiding(id);
    const land = (drawn: boolean) => { focusNodeById(id, opts.forceCenter, opts.noHistory); opts.then?.(drawn); };
    if (!hiddenByFoldRef.current.has(id)) { land(true); return; }
    const until = performance.now() + JUMP_WAIT_MS;
    const timer = window.setInterval(() => {
      if (!exists()) { stop(); return; }
      const drawn = !hiddenByFoldRef.current.has(id) && document.querySelector(`.react-flow__node[data-id="${CSS.escape(id)}"]`) !== null;
      if (drawn || performance.now() >= until) { stop(); land(drawn); }
    }, 30);
    const stop = () => {
      window.clearInterval(timer);
      if (revealWaitRef.current === stop) revealWaitRef.current = null;
    };
    revealWaitRef.current = stop;
  }, [focusNodeById, unfoldHiding]);

  // - the rail's jump to a section's running cell: focused the way every jump is (unfolds, selects, the ` register)
  const handleJumpToRunning = useCallback((laneId: string) => {
    const id = runningCellsRef.current.get(laneId);
    if (id) revealAndFocus(id);
  }, [revealAndFocus]);

  // - a plain click reveals the node it hit, the same pan the keyboard gets. Selection stays React
  //   Flow's, so a modifier click (add to selection) must not pan; React Flow does not fire this
  //   after a drag. An already-selected node does not pan either: a double-click to enter the editor
  //   delivers two clicks first, and the second would pan under the cursor.
  const onNodeClick = useCallback((e: React.MouseEvent, n: Node) => {
    if (e.shiftKey || e.ctrlKey || e.metaKey) return;
    noteJump(n.id);                            // - a click moves the focus without focusNodeById: Ctrl+O comes back from it
    recordPreviousPosition(n.id);              // - a click is a jump too, so `` ` ` `` comes back from it
    lastFocusedNodeId.set(canvasPath, n.id);   // - a reload restores the node last clicked, not last keyed
    if (n.selected) return;
    revealNode(n.id);
  }, [revealNode, canvasPath, recordPreviousPosition, noteJump]);

  /**
   * The visible node whose centre is closest to the viewport centre; null when none is visible. A
   * node a fold hides is never picked.
   */
  const pickViewportNode = useCallback((): string | null => {
    const { x: vx, y: vy, zoom } = rfRef.current.getViewport();
    const centre = { x: (window.innerWidth / 2 - vx) / zoom, y: storedY((window.innerHeight / 2 - vy) / zoom) };
    return nearestVisibleNode(nodesRef.current.map(toNav), hiddenByFoldRef.current, centre);
  }, [storedY]); // - rfRef, nodesRef and hiddenByFoldRef are always current

  // - the part of the pane a focus lands in (above the chat console), in stored flow coordinates
  const flowView = useCallback((): { left: number; top: number; right: number; bottom: number } | null => {
    if (!wrapperRef.current) return null;
    const area = paneArea(wrapperRef.current);
    const { x, y, zoom } = rfRef.current.getViewport();
    return { left: (area.left - x) / zoom, top: storedY((area.top - y) / zoom), right: (area.right - x) / zoom, bottom: storedY((area.bottom - y) / zoom) };
  }, [storedY]); // - refs otherwise

  /** Pan, keeping the zoom, by the smallest move that shows a folded section's band. Only y moves: a band spans the pane's width. */
  const revealBand = useCallback((laneId: string) => {
    const i = derivedLanesRef.current.findIndex(l => l.id === laneId);
    const view = flowView();
    if (i < 0 || !view) return;
    const lane = drawnLanes(derivedLanesRef.current, dispAt())[i];
    const cx = (view.left + view.right) / 2;
    revealBox({ x1: cx, y1: lane.top, x2: cx, y2: lane.bottom });
  }, [flowView, revealBox, dispAt]);

  /**
   * Make a folded section's band the focus: no node selected, the band highlighted and panned into
   * view. The node focused before goes into the `` ` `` register, so `` ` ` `` comes back to it.
   */
  const selectBand = useCallback((laneId: string) => {
    recordPreviousPosition(`band:${laneId}`);
    setNodes(nds => (nds.some(n => n.selected) ? nds.map(n => (n.selected ? { ...n, selected: false } : n)) : nds));
    setSelectedBand(laneId);
    revealBand(laneId);
  }, [recordPreviousPosition, setNodes, setSelectedBand, revealBand]);

  /**
   * Focus something while nothing is selected (h/j/k/l, Alt+I): the visible node nearest the view
   * centre, else, with every node folded away, the band nearest it.
   */
  const focusFromView = useCallback(() => {
    const id = pickViewportNode();
    if (id) { focusNodeById(id); return; }
    const view = flowView();
    const band = view && nearestBand(derivedLanesRef.current, (view.top + view.bottom) / 2);
    if (band) selectBand(band);
  }, [pickViewportNode, focusNodeById, flowView, selectBand]);

  // - the folded section ids and the selected node ids as of the last render: a fold drops the
  //   selection in the same commit, so the node it hid is read from here
  const foldSeenRef = useRef<{ path: string; folded: Set<string>; selected: string[] } | null>(null);
  // - a fold waiting for the fit to settle: the sections it folded, and the focused node it hid
  const pendingFoldRef = useRef<{ laneIds: string[]; hidFocus: string | null } | null>(null);

  /**
   * After a fold by any path (the rail, Shift+(, an MCP write, undo). A focused node the fold hid
   * hands the focus to the first node of the nearest open section below, else above, else to the
   * folded section's band; the hidden node stays in the `` ` `` register. A fold that hid no focus but
   * leaves nothing in view pans the folded band into view. Pan only, the zoom is kept.
   */
  const settleFold = useCallback(() => {
    const p = pendingFoldRef.current;
    pendingFoldRef.current = null;
    if (!p) return;
    const lanes = derivedLanesRef.current;
    const hidden = hiddenByFoldRef.current;
    const navs = nodesRef.current.map(toNav);
    const hidBy = p.hidFocus === null ? undefined : lanes.find(l => l.folded?.includes(p.hidFocus as string));
    if (p.hidFocus !== null && hidBy) {
      lastFocusedNodeId.set(canvasPath, p.hidFocus);
      const t = focusAfterFold(lanes, hidBy.id, navs, hidden);
      if (t.kind === 'node') focusNodeById(t.nodeId); else selectBand(t.laneId);
      return;
    }
    const view = flowView();
    if (!view || !viewIsEmpty(view, lanes, navs, hidden)) return;
    const band = nearestBand(lanes.filter(l => p.laneIds.includes(l.id)), (view.top + view.bottom) / 2);
    if (band) revealBand(band);
  }, [canvasPath, focusNodeById, selectBand, flowView, revealBand]);

  useEffect(() => {
    const folded = new Set(lanes.filter(l => l.folded).map(l => l.id));
    const selected = nodes.filter(n => n.selected).map(n => n.id);
    const seen = foldSeenRef.current;
    foldSeenRef.current = { path: canvasPath, folded, selected };
    if (seen?.path === canvasPath) {
      const laneIds = [...folded].filter(id => !seen.folded.has(id));
      if (laneIds.length) {
        const hid = (ids: string[]) => ids.find(id => hiddenByFold.has(id));
        const pending = { laneIds, hidFocus: hid(seen.selected) ?? hid(selected) ?? null };
        pendingFoldRef.current = pending;
        // - the fit settles one render later; a state restored by undo is not fitted, so the wait
        //   also ends on a timer
        window.setTimeout(() => { if (pendingFoldRef.current === pending) settleFold(); }, 300);
      }
    }
    // - after the fit: the sections below have moved up by then, so the band and the next node are where they stay
    if (pendingFoldRef.current && Object.keys(fitLanes(lanes, nodes.map(flowGeom), undefined, laneMetricOf(canvasRef.current)).laneShifts).length === 0) settleFold();
  }, [nodes, lanes, hiddenByFold, canvasPath, settleFold]);

  // - jump to a named mark: restore its viewport, then focus its node (which records `` ` ``)
  /**
   * `{x}: the next node of bookmark list x (after the focused one when it is in the list, else the first),
   * or with `nodeId` that one (the Ctrl+M panel). The mark's camera first, then the node.
   */
  const jumpToMark = useCallback((register: string, nodeId?: string | null) => {
    const list = markListsRef.current[register] ?? [];
    const exists = (id: string) => nodesRef.current.some(n => n.id === id);
    const focused = nodesRef.current.find(n => n.selected)?.id ?? null;
    const target = nodeId !== undefined ? list.find(m => m.nodeId === nodeId) : nextMark(list, focused, exists);
    if (!target) return;
    // - abort if the marked node was deleted since
    if (target.nodeId !== null && !exists(target.nodeId)) return;
    // - before the camera: the mark's camera was set with the node's section open
    if (target.nodeId) unfoldHiding(target.nodeId);
    const cMark = clampCam(target.viewport.x, target.viewport.y, target.viewport.zoom);
    rfRef.current.setViewport({ x: cMark.x, y: cMark.y, zoom: target.viewport.zoom }, { duration: CAMERA_MS });
    if (target.nodeId) {
      const id = target.nodeId;
      setTimeout(() => revealAndFocus(id), 320);
    }
    setMarksOpen(false);
  }, [revealAndFocus, unfoldHiding, clampCam]);

  /**
   * `` ` ` ``: back to the node focus came from. It only reveals that node — the minimal pan at the
   * current zoom — where a named mark also restores the camera it was set with. The jump is itself
   * a focus change, so the register then holds the node left behind and `` ` ` `` returns.
   */
  const jumpToPreviousNode = useCallback(() => {
    const previous = marksRef.current['`']?.nodeId;
    if (!previous || !nodesRef.current.some(n => n.id === previous)) return;
    revealAndFocus(previous);
    setMarksOpen(false);
  }, [revealAndFocus]);

  // - one entry point for `{x} and the marks panel: `` ` `` is the previous node, the rest are mark lists
  const jumpToRegister = useCallback((register: string, nodeId?: string | null) => {
    if (register === '`') jumpToPreviousNode();
    else jumpToMark(register, nodeId);
  }, [jumpToPreviousNode, jumpToMark]);

  // - the Ctrl+M panel's d: one bookmark out of its list
  const removeBookmark = useCallback((register: string, nodeId: string | null) => {
    markListsRef.current = removeMark(markListsRef.current, register, nodeId);
    vscodePostMessage({ type: 'saveMarks', marks: markListsRef.current });
    setMarksVersion(k => k + 1);
  }, []);

  // - the section rows of the marks panel: stack order, the rail's title for an untitled one
  const marksSections = useMemo<SectionEntry[]>(() => derivedLanes.map(l => ({
    id: l.id, label: l.label, title: l.title?.trim() || fmtDateTime(l.createdAt),
    count: l.memberIds.length, folded: !!l.folded,
  })), [derivedLanes]);

  // - pan so a section's top sits at the top of the view; x and zoom are kept
  const revealLaneTop = useCallback((id: string) => {
    const i = derivedLanesRef.current.findIndex(l => l.id === id);
    if (i < 0 || !rfRef.current) return;
    const { x, zoom } = rfRef.current.getViewport();
    const lane = drawnLanes(derivedLanesRef.current, dispAt(zoom))[i];
    const c = clampCam(x, -lane.top * zoom, zoom);
    rfRef.current.setViewport({ x: c.x, y: c.y, zoom }, { duration: CAMERA_MS });
  }, [clampCam, dispAt]);
  const revealLaneTopRef = useRef(revealLaneTop);
  useEffect(() => { revealLaneTopRef.current = revealLaneTop; });

  /**
   * Go to a section: unfold it when folded, then focus its first node (by y, then x), the node `gg`
   * goes to once the section is open. An empty section only unfolds, and the camera pans to its top
   * instead. The focus waits a frame because the unfold moves the nodes below in this tick. Returns
   * the node it focuses, or null for an empty or unknown section.
   */
  const goToSection = useCallback((id: string, forceCenter = false): string | null => {
    const lane = derivedLanes.find(l => l.id === id);
    if (!lane) return null;
    if (lane.folded) foldLaneRef.current(id);   // - the same action unfolds
    const members = new Set(lane.memberIds);
    const first = nodes
      .filter(n => members.has(n.id))
      .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)[0];
    if (first) {
      requestAnimationFrame(() => revealAndFocus(first.id, { forceCenter }));
      return first.id;
    }
    revealLaneTop(id);
    return null;
  }, [derivedLanes, nodes, revealAndFocus, revealLaneTop]);
  const goToSectionRef = useRef(goToSection);
  useEffect(() => { goToSectionRef.current = goToSection; });

  // - the marks panel's section rows
  const handlePickSection = useCallback((id: string) => {
    setMarksOpen(false);
    goToSection(id);
  }, [goToSection]);

  // ─── add text node in direction (shared by keyboard and VS Code command paths) ─

  /**
   * Creates an empty TextNode connected to the currently focused node,
   * placed in direction dir (H=left, J=down, K=up, L=right), collision-free.
   * Reuses the skena:addNodeResult handler for wiring (nodes, edges, save, focus, autoEdit).
   */
  // - Ctrl+Shift+h/j/k/l, `o`: a new node that way, of the focused node's kind for a code cell (its language) or a
  //   text node, else a text node
  const addNodeInDirection = useCallback((dir: 'H' | 'J' | 'K' | 'L') => {
    const current = nodesRef.current.find(n => n.selected);
    if (!current) return;

    const cw = Number(current.style?.width  ?? 400);
    const ch = Number(current.style?.height ?? 300);
    const code = current.type === 'code';
    const nw = code ? NODE_SIZE.code.w : NEW_NODE_W, nh = code ? NODE_SIZE.code.h : NEW_NODE_H, GAP = NEW_NODE_GAP;

    const dirMap: Record<string, { dx: number; dy: number; pushX: -1|0|1; pushY: -1|0|1; fromSide: NodeSide; toSide: NodeSide }> = {
      L: { dx:  cw + GAP, dy: 0,         pushX:  1, pushY:  0, fromSide: 'right',  toSide: 'left'   },
      H: { dx: -nw - GAP, dy: 0,         pushX: -1, pushY:  0, fromSide: 'left',   toSide: 'right'  },
      J: { dx: 0,         dy:  ch + GAP, pushX:  0, pushY:  1, fromSide: 'bottom', toSide: 'top'    },
      K: { dx: 0,         dy: -nh - GAP, pushX:  0, pushY: -1, fromSide: 'top',    toSide: 'bottom' },
    };
    const { dx, dy, pushX, pushY, fromSide, toSide } = dirMap[dir];

    // - in a section the engine owns the spot: J is the next row of the anchor's own column, one gap
    //   under it (the same `o` a code cell gets); H / K / L take the column slot beside or above the
    //   anchor. A slot another node holds is no reason to look further out — the pack puts the new
    //   node under its occupant, and on an exact y tie the mover wins and the occupant moves down.
    //   No section: the free-slot search, as before.
    const section = engineNodesOf({ nodeId: current.id });
    const slot = section && (isMosaic(canvasRef.current) ? mosaicSlot(section, current.id, dir) : dir === 'J'
      ? insertAfter(section, current.id)
      : dir === 'K' ? directionSlot(dir, { x: current.position.x, y: current.position.y, w: cw }, nw, nh)
        : besideSlot(current, dir, cw, nw, nh));
    // - no column left of x 0, no row above y 0: nothing is added
    if (section && !slot) return;
    const rawX = current.position.x + dx;
    const rawY = current.position.y + dy;
    const { x, y } = slot ?? findFreePosition(nodesRef.current, rawX, rawY, nw, nh, pushX, pushY);

    const nodeId = `${code ? 'code' : 'text'}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const language = (current.data as { language?: string }).language ?? 'python';
    const newTextNode: CanvasNode = code
      ? { id: nodeId, type: 'code', code: '', language, x: snapGrid(x), y, width: nw, height: nh }
      : { id: nodeId, type: 'text', text: '', x, y, width: nw, height: nh };
    const newTextEdge: CanvasEdge = {
      id:       `${current.id}-${nodeId}-${Date.now()}`,
      fromNode: current.id,
      fromSide,
      toNode:   nodeId,
      toSide,
      toEnd:    'arrow',
    };

    // - reuse the addNodeResult event handler: handles nodes/edges/save/focus/autoEdit
    window.dispatchEvent(new CustomEvent('skena:addNodeResult', {
      detail: { type: 'addNodeResult', node: newTextNode, edge: newTextEdge, autoEdit: true, anchorId: current.id, ...(dir === 'J' && slot ? { inserted: true } : {}) } satisfies MsgAddNodeResult,
    }));
  }, [engineNodesOf, besideSlot]); // - nodesRef is always current; neither changes identity

  /**
   * `O`: a new node in `anchor`'s place, chained into it (an edge from its bottom to the anchor's top), edit-ready.
   * The new node keeps that spot (`kept`), so the anchor and what is under it in its column move down, a code
   * cell with its output: the mirror of `o`.
   */
  const addNodeAbove = useCallback((anchor: Node, type: 'code' | 'text') => {
    const { w, h } = type === 'code' ? NODE_SIZE.code : { w: NEW_NODE_W, h: NEW_NODE_H };
    const id = `${type}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const at = { x: snapGrid(anchor.position.x), y: anchor.position.y };
    const node: CanvasNode = type === 'code'
      ? { id, type: 'code', code: '', language: 'python', ...at, width: w, height: h }
      : { id, type: 'text', text: '', ...at, width: w, height: h };
    const edge: CanvasEdge = { id: `${id}-${anchor.id}-${Date.now()}`, fromNode: id, fromSide: 'bottom', toNode: anchor.id, toSide: 'top', toEnd: 'arrow' };
    window.dispatchEvent(new CustomEvent('skena:addNodeResult', {
      detail: { type: 'addNodeResult', node, edge, autoEdit: true, anchorId: anchor.id } satisfies MsgAddNodeResult,
    }));
  }, []);

  // - VS Code command path for Ctrl+Shift+J / Ctrl+Shift+K (intercepted before webview)
  useEffect(() => {
    const handler = (e: Event) => {
      const { direction } = (e as CustomEvent<{ direction: 'H' | 'J' | 'K' | 'L' }>).detail;
      addNodeInDirection(direction);
    };
    window.addEventListener('skena:addTextNodeTrigger', handler);
    return () => window.removeEventListener('skena:addTextNodeTrigger', handler);
  }, [addNodeInDirection]);

  // - "Skena: Add Kernel" command → place the kernel at the CURRENT viewport centre (so it lands where
  //   you're looking, not off near the last node). App relays the command as this window event.
  useEffect(() => {
    const handler = () => {
      const { x: vx, y: vy, zoom } = rfRef.current.getViewport();
      const cx = (window.innerWidth  / 2 - vx) / zoom;
      const cy = storedY((window.innerHeight / 2 - vy) / zoom);
      vscodePostMessage({ type: 'addKernel', position: { x: Math.round(cx - 70), y: Math.round(cy - 80) } });
    };
    window.addEventListener('skena:addKernelRequest', handler);
    return () => window.removeEventListener('skena:addKernelRequest', handler);
  }, []); // - rfRef is always current

  // ─── context menu handlers ────────────────────────────────────────────────

  // - stable close handler — identity never changes, so ContextMenu never re-registers its effects
  const handleMenuClose = useCallback(() => setContextMenu(null), []);

  // - read flow position from ref — never goes stale regardless of contextMenu state
  const handleMenuAddText = useCallback(() => {
    const { flowX, flowY } = contextMenuFlowPos.current;
    const nodeId = `text-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const newNode: CanvasNode = {
      id: nodeId, type: 'text', text: '',
      x: Math.round(flowX - NODE_SIZE.text.w / 2), y: Math.round(flowY - NODE_SIZE.text.h / 2),
      width: NODE_SIZE.text.w, height: NODE_SIZE.text.h,
    };
    window.dispatchEvent(new CustomEvent('skena:addNodeResult', {
      detail: { type: 'addNodeResult', node: newNode, autoEdit: true } satisfies MsgAddNodeResult,
    }));
  }, []); // - no deps: reads ref, not state

  const handleMenuAddCodeCell = useCallback(() => {
    const { flowX, flowY } = contextMenuFlowPos.current;
    const nodeId = `code-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const newNode: CanvasNode = {
      id: nodeId, type: 'code', code: '', language: 'python',
      x: Math.round(flowX - NODE_SIZE.code.w / 2), y: Math.round(flowY - NODE_SIZE.code.h / 2),
      width: NODE_SIZE.code.w, height: NODE_SIZE.code.h,
    };
    window.dispatchEvent(new CustomEvent('skena:addNodeResult', {
      detail: { type: 'addNodeResult', node: newNode, autoEdit: true } satisfies MsgAddNodeResult,
    }));
  }, []); // - no deps: reads ref, not state

  // - context menu → open the Add-Kernel QuickPick, placing the kernel centred on the right-click
  //   point (140×160). The host QuickPick runs, then sends addNodeResult back.
  const handleMenuAddKernel = useCallback(() => {
    const { flowX, flowY } = contextMenuFlowPos.current;
    vscodePostMessage({ type: 'addKernel', position: { x: Math.round(flowX - 70), y: Math.round(flowY - 80) } });
  }, []); // - reads ref, not state

  const handleMenuAddUrl = useCallback((url: string) => {
    const { flowX, flowY } = contextMenuFlowPos.current;
    const nodeId = `node-${Date.now()}`;
    const size = youtubeId(url) ? YOUTUBE_NODE : NODE_SIZE.link;
    const newNode: CanvasNode = {
      id: nodeId, type: 'link', url,
      x: Math.round(flowX - size.w / 2), y: Math.round(flowY - size.h / 2),
      width: size.w, height: size.h,
    };
    window.dispatchEvent(new CustomEvent('skena:addNodeResult', {
      detail: { type: 'addNodeResult', node: newNode } satisfies MsgAddNodeResult,
    }));
  }, []); // - no deps: reads ref, not state

  const handleMenuSearch = useCallback(() => {
    const { flowX, flowY } = contextMenuFlowPos.current;
    vscodePostMessage({
      type:     'addNodeRequest',
      position: { x: Math.round(flowX - 200), y: Math.round(flowY - 150) },
    });
  }, []); // - no deps: reads ref, not state

  // - the nodes pinned with Space and the selected ones (the focused node, or a mouse selection)
  const handleCopy = useCallback(() => {
    const selectedIds = new Set([...spaceSelectedRef.current, ...nodesRef.current.filter(n => n.selected).map(n => n.id)]);
    if (selectedIds.size === 0) return;
    clipboard = {
      nodes: canvasRef.current.nodes.filter(n => selectedIds.has(n.id)),
      edges: canvasRef.current.edges.filter(e => selectedIds.has(e.fromNode) && selectedIds.has(e.toNode)),
    };
    copiedReference = null;
    // - for the other canvases of the window to paste
    vscodePostMessage({ type: 'nodeClipboard', ...clipboard });
    // - snapshot OS clipboard so Ctrl+V can tell "yy then paste" from "external copy then paste"
    awaitingYYSnapshot.current = true;
    vscodePostMessage({ type: 'requestClipboardRead' });
  }, []);

  // - copy a cross-canvas reference to the single selected node (same action as the c,c hotkey)
  const handleCopyNodeReference = useCallback(() => {
    const focused = nodesRef.current.find(n => n.selected);
    const label = focused ? (focused.data as Record<string, unknown>).nodeLabel as string | undefined : undefined;
    if (focused && label) vscodePostMessage({ type: 'copyNodeReference', label });
  }, []);

  // - the rail menu's Copy reference: the host writes the section label exactly as a node's
  const handleCopySectionReference = useCallback((id: string) => {
    const lane = derivedLanesRef.current.find(l => l.id === id);
    if (lane) vscodePostMessage({ type: 'copyNodeReference', label: lane.label });
  }, []);

  // - paste the internal node clipboard (filled by yy/copy); inline nodes+edges with fresh ids
  const pasteInternalClipboard = useCallback(() => {
    if (!clipboard) return;
    const idMap = new Map<string, string>();
    clipboard.nodes.forEach((n, i) => idMap.set(n.id, `node-paste-${Date.now()}-${i}`));

    // - the group moves as a block, so its top-left and size come from its bounding box
    const minX   = Math.min(...clipboard.nodes.map(n => n.x));
    const minY   = Math.min(...clipboard.nodes.map(n => n.y));
    const groupW = Math.max(...clipboard.nodes.map(n => n.x + n.width))  - minX;
    const groupH = Math.max(...clipboard.nodes.map(n => n.y + n.height)) - minY;

    // - the anchor is the focused node, not the copied one: the copy may sit far away or in
    // - another section, and the paste has to land where the user is looking
    const anchor = nodesRef.current.find(n => n.selected);
    let target: { x: number; y: number };
    if (anchor) {
      // - the slot one gap right of the anchor, the same one `Alt+X l` adds into. A node already
      // - sitting there is no reason to look further along the row: the engine below runs with the
      // - group as the mover and moves what it covers. Null only when the slot falls outside the
      // - canvas, which an 'L' slot right of a clamped anchor cannot.
      const anchorW = Number(anchor.style?.width ?? 200);
      const slot = besideSlot(anchor, 'L', anchorW, groupW, groupH);
      target = slot ?? findFreePosition(nodesRef.current, anchor.position.x + anchorW + GRID, anchor.position.y, groupW, groupH, 1, 0);
    } else {
      // - no focus: centre on the React Flow pane, which starts right of the rail
      if (!wrapperRef.current) return;   // - before the pane mounts there is nowhere to centre on
      const rect = wrapperRef.current.getBoundingClientRect();
      const { x: vx, y: vy, zoom } = rfRef.current.getViewport();
      const cx = (rect.width  / 2 - vx) / zoom - groupW / 2;
      const cy = storedY((rect.height / 2 - vy) / zoom) - groupH / 2;
      target = clampToOrigin(snapGrid(cx), snapGrid(cy));
    }
    const dx = target.x - minX;
    const dy = target.y - minY;
    pushHistory();

    // - pasted nodes get new IDs and fresh labels (copies aren't the same node)
    const rawPasted: CanvasNode[] = clipboard.nodes.map(n => ({
      ...copyNode(n, idMap), x: n.x + dx, y: n.y + dy,
      nodeLabel: undefined, // - strip old label so assignLabel gives a new one
    }));
    const allAfterPaste = [...canvasRef.current.nodes, ...rawPasted];
    const newNodes: CanvasNode[] = ensureLabels(allAfterPaste).slice(canvasRef.current.nodes.length);

    const newEdges: CanvasEdge[] = clipboard.edges.map((e, i) => ({
      ...e,
      id:       `edge-paste-${Date.now()}-${i}`,
      fromNode: idMap.get(e.fromNode) ?? e.fromNode,
      toNode:   idMap.get(e.toNode)   ?? e.toNode,
    }));

    setNodes(nds => [
      ...nds.map(n => ({ ...n, selected: false })),
      ...newNodes.map(n => ({ ...toFlowNode(n), selected: true })),
    ]);
    setEdges(eds => [...eds, ...newEdges.map(toFlowEdge)]);
    canvasRef.current = {
      ...canvasRef.current,   // - keep metadata/viewport/counter: only nodes and edges changed
      nodes: [...canvasRef.current.nodes, ...newNodes],
      edges: [...canvasRef.current.edges, ...newEdges],
    };
    scheduleSave();
    // - clipboard order is arbitrary; the top-left node is the one the eye starts from
    const topLeft = newNodes.reduce<CanvasNode | undefined>((a, b) => !a || b.y < a.y || (b.y === a.y && b.x < a.x) ? b : a, undefined);
    // - the whole paste is the mover: it stays where it landed and pushes what it covers. Pasted
    //   beside a focused node, the group joins THAT node's section whatever its y. Pane-centred, the
    //   group lands by y and can straddle a boundary, so the engine runs once per section it
    //   reached, as a move does — it lays out one section per call.
    if (topLeft) {
      const ids = newNodes.map(n => n.id);
      if (anchor) runEngine({ nodeId: anchor.id }, { moverIds: ids, extraIds: ids, kept: ids });
      else {
        const lanes = deriveLanes(canvasRef.current.nodes, canvasRef.current.metadata?.sections ?? []);
        for (const moverIds of groupIdsByLane(lanes, ids).values()) runEngine({ nodeId: moverIds[0] }, { moverIds });
      }
    }
    if (topLeft) requestAnimationFrame(() => revealNode(topLeft.id));
  }, [setNodes, setEdges, scheduleSave, pushHistory, revealNode, runEngine, storedY, besideSlot]);

  // - counts the knowledge nodes this canvas has added, so two within the same millisecond differ
  const knowledgeSeq = useRef(0);
  // - the drop point of a knowledge block dragged from the palette: the hit picked in the dialog it
  //   opens lands centred there. Every other opening of the dialog clears it.
  const knowledgeAtRef = useRef<{ x: number; y: number } | null>(null);

  // - a knowledge hit lands where a paste would: the slot right of the focused node, or the pane
  //   centre with nothing focused. The height stays 300 — a knowledge node is not measured after
  //   render, only a code cell is.
  const placeKnowledgeNode = useCallback((hit: KnowledgeHit, text: KnowledgeText) => {
    const { w, h } = NODE_SIZE.knowledge;
    const at = knowledgeAtRef.current;
    const anchor = at ? undefined : nodesRef.current.find(n => n.selected);
    let target: { x: number; y: number };
    if (at) {
      target = clampToOrigin(snapGrid(at.x - w / 2), snapGrid(at.y - h / 2));
    } else if (anchor) {
      const anchorW = Number(anchor.style?.width ?? 200);
      const slot = besideSlot(anchor, 'L', anchorW, w, h);
      target = slot ?? findFreePosition(nodesRef.current, anchor.position.x + anchorW + GRID, anchor.position.y, w, h, 1, 0);
    } else {
      if (!wrapperRef.current) return;   // - before the pane mounts there is nowhere to centre on
      const rect = wrapperRef.current.getBoundingClientRect();
      const { x: vx, y: vy, zoom } = rfRef.current.getViewport();
      const cx = (rect.width  / 2 - vx) / zoom - w / 2;
      const cy = storedY((rect.height / 2 - vy) / zoom) - h / 2;
      target = clampToOrigin(snapGrid(cx), snapGrid(cy));
    }
    const cn: KnowledgeNode = {
      id: `knowledge-${Date.now()}-${knowledgeSeq.current++}`, type: 'knowledge',
      x: target.x, y: target.y, width: w, height: h,
      server: hit.server, uri: hit.uri, title: text.title || hit.title,
      text: text.text, fetchedAt: text.fetchedAt,
    };
    window.dispatchEvent(new CustomEvent('skena:addNodeResult', {
      detail: { type: 'addNodeResult', node: cn, anchorId: anchor?.id } satisfies MsgAddNodeResult,
    }));
  }, [besideSlot]); // - reads refs otherwise; besideSlot never changes identity

  // - one count of the picks this canvas has started; closing the dialog bumps it, so the fetch
  //   a closed dialog left in flight adds nothing when it lands
  const pickSeq = useRef(0);
  const closeKnowledge = useCallback(() => { pickSeq.current++; setKnowledgeOpen(false); }, []);

  // - Enter in the knowledge dialog. Without the text (the preview had not fetched it yet) the node
  //   would cache nothing, so fetch first and keep the dialog open until the text is in hand.
  const handleKnowledgePick = useCallback((hit: KnowledgeHit, text: KnowledgeText | null) => {
    if (text) { placeKnowledgeNode(hit, text); setKnowledgeOpen(false); return; }
    // - a timestamp id never equals the dialog's own counter, so it ignores this answer
    const requestId = Date.now();
    const seq = pickSeq.current;
    const onResult = (e: Event) => {
      const msg = (e as CustomEvent<MsgKnowledgeFetchResult>).detail;
      if (msg.requestId !== requestId) return;
      window.removeEventListener('skena:knowledgeFetchResult', onResult);
      if (seq !== pickSeq.current) return;   // - Esc came first: this pick was called off
      if (msg.error || !msg.text) {
        window.dispatchEvent(new CustomEvent('skena:knowledgePickError', { detail: { message: msg.error ?? 'no text' } }));
        return;
      }
      placeKnowledgeNode(hit, msg.text);
      setKnowledgeOpen(false);
    };
    window.addEventListener('skena:knowledgeFetchResult', onResult);
    vscodePostMessage({ type: 'knowledgeFetch', requestId, server: hit.server, uri: hit.uri });
  }, [placeKnowledgeNode]);

  // - a block from the palette (BlockPalette.tsx). Clicked: one gap under the focused node in its
  //   column, the slot `o` and Alt+X j take, joined to it by an arrow and laid out in its section; with
  //   nothing focused, centred on the pane. Dropped: centred on the drop point. Text, code and the
  //   whiteboard are made here; URL and from-search go through the host (its URL prompt, its picker);
  //   knowledge opens the knowledge dialog, which places what is picked as Ctrl+F does.
  useEffect(() => {
    const handler = (e: Event) => {
      const { kind, at } = (e as CustomEvent<{ kind: BlockKind; at?: { x: number; y: number } }>).detail;
      if (kind === 'knowledge') {
        knowledgeAtRef.current = at ?? null;
        setKnowledgeOpen(true);
        return;
      }
      const size = kind === 'whiteboard' ? WHITEBOARD_SIZE
        : kind === 'code' ? NODE_SIZE.code
        : { w: NEW_NODE_W, h: NEW_NODE_H };
      const anchor = at ? undefined : nodesRef.current.find(n => n.selected);
      let x: number, y: number, inserted = false;
      if (anchor) {
        const ah = Number(anchor.style?.height ?? NODE_SIZE.text.h);
        const section = engineNodesOf({ nodeId: anchor.id });
        const slot = section && (isMosaic(canvasRef.current) ? mosaicInsertAfter(section, anchor.id) : insertAfter(section, anchor.id));
        const free = slot ?? findFreePosition(nodesRef.current, anchor.position.x, anchor.position.y + ah + NEW_NODE_GAP, size.w, size.h, 0, 1);
        // - insertAfter's y is left as it is, as `o` on a code cell leaves it (the pack snaps it)
        x = snapGrid(free.x); y = slot ? free.y : snapGrid(free.y); inserted = !!slot;
      } else {
        let centre = at;
        if (!centre) {
          if (!wrapperRef.current) return;   // - before the pane mounts there is nowhere to centre on
          const rect = wrapperRef.current.getBoundingClientRect();
          const { x: vx, y: vy, zoom } = rfRef.current.getViewport();
          centre = { x: (rect.width / 2 - vx) / zoom, y: storedY((rect.height / 2 - vy) / zoom) };
        }
        ({ x, y } = clampToOrigin(snapGrid(centre.x - size.w / 2), snapGrid(centre.y - size.h / 2)));
      }
      // - a kernel takes an arrow to a code cell only (kernelCanConnect)
      const linked = anchor && (anchor.type !== 'kernel' || kind === 'code') ? anchor : undefined;
      if (kind === 'link' || kind === 'search') {
        vscodePostMessage({
          type: 'addNodeRequest', position: { x, y }, width: size.w, height: size.h,
          ...(kind === 'link' ? { create: 'url' as const } : {}),
          ...(linked ? { fromNodeId: linked.id, fromSide: 'bottom' as const, toSide: 'top' as const } : {}),
          ...(linked && inserted ? { inserted: true } : {}),
        } satisfies MsgAddNodeRequest);
        return;
      }
      const id = `${kind === 'whiteboard' ? 'cell' : kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const node: CanvasNode = kind === 'text' ? { id, type: 'text', text: '', x, y, width: size.w, height: size.h }
        : kind === 'code' ? { id, type: 'code', code: '', language: 'python', x, y, width: size.w, height: size.h }
        : { id, type: 'cell', format: 'html', content: WHITEBOARD_HTML, interactive: true, x, y, width: size.w, height: size.h };
      const edge: CanvasEdge | undefined = linked
        ? { id: `${linked.id}-${id}-${Date.now()}`, fromNode: linked.id, fromSide: 'bottom', toNode: id, toSide: 'top', toEnd: 'arrow' }
        : undefined;
      window.dispatchEvent(new CustomEvent('skena:addNodeResult', {
        detail: {
          type: 'addNodeResult', node, edge, autoEdit: kind !== 'whiteboard',
          ...(anchor ? { anchorId: anchor.id } : {}), ...(anchor && inserted ? { inserted: true } : {}),
        } satisfies MsgAddNodeResult,
      }));
    };
    window.addEventListener('skena:addBlock', handler);
    return () => window.removeEventListener('skena:addBlock', handler);
  }, [engineNodesOf, storedY]); // - reads refs otherwise

  // - the knowledge nodes of this canvas, as the refresh runner takes them
  const knowledgeTargets = useCallback((): RefreshTarget[] =>
    canvasRef.current.nodes
      .filter((n): n is KnowledgeNode => n.type === 'knowledge')
      .map(n => ({ id: n.id, server: n.server, uri: n.uri, text: n.text, fetchedAt: n.fetchedAt })),
  []); // - canvasRef is a ref, always current

  // - the host runs one refresh per canvas and a second request cancels the first, so a node's
  //   button pressed while the open-canvas refresh is still running waits its turn instead of
  //   cutting that run short. The host says when it is done; the waiting targets go then.
  const refreshRunning = useRef(false);
  const refreshQueued  = useRef<RefreshTarget[]>([]);

  const postKnowledgeRefresh = useCallback((targets: RefreshTarget[]) => {
    if (targets.length === 0) return;
    if (refreshRunning.current) { refreshQueued.current.push(...targets); return; }
    refreshRunning.current = true;
    vscodePostMessage({
      type: 'knowledgeRefresh',
      nodes: targets.map(({ id, server, uri, text }) => ({ id, server, uri, text })),
    } satisfies MsgKnowledgeRefresh);
  }, []);

  // - on open, after the canvas is painted: the host answers knowledgeServers with the hours a
  //   copy may keep, and the copies older than that go back to it to be fetched again
  useEffect(() => {
    const onServers = (e: Event) => {
      window.removeEventListener('skena:knowledgeServersResult', onServers);
      const { refreshAfterHours } = (e as CustomEvent<MsgKnowledgeServersResult>).detail;
      postKnowledgeRefresh(staleTargets(knowledgeTargets(), new Date(), refreshAfterHours));
    };
    const frame = requestAnimationFrame(() => {
      if (knowledgeTargets().length === 0) return;   // - no knowledge node: nothing to ask about
      window.addEventListener('skena:knowledgeServersResult', onServers);
      vscodePostMessage({ type: 'knowledgeServers' });
    });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('skena:knowledgeServersResult', onServers);
    };
  }, [knowledgeTargets, postKnowledgeRefresh]);

  // - the node's own refresh button: that one node, however fresh its copy is
  useEffect(() => {
    const handler = (e: Event) => {
      const { id } = (e as CustomEvent<{ id: string }>).detail;
      const target = knowledgeTargets().find(t => t.id === id);
      if (target) postKnowledgeRefresh([target]);
    };
    window.addEventListener('skena:knowledgeRefresh', handler);
    return () => window.removeEventListener('skena:knowledgeRefresh', handler);
  }, [knowledgeTargets, postKnowledgeRefresh]);

  // - a batch of refresh outcomes. Only the fields the host sent move: a failed fetch keeps the
  //   cached text and shows its reason, a successful one clears a previous reason. No history
  //   entry — the user did nothing to undo.
  useEffect(() => {
    const handler = (e: Event) => {
      const { nodes: batch, done: finished } = (e as CustomEvent<MsgKnowledgeRefreshed>).detail;
      if (finished) {
        refreshRunning.current = false;
        // - by id: the same node clicked twice while waiting is fetched once
        const queued = [...new Map(refreshQueued.current.map(t => [t.id, t])).values()];
        refreshQueued.current = [];
        if (queued.length > 0) postKnowledgeRefresh(queued);
      }
      const byId = new Map(batch.map(o => [o.id, o]));
      const fields = (o: RefreshOutcome) => ({
        ...(o.text      !== undefined ? { text:      o.text }      : {}),
        ...(o.title     !== undefined ? { title:     o.title }     : {}),
        ...(o.fetchedAt !== undefined ? { fetchedAt: o.fetchedAt } : {}),
        ...(o.changed   !== undefined ? { changed:   o.changed }   : {}),
        error: o.error,
      });
      let touched = false;
      const nextNodes = canvasRef.current.nodes.map(n => {
        const o = n.type === 'knowledge' ? byId.get(n.id) : undefined;
        if (!o) return n;
        touched = true;
        return { ...n, ...fields(o) };
      });
      if (!touched) return;
      canvasRef.current = { ...canvasRef.current, nodes: nextNodes };
      setNodes(nds => nds.map(n => {
        const o = n.type === 'knowledge' ? byId.get(n.id) : undefined;
        return o ? { ...n, data: { ...n.data, ...fields(o) } } : n;
      }));
      scheduleSave();
    };
    window.addEventListener('skena:knowledgeRefreshed', handler);
    return () => window.removeEventListener('skena:knowledgeRefreshed', handler);
  }, [setNodes, scheduleSave, postKnowledgeRefresh]);

  // - the dot means "the server's text moved since you last read this node"; selecting the node is
  //   that read, so it goes away
  useEffect(() => {
    const ids = new Set(
      nodesRef.current
        .filter(n => n.selected && n.type === 'knowledge' && (n.data as unknown as KnowledgeNode).changed)
        .map(n => n.id),
    );
    if (ids.size === 0) return;
    canvasRef.current = {
      ...canvasRef.current,
      nodes: canvasRef.current.nodes.map(n => (ids.has(n.id) && n.type === 'knowledge' ? { ...n, changed: false } : n)),
    };
    setNodes(nds => nds.map(n => (ids.has(n.id) ? { ...n, data: { ...n.data, changed: false } } : n)));
    scheduleSave();
  // - the selected ids and their marks, not the whole array: a drag must not re-run this, but a
  //   refresh landing on a node that is already selected must
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes.map(n => n.selected ? `${n.id}:${(n.data as unknown as KnowledgeNode).changed ? 1 : 0}` : '').join(','), setNodes, scheduleSave]);

  const handleMoveToSubCanvas = useCallback(() => {
    const selectedNodes = nodesRef.current.filter(n => n.selected);
    if (selectedNodes.length < 2) return;
    const selectedIds = new Set(selectedNodes.map(n => n.id));
    const cx = selectedNodes.reduce((s, n) => s + n.position.x + Number(n.style?.width  ?? 200) / 2, 0) / selectedNodes.length;
    const cy = selectedNodes.reduce((s, n) => s + n.position.y + Number(n.style?.height ?? 150) / 2, 0) / selectedNodes.length;
    vscodePostMessage({
      type:     'moveToSubCanvas',
      nodes:    canvasRef.current.nodes.filter(n => selectedIds.has(n.id)),
      edges:    canvasRef.current.edges.filter(e => selectedIds.has(e.fromNode) && selectedIds.has(e.toNode)),
      position: { x: Math.round(cx - 100), y: Math.round(cy - 100) },
    });
  }, []);

  // - delete all currently selected nodes and their connected edges.
  // - mirrors onNodesDelete logic but triggered imperatively (e.g. dd shortcut).
  const performDelete = useCallback((toDelete: Node[]) => {
    if (toDelete.length === 0) return;

    pushHistory();
    const deletedIds = new Set(toDelete.map(n => n.id));
    for (const id of deletedIds) spaceSelectedRef.current.delete(id);
    const holes = columnsOfDeleted(deletedIds);
    const sectionOf = sectionOfNodes();

    // - a surviving cell an edge held on a deleted cell's row is released and packs up (§3.5)
    const released = anchoredBy(canvasRef.current.edges.filter(e => deletedIds.has(e.fromNode) || deletedIds.has(e.toNode)))
      .filter(id => !deletedIds.has(id));
    const updated: CanvasData = {
      ...canvasRef.current,                                                                       // - preserve viewport, metadata, etc.
      nodes: canvasRef.current.nodes.filter(n => !deletedIds.has(n.id)),
      edges: canvasRef.current.edges.filter(e => !deletedIds.has(e.fromNode) && !deletedIds.has(e.toNode)),
    };
    canvasRef.current = updated;
    pruneFolded(deletedIds);

    // - #2: deleting a code cell's OUTPUT node → focus its code node (same as onNodesDelete),
    // - clearing the code node's outputNodeId so a re-run creates a fresh output.
    const ownerCode = nodesRef.current.find(n =>
      n.type === 'code' && !deletedIds.has(n.id) &&
      deletedIds.has((n.data as { outputNodeId?: string } | undefined)?.outputNodeId ?? ''));
    if (ownerCode) {
      const id = ownerCode.id;
      canvasRef.current = {
        ...canvasRef.current,
        nodes: canvasRef.current.nodes.map(n => n.id === id ? { ...n, outputNodeId: undefined } as CanvasNode : n),
      };
      setNodes(nds => nds.filter(n => !deletedIds.has(n.id)).map(n => n.id === id ? { ...n, data: { ...n.data, outputNodeId: undefined } } : n));
      setEdges(eds => eds.filter(e => !deletedIds.has(e.source) && !deletedIds.has(e.target)));
      scheduleSave();
      for (const h of holes) runEngine({ sectionId: h.sectionId }, { columnX: h.columnX });
      runEngineForCells(released);
      requestAnimationFrame(() => focusNodeById(id));
      return;
    }
    setNodes(nds => nds.filter(n => !deletedIds.has(n.id)));
    setEdges(eds => eds.filter(e => !deletedIds.has(e.source) && !deletedIds.has(e.target)));
    scheduleSave();
    // - the column closes the hole the delete left; nothing else moves
    for (const h of holes) runEngine({ sectionId: h.sectionId }, { columnX: h.columnX });
    runEngineForCells(released);

    // - focus the nearest surviving node (same logic as onNodesDelete)
    const bestId = nextFocusAfterDelete(toDelete, sectionOf);
    if (bestId) { const id = bestId; requestAnimationFrame(() => focusNodeById(id)); }
  }, [setNodes, setEdges, pushHistory, scheduleSave, focusNodeById, pruneFolded, runEngine, columnsOfDeleted, sectionOfNodes, nextFocusAfterDelete, anchoredBy, runEngineForCells]);

  // - confirm a destructive delete via a host modal; resolves when doDelete arrives
  const confirmResolveRef = useRef<((v: boolean) => void) | null>(null);
  // - published for handleDeleteLane, which is declared above this point
  const confirmDeleteViaHost = useCallback((nodeIds: string[], reason: string) => new Promise<boolean>(resolve => {
    confirmResolveRef.current?.(false);   // - abandon any prior pending confirm
    confirmResolveRef.current = resolve;
    vscodePostMessage({ type: 'confirmDelete', nodeIds, reason });
  }), []);
  useEffect(() => {
    const onDo = (e: Event) => {
      const confirmed = (e as CustomEvent<{ confirmed: boolean }>).detail?.confirmed ?? false;
      const r = confirmResolveRef.current;
      confirmResolveRef.current = null;
      r?.(confirmed);
    };
    window.addEventListener('skena:doDelete', onDo);
    return () => window.removeEventListener('skena:doDelete', onDo);
  }, []);

  const activeKernelReason = (nodes: Node[]): string | null => {
    const active = nodes.filter(n => n.type === 'kernel' && (n.data as { kernelId?: string } | undefined)?.kernelId);
    if (!active.length) return null;
    return active.length > 1
      ? `Delete ${active.length} active kernel nodes? Their kernels keep running on the server.`
      : 'Delete this active kernel node? The kernel keeps running on the server.';
  };

  // - the nodes pinned with Space and the selected ones, as a copy takes them
  const deleteSelectedNodes = useCallback(async () => {
    const ids = new Set([...spaceSelectedRef.current, ...nodesRef.current.filter(n => n.selected).map(n => n.id)]);
    const toDelete = nodesRef.current.filter(n => ids.has(n.id));
    if (toDelete.length === 0) return;
    const reason = activeKernelReason(toDelete);
    if (reason && !(await confirmDeleteViaHost(toDelete.map(n => n.id), reason))) return;
    performDelete(toDelete);
  }, [performDelete, confirmDeleteViaHost]);

  // - React Flow's native delete (Delete key) routes through here. Protect the code→output
  // - edge (#1) and confirm active-kernel deletion (prev round). Return false to cancel,
  // - or a filtered {nodes, edges} to delete a subset.
  const onBeforeDelete = useCallback(async ({ nodes: dn, edges: de }: { nodes: Node[]; edges: Edge[] }) => {
    const all = rfRef.current.getNodes();
    const delNodeIds = new Set(dn.map(n => n.id));
    // - code→output edges (both directions) whose endpoints both survive → protected
    const outputPairs = new Set<string>();
    for (const n of all) {
      const oid = (n.data as { outputNodeId?: string } | undefined)?.outputNodeId;
      if (n.type === 'code' && oid) { outputPairs.add(`${n.id}|${oid}`); outputPairs.add(`${oid}|${n.id}`); }
    }
    const allowedEdges = de.filter(e => {
      if (!outputPairs.has(`${e.source}|${e.target}`)) return true;
      return delNodeIds.has(e.source) || delNodeIds.has(e.target);  // - allow if an endpoint is going too
    });
    const reason = activeKernelReason(dn);
    if (reason && !(await confirmDeleteViaHost(dn.map(n => n.id), reason))) return false;
    return allowedEdges.length === de.length ? true : { nodes: dn, edges: allowedEdges };
  }, [confirmDeleteViaHost]);
  useEffect(() => { confirmLaneDeleteRef.current = confirmDeleteViaHost; }, [confirmDeleteViaHost]);

  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const fp = rfRef.current.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    contextMenuFlowPos.current = { flowX: fp.x, flowY: storedY(fp.y) }; // - write to ref first
    setContextMenu({ screenX: e.clientX, screenY: e.clientY }); // - state only for re-render
  }, [storedY]);

  // ─── keyboard navigation ──────────────────────────────────────────────────

  useEffect(() => {
    const keyToDir = (key: string): 'left' | 'right' | 'up' | 'down' | null => {
      switch (key) {
        case 'h': case 'ArrowLeft':  return 'left';
        case 'l': case 'ArrowRight': return 'right';
        case 'k': case 'ArrowUp':    return 'up';
        case 'j': case 'ArrowDown':  return 'down';
        default: return null;
      }
    };

    const focusedNode = () => nodesRef.current.find(n => n.selected);

    // - what the follow reads: every visible node, every edge, and the routes of the last pass. A
    //   folded member is hidden, so it is no landing place.
    const sideContext = (): EdgeSideContext => ({
      nodes: nodesRef.current.filter(n => !hiddenByFoldRef.current.has(n.id)).map(toNav),
      edges: edgesRef.current,
      routes: routesRef.current,
    });

    // - the card of one node, from what the webview already holds: the node, the code cell whose
    //   output it is, and a markdown file's text once its preview has loaded it
    const cardOf = (id: string): CardContent | undefined => {
      const n = nodesRef.current.find(m => m.id === id);
      if (!n) return undefined;
      const node = n.data as unknown as CanvasNode & { accentColor?: string };
      const owner = node.type === 'cell'
        ? nodesRef.current.find(m => (m.data as { outputNodeId?: string }).outputNodeId === id)
        : undefined;
      return cardContent(node, {
        ownerLabel: (owner?.data as { nodeLabel?: string } | undefined)?.nodeLabel,
        fileText: node.type === 'file' ? loadedFileText(node.file) : undefined,
      });
    };

    /**
     * What `g` puts on screen and what the next key means: one badge per connection of the focused
     * node, on all four borders, carrying the key that follows it (see `connectionLabels`), and the
     * card of the node each badge leads to, under the badge's key. A connection the routing pass did
     * not route has no exit point of its own; its badge is spread along the border the way the
     * router spreads the ones it does route.
     */
    const connectionBadges = (): { hints: EdgeHint[]; byLabel: Map<string, string>; cards: Map<string, CardContent> } => {
      const cards = new Map<string, CardContent>();
      const from = focusedNode();
      if (!from) return { hints: [], byLabel: new Map(), cards };
      const geom = toNav(from);
      const labels = connectionLabels(geom, sideContext());
      const bySide = new Map<Side, ConnectionLabel[]>();
      for (const c of labels) {
        const list = bySide.get(c.side);
        if (list) list.push(c); else bySide.set(c.side, [c]);
      }
      const hints: EdgeHint[] = [];
      for (const [side, list] of bySide) list.forEach((c, i) => {
        const at = c.at ?? borderPoint(geom, side, (i - (list.length - 1) / 2) * LANE_STEP);
        const key = `${side}:${c.edgeId ?? c.nodeId}`;
        // - a route never leaves its section, so every badge is drawn with the focused node
        hints.push({ key, label: c.label, x: at[0], y: at[1] + nodeShift(from.id), side });
        const card = cardOf(c.nodeId);
        if (card) cards.set(key, card);
      });
      return { hints, byLabel: new Map(labels.map(c => [c.label, c.nodeId])), cards };
    };

    // - the part of the pane the cards stay inside: the part below the chat console's top is cut off
    const shownArea = (): Rect => (wrapperRef.current
      ? paneArea(wrapperRef.current)
      : { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight });

    // - arm the g chord and show the badges with their cards. They stay until the next key or click;
    //   a node with no connection shows nothing and keeps the plain G_CHORD_MS window.
    const armG = () => {
      const { hints, byLabel, cards } = connectionBadges();
      lastGPressRef.current = Date.now();
      gLabelsRef.current = byLabel;
      gShowingRef.current = hints.length > 0;
      if (hints.length > 0) document.documentElement.setAttribute(G_BADGES_ATTR, '1');
      else document.documentElement.removeAttribute(G_BADGES_ATTR);
      setGShown(hints.length === 0 ? null : { hints, cards, area: shownArea() });
    };

    // - the key after g, as gChordStep reads it. True when the chord used the key; false when the
    //   key is not the chord's, or cancelled a chord that showed nothing and is handled as usual.
    const readGKey = (e: KeyboardEvent): boolean => {
      const step = gChordStep(
        { armedAt: lastGPressRef.current, showing: gShowingRef.current, labels: gLabelsRef.current },
        { key: e.key, shift: e.shiftKey, ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey },
        Date.now(),
      );
      if (step === null) return false;
      closeG();
      if (step.do === 'pass') return false;
      e.preventDefault();
      if (step.do === 'first') jumpInSection('first');
      else if (step.do === 'jump') revealAndFocus(step.nodeId);
      return true;
    };

    // - leader leader h/j/k/l: a tag on every visible node whose centre is on that side of the focused
    //   node's centre (the view's centre with nothing focused), nearest first. Visible: overlapping the
    //   part of the pane above the chat console, not in a folded section. Groups are never React Flow
    //   nodes (toFlowNodes), so they need no filter here.
    const showJumpTags = (dir: JumpDir) => {
      if (!wrapperRef.current) return;
      const area = paneArea(wrapperRef.current);
      const { x: vx, y: vy, zoom } = rfRef.current.getViewport();
      const view: Rect = {
        left: (area.left - vx) / zoom, top: storedY((area.top - vy) / zoom),
        right: (area.right - vx) / zoom, bottom: storedY((area.bottom - vy) / zoom),
      };
      const from = focusedNode();
      const f = from ? toNav(from) : null;
      const origin = f
        ? { x: f.x + f.w / 2, y: f.y + f.h / 2 }
        : { x: (view.left + view.right) / 2, y: (view.top + view.bottom) / 2 };
      const navs = nodesRef.current.filter(n => !hiddenByFoldRef.current.has(n.id)).map(toNav);
      const near = nodesInDirection(navs, origin, view, dir);
      const { leader, jumpLabels } = vimSettings();
      const labels = assignLabels(near.length, jumpLabels, leader);
      if (labels.length === 0) return;
      const targets = near.slice(0, labels.length);
      jumpRef.current = { labels, ids: targets.map(n => n.id), typed: '' };
      document.documentElement.setAttribute(G_BADGES_ATTR, '1');
      setJumpShown({ tags: targets.map((n, i) => ({ id: n.id, label: labels[i], x: n.x, y: n.y + nodeShift(n.id) })), typed: '' });
    };

    // - leader leader a: the looking glass (LookingGlass.tsx, glassLayout.ts fisheye): the whole canvas on the
    //   pane as one map made when it opens, a lens on the focused node (or the middle of the view), every node
    //   but the focused one tagged. h/j/k/l move the focus there as on the canvas, so no tag uses them.
    // - where h/j/k/l go from `from` in the glass: the whole canvas is in view, so j/k go on past sections with
    //   nothing in reach, and failing all else to any node that way
    const glassTarget = (from: Node, dir: NavDir) =>
      findNearestNode(toNav(from), dir, { nodes: nodesRef.current.map(toNav), lanes: lanesRef.current, skipSections: true, anyLast: true });
    const glassTargets = (from: Node) => (['left', 'right', 'up', 'down'] as const).flatMap(dir => {
      const id = glassTarget(from, dir);
      return id ? [{ dir, id }] : [];
    });
    const glassTags = (boxes: { id: string; x: number; y: number }[], labelOf: Map<string, string>, typed: string, W: number, H: number, avoid: GlassRect[] = []) =>
      // - a tag is its label's characters of 12px monospace plus 8px of padding wide, 16px high (.skena-jump-tag),
      //   at its node's top-left corner, moved up or down off the tags placed before it and off `avoid`
      placeTags(boxes.map(b => ({ id: b.id, x: b.x + 1, y: b.y + 1, w: (labelOf.get(b.id)!.length - typed.length) * 7.3 + 8, h: 16, axis: 'y' as const })), W, H, undefined, 16, avoid)
        .map((t, i) => ({ id: boxes[i].id, label: labelOf.get(boxes[i].id)!, x: t.x, y: t.y }));

    // - `step`: an h/j/k/l step inside the open glass; the nodes and their map are the ones it opened with, only
    //   the lens moves (glassLayout.ts fisheye)
    const showGlass = (focusId?: string, step = false) => {
      if (!wrapperRef.current) return;
      // - the chat's conversation panel is hidden while the glass is open (chat-console.css), its own
      //   open or folded state untouched; before the area is measured, so the glass gets its room
      document.documentElement.setAttribute(GLASS_ATTR, '1');
      forgetPaneArea();
      // - the part of the pane above the chat console: nodes under it could not be seen
      const area = paneArea(wrapperRef.current);
      const W = area.right, H = area.bottom;
      const { x: tx, y: ty, zoom } = rfRef.current.getViewport();
      const opened = step ? glassFullRef.current : null;
      const openedIds = opened ? new Set(opened.gnodes.map(g => g.id)) : null;
      const shownNodes = nodesRef.current.filter(n => (openedIds ? openedIds.has(n.id) : !hiddenByFoldRef.current.has(n.id)));
      const gnodes: GlassNode[] = opened?.gnodes ?? shownNodes.map(n => {
        const b = toNav(n);
        return { id: n.id, x: b.x, y: b.y + nodeShift(n.id), w: b.w, h: b.h };
      });
      const map = opened?.map ?? glassMap(gnodes, glassLens());
      // - a step in the glass names the node it focused: the nodes' selection has not been drawn yet
      const focusedId = focusId ?? nodesRef.current.find(n => n.selected)?.id ?? null;
      const at = gnodes.find(g => g.id === focusedId) ?? { x: (W / 2 - tx) / zoom, y: (H / 2 - ty) / zoom, w: 0, h: 0 };
      // - where h/j/k/l go from the focused node, an arrow to each
      const focusNode = focusedId ? nodesRef.current.find(n => n.id === focusedId) : undefined;
      const shownIds = new Set(gnodes.map(g => g.id));
      const next = focusNode ? glassTargets(focusNode).filter(t => shownIds.has(t.id)) : [];
      const t0 = performance.now();
      const fe = fisheye(gnodes, at, W, H, glassLens(), map, next.map(t => t.id));
      const t1 = performance.now();
      // - the edges between the nodes as drawn, square out of and into the sides the canvas draws them on
      const gnodeOf = new Map(gnodes.map(g => [g.id, g]));
      const boxOf = new Map(fe.boxes.map(b => [b.id, b]));
      const paths: [number, number][][] = [];
      for (const e of edgesRef.current) {
        const sg = gnodeOf.get(e.source), tg = gnodeOf.get(e.target);
        const sb = boxOf.get(e.source), tb = boxOf.get(e.target);
        if (!sg || !tg || !sb || !tb) continue;
        const route = drawnRoutesRef.current.get(e.id);
        const sSide = route?.sourceSide ?? sideOfHandle(e.sourceHandle) ?? facingSide(sg, tg);
        const tSide = route?.targetSide ?? sideOfHandle(e.targetHandle) ?? facingSide(tg, sg);
        paths.push(connector(sb, sSide, tb, tSide));
      }
      const t2 = performance.now();
      // - every node's own tag, kept in the .canvas file: the nodes without one get one now (nodeJumpTags.ts),
      //   and the file is saved once with them
      const { leader, jumpLabels } = vimSettings();
      const notNav = (chars: string[]) => chars.filter(c => !GLASS_NAV_KEYS.has(c));
      const own = notNav(usableChars(jumpLabels, leader));
      const keys = own.length >= 2 ? own : notNav(usableChars(DEFAULT_JUMP_LABELS, leader));
      const tagged = canvasRef.current.nodes.filter(n => !isGroup(n));
      let memory = jumpTagMemory.get(canvasPath);
      if (!memory) jumpTagMemory.set(canvasPath, memory = new Map());
      const tags = assignJumpTags(tagged.map(n => ({ id: n.id, x: n.x, y: n.y, tag: n.jumpTag })), keys, memory);
      for (const [id, t] of tags) memory.set(id, t);
      if (tagged.some(n => tags.get(n.id) !== n.jumpTag)) {
        canvasRef.current = {
          ...canvasRef.current,
          nodes: canvasRef.current.nodes.map(n => (tags.has(n.id) && tags.get(n.id) !== n.jumpTag ? { ...n, jumpTag: tags.get(n.id) } : n)),
        };
        setNodes(nds => nds.map(n => (tags.has(n.id) && tags.get(n.id) !== (n.data as { jumpTag?: string }).jumpTag ? { ...n, data: { ...n.data, jumpTag: tags.get(n.id) } } : n)));
        scheduleSave();
      }
      // - one-key tags first, then the bigger nodes, so they take their spots before the rest crowd them
      // - the cross shows the key that goes there in place of its own tag
      const navKey = { left: 'h', down: 'j', up: 'k', right: 'l' } as const;
      const navLabel = new Map(next.map(t => [t.id, navKey[t.dir]]));
      const targets = fe.boxes.filter(b => b.id !== focusedId && !navLabel.has(b.id) && tags.has(b.id))
        .sort((a, b) => tags.get(a.id)!.length - tags.get(b.id)!.length || b.w * b.h - a.w * a.h);
      if (targets.length === 0 && next.length === 0) { document.documentElement.removeAttribute(GLASS_ATTR); return; }
      const labels = targets.map(t => tags.get(t.id)!);
      jumpRef.current = { labels, ids: targets.map(t => t.id), typed: '' };
      document.documentElement.setAttribute(G_BADGES_ATTR, '1');
      glassOpenRef.current = true;
      const labelOf = new Map(targets.map((t, i) => [t.id, labels[i]]));
      const full: GlassShown = {
        boxes: fe.boxes,
        nodes: new Map(shownNodes.map(n => {
          const b = toNav(n);
          return [n.id, { w: b.w, h: b.h, type: n.type ?? '', color: (n.data as { accentColor?: string }).accentColor }];
        })),
        paths,
        focusedId,
        next,
        nextScale: new Map(next.flatMap(t => {
          const g = gnodeOf.get(t.id);
          return g ? [[t.id, focusedScale(g.w, g.h, W, H, glassLens())] as const] : [];
        })),
        // - the cross's own key tags at their top-left corners; no other tag over the focused node or the cross
        tags: [
          ...fe.boxes.filter(b => navLabel.has(b.id)).map(b => ({ id: b.id, label: navLabel.get(b.id)!, x: b.x + 1, y: b.y + 1, nav: true })),
          ...glassTags(targets, labelOf, '', W, H, fe.boxes.filter(b => b.id === focusedId || navLabel.has(b.id))),
        ],
        typed: '',
      };
      glassFullRef.current = { shown: full, W, H, gnodes, map, at, labelOf };
      if (timingOn()) timingNote(`glass open: ${gnodes.length} nodes, layout ${Math.round(t1 - t0)} ms, ${paths.length} edges ${Math.round(t2 - t1)} ms, tags ${Math.round(performance.now() - t2)} ms`);
      setGlassShown(full);
    };

    /**
     * The looking glass after the first key of a two-key tag: only the nodes whose tag starts with it (and the
     * focused one), laid out again on the whole pane, so they come out bigger; no edges, as most of their
     * ends are gone.
     */
    const narrowGlass = (prefix: string): GlassShown | null => {
      const full = glassFullRef.current;
      if (!full) return null;
      const { shown, W, H, gnodes, at, labelOf } = full;
      const kept = gnodes.filter(g => g.id === shown.focusedId || labelOf.get(g.id)?.startsWith(prefix));
      const fe = fisheye(kept, at, W, H, glassLens());
      const targets = fe.boxes.filter(b => labelOf.get(b.id)?.startsWith(prefix));
      return { ...shown, boxes: fe.boxes, paths: [], next: [], tags: glassTags(targets, labelOf, prefix, W, H), typed: prefix };
    };

    // - a key while the tags are shown: a whole label focuses its node as h/j/k/l would, a first
    //   character keeps the tags that start with it (in the looking glass, only their markers, stretched over
    //   the band), Backspace drops what was typed, Esc or any other key closes them and does nothing else
    // - the looking glass's camera moves (a preview, the way back) do not close it as a pan does
    const glassCamera = (v: { x: number; y: number; zoom: number }) => {
      glassMovingRef.current = true;
      try { rfRef.current.setViewport(v, { duration: 0 }); } finally { glassMovingRef.current = false; }
    };

    // - a tag typed in the looking glass: the node centred at zoom 1 (its top-left part when it does not
    //   fit), the glass hidden until Esc brings it back; Enter focuses the node there
    const previewFromGlass = (id: string) => {
      const n = nodesRef.current.find(x => x.id === id);
      if (!n || !wrapperRef.current) { closeJump(); revealAndFocus(id); return; }
      const area = paneArea(wrapperRef.current);
      const b = toNav(n);
      // - drawn y at zoom 1, the preview's: the section bands above it shift it by an amount that depends on
      //   the zoom, and the glass is open at another one
      const y0 = b.y + nodeShift(n.id, 1);
      const margin = 24;
      const x = b.w > area.right - 2 * margin ? margin - b.x : area.right / 2 - (b.x + b.w / 2);
      const y = b.h > area.bottom - 2 * margin ? margin - y0 : area.bottom / 2 - (y0 + b.h / 2);
      glassPreviewRef.current = { id, back: rfRef.current.getViewport() };
      // - where the node lands at zoom 1, in pane px, for the blinking frame that marks it
      setGlassPreview({ id, rect: { x: b.x + x, y: y0 + y, w: b.w, h: b.h } });
      glassCamera({ x, y, zoom: 1 });
    };

    const readJumpKey = (e: KeyboardEvent) => {
      const shown = jumpRef.current;
      if (!shown) return;
      const preview = glassPreviewRef.current;
      if (preview) {
        if (e.key === 'Enter') {
          closeJump();
          focusNodeById(preview.id);
        } else if (e.key === 'Escape') {
          // - back to the looking glass as it was: the camera it was laid out for, every tag again
          glassPreviewRef.current = null;
          setGlassPreview(null);
          glassCamera(preview.back);
          jumpRef.current = { ...shown, typed: '' };
          setGlassShown(glassFullRef.current?.shown ?? null);
        }
        return;
      }
      // - Enter in the looking glass: it closes with the view centred on its focused node, at the zoom it has
      if (glassOpenRef.current && e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        const id = glassFullRef.current?.shown.focusedId;
        closeJump();
        const n = id ? nodesRef.current.find(x => x.id === id) : undefined;
        if (n && wrapperRef.current) {
          const area = paneArea(wrapperRef.current);
          const { zoom } = rfRef.current.getViewport();
          const b = toNav(n);
          const c = clampCam(
            (area.left + area.right) / 2 - (b.x + b.w / 2) * zoom,
            (area.top + area.bottom) / 2 - (b.y + nodeShift(n.id) + b.h / 2) * zoom,
            zoom,
          );
          asReveal(() => rfRef.current.setViewport({ x: c.x, y: c.y, zoom }, { duration: CAMERA_MS }));
        }
        return;
      }
      // - h/j/k/l (and the arrows) in the looking glass: the focus moves as on the canvas (the view follows it
      //   underneath, the step goes into the focus history) and the glass's lens moves to it over the same map
      if (glassOpenRef.current && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && (GLASS_NAV_KEYS.has(e.key) || e.key.startsWith('Arrow'))) {
        const dir = keyToDir(e.key);
        // - the glass's own focused node: steps typed faster than React draws the selection start from it
        const focusId = glassFullRef.current?.shown.focusedId;
        const current = nodesRef.current.find(n => (focusId ? n.id === focusId : n.selected));
        const target = dir && current ? glassTarget(current, dir) : null;
        if (target) {
          glassMovingRef.current = true;
          try { focusNodeById(target); } finally { glassMovingRef.current = false; }
          showGlass(target, true);
        }
        return;
      }
      // - Backspace: the keys typed so far dropped, every tag again (the whole looking glass)
      if (e.key === 'Backspace' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (shown.typed === '') return;
        jumpRef.current = { ...shown, typed: '' };
        setJumpShown(s => (s ? { ...s, typed: '' } : s));
        if (glassOpenRef.current) setGlassShown(glassFullRef.current?.shown ?? null);
        return;
      }
      const m = labelKey(shown.labels, shown.typed, { key: e.key, ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey });
      if (m.kind === 'ignore') return;
      if (m.kind === 'narrow') {
        jumpRef.current = { ...shown, typed: m.prefix };
        setJumpShown(s => (s ? { ...s, typed: m.prefix } : s));
        if (glassOpenRef.current) setGlassShown(narrowGlass(m.prefix));
        return;
      }
      if (m.kind === 'jump' && glassOpenRef.current) { previewFromGlass(shown.ids[m.index]); return; }
      closeJump();
      if (m.kind === 'jump') revealAndFocus(shown.ids[m.index]);
    };

    // - 00, Alt+X i: the kernel the focused node (else the one focused last) runs on, as a run would find it
    //   (an edge to a kernel node, else its section's kernel)
    const kernelKey = (action: 'restart' | 'interrupt') => {
      const id = focusedNode()?.id ?? lastFocusedNodeId.get(canvasPath);
      const kid = id ? resolveCellKernel(id, cellKernelView(canvasRef.current)) : null;
      if (!kid) { vscodePostMessage({ type: 'showWarning', text: 'Skena: the focused node has no kernel.' }); return; }
      vscodePostMessage({ type: 'kernelAction', action, kernelNodeId: kid });
    };

    // - the section the keys act on: the selected band's, the focused node's, or — after a fold
    //   dropped the selection — the one holding the node focused last
    const currentLane = () => {
      const band = selectedBandRef.current;
      if (band !== null) return derivedLanesRef.current.find(l => l.id === band);
      const id = focusedNode()?.id ?? lastFocusedNodeId.get(canvasPath);
      if (!id) return undefined;
      return derivedLanesRef.current.find(l => l.memberIds.includes(id));
    };

    // - gg / G: the first / last member of the current section, read in canvas order (y, then x). No
    //   focused node is not a reason to stop: currentLane falls back to the node focused last, as
    //   ( and ) do, so the keys still work after a fold dropped the selection.
    const jumpInSection = (which: 'first' | 'last') => {
      const current = focusedNode();
      const lane = currentLane();
      if (!lane) return;
      const ids = new Set(lane.memberIds);
      const members = nodesRef.current
        .filter(n => ids.has(n.id) && !hiddenByFoldRef.current.has(n.id))
        .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);
      const target = which === 'first' ? members[0] : members[members.length - 1];
      if (target && target.id !== current?.id) focusNodeById(target.id);
    };

    // - Ctrl+D / Ctrl+U: the next section down / up from the selected band, from the focused node's
    //   section, or with neither from the section at the view centre. A folded one is selected as a
    //   band, an open one focuses its first node (stepSection); nothing past the first or last section.
    const stepSectionKey = (dir: 'up' | 'down') => {
      const lanes = derivedLanesRef.current;
      const band = selectedBandRef.current;
      const focused = focusedNode();
      let from = band !== null ? lanes.findIndex(l => l.id === band)
        : focused ? lanes.findIndex(l => l.memberIds.includes(focused.id)) : -1;
      if (from < 0) {
        const view = flowView();
        if (!view) return;
        from = sectionIndexAtY(lanes, (view.top + view.bottom) / 2);
      }
      const t = from < 0 ? null : stepSection(lanes, from, dir, nodesRef.current.map(toNav), hiddenByFoldRef.current);
      if (!t) return;
      if (t.kind === 'band') selectBand(t.laneId); else focusNodeById(t.nodeId);
    };

    // - add a node off the focused node in the given direction (Alt+X chord target)
    const requestAddNodeInDirection = (key: 'H' | 'J' | 'K' | 'L') => {
      const current = nodesRef.current.find(n => n.selected);
      if (!current) return;
      const cw = Number(current.style?.width  ?? 400);
      const ch = Number(current.style?.height ?? 300);
      const nw = NEW_NODE_W, nh = NEW_NODE_H, GAP = NEW_NODE_GAP;
      type PD = -1 | 0 | 1;
      const dirMap: Record<string, { dx: number; dy: number; pushX: PD; pushY: PD; fromSide: NodeSide; toSide: NodeSide }> = {
        L: { dx:  cw + GAP, dy: 0,         pushX:  1, pushY:  0, fromSide: 'right',  toSide: 'left'   },
        H: { dx: -nw - GAP, dy: 0,         pushX: -1, pushY:  0, fromSide: 'left',   toSide: 'right'  },
        J: { dx: 0,         dy:  ch + GAP, pushX:  0, pushY:  1, fromSide: 'bottom', toSide: 'top'    },
        K: { dx: 0,         dy: -nh - GAP, pushX:  0, pushY: -1, fromSide: 'top',    toSide: 'bottom' },
      };
      const { dx, dy, pushX, pushY, fromSide, toSide } = dirMap[key];
      // - in a section the engine owns the spot: J is the next member of the anchor's own column,
      //   whatever the anchor is; L / H off a code cell take the slot `forkOf` gives (L: the nearest
      //   column past its output column that holds a code cell, under the cell's own output when that
      //   is in the way, else a new pair right of its pair; H: a new pair left of its column). Everything else takes the column slot beside or above the
      //   anchor and lets the pack sort it out — a slot another node holds puts the new node under
      //   that occupant, and on an exact y tie the mover wins and the occupant moves down. No room
      //   before the origin (a left fork, H off the first column, K off the first row) is refused:
      //   nothing is added.
      //   No section: the free-slot search, as before.
      const section = engineNodesOf({ nodeId: current.id });
      let slot: { x: number; y: number } | null = null;
      if (section) {
        slot = isMosaic(canvasRef.current) ? mosaicSlot(section, current.id, key) : (key === 'L' || key === 'H') && current.type === 'code'
          ? forkOf(section, current.id, key === 'L' ? 'right' : 'left', NODE_SIZE.code.w)
          : key === 'J'
            ? insertAfter(section, current.id)
            : directionSlot(key, { x: current.position.x, y: current.position.y, w: cw }, nw, nh);
        if (!slot) return;
      }
      const { x, y } = slot ?? findFreePosition(nodesRef.current, current.position.x + dx, current.position.y + dy, nw, nh, pushX, pushY);
      const w = slot ? NODE_SIZE.code.w : nw;
      const h = nh;   // - a text note's height; the host gives a code cell its own
      // - go through the host so the "New text note / New URL / vault / workspace" picker opens (choose
      //   what to add); pass width/height so the chosen node gets the directional-add size.
      vscodePostMessage({ type: 'addNodeRequest', position: { x, y }, width: w, height: h, fromNodeId: current.id, fromSide, toSide, ...(key === 'J' && slot ? { inserted: true } : {}) });
    };

    // - scroll the focused node's content (Shift+hjkl); returns false if nothing scrollable
    const scrollFocusedNode = (key: 'H' | 'J' | 'K' | 'L'): boolean => {
      const focused = nodesRef.current.find(n => n.selected);
      if (!focused) return false;
      const nodeEl   = document.querySelector(`.react-flow__node[data-id="${focused.id}"]`);
      const scrollEl = nodeEl?.querySelector('.skena-scrollable') as HTMLElement | null;
      if (!scrollEl) return false;
      const vScrollable = scrollEl.scrollHeight > scrollEl.clientHeight + 1;
      const hScrollable = scrollEl.scrollWidth  > scrollEl.clientWidth  + 1;
      const vStep = scrollEl.clientHeight / 4;
      const hStep = scrollEl.clientWidth  / 4;
      switch (key) {
        case 'J': if (vScrollable) { scrollEl.scrollBy({ top:  vStep, behavior: 'smooth' }); return true; } break;
        case 'K': if (vScrollable) { scrollEl.scrollBy({ top: -vStep, behavior: 'smooth' }); return true; } break;
        case 'L': if (hScrollable) { scrollEl.scrollBy({ left:  hStep, behavior: 'smooth' }); return true; } break;
        case 'H': if (hScrollable) { scrollEl.scrollBy({ left: -hStep, behavior: 'smooth' }); return true; } break;
      }
      return false;
    };

    const handler = (e: KeyboardEvent) => {
      // - typing target: while focused in Monaco / an input, the editor owns its keys
      const active = document.activeElement;
      const inField =
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        !!active?.closest('.monaco-editor');
      // - an input or dialog taken off the page with the focus in it leaves a caret with no event
      if (!inField) dropStrayCaret();

      // - the knowledge dialog owns the keyboard while it is open: Esc closes it, Ctrl+F puts the
      // - focus back in its input, Ctrl+J/K move the highlight from wherever the focus sits in the
      // - dialog, and every other key stops here rather than reaching the canvas
      // - (a click on a result row or the preview leaves no input focused, so inField is false)
      if (knowledgeOpenRef.current) {
        if (e.key === 'Escape') { e.preventDefault(); closeKnowledge(); return; }
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === 'f') {
          e.preventDefault();
          window.dispatchEvent(new CustomEvent('skena:knowledgeFocus'));
        }
        // - when the input has focus, its own onKeyDown already moved the highlight and called
        // - preventDefault; only dispatch here for the case where focus sits elsewhere in the
        // - dialog (a result row, the preview), or this doubles the move
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'j' || e.key === 'k') && !e.defaultPrevented) {
          e.preventDefault();
          window.dispatchEvent(new CustomEvent('skena:knowledgeMove', { detail: { by: e.key === 'j' ? 1 : -1 } }));
        }
        return;
      }

      // - Ctrl+F: search the knowledge servers. NOT while editing — an editor needs its own find.
      if (!inField && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === 'f') {
        e.preventDefault();
        knowledgeAtRef.current = null;
        setKnowledgeOpen(true);
        return;
      }

      // - /: open the find-in-canvas bar. But NOT while editing — an editor needs its own `/`
      // - (vim search), else `/` blurs the cell and exits edit mode.
      if (!inField && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key === '/') {
        e.preventDefault();
        setSearchOpen(true);
        return;
      }

      // - don't intercept while user is typing in Monaco, an input, or textarea
      if (inField) { leaderHeldRef.current = 0; return; }

      // ── vim marks: consume second key of m{x} / `{x} sequence ──────────────
      if (pendingMarkRef.current !== null) {
        // - modifier + key is not a register (e.g. Ctrl+M opens panel, not register 'm')
        if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key.length === 1 || e.key === 'Escape')) {
          e.preventDefault();
          if (markTimerRef.current) { clearTimeout(markTimerRef.current); markTimerRef.current = null; }

          if (e.key !== 'Escape') {
            const reg = e.key;
            if (pendingMarkRef.current === 'set' || pendingMarkRef.current === 'unset') {
              // - m{x}: the focused node (and the view) added to list x; dm{x}: taken out of it
              const focused = nodesRef.current.find(n => n.selected);
              if (focused) {
                markListsRef.current = pendingMarkRef.current === 'set'
                  ? addMark(markListsRef.current, reg, { nodeId: focused.id, viewport: rfRef.current.getViewport() })
                  : removeMark(markListsRef.current, reg, focused.id);
                vscodePostMessage({ type: 'saveMarks', marks: markListsRef.current });
              }
            } else {
              // - `{x}: a named mark animates the camera and focuses; `` ` ` `` goes to the previous node
              jumpToRegister(reg);
            }
          }
          pendingMarkRef.current = null;
        }
        return;
      }

      // ── Alt+X chord: consume second key (h/j/k/l → add node in that direction, 0 → kernel picker, i → interrupt) ──
      if (chordRef.current) {
        if (chordTimerRef.current) { clearTimeout(chordTimerRef.current); chordTimerRef.current = null; }
        chordRef.current = false;
        e.preventDefault();
        const plain = !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
        if (plain && ['h', 'j', 'k', 'l'].includes(e.key)) {
          requestAddNodeInDirection(e.key.toUpperCase() as 'H' | 'J' | 'K' | 'L');
        } else if (plain && e.key === 'i') {
          // - Alt+X i: interrupt the kernel the focused node runs on
          kernelKey('interrupt');
        } else if (plain && e.key === '0') {
          // - Alt+X 0: the kernel picker of the focused node's section
          const lane = currentLane();
          if (lane) setKernelPick(p => ({ laneId: lane.id, seq: (p?.seq ?? 0) + 1 }));
          else vscodePostMessage({ type: 'showWarning', text: 'Skena: the focused node is not in a section.' });
        }
        // - any other key silently cancels the chord (swallowed, no action)
        return;
      }

      // - the key after a g that showed nothing (gCapture takes it while badges are shown): a second
      //   g goes to the section top, any other key cancels the chord and is then handled normally,
      //   so plain h still navigates left
      if (readGKey(e)) return;

      // - leader leader h/j/k/l shows the jump tags. The leader followed by any other key is dropped
      //   and that key is handled below as usual. Held leaders count only when this is the very next
      //   key after the last one; a key stopped before it got here has ended the sequence.
      const held = keydownCount === leaderAtRef.current + 1 ? leaderHeldRef.current : 0;
      const lead = leaderStep(held, { key: e.key, ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey }, vimSettings().leader);
      if (lead.do === 'hold') { e.preventDefault(); leaderHeldRef.current = lead.next; leaderAtRef.current = keydownCount; return; }
      if (lead.do === 'show') { e.preventDefault(); leaderHeldRef.current = 0; showJumpTags(lead.dir); return; }
      if (lead.do === 'glass') { e.preventDefault(); leaderHeldRef.current = 0; showGlass(); return; }
      if (lead.do === 'release') leaderHeldRef.current = 0;

      // - g: arm the chord. Nothing happens on its own, so a stray g is harmless.
      if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key === 'g') {
        armG();
        return;
      }

      // - G: the last member of the current section (gg is the first)
      if (!e.ctrlKey && !e.metaKey && e.shiftKey && !e.altKey && e.key === 'G') {
        e.preventDefault();
        jumpInSection('last');
        return;
      }

      // - Shift+( / Shift+) : fold / unfold the current section — the rail chevron's own action, so
      //   both paths share the history entry
      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === '(' || e.key === ')')) {
        const lane = currentLane();
        if (lane && !!lane.folded === (e.key === ')')) {
          e.preventDefault();
          foldLaneRef.current(lane.id);
        }
        return;
      }

      // - Alt+X: arm the chord (next h/j/k/l adds a node off the focused node, 0 picks the kernel, i interrupts)
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'x' || e.key === 'X')) {
        e.preventDefault();
        chordRef.current = true;
        if (chordTimerRef.current) clearTimeout(chordTimerRef.current);
        chordTimerRef.current = setTimeout(() => { chordRef.current = false; }, 2000);
        return;
      }

      // - Ctrl+M: open bookmarks panel
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === 'm') {
        e.preventDefault();
        setMarksOpen(true);
        return;
      }

      // - Ctrl+D / Ctrl+U: section down / up. Ctrl+E / Ctrl+Y scroll the focused node (scrollCapture).
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'u' || e.key === 'd')) {
        e.preventDefault();
        stepSectionKey(e.key === 'd' ? 'down' : 'up');
        return;
      }

      // - a selected band: Enter unfolds it and focuses its first node, Esc drops it, h/j/k/l go to
      //   the nearest visible node that way from it
      const band = selectedBandRef.current;
      if (band !== null && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        if (e.key === 'Enter') { e.preventDefault(); goToSectionRef.current(band); return; }
        if (e.key === 'Escape') { e.preventDefault(); setSelectedBand(null); return; }
        const bandDir = keyToDir(e.key);
        const lane = derivedLanesRef.current.find(l => l.id === band);
        if (bandDir && lane) {
          e.preventDefault();
          const target = findNearestNode(bandNavBox(lane), bandDir, { nodes: nodesRef.current.map(toNav), lanes: lanesRef.current });
          if (target) focusNodeById(target);
          return;
        }
      }

      // - z / Z: zoom in / out centred on viewport centre
      if (!e.ctrlKey && !e.metaKey && !e.shiftKey && e.key === 'z') {
        e.preventDefault();
        const STEP = 0.15;
        const { x: tx, y: ty, zoom } = rfRef.current.getViewport();
        const newZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom * (1 + STEP)));
        const scale   = newZoom / zoom;
        const cx = window.innerWidth  / 2;
        const cy = window.innerHeight / 2;
        let newTx = cx - (cx - tx) * scale;
        let newTy = anchoredY(cy, ty, zoom, newZoom);

        // - keep the WHOLE focused node in view after zoom-in when it fits (pan just enough); if
        //   it's larger than the viewport on an axis, leave that axis alone (can't fit it)
        const focused = nodesRef.current.find(n => n.selected);
        if (focused) {
          const nw = Number(focused.style?.width  ?? 200);
          const nh = Number(focused.style?.height ?? 150);
          const M  = 40; // - px margin from the viewport edge
          const W  = window.innerWidth, H = window.innerHeight;
          const nx1 = focused.position.x * newZoom + newTx;
          const fy = focused.position.y + nodeShift(focused.id, newZoom);
          const ny1 = fy * newZoom + newTy;
          const nx2 = (focused.position.x + nw) * newZoom + newTx;
          const ny2 = (fy + nh) * newZoom + newTy;
          if (nx2 - nx1 <= W - 2 * M) {
            if (nx1 < M)          newTx += M - nx1;
            else if (nx2 > W - M) newTx -= nx2 - (W - M);
          }
          if (ny2 - ny1 <= H - 2 * M) {
            if (ny1 < M)          newTy += M - ny1;
            else if (ny2 > H - M) newTy -= ny2 - (H - M);
          }
        }

        const cZoomIn = clampCam(newTx, newTy, newZoom);
        rfRef.current.setViewport({ x: cZoomIn.x, y: cZoomIn.y, zoom: newZoom });
        return;
      }
      if (!e.ctrlKey && !e.metaKey && e.shiftKey && e.key === 'Z') {
        e.preventDefault();
        const STEP = 0.15;
        const { x: tx, y: ty, zoom } = rfRef.current.getViewport();
        const newZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom / (1 + STEP)));
        const scale   = newZoom / zoom;
        const cx = window.innerWidth  / 2;
        const cy = window.innerHeight / 2;
        const zx = cx - (cx - tx) * scale;
        const zy = anchoredY(cy, ty, zoom, newZoom);
        const c  = clampCam(zx, zy, newZoom);
        rfRef.current.setViewport({ x: c.x, y: c.y, zoom: newZoom });
        return;
      }
      // - Home: pan to the content's top-left, keeping the current zoom (pan-only invariant), with a
      //   one-grid breathing margin at the left.
      if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key === 'Home') {
        e.preventDefault();
        const { zoom } = rfRef.current.getViewport();
        const framed = nodesRef.current;
        if (!framed.length) return;
        const minX = Math.min(...framed.map(n => n.position.x));
        const minY = Math.min(...framed.map(n => n.position.y + nodeShift(n.id)));
        const c = clampCam((ORIGIN_GUTTER - minX) * zoom, (ORIGIN_GUTTER - minY) * zoom, zoom);
        rfRef.current.setViewport({ x: c.x, y: c.y, zoom }, { duration: CAMERA_MS });
        return;
      }

      // - Alt+Shift+C: centre the focused node on the pane at READABLE_ZOOM — a code cell's text is
      // - sized in --vscode-editor-font-size, so zoom 1 reads exactly like the VS Code editor.
      if (!e.ctrlKey && !e.metaKey && e.shiftKey && e.altKey && e.key === 'C') {
        const focused = nodesRef.current.find(n => n.selected);
        if (focused) {
          e.preventDefault();
          if (!wrapperRef.current) return;   // - the pane sits right of the rail; without it there is no centre
          const rect = wrapperRef.current.getBoundingClientRect();
          const nw   = focused.measured?.width  ?? Number(focused.style?.width  ?? 200);
          const nh   = focused.measured?.height ?? Number(focused.style?.height ?? 150);
          const zoom = READABLE_ZOOM;
          const cAltShiftC = clampCam(
            rect.width  / 2 - (focused.position.x + nw / 2) * zoom,
            rect.height / 2 - (focused.position.y + nodeShift(focused.id, zoom) + nh / 2) * zoom,
            zoom,
          );
          rfRef.current.setViewport({ x: cAltShiftC.x, y: cAltShiftC.y, zoom }, { duration: CAMERA_MS });
        }
        return;
      }

      // - Shift+C: pan viewport to centre on the focused node (zoom unchanged)
      if (!e.ctrlKey && !e.metaKey && e.shiftKey && !e.altKey && e.key === 'C') {
        const focused = nodesRef.current.find(n => n.selected);
        if (focused) {
          e.preventDefault();
          if (!wrapperRef.current) return;
          const rect = wrapperRef.current.getBoundingClientRect();
          const nw  = Number(focused.style?.width  ?? 200);
          const nh  = Number(focused.style?.height ?? 150);
          const { zoom } = rfRef.current.getViewport();
          const cShiftC = clampCam(
            rect.width  / 2 - (focused.position.x + nw / 2) * zoom,
            rect.height / 2 - (focused.position.y + nodeShift(focused.id) + nh / 2) * zoom,
            zoom,
          );
          rfRef.current.setViewport({ x: cShiftC.x, y: cShiftC.y, zoom }, { duration: CAMERA_MS });
        }
        return;
      }

      // - Ctrl+Shift+{H,L}: add empty text node left/right via keydown.
      // - J and K are NOT handled here — VS Code fires the command (skena.addTextNodeDown/Up)
      // - AND delivers the keydown to the webview, which would cause double node creation.
      // - J/K arrive exclusively through the skena:addTextNodeTrigger event handler below.
      if (e.ctrlKey && e.shiftKey && ['H', 'L'].includes(e.key)) {
        if (!nodesRef.current.some(n => n.selected)) return;
        e.preventDefault();
        addNodeInDirection(e.key as 'H' | 'L');
        return;
      }

      // - Shift+Alt+{h,j,k,l} (viewport pan) is handled by the capture-phase
      // - panCapture listener below — no branch here (double-delivery rule)

      // - Shift+{H,J,K,L}: move pinned nodes if any are pinned, otherwise scroll inside
      // - the focused node's content (add-node moved to the Alt+X chord)
      if (e.shiftKey && !e.altKey && ['H', 'J', 'K', 'L'].includes(e.key)) {
        // - if any nodes are space-pinned, shift+hjkl moves them by one grid step
        if (spaceSelectedRef.current.size > 0) {
          e.preventDefault();
          pushHistory();
          if (isMosaic(canvasRef.current)) {
            // - J/K swap a pinned node with its neighbour in the column, H/L move it to the next column
            const key = e.key as 'H' | 'J' | 'K' | 'L';
            const from = new Map<string, { x: number; y: number }>();
            const to = new Map<string, { x: number; y: number }>();
            // - a pinned output moves with its code cell: the cell is what moves
            const cells = new Set([...spaceSelectedRef.current].map(id =>
              canvasRef.current.nodes.find(n => n.type === 'code' && n.outputNodeId === id)?.id ?? id));
            for (const id of cells) {
              const around = engineNodesOf({ nodeId: id });
              const cn = canvasRef.current.nodes.find(n => n.id === id);
              const lane = derivedLanesRef.current.find(l => l.memberIds.includes(id));
              const p = around && cn && mosaicStep(around, id, key, lane ? rowOf(lane.y) : 0);
              if (cn && p) { from.set(id, { x: cn.x, y: cn.y }); to.set(id, p); }
            }
            if (to.size === 0) return;
            canvasRef.current = { ...canvasRef.current, nodes: canvasRef.current.nodes.map(cn => (to.has(cn.id) ? { ...cn, ...to.get(cn.id)! } : cn)) };
            setNodes(nds => nds.map(n => (to.has(n.id) ? { ...n, position: to.get(n.id)! } : n)));
            runEngineAfterMove(new Set(to.keys()), from);
            return;
          }
          const dirMap: Record<string, { x: number; y: number }> = {
            H: { x: -GRID, y: 0 }, L: { x: GRID, y: 0 },
            J: { x: 0, y: GRID },  K: { x: 0, y: -GRID },
          };
          const delta = dirMap[e.key];
          // - clamp each pinned node to the origin so a keyboard move can't push it into negative
          //   space, mirroring the drag/creation clamp (the bounded-canvas invariant)
          const pinnedIds = new Set(spaceSelectedRef.current);
          const at = new Map<string, { x: number; y: number }>();
          for (const cn of canvasRef.current.nodes) {
            if (pinnedIds.has(cn.id)) at.set(cn.id, clampToOrigin(cn.x + delta.x, cn.y + delta.y));
          }
          // - an output steps with the code cell it belongs to, same as on a drag, by the cell's
          //   POST-clamp delta: at the origin wall the cell moves less than a grid (or not at all),
          //   and an output clamped on its own would creep toward it, one step per key press. An
          //   output pinned itself is stepping already.
          for (const cn of canvasRef.current.nodes) {
            if (cn.type !== 'code' || !cn.outputNodeId || !pinnedIds.has(cn.id) || pinnedIds.has(cn.outputNodeId)) continue;
            const out = canvasRef.current.nodes.find(o => o.id === cn.outputNodeId);
            const p = at.get(cn.id);
            if (!out || !p) continue;
            const dx = p.x - cn.x, dy = p.y - cn.y;
            if (dx === 0 && dy === 0) continue;
            at.set(out.id, clampToOrigin(out.x + dx, out.y + dy));
          }
          setNodes(nds => nds.map(n => {
            const p = at.get(n.id);
            return p ? { ...n, position: p } : n;
          }));
          const from = new Map(canvasRef.current.nodes.filter(cn => at.has(cn.id)).map(cn => [cn.id, { x: cn.x, y: cn.y }] as const));
          canvasRef.current = {
            ...canvasRef.current,
            nodes: canvasRef.current.nodes.map(cn => {
              const p = at.get(cn.id);
              return p ? { ...cn, x: p.x, y: p.y } : cn;
            }),
          };
          scheduleSave();
          // - same as a mouse drop: the step may land on another node, and the engine clears it
          runEngineAfterMove(new Set(at.keys()), from);
          // - keep the moved nodes on screen, where the engine left them
          const placed = canvasRef.current.nodes.filter(cn => at.has(cn.id));
          if (placed.length) revealBox({
            x1: Math.min(...placed.map(cn => cn.x)), y1: Math.min(...placed.map(cn => cn.y)),
            x2: Math.max(...placed.map(cn => cn.x + cn.width)), y2: Math.max(...placed.map(cn => cn.y + cn.height)),
          });
          return;
        }

        // - nothing pinned → scroll the focused node's content in that direction
        e.preventDefault();
        scrollFocusedNode(e.key as 'H' | 'J' | 'K' | 'L');
        return;
      }

      // - Enter / Ctrl+Enter: open non-text selected node in VS Code editor
      // - Ctrl+Enter → modal (maximize editor group); Enter → beside preview
      if (e.key === 'Enter') {
        const current = nodesRef.current.find(n => n.selected);
        // - text nodes handle Enter themselves via their own onKeyDown
        if (!current || current.type === 'text') return;
        e.preventDefault();
        const modal = e.ctrlKey || e.metaKey;
        const d = current.data as Record<string, unknown>;
        // - a running page (an .html file node, an interactive cell): Enter puts the keys into it; Ctrl+Enter
        //   still opens the file
        if (!modal && focusLivePage(current)) return;
        if (current.type === 'file') {
          vscodePostMessage({ type: 'openFile', uri: (d.file as string) ?? '', modal });
        } else if (current.type === 'portal') {
          vscodePostMessage({ type: 'openFile', uri: (d.canvas as string) ?? '', modal });
        } else if (current.type === 'link') {
          const url = (d.url as string) ?? '';
          if (url) vscodePostMessage({ type: 'openFile', uri: url, modal });
        } else if (current.type === 'noderef') {
          const c = (d.canvas as string) ?? '', l = (d.label as string) ?? '';
          if (c && l) vscodePostMessage({ type: 'openFile', uri: `${c}#${l}` });
        } else if (current.type === 'knowledge') {
          // - the node's ↗ button: the host opens the server's web reader in the browser
          const server = (d.server as string) ?? '', uri = (d.uri as string) ?? '';
          if (server && uri) vscodePostMessage({ type: 'knowledgeOpen', server, uri });
        }
        return;
      }

      // - i: same as pressing Enter on the focused node — edit text/code nodes, open file / portal /
      //   link / noderef nodes in the VS Code editor. Guarded by !inField so a plain 'i' typed inside
      //   an editor stays a normal keystroke.
      if (!inField && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key === 'i') {
        const current = nodesRef.current.find(n => n.selected);
        if (!current) return;
        e.preventDefault();
        const d = current.data as Record<string, unknown>;
        if (focusLivePage(current)) return;
        if (current.type === 'text' || current.type === 'code') {
          window.dispatchEvent(new CustomEvent('skena:enterEdit', { detail: { id: current.id } }));
        } else if (current.type === 'file') {
          vscodePostMessage({ type: 'openFile', uri: (d.file as string) ?? '', modal: false });
        } else if (current.type === 'portal') {
          vscodePostMessage({ type: 'openFile', uri: (d.canvas as string) ?? '', modal: false });
        } else if (current.type === 'link') {
          const url = (d.url as string) ?? '';
          if (url) vscodePostMessage({ type: 'openFile', uri: url, modal: false });
        } else if (current.type === 'noderef') {
          const c = (d.canvas as string) ?? '', l = (d.label as string) ?? '';
          if (c && l) vscodePostMessage({ type: 'openFile', uri: `${c}#${l}` });
        }
        return;
      }

      // - o: add an empty text node below the focused node (mirrors `o` on a code node). Code nodes
      //   handle their own `o` (chained code cell) via CodeNode, so skip them here.
      if (!inField && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key === 'o') {
        const current = nodesRef.current.find(n => n.selected);
        if (current && current.type !== 'code') {
          e.preventDefault();
          addNodeInDirection('J');
          return;
        }
      }
      // - O: an empty text node in the focused node's place, which moves down (code cells: CodeNode's `O`)
      if (!inField && !e.ctrlKey && !e.metaKey && e.shiftKey && !e.altKey && e.key === 'O') {
        const current = nodesRef.current.find(n => n.selected);
        if (current && current.type !== 'code') {
          e.preventDefault();
          addNodeAbove(current, 'text');
          return;
        }
      }

      // - u / r: undo / redo canvas structure (vim-style, no modifier)
      if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key === 'u') {
        e.preventDefault();
        undo();
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key === 'r') {
        e.preventDefault();
        redo();
        return;
      }

      // - w / W and e / E resize the focused node by ONE grid cell, the left / top edge fixed, and go
      //   out through the same event the mouse resizer fires: that handler owns the history entry, the
      //   snap, the output clamp and the engine run, so the keyboard cannot bypass any of them.
      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'w' || e.key === 'W' || e.key === 'e' || e.key === 'E')) {
        const cur = nodesRef.current.find(nd => nd.selected);
        if (!cur) return;
        e.preventDefault();
        const wide = e.key === 'w' || e.key === 'W';
        const dir = e.key === 'w' || e.key === 'e' ? 1 : -1;
        const oldW = Number(cur.style?.width  ?? cur.width  ?? NODE_SIZE.text.w);
        const oldH = Number(cur.style?.height ?? cur.height ?? NODE_SIZE.text.h);
        // - on the mosaic one step is a whole column or row
        const mosaic = isMosaic(canvasRef.current);
        const width  = !wide ? oldW : mosaic ? spanW(Math.max(1, nearestCols(oldW) + dir)) : Math.max(GRID, snapGrid(oldW) + dir * GRID);
        const height = wide ? oldH : mosaic ? spanH(Math.max(1, nearestRows(oldH) + dir)) : Math.max(GRID, snapGrid(oldH) + dir * GRID);
        window.dispatchEvent(new CustomEvent('skena:nodeResize', {
          detail: { id: cur.id, x: cur.position.x, y: cur.position.y, width, height },
        }));
        return;
      }

      // - Alt+P: trigger pin on the currently hovered notebook output (if any)
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'p') {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('skena:altPin'));
        return;
      }

      // - m: start set-mark sequence (requires a focused node); d then m (within the dd window): take the
      //   focused node out of the list of the next key
      if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key === 'm') {
        if (nodesRef.current.some(n => n.selected)) {
          e.preventDefault();
          const unset = Date.now() - lastDPressRef.current < 400;
          if (unset) lastDPressRef.current = 0;
          pendingMarkRef.current = unset ? 'unset' : 'set';
          if (markTimerRef.current) clearTimeout(markTimerRef.current);
          markTimerRef.current = setTimeout(() => { pendingMarkRef.current = null; }, 2000);
        }
        return;
      }

      // - `` ` ``: start jump-mark sequence
      if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key === '`') {
        e.preventDefault();
        pendingMarkRef.current = 'jump';
        if (markTimerRef.current) clearTimeout(markTimerRef.current);
        markTimerRef.current = setTimeout(() => { pendingMarkRef.current = null; }, 2000);
        return;
      }

      // - yy (double-tap y within 400 ms): copy selected nodes to canvas clipboard
      if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key === 'y') {
        const now = Date.now();
        if (now - lastYPressRef.current < 400) {
          lastYPressRef.current = 0;
          e.preventDefault();
          handleCopy();
        } else {
          lastYPressRef.current = now;
        }
        return;
      }

      // - 00 (double-tap 0 within 400 ms): restart the kernel the focused node runs on; the host asks first
      //   and only for two 0s in a row: another key between them starts over (keydownCount counts every key)
      if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key === '0') {
        const now = Date.now(), last = lastZeroPressRef.current;
        if (now - last.at < 400 && last.key === keydownCount - 1) {
          lastZeroPressRef.current = { at: 0, key: -1 };
          e.preventDefault();
          kernelKey('restart');
        } else {
          lastZeroPressRef.current = { at: now, key: keydownCount };
        }
        return;
      }

      // - dd (double-tap d within 400 ms): delete selected nodes
      if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key === 'd') {
        const now = Date.now();
        if (now - lastDPressRef.current < 400) {
          lastDPressRef.current = 0;
          e.preventDefault();
          deleteSelectedNodes();
        } else {
          lastDPressRef.current = now;
        }
        return;
      }

      // - xx (double-tap x within 400 ms): remove the focused CODE node's attached output cell (if any).
      //   performDelete clears the code node's outputNodeId + edge and refocuses it, so a re-run makes
      //   a fresh output.
      if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key === 'x') {
        const now = Date.now();
        if (now - lastXPressRef.current < 400) {
          lastXPressRef.current = 0;
          const code   = nodesRef.current.find(n => n.selected && n.type === 'code');
          const cn     = code && canvasRef.current.nodes.find(n => n.id === code.id);
          const outId  = cn && ownedOutputId(canvasRef.current.nodes, canvasRef.current.edges, cn);
          const outNode = outId ? nodesRef.current.find(n => n.id === outId) : undefined;
          if (outNode) { e.preventDefault(); performDelete([outNode]); }
        } else {
          lastXPressRef.current = now;
        }
        return;
      }

      // - p: paste what was copied last in the window: nodes (yy) or a node reference (c,c), the latter as
      //   Ctrl+V pastes it
      if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key === 'p') {
        e.preventDefault();
        if (clipboard) pasteInternalClipboard();
        else if (copiedReference) pasteReferenceRef.current(copiedReference);
        return;
      }

      // - Escape: clear space-pinned selection
      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'Escape') {
        if (spaceSelectedRef.current.size > 0) {
          e.preventDefault();
          spaceSelectedRef.current = new Set();
          setNodes(nds => nds.map(n =>
            n.className === 'skena-pinned' ? { ...n, className: '' } : n
          ));
        }
        return;
      }

      // - Space: toggle space-pinned selection on the keyboard-focused node
      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === ' ') {
        const focused = nodesRef.current.find(n => n.selected);
        if (!focused) return;
        e.preventDefault();
        const next = new Set(spaceSelectedRef.current);
        if (next.has(focused.id)) {
          next.delete(focused.id);
        } else {
          next.add(focused.id);
        }
        spaceSelectedRef.current = next;
        setNodes(nds => nds.map(n => ({
          ...n,
          className: next.has(n.id) ? 'skena-pinned' : (n.className === 'skena-pinned' ? '' : n.className),
        })));
        return;
      }

      // - c,c (double-tap within 400 ms): copy a cross-canvas reference to the focused node
      // - (`<workspace-relative-path>.canvas#<label>`) — works for any node, not just files
      if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key === 'c') {
        const now = Date.now();
        if (now - lastCPressRef.current < 400) {
          // - double-c detected: copy a reference to the focused node
          lastCPressRef.current = 0; // - reset so a third c doesn't re-trigger
          const focused = nodesRef.current.find(n => n.selected);
          const label = focused ? (focused.data as Record<string, unknown>).nodeLabel as string | undefined : undefined;
          if (focused && label) {
            e.preventDefault();
            vscodePostMessage({ type: 'copyNodeReference', label });
          }
          return;
        }
        lastCPressRef.current = now;
      }

      // - c: toggle edge between the space-pinned node and the keyboard-focused node.
      // - if edges already exist in either direction → remove them (disconnect).
      // - if no edges exist → add a new edge (connect), sides chosen by direction vector.
      if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key === 'c') {
        const pinned = [...spaceSelectedRef.current];
        if (pinned.length !== 1) return;
        const pinnedId  = pinned[0];
        const pinnedNode = nodesRef.current.find(n => n.id === pinnedId);
        const targetNode = nodesRef.current.find(n => n.selected && !spaceSelectedRef.current.has(n.id));
        if (!pinnedNode || !targetNode) return;
        e.preventDefault();
        const targetId = targetNode.id;
        const existing = canvasRef.current.edges.filter(ce =>
          (ce.fromNode === pinnedId && ce.toNode === targetId) ||
          (ce.fromNode === targetId && ce.toNode === pinnedId)
        );
        pushHistory();
        if (existing.length > 0) {
          // - disconnect: remove all edges between the two nodes
          const toRemove = new Set(existing.map(ce => ce.id));
          const held = anchoredBy(existing);
          setEdges(eds => eds.filter(fe => !toRemove.has(fe.id)));
          canvasRef.current = { ...canvasRef.current, edges: canvasRef.current.edges.filter(ce => !toRemove.has(ce.id)) };
          scheduleSave();
          runEngineForCells(held);
          return;
        } else {
          // - connect: add edge with sides chosen by direction vector between centres
          const pw = Number(pinnedNode.style?.width  ?? 400), ph = Number(pinnedNode.style?.height ?? 300);
          const tw = Number(targetNode.style?.width  ?? 400), th = Number(targetNode.style?.height ?? 300);
          const dx = (targetNode.position.x + tw / 2) - (pinnedNode.position.x + pw / 2);
          const dy = (targetNode.position.y + th / 2) - (pinnedNode.position.y + ph / 2);
          const fromSide: CanvasEdge['fromSide'] = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'right' : 'left') : (dy >= 0 ? 'bottom' : 'top');
          const toSide:   CanvasEdge['fromSide'] = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'left'  : 'right') : (dy >= 0 ? 'top'    : 'bottom');
          const newEdge: CanvasEdge = {
            id:       `${pinnedId}-${targetId}-${Date.now()}`,
            fromNode: pinnedId,
            fromSide,
            toNode:   targetId,
            toSide,
            toEnd:    'arrow',
          };
          const edge = withKeepRow(newEdge, [...canvasRef.current.edges, newEdge]);
          setEdges(eds => addEdge(toFlowEdge(edge), eds));
          canvasRef.current = { ...canvasRef.current, edges: [...canvasRef.current.edges, edge] };
          scheduleSave();
          return;
        }
      }

      const dir = keyToDir(e.key);
      if (!dir) return;

      // - modifier + direction = VS Code / OS shortcut (Alt+Left = navigate back,
      // - Ctrl+Left = word jump, Meta+Left = line start, etc.).
      // - e.key sees only 'h' / 'ArrowLeft', so the modifier is invisible to
      // - keyToDir and navigation fires anyway — silently ignoring the modifier.
      // - Bail out and let VS Code handle the combo.
      if (e.altKey || e.ctrlKey || e.metaKey) return;

      let current = nodesRef.current.find(n => n.selected);

      // - no focused node: establish focus on the viewport-nearest visible node first (a band when
      // - every node is folded away); the user can press the key again to navigate from there
      if (!current) {
        e.preventDefault();
        focusFromView();
        return;
      }

      // - the focused node is out of view (the view was moved away from it): the key first focuses the
      //   node nearest the middle of the view, as with no focus, rather than jumping back to the old one
      timingMark('handler');
      const from = toNav(current);
      const view = flowView();
      if (view && !(from.x < view.right && from.x + from.w > view.left && from.y < view.bottom && from.y + from.h > view.top)) {
        e.preventDefault();
        focusFromView();
        return;
      }

      const targetId = findNearestNode(from, dir, {
        nodes: nodesRef.current.map(toNav),
        lanes: lanesRef.current,
      });
      timingMark('found');
      if (!targetId) return;

      e.preventDefault();
      focusNodeById(targetId);
      timingMark('focused');
    };

    // - Shift+Alt+{hjkl} viewport pan runs at CAPTURE phase with stopPropagation:
    // - VS Code's webview key-forwarder is a bubble-phase window listener registered
    // - before ours, so it forwards every keydown to the host regardless of
    // - preventDefault — user keybindings like shift+alt+h → navigateBack would
    // - fire on the same press (double delivery). Capture fires first and kills it.
    const panCapture = (e: KeyboardEvent) => {
      if (!(e.shiftKey && e.altKey && !e.ctrlKey && !e.metaKey)) return;
      const k = e.key.toUpperCase();
      if (!['H', 'J', 'K', 'L'].includes(k)) return;
      // - never steal keystrokes from Monaco / inputs (capture fires before them)
      const active = document.activeElement;
      if (
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        active?.closest('.monaco-editor')
      ) return;
      // - the knowledge dialog owns the keyboard while it is open, and a click on a result row
      //   leaves no input focused, so the check above does not cover it
      if (knowledgeOpenRef.current) return;
      // - mid mark/chord sequence → let the bubble handler consume it as before
      if (pendingMarkRef.current !== null || chordRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      const PAN = 160;   // - screen px per keypress
      const { x, y, zoom } = rfRef.current.getViewport();
      // - vim scroll semantics: j reveals content below (view moves down), l reveals right
      const d: Record<string, { dx: number; dy: number }> = {
        H: { dx:  PAN, dy: 0 }, L: { dx: -PAN, dy: 0 },
        K: { dx: 0, dy:  PAN }, J: { dx: 0, dy: -PAN },
      };
      const { dx, dy } = d[k];
      const c = clampCam(x + dx, y + dy, zoom);
      rfRef.current.setViewport({ x: c.x, y: c.y, zoom }, { duration: CAMERA_MS });
    };

    // - Ctrl+E / Ctrl+Y scroll the focused node's content down / up by a quarter of its height, vim's
    //   scroll keys. VS Code's forwarder (a bubble-phase window listener added before ours) passes every
    //   keydown to VS Code, which runs its own binding for these two (quick open, redo), so a press that
    //   scrolls is stopped here at capture. With nothing to scroll the key goes on to VS Code untouched.
    const scrollCapture = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || (e.key !== 'e' && e.key !== 'y')) return;
      const active = document.activeElement;
      if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active?.closest('.monaco-editor')) return;
      if (panelOpenRef.current || pendingMarkRef.current !== null || chordRef.current) return;
      if (!scrollFocusedNode(e.key === 'e' ? 'J' : 'K')) return;
      e.preventDefault();
      e.stopPropagation();
    };

    // - while the badges are shown the next key is theirs, wherever the focus sits: read here at
    //   capture and stopped, so no node, no other binding and not VS Code acts on it
    const gCapture = (e: KeyboardEvent) => {
      if (!gShowingRef.current) return;
      readGKey(e);
      e.preventDefault();
      e.stopImmediatePropagation();
    };

    // - while the tags are shown the next key is theirs, wherever the focus sits (as gCapture)
    const jumpCapture = (e: KeyboardEvent) => {
      if (!jumpRef.current) return;
      // - a key still held from leader leader h/j/k/l repeats: the repeats are stopped, not read as labels
      if (!e.repeat) readJumpKey(e);
      e.preventDefault();
      e.stopImmediatePropagation();
    };

    // - Ctrl+O / Ctrl+I: back and forward through the focus history (jumpHistory.ts). At capture, with
    //   stopPropagation, as panCapture: VS Code would take them (Open File, inline chat) on the same press.
    const historyCapture = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.shiftKey || e.altKey || e.metaKey || (e.key !== 'o' && e.key !== 'i')) return;
      const active = document.activeElement;
      if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active?.closest('.monaco-editor')) return;
      if (knowledgeOpenRef.current || jumpRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      const h = jumpHistories.get(canvasPath) ?? emptyHistory();
      const exists = (id: string) => nodesRef.current.some(n => n.id === id) || canvasRef.current.nodes.some(n => n.id === id);
      const current = nodesRef.current.find(n => n.selected)?.id ?? lastFocusedNodeId.get(canvasPath) ?? null;
      const step = e.key === 'o' ? stepBack(h, current, exists) : stepForward(h, exists);
      jumpHistories.set(canvasPath, step.h);
      if (step.to) revealAndFocus(step.to, { noHistory: true });
    };

    // - jumpCapture and gCapture before panCapture: listeners on one target run in the order they were added
    window.addEventListener('keydown', historyCapture, { capture: true });
    window.addEventListener('keydown', jumpCapture, { capture: true });
    window.addEventListener('keydown', gCapture, { capture: true });
    window.addEventListener('keydown', handler);
    window.addEventListener('keydown', panCapture, { capture: true });
    window.addEventListener('keydown', scrollCapture, { capture: true });
    return () => {
      window.removeEventListener('keydown', historyCapture, { capture: true });
      window.removeEventListener('keydown', jumpCapture, { capture: true });
      window.removeEventListener('keydown', gCapture, { capture: true });
      window.removeEventListener('keydown', handler);
      window.removeEventListener('keydown', panCapture, { capture: true });
      window.removeEventListener('keydown', scrollCapture, { capture: true });
    };
  }, [setNodes, setEdges, focusNodeById, revealAndFocus, focusFromView, flowView, selectBand, setSelectedBand, addNodeInDirection, addNodeAbove, undo, redo, scheduleSave, setSearchOpen, setMarksOpen, closeKnowledge, pushHistory, handleCopy, pasteInternalClipboard, deleteSelectedNodes, performDelete, jumpToRegister, engineNodesOf, runEngineAfterMove, anchoredBy, runEngineForCells, withKeepRow, canvasPath, closeG, revealBox, closeJump, storedY, nodeShift, anchoredY]); // - nodesRef + spaceSelectedRef carry live state

  // - expose a viewport snapshot for the AI companion (what the user actually sees:
  // - zoom, on-screen node labels, scroll position within the focused node)
  useEffect(() => {
    const getViewport = (): ViewportSnapshot => {
      const vp = rfRef.current.getViewport();
      const W = window.innerWidth, H = window.innerHeight;
      const visibleNodes: string[] = [];
      for (const cn of canvasRef.current.nodes) {
        if (isGroup(cn)) continue;
        const sx = cn.x * vp.zoom + vp.x;
        const sy = drawnY(cn.y) * vp.zoom + vp.y;
        const sw = cn.width * vp.zoom, sh = cn.height * vp.zoom;
        if (sx + sw > 0 && sx < W && sy + sh > 0 && sy < H) {
          visibleNodes.push(cn.nodeLabel ?? cn.id.slice(0, 6));
        }
      }
      let focusedScrollPct: number | undefined;
      let focusedVisibleText: string | undefined;
      const focused = nodesRef.current.find(n => n.selected);
      if (focused) {
        const el = document.querySelector(`.react-flow__node[data-id="${focused.id}"] .skena-scrollable`) as HTMLElement | null;
        if (el && el.scrollHeight > el.clientHeight + 1) {
          // - a knowledge node renders the start of its text; data-shown is the share rendered
          const shown = Number(el.dataset.shown ?? 1);
          focusedScrollPct = Math.round((el.scrollTop / (el.scrollHeight - el.clientHeight)) * shown * 100);
        }
        if (el) {
          // - the literal on-screen text: rendered blocks whose rect intersects the
          // - node's visible scroll window (avoids the unreliable %→source mapping)
          const scRect = el.getBoundingClientRect();
          const md     = el.querySelector('.skena-markdown');
          const blocks = md ? Array.from(md.children) : Array.from(el.children);
          const parts: string[] = [];
          for (const c of blocks) {
            const r = c.getBoundingClientRect();
            if (r.bottom > scRect.top + 2 && r.top < scRect.bottom - 2) {
              const t = (c as HTMLElement).innerText?.trim();
              if (t) parts.push(t);
            }
          }
          const joined = parts.join('\n').replace(/\n{3,}/g, '\n\n').trim();
          if (joined) focusedVisibleText = joined.slice(0, 2000);
        }
      }
      return { zoom: Math.round(vp.zoom * 100) / 100, visibleNodes, focusedScrollPct, focusedVisibleText };
    };
    (window as unknown as { __skenaGetViewport?: () => ViewportSnapshot }).__skenaGetViewport = getViewport;
    return () => { delete (window as unknown as { __skenaGetViewport?: () => ViewportSnapshot }).__skenaGetViewport; };
  }, []);

  // - the chat's + menu reads the nodes picked with Space when it opens
  useEffect(() => {
    type Picked = { id: string; label: string };
    const getPicked = (): Picked[] => [...spaceSelectedRef.current].map(id => {
      const cn = canvasRef.current.nodes.find(n => n.id === id);
      return { id, label: cn?.nodeLabel ?? id.slice(0, 6) };
    });
    (window as unknown as { __skenaGetPicked?: () => Picked[] }).__skenaGetPicked = getPicked;
    return () => { delete (window as unknown as { __skenaGetPicked?: () => Picked[] }).__skenaGetPicked; };
  }, []);

  // - handle skena:addNodeTrigger from VS Code ctrl+n command override
  // - compute viewport centre in flow coords, avoid overlaps, send addNodeRequest
  useEffect(() => {
    const handler = () => {
      const { x: tx, y: ty, zoom } = rfRef.current.getViewport();
      const rawX = (window.innerWidth  / 2 - tx) / zoom - 200;
      const rawY = storedY((window.innerHeight / 2 - ty) / zoom) - 150;
      // - push right if viewport centre is occupied
      const { x, y } = findFreePosition(nodesRef.current, rawX, rawY, 400, 300, 1, 0);
      vscodePostMessage({ type: 'addNodeRequest', position: { x, y } });
    };
    window.addEventListener('skena:addNodeTrigger', handler);
    return () => window.removeEventListener('skena:addNodeTrigger', handler);
  }, []); // - rfRef + nodesRef always current

  // - listen for node resize-end events dispatched by NodeResizer inside each node component
  // - params include x/y because top-left resize moves the node origin as well as changing size
  useEffect(() => {
    const handler = (e: Event) => {
      const d = (e as CustomEvent<{ id: string; x: number; y: number; width: number; height: number }>).detail;
      // - snap the resized box to the grid so width/height land on whole cells (vertical = whole lines)
      const id = d.id;
      // - an edge the user did not drag keeps its place: snapping a y of 1050 would move the node to 1100
      const cur = canvasRef.current.nodes.find(n => n.id === id);
      if (isMosaic(canvasRef.current)) {
        if (!cur) return;
        // - whole cells, the nearest to the drag; marked so auto-fit leaves this size alone. The node is drawn
        //   back at its saved corner, where a left or top edge drag moved it: the engine places it.
        const width = spanW(nearestCols(d.width)), height = spanH(nearestRows(d.height));
        setNodes(nds => nds.map(n => n.id === id ? { ...n, position: { x: cur.x, y: cur.y }, style: { ...n.style, width, height }, width, height } : n));
        if (width === cur.width && height === cur.height) return;
        pushHistory();
        canvasRef.current = { ...canvasRef.current, nodes: canvasRef.current.nodes.map(n => n.id === id ? { ...n, width, height, handSized: true } : n) };
        scheduleSave();
        runEngine({ nodeId: id }, { moverIds: [id], resized: [id] });
        return;
      }
      pushHistory();
      const x = cur && d.x === Math.round(cur.x) ? cur.x : snapGrid(d.x);
      const y = cur && d.y === Math.round(cur.y) ? cur.y : snapGrid(d.y);
      // - an output cell's column is the pair's, so an oversized one would overlap the pair to its right
      const isOutput = canvasRef.current.nodes.some(o => o.type === 'code' && o.outputNodeId === id);
      const width  = isOutput ? Math.min(snapGrid(d.width),  OUTPUT_MAX_W) : snapGrid(d.width);
      const height = isOutput ? Math.min(snapGrid(d.height), OUTPUT_MAX_H) : snapGrid(d.height);
      // - sync RF node state so in-memory dimensions match the resized size
      // - (RF's NodeResizer updates its own internal store, but we must also
      // -  update width/height on the node object for focusNodeById calculations)
      setNodes(nds => nds.map(n => n.id === id
        ? { ...n, position: { x, y }, style: { ...n.style, width, height }, width, height }
        : n
      ));
      const updated: CanvasData = {
        ...canvasRef.current,
        nodes: canvasRef.current.nodes.map(n => n.id === id ? { ...n, x, y, width, height } : n),
      };
      canvasRef.current = updated;
      scheduleSave();
      // - a taller code cell pushes its column down, a wider output pushes the pairs right of it; a
      //   resized free node pushes only what it now covers
      // - a code cell resized by hand keeps the height set here until its text changes again: the
      //   next edit reports what it needs and skena:codeHeight sizes it from that.
      // - `resized`: an output grown by hand pushes what it lands on down, as any node does (§3.5)
      runEngine({ nodeId: id }, { moverIds: [id], resized: [id] });
    };
    window.addEventListener('skena:nodeResize', handler);
    return () => window.removeEventListener('skena:nodeResize', handler);
  }, [setNodes, scheduleSave, pushHistory, runEngine]);

  // - one pan or zoom, from its first start to its last end: data-skena-interacting is set for that
  //   span (see canvas.css) and the viewport is saved once when it ends. A run of wheel notches counts
  //   as one, though each notch sets the viewport and React Flow reports a start and an end for it.
  const gestureRef = useRef<GestureTracker | null>(null);
  useEffect(() => {
    const g = createGestureTracker({
      idleMs: WHEEL_IDLE_MS,
      timers: { set: (fn, ms) => window.setTimeout(fn, ms), clear: h => window.clearTimeout(h as number) },
      onStart: () => document.documentElement.setAttribute('data-skena-interacting', '1'),
      onEnd: () => {
        document.documentElement.removeAttribute('data-skena-interacting');
        canvasRef.current = { ...canvasRef.current, viewport: rfRef.current.getViewport() };
        scheduleSave();
      },
    });
    gestureRef.current = g;
    return () => {
      g.dispose();
      gestureRef.current = null;
      document.documentElement.removeAttribute('data-skena-interacting');
    };
  }, [scheduleSave]);
  const onMoveStart = useCallback(() => {
    if (!revealingRef.current) gestureRef.current?.moveStart();
    // - the looking glass was laid out for the view it opened on; its own preview moves are not a pan
    if (glassOpenRef.current && !glassMovingRef.current) closeJump();
  }, [closeJump]);
  const onMoveEnd = useCallback(() => {
    if (!revealingRef.current) { gestureRef.current?.moveEnd(); return; }
    // - a focus reveal: no gesture, but the view it leaves is saved as a pan's is
    canvasRef.current = { ...canvasRef.current, viewport: rfRef.current.getViewport() };
    scheduleSave();
  }, [scheduleSave]);

  // - Alt + left drag pans from anywhere, a node included: a mosaic canvas leaves little empty pane to
  //   grab. Not in an open editor or a text field, where Alt+click and Alt+drag are theirs (more cursors,
  //   column selection). The press, the mouse down and the click it makes are kept from the nodes, so
  //   nothing is selected, dragged or opened; each step moves the camera as a reveal does, one gesture
  //   from press to release
  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    let pan: { id: number; x0: number; y0: number; vx: number; vy: number; zoom: number } | null = null;
    let eatClick = false;
    const inField = (t: EventTarget | null): boolean =>
      t instanceof Element && !!t.closest('textarea, input, [contenteditable="true"], .monaco-editor');
    const altPress = (e: MouseEvent): boolean => e.altKey && e.button === 0 && !inField(e.target);
    const onDown = (e: PointerEvent) => {
      // - a press with no click after it (released off the canvas) must not eat the next one's
      if (!altPress(e)) { eatClick = false; return; }
      e.preventDefault();
      e.stopPropagation();
      const v = rfRef.current.getViewport();
      pan = { id: e.pointerId, x0: e.clientX, y0: e.clientY, vx: v.x, vy: v.y, zoom: v.zoom };
      eatClick = true;
      el.setPointerCapture(e.pointerId);
      el.style.cursor = 'grabbing';
      gestureRef.current?.moveStart();
    };
    const onMove = (e: PointerEvent) => {
      if (!pan || e.pointerId !== pan.id) return;
      const p = pan;
      const c = clampCam(p.vx + e.clientX - p.x0, p.vy + e.clientY - p.y0, p.zoom);
      asReveal(() => rfRef.current.setViewport({ x: c.x, y: c.y, zoom: p.zoom }));
    };
    const onUp = (e: PointerEvent) => {
      if (!pan || e.pointerId !== pan.id) return;
      pan = null;
      el.style.cursor = '';
      gestureRef.current?.moveEnd();
    };
    const onMouseDown = (e: MouseEvent) => { if (pan || altPress(e)) { e.preventDefault(); e.stopPropagation(); } };
    const onClick = (e: MouseEvent) => { if (eatClick) { eatClick = false; e.preventDefault(); e.stopPropagation(); } };
    el.addEventListener('pointerdown', onDown, true);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
    el.addEventListener('mousedown', onMouseDown, true);
    el.addEventListener('click', onClick, true);
    return () => {
      el.removeEventListener('pointerdown', onDown, true);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      el.removeEventListener('mousedown', onMouseDown, true);
      el.removeEventListener('click', onClick, true);
    };
  }, [clampCam, asReveal]);

  // ─── custom wheel zoom (smaller step, cursor-centred) ────────────────────────

  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;

    const handler = (e: WheelEvent) => {
      // - Alt + wheel pans from anywhere, over a node's scrolling content too: up and down with the wheel,
      //   left and right with a sideways wheel. Not in an open editor or a text field, as Alt + drag
      if (e.altKey && !(e.target as Element).closest?.('textarea, input, [contenteditable="true"], .monaco-editor')) {
        e.stopPropagation();
        e.preventDefault();
        // - a line-mode wheel reports lines, not pixels
        const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? el.clientHeight : 1;
        const { x: tx, y: ty, zoom } = rfRef.current.getViewport();
        const c = clampCam(tx - e.deltaX * k, ty - e.deltaY * k, zoom);
        gestureRef.current?.wheel();
        rfRef.current.setViewport({ x: c.x, y: c.y, zoom });
        return;
      }
      // - if the event originates inside a scrollable node content area,
      // - let ScrollableContent's own handler deal with it
      if ((e.target as HTMLElement).closest('.skena-scrollable')) return;

      // - intercept before D3 sees it and apply a finer zoom step
      e.stopPropagation();
      e.preventDefault();

      const STEP = 0.06; // - 6% per scroll notch (D3 default ≈ 15%)
      const { x: tx, y: ty, zoom } = rfRef.current.getViewport();
      const dir     = e.deltaY > 0 ? -1 : 1;
      const newZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom * (1 + STEP * dir)));
      const scale   = newZoom / zoom;

      // - keep the flow point under the cursor stationary:
      // - localX/Y are cursor coords relative to the ReactFlow container
      const rect = el.getBoundingClientRect();
      const lx = e.clientX - rect.left;
      const ly = e.clientY - rect.top;
      // - clamp so cursor-centred wheel zoom can't reveal space above/left of the origin
      const c = clampCam(lx - (lx - tx) * scale, anchoredY(ly, ty, zoom, newZoom), newZoom);
      gestureRef.current?.wheel();
      rfRef.current.setViewport({ x: c.x, y: c.y, zoom: newZoom });
    };

    // - capture: fires before D3's bubble-phase listener on the inner pane
    // - passive: false so we can call preventDefault (prevents browser scroll-zoom)
    el.addEventListener('wheel', handler, { capture: true, passive: false });
    return () => el.removeEventListener('wheel', handler, { capture: true });
  }, []); // - rfRef always current; wrapperRef is stable

  // - listen for text edits committed by TextNodeComponent's Monaco editor
  useEffect(() => {
    const handler = (e: Event) => {
      pushHistory();
      const { id, text } = (e as CustomEvent<{ id: string; text: string }>).detail;
      const original = canvasRef.current.nodes.find(n => n.id === id);
      if (!original || original.type !== 'text') return;
      const updatedNode = { ...original, text };
      const updated: CanvasData = {
        ...canvasRef.current,
        nodes: canvasRef.current.nodes.map(n => n.id === id ? updatedNode : n),
      };
      canvasRef.current = updated;
      // - update React Flow node data so markdown re-renders immediately
      setNodes(nds => nds.map(n =>
        n.id === id ? { ...n, data: { ...n.data, text } } : n
      ));
      scheduleSave();
    };
    window.addEventListener('skena:nodeTextEdit', handler);
    return () => window.removeEventListener('skena:nodeTextEdit', handler);
  }, [setNodes, scheduleSave, pushHistory]);

  // - a node's stored tags set from its tag list (NodeTagChips): one undo step each. No tags left is
  //   stored as [], not dropped, so tagAiNodes does not give an agent's node its 'ai' back on the next open
  useEffect(() => {
    const handler = (e: Event) => {
      const { id, tags } = (e as CustomEvent<{ id: string; tags: string[] }>).detail;
      const original = canvasRef.current.nodes.find(n => n.id === id);
      if (!original || JSON.stringify(original.tags ?? null) === JSON.stringify(tags)) return;
      pushHistory();
      canvasRef.current = {
        ...canvasRef.current,
        nodes: canvasRef.current.nodes.map(n => n.id === id ? { ...n, tags } : n),
      };
      setNodes(nds => nds.map(n => n.id === id ? { ...n, data: { ...n.data, tags } } : n));
      scheduleSave();
    };
    window.addEventListener('skena:nodeTags', handler);
    return () => window.removeEventListener('skena:nodeTags', handler);
  }, [setNodes, scheduleSave, pushHistory]);

  // - listen for code edits committed by CodeNodeComponent's Monaco editor
  useEffect(() => {
    const handler = (e: Event) => {
      pushHistory();
      const { id, code } = (e as CustomEvent<{ id: string; code: string }>).detail;
      const original = canvasRef.current.nodes.find(n => n.id === id);
      if (!original || original.type !== 'code') return;
      // - clear the run-flag on edit: an edited cell is "stale" so run-with-upstream re-runs it. A cell
      //   edited while it runs stays 'running' until the run ends, then is left unran (editedWhileRunning)
      const running = (original as { lastStatus?: string }).lastStatus === 'running';
      if (running) editedWhileRunning.current.add(id);
      const status = running ? 'running' as const : undefined;
      const updatedNode = { ...original, code, lastStatus: status };
      const updated: CanvasData = {
        ...canvasRef.current,
        nodes: canvasRef.current.nodes.map(n => n.id === id ? updatedNode : n),
      };
      canvasRef.current = updated;
      setNodes(nds => nds.map(n =>
        n.id === id ? { ...n, data: { ...n.data, code, lastStatus: status } } : n
      ));
      scheduleSave();
    };
    window.addEventListener('skena:nodeCodeEdit', handler);
    return () => window.removeEventListener('skena:nodeCodeEdit', handler);
  }, [setNodes, scheduleSave, pushHistory]);

  // - a code cell is as tall as its content needs: the cell reports the px its text no longer fits
  // - in, the engine steps that to a height, and the column closes up or opens under it. Shrinks
  // - the same way. No history entry of its own — the keystroke that changed the content went
  // - through skena:nodeCodeEdit above, which pushed one for the same edit.
  useEffect(() => {
    const handler = (e: Event) => {
      const { id, height: needPx } = (e as CustomEvent<{ id: string; height: number }>).detail;
      const cur = canvasRef.current.nodes.find(n => n.id === id);
      if (!cur || cur.type !== 'code') return;
      const mosaic = isMosaic(canvasRef.current);
      if (mosaic && cur.handSized) return;
      const height = mosaic ? spanH(codeRowsFor(needPx)) : codeCellHeight(needPx);
      if (height === cur.height) return;
      canvasRef.current = {
        ...canvasRef.current,
        nodes: canvasRef.current.nodes.map(n => n.id === id ? { ...n, height } : n),
      };
      setNodes(nds => nds.map(n => n.id === id ? { ...n, style: { ...n.style, height }, height } : n));
      // - `resized`: the cell the user is typing in stays put, what it now reaches moves
      runEngine({ nodeId: id }, { moverIds: [id], resized: [id] });
      scheduleSave();
    };
    window.addEventListener('skena:codeHeight', handler);
    return () => window.removeEventListener('skena:codeHeight', handler);
  }, [setNodes, scheduleSave, runEngine]);

  // - mosaic auto-fit of outputs and notes: the rows (and an output's columns) its content needs, within the
  //   caps; past them the content scrolls. A node sized by hand keeps its size.
  useEffect(() => {
    const handler = (e: Event) => {
      if (!isMosaic(canvasRef.current)) return;
      const d = (e as CustomEvent<ContentSizeDetail>).detail;
      const cur = canvasRef.current.nodes.find(n => n.id === d.id);
      if (!cur || cur.handSized || cur.type === 'code') return;
      const id = d.id;
      const isOutput = canvasRef.current.nodes.some(o => o.type === 'code' && o.outputNodeId === id);
      if (!isOutput && !['text', 'file', 'knowledge'].includes(cur.type)) return;
      // - a chart or a frame fills any box it gets, so it has no size of its own: one column, three rows; a
      //   chart whose layout sets its height takes the rows that height needs
      const width = d.fixed ? spanW(1) : isOutput ? spanW(colsFor(d.width, OUTPUT_MAX_COLS)) : cur.width;
      const height = d.height === undefined ? spanH(3) : spanH(rowsFor(d.height, FIT_MAX_ROWS));
      if (width === cur.width && height === cur.height) return;
      canvasRef.current = { ...canvasRef.current, nodes: canvasRef.current.nodes.map(n => n.id === id ? { ...n, width, height } : n) };
      setNodes(nds => nds.map(n => n.id === id ? { ...n, style: { ...n.style, width, height }, width, height } : n));
      runEngine({ nodeId: id }, { moverIds: [id], resized: [id] });
      scheduleSave();
    };
    window.addEventListener('skena:contentSize', handler);
    return () => window.removeEventListener('skena:contentSize', handler);
  }, [setNodes, runEngine, scheduleSave]);

  // - the page of an interactive html node (HtmlFrame) changed what it keeps: stored on the node and saved.
  //   No history entry: an answer typed into the page is the page's, not a canvas step to undo.
  useEffect(() => {
    const handler = (e: Event) => {
      const { id, state } = (e as CustomEvent<{ id: string; state: Record<string, string> }>).detail;
      const cur = canvasRef.current.nodes.find(n => n.id === id);
      if (!cur || (cur.type !== 'cell' && cur.type !== 'file')) return;
      const empty = Object.keys(state).length === 0;
      if (JSON.stringify(cur.state ?? {}) === JSON.stringify(state)) return;
      canvasRef.current = {
        ...canvasRef.current,
        nodes: canvasRef.current.nodes.map(n => {
          if (n.id !== id || (n.type !== 'cell' && n.type !== 'file')) return n;
          const { state: _old, ...rest } = n;
          return (empty ? rest : { ...rest, state }) as CanvasNode;
        }),
      };
      setNodes(nds => nds.map(n => (n.id === id ? { ...n, data: { ...n.data, state: empty ? undefined : state } } : n)));
      scheduleSave();
    };
    window.addEventListener('skena:nodeState', handler);
    return () => window.removeEventListener('skena:nodeState', handler);
  }, [setNodes, scheduleSave]);

  // - transient run status from the host: drive the code node's status glyph and
  // - animate the code↔kernel edge while running. This is UI-only — it must NOT
  // - touch canvasRef or schedule a save (the persisted lastStatus arrives via the
  // - soft reload after the host writes the run output to disk).
  useEffect(() => {
    const handler = (e: Event) => {
      const { cellNodeId, state } =
        (e as CustomEvent<{ cellNodeId: string; kernelNodeId: string | null; state: 'running' | 'ok' | 'error' }>).detail;
      // - just set the cell's status; the running border + edge animation are DERIVED from
      // - lastStatus (below), so they also light up correctly on a canvas reopen.
      setNodes(nds => nds.map(n =>
        n.id === cellNodeId ? { ...n, data: { ...n.data, lastStatus: state } } : n
      ));
    };
    window.addEventListener('skena:runStatus', handler);
    return () => window.removeEventListener('skena:runStatus', handler);
  }, [setNodes]);

  // - vim `o` in a code cell → a new code cell one gap below it in its column; the cells under it
  // - are pushed down by the engine once the node is in (the addNodeResult funnel). Edit-ready.
  useEffect(() => {
    const handler = (e: Event) => {
      const { sourceId } = (e as CustomEvent<{ sourceId: string }>).detail;
      const src = nodesRef.current.find(n => n.id === sourceId);
      if (!src) return;
      const sh = Number(src.style?.height ?? NODE_SIZE.code.h);
      const section = engineNodesOf({ nodeId: sourceId });
      const slot = section && (isMosaic(canvasRef.current) ? mosaicInsertAfter(section, sourceId) : insertAfter(section, sourceId));
      // - no section: the old free-slot search, gap = the shared NEW_NODE gap. Either way x is snapped,
      //   so the new cell lands on its column and not half a grid off.
      const at = slot ?? findFreePosition(nodesRef.current, src.position.x, src.position.y + sh + NEW_NODE_GAP, NODE_SIZE.code.w, NODE_SIZE.code.h, 0, 1);
      // - insertAfter's y is left as it is (the pack snaps it): rounded up past it, the new cell would start
      //   below a cell waiting there, and go under it (§3.5)
      const x = snapGrid(at.x), y = slot ? at.y : snapGrid(at.y);
      const newId = `code-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const newNode: CanvasNode = { id: newId, type: 'code', code: '', language: 'python', x, y, width: NODE_SIZE.code.w, height: NODE_SIZE.code.h };
      const newEdge: CanvasEdge = { id: `${sourceId}-${newId}-${Date.now()}`, fromNode: sourceId, fromSide: 'bottom', toNode: newId, toSide: 'top', toEnd: 'arrow' };
      window.dispatchEvent(new CustomEvent('skena:addNodeResult', {
        detail: { type: 'addNodeResult', node: newNode, edge: newEdge, autoEdit: true, anchorId: sourceId, ...(slot ? { inserted: true } : {}) } satisfies MsgAddNodeResult,
      }));
    };
    window.addEventListener('skena:addCodeBelow', handler);
    return () => window.removeEventListener('skena:addCodeBelow', handler);
  }, [engineNodesOf]);

  // - vim `O` in a code cell → a new code cell above it (addNodeAbove)
  useEffect(() => {
    const handler = (e: Event) => {
      const src = nodesRef.current.find(n => n.id === (e as CustomEvent<{ sourceId: string }>).detail.sourceId);
      if (src) addNodeAbove(src, 'code');
    };
    window.addEventListener('skena:addCodeAbove', handler);
    return () => window.removeEventListener('skena:addCodeAbove', handler);
  }, [addNodeAbove]);

  // - animate the edges from each running cell to its kernel, derived from lastStatus so it
  // - survives reopen. Cheap when nothing runs (early-return + same-ref no-op).
  useEffect(() => {
    const want = runningPathEdgeIds(nodes, edges);
    setEdges(eds => {
      let changed = false;
      const next = eds.map(ed => {
        const a = want.has(ed.id);
        if (!!ed.animated === a) return ed;
        changed = true;
        return { ...ed, animated: a };
      });
      return changed ? next : eds;
    });
  }, [nodes, edges, setEdges]);

  // - apply a run's output WITHOUT a full canvas reload: upsert the output cell node,
  // - update the code node's status + the kernel's id, in place. The host already wrote
  // - to disk (self-save suppressed), so we mirror into canvasRef too — otherwise a later
  // - webview save would drop the host-written output node.
  useEffect(() => {
    const handler = (e: Event) => {
      const raw = (e as CustomEvent<MsgRunOutput>).detail;
      // - the end of a run the cell was edited during: what ran is not what the cell holds, so it is left unran
      const edited = raw.lastStatus !== 'running' && editedWhileRunning.current.delete(raw.codeNodeId);
      const d = edited ? { ...raw, lastStatus: undefined as unknown as MsgRunOutput['lastStatus'] } : raw;
      const out = d.outputNode;
      // - TEMP INSTRUMENT (output desync): the exact moment a run's output id is compared to the code
      //   node's EXISTING outputNodeId. A re-run of a cell that already has output must keep the id.
      {
        const cnPrev = nodesRef.current.find(n => n.id === d.codeNodeId);
        const prevOid = (cnPrev?.data as { outputNodeId?: string } | undefined)?.outputNodeId;
        const flag = out && prevOid && prevOid !== out.id ? '  ← NEW ID (desync!)'
          : out && !prevOid ? '  ← no prevOid'
          : '';
        console.warn(`[skena runOutput] src=${d.source ?? '?'} code=${d.codeNodeId} status=${d.lastStatus} out=${out?.id ?? '∅'} prevOid=${prevOid ?? '∅'}${flag}`);
      }
      // - one answer for this delta: the output cell is new to the canvas, not a re-run updating it
      const isNewOutput = !!out && !canvasRef.current?.nodes.some(n => n.id === out.id);
      // - the run showed nothing and the host removed the output an earlier run left (dropOutput): the
      //   columns it leaves a hole in are read while it is still here, as performDelete reads them
      const rid = d.removedOutputId;
      const ridGone = rid ? new Set([rid]) : null;
      const ridHoles = ridGone ? columnsOfDeleted(ridGone) : [];
      const ridFocused = !!rid && !!nodesRef.current.find(n => n.id === rid)?.selected;
      const linkOf = (dd: MsgRunOutput) => (out ? { outputNodeId: out.id } : dd.removedOutputId ? { outputNodeId: undefined } : {});
      // - on a mosaic canvas a finished run's output starts one column wide: its content report can only
      //   show content wider than the box, so a narrower result would keep the old width
      const narrow = isMosaic(canvasRef.current) && d.lastStatus !== 'running' && !!out
        && !canvasRef.current.nodes.find(n => n.id === out.id)?.handSized;
      setNodes(nds => {
        let next = (rid ? nds.filter(n => n.id !== rid) : nds).map(n => {
          if (n.id === d.codeNodeId) return { ...n, data: { ...n.data, lastStatus: d.lastStatus, ...(d.lastRun !== undefined ? { lastRun: d.lastRun } : {}), ...(d.lastStatus !== 'running' ? { lastTook: d.lastTook } : {}), ...linkOf(d) } };
          if (d.kernelId && n.id === d.kernelNodeId) return { ...n, data: { ...n.data, kernelId: d.kernelId } };
          // - update content only, NEVER position: an output node being live-updated must stay where
          //   the user dragged it (new nodes are centered on create via toFlowNode below)
          if (out && n.id === out.id) return { ...n, ...(narrow ? { width: spanW(1), style: { ...n.style, width: spanW(1) } } : {}), data: { ...n.data, format: out.format, content: out.content, ...(out.nodeLabel ? { nodeLabel: out.nodeLabel } : {}) } };
          return n;
        });
        if (out && !nds.some(n => n.id === out.id)) next = [...next, { ...toFlowNode(out), selected: false }];
        return next;
      });
      if (d.edge) setEdges(eds => eds.some(x => x.id === d.edge!.id) ? eds : [...eds, toFlowEdge(d.edge!)]);
      if (rid) setEdges(eds => eds.filter(x => x.source !== rid && x.target !== rid));
      // - mirror EVERY delta (incl. 'running') into canvasRef so the output node + its edge + the
      // - code node's outputNodeId are durable: a concurrent scheduleSave() then keeps them, and the
      // - host also persists the node once on first output. This is what lets a close+reopen mid-run
      // - restore the output node. (Reload flicker from the resulting writes is absorbed by reconcile.)
      const mirrorOf = (dd: MsgRunOutput, narrowed = false) => (cr: CanvasData): CanvasData => {
        const gone = dd.removedOutputId;
        let nodes = (gone ? cr.nodes.filter(n => n.id !== gone) : cr.nodes).map(n => {
          if (n.id === dd.codeNodeId) return { ...n, lastStatus: dd.lastStatus, ...(dd.lastRun !== undefined ? { lastRun: dd.lastRun } : {}), ...(dd.lastStatus !== 'running' ? { lastTook: dd.lastTook } : {}), ...linkOf(dd) } as CanvasNode;
          if (dd.kernelId && n.id === dd.kernelNodeId) return { ...n, kernelId: dd.kernelId } as CanvasNode;
          if (out && n.id === out.id) return { ...n, ...(narrowed ? { width: spanW(1) } : {}), format: out.format, content: out.content, ...(out.nodeLabel ? { nodeLabel: out.nodeLabel } : {}) } as CanvasNode;
          return n;
        });
        if (out && !cr.nodes.some(n => n.id === out.id)) nodes = [...nodes, out];
        let edges = dd.edge && !cr.edges.some(x => x.id === dd.edge!.id) ? [...cr.edges, dd.edge] : cr.edges;
        if (gone) edges = edges.filter(x => x.fromNode !== gone && x.toNode !== gone);
        return { ...cr, nodes, edges };
      };
      // - the host wrote the output at its old width: the base below keeps that one, so a save sends the new one
      const mirror = mirrorOf(d, narrow);
      const beforeRun = canvasRef.current;
      canvasRef.current = mirror(beforeRun);
      // - the run's result is not the user's step: undo and redo keep it, as they keep another writer's change
      undoStackRef.current = rebaseHistory(undoStackRef.current, beforeRun, canvasRef.current);
      redoStackRef.current = rebaseHistory(redoStackRef.current, beforeRun, canvasRef.current);
      // - the host wrote exactly this to the file, from the version this view is based on: the view is
      //   at the new version too, and its next save is based on it
      if (d.version !== undefined && d.prevVersion === baseVersionRef.current) {
        // - with the nodes the host moved making room for a new output, which the webview's own engine
        //   run below may not move the same way
        // - the base holds what the host wrote (raw): an edited cell's unran status then differs from it and is saved
        const atHost = (cr: CanvasData): CanvasData => {
          const m = mirrorOf(raw)(cr), moved = d.moved;
          return moved ? { ...m, nodes: m.nodes.map(n => (moved[n.id] ? { ...n, ...moved[n.id] } : n)) } : m;
        };
        baseRef.current = atHost(baseRef.current);
        hostBaseRef.current = atHost(hostBaseRef.current);
        baseVersionRef.current = d.version;
      }
      const narrowed = narrow && !!out && !isNewOutput && beforeRun.nodes.find(n => n.id === out.id)?.width !== spanW(1);
      if (edited || narrowed) scheduleSave();
      // - the columns right of a narrowed output close up; its content report widens it again where it overflows
      if (narrowed) runEngine({ nodeId: d.codeNodeId });
      // - the host pinned this output to the folded section under a suppressed write; mirror it, or the
      //   fit counts the new node as visible content and expands the fold
      if (out && isNewOutput) {
        const sections = canvasRef.current.metadata?.sections ?? [];   // - same-tick mirror, see pushHistory
        const pinned = pinOutputToLane(sections, d.codeNodeId, out.id);
        if (pinned !== sections) commitLanes(pinned);
        // - a first output is a new box in the section: the engine puts it in its pair's output column
        //   and pushes the neighbours out of its way. A re-run only rewrites content, so nothing moves
        //   then. The pushes are part of the run, so they ride on the run's own history entry.
        pushHistory();
        runEngine({ nodeId: d.codeNodeId }, { moverIds: [out.id], extraIds: [out.id] });
      }
      // - the removed output's column closes up, as after xx; the host's write did the same
      if (ridGone) {
        pruneFolded(ridGone);
        if (ridHoles.length > 0) pushHistory();
        for (const h of ridHoles) runEngine({ sectionId: h.sectionId }, { columnX: h.columnX });
        if (ridFocused) requestAnimationFrame(() => focusNodeById(d.codeNodeId));
      }
      // - the patches above only reach kernel NODES; when the run went to a record, its live id is
      //   what the host just started or restarted
      const liveId = d.kernelId;
      if (liveId) {
        const rec = kernelsRef.current.find(k => k.id === d.kernelNodeId);
        if (rec && rec.kernelId !== liveId) {
          commitKernels(kernelsRef.current.map(k => (k.id === d.kernelNodeId ? { ...k, kernelId: liveId } : k)));
        }
      }
    };
    window.addEventListener('skena:runOutput', handler);
    return () => window.removeEventListener('skena:runOutput', handler);
  }, [setNodes, setEdges, commitKernels, commitLanes, pushHistory, runEngine, scheduleSave, columnsOfDeleted, pruneFolded, focusNodeById]);

  // - receive add-node result from QuickPick (Ctrl+N / Shift+hjkl)
  useEffect(() => {
    const handler = (e: Event) => {
      pushHistory();
      const { node: rawNode, edge: ce, autoEdit, anchorId, inserted } = (e as CustomEvent<MsgAddNodeResult>).detail;
      // - the node the creation started from (`o`, Alt+X, a directional add, a paste beside the
      //   focused node): the new node joins ITS section, not the one its y falls in
      const anchor = anchorId && canvasRef.current.nodes.some(n => n.id === anchorId) ? anchorId : undefined;

      // - kernel nodes get a palette color by creation order — count here so the
      //   index is correct against the live node set before this one is added
      let seed = rawNode;
      if (rawNode.type === 'kernel' && rawNode.colorIndex === undefined) {
        const kernelCount = canvasRef.current.nodes.filter(n => n.type === 'kernel').length;
        seed = { ...rawNode, colorIndex: nextKernelColorIndex(kernelCount + kernelsRef.current.length) };
      }

      // - never off the canvas: the add path centres on the click point, which can sit in the origin margin
      const c = clampToOrigin(seed.x, seed.y);
      seed = { ...seed, x: c.x, y: c.y };

      // - assign a reference label (N1, M3 …) if the node doesn't have one yet
      const cn: CanvasNode = assignLabel(seed, canvasRef.current.nodes);

      // - deselect everything, then add the new node as selected
      setNodes(nds => [
        ...nds.map(n => ({ ...n, selected: false })),
        { ...toFlowNode(cn), selected: true },
      ]);

      // - persist node to canvas JSON
      canvasRef.current = {
        ...canvasRef.current,
        nodes: [...canvasRef.current.nodes, cn],
      };
      // - the first node seeds the first section
      if (lanesRef.current.length === 0) {
        const now = Date.now();
        commitLanes([{ id: `sec-${now.toString(36)}`, y: 0, createdAt: now }]);
      }
      // - created off a cell hidden by a fold: the new node is hidden with it, like a run's output,
      //   rather than showing up as the only visible member of a folded section
      if (anchor) {
        const lanes0 = canvasRef.current.metadata?.sections ?? [];
        const pinnedLanes = pinOutputToLane(lanes0, anchor, cn.id);
        if (pinnedLanes !== lanes0) commitLanes(pinnedLanes);
      }

      // - add connecting edge if present (Shift+hjkl case), with the `keepRow` a new edge gets, read
      //   with the new node where it was placed and in the section the engine lays it out in
      if (ce) {
        const edge = ce.keepRow === undefined
          ? withKeepRow(ce, [...canvasRef.current.edges, ce], { nodeId: anchor ?? cn.id, extraIds: anchor ? [cn.id] : [] })
          : ce;
        setEdges(eds => addEdge(toFlowEdge(edge), eds));
        canvasRef.current = {
          ...canvasRef.current,
          edges: [...canvasRef.current.edges, edge],
        };
      }

      scheduleSave();

      // - every creation path ends here (`o`, Alt+X, context menu, edge drop, host QuickPick, kernel
      //   node), so this is the one place the layout engine has to see a new node
      timingNote(`add ${cn.nodeLabel ?? cn.id} ${cn.type} at (${cn.x},${cn.y}) from ${anchor ?? '-'}`);
      // - a node added from another one keeps the spot it was put at; what it covers moves (`kept`)
      runEngine({ nodeId: anchor ?? cn.id }, { moverIds: [cn.id], ...(anchor ? { extraIds: [cn.id], kept: [cn.id] } : {}), ...(anchor && inserted ? { insertedIds: [cn.id] } : {}) });

      // - select, then the minimal pan of §8.2 (centring on every new node broke the flow of working
      //   down a column); revealNode reads the mirror, so the node added this tick is found
      focusNodeById(cn.id);
      revealNode(cn.id);

      // - for new text notes: open Monaco immediately so the user can start typing
      if (autoEdit) {
        // - short delay to let the TextNodeComponent mount and attach its listener
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent('skena:enterEdit', { detail: { id: cn.id } }));
        }, 80);
      }
    };

    window.addEventListener('skena:addNodeResult', handler);
    return () => window.removeEventListener('skena:addNodeResult', handler);
  }, [setNodes, setEdges, scheduleSave, focusNodeById, revealNode, pushHistory, commitLanes, runEngine, withKeepRow]);

  // - the chat's note, placed and laid out by the host (`addChatNote`): the note, its edge, and the
  //   other nodes the host's layout moved. The host's write of the file is not relied on to reload this.
  useEffect(() => {
    const handler = (e: Event) => {
      const { node, edge, moved, sections } = (e as CustomEvent<{ node: CanvasNode; edge?: CanvasEdge; moved: { id: string; x: number; y: number }[]; sections?: SectionLane[] }>).detail;
      // - a reload of the host's write got here first
      if (canvasRef.current.nodes.some(n => n.id === node.id)) return;
      pushHistory();
      setNodes(nds => [...nds, toFlowNode(node)]);
      canvasRef.current = { ...canvasRef.current, nodes: [...canvasRef.current.nodes, node] };
      if (edge) {
        setEdges(eds => addEdge(toFlowEdge(edge), eds));
        canvasRef.current = { ...canvasRef.current, edges: [...canvasRef.current.edges, edge] };
      }
      applyPatches(Object.fromEntries(moved.map(m => [m.id, { x: m.x, y: m.y }])));
      if (sections) commitLanes(sections);
      scheduleSave();
    };
    window.addEventListener('skena:chatNodeAdded', handler);
    return () => window.removeEventListener('skena:chatNodeAdded', handler);
  }, [setNodes, setEdges, scheduleSave, pushHistory, commitLanes, applyPatches]);

  // ─── helper: place a new CellNode at viewport centre ─────────────────────────

  const addCellNode = useCallback((
    content: string,
    format: 'html' | 'markdown' | 'image' | 'plotly',
    sourceNodeId?: string,
  ) => {
    const W = 480, H = 320;

    // - if pinned from a notebook node, place to the right of it; else viewport centre
    let x: number, y: number;
    const src = sourceNodeId ? canvasRef.current.nodes.find(n => n.id === sourceNodeId) : undefined;
    if (src) {
      x = Math.round(src.x + src.width + GRID);
      // - centred on the source, but never above its row: a taller cell would start a column above
      //   the node it was pinned from and the engine would push the whole row down to clear it
      const centred = Math.round(src.y + (src.height - H) / 2);
      y = Math.max(centred, src.y);
    } else {
      const { x: vx, y: vy, zoom } = rfRef.current.getViewport();
      const cx = (-vx + window.innerWidth  / 2) / zoom;
      const cy = storedY((-vy + window.innerHeight / 2) / zoom);
      x = Math.round(cx - W / 2);
      y = Math.round(cy - H / 2);
    }

    const id = `cell-${Date.now()}`;
    const node = { id, type: 'cell', x, y, width: W, height: H, content, format } as CanvasNode;

    // - create connecting edge from the source notebook node if available
    const edge: CanvasEdge | undefined = src
      ? {
          id:       `edge-pin-${Date.now()}`,
          fromNode: src.id,
          fromSide: 'right',
          toNode:   id,
          toSide:   'left',
          toEnd:    'arrow',
          label:    nowLabel(),
        }
      : undefined;

    // - reuse the addNodeResult event handler: handles labels/history/save/focus, and puts the new
    //   cell in the source's section rather than the one its y falls in
    window.dispatchEvent(new CustomEvent('skena:addNodeResult', {
      detail: { type: 'addNodeResult', node, edge, ...(src ? { anchorId: src.id } : {}) } satisfies MsgAddNodeResult,
    }));
  }, []); // - no deps: reads refs, not state

  // - insert a pasted node right of the focused node (edge) or at viewport centre (no edge).
  // - offsetIndex spreads same-tick batch inserts vertically (nodesRef can't see siblings yet)
  const insertPastedNode = useCallback((partial: { type: 'text'; text: string } | { type: 'link'; url: string } | { type: 'file'; file: string } | { type: 'noderef'; canvas: string; label: string; title?: string }, offsetIndex = 0) => {
    const focused = nodesRef.current.find(n => n.selected);
    // - link nodes are compact (matches editor-provider link node size); a node reference is a one-line strip
    const [nw, nh] = partial.type === 'link'
      ? (youtubeId(partial.url) ? [YOUTUBE_NODE.w, YOUTUBE_NODE.h] : [320, 80])
      : partial.type === 'noderef' ? [400, NODEREF_STRIP_H] : [400, 300];
    let x: number, y: number;
    if (focused) {
      const cw = Number(focused.style?.width ?? 400);
      // - whole rows on a mosaic canvas: a px step under one row can round two nodes onto one row
      const rawY = focused.position.y + offsetIndex * (isMosaic(canvasRef.current) ? rowsFor(nh) * PITCH_Y : nh + GRID);
      // - in a section the engine owns the spot: the column slot right of the anchor, packed from
      //   there — a slot another node holds puts the pasted node under that occupant, and on an
      //   exact y tie the mover wins and the occupant moves down. No section: the free-slot search.
      const section = engineNodesOf({ nodeId: focused.id });
      const slot = section && besideSlot(focused, 'L', cw, nw, nh, rawY);
      const pos = slot ?? findFreePosition(nodesRef.current, focused.position.x + cw + GRID, rawY, nw, nh, 1, 0);
      x = pos.x; y = pos.y;
    } else {
      const { x: vx, y: vy, zoom } = rfRef.current.getViewport();
      x = Math.round((-vx + window.innerWidth / 2) / zoom - nw / 2);
      y = Math.round(storedY((-vy + window.innerHeight / 2) / zoom) - nh / 2) + offsetIndex * (nh + GRID);
    }
    const id = `paste-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const node: CanvasNode = { ...partial, id, x, y, width: nw, height: nh };
    const edge: CanvasEdge | undefined = focused
      ? { id: `${focused.id}-${id}-${Date.now()}`, fromNode: focused.id, fromSide: 'right', toNode: id, toSide: 'left', toEnd: 'arrow' }
      : undefined;
    // - reuse the addNodeResult event handler: handles labels/history/save/focus
    window.dispatchEvent(new CustomEvent('skena:addNodeResult', {
      detail: { type: 'addNodeResult', node, edge, ...(focused ? { anchorId: focused.id } : {}) } satisfies MsgAddNodeResult,
    }));
  }, [engineNodesOf, storedY, besideSlot]); // - reads refs otherwise; neither engineNodesOf nor besideSlot changes identity

  // ─── pin notebook cell output → new CellNode ─────────────────────────────────
  // - fired by NotebookRenderer's 📌 button

  useEffect(() => {
    const handler = (e: Event) => {
      const { content, format, sourceNodeId } = (e as CustomEvent<{
        content:      string;
        format:       'html' | 'markdown' | 'image' | 'plotly';
        sourceNodeId: string;
      }>).detail;
      addCellNode(content, format, sourceNodeId);
    };
    window.addEventListener('skena:pinCellOutput', handler);
    return () => window.removeEventListener('skena:pinCellOutput', handler);
  }, [addCellNode]);

  // ─── Ctrl+Shift+V — paste clipboard as CellNode ───────────────────────────────
  // - requests the clipboard text from extension host; when it arrives, creates a
  // - CellNode: HTML format if the text looks like HTML, markdown otherwise

  useEffect(() => {
    let pending = false;

    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'V') {
        e.preventDefault();
        pending = true;
        vscodePostMessage({ type: 'requestClipboardRead' });
      }
    };

    const onClip = (e: Event) => {
      if (!pending) return;
      pending = false;
      const text = (e as CustomEvent<string>).detail ?? '';
      if (!text) return;
      // - treat as HTML if it contains an opening tag, otherwise markdown
      const format: 'html' | 'markdown' = /<[a-zA-Z]/.test(text) ? 'html' : 'markdown';
      addCellNode(text, format);
    };

    window.addEventListener('keydown', onKey);
    window.addEventListener('skena:clipboardContent', onClip);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('skena:clipboardContent', onClip);
    };
  }, [addCellNode]);

  // - record the OS clipboard text that was current when yy happened; the read round-trip
  // - is async, so for a few ms after yy the snapshot may lag the actual clipboard
  useEffect(() => {
    const onClip = (e: Event) => {
      if (!awaitingYYSnapshot.current) return;
      awaitingYYSnapshot.current = false;
      yySnapshotRef.current = (e as CustomEvent<string>).detail;
    };
    window.addEventListener('skena:clipboardContent', onClip);
    return () => window.removeEventListener('skena:clipboardContent', onClip);
  }, []);

  // - paste-to-node: DOM paste is the only channel that carries images/files (vscode clipboard API is text-only)
  useEffect(() => {
    const pendingVerify = new Map<string, string>();   // - requestId → raw text (text-node fallback)
    const verifyTimeouts = new Set<ReturnType<typeof setTimeout>>();   // - cleared on unmount (canvas switch)

    const onVerifyResult = (e: Event) => {
      const msg = (e as CustomEvent<MsgVerifyPathResult>).detail;
      const raw = pendingVerify.get(msg.requestId);
      if (raw === undefined) return;
      pendingVerify.delete(msg.requestId);
      if (msg.exists && msg.resolvedPath) insertPastedNode({ type: 'file', file: msg.resolvedPath });
      else insertPastedNode({ type: 'text', text: raw });
    };

    const onPaste = (e: ClipboardEvent) => {
      // - inert while search/marks panel is open (spec); marks panel has no input,
      // - so the activeElement guard below doesn't cover it
      if (panelOpenRef.current) return;
      // - inert while any editor/input owns the keyboard (Monaco node edit, chat input, search, marks)
      const ae = document.activeElement as HTMLElement | null;
      if (ae?.closest('.monaco-editor, input, textarea, [contenteditable="true"]')) return;
      const cd = e.clipboardData;
      if (!cd) return;

      const imageItem = Array.from(cd.items).find(it => it.kind === 'file' && it.type.startsWith('image/'));
      const action = classifyClipboard({
        hasImage:   !!imageItem,
        html:       cd.getData('text/html'),
        uriList:    cd.getData('text/uri-list'),
        text:       cd.getData('text/plain'),
        yySnapshot: yySnapshotRef.current,
      });
      if (action.kind === 'none') { if (clipboard) { e.preventDefault(); pasteInternalClipboard(); } return; }
      e.preventDefault();

      const focused = nodesRef.current.find(n => n.selected);
      switch (action.kind) {
        case 'cell-image': {
          const file = imageItem!.getAsFile();
          if (!file) {
            vscodePostMessage({ type: 'showWarning', text: 'Skena: could not read pasted image.' });
            return;
          }
          const reader = new FileReader();
          reader.onerror = () => vscodePostMessage({ type: 'showWarning', text: 'Skena: failed to read pasted image.' });
          reader.onload = () => {
            const dataUri = reader.result as string;
            if (dataUri.length > 5 * 1024 * 1024) {
              vscodePostMessage({ type: 'showWarning', text: 'Skena: pasted image exceeds 5 MB — canvas file will grow accordingly.' });
            }
            addCellNode(dataUri, 'image', focused?.id);
          };
          reader.readAsDataURL(file);
          return;
        }
        case 'cell-html':
          addCellNode(action.html, 'html', focused?.id);
          return;
        case 'cell-plotly':
          addCellNode(action.json, 'plotly', focused?.id);
          return;
        case 'figure-repr': {
          // - lossy widget repr can't render; prepend an actionable note (text nodes render markdown)
          const hint = '> ⚠️ Truncated Plotly **FigureWidget** repr — array data is abbreviated (`...`), so it can’t be rendered as a chart. In the notebook run `print(fig.to_json())` and paste that output for an interactive chart.\n\n';
          insertPastedNode({ type: 'text', text: hint + '```\n' + action.text + '\n```' });
          return;
        }
        case 'files': {
          // - text/uri-list can carry http links; only file-ish URIs go to the host resolver, web links become link nodes
          const webUris  = action.uris.filter(u => /^https?:\/\//.test(u));
          const fileUris = action.uris.filter(u => !/^https?:\/\//.test(u));
          webUris.forEach((u, i) => insertPastedNode({ type: 'link', url: u }, i));
          if (fileUris.length > 0) {
            const { x: vx, y: vy, zoom } = rfRef.current.getViewport();
            const position = focused
              ? { x: focused.position.x + Number(focused.style?.width ?? 400) + 40, y: focused.position.y }
              : { x: (-vx + window.innerWidth / 2) / zoom, y: storedY((-vy + window.innerHeight / 2) / zoom) };
            vscodePostMessage({ type: 'dropFiles', uris: fileUris, position, connectTo: focused?.id });
          }
          return;
        }
        case 'internal':
          pasteInternalClipboard();
          return;
        case 'noderef': {
          // - the title is a display hint only (the label drives the jump). Another canvas would need
          //   a host round trip to read, so only a reference to this canvas gets one
          const title = refPath && action.canvas === refPath ? refTitle(canvasRef.current, action.label) : undefined;
          insertPastedNode({ type: 'noderef', canvas: action.canvas, label: action.label, ...(title ? { title } : {}) });
          return;
        }
        case 'link':
          insertPastedNode({ type: 'link', url: action.url });
          return;
        case 'verify-path': {
          const requestId = `vp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
          pendingVerify.set(requestId, action.raw);
          // - 2s timeout → treat as non-existent (spec error handling)
          const tid = setTimeout(() => {
            verifyTimeouts.delete(tid);
            if (!pendingVerify.has(requestId)) return;
            pendingVerify.delete(requestId);
            insertPastedNode({ type: 'text', text: action.raw });
          }, 2000);
          verifyTimeouts.add(tid);
          vscodePostMessage({ type: 'verifyPath', requestId, path: action.raw });
          return;
        }
        case 'text':
          insertPastedNode({ type: 'text', text: action.text });
          return;
      }
    };

    // - verifyPathResult is dispatched on window (App.tsx); paste attaches to document —
    // - it bubbles there from any focused element, editable or not, in the Chromium webview
    window.addEventListener('skena:verifyPathResult', onVerifyResult);
    document.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('skena:verifyPathResult', onVerifyResult);
      document.removeEventListener('paste', onPaste);
      verifyTimeouts.forEach(clearTimeout);
    };
  }, [insertPastedNode, pasteInternalClipboard, addCellNode, refPath, storedY]);
  pasteReferenceRef.current = (text: string) => {
    const ref = parseNodeRef(text.trim());
    if (!ref) return;
    const title = refPath && ref.canvas === refPath ? refTitle(canvasRef.current, ref.label) : undefined;
    insertPastedNode({ type: 'noderef', canvas: ref.canvas, label: ref.label, ...(title ? { title } : {}) });
  };
  // - nodes copied in another canvas: the system clipboard's text then, so Ctrl+V of it pastes them here too
  useEffect(() => {
    const onCopied = (e: Event) => {
      const { osText, reference } = (e as CustomEvent<MsgNodeClipboard>).detail;
      if (reference === undefined && osText !== undefined) yySnapshotRef.current = osText;
    };
    window.addEventListener('skena:nodeClipboard', onCopied);
    return () => window.removeEventListener('skena:nodeClipboard', onCopied);
  }, []);

  // - handle sub-canvas extraction result from host
  useEffect(() => {
    const handler = (e: Event) => {
      pushHistory();
      const { portalNode, movedNodeIds } = (e as CustomEvent<MsgSubCanvasCreated>).detail;
      const removedIds = new Set(movedNodeIds);
      setNodes(nds => [
        ...nds.filter(n => !removedIds.has(n.id)),
        { ...toFlowNode(portalNode), selected: true },
      ]);
      setEdges(eds => eds.filter(e => !removedIds.has(e.source) && !removedIds.has(e.target)));
      canvasRef.current = {
        ...canvasRef.current,   // - keep metadata/viewport/counter: only nodes and edges changed
        nodes: [...canvasRef.current.nodes.filter(n => !removedIds.has(n.id)), portalNode],
        edges: canvasRef.current.edges.filter(e => !removedIds.has(e.fromNode) && !removedIds.has(e.toNode)),
      };
      pruneFolded(removedIds);
      scheduleSave();
      focusNodeById(portalNode.id);
    };
    window.addEventListener('skena:subCanvasCreated', handler);
    return () => window.removeEventListener('skena:subCanvasCreated', handler);
  }, [setNodes, setEdges, scheduleSave, focusNodeById, pushHistory, pruneFolded]);

  // ─── Alt+I from FloatingChat: restore canvas keyboard focus ───────────────
  //
  // When the user presses Alt+I while the chat input is active, FloatingChat
  // dispatches skena:restoreCanvasFocus.  We focus the last keyboard-focused
  // node while a fold does not hide it, else what focusFromView picks. The view stays as the user left
  // it: the chat's open conversation would otherwise count as covering the pane's lower part across its
  // whole width, and the node be panned up out of the place it was put in.

  useEffect(() => {
    const handler = () => {
      const id = lastFocusedNodeId.get(canvasPath);
      if (id && nodesRef.current.some(n => n.id === id) && !hiddenByFoldRef.current.has(id)) focusNodeById(id, false, true, true);
      else focusFromView();
    };
    window.addEventListener('skena:restoreCanvasFocus', handler);
    return () => window.removeEventListener('skena:restoreCanvasFocus', handler);
  }, [canvasPath, focusNodeById, focusFromView]);

  // ─── host-driven jump: cross-canvas node reference opened this canvas ─────
  //
  // App.tsx relays the host's { type: 'focusNode', id } as skena:focusNodeRequest
  // once canvasLoaded has landed. Select + center the referenced node.

  useEffect(() => {
    const handler = (e: Event) => {
      const { id } = (e as CustomEvent<{ id: string }>).detail;
      // - mark it pending so the reload effect force-centers it once nodes land (first open),
      // - and try centering now for the already-open case; clear the mark after it can't apply
      pendingCrossFocusRef.current = id;
      revealAndFocus(id, { forceCenter: true });
      window.setTimeout(() => { if (pendingCrossFocusRef.current === id) pendingCrossFocusRef.current = null; }, 1500);
    };
    window.addEventListener('skena:focusNodeRequest', handler);
    return () => window.removeEventListener('skena:focusNodeRequest', handler);
  }, [revealAndFocus]);

  // - go to definition landed in a code cell (cellDefinition.ts, referencePeek.ts, or the host's quick
  //   pick): the jump every other path takes (revealAndFocus: a folded section unfolds, the cell is
  //   focused once drawn), then its editor opens at the line once it has mounted (its enterEdit
  //   listener takes the request), tried until JUMP_WAIT_MS from the request. A cell deleted
  //   meanwhile is noted in the cell that asked (`from`), if that one is still there.
  useEffect(() => {
    let stop: (() => void) | null = null;
    const handler = (e: Event) => {
      const { id, line, col, from } = (e as CustomEvent<{ id: string; line: number; col: number; from?: string }>).detail;
      stop?.();
      const exists = (nid: string) => nodesRef.current.some(n => n.id === nid);
      if (!exists(id)) {
        if (from !== undefined && exists(from)) noteInCell(from, 'that cell no longer exists');
        return;
      }
      const until = performance.now() + JUMP_WAIT_MS;
      // - true when the editor took the request
      const open = (): boolean => {
        const detail = { id, cursor: { line, col }, taken: false };
        window.dispatchEvent(new CustomEvent('skena:enterEdit', { detail }));
        return detail.taken;
      };
      revealAndFocus(id, { then: drawn => {
        if (!drawn || open()) return;
        const timer = window.setInterval(() => {
          if (!exists(id) || open() || performance.now() >= until) stop?.();
        }, 30);
        stop = () => { window.clearInterval(timer); stop = null; };
      } });
    };
    window.addEventListener('skena:goToCell', handler);
    return () => { stop?.(); window.removeEventListener('skena:goToCell', handler); };
  }, [revealAndFocus]);

  // - the same for a reference to a section (S3): the host found the label; it is read here against
  //   the live stack order. Marked pending like a node, so a first open does not restore its last focus
  useEffect(() => {
    const handler = (e: Event) => {
      const { label } = (e as CustomEvent<{ label: string }>).detail;
      const lane = derivedLanesRef.current.find(l => l.label === label);
      if (!lane) return;
      const first = goToSectionRef.current(lane.id, true);
      const pending = first === null ? pendingCrossLaneRef : pendingCrossFocusRef;
      const key = first ?? lane.id;
      pending.current = key;
      window.setTimeout(() => { if (pending.current === key) pending.current = null; }, 1500);
    };
    window.addEventListener('skena:focusSectionRequest', handler);
    return () => window.removeEventListener('skena:focusSectionRequest', handler);
  }, []);

  // - the looking glass's pictures of every drawn node, made in the background (nodeSnapshots.ts), from
  //   when React Flow's node layer is there
  const hasNodes = nodes.length > 0;
  // - canvasRef is a ref, always current: one function for the view's life
  const tagsOfCanvas = useCallback(() => canvasTags(canvasRef.current.nodes), []);
  useEffect(() => {
    const layer = wrapperRef.current?.querySelector<HTMLElement>('.react-flow__nodes');
    return layer ? watchNodes(layer) : undefined;
  }, [hasNodes]);

  return (
    <ZoomLevelProvider>
    <LanesContext.Provider value={lanes}>
    <KernelsContext.Provider value={kernels}>
    <EdgeRoutesContext.Provider value={drawnRoutes}>
    <MosaicContext.Provider value={mosaicOn}>
    <CanvasTagsContext.Provider value={tagsOfCanvas}>
    <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'row' }}>
    <SectionRail lanes={shownLanes} kernels={railKernels} selectedNodeId={selectedNodeId} selectedBandId={selectedBand} runningIds={runningSections}
      runningCells={runningCells} onJump={handleJumpToRunning}
      onFold={handleFoldLane} onRun={handleRunLane} onStop={handleStopLane} onReflow={handleReflowLane} onDelete={handleDeleteLane}
      onBindKernel={handleBindKernel} onRename={handleRenameLane} onNewSection={handleNewSectionClick}
      onNewKernel={handleNewKernel} onRemoveKernel={handleRemoveKernel} onKernelAction={handleKernelActionForLane}
      onCopyReference={handleCopySectionReference} pickKernel={kernelPick} onKernelPickClosed={handleKernelPickClosed} />
    <div ref={wrapperRef} style={{ flex: '1 1 auto', minWidth: 0, position: 'relative' }} onContextMenu={handleContextMenu}>
      <React.Profiler id="canvas" onRender={onCanvasRender}>
      <ReactFlow
        proOptions={{ hideAttribution: true }}
        nodes={rfNodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        onNodesChange={customOnNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeDragStop={onNodeDragStop}
        onNodeDragStart={onNodeDragStart}
        onConnect={onConnect}
        onConnectEnd={onConnectEnd}
        isValidConnection={isValidConnection}
        onBeforeDelete={onBeforeDelete}
        onNodesDelete={onNodesDelete}
        onEdgesDelete={onEdgesDelete}
        onNodeClick={onNodeClick}
        onPaneClick={clearBand}
        onNodeDoubleClick={onNodeDoubleClick}
        onEdgeDoubleClick={onEdgeDoubleClick}
        connectionMode={ConnectionMode.Loose}
        connectionRadius={35}
        disableKeyboardA11y={true}
        onDragOver={onDragOver}
        onDrop={onDrop}
        // - viewport persistence: restore saved position/zoom. No fitView prop: the load effect fits
        //   through fitClamped on the same condition, and React Flow's own fit is unbounded.
        defaultViewport={initialViewport(canvas.viewport)}
        // - the gesture span: data-skena-interacting while moving (see canvas.css); the viewport is
        //   saved when the span ends
        onMoveStart={onMoveStart}
        onMoveEnd={onMoveEnd}
        minZoom={MIN_ZOOM}
        maxZoom={MAX_ZOOM}
        translateExtent={TRANSLATE_EXTENT}
        deleteKeyCode="Delete"
        multiSelectionKeyCode="Shift"
        elevateEdgesOnSelect
      >
        <Background id="grid-fine" variant={BackgroundVariant.Lines} gap={GRID_FINE_STEP} lineWidth={1} color={GRID_FINE} />
        <Background id="grid-major" variant={BackgroundVariant.Lines} gap={GRID_MAJOR_STEP} lineWidth={1} color={GRID_MAJOR} />
        <SectionSeparators lanes={shownLanes} kernels={railKernels} selectedBandId={selectedBand} onUnfold={handleFoldLane} />
        <EdgeFollowHints shown={gShown} />
        <JumpTags shown={jumpShown} />
        <HelperLines horizontal={helperLines.horizontal} vertical={helperLines.vertical} />
        <Controls showInteractive={false} showFitView={false}>
          {/* - our own fit button: React Flow's fires an unbounded fitView */}
          <ControlButton onClick={() => { void fitClamped(); }} title="Fit view">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" />
            </svg>
          </ControlButton>
          {/* - minimap toggle button */}
          <ControlButton
            onClick={() => setShowMinimap(v => !v)}
            title={showMinimap ? 'Hide minimap' : 'Show minimap'}
            style={{ opacity: showMinimap ? 1 : 0.45 }}
          >
            {/* - simple map icon: outer rect + inner viewport rect */}
            <svg viewBox="0 0 16 16" fill="currentColor">
              <rect x="1" y="1" width="14" height="14" rx="1" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <rect x="4" y="4" width="5" height="4" rx="0.5" />
            </svg>
          </ControlButton>
        </Controls>
        <FocusFrame />
        {showMinimap && (
          <MiniMap
            nodeColor={n => (n.data as { accentColor?: string }).accentColor ?? '#888'}
            maskColor="rgba(0,0,0,0.3)"
            style={{ background: 'var(--vscode-sideBar-background)' }}
          />
        )}
      </ReactFlow>
      </React.Profiler>
      {searchOpen && (
        <CanvasSearch
          nodes={canvasRef.current.nodes.filter(n => !isGroup(n))}
          onFocus={(id, then) => revealAndFocus(id, { then })}
          onClose={() => setSearchOpen(false)}
        />
      )}
      <LookingGlass shown={glassPreview ? null : glassShown} />
      {kernelProgress && <ProgressBox text={kernelProgress.text} phase={kernelProgress.phase} />}
      {glassPreview && <div className="skena-glass-target" style={{ left: glassPreview.rect.x - 5, top: glassPreview.rect.y - 5, width: glassPreview.rect.w + 10, height: glassPreview.rect.h + 10 }} />}
      {glassPreview && <div className="skena-glass-hint">Enter: go here · Esc: back to the looking glass</div>}
      <BlockPalette />
      {knowledgeOpen && (
        <KnowledgeSearch
          onPick={handleKnowledgePick}
          onClose={closeKnowledge}
        />
      )}
      {marksOpen && (
        <MarksPanel
          lists={markListsRef.current}
          previous={marksRef.current['`']}
          nodes={nodes}
          sections={marksSections}
          onJump={jumpToRegister}
          onRemove={removeBookmark}
          onPickSection={handlePickSection}
          onClose={() => setMarksOpen(false)}
        />
      )}
      {contextMenu && (
        <ContextMenu
          screenX={contextMenu.screenX}
          screenY={contextMenu.screenY}
          selectedCount={nodes.filter(n => n.selected).length}
          hasClipboard={clipboard !== null}
          onClose={handleMenuClose}
          onAddText={handleMenuAddText}
          onAddCodeCell={handleMenuAddCodeCell}
          onAddKernel={handleMenuAddKernel}
          onAddUrl={handleMenuAddUrl}
          onSearch={handleMenuSearch}
          onCopy={handleCopy}
          onPaste={pasteInternalClipboard}
          onCopyNodeReference={handleCopyNodeReference}
          onMoveToSubCanvas={handleMoveToSubCanvas}
          onExportHtml={() => vscodePostMessage({ type: 'exportHtml' })}
        />
      )}
    </div>
    </div>
    </CanvasTagsContext.Provider>
    </MosaicContext.Provider>
    </EdgeRoutesContext.Provider>
    </KernelsContext.Provider>
    </LanesContext.Provider>
    </ZoomLevelProvider>
  );
}

// - memo: App keeps the focused node in its state for the chat, and re-rendered the whole canvas on every
//   focus move; the props here do not change then
export const CanvasView = React.memo(function CanvasView(props: CanvasViewProps): JSX.Element {
  return (
    <ReactFlowProvider>
      <CanvasViewInner {...props} />
    </ReactFlowProvider>
  );
});
