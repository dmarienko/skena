/**
 * Shared constants — colors, defaults, node geometry.
 * Used in both extension host and webview.
 */

export const CANVAS_COLORS: Record<string, string> = {
  '1': '#fb464c',
  '2': '#e9973f',
  '3': '#e0de71',
  '4': '#44cf6e',
  '5': '#53dfdd',
  '6': '#a882ff',
};

/**
 * Canvas snap grid — the single step shared by the webview (drag/resize snap) and the host MCP
 * tools (agent-created / moved / resized nodes),
 * so every node lands on the same grid regardless of who moved it. Tweak GRID and it all follows.
 * (`snapGrid()` lives in ./grid.ts and reads this value.)
 */
export const GRID = 100;
// - the mosaic grid of a canvas whose metadata has `layout: "mosaic"` (spec 2026-12-23-mosaic-grid-design.md):
//   one cell holds 85 characters × 12 lines of the 14 px editor font; cell corners are 790 px across, 240 px down
export const MOSAIC = { cellW: 766, cellH: 216, gap: 24 } as const;

// - zoom at which node text matches the VS Code editor font size: code cells render their text with
//   --vscode-editor-font-size, so at 1 a canvas cell reads exactly like the editor it came from
export const READABLE_ZOOM = 1;

// - the user wants focus and viewport moves instant, not animated: every rfRef.setViewport call
//   that used to ease in over 120-350ms now jumps straight there
export const CAMERA_MS = 0;

/**
 * Node geometry — the single source of truth for how big NEW nodes are created.
 * Every creation path (context menu, directional-add, edge-drop, vim `o`, host add-node,
 * and the kernel/link/portal/file widgets) reads from here. Tune these to change sizes
 * everywhere at once. New-node spawn positions are derived from these (w/2, h/2), so a
 * width change keeps nodes centred. The snap GRID step (below) is the one other knob.
 */
export const NODE_SIZE = {
  text:   { w: 700, h: 300 },
  code:   { w: 700, h: 100 },   // - an empty cell: one grid row, what codeCellHeight gives it
  link:   { w: 300, h: 100 },
  portal: { w: 200, h: 200 },
  kernel: { w: 140, h: 160 },
  file:   { w: 700, h: 700 },
  knowledge: { w: 700, h: 300 },
} as const;

// - bigger, deliberate size for a brand-new node created by directional-add (Alt+X /
//   Ctrl+Shift+hjkl) or by dropping an edge on empty canvas; `gap` = spawn distance from source.
export const NEW_NODE = { w: 700, h: 300, gap: 100 } as const;

// - a section (except the last) is never shorter than this: room for two default nodes and two gaps
export const SECTION_MIN_H    = 2 * NODE_SIZE.text.h + 2 * GRID;
// - a folded section's range; keep it a GRID multiple ≥ GRID: targets are snapped up to GRID anyway
export const SECTION_FOLDED_H = GRID;

// - generic fallback (kept for back-compat; equals the text-node size)
export const DEFAULT_NODE_WIDTH  = NODE_SIZE.text.w;
export const DEFAULT_NODE_HEIGHT = NODE_SIZE.text.h;

/**
 * File size thresholds for webview preview.
 *   ≤ MAX_FILE_FULL_BYTES    → sent in full
 *   > MAX_FILE_FULL_BYTES    → first MAX_FILE_PREVIEW_BYTES sent; truncated=true in response
 * Notebooks use a separate lower limit (they are pre-parsed JSON, not raw source).
 */
export const MAX_FILE_FULL_BYTES    = 2 * 1024 * 1024;  // - 2 MB: render completely
export const MAX_FILE_PREVIEW_BYTES = 200 * 1024;       // - 200 KB shown for oversized files
export const MAX_NOTEBOOK_BYTES     = 10 * 1024 * 1024; // - 10 MB parsed notebook output

/** @deprecated kept for any external callers; equals MAX_FILE_FULL_BYTES */
export const MAX_FILE_SIZE_BYTES = MAX_FILE_FULL_BYTES;

/** - vault URI prefix */
export const VAULT_SCHEME = 'vault://';

/** - special vault name for Notion pages */
export const NOTION_VAULT_NAME = 'notion';

/** - debounce delay for canvas auto-save (ms) */
export const AUTO_SAVE_DELAY_MS = 500;

/** - status badge colors for strategy statuses */
export const STATUS_COLORS: Record<string, string> = {
  idea:      '#6b7280',
  research:  '#3b82f6',
  backtest:  '#f59e0b',
  paper:     '#8b5cf6',
  live:      '#10b981',
  paused:    '#f97316',
  dead:      '#ef4444',
};

