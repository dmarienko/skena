/**
 * Drop a caret that sits outside any field.
 *
 * Monaco's input element (.native-edit-context) holds a caret while its editor has focus. When the editor
 * leaves the page the caret moves to the editor's container and no selectionchange fires. With that caret
 * on the page Chrome spent ~90-150 ms of its own work on every later key press, before the key reached
 * the page (measured on the test canvas). A caret outside a field is never shown, so nothing is lost.
 */
export function dropStrayCaret(): void {
  const sel = document.getSelection();
  if (!sel || sel.type !== 'Caret') return;
  const active = document.activeElement;
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return;
  if (active instanceof HTMLElement && (active.isContentEditable || active.closest('.monaco-editor'))) return;
  sel.removeAllRanges();
}
