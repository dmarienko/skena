import { useEffect, type RefObject } from 'react';

/**
 * What a node's content needs, in canvas px at zoom 1: sent as `skena:contentSize` { id, width, height }
 * after every render of new content and whenever the content's box changes (an image, a chart or math that
 * lays out late). CanvasView acts on it only on a mosaic canvas. width = the scroller's scroll width (wider
 * content overflows it); height = the content's own height; both plus what the node puts around the content.
 * `key` re-reads after the content itself changes; null while there is nothing to report (a file still loading).
 */
export function useContentSizeReport(id: string, scrollerRef: RefObject<HTMLElement | null>, key: unknown): void {
  useEffect(() => {
    const scroller = scrollerRef.current;
    const box = scroller?.closest('.react-flow__node') as HTMLElement | null;
    const content = scroller?.firstElementChild as HTMLElement | null;
    if (key === null || !scroller || !box || !content) return;
    let raf = 0;
    const send = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        // - a scroller with display: none (a file node far out) or content taken out of the page (a note
        //   opened for editing) measures 0, which would read as a one-row node
        if (!content.isConnected || scroller.clientHeight === 0) return;
        const cs = getComputedStyle(scroller);
        const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
        const chromeW = box.offsetWidth - scroller.clientWidth;
        const chromeH = box.offsetHeight - scroller.clientHeight;
        window.dispatchEvent(new CustomEvent('skena:contentSize', {
          detail: { id, width: scroller.scrollWidth + chromeW, height: content.offsetHeight + padY + chromeH },
        }));
      });
    };
    const ro = new ResizeObserver(send);
    ro.observe(content);
    send();
    return () => { ro.disconnect(); cancelAnimationFrame(raf); };
  }, [id, scrollerRef, key]);
}
