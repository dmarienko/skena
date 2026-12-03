import { useSyncExternalStore } from 'react';

/**
 * Which nodes have their editor open, for the focus frame (FocusFrame.tsx) to draw in the edit colour.
 * TextNode and CodeNode report their own edit mode here.
 */
const editing = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

export function setNodeEditing(id: string, on: boolean): void {
  if (editing.has(id) === on) return;
  if (on) editing.add(id); else editing.delete(id);
  version++;
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** - the ids of the nodes being edited; the component re-renders when that changes */
export function useEditingNodes(): ReadonlySet<string> {
  useSyncExternalStore(subscribe, () => version);
  return editing;
}
