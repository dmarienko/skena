import React from 'react';

/**
 * Shows a standalone HTML document (a .html file node) in a sandboxed frame, with its scripts running.
 * `allow-scripts` without `allow-same-origin` gives the page an opaque origin: it cannot reach the canvas,
 * the webview's state or the extension, and its storage calls throw. A srcdoc frame keeps the webview's
 * content security policy, which allows inline scripts and the script CDNs it lists (editor-provider.ts).
 * `nodrag nowheel`: the pointer and the wheel belong to the page.
 */
export function HtmlFrame({ html, title }: { html: string; title: string }): JSX.Element {
  return <iframe className="skena-html-frame nodrag nowheel" sandbox="allow-scripts" srcDoc={html} title={title} />;
}
