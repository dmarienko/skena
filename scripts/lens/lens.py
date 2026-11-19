"""
A bifocal view of a whole skena canvas, to try how a viewport with a border band would look.

The screen is split into an inner rectangle and a band around it (a share r of the width and the height
on each side). The inner rectangle shows the canvas exactly as skena draws it at the view's zoom. The band
shows everything outside that rectangle, squeezed toward the screen edge: a point at canvas distance D
beyond the inner edge lands at depth F(D) into the band. Every F here starts at `start` times the view's
zoom (start 1: no step at the edge; smaller: the band begins already shrunk, leaving room for what is far)
and flattens with distance, so what is nearer the view is drawn bigger, and the order of everything along
each direction is kept.

Placement in the band:
    axis    each axis on its own: x is squeezed by how far it is left or right of the inner rectangle,
            y by how far above or below. Rows and columns of the canvas stay straight.
    radial  along the line from the screen centre: the distance beyond the inner rectangle along that
            line is squeezed. Straight lines bend, as through a lens.

Squeeze functions (tau = depth into the band as a share of its width, A = band width in px, z = zoom
times start):
    exp       D = -(A/z) ln(1 - tau)
    rational  D = (A/z) tau / (1 - tau)
    sphere    D = (A/z) tau / sqrt(1 - tau^2): the band as the rim of a ball seen from the front; with
              --shade it is darkened toward the edge as a lit ball would be
    fit       the rest of the canvas on that side fills the band exactly: tau = ln(1 + k D/Dmax) / ln(1 + k),
              k chosen so the band starts at z; Dmax = the canvas extent beyond the edge

Styles:
    pixels   the band is the canvas picture itself, squeezed: near nodes recognisable, far ones streaks
    markers  each node outside the inner rectangle is a small picture of itself, scaled evenly by the
             band's local scale at its centre (bigger nearer the view), never smaller than --min px,
             framed in its type's colour; edges are drawn as lines in the band
    boxes    as markers, but each node is a box in its type's colour with its label and title (from
             geometry.json) and a jump tag, instead of its picture

Input: the canvas drawn by skena at one zoom, in tiles (rendercanvas.cjs), stitched once with `stitch`; for
markers also geometry.json, the drawn rectangle and type of every visible node and the edges (dumpgeom.cjs).

    uv run --no-project --with numpy --with pillow python scripts/lens/lens.py stitch test/lens
    uv run --no-project --with numpy --with pillow python scripts/lens/lens.py view test/lens \\
        --center 6000 12000 --zoom 0.5 --screen 1600 1000 --r 0.1 --mode axis --fn exp --out view.png
    uv run --no-project --with numpy --with pillow python scripts/lens/lens.py sheet test/lens \\
        --center 6000 12000 --zoom 0.5 --out sheet.png
"""

import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

Image.MAX_IMAGE_PIXELS = None

BACKGROUND = np.array([30, 30, 30], dtype=np.float32)
BAND_TINT = np.array([40, 110, 200], dtype=np.float32)
EDGE_LINE = (76, 200, 160)
FUNCTIONS = ('exp', 'rational', 'sphere', 'fit')
MODES = ('axis', 'radial')


def stitch(folder: Path) -> None:
    """
    Puts the tiles of tiles.json together into source.png, cut to the drawn extent of the canvas, and
    writes source.json: the zoom it was drawn at, so source pixel (sx, sy) is canvas point (sx/zoom, sy/zoom).
    """
    meta = json.loads((folder / 'tiles.json').read_text())
    tw, th, zoom = meta['tileW'], meta['tileH'], meta['zoom']
    width = min(meta['cols'] * tw, int(np.ceil(meta['drawnRight'] * zoom)) + 40)
    height = min(meta['rows'] * th, int(np.ceil(meta['drawnBottom'] * zoom)) + 40)
    out = Image.new('RGB', (meta['cols'] * tw, meta['rows'] * th))
    for t in meta['tiles']:
        out.paste(Image.open(t['file']).convert('RGB'), (t['i'] * tw, t['j'] * th))
    out = out.crop((0, 0, width, height))
    out.save(folder / 'source.png')
    (folder / 'source.json').write_text(json.dumps({'zoom': zoom, 'width': width, 'height': height}))
    print(f'source.png {width} x {height} px at zoom {zoom}: the canvas {width / zoom:.0f} x {height / zoom:.0f}')


