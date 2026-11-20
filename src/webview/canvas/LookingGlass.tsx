import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { labelRest } from './jumpLabels';
import { sharpSnapshot, snapshotOf } from './nodeSnapshots';
import { nodeBorderColor } from './palette';
import type { GlassLayout } from './glassLayout';

/** - what leader leader a puts on screen (CanvasView builds it from glassLayout) */
export interface GlassShown {
  layout: GlassLayout;
  /** - each node's size in canvas px (its picture is made at it), type and colour */
  nodes: Map<string, { w: number; h: number; type: string; color?: string }>;
  /** - the edges to and between markers, as polylines in pane px (their canvas routes, mapped) */
  paths: [number, number][][];
  /** - the focused node: kept live when on screen (a hole in the band), its marker framed red when not */
  focusedId: string | null;
  /** - a jump tag per node, at its marker or where it is drawn in the middle, in pane px */
  tags: { id: string; label: string; x: number; y: number }[];
  typed: string;
}

const BAND_FILL = 'rgba(2, 5, 9, 0.97)';
const GRID_FINE = 'rgba(0, 200, 255, 0.045)';
const GRID_MAJOR = 'rgba(0, 200, 255, 0.09)';
const MIDDLE_LINE = 'rgba(255, 64, 64, 0.85)';
const EDGE_STROKE = 'rgba(0, 200, 255, 0.5)';

/**
 * The looking glass: over the pane, a band around a middle rectangle in which every node outside the
 * middle is a small picture of itself (nodeSnapshots.ts; a box in its colour until it has one), the edges
 * to and between them as lines, and a jump tag on every node. Drawn when it opens, on one canvas, with the
 * pictures there are; a marker drawn bigger than its picture then gets a sharp one made at its size, the
 * biggest first, and the canvas is drawn again as they come. The middle stays the live canvas. It closes
 * on a jump, a key that is not a tag, a click or a pan.
 */

/** - at most this many markers get a sharp picture per opening: each is a task of tens of ms */
const SHARP_MARKERS = 16;
export function LookingGlass({ shown }: { shown: GlassShown | null }): JSX.Element | null {
  return shown === null ? null : <GlassLayer shown={shown} />;
}

