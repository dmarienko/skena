import type { editor as MonacoEditor } from 'monaco-editor';

let next = 0;

/**
 * A key bound in one Monaco editor only, for as long as that editor lives.
 *
 * `editor.addCommand` does not do that: Monaco (0.55, standaloneCodeEditor) adds its key to the keybinding
 * service shared by every editor on the page, with no condition on which editor has the focus, and returns
 * nothing to take it back, so the key keeps calling the handler from any editor after the one that bound it
 * is gone. An action's keys carry the condition `editorId == <this editor>`, and the action is disposed here
 * with the editor.
 */
export function bindEditorKey(editor: MonacoEditor.IStandaloneCodeEditor, keybinding: number, run: () => void): void {
  const action = editor.addAction({ id: `skena.key.${++next}`, label: 'skena key', keybindings: [keybinding], run: () => { run(); } });
  editor.onDidDispose(() => action.dispose());
}
