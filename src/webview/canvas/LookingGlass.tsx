import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { labelRest } from './jumpLabels';
import { sharpSnapshot, snapshotOf } from './nodeSnapshots';
import { nodeBorderColor } from './palette';
import { glassSettings } from './glassSettings';
import type { GlassRect } from './glassLayout';

/** - what leader leader a puts on screen (CanvasView builds it from glassLayout's fisheye) */
export interface GlassShown {
  /** - every node shown, where it is drawn, in pane px */
  boxes: (GlassRect & { id: string })[];
  /** - each node's size in canvas px (its picture is made at it), type and colour */
  nodes: Map<string, { w: number; h: number; type: string; color?: string }>;
  /** - the edges as polylines in pane px (their canvas routes, mapped) */
  paths: [number, number][][];
  /** - the focused node, framed red */
  focusedId: string | null;
  /** - the node each of h/j/k/l would focus from it: an arrow to each, and each framed */
  next: { dir: 'left' | 'right' | 'up' | 'down'; id: string }[];
  /** - the scale (pane px per canvas px) each of `next` is drawn at once a step focuses it: its picture is made
   *  at that scale while the glass is open, so the step does not show it blurred */
  nextScale: Map<string, number>;
  /** - a jump tag per node, in pane px; `nav`: one of the cross, labelled with the key h/j/k/l that goes there */
  tags: { id: string; label: string; x: number; y: number; nav?: boolean }[];
  typed: string;
}

const PANE_FILL = 'rgb(2, 5, 9)';
const GRID_FINE = 'rgba(0, 200, 255, 0.045)';
const GRID_MAJOR = 'rgba(0, 200, 255, 0.09)';
const NEXT_LINE = 'rgba(64, 255, 150, 0.95)';
const EDGE_STROKE = 'rgba(0, 200, 255, 0.4)';
/** - a node at least this big (pane px) gets the glowing frame with corner marks */
const FRAMED_W = 60, FRAMED_H = 30;
/** - ms an h/j/k/l step takes to move the nodes from where they were to where they go */
const STEP_MS = 200;

type Box = GlassRect & { id: string };
type Path = [number, number][];
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * The looking glass: over the whole pane, every node a small picture of itself (nodeSnapshots.ts; a box in its
 * colour until it has one), the nearer the focused node the bigger, the edges as lines, and a jump tag on every
 * node. Drawn when it opens, on one canvas, with the pictures there are; a node drawn bigger than its picture
 * then gets a sharp one made at its size, the biggest first, and the canvas is drawn again as they come.
 * h/j/k/l move the focus as on the canvas and the lens with it, the nodes moving from where they were to where
 * they go over STEP_MS, the tags and arrows back when they get there. It closes on a jump, a key that is not a
 * tag, a click or a pan.
 */

/** - at most this many nodes get a picture made per opening, biggest first: each is a task of tens of ms,
 *  made while the glass is open and stopped when it closes */
const SHARP_MARKERS = 80;
export function LookingGlass({ shown }: { shown: GlassShown | null }): JSX.Element | null {
  return shown === null ? null : <GlassLayer shown={shown} />;
}

