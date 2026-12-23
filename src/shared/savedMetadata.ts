import type { CanvasData } from './types';

/**
 * The metadata a save writes: the host's, with the fields the webview owns taken from what it sent.
 */
export function savedMetadata(host: CanvasData['metadata'], sent: CanvasData['metadata']): CanvasData['metadata'] {
  return {
    // - aiModel is host-owned (set via pickModel); sections are webview-owned (fold/create/delete).
    //   A blanket `metadata: host` would silently drop every lane edit.
    ...host,
    sections: sent?.sections ?? host?.sections,
    // - kernels: the webview owns which records exist and their colour; the host owns the live kernelId and the healed spec
    kernels: sent?.kernels?.map(k => {
      const live = host?.kernels?.find(h => h.id === k.id);
      return live ? { ...k, kernelId: live.kernelId, spec: live.spec ?? k.spec } : k;
    }) ?? host?.kernels,
    // - webview-owned and written as sent, so a toggle off or an undo clears them
    layout:         sent?.layout,
    sectionSpacing: sent?.sectionSpacing,
  };
}
