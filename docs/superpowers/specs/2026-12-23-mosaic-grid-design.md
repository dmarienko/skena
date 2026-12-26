# Mosaic grid layout (test build) — design

Date: 2026-12-23. Branch: `feature/mosaic-grid` (from `feature/jump-history`). Status: approved section by
section in the 2026-12-21..23 brainstorm; this build is a test of the idea, switched on per canvas.

## Goal

Working in skena feels heavy: nodes and outputs land in odd places and get pushed after edits, sizes vary
freely so nothing lines up, nodes are resized by hand, and hjkl goes to unexpected nodes. A canvas with the
mosaic flag on puts every node on a grid of fixed cells, with sizes that are whole numbers of cells, and one
placement rule for code cells and their outputs.

Decided by the user (pages drawn during the brainstorm):

| Decision | Choice | Page |
|---|---|---|
| Cell | 85 characters × 12 lines: 766 × 216 px | https://claude.ai/artifact/4z8FqY4G7StN5EiktqP2jY |
| Gap between cells | 24 px (pitch 790 × 240 px) | — |
| Height | fits content in whole rows, scrolls past the cap | — |
| Width | outputs 1–3 columns fitted to content; everything else 1 column unless widened by hand | — |
| Placement | A, row bands: an output beside its cell, the next node under the taller of the two | https://claude.ai/artifact/JiwDxduTZkbShRuiV8DjTA, https://claude.ai/artifact/Cnr3qKL1gXkQ8vCTgWaLUz |
| Columns side by side | fixed x per column for the whole section | — |
| Switching on | a per-canvas flag; turning it on converts the canvas once | — |

## 1. Grid and sizes

Only on a canvas whose metadata has `layout: "mosaic"`.

- Cell 766 × 216 px, 24 px between cells, so cell corners every 790 px across and 240 px down from (0, 0).
  The numbers live in one constant in `src/shared/constants.ts`, next to `GRID`.
- Every node's x and y is a cell corner. Its width is n columns (n × 766 + (n − 1) × 24) and its height
  m rows (m × 216 + (m − 1) × 24).
- Code cell: 1 column. Rows = the fewest that hold the height the cell reports through `skena:codeHeight`
  (CodeNode.tsx): 1 row holds 9 lines, 2 rows 23, 3 rows 36, 4 rows 49, 5 rows 63 (18 px lines, 39 px of
  header and status bar). Past 5 rows the editor scrolls.
- Output cell: 1–3 columns and 1–5 rows, the fewest that hold its rendered content at zoom 1. The webview
  measures the content (new: an output cell reports its content size, as a code cell reports its height).
  Past the caps the content scrolls.
- Note (text node): 1 column; rows fit its rendered markdown, 1–5, then it scrolls (new: a note reports its
  content height).
- File and knowledge nodes: 1 column; rows fit content like a note. Link, node reference and portal nodes:
  1 × 1.
- Resizing by hand snaps to whole columns and rows. A node resized by hand is marked in the file
  (`handSized: true`) and auto-fit leaves its size alone from then on.
- Sections: every section starts on a row line (a multiple of 240 px); a folded section takes one row;
  the section fit (`applyLaneFit`) moves sections by whole rows only.

## 2. Placement (rule A, fixed column x)

- Columns are those of `deriveColumns` (layoutEngine.ts): every node of the section at the same x, outputs
  excluded.
- Each column has one x for the whole section. Its width = the widest member (columns) + the widest output
  of its code cells (columns, 0 when it has none). The next column starts right of it. When a column's width
  changes (a wider output, a widened node), every column to its right moves sideways by the difference.
- Down a column, members are stacked in their current order, top to bottom:
  - the first member keeps its row, except a fork column (below);
  - a code cell's output sits right of the column's widest member, on the cell's row;
  - the next member starts at the row under the taller of the cell and its output; after a member with no
    output, under that member.
