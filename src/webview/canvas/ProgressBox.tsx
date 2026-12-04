import React from 'react';

/**
 * A box in the middle of the canvas pane over a dimmed backdrop: a spinner and what is going on, or a tick or a
 * cross once it ended (a kernel restart). The page's own loading box (editor-provider getWebviewHtml) has the
 * same look, from the same classes (canvas.css .skena-progress).
 */
export function ProgressBox({ text, phase }: { text: string; phase: 'busy' | 'done' | 'failed' }): JSX.Element {
  return (
    <div className="skena-progress-backdrop">
      <div className="skena-progress" role="status">
        {phase === 'busy'
          ? <div className="skena-progress-spin" />
          : <span className={`skena-progress-mark skena-progress-mark--${phase}`}>{phase === 'done' ? '✓' : '✕'}</span>}
        <div className="skena-progress-text">{text}</div>
      </div>
    </div>
  );
}
