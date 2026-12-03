/**
 * A pandas Series or numpy array result (a cell's text/plain output) as an HTML table in pandas' own DataFrame
 * markup (`<table class="dataframe">`), so an output cell shows it the way it shows a DataFrame. A Series: its
 * index and values, its name over the values, the dtype line under the table. An array: a 1-D one as a column, a
 * 2-D one as a grid, row and column numbers in the headers; a tuple or list of arrays, one table each. A dict:
 * its keys and values; a list or tuple: its items numbered; a container inside either shown as its text.
 * Anything else, or a repr that does not read cleanly: null, and the caller keeps the text.
 */

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const th = (s: string) => `<th>${esc(s)}</th>`;
const td = (s: string) => `<td>${esc(s)}</td>`;
const table = (head: string[] | null, rows: string[], note: string) =>
  '<div><table border="1" class="dataframe">'
  + (head ? `<thead><tr style="text-align: right;">${head.join('')}</tr></thead>` : '')
  + `<tbody>${rows.join('')}</tbody></table>`
  + (note ? `<p>${note}</p>` : '')
  + '</div>';

/** - a Series repr's last line: `Freq: D, Name: x, Length: 100, dtype: int64`, each part but the dtype optional */
const SERIES_FOOTER = /^(?:Freq: .*?, )?(?:Name: (.*?), )?(?:Length: \d+, )?dtype: \S.*$/;
/** - a row of a truncated Series: `..` in each column */
const GAP_ROW = /^\s*\.\.(\s+\.\.)*$/;

export function seriesTable(text: string): string | null {
  const lines = text.replace(/\s+$/, '').split('\n');
  let end = lines.length - 1;
  const footer: string[] = [];
  // - a categorical Series has a line of its categories after the dtype line
  if (lines[end]?.startsWith('Categories (')) footer.unshift(lines[end--]);
  const m = SERIES_FOOTER.exec(lines[end] ?? '');
  if (!m) return null;
  footer.unshift(lines[end]);
  const name = m[1] ?? null;
  let rows = lines.slice(0, end);
  if (rows.length === 0) return null;
  // - pandas pads every row to one width (the values are right-aligned); a named index has its name on a line of
  //   its own above them, shorter
  const width = rows[rows.length - 1].length;
  let indexName: string | null = null;
  if (rows.length > 1 && rows[0].length < width && rows.slice(1).every(r => r.length === width)) {
    indexName = rows[0].trim();
    rows = rows.slice(1);
  }
  if (!rows.every(r => r.length === width)) return null;
  const data = rows.filter(r => !GAP_ROW.test(r));
  if (data.length === 0) return null;
  // - the gaps between columns: runs of columns blank on every row
  const blank = Array.from({ length: width }, (_, c) => data.every(r => r[c] === ' '));
  const gaps: [number, number][] = [];
  for (let c = 1; c < width; c++) {
    if (!blank[c] || blank[c - 1]) continue;
    let e = c;
    while (e + 1 < width && blank[e + 1]) e++;
    gaps.push([c, e]);
  }
  if (gaps.length === 0) return null;
  // - a row that starts blank: a MultiIndex, its repeated outer labels left out, so every gap is between levels;
  //   else the widest gap (the first of the widest) ends the index, as a label or a value may have spaces in it
  const widest = gaps.reduce((a, b) => (b[1] - b[0] > a[1] - a[0] ? b : a));
  const cuts = data.some(r => r[0] === ' ') ? gaps : [widest];
  const cells = (r: string) => {
    const out: string[] = [];
    let from = 0;
    for (const [s, e] of cuts) { out.push(r.slice(from, s).trim()); from = e + 1; }
    out.push(r.slice(from).trim());
    return out;
  };
  const levels = cuts.length;
  const body = rows.map(r => {
    if (GAP_ROW.test(r)) return `<tr>${th('...').repeat(levels)}${td('...')}</tr>`;
    const c = cells(r);
    return `<tr>${c.slice(0, levels).map(th).join('')}${td(c[levels])}</tr>`;
  });
  const head = name !== null || indexName !== null
    ? [...Array.from({ length: levels }, (_, i) => th(i === 0 ? indexName ?? '' : '')), th(name ?? '')]
    : null;
  return table(head, body, footer.map(esc).join('<br>'));
}

type Nested = string | Nested[];

