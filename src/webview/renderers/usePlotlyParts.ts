/**
 * Draws an interactive chart into every plotly placeholder (plotlyParts.ts) of the html shown under `ref`,
 * and again when that html changes. React sets the html once per string, so the charts it holds stay
 * until the next output replaces it.
 */
import { useEffect, type RefObject } from 'react';
import { loadPlotly } from './plotlyLoader';
import { PLOTLY_PART_CLASS, plotlyPartFigure, plotlyPartHeight } from '../../shared/plotlyParts';

type Plotly = Awaited<ReturnType<typeof loadPlotly>>;
interface Figure { data: unknown[]; layout?: { height?: unknown } & Record<string, unknown> }

function figureOf(el: HTMLElement): Figure | null {
  try {
    const fig = JSON.parse(plotlyPartFigure(el.dataset.figure) ?? '') as Figure;
    return fig && Array.isArray(fig.data) ? fig : null;
  } catch { return null; }
}

export function usePlotlyParts(ref: RefObject<HTMLElement>, html: string): void {
  useEffect(() => {
    const root = ref.current;
    if (!root || !html.includes(PLOTLY_PART_CLASS)) return;
    const els = Array.from(root.querySelectorAll<HTMLElement>(`.${PLOTLY_PART_CLASS}`));
    const figs = els.map(figureOf);
    // - the placeholders as they were before this run sized them: an error line takes that, and so does the
    //   next run (React runs an effect twice in development, on the same placeholders)
    const styles = els.map(el => el.getAttribute('style'));
    const unsize = () => els.forEach((el, k) => { const s = styles[k]; if (s === null) el.removeAttribute('style'); else el.setAttribute('style', s); });
    // - each placeholder takes its chart's height before plotly loads, so the output measures its full
    //   height from the first frame (contentSize.ts)
    els.forEach((el, k) => {
      const fig = figs[k];
      if (fig) Object.assign(el.style, { width: '100%', height: `${plotlyPartHeight(fig.layout)}px`, margin: '6px 0' });
      else el.textContent = 'Plotly: invalid figure JSON';
    });
    let cancelled = false;
    let plotly: Plotly | null = null;
    // - keep each chart sized to the (resizable) cell
    const ro = new ResizeObserver(entries => { for (const e of entries) plotly?.Plots.resize(e.target as HTMLElement); });
    loadPlotly()
      .then(P => {
        if (cancelled) return;
        plotly = P;
        els.forEach((el, k) => {
          const fig = figs[k];
          if (!fig) return;
          void P.newPlot(el, fig.data, fig.layout ?? {}, { responsive: true, displaylogo: false });
          ro.observe(el);
        });
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        unsize();
        for (const el of els) el.textContent = `Plotly: ${e instanceof Error ? e.message : String(e)}`;
      });
    return () => {
      cancelled = true;
      ro.disconnect();
      if (plotly) for (const el of els) plotly.purge(el);
      unsize();
    };
  }, [ref, html]);
}