/** - score indicator colors */
export const SCORE_COLORS: Record<string, string> = {
  bad:         '#ef4444',
  'not-sure':  '#6b7280',
  interesting: '#f59e0b',
  promising:   '#3b82f6',
  perfect:     '#10b981',
};

/** - file type → icon (codicon names) */
export const FILE_TYPE_ICONS: Record<string, string> = {
  markdown: 'markdown',
  notebook: 'notebook',
  python:   'symbol-file',
  yaml:     'settings-gear',
  image:    'file-media',
  video:    'device-camera-video',
  audio:    'unmute',
  notion:   'book',
  unknown:  'file',
};

/** - file type → header accent color (used as low-opacity tint in NodeHeader) */
export const FILE_TYPE_COLORS: Record<string, string> = {
  markdown: '#4b9ef5',  //  — documents / notes
  notebook: '#f59e0b',  //  — Jupyter notebooks
  python:   '#3fb950',  //  — Python source
  yaml:     '#a78bfa',  //  — config / data
  image:    '#727df4',  //  — visual assets
  video:    '#e5707a',  //  — video
  audio:    '#d9a23f',  //  — audio
  notion:   '#e2e8f0',  //  — Notion pages
  unknown:  '#6b7280',  //  — unrecognised files
};

// - layout engine (spec 2026-09-08-layout-engine-design.md §1): the box sizes are grid multiples.
//   A code cell is the exception: it steps by CODE_H_STEP (half a grid) so one more line that no
//   longer fits adds 50px, not a whole 100px row. A code cell sized from its text is never shorter
//   than CODE_MIN_H, one grid row, which holds up to three lines.
export const CODE_MIN_H       = NODE_SIZE.code.h;
export const CODE_MAX_H       = 900;
export const CODE_H_STEP      = 50;
export const OUTPUT_MIN_W     = 600;
export const OUTPUT_MAX_W     = 1400;
export const OUTPUT_MAX_H     = 900;
export const OUTPUT_DEFAULT_H = 300;

/**
 * Estimating what a code cell's text needs, in px, for a caller with no editor to measure: the
 * MCP server (`estimateCodeNeedPx` in ./layoutEngine.ts). The webview measures the real thing
 * (`CodeNode.reportHeight`, `box.offsetHeight - dom.offsetHeight`) and that replaces the estimate
 * on the user's first edit, so the 50px CODE_H_STEP only has to absorb the error.
 *   line   = Monaco's `lineHeight`, Math.round(fontSize * 1.3) off the VS Code editor font size.
 *            18 assumes the default `editor.fontSize` 14. The MCP process cannot read that setting,
 *            so at 16 the real line is 21px and a cell opens about two 50px steps short until the
 *            first edit measures it.
 *   chrome = what the cell puts around the editor box, from CodeNode's own styles:
 *            6   header padding, '3px 40px 3px 14px'
 *            1   header borderBottom
 *            17  header content box — the header is a fixed 24px, border-box
 *            14  vim status bar, a fixed 14px
 *            = 38, taken to 39 as a small margin. The node border is not in it: `.skena-node` is
 *            content-box, so it sits outside the height reportHeight measures, and its width is
 *            zoom-dependent anyway (zoomInvariantWidth(1.5) is 1.5 * BORDER_WIDTH_SCALE
 *            1.8 = 2.7 at zoom 1, more zoomed out). Monaco's `padding` option is
 *            { top: 0, bottom: 0 } and adds nothing.
 */
export const CODE_LINE_H_ESTIMATE = 18;
export const CODE_CHROME_ESTIMATE = 39;

/**
 * Estimating what a text note's markdown needs, in px, for a caller with nothing rendered to measure:
 * the chat's note (`estimateNoteNeedPx` in ./layoutEngine.ts). The note is NODE_SIZE.text.w wide.
 *   line    = the `factors` markdown theme: 13px text at line-height 1.65 = 21.5px. The default theme
 *             (12px at VS Code's markdown preview line-height, 1.6 unless set) is a little tighter.
 *   chars   = characters per rendered line: 700 minus 20px of padding, at about 7.5px a character.
 *   math    = lines one display-math block takes, whatever its source spans.
 *   chrome  = the note's padding above and below the text, 6 + 6 (TextNode's ScrollableContent).
 */
export const NOTE_LINE_H_ESTIMATE         = 22;
export const NOTE_CHARS_PER_LINE_ESTIMATE = 90;
export const NOTE_MATH_LINES_ESTIMATE     = 3;
export const NOTE_CHROME_ESTIMATE         = 12;
