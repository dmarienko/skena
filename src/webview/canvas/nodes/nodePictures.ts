import { useCallback, useEffect, useLayoutEffect, useSyncExternalStore, type CSSProperties, type RefObject } from 'react';
import { useZoomLevel } from '../../hooks/useZoomLevel';
import { timingNote, timingPictureBusy } from '../../timingLog';
import { forgetPageCss, pictureCanvas } from '../domPicture';
import { quietIn } from '../quietWork';

/**
 * Pictures of text and knowledge nodes for the far-out zoom level (minimal, below 0.3). There the text
 * cannot be read, and a pan that repaints every node's markdown and math is slow; a node with a picture
 * shows it as its scroll area's background and keeps its markdown in place without drawing it
 * (.skena-pictured in canvas.css), so a pan moves bitmaps.
 *
 * A picture is the scroll area's own DOM as it is on screen, put in an SVG foreignObject with the page's
 * CSS and drawn on a canvas at the scale this level needs. Pictures are made one after another (each a
 * task of a few tens of ms) while no key, pointer or wheel input came in the last 0.6 s and no pan or zoom
 * is going on, for every text and knowledge node drawn at this level, and kept in memory for the session;
 * one that no longer matches its node (other text, other size, scrolled) is made again.
 * Fonts are left out (the page's are megabytes of data urls), so text in a picture is drawn in a
 * fallback font; at this level it is a few pixels tall. Images load only from data: urls.
 */

// - top: the area's scroll offset the picture shows
interface Picture { url: string; content: unknown; w: number; h: number; top: number }

/** - pixels of picture per canvas pixel: enough for the largest zoom of the level, on a 2x screen */
const SCALE = 0.3 * Math.min(2, Math.max(1, window.devicePixelRatio || 1));

const pictures = new Map<string, Picture>();
const listeners = new Map<string, Set<() => void>>();

function notify(id: string): void {
  listeners.get(id)?.forEach(f => f());
}

function drop(id: string): void {
  if (pictures.delete(id)) notify(id);
}


// - skena.nodePictures; until the host says, off
let enabled = false;
const enabledListeners = new Set<() => void>();

export function setNodePictures(on: boolean): void {
  if (on === enabled) return;
  enabled = on;
  document.documentElement.toggleAttribute('data-skena-pictures', on);
  if (!on) {
    queue.length = 0;
    wanted.clear();
    forgetAll();
  }
  enabledListeners.forEach(f => f());
}

function subscribeEnabled(cb: () => void): () => void {
  enabledListeners.add(cb);
  return () => { enabledListeners.delete(cb); };
}

// - another VS Code theme, markdown theme or markdown font repaints every node: no picture still
//   matches, and the markdown settings can bring stylesheets of their own (markdown.styles)
function forgetAll(): void {
  forgetPageCss();
  const ids = [...pictures.keys()];
  pictures.clear();
  ids.forEach(notify);
}
new MutationObserver(forgetAll).observe(document.body, { attributes: true, attributeFilter: ['class', 'data-vscode-theme-id'] });
window.addEventListener('skena:mdTheme', forgetAll);

// - the offset an area was scrolled to while it showed its picture, put back once its markdown shows
const scrolledTo = new Map<string, number>();

// - an area scrolled away from where its picture was made shows other text. One listener for all of
//   them: a text node's area is a new element after every edit
document.addEventListener('scroll', e => {
  const t = e.target;
  if (!(t instanceof HTMLElement) || !t.classList.contains('skena-scrollable')) return;
  const id = t.closest<HTMLElement>('.react-flow__node')?.dataset.id;
  const pic = id === undefined ? undefined : pictures.get(id);
  if (pic && Math.abs(t.scrollTop - pic.top) > 1) {
    scrolledTo.set(id!, t.scrollTop);
    drop(id!);
  }
}, { capture: true, passive: true });

/** - the area as it is on screen, as a PNG data url; null when the browser would not draw it */
async function draw(area: HTMLElement, top: number): Promise<string | null> {
  const w = area.clientWidth, h = area.clientHeight;
  const node = area.closest<HTMLElement>('.skena-node');
  const canvas = await pictureCanvas(area, {
    width: w, height: h, scale: SCALE, scrollTop: top,
    background: node ? getComputedStyle(node).backgroundColor : 'transparent',
    // - laid out whole and moved up by the scroll offset, as the scroll shows it
    style: { height: 'auto', maxHeight: 'none', overflow: 'visible', width: `${w}px`, boxSizing: 'border-box', backgroundImage: 'none' },
    dropClasses: ['skena-pictured'],
  });
  if (!canvas) return null;
  try { return canvas.toDataURL('image/png'); } catch { return null; }
}

