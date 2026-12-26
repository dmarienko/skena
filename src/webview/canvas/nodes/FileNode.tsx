/**
 * FileNode — renders a vault:// or project-relative file reference.
 * Dispatches to the correct renderer based on fileType.
 *
 * Re-render isolation layers (outermost → innermost):
 *
 *  FileNodeComponent  = memo(FileNodeInner)
 *    → only re-renders when data/id/selected change (node data or user selection)
 *    → does NOT consume ZoomLevelContext, so viewport zoom never reaches it
 *
 *  ZoomGate           = plain component (context consumer)
 *    → re-renders when ZoomLevelContext changes (zoom level threshold crossing)
 *    → tiny: just reads zoom, handles LOD cut, renders ScrollableContent shell
 *
 *  MemoContent        = memo(FileNodeContent)
 *    → only re-renders when fileType/content/resourceUri/zoom/baseUri change
 *    → zoom prop change causes a re-render here but NOT in MarkdownRenderer
 *
 *  MarkdownRenderer   = memo(MarkdownRendererInner)
 *    → only re-renders when content/baseUri change
 *    → zoom does NOT reach here: skips the full ReactMarkdown pipeline
 */

import React, { useCallback, useRef, memo } from 'react';
import { NodeProps, Handle, Position, NodeResizer } from '@xyflow/react';
import { FileNode } from '../../../shared/types';
import { useFileContent } from '../../hooks/useFileContent';
import { useZoomLevel } from '../../hooks/useZoomLevel';
import { NodeHeader } from '../../components/NodeHeader';
import { NodeLabelBadge } from '../../components/NodeLabelBadge';
import { NodeTagChips } from '../../components/NodeTagChips';
import { ScrollableContent } from '../../components/ScrollableContent';
import { MarkdownRenderer } from '../../renderers/MarkdownRenderer';
import { NotebookRenderer } from '../../renderers/NotebookRenderer';
import { CodeRenderer } from '../../renderers/CodeRenderer';
import { ImageRenderer } from '../../renderers/ImageRenderer';
import { HtmlFrame } from '../../renderers/HtmlFrame';
import { useHighlightedHtml } from '../../lib/codeHighlight';
import { BAND_CLASS, HANDLE_STYLE, ZOOM_WIDTH_CLASS, bandHeldScroller, bandInsetPadding, baseBorderWidth, useBandVars, useZoomVars } from './nodeShared';
import { NodeBorder } from './NodeBorder';
import { nodeBorderColor } from '../palette';
import { useContentSizeReport } from './contentSize';

function vscodePostMessage(msg: unknown) {
  (window as unknown as Record<string, { postMessage: (m: unknown) => void }>)['vscodeApi']?.postMessage(msg);
}

// ─── innermost: heavy content renderer (memoized by content identity) ─────────

interface ContentProps {
  fileType:     string;
  content:      string;
  resourceUri:  string | undefined;
  zoom:         string;
  baseUri?:     string;
  file:         string;
  truncated?:   boolean;
  totalSize?:   number;
  /** - pre-rendered HTML from extension host; bypasses ReactMarkdown entirely */
  html?:        string;
  /** - canvas node ID of the enclosing FileNode; forwarded to NotebookRenderer for pin-to-canvas */
  sourceNodeId: string;
  /** - an .html page's kept localStorage (frameState.ts) */
  state?:       Record<string, string>;
}

/**
 * - a video or audio file, played from the URL the extension gives it. A load that fails is tried once
 *   more, 1 to 3 s later (a canvas with many players asks for all of them at once); a second failure shows
 *   the element's own error text, which tells a refused or failed load from a codec it does not have.
 */
