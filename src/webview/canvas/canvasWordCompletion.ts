/**
 * Word completion from the current canvas for the text-node editor and the chat input.
 * Registers ONE Monaco completion provider for 'markdown', the language of both editors.
 * Code cells are 'python' and keep their kernel completion (kernelCompletion.ts).
 */

import type * as Monaco from 'monaco-editor/esm/vs/editor/editor.api';
import type { CanvasNode } from '../../shared/types';
import { buildWordList, matchWords, wordBefore, type WordCount } from './canvasWords';

export const CANVAS_WORDS_LANGUAGE = 'markdown';

let registered = false;
let words: WordCount[] = [];
// - where the words come from; read only when a completion is asked for, and only if it changed
let source: (() => CanvasNode[]) | null = null;
let built: (() => CanvasNode[]) | null = null;

/**
 * Where the word list comes from: CanvasView passes a new source whenever its nodes change. The list is
 * built from it when a completion is next asked for, not here: building it takes ~170 ms on a large
 * canvas, and the nodes change on every focus move.
 */
export function setCanvasWords(nodes: () => CanvasNode[]): void {
  source = nodes;
}

function currentWords(): WordCount[] {
  if (source && source !== built) {
    words = buildWordList(source());
    built = source;
  }
  return words;
}

export function ensureCanvasWordCompletion(monaco: typeof Monaco): void {
  if (registered) return;
  registered = true;

  monaco.languages.registerCompletionItemProvider(CANVAS_WORDS_LANGUAGE, {
    provideCompletionItems: (model, position) => {
      const typed = wordBefore(model.getLineContent(position.lineNumber).slice(0, position.column - 1));
      const range: Monaco.IRange = {
        startLineNumber: position.lineNumber, startColumn: position.column - typed.length,
        endLineNumber:   position.lineNumber, endColumn:   position.column,
      };
      return {
        // - asked again on every typed character, so the 50-word cap applies to the current prefix
        incomplete: true,
        suggestions: matchWords(currentWords(), typed).map((w, i) => ({
          label:      w,
          kind:       monaco.languages.CompletionItemKind.Text,
          insertText: w,
          range,
          sortText:   String(i).padStart(3, '0'),
        })),
      };
    },
  });
}
