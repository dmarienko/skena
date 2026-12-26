/**
 * CodeNode — editable code cell that runs on a bound kernel node.
 * Header has a Run button + status glyph; body is a Monaco (python) editor.
 * Run is disabled until the cell is connected to a kernel node (see kernelBinding).
 */

import React, { useCallback, useState, useEffect, useLayoutEffect, useRef, useMemo, memo } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { NodeProps, Handle, Position, NodeResizer, useStore, type Node as RFNode, type Edge } from '@xyflow/react';
import Editor, { BeforeMount, OnMount } from '@monaco-editor/react';
import type { editor as MonacoEditor } from 'monaco-editor';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js';
import { initVimMode } from 'monaco-vim';
import { CodeNode } from '../../../shared/types';
import { NodeLabelBadge } from '../../components/NodeLabelBadge';
import { NodeTagChips } from '../../components/NodeTagChips';
import { HANDLE_STYLE, ZOOM_WIDTH_CLASS, bandInsetPadding, baseBorderWidth, useZoomVars } from './nodeShared';
import { NodeBorder } from './NodeBorder';
import { nodeBorderColor } from '../palette';
import { makeCellKernelResolver } from '../../../shared/kernelBinding';
import { sortLanes, type SectionLane } from '../../../shared/sectionLanes';
import { bandStep, laneDisplay, sectionsAsLanes, toStoredY } from '../displayOffset';
import type { KernelRecord } from '../../../shared/types';
import { useLanes } from '../LanesContext';
import { useKernels } from '../KernelsContext';
import { G_BADGES_ATTR } from '../gChord';
import { KERNEL_PICKER_KEYS_ATTR } from '../../rail/KernelPicker';
import { ScrollableContent, setScrollPosition } from '../../components/ScrollableContent';
import { applyVimClipboard, patchVimNewlineAndIndent, patchVimLastLine, patchVimBlockCursorBlink, patchVimVisualCursor, patchVimExternalSelection, patchVimDeleteLastLine, patchVimJoin, bindSuggestNav } from './TextNode';
import { installJumpLabels, moveVimCursor } from '../editorJumpLabels';
import { isVsCodeKey, releaseVsCodeKeys } from '../vscodeKeys';
import { dropStrayCaret } from '../strayCaret';
import { bindEditorKey } from '../monacoKeys';
import { setNodeEditing } from './editingNodes';
import { dropLookup, requestDefinition, requestReferences } from './cellDefinition';
import { closeReferencePeek, openReferencePeek, referencePeekOpen } from './referencePeek';
import { openCellUri, peekBoxHeight, type ReferencesAnswer } from '../../../shared/findReferences';
import { ensureKernelCompletion, setActiveCodeCell } from './kernelCompletion';
import {
  CodeCellPreview, firstGlyphRect, previewGuides, previewLineRects, textContentRect,
  type CodeCellFont, type CodeCellMetrics,
} from './CodeCellPreview';
import { CodeMarks } from './CodeMarks';
import { codeMarks } from '../../../shared/codeMarks';
import { codeGutter, magicRange, LINE_DECORATIONS_WIDTH, LINE_NUMBERS_MIN_CHARS } from '../codeCellView';
import { defineCodeCellTheme, whenCodeTokenizerReady } from '../codeCellTheme';

function vscodePostMessage(msg: unknown) {
  (window as unknown as Record<string, { postMessage: (m: unknown) => void }>)['vscodeApi']?.postMessage(msg);
}

// - the editor options that decide where Monaco draws the line numbers and the first code glyph; the
// - preview's line-number column is computed from the same values (codeGutter)
function cellEditorLayout(font: CodeCellFont): MonacoEditor.IStandaloneEditorConstructionOptions {
  return {
    fontFamily:           font.family,
    fontSize:             font.size,
    fontLigatures:        true,   // - Monaco defaults OFF; enable so ligature/Nerd-Font glyphs match the preview
    lineHeight:           font.lineHeight,   // - explicit px so it matches the preview exactly
    lineNumbers:          'relative',
    lineNumbersMinChars:  LINE_NUMBERS_MIN_CHARS,
    lineDecorationsWidth: LINE_DECORATIONS_WIDTH,
    folding:              false,
    glyphMargin:          false,
  };
}

// - Monaco's widest-digit and space widths for the cell font, read once from a throwaway editor so the
// - preview's line-number column and guides use the numbers Monaco lays its own out with, before any
// - cell is opened. A cell's editor overwrites them with its own reading (rememberMetrics), in case
// - fonts loaded since.
let metricsCache: { key: string; metrics: CodeCellMetrics } | null = null;
function fontKey(font: CodeCellFont): string {
  return `${font.family}|${font.size}|${font.lineHeight}`;
}
function rememberMetrics(font: CodeCellFont, info: MonacoEditor.FontInfo): void {
  metricsCache = { key: fontKey(font), metrics: { maxDigitWidth: info.maxDigitWidth, spaceWidth: info.spaceWidth } };
}
function monacoFontMetrics(font: CodeCellFont): CodeCellMetrics {
  const key = fontKey(font);
  if (metricsCache?.key === key) return metricsCache.metrics;
  let metrics: CodeCellMetrics = { maxDigitWidth: font.size * 0.6, spaceWidth: font.size * 0.6 };
  const host = document.createElement('div');
  host.style.cssText = 'position:absolute;left:-10000px;top:0;width:200px;height:60px;visibility:hidden';
  document.body.appendChild(host);
  try {
    const ed = monaco.editor.create(host, { ...cellEditorLayout(font), value: '', minimap: { enabled: false } });
    const info = ed.getOption(monaco.editor.EditorOption.fontInfo);
    metrics = { maxDigitWidth: info.maxDigitWidth, spaceWidth: info.spaceWidth };
    const model = ed.getModel();
    ed.dispose();
    model?.dispose();
  } catch (err) {
    console.warn('[skena] could not measure the code cell font, line numbers may be off by a few px', err);
  }
  host.remove();
  metricsCache = { key, metrics };
  return metrics;
}

// - flip with localStorage.setItem('skena.debugCodeSwap', '1') in the webview devtools — no rebuild
function debugCodeSwap(): boolean {
  return localStorage.getItem('skena.debugCodeSwap') === '1';
}

