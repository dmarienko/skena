/**
 * NoderefNode — a strip with a diamond mark that references a labelled node, or a section (S3), in another canvas.
 * Click (or Enter while focused — handled centrally in CanvasView) opens that canvas and focuses
 * the referenced node, or unfolds the section and focuses its first node. The host resolves canvas#label.
 */

import React, { useCallback, useContext } from 'react';
import { NodeProps, Handle, Position, NodeResizer } from '@xyflow/react';
import { NoderefNode } from '../../../shared/types';
import { formatNodeRef } from '../../../shared/nodeRef';
import { HANDLE_STYLE, ZOOM_WIDTH_CLASS, bandInsetPadding, baseBorderWidth, useZoomVars } from './nodeShared';
import { NodeBorder } from './NodeBorder';
import { nodeBorderColor } from '../palette';
import { MosaicContext } from '../MosaicContext';
import { NODEREF_STRIP_H } from '../../../shared/mosaicLayout';

function vscodePostMessage(msg: unknown) {
  (window as unknown as Record<string, { postMessage: (m: unknown) => void }>)['vscodeApi']?.postMessage(msg);
}

// - strip path noise: remove leading ./ or ../ segments, then drop the .canvas extension
function canvasBasename(p: string): string {
  const name = p.replace(/^(\.\.?\/)+/, '').split('/').pop() ?? p;
  return name.endsWith('.canvas') ? name.slice(0, -7) : name;
}

export function NoderefNodeComponent({ data, id, selected, height }: NodeProps): JSX.Element {
  const node = data as unknown as NoderefNode & { accentColor?: string };
  const borderColor = nodeBorderColor('noderef', node.accentColor);
  const base = canvasBasename(node.canvas);
  const mosaic = useContext(MosaicContext);
  const zoomVars = useZoomVars();
  // - one line in a strip's height; a taller box (a reference from before the strip, 200 x 120) wraps from the top
  const oneLine = (height ?? node.height) <= NODEREF_STRIP_H;
  const text: React.CSSProperties = oneLine ? { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } : { overflowWrap: 'break-word' };

  const open = useCallback(() => {
    vscodePostMessage({ type: 'openFile', uri: formatNodeRef(node.canvas, node.label) });
  }, [node.canvas, node.label]);

  return (
    <>
      <div
        className={`skena-node ${ZOOM_WIDTH_CLASS}`}
        onClick={open}
        onDoubleClick={open}
        title={`Open ${node.canvas} → ${node.label}`}
        style={{
          ...zoomVars,
          border: `${baseBorderWidth(1.5)} solid ${borderColor}`, borderRadius: 6, height: '100%', overflow: 'hidden',
          background: 'var(--vscode-editorWidget-background)',
          padding: `${oneLine ? '0' : bandInsetPadding(8)} ${bandInsetPadding(22)}`,
          display: 'flex', alignItems: oneLine ? 'center' : 'flex-start', gap: 14, cursor: 'pointer',
        }}
      >
        <div style={{ width: 16, height: 16, flex: 'none', boxSizing: 'border-box', transform: 'rotate(45deg)', border: `2px solid ${borderColor}`, marginTop: oneLine ? 0 : 6 }} />
        <div style={{ minWidth: 0, display: 'flex', ...(oneLine ? { alignItems: 'center', gap: 14 } : { flexDirection: 'column', gap: 2 }) }}>
          <span style={{ fontSize: 20, lineHeight: 1.25, fontWeight: 700, color: 'var(--vscode-foreground)', ...text }}>{base} › {node.label}</span>
          {node.title && <span style={{ fontSize: 15, lineHeight: 1.25, opacity: 0.6, minWidth: 0, ...text }}>{node.title}</span>}
        </div>
      </div>
      <NodeBorder base={1.5} color={borderColor} />
      <NodeResizer
        minWidth={120} minHeight={NODEREF_STRIP_H} maxHeight={mosaic ? NODEREF_STRIP_H : undefined}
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
