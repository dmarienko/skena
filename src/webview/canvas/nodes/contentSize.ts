import { useEffect, type RefObject } from 'react';

// - set on <html> by CanvasView while the open canvas has the mosaic layout: only then is anything measured
export const MOSAIC_ATTR = 'data-skena-mosaic';

// - content too wide for these scrolls inside them (.skena-cell-html: overflow-x auto, .skena-markdown pre:
//   overflow auto), so it never reaches the scroller's scroll width
const INNER_SCROLLERS = 'pre, table, .skena-cell-html';

// - the zoom-1 right padding of every scroller measured here (bandHeldScroller(_, 8, _, _) in CellNode,
//   TextNode, KnowledgeNode and FileNode): up to this band extra the content keeps its zoom-1 width
const HELD_RIGHT_PX = 8;

/**
 * - `fixed`: content that fills whatever box it gets (a chart, a frame), so it has no width to report;
 *   `height`, when the content is drawn at a set height (a chart whose layout gives one), the box height it needs
 */
export type ContentSizeDetail =
  | { id: string; width: number; height: number; fixed?: false }
  | { id: string; fixed: true; height?: number };

/**
 * What a node's content needs, in canvas px at zoom 1: sent as `skena:contentSize` (ContentSizeDetail) after
 * every render of new content, whenever the content's box changes (an image, a chart or math that lays out
 * late) and when MOSAIC_ATTR turns on. Only on a mosaic canvas (MOSAIC_ATTR). width = the node's width plus
 * the widest overflow, the scroller's own or one that scrolls inside the content; height = the extent of the
 * scroller's children; both plus what the node puts around the content. An image alone reports its natural
 * size, its height scaled down to the box's zoom-1 content width when it is wider. `key` re-reads after the
 * content itself changes; null while there is nothing to report (a file still loading). `fixed`: true for
 * content that fills its box, or the height in px it is drawn at when it has one.
 */
export function useContentSizeReport(id: string, scrollerRef: RefObject<HTMLElement | null>, key: unknown, fixed: boolean | number = false): void {
  useEffect(() => {
    const scroller = scrollerRef.current;
    const box = scroller?.closest('.react-flow__node') as HTMLElement | null;
    const parts = scroller ? Array.from(scroller.children) as HTMLElement[] : [];
    if (key === null || !scroller || !box || parts.length === 0) return;
    const img = parts.length === 1 && parts[0] instanceof HTMLImageElement ? parts[0] : null;
    let raf = 0;
    // - a measurement skipped while the content was narrower than at zoom 1, taken when the band extra next changes
    let waiting = false;
    const dispatch = (detail: ContentSizeDetail): void => { window.dispatchEvent(new CustomEvent('skena:contentSize', { detail })); };
    const send = () => {
      if (!document.documentElement.hasAttribute(MOSAIC_ATTR)) return;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        // - a scroller with display: none (a file node far out) or content taken out of the page (a note
        //   opened for editing) measures 0, which would read as a one-row node
        if (!parts[0].isConnected || scroller.clientHeight === 0) return;
        if (fixed === true) { dispatch({ id, fixed: true }); return; }
        const cs = getComputedStyle(scroller);
        // - the node's padding grows by the band extra on each side as the canvas zooms out (bandInsetPadding);
        //   the scroller's right padding gives it back only up to HELD_RIGHT_PX (bandHeldScroller), past which
        //   the content is narrower than at zoom 1 by the rest, and lays out taller
        const extra = parseFloat(cs.getPropertyValue('--skena-band-extra')) || 0;
        const narrowedBy = Math.max(0, extra - HELD_RIGHT_PX);
        const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
        const chromeH = box.offsetHeight - scroller.clientHeight - 2 * extra;
        if (fixed !== false) { dispatch({ id, fixed: true, height: fixed + padY + chromeH }); return; }
        if (img) {
          if (!img.naturalWidth) return;
          const contentW = scroller.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) + narrowedBy;
          const h = img.naturalWidth > contentW ? img.naturalHeight * contentW / img.naturalWidth : img.naturalHeight;
          dispatch({ id, width: img.naturalWidth + box.offsetWidth - contentW, height: h + padY + chromeH });
          return;
        }
        waiting = narrowedBy > 0;
        if (waiting) return;
        const kids = Array.from(scroller.children) as HTMLElement[];
        const first = kids[0], last = kids[kids.length - 1];
        let hidden = scroller.scrollWidth - scroller.clientWidth;
        for (const part of kids) {
          for (const el of [part, ...Array.from(part.querySelectorAll(INNER_SCROLLERS))]) {
            hidden = Math.max(hidden, el.scrollWidth - el.clientWidth);
          }
        }
        dispatch({ id, width: box.offsetWidth + hidden, height: last.offsetTop + last.offsetHeight - first.offsetTop + padY + chromeH });
      });
    };
    const ro = new ResizeObserver(send);
    for (const part of parts) ro.observe(part);
    img?.addEventListener('load', send);
    // - useZoomVar rewrites --skena-band-extra in the scroller's inline style; the content's own box does not
    //   change while the extra stays within HELD_RIGHT_PX, so the ResizeObserver alone would never re-measure
    //   a skipped one. MOSAIC_ATTR turning on leaves every box as it was too.
    const root = document.documentElement;
    const mo = new MutationObserver(records => { if (waiting || records.some(r => r.target === root)) send(); });
    mo.observe(scroller, { attributes: true, attributeFilter: ['style'] });
    mo.observe(root, { attributes: true, attributeFilter: [MOSAIC_ATTR] });
    send();
    return () => { ro.disconnect(); mo.disconnect(); img?.removeEventListener('load', send); cancelAnimationFrame(raf); };
  }, [id, scrollerRef, key, fixed]);
}
