import { useEffect, type RefObject } from 'react';

// - set on <html> by CanvasView while the open canvas has the mosaic layout: only then is anything measured
export const MOSAIC_ATTR = 'data-skena-mosaic';

// - content too wide for these scrolls inside them (.skena-cell-html: overflow-x auto, .skena-markdown pre:
//   overflow auto), so it never reaches the scroller's scroll width
const INNER_SCROLLERS = 'pre, table, .skena-cell-html';

/** - `fixed`: content that fills whatever box it gets (a chart, a frame), so it has no size to report */
export type ContentSizeDetail = { id: string; width: number; height: number; fixed?: false } | { id: string; fixed: true };

/**
 * What a node's content needs, in canvas px at zoom 1: sent as `skena:contentSize` (ContentSizeDetail) after
 * every render of new content and whenever the content's box changes (an image, a chart or math that lays out
 * late). Only on a mosaic canvas (MOSAIC_ATTR). width = the node's width plus the widest overflow, the
 * scroller's own or one that scrolls inside the content; height = the extent of the scroller's children; both
 * plus what the node puts around the content. An image alone reports its natural size, its height scaled down
 * to the box's content width when it is wider. `key` re-reads after the content itself changes; null while
 * there is nothing to report (a file still loading).
 */
export function useContentSizeReport(id: string, scrollerRef: RefObject<HTMLElement | null>, key: unknown, fixed = false): void {
  useEffect(() => {
    const scroller = scrollerRef.current;
    const box = scroller?.closest('.react-flow__node') as HTMLElement | null;
    const parts = scroller ? Array.from(scroller.children) as HTMLElement[] : [];
    if (key === null || !scroller || !box || parts.length === 0) return;
    const img = parts.length === 1 && parts[0] instanceof HTMLImageElement ? parts[0] : null;
    let raf = 0;
    const dispatch = (detail: ContentSizeDetail): void => { window.dispatchEvent(new CustomEvent('skena:contentSize', { detail })); };
    const send = () => {
      if (!document.documentElement.hasAttribute(MOSAIC_ATTR)) return;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        // - a scroller with display: none (a file node far out) or content taken out of the page (a note
        //   opened for editing) measures 0, which would read as a one-row node
        if (!parts[0].isConnected || scroller.clientHeight === 0) return;
        if (fixed) { dispatch({ id, fixed: true }); return; }
        const cs = getComputedStyle(scroller);
        // - the node's padding grows by the band extra on each side as the canvas zooms out (bandInsetPadding);
        //   the scroller's right padding gives it back only up to its zoom-1 width (bandHeldScroller), and once
        //   that is used up the content is narrower than at zoom 1 and lays out taller
        const extra = parseFloat(cs.getPropertyValue('--skena-band-extra')) || 0;
        const padR = parseFloat(cs.paddingRight);
        if (extra > 0 && padR === 0) return;
        const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
        const chromeH = box.offsetHeight - scroller.clientHeight - 2 * extra;
        if (img) {
          if (!img.naturalWidth) return;
          const contentW = scroller.clientWidth - parseFloat(cs.paddingLeft) - padR;
          const h = img.naturalWidth > contentW ? img.naturalHeight * contentW / img.naturalWidth : img.naturalHeight;
          dispatch({ id, width: img.naturalWidth + box.offsetWidth - contentW, height: h + padY + chromeH });
          return;
        }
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
    send();
    return () => { ro.disconnect(); img?.removeEventListener('load', send); cancelAnimationFrame(raf); };
  }, [id, scrollerRef, key, fixed]);
}
