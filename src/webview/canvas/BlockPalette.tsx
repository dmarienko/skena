import React, { useState } from 'react';

/**
 * The block palette: a column of icons at the right edge of the canvas, centred top to bottom. A click
 * adds the block one gap under the focused node (where `o` and Alt+X j put one), or centred on the pane
 * with nothing focused; dragging a block onto the canvas adds it at the drop point. Both go out as
 * `skena:addBlock`, which CanvasView places. A name shows to the left of the icon under the pointer.
 */

export type BlockKind = 'text' | 'code' | 'link' | 'search' | 'knowledge' | 'whiteboard';

/** - the drag data type a block carries onto the canvas; its value is the BlockKind */
export const BLOCK_MIME = 'application/x-skena-block';

const BLOCKS: { kind: BlockKind; title: string; icon: JSX.Element }[] = [
  { kind: 'text',       title: 'Text note',                  icon: <path d="M3 3h10M8 3v10" /> },
  { kind: 'code',       title: 'Code cell',                  icon: <path d="M6 4L2 8l4 4M10 4l4 4-4 4" /> },
  { kind: 'link',       title: 'URL…',                       icon: <path d="M7 9a3 3 0 0 0 4 0l2-2a3 3 0 0 0-4-4l-1 1M9 7a3 3 0 0 0-4 0L3 9a3 3 0 0 0 4 4l1-1" /> },
  { kind: 'search',     title: 'From search… (vault, workspace)', icon: <path d="M4 2h5l3 3v9H4zM9 2v3h3" /> },
  { kind: 'knowledge',  title: 'Knowledge… (Ctrl+F)',        icon: <><circle cx="7" cy="7" r="4" /><path d="M10 10l4 4" /></> },
  { kind: 'whiteboard', title: 'Whiteboard',                 icon: <><rect x="2" y="3" width="12" height="9" rx="1" /><path d="M4 9l3-3 2 2 3-3M8 12v2" /></> },
];

export function addBlock(kind: BlockKind, at?: { x: number; y: number }): void {
  window.dispatchEvent(new CustomEvent('skena:addBlock', { detail: { kind, at } }));
}

export function BlockPalette(): JSX.Element {
  const [hover, setHover] = useState<BlockKind | null>(null);
  return (
    <div
      className="skena-block-palette"
      // - the canvas menu is for the pane; a right click here opens nothing
      onContextMenu={e => { e.preventDefault(); e.stopPropagation(); }}
      style={{
        position:      'absolute',
        right:         10,
        top:           '50%',
        transform:     'translateY(-50%)',
        zIndex:        5,
        display:       'flex',
        flexDirection: 'column',
        gap:           2,
        padding:       '4px 3px',
        background:    'var(--vscode-sideBar-background, #252526)',
        border:        '1px solid var(--vscode-editorWidget-border, #454545)',
        borderRadius:  6,
      }}
    >
      {BLOCKS.map(b => (
        // - a div, not a button: a click must not take the focus, or the canvas keys stop at it
        <div
          key={b.kind}
          role="button"
          aria-label={b.title}
          data-block={b.kind}
          draggable
          onClick={() => addBlock(b.kind)}
          onDragStart={e => {
            setHover(null);
            e.dataTransfer.setData(BLOCK_MIME, b.kind);
            e.dataTransfer.effectAllowed = 'copy';
          }}
          onMouseEnter={() => setHover(b.kind)}
          onMouseLeave={() => setHover(h => (h === b.kind ? null : h))}
          style={{
            position:       'relative',
            width:          26,
            height:         26,
            display:        'flex',
            alignItems:     'center',
            justifyContent: 'center',
            borderRadius:   4,
            cursor:         'pointer',
            color:          'var(--vscode-foreground, #cccccc)',
            background:     hover === b.kind ? 'var(--vscode-list-hoverBackground)' : 'transparent',
          }}
        >
          <svg viewBox="0 0 16 16" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
            {b.icon}
          </svg>
          {hover === b.kind && (
            <span
              style={{
                position:      'absolute',
                right:         'calc(100% + 8px)',
                top:           '50%',
                transform:     'translateY(-50%)',
                whiteSpace:    'nowrap',
                pointerEvents: 'none',
                padding:       '3px 8px',
                borderRadius:  4,
                fontSize:      12,
                color:         'var(--vscode-editorHoverWidget-foreground, var(--vscode-foreground, #cccccc))',
                background:    'var(--vscode-editorHoverWidget-background, #202020)',
                border:        '1px solid var(--vscode-editorHoverWidget-border, #454545)',
              }}
            >
              {b.title}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}
