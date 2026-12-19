// - the chat console's saved state per canvas
export interface ChatUIState {
  // - null: nothing saved; the console uses its default width
  width:  number | null;
  // - null: never dragged; the conversation fits its content, up to 60vh
  height: number | null;
  folded: boolean;
}

function validSize(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

// - reads both { width, height, folded } and the floating panel's { collapsed, pos, size, inputW }.
// - size.w becomes the width and collapsed becomes folded; pos and inputW have no counterpart.
export function migrateChatUI(saved: unknown): ChatUIState {
  if (!saved || typeof saved !== 'object') return { width: null, height: null, folded: false };
  const o    = saved as Record<string, unknown>;
  const size = o.size as Record<string, unknown> | null | undefined;
  const width  = validSize(o.width) ?? validSize(size?.w);
  // - the floating panel's size.h was the whole panel's, input included: not this height
  const height = validSize(o.height);
  const folded = typeof o.folded === 'boolean' ? o.folded
               : typeof o.collapsed === 'boolean' ? o.collapsed
               : false;
  return { width, height, folded };
}