function MediaPlayer({ kind, src }: { kind: 'video' | 'audio'; src: string }): JSX.Element {
  const [error, setError] = React.useState<string | null>(null);
  const retried = React.useRef(false);
  React.useEffect(() => { retried.current = false; setError(null); }, [src]);
  const onError = (e: React.SyntheticEvent<HTMLMediaElement>) => {
    const el = e.currentTarget;
    if (!retried.current) {
      retried.current = true;
      setTimeout(() => el.load(), 1000 + Math.random() * 2000);
      return;
    }
    // - MediaError codes: 2 network, 3 decode, 4 source not supported — which a failed load reports too, with the
    //   same text ("Format error"), so 4 names both causes; the element's own text goes with it
    const code = el.error?.code;
    const detail = `error ${code ?? '?'}${el.error?.message ? `: ${el.error.message}` : ''}`;
    setError(code === 3 ? `the file could not be decoded (${detail})`
      : code === 2 ? `the file could not be loaded (${detail})`
      : `the file could not be loaded, or its format or codec is not supported here (${detail})`);
  };
  const style: React.CSSProperties = { display: 'block', width: '100%', ...(kind === 'video' ? { maxHeight: '100%', background: '#000' } : {}) };
  return (
    <>
      {kind === 'video'
        ? <video className="nodrag" src={src} controls preload="metadata" style={style} onError={onError} />
        : <audio className="nodrag" src={src} controls preload="metadata" style={style} onError={onError} />}
      {error && <div className="skena-error">{error} — Ctrl+click the title to open it in VS Code</div>}
    </>
  );
}

const MemoContent = memo(function FileNodeContent({
  fileType, content, resourceUri, zoom, baseUri, file, truncated, totalSize, html, sourceNodeId, state,
}: ContentProps): JSX.Element {
  const mdHtml = useHighlightedHtml(html);
  return (
    <>
      {fileType === 'markdown' && html && (
        // - pre-rendered by extension host (Node.js) — zero cost in the UI thread
        <div className="skena-markdown" dangerouslySetInnerHTML={{ __html: mdHtml ?? html }} />
      )}
      {fileType === 'markdown' && !html && <MarkdownRenderer content={content} baseUri={baseUri} />}
      {fileType === 'notebook' && <NotebookRenderer parsedJson={content} zoom={zoom} sourceNodeId={sourceNodeId} />}
      {(fileType === 'python' || fileType === 'yaml') && (
        <CodeRenderer content={content} language={fileType === 'yaml' ? 'yaml' : 'python'} />
      )}
      {fileType === 'image' && <ImageRenderer resourceUri={resourceUri ?? ''} />}
      {/* - the player's controls take the pointer (nodrag); the wheel stays the canvas's */}
      {fileType === 'video' && <MediaPlayer kind="video" src={resourceUri ?? ''} />}
      {fileType === 'audio' && <MediaPlayer kind="audio" src={resourceUri ?? ''} />}
      {/* - its own frame: the page's scripts run, and its styles stay inside it */}
      {fileType === 'html' && <HtmlFrame html={content} title={file ?? ''} nodeId={sourceNodeId} state={state} />}
      {fileType !== 'markdown' && fileType !== 'notebook' && fileType !== 'python' &&
       fileType !== 'yaml' && fileType !== 'image' && fileType !== 'html' && fileType !== 'video' && fileType !== 'audio' && (
        <div className="skena-unknown">No preview available</div>
      )}
      {/* - truncation notice: file was too large to send fully */}
      {truncated && totalSize && (
        <div style={{
          marginTop: 8, padding: '5px 8px',
          background:   'rgba(245,158,11,0.12)',
          border:       '1px solid rgba(245,158,11,0.35)',
          borderRadius: 4, fontSize: 11,
          color:        'rgba(245,158,11,0.9)',
          display:      'flex', alignItems: 'center', gap: 8,
        }}>
          <span>⚠ Preview truncated — showing first 200 KB of {(totalSize / 1024 / 1024).toFixed(1)} MB</span>
          <button
            onClick={e => { e.stopPropagation(); vscodePostMessage({ type: 'openFile', uri: file }); }}
            style={{
              marginLeft: 'auto', padding: '2px 8px',
              background:   'rgba(245,158,11,0.2)', border: '1px solid rgba(245,158,11,0.5)',
              borderRadius: 3, cursor: 'pointer', color: 'inherit', fontSize: 11,
            }}
          >Open full file</button>
        </div>
      )}
    </>
  );
});

// ─── middle: zoom-aware LOD gate (the ONLY ZoomLevelContext consumer here) ─────
//
// By isolating useZoomLevel() in this thin component, FileNodeInner is NOT a
// context consumer. Zoom level changes cause only ZoomGate to re-render — NOT
// the full FileNodeInner tree (NodeHeader, handles, callbacks, etc.).

interface ZoomGateProps {
  id:           string;
  status:       string;
  content:      string;
  fileType:     string;
  resourceUri:  string | undefined;
  error:        string | undefined;
  truncated?:   boolean;
  totalSize?:   number;
  file:         string;
  html?:        string;
  sourceNodeId: string;
  state?:       Record<string, string>;
}