function nearestByTop(root: Element, selector: string, top: number, within: number): Element | null {
  let best: Element | null = null;
  let bestD = within;
  for (const el of Array.from(root.querySelectorAll(selector))) {
    const d = Math.abs(el.getBoundingClientRect().top - top);
    if (d <= bestD) { bestD = d; best = el; }
  }
  return best;
}

type LineRects = { glyph: DOMRect | null; number: DOMRect | null };
type GuideRects = { xs: number[]; active: number };
type ViewRects = { lines: LineRects[]; guides: GuideRects };

// - screen rects of the first non-blank glyph and of the line number on every line of the editor (null
// - where the line is blank or not rendered), its indentation guides, and the canvas zoom (screen px
// - per editor px)
function editorRects(ed: MonacoEditor.IStandaloneCodeEditor): ViewRects & { zoom: number } {
  const dom = ed.getDomNode();
  const lineCount = ed.getModel()?.getLineCount() ?? 0;
  if (!dom) return { lines: [], guides: { xs: [], active: 0 }, zoom: 1 };
  const box = dom.getBoundingClientRect();
  const zoom = dom.offsetWidth > 0 ? box.width / dom.offsetWidth : 1;
  const half = ed.getOption(monaco.editor.EditorOption.lineHeight) * zoom / 2;
  const lines: LineRects[] = [];
  for (let i = 0; i < lineCount; i++) {
    const pos = ed.getScrolledVisiblePosition({ lineNumber: i + 1, column: 1 });
    const top = pos ? box.top + pos.top * zoom : NaN;
    const viewLine = pos ? nearestByTop(dom, '.view-lines .view-line', top, half) : null;
    const num = pos ? nearestByTop(dom, '.margin-view-overlays .line-numbers', top, half) : null;
    lines.push({ glyph: viewLine ? firstGlyphRect(viewLine) : null, number: num ? textContentRect(num) : null });
  }
  const guideEls = Array.from(dom.querySelectorAll('.core-guide-indent'));
  return {
    lines, zoom,
    guides: { xs: guideEls.map(el => el.getBoundingClientRect().left), active: guideEls.filter(el => el.classList.contains('indent-active')).length },
  };
}

function previewRects(root: Element | null, lineCount: number): ViewRects {
  if (!root) return { lines: [], guides: { xs: [], active: 0 } };
  const lines: LineRects[] = [];
  for (let i = 0; i < lineCount; i++) lines.push(previewLineRects(root, i));
  return { lines, guides: previewGuides(root) };
}

// - enter: both views measured just before the preview is taken away. leave: the editor measured just
// - before it goes; the preview is measured once it is back.
type SwapLog =
  | { direction: 'enter'; report: Record<string, unknown> }
  | { direction: 'leave'; leftAt: number; zoom: number; editor: ViewRects };

// - editor minus preview per line, in screen px (null where either has nothing to measure), the largest
// - absolute value of each, and the guides of both
function swapReport(preview: ViewRects, editor: ViewRects): Record<string, unknown> {
  const round = (v: number) => +v.toFixed(2);
  const diff = (pick: (r: LineRects) => DOMRect | null, axis: 'left' | 'top') => editor.lines.map((e, i) => {
    const a = pick(e), b = preview.lines[i] ? pick(preview.lines[i]) : null;
    return a && b ? round(a[axis] - b[axis]) : null;
  });
  const maxAbs = (vs: (number | null)[]) => vs.reduce<number>((m, v) => v === null ? m : Math.max(m, Math.abs(v)), 0);
  const glyphDy = diff(r => r.glyph, 'top'), glyphDx = diff(r => r.glyph, 'left');
  const numberDy = diff(r => r.number, 'top'), numberDx = diff(r => r.number, 'left');
  const xs = (g: GuideRects) => [...new Set(g.xs.map(round))].sort((a, b) => a - b);
  return {
    maxAbs: { glyphDy: maxAbs(glyphDy), glyphDx: maxAbs(glyphDx), numberDy: maxAbs(numberDy), numberDx: maxAbs(numberDx) },
    glyphDy, glyphDx, numberDy, numberDx,
    guides: {
      preview: { count: preview.guides.xs.length, active: preview.guides.active, xs: xs(preview.guides) },
      editor:  { count: editor.guides.xs.length,  active: editor.guides.active,  xs: xs(editor.guides) },
    },
  };
}

// - Monaco overflow widgets (suggest/hover/signature) render with position:fixed. React
// - Flow's viewport transform would make "fixed" relative to the zoomed pane, hiding them
// - off-screen — so anchor them to a body-level container that has no transformed ancestor.
function overflowWidgetsRoot(): HTMLElement {
  let el = document.getElementById('skena-monaco-overflow');
  if (!el) {
    el = document.createElement('div');
    el.id = 'skena-monaco-overflow';
    el.className = 'monaco-editor';   // - Monaco styles its widgets under this class
    el.style.position = 'absolute';
    el.style.zIndex = '2000';
    document.body.appendChild(el);
  }
  return el;
}

// - one resolver per store snapshot: this selector runs once per code node per store change, so the
//   node index is built once and shared instead of once per node
let resolverKey: { nodes: unknown; edges: unknown; lanes: unknown; kernels: unknown; step: number } | null = null;
let resolverFn: ((cellId: string) => string | null) | null = null;
function cellKernelResolver(nodes: RFNode[], edges: Edge[], lanes: SectionLane[], kernels: KernelRecord[], step: number): (cellId: string) => string | null {
  if (!resolverFn || !resolverKey || resolverKey.nodes !== nodes || resolverKey.edges !== edges || resolverKey.lanes !== lanes || resolverKey.kernels !== kernels || resolverKey.step !== step) {
    // - React Flow holds the drawn positions (displayOffset.ts); the section rule reads the stored ones
    const asLanes = sectionsAsLanes(sortLanes(lanes));
    const disp = laneDisplay(asLanes, step);
    resolverFn = makeCellKernelResolver({
      nodes:    nodes.map(n => ({ id: n.id, type: n.type ?? '', y: toStoredY(asLanes, disp, n.position.y), x: n.position.x })),
      edges:    edges.map(e => ({ fromNode: e.source, toNode: e.target })),
      sections: lanes,
      kernels,
    });
    resolverKey = { nodes, edges, lanes, kernels, step };
  }
  return resolverFn;
}

