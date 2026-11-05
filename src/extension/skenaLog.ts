/**
 * The "Skena" output channel (View → Output → Skena), one for the whole extension: vault indexing, run
 * timings. VS Code writes it under the server's logs folder too, so it can be read on a remote host.
 */
import * as vscode from 'vscode';

let channel: vscode.OutputChannel | null = null;

export function skenaChannel(): vscode.OutputChannel {
  channel ??= vscode.window.createOutputChannel('Skena');
  return channel;
}