function ZoomGate({ id, status, content, fileType, resourceUri, error, truncated, totalSize, file, html, sourceNodeId, state }: ZoomGateProps): JSX.Element {
  const zoom = useZoomLevel();
  const bandVars = useBandVars();

  // - LOD: hide content only at 'minimal' zoom (< 0.3) where nodes are pixel-sized.
  // - 'overview' (0.3–0.8) now stays visible so .md file nodes behave like TextNodes.
  // - The original 'overview' hide was a guard against ReactMarkdown re-parses on
  // - zoom-in. Markdown files now use pre-rendered HTML (dangerouslySetInnerHTML) so
  // - there is no expensive parse to protect. will-change:transform + content-visibility
  // - handle GPU and layout costs; hiding at overview buys nothing.
  const hidden = zoom === 'minimal';
  const scrollRef = useRef<HTMLDivElement>(null);
  // - not while loading, as it does again after each change to the file: the placeholder would fit the node to one row
  useContentSizeReport(id, scrollRef, status === 'loaded' ? (html ?? content) : status === 'error' ? `error:${error}` : null);

  return (
    <ScrollableContent ref={scrollRef} scrollKey={id} hidden={hidden} contentLoaded={status === 'loaded'} className={BAND_CLASS} style={{ ...bandVars, ...bandHeldScroller(6, 8, 6, 8) }}>
      {status === 'loading' && <div className="skena-loading">Loading...</div>}
      {status === 'error'   && <div className="skena-error">{error === 'TOO_LARGE' ? 'File too large to preview' : `Error: ${error}`}</div>}
      {status === 'loaded'  && (
        <MemoContent
          fileType={fileType} content={content} resourceUri={resourceUri}
          zoom={zoom} baseUri={file} file={file}
          truncated={truncated} totalSize={totalSize} html={html}
          sourceNodeId={sourceNodeId} state={state}
        />
      )}
    </ScrollableContent>
  );
}

// ─── outer: full node shell (NOT a context consumer) ──────────────────────────

function FileNodeInner({ data, id, selected }: NodeProps): JSX.Element {
  const node = data as unknown as FileNode & { accentColor?: string };
  const bw = baseBorderWidth(1.5);
  const zoomVars = useZoomVars();
  const { status, content, fileType, resourceUri, error, truncated, totalSize, html } = useFileContent(node.file);

  const openInEditor = useCallback(() => {
    vscodePostMessage({ type: 'openFile', uri: node.file });
  }, [node.file]);

  const onCmdClick = useCallback((e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey) {
      e.stopPropagation();
      openInEditor();
    }
  }, [openInEditor]);

  const borderColor = nodeBorderColor('file', node.accentColor);

  return (
    <>
    <NodeLabelBadge label={node.nodeLabel} />
    <NodeTagChips id={id} node={node} />
    <div
      className={`skena-node skena-node--file ${ZOOM_WIDTH_CLASS}`}
      style={{
        ...zoomVars,
        border:        `${bw} solid ${borderColor}`,
        padding:       bandInsetPadding(),
        height:        '100%',
        display:       'flex',
        flexDirection: 'column',
        borderRadius:  6,
        overflow:      'hidden',
        // - sci-fi focus ring
      }}
      onClick={onCmdClick}
    >
      <NodeHeader
        fileType={fileType}
        uri={node.file}
        content={content}
        accentColor={borderColor}
        onOpen={openInEditor}
        // - an .html page runs in the node and is worked inside: a click on its title only selects it
        openOnClick={fileType !== 'html'}
      />

      <ZoomGate
        id={id} status={status} content={content} fileType={fileType}
        resourceUri={resourceUri} error={error}
        truncated={truncated} totalSize={totalSize} file={node.file} html={html}
        sourceNodeId={id} state={node.state}
      />
    </div>
    <NodeBorder base={1.5} color={borderColor} />
    <NodeResizer
      minWidth={120} minHeight={80}
      isVisible={selected}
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

// - memo: React Flow may re-render all visible nodes on store changes (edge
// - updates, another node resize, etc.). With memo, FileNodeComponent skips
// - re-rendering when its own data/id/selected props are unchanged.
// - NOTE: FileNodeInner does NOT call useZoomLevel(), so it is not a
// - ZoomLevelContext consumer — viewport zoom never causes it to re-render.
export const FileNodeComponent = memo(FileNodeInner);
