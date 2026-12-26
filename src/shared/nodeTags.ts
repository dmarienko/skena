/**
 * A node's tags: the `tags` it stores plus the #words in its text. A #word is `#`, a letter, then
 * letters, digits, `_` or `-`, at the start of the text or after whitespace. A text note and a markdown
 * cell are read as markdown (nothing in a code span or a fenced block counts); a code cell only in its
 * comments (from a `#` outside a string to the line end), where the word must also be followed by
 * whitespace or the line end, so commented-out code (`#df.head()`) is no tag. No vscode or DOM import.
 */
import type { CanvasNode } from './types';

const TAG_RE = /(?<!\S)#(\p{L}[\p{L}\p{M}\p{Nd}_-]*)/gu;
const CODE_TAG_RE = /(?<!\S)#(\p{L}[\p{L}\p{M}\p{Nd}_-]*)(?=\s|$)/gu;

// - code languages whose line comments start with #; python's triple quotes are its strings too
const HASH_COMMENT = new Set([
  'python', 'py', 'r', 'julia', 'shellscript', 'shell', 'bash', 'sh', 'zsh', 'ruby', 'perl',
  'yaml', 'toml', 'makefile', 'dockerfile', 'powershell', 'elixir', 'nim', 'coffeescript',
]);
const TRIPLE_QUOTED = new Set(['python', 'py']);

function tagsIn(text: string, into: string[] = [], re: RegExp = TAG_RE): string[] {
  for (const m of text.matchAll(re)) if (!into.includes(m[1])) into.push(m[1]);
  return into;
}

// - every character but a line break, as one no tag can follow
const mask = (s: string): string => s.replace(/[^\n]/g, '\0');

// - the code spans of one paragraph masked: a run of n backticks up to the next run of exactly n;
//   a run with no partner is plain text
function maskSpans(p: string): string {
  let out = '';
  let i = 0;
  while (i < p.length) {
    if (p[i] !== '`') { out += p[i++]; continue; }
    let j = i;
    while (p[j] === '`') j++;
    const n = j - i;
    let k = j, close = -1;
    while (k < p.length) {
      if (p[k] !== '`') { k++; continue; }
      let m = k;
      while (p[m] === '`') m++;
      if (m - k === n) { close = k; break; }
      k = m;
    }
    if (close < 0) { out += p.slice(i, j); i = j; continue; }
    out += mask(p.slice(i, close + n));
    i = close + n;
  }
  return out;
}

// - the markdown with its fenced blocks and code spans masked
function maskCode(md: string): string {
  const lines = md.split(/\r?\n/);
  let fence: { ch: string; len: number } | null = null;
  const fenced = lines.map(line => {
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close && close[1][0] === fence.ch && close[1].length >= fence.len) fence = null;
      return null;
    }
    const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    // - a backtick fence's info string has no backtick: "```a``` b" is a code span
    if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
      fence = { ch: open[1][0], len: open[1].length };
      return null;
    }
    return line;
  });
  // - a code span stays inside its paragraph: a blank line or a fence ends one
  const out: string[] = [];
  let para: string[] = [];
  const flush = (): void => {
    if (para.length) out.push(...maskSpans(para.join('\n')).split('\n'));
    para = [];
  };
  fenced.forEach((line, i) => {
    if (line === null) { flush(); out.push(mask(lines[i])); return; }
    if (line.trim() === '') { flush(); out.push(line); return; }
    para.push(line);
  });
  flush();
  return out.join('\n');
}

/** The #words of markdown, in the order of their first use, each once. */
export function markdownTags(md: string): string[] {
  return tagsIn(maskCode(md));
}

// - each comment from its # to the line end, in a language whose line comments start with #
function commentTexts(code: string, triple: boolean): string[] {
  const out: string[] = [];
  const n = code.length;
  let i = 0;
  while (i < n) {
    const c = code[i];
    if (c === '#') {
      const nl = code.indexOf('\n', i);
      const end = nl < 0 ? n : nl;
      out.push(code.slice(i, end));
      i = end;
      continue;
    }
    if (c === '"' || c === "'") {
      const long = triple && code.startsWith(c + c + c, i);
      const q = long ? c + c + c : c;
      i += q.length;
      while (i < n) {
        if (code[i] === '\\') { i += 2; continue; }
        if (code.startsWith(q, i)) { i += q.length; break; }
        // - a one-line string left open ends with its line
        if (!long && code[i] === '\n') break;
        i++;
      }
      continue;
    }
    i++;
  }
  return out;
}

/** The #words in the comments of code; none for a language whose comments do not start with #. */
export function codeTags(code: string, language = 'python'): string[] {
  const lang = language.toLowerCase();
  if (!HASH_COMMENT.has(lang)) return [];
  const into: string[] = [];
  for (const text of commentTexts(code, TRIPLE_QUOTED.has(lang))) tagsIn(text, into, CODE_TAG_RE);
  return into;
}

/** The #words of a node's text: a text note, a markdown cell or a code cell; none for other nodes. */
export function textTagsOf(node: CanvasNode): string[] {
  switch (node.type) {
    case 'text': return markdownTags(node.text ?? '');
    case 'cell': return node.format === 'markdown' ? markdownTags(node.content ?? '') : [];
    case 'code': return codeTags(node.code ?? '', node.language);
    default:     return [];
  }
}

/** A node's tags as its chips show them: the stored ones, then the text ones it does not store. */
export function shownTags(node: CanvasNode): string[] {
  const out = [...(node.tags ?? [])];
  for (const t of textTagsOf(node)) if (!out.includes(t)) out.push(t);
  return out;
}

/** Sorted by name, case aside; names that differ only in case keep a fixed order. */
export function byName(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: 'base' }) || (a < b ? -1 : a > b ? 1 : 0);
}

/** Every tag of the canvas, stored or in a text, each once, by name. */
export function canvasTags(nodes: readonly CanvasNode[]): string[] {
  const all = new Set<string>();
  for (const n of nodes) {
    for (const t of n.tags ?? []) all.add(t);
    for (const t of textTagsOf(n)) all.add(t);
  }
  return [...all].sort(byName);
}

/** A tag as typed into the tag list's box: trimmed, its leading # gone; null when empty or spaced. */
export function cleanTag(input: string): string | null {
  const t = input.trim().replace(/^#+/, '');
  return t === '' || /\s/.test(t) ? null : t;
}

/** The stored tags of a node an agent makes: the ones it was given, then 'ai', each once. */
export function withAiTag(tags: readonly string[] | undefined): string[] {
  return [...new Set([...(tags ?? []), 'ai'])];
}

/**
 * The nodes of a canvas as it opens: one an agent made (createdBy 'ai') with no `tags` field gets the tag
 * 'ai'. One with the field, even empty, keeps it: a user who took the tag off keeps it off. The same
 * array when no node needs it.
 */
export function tagAiNodes<T extends CanvasNode>(nodes: T[]): T[] {
  // - a run's output is marked createdBy 'ai' whoever ran the cell, and the AI badge was never drawn on it
  const outputs = new Set(nodes.flatMap(n => (n.type === 'code' && n.outputNodeId ? [n.outputNodeId] : [])));
  const tags = (n: T) => n.createdBy === 'ai' && n.tags === undefined && !outputs.has(n.id);
  if (!nodes.some(tags)) return nodes;
  return nodes.map(n => (tags(n) ? { ...n, tags: ['ai'] } : n));
}