interface Wanted { id: string; area: HTMLElement; content: unknown; w: number; h: number }

const queue: Wanted[] = [];
// - the latest request per node: a picture made for an older one is thrown away
const wanted = new Map<string, Wanted>();
let working = false;

function work(): void {
  if (working || queue.length === 0) return;
  working = true;
  setTimeout(async () => {
    // - not right after a key or a click, nor while the camera moves: the picture's task would delay the
    //   step or the frames of the gesture
    const wait = quietIn();
    if (wait > 0) {
      working = false;
      setTimeout(work, Math.max(50, wait));
      return;
    }
    const job = queue.shift()!;
    if (job.area.isConnected) {
      const top = job.area.scrollTop;
      const t0 = performance.now();
      timingPictureBusy(true);
      const url = await draw(job.area, top);
      timingPictureBusy(false);
      timingNote(`picture ${job.id} ${Math.round(performance.now() - t0)}ms ${url ? `${Math.round(url.length / 1024)}KB` : 'failed'} queue=${queue.length}`);
      // - still wanted: the node did not change, leave the level or scroll while the picture was made
      if (url && wanted.get(job.id) === job && job.area.scrollTop === top) {
        pictures.set(job.id, { url, content: job.content, w: job.w, h: job.h, top });
        notify(job.id);
      }
    }
    if (wanted.get(job.id) === job) wanted.delete(job.id);
    working = false;
    work();
  }, 0);
}

function want(job: Wanted): () => void {
  const i = queue.findIndex(q => q.id === job.id);
  if (i >= 0) queue.splice(i, 1);
  queue.push(job);
  wanted.set(job.id, job);
  work();
  return () => {
    const k = queue.indexOf(job);
    if (k >= 0) queue.splice(k, 1);
    if (wanted.get(job.id) === job) wanted.delete(job.id);
  };
}

/**
 * The picture a text or knowledge node shows at the minimal zoom level, or null: at any other level,
 * and until one that matches the node is made. `content` is what the area renders (compared by value),
 * `w` and `h` the node's size; a scroll of the area drops the picture.
 */
export function useNodePicture(id: string, area: RefObject<HTMLElement | null>, content: unknown, w: number, h: number): string | null {
  const level = useZoomLevel();
  const on = useSyncExternalStore(subscribeEnabled, () => enabled);
  const far = on && level === 'minimal';
  const subscribe = useCallback((cb: () => void) => {
    let set = listeners.get(id);
    if (!set) listeners.set(id, set = new Set());
    set.add(cb);
    return () => { set!.delete(cb); };
  }, [id]);
  const pic = useSyncExternalStore(subscribe, () => pictures.get(id));
  const fits = !!pic && pic.content === content && pic.w === w && pic.h === h;

  useEffect(() => {
    if (!far || fits || !area.current) return;
    return want({ id, area: area.current, content, w, h });
  }, [far, fits, id, area, content, w, h]);

  const shown = far && fits;
  // - hiding or showing the markdown makes the browser move the scroll offset to keep its anchor in view:
  //   the offset the picture was made at, or the one the area was scrolled to while it showed it, is put
  //   back before the frame is drawn
  useLayoutEffect(() => {
    const el = area.current;
    const top = fits ? pic!.top : scrolledTo.get(id);
    scrolledTo.delete(id);
    if (el && top !== undefined && Math.abs(el.scrollTop - top) > 1) el.scrollTop = top;
  }, [shown]); // - fits, pic and id are read as they are when it changes

  return shown ? pic!.url : null;
}

/** - the scroll area's class and style while it shows `picture` */
export function pictureProps(picture: string | null): { className: string; style: CSSProperties } {
  return picture
    ? { className: ' skena-pictured', style: { backgroundImage: `url("${picture}")`, backgroundSize: '100% 100%', backgroundRepeat: 'no-repeat' } }
    : { className: '', style: {} };
}
