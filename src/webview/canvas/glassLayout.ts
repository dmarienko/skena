/**
 * The looking glass's layout (LookingGlass.tsx draws it). The pane is split into a middle rectangle and a
 * band around it, `band` of the width and of the height on each side. The middle shows the canvas as it
 * is; every node outside it gets a marker in the band:
 *
 *  - placed each axis on its own: x by how far the node is left or right of the middle, y by how far above
 *    or below, so rows and columns stay straight and the order of the nodes along each axis is kept;
 *  - on each side, the rest of the canvas there (Dmax beyond the middle's edge) put in the band: when it is
 *    all on screen as it is, that side has no band (the middle reaches the pane's edge); shrunk evenly to
 *    fill the band when it fits at `start` times the zoom;
 *    else squeezed to fill it exactly, depth t = ln(1 + k D/Dmax) / ln(1 + k) for canvas distance D beyond
 *    the edge, k such that the band starts at `start` times the zoom;
 *  - sized by the band's scale at the node's centre, so nearer nodes are bigger, and never smaller than
 *    `minPx` on its short side;
 *  - kept inside the pane, pushed out of the middle when it would reach into it, and moved off the markers
 *    already placed, nearest first, when there is room.
 *
 * All in pane px (0,0 the pane's top-left) and display canvas coordinates (folded sections closed).
 */

export interface GlassNode { id: string; x: number; y: number; w: number; h: number }
export interface GlassRect { x: number; y: number; w: number; h: number }
/** - the pane and React Flow's transform: screen = canvas * zoom + (tx, ty) */
export interface GlassView { width: number; height: number; tx: number; ty: number; zoom: number }
export interface GlassOptions { band: number; start: number; minPx: number }
/** - a node outside the middle: where its marker goes; `scale`, screen px per canvas px at its centre */
export interface GlassMarker extends GlassRect { id: string; scale: number }
export interface GlassLayout {
  /** - the middle rectangle */
  middle: GlassRect;
  /** - nodes kept live where they are though outside the middle (the focused one): the band leaves them
   *  uncovered and the markers keep out of them */
  holes: (GlassRect & { id: string })[];
  /** - the nodes that reach into the middle, where they are drawn */
  inView: (GlassRect & { id: string })[];
  markers: GlassMarker[];
}

export const GLASS_DEFAULTS: GlassOptions = { band: 0.2, start: 0.25, minPx: 10 };

/** - k > 0 with k / ln(1 + k) = c, for c > 1 */
export function fitK(c: number): number {
  let lo = -20, hi = 40;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    const k = Math.exp(mid);
    if (k / Math.log1p(k) > c) hi = mid; else lo = mid;
  }
  return Math.exp((lo + hi) / 2);
}

/**
 * Depth (0..1) into a band `band` px wide of a point at canvas distance `d` beyond the middle's edge, with
 * the canvas going on `dmax` beyond it: at the view's `zoom` when all of it fits so, at the one zoom that
 * fills the band when it fits at `edgeZoom` (the least the band starts at), else squeezed from `edgeZoom`.
 */
export function squeeze(d: number, dmax: number, band: number, edgeZoom: number, zoom: number): number {
  if (d <= 0) return 0;
  if (dmax <= 0 || dmax * zoom <= band) return Math.min(1, d * zoom / band);
  if (dmax * edgeZoom <= band) return Math.min(1, d / dmax);
  const k = fitK(edgeZoom * dmax / band);
  return Math.log1p(k * Math.min(d, dmax) / dmax) / Math.log1p(k);
}

/** - where canvas points land on the pane, each axis on its own; the middle as it is drawn */
export interface GlassProjection { middle: GlassRect; mapX: (x: number) => number; mapY: (y: number) => number; inMiddle: (n: GlassNode) => boolean }

