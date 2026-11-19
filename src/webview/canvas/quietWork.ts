/**
 * When background picture work may run: no key, pointer or wheel input in the last QUIET_MS, and no pan
 * or zoom going on. Not idle callbacks: in a VS Code webview they were seen to come once per 2 s timeout.
 */

export const QUIET_MS = 600;
let lastInput = 0;
for (const type of ['keydown', 'pointerdown', 'wheel']) {
  window.addEventListener(type, () => { lastInput = performance.now(); }, { capture: true, passive: true });
}

/** - how long until the page counts as quiet: 0 when it is */
export function quietIn(): number {
  if (document.documentElement.hasAttribute('data-skena-interacting')) return 300;
  return Math.max(0, QUIET_MS - (performance.now() - lastInput));
}
