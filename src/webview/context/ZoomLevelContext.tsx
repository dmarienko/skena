/**
 * ZoomLevelContext — single source of truth for the canvas zoom level.
 *
 * One store subscription lives here (inside CanvasViewInner, which is inside
 * ReactFlowProvider). All node components read from this context instead of
 * each registering their own viewport listener.
 *
 * Without this, N file-nodes each called useOnViewportChange → N listeners
 * firing on every pan frame → N setState calls → N re-renders per frame even
 * though the discrete zoom level (minimal/overview/reading/detail) never
 * changes during a pan.
 */

import React, { createContext, useContext, useEffect } from 'react';
import { useStore } from '@xyflow/react';
import { ZoomLevel, zoomToLevel } from '../../shared/types';

const ZoomLevelContext = createContext<ZoomLevel>('reading');

export function useZoomLevel(): ZoomLevel {
  return useContext(ZoomLevelContext);
}

interface Props {
  children: React.ReactNode;
}

/** - must be rendered inside a ReactFlowProvider */
export function ZoomLevelProvider({ children }: Props): JSX.Element {
  // - the selector runs on every viewport change, but the provider re-renders only when the level
  //   changes; read from the store, the level is right from the first render, before any move
  const level = useStore(s => zoomToLevel(s.transform[2]));

  // - on <html> as well, for the rules in canvas.css that depend on how far out the canvas is
  useEffect(() => {
    document.documentElement.setAttribute('data-skena-zoom-level', level);
  }, [level]);

  return (
    <ZoomLevelContext.Provider value={level}>
      {children}
    </ZoomLevelContext.Provider>
  );
}
