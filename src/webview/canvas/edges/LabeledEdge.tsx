/**
 * LabeledEdge — canvas edge with optional label at midpoint.
 *
 * Routing strategy:
 *   An edge inside a section is routed with the whole section in one pass by CanvasView
 *   (src/shared/edgeRouting.ts); this component only draws the polyline it finds in
 *   EdgeRoutesContext.  An edge with no entry there — the two ends in different sections,
 *   or a canvas with no sections — falls back to the per-edge orthogonal router
 *   (src/shared/orthogonalRoute.ts), which produces PCB-style axis-aligned polylines that avoid all
 *   node bounding boxes.  Corners are drawn with small quadratic-bezier rounds (8 px radius).
 *
 * Look:
 *   Edges are chrome, not content: 1 px at 60% opacity.  The colour set on the canvas edge wins;
 *   without one the edge takes the border colour of the node it leaves (palette.nodeBorderColor),
 *   so a link reads as coming out of that node.  On a mosaic canvas, where nodes sit close and
 *   their borders would hide an edge in the same colour, an edge with no colour of its own is
 *   amber (palette.MOSAIC_EDGE): 1.25 px at 80% opacity.  The kind shows only as the line style: the
 *   code → output link is dotted, every other edge is a plain line.  The edges of one border are
 *   told apart by their exit point.
 *   An edge of the focused node draws at full opacity and wider; while animated — the run path
 *   from a running cell to its kernel — it draws lightened and wider again; both stack under the
 *   selected style.  The arrowhead follows the stroke: React Flow builds its marker defs from the
 *   edge object, which cannot know the computed colour, so an edge colouring itself renders its
 *   own marker.
 *
 * Label editing:
 *   Double-click the edge path (or existing label) → enters inline edit mode.
 *   CanvasView fires `skena:editEdgeLabel` with { id } to trigger this.
 *   On commit (Enter / blur) the component fires `skena:edgeLabelSave` with { id, label }.
 *   Escape cancels without saving.
 */

import React, { useState, useEffect, useRef, useCallback, useContext } from 'react';
import { EdgeProps, BaseEdge, EdgeLabelRenderer, Position, useStore } from '@xyflow/react';
import { routeOrthogonal, ORTHOGONAL_CORNER_R, type NodeRect } from '../../../shared/orthogonalRoute';
import { edgeLabelPoint, waypointPath } from '../../../shared/edgePath';
import { ZOOM_WIDTH_CLASS, useZoomVars, zoomInvariantWidth } from '../nodes/nodeShared';
import { edgeKindColor, lighten, MOSAIC_EDGE, nodeBorderColor } from '../palette';
import { useEdgeRoute } from '../EdgeRoutesContext';
import { MosaicContext } from '../MosaicContext';
import { useThemeTick } from '../../theme';
import type { EdgeKind } from '../../../shared/edgeRouting';

// - what this file needs of a React Flow node, taken structurally so it does not depend on the
//   store's internal node type
interface StoreNode {
  id: string;
  type?: string;
  selected?: boolean;
  dragging?: boolean;
  data?: { accentColor?: string };
  position: { x: number; y: number };
  measured?: { width?: number | null; height?: number | null };
  style?: unknown;
}

// - edges read as chrome: a hairline at well under full strength until something points at them
const EDGE_WIDTH_PX = 1;
const EDGE_OPACITY = 0.6;
// - an edge of the focused node: full strength, so the node's own links stand out of the mesh
const FOCUS_WIDTH = 1.3;
// - how much brighter and wider a running edge draws than the same edge at rest
const RUNNING_LIGHTEN = 0.25;
const RUNNING_WIDTH = 1.3;
// - the kind is readable without colour too (spec §3). Lengths are multiples of the 1 px base width,
//   so the scaler below stretches the dashes by exactly the factor it stretches the line.
// - only the code → output link is dotted; everything else is a plain line (user, 2026-09-11)
const DASH_BY_KIND: Record<EdgeKind, [number, number] | null> = {
  sequence: null,
  output: [1.5, 3],
  context: null,
};

/**
 * A marker id for one edge. Sanitising alone is not injective — two ids differing only in a stripped
 * character would collide, and `url(#…)` takes the first match — so a hash of the raw id follows it.
 */
function markerKey(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (Math.imul(h, 31) + id.charCodeAt(i)) | 0;
  return `${id.replace(/[^\w-]/g, '_')}-${(h >>> 0).toString(36)}`;
}

