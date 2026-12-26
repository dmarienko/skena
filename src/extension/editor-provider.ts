/**
 * SkenaEditorProvider — custom editor for *.canvas files.
 *
 * One panel per open .canvas document. Manages:
 * - Webview HTML shell + React app bootstrap
 * - Message routing between extension host and webview
 * - File content serving (reads files, converts to webview URIs)
 * - Canvas read/write with debounced auto-save
 * - File change notifications to webview
 */

import { applySaveDelta, onlyViewportDiffers } from '../shared/saveDelta';
import { savedMetadata } from '../shared/savedMetadata';
import { skenaChannel } from './skenaLog';
import * as vscode from 'vscode';
import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs/promises';
import { randomUUID } from 'crypto';
import { readCanvas, writeCanvasJson, createCanvasJson } from './canvas-io';
import { existsSync, readFileSync } from 'fs';
import { CanvasFile, type Committed } from './canvasFile';
import { uniqueLabels, labelsOf } from '../shared/canvasMerge';
import { withCanvasLock, CanvasLockTimeout } from './canvasLock';
import { FileResolver } from './file-resolver';
import { urisForChangedFile } from './filePaths';
import { VaultIndexer } from './vault-indexer';
import { FileWatcher } from './file-watcher';
import { parseNotebook } from './notebook-parser';
import { renderMarkdownToHtml } from './markdown-html';
import { getVaults, getKnowledgeServers, getKnowledgeRefreshAfterHours, getVimConfig, getCodeConfig, getMarkdownConfig, getLookingGlassConfig, mosaicDefaultOn } from './settings';
import { channelData, nodeChannel } from './nodeChannel';
import { rebaseNodePaths, type NodeClipboard } from './nodeClipboard';
import { KnowledgeService } from './knowledge/service';
import { createLLMClient, CANVAS_TOOLS, ILLMClient } from './llm-client';
import { buildSystemPrompt, buildStaticSystemPrompt, buildCanvasContext, nodeTitle, nodeContent } from './context-builder';
import { assignLabel } from '../shared/nodeLabels';
import { kernelById, upstreamCellsForRun, resolveCellKernel, resolveKernelCellsInCanvas, cellKernelView } from '../shared/kernelBinding';
import type { KernelLike } from '../shared/kernelBinding';
import { nextKernelColorIndex } from '../shared/kernelPalette';
import { KernelManager } from './jupyter/manager';
import type { KernelServerConfig } from './jupyter/config';
import { listKernels, startKernel, listKernelSpecs, listSessions } from './jupyter/client';
import { canvasSessionName } from './llm-adapters/harness';
import { formatAttachments } from '../shared/chatAttachments';
import { attachmentBlocks } from './chat-attachments';
import { EFFORT_LEVELS, shownEffort } from '../shared/aiEffort';
import { migrateChatUI, type ChatUIState } from '../shared/chatUIState';
import { buildDroppedNode } from './dropNodes';
import type { CollectedOutput } from './jupyter/protocol';
import { renderOutput, hasVisibleOutput } from './jupyter/output';
import {
  CanvasData,
  CanvasNode,
  CanvasEdge,
  FileNode,
  TextNode,
  LinkNode,
  PortalNode,
  CellNode,
  CodeNode,
  KernelNode,
  KernelRecord,
  KernelStatusEntry,
  MsgRunCell,
  MsgRunSection,
  MsgStopSection,
  MsgInterruptCell,
  HostToWebview,
  WebviewToHost,
  MsgRequestFile,
  MsgSaveCanvas,
  MsgOpenFile,
  MsgSearchVault,
  MsgChatMessage,
  MsgAddNodeRequest,
  MsgAddKernel,
  MsgRemoveKernel,
  MsgMoveToSubCanvas,
  MsgFloatingChatSend,
  MsgFloatingChatPersistHistory,
  ChatItem,
  MsgFloatingChatHistoryRestored,
  MsgFloatingChatSaveUIState,
  MsgChatModelInfo,
  MsgSaveMarks,
  MsgMarksRestored,
  CanvasMark,
  MsgFocusNode,
  MsgFocusSection,
  AgentRunPersist,
  AgentRunPersistResult,
  MsgExportThemeRequest,
} from '../shared/types';
import { parseNodeRef, formatNodeRef, findRefTarget } from '../shared/nodeRef';
import { MAX_FILE_FULL_BYTES, MAX_FILE_PREVIEW_BYTES, MAX_NOTEBOOK_BYTES, NODE_SIZE } from '../shared/constants';
import { normalizeCanvasToOrigin } from '../shared/bounds';
import { migrateSections, memberCodeCellsInRunOrder, applyLaneFit, outputCellGeom, pinOutputToLane } from '../shared/sectionLanes';
import { placeOutput, sectionEngineNodes, markKeepRowOnLoad, layoutAround } from '../shared/layoutEngine';
import { convertToMosaic, isMosaic, mosaicOutput, startMosaic } from '../shared/mosaicLayout';
import { addChatNote } from '../shared/chatNote';
import { SectionRuns } from '../shared/sectionRuns';
import { copyNode, ownedOutputId } from '../shared/outputLink';
import { youtubeId, YOUTUBE_NODE } from '../shared/youtube';
import { findDefinitions, showDefinitions } from './definition/goToDefinition';
import { findReferences } from './definition/findReferences';
import { failureReason } from '../shared/findReferences';
import { markRunEnd, dropOutput } from '../shared/runEnd';
import { tagAiNodes } from '../shared/nodeTags';

// - a host step or message slower than this is logged to the Skena channel
const SLOW_MS = 250;

// - skena.nodePictures: far-out text and knowledge nodes drawn from pictures (nodePictures.ts)
function nodePicturesOn(): boolean {
  return vscode.workspace.getConfiguration('skena').get<boolean>('nodePictures') ?? true;
}

// - the create items of the add-node picker, as the canvasUri it resolves to
const NEW_TEXT_NOTE = '__skena_new_text_note__';
const NEW_CODE_NODE = '__skena_new_code_node__';
const NEW_URL       = '__skena_new_url__';

/**
 * A canvas as the editor opens it from disk: lifted to the origin, sections seeded, a node an agent made
 * with no tags given the tag 'ai' (tagAiNodes), and an edge the file stores with no `keepRow` marked where
 * holding its target moves nothing (§3.5). Nothing is written here; the marks reach the file with the
 * next save. `was` = the canvas the editor held before a reload: a mark it holds and has not saved yet stays.
 */
function openedCanvas(raw: CanvasData, was?: CanvasData): CanvasData {
  // - an empty canvas never put on or off the mosaic starts on it (skena.mosaic.default); the flags reach the file with the first save
  const started = mosaicDefaultOn() ? startMosaic(raw) : raw;
  const tagged = tagAiNodes(started.nodes);
  const fresh = tagged === started.nodes ? started : { ...started, nodes: tagged };
  const canvas = normalizeCanvasToOrigin(migrateSections(fresh, Date.now()));
  const held = new Map((was?.edges ?? []).filter(e => e.keepRow !== undefined).map(e => [e.id, e.keepRow] as const));
  const stored = held.size ? canvas.edges.map(e => (e.keepRow === undefined && held.has(e.id) ? { ...e, keepRow: held.get(e.id) } : e)) : canvas.edges;
  const edges = markKeepRowOnLoad(canvas.nodes, canvas.metadata?.sections ?? [], stored, isMosaic(canvas));
  return edges === canvas.edges ? canvas : { ...canvas, edges };
}

/**
 * Makes a host change (`change`, run on the canvas as the file holds it) and writes the canvas of one
 * open editor (canvasFile.ts). Every write is announced to the webview: as the whole canvas, or, when
 * `step` says the caller sends the change itself (a runOutput), as a version step `step` returns. A
 * step is only handed out when it follows the version last announced and nothing was merged in;
 * otherwise the whole canvas is sent and `step` is empty.
 */
type Commit = <R = void>(change?: (c: CanvasData) => R, opts?: { step?: boolean | ((result: R) => boolean) }) =>
  Promise<Committed<R> & { step: Step }>;
// - a version step, and the existing nodes the change moved (a new output's layout): the webview's copy of
//   the host's canvas has to move them too, or its next save leaves them out (saveDelta.ts)
type Step = { version?: number; prevVersion?: number; moved?: Record<string, { x: number; y: number }> };

// - where a run's output cell goes: its pair's output column, its code cell's y. The fallback covers
//   a canvas with no sections; a code cell inside one is always in a column, so it cannot miss there.
function outputGeomFor(canvas: CanvasData, cell: CodeNode, existing?: { width: number; height: number }): { x: number; y: number; width: number; height: number } {
  const sections = canvas.metadata?.sections ?? [];
  const around   = sectionEngineNodes(canvas.nodes, sections, cell.id);
  const size     = existing ? { w: existing.width, h: existing.height } : undefined;
  const placed   = around && (isMosaic(canvas) ? mosaicOutput(around, cell.id, size) : placeOutput(around, cell.id, size));
  return placed ?? outputCellGeom(sections, cell);
}

// ─── bookmarks file helpers ──────────────────────────────────────────────────

interface BookmarksFile {
  version: 1;
  /** - key: path relative to workspace root (or full URI string if outside workspace) */
  canvases: Record<string, Record<string, CanvasMark | CanvasMark[]>>;
}

function bookmarksFilePath(wsRoot: vscode.Uri): vscode.Uri {
  return vscode.Uri.joinPath(wsRoot, '.vscode', 'skena-bookmarks.json');
}

function canvasBookmarkKey(canvasUri: vscode.Uri, wsRoot: vscode.Uri): string {
  const ws  = wsRoot.fsPath.replace(/\\/g, '/').replace(/\/?$/, '/');
  const cvs = canvasUri.fsPath.replace(/\\/g, '/');
  return cvs.startsWith(ws) ? cvs.slice(ws.length) : canvasUri.toString();
}

async function readBookmarksFile(wsRoot: vscode.Uri): Promise<BookmarksFile> {
  try {
    const raw  = await vscode.workspace.fs.readFile(bookmarksFilePath(wsRoot));
    const data = JSON.parse(Buffer.from(raw).toString('utf8')) as BookmarksFile;
    return data.version === 1 ? data : { version: 1, canvases: {} };
  } catch {
    return { version: 1, canvases: {} };
  }
}

async function writeBookmarksFile(wsRoot: vscode.Uri, data: BookmarksFile): Promise<void> {
  const content = Buffer.from(JSON.stringify(data, null, 2) + '\n', 'utf8');
  await vscode.workspace.fs.writeFile(bookmarksFilePath(wsRoot), content);
}

// - the folders of a canvas's video and audio file nodes, each once
function mediaFolders(canvas: CanvasData, resolver: FileResolver, canvasDir: string): string[] {
  const dirs = new Set<string>();
  for (const n of canvas.nodes) {
    if (n.type !== 'file') continue;
    const r = resolver.resolve(n.file, canvasDir);
    if (r && !r.isNotion && (r.fileType === 'video' || r.fileType === 'audio')) dirs.add(path.dirname(r.fsPath));
  }
  return [...dirs];
}

// - lets the webview load from `dir` too, when no folder it may load from holds it already
function allowWebviewFolder(panel: vscode.WebviewPanel, dir: string): void {
  const roots = panel.webview.options.localResourceRoots ?? [];
  const inside = (root: string) => { const rel = path.relative(root, dir); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };
  if (roots.some(r => r.scheme === 'file' && inside(r.fsPath))) return;
  panel.webview.options = { ...panel.webview.options, localResourceRoots: [...roots, vscode.Uri.file(dir)] };
}

export class SkenaEditorProvider implements vscode.CustomEditorProvider<SkenaDocument> {
  static readonly viewType = 'skena.canvasEditor';

  /**
   * Active panel reference — updated via onDidChangeViewState so the
   * skena.addNode VS Code command can post a trigger to the focused canvas.
   */
  static activePanel: vscode.WebviewPanel | null = null;

  // - canvasPath (document.uri.fsPath) → its open panel, so the run-ipc relay can forward an
  // - out-of-process agent run's live output to the right webview.
  static panelsByPath = new Map<string, vscode.WebviewPanel>();
  // - the canvases whose webview has loaded its canvas: a message for a node's page can go to them now
  //   (nodeChannel.ts); before that it waits and goes out once they have
  static channelReady = new Set<string>();
  // - the nodes last copied in any canvas of this window (nodeClipboard.ts), sent to each canvas to paste
  static nodeClipboard: NodeClipboard | null = null;

  // - canvasPath → the host-side persist function for an agent run. When present, the MCP delegates
  // - the .canvas WRITE here (single-writer) instead of writing the file itself, killing the
  // - two-writer race that duplicated output nodes. Absent → MCP falls back to its own writeCanvas.
  static agentPersistByPath = new Map<string, { panel: vscode.WebviewPanel; fn: (payload: AgentRunPersist) => Promise<AgentRunPersistResult> }>();

  // - canvasPath (fsPath) → nodeLabel to focus once that canvas's webview reports ready
  private pendingFocus = new Map<string, string>();

  /** - the canvas of the focused canvas tab, or null */
  static activeCanvasPath(): string | null {
    for (const [p, panel] of SkenaEditorProvider.panelsByPath) if (panel === SkenaEditorProvider.activePanel) return p;
    return null;
  }

  /** An image a knowledge server serves, as a data url, for the HTML export; the server list is re-read from settings. */
  async knowledgeAsset(server: string, uri: string): Promise<string> {
    this.knowledge.configure(await getKnowledgeServers());
    return this.knowledge.asset(server, uri);
  }

  /**
   * The --vscode-* variables of an open canvas webview for the HTML export: that canvas's own, else
   * the focused one's, else any. Null when no canvas is open or none answers within two seconds.
   */
  requestTheme(canvasPath: string): Promise<{ vars: Record<string, string>; dark: boolean } | null> {
    const panel = SkenaEditorProvider.panelsByPath.get(canvasPath) ?? SkenaEditorProvider.activePanel ?? [...SkenaEditorProvider.panelsByPath.values()][0];
    if (!panel) return Promise.resolve(null);
    const requestId = randomUUID();
    return new Promise(resolve => {
      const timer = setTimeout(() => { this.themeWaiters.delete(requestId); resolve(null); }, 2000);
      this.themeWaiters.set(requestId, theme => { clearTimeout(timer); this.themeWaiters.delete(requestId); resolve(theme); });
      void panel.webview.postMessage({ type: 'exportThemeRequest', requestId } satisfies MsgExportThemeRequest);
    });
  }

  private sectionRuns = new SectionRuns();   // - one run per section at a time

  /** - providers for skena.knowledge.servers; reconfigured from settings on every webview ready */
  private knowledge = new KnowledgeService();

  /** - the HTML export's theme requests waiting for a webview's answer, by request id */
  private themeWaiters = new Map<string, (theme: { vars: Record<string, string>; dark: boolean }) => void>();

  /** - lazily-created LLM client; null until first chat request */
  private _llmClient: ILLMClient | null = null;

  private async llmClient(): Promise<ILLMClient> {
    if (!this._llmClient) this._llmClient = await createLLMClient();
    return this._llmClient;
  }

