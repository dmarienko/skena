import { createContext } from 'react';

// - every tag of the canvas (shared/nodeTags.ts canvasTags), read when a node's tag list opens. CanvasView
//   provides one function for the view's whole life, so no node re-renders when a tag changes.
export const CanvasTagsContext = createContext<() => string[]>(() => []);
