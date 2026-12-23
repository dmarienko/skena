/**
 * App root — subscribes to host messages, bootstraps canvas state,
 * renders CanvasView once canvas data is loaded, and mounts the
 * floating AI companion overlay.
 *
 * Handshake flow:
 *   1. React mounts, registers message listener
 *   2. Sends { type: 'webviewReady' } to host
 *   3. Host receives ready, sends { type: 'canvasLoaded', ... }
 *   4. App switches from loading screen to CanvasView + FloatingChat
 */

import React, { useEffect, useLayoutEffect, useState, useRef, useCallback } from 'react';
import { CanvasView } from './canvas/CanvasView';
import { FloatingChat } from './canvas/FloatingChat';
import type { NodeAdded, RestoredChat } from './hooks/useFloatingChat';
import { useCanvasData } from './hooks/useCanvasData';
import { invalidateFileCache } from './hooks/useFileContent';
import { HostToWebview, MarkdownConfig, ChatToolEvent, ChatTokenUsage } from '../shared/types';
import { MARKDOWN_FONT_VARS, markdownFontVars } from '../shared/markdownFonts';
import { deliverToFrame } from './renderers/frameChannel';
import { MarkdownConfigContext, DEFAULT_MARKDOWN_CONFIG } from './context/MarkdownConfigContext';
import { warmCodeHighlighter } from './lib/codeHighlight';
import { installThemeVars } from './theme';
import { setVimSettings } from './canvas/vimSettings';
import { setCodeTheme } from './canvas/codeCellTheme';
import { exportThemeVars } from './exportTheme';
import { setTimingLog, timingNote, timingOn } from './timingLog';
import { setGlassSettings } from './canvas/glassSettings';
import { setNodePictures } from './canvas/nodes/nodePictures';
import { hrefToOpenTarget } from '../shared/markdownHref';

type VsCodeApi = { postMessage: (msg: unknown) => void };

function getVsCodeApi(): VsCodeApi {
  return (window as unknown as Record<string, VsCodeApi>)['vscodeApi'];
}

function postMessage(msg: unknown) {
  getVsCodeApi().postMessage(msg);
}

/** - inject / update <link> tags for user-configured markdown.styles CSS URLs */
function syncMarkdownStyleLinks(urls: string[]): void {
  const ATTR = 'data-skena-md-style';

  // - remove links that are no longer in the list
  document.head.querySelectorAll<HTMLLinkElement>(`link[${ATTR}]`).forEach(el => {
    if (!urls.includes(el.href)) el.remove();
  });

  // - add new links for URLs not yet present
  const existing = new Set(
    Array.from(document.head.querySelectorAll<HTMLLinkElement>(`link[${ATTR}]`)).map(el => el.href)
  );
  for (const url of urls) {
    if (!existing.has(url)) {
      const link = document.createElement('link');
      link.rel  = 'stylesheet';
      link.href = url;
      link.setAttribute(ATTR, '');
      document.head.appendChild(link);
    }
  }
}

// ─── simple event bus helpers for FloatingChat callbacks ─────────────────────

type Unsubscribe = () => void;
type Handler<T> = (arg: T) => void;

function makeEventTarget<T>(): {
  emit: (v: T) => void;
  subscribe: (h: Handler<T>) => Unsubscribe;
} {
  let handler: Handler<T> | null = null;
  return {
    emit: (v: T) => handler?.(v),
    subscribe: (h: Handler<T>) => {
      handler = h;
      return () => { if (handler === h) handler = null; };
    },
  };
}

// ─── App ─────────────────────────────────────────────────────────────────────