  /** - called from deactivate(): kill any persistent harness processes */
  dispose(): void {
    this._llmClient?.disposeAll?.();
  }

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly indexer: VaultIndexer,
    private readonly watcher: FileWatcher,
  ) {}

  // ─── CustomEditorProvider ────────────────────────────────────────────────────

  async openCustomDocument(uri: vscode.Uri): Promise<SkenaDocument> {
    return new SkenaDocument(uri);
  }

  async resolveCustomEditor(
    document: SkenaDocument,
    panel: vscode.WebviewPanel,
  ): Promise<void> {
    const vaults    = await getVaults();
    const canvasDir = path.dirname(document.uri.fsPath);
    const resolver = new FileResolver(vaults);

    // - every write of this file by the host and every reload from it goes through `file`: a write
    //   merges in what another writer changed first, and a webview save based on an older version than
    //   the file's is refused (canvasFile.ts)
    const file = new CanvasFile(
      document.uri.fsPath,
      { read: p => fs.readFile(p, 'utf-8').catch(() => null), write: writeCanvasJson, lock: (p, fn) => withCanvasLock(p, 'extension', fn), log: line => skenaChannel().appendLine(line) },
      (fromFile, was) => openedCanvas(fromFile, was),
      () => document.canvas,
      c => document.updateFromDisk(c),
    );

    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.file(canvasDir),
        // - vault root + its parent: vault files often reference images via ../images/
        // - or ../attachments/ (standard Obsidian layout where attachments live
        // - in a sibling directory to the vault folder).
        ...vaults.flatMap(v => {
          const root = v.path.startsWith('~')
            ? path.join(process.env.HOME ?? '~', v.path.slice(1))
            : v.path;
          return [vscode.Uri.file(root), vscode.Uri.file(path.dirname(root))];
        }),
        // - the workspace folders: a media file node plays its file by URL, and that file often sits
        //   beside the canvas's folder rather than in it
        ...(vscode.workspace.workspaceFolders ?? []).map(f => f.uri),
        // - and the folders of the canvas's media files, before the page loads: a folder added while the
        //   players are already loading is not there for all of them
        ...mediaFolders(document.canvas, resolver, canvasDir).map(d => vscode.Uri.file(d)),
        vscode.Uri.joinPath(this.context.extensionUri, 'dist'),
      ],
    };

    panel.webview.html = this.getWebviewHtml(panel.webview);

    // - send initial canvas data once webview signals ready. Guard against a disposed panel: an
    // - async kernel poll (or run) can resolve AFTER the panel closes and post to a dead webview,
    // - which throws an uncaught "Webview is disposed" (floods on reload). No-op once disposed.
    let panelDisposed = false;
    // - the knowledge refresh started for this canvas, so closing it stops the pending fetches
    let knowledgeRefreshRun: { cancel(): void } | null = null;
    const send = (msg: HostToWebview) => {
      if (panelDisposed) return;
      try { panel.webview.postMessage(msg); } catch { /* - panel disposed mid-async */ }
    };
    // - the last file version the webview was told about (canvasLoaded, canvasSaved or a step)
    let announced = 0;
    const sendLoaded = (canvas: CanvasData, version: number) => {
      announced = version;
      send({ type: 'canvasLoaded', canvas, canvasPath: document.uri.fsPath, refPath: this.refPathFor(document), version });
    };
    const sendSaved = (seq: number, version: number, prevVersion: number) => {
      announced = version;
      send({ type: 'canvasSaved', seq, version, prevVersion });
    };
    const commit: Commit = async <R,>(change?: (c: CanvasData) => R, opts: { step?: boolean | ((result: R) => boolean) } = {}) => {
      try {
        let moved: Record<string, { x: number; y: number }> = {};
        const tracked = change && ((c: CanvasData): R => {
          const was = new Map(c.nodes.map(n => [n.id, { x: n.x, y: n.y }] as const));
          const result = change(c);
          moved = {};
          for (const n of c.nodes) { const w = was.get(n.id); if (w && (w.x !== n.x || w.y !== n.y)) moved[n.id] = { x: n.x, y: n.y }; }
          return result;
        });
        const r = await file.commit(tracked);
        const wantsStep = typeof opts.step === 'function' ? opts.step(r.result) : !!opts.step;
        if (wantsStep && !r.merged && r.prevVersion === announced) {
          announced = r.version;
          return { ...r, step: { version: r.version, prevVersion: r.prevVersion, ...(Object.keys(moved).length > 0 ? { moved } : {}) } };
        }
        sendLoaded(r.canvas, r.version);
        return { ...r, step: {} };
      } catch (e) {
        // - nothing was written: say so, and let the caller stop as for any failed write
        if (e instanceof CanvasLockTimeout) void vscode.window.showErrorMessage(`Skena: ${e.message}`);
        throw e;
      }
    };

    // - one Jupyter kernel manager per panel; pushes status to the webview.
    // - one-shot on open: reconcile run-flags against the live kernels — a bound kernel that died
    // - while the canvas was closed (external restart/timeout) means a wiped namespace, so its cells
    // - must re-run. Only the first poll, and only when the kernel's server actually responded.
    let reconciledFlags = false;
    const manager = new KernelManager(document.uri.fsPath, kernels => {
      send({ type: 'kernelStatus', kernels });
      if (!reconciledFlags) { reconciledFlags = true; void this.reconcileRunFlags(document, kernels, commit); }
    });

    // - handle messages from webview
    panel.webview.onDidReceiveMessage(async (msg: WebviewToHost) => {
      switch (msg.type) {
        case 'webviewReady': {
          // - webview is mounted and listening — now safe to send canvas data
          try {
            // - read canvas and clipboard in parallel; clipboard pre-warm ensures
            // - that vim's `p` works immediately on first open even in a fresh
            // - cross-canvas webview where clipboardCache starts empty.
            const [{ canvas, version }, clipboardText] = await Promise.all([
              file.load(),
              vscode.env.clipboard.readText(),
            ]);
            // - knowledge nodes already on the canvas refresh on open, so the providers exist
            //   before the webview has the canvas — not only once the dialog asks for the list.
            //   A settings file that fails to parse must not stop the canvas from loading
            try {
              this.knowledge.configure(await getKnowledgeServers());
            } catch {
              this.knowledge.configure([]);
            }
            // - the jump-label keys, before the canvas can take a key
            send({ type: 'vimConfig', config: getVimConfig() });
            send({ type: 'lookingGlassConfig', config: getLookingGlassConfig() });
            // - the code cells' colours, before the cells are drawn
            send({ type: 'codeConfig', config: getCodeConfig() });
            send({ type: 'nodePicturesConfig', on: nodePicturesOn() });
            send({ type: 'timingLogConfig', on: this.timingLogOn() });
            // - the markdown theme and fonts, before the nodes are drawn: sent after the canvas, it waited
            //   behind the canvas's first render and every node showed the default theme meanwhile
            send({ type: 'markdownConfig', config: getMarkdownConfig() });
            sendLoaded(canvas, version);
            // - a section run outlives a close and reopen: the new webview shows its ■ too
            for (const sectionId of this.sectionRuns.runningIn(document.uri.fsPath)) send({ type: 'sectionRun', sectionId, running: true });
            // - a cross-canvas reference opened this canvas — focus its target now that the webview
            // - has parsed it (document.canvas isn't ready any earlier than this)
            {
              const wantLabel = this.pendingFocus.get(document.uri.fsPath);
              if (wantLabel) {
                this.focusRefTarget(document.canvas, wantLabel, document.uri.fsPath, send);
                this.pendingFocus.delete(document.uri.fsPath);
              }
            }
            // - push clipboard content unprompted; webview caches it in clipboardCache
            // - so vim paste works before any requestClipboardRead round-trip completes
            send({ type: 'clipboardContent', text: clipboardText });
            // - nodes copied in another canvas before this one opened
            const copied = SkenaEditorProvider.nodeClipboard;
            if (copied) send({ type: 'nodeClipboard', nodes: rebaseNodePaths(copied.nodes, copied.fromDir, canvasDir), edges: copied.edges, osText: copied.osText, reference: copied.reference });
            send({ type: 'vaultIndex', entries: this.indexer.all() });
            // - current AI model, effort and provider for the model button
            send(this.chatModelInfo(document));
            // - restore chat state from workspaceState (survives panel close + rename)
            const historyKey = `skena.chatHistory.${document.uri.toString()}`;
            const uiKey      = `skena.chatUI.${document.uri.toString()}`;
            const savedHistory = this.context.workspaceState.get<unknown[]>(historyKey) ?? [];
            // - canvases saved before the docked console hold { collapsed, pos, size, inputW }
            const savedUI      = migrateChatUI(this.context.workspaceState.get<unknown>(uiKey));
            send({
              type:    'floatingChatHistoryRestored',
              history: savedHistory as ChatItem[],
              width:   savedUI.width,
              height:  savedUI.height,
              folded:  savedUI.folded,
            } satisfies MsgFloatingChatHistoryRestored);
            // - restore canvas marks (vim-style bookmarks) from .vscode/skena-bookmarks.json
            {
              const wsFolder  = vscode.workspace.getWorkspaceFolder(document.uri);
              let savedMarks: Record<string, CanvasMark | CanvasMark[]> = {};
              if (wsFolder) {
                const bf  = await readBookmarksFile(wsFolder.uri);
                const key = canvasBookmarkKey(document.uri, wsFolder.uri);
                savedMarks = bf.canvases[key] ?? {};
              } else {
                // - fallback: workspaceState for untitled / out-of-workspace canvases
                const marksKey = `skena.marks.${document.uri.toString()}`;
                savedMarks = this.context.workspaceState.get<Record<string, CanvasMark | CanvasMark[]>>(marksKey) ?? {};
              }
              send({ type: 'marksRestored', marks: savedMarks } satisfies MsgMarksRestored);
            }
            // - the messages for its nodes' pages that came while it was closed
            SkenaEditorProvider.channelReady.add(document.uri.fsPath);
            nodeChannel.flush(document.uri.fsPath, m => send({ type: 'nodeMessage', nodeId: m.nodeId, data: m.data }));
          } catch (e) {
            vscode.window.showErrorMessage(`Skena: failed to open canvas: ${e}`);
          }
          // - webview is live — begin polling Jupyter kernel status
          manager.startPolling();
          break;
        }
        case 'requestFile':  await this.handleRequestFile(msg, panel, document, resolver, canvasDir); break;
        // - an event a node's page sent: kept for canvas_events (nodeChannel.ts)
        case 'nodeEvent': {
          if (!channelData(msg.data)) break;
          const n = document.canvas.nodes.find(x => x.id === msg.nodeId);
          nodeChannel.record(document.uri.fsPath, { nodeId: msg.nodeId, ...(n?.nodeLabel ? { label: n.nodeLabel } : {}), data: msg.data });
          break;
        }
        case 'saveCanvas': {
          // - a save carries the whole canvas: log one that was slow to arrive or to write
          const received = Date.now();
          await this.handleSaveCanvas(msg, document, file, sendSaved, sendLoaded);
          const transit = msg.sentAt === undefined ? undefined : received - msg.sentAt;
          const took = Date.now() - received;
          if ((transit ?? 0) > SLOW_MS || took > SLOW_MS) skenaChannel().appendLine(`[save] ${msg.delta ? `${msg.delta.upsert.length} of ${msg.delta.order.length} nodes sent` : `${msg.canvas?.nodes.length ?? 0} nodes, whole canvas`}: arrived ${transit ?? '-'} ms after the webview sent it (its clock), written in ${took} ms`);
          break;
        }
        case 'openFile':     await this.handleOpenFile(msg, resolver, canvasDir); break;
        case 'searchVault':  {
          const results = this.indexer.search(msg.query);
          send({ type: 'searchResults', requestId: msg.requestId, results });
          break;
        }
        case 'refreshVault': {
          await this.indexer.reindex(vaults);
          send({ type: 'vaultIndex', entries: this.indexer.all() });
          break;
        }
        case 'chatMessage':          await this.handleChatMessage(msg, panel); break;
        case 'floatingChatSend':  await this.handleFloatingChatSend(msg, panel, document, canvasDir, resolver, commit); break;
        case 'floatingChatAbort': this._llmClient?.abort(document.uri.fsPath); break;
        case 'floatingChatPickFiles': {
          const folder = vscode.workspace.getWorkspaceFolder(document.uri)?.uri ?? vscode.Uri.file(path.dirname(document.uri.fsPath));
          const uris = await vscode.window.showOpenDialog({
            canSelectFiles: true, canSelectFolders: false, canSelectMany: true,
            defaultUri: folder, openLabel: 'Attach', title: 'Attach files to the next chat message',
          });
          if (!uris?.length) break;
          send({ type: 'floatingChatFilesPicked', files: uris.map(u => ({ path: u.fsPath, name: path.basename(u.fsPath) })) });
          break;
        }
        case 'floatingChatAddNote': {
          // - same path as the agent's add_note tool: a text node right of the focused node, with an edge
          let added: ReturnType<SkenaEditorProvider['addNoteToCanvas']> = null;
          try {
            added = (await commit(() => this.addNoteToCanvas(document, msg.activeNodeId, msg.content))).result;
          } catch { break; /* - not written: the error was shown */ }
          if (!added) break;
          send({ type: 'floatingChatNodeAdded', node: added.node, edge: added.edge, turnKey: msg.turnKey, moved: added.moved, sections: document.canvas.metadata?.sections });
          break;
        }
        case 'pickModel': {
          const aiCfg = vscode.workspace.getConfiguration('skena.ai');
          const cur   = document.canvas.metadata?.aiModel || aiCfg.get<string>('model') || '';
          // - aliases the `claude` CLI resolves to the latest of each family (see `claude --help`
          // - `--model`), so this list never rots as new model versions ship. Custom… pins an exact id.
          const MODELS: Array<[string, string]> = [
            ['opus',   'latest Opus'],
            ['sonnet', 'latest Sonnet'],
            ['haiku',  'latest Haiku'],
            ['fable',  'latest Fable'],
            ['opusplan', 'Opus to plan, Sonnet to execute'],
          ];
          const items: vscode.QuickPickItem[] = [
            ...MODELS.map(([m, d]) => ({ label: m, description: m === cur ? `${d} · ● current` : d })),
            { label: 'Custom…', description: 'type an exact model id, e.g. claude-opus-4-5' },
            { label: 'Use global default', description: `skena.ai.model = ${aiCfg.get<string>('model') ?? ''}` },
          ];
          const pick = await vscode.window.showQuickPick(items, { title: 'AI model for this canvas', placeHolder: cur ? `current: ${cur}` : 'select a model' });
          if (!pick) break;
          let chosen: string | undefined = pick.label;
          if (pick.label === 'Custom…') {
            chosen = (await vscode.window.showInputBox({ title: 'Model id', value: cur, prompt: 'e.g. claude-sonnet-4-5' }))?.trim();
            if (!chosen) break;
          } else if (pick.label === 'Use global default') {
            chosen = undefined;   // - clear the per-canvas override
          }
          let effort = document.canvas.metadata?.aiEffort;
          if ((aiCfg.get<string>('provider') ?? '') === 'harness') {
            const effortItems: vscode.QuickPickItem[] = [
              { label: 'default', description: effort ? 'no --effort; the model decides' : 'no --effort; the model decides · ● current' },
              ...EFFORT_LEVELS.map(l => ({ label: l, description: l === effort ? '● current' : '' })),
            ];
            const ep = await vscode.window.showQuickPick(effortItems, { title: 'Effort for this canvas', placeHolder: `current: ${effort ?? 'default'}` });
            // - Esc on this step keeps the current effort; the model choice still applies
            if (ep) effort = ep.label === 'default' ? undefined : ep.label;
          }
          // - persist in the .canvas file (portable), respawn so the new model and effort take effect
          await commit(c => { c.metadata = { ...(c.metadata ?? {}), aiModel: chosen, aiEffort: effort }; });
          this._llmClient?.resetSession?.(document.uri.fsPath);
          send(this.chatModelInfo(document));
          break;
        }
        case 'floatingChatPersistHistory': {
          // - persist full history incl. the latest assistant reply (survives close/reopen)
          const historyKey = `skena.chatHistory.${document.uri.toString()}`;
          void this.context.workspaceState.update(historyKey, (msg as MsgFloatingChatPersistHistory).history ?? []);
          break;
        }
        case 'floatingChatReset': {
          // - destructive → native modal confirm; webview clears history only on the ack
          void vscode.window.showWarningMessage(
            'Reset the AI session? The conversation history and the live Claude session will be discarded.',
            { modal: true },
            'Reset',
          ).then(choice => {
            if (choice !== 'Reset') return;
            // - clear persisted session + history and kill the live CC process → next message starts fresh
            void this.context.workspaceState.update(`skena.chatSession.${document.uri.toString()}`, undefined);
            void this.context.workspaceState.update(`skena.chatHistory.${document.uri.toString()}`, []);
            this._llmClient?.resetSession?.(document.uri.fsPath);
            send({ type: 'floatingChatResetDone' });
          });
          break;
        }
        case 'floatingChatCompact': {
          void vscode.window.showWarningMessage(
            'Compact the AI session? The conversation is summarised in place — detail may be lost.',
            { modal: true },
            'Compact',
          ).then(choice => {
            if (choice !== 'Compact') return;
            send({ type: 'floatingChatCompacting', active: true });
            this._llmClient?.compact?.(document.uri.fsPath, {
              onText:    (delta) => send({ type: 'floatingChatDelta', delta }),
              onToolUse: async () => '',
              onDone:    (usage) => {
                send({ type: 'floatingChatCompacting', active: false });
                send({ type: 'floatingChatDone', costUsd: usage?.costUsd, deltaUsd: usage?.deltaUsd });
                void vscode.window.showInformationMessage('Skena: AI session compacted.');
              },
              onError:   (message) => {
                send({ type: 'floatingChatCompacting', active: false });
                send({ type: 'floatingChatError', message });
              },
              onToolEvent: (event) => send({ type: 'floatingChatToolEvent', event }),
              onUsage:     (usage) => send({ type: 'floatingChatUsage', usage }),
            });
          });
          break;
        }
        case 'floatingChatSaveUIState': {
          const uiKey = `skena.chatUI.${document.uri.toString()}`;
          const m = msg as MsgFloatingChatSaveUIState;
          const ui: ChatUIState = { width: m.width, height: m.height ?? null, folded: m.folded };
          void this.context.workspaceState.update(uiKey, ui);
          break;
        }
        case 'saveMarks': {
          const marks     = (msg as MsgSaveMarks).marks;
          const wsFolder  = vscode.workspace.getWorkspaceFolder(document.uri);
          if (wsFolder) {
            // - atomic read-modify-write into .vscode/skena-bookmarks.json
            const bf  = await readBookmarksFile(wsFolder.uri);
            const key = canvasBookmarkKey(document.uri, wsFolder.uri);
            bf.canvases[key] = marks;
            await writeBookmarksFile(wsFolder.uri, bf);
          } else {
            // - fallback for out-of-workspace canvases
            const marksKey = `skena.marks.${document.uri.toString()}`;
            void this.context.workspaceState.update(marksKey, marks);
          }
          break;
        }
        case 'dropFiles':            this.handleDropFiles(msg.uris, msg.position, canvasDir, resolver, send, msg.connectTo); break;
        case 'renderMarkdown': {
          try {
            const html = await renderMarkdownToHtml(msg.text);
            send({ type: 'renderMarkdownResult', requestId: msg.requestId, html });
          } catch {
            // - never reject: return an error span; webview falls back to its own render
            send({ type: 'renderMarkdownResult', requestId: msg.requestId, html: `<span class="typst-error">render failed</span>` });
          }
          break;
        }
        case 'addNodeRequest': await this.handleAddNodeRequest(msg, canvasDir, resolver, send); break;
        case 'moveToSubCanvas': await this.handleMoveToSubCanvas(msg, canvasDir, send); break;
        // - knowledge: settings are re-read here, so editing a token or a url only needs a reload
        case 'knowledgeServers': {
          try {
            this.knowledge.configure(await getKnowledgeServers());
            send({ type: 'knowledgeServersResult', servers: this.knowledge.list(), refreshAfterHours: await getKnowledgeRefreshAfterHours() });
          } catch (e) {
            // - the webview waits for this answer before it refreshes anything, so it always gets one
            send({ type: 'knowledgeServersResult', servers: [], refreshAfterHours: 24, error: (e as Error).message });
          }
          break;
        }
        case 'knowledgeSearch': {
          try {
            send({ type: 'knowledgeSearchResult', requestId: msg.requestId, hits: await this.knowledge.provider(msg.server).search(msg.query) });
          } catch (e) {
            send({ type: 'knowledgeSearchResult', requestId: msg.requestId, error: (e as Error).message });
          }
          break;
        }
        case 'knowledgeFetch': {
          try {
            send({ type: 'knowledgeFetchResult', requestId: msg.requestId, text: await this.knowledge.provider(msg.server).fetch(msg.uri) });
          } catch (e) {
            send({ type: 'knowledgeFetchResult', requestId: msg.requestId, error: (e as Error).message });
          }
          break;
        }
        case 'knowledgeScopes': {
          try {
            send({ type: 'knowledgeScopesResult', requestId: msg.requestId, scopes: await this.knowledge.provider(msg.server).scopes() });
          } catch (e) {
            send({ type: 'knowledgeScopesResult', requestId: msg.requestId, error: (e as Error).message });
          }
          break;
        }
        case 'knowledgeFacets': {
          try {
            const facets = await this.knowledge.provider(msg.server).facets(msg.scope);
            send({ type: 'knowledgeFacetsResult', requestId: msg.requestId, tags: facets.tags });
          } catch (e) {
            send({ type: 'knowledgeFacetsResult', requestId: msg.requestId, error: (e as Error).message });
          }
          break;
        }
        case 'exportThemeResult': this.themeWaiters.get(msg.requestId)?.({ vars: msg.vars, dark: msg.dark }); break;
        case 'knowledgeAsset': {
          try {
            send({ type: 'knowledgeAssetResult', server: msg.server, uri: msg.uri, dataUrl: await this.knowledge.asset(msg.server, msg.uri) });
          } catch (e) {
            // - a failed image stays a broken image in the node, with this text on hover
            send({ type: 'knowledgeAssetResult', server: msg.server, uri: msg.uri, error: (e as Error).message });
          }
          break;
        }
        case 'knowledgeRefresh': {
          // - the fetches run here so the canvas stays responsive; outcomes come back in batches.
          //   Keyed by canvas path: another canvas opening does not cancel this one's run
          try {
            knowledgeRefreshRun = this.knowledge.startRefresh(
              document.uri.fsPath,
              msg.nodes,
              (batch, finished) => send({ type: 'knowledgeRefreshed', nodes: batch, done: finished }),
            );
          } catch {
            // - the webview counts a refresh as running until a done batch arrives, so it gets one
            send({ type: 'knowledgeRefreshed', nodes: [], done: true });
          }
          break;
        }
        case 'knowledgeOpen': {
          try {
            const url = this.knowledge.provider(msg.server).openUrl(msg.uri);
            if (url) await vscode.env.openExternal(vscode.Uri.parse(url));
            else vscode.window.showWarningMessage('no web address for this item');
          } catch (e) {
            vscode.window.showWarningMessage((e as Error).message);
          }
          break;
        }
        // - clipboard relay: webview sandbox blocks navigator.clipboard; route through host
        case 'nodeClipboard': {
          // - every other open canvas gets the copy, its relative paths rewritten for its own folder, with the
          //   system clipboard's text as it is now: yy leaves it as it was
          const osText = await vscode.env.clipboard.readText();
          SkenaEditorProvider.nodeClipboard = { nodes: msg.nodes, edges: msg.edges, fromDir: canvasDir, osText };
          for (const [other, panel] of SkenaEditorProvider.panelsByPath) {
            if (other === document.uri.fsPath) continue;
            void panel.webview.postMessage({ type: 'nodeClipboard', nodes: rebaseNodePaths(msg.nodes, canvasDir, path.dirname(other)), edges: msg.edges, osText });
          }
          break;
        }
        case 'requestClipboardRead': {
          const text = await vscode.env.clipboard.readText();
          send({ type: 'clipboardContent', text });
          break;
        }
        case 'writeClipboard': {
          await vscode.env.clipboard.writeText(msg.text);
          break;
        }
        case 'navigateFocus': {
          // - chat editor swallows some Alt+nav keys (Monaco's Alt+L find-in-selection);
          // - re-route to the matching VS Code focus-navigation command
          const cmd = { left: 'navigateLeft', right: 'navigateRight', up: 'navigateUp', down: 'navigateDown' }[msg.dir];
          await vscode.commands.executeCommand(`workbench.action.${cmd}`);
          break;
        }
        case 'timingLog': {
          const file = path.join(os.tmpdir(), `skena-timing-${os.userInfo().username}.log`);
          void fs.appendFile(file, msg.lines.map(l => `${path.basename(document.uri.fsPath)} ${l}\n`).join('')).catch(() => undefined);
          break;
        }
        case 'copyAbsolutePath': {
          const resolved = resolver.resolve(msg.uri, canvasDir);
          if (resolved?.fsPath) {
            await vscode.env.clipboard.writeText(resolved.fsPath);
            vscode.window.setStatusBarMessage(`Copied: ${resolved.fsPath}`, 3000);
          }
          break;
        }
        case 'copyNodeReference': {
          const reference = formatNodeRef(this.refPathFor(document), msg.label);
          await vscode.env.clipboard.writeText(reference);
          vscode.window.setStatusBarMessage(`Skena: copied reference ${msg.label}`, 2000);
          // - the last copy of the window now: p in any canvas pastes this reference, not nodes copied before
          SkenaEditorProvider.nodeClipboard = { nodes: [], edges: [], fromDir: canvasDir, reference };
          for (const panel of SkenaEditorProvider.panelsByPath.values()) void panel.webview.postMessage({ type: 'nodeClipboard', nodes: [], edges: [], reference });
          break;
        }
        // - not awaited: the export asks this webview for its theme, and the save dialog and the
        //   "Open in browser" note wait on the user
        case 'exportHtml':
          void import('./export/exportCommand').then(m => m.exportCommand(this.context, this, document.uri.fsPath));
          break;
        case 'verifyPath': {
          // - expand ~ and file://, answer with the same path convention dropFiles produces
          let p = msg.path.startsWith('file://') ? vscode.Uri.parse(msg.path).fsPath : msg.path;
          if (p.startsWith('~/')) p = path.join(os.homedir(), p.slice(2));
          let exists = false;
          try { exists = (await fs.stat(p)).isFile(); } catch { /* - stays false */ }
          send({
            type: 'verifyPathResult',
            requestId: msg.requestId,
            exists,
            resolvedPath: exists
              ? resolver.resolveFromFsPath(p) ?? path.relative(canvasDir, p).replace(/\\/g, '/')
              : undefined,
          });
          break;
        }
        case 'showWarning':
          vscode.window.showWarningMessage(msg.text);
          break;
        case 'notify':
          void vscode.window.showInformationMessage(msg.text);
          break;
        // - temporary drag diagnostics
        case 'diagLog':
          this.indexer.output.appendLine(`[${new Date().toISOString()}] ${msg.text}`);
          break;
        case 'runCell':      await this.handleRunCell(msg, manager, panel, document, commit); break;
        case 'runSection':   await this.handleRunSection(msg, manager, panel, document, commit); break;
        case 'stopSection':  await this.handleStopSection(msg, manager, document); break;
        case 'addKernel':    await this.handleAddKernel(msg, manager, document, send, commit); break;
        case 'kernelAction': await this.handleKernelAction(msg, manager, document, commit, send); break;
        case 'removeKernel': await this.handleRemoveKernel(msg, manager, document, send, commit); break;
        case 'interruptCell': await this.handleInterruptCell(msg, manager, document); break;
        case 'confirmDelete': {
          const yes = await vscode.window.showWarningMessage(msg.reason, { modal: true }, 'Delete');
          send({ type: 'doDelete', confirmed: yes === 'Delete' });
          break;
        }
        case 'complete': await this.handleComplete(msg, manager, document, send); break;
        case 'inspect':  await this.handleInspect(msg, manager, document, send); break;
        case 'goToDefinition': {
          // - the answer always goes back, empty on a failure, so the cell can show its note
          const targets = await findDefinitions(msg, document.canvas, document.uri.fsPath, manager)
            .catch(err => { console.warn('[skena] go to definition', err); return []; });
          send({ type: 'definitionResult', reqId: msg.reqId, cellNodeId: msg.cellNodeId, targets });
          break;
        }
        case 'showDefinitions':
          await showDefinitions(msg.targets, document.canvas, msg.cellNodeId, send)
            .catch(err => { void vscode.window.showErrorMessage(`Go to definition: ${err instanceof Error ? err.message : String(err)}`); });
          break;
        case 'findReferences': {
          // - the answer always goes back, with the reason on a failure, so the cell can show its note
          const answer = await findReferences(msg, document.canvas, document.uri.fsPath)
            .catch(err => { console.warn('[skena] find references', err); return { targets: [], cells: [], files: [], error: failureReason(err) }; });
          send({ type: 'referencesResult', reqId: msg.reqId, cellNodeId: msg.cellNodeId, ...answer });
          break;
        }
      }
    });

    // - watch for external changes to the .canvas file itself (Obsidian, git pull, MCP). Our own writes
    //   are told apart by content: the file holding the text the host last wrote is no change.
    const canvasWatcher = vscode.workspace.createFileSystemWatcher(document.uri.fsPath);

    // - reload the webview from disk after an external write.
    // - SOFT reload: send canvasLoaded WITHOUT canvasChanged — the latter sets
    // - ready=false which unmounts CanvasView ("Loading canvas…" flash). CanvasView
    // - re-syncs nodes/edges in place from the canvas prop, so an AI add-note just
    // - mounts the one new node (React Flow diffs by id) instead of remounting all.
    const reloadFromDisk = async () => {
      try {
        const r = await file.absorb();
        if (!r) return;
        sendLoaded(r.canvas, r.version);
        // - covers the rare race where a pending cross-canvas focus arrived before this
        // - panel was registered in panelsByPath (see the webviewReady canvasLoaded above)
        const wantLabel = this.pendingFocus.get(document.uri.fsPath);
        if (wantLabel) {
          this.focusRefTarget(document.canvas, wantLabel, document.uri.fsPath, send);
          this.pendingFocus.delete(document.uri.fsPath);
        }
      } catch { /* ignore parse errors during in-progress external edits */ }
    };

    // - debounce: an AI add-note is two writes (canvas_add_node + canvas_add_edge);
    // - coalesce rapid external writes into a single reload to avoid double redraw
    let reloadTimer: ReturnType<typeof setTimeout> | null = null;
    const onCanvasFileEvent = () => {
      if (reloadTimer) clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => { reloadTimer = null; void reloadFromDisk(); }, 200);
    };
    canvasWatcher.onDidChange(onCanvasFileEvent);
    // - another writer that writes atomically (renames a temp file onto the canvas) shows as a create
    canvasWatcher.onDidCreate(onCanvasFileEvent);

    // - helper: convert an absolute fsPath to the URI the canvas node uses.
    // - MUST return the same form the node's `file` field was stored with:
    // -   vault files  → vault:// URI
    // -   everything else → path.relative() from canvasDir, possibly starting with ../
    // - Never fall back to absolute path — nodes outside the canvas dir are stored
    // - as ../../... relative paths, and fileChanged must match that key exactly.
    const toCanvasUri = (fsPath: string): string => {
      const vaultUri = resolver.resolveFromFsPath(fsPath);
      if (vaultUri) return vaultUri;
      const rel = path.relative(canvasDir, fsPath).replace(/\\/g, '/');
      return rel.startsWith('.') ? rel : `./${rel}`;
    };

    // - one notice under the uri this canvas would store the file with, and one more for each file node
    // - whose own uri (vault, relative, ../ or absolute) resolves to the same file, so the webview hears
    // - the exact key the node's content is cached under
    const notifyFileChanged = (fsPath: string) => {
      const uri = toCanvasUri(fsPath);
      send({ type: 'fileChanged', uri, fsPath });
      const nodeUris = document.canvas.nodes.flatMap(n => (n.type === 'file' ? [n.file] : []));
      const resolveNode = (u: string) => {
        const r = resolver.resolve(u, canvasDir);
        return r && !r.isNotion ? r.fsPath : null;
      };
      for (const nodeUri of urisForChangedFile(nodeUris, resolveNode, fsPath)) {
        if (nodeUri !== uri && nodeUri !== fsPath) send({ type: 'fileChanged', uri: nodeUri, fsPath });
      }
    };

    // - watch vault file changes (chokidar, already running)
    const unsubscribe = this.watcher.onFileChanged(notifyFileChanged);

    // - onDidSaveTextDocument fires whenever any file is saved in the VS Code editor
    // - this is the primary live-update trigger for "edit file → see canvas update"
    const saveDisposable = vscode.workspace.onDidSaveTextDocument(doc => {
      console.log(`[Skena] file saved: ${doc.uri.fsPath} → canvas URI: ${toCanvasUri(doc.uri.fsPath)}`);
      notifyFileChanged(doc.uri.fsPath);
    });

    // - file system watcher covers external changes (git pull, Obsidian, other editors)
    const workspaceWatcher = vscode.workspace.createFileSystemWatcher('**/*.{md,ipynb,py,yaml,yml}');
    workspaceWatcher.onDidChange(uri => notifyFileChanged(uri.fsPath));

    // - track the most-recently-focused canvas panel for the skena.addNode command
    SkenaEditorProvider.activePanel = panel;
    // - register this panel by canvas path so the run-ipc relay can find it for agent-run streaming
    SkenaEditorProvider.panelsByPath.set(document.uri.fsPath, panel);
    // - register the host-side agent-run persist fn (single-writer path); closes over the same
    // - self-save suppression + last-written tracking the webview's saveCanvas uses.
    SkenaEditorProvider.agentPersistByPath.set(document.uri.fsPath, {
      panel,
      fn: payload => this.persistAgentRun(payload, panel, document, commit),
    });
    panel.onDidChangeViewState(({ webviewPanel }) => {
      if (webviewPanel.active) {
        SkenaEditorProvider.activePanel = webviewPanel;
        // - authoritative "navigated back to this canvas" signal → let the webview
        // - restore chat focus if it had it when the user left (window focus is noisy)
        send({ type: 'panelActivated' });
      }
    });

    // - re-create LLM client when provider/key/model settings change
    const cfgDisposable = vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('skena.ai')) {
        this._llmClient = null;   // - force re-creation on next chat
        // - refresh the model button live on settings change
        send(this.chatModelInfo(document));
      }
      // - keep this canvas's file resolver current when vaults change, so vault:// nodes
      // - added after a vault is configured resolve without reopening the canvas
      if (e.affectsConfiguration('skena.vaults') || e.affectsConfiguration('skena.vaultDirectories')) {
        void getVaults().then(v => resolver.updateVaults(v));
      }
      if (e.affectsConfiguration('skena.jupyter.kernels')) manager.reloadConfig();
      // - the editors and the canvas use new jump-label keys from the next key on
      if (e.affectsConfiguration('skena.vim')) send({ type: 'vimConfig', config: getVimConfig() });
      if (e.affectsConfiguration('skena.lookingGlass')) send({ type: 'lookingGlassConfig', config: getLookingGlassConfig() });
      // - open code cells take the new colours
      if (e.affectsConfiguration('skena.code')) send({ type: 'codeConfig', config: getCodeConfig() });
      if (e.affectsConfiguration('skena.debug.timingLog')) send({ type: 'timingLogConfig', on: this.timingLogOn() });
      // - rendered markdown takes a new theme, width or font at once
      if (['skena.markdownTheme', 'skena.markdownMaxWidth', 'skena.markdownFontFamily', 'skena.markdownCodeFontFamily', 'skena.markdownFontSize', 'skena.notebook', 'markdown.preview', 'markdown.styles']
        .some(k => e.affectsConfiguration(k))) send({ type: 'markdownConfig', config: getMarkdownConfig() });
    });
    // - VS Code reports no configuration change for settings.local.json, which can hold the kernel list
    const localSettingsWatcher = vscode.workspace.createFileSystemWatcher('**/.vscode/settings.local.json');
    const reloadKernels = () => manager.reloadConfig();
    localSettingsWatcher.onDidChange(reloadKernels);
    localSettingsWatcher.onDidCreate(reloadKernels);
    localSettingsWatcher.onDidDelete(reloadKernels);

    panel.onDidDispose(() => {
      panelDisposed = true;   // - stop any in-flight async work from posting to the dead webview
      if (SkenaEditorProvider.activePanel === panel) {
        SkenaEditorProvider.activePanel = null;
      }
      if (SkenaEditorProvider.panelsByPath.get(document.uri.fsPath) === panel) {
        SkenaEditorProvider.panelsByPath.delete(document.uri.fsPath);
        SkenaEditorProvider.channelReady.delete(document.uri.fsPath);
      }
      if (SkenaEditorProvider.agentPersistByPath.get(document.uri.fsPath)?.panel === panel) {
        SkenaEditorProvider.agentPersistByPath.delete(document.uri.fsPath);
      }
      // - kill this canvas's persistent harness process when its panel closes
      this._llmClient?.disposeSession?.(document.uri.fsPath);
      knowledgeRefreshRun?.cancel();
      manager.stopPolling();
      canvasWatcher.dispose();
      // - the last view position, if only kept in memory since the last write
      void file.flush().catch(() => undefined);
      workspaceWatcher.dispose();
      localSettingsWatcher.dispose();
      saveDisposable.dispose();
      cfgDisposable.dispose();
      unsubscribe();
    });

  }

  // CustomEditorProvider save/backup stubs (canvas is auto-saved via messages)
  saveCustomDocument(): Thenable<void> { return Promise.resolve(); }
  saveCustomDocumentAs(): Thenable<void> { return Promise.resolve(); }
  revertCustomDocument(): Thenable<void> { return Promise.resolve(); }
  backupCustomDocument(): Thenable<vscode.CustomDocumentBackup> {
    return Promise.resolve({ id: '', delete: () => {} });
  }

  readonly onDidChangeCustomDocument = new vscode.EventEmitter<
    vscode.CustomDocumentEditEvent<SkenaDocument>
  >().event;

  // ─── message handlers ────────────────────────────────────────────────────────

  private async handleRequestFile(
    msg: MsgRequestFile,
    panel: vscode.WebviewPanel,
    document: SkenaDocument,
    resolver: FileResolver,
    canvasDir: string,
  ): Promise<void> {
    const send = (m: HostToWebview) => panel.webview.postMessage(m);
    const resolved = resolver.resolve(msg.uri, canvasDir);

    if (!resolved) {
      send({ type: 'fileError', requestId: msg.requestId, uri: msg.uri, error: 'NOT_FOUND' });
      return;
    }

    if (resolved.isNotion) {
      // - Notion: delegate to notion-client (Phase 2+ feature)
      send({ type: 'fileError', requestId: msg.requestId, uri: msg.uri, error: 'NOTION_OFFLINE' });
      return;
    }

    try {
      const stat = await fs.stat(resolved.fsPath);

      let content: string;
      let resourceUri: string | undefined;
      let truncated: boolean | undefined;
      let totalSize: number | undefined;

      if (resolved.fileType === 'video' || resolved.fileType === 'audio') {
        // - a media file plays from a URL the webview loads (and seeks in) itself: never its bytes in a
        //   message. A file outside the folders the webview may load from gets its own folder added.
        allowWebviewFolder(panel, path.dirname(resolved.fsPath));
        content = '';
        resourceUri = panel.webview.asWebviewUri(vscode.Uri.file(resolved.fsPath)).toString();
      } else if (resolved.fileType === 'image') {
        // - encode image as base64 data URI — works on Remote SSH, web extension,
        // - and avoids localResourceRoots/CSP issues with vscode-resource:// for
        // - inline images embedded inside markdown content
        const ext = path.extname(resolved.fsPath).toLowerCase();
        const mimeMap: Record<string, string> = {
          '.png':  'image/png',
          '.jpg':  'image/jpeg',
          '.jpeg': 'image/jpeg',
          '.gif':  'image/gif',
          '.svg':  'image/svg+xml',
          '.webp': 'image/webp',
        };
        const mime = mimeMap[ext] ?? 'application/octet-stream';
        const bytes = await fs.readFile(resolved.fsPath);
        resourceUri = `data:${mime};base64,${bytes.toString('base64')}`;
        content = '';
      } else if (resolved.fileType === 'notebook') {
        // - parse first, then gate on the serialised output size (not raw file size).
        // - raw notebooks embed base64 images that don't grow after parsing,
        // - so checking raw size is overly conservative. 10 MB of parsed output
        // - is a reasonable ceiling before the webview starts struggling.
        const raw    = await fs.readFile(resolved.fsPath, 'utf-8');
        const parsed = JSON.stringify(parseNotebook(raw));
        if (parsed.length > MAX_NOTEBOOK_BYTES) {
          send({ type: 'fileError', requestId: msg.requestId, uri: msg.uri, error: 'TOO_LARGE' });
          return;
        }
        content = parsed;
      } else if (stat.size <= MAX_FILE_FULL_BYTES) {
        // - file fits within the full-render limit — send as-is
        content = await fs.readFile(resolved.fsPath, 'utf-8');
      } else {
        // - file is too large to render fully; send first MAX_FILE_PREVIEW_BYTES
        // - so the user sees a meaningful preview rather than an error
        const fd = await fs.open(resolved.fsPath, 'r');
        try {
          const buf = Buffer.alloc(MAX_FILE_PREVIEW_BYTES);
          const { bytesRead } = await fd.read(buf, 0, MAX_FILE_PREVIEW_BYTES, 0);
          // - decode and trim to the last newline so we don't cut mid-character or mid-word
          let raw = buf.slice(0, bytesRead).toString('utf-8');
          const lastNl = raw.lastIndexOf('\n');
          if (lastNl > 0) raw = raw.slice(0, lastNl + 1);
          content   = raw;
          truncated = true;
          totalSize = stat.size;
        } finally {
          await fd.close();
        }
      }

      // - render markdown to HTML in the extension host (Node.js, off UI thread)
      // - so the webview never has to run ReactMarkdown on large files
      let html: string | undefined;
      if (resolved.fileType === 'markdown' && content) {
        try {
          // - resolve relative image src attrs to vscode-resource:// URIs via
          // - asWebviewUri — pure string transformation, zero I/O, no base64 blobs.
          // - The browser fetches these natively; the IPC message stays compact.
          const mdDir = path.dirname(resolved.fsPath);
          html = await renderMarkdownToHtml(content, (src) => {
            try {
              const imgPath = path.resolve(mdDir, src);
              return panel.webview.asWebviewUri(vscode.Uri.file(imgPath)).toString();
            } catch {
              return undefined; // - leave src unchanged if path can't be resolved
            }
          });
        } catch (e) {
          // - fall back to raw content if rendering fails; webview uses ReactMarkdown
          console.warn(`[Skena] markdown render failed for ${msg.uri}:`, e);
        }
      }

      console.log(`[Skena] handleRequestFile: uri=${msg.uri} fileType=${resolved.fileType} size=${stat.size}${truncated ? ` (truncated)` : ''}${html ? ' (html rendered)' : ''}`);
      send({
        type: 'fileContent',
        requestId: msg.requestId,
        uri: msg.uri,
        fileType: resolved.fileType,
        content,
        resourceUri,
        truncated,
        totalSize,
        html,
      });
    } catch (e) {
      console.error(`[Skena] handleRequestFile error for ${msg.uri}:`, e);
      send({ type: 'fileError', requestId: msg.requestId, uri: msg.uri, error: String(e) });
    }
  }

  // - the timing log (/tmp/skena-timing-<user>.log): the setting, or always in an Extension Development Host
  private timingLogOn(): boolean {
    return (vscode.workspace.getConfiguration('skena').get<boolean>('debug.timingLog') ?? false)
      || this.context.extensionMode === vscode.ExtensionMode.Development;
  }

  private async handleSaveCanvas(
    msg:        MsgSaveCanvas,
    document:   SkenaDocument,
    file:       CanvasFile,
    sendSaved:  (seq: number, version: number, prevVersion: number) => void,
    sendLoaded: (canvas: CanvasData, version: number) => void,
  ): Promise<void> {
    // - built once the file is checked, from the host's canvas as it is then
    let relabelled = false;
    const build = (): CanvasData | null => {
      // - a delta is applied to the host's canvas, which is the version it was made from (save checked it)
      const sent = msg.delta ? applySaveDelta(document.canvas, msg.delta) : msg.canvas ?? null;
      if (!sent) return null;
      // - the webview snapshot is nodes/edges only; it does NOT own canvas metadata (aiModel is
      // - set host-side via pickModel). Keep the host's metadata authoritative, else this
      // - auto-save clobbers metadata.aiModel back to null and the per-canvas model is lost on reopen.
      // - Also keep each code node's outputNodeId: a stale webview snapshot (reverted by a reload) can
      // - arrive with it cleared, which would unlink the output cell and make the NEXT run create a
      // - duplicate. If the host still has the link AND the output cell is present, preserve it.
      const hostById = new Map(document.canvas.nodes.map(n => [n.id, n]));
      const msgIds   = new Set(sent.nodes.map(n => n.id));
      const linkedNodes = sent.nodes.map(n => {
        if (n.type !== 'code' || (n as CodeNode).outputNodeId) return n;
        const hostOid = (hostById.get(n.id) as CodeNode | undefined)?.outputNodeId;
        return hostOid && msgIds.has(hostOid) ? { ...(n as CodeNode), outputNodeId: hostOid } : n;
      });
      // - a label the file gives a node is never written onto another one (an undo can bring one back)
      const mergedNodes = uniqueLabels(linkedNodes, labelsOf(document.canvas.nodes));
      relabelled = mergedNodes !== linkedNodes;
      return {
        ...sent,
        nodes: mergedNodes,
        metadata: savedMetadata(document.canvas.metadata, sent.metadata),
      };
    };
    try {
      // - a save that only moved the view is kept in the host's canvas, not written (CanvasFile.save)
      const r = await file.save(msg.baseVersion, build, onlyViewportDiffers);
      // - refused (its base is older than the file): the webview merges its changes into the current canvas and saves again
      // - written as it was: the webview's base moves on; relabelled: it is sent what was written
      if (r.written && !relabelled) sendSaved(msg.seq ?? 0, r.version, r.prevVersion);
      else {
        // - the webview gets the whole canvas back and redraws it: say when and why
        const c = r.written ? document.canvas : r.canvas;
        skenaChannel().appendLine(`[save] ${new Date().toISOString()} save ${msg.seq ?? '-'} ${r.written ? 'written with labels changed' : `refused (based on v${msg.baseVersion ?? '-'}, file at v${r.version})`}: the whole canvas sent back, ${c.nodes.length} nodes`);
        sendLoaded(c, r.version);
      }
    } catch (e) {
      vscode.window.showErrorMessage(`Skena: failed to save canvas: ${e}`);
    }
  }

  private async handleOpenFile(
    msg: MsgOpenFile,
    resolver: FileResolver,
    canvasDir: string,
  ): Promise<void> {
    // - web URLs → open in VS Code's built-in browser (or system browser)
    if (msg.uri.startsWith('http://') || msg.uri.startsWith('https://')) {
      await vscode.env.openExternal(vscode.Uri.parse(msg.uri));
      return;
    }

    // - cross-canvas reference: <path>.canvas#<Label> → open that canvas and focus the node or section
    const ref = parseNodeRef(msg.uri);
    if (ref) {
      const resolvedPath = this.resolveCanvasRefPath(ref.canvas, canvasDir, resolver);
      if (!resolvedPath) {
        vscode.window.showWarningMessage(`Skena: linked canvas not found — ${ref.canvas}`);
        return;
      }
      this.pendingFocus.set(resolvedPath, ref.label);
      await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(resolvedPath), SkenaEditorProvider.viewType);
      // - covers the already-open-panel case; a freshly-opened panel is handled by the
      // - canvasLoaded hook in resolveCustomEditor instead, since canvasLoaded hasn't fired yet
      await this.tryFocusPending(resolvedPath);
      return;
    }

    // - optional GitHub-style line fragment: file.py#L37 or file.py#37 → open at that line
    let target = msg.uri;
    let line: number | undefined;
    const frag = target.match(/#L?(\d+)$/);
    if (frag) { line = parseInt(frag[1], 10); target = target.slice(0, frag.index); }

    const resolved = resolver.resolve(target, canvasDir);
    if (!resolved || resolved.isNotion) return;

    // - clean, actionable message for a broken link instead of VS Code's raw error dump
    if (!resolver.exists(resolved.fsPath)) {
      vscode.window.showWarningMessage(`Skena: linked file not found — ${target}`);
      return;
    }

    const fsUri = vscode.Uri.file(resolved.fsPath);
    const ext   = path.extname(resolved.fsPath).toLowerCase();

    // - Enter        → open beside the canvas (split view, preview tab)
    // - Ctrl+Enter   → open in the same column as the canvas (overlay tab, like Settings)
    //   The canvas tab remains accessible; closing the file returns to the canvas.
    const viewColumn = msg.modal ? vscode.ViewColumn.Active : vscode.ViewColumn.Beside;

    try {
      if (ext === '.ipynb') {
        // - open in Jupyter notebook editor (not raw text)
        const nb = await vscode.workspace.openNotebookDocument(fsUri);
        await vscode.window.showNotebookDocument(nb, {
          viewColumn,
          preserveFocus: false,
          preview: !msg.modal,
        });
      } else if (ext === '.canvas') {
        // - open in Skena canvas editor (not raw JSON)
        await vscode.commands.executeCommand(
          'vscode.openWith',
          fsUri,
          SkenaEditorProvider.viewType,
          { viewColumn, preview: !msg.modal },
        );
      } else {
        // - .md and all other text files → open in text editor (edit mode)
        const doc = await vscode.workspace.openTextDocument(resolved.fsPath);
        // - if a #L<n> line was given, place the cursor there and reveal it
        const selection = line ? new vscode.Range(line - 1, 0, line - 1, 0) : undefined;
        await vscode.window.showTextDocument(doc, { viewColumn, preview: !msg.modal, selection });
      }
    } catch (e) {
      vscode.window.showErrorMessage(`Skena: cannot open file: ${e}`);
    }
  }

  // - NoderefNode.canvas is documented workspace-relative (unlike PortalNode.canvas, which is
  // - relative to the referencing .canvas). Try the shared resolver first — it covers vault://,
  // - absolute, and canvasDir-relative (the common case, vault at the workspace root) — then
  // - fall back to each workspace folder root for a ref authored deeper in the tree.
  private resolveCanvasRefPath(refCanvas: string, canvasDir: string, resolver: FileResolver): string | null {
    const direct = resolver.resolve(refCanvas, canvasDir);
    if (direct && !direct.isNotion && resolver.exists(direct.fsPath)) return direct.fsPath;
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      const candidate = path.resolve(folder.uri.fsPath, refCanvas);
      if (resolver.exists(candidate)) return candidate;
    }
    return null;
  }

  // - if the target canvas already has a live panel, resolve its pending label and focus the
  // - target now. A freshly-opened panel hasn't sent canvasLoaded yet at this point — that
  // - path is covered by the canvasLoaded hook in resolveCustomEditor instead.
  private async tryFocusPending(fsPath: string): Promise<void> {
    const label = this.pendingFocus.get(fsPath);
    if (!label) return;
    const panel = SkenaEditorProvider.panelsByPath.get(fsPath);
    if (!panel) return;
    try {
      // - seeded as on open: a file that stores no section still shows S1 in the panel
      const canvas = migrateSections(await readCanvas(fsPath), Date.now());
      this.focusRefTarget(canvas, label, fsPath, m => { void panel.webview.postMessage(m); });
    } finally {
      this.pendingFocus.delete(fsPath);
    }
  }

  // - a node label is sent as the node's id; a section label as the label itself, which the webview
  //   reads against its own stack order. Neither found: the same warning for both.
  private focusRefTarget(canvas: CanvasData, label: string, fsPath: string, post: (m: MsgFocusNode | MsgFocusSection) => void): void {
    const target = findRefTarget(canvas, label);
    if (!target) {
      vscode.window.showWarningMessage(`Skena: ${label} not found in ${path.basename(fsPath)}`);
      return;
    }
    post(target.kind === 'node' ? { type: 'focusNode', id: target.id } : { type: 'focusSection', label: target.label });
  }

  // - this canvas's path in a copied reference: relative to its workspace folder, `.canvas` kept
  private refPathFor(document: { uri: vscode.Uri }): string {
    return `${this.sessionNameFor(document)}.canvas`;   // - sessionNameFor strips .canvas; re-add it
  }

  // - the CC session --name for this canvas (matches what the harness spawns), shown in the chat title
  private sessionNameFor(document: { uri: vscode.Uri }): string {
    const wsDir = vscode.workspace.getWorkspaceFolder(document.uri)?.uri.fsPath ?? path.dirname(document.uri.fsPath);
    return canvasSessionName(wsDir, document.uri.fsPath);
  }

  private handleDropFiles(
    rawUris: string[],
    position: { x: number; y: number },
    canvasDir: string,
    resolver: FileResolver,
    send: (m: HostToWebview) => void,
    connectTo?: string,
  ): void {
    const nodes: CanvasNode[] = [];

    // - temporary drag diagnostics
    this.indexer.output.appendLine(
      `[${new Date().toISOString()}] handleDropFiles: ${rawUris.length} uri(s) arrived`
    );

    rawUris.forEach((rawUri, i) => {
      let fsPath: string;
      try {
        // - handles file://, vscode-remote://ssh-remote+host/path, vscode-resource://
        fsPath = vscode.Uri.parse(rawUri).fsPath;
      } catch {
        return;
      }
      if (!fsPath) return;

      // - try to express as vault:// URI first
      const resolved = resolver.resolveFromFsPath(fsPath);
      const relPath  = resolved ?? path.relative(canvasDir, fsPath).replace(/\\/g, '/');

      // - all at the drop point: the webview stacks them and lays them out
      const node = buildDroppedNode(
        `node-${Date.now()}-${i}`,
        fsPath,
        relPath,
        Math.round(position.x),
        Math.round(position.y),
      );
      nodes.push(node);
    });

    // - temporary drag diagnostics
    this.indexer.output.appendLine(
      `[${new Date().toISOString()}] handleDropFiles: ${nodes.length} node(s) built`
    );

    if (nodes.length > 0) {
      send({ type: 'nodesFromDrop', nodes, connectTo });
    }
  }

  /**
   * The add-node picker: create a text note / code cell / URL, or a vault or workspace file. Resolves
   * to the chosen item's canvasUri (a sentinel for the create items), undefined when dismissed.
   */
  private async pickNodeToAdd(canvasDir: string): Promise<string | undefined> {
    // - vault entries
    const vaultEntries = this.indexer.all();

    // - workspace files (limit 300, exclude noise)
    const wsUris = await vscode.workspace.findFiles(
      '**/*.{md,ipynb,py,yaml,yml,canvas}',
      '{**/node_modules/**,**/.git/**,**/__pycache__/**,**/.venv/**}',
      300,
    );

    // - build a set of vault fsPath for deduplication
    const vaultPaths = new Set(vaultEntries.map(e => e.fsPath).filter(Boolean));

    // - vaultName added so onDidChangeValue can scope results by vault prefix
    type Item = vscode.QuickPickItem & { canvasUri: string; vaultName?: string };

    // - extract short vault name from vault:// URI (e.g. 'kb' from 'vault://kb/...')
    const vaultOf = (uri: string): string | undefined => {
      const m = uri.match(/^vault:\/\/([^/]+)\//);
      return m ? m[1].toLowerCase() : undefined;
    };

    // - special items: create an inline text node or a URL/link node
    const newTextItem: Item = {
      label:       '$(edit)  New text note',
      description: 'Inline markdown note (no file)',
      canvasUri:   NEW_TEXT_NOTE,
    };
    const newCodeItem: Item = {
      label:       '$(code)  Code node',
      description: 'Empty code cell (runs on the section kernel)',
      canvasUri:   NEW_CODE_NODE,
    };
    const newUrlItem: Item = {
      label:       '$(link)  New URL',
      description: 'External link node (http/https)',
      canvasUri:   NEW_URL,
    };

    const vaultItems: Item[] = vaultEntries.map(e => ({
      label:       e.title,
      description: e.type ?? '',
      detail:      e.tags.length ? e.tags.join('  ·  ') : undefined,
      canvasUri:   e.uri,
      vaultName:   vaultOf(e.uri),
    }));

    // - filenames that are never useful in the picker
    const SKIP_FILENAMES = new Set(['__init__.py']);

    const wsItems: Item[] = wsUris
      .filter(u => !vaultPaths.has(u.fsPath) && !SKIP_FILENAMES.has(path.basename(u.fsPath)))
      .map(u => ({
        label:       path.basename(u.fsPath),
        description: vscode.workspace.asRelativePath(u.fsPath),
        canvasUri:   (() => {
          const rel = path.relative(canvasDir, u.fsPath).replace(/\\/g, '/');
          return rel.startsWith('.') ? rel : `./${rel}`;
        })(),
      }));

    // - full (unfiltered) list used as default and to restore after vault scope exit
    const allItems: Item[] = [
      { label: 'Create', kind: vscode.QuickPickItemKind.Separator, canvasUri: '' },
      newTextItem,
      newCodeItem,
      newUrlItem,
      ...(vaultItems.length ? [
        { label: 'Vault', kind: vscode.QuickPickItemKind.Separator, canvasUri: '' },
        ...vaultItems,
      ] : []),
      ...(wsItems.length ? [
        { label: 'Workspace', kind: vscode.QuickPickItemKind.Separator, canvasUri: '' },
        ...wsItems,
      ] : []),
    ];

    // - known vault names (to validate prefix before entering vault scope)
    const knownVaults = new Set(vaultItems.map(i => i.vaultName).filter(Boolean) as string[]);

    // - parse "vaultName:rest" prefix (same logic as CanvasSearch)
    const parsePrefix = (raw: string): { vault: string | null; text: string } => {
      const colonIdx = raw.indexOf(':');
      if (colonIdx > 0) {
        const vaultId = raw.slice(0, colonIdx).trim().toLowerCase();
        const text    = raw.slice(colonIdx + 1).trimStart();
        if (vaultId && !/\s/.test(vaultId) && knownVaults.has(vaultId)) {
          return { vault: vaultId, text };
        }
      }
      return { vault: null, text: raw };
    };

    // - build vault-scoped item list for a given vault id
    const scopedItems = (vault: string): Item[] => [
      { label: 'Create', kind: vscode.QuickPickItemKind.Separator, canvasUri: '' },
      newTextItem,
      newCodeItem,
      newUrlItem,
      { label: `Vault: ${vault}`, kind: vscode.QuickPickItemKind.Separator, canvasUri: '' },
      ...vaultItems.filter(i => i.vaultName === vault),
    ];

    const defaultPlaceholder = knownVaults.size
      ? `Add node — type ${[...knownVaults][0]}:query to scope by vault, or search all…`
      : 'Add node — search vault / workspace, or create text note…';

    // - run the picker via createQuickPick so we can intercept value changes
    const picked = await new Promise<Item | undefined>(resolve => {
      const qp = vscode.window.createQuickPick<Item>();
      qp.placeholder        = defaultPlaceholder;
      qp.matchOnDescription = true;
      qp.matchOnDetail      = true;
      qp.items              = allItems;

      let activeVault: string | null = null; // - currently scoped vault (null = no scope)
      let resolved    = false;

      // - single resolve point — guards against onDidChangeSelection + onDidHide both firing
      const done = (item: Item | undefined) => {
        if (resolved) return;
        resolved = true;
        qp.dispose();
        resolve(item);
      };

      const applyVaultScope = (vault: string, text: string) => {
        activeVault = vault;
        qp.title    = `Vault: ${vault}`;

        const tl = text.toLowerCase();
        const filtered: Item[] = vaultItems
          .filter(i =>
            i.vaultName === vault && (
              !tl ||
              i.label.toLowerCase().includes(tl) ||
              (i.description ?? '').toLowerCase().includes(tl) ||
              (i.detail     ?? '').toLowerCase().includes(tl)
            )
          )
          .map(i => ({ ...i, alwaysShow: true as const }));

        qp.items = [
          { ...newTextItem, alwaysShow: true as const },
          { ...newCodeItem, alwaysShow: true as const },
          { ...newUrlItem,  alwaysShow: true as const },
          { label: `Vault: ${vault}`, kind: vscode.QuickPickItemKind.Separator, canvasUri: '' },
          ...filtered,
        ];
      };

      qp.onDidChangeValue(raw => {
        const { vault, text } = parsePrefix(raw);

        if (vault !== null) {
          applyVaultScope(vault, text);
        } else if (activeVault !== null) {
          // - vault prefix removed (user backspaced past ":") → exit scope
          activeVault    = null;
          qp.title       = '';
          qp.placeholder = defaultPlaceholder;
          qp.items       = allItems;
        }
        // - no vault prefix and no active scope: VS Code handles normal fuzzy matching
      });

      // - onDidChangeSelection fires on actual item pick (click or Enter on focused item);
      // - this is more reliable than onDidAccept + activeItems[0] which can be empty when
      // - alwaysShow bypasses VS Code's fuzzy scorer
      qp.onDidChangeSelection(items => done(items[0] as Item | undefined));
      qp.onDidHide(()               => done(undefined));

      qp.show();
    });
    return picked?.canvasUri || undefined;
  }

  async handleAddNodeRequest(
    msg:       MsgAddNodeRequest,
    canvasDir: string,
    resolver:  FileResolver,
    send:      (m: HostToWebview) => void,
  ): Promise<void> {
    // - the URL block of the palette asks for the URL alone; everything else opens the picker
    const pickedUri = msg.create === 'url' ? NEW_URL : await this.pickNodeToAdd(canvasDir);
    if (!pickedUri) return; // - cancelled or separator clicked

    const nodeId = `node-${Date.now()}`;
    const x      = Math.round(msg.position.x);
    const y      = Math.round(msg.position.y);
    // - directional-add passes a preferred size; fall back to the historical default
    const w      = msg.width  ?? NODE_SIZE.text.w;
    const h      = msg.height ?? NODE_SIZE.text.h;

    let newNode: FileNode | TextNode | CodeNode | LinkNode | PortalNode;
    let autoEdit = false;

    if (pickedUri === NEW_TEXT_NOTE) {
      // - inline text node — opens Monaco immediately so the user can start typing
      newNode = { id: nodeId, type: 'text', text: '', x, y, width: w, height: h };
      autoEdit = true;
    } else if (pickedUri === NEW_CODE_NODE) {
      // - empty code cell at a text note's slot, but one row tall (the passed h is a text note's);
      //   placed above its source it keeps the bottom edge the slot gave. Kernel binding is resolved
      //   at run time (edge-bound node, else the section's kernel), as for any code cell
      const ch = NODE_SIZE.code.h;
      const cy = msg.fromSide === 'top' ? y + h - ch : y;
      newNode = { id: nodeId, type: 'code', code: '', language: 'python', x, y: cy, width: w, height: ch };
      autoEdit = true;
    } else if (pickedUri === NEW_URL) {
      // - prompt for URL, then create a link node
      const url = await vscode.window.showInputBox({
        prompt:            'Enter URL',
        placeHolder:       'https://example.com',
        validateInput: v => {
          if (!v.trim()) return 'URL cannot be empty';
          try { new URL(v.trim()); return undefined; } catch { return 'Enter a valid URL (https://…)'; }
        },
      });
      if (!url) return; // - user cancelled the input box
      const size = youtubeId(url.trim()) ? YOUTUBE_NODE : NODE_SIZE.link;
      newNode = { id: nodeId, type: 'link', url: url.trim(), x, y, width: size.w, height: size.h };
    } else if (pickedUri.endsWith('.canvas')) {
      // - .canvas file → portal node (circle shape, opens linked canvas on click)
      newNode = { id: nodeId, type: 'portal', canvas: pickedUri, x, y, width: NODE_SIZE.portal.w, height: NODE_SIZE.portal.h };
    } else {
      // - a vault file (md/py/…) → size it as a FILE node, not the big directional-add default:
      //   the passed w/h is NEW_NODE (meant for a fresh text node); files want NODE_SIZE.file.
      newNode = { id: nodeId, type: 'file', file: pickedUri, x, y, width: NODE_SIZE.file.w, height: NODE_SIZE.file.h };
    }

    let edge: CanvasEdge | undefined;
    if (msg.fromNodeId && msg.fromSide && msg.toSide) {
      edge = {
        id:       `edge-${Date.now()}`,
        fromNode: msg.fromNodeId,
        fromSide: msg.fromSide,
        toNode:   nodeId,
        toSide:   msg.toSide,
        toEnd:    'arrow',
      };
    }

    send({ type: 'addNodeResult', node: newNode, edge, autoEdit, ...(msg.fromNodeId ? { anchorId: msg.fromNodeId } : {}), ...(msg.inserted ? { inserted: true } : {}) });
  }

  private async handleMoveToSubCanvas(
    msg:       MsgMoveToSubCanvas,
    canvasDir: string,
    send:      (m: HostToWebview) => void,
  ): Promise<void> {
    // - auto-append .canvas if the user didn't include it
    const fileOf = (v: string) => (v.trim().endsWith('.canvas') ? v.trim() : `${v.trim()}.canvas`);
    const name = await vscode.window.showInputBox({
      prompt:        'New canvas name',
      placeHolder:   'sub-canvas',
      validateInput: v => !v.trim() ? 'Name cannot be empty'
        : existsSync(path.join(canvasDir, fileOf(v))) ? `${fileOf(v)} already exists here` : undefined,
    });
    if (!name) return; // - user cancelled
    const filename = fileOf(name);

    // - normalize node positions so they start near (40, 40) in the new canvas
    const minX = Math.min(...msg.nodes.map(n => n.x));
    const minY = Math.min(...msg.nodes.map(n => n.y));
    // - the ids stay, so a code cell keeps the link only to an output that moves with it
    const moved = new Map(msg.nodes.map(n => [n.id, n.id]));
    const normalized = msg.nodes.map(n => ({ ...copyNode(n, moved), x: n.x - minX + 40, y: n.y - minY + 40 }));

    // - never over an existing canvas (one may appear after the name was checked): refused, nothing moves
    const newCanvasPath = path.join(canvasDir, filename);
    try {
      const made: CanvasData = { nodes: normalized, edges: msg.edges };
      // - skena.mosaic.default: the new canvas is converted, as the mosaic toggle would
      const written = mosaicDefaultOn() ? convertToMosaic(made) : made;
      await withCanvasLock(newCanvasPath, 'extension', () => createCanvasJson(newCanvasPath, JSON.stringify(written, null, 2)));
    } catch (e) {
      void vscode.window.showErrorMessage(`Skena: ${e instanceof Error ? e.message : String(e)}; nothing was moved.`);
      return;
    }

    const relPath = `./${filename}`;
    const nodeId  = `node-${Date.now()}`;
    const portalNode: import('../shared/types').PortalNode = {
      id:     nodeId,
      type:   'portal',
      canvas: relPath,
      x:      msg.position.x,
      y:      msg.position.y,
      width:  NODE_SIZE.portal.w,
      height: NODE_SIZE.portal.h,
    };

    send({
      type:         'subCanvasCreated',
      portalNode,
      movedNodeIds: msg.nodes.map(n => n.id),
    });
  }

  // ─── Jupyter kernel handlers ─────────────────────────────────────────────────

  /**
   * Host-side single-writer persist for an AGENT run (MCP canvas_run_cell), delegated over the
   * run-ipc relay when a panel is open. Mirrors runOneCell's applyAndPersist: mutate the
   * authoritative document.canvas, write with self-save suppression (no reload), and push a
   * targeted runOutput to the webview — so the MCP's external writes no longer race the webview's
   * debounced save (which reset outputNodeId to a disk state and duplicated the output node).
   */
  private async persistAgentRun(
    payload:        AgentRunPersist,
    panel:          vscode.WebviewPanel,
    document:       SkenaDocument,
    commit:         Commit,
  ): Promise<AgentRunPersistResult> {
    // - resolve the CURRENT panel on every send (a run can outlive close+reopen), like runOneCell
    const send = (m: HostToWebview) => {
      const p = SkenaEditorProvider.panelsByPath.get(document.uri.fsPath) ?? panel;
      try { p.webview.postMessage(m); } catch { /* panel disposed */ }
    };
    try {
      if (payload.phase === 'start') {
        // - made on the canvas as it is when written (commit), so a save in flight cannot drop it
        const r = await commit(c => {
          const cn = c.nodes.find(n => n.id === payload.cellNodeId && n.type === 'code') as CodeNode | undefined;
          if (!cn) return null;   // - cell deleted mid-run
          const kn = kernelById(c, payload.kernelNodeId);
          if (kn && payload.kernelId !== kn.kernelId) kn.kernelId = payload.kernelId;   // - reuse this kernel next run
          cn.lastStatus = 'running';
          cn.lastRun    = Date.now();   // - the run's start, shown on the cell while it runs
          // - do NOT set cn.outputNodeId yet — only commit it once there is output (matches applyAndPersist)
          return { outId: ownedOutputId(c.nodes, c.edges, cn) ?? `ai-${Date.now().toString(36)}`, startedAt: cn.lastRun };
        }, { step: res => res !== null });
        if (!r.result) return { handled: true };
        send({ type: 'runOutput', codeNodeId: payload.cellNodeId, lastStatus: 'running', lastRun: r.result.startedAt, kernelNodeId: payload.kernelNodeId, kernelId: payload.kernelId, source: 'host', ...r.step });
        return { handled: true, outputNodeId: r.result.outId };
      }

      const r = await commit(c => {
        const cn = c.nodes.find(n => n.id === payload.cellNodeId && n.type === 'code') as CodeNode | undefined;
        if (!cn) return null;   // - cell deleted mid-run
        const kn = kernelById(c, payload.kernelNodeId);
        if (kn && payload.kernelId !== kn.kernelId) kn.kernelId = payload.kernelId;
        markRunEnd(cn, payload.status ?? 'ok');
        // - read now: the layout below may replace the node
        const ended = { lastRun: cn.lastRun, lastTook: cn.lastTook };
        let outputNode: CellNode | undefined;
        let edge:       CanvasEdge | undefined;
        if (payload.output) {
          const outId    = payload.outputNodeId ?? ownedOutputId(c.nodes, c.edges, cn) ?? `ai-${Date.now().toString(36)}`;
          const existing = c.nodes.find(n => n.id === outId && n.type === 'cell') as CellNode | undefined;
          if (existing) {
            existing.format  = payload.output.format;
            existing.content = payload.output.content;
            outputNode = existing;
            // - match by node pair so an old `edge-out-` edge on a pre-fix canvas isn't duplicated
            edge = c.edges.find(e => e.fromNode === cn.id && e.toNode === outId);
            if (!edge) {
              edge = { id: `e-${outId}`, fromNode: cn.id, fromSide: 'right', toNode: outId, toSide: 'left', toEnd: 'arrow' };
              c.edges.push(edge);
            }
          } else {
            const cellBase: CellNode = {
              id: outId, type: 'cell',
              ...outputGeomFor(c, cn),
              format: payload.output.format, content: payload.output.content, createdBy: 'ai',
            };
            outputNode = assignLabel(cellBase, c.nodes) as CellNode;
            c.nodes.push(outputNode);
            cn.outputNodeId = outId;   // - before the engine: the link is what makes the new cell this code cell's output rather than a free node
            if (c.metadata?.sections) c.metadata = { ...c.metadata, sections: pinOutputToLane(c.metadata.sections, cn.id, outputNode.id) };   // - an output of a folded cell stays folded
            const own = layoutAround(c, cn.id, { moverIds: [outId] }, [outId]);
            Object.assign(c, applyLaneFit(c, Date.now(), own));   // - c IS document.canvas, the one commit writes: assign into it, never reassign c
            outputNode = c.nodes.find(n => n.id === outId) as CellNode;   // - the engine and the fit replace every node they move; the webview creates the node at the geometry this message carries
            edge = { id: `e-${outId}`, fromNode: cn.id, fromSide: 'right', toNode: outId, toSide: 'left', toEnd: 'arrow' };
            c.edges.push(edge);
          }
        }
        const removedOutputId = !payload.output && payload.noOutput ? dropOutput(c, cn) ?? undefined : undefined;
        return { outputNode, edge, removedOutputId, ...ended };
      }, { step: res => res !== null });
      if (!r.result) return { handled: true };
      const { outputNode, edge, removedOutputId, lastRun, lastTook } = r.result;
      send({
        type: 'runOutput', codeNodeId: payload.cellNodeId, lastStatus: payload.status ?? 'ok', lastRun, lastTook,
        kernelNodeId: payload.kernelNodeId, kernelId: payload.kernelId, source: 'host',
        ...(outputNode ? { outputNode } : {}),
        ...(edge ? { edge } : {}),
        ...(removedOutputId ? { removedOutputId } : {}),
        ...r.step,
      });
      return { handled: true };
    } catch {
      return { handled: false };   // - persist failed; MCP falls back to its own writeCanvas
    }
  }

  /**
   * Execute a code node on its bound kernel, route the result into a single
   * reused output cell node, and stream run status to the webview.
   *
   * Persistence follows the AI add-note path: mutate document.canvas in place,
   * then writeCanvas (WITHOUT the isSelfSaving flag) so the file-watcher soft
   * reload re-syncs the webview. Run status (spinner + animated edge) is pushed
   * separately as transient UI via runStatus messages.
   */
  private async runOneCell(
    msg:            MsgRunCell,
    manager:        KernelManager,
    panel:          vscode.WebviewPanel,
    document:       SkenaDocument,
    commit:         Commit,
    // - ms from the key to the run request's arrival (webview clock), for the run log; none: not measured
    arrived?:       number,
  ): Promise<'ok' | 'error'> {
    // - the run can outlive its panel (user closes the canvas mid-run); posting to a
    // - disposed webview throws, so swallow it — the output is still persisted to disk.
    // - resolve the CURRENT panel for this canvas on every send, so a run that outlives a
    // - close+reopen streams its live output/status to the NEW panel, not the disposed original.
    const send   = (m: HostToWebview) => {
      const p = SkenaEditorProvider.panelsByPath.get(document.uri.fsPath) ?? panel;
      try { p.webview.postMessage(m); } catch { /* panel disposed */ }
    };
    const canvas = document.canvas;

    const codeNode = canvas.nodes.find(
      n => n.id === msg.cellNodeId && n.type === 'code',
    ) as CodeNode | undefined;
    if (!codeNode) return 'error';

    // - one line per run in the Skena channel: how long each step took, from the run request's arrival
    const t0 = performance.now();
    const marks: { queued?: number; marker?: number; kernel?: number; done?: number } = {};
    const wire: { open?: number; first?: number } = {};
    const at = (t?: number) => (t === undefined ? '-' : `${Math.round(t - t0)}`);
    const transit = arrived === undefined ? '-' : `${arrived}`;
    const logRun = (outcome: string) => skenaChannel().appendLine(
      `[run] ${codeNode.nodeLabel ?? codeNode.id}: arrived ${transit} ms after the key (webview clock), running mark queued ${at(marks.queued)} ms, written ${at(marks.marker)}, kernel ready ${at(marks.kernel)}, socket open ${at(wire.open)}, first message ${at(wire.first)}, done ${at(marks.done)} (${outcome})`);

    // - the cell's kernel: edge-bound kernel, else the kernel bound to the cell's section (kernelBinding.ts).
    // - The id names a KernelRecord or a kernel node; kernelById answers with whichever it is.
    const boundKernelId = resolveCellKernel(codeNode.id, cellKernelView(canvas));
    const kernel: KernelLike | null = boundKernelId ? kernelById(canvas, boundKernelId) : null;
    if (!kernel) {
      send({ type: 'runStatus', cellNodeId: codeNode.id, kernelNodeId: null, state: 'error', error: 'no kernel bound' });
      logRun('no kernel bound');
      return 'error';
    }

    const server = manager.serverByName(kernel.server);
    if (!server) {
      send({ type: 'runStatus', cellNodeId: codeNode.id, kernelNodeId: kernel.id, state: 'error', error: 'unknown server' });
      logRun('unknown server');
      return 'error';
    }

    send({ type: 'runStatus', cellNodeId: codeNode.id, kernelNodeId: kernel.id, state: 'running' });

    const fail = (error: string) =>
      send({ type: 'runStatus', cellNodeId: codeNode.id, kernelNodeId: kernel.id, state: 'error', error });

    // - persist a 'running' marker to disk (no reload) so reopening the canvas — or the kernel
    // - finishing after this panel closed — shows the cell in-progress instead of its previous
    // - status. The end-of-run write overwrites it with ok/error.
    try {
      const r = await commit(c => {
        marks.queued = performance.now();
        const cn = c.nodes.find(n => n.id === msg.cellNodeId && n.type === 'code') as CodeNode | undefined;
        if (!cn) return false;
        cn.code = msg.code;
        cn.lastStatus = 'running';
        cn.lastRun    = Date.now();   // - the run's start, shown on the cell while it runs
        return cn.lastRun;
      }, { step: found => found !== false });
      marks.marker = performance.now();
      if (r.result !== false) send({ type: 'runOutput', codeNodeId: msg.cellNodeId, lastStatus: 'running', lastRun: r.result, kernelNodeId: kernel.id, ...r.step });
    } catch { /* - best-effort marker */ }

    // - apply the run's changes to the canvas as it is when written (commit), persist (our own write: no
    // - watcher reload), and return the output node/edge so the caller can push a TARGETED runOutput
    // - update to the webview, with the version step when the write merged nothing in.
    // - This avoids a full canvas reload (which re-syncs every node → focus jump + shift).
    // - `completed`: the kernel answered; a run that failed to reach it leaves the earlier output be
    const applyAndPersist = async (
      status: 'ok' | 'error',
      output: { format: 'markdown' | 'image' | 'html' | 'plotly'; content: string } | null,
      presetId?: string,
      completed = true,
    ): Promise<{ outputNode?: CellNode; edge?: CanvasEdge; removedOutputId?: string; lastRun?: number; lastTook?: number } & Step> => {
      const r = await commit(c => applyRun(c, status, output, presetId, completed), { step: res => res !== null });
      if (!r.result) return {};
      return { ...r.result, ...r.step };
    };
    const applyRun = (
      c:      CanvasData,
      status: 'ok' | 'error',
      output: { format: 'markdown' | 'image' | 'html' | 'plotly'; content: string } | null,
      presetId?: string,
      completed = true,
    ): { outputNode?: CellNode; edge?: CanvasEdge; removedOutputId?: string; lastRun?: number; lastTook?: number } | null => {
      const cn = c.nodes.find(n => n.id === msg.cellNodeId && n.type === 'code') as CodeNode | undefined;
      if (!cn) return null;                       // - cell deleted mid-run
      // - the code that ran was written with the running mark; an edit made during the run is kept
      markRunEnd(cn, status);
      // - read now: the layout below replaces the node it moves
      const ended = { lastRun: cn.lastRun, lastTook: cn.lastTook };
      const k = kernelById(c, kernel.id);
      if (k && kernelId !== k.kernelId) k.kernelId = kernelId;   // - reuse this kernel next run
      if (k && spec && !k.spec) k.spec = spec;                   // - healed from the server's specs, see below
      let outputNode: CellNode | undefined;
      let edge:       CanvasEdge | undefined;
      if (output) {
        const ownedId  = ownedOutputId(c.nodes, c.edges, cn);
        const existing = ownedId ? c.nodes.find(n => n.id === ownedId) as CellNode | undefined : undefined;
        if (existing) {
          // - content only; keep the node WHERE IT IS (the user may have dragged it — don't snap it)
          existing.format  = output.format;
          existing.content = output.content;
          outputNode = existing;
          // - ensure the connecting edge exists (a stale reload may have dropped it) and RETURN it so
          //   the completion runOutput reconnects the output node
          const edgeId = `e-${existing.id}`;
          edge = c.edges.find(e => e.id === edgeId);
          if (!edge) {
            edge = { id: edgeId, fromNode: cn.id, fromSide: 'right', toNode: existing.id, toSide: 'left', toEnd: 'arrow' };
            c.edges.push(edge);
          }
        } else {
          const id = presetId ?? `ai-${Date.now().toString(36)}`;
          const cellBase: CellNode = {
            id, type: 'cell',
            ...outputGeomFor(c, cn),
            format: output.format, content: output.content, createdBy: 'ai',
          };
          outputNode = assignLabel(cellBase, c.nodes) as CellNode;
          c.nodes.push(outputNode);
          cn.outputNodeId = id;   // - link first, see above
          if (c.metadata?.sections) c.metadata = { ...c.metadata, sections: pinOutputToLane(c.metadata.sections, cn.id, outputNode.id) };   // - an output of a folded cell stays folded
          const own = layoutAround(c, cn.id, { moverIds: [id] }, [id]);
          Object.assign(c, applyLaneFit(c, Date.now(), own));   // - c IS document.canvas, the one commit writes: assign into it, never reassign c
          outputNode = c.nodes.find(n => n.id === id) as CellNode;   // - the engine and the fit replace every node they move; the caller sends this node on to the webview
          edge = { id: `e-${id}`, fromNode: cn.id, fromSide: 'right', toNode: id, toSide: 'left', toEnd: 'arrow' };
          c.edges.push(edge);
        }
      }
      // - nothing shown: an earlier output (an error) would read as this run's result
      const removedOutputId = !output && completed ? dropOutput(c, cn) ?? undefined : undefined;
      return { outputNode, edge, removedOutputId, ...ended };
    };

    // - relaunch the SAME environment on a restart via the kernel's kernelspec. Older kernel nodes
    //   predate `spec`; recover it once by matching the stored displayName against the server's specs
    //   and heal the kernel so it persists (else a shutdown+rerun falls back to plain python3).
    let spec = kernel.spec;
    if (!spec && !kernel.kernelId && kernel.displayName) {
      try {
        const specs = await listKernelSpecs(server);
        spec = specs.find(s => s.displayName === kernel.displayName || s.name === kernel.displayName)?.name;
      } catch { /* - specs unavailable; ensureKernel falls back to python3 */ }
    }
    let kernelId: string;
    try {
      kernelId = await manager.ensureKernel(server, kernel.kernelId, spec);
      marks.kernel = performance.now();
    } catch (e) {
      fail(`kernel start failed: ${e instanceof Error ? e.message : String(e)}`);
      logRun('kernel start failed');
      return 'error';
    }

    const ids = { msgId: randomUUID(), session: randomUUID(), date: new Date().toISOString() };

    // - live output: stream partial results to the webview (UI-only, no disk write) so tqdm bars
    // - and long prints animate. The output node id is generated once here and reused by the final
    // - applyAndPersist so the persisted node matches what the webview already shows.
    let liveOutputId: string | undefined;
    let latest: CollectedOutput | null = null;
    let deltaTimer: ReturnType<typeof setTimeout> | null = null;
    // - once the run reports its final status, no delta may fire again. clearTimeout can't cancel
    // - a 120ms timer that has ALREADY fired (its callback is queued); such a stray flush could
    // - otherwise send a 'running' after the final 'ok' and leave the cell stuck showing running.
    let finished = false;
    let livePersisted = false;   // - output node written to disk once so it survives a close+reopen mid-run
    let persisting = false;      // - that write is in flight: later frames wait for it, so none overtakes it
    const flushDelta = () => {
      deltaTimer = null;
      if (finished || !latest || persisting) return;
      if (!hasVisibleOutput(latest)) return;   // - skip style/script-only + whitespace: no empty node
      const cn = document.canvas.nodes.find(n => n.id === msg.cellNodeId && n.type === 'code') as CodeNode | undefined;
      if (!cn) return;
      // - reuse this cell's existing output node on a re-run so the live node updates it in place
      // - (a fresh id would duplicate the persisted output cell); only mint a new id on first run
      if (!liveOutputId) liveOutputId = ownedOutputId(document.canvas.nodes, document.canvas.edges, cn) ?? `ai-${Date.now().toString(36)}`;
      const { format, content } = renderOutput(latest);
      const liveExisting = document.canvas.nodes.find(n => n.id === liveOutputId && n.type === 'cell');
      const outputNode: CellNode = {
        id: liveOutputId, type: 'cell',
        ...outputGeomFor(document.canvas, cn, liveExisting),
        format, content, createdBy: 'ai',
      };
      const edge: CanvasEdge = { id: `e-${liveOutputId}`, fromNode: cn.id, fromSide: 'right', toNode: liveOutputId, toSide: 'left', toEnd: 'arrow' };
      const sendFrame = (step: Step = {}, written?: CellNode) => {
        try {
          send({ type: 'runOutput', codeNodeId: codeNode.id, lastStatus: 'running', kernelNodeId: kernel.id, kernelId, outputNode: written ?? outputNode, edge, ...step });
        } catch { /* - webview disposed mid-run; disk write at completion still happens */ }
      };
      // - persist the output node to disk ONCE (first creation) so a close+reopen mid-run keeps it —
      // - the live frames are otherwise UI-only. Re-runs already have it on disk, so this is skipped.
      // - The first frame goes out after that write, carrying its version step.
      if (!livePersisted && !ownedOutputId(document.canvas.nodes, document.canvas.edges, cn)) {
        livePersisted = true;
        persisting = true;
        void commit(c => {
          const cnDisk = c.nodes.find(n => n.id === msg.cellNodeId && n.type === 'code') as CodeNode | undefined;
          if (!cnDisk || ownedOutputId(c.nodes, c.edges, cnDisk)) return null;
          if (!c.nodes.some(n => n.id === outputNode.id)) c.nodes.push(assignLabel(outputNode, c.nodes) as CellNode);
          cnDisk.outputNodeId = outputNode.id;   // - link first, see above
          if (c.metadata?.sections) c.metadata = { ...c.metadata, sections: pinOutputToLane(c.metadata.sections, cnDisk.id, outputNode.id) };   // - an output of a folded cell stays folded
          const own = layoutAround(c, cnDisk.id, { moverIds: [outputNode.id] }, [outputNode.id]);
          Object.assign(c, applyLaneFit(c, Date.now(), own));   // - c IS document.canvas, the one commit writes: assign into it, never reassign c
          if (!c.edges.some(e => e.id === edge.id)) c.edges.push(edge);
          // - as written: labelled, and where the engine put it
          return c.nodes.find(n => n.id === outputNode.id) as CellNode;
        }, { step: written => written !== null })
          .then(r => sendFrame(r.step, r.result ?? undefined), () => sendFrame())   // - not written: the end-of-run write persists it
          .finally(() => { persisting = false; if (!finished && latest) flushDelta(); });
        return;
      }
      livePersisted = true;
      sendFrame();
    };
    const onDelta = (partial: CollectedOutput) => {
      latest = partial;
      if (!deltaTimer) deltaTimer = setTimeout(flushDelta, 120);   // - coalesce high-frequency frames
    };

    let out: CollectedOutput;
    try {
      out = await manager.run(server, kernelId, msg.code, ids, onDelta, wire);
      marks.done = performance.now();
    } catch (e) {
      marks.done = performance.now();
      logRun('execution failed');
      finished = true;
      if (deltaTimer) { clearTimeout(deltaTimer); deltaTimer = null; }
      try {
        // - if partial output was streamed before the failure, persist it (status error) under the
        // - same id so the live node reconciles to disk instead of being orphaned in the webview.
        const snap = latest as CollectedOutput | null;   // - CFA narrows the closure-assigned `latest` to null; widen it
        const streamed = snap && hasVisibleOutput(snap) ? renderOutput(snap) : null;
        const done = await applyAndPersist('error', streamed, liveOutputId, false);
        send({ type: 'runOutput', codeNodeId: codeNode.id, lastStatus: 'error', kernelNodeId: kernel.id, kernelId, ...done });
      } catch { /* non-fatal */ }
      fail(`execution failed: ${e instanceof Error ? e.message : String(e)}`);
      return 'error';
    }
    finished = true;
    if (deltaTimer) { clearTimeout(deltaTimer); deltaTimer = null; }

    // - collapse ALL outputs (stream + every rich mime, in order) into one cell payload
    const { format, content } = renderOutput(out);

    // - only write an output node when the run produced something VISIBLE (style/script-only
    // - HTML — the ipywidgets/pandas CSS injection — and whitespace streams do not count)
    const hasOutput = hasVisibleOutput(out);
    const status: 'ok' | 'error' = out.status === 'error' ? 'error' : 'ok';
    try {
      const done = await applyAndPersist(status, hasOutput ? { format, content } : null, liveOutputId);
      // - targeted update: webview mirrors the output node without a full reload
      send({ type: 'runOutput', codeNodeId: codeNode.id, lastStatus: status, kernelNodeId: kernel.id, kernelId, ...done });
    } catch (e) {
      vscode.window.showErrorMessage(`Skena: failed to save run output: ${e}`);
    }

    // - stop the running-edge animation (runStatus drives it)
    send({ type: 'runStatus', cellNodeId: codeNode.id, kernelNodeId: kernel.id, state: status, error: out.error });
    logRun(`${status}, output written ${Math.round(performance.now() - t0)} ms`);
    return status;
  }

  /**
   * Run a cell; with `msg.upstream`, first run each upstream cell (closer to the kernel) whose run-flag
   * is clear (never run / errored / edited-since), in dependency order. Already-run (lastStatus 'ok')
   * cells are skipped. Stops the chain if any upstream cell errors. Reuses runOneCell verbatim per cell
   * (all its live-output/race logic).
   */
  private async handleRunCell(
    msg:            MsgRunCell,
    manager:        KernelManager,
    panel:          vscode.WebviewPanel,
    document:       SkenaDocument,
    commit:         Commit,
  ): Promise<void> {
    // - read on arrival: the cells run first would otherwise count in it
    const arrived  = msg.sentAt === undefined ? undefined : Date.now() - msg.sentAt;
    const canvas   = document.canvas;
    const upstream = msg.upstream ? upstreamCellsForRun(msg.cellNodeId, cellKernelView(canvas)) : [];
    // - run upstream cells that need it (clear flag), in order; stop if one errors
    for (const upId of upstream) {
      const up = canvas.nodes.find(n => n.id === upId && n.type === 'code') as CodeNode | undefined;
      if (!up || up.lastStatus === 'ok') continue;   // - already run (and unchanged) → skip
      const st = await this.runOneCell(
        { type: 'runCell', cellNodeId: up.id, code: up.code ?? '' },
        manager, panel, document, commit,
      );
      if (st === 'error') return;   // - a failed upstream cell aborts the chain (don't run downstream)
    }
    // - finally run the requested cell (always) with the code the user is running
    await this.runOneCell(msg, manager, panel, document, commit, arrived);
  }

  /**
   * Run every code cell of one section, top to bottom (y, then x), each on its resolved kernel.
   * Every cell runs regardless of lastStatus; the first error stops the sequence, and so does a stop
   * (handleStopSection). The webview hears when the run starts and ends, for the rail's ■.
   */
  private async handleRunSection(
    msg:            MsgRunSection,
    manager:        KernelManager,
    panel:          vscode.WebviewPanel,
    document:       SkenaDocument,
    commit:         Commit,
  ): Promise<void> {
    const canvas = document.canvas;
    const order  = memberCodeCellsInRunOrder(canvas.nodes, canvas.metadata?.sections ?? [], msg.sectionId);
    if (order.length === 0) {
      vscode.window.showInformationMessage('Skena: no code cells in this section.');
      return;
    }
    // - the current panel on every send: a run can outlive a close and reopen
    const send = (m: HostToWebview) => {
      const p = SkenaEditorProvider.panelsByPath.get(document.uri.fsPath) ?? panel;
      try { void p.webview.postMessage(m); } catch { /* - panel disposed */ }
    };
    const result = await this.sectionRuns.run(document.uri.fsPath, msg.sectionId, order, async id => {
      // - re-read each turn: runOneCell rewrites the document's nodes (output node, flags)
      const cell = document.canvas.nodes.find(n => n.id === id && n.type === 'code') as CodeNode | undefined;
      if (!cell) return 'ok';
      return this.runOneCell({ type: 'runCell', cellNodeId: cell.id, code: cell.code ?? '' }, manager, panel, document, commit);
    }, running => send({ type: 'sectionRun', sectionId: msg.sectionId, running }));
    if (result === 'busy') vscode.window.showInformationMessage('Skena: this section is already running.');
  }

  /** Stop a section's run: its queued cells are not started, and the kernel of the cell running now is interrupted. */
  private async handleStopSection(msg: MsgStopSection, manager: KernelManager, document: SkenaDocument): Promise<void> {
    const stopped = this.sectionRuns.stop(document.uri.fsPath, msg.sectionId);
    if (!stopped?.cellId) return;
    const live = this.liveKernelOfCell(document.canvas, stopped.cellId, manager);
    if (!live) return;   // - its kernel is still starting: the cell runs, nothing after it does
    try {
      await manager.interrupt(live.server, live.kernelId);
    } catch (e) {
      void vscode.window.showErrorMessage(`Skena: interrupt failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** The live kernel a code cell runs on, resolved as a run resolves it (edge-bound kernel, else the section's); null when it has none running. */
  private liveKernelOfCell(canvas: CanvasData, cellId: string, manager: KernelManager): { server: KernelServerConfig; kernelId: string } | null {
    const kid = resolveCellKernel(cellId, cellKernelView(canvas));
    const kernel: KernelLike | null = kid ? kernelById(canvas, kid) : null;
    const server = kernel ? manager.serverByName(kernel.server) : undefined;
    return kernel?.kernelId && server ? { server, kernelId: kernel.kernelId } : null;
  }

  /**
   * Kernel tab-completion (Ctrl+Space in a code cell). Resolves the cell's bound kernel
   * and asks it to complete the LIVE editor code at the cursor; returns matches (or empty).
   */
  private async handleComplete(
    msg:      { reqId: string; cellNodeId: string; code: string; cursorPos: number },
    manager:  KernelManager,
    document: SkenaDocument,
    send:     (m: HostToWebview) => void,
  ): Promise<void> {
    const empty = () => send({ type: 'completeResult', reqId: msg.reqId, matches: [], cursorStart: msg.cursorPos, cursorEnd: msg.cursorPos });
    const canvas = document.canvas;
    const codeNode = canvas.nodes.find(n => n.id === msg.cellNodeId && n.type === 'code');
    if (!codeNode) return empty();
    const kid = resolveCellKernel(codeNode.id, cellKernelView(canvas));
    const kernel: KernelLike | null = kid ? kernelById(canvas, kid) : null;
    const server = kernel ? manager.serverByName(kernel.server) : undefined;
    if (!kernel?.kernelId || !server) return empty();
    try {
      const ids = { msgId: randomUUID(), session: randomUUID(), date: new Date().toISOString() };
      const r = await manager.complete(server, kernel.kernelId, msg.code, msg.cursorPos, ids);
      send({ type: 'completeResult', reqId: msg.reqId, matches: r.matches, cursorStart: r.cursorStart, cursorEnd: r.cursorEnd });
    } catch {
      empty();
    }
  }

  /**
   * Kernel introspection (hover / signature help). Resolves the cell's bound kernel and
   * asks it to inspect the live code at the cursor; returns the text/plain doc (or empty).
   */
  private async handleInspect(
    msg:      { reqId: string; cellNodeId: string; code: string; cursorPos: number },
    manager:  KernelManager,
    document: SkenaDocument,
    send:     (m: HostToWebview) => void,
  ): Promise<void> {
    const empty = () => send({ type: 'inspectResult', reqId: msg.reqId, found: false, text: '' });
    const canvas = document.canvas;
    const codeNode = canvas.nodes.find(n => n.id === msg.cellNodeId && n.type === 'code');
    if (!codeNode) return empty();
    const kid = resolveCellKernel(codeNode.id, cellKernelView(canvas));
    const kernel: KernelLike | null = kid ? kernelById(canvas, kid) : null;
    const server = kernel ? manager.serverByName(kernel.server) : undefined;
    if (!kernel?.kernelId || !server) return empty();
    try {
      const ids = { msgId: randomUUID(), session: randomUUID(), date: new Date().toISOString() };
      const r = await manager.inspect(server, kernel.kernelId, msg.code, msg.cursorPos, ids);
      send({ type: 'inspectResult', reqId: msg.reqId, found: r.found, text: r.text });
    } catch {
      empty();
    }
  }

  /** Drop the run-flags and the stale kernelId of every kernel whose Jupyter kernel is no longer live. */
  // - reset run-flags (and the stale kernelId) for every kernel — node or record — whose kernel is no longer live, so
  // - run-with-upstream re-runs everything against a wiped namespace. Guarded: acts only when the
  // - kernel's SERVER responded to the poll but the kernelId is absent (a fully unreachable server
  // - is ambiguous — a live kernel could just be momentarily unreported — so it's left alone).
  private async reconcileRunFlags(document: SkenaDocument, kernels: KernelStatusEntry[], commit: Commit): Promise<void> {
    const liveIds          = new Set(kernels.map(k => k.kernelId));
    const reachableServers = new Set(kernels.map(k => k.server));
    // - both kinds of kernel: the nodes on the canvas and the records in its metadata
    const kernelsOf = (canvas: CanvasData): KernelLike[] => [
      ...canvas.nodes.filter((n): n is KernelNode => n.type === 'kernel'),
      ...(canvas.metadata?.kernels ?? []),
    ];
    const dead = (k: KernelLike) => !!k.kernelId && reachableServers.has(k.server) && !liveIds.has(k.kernelId);
    const clear = (canvas: CanvasData): boolean => {
      let changed = false;
      for (const k of kernelsOf(canvas)) {
        if (!dead(k)) continue;
        const bound = new Set(resolveKernelCellsInCanvas(k.id, cellKernelView(canvas)));
        for (const n of canvas.nodes) {
          if (n.type === 'code' && bound.has(n.id) && (n as CodeNode).lastStatus !== undefined) {
            (n as CodeNode).lastStatus = undefined;
          }
        }
        k.kernelId = undefined;   // - drop the dead id so the next run starts a fresh kernel
        changed = true;
      }
      return changed;
    };
    // - the change itself is made on the canvas as it is when written
    if (!kernelsOf(document.canvas).some(dead)) return;
    await commit(clear);
  }

  /**
   * Restart or shut down the kernel an id points at — a KernelRecord or a kernel node (its
   * right-click menu). Shutdown clears its kernelId so its LED goes grey and the next run starts
   * a fresh kernel; restart keeps the same id (Jupyter wipes the namespace).
   */
  private async handleKernelAction(
    msg:      { action: 'restart' | 'shutdown' | 'interrupt' | 'start'; kernelNodeId: string },
    manager:  KernelManager,
    document: SkenaDocument,
    commit:   Commit,
    send:     (m: HostToWebview) => void,
  ): Promise<void> {
    // - read-only resolution: server, spec, name and the live-kernel guards. Every branch re-resolves
    //   the kernel from a fresh canvas before it mutates one.
    const kernel = kernelById(document.canvas, msg.kernelNodeId);   // - a record or a kernel node, whichever the id names
    if (!kernel) return;
    const server = manager.serverByName(kernel.server);
    if (!server) return;   // - 'start' needs no live kernel; the others are guarded below
    const name = kernel.displayName ?? 'kernel';
    // - restart/shutdown wipe the kernel namespace → every bound cell is effectively un-run, so clear
    // - their run-flag (lastStatus). Interrupt keeps variables, so it must NOT reset. The webview is
    // - sent the written canvas, which carries the cleared flags and the kernel's id.
    const resetBoundCellFlags = (canvas: CanvasData): void => {
      const bound = new Set(resolveKernelCellsInCanvas(msg.kernelNodeId, cellKernelView(canvas)));
      for (const n of canvas.nodes) {
        if (n.type === 'code' && bound.has(n.id)) (n as CodeNode).lastStatus = undefined;
      }
    };
    try {
      if (msg.action === 'start') {
        if (kernel.kernelId) return;   // - already running
        // - launch a fresh kernel from the stored kernelspec (recover it from displayName for older
        //   kernels), assign the new id, and plain-write so the webview reload picks up the live kernel
        let spec = kernel.spec;
        if (!spec && kernel.displayName) {
          try {
            const specs = await listKernelSpecs(server);
            spec = specs.find(s => s.displayName === kernel.displayName || s.name === kernel.displayName)?.name;
          } catch { /* - specs unavailable → ensureKernel falls back to python3 */ }
        }
        const liveId = await manager.ensureKernel(server, undefined, spec);
        // - made on the canvas as it is when written
        const started = await commit(canvas => {
          const fresh = kernelById(canvas, msg.kernelNodeId);
          if (!fresh) return false;   // - removed while the kernel was starting
          fresh.kernelId = liveId;
          if (spec && fresh.spec !== spec) fresh.spec = spec;   // - heal older kernels
          return true;
        });
        if (!started.result) return;
        void vscode.window.showInformationMessage(`Skena: started ${name}.`);
        return;
      }
      if (!kernel.kernelId) return;   // - restart / interrupt / shutdown need a live kernel
      if (msg.action === 'restart') {
        const answer = await vscode.window.showWarningMessage(`Restart ${name}?`, { modal: true, detail: 'Its variables are lost and the run flags of its cells are reset.' }, 'Restart');
        if (answer !== 'Restart') return;
        // - the canvas shows the restart in the middle of its pane, and that it is done
        send({ type: 'kernelProgress', phase: 'restarting', name });
        try {
          await manager.restart(server, kernel.kernelId);
          await commit(resetBoundCellFlags);
        } catch (e) {
          send({ type: 'kernelProgress', phase: 'failed', name, error: e instanceof Error ? e.message : String(e) });
          throw e;
        }
        send({ type: 'kernelProgress', phase: 'restarted', name });
      } else if (msg.action === 'interrupt') {
        await manager.interrupt(server, kernel.kernelId);
        void vscode.window.showInformationMessage(`Skena: interrupted ${name}.`);
      } else {
        await manager.shutdown(server, kernel.kernelId);
        await commit(canvas => {
          const fresh = kernelById(canvas, msg.kernelNodeId);
          if (fresh) fresh.kernelId = undefined;   // - persisted with the cleared flags
          resetBoundCellFlags(canvas);
        });
        void vscode.window.showInformationMessage(`Skena: shut down ${name} — cell run-flags reset.`);
      }
    } catch (e) {
      void vscode.window.showErrorMessage(`Skena: kernel ${msg.action} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Remove a kernel record: confirm, shut the live kernel down, drop the record, unbind its sections, tell the webview. */
  private async handleRemoveKernel(
    msg:            MsgRemoveKernel,
    manager:        KernelManager,
    document:       SkenaDocument,
    send:           (m: HostToWebview) => void,
    commit:         Commit,
  ): Promise<void> {
    const kernel = document.canvas.metadata?.kernels?.find(k => k.id === msg.kernelRef);
    if (!kernel) {
      // - only records are removed here; a kernel NODE goes through the canvas delete path
      const isNode = document.canvas.nodes.some(n => n.id === msg.kernelRef && n.type === 'kernel');
      void vscode.window.showInformationMessage(
        isNode ? 'Skena: that kernel is a node on the canvas — delete the node instead.' : 'Skena: kernel not found.',
      );
      return;
    }
    const name = kernel.displayName ?? 'kernel';
    const yes = await vscode.window.showWarningMessage(
      `Remove kernel "${name}"? Sections bound to it lose their kernel.`, { modal: true }, 'Remove',
    );
    if (yes !== 'Remove') return;
    const server = manager.serverByName(kernel.server);
    if (server && kernel.kernelId) {
      try { await manager.shutdown(server, kernel.kernelId); } catch { /* - already gone */ }
    }
    // - made on the canvas as it is when written
    const { result: bound } = await commit(canvas => {
      // - its namespace is gone with it: every cell that ran on it is un-run (as handleKernelAction's shutdown does).
      //   Resolved BEFORE the rewrite below, while the lanes still point at this kernel.
      const unran = new Set(resolveKernelCellsInCanvas(msg.kernelRef, cellKernelView(canvas)));
      for (const n of canvas.nodes) {
        if (n.type === 'code' && unran.has(n.id)) (n as CodeNode).lastStatus = undefined;
      }
      canvas.metadata = {
        ...canvas.metadata,
        kernels:  canvas.metadata?.kernels?.filter(k => k.id !== msg.kernelRef),
        // - drop the key entirely rather than persisting `kernelId: undefined` on the lane
        sections: canvas.metadata?.sections?.map(l => {
          if (l.kernelId !== msg.kernelRef) return l;
          const { kernelId: _unbound, ...rest } = l;
          return rest;
        }),
      };
      return unran;
    });
    send({ type: 'kernelRemoved', kernelRef: msg.kernelRef, unranCells: [...bound] });
  }

  // - interrupt (SIGINT) the kernel running a specific code cell. Resolves the cell's bound kernel
  // - the same way a run does (edge-bound kernel, else the section's kernel), so a chained cell interrupts the shared kernel.
  private async handleInterruptCell(
    msg:      MsgInterruptCell,
    manager:  KernelManager,
    document: SkenaDocument,
  ): Promise<void> {
    const canvas = document.canvas;
    const cell = canvas.nodes.find(n => n.id === msg.cellNodeId && n.type === 'code') as CodeNode | undefined;
    if (!cell) return;
    const live = this.liveKernelOfCell(canvas, cell.id, manager);
    if (!live) {
      void vscode.window.showWarningMessage('Skena: no running kernel bound to this cell.');
      return;
    }
    if (msg.confirm) {
      const choice = await vscode.window.showWarningMessage(
        'Interrupt this cell’s execution?', { modal: true }, 'Interrupt',
      );
      if (choice !== 'Interrupt') return;
    }
    try {
      await manager.interrupt(live.server, live.kernelId);
    } catch (e) {
      void vscode.window.showErrorMessage(`Skena: interrupt failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * "Skena: Add Kernel" — QuickPick over configured Jupyter servers. Two groups:
   * "Start new kernel" lists the server's kernel specs (the environments), and
   * "Running kernels" lists live kernels (named by their session) to attach to.
   * The chosen kernel becomes a KernelNode delivered via addNodeResult — or, when the request
   * names a section (`forSection`), a KernelRecord delivered via kernelAdded.
   */
  private async handleAddKernel(
    msg:            MsgAddKernel,
    manager:        KernelManager,
    document:       SkenaDocument,
    send:           (m: HostToWebview) => void,
    commit:         Commit,
  ): Promise<void> {
    const servers = manager.allServers();
    if (!servers.length) {
      void vscode.window.showWarningMessage(`Skena: no Jupyter servers configured; looked in: ${manager.looked().join('; ')}.`);
      return;
    }

    type Item = vscode.QuickPickItem & { server?: string; kernelId?: string; specName?: string; display?: string; start?: boolean };
    const sep = (label: string): Item => ({ label, kind: vscode.QuickPickItemKind.Separator });
    const items: Item[] = [];
    for (const s of servers) {
      // - start-new: the kernel specs (environments) this server can launch
      items.push(sep(`${s.name} — start new kernel`));
      try {
        for (const spec of await listKernelSpecs(s)) items.push({
          label: `$(add) ${spec.displayName}`, description: 'new kernel',
          server: s.name, specName: spec.name, display: spec.displayName, start: true,
        });
      } catch { /* - specs unavailable on this server */ }
      // - attach: live kernels, labelled by the notebook/session they belong to
      try {
        const [kernels, sessions] = await Promise.all([
          listKernels(s),
          listSessions(s).catch(() => new Map<string, string>()),
        ]);
        if (kernels.length) items.push(sep(`${s.name} — running kernels`));
        for (const k of kernels) {
          const where = sessions.get(k.id);
          items.push({
            label: `$(debug-disconnect) ${where || k.name}`,
            description: `attach · ${k.state} · ${k.id.slice(0, 8)}`,
            server: s.name, kernelId: k.id, display: k.name,
          });
        }
      } catch { /* - server unreachable */ }
    }

    const pick = await vscode.window.showQuickPick(items, {
      placeHolder: 'Start a new kernel from a spec, or attach to a running one',
      matchOnDescription: true,
    });
    if (!pick || (!pick.start && !pick.kernelId)) return;

    let kernelId    = pick.kernelId;
    let displayName = pick.display ?? 'kernel';
    if (pick.start) {
      const server = manager.serverByName(pick.server as string);
      if (!server) return;
      try {
        const k = await startKernel(server, pick.specName);
        kernelId = k.id;
      } catch (e) {
        void vscode.window.showErrorMessage(`Skena: failed to start kernel: ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
    }

    if (!pick.server) return;

    if (msg.forSection) {
      // - a section's kernel is a record in the canvas file, not a node; made on the canvas as it is when
      //   written. Written by the host first: a run on the section can resolve it at once, and a started
      //   kernel is never orphaned if the webview fails to save
      const server = pick.server;
      const { result: kernel } = await commit(canvas => {
        const existing = (canvas.metadata?.kernels?.length ?? 0) + canvas.nodes.filter(n => n.type === 'kernel').length;
        const record: KernelRecord = {
          id: `k-${Date.now().toString(36)}`,
          server,
          kernelId,
          displayName,
          spec: pick.specName ?? pick.display,
          colorIndex: nextKernelColorIndex(existing),
        };
        canvas.metadata = { ...canvas.metadata, kernels: [...(canvas.metadata?.kernels ?? []), record] };
        // - the lane can be gone (deleted while the QuickPick was open); the record is still kept, unbound
        const lane = canvas.metadata.sections?.find(l => l.id === msg.forSection);
        if (lane) lane.kernelId = record.id;
        return record;
      });
      send({ type: 'kernelAdded', sectionId: msg.forSection, kernel });
      return;
    }

    // - place where the webview asked (viewport centre for the command, or the right-click point for
    //   the context menu) so the kernel lands where the user is looking. Fall back to near the last
    //   node only when no position was supplied.
    let x: number, y: number;
    if (msg.position) {
      x = Math.round(msg.position.x);
      y = Math.round(msg.position.y);
    } else {
      const nodes = document.canvas.nodes;
      x = 200; y = 200;
      if (nodes.length) {
        const last = nodes[nodes.length - 1];
        x = last.x + last.width + 60;
        y = last.y;
      }
    }

    const node: KernelNode = {
      id:          `kernel-${Date.now().toString(36)}`,
      type:        'kernel',
      server:      pick.server,
      kernelId,
      displayName,
      spec:        pick.specName ?? pick.display,   // - remember the kernelspec so a restart relaunches the same env
      x, y, width: NODE_SIZE.kernel.w, height: NODE_SIZE.kernel.h,
    };
    send({ type: 'addNodeResult', node, autoEdit: false });
  }

  // ─── Floating chat handlers ──────────────────────────────────────────────────

  // - the model button's text: this canvas's model and effort, else the global model
  private chatModelInfo(document: SkenaDocument): MsgChatModelInfo {
    const aiCfg    = vscode.workspace.getConfiguration('skena.ai');
    const provider = aiCfg.get<string>('provider') ?? '';
    return {
      type:        'chatModelInfo',
      model:       document.canvas.metadata?.aiModel || aiCfg.get<string>('model') || '',
      effort:      shownEffort(document.canvas.metadata?.aiEffort, provider),
      provider,
      sessionName: this.sessionNameFor(document),
    };
  }

  /** Handle a floating chat message: build context, call Claude, stream back. */
  private async handleFloatingChatSend(
    msg:       MsgFloatingChatSend,
    panel:     vscode.WebviewPanel,
    document:  SkenaDocument,
    canvasDir: string,
    resolver:  FileResolver,
    commit:    Commit,
  ): Promise<void> {
    const send = (m: HostToWebview) => panel.webview.postMessage(m);

    // - history arrives from the webview; persist to workspaceState so it
    // - survives panel close and canvas rename (keyed by URI, not filename)
    const historyKey = `skena.chatHistory.${document.uri.toString()}`;
    await this.context.workspaceState.update(historyKey, msg.history ?? []);

    // - drop the last entry — that's the user message we're handling right now,
    // - already captured separately as msg.message
    const priorHistory = (msg.history ?? [])
      .slice(0, -1)
      .filter((m): m is Extract<ChatItem, { kind: 'text' }> => (m as ChatItem).kind === 'text')
      .map(m => ({ role: m.role, content: m.content }));

    // - harness agent has a Read tool → give it file paths (handles .ipynb etc);
    // - other adapters have no file tools → inline content as before
    const aiCfg          = vscode.workspace.getConfiguration('skena.ai');
    const provider       = aiCfg.get<string>('provider') ?? 'anthropic';
    const restoreSession = aiCfg.get<boolean>('session.restore') ?? true;
    const sessionKey     = `skena.chatSession.${document.uri.toString()}`;
    const sessionId      = restoreSession ? this.context.workspaceState.get<string>(sessionKey) ?? null : null;

    const resolveFsPath = (uri: string) => {
      const r = resolver.resolve(uri, canvasDir);
      return r && !r.isNotion ? r.fsPath : null;
    };

    // - harness: static role is set once at spawn; the live canvas snapshot is
    //   folded into THIS message (the persistent CC process keeps prior turns,
    //   so history is never re-sent). Other adapters: full system + replayed history.
    const attachments = msg.attachments ?? [];
    const harness     = provider === 'harness';
    let systemPrompt: string;
    let apiHistory: { role: 'user' | 'assistant'; content: string }[];
    try {
      const attached = formatAttachments(await attachmentBlocks(attachments, document.canvas, canvasDir, {
        fileNodeMode: harness ? 'path' : 'content', resolveFsPath,
      }, harness));
      if (harness) {
        systemPrompt = buildStaticSystemPrompt(path.basename(document.uri.fsPath, '.canvas'));
        const snapshot = await buildCanvasContext(document.uri.fsPath, document.canvas, msg.activeNodeId, {
          fileNodeMode: 'path', resolveFsPath, viewport: msg.viewport,
        });
        apiHistory = [{ role: 'user', content: [snapshot, attached, `---\n\n${msg.message}`].filter(Boolean).join('\n\n') }];
      } else {
        systemPrompt = await buildSystemPrompt(document.uri.fsPath, document.canvas, msg.activeNodeId, {
          fileNodeMode: 'content', resolveFsPath, viewport: msg.viewport,
        });
        apiHistory = [...priorHistory, { role: 'user', content: attached ? `${attached}\n\n---\n\n${msg.message}` : msg.message }];
      }
    } catch (e) {
      send({ type: 'floatingChatError', message: `Context error: ${(e as Error).message}` });
      return;
    }

    // - harness provider needs the canvas path + workspace dir to target its MCP server
    const workspaceDir = vscode.workspace.getWorkspaceFolder(document.uri)?.uri.fsPath
                      ?? path.dirname(document.uri.fsPath);

    const client = await this.llmClient();
    await client.chat(systemPrompt, apiHistory, CANVAS_TOOLS, {
      onText: (delta) => {
        send({ type: 'floatingChatDelta', delta });
      },

      onToolUse: async (tool) => {
        if (tool.name === 'add_note') {
          const content = (tool.input['content'] as string) ?? '';
          // - made on the canvas as it is when written
          let addResult: ReturnType<SkenaEditorProvider['addNoteToCanvas']> = null;
          try {
            addResult = (await commit(() => this.addNoteToCanvas(document, msg.activeNodeId, content))).result;
          } catch { return 'The canvas could not be written; the note was not added.'; }
          if (addResult) {
            send({ type: 'floatingChatNodeAdded', node: addResult.node, edge: addResult.edge, moved: addResult.moved, sections: document.canvas.metadata?.sections });
          }
          return content ? 'Note added to canvas.' : 'No content provided.';
        }

        if (tool.name === 'read_node') {
          const label = (tool.input['label'] as string) ?? '';
          const node  = document.canvas.nodes.find(n => n.nodeLabel === label);
          if (!node) return `No node with label ${label} found.`;
          const content = await nodeContent(node, canvasDir, 3000);
          return content || '(empty)';
        }

        if (tool.name === 'list_nodes') {
          const lines = document.canvas.nodes
            .filter(n => n.type !== 'group')
            .map(n => `[${n.nodeLabel ?? n.id.slice(0, 6)}] (${n.type}) ${nodeTitle(n)}`);
          return lines.join('\n') || '(no nodes)';
        }

        return 'Unknown tool.';
      },

      onDone:  (usage) => send({ type: 'floatingChatDone', costUsd: usage?.costUsd, deltaUsd: usage?.deltaUsd }),
      onError: (message) => send({ type: 'floatingChatError', message }),
      onToolEvent: (event) => send({ type: 'floatingChatToolEvent', event }),
      onUsage:     (usage) => send({ type: 'floatingChatUsage', usage }),
      // - persist the CC session id so the next open can --resume it
      onSessionId: (id) => { void this.context.workspaceState.update(sessionKey, id); },
    }, {
      canvasPath:   document.uri.fsPath,
      activeNodeId: msg.activeNodeId,
      workspaceDir,
      sessionId,
      restoreSession,
      model:        document.canvas.metadata?.aiModel,
      effort:       document.canvas.metadata?.aiEffort,
      images:       harness ? attachments.flatMap(a => (a.kind === 'image' ? [{ mediaType: a.mediaType, data: a.data }] : [])) : [],
    });
  }

  /**
   * The chat's text note, right of the focused node with an edge from it, laid out by the engine
   * (`addChatNote`). Mutates `document.canvas` in place; the caller writes it.
   */
  private addNoteToCanvas(
    document:     SkenaDocument,
    activeNodeId: string | null,
    content:      string,
  ): { node: CanvasNode; edge?: CanvasEdge; moved: { id: string; x: number; y: number }[] } | null {
    const now = Date.now();
    return addChatNote(document.canvas, activeNodeId, content, `ai-${now.toString(36)}`, now);
  }

  private async handleChatMessage(
    msg: MsgChatMessage,
    panel: vscode.WebviewPanel,
  ): Promise<void> {
    // - Phase 5: AI chat node — placeholder
    panel.webview.postMessage({
      type: 'chatChunk',
      nodeId: msg.nodeId,
      delta: '[AI chat coming in Phase 5]',
      done: true,
    } satisfies HostToWebview);
  }

  // ─── webview HTML ────────────────────────────────────────────────────────────

  // - webview.css without its fonts, read once (dist does not change while the extension runs)
  private pictureCss: string | null = null;

  private getWebviewHtml(webview: vscode.Webview): string {
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview.js')
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview.css')
    );
    const plotlyUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'plotly.min.js')
    );
    // - a copy of that CSS for the node pictures (nodePictures.ts), which put a node's markup and the
    //   page's rules in an SVG: the <link>ed sheet comes from the resource origin, and the page cannot read
    //   the rules of a sheet from another origin. Fonts left out (they are megabytes of data urls);
    //   media="not all", so it is never applied
    if (this.pictureCss === null && nodePicturesOn()) {
      try {
        this.pictureCss = readFileSync(vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview.css').fsPath, 'utf-8')
          .replace(/@font-face\s*\{[^}]*\}/g, '')
          .replace(/<\/style/gi, '<\\/style');
      } catch {
        this.pictureCss = '';
      }
    }

    // - Content Security Policy: allow scripts from extension dist + vscode-resource
    // - https: in style-src / font-src is required for user-configured markdown.styles
    // - (e.g. cdn.jsdelivr.net CSS that may also reference external fonts)
    const csp = [
      `default-src 'none'`,
      // - wasm-unsafe-eval: shiki's oniguruma syntax-highlighter is WebAssembly; without
      // - this the WASM compile is CSP-blocked (breaks code highlighting in nodes + CodeRenderer)
      // - the script CDNs: an .html file node's page loads its libraries from them (HtmlFrame, a srcdoc
      // - frame, keeps this policy)
      `script-src ${webview.cspSource} 'unsafe-inline' 'wasm-unsafe-eval' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com`,
      `style-src ${webview.cspSource} 'unsafe-inline' https:`,
      `img-src ${webview.cspSource} data: blob: https:`,
      `font-src ${webview.cspSource} data: https:`,
      // - a media file node's <video> / <audio>: the file by its webview URL
      `media-src ${webview.cspSource} blob: data:`,
      // - an interactive html node's page (HtmlFrame keeps this policy): workers it makes from blob: URLs, and
      // - fetch / XHR to the script CDNs (three.js loaders read models and JSON with fetch)
      `worker-src blob:`,
      `connect-src https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com`,
    ].join('; ');

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Skena Canvas</title>
  <link rel="stylesheet" href="${styleUri}" />
  ${nodePicturesOn() ? `<style id="skena-picture-css" media="not all">${this.pictureCss ?? ''}</style>` : ''}
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    /* - Monaco's CSS is written for content-box: a box given a width and a padding (a tree's twistie,
       - a find widget button) is that width plus the padding. Zero specificity, so the box-sizing rules
       - Monaco does set still win */
    :where(.monaco-editor, .monaco-editor *) { box-sizing: content-box; }
    html, body, #root { width: 100%; height: 100%; overflow: hidden; background: var(--vscode-editor-background); }
  </style>
</head>
<body>
  <!-- - shown from the first frame until the canvas has drawn its nodes (CanvasView removes it) -->
  <div id="skena-loading" class="skena-progress-backdrop"><div class="skena-progress" role="status"><div class="skena-progress-spin"></div><div class="skena-progress-text">Loading canvas…</div></div></div>
  <div id="root" data-plotly-uri="${plotlyUri}"></div>
  <script src="${scriptUri}"></script>
</body>
</html>`;
  }
}

// ─── SkenaDocument ────────────────────────────────────────────────────────────

export class SkenaDocument implements vscode.CustomDocument {
  private _canvas: CanvasData = { nodes: [], edges: [] };

  constructor(readonly uri: vscode.Uri) {}

  get canvas(): CanvasData { return this._canvas; }

  updateFromDisk(canvas: CanvasData): void {
    this._canvas = canvas;
  }

  dispose(): void {}
}
