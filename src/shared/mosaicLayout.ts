import { MOSAIC, CODE_LINE_H_ESTIMATE, CODE_CHROME_ESTIMATE } from './constants';

/**
 * The mosaic layout of a canvas whose metadata has `layout: "mosaic"` (spec 2026-12-23-mosaic-grid-design.md):
 * every node sits on a cell corner and is a whole number of cells wide and tall. Pure functions over node
 * arrays, shared by the webview, the host and the MCP server.
 */

export const PITCH_X = MOSAIC.cellW + MOSAIC.gap;
export const PITCH_Y = MOSAIC.cellH + MOSAIC.gap;
// - auto-fit caps; a size set by hand has none
export const FIT_MAX_ROWS = 5;
export const OUTPUT_MAX_COLS = 3;

export const isMosaic = (c: { metadata?: { layout?: string } } | undefined): boolean => c?.metadata?.layout === 'mosaic';

export const spanW = (cols: number): number => cols * MOSAIC.cellW + (cols - 1) * MOSAIC.gap;
export const spanH = (rows: number): number => rows * MOSAIC.cellH + (rows - 1) * MOSAIC.gap;

export function colsFor(px: number, max = Infinity): number {
  let n = 1;
  while (n < max && spanW(n) < px) n++;
  return n;
}

export function rowsFor(px: number, max = Infinity): number {
  let n = 1;
  while (n < max && spanH(n) < px) n++;
  return n;
}

export const nearestCols = (px: number): number => Math.max(1, Math.round((px + MOSAIC.gap) / PITCH_X));
export const nearestRows = (px: number): number => Math.max(1, Math.round((px + MOSAIC.gap) / PITCH_Y));

export const colOf = (x: number): number => Math.max(0, Math.round(x / PITCH_X));
export const rowOf = (y: number): number => Math.max(0, Math.round(y / PITCH_Y));

// - `needPx` is what the cell reports through skena:codeHeight: its lines plus header and status bar
export const codeRowsFor = (needPx: number): number => rowsFor(needPx, FIT_MAX_ROWS);

export const estimateCodeRows = (code: string): number =>
  codeRowsFor(code.split('\n').length * CODE_LINE_H_ESTIMATE + CODE_CHROME_ESTIMATE);
