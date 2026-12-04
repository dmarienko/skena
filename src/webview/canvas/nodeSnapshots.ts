import { forgetPageCss, pictureCanvas } from './domPicture';
import { timingNote } from '../timingLog';

/**
 * Pictures of drawn nodes, for the looking glass (LookingGlass.tsx). Made only while the looking glass is open,
 * for the markers it shows, and kept for the session: never in the background. Made in every input pause,
 * they took 13 ms to 2.3 s each (AI nodes), and a key pressed during one waited for it: on the user's
 * machine a focus move went from 35-77 ms to 150-600 ms once they ran (timing log 2026-11-22). A node whose
 * content changes, or whose size, loses its picture (its resize handles, shown while selected, do not count); a node whose picture took longer than SLOW_MS is not
 * pictured again this session (its marker is drawn as a box).
 */

/** - `scale`: picture px per canvas px it was made at */
export interface Snapshot { picture: HTMLCanvasElement; w: number; h: number; scale: number }

/** - a picture that took longer than this: the node is not pictured again (its marker stays a box). On the
 *  user's machine over 2026-12-03/04, 8342 pictures: median 17 ms, 99th percentile 196 ms, 34 over 300 ms (each
 *  then a box for the session, a focused one among them), 1 over 1000 ms */
const SLOW_MS = 1000;
/** - the most picture px per canvas px a picture is made at */
const SHARP_MAX = 2;

const snapshots = new Map<string, Snapshot>();
const slow = new Set<string>();
let observer: MutationObserver | null = null;

/** - the picture of node `id` made at its current size `w` x `h` (canvas px), if there is one */
export function snapshotOf(id: string, w: number, h: number): Snapshot | null {
  const s = snapshots.get(id);
  if (!s) return null;
  if (Math.abs(s.w - w) > 1 || Math.abs(s.h - h) > 1) { snapshots.delete(id); return null; }
  return s;
}

/**
 * A picture of node `id` at `scale` picture px per canvas px or finer, made now when the one kept is coarser
 * or there is none. Null for a node not drawn, the focused one (its frame would be in it), or one whose picture
 * was slow.
 */
export async function sharpSnapshot(id: string, scale: number): Promise<Snapshot | null> {
  const want = Math.min(SHARP_MAX, scale);
  const have = snapshots.get(id);
  if (have && have.scale >= want * 0.95) return have;
  if (slow.has(id)) return null;
  const el = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(id)}"]`);
  if (!el || el.offsetParent === null) return null;
  const w = el.offsetWidth, h = el.offsetHeight;
  const t0 = performance.now();
  const canvas = await pictureCanvas(el, {
    width: w, height: h, scale: want, background: 'transparent',
    style: { transform: 'none', position: 'relative', left: '0', top: '0' },
    // - the focused node is drawn in the glass too; its picture is kept for when it no longer is
    dropClasses: ['selected'],
    // - zoomed far out a node's content is hidden under its far-zoom picture (nodePictures.ts): drawn as it is
    //   it came out an empty box
    adjust: copy => {
      copy.querySelectorAll<HTMLElement>('.skena-pictured').forEach(e => {
        e.classList.remove('skena-pictured');
        e.style.backgroundImage = 'none';
      });
      // - a selected node's resize handles are not part of what it shows
      copy.querySelectorAll('.react-flow__resize-control').forEach(e => e.remove());
    },
  });
  const took = performance.now() - t0;
  timingNote(`snapshot ${id} ${Math.round(took)}ms ${canvas ? '' : 'failed'}`);
  if (took > SLOW_MS) slow.add(id);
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
 * Watch the nodes under `container` (React Flow's node layer): a node whose content changes loses its picture.
 * Calling it again with the same container does nothing.
 */
export function watchNodes(container: HTMLElement): () => void {
  observer?.disconnect();
  const resizeControl = (n: Node) => n instanceof Element && n.classList.contains('react-flow__resize-control');
  observer = new MutationObserver(records => {
    for (const r of records) {
      // - a node's resize handles come and go with its selection (a looking glass step moves it): what it
      //   shows is the same
      const moved = [...Array.from(r.addedNodes), ...Array.from(r.removedNodes)];
      if (moved.length > 0 && moved.every(resizeControl)) continue;
      const id = nodeIdOf(r.target);
      if (id) { snapshots.delete(id); slow.delete(id); }
    }
  });
  // - not attributes: a zoom writes CSS variables on every node, which is no change of what it shows
  observer.observe(container, { childList: true, characterData: true, subtree: true });
  return () => { observer?.disconnect(); observer = null; };
}

/** - another VS Code or markdown theme: every node looks different now */
function forgetAll(): void {
  forgetPageCss();
  snapshots.clear();
}
new MutationObserver(forgetAll).observe(document.body, { attributes: true, attributeFilter: ['class', 'data-vscode-theme-id'] });
window.addEventListener('skena:mdTheme', forgetAll);
