import { useCallback, useEffect, useLayoutEffect, useSyncExternalStore, type CSSProperties, type RefObject } from 'react';
import { useZoomLevel } from '../../hooks/useZoomLevel';
import { timingNote, timingPictureBusy } from '../../timingLog';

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

let pageCss: string | null = null;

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
  pageCss = null;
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

// - in an SVG image the root is the <svg>, and there is no <html> or <body>: rules written for them are
//   pointed at the two elements that stand in for them (see draw)
const ROOT = 'skena-pic-root', BODY = 'skena-pic-body';

function retarget(selector: string): string {
  return selector
    .replace(/:root/g, `.${ROOT}`)
    .replace(/(^|[\s,>+~(])html(?=$|[\s.,:#[>+~)])/g, `$1.${ROOT}`)
    .replace(/(^|[\s,>+~(])body(?=$|[\s.,:#[>+~)])/g, `$1.${BODY}`);
}

function cssOfRules(rules: CSSRuleList): string {
  let css = '';
  for (const r of Array.from(rules)) {
    if (r instanceof CSSFontFaceRule) continue;
    if (r instanceof CSSStyleRule) {
      if (!r.selectorText.includes('monaco')) css += `${retarget(r.selectorText)}{${r.style.cssText}}\n`;
    } else if (r instanceof CSSMediaRule) {
      css += `@media ${r.conditionText}{${cssOfRules(r.cssRules)}}\n`;
    } else if (r instanceof CSSSupportsRule) {
      css += `@supports ${r.conditionText}{${cssOfRules(r.cssRules)}}\n`;
    } else if (!(r instanceof CSSImportRule)) {
      css += r.cssText + '\n';
    }
  }
  return css;
}

/**
 * The page's CSS without its fonts and Monaco's rules, read once. The bundle's own sheet is <link>ed from
 * the resource origin, whose rules cannot be read here: the host puts a readable copy of it in the page
 * (#skena-picture-css, never applied), and that is read in its place. The styles added at run time are
 * read as they are; a sheet from another origin (a markdown.styles url) is left out.
 */
function cssOfPage(): string {
  if (pageCss !== null) return pageCss;
  const copy = document.getElementById('skena-picture-css') !== null;
  let css = '';
  for (const sheet of Array.from(document.styleSheets)) {
    if (copy && sheet.href) continue;
    try { css += cssOfRules(sheet.cssRules); } catch { /* - another origin's sheet */ }
  }
  pageCss = css.replace(/]]>/g, '');
  return pageCss;
}

const attr = (v: string): string => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** - the custom properties set in an element's style attribute (the theme's, the zoom's, the band's) */
function ownVars(e: HTMLElement): string {
  let vars = '';
  for (let i = 0; i < e.style.length; i++) {
    const p = e.style[i];
    if (p.startsWith('--')) vars += `${p}:${e.style.getPropertyValue(p)};`;
  }
  return vars;
}

/** - an opening tag standing in for `e`: its classes (plus `extra`), its data- attributes, its variables */
function standIn(e: HTMLElement, style: string, extra = ''): string {
  let attrs = '';
  for (const a of Array.from(e.attributes)) if (a.name.startsWith('data-')) attrs += ` ${a.name}="${attr(a.value)}"`;
  return `<div class="${attr(`${extra} ${e.getAttribute('class') ?? ''}`.trim())}"${attrs} style="${attr(style + ownVars(e))}">`;
}

/** - the area as it is on screen, as a PNG data url; null when the browser would not draw it */
async function draw(area: HTMLElement, top: number): Promise<string | null> {
  const w = area.clientWidth, h = area.clientHeight;
  if (w === 0 || h === 0) return null;
  const node = area.closest<HTMLElement>('.skena-node');
  const background = node ? getComputedStyle(node).backgroundColor : 'transparent';
  // - <html> and <body> by their stand-ins, keeping their own styles; every element between them and the
  //   area by an empty one with its classes, so rules that start above the area still match
  const chain: HTMLElement[] = [];
  for (let e = area.parentElement; e && e !== document.body; e = e.parentElement) chain.unshift(e);
  const open = standIn(document.documentElement, '', ROOT)
    + standIn(document.body, `width:${w}px;height:${h}px;margin:0;padding:0;overflow:hidden;background:${background};`, BODY)
    + chain.map(e => standIn(e, 'all:unset;display:block;')).join('');
  const close = '</div>'.repeat(chain.length + 2);

  const clone = area.cloneNode(true) as HTMLElement;
  // - laid out whole and moved up by the scroll offset, as the scroll shows it
  Object.assign(clone.style, { height: 'auto', maxHeight: 'none', overflow: 'visible', width: `${w}px`, boxSizing: 'border-box', backgroundImage: 'none' });
  clone.classList.remove('skena-pictured');
  // - an image from anywhere but a data: url would not load in the SVG: its box stays, filled grey
  const live = area.querySelectorAll('img');
  const k = area.getBoundingClientRect().width / w || 1;
  clone.querySelectorAll('img').forEach((img, i) => {
    if (img.src.startsWith('data:')) return;
    const r = live[i]?.getBoundingClientRect();
    img.removeAttribute('src');
    img.removeAttribute('srcset');
    Object.assign(img.style, { display: 'inline-block', width: `${(r?.width ?? 0) / k}px`, height: `${(r?.height ?? 0) / k}px`, background: 'rgba(128,128,128,0.25)' });
  });
  const inner = new XMLSerializer().serializeToString(clone);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><style><![CDATA[${cssOfPage()}]]></style>`
    + `<foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml">`
    + `${open}<div style="margin-top:${-top}px">${inner}</div>${close}</div></foreignObject></svg>`;

  const img = new Image();
  // - a data: url, not a blob: one; drawn from a blob url the canvas could be marked cross-origin
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  try { await img.decode(); } catch { return null; }
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * SCALE));
  canvas.height = Math.max(1, Math.round(h * SCALE));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  try { return canvas.toDataURL('image/png'); } catch { return null; }
}

interface Wanted { id: string; area: HTMLElement; content: unknown; w: number; h: number }

const queue: Wanted[] = [];
// - the latest request per node: a picture made for an older one is thrown away
const wanted = new Map<string, Wanted>();
let working = false;

// - not waiting for idle callbacks: in a VS Code webview they were seen to come once per 2 s timeout, and
//   90 pictures took minutes. Pictures wait for a pause in the user's input instead.
const QUIET_MS = 600;
let lastInput = 0;
for (const type of ['keydown', 'pointerdown', 'wheel']) {
  window.addEventListener(type, () => { lastInput = performance.now(); }, { capture: true, passive: true });
}

function work(): void {
  if (working || queue.length === 0) return;
  working = true;
  setTimeout(async () => {
    // - not right after a key or a click, nor while the camera moves: the picture's task would delay the
    //   step or the frames of the gesture
    const quietFor = performance.now() - lastInput;
    if (quietFor < QUIET_MS || document.documentElement.hasAttribute('data-skena-interacting')) {
      working = false;
      setTimeout(work, Math.max(50, QUIET_MS - quietFor));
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