def pyramid(folder: Path) -> tuple[list[np.ndarray], float]:
    """
    The source picture and its halvings (2x2 means) down to a few hundred px, as float arrays; and its zoom.
    """
    meta = json.loads((folder / 'source.json').read_text())
    levels = [np.asarray(Image.open(folder / 'source.png').convert('RGB'), dtype=np.float32)]
    while min(levels[-1].shape[:2]) > 256:
        a = levels[-1]
        h, w = a.shape[0] // 2 * 2, a.shape[1] // 2 * 2
        levels.append(a[:h, :w].reshape(h // 2, 2, w // 2, 2, 3).mean(axis=(1, 3)))
    return levels, meta['zoom']


def fit_k(c: np.ndarray) -> np.ndarray:
    """
    k > 0 with k / ln(1 + k) = c, for c > 1 (bisection on log k); 0 where c <= 1.
    """
    lo, hi = np.full(c.shape, -20.0), np.full(c.shape, 40.0)
    for _ in range(60):
        mid = (lo + hi) / 2
        k = np.exp(mid)
        too_big = k / np.log1p(k) > c
        hi = np.where(too_big, mid, hi)
        lo = np.where(too_big, lo, mid)
    return np.where(c > 1, np.exp((lo + hi) / 2), 0.0)


def beyond(fn: str, tau: np.ndarray, band: np.ndarray, zoom: float, dmax: np.ndarray) -> np.ndarray:
    """
    Canvas distance beyond the inner edge for depth `tau` (0..1) into a band `band` px wide.
    """
    tau = np.clip(tau, 0.0, 1 - 1e-9)
    scale = band / zoom
    if fn == 'exp':
        return -scale * np.log1p(-tau)
    if fn == 'rational':
        return scale * tau / (1 - tau)
    if fn == 'sphere':
        return scale * tau / np.sqrt(1 - tau * tau)
    if fn == 'fit':
        # - nothing beyond the edge, or room enough at the view's zoom: no squeeze at all
        safe = np.maximum(dmax, 1e-9)
        k = fit_k(zoom * safe / np.maximum(band, 1e-9))
        squeezed = safe * np.expm1(tau * np.log1p(k)) / np.maximum(k, 1e-12)
        return np.where((dmax > 0) & (k > 0), squeezed, tau * scale)
    raise ValueError(f'unknown function {fn}')


def canvas_points(mode: str, fn: str, center: tuple[float, float], zoom: float, screen: tuple[int, int],
                  rx: float, ry: float, extent: tuple[float, float], start: float = 1.0) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """
    For every screen pixel: the canvas point shown there (x, y) and its depth into the band (0 inside).
    The band starts at `start` times the zoom.
    """
    edge_zoom = zoom * start
    w, h = screen
    cx, cy = center
    cw, ch = extent
    du = np.arange(w, dtype=np.float64)[None, :] + 0.5 - w / 2
    dv = np.arange(h, dtype=np.float64)[:, None] + 0.5 - h / 2
    du, dv = np.broadcast_to(du, (h, w)), np.broadcast_to(dv, (h, w))
    ax, ay = rx * w, ry * h
    hw, hh = w / 2 - ax, h / 2 - ay

    if mode == 'axis':
        def one(d: np.ndarray, half: float, band: float, c: float, size: float) -> tuple[np.ndarray, np.ndarray]:
            out = np.abs(d) > half
            tau = np.where(out, (np.abs(d) - half) / max(band, 1e-9), 0.0)
            # - the canvas left beyond the inner edge on this side
            dmax = np.where(d > 0, size - (c + half / zoom), (c - half / zoom))
            dist = beyond(fn, tau, np.full(d.shape, band), edge_zoom, dmax)
            return np.where(out, c + np.sign(d) * (half / zoom + dist), c + d / zoom), tau
        x, tx = one(du, hw, ax, cx, cw)
        y, ty = one(dv, hh, ay, cy, ch)
        return x, y, np.maximum(tx, ty)

    if mode == 'radial':
        r = np.hypot(du, dv)
        ex, ey = np.where(r > 0, du / np.maximum(r, 1e-9), 0.0), np.where(r > 0, dv / np.maximum(r, 1e-9), 0.0)
        big = 1e12
        inner = np.minimum(np.where(ex != 0, hw / np.maximum(np.abs(ex), 1e-12), big), np.where(ey != 0, hh / np.maximum(np.abs(ey), 1e-12), big))
        edge = np.minimum(np.where(ex != 0, (w / 2) / np.maximum(np.abs(ex), 1e-12), big), np.where(ey != 0, (h / 2) / np.maximum(np.abs(ey), 1e-12), big))
        band = np.maximum(edge - inner, 1e-9)
        out = r > inner
        tau = np.where(out, (r - inner) / band, 0.0)
        # - from the canvas point at the inner edge, how far along the line the canvas goes on
        px, py = cx + ex * inner / zoom, cy + ey * inner / zoom
        tx = np.where(ex > 0, (cw - px) / np.maximum(ex, 1e-12), np.where(ex < 0, (0 - px) / np.minimum(ex, -1e-12), big))
        ty = np.where(ey > 0, (ch - py) / np.maximum(ey, 1e-12), np.where(ey < 0, (0 - py) / np.minimum(ey, -1e-12), big))
        dmax = np.minimum(tx, ty)
        dist = beyond(fn, tau, band, edge_zoom, dmax)
        x = np.where(out, px + ex * dist, cx + du / zoom)
        y = np.where(out, py + ey * dist, cy + dv / zoom)
        return x, y, tau
    raise ValueError(f'unknown mode {mode}')


# - the border colour of each node type (src/webview/canvas/palette.ts)
TYPE_COLOR = {
    'text': (31, 150, 189), 'file': (222, 120, 11), 'cell': (31, 150, 189), 'link': (36, 124, 6),
    'chat': (168, 130, 255), 'portal': (83, 223, 221), 'noderef': (201, 138, 240), 'code': (2, 84, 46),
    'kernel': (76, 200, 160), 'knowledge': (59, 154, 217),
}
EDGE_COLOR = (120, 140, 150)
# - stand-in jump tags for the boxes style: two letters from the home row
TAGS = [a + b for a in 'asdfghjkl' for b in 'asdfghjkl']


def squeeze(fn: str, dist: np.ndarray, band: np.ndarray, zoom: float, dmax: np.ndarray) -> np.ndarray:
    """
    The other way round from `beyond`: the depth (0..1) into a band `band` px wide of a point at canvas
    distance `dist` beyond the inner edge.
    """
    dist = np.maximum(dist, 0.0)
    scale = band / zoom
    if fn == 'exp':
        return -np.expm1(-dist / scale)
    if fn == 'rational':
        return dist / (dist + scale)
    if fn == 'sphere':
        return dist / np.sqrt(dist * dist + scale * scale)
    if fn == 'fit':
        safe = np.maximum(dmax, 1e-9)
        k = fit_k(zoom * safe / np.maximum(band, 1e-9))
        squeezed = np.log1p(k * np.minimum(dist, safe) / safe) / np.log1p(np.maximum(k, 1e-12))
        return np.where((dmax > 0) & (k > 0), squeezed, np.minimum(dist / scale, 1.0))
    raise ValueError(f'unknown function {fn}')


def screen_points(mode: str, fn: str, center: tuple[float, float], zoom: float, screen: tuple[int, int],
                  rx: float, ry: float, extent: tuple[float, float], start: float,
                  x: np.ndarray, y: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """
    Where canvas points (x, y) land on the screen: the forward mapping of `canvas_points`.
    """
    w, h = screen
    cx, cy = center
    cw, ch = extent
    ax, ay = rx * w, ry * h
    hw, hh = w / 2 - ax, h / 2 - ay
    edge_zoom = zoom * start
    if mode == 'axis':
        def one(p: np.ndarray, c: float, half: float, band: float, size: float, mid: float) -> np.ndarray:
            d = p - c
            out = np.abs(d) > half / zoom
            dmax = np.where(d > 0, size - (c + half / zoom), c - half / zoom)
            tau = squeeze(fn, np.abs(d) - half / zoom, np.full(d.shape, band), edge_zoom, dmax)
            return np.where(out, mid + np.sign(d) * (half + tau * band), mid + d * zoom)
        return one(x, cx, hw, ax, cw, w / 2), one(y, cy, hh, ay, ch, h / 2)
    if mode == 'radial':
        qx, qy = (x - cx) * zoom, (y - cy) * zoom
        r = np.hypot(qx, qy)
        ex, ey = np.where(r > 0, qx / np.maximum(r, 1e-9), 0.0), np.where(r > 0, qy / np.maximum(r, 1e-9), 0.0)
        big = 1e12
        inner = np.minimum(np.where(ex != 0, hw / np.maximum(np.abs(ex), 1e-12), big), np.where(ey != 0, hh / np.maximum(np.abs(ey), 1e-12), big))
        edge = np.minimum(np.where(ex != 0, (w / 2) / np.maximum(np.abs(ex), 1e-12), big), np.where(ey != 0, (h / 2) / np.maximum(np.abs(ey), 1e-12), big))
        band = np.maximum(edge - inner, 1e-9)
        px, py = cx + ex * inner / zoom, cy + ey * inner / zoom
        tx = np.where(ex > 0, (cw - px) / np.maximum(ex, 1e-12), np.where(ex < 0, (0 - px) / np.minimum(ex, -1e-12), big))
        ty = np.where(ey > 0, (ch - py) / np.maximum(ey, 1e-12), np.where(ey < 0, (0 - py) / np.minimum(ey, -1e-12), big))
        tau = squeeze(fn, (r - inner) / zoom, band, edge_zoom, np.minimum(tx, ty))
        out = r > inner
        reach = np.where(out, inner + tau * band, r)
        return w / 2 + ex * reach, h / 2 + ey * reach
    raise ValueError(f'unknown mode {mode}')


def markers(levels: list[np.ndarray], src_zoom: float, geometry: dict, center: tuple[float, float], zoom: float,
            screen: tuple[int, int], rx: float, ry: float, mode: str, fn: str, start: float, min_px: float,
            tint: float, boxes: bool = False) -> Image.Image:
    """
    The inner rectangle as the plain view; in the band, every node outside it as a small picture of itself
    (or, with `boxes`, a box with its label, title and a jump tag) and the edges as lines.
    """
    w, h = screen
    extent = (levels[0].shape[1] / src_zoom, levels[0].shape[0] / src_zoom)
    ax, ay = rx * w, ry * h
    # - the plain view, kept inside the inner rectangle only
    x, y, _ = canvas_points('axis', 'exp', center, zoom, screen, 0, 0, extent)
    img = sample(levels, src_zoom, x, y)
    band = np.ones((h, w), dtype=bool)
    band[int(ay):h - int(ay), int(ax):w - int(ax)] = False
    img[band] = BACKGROUND * (1 - tint) + BAND_TINT * tint
    out = Image.fromarray(np.clip(img, 0, 255).astype(np.uint8))
    # - the inner rectangle in canvas coordinates: a node that reaches into it is drawn there already
    cx, cy = center
    left, right = cx - (w / 2 - ax) / zoom, cx + (w / 2 - ax) / zoom
    top, bottom = cy - (h / 2 - ay) / zoom, cy + (h / 2 - ay) / zoom
    nodes = geometry['nodes']
    ncx = np.array([n['x'] + n['w'] / 2 for n in nodes])
    ncy = np.array([n['y'] + n['h'] / 2 for n in nodes])
    sx, sy = screen_points(mode, fn, center, zoom, screen, rx, ry, extent, start, ncx, ncy)
    # - the band's local scale at each centre, screen px per canvas px, from a small step each way
    step = 20.0
    sx1, _ = screen_points(mode, fn, center, zoom, screen, rx, ry, extent, start, ncx + step, ncy)
    sx0, _ = screen_points(mode, fn, center, zoom, screen, rx, ry, extent, start, ncx - step, ncy)
    _, sy1 = screen_points(mode, fn, center, zoom, screen, rx, ry, extent, start, ncx, ncy + step)
    _, sy0 = screen_points(mode, fn, center, zoom, screen, rx, ry, extent, start, ncx, ncy - step)
    local = np.sqrt(np.abs(sx1 - sx0) * np.abs(sy1 - sy0)) / (2 * step)
    inside = np.array([n['x'] < right and n['x'] + n['w'] > left and n['y'] < bottom and n['y'] + n['h'] > top for n in nodes])
    where = {n['id']: (float(sx[i]), float(sy[i])) for i, n in enumerate(nodes)}
    for i, n in enumerate(nodes):
        if inside[i]:
            # - an edge to a node in view starts where that node is drawn
            where[n['id']] = ((n['x'] + n['w'] / 2 - cx) * zoom + w / 2, (n['y'] + n['h'] / 2 - cy) * zoom + h / 2)
    # - edges first, under the markers, and only in the band: the inner rectangle shows its own
    lines = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    ld = ImageDraw.Draw(lines)
    for e in geometry['edges']:
        a, b = where.get(e['from']), where.get(e['to'])
        if a and b:
            ld.line([a, b], fill=EDGE_COLOR + (200,), width=1)
    lines_arr = np.asarray(lines).copy()
    lines_arr[~band] = 0
    out.paste(Image.fromarray(lines_arr), (0, 0), Image.fromarray(lines_arr))
    # - far nodes first, so the nearer (bigger) ones lie on top
    order = sorted((i for i in range(len(nodes)) if not inside[i]), key=lambda i: local[i])
    for i in order:
        n = nodes[i]
        k = local[i]
        mw, mh = n['w'] * k, n['h'] * k
        grow = max(1.0, min_px / max(min(mw, mh), 1e-9))
        mw, mh = max(2, int(round(mw * grow))), max(2, int(round(mh * grow)))
        x0, y0 = int(round(sx[i] - mw / 2)), int(round(sy[i] - mh / 2))
        # - a marker reaching into the inner rectangle is pushed out, the shortest way, to touch its edge
        il, it_, ir, ib = ax, ay, w - ax, h - ay
        if x0 < ir and x0 + mw > il and y0 < ib and y0 + mh > it_:
            pushes = []
            if sx[i] < il: pushes.append((x0 + mw - il, (il - mw - x0, 0)))
            if sx[i] > ir: pushes.append((ir - x0, (ir - x0, 0)))
            if sy[i] < it_: pushes.append((y0 + mh - it_, (0, it_ - mh - y0)))
            if sy[i] > ib: pushes.append((ib - y0, (0, ib - y0)))
            if pushes:
                dx, dy = min(pushes)[1]
                x0, y0 = int(x0 + dx), int(y0 + dy)
        color = TYPE_COLOR.get(n['type'], (150, 150, 150))
        if boxes:
            dr = ImageDraw.Draw(out)
            dr.rectangle([x0, y0, x0 + mw - 1, y0 + mh - 1], fill=tuple(int(c * 0.22 + 18) for c in color), outline=color, width=1)
            tag = TAGS[i % len(TAGS)]
            dr.rectangle([x0, y0, x0 + 6 * len(tag) + 3, y0 + 11], fill=(230, 200, 40))
            dr.text((x0 + 2, y0), tag, fill=(0, 0, 0))
            if mh >= 14 and mw >= 40:
                text = f"{n['label']} {n.get('title', '')}"
                dr.text((x0 + 6 * len(tag) + 7, y0 + 1), text[:max(1, (mw - 6 * len(tag) - 10) // 6)], fill=(210, 220, 215))
            continue
        # - the node's own picture at the level nearest its marker size
        f = n['w'] * src_zoom / mw
        lv = int(np.clip(np.floor(np.log2(max(f, 1.0))), 0, len(levels) - 1))
        a = levels[lv]
        d = 2.0 ** lv
        c0, r0 = int(n['x'] * src_zoom / d), int(n['y'] * src_zoom / d)
        c1, r1 = max(c0 + 1, int((n['x'] + n['w']) * src_zoom / d)), max(r0 + 1, int((n['y'] + n['h']) * src_zoom / d))
        crop = a[max(0, r0):min(a.shape[0], r1), max(0, c0):min(a.shape[1], c1)]
        if crop.size:
            out.paste(Image.fromarray(np.clip(crop, 0, 255).astype(np.uint8)).resize((mw, mh), Image.BILINEAR), (x0, y0))
        ImageDraw.Draw(out).rectangle([x0, y0, x0 + mw - 1, y0 + mh - 1], outline=TYPE_COLOR.get(n['type'], (150, 150, 150)), width=1)
        if mh >= 18 and n['label']:
            ImageDraw.Draw(out).text((x0 + 2, y0 + 1), n['label'], fill=(0, 255, 0))
    ImageDraw.Draw(out).rectangle([ax, ay, w - ax - 1, h - ay - 1], outline=EDGE_LINE, width=1)
    return out


def sample(levels: list[np.ndarray], src_zoom: float, x: np.ndarray, y: np.ndarray) -> np.ndarray:
    """
    The colour at canvas points (x, y): bilinear, from the pyramid level whose pixels match the local
    squeeze (so a far region is averaged, not picked pixel by pixel); background outside the canvas.
    """
    sx, sy = x * src_zoom, y * src_zoom
    # - source px per screen px, from neighbouring pixels
    gx = np.hypot(np.gradient(sx, axis=1), np.gradient(sy, axis=1))
    gy = np.hypot(np.gradient(sx, axis=0), np.gradient(sy, axis=0))
    level = np.clip(np.floor(np.log2(np.maximum(np.maximum(gx, gy), 1.0))), 0, len(levels) - 1).astype(int)
    out = np.empty(x.shape + (3,), dtype=np.float32)
    out[:] = BACKGROUND
    for lv in np.unique(level):
        m = level == lv
        a = levels[lv]
        f = 2.0 ** lv
        u, v = sx[m] / f - 0.5, sy[m] / f - 0.5
        inside = (u >= 0) & (v >= 0) & (u < a.shape[1] - 1) & (v < a.shape[0] - 1)
        u0, v0 = np.floor(u[inside]).astype(int), np.floor(v[inside]).astype(int)
        fu, fv = (u[inside] - u0)[:, None], (v[inside] - v0)[:, None]
        c = (a[v0, u0] * (1 - fu) * (1 - fv) + a[v0, u0 + 1] * fu * (1 - fv)
             + a[v0 + 1, u0] * (1 - fu) * fv + a[v0 + 1, u0 + 1] * fu * fv)
        idx = np.flatnonzero(m)[inside]
        out.reshape(-1, 3)[idx] = c
    return out


def view(levels: list[np.ndarray], src_zoom: float, center: tuple[float, float], zoom: float, screen: tuple[int, int],
         rx: float, ry: float, mode: str, fn: str, shade: bool, tint: float, start: float = 1.0) -> Image.Image:
    """
    One screen of the bifocal view.
    """
    extent = (levels[0].shape[1] / src_zoom, levels[0].shape[0] / src_zoom)
    x, y, tau = canvas_points(mode, fn, center, zoom, screen, rx, ry, extent, start)
    img = sample(levels, src_zoom, x, y)
    band = tau > 0
    if shade:
        img *= np.sqrt(np.clip(1 - tau * tau, 0, 1))[..., None] * 0.75 + 0.25
    if tint > 0:
        img[band] = img[band] * (1 - tint) + BAND_TINT * tint
    out = Image.fromarray(np.clip(img, 0, 255).astype(np.uint8))
    if rx > 0 or ry > 0:
        w, h = screen
        ImageDraw.Draw(out).rectangle([rx * w, ry * h, w - rx * w - 1, h - ry * h - 1], outline=EDGE_LINE, width=1)
    return out


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest='cmd', required=True)
    s = sub.add_parser('stitch')
    s.add_argument('folder', type=Path)
    for name in ('view', 'sheet'):
        v = sub.add_parser(name)
        v.add_argument('folder', type=Path)
        v.add_argument('--center', type=float, nargs=2, required=True, help='canvas point at the screen centre')
        v.add_argument('--zoom', type=float, default=0.5)
        v.add_argument('--screen', type=int, nargs=2, default=(1600, 1000))
        v.add_argument('--r', type=float, default=0.1, help='band width, a share of the width and of the height on each side')
        v.add_argument('--rx', type=float, help='band width, share of the width (default: --r)')
        v.add_argument('--ry', type=float, help='band width, share of the height (default: --r)')
        v.add_argument('--start', type=float, default=1.0, help='the band starts at this share of the zoom (1: no step at the edge)')
        v.add_argument('--style', choices=('pixels', 'markers', 'boxes'), default='pixels')
        v.add_argument('--min', type=float, default=8.0, help='markers: the smallest side of a marker, px')
        v.add_argument('--shade', action='store_true', help='darken the band toward the edge')
        v.add_argument('--tint', type=float, default=0.0, help='0..1: tint the band blue')
        v.add_argument('--out', type=Path, required=True)
        if name == 'view':
            v.add_argument('--mode', choices=MODES, default='axis')
            v.add_argument('--fn', choices=FUNCTIONS, default='exp')
    a = p.parse_args()
    if a.cmd == 'stitch':
        stitch(a.folder)
        return
    levels, src_zoom = pyramid(a.folder)
    geometry = json.loads((a.folder / 'geometry.json').read_text()) if a.style in ('markers', 'boxes') else None

    def one(mode: str, fn: str) -> Image.Image:
        if a.style in ('markers', 'boxes'):
            return markers(levels, src_zoom, geometry, tuple(a.center), a.zoom, screen, rx, ry, mode, fn, a.start, a.min, a.tint, a.style == 'boxes')
        return view(levels, src_zoom, tuple(a.center), a.zoom, screen, rx, ry, mode, fn, a.shade, a.tint, a.start)

    rx = a.rx if a.rx is not None else a.r
    ry = a.ry if a.ry is not None else a.r
    screen = tuple(a.screen)
    if a.cmd == 'view':
        one(a.mode, a.fn).save(a.out)
        print(f'wrote {a.out}')
        return
    # - sheet: the plain view, then every placement x squeeze, side by side at half size
    cells = [('plain view (no band)', view(levels, src_zoom, tuple(a.center), a.zoom, screen, 0, 0, 'axis', 'exp', False, 0))]
    for mode in MODES:
        for fn in FUNCTIONS:
            cells.append((f'{a.style} {mode} / {fn}', one(mode, fn)))
    cw, ch = screen[0] // 2, screen[1] // 2
    cols = 3
    rows = (len(cells) + cols - 1) // cols
    sheet = Image.new('RGB', (cols * cw, rows * (ch + 22)), (12, 12, 12))
    d = ImageDraw.Draw(sheet)
    for i, (label, im) in enumerate(cells):
        x0, y0 = (i % cols) * cw, (i // cols) * (ch + 22)
        sheet.paste(im.resize((cw, ch), Image.LANCZOS), (x0, y0 + 22))
        d.text((x0 + 8, y0 + 5), label, fill=(220, 220, 220))
    sheet.save(a.out)
    print(f'wrote {a.out}')


if __name__ == '__main__':
    main()
