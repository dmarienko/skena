// - pure mapping from a raw CC tool call to a curated card view; no DOM. Unit-tested.

export interface ToolTodo { text: string; status: string }

export interface ToolCardView {
  title:      string;
  hidden:     boolean;                 // - suppress the card entirely (e.g. Read)
  showResult: boolean;                 // - render resultPreview under the card
  kind:       'generic' | 'todo';
  todos?:     ToolTodo[];
}

function basename(p: unknown): string {
  const s = typeof p === 'string' ? p : '';
  const i = s.replace(/\/+$/, '').lastIndexOf('/');
  return i >= 0 ? s.slice(i + 1) : s;
}

export function toolCardView(name: string, input: unknown): ToolCardView {
  const inp = (input ?? {}) as Record<string, unknown>;

  if (name === 'Edit' || name === 'Write' || name === 'MultiEdit') {
    return { title: `Edit ${basename(inp.file_path)}`, hidden: false, showResult: true, kind: 'generic' };
  }
  if (name === 'Bash') {
    const cmd = typeof inp.command === 'string' ? inp.command : '';
    const short = cmd.length > 60 ? cmd.slice(0, 60) + '…' : cmd;
    return { title: `Bash: ${short}`, hidden: false, showResult: true, kind: 'generic' };
  }
  if (name === 'Read') {
    return { title: `Read ${basename(inp.file_path)}`, hidden: true, showResult: false, kind: 'generic' };
  }
  if (name === 'TodoWrite') {
    const todos = Array.isArray(inp.todos)
      ? (inp.todos as Array<Record<string, unknown>>).map(t => ({ text: String(t.content ?? t.text ?? ''), status: String(t.status ?? '') }))
      : [];
    return { title: 'Todo', hidden: false, showResult: false, kind: 'todo', todos };
  }
  if (name.startsWith('mcp__skena__')) {
    const rest = name.slice('mcp__skena__'.length).replace(/^canvas_/, 'canvas ').replace(/_/g, ' ');
    const base = rest.startsWith('canvas ') ? rest.replace('canvas ', 'canvas: ') : `canvas: ${rest}`;
    // - the node it is about, so calls in a run (turnRows) tell apart
    const ref = typeof inp.ref === 'string' ? ` ${inp.ref}` : '';
    return { title: base + ref, hidden: false, showResult: true, kind: 'generic' };
  }
  return { title: name, hidden: false, showResult: true, kind: 'generic' };
}

/** - a tool call as the turn list holds it */
export interface ToolCall { kind: 'tool'; id: string; name: string; input: unknown; status: 'running' | 'ok' | 'error' }

/** - one row of a turn: an item as it is, or a run of calls to the same tool shown as one row (`title` ×count) */
export type TurnRow<T> =
  | { kind: 'item'; item: T }
  | { kind: 'run'; key: string; title: string; status: 'running' | 'ok' | 'error'; calls: (T & ToolCall)[] };

/**
 * A turn's items as rows: two or more calls in a row to the same tool, with nothing shown between them, become one
 * row; its title is the calls' own when they all have the same, else the tool's (`Bash`); its status running if
 * one runs, error if one failed, else ok. Calls whose card is hidden (Read) stay hidden and do not end a run.
 */
export function turnRows<T extends { kind: string }>(items: T[]): TurnRow<T>[] {
  const rows: TurnRow<T>[] = [];
  let run: (T & ToolCall)[] = [];
  const flush = () => {
    if (run.length >= 2) {
      const titles = new Set(run.map(c => toolCardView(c.name, c.input).title));
      const status = run.some(c => c.status === 'running') ? 'running' : run.some(c => c.status === 'error') ? 'error' : 'ok';
      const title = titles.size === 1 ? [...titles][0] : toolCardView(run[0].name, {}).title.replace(/[:\s]+$/, '');
      rows.push({ kind: 'run', key: run[0].id, title, status, calls: run });
    } else rows.push(...run.map(item => ({ kind: 'item' as const, item })));
    run = [];
  };
  for (const it of items) {
    if (it.kind !== 'tool') { flush(); rows.push({ kind: 'item', item: it }); continue; }
    const call = it as T & ToolCall;
    if (toolCardView(call.name, call.input).hidden) continue;
    if (run.length > 0 && run[0].name !== call.name) flush();
    run.push(call);
  }
  flush();
  return rows;
}