function GlassLayer({ shown }: { shown: GlassShown }): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { layout, nodes, paths } = shown;
  // - counts the sharp pictures that came in: each one draws the canvas again
  const [sharpened, setSharpened] = useState(0);

  useEffect(() => {
    let closed = false;
    const dpr = window.devicePixelRatio || 1;
    // - picture px per canvas px each marker is drawn at, biggest first; only those the kept picture undersells
    const wants = layout.markers
      .map(r => { const n = nodes.get(r.id); return n ? { id: r.id, scale: (r.w / n.w) * dpr, n } : null; })
      .filter((x): x is { id: string; scale: number; n: { w: number; h: number; type: string } } => x !== null)
      .filter(x => { const have = snapshotOf(x.id, x.n.w, x.n.h); return !have || have.scale < x.scale * 0.9; })
      .sort((a, b) => b.scale - a.scale)
      .slice(0, SHARP_MARKERS);
    void (async () => {
      for (const x of wants) {
        if (closed) return;
        const snap = await sharpSnapshot(x.id, x.scale);
        if (!closed && snap) setSharpened(k => k + 1);
      }
    })();
    return () => { closed = true; };
  }, [layout, nodes]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const box = canvas?.parentElement;
    if (!canvas || !box) return;
    const dpr = window.devicePixelRatio || 1;
    const W = box.clientWidth, H = box.clientHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const m = layout.middle;

    // - everything in the band only: the middle is the live canvas
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.rect(m.x, m.y, m.w, m.h);
    ctx.clip('evenodd');
    // - the band: near black over the live canvas, a faint grid, darker toward the pane's corners
    ctx.fillStyle = BAND_FILL;
    ctx.fillRect(0, 0, W, H);
    for (const [stepPx, color] of [[24, GRID_FINE], [120, GRID_MAJOR]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = (m.x % stepPx) + 0.5; x < W; x += stepPx) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
      for (let y = (m.y % stepPx) + 0.5; y < H; y += stepPx) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
      ctx.stroke();
    }
    const shade = ctx.createRadialGradient(W / 2, H / 2, Math.min(m.w, m.h) / 2, W / 2, H / 2, Math.hypot(W, H) / 2);
    shade.addColorStop(0, 'rgba(0, 0, 0, 0)');
    shade.addColorStop(1, 'rgba(0, 0, 0, 0.55)');
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, W, H);
    // - the edges, along their routes
    ctx.strokeStyle = EDGE_STROKE;
    ctx.lineWidth = 1;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const path of paths) {
      if (path.length < 2) continue;
      ctx.moveTo(path[0][0], path[0][1]);
      for (let i = 1; i < path.length; i++) ctx.lineTo(path[i][0], path[i][1]);
    }
    ctx.stroke();
    ctx.restore();
    // - the nodes kept live outside the middle: the band leaves them uncovered
    for (const h of layout.holes) ctx.clearRect(h.x, h.y, h.w, h.h);

    // - the markers, the big ones first: a small far one where a big near one lies is drawn on it, so every
    //   marker shows next to its own tag
    for (const r of [...layout.markers].sort((a, b) => b.w * b.h - a.w * a.h)) {
      const n = nodes.get(r.id);
      if (!n) continue;
      const frame = nodeBorderColor(n.type, n.color) ?? '#888';
      const snap = snapshotOf(r.id, n.w, n.h);
      if (snap) {
        ctx.drawImage(snap.picture, r.x, r.y, r.w, r.h);
      } else {
        ctx.fillStyle = 'rgba(40, 46, 54, 0.95)';
        ctx.fillRect(r.x, r.y, r.w, r.h);
      }
      const focused = r.id === shown.focusedId;
      ctx.strokeStyle = focused ? MIDDLE_LINE : frame;
      ctx.lineWidth = focused ? 2 : 1;
      ctx.strokeRect(r.x + 0.5, r.y + 0.5, Math.max(1, r.w - 1), Math.max(1, r.h - 1));
      ctx.lineWidth = 1;
    }

    // - the middle's frame: a glowing line and corner marks
    ctx.save();
    ctx.shadowColor = MIDDLE_LINE;
    ctx.shadowBlur = 10;
    ctx.strokeStyle = MIDDLE_LINE;
    ctx.lineWidth = 1;
    ctx.strokeRect(m.x + 0.5, m.y + 0.5, m.w - 1, m.h - 1);
    ctx.lineWidth = 3;
    const c = 18;
    ctx.beginPath();
    for (const [x, y, dx, dy] of [[m.x, m.y, 1, 1], [m.x + m.w, m.y, -1, 1], [m.x, m.y + m.h, 1, -1], [m.x + m.w, m.y + m.h, -1, -1]]) {
      ctx.moveTo(x + dx * c, y);
      ctx.lineTo(x, y);
      ctx.lineTo(x, y + dy * c);
    }
    ctx.stroke();
    ctx.restore();
  }, [layout, nodes, paths, sharpened, shown.focusedId]);

  return (
    <div className="skena-looking-glass" style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 6, overflow: 'hidden' }}>
      <canvas ref={canvasRef} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} />
      {shown.tags.flatMap(t => {
        const rest = labelRest(t.label, shown.typed);
        return rest === null ? [] : [
          <div
            key={t.id}
            data-node={t.id}
            className="skena-jump-tag"
            style={{
              left: `clamp(0px, ${t.x}px, calc(100% - ${rest.length}ch - 8px))`,
              top: `clamp(0px, ${t.y}px, calc(100% - 16px))`,
            }}
          >
            {rest}
          </div>,
        ];
      })}
    </div>
  );
}