export function glassProjection(nodes: GlassNode[], view: GlassView, o: GlassOptions = GLASS_DEFAULTS): GlassProjection {
  const { width: W, height: H, tx, ty, zoom } = view;
  const ax = o.band * W, ay = o.band * H;
  // - the middle in canvas coordinates, and how far the canvas goes on around it
  const left = (ax - tx) / zoom, right = (W - ax - tx) / zoom;
  const top = (ay - ty) / zoom, bottom = (H - ay - ty) / zoom;
  const minX = Math.min(left, ...nodes.map(n => n.x)), maxX = Math.max(right, ...nodes.map(n => n.x + n.w));
  const minY = Math.min(top, ...nodes.map(n => n.y)), maxY = Math.max(bottom, ...nodes.map(n => n.y + n.h));
  const edgeZoom = zoom * o.start;
  // - a side where all the canvas beyond the middle is on screen as it is (near the canvas's edge) takes no
  //   band: the middle, the live canvas, reaches the pane's edge there
  const asIs = (dmax: number, band: number) => dmax * zoom <= band;
  const mx0 = asIs(left - minX, ax) ? 0 : ax, mx1 = asIs(maxX - right, ax) ? W : W - ax;
  const my0 = asIs(top - minY, ay) ? 0 : ay, my1 = asIs(maxY - bottom, ay) ? H : H - ay;
  const middle: GlassRect = { x: mx0, y: my0, w: mx1 - mx0, h: my1 - my0 };
  const L = (mx0 - tx) / zoom, R = (mx1 - tx) / zoom, T = (my0 - ty) / zoom, B = (my1 - ty) / zoom;
  return {
    middle,
    mapX: x => x > right ? W - ax + ax * squeeze(x - right, maxX - right, ax, edgeZoom, zoom)
      : x < left ? ax - ax * squeeze(left - x, left - minX, ax, edgeZoom, zoom)
        : x * zoom + tx,
    mapY: y => y > bottom ? H - ay + ay * squeeze(y - bottom, maxY - bottom, ay, edgeZoom, zoom)
      : y < top ? ay - ay * squeeze(top - y, top - minY, ay, edgeZoom, zoom)
        : y * zoom + ty,
    inMiddle: n => n.x < R && n.x + n.w > L && n.y < B && n.y + n.h > T,
  };
}

const overlaps = (a: GlassRect, b: GlassRect): boolean =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

export function glassLayout(nodes: GlassNode[], view: GlassView, o: GlassOptions = GLASS_DEFAULTS, keep: ReadonlySet<string> = new Set()): GlassLayout {
  const { width: W, height: H, tx, ty, zoom } = view;
  const { middle, mapX, mapY, inMiddle } = glassProjection(nodes, view, o);

  const inView: GlassLayout['inView'] = [];
  const holes: GlassLayout['holes'] = [];
  const markers: GlassMarker[] = [];
  const step = 20;
  for (const n of nodes) {
    const live = { id: n.id, x: n.x * zoom + tx, y: n.y * zoom + ty, w: n.w * zoom, h: n.h * zoom };
    if (inMiddle(n)) {
      inView.push(live);
      continue;
    }
    // - kept live (the focused node) and on screen: it stays where it is, uncovered
    if (keep.has(n.id) && overlaps(live, { x: 0, y: 0, w: W, h: H })) {
      inView.push(live);
      holes.push(live);
      continue;
    }
    const cx = n.x + n.w / 2, cy = n.y + n.h / 2;
    const sx = (mapX(cx + step) - mapX(cx - step)) / (2 * step);
    const sy = (mapY(cy + step) - mapY(cy - step)) / (2 * step);
    const scale = Math.sqrt(Math.abs(sx * sy));
    const grow = Math.max(1, o.minPx / Math.max(Math.min(n.w, n.h) * scale, 1e-9));
    const w = n.w * scale * grow, h = n.h * scale * grow;
    // - centred on where its centre maps, kept inside the pane (an edge node's marker would stick out)
    let x = Math.min(Math.max(mapX(cx) - w / 2, 0), W - w);
    let y = Math.min(Math.max(mapY(cy) - h / 2, 0), H - h);
    // - reaching into the middle: out the shortest way, to touch its edge
    if (overlaps({ x, y, w, h }, middle)) {
      const ux = mapX(cx), uy = mapY(cy);
      const pushes: [number, number, number][] = [];
      if (ux < middle.x) pushes.push([x + w - middle.x, middle.x - w - x, 0]);
      if (ux > middle.x + middle.w) pushes.push([middle.x + middle.w - x, middle.x + middle.w - x, 0]);
      if (uy < middle.y) pushes.push([y + h - middle.y, 0, middle.y - h - y]);
      if (uy > middle.y + middle.h) pushes.push([middle.y + middle.h - y, 0, middle.y + middle.h - y]);
      if (pushes.length) {
        const [, dx, dy] = pushes.reduce((a, b) => (b[0] < a[0] ? b : a));
        x += dx; y += dy;
      }
    }
    markers.push({ id: n.id, x, y, w, h, scale });
  }
  return { middle, holes, inView, markers: spread(markers, middle, W, H, holes) };
}

/**
 * Markers moved off each other where there is room: the nearest (largest scale) keep their place, each next
 * one takes the first free spot in steps of its own size away from the middle, then along its side of the
 * band, within the pane, outside the middle and the holes; one with no free spot stays where it was.
 */
