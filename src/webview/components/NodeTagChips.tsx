/**
 * NodeTagChips — a node's tags as chips at its bottom-right corner: its stored `tags`, then the #words of
 * its text (shared/nodeTags.ts). At most MAX_CHIPS, then a "+n" chip, then the add button, a "#" between
 * two corner marks, shown while the node is hovered or selected (canvas.css).
 *
 * A click on the chips or the button opens TagList beside them: every tag of the canvas, the node's own ticked. A
 * change goes to CanvasView as skena:nodeTags, which makes it one undo step and saves it.
 *
 * Like NodeLabelBadge, a sibling of .skena-node inside the React Flow node wrapper, sized in canvas px.
 * It sits inside the drawn border, which is wider than the node's own below zoom 1 (--skena-band-extra).
 */

import React, { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CanvasNode } from '../../shared/types';
import { byName, cleanTag, textTagsOf } from '../../shared/nodeTags';
import { TAG_CHIP_MORE, tagChipColor } from '../canvas/palette';
import { BAND_CLASS, baseBorderWidth, useBandVars } from '../canvas/nodes/nodeShared';
import { CanvasTagsContext } from '../canvas/CanvasTagsContext';
import { isVsCodeKey } from '../canvas/vscodeKeys';

const MAX_CHIPS = 3;
const NO_TAGS: readonly string[] = [];
// - from the inner edge of the drawn border: at zoom 1 the chips end 8.7 px in from the right, clear of the
//   corner resize handle, which reaches 7 px in
const INSET_RIGHT = 6;
const INSET_BOTTOM = 3;
const BORDER = baseBorderWidth(1.5);

const CHIP: React.CSSProperties = {
  display:      'inline-block',
  height:       18,
  lineHeight:   '18px',
  padding:      '0 6px',
  borderRadius: 4,
  fontFamily:   'var(--vscode-font-family, system-ui, sans-serif)',
  fontSize:     11,
  fontWeight:   600,
  whiteSpace:   'nowrap',
  overflow:     'hidden',
  textOverflow: 'ellipsis',
  maxWidth:     120,
  minWidth:     0,
  flexShrink:   1,
  boxShadow:    '0 0 0 1px rgba(0, 0, 0, 0.35)',
};

const stop = (e: React.SyntheticEvent): void => e.stopPropagation();

// - the text tags read from the node's text, again only when that text changes
function useTextTags(node: CanvasNode): string[] {
  const text = node.type === 'text' ? node.text
    : node.type === 'cell' ? (node.format === 'markdown' ? node.content : '')
    : node.type === 'code' ? node.code
    : '';
  const language = node.type === 'code' ? node.language : undefined;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => textTagsOf(node), [node.type, text, language]);
}

export function NodeTagChips({ id, node }: { id: string; node: CanvasNode }): JSX.Element {
  const stored = node.tags ?? NO_TAGS;
  const textTags = useTextTags(node);
  const shown = useMemo(() => [...new Set([...stored, ...textTags])], [stored, textTags]);
  const bandVars = useBandVars();
  const rowRef = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const close = useCallback(() => setAnchor(null), []);

  const chips = shown.slice(0, MAX_CHIPS);
  const more = shown.length - chips.length;
  const toggle = (e: React.MouseEvent): void => {
    e.stopPropagation();
    setAnchor(a => (a ? null : rowRef.current?.getBoundingClientRect() ?? null));
  };

  return (
    <>
      <div
        ref={rowRef}
        data-sk-tag-anchor={id}
        className={`skena-tag-row ${BAND_CLASS} nodrag nopan${anchor ? ' skena-tag-row--open' : ''}`}
        title={shown.length ? shown.join(', ') : 'add a tag'}
        style={{
          ...bandVars,
          position:  'absolute',
          right:     `calc(${BORDER} + ${INSET_RIGHT}px + var(--skena-band-extra))`,
          bottom:    `calc(${BORDER} + ${INSET_BOTTOM}px + var(--skena-band-extra))`,
          zIndex:    10,
          display:   'flex',
          alignItems: 'center',
          justifyContent: 'flex-end',
          gap:       3,
          maxWidth:  'calc(100% - 64px)',
          cursor:    'pointer',
          userSelect: 'none',
        }}
        onPointerDown={stop}
        onMouseDown={stop}
        onDoubleClick={stop}
        onClick={toggle}
      >
        {chips.map(t => {
          const c = tagChipColor(t);
          return <span key={t} style={{ ...CHIP, background: c.bg, color: c.fg }}>{t}</span>;
        })}
        {more > 0 && <span style={{ ...CHIP, flexShrink: 0, background: TAG_CHIP_MORE.bg, color: TAG_CHIP_MORE.fg }}>+{more}</span>}
        <span className="skena-tag-add" title="tags"><span>#</span></span>
      </div>
      {anchor && <TagList anchor={anchor} nodeId={id} stored={stored} textTags={textTags} onClose={close} />}
    </>
  );
}

const LIST_W = 240;
const LIST_MAX_H = 300;
const FONT = 'var(--vscode-font-family, system-ui, sans-serif)';
const ROW: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, padding: '4px 10px', fontFamily: FONT, fontSize: 12, color: 'var(--sk-text1)', cursor: 'pointer', whiteSpace: 'nowrap' };

function setTags(nodeId: string, tags: string[]): void {
  window.dispatchEvent(new CustomEvent('skena:nodeTags', { detail: { id: nodeId, tags } }));
}

