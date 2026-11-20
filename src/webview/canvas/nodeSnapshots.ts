import { forgetPageCss, pictureCanvas } from './domPicture';
import { quietIn } from './quietWork';
import { timingNote, timingPictureBusy } from '../timingLog';

/**
 * A picture of every drawn node, for the looking glass (LookingGlass.tsx). Made in the background while the
 * user's input pauses (quietWork.ts), one node per task, at SCALE of the node's size, and kept for the
 * session. A node whose content changed (anything added, removed or retyped inside it: an output, an edit, a
 * file that finished loading) is pictured again once it has been still for SETTLE_MS; one whose size changed
 * no longer has a picture until it is. A focused node waits until it is not focused, so its focus frame is
 * not in the picture. Nodes a fold hides are not drawn, so they get none.
 */

/** - `scale`: picture px per canvas px it was made at */
export interface Snapshot { picture: HTMLCanvasElement; w: number; h: number; scale: number }

/** - pixels of picture per canvas px: the band starts at a quarter of the view's zoom, on up to a 2x screen */
const SCALE = 0.3 * Math.min(2, Math.max(1, window.devicePixelRatio || 1));
/** - a node keeps changing (a cell streaming output): it is pictured once it has been still this long */
const SETTLE_MS = 1000;

const snapshots = new Map<string, Snapshot>();
// - nodes waiting for a (new) picture, with the time their content last changed
const dirty = new Map<string, number>();
let observer: MutationObserver | null = null;
let working = false;

/** - the picture of node `id` made at its current size `w` x `h` (canvas px), if there is one */
export function snapshotOf(id: string, w: number, h: number): Snapshot | null {
  const s = snapshots.get(id);
  if (!s) return null;
  if (Math.abs(s.w - w) > 1 || Math.abs(s.h - h) > 1) {
    dirty.set(id, 0);
    work();
    return null;
  }
  return s;
}

/** - the most picture px per canvas px a sharp picture is made at */
const SHARP_MAX = 2;

/**
 * A picture of node `id` at `scale` picture px per canvas px or finer, made now when the one kept is
 * coarser: for a looking-glass marker drawn bigger than the background picture. Kept in its place, until
 * the node's content changes. Null for a node not drawn, or the focused one (its frame would be in it).
 */
export async function sharpSnapshot(id: string, scale: number): Promise<Snapshot | null> {
  const want = Math.min(SHARP_MAX, scale);
  const have = snapshots.get(id);
  if (have && have.scale >= want * 0.95) return have;
  const el = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(id)}"]`);
  if (!el || el.offsetParent === null || el.classList.contains('selected')) return null;
  const w = el.offsetWidth, h = el.offsetHeight;
  const canvas = await pictureCanvas(el, {
    width: w, height: h, scale: want, background: 'transparent',
    style: { transform: 'none', position: 'relative', left: '0', top: '0' },
  });
  if (!canvas) return null;
  const snap = { picture: canvas, w, h, scale: want };
  snapshots.set(id, snap);
  return snap;
}

function nodeIdOf(n: Node | null): string | null {
  const el = n instanceof Element ? n : n?.parentElement ?? null;
  return el?.closest<HTMLElement>('.react-flow__node')?.dataset.id ?? null;
}

/**
 * Watch the nodes under `container` (React Flow's node layer) from now on: every node there is pictured, and
 * pictured again after its content changes. Calling it again with the same container does nothing.
 */
export function watchNodes(container: HTMLElement): () => void {
  observer?.disconnect();
  const now = performance.now();
  container.querySelectorAll<HTMLElement>('.react-flow__node').forEach(n => { if (n.dataset.id) dirty.set(n.dataset.id, now - SETTLE_MS); });
  observer = new MutationObserver(records => {
    const t = performance.now();
    for (const r of records) {
      const id = nodeIdOf(r.target);
      if (id) dirty.set(id, t);
      r.addedNodes.forEach(a => {
        if (a instanceof HTMLElement && a.classList.contains('react-flow__node') && a.dataset.id) dirty.set(a.dataset.id, t);
      });
    }
    work();
  });
  // - not attributes: a zoom writes CSS variables on every node, which is no change of what it shows
  observer.observe(container, { childList: true, characterData: true, subtree: true });
  work();
  return () => { observer?.disconnect(); observer = null; };
}

/** - another VS Code or markdown theme: every node looks different now */
function forgetAll(): void {
  forgetPageCss();
  const now = performance.now() - SETTLE_MS;
  for (const id of snapshots.keys()) dirty.set(id, now);
  work();
}
new MutationObserver(forgetAll).observe(document.body, { attributes: true, attributeFilter: ['class', 'data-vscode-theme-id'] });
window.addEventListener('skena:mdTheme', forgetAll);

function work(): void {
  if (working || dirty.size === 0) return;
  working = true;
  setTimeout(async () => {
    const wait = quietIn();
    if (wait > 0) { working = false; setTimeout(work, Math.max(50, wait)); return; }
    // - the node that changed longest ago and has been still long enough
    const now = performance.now();
    let pick: string | null = null, oldest = Infinity;
    for (const [id, t] of dirty) if (now - t >= SETTLE_MS && t < oldest) { oldest = t; pick = id; }
    if (pick === null) { working = false; setTimeout(work, SETTLE_MS); return; }
    const el = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(pick)}"]`);
    if (!el || el.offsetParent === null) {
      dirty.delete(pick);
    } else if (el.classList.contains('selected')) {
      // - focused: its frame would be in the picture; it is pictured once the focus has moved on
      dirty.set(pick, now);
    } else {
      dirty.delete(pick);
      const w = el.offsetWidth, h = el.offsetHeight;
      const t0 = performance.now();
      timingPictureBusy(true);
      const canvas = await pictureCanvas(el, {
        width: w, height: h, scale: SCALE, background: 'transparent',
        style: { transform: 'none', position: 'relative', left: '0', top: '0' },
      });
      timingPictureBusy(false);
      timingNote(`snapshot ${pick} ${Math.round(performance.now() - t0)}ms ${canvas ? '' : 'failed '}waiting=${dirty.size}`);
      // - changed again while it was being pictured: the next round takes it
      if (canvas && !dirty.has(pick)) snapshots.set(pick, { picture: canvas, w, h, scale: SCALE });
    }
    working = false;
    work();
  }, 0);
}