export function spread(markers: GlassMarker[], middle: GlassRect, W: number, H: number, holes: GlassRect[] = []): GlassMarker[] {
  const placed: GlassMarker[] = [];
  const fits = (r: GlassRect): boolean =>
    r.x >= 0 && r.y >= 0 && r.x + r.w <= W && r.y + r.h <= H && !overlaps(r, middle)
      && !holes.some(h => overlaps(r, h)) && !placed.some(p => overlaps(r, p));
  for (const m of [...markers].sort((a, b) => b.scale - a.scale)) {
    if (fits(m)) { placed.push(m); continue; }
    const cx = m.x + m.w / 2, cy = m.y + m.h / 2;
    // - away from the middle: left of it goes left, above it goes up; along the band: the other axis
    const out = { x: cx < middle.x ? -1 : cx > middle.x + middle.w ? 1 : 0, y: cy < middle.y ? -1 : cy > middle.y + middle.h ? 1 : 0 };
    const tries: [number, number][] = [];
    for (let k = 1; k <= 12; k++) {
      if (out.x) tries.push([out.x * k * m.w, 0]);
      if (out.y) tries.push([0, out.y * k * m.h]);
      if (!out.x || out.y) tries.push([k * m.w, 0], [-k * m.w, 0]);
      if (!out.y || out.x) tries.push([0, k * m.h], [0, -k * m.h]);
      // - a corner: both ways at once
      if (out.x && out.y) tries.push([out.x * k * m.w, out.y * k * m.h], [-out.x * k * m.w, out.y * k * m.h], [out.x * k * m.w, -out.y * k * m.h]);
    }
    const spot = tries.map(([dx, dy]) => ({ ...m, x: m.x + dx, y: m.y + dy })).find(fits);
    placed.push(spot ?? m);
  }
  return placed;
}

/** - a jump tag's box: its node, and where it would sit (its marker's or its node's top-left corner) */
export interface TagBox { id: string; x: number; y: number; w: number; h: number }

/**
 * Tags moved off each other: in the order given (the shorter labels, nearer the view, first), each takes the
 * first spot around where it would sit, in steps of its own size, that no tag placed before covers and that
 * is inside the pane; one with no free spot within `reach` steps stays where it was.
 */
export function placeTags(tags: TagBox[], W: number, H: number, reach = 4): TagBox[] {
  const placed: TagBox[] = [];
  const free = (r: TagBox): boolean => r.x >= 0 && r.y >= 0 && r.x + r.w <= W && r.y + r.h <= H && !placed.some(p => overlaps(r, p));
  for (const t of tags) {
    const at = { ...t, x: Math.min(Math.max(t.x, 0), W - t.w), y: Math.min(Math.max(t.y, 0), H - t.h) };
    let spot: TagBox | undefined = free(at) ? at : undefined;
    for (let k = 1; !spot && k <= reach; k++) {
      for (let i = -k; i <= k && !spot; i++) {
        for (const [dx, dy] of [[i, -k], [i, k], [-k, i], [k, i]]) {
          const r = { ...at, x: at.x + dx * t.w, y: at.y + dy * t.h };
          if (free(r)) { spot = r; break; }
        }
      }
    }
    placed.push(spot ?? at);
  }
  return placed;
}

export type GlassSide = 'top' | 'right' | 'bottom' | 'left';

/**
 * An edge's route, drawn by the canvas as a polyline of canvas points, on the pane: every point mapped as
 * the band maps it (each axis on its own, so a horizontal segment stays horizontal and a vertical one
 * vertical), and each end that has a marker moved onto that marker's side, at the same share along it as
 * on the node itself, with a corner added when the marker no longer lines up with the route.
 */
export interface RouteEnd { rect: GlassRect; node: GlassNode; side?: GlassSide }

export function routeInBand(points: [number, number][], p: GlassProjection, from?: RouteEnd, to?: RouteEnd): [number, number][] {
  if (points.length < 2) return [];
  const out = points.map(([x, y]) => [p.mapX(x), p.mapY(y)] as [number, number]);
  const attach = (canvasEnd: [number, number], next: [number, number], at: RouteEnd): [number, number][] => {
    const r = at.rect, n = at.node;
    const share = (v: number, lo: number, len: number) => Math.min(1, Math.max(0, len > 0 ? (v - lo) / len : 0.5));
    const along = (side: GlassSide) => (side === 'left' || side === 'right' ? share(canvasEnd[1], n.y, n.h) : share(canvasEnd[0], n.x, n.w));
    const side = at.side ?? 'right';
    const f = along(side);
    const a: [number, number] = side === 'left' ? [r.x, r.y + f * r.h] : side === 'right' ? [r.x + r.w, r.y + f * r.h]
      : side === 'top' ? [r.x + f * r.w, r.y] : [r.x + f * r.w, r.y + r.h];
    // - leaving a left or right side the route goes on across, a top or bottom side up or down
    const corner: [number, number] = side === 'left' || side === 'right' ? [next[0], a[1]] : [a[0], next[1]];
    return [a, corner];
  };
  if (from) out.splice(0, 1, ...attach(points[0], out[1], from));
  if (to) {
    const n = out.length;
    out.splice(n - 1, 1, ...attach(points[points.length - 1], out[n - 2], to).reverse());
  }
  return out;
}
