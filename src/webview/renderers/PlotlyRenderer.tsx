// - renders a plotly figure (JSON string) into a cell; lazy-loads plotly.js on first mount.
// - `nowheel nodrag` isolate chart interaction from canvas pan/drag (same as Monaco nodes).

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { loadPlotly } from './plotlyLoader';

export interface PlotlyFigure { data: unknown[]; layout?: { height?: unknown } & Record<string, unknown> }

/** - a figure from its JSON; it needs a data array to count as one */
export function parsePlotlyFigure(json: string): PlotlyFigure | null {
  try {
    const o = JSON.parse(json);
    if (!o || typeof o !== 'object' || !Array.isArray(o.data)) return null;
    return o as PlotlyFigure;
  } catch { return null; }
}

/**
 * - from its JSON, or from a figure the caller parsed already (CellNode reads its layout too). `onFailed`
 *   hears whether it shows an error (plotly did not load, the figure is invalid) in place of the chart
 */
export function PlotlyRenderer({ json, figure, onFailed }: ({ json: string; figure?: undefined } | { json?: undefined; figure: PlotlyFigure | null }) & { onFailed?: (failed: boolean) => void }): JSX.Element {
  const elRef = useRef<HTMLDivElement>(null);
  const [error, setError]     = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const fig = useMemo(() => (json === undefined ? figure : parsePlotlyFigure(json)), [json, figure]);

  useEffect(() => {
    if (!fig) { setError('invalid figure JSON'); setLoading(false); return; }
    // - fig is valid → clear any stale error and re-enter the loading state before (re)plotting,
    //   otherwise a transient invalid json would leave `error` set forever
    setError(null);
    setLoading(true);
    let cancelled = false;
    let plotly: { purge: (el: HTMLElement) => void } | null = null;
    const el = elRef.current;
    loadPlotly()
      .then(P => {
        if (cancelled || !el) return;
        plotly = P;
        // - a copy: plotly keeps the layout it is given and its resize deletes `height` from it, and the
        //   caller's figure is memoized (CellNode reads that height on every render)
        P.newPlot(el, fig.data, { ...(fig.layout ?? {}) }, { responsive: true, displaylogo: false });
        setLoading(false);
      })
      .catch((e: unknown) => { if (!cancelled) { setError(e instanceof Error ? e.message : String(e)); setLoading(false); } });
    return () => {
      cancelled = true;
      if (plotly && el) plotly.purge(el);
    };
  }, [fig]);

  const failed = error !== null;
  useEffect(() => { onFailed?.(failed); }, [failed, onFailed]);

  // - keep the chart sized to the (resizable) node
  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const w = window as unknown as { Plotly?: { Plots: { resize: (e: HTMLElement) => void } } };
      if (w.Plotly) w.Plotly.Plots.resize(el);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // - error/loading are overlays, never an early return: the plot div must stay mounted so elRef
  //   remains valid and the effect can re-plot once a later valid json arrives
  return (
    <div className={`skena-plotly${failed ? ' skena-plotly--failed' : ''} nowheel nodrag`} style={{ width: '100%', height: '100%', position: 'relative' }}>
      {error && (
        <div className="skena-error" style={{ position: 'absolute', inset: 0, padding: 8, fontSize: 11, background: 'var(--vscode-editor-background)' }}>
          Plotly: {error}
        </div>
      )}
      {loading && !error && (
        <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', opacity: 0.5, fontSize: 11 }}>
          loading plotly…
        </div>
      )}
      <div ref={elRef} style={{ width: '100%', height: '100%' }} />
    </div>
  );
}