/** - reads a numpy repr from `at`: `array([...]` plus `, dtype=..., shape=(...)` and `)`; null if it is not one */
function readArray(src: string, at: number): { value: Nested[]; extra: string; end: number } | null {
  if (!src.startsWith('array(', at)) return null;
  let i = at + 'array('.length;
  const ws = () => { while (i < src.length && /\s/.test(src[i])) i++; };
  // - a scalar: up to a comma or closing bracket outside quotes and brackets of its own (`list([1, 2])`)
  const scalar = (): string | null => {
    const from = i;
    let depth = 0;
    while (i < src.length) {
      const ch = src[i];
      if (ch === "'" || ch === '"') {
        const close = src.indexOf(ch, i + 1);
        if (close < 0) return null;
        i = close + 1;
        continue;
      }
      if (depth === 0 && (ch === ',' || ch === ']')) break;
      if (ch === '[' || ch === '(' || ch === '{') depth++;
      if (ch === ']' || ch === ')' || ch === '}') depth--;
      i++;
    }
    const s = src.slice(from, i).trim();
    return s === '' ? null : s;
  };
  const list = (): Nested[] | null => {
    ws();
    if (src[i] !== '[') return null;
    i++;
    const out: Nested[] = [];
    ws();
    if (src[i] === ']') { i++; return out; }
    for (;;) {
      ws();
      const v = src[i] === '[' ? list() : scalar();
      if (v === null) return null;
      out.push(v);
      ws();
      if (src[i] === ',') { i++; continue; }
      if (src[i] === ']') { i++; return out; }
      return null;
    }
  };
  const value = list();
  if (!value) return null;
  ws();
  let extra = '';
  if (src[i] === ',') {
    const from = ++i;
    let depth = 0;
    while (i < src.length && !(depth === 0 && src[i] === ')')) {
      if (src[i] === '(' || src[i] === '[') depth++;
      if (src[i] === ')' || src[i] === ']') depth--;
      i++;
    }
    extra = src.slice(from, i).replace(/\s+/g, ' ').trim();
  }
  if (src[i] !== ')') return null;
  return { value, extra, end: i + 1 };
}

/** - the labels of one axis: 0, 1, 2, ... and, past numpy's `...`, the last ones counted back from `size` */
function axisLabels(items: Nested[], size: number | undefined): string[] {
  const gap = items.indexOf('...');
  if (gap < 0) return items.map((_, k) => String(k));
  const after = items.length - gap - 1;
  return items.map((_, k) => (k < gap ? String(k) : k === gap ? '...' : size === undefined ? '' : String(size - after + (k - gap - 1))));
}

