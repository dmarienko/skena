// - pure sizes for the docked chat console; no DOM
export const INPUT_LINE_H          = 20;
export const INPUT_MAX_LINES       = 8;
export const DEFAULT_CONSOLE_WIDTH = 900;
export const MIN_CONSOLE_W         = 420;
// - free space kept between the console and each side of the window
export const SIDE_GUTTER           = 16;

export function inputHeight(lines: number): number {
  const n = Math.min(INPUT_MAX_LINES, Math.max(1, Math.round(lines)));
  return n * INPUT_LINE_H;
}

export function clampConsoleWidth(width: number, viewportW: number): number {
  const max = Math.max(0, viewportW - 2 * SIDE_GUTTER);
  return Math.round(Math.min(max, Math.max(MIN_CONSOLE_W, width)));
}

// - the console is centred, so moving one edge by dx moves the other edge by dx as well
export function dragWidth(startW: number, dx: number, edge: 'left' | 'right'): number {
  return startW + (edge === 'right' ? 2 * dx : -2 * dx);
}

// - the conversation panel's height once its top edge is dragged (until then it fits its content, up to 60vh)
export const MIN_CONSOLE_H     = 100;
// - window height kept free of the conversation: the input bar at its 8 lines, plus a margin above
export const CONSOLE_H_RESERVE = 240;

export function clampConsoleHeight(height: number, viewportH: number): number {
  return Math.round(Math.max(MIN_CONSOLE_H, Math.min(viewportH - CONSOLE_H_RESERVE, height)));
}

// - the panel sits on the input bar, so its top edge moves and its bottom stays: up (dy < 0) is taller
export function dragHeight(startH: number, dy: number): number {
  return startH - dy;
}

// - share of the pane height kept for the focused node when the console is taller than the rest
export const MIN_FOCUS_AREA_SHARE = 0.25;

// - the bottom edge, in pane pixels, of the area a focused node lands in: the console's top
export function focusAreaBottom(paneH: number, consoleTop: number): number {
  return Math.min(paneH, Math.max(consoleTop, paneH * MIN_FOCUS_AREA_SHARE));
}
