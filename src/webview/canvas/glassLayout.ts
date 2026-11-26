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
 *    already placed, farthest first, when there is room;
 *  - with the canvas order kept through all of that, both ways: above or below the middle (the corners too)
 *    the markers stay in the canvas's left-to-right order, beside it in its top-to-bottom order; and two
 *    markers that share a stretch of their band keep the order they have across it (the farther one
 *    nearer the pane's edge). Tags too.
 *
 * All in pane px (0,0 the pane's top-left) and display canvas coordinates (folded sections closed).
 */

export interface GlassNode { id: string; x: number; y: number; w: number; h: number }
export interface GlassRect { x: number; y: number; w: number; h: number }
/** - the pane and React Flow's transform: screen = canvas * zoom + (tx, ty) */
export interface GlassView { width: number; height: number; tx: number; ty: number; zoom: number }
export interface GlassOptions { band: number; start: number; minPx: number }
/**
 * A node outside the middle: where its marker goes; `scale`, screen px per canvas px at its centre; `cx`, `cy`,
 * where its centre maps before any move (the canvas order: the markers are moved, ties made, after it);
 * `spanX`, `spanY`, where its edges map (the stretch of the band the node itself covers)
 */
export interface GlassMarker extends GlassRect {
  id: string; scale: number; cx?: number; cy?: number; spanX?: [number, number]; spanY?: [number, number];
}
export interface GlassLayout {
  /** - the middle rectangle */
  middle: GlassRect;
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

/**
 * The view to open the looking glass at with `focus` focused: when the node is on screen and not all in the
 * middle, moved (the zoom kept) so that it is, or its top-left part when it is bigger than the middle; else
 * `view` as it is (a node off screen gets a marker, framed red).
 */
export function focusIntoMiddle(nodes: GlassNode[], view: GlassView, o: GlassOptions, focus: GlassNode): GlassView {
  const { zoom } = view;
  const live = (v: GlassView) => ({ x: focus.x * zoom + v.tx, y: focus.y * zoom + v.ty, w: focus.w * zoom, h: focus.h * zoom });
  if (!overlaps(live(view), { x: 0, y: 0, w: view.width, h: view.height })) return view;
  // - the shift that puts [a, a + len] inside [lo, lo + span], its start at lo when it is longer
  const fit = (a: number, len: number, lo: number, span: number) =>
    len > span || a < lo ? lo - a : a + len > lo + span ? lo + span - (a + len) : 0;
  let v = view;
  // - a move can give a side its band or take it away (the canvas beyond it now off screen or on): twice
  for (let i = 0; i < 2; i++) {
    const m = glassProjection(nodes, v, o).middle, r = live(v);
    v = { ...v, tx: v.tx + fit(r.x, r.w, m.x, m.w), ty: v.ty + fit(r.y, r.h, m.y, m.h) };
  }
  return v;
}

export function glassLayout(nodes: GlassNode[], view: GlassView, o: GlassOptions = GLASS_DEFAULTS): GlassLayout {
  const { width: W, height: H, tx, ty, zoom } = view;
  const { middle, mapX, mapY, inMiddle } = glassProjection(nodes, view, o);

  const inView: GlassLayout['inView'] = [];
  const markers: GlassMarker[] = [];
  const step = 20;
  for (const n of nodes) {
    const live = { id: n.id, x: n.x * zoom + tx, y: n.y * zoom + ty, w: n.w * zoom, h: n.h * zoom };
    if (inMiddle(n)) {
      inView.push(live);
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
    // - reaching into the middle: out to touch its edge, up or down for one above or below it, sideways
    //   for one beside it, so the order along its band is kept
    if (overlaps({ x, y, w, h }, middle)) {
      const uy = mapY(cy), ux = mapX(cx);
      if (uy < middle.y) y = middle.y - h;
      else if (uy > middle.y + middle.h) y = middle.y + middle.h;
      else if (ux < middle.x) x = middle.x - w;
      else if (ux > middle.x + middle.w) x = middle.x + middle.w;
    }
    markers.push({ id: n.id, x, y, w, h, scale, cx: mapX(cx), cy: mapY(cy), spanX: [mapX(n.x), mapX(n.x + n.w)], spanY: [mapY(n.y), mapY(n.y + n.h)] });
  }
  return { middle, inView, markers: spread(markers, middle, W, H) };
}

/**
 * Markers moved off each other where there is room. In each band the farthest from the middle keeps its
 * place and each next one, farther first, takes the nearest free spot: one step of its size across its band
 * (toward the middle first) or steps of half its size along it, never past half way to its neighbours along the
 * band, within the pane, outside the middle, and never past a marker already placed whose node
 * overlaps its node along the band (across the band the canvas order holds too). One with no such spot is
 * put level with the nearest of those it may not pass, overlapping it, or where it was.
 */
/** - the band a marker is in: 0 above the middle, 1 below (the corners in these two), 2 left, 3 right */
function bandOf(m: GlassRect, middle: GlassRect): number {
  return m.y + m.h / 2 < middle.y ? 0 : m.y + m.h / 2 > middle.y + middle.h ? 1 : m.x + m.w / 2 < middle.x ? 2 : 3;
}

export function spread(markers: GlassMarker[], middle: GlassRect, W: number, H: number): GlassMarker[] {
  const sideOf = (m: GlassRect): number => bandOf(m, middle);
  const flat = (s: number) => s < 2;
  const along = (s: number, r: GlassRect) => flat(s) ? r.x + r.w / 2 : r.y + r.h / 2;
  // - across the band, growing toward the middle
  const inward = [1, -1, 1, -1];
  const depth = (s: number, r: GlassRect) => inward[s] * (flat(s) ? r.y + r.h / 2 : r.x + r.w / 2);
  const canvasDepth = (s: number, m: GlassMarker) => inward[s] * (flat(s) ? m.cy ?? m.y + m.h / 2 : m.cx ?? m.x + m.w / 2);
  // - two nodes share a stretch of the band where they overlap on the canvas along it (their markers are smaller)
  const span = (s: number, m: GlassMarker): [number, number] => flat(s) ? m.spanX ?? [m.x, m.x + m.w] : m.spanY ?? [m.y, m.y + m.h];
  const share = (s: number, a: GlassMarker, b: GlassMarker) => span(s, a)[0] < span(s, b)[1] && span(s, a)[1] > span(s, b)[0];
  // - most toward the middle a marker's centre may go and stay out of it
  const deepest = (s: number, m: GlassRect) => [middle.y - m.h / 2, -(middle.y + middle.h + m.h / 2), middle.x - m.w / 2, -(middle.x + middle.w + m.w / 2)][s];

  const side = new Map(markers.map(m => [m.id, sideOf(m)]));
  const depth0 = new Map(markers.map(m => [m.id, canvasDepth(side.get(m.id)!, m)]));
  // - along its band a marker may go at most half way to its neighbours there, by the canvas's order: two
  //   markers then never pass each other
  const bounds = new Map<string, { lo: number; hi: number }>();
  for (let s = 0; s < 4; s++) {
    const sorted = markers.filter(m => side.get(m.id) === s).sort((a, b) => along(s, a) - along(s, b));
    sorted.forEach((m, i) => bounds.set(m.id, {
      lo: i > 0 ? (along(s, sorted[i - 1]) + along(s, m)) / 2 : -Infinity,
      hi: i < sorted.length - 1 ? (along(s, m) + along(s, sorted[i + 1])) / 2 : Infinity,
    }));
  }
  const placed: GlassMarker[] = [];
  // - the placed markers `m` may not pass: same band, farther out on the canvas, and sharing a stretch of the
  //   band (a move sideways off that stretch does not free it)
  const at = new Map(markers.map(m => [m.id, m]));
  const behind = (m: GlassMarker) => {
    const s = side.get(m.id)!;
    return placed.filter(p => side.get(p.id) === s && share(s, m, at.get(p.id)!) && depth0.get(p.id)! < depth0.get(m.id)!);
  };
  const fits = (m: GlassMarker, r: GlassRect): boolean =>
    r.x >= 0 && r.y >= 0 && r.x + r.w <= W && r.y + r.h <= H && !overlaps(r, middle)
      && !placed.some(p => overlaps(r, p))
      && behind(m).every(p => depth(side.get(m.id)!, r) >= depth(side.get(m.id)!, p));
  const order = [...markers].sort((a, b) => side.get(a.id)! - side.get(b.id)! || depth0.get(a.id)! - depth0.get(b.id)!);
  for (const m of order) {
    if (fits(m, m)) { placed.push(m); continue; }
    const s = side.get(m.id)!;
    const { lo, hi } = bounds.get(m.id)!;
    const c0 = along(s, m);
    const tries: [number, number][] = [];
    for (let k = 1; k <= 12; k++) {
      // - across the band one step at most, toward the middle first: further, a crowded band would carry
      //   far nodes up to the middle's edge, drawn as if near
      if (k === 1) {
        const a = inward[s] * (flat(s) ? m.h : m.w);
        tries.push(flat(s) ? [0, a] : [a, 0], flat(s) ? [0, -a] : [-a, 0]);
      }
      // - along it, in half steps, only within its share of the band
      for (const d of [k, -k]) {
        const shift = d * (flat(s) ? m.w : m.h) / 2;
        if (c0 + shift > lo && c0 + shift < hi) tries.push(flat(s) ? [shift, 0] : [0, shift]);
      }
    }
    tries.sort((a, b) => Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1]));
    const spot = tries.map(([dx, dy]) => ({ ...m, x: m.x + dx, y: m.y + dy })).find(r => fits(m, r));
    if (spot) { placed.push(spot); continue; }
    // - no free spot: level with the deepest of those it may not pass (not into the middle), overlapping
    const pass = Math.max(depth(s, m), ...behind(m).map(p => depth(s, p)));
    const d = Math.min(pass, deepest(s, m)) - depth(s, m);
    const moved = flat(s) ? { ...m, y: m.y + inward[s] * d } : { ...m, x: m.x + inward[s] * d };
    placed.push({ ...moved, x: Math.min(Math.max(moved.x, 0), W - m.w), y: Math.min(Math.max(moved.y, 0), H - m.h) });
  }
  return placed;
}

/** - the most a marker grows in stretchBands */
export const STRETCH_CAP = 4;

/**
 * The markers left after the first key of a two-key tag, laid out again to use their bands: in each band
 * (above and below the middle, the corners in these two; left and right of it) their arrangement stretched
 * to fill the band, each axis linearly, so the order both ways holds; each marker grown by the smaller of
 * the two stretches, at least 1, at most `cap` times and no more than the band takes; then moved off each
 * other (spread).
 */
export function stretchBands(markers: GlassMarker[], middle: GlassRect, W: number, H: number, cap = STRETCH_CAP): GlassMarker[] {
  const boxes: GlassRect[] = [
    { x: 0, y: 0, w: W, h: middle.y },
    { x: 0, y: middle.y + middle.h, w: W, h: H - middle.y - middle.h },
    { x: 0, y: middle.y, w: middle.x, h: middle.h },
    { x: middle.x + middle.w, y: middle.y, w: W - middle.x - middle.w, h: middle.h },
  ];
  const out: GlassMarker[] = [];
  for (let s = 0; s < 4; s++) {
    const box = boxes[s];
    const ms = markers.filter(m => bandOf(m, middle) === s);
    if (ms.length === 0) continue;
    if (box.w <= 0 || box.h <= 0) { out.push(...ms); continue; }
    const x0 = Math.min(...ms.map(m => m.x)), x1 = Math.max(...ms.map(m => m.x + m.w));
    const y0 = Math.min(...ms.map(m => m.y)), y1 = Math.max(...ms.map(m => m.y + m.h));
    const sx = box.w / Math.max(x1 - x0, 1), sy = box.h / Math.max(y1 - y0, 1);
    const g = Math.min(cap, Math.max(1, Math.min(sx, sy)));
    for (const m of ms) {
      const k = Math.max(1, Math.min(g, box.w / m.w, box.h / m.h));
      const w = m.w * k, h = m.h * k;
      const cx = box.x + (m.x + m.w / 2 - x0) * sx, cy = box.y + (m.y + m.h / 2 - y0) * sy;
      out.push({
        ...m, w, h,
        x: Math.min(Math.max(cx - w / 2, box.x), box.x + box.w - w),
        y: Math.min(Math.max(cy - h / 2, box.y), box.y + box.h - h),
      });
    }
  }
  return spread(out, middle, W, H);
}

/**
 * A jump tag's box: its node, where it would sit, and the one way it may be moved: `y` (up or down, for a
 * marker above or below the middle) or `x` (sideways, beside it), so the order along the band is kept.
 * `inward`, the sign of a move toward the middle along `axis`; `depth`, its marker's place across the band,
 * growing toward the middle: two tags that share a stretch of the band keep that order.
 */
export interface TagBox { id: string; x: number; y: number; w: number; h: number; axis: 'x' | 'y'; inward?: 1 | -1; depth?: number }

/**
 * Where a marker's tag sits: above or below the middle, centred over the marker's middle (its left edge would
 * put a bigger marker's tag left of a smaller one whose centre is further left); beside it, at the marker's
 * left edge, centred on its height.
 */
export function tagAt(m: GlassRect & { cx?: number; cy?: number }, middle: GlassRect, w: number, h: number): Omit<TagBox, 'id'> {
  const cx = m.x + m.w / 2, cy = m.y + m.h / 2;
  if (cy < middle.y || cy > middle.y + middle.h) {
    const inward = cy < middle.y ? 1 : -1;
    return { x: cx - w / 2, y: m.y, w, h, axis: 'y', inward, depth: inward * (m.cy ?? cy) };
  }
  const inward = cx < middle.x ? 1 : -1;
  return { x: m.x, y: cy - h / 2, w, h, axis: 'x', inward, depth: inward * (m.cx ?? cx) };
}

/**
 * Tags moved off each other: in each band the farthest out first (by `depth`; tags without one after them, in
 * the order given), each takes the first spot along its own axis, in steps of its size, nearest first and
 * toward the middle first, that no tag placed before covers, inside the pane and out of `middle`, and that
 * keeps the order across the band with the placed tags of its band it shares a stretch with, and off every
 * rect of `avoid`; one with no such spot within `reach` steps stays where it was. Returned in the order given.
 */
export function placeTags(tags: TagBox[], W: number, H: number, middle?: GlassRect, reach = 16, avoid: GlassRect[] = []): TagBox[] {
  const placed: TagBox[] = [];
  const across = (r: TagBox) => (r.inward ?? 1) * (r.axis === 'y' ? r.y : r.x);
  const share = (a: TagBox, b: TagBox) => a.axis === 'y' ? a.x < b.x + b.w && a.x + a.w > b.x : a.y < b.y + b.h && a.y + a.h > b.y;
  const inOrder = (r: TagBox, p: TagBox) => r.depth === undefined || p.depth === undefined || p.axis !== r.axis
    || p.inward !== r.inward || !share(r, p) || (r.depth - p.depth) * (across(r) - across(p)) >= 0;
  const free = (r: TagBox): boolean => r.x >= 0 && r.y >= 0 && r.x + r.w <= W && r.y + r.h <= H
    && !(middle && overlaps(r, middle)) && !avoid.some(a => overlaps(r, a)) && !placed.some(p => overlaps(r, p) || !inOrder(r, p));
  const out: TagBox[] = new Array(tags.length);
  const band = (t: TagBox) => t.depth === undefined ? 4 : (t.axis === 'y' ? 0 : 2) + ((t.inward ?? 1) === 1 ? 0 : 1);
  const order = tags.map((_, i) => i).sort((a, b) => band(tags[a]) - band(tags[b]) || (tags[a].depth ?? 0) - (tags[b].depth ?? 0) || a - b);
  for (const i of order) {
    const t = tags[i];
    const at = { ...t, x: Math.min(Math.max(t.x, 0), W - t.w), y: Math.min(Math.max(t.y, 0), H - t.h) };
    let spot: TagBox | undefined = free(at) ? at : undefined;
    for (let k = 1; !spot && k <= reach; k++) {
      for (const d of [k * (t.inward ?? 1), -k * (t.inward ?? 1)]) {
        const r = t.axis === 'y' ? { ...at, y: at.y + d * t.h } : { ...at, x: at.x + d * t.w };
        if (free(r)) { spot = r; break; }
      }
    }
    placed.push(spot ?? at);
    out[i] = spot ?? at;
  }
  return out;
}

export type GlassSide = 'top' | 'right' | 'bottom' | 'left';

/**
 * An edge's route, drawn by the canvas as a polyline of canvas points, on the pane: every point mapped as
 * the band maps it (each axis on its own, so a horizontal segment stays horizontal and a vertical one
 * vertical), and each end that has a marker moved onto that marker's side, at the same share along it as
 * on the node itself, with a corner added when the marker no longer lines up with the route.
 */
export interface RouteEnd { rect: GlassRect; node: GlassNode; side?: GlassSide }

export function routeInBand(points: [number, number][], p: Pick<GlassProjection, 'mapX' | 'mapY'>, from?: RouteEnd, to?: RouteEnd): [number, number][] {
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

/**
 * The whole canvas on the pane through a lens on the focused node (`at`), as a looking glass shows it: the canvas
 * around `at` magnified evenly, the rest squeezed in around it the farther out the more, every node at its own
 * shape:
 *
 *  - distances are taken with the empty canvas squeezed out: along the ray from `at` to a node, of the stretches
 *    no node in that direction (within `cone` radians) covers, each counts at most `gapCanvas` canvas px, so a
 *    node with empty canvas between it and `at` is drawn as near as if that gap were small;
 *  - the lens is a rectangle of canvas around `at`, at least `ring` canvas px past its edges each way and the
 *    pane's shape, shown at one scale on `core` of the pane, so there the canvas is as it is, only bigger; `at`
 *    itself `focusBoost` times that;
 *  - the nodes past that rectangle fill the ring between it and the pane's edge: in order of how far out they are
 *    (in rectangles, along their own direction), each takes its share of the ring by its drawn area, so the ring
 *    fills evenly however far out they are on the canvas; drawn from `outer` of the middle's scale down to a
 *    tenth of that, at most, so that together they cover `outerFill` of the ring;
 *  - `cross`, the nodes h/j/k/l go to, sit straight above, below, left and right of `at`, `crossGap` px from it,
 *    and stay there, each at least `crossScale` of `at`'s scale and at most `crossMax` of the pane each way; the
 *    bigger of two of these five that overlap is made smaller until none do;
 *  - then nodes that overlap are pushed apart, `gap` px between them, `at` and `cross` held; the ones that still
 *    overlap are made a tenth smaller and pushed again.
 *
 * Neighbours on the canvas stay neighbours on the pane; rows and columns bend past the middle rectangle.
 */
export interface FisheyeOptions { ring: number; core: number; gap: number; crossGap: number; crossScale: number; crossMax: number; cone: number; gapCanvas: number; outer: number; outerFill: number; focusBoost: number }
export const FISHEYE_DEFAULTS: FisheyeOptions = { ring: 600, core: 0.7, gap: 3, crossGap: 36, crossScale: 0.5, crossMax: 0.3, cone: 0.35, gapCanvas: 200, outer: 0.8, outerFill: 0.3, focusBoost: 1.8 };

export interface Fisheye {
  /** - each node as drawn */
  boxes: (GlassRect & { id: string })[];
}

/** - pairs of boxes (centres `p`, sizes `b`) that overlap with `gap` between them pushed apart once; the boxes that did */
function pushApart(p: [number, number][], b: { w: number; h: number }[], held: Set<number>, gap: number, W: number, H: number): Set<number> {
  const n = p.length;
  const order = p.map((_, i) => i).sort((i, j) => p[i][0] - b[i].w / 2 - (p[j][0] - b[j].w / 2));
  const moved = new Set<number>();
  for (let a = 0; a < n; a++) {
    const i = order[a];
    const right = p[i][0] + b[i].w / 2 + gap;
    for (let c = a + 1; c < n; c++) {
      const j = order[c];
      if (p[j][0] - b[j].w / 2 >= right) break;
      const ox = (b[i].w + b[j].w) / 2 + gap - Math.abs(p[i][0] - p[j][0]);
      const oy = (b[i].h + b[j].h) / 2 + gap - Math.abs(p[i][1] - p[j][1]);
      if (ox <= 0 || oy <= 0) continue;
      const hi = held.has(i), hj = held.has(j);
      if (hi && hj) continue;
      if (!hi) moved.add(i);
      if (!hj) moved.add(j);
      const wi = hi ? 0 : hj ? 1 : 0.5, wj = 1 - wi;
      if (ox < oy) { const sg = p[i][0] < p[j][0] ? -1 : 1; p[i][0] += sg * ox * wi; p[j][0] -= sg * ox * wj; }
      else { const sg = p[i][1] < p[j][1] ? -1 : 1; p[i][1] += sg * oy * wi; p[j][1] -= sg * oy * wj; }
    }
  }
  for (let i = 0; i < n; i++) {
    if (held.has(i)) continue;
    p[i][0] = Math.min(W - b[i].w / 2, Math.max(b[i].w / 2, p[i][0]));
    p[i][1] = Math.min(H - b[i].h / 2, Math.max(b[i].h / 2, p[i][1]));
  }
  return moved;
}

/**
 * Each node's centre offset from `at`'s centre, shortened along its own direction: walking out from `at`, the
 * stretches of the ray covered by nodes in about that direction (within `cone` radians, `at` included) count
 * in full, the stretches between them at most `gapCanvas`.
 */
function squeezedOffsets(nodes: GlassNode[], at: GlassRect, o: FisheyeOptions): [number, number][] {
  const ax = at.x + at.w / 2, ay = at.y + at.h / 2;
  const dir = nodes.map(nd => {
    const dx = nd.x + nd.w / 2 - ax, dy = nd.y + nd.h / 2 - ay;
    const r = Math.hypot(dx, dy);
    return { dx, dy, r, a: Math.atan2(dy, dx) };
  });
  return nodes.map((nd, i) => {
    const { dx, dy, r, a } = dir[i];
    if (r < 1e-9) return [0, 0];
    const ux = dx / r, uy = dy / r;
    // - how far a box reaches along (ux, uy) from its centre
    const half = (w: number, h: number) => (Math.abs(ux) * w + Math.abs(uy) * h) / 2;
    const spans: [number, number][] = [[0, half(at.w, at.h)]];
    for (let j = 0; j < nodes.length; j++) {
      if (j === i) continue;
      let da = Math.abs(dir[j].a - a);
      if (da > Math.PI) da = 2 * Math.PI - da;
      if (da > o.cone) continue;
      const along = dir[j].dx * ux + dir[j].dy * uy, e = half(nodes[j].w, nodes[j].h);
      if (along - e < r) spans.push([Math.max(0, along - e), along + e]);
    }
    spans.sort((p, q) => p[0] - q[0]);
    // - walk to this node's own near edge: covered stretches in full, gaps capped
    const stop = Math.max(0, r - half(nd.w, nd.h));
    let reach = 0, length = 0;
    for (const [lo, hi] of spans) {
      if (lo >= stop) break;
      if (lo > reach) { length += Math.min(lo - reach, o.gapCanvas); reach = lo; }
      const to = Math.min(hi, stop);
      if (to > reach) { length += to - reach; reach = to; }
    }
    if (stop > reach) length += Math.min(stop - reach, o.gapCanvas);
    const k = (length + (r - stop)) / r;
    return [dx * k, dy * k];
  });
}

export function fisheye(nodes: GlassNode[], at: GlassRect & { id?: string }, W: number, H: number, cross: { dir: 'left' | 'right' | 'up' | 'down'; id: string }[] = [], o: FisheyeOptions = FISHEYE_DEFAULTS): Fisheye {
  if (nodes.length === 0) return { boxes: [] };
  const ax = at.x + at.w / 2, ay = at.y + at.h / 2;
  const cx = W / 2, cy = H / 2;
  // - the middle rectangle: half-sizes rx, ry on the canvas, shown at scale m on `core` of the pane
  const m = o.core * Math.min(cx / (at.w / 2 + o.ring), cy / (at.h / 2 + o.ring));
  const rx = (o.core * cx) / m, ry = (o.core * cy) / m;
  // - each node's offset from `at` with the empty canvas along its ray squeezed out (see the comment above)
  const off = squeezedOffsets(nodes, at, o);
  // - rho: how many middle rectangles out from `at` a point is
  const rho = (dx: number, dy: number) => Math.max(Math.abs(dx) / rx, Math.abs(dy) / ry);
  const focus = at.id === undefined ? -1 : nodes.findIndex(nd => nd.id === at.id);
  const crossIds = new Set(cross.map(c => c.id));
  const p: [number, number][] = nodes.map(() => [cx, cy]);
  const scale = nodes.map(() => m);
  const v = off.map(([dx, dy]) => rho(dx, dy));
  // - outside the middle rectangle: in order of rho, each takes its share of the ring between the middle and the
  //   pane's edge by its area there, so the ring fills evenly; their scales fall from `outer` of m to a tenth
  //   of that, set so they cover `outerFill` of the ring
  const outside = nodes.map((_, i) => i).filter(i => i !== focus && v[i] > 1).sort((i, j) => v[i] - v[j]);
  const ringArea = W * H * (1 - o.core * o.core);
  const fall = outside.map((_, k) => 1 - 0.9 * (outside.length > 1 ? k / (outside.length - 1) : 0));
  const canvasArea = outside.map(i => Math.max(1, nodes[i].w) * Math.max(1, nodes[i].h));
  const want = outside.reduce((t, _, k) => t + fall[k] ** 2 * canvasArea[k], 0);
  const q0 = Math.min(o.outer, Math.sqrt((o.outerFill * ringArea) / (m * m * (want || 1))));
  const areaOf = outside.map((_, k) => (m * q0 * fall[k]) ** 2 * canvasArea[k]);
  const total = areaOf.reduce((t, x) => t + x, 0) || 1;
  const edge2 = 1 / (o.core * o.core);
  let before = 0;
  outside.forEach((i, k) => {
    const share = (before + areaOf[k] / 2) / total;
    before += areaOf[k];
    const to = Math.sqrt(1 + (edge2 - 1) * share);
    const [dx, dy] = off[i];
    p[i] = [cx + (dx / v[i]) * to * m, cy + (dy / v[i]) * to * m];
    scale[i] = m * q0 * fall[k];
  });
  for (let i = 0; i < nodes.length; i++) {
    if (i === focus) continue;
    if (v[i] <= 1) p[i] = [cx + off[i][0] * m, cy + off[i][1] * m];
    if (crossIds.has(nodes[i].id)) scale[i] = Math.max(scale[i], o.crossScale * m);
  }
  // - the focused node a little bigger than the middle's scale, to catch the eye
  if (focus >= 0) scale[focus] = m * o.focusBoost;
  const size = nodes.map((nd, i) => ({ w: scale[i] * nd.w, h: scale[i] * nd.h }));
  const held = new Set<number>(focus >= 0 ? [focus] : []);
  // - the cross: each target straight out from the focused node's side, kept inside the pane
  const crossAt: [number, 'left' | 'right' | 'up' | 'down'][] = [];
  for (const { dir, id } of cross) {
    const i = nodes.findIndex(nd => nd.id === id);
    if (i < 0 || held.has(i)) continue;
    crossAt.push([i, dir]);
    held.add(i);
  }
  const placeCross = () => {
    const fw = focus >= 0 ? size[focus].w : 0, fh = focus >= 0 ? size[focus].h : 0;
    for (const [i, dir] of crossAt) {
      const { w, h } = size[i];
      const x = dir === 'right' ? cx + fw / 2 + o.crossGap + w / 2 : dir === 'left' ? cx - fw / 2 - o.crossGap - w / 2 : cx;
      const y = dir === 'down' ? cy + fh / 2 + o.crossGap + h / 2 : dir === 'up' ? cy - fh / 2 - o.crossGap - h / 2 : cy;
      p[i] = [Math.min(W - w / 2, Math.max(w / 2, x)), Math.min(H - h / 2, Math.max(h / 2, y))];
    }
  };
  for (const [i] of crossAt) {
    const k = Math.min(1, (o.crossMax * W) / size[i].w, (o.crossMax * H) / size[i].h);
    size[i].w *= k;
    size[i].h *= k;
  }
  placeCross();
  // - the five in the middle apart from each other: the bigger of an overlapping pair a tenth smaller (never the
  //   focused node), the cross placed again
  const middle = [...(focus >= 0 ? [focus] : []), ...crossAt.map(([i]) => i)];
  const box = (i: number) => ({ x: p[i][0] - size[i].w / 2, y: p[i][1] - size[i].h / 2, w: size[i].w, h: size[i].h });
  for (let round = 0; round < 60; round++) {
    let shrunk = false;
    for (let a = 0; a < middle.length; a++) for (let b = a + 1; b < middle.length; b++) {
      const i = middle[a], j = middle[b];
      const A = box(i), B = box(j);
      if (Math.min(A.x + A.w, B.x + B.w) - Math.max(A.x, B.x) <= -o.gap || Math.min(A.y + A.h, B.y + B.h) - Math.max(A.y, B.y) <= -o.gap) continue;
      const k = i === focus ? j : j === focus ? i : A.w * A.h >= B.w * B.h ? i : j;
      size[k].w *= 0.9;
      size[k].h *= 0.9;
      shrunk = true;
    }
    if (!shrunk) break;
    placeCross();
  }
  for (let round = 0; round < 12; round++) {
    let left = new Set<number>();
    for (let k = 0; k < 60; k++) { left = pushApart(p, size, held, o.gap, W, H); if (left.size === 0) break; }
    if (left.size === 0) break;
    // - only the nodes still caught; the focused node and the cross keep their size and place
    for (const i of left) { size[i].w *= 0.9; size[i].h *= 0.9; }
  }
  // - a node still caught on the focused node or the cross (pushed back and forth between two of them): moved
  //   out from the middle until it is clear of them
  const heldList = [...held];
  const onHeld = (i: number) => heldList.some(j => j !== i
    && (size[i].w + size[j].w) / 2 + o.gap > Math.abs(p[i][0] - p[j][0])
    && (size[i].h + size[j].h) / 2 + o.gap > Math.abs(p[i][1] - p[j][1]));
  for (let i = 0; i < nodes.length; i++) {
    if (held.has(i) || !onHeld(i)) continue;
    let ux = p[i][0] - cx, uy = p[i][1] - cy;
    const len = Math.hypot(ux, uy) || 1;
    ux /= len; uy /= len;
    const inside = () => {
      p[i][0] = Math.min(W - size[i].w / 2, Math.max(size[i].w / 2, p[i][0]));
      p[i][1] = Math.min(H - size[i].h / 2, Math.max(size[i].h / 2, p[i][1]));
    };
    for (let step = 0; step < 400 && onHeld(i); step++) { p[i][0] += ux * 4; p[i][1] += uy * 4; inside(); }
    // - held in by the pane's edge: smaller until it is clear
    for (let k = 0; k < 30 && onHeld(i); k++) { size[i].w *= 0.85; size[i].h *= 0.85; inside(); }
  }
  return { boxes: nodes.map((nd, i) => ({ id: nd.id, x: p[i][0] - size[i].w / 2, y: p[i][1] - size[i].h / 2, w: size[i].w, h: size[i].h })) };
}

/**
 * A line between two nodes as drawn in the glass: from the middle of `from`'s side `fromSide` to the middle of
 * `to`'s side `toSide`, right-angled, leaving and entering each side square to it.
 */
export function connector(a: GlassRect, aSide: GlassSide, b: GlassRect, bSide: GlassSide): [number, number][] {
  const mid = (r: GlassRect, side: GlassSide): [number, number] =>
    side === 'left' ? [r.x, r.y + r.h / 2] : side === 'right' ? [r.x + r.w, r.y + r.h / 2] : side === 'top' ? [r.x + r.w / 2, r.y] : [r.x + r.w / 2, r.y + r.h];
  const [sx, sy] = mid(a, aSide), [ex, ey] = mid(b, bSide);
  const across = (side: GlassSide) => side === 'left' || side === 'right';
  if (across(aSide) && across(bSide)) { const mx = (sx + ex) / 2; return [[sx, sy], [mx, sy], [mx, ey], [ex, ey]]; }
  if (!across(aSide) && !across(bSide)) { const my = (sy + ey) / 2; return [[sx, sy], [sx, my], [ex, my], [ex, ey]]; }
  return across(aSide) ? [[sx, sy], [ex, sy], [ex, ey]] : [[sx, sy], [sx, ey], [ex, ey]];
}
