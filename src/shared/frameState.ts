/**
 * What an interactive html node keeps (an html cell with `interactive`, an .html file node), and its live
 * channel. The page runs in a sandboxed frame with an opaque origin, which has no storage of its own, so a
 * script put in front of the page's own scripts gives it a `localStorage` kept in the node (key → string) and
 * a `sessionStorage` kept in memory. A change goes to the frame's parent as `{ skenaState }` a quarter second
 * after the last one, and once more when the page goes away; the canvas stores it on the node.
 * The same script gives the page `skena.onMessage(fn)`, which hands it each message an agent sends the node
 * (canvas_post_message; the messages that came before the page asked are kept for its first handler), and
 * `skena.send(data)`, which sends an event to the canvas for canvas_events to read. It tells the parent
 * `{ skenaReady }` as the page starts, so messages wait in the canvas until then.
 * No vscode or DOM import: the webview (HtmlFrame) and the HTML export build the page with it.
 */

export type FrameState = Record<string, string>;

/** - the most a node keeps, as JSON; a page writing past it gets the QuotaExceededError real storage throws */
export const FRAME_STATE_LIMIT = 256 * 1024;

export function isFrameState(v: unknown): v is FrameState {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && Object.values(v).every(x => typeof x === 'string');
}

// - JSON that cannot end the <script> it sits in, nor break a line inside it
function scriptJson(v: unknown): string {
  return JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

function shim(state: FrameState): string {
  return `(function () {
  var kept = ${scriptJson(state)};
  var timer = 0;
  function send() { timer = 0; try { parent.postMessage({ skenaState: kept }, '*'); } catch (e) {} }
  function store(data, persist) {
    var has = function (k) { return Object.prototype.hasOwnProperty.call(data, k); };
    var changed = function () { if (persist && !timer) timer = setTimeout(send, 250); };
    var api = {
      getItem: function (k) { k = String(k); return has(k) ? data[k] : null; },
      setItem: function (k, v) {
        k = String(k); v = String(v);
        if (persist) {
          var next = Object.assign({}, data); next[k] = v;
          if (JSON.stringify(next).length > ${FRAME_STATE_LIMIT}) throw new DOMException('this node keeps at most ${FRAME_STATE_LIMIT / 1024} KB', 'QuotaExceededError');
        }
        data[k] = v; changed();
      },
      removeItem: function (k) { k = String(k); if (has(k)) { delete data[k]; changed(); } },
      clear: function () { var any = Object.keys(data).length > 0; Object.keys(data).forEach(function (k) { delete data[k]; }); if (any) changed(); },
      key: function (i) { var ks = Object.keys(data); return i >= 0 && i < ks.length ? ks[i] : null; }
    };
    Object.defineProperty(api, 'length', { get: function () { return Object.keys(data).length; } });
    return api;
  }
  try { Object.defineProperty(window, 'localStorage', { value: store(kept, true), configurable: true }); } catch (e) {}
  try { Object.defineProperty(window, 'sessionStorage', { value: store({}, false), configurable: true }); } catch (e) {}
  addEventListener('pagehide', function () { if (timer) { clearTimeout(timer); send(); } });
  var inbox = [], handlers = [];
  addEventListener('message', function (e) {
    var d = e.data;
    if (e.source !== parent || !d || d.skena !== 'message') return;
    if (!handlers.length) { inbox.push(d.data); return; }
    handlers.forEach(function (h) { try { h(d.data); } catch (err) { setTimeout(function () { throw err; }); } });
  });
  window.skena = {
    onMessage: function (fn) { handlers.push(fn); var q = inbox; inbox = []; q.forEach(function (x) { fn(x); }); },
    send: function (data) { parent.postMessage({ skenaEvent: data }, '*'); }
  };
  try { parent.postMessage({ skenaReady: true }, '*'); } catch (e) {}
})();`;
}

/**
 * `html` with the storage script in front of its own scripts: right after `<head>`, else after `<html>`,
 * else after the doctype, else at the start.
 */
export function framePage(html: string, state: FrameState | undefined): string {
  const tag = `<script>${shim(state ?? {})}</script>`;
  for (const re of [/<head(\s[^>]*)?>/i, /<html(\s[^>]*)?>/i, /^\s*<!doctype[^>]*>/i]) {
    const m = re.exec(html);
    if (m) return html.slice(0, m.index + m[0].length) + tag + html.slice(m.index + m[0].length);
  }
  return tag + html;
}
