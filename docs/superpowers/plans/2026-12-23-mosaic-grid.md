# Mosaic Grid Layout (test build) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A per-canvas `layout: "mosaic"` flag that puts every node on 766 × 216 px cells (24 px apart), sizes nodes in whole cells, and places code cells and their outputs by rule A with one fixed x per column.

**Architecture:** One new pure module, `src/shared/mosaicLayout.ts`, holds the sizes, the re-stack of a section, the slots for new nodes, the keyboard step and the one-time conversion. The existing engine entry points (`layoutSection`, `reflowSection`) hand over to it when the caller passes `mosaic: true`, and every caller reads the flag from the canvas it works on. The lane fit (`sectionLanes.ts`) takes a size setting so mosaic sections sit on row lines. The webview adds the toggle command, the size reports and the mosaic branches of its key and resize handlers.

**Tech Stack:** TypeScript, React 18, React Flow v12, esbuild, `node --test` for unit tests, Playwright harness in the scratchpad.

**Spec:** `docs/superpowers/specs/2026-12-23-mosaic-grid-design.md`.

**Test command pattern** (each shared module is bundled to `tests/.build/` first):

```bash
npx esbuild src/shared/mosaicLayout.ts --bundle --format=esm --platform=node --outfile=tests/.build/mosaicLayout.mjs --log-level=error && node --test tests/mosaic-layout.mjs
```

