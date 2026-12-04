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
 * The whole canvas on the pane as a looking glass over a fixed map of it: the map is made once when the glass
 * opens and each h/j/k/l step only moves the lens over it.
 *
 *  - the map (glassMap): the canvas with its empty space packed out in both directions, every node at its own
 *    size, no two nodes that are apart on the canvas overlapping (see glassMap).
 *  - the lens, each axis on its own, on the focused node (`at`): it is drawn in the middle of the pane at
 *    `focusBoost` times the scale `m` around it, the stretches its h/j/k/l targets cover `nextBoost` times; out
 *    to `ring` map px past its edges the map is shown so, which fills `core` of the pane on the tighter axis;
 *    past that the scale falls the farther out, m·k/(k + d) for weighted map distance d beyond the ring, k set
 *    for each side so its farthest node edge ends on the pane's edge (no fall on a side that fits at m).
 *  - each node drawn as the biggest box of its own shape inside the rectangle the lens maps it to, centred in
 *    it: the rectangles of nodes apart on the map are apart on the pane, so no two boxes overlap.
 */
export interface FisheyeOptions { ring: number; core: number; gapCanvas: number; packMargin: number; focusBoost: number; nextBoost: number }
export const FISHEYE_DEFAULTS: FisheyeOptions = { ring: 600, core: 0.9, gapCanvas: 200, packMargin: 1000, focusBoost: 1.8, nextBoost: 1.5 };

export interface Fisheye {
  /** - each node as drawn */
  boxes: (GlassRect & { id: string })[];
}

/** - the fixed map of the canvas the looking glass moves its lens over: each node's top-left on it (glassMap) */
export interface GlassMap { at: Map<string, { x: number; y: number }> }

/**
 * One axis of the packing: each node's position on it, from its canvas position `p` and size `s`. Taken in the
 * order of `p`, a node goes as far down the axis as these allow:
 *  - a node it must stay apart from (`apart`) that comes first: after its far edge, by the gap between them on
 *    the canvas, at most `gap`; a node that overlaps it on the canvas keeps its offset;
 *  - any other node that comes first by more than `gap`: at least `gap` after it, so the order of the two stays.
 */
function packAxis(p: number[], s: number[], gap: number, apart: (a: number, b: number) => boolean): number[] {
  const order = p.map((_, i) => i).sort((i, j) => p[i] - p[j]);
  const out = new Array<number>(p.length).fill(0);
  for (let k = 0; k < order.length; k++) {
    const b = order[k];
    let v = 0;
    for (let j = 0; j < k; j++) {
      const a = order[j], d = p[b] - p[a];
      if (apart(a, b)) v = Math.max(v, p[a] + s[a] <= p[b] ? out[a] + s[a] + Math.min(p[b] - p[a] - s[a], gap) : out[a] + d);
      else if (d > gap) v = Math.max(v, out[a] + Math.min(d, gap));
    }
    out[b] = v;
  }
  return out;
}

/**
 * The fixed map: the canvas's empty space packed out, across first, then down. Across, two nodes whose rows
 * come within `packMargin` of each other stay apart; down, two nodes that overlap across on the packed map do,
 * so no two nodes overlap there that do not on the canvas. Gaps count at most `gapCanvas` (packAxis).
 */
export function glassMap(nodes: GlassNode[], o: Pick<FisheyeOptions, 'gapCanvas' | 'packMargin'> = FISHEYE_DEFAULTS): GlassMap {
  const M = o.packMargin;
  const X = packAxis(nodes.map(n => n.x), nodes.map(n => n.w), o.gapCanvas,
    (a, b) => nodes[a].y < nodes[b].y + nodes[b].h + M && nodes[b].y < nodes[a].y + nodes[a].h + M);
  const Y = packAxis(nodes.map(n => n.y), nodes.map(n => n.h), o.gapCanvas,
    (a, b) => X[a] < X[b] + nodes[b].w && X[b] < X[a] + nodes[a].w);
  return { at: new Map(nodes.map((n, i) => [n.id, { x: X[i], y: Y[i] }])) };
}

/**
 * The signed length from 0 to `d` along one axis of the map, each stretch counted `w` times over a span
 * `[a, b, w]` (the largest `w` where spans overlap), once elsewhere: how much of the pane it takes at scale 1.
 */
function weightedLength(spans: [number, number, number][]): (d: number) => number {
  const cuts = [...new Set(spans.flatMap(([a, b]) => [a, b]))].sort((p, q) => p - q);
  const weight = (t: number) => spans.reduce((w, [a, b, k]) => (t > a && t < b ? Math.max(w, k) : w), 1);
  return (d: number) => {
    const lo = Math.min(0, d), hi = Math.max(0, d);
    const pts = [lo, ...cuts.filter(c => c > lo && c < hi), hi];
    let sum = 0;
    for (let k = 1; k < pts.length; k++) sum += (pts[k] - pts[k - 1]) * weight((pts[k] + pts[k - 1]) / 2);
    return d < 0 ? -sum : sum;
  };
}

/**
 * One axis of the lens: the pane offset from the middle for the map offset `d` from the focused node's centre.
 * Out to `reach` map px each side, `m` times the weighted length (weightedLength: the focused node's span and
 * the h/j/k/l targets' bigger); past it, m·k·ln(1 + x/k) for weighted length x past the reach, k for each side
 * such that its farthest node edge (`before`, `after` map px out) ends on the pane's edge at `room`, no fall on
 * a side that fits at m.
 */