export function App(): JSX.Element {
  const { canvas, canvasPath, refPath, version, dispatch } = useCanvasData();
  const [ready,    setReady]    = useState(false);
  const [mdConfig, setMdConfig] = useState<MarkdownConfig>(DEFAULT_MARKDOWN_CONFIG);
  const styleUrlsRef = useRef<string[]>([]);

  // - active node id exposed to FloatingChat (updated by CanvasView via callback)
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null);
  // - a cross-canvas jump the host asked for, dispatched once CanvasView is mounted: a node by id,
  // - or a section by its label (S3)
  const [pendingFocus, setPendingFocus] = useState<{ id: string } | { section: string } | null>(null);
  // - current AI model/provider shown in the chat title
  const [chatModel, setChatModel] = useState<{ model: string; effort?: string; provider: string; sessionName?: string } | null>(null);

  // - event buses for FloatingChat incoming messages
  const deltaEvt     = useRef(makeEventTarget<string>());
  const doneEvt      = useRef(makeEventTarget<{ costUsd?: number; deltaUsd?: number }>());
  const errorEvt     = useRef(makeEventTarget<string>());
  const resetDoneEvt = useRef(makeEventTarget<void>());
  const nodeAddedEvt = useRef(makeEventTarget<NodeAdded>());
  const toolEventEvt = useRef(makeEventTarget<ChatToolEvent>());
  const usageEvt     = useRef(makeEventTarget<ChatTokenUsage>());
  const historyRestoredEvt = useRef(makeEventTarget<RestoredChat>());

  useLayoutEffect(() => installThemeVars(), []);

  // ─── markdown link clicks (host-rendered HTML) ─────────────────────────
  // - host-rendered markdown (Typst/code text nodes, .md file nodes, chat) is injected as
  // - raw HTML, so its <a> links have no React handler. Delegate at the document (bubble
  // - phase): if a MarkdownRenderer link already handled it, defaultPrevented is set → skip.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0) return;
      const a = (e.target as HTMLElement | null)?.closest?.('a[href]');
      if (!a || !a.closest('.skena-markdown')) return;
      const href = a.getAttribute('href');   // - raw href, not the browser-resolved URL
      if (!href) return;
      e.preventDefault();
      // - VS Code's webview listener on window (pre/index.html handleInnerClick) would open it again
      e.stopPropagation();
      (window as unknown as Record<string, { postMessage: (m: unknown) => void }>)['vscodeApi']
        ?.postMessage({ type: 'openFile', uri: hrefToOpenTarget(href) });
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);

  // ─── host message handler ─────────────────────────────────────────────

  useEffect(() => {
    const handler = (event: MessageEvent<HostToWebview>) => {
      const msg = event.data;
      const t0 = performance.now();
      try { handle(msg); } finally {
        const ms = performance.now() - t0;
        if (ms > 16 && timingOn()) timingNote(`message ${msg.type}: handled in ${Math.round(ms)} ms`);
      }
    };
    const handle = (msg: HostToWebview) => {
      switch (msg.type) {
        case 'canvasLoaded': {
          // - how long the canvas takes to be drawn, every time the host sends one (an open, a reload, a save
          //   sent back whole): written to the host's timing file whatever the timing-log setting
          const t0 = performance.now();
          dispatch({ type: 'SET_CANVAS', canvas: msg.canvas, canvasPath: msg.canvasPath, refPath: msg.refPath, version: msg.version });
          setReady(true);
          requestAnimationFrame(() => requestAnimationFrame(() => postMessage({
            type: 'timingLog', lines: [`${new Date().toISOString()} canvas from the host (v${msg.version}): ${msg.canvas.nodes.length} nodes, drawn ${Math.round(performance.now() - t0)} ms after it arrived`],
          })));
          break;
        }
        case 'canvasChanged':
          setReady(false);
          break;
        case 'vaultIndex':
          dispatch({ type: 'SET_VAULT_INDEX', entries: msg.entries });
          break;
        case 'markdownConfig': {
          setMdConfig(msg.config);
          // - stamp the theme on the root so scoped CSS ([data-md-theme=…]) applies everywhere
          document.documentElement.dataset.mdTheme = msg.config.theme ?? 'vscode';
          // - readable-column width for markdown nodes (0/undefined = unlimited)
          document.documentElement.style.setProperty(
            '--skena-md-maxw', msg.config.maxWidth ? `${msg.config.maxWidth}ch` : 'none',
          );
          // - VS Code's markdown preview font for the default theme, the same for every markdown node
          //   however it is rendered; the factors theme sets its own (markdown.css)
          const preview: Record<string, string | undefined> = {
            '--skena-md-preview-font': msg.config.fontFamily?.replace(/[;{}<>]/g, '').trim() || undefined,
            '--skena-md-preview-size': msg.config.fontSize ? `${msg.config.fontSize}px` : undefined,
            '--skena-md-preview-line-height': msg.config.lineHeight ? String(msg.config.lineHeight) : undefined,
          };
          for (const [v, value] of Object.entries(preview)) {
            if (value) document.documentElement.style.setProperty(v, value);
            else document.documentElement.style.removeProperty(v);
          }
          // - the factors theme's fonts and size; a setting left empty removes its property
          const fontVars = markdownFontVars(msg.config.fonts);
          for (const v of MARKDOWN_FONT_VARS) {
            const value = fontVars[v];
            if (value) document.documentElement.style.setProperty(v, value);
            else document.documentElement.style.removeProperty(v);
          }
          // - nodes mount before this arrives; nudge the code highlighter to (re)run
          window.dispatchEvent(new CustomEvent('skena:mdTheme', { detail: msg.config.theme ?? 'vscode' }));
          // - warm shiki on idle so its WASM init doesn't hitch the first pan/interaction
          if (msg.config.theme === 'factors') warmCodeHighlighter();
          const urls = msg.config.styles.filter(s => s.startsWith('http'));
          syncMarkdownStyleLinks(urls);
          styleUrlsRef.current = urls;
          break;
        }
        case 'vimConfig':
          setVimSettings(msg.config);
          break;
        case 'lookingGlassConfig':
          setGlassSettings(msg.config);
          break;
        // - a message for the page of an interactive html node (canvas_post_message)
        case 'nodeMessage':
          deliverToFrame(msg.nodeId, msg.data);
          break;
        case 'codeConfig':
          setCodeTheme(msg.config.theme);
          break;
        case 'timingLogConfig':
          setTimingLog(msg.on, m => postMessage(m));
          break;
        case 'nodePicturesConfig':
          setNodePictures(msg.on);
          break;
        case 'exportThemeRequest':
          postMessage({ type: 'exportThemeResult', requestId: msg.requestId, ...exportThemeVars() });
          break;
        case 'fileContent':
        case 'fileError':
          window.dispatchEvent(new CustomEvent('skena:fileResponse', { detail: msg }));
          break;
        case 'fileChanged':
          dispatch({ type: 'FILE_CHANGED', uri: msg.uri });
          // - drop the cached copy here as well: a node in a folded section is unmounted and hears no event
          invalidateFileCache(msg.uri);
          if (msg.fsPath) invalidateFileCache(msg.fsPath);
          window.dispatchEvent(new CustomEvent('skena:fileInvalidated', { detail: msg.uri }));
          // - a node may store the file by its full path (the MCP accepts one), which the relative uri never matches
          if (msg.fsPath && msg.fsPath !== msg.uri) window.dispatchEvent(new CustomEvent('skena:fileInvalidated', { detail: msg.fsPath }));
          break;
        case 'searchResults':
          window.dispatchEvent(new CustomEvent('skena:searchResults', { detail: msg }));
          break;
        case 'nodesFromDrop':
          window.dispatchEvent(new CustomEvent('skena:nodesFromDrop', { detail: { nodes: msg.nodes, connectTo: msg.connectTo } }));
          break;
        case 'addNodeResult':
          window.dispatchEvent(new CustomEvent('skena:addNodeResult', { detail: msg }));
          break;
        case 'verifyPathResult':
          window.dispatchEvent(new CustomEvent('skena:verifyPathResult', { detail: msg }));
          break;
        case 'addNodeTrigger':
          window.dispatchEvent(new CustomEvent('skena:addNodeTrigger'));
          break;
        case 'addTextNodeTrigger':
          window.dispatchEvent(new CustomEvent('skena:addTextNodeTrigger', { detail: { direction: msg.direction } }));
          break;
        case 'addKernelTrigger':
          // - route through CanvasView so it can attach the viewport-centre position; CanvasView then
          //   posts { type:'addKernel', position } → host QuickPick places the kernel where you look
          window.dispatchEvent(new CustomEvent('skena:addKernelRequest'));
          break;
        case 'newSectionTrigger':
          window.dispatchEvent(new CustomEvent('skena:newSection'));
          break;
        case 'toggleMosaicTrigger':
          window.dispatchEvent(new CustomEvent('skena:toggleMosaic'));
          break;
        case 'doDelete':
          window.dispatchEvent(new CustomEvent('skena:doDelete', { detail: { confirmed: msg.confirmed } }));
          break;
        case 'completeResult':
          window.dispatchEvent(new CustomEvent('skena:completeResult', { detail: msg }));
          break;
        case 'inspectResult':
          window.dispatchEvent(new CustomEvent('skena:inspectResult', { detail: msg }));
          break;
        case 'definitionResult':
          window.dispatchEvent(new CustomEvent('skena:definitionResult', { detail: msg }));
          break;
        case 'definitionGoto':
          window.dispatchEvent(new CustomEvent('skena:goToCell', { detail: { id: msg.cellNodeId, line: msg.line, col: msg.col, from: msg.from } }));
          break;
        case 'referencesResult':
          window.dispatchEvent(new CustomEvent('skena:referencesResult', { detail: msg }));
          break;
        case 'subCanvasCreated':
          window.dispatchEvent(new CustomEvent('skena:subCanvasCreated', { detail: msg }));
          break;
        case 'clipboardContent':
          window.dispatchEvent(new CustomEvent('skena:clipboardContent', { detail: msg.text }));
          break;
        // - the knowledge dialog and the knowledge nodes mount below this listener, so every answer
        //   from the host's KnowledgeService is re-sent under its own skena: event
        case 'knowledgeServersResult':
        case 'knowledgeSearchResult':
        case 'knowledgeScopesResult':
        case 'knowledgeFacetsResult':
        case 'knowledgeRefreshed':
        case 'knowledgeFetchResult':
        case 'knowledgeAssetResult':
        case 'nodeClipboard':
        case 'kernelProgress':
          window.dispatchEvent(new CustomEvent(`skena:${msg.type}`, { detail: msg }));
          break;
        case 'chatChunk':
        case 'agentNodeCreated':
          window.dispatchEvent(new CustomEvent('skena:chat', { detail: msg }));
          break;

        // ── Floating chat events ──
        case 'floatingChatDelta':
          deltaEvt.current.emit(msg.delta);
          break;
        case 'floatingChatToolEvent':
          toolEventEvt.current.emit(msg.event);
          break;
        case 'floatingChatUsage':
          usageEvt.current.emit(msg.usage);
          break;
        case 'floatingChatDone':
          doneEvt.current.emit({ costUsd: msg.costUsd, deltaUsd: msg.deltaUsd });
          break;
        case 'floatingChatError':
          errorEvt.current.emit(msg.message);
          break;
        case 'floatingChatResetDone':
          resetDoneEvt.current.emit();
          break;
        case 'floatingChatNodeAdded': {
          // - to CanvasView, which holds the live canvas: this state is the last load, and a change to it
          //   would put every node back where that load had it
          window.dispatchEvent(new CustomEvent('skena:chatNodeAdded', { detail: { node: msg.node, edge: msg.edge, moved: msg.moved ?? [], sections: msg.sections } }));
          // - the user's ＋ canvas gets one line in its turn; the agent's add_note shows the note's text
          if (msg.turnKey !== undefined) {
            nodeAddedEvt.current.emit({ turnKey: msg.turnKey, label: msg.node.nodeLabel ?? msg.node.id, id: msg.node.id });
          } else {
            const note = msg.node.type === 'text'
              ? (msg.node as { text?: string }).text ?? ''
              : `[${msg.node.type} node added]`;
            nodeAddedEvt.current.emit({ note });
          }
          break;
        }
        case 'floatingChatHistoryRestored':
          historyRestoredEvt.current.emit({ history: msg.history, width: msg.width, height: msg.height ?? null, folded: msg.folded });
          break;
        case 'floatingChatFilesPicked':
          window.dispatchEvent(new CustomEvent('skena:chatFilesPicked', { detail: msg.files }));
          break;
        case 'marksRestored':
          window.dispatchEvent(new CustomEvent('skena:marksRestored', { detail: msg.marks }));
          break;
        case 'panelActivated':
          window.dispatchEvent(new CustomEvent('skena:panelActivated'));
          break;
        case 'chatModelInfo':
          setChatModel({ model: msg.model, effort: msg.effort, provider: msg.provider, sessionName: msg.sessionName });
          break;
        case 'focusNode':
          // - buffer, don't dispatch inline: on first open of a closed canvas this arrives right
          // - after canvasLoaded, before CanvasView (gated on `ready`) has mounted its
          // - skena:focusNodeRequest listener — an inline dispatch would be dropped. The effect
          // - below fires it once ready. (skena:focusNode is a DIFFERENT event focusNodeById
          // - broadcasts AFTER centering, for TextNode DOM focus — reusing it would recurse.)
          setPendingFocus({ id: msg.id });
          break;
        case 'focusSection':
          setPendingFocus({ section: msg.label });
          break;
        case 'floatingChatCompacting':
          window.dispatchEvent(new CustomEvent('skena:compacting', { detail: msg.active }));
          break;
        case 'renderMarkdownResult':
          window.dispatchEvent(new CustomEvent('skena:renderMarkdownResult', { detail: { requestId: msg.requestId, html: msg.html } }));
          break;
        case 'kernelStatus':
          window.dispatchEvent(new CustomEvent('skena:kernelStatus', { detail: msg.kernels }));
          break;
        case 'kernelAdded':
          window.dispatchEvent(new CustomEvent('skena:kernelAdded', { detail: msg }));
          break;
        case 'kernelRemoved':
          window.dispatchEvent(new CustomEvent('skena:kernelRemoved', { detail: msg }));
          break;
        case 'runStatus':
          window.dispatchEvent(new CustomEvent('skena:runStatus', { detail: msg }));
          break;
        case 'sectionRun':
          window.dispatchEvent(new CustomEvent('skena:sectionRun', { detail: msg }));
          break;
        case 'runOutput':
          window.dispatchEvent(new CustomEvent('skena:runOutput', { detail: msg }));
          break;
        case 'canvasSaved':
          window.dispatchEvent(new CustomEvent('skena:canvasSaved', { detail: msg }));
          break;
      }
    };

    window.addEventListener('message', handler);
    getVsCodeApi().postMessage({ type: 'webviewReady' });
    return () => window.removeEventListener('message', handler);
  }, [dispatch]);

  // - dispatch a buffered cross-canvas focus once CanvasView is mounted (ready) and its
  // - listener is live. rAF lets the canvas lay out so setCenter targets real node positions.
  useEffect(() => {
    if (!ready || !pendingFocus) return;
    const p = pendingFocus;
    const raf = requestAnimationFrame(() => {
      if ('id' in p) window.dispatchEvent(new CustomEvent('skena:focusNodeRequest', { detail: { id: p.id } }));
      else window.dispatchEvent(new CustomEvent('skena:focusSectionRequest', { detail: { label: p.section } }));
      setPendingFocus(null);
    });
    return () => cancelAnimationFrame(raf);
  }, [ready, pendingFocus]);

  // ─── active node callback from CanvasView ──────────────────────────────

  const handleActiveNodeChange = useCallback((nodeId: string | null, _label: string | null) => {
    setActiveNodeId(nodeId);
  }, []);

  // ─── render ───────────────────────────────────────────────────────────

  // - FloatingChat is always mounted (outside the ready guard) so its state
  // - survives canvas reloads (canvasChanged → canvasLoaded) without resetting.
  // - Unmounting it would drop the history, width and folded state on every reload.
  return (
    <MarkdownConfigContext.Provider value={mdConfig}>
      {ready ? (
        <CanvasView
          canvas={canvas}
          canvasVersion={version}
          canvasPath={canvasPath}
          refPath={refPath}
          onActiveNodeChange={handleActiveNodeChange}
        />
      ) : (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: 'var(--vscode-foreground)', opacity: 0.5 }}>
          Loading canvas...
        </div>
      )}
      <FloatingChat
        activeNodeId={activeNodeId}
        model={chatModel?.model}
        effort={chatModel?.effort}
        provider={chatModel?.provider}
        sessionName={chatModel?.sessionName}
        postMessage={postMessage}
        onDelta={deltaEvt.current.subscribe}
        onDone={doneEvt.current.subscribe}
        onError={errorEvt.current.subscribe}
        onResetDone={resetDoneEvt.current.subscribe}
        onNodeAdded={nodeAddedEvt.current.subscribe}
        onHistoryRestored={historyRestoredEvt.current.subscribe}
        onToolEvent={toolEventEvt.current.subscribe}
        onUsage={usageEvt.current.subscribe}
      />
    </MarkdownConfigContext.Provider>
  );
}
