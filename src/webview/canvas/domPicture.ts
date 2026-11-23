/**
 * A picture of a piece of the page as it is drawn: the element's DOM put in an SVG foreignObject with the
 * page's CSS, and the SVG drawn on a canvas at a given scale. Used for the far-out pictures of text and
 * knowledge nodes (nodes/nodePictures.ts) and the node pictures of the looking glass (nodeSnapshots.ts).
 *
 * Left out: fonts (the page's are megabytes of data urls), so text is drawn in a fallback font; images not
 * from a data: url (an SVG image loads nothing), drawn as grey boxes of their size; the content of iframes
 * and canvases, which do not serialise.
 */

let pageCss: string | null = null;

/** - the CSS is read again on the next picture (another markdown theme can bring stylesheets) */
export function forgetPageCss(): void {
  pageCss = null;
}

// - in an SVG image the root is the <svg>, and there is no <html> or <body>: rules written for them are
//   pointed at the two elements that stand in for them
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

export interface PictureOptions {
  /** - the picture's size in CSS px of the element as laid out (not as scaled by the canvas zoom) */
  width: number;
  height: number;
  /** - pixels of picture per CSS px */
  scale: number;
  /** - what shows where the element draws nothing */
  background: string;
  /** - the element's content scrolled by this much: the copy is laid out whole and moved up by it */
  scrollTop?: number;
  /** - changes to the copy's own style (a scroll area laid out whole, a node without its transform) */
  style?: Record<string, string>;
  /** - classes taken off the copy */
  dropClasses?: string[];
  /** - any other change to the copy before it is drawn */
  adjust?: (copy: HTMLElement) => void;
}

/** - `el` as it is drawn, on a canvas `width * scale` by `height * scale` px; null when it cannot be drawn */
export async function pictureCanvas(el: HTMLElement, o: PictureOptions): Promise<HTMLCanvasElement | null> {
  const { width: w, height: h } = o;
  if (w <= 0 || h <= 0) return null;
  // - <html> and <body> by their stand-ins, keeping their own styles; every element between them and `el`
  //   by an empty one with its classes, so rules that start above `el` still match
  const chain: HTMLElement[] = [];
  for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) chain.unshift(e);
  const open = standIn(document.documentElement, '', ROOT)
    + standIn(document.body, `width:${w}px;height:${h}px;margin:0;padding:0;overflow:hidden;background:${o.background};`, BODY)
    + chain.map(e => standIn(e, 'all:unset;display:block;')).join('');
  const close = '</div>'.repeat(chain.length + 2);

  const clone = el.cloneNode(true) as HTMLElement;
  Object.assign(clone.style, o.style ?? {});
  for (const c of o.dropClasses ?? []) clone.classList.remove(c);
  o.adjust?.(clone);
  // - an image from anywhere but a data: url would not load in the SVG: its box stays, filled grey
  const live = el.querySelectorAll('img');
  const k = el.getBoundingClientRect().width / w || 1;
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
    + `${open}<div style="margin-top:${-(o.scrollTop ?? 0)}px">${inner}</div>${close}</div></foreignObject></svg>`;

  const img = new Image();
  // - a data: url, not a blob: one; drawn from a blob url the canvas could be marked cross-origin
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  try { await img.decode(); } catch { return null; }
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * o.scale));
  canvas.height = Math.max(1, Math.round(h * o.scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas;
}