// - every node as a box the per-edge fallback router must stay out of
function obstacles(nodes: readonly StoreNode[]): NodeRect[] {
  return nodes
    .map(n => ({
      x: n.position.x,
      y: n.position.y,
      w: n.measured?.width  ?? Number((n.style as React.CSSProperties | undefined)?.width  ?? 200),
      h: n.measured?.height ?? Number((n.style as React.CSSProperties | undefined)?.height ?? 150),
    }));
}

// ─── component ────────────────────────────────────────────────────────────────

export function LabeledEdgeComponent({
  id, source, target,
  sourceX, sourceY, targetX, targetY,
  sourcePosition, targetPosition,
  style, label, markerEnd, selected, animated, data,
}: EdgeProps): JSX.Element {

  const [editing, setEditing] = useState(false);
  const [draft,   setDraft]   = useState(String(label ?? ''));
  const inputRef = useRef<HTMLInputElement>(null);

  // - sync draft when label prop changes from outside (e.g. undo/redo)
  useEffect(() => { if (!editing) setDraft(String(label ?? '')); }, [label, editing]);

  // - CanvasView fires this when the user double-clicks the edge path
  useEffect(() => {
    const handler = (e: Event) => {
      const { id: targetId } = (e as CustomEvent<{ id: string }>).detail;
      if (targetId !== id) return;
      setDraft(String(label ?? ''));
      setEditing(true);
    };
    window.addEventListener('skena:editEdgeLabel', handler);
    return () => window.removeEventListener('skena:editEdgeLabel', handler);
  }, [id, label]);

  // - focus input as soon as edit mode activates
  useEffect(() => {
    if (editing) requestAnimationFrame(() => inputRef.current?.focus());
  }, [editing]);

  const commit = useCallback((value: string) => {
    setEditing(false);
    window.dispatchEvent(new CustomEvent('skena:edgeLabelSave', { detail: { id, label: value.trim() } }));
  }, [id]);

  const cancel = useCallback(() => setEditing(false), []);

  // - what this edge needs of its two nodes, each a plain value: a focus move re-renders only the edges of
  //   the two nodes whose focus changed (subscribed to the whole node array, every edge re-rendered on
  //   every step). `focused`: an end is the node the keys are on; the source's type and colour give the
  //   edge its colour; `endMoving` is true while either end is being dragged — CanvasView freezes the
  //   section pass for the length of a drag (one pass per frame is too slow), so its polyline still points
  //   at where the node was, and this one edge routes itself instead. The drop is a position change of its
  //   own, which re-runs the pass and puts the edge in its lane.
  const focused = useStore(s => !!(s.nodeLookup.get(source)?.selected || s.nodeLookup.get(target)?.selected));
  const endMoving = useStore(s => s.nodeLookup.get(source)?.dragging === true || s.nodeLookup.get(target)?.dragging === true);
  const sourceType = useStore(s => s.nodeLookup.get(source)?.type);
  const sourceAccent = useStore(s => (s.nodeLookup.get(source)?.data as { accentColor?: string } | undefined)?.accentColor);
  const route = useEdgeRoute(id);
  const routed = !!route && !route.fallback && !endMoving && route.points.length >= 2;
  // - only an edge the section pass did not draw routes itself, against every node, and so needs them all
  const allNodes = useStore(s => (routed ? null : s.nodes)) as readonly StoreNode[] | null;

  // - the section pass drew this one; otherwise route it alone against every node as before
  const pts = routed
    ? route!.points
    : routeOrthogonal(sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, obstacles(allNodes ?? []));
  const edgePath = waypointPath(pts, ORTHOGONAL_CORNER_R);
  const [labelX, labelY] = edgeLabelPoint(pts);

  // - the zoom-invariant width of a 1 px line, as a CSS length (the scaler node borders use, so edges
  //   thin out with the chrome rather than on their own). The scaler is linear in its base, so
  //   multiplying any length by it gives that length through the same zoom-invariant factor the width
  //   went through. The browser works it out from --skena-zoom on the path, so a zoom re-renders nothing.
  const mosaic = useContext(MosaicContext);
  const baseOpacity = mosaic ? MOSAIC_EDGE.opacity : EDGE_OPACITY;
  const sw = zoomInvariantWidth(mosaic ? MOSAIC_EDGE.width : EDGE_WIDTH_PX);
  const zoomVars = useZoomVars();
  // - edgeKindColor reads the VS Code theme kind once, at this render; the tick re-renders on a swap
  useThemeTick();
  const kind = route?.kind ?? 'context';
  // - a colour set on the canvas edge is in style.stroke and wins. Otherwise the edge takes the border
  //   colour of the node it leaves, so a link reads as coming out of that node. The kind token is only
  //   the last resort, for a source React Flow does not have (an edge to another canvas's node).
  const baseColor = ((style as React.CSSProperties | undefined)?.stroke as string | undefined)
    ?? (mosaic ? MOSAIC_EDGE.color : nodeBorderColor(sourceType, sourceAccent) ?? edgeKindColor(kind));
  // - running: this edge is on the path from a running cell to its kernel (spec §3)
  const edgeColor = animated ? lighten(baseColor, RUNNING_LIGHTEN) : baseColor;
  // - an edge of the focused node, then a running one, then the selected edge: each widens the last
  const widthFactor = (focused ? FOCUS_WIDTH : 1) * (animated ? RUNNING_WIDTH : 1);
  const dash = DASH_BY_KIND[kind];
  const lineStyle: React.CSSProperties = {
    ...style,
    ...zoomVars,
    stroke: edgeColor,
    strokeOpacity: focused ? 1 : baseOpacity,
    ...(dash ? { strokeDasharray: `calc(${sw} * ${dash[0]}) calc(${sw} * ${dash[1]})` } : {}),
  };
  const activeStyle: React.CSSProperties = selected
    ? { ...lineStyle, strokeWidth: `calc(${sw} * ${widthFactor * 1.6})`, filter: `drop-shadow(0 0 4px ${edgeColor})` }
    : { ...lineStyle, strokeWidth: `calc(${sw} * ${widthFactor})` };

  // - React Flow resolves an edge's markerEnd object into a url() before this component sees it, so an
  //   arrow whose colour was decided here needs a marker of its own
  const ownArrow = !markerEnd && ((data as { arrow?: boolean } | undefined)?.arrow ?? false);
  const arrowId = `sk-arrow-${markerKey(id)}`;

  const labelStyle: React.CSSProperties = {
    position:     'absolute',
    transform:    `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
    fontSize:     10,
    padding:      '2px 7px',
    borderRadius: 5,
    background:   'var(--vscode-editor-background)',
    border:       `1.5px solid ${edgeColor}`,
    color:        'var(--vscode-foreground)',
    pointerEvents: 'all',
    whiteSpace:   'nowrap',
    // - elevateEdgesOnSelect raises the SVG edge above the EdgeLabelRenderer portal;
    // - a positive zIndex keeps the label on top regardless of edge selection state
    zIndex:       10,
  };

  return (
    <>
      {ownArrow && (
        <defs>
          <marker
            id={arrowId} className="react-flow__arrowhead" markerWidth="12.5" markerHeight="12.5"
            viewBox="-10 -10 20 20" markerUnits="strokeWidth" orient="auto-start-reverse" refX="0" refY="0"
          >
            {/* - a marker renders as its own subtree, so the path's strokeOpacity never reaches it */}
            <polyline
              className="arrowclosed" points="-5,-4 0,0 -5,4 -5,-4" strokeWidth="1"
              strokeLinecap="round" strokeLinejoin="round" stroke={edgeColor} fill={edgeColor}
              opacity={focused ? 1 : baseOpacity}
            />
          </marker>
        </defs>
      )}
      <BaseEdge id={id} path={edgePath} className={ZOOM_WIDTH_CLASS} style={activeStyle} markerEnd={ownArrow ? `url(#${arrowId})` : markerEnd} />

      <EdgeLabelRenderer>
        {editing ? (
          <input
            ref={inputRef}
            className="nodrag nopan skena-edge-label-input"
            style={{ ...labelStyle, minWidth: 80, outline: 'none' }}
            value={draft}
            onChange={e => setDraft(e.target.value)}
            onBlur={() => commit(draft)}
            onKeyDown={e => {
              e.stopPropagation();
              if (e.key === 'Enter') { e.preventDefault(); commit(draft); }
              if (e.key === 'Escape') { e.preventDefault(); cancel(); }
            }}
          />
        ) : (
          // - always render a hit-area div so double-click works even with no label
          <div
            className="nodrag nopan"
            style={{
              ...labelStyle,
              opacity:   label ? 1 : 0,
              minWidth:  label ? undefined : 20,
              minHeight: label ? undefined : 12,
              cursor:    'text',
            }}
            onDoubleClick={e => {
              e.stopPropagation();
              setDraft(String(label ?? ''));
              setEditing(true);
            }}
          >
            {label ? String(label) : ''}
          </div>
        )}
      </EdgeLabelRenderer>
    </>
  );
}
