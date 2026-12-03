// - run: npx esbuild src/shared/reprTable.ts --bundle --format=esm --platform=node --outfile=tests/.build/reprTable.mjs && node --test tests/repr-table.mjs
// - the reprs are pandas 2.3.3 / numpy 2.3 output, copied as printed
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { reprTable } from './.build/reprTable.mjs';

const unesc = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
/** - the table's rows as cells, `th:` or `td:` before each */
const rows = html => [...html.matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].map(m => [...m[1].matchAll(/<(th|td)>(.*?)<\/\1>/g)].map(c => `${c[1]}:${unesc(c[2])}`));
const note = html => unesc(/<p>(.*?)<\/p>/.exec(html)?.[1] ?? '');

test('a Series: its index and values, the dtype line under it', () => {
  const html = reprTable('0    1\n1    2\n2    3\ndtype: int64');
  assert.deepEqual(rows(html), [['th:0', 'td:1'], ['th:1', 'td:2'], ['th:2', 'td:3']]);
  assert.equal(note(html), 'dtype: int64');
  assert.ok(html.includes('class="dataframe"'));
});

test("a named Series with a named index: the names head the columns", () => {
  const html = reprTable('idx\na    1\nb    2\nName: val, dtype: int64');
  assert.deepEqual(rows(html), [['th:idx', 'th:val'], ['th:a', 'td:1'], ['th:b', 'td:2']]);
});

test('values and index labels with spaces stay whole', () => {
  assert.deepEqual(rows(reprTable('0    hello world\n1              a\n2           b  c\ndtype: object')), [['th:0', 'td:hello world'], ['th:1', 'td:a'], ['th:2', 'td:b  c']]);
  assert.deepEqual(rows(reprTable('a      1.50\nb c    2.25\nd       NaN\nName: x, dtype: float64')).slice(1), [['th:a', 'td:1.50'], ['th:b c', 'td:2.25'], ['th:d', 'td:NaN']]);
  assert.deepEqual(rows(reprTable('0   2024-01-01 10:00:00\n1   2024-01-01 11:00:00\ndtype: datetime64[ns]')), [['th:0', 'td:2024-01-01 10:00:00'], ['th:1', 'td:2024-01-01 11:00:00']]);
});

test('a MultiIndex Series: one header column per level, the repeated labels left blank', () => {
  assert.deepEqual(rows(reprTable('a  x    1\n   y    2\nb  x    3\n   y    4\ndtype: int64')), [
    ['th:a', 'th:x', 'td:1'], ['th:', 'th:y', 'td:2'], ['th:b', 'th:x', 'td:3'], ['th:', 'th:y', 'td:4'],
  ]);
});

test('a long Series: the row of .. becomes a row of ..., the length stays under it', () => {
  const html = reprTable('0      0\n1      1\n      ..\n98    98\n99    99\nLength: 100, dtype: int64');
  assert.deepEqual(rows(html), [['th:0', 'td:0'], ['th:1', 'td:1'], ['th:...', 'td:...'], ['th:98', 'td:98'], ['th:99', 'td:99']]);
  assert.equal(note(html), 'Length: 100, dtype: int64');
});

test('a categorical Series keeps its categories line', () => {
  assert.equal(note(reprTable("0    a\n1    b\ndtype: category\nCategories (2, object): ['a', 'b']")), "dtype: category<br>Categories (2, object): ['a', 'b']");
});

test('a 1-D array is a column, a 2-D one a grid with row and column numbers', () => {
  assert.deepEqual(rows(reprTable('array([1, 2, 3])')), [['th:0', 'td:1'], ['th:1', 'td:2'], ['th:2', 'td:3']]);
  const html = reprTable('array([[1., 2.],\n       [3., 4.]], dtype=float32)');
  assert.deepEqual(rows(html), [['th:', 'th:0', 'th:1'], ['th:0', 'td:1.', 'td:2.'], ['th:1', 'td:3.', 'td:4.']]);
  assert.equal(note(html), 'dtype=float32');
  assert.deepEqual(rows(reprTable("array(['a', 'b, c'], dtype='<U4')")), [['th:0', 'td:a'], ['th:1', 'td:b, c']]);
});

test("a summarized array: the numbers past numpy's ... counted back from its shape", () => {
  const html = reprTable('array([[   0,    1,    2],\n       [   3,    4,    5],\n       ...,\n       [2994, 2995, 2996],\n       [2997, 2998, 2999]], shape=(1000, 3))');
  assert.deepEqual(rows(html).map(r => r[0]), ['th:', 'th:0', 'th:1', 'th:...', 'th:998', 'th:999']);
  assert.deepEqual(rows(html)[3], ['th:...', 'td:...', 'td:...', 'td:...']);
  assert.equal(note(html), 'shape=(1000, 3)');
  const wide = rows(reprTable('array([[False, False, ..., False],\n       ...,\n       [ True,  True, ...,  True]],\n      shape=(25, 3107520))'));
  assert.deepEqual(wide[0], ['th:', 'th:0', 'th:1', 'th:...', 'th:3107519']);
  assert.deepEqual(wide[3], ['th:24', 'td:True', 'td:True', 'td:...', 'td:True']);
});

test('a tuple of arrays: a table each', () => {
  const html = reprTable('(array([1, 2]), array([[1, 2],\n       [3, 4]]))');
  assert.equal((html.match(/<table/g) ?? []).length, 2);
});

// - a coloured repr: its text with the tags taken off, and each coloured token as `kind:text`
const plain = html => unesc(html.replace(/<[^>]+>/g, ''));
const spans = html => [...html.matchAll(/<span class="skena-pp-(\w+)">(.*?)<\/span>/g)].map(m => `${m[1]}:${unesc(m[2])}`);

test('a dict, list, tuple or set: the text as IPython printed it, keys, strings, numbers and None/True/False coloured', () => {
  const dict = "{'baseline': {'ret': 54.886801,\n  'sharpe': 2.03059},\n 'runs': [1, -2.5e-3, None],\n 'ts': Timestamp('2024-01-01 10:00:00'),\n 2: np.float64(1.5)}";
  const html = reprTable(dict);
  assert.ok(html.startsWith('<pre class="skena-out-pprint">'));
  assert.equal(plain(html), dict);
  assert.deepEqual(spans(html).filter(t => !t.startsWith('punct:')), [
    "key:'baseline'", "key:'ret'", 'num:54.886801', "key:'sharpe'", 'num:2.03059',
    "key:'runs'", 'num:1', 'num:-2.5e-3', 'kw:None',
    "key:'ts'", "str:'2024-01-01 10:00:00'", 'key:2', 'num:1.5',
  ]);
  for (const t of ["[1, 'two', None]", '(1.5, (2, 3))', '{1, 2}', '{}', "{'k:1': 'it\\'s'}"]) assert.equal(plain(reprTable(t)), t, t);
  assert.deepEqual(spans(reprTable("{'k:1': 'it\\'s'}")).filter(t => !t.startsWith('punct:')), ["key:'k:1'", "str:'it\\'s'"]);
});

test('anything else stays text', () => {
  for (const t of ['Point(x=1, y=2)', "'text'", '<Axes: >', "{'a': 1", "{'a': 1} extra", 'Series([], dtype: int64)', 'array([[[0, 1],\n        [2, 3]],\n\n       [[4, 5],\n        [6, 7]]])', 'np.float64(1.5)', '42', 'hello\nworld']) {
    assert.equal(reprTable(t), null, t);
  }
});