function axisLens(L: (d: number) => number, reach: number, m: number, room: number, before: number, after: number): (d: number) => number {
  const side = (sign: number, far: number) => {
    const inner = Math.abs(L(sign * reach)), over = Math.abs(L(sign * far)) - inner, left = room - m * inner;
    if (over <= 0 || m * over <= left) return { inner, k: Infinity };
    // - m·k·ln(1 + over/k) grows with k, from 0 to m·over: the k where it is `left`
    let lo = 1e-9, hi = 1e12;
    for (let i = 0; i < 100; i++) { const k = Math.sqrt(lo * hi); if (m * k * Math.log1p(over / k) < left) lo = k; else hi = k; }
    return { inner, k: Math.sqrt(lo * hi) };
  };
  const neg = side(-1, before), pos = side(1, after);
  return (d: number) => {
    const sd = d < 0 ? neg : pos, l = Math.abs(L(d)), x = l - sd.inner;
    const s = Math.abs(d) <= reach ? m * l : m * sd.inner + (sd.k === Infinity ? m * x : m * sd.k * Math.log1p(x / sd.k));
    return d < 0 ? -s : s;
  };
}

/** - the scale (pane px per canvas px) fisheye draws a node of `w` x `h` at when it is the focused one with no
 *  h/j/k/l targets; its targets, drawn bigger, take some of the pane, so with them it is drawn smaller */
export function focusedScale(w: number, h: number, W: number, H: number, o: FisheyeOptions = FISHEYE_DEFAULTS): number {
  return o.core * o.focusBoost * Math.min(W / 2 / ((o.focusBoost * w) / 2 + o.ring), H / 2 / ((o.focusBoost * h) / 2 + o.ring));
}

/** - `at`: the focused node, or a point (w, h 0) when nothing is focused. `map`: the one made when the glass opened
 *  (glassMap); made from `nodes` when not given. `targets`: the nodes h/j/k/l go to, drawn `nextBoost` times the
 *  scale around them: the stretches of both axes they cover are */
export function fisheye(nodes: GlassNode[], at: GlassRect & { id?: string }, W: number, H: number, o: FisheyeOptions = FISHEYE_DEFAULTS, map: GlassMap = glassMap(nodes, o), targets: string[] = []): Fisheye {
  if (nodes.length === 0) return { boxes: [] };
  const cx = W / 2, cy = H / 2;
  const placeOf = (n: GlassNode) => map.at.get(n.id) ?? { x: n.x, y: n.y };
  const onMap = nodes.map(n => { const q = placeOf(n); return [q.x, q.x + n.w, q.y, q.y + n.h]; });
  // - the focused node where the map has it; a point moves with the node nearest it on the canvas
  const near = at.id !== undefined && map.at.has(at.id) ? nodes.find(n => n.id === at.id)!
    : nodes.reduce((b, n) => (Math.hypot(n.x + n.w / 2 - at.x, n.y + n.h / 2 - at.y) < Math.hypot(b.x + b.w / 2 - at.x, b.y + b.h / 2 - at.y) ? n : b));
  const nq = placeOf(near);
  const ax0 = nq.x + at.x - near.x, ay0 = nq.y + at.y - near.y;
  const fx = ax0 + at.w / 2, fy = ay0 + at.h / 2, hx = at.w / 2, hy = at.h / 2;
  const spansX: [number, number, number][] = [[-hx, hx, o.focusBoost]], spansY: [number, number, number][] = [[-hy, hy, o.focusBoost]];
  for (const id of targets) {
    const i = nodes.findIndex(n => n.id === id);
    if (i < 0) continue;
    const [x0, x1, y0, y1] = onMap[i];
    spansX.push([x0 - fx, x1 - fx, o.nextBoost]);
    spansY.push([y0 - fy, y1 - fy, o.nextBoost]);
  }
  const Lx = weightedLength(spansX), Ly = weightedLength(spansY);
  const rx = hx + o.ring, ry = hy + o.ring;
  // - the scale around the focused node: its reach, weighted, on `core` of the pane on the tighter side
  const m = o.core * Math.min(cx / Math.max(Lx(rx), -Lx(-rx)), cy / Math.max(Ly(ry), -Ly(-ry)));
  let left = 0, right = 0, up = 0, down = 0;
  for (const [x0, x1, y0, y1] of onMap) {
    left = Math.max(left, fx - x0); right = Math.max(right, x1 - fx);
    up = Math.max(up, fy - y0); down = Math.max(down, y1 - fy);
  }
  const lx = axisLens(Lx, rx, m, cx, left, right), ly = axisLens(Ly, ry, m, cy, up, down);
  return {
    boxes: nodes.map((n, i) => {
      const [x0, x1, y0, y1] = onMap[i];
      const px0 = cx + lx(x0 - fx), px1 = cx + lx(x1 - fx), py0 = cy + ly(y0 - fy), py1 = cy + ly(y1 - fy);
      const w = Math.max(n.w, 1e-9), h = Math.max(n.h, 1e-9);
      const s = Math.min((px1 - px0) / w, (py1 - py0) / h);
      return { id: n.id, x: (px0 + px1 - s * w) / 2, y: (py0 + py1 - s * h) / 2, w: s * w, h: s * h };
    }),
  };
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
