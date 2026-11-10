import React, { useEffect, useMemo, useRef, useState } from 'react';
import { framePage, isFrameState, type FrameState } from '../../shared/frameState';
import { frameGone, frameReady } from './frameChannel';

/**
 * Shows a standalone HTML page (an .html file node, an html cell with `interactive`) in a sandboxed frame,
 * with its scripts running. `allow-scripts` without `allow-same-origin` gives the page an opaque origin: it
 * cannot reach the canvas, the webview's state or the extension. A srcdoc frame keeps the webview's content
 * security policy, which allows inline scripts and the script CDNs it lists (editor-provider.ts).
 * The page's localStorage is kept in the node (frameState.ts): each change it reports goes out as
 * `skena:nodeState`, and CanvasView stores it. Once the page says it is ready, messages for the node reach it
 * (frameChannel.ts), and the events it sends go to the extension for canvas_events.
 * `nodrag nowheel`: the pointer and the wheel belong to the page.
 */
// - the webview's VS Code API, as the other components post with it
function vscodePostMessage(msg: unknown): void {
  (window as unknown as Record<string, { postMessage: (m: unknown) => void }>)['vscodeApi']?.postMessage(msg);
}

export function HtmlFrame({ html, title, nodeId, state }: { html: string; title: string; nodeId: string; state?: FrameState }): JSX.Element {
  const frameRef = useRef<HTMLIFrameElement>(null);
  // - the state the page in the frame holds, as JSON: what it last reported, or what it was started with
  const heldRef = useRef(JSON.stringify(state ?? {}));
  // - bumped when the node's state changes from outside the page (an MCP write, a reload): the page is
  //   started again with it. Its own reports come back equal to what it holds and start nothing.
  const [epoch, setEpoch] = useState(0);
  useEffect(() => {
    const s = JSON.stringify(state ?? {});
    if (s !== heldRef.current) { heldRef.current = s; setEpoch(e => e + 1); }
  }, [state]);
  const srcDoc = useMemo(() => framePage(html, JSON.parse(heldRef.current) as FrameState), [html, epoch]);

  useEffect(() => {
    // - posts a message into the page as it is now; a page that restarted says ready again
    const send = (data: unknown) => frameRef.current?.contentWindow?.postMessage({ skena: 'message', data }, '*');
    const onMessage = (e: MessageEvent) => {
      if (!frameRef.current || e.source !== frameRef.current.contentWindow) return;
      const d = e.data as { skenaState?: unknown; skenaReady?: unknown; skenaEvent?: unknown } | null;
      if (!d || typeof d !== 'object') return;
      if (d.skenaReady === true) { frameReady(nodeId, send); return; }
      if ('skenaEvent' in d) { vscodePostMessage({ type: 'nodeEvent', nodeId, data: d.skenaEvent }); return; }
      const s = d.skenaState;
      if (!isFrameState(s)) return;
      heldRef.current = JSON.stringify(s);
      window.dispatchEvent(new CustomEvent('skena:nodeState', { detail: { id: nodeId, state: s } }));
    };
    window.addEventListener('message', onMessage);
    return () => { window.removeEventListener('message', onMessage); frameGone(nodeId, send); };
  }, [nodeId]);

  return <iframe ref={frameRef} className="skena-html-frame nodrag nowheel" sandbox="allow-scripts" srcDoc={srcDoc} title={title} />;
}