const unquote = (s: string) => (/^(['"]).*\1$/s.test(s) ? s.slice(1, -1) : s);

function arrayTable(value: Nested[], extra: string): string | null {
  const shape = /shape=\(([^)]*)\)/.exec(extra)?.[1].split(',').map(x => x.trim()).filter(Boolean).map(Number);
  const note = esc(extra);
  if (value.every(v => typeof v === 'string')) {
    const labels = axisLabels(value, shape?.[0]);
    return table(null, (value as string[]).map((v, k) => `<tr>${th(labels[k])}${td(unquote(v))}</tr>`), note);
  }
  const rows = value.filter((v): v is Nested[] => typeof v !== 'string');
  if (!value.every(v => v === '...' || Array.isArray(v))) return null;
  if (!rows.every(r => r.every(v => typeof v === 'string') && r.length === rows[0].length)) return null;
  const rowLabels = axisLabels(value, shape?.[0]);
  const colLabels = axisLabels(rows[0], shape?.[1]);
  const body = value.map((r, k) => (r === '...'
    ? `<tr>${th('...')}${colLabels.map(() => td('...')).join('')}</tr>`
    : `<tr>${th(rowLabels[k])}${(r as string[]).map(v => td(unquote(v))).join('')}</tr>`));
  return table([th(''), ...colLabels.map(th)], body, note);
}

/** - a numpy array repr, or a tuple or list of them */
export function arrayTables(text: string): string | null {
  const src = text.trim();
  const one = (at: number) => {
    const a = readArray(src, at);
    const html = a && arrayTable(a.value, a.extra);
    return a && html ? { html, end: a.end } : null;
  };
  if (src.startsWith('array(')) {
    const a = one(0);
    return a && a.end === src.length ? a.html : null;
  }
  const close = src[0] === '(' ? ')' : src[0] === '[' ? ']' : null;
  if (!close || src[src.length - 1] !== close) return null;
  const parts: string[] = [];
  let i = 1;
  for (;;) {
    while (/\s/.test(src[i] ?? '')) i++;
    if (i === src.length - 1) break;
    const a = one(i);
    if (!a) return null;
    parts.push(a.html);
    i = a.end;
    while (/\s/.test(src[i] ?? '')) i++;
    if (src[i] === ',') i++;
    else if (i !== src.length - 1) return null;
  }
  return parts.length > 0 ? parts.join('') : null;
}

/** - a value of a Python repr: a dict's pairs or a list's or tuple's items when it is one, and its text */
interface Literal { text: string; kind?: 'dict' | 'list' | 'tuple' | 'set'; items?: Literal[]; pairs?: [Literal, Literal][] }

/** - reads a whole Python repr; null when it is not one value or does not read cleanly */
function readLiteral(src: string): Literal | null {
  let i = 0;
  const ws = () => { while (i < src.length && /\s/.test(src[i])) i++; };
  const CLOSE: Record<string, string> = { '{': '}', '[': ']', '(': ')' };
  // - IPython breaks a long repr between items; the text of a nested one is put back on one line
  const textOf = (from: number) => src.slice(from, i).replace(/\n\s*/g, ' ').trim();
  const value = (stops: string): Literal | null => {
    ws();
    const from = i;
    const open = src[i];
    if (open in CLOSE) {
      const close = CLOSE[open];
      i++;
      const items: Literal[] = [], pairs: [Literal, Literal][] = [];
      for (;;) {
        ws();
        if (src[i] === close) { i++; break; }
        const k = value(open === '{' ? ',:}' : `,${close}`);
        if (!k) return null;
        ws();
        if (open === '{' && src[i] === ':') {
          i++;
          const v = value(',}');
          if (!v) return null;
          pairs.push([k, v]);
          ws();
        } else items.push(k);
        if (src[i] === ',') { i++; continue; }
        if (src[i] === close) { i++; break; }
        return null;
      }
      if (open === '{' && pairs.length > 0 && items.length > 0) return null;
      const kind = open === '[' ? 'list' : open === '(' ? 'tuple' : pairs.length > 0 || items.length === 0 ? 'dict' : 'set';
      return { text: textOf(from), kind, items, pairs };
    }
    // - anything else: up to a stop outside quotes and brackets of its own (`Timestamp('2024-01-01 10:00')`)
    let depth = 0;
    while (i < src.length) {
      const ch = src[i];
      if (ch === "'" || ch === '"') {
        let j = i + 1;
        while (j < src.length && src[j] !== ch) j += src[j] === '\\' ? 2 : 1;
        if (j >= src.length) return null;
        i = j + 1;
        continue;
      }
      if (depth === 0 && stops.includes(ch)) break;
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      if (ch === ')' || ch === ']' || ch === '}') depth--;
      if (depth < 0) return null;
      i++;
    }
    const text = textOf(from);
    return text === '' ? null : { text };
  };
  const v = value('');
  ws();
  return v && i === src.length ? v : null;
}

/** - a Python string literal's text without its quotes; anything else as it is */
const literalText = (l: Literal) => {
  const m = /^(['"])((?:(?!\1)[^\\]|\\.)*)\1$/s.exec(l.text);
  return m ? m[2].replace(/\\(['"\\])/g, '$1') : l.text;
};

/** - a dict as its keys and values, a list or tuple as its items numbered */
export function literalTable(text: string): string | null {
  const v = readLiteral(text.trim());
  if (!v?.kind) return null;
  if (v.kind === 'dict' && v.pairs!.length > 0) {
    return table(null, v.pairs!.map(([k, x]) => `<tr>${th(literalText(k))}${td(literalText(x))}</tr>`), '');
  }
  if ((v.kind === 'list' || v.kind === 'tuple') && v.items!.length > 0) {
    return table(null, v.items!.map((x, k) => `<tr>${th(String(k))}${td(literalText(x))}</tr>`), '');
  }
  return null;
}

/** - a Series, array, dict, list or tuple repr as tables; null for any other text */
export function reprTable(text: string): string | null {
  if (text.includes('\x1b')) return null;
  return seriesTable(text) ?? arrayTables(text) ?? literalTable(text);
}