Code rules for this repo (from the user's instructions): inline comments start with `// - `, only the non-obvious; no banner comments; plain English, no invented names; never add attribution lines to commits.

---

## File map

| File | Change |
|---|---|
| `src/shared/constants.ts` | `MOSAIC` cell constants |
| `src/shared/types.ts` | `metadata.layout`, `CanvasNodeBase.handSized`, `MsgRunOutput` unchanged |
| `src/shared/mosaicLayout.ts` | NEW: sizes, `mosaicSection`, slots, `mosaicStep`, `convertToMosaic` |
| `src/shared/sectionLanes.ts` | `LaneMetric`, metric parameter on `sectionTargetHeight` / `fitLanes` / `unfoldLane`; `applyLaneFit` reads the flag |
| `src/shared/layoutEngine.ts` | `LayoutOpts.mosaic`; `layoutSection` / `reflowSection` hand over; `layoutAround` passes the flag |
| `src/shared/chatNote.ts`, `src/shared/exportLayout.ts` | mosaic slot / metric |
| `src/extension/mcp/server.ts` | flag into `applyEngine`, reflow, slots, `placeOutput`, hand sizes |
| `src/extension/editor-provider.ts` | `outputGeomFor` mosaic slot |
| `src/extension/extension.ts`, `package.json`, `src/webview/App.tsx` | toggle command |
| `src/webview/canvas/CanvasView.tsx` | flag into `runEngine`, sizes in `applyPatches`, toggle, history, slots, code height, resize, content size, Shift+hjkl |
| `src/webview/rail/useLaneFit.ts` | metric parameter |
| `src/webview/canvas/nodes/contentSize.ts` | NEW: `useContentSizeReport` |
| `src/webview/canvas/nodes/CellNode.tsx`, `TextNode.tsx` | call `useContentSizeReport` |
| `tests/mosaic-layout.mjs` | NEW unit tests |
| `tests/mosaic-lanes.mjs`, `tests/mosaic-engine.mjs` | NEW: lane metric and engine hand-over tests |

---

### Task 1: Constants, the flag and the hand-size mark

**Files:**
- Modify: `src/shared/constants.ts` (after `export const GRID = 100;`)
- Modify: `src/shared/types.ts:30-52` (`CanvasNodeBase`) and `:217-226` (`CanvasData.metadata`)

- [ ] **Step 1: Add the cell constants**

In `src/shared/constants.ts`, right after `export const GRID = 100;`:

```ts
// - the mosaic grid of a canvas whose metadata has `layout: "mosaic"` (spec 2026-12-23-mosaic-grid-design.md):
//   one cell holds 85 characters × 12 lines of the 14 px editor font; cell corners are 790 px across, 240 px down
export const MOSAIC = { cellW: 766, cellH: 216, gap: 24 } as const;
```

- [ ] **Step 2: Add the flag and the mark to the types**

In `src/shared/types.ts`, inside `CanvasNodeBase`, after the `createdBy?: 'ai';` line:

```ts
  /** - mosaic canvas: the size was set by hand, so auto-fit leaves it alone */
  handSized?: boolean;
```

In `CanvasData.metadata`, after `aiEffort?: string;`:

```ts
    /** - 'mosaic': nodes sit on the mosaic cells and are placed by mosaicLayout.ts */
    layout?: 'mosaic';
```

- [ ] **Step 3: Typecheck**

Run: `npm run -s typecheck 2>&1 | grep -c "error TS"`
Expected: `3` (the three old `fsPath` errors in `editor-provider.ts`, nothing new).

- [ ] **Step 4: Commit**

```bash
git add src/shared/constants.ts src/shared/types.ts
git commit -m "feat(mosaic): cell constants, the canvas layout flag and the hand-size mark"
```

---

### Task 2: Mosaic sizes

**Files:**
- Create: `src/shared/mosaicLayout.ts`
- Create: `tests/mosaic-layout.mjs`

- [ ] **Step 1: Write the failing tests**

Create `tests/mosaic-layout.mjs`:

```js
// - run: npx esbuild src/shared/mosaicLayout.ts --bundle --format=esm --platform=node --outfile=tests/.build/mosaicLayout.mjs --log-level=error && node --test tests/mosaic-layout.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { PITCH_X, PITCH_Y, spanW, spanH, colsFor, rowsFor, nearestCols, nearestRows, colOf, rowOf, codeRowsFor, estimateCodeRows, isMosaic } from './.build/mosaicLayout.mjs';

test('cell corners are 790 px across and 240 px down; n cells span n cells and n-1 gaps', () => {
  assert.equal(PITCH_X, 790);
  assert.equal(PITCH_Y, 240);
  assert.equal(spanW(1), 766);
  assert.equal(spanW(2), 1556);
  assert.equal(spanH(1), 216);
  assert.equal(spanH(2), 456);
  assert.equal(spanH(5), 1176);
});

test('a size takes the fewest cells that hold it, within a cap', () => {
  assert.equal(colsFor(700), 1);
  assert.equal(colsFor(766), 1);
  assert.equal(colsFor(767), 2);
  assert.equal(colsFor(5000, 3), 3);
  assert.equal(rowsFor(216), 1);
  assert.equal(rowsFor(217), 2);
  assert.equal(rowsFor(9000, 5), 5);
});

test('a hand resize goes to the nearest whole cells, never below one', () => {
  assert.equal(nearestCols(1000), 1);
  assert.equal(nearestCols(1300), 2);
  assert.equal(nearestCols(10), 1);
  assert.equal(nearestRows(400), 2);
  assert.equal(nearestRows(300), 1);
});

test('a code cell of 9 lines fits 1 row, 10 lines take 2, 24 lines take 3, and 5 rows is the cap', () => {
  assert.equal(estimateCodeRows(Array(9).fill('x').join('\n')), 1);
  assert.equal(estimateCodeRows(Array(10).fill('x').join('\n')), 2);
  assert.equal(estimateCodeRows(Array(23).fill('x').join('\n')), 2);
  assert.equal(estimateCodeRows(Array(24).fill('x').join('\n')), 3);
  assert.equal(estimateCodeRows(Array(200).fill('x').join('\n')), 5);
  assert.equal(codeRowsFor(201), 1);
});

test('a position maps to the nearest cell corner, never left of or above the origin', () => {
  assert.equal(colOf(800), 1);
  assert.equal(colOf(-40), 0);
  assert.equal(rowOf(500), 2);
  assert.equal(rowOf(200), 1);
});

test('only a canvas whose metadata says mosaic is one', () => {
  assert.equal(isMosaic({ metadata: { layout: 'mosaic' } }), true);
  assert.equal(isMosaic({ metadata: {} }), false);
  assert.equal(isMosaic(undefined), false);
});
```

- [ ] **Step 2: Run to see it fail**

Run: `npx esbuild src/shared/mosaicLayout.ts --bundle --format=esm --platform=node --outfile=tests/.build/mosaicLayout.mjs --log-level=error && node --test tests/mosaic-layout.mjs`
Expected: esbuild error "Could not resolve" (the file does not exist).

- [ ] **Step 3: Write the sizes**

Create `src/shared/mosaicLayout.ts`:

```ts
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
```

- [ ] **Step 4: Run the tests**

Run: the command from Step 2.
Expected: `# pass 6`, `# fail 0`.

- [ ] **Step 5: Commit**

```bash
git add src/shared/mosaicLayout.ts tests/mosaic-layout.mjs
git commit -m "feat(mosaic): cell sizes and positions"
```

---

### Task 3: Re-stacking a section (rule A, fixed column x)

**Files:**
- Modify: `src/shared/mosaicLayout.ts`
- Modify: `tests/mosaic-layout.mjs`

Rules implemented (spec section 2):
- members = every node that is not an output (an output = a `cell` named by a code cell's `outputNodeId`);
- non-movers form columns by `colOf(x)`; a mover joins the column whose members it lands on, starts a new column right after a column whose output area it lands on, else starts a column at its own index;
- columns in index order; the first keeps its index, every next one starts right of the previous column's members and widest output (fixed x per column);
- down a column, members in order of row, a mover first on a tie; the head keeps its row (or the row a node moved out of the column's top had, from `draggedFrom`), or takes its source's row when an edge holds it (`riders`); a later member goes under the taller of the previous member and its output, and down to its source's row when an edge holds it lower;
- an output sits right of its column's widest member, on its code cell's row;
- sizes snap to whole cells (`colsFor`, `rowsFor`).

- [ ] **Step 1: Write the failing tests**

Append to `tests/mosaic-layout.mjs` (and add `mosaicSection` to the import line):

```js
const P = 790, R = 240;
const box = (id, type, c, r, cols = 1, rows = 1, extra = {}) => ({ id, type, x: c * P, y: r * R, w: spanW(cols), h: spanH(rows), ...extra });
const apply = (nodes, p) => nodes.map(n => (p[n.id] ? { ...n, ...p[n.id] } : n));
const cell = (nodes, id) => { const n = nodes.find(q => q.id === id); return [n.x / P, n.y / R, colsFor(n.w), rowsFor(n.h)]; };

test('rule A: the output sits beside its cell, and the next node starts under the taller of the two', () => {
  const nodes = [
    box('E1', 'code', 0, 0, 1, 1, { outputNodeId: 'O1' }),
    box('O1', 'cell', 1, 2, 1, 3),
    box('E2', 'code', 0, 1),
    box('N1', 'text', 0, 5),
  ];
  const after = apply(nodes, mosaicSection(nodes));
  assert.deepEqual(cell(after, 'O1'), [1, 0, 1, 3]);
  assert.deepEqual(cell(after, 'E2'), [0, 3, 1, 1]);
  assert.deepEqual(cell(after, 'N1'), [0, 4, 1, 1]);
  assert.deepEqual(mosaicSection(after), {});
});

test('a column starts right of the column to its left and that column\'s widest output', () => {
  const nodes = [
    box('E1', 'code', 0, 0, 1, 1, { outputNodeId: 'O1' }),
    box('O1', 'cell', 1, 0, 2, 1),
    box('N1', 'text', 1, 3),
  ];
  const after = apply(nodes, mosaicSection(nodes));
  assert.equal(cell(after, 'N1')[0], 3);
  // - the output narrows to one column: the column right of it moves left by one
  const narrow = after.map(n => (n.id === 'O1' ? { ...n, w: spanW(1) } : n));
  assert.equal(cell(apply(narrow, mosaicSection(narrow)), 'N1')[0], 2);
});

test('a column held by an edge starts on its source\'s row and follows it down', () => {
  const nodes = [
    box('E1', 'code', 0, 0, 1, 1, { outputNodeId: 'O1' }),
    box('O1', 'cell', 1, 0, 1, 2),
    box('E2', 'code', 0, 2),
    box('N1', 'text', 2, 0),
  ];
  const after = apply(nodes, mosaicSection(nodes, { riders: new Map([['N1', 'E2']]) }));
  assert.deepEqual(cell(after, 'N1'), [2, 2, 1, 1]);
});

test('a node added under E1 goes between E1 and E2, and E2 moves down', () => {
  const nodes = [box('E1', 'code', 0, 0), box('E2', 'code', 0, 1), { ...box('M', 'text', 0, 1), y: 230 }];
  const after = apply(nodes, mosaicSection(nodes, { moverIds: ['M'] }));
  assert.deepEqual(cell(after, 'M'), [0, 1, 1, 1]);
  assert.deepEqual(cell(after, 'E2'), [0, 2, 1, 1]);
});

test('a gap left by a delete closes: the column moves up', () => {
  const nodes = [box('E1', 'code', 0, 0), box('E3', 'code', 0, 4)];
  assert.deepEqual(cell(apply(nodes, mosaicSection(nodes)), 'E3'), [0, 1, 1, 1]);
});

test('a node dropped on a column\'s outputs starts a new column right after that column', () => {
  const nodes = [
    box('E1', 'code', 0, 0, 1, 1, { outputNodeId: 'O1' }),
    box('O1', 'cell', 1, 0),
    box('N2', 'text', 2, 0),
    box('M', 'text', 1, 0),
  ];
  const after = apply(nodes, mosaicSection(nodes, { moverIds: ['M'] }));
  assert.equal(cell(after, 'M')[0], 2);
  assert.equal(cell(after, 'N2')[0], 3);
});

test('a node dropped right of the last column starts a column right after it', () => {
  const nodes = [box('E1', 'code', 0, 0), box('M', 'text', 9, 0)];
  assert.equal(cell(apply(nodes, mosaicSection(nodes, { moverIds: ['M'] })), 'M')[0], 1);
});

test('sizes snap to whole cells: a 700 x 300 note takes 1 column and 2 rows', () => {
  const nodes = [{ id: 'N', type: 'text', x: 0, y: 0, w: 700, h: 300 }];
  assert.deepEqual(mosaicSection(nodes), { N: { x: 0, y: 0, w: 766, h: 456 } });
});
```

- [ ] **Step 2: Run to see them fail**

Run: the test command.
Expected: SyntaxError "does not provide an export named 'mosaicSection'".

- [ ] **Step 3: Write `mosaicSection`**

Append to `src/shared/mosaicLayout.ts` (add `import type { EngineNode, Patches } from './layoutEngine';` at the top — a type import, so there is no runtime cycle with `layoutEngine.ts`, which will import this module):

```ts
export interface MosaicOpts {
  /** - target id → source id: the nodes an edge holds on another node's row (layoutEngine's ridersOf) */
  riders?: Map<string, string>;
  /** - nodes just dropped, added or moved: they choose their column by where they are */
  moverIds?: Iterable<string>;
  /** - where the moved nodes were before the move: a column whose top node moved keeps its top row */
  draggedFrom?: Map<string, { x: number; y: number }>;
}

// - output id → code cell id, as layoutEngine's outputOwners
export function ownersOf(nodes: EngineNode[]): Map<string, string> {
  const ids = new Set(nodes.map(n => n.id));
  const owners = new Map<string, string>();
  for (const n of nodes) if (n.type === 'code' && n.outputNodeId && ids.has(n.outputNodeId)) owners.set(n.outputNodeId, n.id);
  return owners;
}

/**
 * Lay out one section on the mosaic by rule A with one x per column. Returns a patch (x, y, w, h) for every
 * node whose box changes; an empty object when the section is laid out already.
 */
export function mosaicSection(input: EngineNode[], opts: MosaicOpts = {}): Patches {
  const owners = ownersOf(input);
  const outputIdOf = new Map([...owners].map(([o, c]) => [c, o] as const));
  const byId = new Map(input.map(n => [n.id, n] as const));
  const movers = new Set(opts.moverIds ?? []);
  const members = input.filter(n => !owners.has(n.id));
  if (members.length === 0) return {};
  const cols = (n: EngineNode) => colsFor(n.w);
  const rows = (n: EngineNode) => rowsFor(n.h);
  const outputOf = (n: EngineNode) => { const id = outputIdOf.get(n.id); return id ? byId.get(id) : undefined; };

  const groups = new Map<number, EngineNode[]>();
  const join = (key: number, n: EngineNode) => { const g = groups.get(key); if (g) g.push(n); else groups.set(key, [n]); };
  for (const n of members) if (!movers.has(n.id)) join(colOf(n.x), n);
  const spans = [...groups.entries()].map(([start, list]) => {
    const memberEnd = start + Math.max(...list.map(cols));
    const outCols = Math.max(0, ...list.map(n => { const o = outputOf(n); return o ? cols(o) : 0; }));
    return { start, memberEnd, end: memberEnd + outCols };
  });
  for (const n of members) {
    if (!movers.has(n.id)) continue;
    const c = colOf(n.x);
    const hit = spans.find(s => c >= s.start && c < s.end);
    // - on a column's members: join it; on its outputs: a new column right after it; elsewhere: a column of its own
    join(!hit ? c : c < hit.memberEnd ? hit.start : hit.start + 0.5, n);
  }

  const order = (a: EngineNode, b: EngineNode) =>
    rowOf(a.y) - rowOf(b.y) || Number(movers.has(b.id)) - Number(movers.has(a.id)) || a.y - b.y || a.id.localeCompare(b.id);
  const columns = [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([key, list]) => ({ key, list: [...list].sort(order) }));
  // - the rows the movers left, per column: a column a node moved out of, or down within, still starts there
  const leftRow = new Map<number, number>();
  for (const [id, from] of opts.draggedFrom ?? []) {
    if (!movers.has(id)) continue;
    const c = colOf(from.x), r = rowOf(from.y);
    leftRow.set(c, Math.min(leftRow.get(c) ?? r, r));
  }

  const patches: Patches = {};
  const put = (n: EngineNode, x: number, y: number, w: number, h: number) => {
    if (n.x !== x || n.y !== y || n.w !== w || n.h !== h) patches[n.id] = { x, y, w, h };
  };
  const rowAt = new Map<string, number>();
  let start = Math.floor(columns[0].key);
  for (const { key, list } of columns) {
    const memberCols = Math.max(...list.map(cols));
    let outCols = 0;
    let row = 0;
    list.forEach((n, i) => {
      const src = opts.riders?.get(n.id);
      const held = src !== undefined ? rowAt.get(src) : undefined;
      if (i === 0) row = held ?? Math.min(rowOf(n.y), leftRow.get(key) ?? Infinity);
      else if (held !== undefined) row = Math.max(row, held);
      const r = rows(n);
      put(n, start * PITCH_X, row * PITCH_Y, spanW(cols(n)), spanH(r));
      rowAt.set(n.id, row);
      let taken = r;
      const o = outputOf(n);
      if (o) {
        const oc = cols(o), or = rows(o);
        put(o, (start + memberCols) * PITCH_X, row * PITCH_Y, spanW(oc), spanH(or));
        rowAt.set(o.id, row);
        outCols = Math.max(outCols, oc);
        taken = Math.max(taken, or);
      }
      row += taken;
    });
    start += memberCols + outCols;
  }
  return patches;
}
```

- [ ] **Step 4: Run the tests**

Run: the test command.
Expected: `# pass 14`, `# fail 0`.

- [ ] **Step 5: Commit**

```bash
git add src/shared/mosaicLayout.ts tests/mosaic-layout.mjs
git commit -m "feat(mosaic): re-stack a section by rule A with one x per column"
```

---

### Task 4: Slots for new nodes, outputs and the keyboard step

**Files:**
- Modify: `src/shared/mosaicLayout.ts`
- Modify: `tests/mosaic-layout.mjs`

The slot of a new node is a point `mosaicSection` sorts into the right place: its row line, so on a tie the new node (a mover) goes first.

- [ ] **Step 1: Write the failing tests**

Append (and add `mosaicInsertAfter, mosaicSlot, mosaicOutput, mosaicStep` to the import line):

```js
test('under a cell: the row under the taller of the cell and its output', () => {
  const nodes = [box('E1', 'code', 0, 0, 1, 1, { outputNodeId: 'O1' }), box('O1', 'cell', 1, 0, 1, 3)];
  assert.deepEqual(mosaicInsertAfter(nodes, 'E1'), { x: 0, y: 3 * R });
});

test('above a node: its own corner, so the new node goes first on the tie', () => {
  const nodes = [box('E1', 'code', 0, 0), box('E2', 'code', 0, 3)];
  assert.deepEqual(mosaicSlot(nodes, 'E2', 'K'), { x: 0, y: 3 * R });
});

test('beside to the right: the next column\'s x on the anchor\'s row, or a new column past the anchor\'s outputs', () => {
  const withRight = [box('E1', 'code', 0, 2, 1, 1, { outputNodeId: 'O1' }), box('O1', 'cell', 1, 2), box('N1', 'text', 2, 0)];
  assert.deepEqual(mosaicSlot(withRight, 'E1', 'L'), { x: 2 * P, y: 2 * R });
  const alone = [box('E1', 'code', 0, 2, 1, 1, { outputNodeId: 'O1' }), box('O1', 'cell', 1, 2)];
  assert.deepEqual(mosaicSlot(alone, 'E1', 'L'), { x: 2 * P, y: 2 * R });
});

test('beside to the left: the previous column, or none left of the first column at the origin', () => {
  const nodes = [box('E1', 'code', 0, 0), box('N1', 'text', 2, 1)];
  assert.deepEqual(mosaicSlot(nodes, 'N1', 'H'), { x: 0, y: R });
  assert.equal(mosaicSlot(nodes, 'E1', 'H'), null);
});

test('an output goes right of its column\'s widest member, on the cell\'s row', () => {
  const nodes = [box('E1', 'code', 0, 2), box('N1', 'text', 0, 3, 2, 1)];
  assert.deepEqual(mosaicOutput(nodes, 'E1'), { x: 2 * P, y: 2 * R, width: 766, height: 216 });
  assert.deepEqual(mosaicOutput(nodes, 'E1', { w: 1556, h: 456 }), { x: 2 * P, y: 2 * R, width: 1556, height: 456 });
});

test('Shift+J swaps a node with the one below it; Shift+K with the one above', () => {
  const nodes = [box('E1', 'code', 0, 0), box('E2', 'code', 0, 1), box('E3', 'code', 0, 2)];
  const down = nodes.map(n => (n.id === 'E1' ? { ...n, ...mosaicStep(nodes, 'E1', 'J') } : n));
  const after = apply(down, mosaicSection(down, { moverIds: ['E1'], draggedFrom: new Map([['E1', { x: 0, y: 0 }]]) }));
  assert.deepEqual(['E1', 'E2', 'E3'].map(id => cell(after, id)[1]), [1, 0, 2]);
  const up = nodes.map(n => (n.id === 'E3' ? { ...n, ...mosaicStep(nodes, 'E3', 'K') } : n));
  const after2 = apply(up, mosaicSection(up, { moverIds: ['E3'] }));
  assert.deepEqual(['E1', 'E2', 'E3'].map(id => cell(after2, id)[1]), [0, 2, 1]);
  assert.equal(mosaicStep(nodes, 'E3', 'J'), null);
});
```

- [ ] **Step 2: Run to see them fail**

Expected: SyntaxError on the missing exports.

- [ ] **Step 3: Write the slots**

Append to `src/shared/mosaicLayout.ts`:

```ts
// - the column `id` stands in: its start index, its members' width and its widest output, in columns
function columnAround(nodes: EngineNode[], id: string): { start: number; memberCols: number; outCols: number; starts: number[] } | null {
  const owners = ownersOf(nodes);
  const node = nodes.find(n => n.id === id);
  if (!node || owners.has(id)) return null;
  const members = nodes.filter(n => !owners.has(n.id));
  const start = colOf(node.x);
  const list = members.filter(n => colOf(n.x) === start);
  const byId = new Map(nodes.map(n => [n.id, n] as const));
  const outCols = Math.max(0, ...list.map(n => { const o = n.outputNodeId ? byId.get(n.outputNodeId) : undefined; return o && owners.get(o.id) === n.id ? colsFor(o.w) : 0; }));
  const starts = [...new Set(members.map(n => colOf(n.x)))].sort((a, b) => a - b);
  return { start, memberCols: Math.max(...list.map(n => colsFor(n.w))), outCols, starts };
}

/** Where a node added under `afterId` goes: the row under the taller of that node and its output. */
export function mosaicInsertAfter(nodes: EngineNode[], afterId: string): { x: number; y: number } | null {
  const after = nodes.find(n => n.id === afterId);
  if (!after) return null;
  const outId = [...ownersOf(nodes)].find(([, c]) => c === afterId)?.[0];
  const out = outId ? nodes.find(n => n.id === outId) : undefined;
  const taken = Math.max(rowsFor(after.h), out ? rowsFor(out.h) : 0);
  return { x: colOf(after.x) * PITCH_X, y: (rowOf(after.y) + taken) * PITCH_Y };
}

/**
 * Where a node added from `anchorId` in direction `dir` goes (`Alt+X`, Ctrl+Shift+hjkl, `O`, a fork, a chat
 * note): J under it, K above it, L in the next column on its row (a new column past its outputs when there
 * is none), H in the previous column on its row (none left of the first column at the origin).
 */
export function mosaicSlot(nodes: EngineNode[], anchorId: string, dir: 'H' | 'J' | 'K' | 'L'): { x: number; y: number } | null {
  const a = nodes.find(n => n.id === anchorId);
  if (!a) return null;
  if (dir === 'J') return mosaicInsertAfter(nodes, anchorId);
  const y = rowOf(a.y) * PITCH_Y;
  if (dir === 'K') return { x: colOf(a.x) * PITCH_X, y };
  const col = columnAround(nodes, anchorId);
  if (!col) return null;
  if (dir === 'L') {
    const right = col.starts.find(s => s > col.start);
    return { x: (right ?? col.start + col.memberCols + col.outCols) * PITCH_X, y };
  }
  const left = [...col.starts].reverse().find(s => s < col.start);
  if (left !== undefined) return { x: left * PITCH_X, y };
  return col.start > 0 ? { x: (col.start - 1) * PITCH_X, y } : null;
}

/** The box of a code cell's output: right of its column's widest member, on the cell's row. */
export function mosaicOutput(nodes: EngineNode[], codeId: string, existing?: { w: number; h: number }): { x: number; y: number; width: number; height: number } | null {
  const code = nodes.find(n => n.id === codeId);
  const col = columnAround(nodes, codeId);
  if (!code || !col) return null;
  return { x: (col.start + col.memberCols) * PITCH_X, y: rowOf(code.y) * PITCH_Y, width: existing?.w ?? spanW(1), height: existing?.h ?? spanH(1) };
}

/**
 * Shift+hjkl on a pinned node: the point to move it to before re-stacking. J/K: past the member below /
 * onto the member above, so the two swap; H/L: the previous / next column, on its row. Null when there is
 * nothing to swap with or no column that way.
 */
export function mosaicStep(nodes: EngineNode[], id: string, key: 'H' | 'J' | 'K' | 'L'): { x: number; y: number } | null {
  const n = nodes.find(q => q.id === id);
  if (!n) return null;
  if (key === 'H' || key === 'L') return mosaicSlot(nodes, id, key);
  const owners = ownersOf(nodes);
  const column = nodes.filter(q => !owners.has(q.id) && colOf(q.x) === colOf(n.x)).sort((p, q) => p.y - q.y);
  const i = column.findIndex(q => q.id === id);
  const other = column[key === 'J' ? i + 1 : i - 1];
  if (!other) return null;
  return { x: n.x, y: (rowOf(other.y) + (key === 'J' ? 1 : 0)) * PITCH_Y };
}
```

- [ ] **Step 4: Run the tests**

Expected: `# pass 20`, `# fail 0`.

- [ ] **Step 5: Commit**

```bash
git add src/shared/mosaicLayout.ts tests/mosaic-layout.mjs
git commit -m "feat(mosaic): slots for new nodes and outputs, and the Shift+hjkl step"
```

---

### Task 5: Lane fit on row lines

**Files:**
- Modify: `src/shared/sectionLanes.ts:157-161` (`sectionTargetHeight`), `:176-216` (`fitLanes`), `:218-226` (`unfoldLane`), `:235-252` (`applyLaneFit`)
- Create: `tests/mosaic-lanes.mjs`

- [ ] **Step 1: Write the failing test**

Create `tests/mosaic-lanes.mjs`:

```js
// - run: npx esbuild src/shared/sectionLanes.ts --bundle --format=esm --platform=node --outfile=tests/.build/sectionLanesM.mjs --log-level=error && node --test tests/mosaic-lanes.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { fitLanes, sectionTargetHeight, MOSAIC_LANES, laneMetricOf, GRID_LANES } from './.build/sectionLanesM.mjs';

test('a mosaic section ends one gap under its content, on a row line', () => {
  const lanes = [{ id: 's1', y: 0, createdAt: 1 }, { id: 's2', y: 2000, createdAt: 2 }];
  const nodes = [
    { id: 'a', x: 0, y: 0, width: 766, height: 456 },
    { id: 'b', x: 0, y: 480, width: 766, height: 456 },
    { id: 'c', x: 0, y: 2000, width: 766, height: 216 },
  ];
  const f = fitLanes(lanes, nodes, undefined, MOSAIC_LANES);
  assert.equal(f.laneShifts.s2, 960 - 2000);
  assert.equal(f.nodeShifts.c, 960 - 2000);
});

test('a folded mosaic section takes one row; an empty one two', () => {
  assert.equal(sectionTargetHeight({ id: 's', y: 0, createdAt: 1, folded: [] }, [], MOSAIC_LANES), 240);
  assert.equal(sectionTargetHeight({ id: 's', y: 0, createdAt: 1 }, [], MOSAIC_LANES), 480);
});

test('the metric follows the canvas flag', () => {
  assert.equal(laneMetricOf({ metadata: { layout: 'mosaic' } }), MOSAIC_LANES);
  assert.equal(laneMetricOf({ metadata: {} }), GRID_LANES);
});
```

- [ ] **Step 2: Run to see it fail**

Run: `npx esbuild src/shared/sectionLanes.ts --bundle --format=esm --platform=node --outfile=tests/.build/sectionLanesM.mjs --log-level=error && node --test tests/mosaic-lanes.mjs`
Expected: SyntaxError, no export `MOSAIC_LANES`.

- [ ] **Step 3: Add the metric**

In `src/shared/sectionLanes.ts`: add `MOSAIC` to the import from `./constants`, then above `sectionTargetHeight` add:

```ts
/** How sections are measured: their height steps, the space under content, the minimum and the folded height. */
export interface LaneMetric { step: number; pad: number; min: number; folded: number }
export const GRID_LANES: LaneMetric = { step: GRID, pad: GRID, min: SECTION_MIN_H, folded: SECTION_FOLDED_H };
// - a mosaic section is whole rows: it ends one gap under its content, is at least two rows, folded one
export const MOSAIC_LANES: LaneMetric = {
  step: MOSAIC.cellH + MOSAIC.gap, pad: MOSAIC.gap, min: 2 * (MOSAIC.cellH + MOSAIC.gap), folded: MOSAIC.cellH + MOSAIC.gap,
};
export const laneMetricOf = (c: { metadata?: { layout?: string } } | undefined): LaneMetric =>
  (c?.metadata?.layout === 'mosaic' ? MOSAIC_LANES : GRID_LANES);
```

Replace `sectionTargetHeight` with:

```ts
export function sectionTargetHeight(l: SectionLane, members: LaneNodeGeom[], m: LaneMetric = GRID_LANES): number {
  const content = visibleContentBottom(l, members) + m.pad - l.y;
  const raw = Math.max(l.folded ? m.folded : m.min, content);
  return Math.ceil(raw / m.step) * m.step;
}
```

In `fitLanes`, change the signature to `export function fitLanes(lanes: SectionLane[], all: LaneNodeGeom[], own?: Map<string, number>, m: LaneMetric = GRID_LANES): LaneGrowth {` and its line `acc += sectionTargetHeight(l, visible[i]) - range;` to `acc += sectionTargetHeight(l, visible[i], m) - range;`.

In `unfoldLane`, change the signature to `export function unfoldLane(lanes: SectionLane[], nodes: LaneNodeGeom[], id: string, m: LaneMetric = GRID_LANES)` and `const f = fitLanes(released, nodes, own);` to `const f = fitLanes(released, nodes, own, m);`.

In `applyLaneFit`, change `const f = fitLanes(lanes, canvas.nodes, own);` to `const f = fitLanes(lanes, canvas.nodes, own, laneMetricOf(canvas));`.

- [ ] **Step 4: Run the tests, then the existing lane tests**

Run: the Step 2 command. Expected: `# pass 3`.
Run: `ls tests | grep -i lane` and run each listed lane test with its header command. Expected: unchanged pass counts (the default metric is today's).

- [ ] **Step 5: Pass the metric at every caller**

- `src/webview/canvas/CanvasView.tsx` (in `runEngine`): `const fit = fitLanes(canvasRef.current.metadata?.sections ?? [], canvasRef.current.nodes, own);` → `const fit = fitLanes(canvasRef.current.metadata?.sections ?? [], canvasRef.current.nodes, own, laneMetricOf(canvasRef.current));`
- `CanvasView.tsx` (in `handleFoldLane`): `const u = unfoldLane(lanes, nodes.map(flowGeom), id);` → `const u = unfoldLane(lanes, nodes.map(flowGeom), id, laneMetricOf(canvasRef.current));`
- `CanvasView.tsx` (new section handler): `const flowY = last ? snapGrid(last.top + sectionTargetHeight(last, visible)) : 0;` → `const flowY = last ? snapGrid(last.top + sectionTargetHeight(last, visible, laneMetricOf(canvasRef.current))) : 0;` (the next fit puts a mosaic section back on a row line)
- `CanvasView.tsx` (fold settle): `fitLanes(lanes, nodes.map(flowGeom))` → `fitLanes(lanes, nodes.map(flowGeom), undefined, laneMetricOf(canvasRef.current))`
- `src/webview/rail/useLaneFit.ts`: add a parameter `metric: LaneMetric` after `apply` in `useLaneFit(...)`, import `type LaneMetric`, call `fitLanes(lanes, nodes.map(flowGeom), undefined, metric)`, add `metric` to the effect's dependency list; in `CanvasView.tsx` change `useLaneFit(nodes, lanes, draggingRef, fromHistoryRef, applyFit);` to `useLaneFit(nodes, lanes, draggingRef, fromHistoryRef, applyFit, laneMetricOf(canvasRef.current));`
- `src/extension/mcp/server.ts` (new section): `y = last.top + sectionTargetHeight(last, visible);` → `y = last.top + sectionTargetHeight(last, visible, laneMetricOf(d));`; (unfold) `const u = unfoldLane(lanes, d.nodes, lane.id);` → `const u = unfoldLane(lanes, d.nodes, lane.id, laneMetricOf(d));`
- `src/shared/exportLayout.ts`: `const r = unfoldLane(lanes, nodes, id);` → `const r = unfoldLane(lanes, nodes, id, laneMetricOf(canvas));`

Import `laneMetricOf` from the `sectionLanes` module in each file.

- [ ] **Step 6: Typecheck, build, commit**

Run: `npm run -s typecheck 2>&1 | grep -c "error TS"` → `3`. Run: `npm run -s build 2>&1 | grep -i error` → nothing.

```bash
git add src/shared/sectionLanes.ts src/shared/exportLayout.ts src/extension/mcp/server.ts src/webview/canvas/CanvasView.tsx src/webview/rail/useLaneFit.ts tests/mosaic-lanes.mjs
git commit -m "feat(mosaic): sections of a mosaic canvas fit in whole rows"
```

---

### Task 6: Converting a canvas

**Files:**
- Modify: `src/shared/mosaicLayout.ts`
- Modify: `tests/mosaic-layout.mjs`

Conversion (spec section 3), per section top to bottom (folded ones too):
1. columns = non-output members grouped by `snapGrid(x)` (as `deriveColumns`), left to right;
2. sizes: code 1 column, rows by line count (`estimateCodeRows`); output `colsFor(w, 3)` × `rowsFor(h, 5)`; link, node reference, portal 1 × 1; anything else `colsFor(w)` × `rowsFor(h, 5)`; groups are left alone;
3. column x: from index 0, each next column right of the previous one's members and widest output;
4. the head of a column: on its source's row when a `keepRow` edge holds it (right side → left side, source in an earlier column), else level with the already placed node whose y today is the nearest at or above its own y, else row 0; down the column, rule A;
5. a section is as many rows as its content (at least 2, folded 1); the next starts under it;
6. `metadata.layout = 'mosaic'`; a canvas with no sections gets one at y 0.

- [ ] **Step 1: Write the failing tests**

Append (add `convertToMosaic` to the import):

```js
const canvasOf = () => ({
  nodes: [
    { id: 'E1', type: 'code', x: 0, y: 0, width: 700, height: 200, code: 'a\nb\nc\nd\ne', outputNodeId: 'O1' },
    { id: 'O1', type: 'cell', x: 800, y: 0, width: 600, height: 300, format: 'html', content: '' },
    { id: 'N1', type: 'text', x: 0, y: 300, width: 700, height: 300, text: 'n' },
    { id: 'N2', type: 'text', x: 2000, y: 300, width: 700, height: 100, text: 'm' },
    { id: 'E2', type: 'code', x: 0, y: 2000, width: 700, height: 100, code: 'x' },
  ],
  edges: [{ id: 'e-O1', fromNode: 'E1', fromSide: 'right', toNode: 'O1', toSide: 'left' }],
  metadata: { sections: [{ id: 's1', y: 0, createdAt: 1 }, { id: 's2', y: 2000, createdAt: 2 }] },
});
const geom = (c, id) => { const n = c.nodes.find(q => q.id === id); return [n.x, n.y, n.width, n.height]; };

test('converting: rule A in each section, sizes in whole cells, sections stacked on row lines, the flag set', () => {
  const c = convertToMosaic(canvasOf());
  assert.equal(c.metadata.layout, 'mosaic');
  assert.deepEqual(geom(c, 'E1'), [0, 0, 766, 216]);
  assert.deepEqual(geom(c, 'O1'), [790, 0, 766, 456]);
  assert.deepEqual(geom(c, 'N1'), [0, 480, 766, 456]);
  // - level with N1, the placed node nearest at or above it today; right of column 0 and its output
  assert.deepEqual(geom(c, 'N2'), [1580, 480, 766, 216]);
  // - s1 holds 4 rows of content (E1's two-row output, then N1's two rows)
  assert.equal(c.metadata.sections.find(s => s.id === 's2').y, 960);
  assert.deepEqual(geom(c, 'E2'), [0, 960, 766, 216]);
});

test('a converted canvas is laid out already: re-stacking it moves nothing', () => {
  const c = convertToMosaic(canvasOf());
  const s1 = c.nodes.filter(n => n.y < 960).map(n => ({ id: n.id, type: n.type, x: n.x, y: n.y, w: n.width, h: n.height, outputNodeId: n.outputNodeId }));
  assert.deepEqual(mosaicSection(s1), {});
});
```

- [ ] **Step 2: Run to see them fail**

Expected: SyntaxError on `convertToMosaic`.

- [ ] **Step 3: Write `convertToMosaic`**

Add imports at the top of `src/shared/mosaicLayout.ts`:

```ts
import { snapGrid } from './grid';
import { deriveLanes, sortLanes, isGroup } from './sectionLanes';
import type { CanvasData, CanvasNode } from './types';
```

Append:

```ts
const ONE_CELL = new Set(['link', 'noderef', 'portal']);

// - the size a node takes when a canvas is converted, in cells
function convertedSize(n: CanvasNode, isOutput: boolean): { cols: number; rows: number } {
  if (n.type === 'code') return { cols: 1, rows: estimateCodeRows((n as { code?: string }).code ?? '') };
  if (isOutput) return { cols: colsFor(n.width, OUTPUT_MAX_COLS), rows: rowsFor(n.height, FIT_MAX_ROWS) };
  if (ONE_CELL.has(n.type)) return { cols: 1, rows: 1 };
  return { cols: colsFor(n.width), rows: rowsFor(n.height, FIT_MAX_ROWS) };
}

/**
 * Turn a canvas into a mosaic canvas (spec section 3): every section laid out by rule A with one x per
 * column, sections stacked on row lines, `metadata.layout` set. Returns a new canvas; edges are unchanged.
 */
export function convertToMosaic(canvas: CanvasData): CanvasData {
  const now = Date.now();
  const lanes = sortLanes(canvas.metadata?.sections?.length ? canvas.metadata.sections : [{ id: `sec-${now.toString(36)}`, y: 0, createdAt: now }]);
  const shaped = canvas.nodes.filter(n => !isGroup(n));
  const owners = ownersOf(shaped.map(n => ({ id: n.id, type: n.type, x: n.x, y: n.y, w: n.width, h: n.height, outputNodeId: (n as { outputNodeId?: string }).outputNodeId })));
  const outputIdOf = new Map([...owners].map(([o, c]) => [c, o] as const));
  const byId = new Map(shaped.map(n => [n.id, n] as const));
  const placed = new Map<string, { x: number; y: number; width: number; height: number }>();
  const derived = deriveLanes(shaped, lanes);
  let topRow = 0;
  const laneY = new Map<string, number>();

  for (const lane of derived) {
    laneY.set(lane.id, topRow * PITCH_Y);
    const members = lane.memberIds.map(id => byId.get(id)!).filter(n => n && !owners.has(n.id));
    const groups = new Map<number, CanvasNode[]>();
    for (const n of members) { const k = snapGrid(n.x); const g = groups.get(k); if (g) g.push(n); else groups.set(k, [n]); }
    const columns = [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([, list]) => list.sort((a, b) => a.y - b.y || a.id.localeCompare(b.id)));
    // - row inside this section of every node placed so far in it, with its y today
    const rowOf2 = new Map<string, number>();
    const today: { id: string; y: number }[] = [];
    let start = 0, contentRows = 0;
    for (const list of columns) {
      const sizes = list.map(n => convertedSize(n, false));
      const memberCols = Math.max(...sizes.map(s => s.cols));
      let outCols = 0, row = 0;
      list.forEach((n, i) => {
        if (i === 0) {
          const hold = canvas.edges.find(e => e.keepRow === true && e.toNode === n.id && (e.fromSide ?? 'right') === 'right' && (e.toSide ?? 'left') === 'left' && rowOf2.has(owners.get(e.fromNode) ?? e.fromNode));
          if (hold) row = rowOf2.get(owners.get(hold.fromNode) ?? hold.fromNode)!;
          else {
            const level = today.filter(t => t.y <= n.y).sort((a, b) => b.y - a.y)[0];
            row = level ? rowOf2.get(level.id)! : 0;
          }
        }
        const s = sizes[i];
        placed.set(n.id, { x: start * PITCH_X, y: (topRow + row) * PITCH_Y, width: spanW(s.cols), height: spanH(s.rows) });
        rowOf2.set(n.id, row);
        today.push({ id: n.id, y: n.y });
        let taken = s.rows;
        const o = byId.get(outputIdOf.get(n.id) ?? '');
        if (o) {
          const os = convertedSize(o, true);
          placed.set(o.id, { x: (start + memberCols) * PITCH_X, y: (topRow + row) * PITCH_Y, width: spanW(os.cols), height: spanH(os.rows) });
          rowOf2.set(o.id, row);
          today.push({ id: o.id, y: o.y });
          outCols = Math.max(outCols, os.cols);
          taken = Math.max(taken, os.rows);
        }
        row += taken;
        contentRows = Math.max(contentRows, row);
      });
      start += memberCols + outCols;
    }
    topRow += lane.folded ? 1 : Math.max(2, contentRows);
  }

  const nodes = canvas.nodes.map(n => { const p = placed.get(n.id); return p ? { ...n, ...p } : n; });
  const sections = lanes.map(l => ({ ...l, y: laneY.get(l.id) ?? l.y }));
  return { ...canvas, nodes, metadata: { ...canvas.metadata, sections, layout: 'mosaic' } };
}
```

- [ ] **Step 4: Run the tests**

Expected: `# pass 22`, `# fail 0`. If `deriveLanes` puts N2 (y 300) or E2 in an unexpected lane, print `deriveLanes(canvasOf().nodes, canvasOf().metadata.sections)` in a scratch script before changing the expected numbers: the expected values above follow the spec.

- [ ] **Step 5: Commit**

```bash
git add src/shared/mosaicLayout.ts tests/mosaic-layout.mjs
git commit -m "feat(mosaic): convert a canvas to the mosaic once"
```

---

### Task 7: The engine hands over on a mosaic canvas

**Files:**
- Modify: `src/shared/layoutEngine.ts` (imports; `LayoutOpts` line 42; `layoutSection` line 863; `reflowSection` line 1117; `layoutAround` line 1340)
- Modify: `src/extension/mcp/server.ts` (`applyEngine` ~line 407; reflow ~line 1632)
- Modify: `src/webview/canvas/CanvasView.tsx` (`applyPatches`, `runEngine`)
- Create: `tests/mosaic-engine.mjs`

- [ ] **Step 1: Write the failing test**

Create `tests/mosaic-engine.mjs`:

```js
// - run: npx esbuild src/shared/layoutEngine.ts --bundle --format=esm --platform=node --outfile=tests/.build/layoutEngineM.mjs --log-level=error && node --test tests/mosaic-engine.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { layoutSection, reflowSection } from './.build/layoutEngineM.mjs';

const nodes = [
  { id: 'E1', type: 'code', x: 0, y: 0, w: 766, h: 216, outputNodeId: 'O1' },
  { id: 'O1', type: 'cell', x: 790, y: 480, w: 766, h: 696 },
  { id: 'E2', type: 'code', x: 0, y: 240, w: 766, h: 216 },
];

test('on a mosaic canvas the engine lays the section out by rule A', () => {
  const p = layoutSection(nodes, { mosaic: true });
  assert.deepEqual(p.O1, { x: 790, y: 0, w: 766, h: 696 });
  assert.deepEqual(p.E2, { x: 0, y: 720, w: 766, h: 216 });
  assert.deepEqual(reflowSection(nodes, { mosaic: true }), p);
});
```

- [ ] **Step 2: Run to see it fail**

Expected: the deep-equal fails (today's engine returns other patches).

- [ ] **Step 3: Hand over in `layoutEngine.ts`**

Add `import { mosaicSection, isMosaic } from './mosaicLayout';` to the imports.

In `LayoutOpts` replace the ending `report?: { capped?: boolean }; maxSteps?: number }` with `report?: { capped?: boolean }; maxSteps?: number; mosaic?: boolean }` and add above the interface: `// - \`mosaic\`: the canvas has \`layout: "mosaic"\`; mosaicLayout.ts lays the section out instead`.

As the first line inside `layoutSection` (line 863):

```ts
  if (opts.mosaic) return mosaicSection(input, { riders: opts.riders, moverIds: opts.moverIds, draggedFrom: opts.draggedFrom });
```

Change `reflowSection`'s signature to `export function reflowSection(input: EngineNode[], opts: { riders?: Map<string, string>; mosaic?: boolean } = {}): Patches {` and add as its first line:

```ts
  if (opts.mosaic) return mosaicSection(input, { riders: opts.riders });
```

In `layoutAround`, change `layoutSection(around, { ...opts, riders, hanging })` to `layoutSection(around, { ...opts, riders, hanging, mosaic: isMosaic(canvas) })`.

- [ ] **Step 4: Run the test**

Expected: `# pass 1`. Then run `tests/layout-engine.mjs` with its header command: unchanged pass count.

- [ ] **Step 5: The MCP server passes the flag**

In `src/extension/mcp/server.ts`, import `isMosaic` from `../../shared/mosaicLayout`. In `applyEngine`, change `const patches = layoutSection(members, { moverIds: job.moverIds, columnX: job.columnX, insertedIds: inserted, kept, riders: ridersOf(members, d.edges), hanging: hangingBelow(members, d.edges), report });` to add `mosaic: isMosaic(d)` inside the object. In the reflow tool, change `reflowSection(around, { riders: ridersOf(around, d.edges) })` to `reflowSection(around, { riders: ridersOf(around, d.edges), mosaic: isMosaic(d) })`.

- [ ] **Step 6: The webview passes the flag and applies sizes**

In `src/webview/canvas/CanvasView.tsx`, import `isMosaic` from `../../shared/mosaicLayout`.

In `runEngine`, change the line `const patches = opts.reflow ? reflowSection(engineNodes, { riders }) : layoutSection(engineNodes, { ...opts, riders, hanging, report });` to:

```ts
    const mosaic = isMosaic(canvasRef.current);
    const patches = opts.reflow ? reflowSection(engineNodes, { riders, mosaic }) : layoutSection(engineNodes, { ...opts, riders, hanging, report, mosaic });
```

Replace `applyPatches`'s `setNodes` body with:

```ts
    setNodes(nds => nds.map(n => {
      const q = p[n.id];
      if (!q) return n;
      // - only the mosaic engine sends a size: it snaps every node to whole cells
      return q.w !== undefined && q.h !== undefined
        ? { ...n, position: { x: q.x, y: q.y }, width: q.w, height: q.h, style: { ...n.style, width: q.w, height: q.h } }
        : { ...n, position: { x: q.x, y: q.y } };
    }));
```

and delete the old comment above `return q ? ...` that says no engine function emits a size.

In `runEngineAfterMove`, replace `runEngine({ nodeId: grabbed }, { moverIds, draggedFrom: from });` with:

```ts
      // - mosaic: a column a node left keeps its top row (mosaicSection reads draggedFrom); a node that came
      //   from another section must not count, its old row is in that section
      const lane = lanes.find(l => l.memberIds.includes(grabbed));
      const fromHere = isMosaic(canvasRef.current) && lane
        ? new Map([...from].filter(([, p]) => p.y >= lane.top && p.y < lane.bottom))
        : from;
      runEngine({ nodeId: grabbed }, { moverIds, draggedFrom: fromHere });
```

Update the `Patch` comment in `layoutEngine.ts` (line 15-16) to: `// - \`w\`/\`h\`: only the mosaic layout (mosaicLayout.ts) sends a size`.

- [ ] **Step 7: Holds checked with the mosaic layout**

`holdsInPlace` decides whether an edge may keep its target on its source's row by running the engine; on a
mosaic canvas today's engine moves mosaic-spaced nodes, so every hold would be refused, and
`markKeepRowOnLoad` would turn every stored `keepRow: true` into `false` on each open. Append to
`tests/mosaic-engine.mjs` (add `keepRowOf, markKeepRowOnLoad` to its import):

```js
test('on a mosaic canvas a cell level with its source in the next column is held there, and stays held on load', () => {
  const nodes = [
    { id: 'E1', type: 'code', x: 0, y: 0, w: 766, h: 216 },
    { id: 'F', type: 'text', x: 790, y: 0, w: 766, h: 216 },
  ];
  const edge = { id: 'e', fromNode: 'E1', fromSide: 'right', toNode: 'F', toSide: 'left' };
  assert.equal(keepRowOf(nodes, [], edge, true), true);
  const shaped = nodes.map(n => ({ id: n.id, type: n.type, x: n.x, y: n.y, width: n.w, height: n.h }));
  assert.equal(markKeepRowOnLoad(shaped, [{ id: 's', y: 0, createdAt: 1 }], [{ ...edge, keepRow: true }], true)[0].keepRow, true);
});
```

Run it: fails (`keepRowOf` returns false). Then in `layoutEngine.ts`:
- `holdsInPlace(nodes, edges, tested)` → `holdsInPlace(nodes, edges, tested, mosaic = false)`, and add `mosaic` to both
  `layoutSection(...)` option objects inside it;
- `keepRowOf(nodes, edges, edge)` → `keepRowOf(nodes, edges, edge, mosaic = false)`, passing `mosaic` to `holdsInPlace`;
- `markKeepRowOnLoad(nodes, sections, edges)` → `markKeepRowOnLoad(nodes, sections, edges, mosaic = false)`, passing
  `mosaic` to `holdsInPlace`.

Callers pass the flag of the canvas they work on:
- `src/extension/editor-provider.ts`: `markKeepRowOnLoad(canvas.nodes, canvas.metadata?.sections ?? [], stored)` → add `, isMosaic(canvas)`;
- `src/extension/mcp/server.ts`: `markKeepRowOnLoad(data.nodes, data.metadata?.sections ?? [], data.edges)` → add `, isMosaic(data)`; the three `keepRowOf(...)` calls (edge add, edge update, pin edge) → add `, isMosaic(d)` as the last argument;
- `src/shared/chatNote.ts`: `keepRowOf(around, [...canvas.edges, drawn], drawn)` → add `, isMosaic(canvas)`;
- `src/webview/canvas/CanvasView.tsx` (`withKeepRow`): `keepRowOf(nodes, edges, edge)` → add `, isMosaic(canvasRef.current)`.

Run the test: passes; `tests/layout-engine.mjs` unchanged.

- [ ] **Step 8: Typecheck, build, commit**

`npm run -s typecheck 2>&1 | grep -c "error TS"` → `3`; `npm run -s build 2>&1 | grep -i error` → nothing.

```bash
git add src/shared/layoutEngine.ts src/shared/chatNote.ts src/extension/mcp/server.ts src/extension/editor-provider.ts src/webview/canvas/CanvasView.tsx tests/mosaic-engine.mjs
git commit -m "feat(mosaic): the engine hands a mosaic canvas to mosaicLayout, and holds are checked with it"
```

---

### Task 8: New nodes and outputs land on their mosaic slot

**Files:**
- Modify: `src/webview/canvas/CanvasView.tsx` (`besideSlot` ~1293; directional add ~2532; add-node funnel ~2862; Alt+X chord add ~3593; `skena:addCodeBelow` ~4748)
- Modify: `src/extension/mcp/server.ts` (~765, ~956, ~1209, ~1310)
- Modify: `src/extension/editor-provider.ts:150-155` (`outputGeomFor`)
- Modify: `src/shared/chatNote.ts:33-38`

Every site keeps its code for other canvases and takes the mosaic slot first on a mosaic canvas. Import `mosaicSlot, mosaicInsertAfter, mosaicOutput, isMosaic` from the `mosaicLayout` module in each file.

- [ ] **Step 1: Webview sites**

`besideSlot`:

```ts
  const besideSlot = useCallback((anchor: Node, side: 'L' | 'H', anchorW: number, w: number, h: number, y: number = anchor.position.y): { x: number; y: number } | null => {
    if (isMosaic(canvasRef.current)) {
      const around = engineNodesOf({ nodeId: anchor.id });
      return around && mosaicSlot(around, anchor.id, side);
    }
    const section = anchor.type === 'code' ? engineNodesOf({ nodeId: anchor.id }) : null;
```

(the rest of the function unchanged).

Directional add (~2532): replace

```ts
    const slot = section && (dir === 'J'
      ? insertAfter(section, current.id)
```

with

```ts
    const slot = section && (isMosaic(canvasRef.current) ? mosaicSlot(section, current.id, dir) : dir === 'J'
      ? insertAfter(section, current.id)
```

Add-node funnel (~2862): `const slot = section && insertAfter(section, anchor.id);` → `const slot = section && (isMosaic(canvasRef.current) ? mosaicInsertAfter(section, anchor.id) : insertAfter(section, anchor.id));`

Alt+X chord (~3593): replace `slot = (key === 'L' || key === 'H') && current.type === 'code'` with `slot = isMosaic(canvasRef.current) ? mosaicSlot(section, current.id, key) : (key === 'L' || key === 'H') && current.type === 'code'`.

`skena:addCodeBelow` (~4748): `const slot = section && insertAfter(section, sourceId);` → `const slot = section && (isMosaic(canvasRef.current) ? mosaicInsertAfter(section, sourceId) : insertAfter(section, sourceId));`

- [ ] **Step 2: Host and MCP sites**

`editor-provider.ts` `outputGeomFor`: replace `const placed   = around && placeOutput(around, cell.id, existing ? { w: existing.width, h: existing.height } : undefined);` with

```ts
  const size   = existing ? { w: existing.width, h: existing.height } : undefined;
  const placed = around && (isMosaic(canvas) ? mosaicOutput(around, cell.id, size) : placeOutput(around, cell.id, size));
```

`server.ts` ~765: `? insertAfter(around, anchor.id)` → `? (isMosaic(d) ? mosaicInsertAfter(around, anchor.id) : insertAfter(around, anchor.id))`, and `: forkOf(around, anchor.id, ...)` → `: isMosaic(d) ? mosaicSlot(around, anchor.id, (args.side as string | undefined) === 'left' ? 'H' : 'L') : forkOf(around, anchor.id, ...)` (keep the original `forkOf` arguments).
`server.ts` ~956: `placed = insertAfter(around, anchor.id);` → `placed = isMosaic(d) ? mosaicInsertAfter(around, anchor.id) : insertAfter(around, anchor.id);`
`server.ts` ~1209: `const slot   = around && placeOutput(around, sourceNode.id);` → `const slot   = around && (isMosaic(d) ? mosaicOutput(around, sourceNode.id) : placeOutput(around, sourceNode.id));`
`server.ts` ~1310: `(around && placeOutput(around, cell.id, outPrev ? ... : undefined))` → wrap the same way with `mosaicOutput(around, cell.id, outPrev ? { w: outPrev.width, h: outPrev.height } : undefined)`.

`chatNote.ts`: replace

```ts
    at = (anchor.type === 'code' ? forkOf(around, anchor.id, 'right', w) : null)
      ?? directionSlot('L', { x: anchor.x, y: anchor.y, w: anchor.width }, w, h);
```

with

```ts
    at = isMosaic(canvas) ? mosaicSlot(around, anchor.id, 'L')
      : (anchor.type === 'code' ? forkOf(around, anchor.id, 'right', w) : null)
        ?? directionSlot('L', { x: anchor.x, y: anchor.y, w: anchor.width }, w, h);
```

- [ ] **Step 3: Typecheck, build, run the chat-note test, commit**

`npm run -s typecheck 2>&1 | grep -c "error TS"` → `3`; build clean; run `tests/chat-note.mjs` with its header command: unchanged pass count.

```bash
git add src/webview/canvas/CanvasView.tsx src/extension/mcp/server.ts src/extension/editor-provider.ts src/shared/chatNote.ts
git commit -m "feat(mosaic): new nodes, forks, chat notes and outputs land on their mosaic slot"
```

---

### Task 9: The toggle command, as one undo step

**Files:**
- Modify: `package.json` (`contributes.commands`)
- Modify: `src/extension/extension.ts` (next to `skena.newSection`)
- Modify: `src/webview/App.tsx` (message switch, next to `newSectionTrigger`)
- Modify: `src/webview/canvas/CanvasView.tsx` (`HistoryEntry` line 911, `pushHistory`, `undo`, `redo`, `applyHistoryState`, new effect)

- [ ] **Step 1: The command**

`package.json`, in `contributes.commands` after the `skena.newSection` entry:

```json
      {
        "command": "skena.toggleMosaic",
        "title": "Skena: Mosaic layout for this canvas"
      },
```

`extension.ts`, after the `skena.newSection` registration:

```ts
    vscode.commands.registerCommand('skena.toggleMosaic', () => {
      const panel = SkenaEditorProvider.activePanel;
      if (!panel) { void vscode.window.showInformationMessage('Skena: open a canvas first.'); return; }
      panel.webview.postMessage({ type: 'toggleMosaicTrigger' });
    }),
```

`App.tsx`, after the `newSectionTrigger` case:

```ts
        case 'toggleMosaicTrigger':
          window.dispatchEvent(new CustomEvent('skena:toggleMosaic'));
          break;
```

- [ ] **Step 2: History carries the flag**

`HistoryEntry` (line 911): `type HistoryEntry = { nodes: CanvasNode[]; edges: CanvasEdge[]; sections: SectionLane[]; layout?: 'mosaic' };`

Right after the `undoStackRef`/`redoStackRef` declarations add:

```ts
  const historySnapshot = (): HistoryEntry => ({
    nodes: [...canvasRef.current.nodes], edges: [...canvasRef.current.edges],
    sections: [...(canvasRef.current.metadata?.sections ?? [])], layout: canvasRef.current.metadata?.layout,
  });
```

Replace the three literals `{ nodes: [...canvasRef.current.nodes], edges: [...canvasRef.current.edges], sections: [...(canvasRef.current.metadata?.sections ?? [])] }` in `pushHistory`, `undo` and `redo` with `historySnapshot()` (check with `grep -n "sections: \[...(canvasRef.current.metadata?.sections ?? \[\])\] }" src/webview/canvas/CanvasView.tsx` that no copy is left).

In `applyHistoryState`: `metadata: { ...canvasRef.current.metadata, sections: entry.sections }` → `metadata: { ...canvasRef.current.metadata, sections: entry.sections, layout: entry.layout }`.

- [ ] **Step 3: The toggle**

Add an effect next to the `skena:newSection` one (import `convertToMosaic` from `mosaicLayout`):

```ts
  // - "Skena: Mosaic layout for this canvas": on converts the canvas once, off clears the flag and leaves
  //   every node where it is; either way one undo step
  useEffect(() => {
    const handler = () => {
      pushHistory();
      const cur = canvasRef.current;
      const next: CanvasData = isMosaic(cur) ? { ...cur, metadata: { ...cur.metadata, layout: undefined } } : convertToMosaic(cur);
      canvasRef.current = next;
      const byId = new Map(next.nodes.map(n => [n.id, n] as const));
      setNodes(nds => nds.map(n => {
        const c = byId.get(n.id);
        return c ? { ...n, position: { x: c.x, y: c.y }, width: c.width, height: c.height, style: { ...n.style, width: c.width, height: c.height } } : n;
      }));
      setLanes(sortLanes(next.metadata?.sections ?? []));
      scheduleSave();
      vscodePostMessage({ type: 'notify', text: isMosaic(next) ? 'Skena: mosaic layout on — undo restores the old layout' : 'Skena: mosaic layout off' });
    };
    window.addEventListener('skena:toggleMosaic', handler);
    return () => window.removeEventListener('skena:toggleMosaic', handler);
  }, [pushHistory, setNodes, scheduleSave]);
```

- [ ] **Step 4: Typecheck, build, commit**

```bash
git add package.json src/extension/extension.ts src/webview/App.tsx src/webview/canvas/CanvasView.tsx
git commit -m "feat(mosaic): command that turns the mosaic on (converting) or off, one undo step"
```

---

### Task 10: Code height and hand resize in whole cells

**Files:**
- Modify: `src/webview/canvas/CanvasView.tsx` (`skena:codeHeight` handler ~4680; `skena:nodeResize` handler)

- [ ] **Step 1: Code height**

In the `skena:codeHeight` handler replace `const height = codeCellHeight(needPx);` with:

```ts
      const mosaic = isMosaic(canvasRef.current);
      if (mosaic && cur.handSized) return;
      const height = mosaic ? spanH(codeRowsFor(needPx)) : codeCellHeight(needPx);
```

- [ ] **Step 2: Hand resize**

In the `skena:nodeResize` handler, right after `const cur = canvasRef.current.nodes.find(n => n.id === id);` add:

```ts
      if (isMosaic(canvasRef.current)) {
        // - whole cells, the nearest to the drag; marked so auto-fit leaves this size alone
        const width = spanW(nearestCols(d.width)), height = spanH(nearestRows(d.height));
        setNodes(nds => nds.map(n => n.id === id ? { ...n, style: { ...n.style, width, height }, width, height } : n));
        canvasRef.current = { ...canvasRef.current, nodes: canvasRef.current.nodes.map(n => n.id === id ? { ...n, width, height, handSized: true } : n) };
        scheduleSave();
        runEngine({ nodeId: id }, { moverIds: [id], resized: [id] });
        return;
      }
```

Import `spanW, spanH, codeRowsFor, nearestCols, nearestRows` from `mosaicLayout`.

- [ ] **Step 3: Typecheck, build, commit**

```bash
git add src/webview/canvas/CanvasView.tsx
git commit -m "feat(mosaic): code cells grow by whole rows; a hand resize snaps to whole cells and stops auto-fit"
```

---

### Task 11: Outputs and notes fit their content

**Files:**
- Create: `src/webview/canvas/nodes/contentSize.ts`
- Modify: `src/webview/canvas/nodes/CellNode.tsx` (after `const scrollRef = useRef...` line 124)
- Modify: `src/webview/canvas/nodes/TextNode.tsx` (next to `scrollableRef`)
- Modify: `src/webview/canvas/CanvasView.tsx` (new `skena:contentSize` effect; the `skena:runOutput` handler)

- [ ] **Step 1: The report hook**

Create `src/webview/canvas/nodes/contentSize.ts`:

```ts
import { useEffect, type RefObject } from 'react';

/**
 * What a node's content needs, in canvas px at zoom 1: sent as `skena:contentSize` { id, width, height }
 * after every render of new content and whenever the content's box changes (an image, a chart or math that
 * lays out late). CanvasView acts on it only on a mosaic canvas. width = the scroller's scroll width (wider
 * content overflows it); height = the content's own height; both plus what the node puts around the content.
 * `key` re-reads after the content itself changes.
 */
export function useContentSizeReport(id: string, scrollerRef: RefObject<HTMLElement | null>, key: unknown): void {
  useEffect(() => {
    const scroller = scrollerRef.current;
    const box = scroller?.closest('.react-flow__node') as HTMLElement | null;
    const content = scroller?.firstElementChild as HTMLElement | null;
    if (!scroller || !box || !content) return;
    let raf = 0;
    const send = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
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
```

- [ ] **Step 2: Call it from the cell and the note**

`CellNode.tsx`, after `const scrollRef = useRef<HTMLDivElement | null>(null);`:

```ts
  useContentSizeReport(id, scrollRef, node.content);
```

`TextNode.tsx`, after the `scrollableRef` declaration (the note's text field is the one its preview renders; use the same variable the preview reads, `draft`):

```ts
  useContentSizeReport(id, scrollableRef, draft);
```

Import `useContentSizeReport` from `./contentSize` in both.

File and knowledge nodes fit like notes (spec section 1): run `grep -n "ScrollableContent ref=" src/webview/canvas/nodes/*.tsx`, and in the file node and the knowledge node components call `useContentSizeReport(id, <the ref passed to their ScrollableContent>, <the value their preview renders>)` the same way. A component with no `ScrollableContent` is left out; say so in the task report.

- [ ] **Step 3: The handler**

In `CanvasView.tsx`, next to the `skena:codeHeight` effect:

```ts
  // - mosaic auto-fit of outputs and notes: the rows (and an output's columns) its content needs, within the
  //   caps; past them the content scrolls. A node sized by hand keeps its size.
  useEffect(() => {
    const handler = (e: Event) => {
      if (!isMosaic(canvasRef.current)) return;
      const { id, width: needW, height: needH } = (e as CustomEvent<{ id: string; width: number; height: number }>).detail;
      const cur = canvasRef.current.nodes.find(n => n.id === id);
      if (!cur || cur.handSized || cur.type === 'code') return;
      const isOutput = canvasRef.current.nodes.some(o => o.type === 'code' && o.outputNodeId === id);
      if (!isOutput && !['text', 'file', 'knowledge'].includes(cur.type)) return;
      const width = isOutput ? spanW(colsFor(needW, OUTPUT_MAX_COLS)) : cur.width;
      const height = spanH(rowsFor(needH, FIT_MAX_ROWS));
      if (width === cur.width && height === cur.height) return;
      canvasRef.current = { ...canvasRef.current, nodes: canvasRef.current.nodes.map(n => n.id === id ? { ...n, width, height } : n) };
      setNodes(nds => nds.map(n => n.id === id ? { ...n, style: { ...n.style, width, height }, width, height } : n));
      runEngine({ nodeId: id }, { moverIds: [id], resized: [id] });
      scheduleSave();
    };
    window.addEventListener('skena:contentSize', handler);
    return () => window.removeEventListener('skena:contentSize', handler);
  }, [setNodes, runEngine, scheduleSave]);
```

Import `colsFor, rowsFor, OUTPUT_MAX_COLS, FIT_MAX_ROWS` from `mosaicLayout`.

- [ ] **Step 4: A new run's output starts one column wide**

The measured width can only show content wider than the box, so a narrower result would keep the old width. In the `skena:runOutput` handler, where an existing output's content is updated (the `if (out && n.id === out.id) return { ...n, data: { ...n.data, format: out.format, content: out.content ... } };` line in `setNodes` and the matching line in `mirrorOf`), on a mosaic canvas with a final status and a node not sized by hand, also set the width to `spanW(1)` (and `style.width` in the flow node). Write it once as a helper above `setNodes` in that handler:

```ts
      const narrow = isMosaic(canvasRef.current) && d.lastStatus !== 'running' && !!out
        && !canvasRef.current.nodes.find(n => n.id === out.id)?.handSized;
```

then in the flow-node branch `...(narrow ? { width: spanW(1), style: { ...n.style, width: spanW(1) } } : {})` and in `mirrorOf`'s node branch `...(narrow ? { width: spanW(1) } : {})`. The content report that follows widens it again to the columns its content needs.

- [ ] **Step 5: Typecheck, build, commit**

```bash
git add src/webview/canvas/nodes/contentSize.ts src/webview/canvas/nodes/CellNode.tsx src/webview/canvas/nodes/TextNode.tsx src/webview/canvas/CanvasView.tsx
git commit -m "feat(mosaic): outputs and notes fit their content in whole rows (outputs 1-3 columns)"
```

---

### Task 12: Shift+hjkl on a mosaic canvas

**Files:**
- Modify: `src/webview/canvas/CanvasView.tsx` (Shift+hjkl branch ~3929)

- [ ] **Step 1: The mosaic branch**

Inside `if (spaceSelectedRef.current.size > 0) {`, right after `pushHistory();`, add:

```ts
          if (isMosaic(canvasRef.current)) {
            // - J/K swap a pinned node with its neighbour in the column, H/L move it to the next column
            const key = e.key as 'H' | 'J' | 'K' | 'L';
            const from = new Map<string, { x: number; y: number }>();
            const to = new Map<string, { x: number; y: number }>();
            // - a pinned output moves with its code cell: the cell is what moves
            const cells = new Set([...spaceSelectedRef.current].map(id =>
              canvasRef.current.nodes.find(n => n.type === 'code' && n.outputNodeId === id)?.id ?? id));
            for (const id of cells) {
              const around = engineNodesOf({ nodeId: id });
              const cn = canvasRef.current.nodes.find(n => n.id === id);
              const p = around && cn && mosaicStep(around, id, key);
              if (cn && p) { from.set(id, { x: cn.x, y: cn.y }); to.set(id, p); }
            }
            if (to.size === 0) return;
            canvasRef.current = { ...canvasRef.current, nodes: canvasRef.current.nodes.map(cn => (to.has(cn.id) ? { ...cn, ...to.get(cn.id)! } : cn)) };
            setNodes(nds => nds.map(n => (to.has(n.id) ? { ...n, position: to.get(n.id)! } : n)));
            runEngineAfterMove(new Set(to.keys()), from);
            return;
          }
```

Import `mosaicStep` from `mosaicLayout`.

- [ ] **Step 2: Typecheck, build, commit**

```bash
git add src/webview/canvas/CanvasView.tsx
git commit -m "feat(mosaic): Shift+J/K swap a pinned node in its column, Shift+H/L move it a column"
```

---

### Task 13: MCP sizes on a mosaic canvas

**Files:**
- Modify: `src/extension/mcp/server.ts` (`canvasUpdateNode`, `canvasLayout`)

- [ ] **Step 1: Find where the tools write width and height**

Run: `grep -n "args.width\|args.height\|\.width = \|\.height = " src/extension/mcp/server.ts | head -20`

- [ ] **Step 2: Mark hand sizes**

At each place `canvasUpdateNode` or `canvasLayout` assigns a width or height from the call's arguments, add, right after the assignment, on the same node object `n`:

```ts
    // - on a mosaic canvas a size the caller sets is a hand size: whole cells, kept from auto-fit
    if (isMosaic(d)) { n.width = spanW(colsFor(n.width)); n.height = spanH(rowsFor(n.height)); n.handSized = true; }
```

(use the variable names the tool uses for the canvas and the node). The engine call that follows in the same tool lays the section out by the mosaic rules (Task 7).

- [ ] **Step 3: An MCP move is a drop, as a drag is**

The spec says MCP x/y is "a drop at that point", run by the same code as the webview. A drag passes the moved
nodes' previous positions (`draggedFrom`), so a column whose top node moved keeps its top row; the MCP tools
pass nothing, so the same move leaves an empty row 0. In `canvasUpdateNode` and `canvasLayout`, record each
moved node's x/y before the move, and on a mosaic canvas pass them to `applyEngine` as `draggedFrom`, keeping
only the entries whose old y lies in the section the engine lays out (as `runEngineAfterMove` does). Give
`applyEngine` an optional `draggedFrom` parameter that it puts into the `layoutSection` options. Test with a
scratch script against the built MCP bundle or the shared modules: a column E1 r0, E2 r1, E3 r2 with E1 moved
to row 2 ends E2 r0, E1 r1, E3 r2 (the webview drag's result).

- [ ] **Step 4: The section error text**

In `canvasAddSection`, the two "already starts at" messages print `snapGrid(y)`; on a mosaic canvas the y used
is `Math.round(y / laneMetricOf(d).step) * laneMetricOf(d).step`. Print that value instead (both messages).

- [ ] **Step 5: Rebuild the MCP bundle, typecheck, commit**

`npm run -s build` copies the bundle to `.vscode/skena-mcp.js`.

```bash
git add src/extension/mcp/server.ts
git commit -m "feat(mosaic): MCP sizes on a mosaic canvas are hand sizes in whole cells"
```

---

### Task 14: Checks on real data, harness, VSIX

**Files:** none in the repo (scratchpad scripts).

- [ ] **Step 1: All unit tests**

Run each `tests/*.mjs` with the command in its first line; compare with the counts before this branch (`git stash` is not needed: the counts are in the session log). Expected: the old suites unchanged, `mosaic-layout` 22, `mosaic-lanes` 3, `mosaic-engine` 1.

- [ ] **Step 2: Convert the factors copy**

Scratch script (in the session scratchpad, not the repo): bundle `src/shared/mosaicLayout.ts`, read the scratch copy `fe-proj.canvas`, `convertToMosaic` it, and check:
- no two non-group nodes overlap (boxes intersect with positive area), leaving out the members a folded section hides (they are stacked under its one row until it unfolds);
- every node's x is a multiple of 790 and y of 240; width = `spanW(k)`, height = `spanH(m)` for whole k, m;
- every output's y equals its code cell's y;
- every section's y is a multiple of 240.
Print the counts of each failure (expected 0) and the converted board size per section.

- [ ] **Step 3: Harness**

Load the converted copy in the headless harness (`harness-csp.html`), screenshot one section at 35 % zoom. Then post a `runOutput` that makes one output a row taller and check the nodes below it in that column move down 240 px and nothing else moves. Then drag a node from one section down into the next and check that no node of the target section moves above that section's top.

- [ ] **Step 4: Build the VSIX**

Only when the user asks. Bump `package.json` version, `npm run -s package`, commit the bump.