function GlassLayer({ shown }: { shown: GlassShown }): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const tagsRef = useRef<HTMLDivElement>(null);
  const { boxes, nodes, paths } = shown;
  // - the boxes and edges last drawn (a step's move starts from them), the layout the move goes to, from where
  //   and since when; a picture that comes in during the move draws on without starting it again
  const drawnRef = useRef<{ boxes: Map<string, Box>; paths: Path[] } | null>(null);
  const moveRef = useRef<{ to: Box[]; from: { boxes: Map<string, Box>; paths: Path[] } | null; start: number; focusedId: string | null } | null>(null);
  // - the last picture drawn of each node, at its size: a step changes the DOM of the nodes it leaves and lands
  //   on, which drops their pictures (nodeSnapshots.ts watchNodes); this one is drawn until a new one is made
  const lastPictureRef = useRef(new Map<string, { picture: HTMLCanvasElement; w: number; h: number }>());
  // - counts the sharp pictures that came in: each one draws the canvas again
  const [sharpened, setSharpened] = useState(0);

  useEffect(() => {
    let closed = false;
    const dpr = window.devicePixelRatio || 1;
    const tried = new Set<string>();
    // - picture px per canvas px a node is drawn at (an h/j/k/l target: at once focused); of the nodes whose kept
    //   picture undersells it (or that have none) the focused one first, then the targets, then the biggest,
    //   chosen again before each picture: a changed node loses its picture after the glass was drawn
    const nextWanted = () => {
      let best: { id: string; scale: number; first: number } | null = null;
      for (const r of boxes) {
        const n = nodes.get(r.id);
        if (!n || tried.has(r.id)) continue;
        const scale = Math.max(r.w / n.w, shown.nextScale.get(r.id) ?? 0) * dpr;
        const have = snapshotOf(r.id, n.w, n.h);
        if (have && have.scale >= scale * 0.9) continue;
        const first = r.id === shown.focusedId ? 2 : shown.nextScale.has(r.id) ? 1 : 0;
        if (!best || first > best.first || (first === best.first && scale > best.scale)) best = { id: r.id, scale, first };
      }
      return best;
    };
    void (async () => {
      // - a step's move first: a picture holds the main thread for tens of ms and the move would stall; then one
      //   frame, so the node changes of this step have dropped their pictures
      const move = moveRef.current;
      if (move?.from) await new Promise(resolve => setTimeout(resolve, Math.max(0, move.start + STEP_MS - performance.now())));
      await new Promise(resolve => requestAnimationFrame(resolve));
      for (let made = 0; made < SHARP_MARKERS && !closed; made++) {
        const x = nextWanted();
        if (!x) return;
        tried.add(x.id);
        const snap = await sharpSnapshot(x.id, x.scale);
        if (!closed && snap) setSharpened(k => k + 1);
      }
    })();
    return () => { closed = true; };
  }, [boxes, nodes, shown.nextScale, shown.focusedId]);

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
    // - skena.lookingGlass.focusColor
    const focusLine = glassSettings().focusColor;
    // - `settled`: the layout as it is, with the arrows; else a frame of a step's move
    const paint = (drawn: Box[], drawnPaths: Path[], settled: boolean) => {
      // - the pane: near black over the live canvas, a faint grid, darker away from the focused node
      ctx.fillStyle = PANE_FILL;
      ctx.fillRect(0, 0, W, H);
      for (const [stepPx, color] of [[24, GRID_FINE], [120, GRID_MAJOR]] as const) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = 0.5; x < W; x += stepPx) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
        for (let y = 0.5; y < H; y += stepPx) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
        ctx.stroke();
      }
      const focus = drawn.find(r => r.id === shown.focusedId);
      const fx = focus ? focus.x + focus.w / 2 : W / 2, fy = focus ? focus.y + focus.h / 2 : H / 2;
      const shade = ctx.createRadialGradient(fx, fy, Math.min(W, H) / 4, fx, fy, Math.hypot(W, H));
      shade.addColorStop(0, 'rgba(0, 0, 0, 0)');
      shade.addColorStop(1, 'rgba(0, 0, 0, 0.55)');
      ctx.fillStyle = shade;
      ctx.fillRect(0, 0, W, H);
      // - the edges, along their routes
      ctx.strokeStyle = EDGE_STROKE;
      ctx.lineWidth = 1;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (const path of drawnPaths) {
        if (path.length < 2) continue;
        ctx.moveTo(path[0][0], path[0][1]);
        for (let i = 1; i < path.length; i++) ctx.lineTo(path[i][0], path[i][1]);
      }
      ctx.stroke();

      // - where h/j/k/l go: a thin dashed glowing arrow from the middle of the focused node's side that way to the
      //   middle of the target's facing side, under the nodes (a node it passes covers it); not while the nodes move
      const boxOf = new Map(drawn.map(r => [r.id, r]));
      // - an axis-aligned stretch of an arrow passing through a node's box (a px inside it)
      const hits = (p: [number, number], q: [number, number], r: Box) => (p[1] === q[1]
        ? p[1] > r.y + 1 && p[1] < r.y + r.h - 1 && Math.max(p[0], q[0]) > r.x + 1 && Math.min(p[0], q[0]) < r.x + r.w - 1
        : p[0] > r.x + 1 && p[0] < r.x + r.w - 1 && Math.max(p[1], q[1]) > r.y + 1 && Math.min(p[1], q[1]) < r.y + r.h - 1);
      if (focus && settled) {
        ctx.save();
        ctx.strokeStyle = NEXT_LINE;
        ctx.fillStyle = NEXT_LINE;
        ctx.shadowColor = NEXT_LINE;
        ctx.shadowBlur = 8;
        for (const { dir, id } of shown.next) {
          const t = boxOf.get(id);
          if (!t) continue;
          const tx = t.x + t.w / 2, ty = t.y + t.h / 2;
          const horiz = dir === 'left' || dir === 'right';
          const sign = dir === 'right' || dir === 'down' ? 1 : -1;
          const [ax, ay] = dir === 'right' ? [focus.x + focus.w, fy] : dir === 'left' ? [focus.x, fy] : dir === 'down' ? [fx, focus.y + focus.h] : [fx, focus.y];
          const [bx, by] = dir === 'right' ? [t.x, ty] : dir === 'left' ? [t.x + t.w, ty] : dir === 'down' ? [tx, t.y] : [tx, t.y + t.h];
          // - two right-angled routes for a target off the focused node's line: on that way to just short of the
          //   target and across into it, or a short step out, across, and on that way into it; the one through
          //   fewer other nodes
          let pts: [number, number][] = [[ax, ay], [bx, by]];
          if (horiz ? Math.abs(by - ay) > 1 : Math.abs(bx - ax) > 1) {
            const late: [number, number][] = horiz
              ? [[ax, ay], [sign > 0 ? Math.max(ax + 6, bx - 12) : Math.min(ax - 6, bx + 12), ay], [sign > 0 ? Math.max(ax + 6, bx - 12) : Math.min(ax - 6, bx + 12), by], [bx, by]]
              : [[ax, ay], [ax, sign > 0 ? Math.max(ay + 6, by - 12) : Math.min(ay - 6, by + 12)], [bx, sign > 0 ? Math.max(ay + 6, by - 12) : Math.min(ay - 6, by + 12)], [bx, by]];
            const early: [number, number][] = horiz
              ? [[ax, ay], [ax + sign * 12, ay], [ax + sign * 12, by], [bx, by]]
              : [[ax, ay], [ax, ay + sign * 12], [bx, ay + sign * 12], [bx, by]];
            const through = (route: [number, number][]) => drawn.filter(r => r.id !== shown.focusedId && r.id !== id
              && route.some((q, i) => i > 0 && hits(route[i - 1], q, r))).length;
            pts = through(early) < through(late) ? early : late;
          }
          const [px, py] = pts[pts.length - 2];
          const len = Math.hypot(bx - px, by - py);
          if (len < 2) continue;
          const ux = (bx - px) / len, uy = (by - py) / len, head = Math.min(9, len);
          ctx.lineWidth = 1.5;
          ctx.setLineDash([6, 4]);
          ctx.beginPath();
          ctx.moveTo(pts[0][0], pts[0][1]);
          for (let i = 1; i < pts.length - 1; i++) ctx.lineTo(pts[i][0], pts[i][1]);
          ctx.lineTo(bx - ux * head, by - uy * head);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.lineTo(bx - ux * head - uy * head * 0.5, by - uy * head + ux * head * 0.5);
          ctx.lineTo(bx - ux * head + uy * head * 0.5, by - uy * head - ux * head * 0.5);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }

      // - the nodes: no two overlap, so the order does not matter
      for (const r of drawn) {
        const n = nodes.get(r.id);
        if (!n) continue;
        const focused = r.id === shown.focusedId;
        const line = focused ? focusLine : nodeBorderColor(n.type, n.color) ?? '#888';
        const snap = snapshotOf(r.id, n.w, n.h);
        const last = lastPictureRef.current.get(r.id);
        const picture = snap?.picture ?? (last && Math.abs(last.w - n.w) <= 1 && Math.abs(last.h - n.h) <= 1 ? last.picture : null);
        if (snap) lastPictureRef.current.set(r.id, { picture: snap.picture, w: n.w, h: n.h });
        if (picture) {
          ctx.drawImage(picture, r.x, r.y, r.w, r.h);
        } else {
          ctx.fillStyle = 'rgba(40, 46, 54, 0.95)';
          ctx.fillRect(r.x, r.y, r.w, r.h);
        }
        if (focused || (r.w >= FRAMED_W && r.h >= FRAMED_H)) {
          // - a glowing line and corner marks
          ctx.save();
          ctx.shadowColor = line;
          ctx.shadowBlur = focused ? 10 : 6;
          ctx.strokeStyle = line;
          ctx.lineWidth = 1;
          ctx.strokeRect(r.x + 0.5, r.y + 0.5, Math.max(1, r.w - 1), Math.max(1, r.h - 1));
          ctx.lineWidth = focused ? 3 : 2;
          const c = Math.min(16, r.w / 4, r.h / 4);
          ctx.beginPath();
          for (const [x, y, dx, dy] of [[r.x, r.y, 1, 1], [r.x + r.w, r.y, -1, 1], [r.x, r.y + r.h, 1, -1], [r.x + r.w, r.y + r.h, -1, -1]]) {
            ctx.moveTo(x + dx * c, y);
            ctx.lineTo(x, y);
            ctx.lineTo(x, y + dy * c);
          }
          ctx.stroke();
          ctx.restore();
        } else {
          ctx.strokeStyle = line;
          ctx.lineWidth = 1;
          ctx.strokeRect(r.x + 0.5, r.y + 0.5, Math.max(1, r.w - 1), Math.max(1, r.h - 1));
        }
      }

      // - each h/j/k/l target framed, over the nodes
      if (focus && settled) {
        ctx.save();
        ctx.strokeStyle = NEXT_LINE;
        ctx.shadowColor = NEXT_LINE;
        ctx.shadowBlur = 8;
        ctx.lineWidth = 1.5;
        for (const { id } of shown.next) {
          const t = boxOf.get(id);
          if (t) ctx.strokeRect(t.x - 1.5, t.y - 1.5, t.w + 3, t.h + 3);
        }
        ctx.restore();
      }
      // - the focused node over everything, brighter than the targets: a wide glowing frame just outside it, drawn
      //   twice for a stronger glow, and long corner marks
      if (focus) {
        ctx.save();
        ctx.strokeStyle = focusLine;
        ctx.shadowColor = focusLine;
        ctx.shadowBlur = 22;
        ctx.lineWidth = 2.5;
        for (let i = 0; i < 2; i++) ctx.strokeRect(focus.x - 3, focus.y - 3, focus.w + 6, focus.h + 6);
        ctx.lineWidth = 4;
        const c = Math.min(28, focus.w / 3, focus.h / 3);
        ctx.beginPath();
        for (const [x, y, dx, dy] of [[focus.x - 3, focus.y - 3, 1, 1], [focus.x + focus.w + 3, focus.y - 3, -1, 1], [focus.x - 3, focus.y + focus.h + 3, 1, -1], [focus.x + focus.w + 3, focus.y + focus.h + 3, -1, -1]]) {
          ctx.moveTo(x + dx * c, y);
          ctx.lineTo(x, y);
          ctx.lineTo(x, y + dy * c);
        }
        ctx.stroke();
        ctx.restore();
      }
      drawnRef.current = { boxes: new Map(drawn.map(r => [r.id, r])), paths: drawnPaths };
    };
    // - a new layout: an h/j/k/l step (the focus changed) moves the nodes there from where they are drawn, any
    //   other one (a first key's narrowing, Backspace) is drawn at once
    let move = moveRef.current;
    if (move?.to !== boxes) {
      const stepped = move !== null && move.focusedId !== shown.focusedId && drawnRef.current !== null;
      move = moveRef.current = { to: boxes, from: stepped ? drawnRef.current : null, start: performance.now(), focusedId: shown.focusedId };
    }
    const { from, start } = move;
    let raf = 0;
    const frame = () => {
      const t = from ? Math.min(1, (performance.now() - start) / STEP_MS) : 1;
      const tags = tagsRef.current;
      if (!from || t >= 1) {
        if (tags) tags.style.visibility = '';
        paint(boxes, paths, true);
        return;
      }
      if (tags) tags.style.visibility = 'hidden';
      const e = 1 - (1 - t) ** 3;
      const drawn = boxes.map(r => {
        const f = from.boxes.get(r.id);
        return f ? { id: r.id, x: lerp(f.x, r.x, e), y: lerp(f.y, r.y, e), w: lerp(f.w, r.w, e), h: lerp(f.h, r.h, e) } : r;
      });
      // - the edges move with the nodes, point for point, when they are the same ones; else they wait
      const same = from.paths.length === paths.length && paths.every((q, i) => from.paths[i].length === q.length);
      const drawnPaths = same ? paths.map((q, i) => q.map(([x, y], j): [number, number] => [lerp(from.paths[i][j][0], x, e), lerp(from.paths[i][j][1], y, e)])) : [];
      paint(drawn, drawnPaths, false);
      raf = requestAnimationFrame(frame);
    };
    frame();
    return () => cancelAnimationFrame(raf);
  }, [boxes, nodes, paths, sharpened, shown.focusedId, shown.next]);

  return (
    <div className="skena-looking-glass" style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 6, overflow: 'hidden' }}>
      <canvas ref={canvasRef} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} />
      <div ref={tagsRef} style={{ position: 'absolute', inset: 0 }}>
        {shown.tags.flatMap(t => {
          const rest = t.nav ? (shown.typed === '' ? t.label : null) : labelRest(t.label, shown.typed);
          return rest === null ? [] : [
            <div
              key={t.id}
              data-node={t.id}
              className={t.nav ? 'skena-jump-tag skena-jump-tag--nav' : 'skena-jump-tag'}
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
    </div>
  );
}