function CodeNodeInner({ data, id, selected }: NodeProps): JSX.Element {
  const node = data as unknown as CodeNode & { accentColor?: string };
  const bw = baseBorderWidth(1.5);
  const zoomVars = useZoomVars();
  const borderColor = nodeBorderColor('code', node.accentColor);
  const [code, setCode] = useState(node.code ?? '');
  const marks = useMemo(() => codeMarks(code), [code]);
  // - how far the code is scrolled, in canvas px: the pins of the # %% marks follow it
  const [codeScroll, setCodeScroll] = useState(0);
  // - editing: the editor is mounted. editorShown: it has tokenized and painted its lines, so the
  // - preview laid over it until then can go
  const [editing, setEditing] = useState(false);
  // - the focus frame takes the edit colour while the editor is open
  useEffect(() => { setNodeEditing(id, editing); return () => setNodeEditing(id, false); }, [id, editing]);
  const [editorShown, setEditorShown] = useState(false);
  // - use the VS Code editor font (family + size) so the Monaco editor matches the
  // - preview. These vars ARE injected into webviews (unlike the editor colour vars).
  const editorFont = useMemo<CodeCellFont>(() => {
    const cs = getComputedStyle(document.body);
    const family = cs.getPropertyValue('--vscode-editor-font-family').trim() || 'monospace';
    const size   = parseInt(cs.getPropertyValue('--vscode-editor-font-size'), 10) || 12;
    // - explicit px line height (Monaco rounds a <8 multiplier to px). Use the SAME px for
    // - the editor and the preview so preview<->edit don't grow.
    const lineHeight = Math.round(size * 1.3);
    return { family, size, lineHeight };
  }, []);
  const metrics = monacoFontMetrics(editorFont);
  // - when the current open started (performance.now()), for the debug log
  const enterAtRef = useRef(0);
  const startEdit = useCallback(() => {
    setEditing(prev => {
      if (!prev) enterAtRef.current = performance.now();
      return true;
    });
  }, []);

  // - re-sync from an external write (MCP / disk reload) — React Flow keeps this
  // - instance by id, so a changed data.code prop would otherwise leave `code` stale.
  useEffect(() => { setCode(node.code ?? ''); }, [node.code]);

  const lanes = useLanes();
  const kernelsCtx = useKernels();
  // - selector returns a primitive (kernel id | null), so default Object.is equality is safe
  const bound = useStore(s => cellKernelResolver(s.nodes, s.edges, lanes, kernelsCtx, bandStep(s.transform[2]))(id));

  // - upstream: the cells feeding this one run first when their status is not ok (Alt+Shift+J in the editor)
  const run = useCallback((upstream = false) => {
    // - no kernel: the canvas opens the section's kernel picker and runs the cell once one is bound
    if (!bound) { window.dispatchEvent(new CustomEvent('skena:needKernel', { detail: { id, code, upstream } })); return; }
    vscodePostMessage({ type: 'runCell', cellNodeId: id, code, upstream, sentAt: Date.now() });
  }, [bound, id, code]);

  // - the editor's key bindings capture their callback once at mount, so route through a ref
  // - kept fresh with the latest `run` (which closes over bound/code).
  const runRef = useRef(run);
  useEffect(() => { runRef.current = run; }, [run]);

  const isRunning = node.lastStatus === 'running';
  const isRunningRef = useRef(isRunning);
  useEffect(() => { isRunningRef.current = isRunning; }, [isRunning]);
  // - while it runs: when the run started (the host's mark, CodeNode.lastRun) and how long it has run,
  //   the clock ticking once a second only while it runs
  const runStart = isRunning && typeof node.lastRun === 'number' ? node.lastRun : null;
  // - after a run (ok or error): when it started and how long it took, kept on the cell (CodeNode.lastTook)
  const took = !isRunning && (node.lastStatus === 'ok' || node.lastStatus === 'error') && typeof node.lastRun === 'number' && typeof node.lastTook === 'number'
    ? { start: node.lastRun - node.lastTook, ms: node.lastTook }
    : null;
  const [clockNow, setClockNow] = useState(() => Date.now());
  useEffect(() => {
    if (runStart === null) return;
    setClockNow(Date.now());
    const t = setInterval(() => setClockNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [runStart]);
  // - interrupt (SIGINT) the kernel running this cell; the host resolves the bound kernel.
  // - `confirm` asks the host for a modal first (used by the Ctrl+C hotkey, which is easy to mishit).
  const interrupt = useCallback((confirm: boolean) => {
    vscodePostMessage({ type: 'interruptCell', cellNodeId: id, confirm });
  }, [id]);
  const interruptRef = useRef(interrupt);
  useEffect(() => { interruptRef.current = interrupt; }, [interrupt]);

  // - right-click menu (portal'd to body so React Flow's viewport transform doesn't offset it)
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(null); };
    window.addEventListener('mousedown', onDown, { capture: true });
    return () => window.removeEventListener('mousedown', onDown, { capture: true });
  }, [menu]);
  const onContextMenu = useCallback((e: React.MouseEvent) => {
    if (editing) return;   // - in edit mode let Monaco show its own context menu
    e.preventDefault(); e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY });
  }, [editing]);

  const editorRef = useRef<Parameters<OnMount>[0] | null>(null);
  // - the vim adapter of the open editor (moveVimCursor needs it)
  const vimRef = useRef<ReturnType<typeof initVimMode> | null>(null);
  // - where the next editor opens its cursor (go to definition); the saved view state otherwise
  const pendingCursorRef = useRef<{ line: number; col: number } | null>(null);
  // - leader g's note in the cell (no definition found …); gone on the next key
  const [note, setNote] = useState<string | null>(null);
  // - the cell's height while its reference peek is open (leader z), drawn over what lies below; null: its own
  const [peekBox, setPeekBox] = useState<number | null>(null);
  const vimStatusRef = useRef<HTMLDivElement | null>(null);
  const nodeElRef = useRef<HTMLDivElement | null>(null);
  // - what this cell's text needs right now, in px: Monaco's content height plus the chrome around
  // - it (header, node borders, vim status bar). Both boxes are read off the live DOM on EVERY
  // - call. A chrome measured once after mount is taken before Monaco has sized itself to its
  // - flex container (automaticLayout observes asynchronously), so the editor box reads back far
  // - too short and the chrome far too tall — every cell then grew on its first keystroke. Two
  // - offsetHeight reads per keystroke cost nothing. The same expression also SHRINKS an
  // - oversized cell: fewer lines, smaller need, and the engine steps the height back down.
  const reportHeight = useCallback(() => {
    const ed = editorRef.current;
    if (!ed) return;
    // - the open peek's lines are the editor's content too, not the cell's text
    if (referencePeekOpen(ed)) return;
    const dom = ed.getDomNode();
    const box = nodeElRef.current?.closest('.react-flow__node') as HTMLElement | null;
    if (!dom || !box) return;
    const chrome = box.offsetHeight - dom.offsetHeight;
    if (dom.offsetHeight <= 0 || box.offsetHeight <= 0 || chrome <= 0) return;
    const content = ed.getContentHeight();
    const need = content + chrome;
    // - flip with localStorage.setItem('skena.debugCodeHeight', '1') in the webview devtools — no rebuild
    if (localStorage.getItem('skena.debugCodeHeight') === '1') console.debug('[skena codeHeight]', { id, box: box.offsetHeight, dom: dom.offsetHeight, content, need });
    window.dispatchEvent(new CustomEvent('skena:codeHeight', { detail: { id, height: need } }));
  }, [id]);
  // - cursor + scroll position, preserved across edit → preview → edit so re-entering
  // - the cell lands where you left off instead of at line 1
  const savedViewState = useRef<MonacoEditor.ICodeEditorViewState | null>(null);
  const magicDecoRef = useRef<string[]>([]);
  // - the preview's scroll box: the editor opens at its scroll offset so the text does not move
  const previewElRef = useRef<HTMLDivElement | null>(null);
  // - the shown code's scroll, while there are marks to keep level with their lines
  const hasMarks = marks.length > 0;
  // - read by the editor's scroll listener, which is added once per editor
  const hasMarksRef = useRef(hasMarks);
  hasMarksRef.current = hasMarks;
  useEffect(() => {
    const el = previewElRef.current;
    if (!el || !hasMarks) return;
    const on = () => setCodeScroll(el.scrollTop);
    on();
    el.addEventListener('scroll', on, { passive: true });
    return () => el.removeEventListener('scroll', on);
  }, [hasMarks, editing, editorShown]);
  // - whether the last editor saw a cursor move: Monaco draws the active indentation guide only after
  // - one, so the preview draws it only then too. Set from the editor's first event, restore included.
  const cursorMovedRef = useRef(false);
  // - debug log of the current swap, finished in the layout effect below once the swap is committed
  const swapLogRef = useRef<SwapLog | null>(null);
  const onEditorMount = useCallback<OnMount>((editorInstance, monacoInstance) => {
    editorRef.current = editorInstance;
    // - a cell with no marks has nothing to keep level with its lines: no render per scroll frame
    editorInstance.onDidScrollChange(e => { if (e.scrollTopChanged && hasMarksRef.current) setCodeScroll(e.scrollTop); });
    const mountedAt = performance.now();
    rememberMetrics(editorFont, editorInstance.getOption(monacoInstance.editor.EditorOption.fontInfo));
    cursorMovedRef.current = false;
    editorInstance.onDidChangeCursorPosition(() => { cursorMovedRef.current = true; });
    // - the focused cell is the completion target (provider is global per Monaco); also refresh
    // - the clipboard cache from the host so vim `p` / Ctrl+V paste the current system clipboard
    editorInstance.onDidFocusEditorText(() => {
      setActiveCodeCell(id);
      vscodePostMessage({ type: 'requestClipboardRead' });
    });

    // - colour IPython magic / shell lines (%, %%, !) distinctly — they aren't valid
    // - Python so the python grammar mis-tokenises them; decorate the magic token.
    const refreshMagic = () => {
      const model = editorInstance.getModel();
      if (!model) return;
      const decos: MonacoEditor.IModelDeltaDecoration[] = [];
      for (let ln = 1; ln <= model.getLineCount(); ln++) {
        const m = magicRange(model.getLineContent(ln));
        if (m) {
          decos.push({
            range: new monacoInstance.Range(ln, m[0] + 1, ln, m[1] + 1),
            options: { inlineClassName: 'skena-magic' },
          });
        }
      }
      magicDecoRef.current = editorInstance.deltaDecorations(magicDecoRef.current, decos);
    };
    editorInstance.onDidChangeModelContent(refreshMagic);
    refreshMagic();
    // - run bindings (this editor only, monacoKeys): fire from ANY vim mode and do NOT change it,
    // - so you can type in insert mode, run, and keep typing. Shift+Enter / Ctrl+Enter /
    // - Alt+R / Alt+J run the cell alone; Alt+Shift+J runs the cells feeding it first. Only here, in
    // - the editor: on a selected cell Shift+Alt+J pans the canvas (CanvasView panCapture).
    const bindRun = (keybinding: number, upstream = false) => bindEditorKey(editorInstance, keybinding, () => runRef.current(upstream));
    bindRun(monacoInstance.KeyMod.Shift   | monacoInstance.KeyCode.Enter);
    bindRun(monacoInstance.KeyMod.CtrlCmd | monacoInstance.KeyCode.Enter);
    bindRun(monacoInstance.KeyMod.Alt     | monacoInstance.KeyCode.KeyR);
    bindRun(monacoInstance.KeyMod.Alt     | monacoInstance.KeyCode.KeyJ);
    bindRun(monacoInstance.KeyMod.Alt     | monacoInstance.KeyMod.Shift | monacoInstance.KeyCode.KeyJ, true);

    bindSuggestNav(editorInstance, monacoInstance);
    releaseVsCodeKeys(monacoInstance);
    // - vim mode (same editor experience as text nodes); status bar shows the mode
    const vimMode = initVimMode(editorInstance, vimStatusRef.current ?? undefined);
    vimRef.current = vimMode;
    // - wire vim y/p to the host clipboard relay (webview sandbox blocks navigator.clipboard);
    // - MUST run after initVimMode (which can recreate the register controller). Also patch
    // - vim o/O newline. Both operate on monaco-vim's global singleton.
    applyVimClipboard();
    patchVimNewlineAndIndent();
    patchVimLastLine();
    patchVimBlockCursorBlink();
    patchVimVisualCursor();
    patchVimExternalSelection();
    patchVimDeleteLastLine();
    patchVimJoin();
    // - any key clears the note and drops a lookup still running. Added before the jump labels' listener
    //   on the same container at capture, so it runs first and sees a leader they stop
    const container = editorInstance.getContainerDomNode();
    const onAnyKey = (e: KeyboardEvent) => { setNote(null); dropLookup(id, e.timeStamp); };
    container.addEventListener('keydown', onAnyKey, { capture: true });
    editorInstance.onDidDispose(() => container.removeEventListener('keydown', onAnyKey, { capture: true }));
    // - leader z: the peek opens in the editor, the cell drawn tall enough for it
    const openPeek = (answer: ReferencesAnswer) => {
      const height = () => peekBoxHeight(
        nodeElRef.current?.offsetHeight ?? 0,
        editorInstance.getLayoutInfo().height,
        editorInstance.getOption(monacoInstance.editor.EditorOption.lineHeight),
      );
      openReferencePeek(editorInstance, id, answer, height, px => {
        flushSync(() => setPeekBox(px));
        if (editorInstance.getModel()) editorInstance.layout();
      });
    };
    installJumpLabels(editorInstance, vimMode, {
      onLookup: what => (what === 'definition' ? requestDefinition(editorInstance, id, setNote) : requestReferences(editorInstance, id, setNote, openPeek)),
    });
    if (savedViewState.current) editorInstance.restoreViewState(savedViewState.current);
    // - the preview is still on screen over the editor; start at its scroll offset (it shares the
    // - editor's font and line height, so the offsets map 1:1) so nothing moves when it goes
    const previewEl = previewElRef.current;
    if (previewEl) {
      editorInstance.setScrollTop(previewEl.scrollTop);
      editorInstance.setScrollLeft(previewEl.scrollLeft);
    }
    // - opened by go to definition: the definition's line, scrolled into view, over the preview's offset
    const cursor = pendingCursorRef.current;
    pendingCursorRef.current = null;
    if (cursor) {
      moveVimCursor(editorInstance, vimMode, cursor);
      editorInstance.revealPositionInCenterIfOutsideViewport({ lineNumber: cursor.line, column: cursor.col });
    }
    editorInstance.focus();

    // - take the preview away once the editor has its tokens (colours and the bracket pairs Monaco
    // - reads from them) and has painted them. Any key, click or edit takes it away at once:
    // - from then on the editor shows something the preview does not.
    let revealed = false;
    const reveal = (by: 'painted' | 'input' | 'timeout') => {
      if (revealed || !editorInstance.getModel()) return;
      revealed = true;
      if (debugCodeSwap()) {
        const lines = editorInstance.getModel()?.getLineCount() ?? 1;
        const ed = editorRects(editorInstance);
        swapLogRef.current = {
          direction: 'enter',
          report: {
            id, direction: 'enter', zoom: +ed.zoom.toFixed(4), revealedBy: by,
            mountMs: Math.round(mountedAt - enterAtRef.current),
            contentLeft: { preview: codeGutter(lines, monacoFontMetrics(editorFont).maxDigitWidth).contentLeft, editor: editorInstance.getLayoutInfo().contentLeft },
            ...swapReport(previewRects(previewElRef.current, lines), ed),
          },
        };
      }
      setEditorShown(true);
    };
    const revealOnInput = [
      editorInstance.onKeyDown(() => reveal('input')),
      editorInstance.onMouseDown(() => reveal('input')),
      editorInstance.onDidChangeModelContent(() => reveal('input')),
    ];
    // - never keep the preview up longer than this, whatever the tokenizer does
    const revealTimer = setTimeout(() => reveal('timeout'), 1000);
    editorInstance.onDidDispose(() => {
      clearTimeout(revealTimer);
      revealOnInput.forEach(d => d.dispose());
    });
    // - once the tokenizer of the code theme is in place, forceTokenization (TextModel.tokenization, not in
    // - Monaco's typings) tokenizes every line now instead of in idle time, and marks the model fully
    // - tokenized so the bracket colours switch to the token-aware ones. Two frames later Monaco has painted them.
    whenCodeTokenizerReady()
      .then(() => {
        const model = editorInstance.getModel();
        if (model) (model as unknown as { tokenization: { forceTokenization(line: number): void } }).tokenization.forceTokenization(model.getLineCount());
      })
      .catch(err => console.warn('[skena] code cell tokenization', err))
      .then(() => requestAnimationFrame(() => requestAnimationFrame(() => reveal('painted'))));

    const leaveEdit = () => {
      // - save cursor+scroll only while the editor is still alive; a disposed editor's
      // - saveViewState() returns null and would wipe the saved position (reset to line 1)
      if (!editorInstance.getModel()) return;
      const vs = editorInstance.saveViewState();
      if (vs) savedViewState.current = vs;
      // - hand the editor's scroll offset to the preview so it keeps the same visible frame
      // - (the preview shares the editor font + line-height, so scrollTop maps 1:1)
      setScrollPosition(`${id}-code`, editorInstance.getScrollTop());
      // - the preview draws with the editor's tokenizer, loaded by now, so it is complete in its first frame
      if (debugCodeSwap()) {
        const ed = editorRects(editorInstance);
        swapLogRef.current = { direction: 'leave', leftAt: performance.now(), zoom: +ed.zoom.toFixed(4), editor: ed };
      }
      setEditing(false);
      setEditorShown(false);
      setNote(null);
      setPeekBox(null);
      // - once the editor is off the page its caret is left behind (strayCaret)
      requestAnimationFrame(dropStrayCaret);
    };
    // - click / tab away from the editor → leave edit mode back to the preview. BUT a blur
    // - into the vim command/search prompt (`/`, `?`, `:` — monaco-vim renders it into our
    // - status bar) is still "editing"; defer so activeElement is the new target, and stay.
    // - Skip entirely if the editor was already disposed (e.g. Esc-exit already ran leaveEdit).
    // - The reference peek's list and preview are inside the editor's own DOM: focus going there is a
    //   text blur that stays, and focus leaving them is a widget blur only. Both blurs of one move run once.
    let blurQueued = false;
    const leaveIfFocusLeft = () => {
      if (blurQueued) return;
      blurQueued = true;
      setTimeout(() => {
        blurQueued = false;
        if (!editorInstance.getModel()) return;
        const active = document.activeElement;
        if (vimStatusRef.current && vimStatusRef.current.contains(active)) return;
        if (active && editorInstance.getDomNode()?.contains(active)) return;
        leaveEdit();
      }, 0);
    };
    editorInstance.onDidBlurEditorText(() => {
      dropLookup(id, performance.now());
      leaveIfFocusLeft();
    });
    editorInstance.onDidBlurEditorWidget(leaveIfFocusLeft);

    // - Esc exits edit mode only from vim NORMAL mode (INSERT/VISUAL just return to normal).
    // - Track the mode from the status bar; MutationObserver runs as a microtask so inside
    // - onKeyDown `vimIsEditing` still holds the pre-key state (same trick as TextNode).
    let vimIsEditing = false;
    if (vimStatusRef.current) {
      const obs = new MutationObserver(() => {
        const t = vimStatusRef.current?.textContent ?? '';
        vimIsEditing = t.includes('INSERT') || t.includes('VISUAL') || t.includes('REPLACE');
      });
      obs.observe(vimStatusRef.current, { childList: true, subtree: true, characterData: true });
      editorInstance.onDidDispose(() => obs.disconnect());
    }
    editorInstance.onKeyDown(e => {
      // - with the reference peek open the first Esc closes it, the next one leaves the editor
      if (e.browserEvent.key === 'Escape' && !vimIsEditing && !closeReferencePeek(editorInstance)) leaveEdit();
    });
  }, [id, editorFont]);

  // - a freshly-created code cell (autoEdit) or Enter-on-selected fires skena:enterEdit → edit mode.
  //   Go to definition adds a cursor: the editor opens there, or an open one moves there. `taken` tells
  //   the sender the cell has mounted and got it.
  useEffect(() => {
    const onEnter = (e: Event) => {
      const d = (e as CustomEvent<{ id: string; cursor?: { line: number; col: number }; taken?: boolean }>).detail;
      if (d?.id !== id) return;
      d.taken = true;
      const ed = editorRef.current;
      if (d.cursor && ed?.getModel() && vimRef.current) {
        moveVimCursor(ed, vimRef.current, d.cursor);
        ed.revealPositionInCenterIfOutsideViewport({ lineNumber: d.cursor.line, column: d.cursor.col });
        ed.focus();
        return;
      }
      if (d.cursor) pendingCursorRef.current = d.cursor;
      startEdit();
    };
    window.addEventListener('skena:enterEdit', onEnter);
    return () => window.removeEventListener('skena:enterEdit', onEnter);
  }, [id, startEdit]);

  // - while the node is selected (preview mode): Enter → edit; the run combos run in
  // - place. Capture phase so Alt+J/R beat the spatial-nav handler. (In edit mode the
  // - editor's own key bindings above handle the same combos.)
  useEffect(() => {
    if (!selected || editing) return;
    const onKey = (e: KeyboardEvent) => {
      // - don't hijack keys while the user is typing somewhere else (chat input, search,
      // - another Monaco) — this node can stay React-Flow-"selected" in the background.
      // - check both the event target and the focused element, and any enclosing editor.
      const inField = (el: HTMLElement | null) => !!el && (
        el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable ||
        !!el.closest?.('textarea, input, [contenteditable="true"], .monaco-editor')
      );
      if (inField(e.target as HTMLElement | null) || inField(document.activeElement as HTMLElement | null)) return;
      // - while the g badges are shown the next key is theirs; this listener may run before theirs
      if (document.documentElement.hasAttribute(G_BADGES_ATTR) || document.documentElement.hasAttribute(KERNEL_PICKER_KEYS_ATTR)) return;
      // - Ctrl/Cmd+C interrupts a RUNNING cell (host shows a confirm — it's easy to mishit). Only
      // - fires when this cell is running; otherwise it falls through (no node-copy binding here).
      if (isRunningRef.current && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === 'c' || e.key === 'C')) {
        e.preventDefault(); e.stopPropagation();
        interruptRef.current(true);
        return;
      }
      const runCombo =
        (e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey && ['r', 'R', 'j', 'J'].includes(e.key)) ||
        ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === 'Enter') ||
        (e.shiftKey && !e.altKey && e.key === 'Enter');
      if (runCombo) { e.preventDefault(); e.stopPropagation(); runRef.current(); return; }
      if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); startEdit(); return; }
      // - vim `o`: open a new code cell below, chained to this one. CanvasView computes a
      // - non-overlapping position (it has the full node list) and creates node + edge.
      if (e.key === 'o' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault(); e.stopPropagation();
        window.dispatchEvent(new CustomEvent('skena:addCodeBelow', { detail: { sourceId: id } }));
      }
      // - vim `O`: a new code cell in this one's place, chained into it; this one and what is under it move down
      if (e.key === 'O' && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault(); e.stopPropagation();
        window.dispatchEvent(new CustomEvent('skena:addCodeAbove', { detail: { sourceId: id } }));
      }
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [selected, editing, startEdit]);

  const isDark = document.body.classList.contains('vscode-dark') ||
                 document.body.classList.contains('vscode-high-contrast');

  const beforeMount = useCallback<BeforeMount>((monacoInstance) => {
    // - register the kernel-backed completion provider once (idempotent)
    ensureKernelCompletion(monacoInstance);
    // - the preview draws its tokens with the same colours (codeCellTheme)
    defineCodeCellTheme(isDark);
  }, [isDark]);

  // - finish the debug log of a swap in the commit that takes the preview away (enter) or brings it
  // - back (leave): ms is the time from the request to this commit
  useLayoutEffect(() => {
    const log = swapLogRef.current;
    if (!log) return;
    if (log.direction === 'enter' && editorShown) {
      swapLogRef.current = null;
      // - one JSON line, so the whole report can be copied out of the console without expanding it
      console.debug('[skena codeSwap] ' + JSON.stringify({ ...log.report, ms: Math.round(performance.now() - enterAtRef.current) }));
    } else if (log.direction === 'leave' && !editing) {
      swapLogRef.current = null;
      console.debug('[skena codeSwap] ' + JSON.stringify({
        id, direction: 'leave', zoom: log.zoom,
        ms: Math.round(performance.now() - log.leftAt),
        ...swapReport(previewRects(previewElRef.current, log.editor.lines.length), log.editor),
      }));
    }
  }, [editing, editorShown]);

  const status = node.lastStatus;
  // - a running cell shows its clock (start · time run) and the ■ button instead of a glyph
  const glyph = status === 'ok' ? '✓' : status === 'error' ? '✗' : '';

  return (
    <>
      {/* - as tall as the header bar (24 px under the top border and the band inset), so its bottom meets the bar's line */}
      <NodeLabelBadge label={node.nodeLabel} height={`calc(24px + ${bw} + var(--skena-band-extra))`} vars={zoomVars} />
      <NodeTagChips id={id} node={node} />
      <CodeMarks marks={marks} lineHeight={editorFont.lineHeight} scrollTop={codeScroll} height={Number(node.height ?? 0)} zoomVars={zoomVars} />
      <div
        ref={nodeElRef}
        className={`skena-node ${ZOOM_WIDTH_CLASS} skena-node--code${peekBox !== null ? ' skena-code-peek' : ''}`}
        onContextMenu={onContextMenu}
        style={{
          ...zoomVars,
          border:        `${bw} solid ${borderColor}`,
          padding:       bandInsetPadding(),
          height:        peekBox ?? '100%',
          display:       'flex',
          flexDirection: 'column',
          borderRadius:  6,
          overflow:      'hidden',
          background:    'var(--vscode-editorWidget-background)',
        }}
      >
        {/* - padding clears the corner resize handle (left) and the 34px label badge (right).
            - Fixed height: the status glyphs (✓ ✗) and the ■ button come from different fonts, and
              a height taken from their line boxes moved the editor below whenever the status changed */}
        <div style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 6, padding: '3px 40px 3px 14px', fontSize: 12, borderBottom: `1px solid ${borderColor}`, height: 24, boxSizing: 'border-box', flexShrink: 0, overflow: 'hidden' }}>
          {isRunning && <div className="skena-run-line" />}
          {/* - ▶ while idle, ■ while running: the one button the cell's state allows */}
          {!isRunning && (
            <button
              onClick={e => { e.stopPropagation(); run(); }}
              disabled={!bound}
              title={bound ? 'Run on bound kernel (Shift+Enter)' : 'Connect this cell to a kernel node, or bind a kernel to its section, to run'}
              style={{ cursor: bound ? 'pointer' : 'not-allowed', background: 'transparent', border: 'none', color: bound ? borderColor : '#6b7280', fontSize: 13, padding: 0 }}
            >▶</button>
          )}
          {isRunning && (
            <button
              onClick={e => { e.stopPropagation(); interrupt(false); }}
              title="Interrupt execution (Ctrl+C)"
              style={{ cursor: 'pointer', background: 'transparent', border: 'none', color: '#e5484d', fontSize: 12, padding: 0, lineHeight: 1 }}
            >■</button>
          )}
          <span style={HEAD_TEXT}>{node.language ?? 'python'}</span>
          {runStart !== null && (
            <span title={`started ${new Date(runStart).toLocaleString()}`} style={{ ...HEAD_TEXT, ...RUNNING_CLOCK, marginLeft: 'auto' }}>
              {clockTime(runStart)} · {runningFor(clockNow - runStart)}
            </span>
          )}
          {took !== null && (
            <span title={`started ${new Date(took.start).toLocaleString()}, took ${tookFor(took.ms)}`} style={{ ...HEAD_TEXT, marginLeft: 'auto' }}>
              {clockTime(took.start)} · {tookFor(took.ms)}
            </span>
          )}
          <span title={status ?? ''} style={{ marginLeft: runStart !== null || took !== null ? 0 : 'auto', color: status === 'error' ? '#e5484d' : borderColor, fontSize: 14 }}>{glyph}</span>
        </div>
        {/* - one box for the editor and the preview. The preview always fills it absolutely, so laying
            it over the editor while the editor is being created changes nothing about its own box (its
            scroll offset stays). The editor below keeps its size, so Monaco measures and lays out as
            usual and can take focus; background inherit makes the preview hide it */}
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', position: 'relative', background: 'inherit' }}>
          {editing && (
            /* - nodrag/nowheel: let Monaco own pointer + wheel (React Flow otherwise pans/zooms
               and never gives the editor focus); stopPropagation keeps RF hotkeys off while typing and
               a click on the code out of onNodeClick, which would pan the canvas. Ctrl+H / Ctrl+L go
               on to VS Code */
            <div
              className="nodrag nowheel"
              style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}
              onMouseDown={e => e.stopPropagation()}
              onPointerDown={e => e.stopPropagation()}
              onClick={e => e.stopPropagation()}
              onKeyDown={e => { if (!isVsCodeKey(e)) e.stopPropagation(); }}
            >
              <Editor
                height="100%"
                wrapperProps={{ className: 'skena-code-editor' }}
                loading={null}   // - Monaco is bundled (loader.config in index.tsx); skip the "Loading…" flash
                defaultLanguage="python"
                // - the model URI the reference peek lists this cell's own references under (findReferences.ts)
                defaultPath={openCellUri(node.nodeLabel ?? id)}
                language="python"
                theme="skena-code"
                beforeMount={beforeMount}
                onMount={onEditorMount}
                value={code}
                onChange={v => {
                  const next = v ?? '';
                  setCode(next);
                  window.dispatchEvent(new CustomEvent('skena:nodeCodeEdit', { detail: { id, code: next } }));
                  // - the layout engine sizes a code cell by what its text needs. Fired from onChange,
                  // - not from onDidChangeModelContent: the latter also fires when the editor takes in
                  // - a `value` written elsewhere (MCP, a disk reload, undo), which must resize
                  // - nothing. So this only ever runs on the user's own edit, with the editor open.
                  reportHeight();
                }}
                options={{
                  ...cellEditorLayout(editorFont),
                  minimap:              { enabled: false },
                  autoIndent:           'full',  // - keep indentation + indent after `:` on Enter
                  tabSize:              4,
                  insertSpaces:         true,
                  scrollBeyondLastLine: false,
                  overviewRulerLanes:   0,
                  renderLineHighlight:  'all',  // - show the theme's line-highlight bg/border
                  scrollbar:            { verticalScrollbarSize: 4, horizontalScrollbarSize: 4 },
                  automaticLayout:      true,
                  padding:              { top: 0, bottom: 0 },   // - align top edge with the preview
                  cursorWidth:          3,
                  // - render suggest / hover / signature popups at a body-level node so the
                  // - node's overflow:hidden doesn't clip them and React Flow's viewport
                  // - transform doesn't push the position:fixed widgets off-screen
                  fixedOverflowWidgets:  true,
                  overflowWidgetsDomNode: overflowWidgetsRoot(),
                }}
              />
              {/* - vim mode status bar. Fixed height: empty in normal mode, a line of text in insert mode
                  or with a pending `:` command, and each change resized the editor above it */}
              <div ref={vimStatusRef} className="skena-code-vim-status" style={{ fontSize: 10, opacity: 0.6, padding: '0 6px', fontFamily: 'var(--vscode-editor-font-family, monospace)', height: 14, lineHeight: '14px', flexShrink: 0, overflow: 'hidden', whiteSpace: 'nowrap' }} />
            </div>
          )}
          {/* - over the editor's bottom right, above the vim status line; absolute, so the cell keeps its size */}
          {editing && note && <div className="skena-code-def-note">{note}</div>}
          {(!editing || !editorShown) && (
            /* - read-only highlighted preview; ScrollableContent gives the wheel-guard so it
               - actually scrolls (a bare nowheel div doesn't). Double-click (or Enter) to edit.
               - Over the editor, pointer events go through to the editor below. */
            <ScrollableContent
              ref={previewElRef}
              scrollKey={`${id}-code`}
              className="skena-code-cell-preview"
              style={{
                padding: 0, cursor: 'text', position: 'absolute', inset: 0, zIndex: 1, background: 'inherit',
                pointerEvents: editing ? 'none' : undefined,
              }}
            >
              <div onDoubleClick={startEdit} title="Double-click to edit">
                {code.trim()
                  ? <CodeCellPreview code={code} cursorLine={savedViewState.current?.cursorState[0]?.position.lineNumber ?? 1} activeGuide={cursorMovedRef.current} font={editorFont} metrics={metrics} dark={isDark} />
                  : <div style={{ padding: 8, opacity: 0.5, fontSize: 12, fontStyle: 'italic' }}>empty — double-click to edit</div>}
              </div>
            </ScrollableContent>
          )}
        </div>
      </div>
      {menu && createPortal(
        <div
          ref={menuRef}
          className="nodrag"
          style={{
            position: 'fixed', left: menu.x, top: menu.y, zIndex: 1000,
            background: 'var(--vscode-menu-background, #252526)',
            color: 'var(--vscode-menu-foreground, #ccc)',
            border: '1px solid var(--vscode-menu-border, rgba(255,255,255,0.15))',
            borderRadius: 6, padding: '4px 0', minWidth: 160, fontSize: 12,
            boxShadow: '0 4px 16px rgba(0,0,0,0.4)',
          }}
        >
          <button
            disabled={!isRunning}
            onClick={() => { interrupt(false); closeMenu(); }}
            style={{
              display: 'block', width: '100%', textAlign: 'left', padding: '4px 12px',
              background: 'transparent', border: 'none', fontSize: 12,
              cursor: isRunning ? 'pointer' : 'default',
              color: isRunning ? 'inherit' : 'var(--vscode-disabledForeground, #777)',
            }}
            onMouseEnter={e => { if (isRunning) (e.currentTarget as HTMLElement).style.background = 'var(--vscode-menu-selectionBackground, #094771)'; }}
            onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = 'transparent'; }}
          >Interrupt execution</button>
        </div>,
        document.body,
      )}
      <NodeBorder base={1.5} color={borderColor} height={peekBox ?? undefined} />
      <NodeResizer
        minWidth={160} minHeight={90} isVisible={selected && !editing}
        onResizeEnd={(_, p) => window.dispatchEvent(new CustomEvent('skena:nodeResize', {
          detail: { id, x: Math.round(p.x), y: Math.round(p.y), width: Math.round(p.width), height: Math.round(p.height) },
        }))}
      />
      <Handle type="source" position={Position.Top}    id="top"    style={HANDLE_STYLE} />
      <Handle type="source" position={Position.Right}  id="right"  style={HANDLE_STYLE} />
      <Handle type="source" position={Position.Bottom} id="bottom" style={HANDLE_STYLE} />
      <Handle type="source" position={Position.Left}   id="left"   style={HANDLE_STYLE} />
    </>
  );
}


// - the header's words, the language and the run clock, in one face
const HEAD_TEXT: React.CSSProperties = { fontFamily: 'var(--vscode-font-family)', fontSize: 12, opacity: 0.8, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' };

// - the clock while the cell runs: reddish and glowing, as the line under the header moves
const RUNNING_CLOCK: React.CSSProperties = { color: '#ff6b6b', opacity: 1, textShadow: '0 0 6px rgba(255, 90, 90, 0.75)' };

// - a run's start as the clock shows it, 14:32:05
const clockTime = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
// - how long a run has gone: 0:07, 12:40, 1:05:09
function runningFor(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), sec = total % 60;
  const two = (v: number) => String(v).padStart(2, '0');
  return h > 0 ? `${h}:${two(m)}:${two(sec)}` : `${m}:${two(sec)}`;
}
// - how long a finished run took: 0.42s, 7.3s under a minute, else as the running clock counts
const tookFor = (ms: number) => (ms < 60_000 ? `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s` : runningFor(ms));

export const CodeNodeComponent = memo(CodeNodeInner);
