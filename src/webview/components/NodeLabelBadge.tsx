/**
 * NodeLabelBadge — reference label in the top-right corner of every canvas node.
 *
 * Sized to match NodeHeader height (34 px square) so it aligns flush with the
 * header bar on FileNodes and looks like a natural corner tab on all others.
 *
 * Border-radius matches the node's own 6 px top-right corner; the inner
 * (bottom-left) corner is rounded to soften the cut into the content area.
 *
 * Rendered as a plain absolutely-positioned element (sibling of .skena-node
 * inside the React Flow node wrapper) — not clipped by .skena-node overflow.
 *
 * Example labels: N3, M12, J5, L2, R1 …
 *
 * A node's tags are drawn at its bottom-left corner by NodeTagChips.
 */

import React from 'react';
import { LABEL_TEXT_COLOR, LABEL_BG_COLOR } from '../canvas/palette';

interface Props {
  label:      string | undefined;
  /** - the badge's height when the node's header is not 34 px (a code cell's), a CSS length */
  height?:    string;
  /** - the node's zoom variables, for a height written with them */
  vars?:      React.CSSProperties;
}

export function NodeLabelBadge({ label, height, vars }: Props): JSX.Element | null {
  if (!label) return null;
  return (
    <span
      style={{
        ...vars,
        position:        'absolute',
        top:             0,
        right:           0,
        zIndex:          10,
        width:           34,
        height:          height ?? 34,
        display:         'flex',
        alignItems:      'center',
        justifyContent:  'center',
        fontFamily:      'monospace',
        fontSize:        14,
        fontWeight:      800,
        letterSpacing:   '0.03em',
        color:           LABEL_TEXT_COLOR,
        background:      LABEL_BG_COLOR,
        // - top-right matches node border-radius; bottom-left softens the inner cut
        borderRadius:    '0 6px 0 8px',
        pointerEvents:   'none',
        userSelect:      'none',
      }}
    >
      {label}
    </span>
  );
}