- A fork column: a column whose first member has an edge from a code cell in another column (`Alt+X l` / `h`,
  today's `keepRow` edges). Its first member stays on that cell's row and follows it when it moves.
- A column in a free cell of another column's outputs (decided by the user 2026-12-26): a column that starts
  on the first output column of a column whose outputs were there before the change shares those output
  columns. Its members keep their rows by rule A; those outputs go on their cell's row where it is free, else
  on the first row below where they fit (so an output can start lower than its cell); the next column starts
  past both. A first output or a wider output is not shared: the columns right of it move right, as before.
- When a column changes, it is re-stacked:
  - add a node (`o`, `Alt+X j`, Ctrl+Shift+J, the add menu): it goes right under the node it was added after;
    the column below moves down;
  - add right (Ctrl+Shift+L, `Alt+X l`): into the cell right of the node's column on its row when no node is
    on it; when an output is on it, a new column past the outputs;
  - an output appears, grows or shrinks by a row; a code cell or note gains or loses a row while typing; a
    hand resize: the members below move by the difference;
  - delete a node or an output (including `xx` and a silent re-run): the column below moves up;
  - drag: the drop snaps to a cell. A drop on a column's member x inserts the node there at the drop row; a
    drop on a column's output starts a new column right after its outputs; a drop on a free cell of a
    column's first output column puts the node there; a drop right of the last column starts a new column
    there;
    the section the node was dragged out of is laid out again, so its first column stays at x 0;
  - Shift+j / Shift+k on a pinned node: it swaps places with the member below / above it in its column.
    Shift+h / Shift+l: it moves to the column on the left / right, at its row (Shift+l: the cell add right takes);
  - MCP tools: `canvas_add_node`, `canvas_update_node` and `canvas_layout` take x / y as a drop at that point
    and width / height as a hand size, rounded up to whole cells; the host and the MCP server run the same
    code as the webview.
- Sections grow and shrink with their content; the sections below move by whole rows.

## 3. Turning it on, converting, turning it off

- The command "Skena: Mosaic layout for this canvas" sets or clears `layout: "mosaic"` in the canvas
  metadata. The file carries the flag, so the webview, the host and the MCP server all see it.
- Turning it on converts the canvas once, as one undo step, section by section:
  1. columns as `deriveColumns` finds them, left to right in today's order;
  2. sizes: a code cell's rows from its line count; every other node the fewest rows and columns that hold
     its current px size (caps as in section 1); auto-fit then corrects rows to the drawn content. A node
     marked `handSized` (from an earlier time the mosaic was on) keeps its size in whole cells, without caps;
  3. each column's x: the previous column's x plus its width (section 2);
  4. rows by rule A; a fork column starts on its parent cell's row; any other column starts level with the
     already placed node whose y today is the nearest at or above its own first member (0 when none);
  5. sections laid out top to bottom on row lines.
- Turning it on also sets `sectionSpacing: "mosaic"` in the metadata. Turning it off clears `layout` only:
  sections keep the mosaic spacing (rows of 240 px), so nothing moves, and nodes are placed by today's engine
  from then on (decided by the user 2026-12-23, over refitting the sections with today's rules). There is no
  conversion back; undo right after turning it on restores the old layout and clears both fields.
- The webview owns both fields, as it owns the sections: a save writes them as the webview sent them.
- A canvas without the flag is not touched by any of this.

## 4. Code

- New `src/shared/mosaicLayout.ts`: the cell constants' use, size rounding, the conversion, the re-stack of a
  column, the column x's of a section, drop handling. Pure functions over node arrays, no DOM, as
  `layoutEngine.ts` is, so the webview, the host and the MCP server share it.
- The engine entry points dispatch on the flag: the webview's `runEngine` (CanvasView.tsx), the host's
  `layoutAround` callers (editor-provider.ts), the MCP's `applyEngine` (mcp/server.ts).
- Webview, flag on only: the code cell height report becomes rows; output and note cells report their
  content size; resize handles snap to cells; new nodes get mosaic sizes.
- Unchanged: the rail and folding controls, hjkl and jump labels, the looking glass, runs and kernels, the
  chat.

## 5. Tests

- Unit tests for `mosaicLayout.ts` (tests/mosaic-layout.mjs): size rounding; stacking under rule A; column
  x's and the sideways move when a width changes; fork columns following their parent; insert, grow,
  shrink and delete; drops; conversion of a small canvas.
- Conversion of the factors copy (scratch fe-proj.canvas, Dec 4): no two nodes overlap, every node on a cell
  corner, every size a whole number of cells, every output's y equal to its code cell's y.
- Harness (headless webview): a converted copy drawn and screenshotted; a run output that grows by a row
  moves the column below by one row.
- Then a VSIX for the user to try on a copy of a real canvas.

## Open points (evidence + question, to settle from the test)

- 5 rows as the cap for code cells and notes is my assumption; the user set the cap only for outputs.
- Link, node reference and portal nodes at 1 × 1 cells are large for their content.
- A folded section taking one row (240 px) is more than today's 100 px band; a folded LAST section is still drawn 100 px (`deriveLanes` uses its own pad).
- Edges from a node's bottom to another column's top (today's "hanging" nodes that move down with a node) do not move anything on a mosaic canvas.
- Every section's first column is at x 0 (decided by the user 2026-12-23): an emptied first column closes up.