/**
 * The tag list of one node, portalled to the body at screen size. Every tag of the canvas by name; the
 * node's stored tags ticked, a click ticks or unticks one; a tag only in its text ticked and greyed. The
 * box filters the list, Enter adds what it holds; Escape, a click outside or a pan or zoom closes it.
 * The box keeps the focus while the list is open, so canvas keys typed there stay in it.
 */
function TagList({ anchor, nodeId, stored, textTags, onClose }: {
  anchor: DOMRect;
  nodeId: string;
  stored: readonly string[];
  textTags: readonly string[];
  onClose: () => void;
}): JSX.Element {
  const canvasTags = useContext(CanvasTagsContext);
  // - every tag listed since the list opened: one unticked from the only node that had it stays to tick again
  const listed = useRef<Set<string> | null>(null);
  if (!listed.current) listed.current = new Set(canvasTags());
  for (const t of stored) listed.current.add(t);
  for (const t of textTags) listed.current.add(t);
  const all = [...listed.current].sort(byName);

  const [query, setQuery] = useState('');
  const q = query.replace(/^#+/, '').toLowerCase();
  const rows = q ? all.filter(t => t.toLowerCase().includes(q)) : all;
  const typed = cleanTag(query);

  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { inputRef.current?.focus(); }, []);

  useEffect(() => {
    // - a press on this node's chips is theirs: they close the list, and this must not close it first
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Element;
      if (boxRef.current?.contains(t) || t.closest?.('[data-sk-tag-anchor]')?.getAttribute('data-sk-tag-anchor') === nodeId) return;
      onClose();
    };
    // - at window capture, so the canvas's own Escape does not act on the same press
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    const root = document.documentElement;
    const moving = new MutationObserver(() => { if (root.getAttribute('data-skena-interacting') === '1') onClose(); });
    document.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    moving.observe(root, { attributes: true, attributeFilter: ['data-skena-interacting'] });
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
      moving.disconnect();
    };
  }, [onClose, nodeId]);

  // - below the chips, or above them when there is more room there; never off the screen's sides
  const [top, setTop] = useState(anchor.bottom + 4);
  useLayoutEffect(() => {
    const h = boxRef.current?.offsetHeight ?? 0;
    const below = window.innerHeight - anchor.bottom - 8;
    setTop(h <= below || below >= anchor.top - 8 ? anchor.bottom + 4 : Math.max(4, anchor.top - 4 - h));
  }, [anchor, rows.length]);
  // - its right edge under the row's, as the row ends at the node's right
  const left = Math.max(4, Math.min(anchor.right - LIST_W, window.innerWidth - LIST_W - 4));

  const toggle = (t: string): void => {
    setTags(nodeId, stored.includes(t) ? stored.filter(x => x !== t) : [...stored, t]);
  };
  const add = (): void => {
    if (!typed) return;
    if (!stored.includes(typed)) setTags(nodeId, [...stored, typed]);
    setQuery('');
  };

  return createPortal(
    <div
      ref={boxRef}
      className="skena-tag-list nodrag nopan nowheel"
      style={{
        position: 'fixed', left, top, zIndex: 1000, width: LIST_W,
        background: 'var(--sk-bg2)', border: '1px solid var(--sk-border)', borderRadius: 8,
        boxShadow: '0 4px 16px rgba(0,0,0,0.35)', display: 'flex', flexDirection: 'column', overflow: 'hidden',
      }}
      // - React carries a portal's events up to the node: they would select it, pan to it or start a drag.
      //   A press on a row leaves the focus in the box, so the canvas keys stay out while the list is open.
      onPointerDown={stop}
      onMouseDown={e => { e.stopPropagation(); if (e.target !== inputRef.current) e.preventDefault(); }}
      onClick={stop}
      onDoubleClick={stop}
      onContextMenu={stop}
    >
      <div style={{ maxHeight: LIST_MAX_H, overflowY: 'auto', padding: '4px 0' }}>
        {rows.length === 0 && (
          <div style={{ ...ROW, cursor: 'default', color: 'var(--sk-text2)' }}>
            {typed ? `Enter adds "${typed}"` : 'no tags on this canvas yet'}
          </div>
        )}
        {rows.map(t => {
          const own = stored.includes(t);
          const inText = !own && textTags.includes(t);
          const c = tagChipColor(t);
          return (
            <div
              key={t}
              data-sk-tag={t}
              className="skena-tag-list-row"
              title={inText ? `#${t} is in the node's text` : undefined}
              style={{ ...ROW, ...(inText ? { cursor: 'default', opacity: 0.55 } : null) }}
              onClick={inText ? undefined : () => toggle(t)}
            >
              <span style={{ width: 12, flex: 'none', textAlign: 'center', color: own || inText ? 'var(--sk-text1)' : 'transparent' }}>✓</span>
              <span style={{ ...CHIP, maxWidth: 150, background: c.bg, color: c.fg, cursor: 'inherit' }}>{t}</span>
              {inText && <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--sk-text2)' }}>in text</span>}
            </div>
          );
        })}
      </div>
      <input
        ref={inputRef}
        className="nodrag nopan"
        value={query}
        placeholder="filter or add a tag"
        spellCheck={false}
        onChange={e => setQuery(e.target.value.replace(/\s/g, ''))}
        onKeyDown={e => {
          if (!isVsCodeKey(e)) e.stopPropagation();
          if (e.key === 'Enter') { e.preventDefault(); add(); }
        }}
        style={{
          margin: 0, padding: '6px 10px', border: 'none', borderTop: '1px solid var(--sk-border)', outline: 'none',
          background: 'var(--sk-bg1)', color: 'var(--sk-text1)', fontFamily: FONT, fontSize: 12,
        }}
      />
    </div>,
    document.body,
  );
}
