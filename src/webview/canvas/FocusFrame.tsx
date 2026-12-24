import React from 'react';
import { ViewportPortal, useStore } from '@xyflow/react';
import { useEditingNodes } from './nodes/editingNodes';

/** - screen px: the gap between a node and its frame, the frame's line, its glow, the corner marks' width and
 *  their longest arm */
const GAP = 4, LINE = 2.5, GLOW = 14, CORNER = 4, ARM = 28;

/**
 * The frame of the focused (selected) nodes, as the looking glass draws its focused node: a square glowing line
 * just outside the node and long square corner marks flush with the line's outer edge, in the colour --skena-focus-color (skena.lookingGlass.focusColor), or
 * --skena-edit-color (skena.lookingGlass.editColor) while the node's editor is open.
 * Drawn in the viewport's own layer, sized in screen px whatever the zoom.
 */
export function FocusFrame(): JSX.Element | null {
  // - one string, so the frame redraws only when a selected node moves, resizes or changes
  const key = useStore(s => s.nodes.filter(n => n.selected).map(n => {
    const internal = s.nodeLookup.get(n.id);
    const at = internal?.internals.positionAbsolute ?? n.position;
    const w = internal?.measured.width ?? n.width ?? 0, h = internal?.measured.height ?? n.height ?? 0;
    return `${n.id},${at.x},${at.y},${w},${h}`;
  }).join(';'));
  const zoom = useStore(s => s.transform[2]);
  const edited = useEditingNodes();
  if (!key) return null;
  const k = 1 / zoom;
  const out = (GAP + LINE) * k;
  return (
    <ViewportPortal>
      {key.split(';').map(part => {
        const [id, ...box] = part.split(',');
        const [x, y, w, h] = box.map(Number);
        const color = edited.has(id) ? 'var(--skena-edit-color)' : 'var(--skena-focus-color)';
        const arm = Math.min(ARM * k, (w + 2 * out) / 3, (h + 2 * out) / 3);
        const corner = (v: 'top' | 'bottom', hz: 'left' | 'right'): React.CSSProperties => ({
          // - offset by the line width from the frame's padding box, so the mark's outer edge is the line's
          position: 'absolute', [v]: -LINE * k, [hz]: -LINE * k, width: arm, height: arm, boxSizing: 'border-box',
          [`border${v === 'top' ? 'Top' : 'Bottom'}`]: `${CORNER * k}px solid ${color}`,
          [`border${hz === 'left' ? 'Left' : 'Right'}`]: `${CORNER * k}px solid ${color}`,
        });
        return (
          <div
            key={part}
            className="skena-focus-frame"
            style={{
              position: 'absolute', left: x - out, top: y - out, width: w + 2 * out, height: h + 2 * out,
              boxSizing: 'border-box', border: `${LINE * k}px solid ${color}`,
              boxShadow: `0 0 ${GLOW * k}px ${color}, inset 0 0 ${(GLOW / 2) * k}px ${color}`,
              pointerEvents: 'none',
            }}
          >
            <div style={corner('top', 'left')} />
            <div style={corner('top', 'right')} />
            <div style={corner('bottom', 'left')} />
            <div style={corner('bottom', 'right')} />
          </div>
        );
      })}
    </ViewportPortal>
  );
}
