// - run: npx esbuild src/shared/nodeTags.ts --bundle --format=esm --platform=node --outfile=tests/.build/nodeTags.mjs --log-level=error && node --test tests/node-tags.mjs
// - a node's tags: its stored `tags` plus the #words in its text, and the 'ai' tag of an agent's nodes
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  markdownTags, codeTags, textTagsOf, shownTags, canvasTags, cleanTag, withAiTag, tagAiNodes,
} from './.build/nodeTags.mjs';

test('a #word at the start of the text or after whitespace is a tag; letters, digits, _ and - make it up', () => {
  assert.deepEqual(markdownTags('#wip and #todo-2 here'), ['wip', 'todo-2']);
  assert.deepEqual(markdownTags('x\n#a\t#b_c'), ['a', 'b_c']);
  assert.deepEqual(markdownTags('#метка'), ['метка']);
});

test('punctuation ends a tag, and a # inside a word, a link or a URL starts none', () => {
  assert.deepEqual(markdownTags('#b, #c. (#d) a#e'), ['b', 'c']);
  assert.deepEqual(markdownTags('see [there](#anchor) or http://x.com/#frag'), []);
});

test('a heading, a # before a digit and a lone # are not tags', () => {
  assert.deepEqual(markdownTags('# Title\n## Sub\n#1 item #123 # #'), []);
  // - `#Title` with no space is no heading in markdown
  assert.deepEqual(markdownTags('#Title'), ['Title']);
});

test('a tag appears once, in the order of its first use', () => {
  assert.deepEqual(markdownTags('#b #a #b'), ['b', 'a']);
});

test('nothing inside a code span is a tag, whatever its backtick count; an unclosed backtick is plain text', () => {
  assert.deepEqual(markdownTags('see `#no` and #yes'), ['yes']);
  assert.deepEqual(markdownTags('``a ` #no`` then #yes'), ['yes']);
  assert.deepEqual(markdownTags('a ` b #yes'), ['yes']);
});

test('nothing inside a fenced code block is a tag, and an unclosed fence runs to the end', () => {
  assert.deepEqual(markdownTags('```\n#no\n```\n#yes'), ['yes']);
  assert.deepEqual(markdownTags('~~~python\nx = 1  # #no\n~~~\n#yes'), ['yes']);
  assert.deepEqual(markdownTags('#yes\n```\n#no'), ['yes']);
  // - a ``` line inside a ~~~ block does not close it
  assert.deepEqual(markdownTags('~~~\n```\n#no\n~~~\n#yes'), ['yes']);
});

test('in python, tags are only in the text after a comment #, never in a string', () => {
  assert.deepEqual(codeTags('x = 1  # see #wip'), ['wip']);
  assert.deepEqual(codeTags('s = "#no"  # #yes'), ['yes']);
  assert.deepEqual(codeTags("s = 'a # #no'"), []);
  assert.deepEqual(codeTags('s = "a \\" #no"  # #yes'), ['yes']);
  assert.deepEqual(codeTags('s = """\n# #no\n"""\n# #yes'), ['yes']);
  assert.deepEqual(codeTags("# it's #fine"), ['fine']);
});

test('in code a #word followed by a space or the line end is a tag, the comment\'s own # included; commented-out code is not', () => {
  assert.deepEqual(codeTags('#tag1'), ['tag1']);
  assert.deepEqual(codeTags('x = 1  #tag1'), ['tag1']);
  assert.deepEqual(codeTags('#todo fix this'), ['todo']);
  assert.deepEqual(codeTags('#df.head()\n#print(x)\n# see #ref.'), []);
});

test('code in a language whose comments are not # has no text tags', () => {
  assert.deepEqual(codeTags('// #x\nconst a = 1; # #y', 'javascript'), []);
  assert.deepEqual(codeTags('# #x', 'python'), ['x']);
});

test('textTagsOf reads a text note and a markdown cell as markdown, a code cell as code, nothing else', () => {
  assert.deepEqual(textTagsOf({ id: 'a', type: 'text', text: '# H\n#t `#no`' }), ['t']);
  assert.deepEqual(textTagsOf({ id: 'b', type: 'cell', format: 'markdown', content: '#m' }), ['m']);
  assert.deepEqual(textTagsOf({ id: 'c', type: 'cell', format: 'html', content: '<p> #h</p>' }), []);
  assert.deepEqual(textTagsOf({ id: 'd', type: 'code', code: '#c\nx  # #k' }), ['c', 'k']);
  assert.deepEqual(textTagsOf({ id: 'e', type: 'link', url: 'https://x #y' }), []);
});

test('a node shows its stored tags first, then the text tags it does not store', () => {
  assert.deepEqual(shownTags({ id: 'a', type: 'text', text: '#b #c', tags: ['a', 'b'] }), ['a', 'b', 'c']);
  assert.deepEqual(shownTags({ id: 'b', type: 'text', text: 'none' }), []);
});

test('the canvas tags are the stored and text tags of every node, each once, by name', () => {
  const nodes = [
    { id: 'a', type: 'file', file: 'x.md', tags: ['zeta', 'ai'] },
    { id: 'b', type: 'text', text: '#alpha #Beta #ai' },
    { id: 'c', type: 'code', code: 'x  # #gamma' },
  ];
  assert.deepEqual(canvasTags(nodes), ['ai', 'alpha', 'Beta', 'gamma', 'zeta']);
});

test('a typed tag is trimmed and loses its leading #; one with a space inside, or nothing left, is refused', () => {
  assert.equal(cleanTag('  #wip '), 'wip');
  assert.equal(cleanTag('two words'), null);
  assert.equal(cleanTag('  '), null);
  assert.equal(cleanTag('#'), null);
});

test('an agent\'s node gets the tag ai after the tags it was given, once', () => {
  assert.deepEqual(withAiTag(undefined), ['ai']);
  assert.deepEqual(withAiTag(['x']), ['x', 'ai']);
  assert.deepEqual(withAiTag(['ai', 'x']), ['ai', 'x']);
});

test('on open, a node an agent made with no tags field gets ai; one with a tags field, even empty, is left alone', () => {
  const nodes = [
    { id: 'a', type: 'text', text: '', createdBy: 'ai' },
    { id: 'b', type: 'text', text: '', createdBy: 'ai', tags: [] },
    { id: 'c', type: 'text', text: '', createdBy: 'ai', tags: ['x'] },
    { id: 'd', type: 'text', text: '' },
  ];
  const out = tagAiNodes(nodes);
  assert.deepEqual(out.map(n => n.tags), [['ai'], [], ['x'], undefined]);
  assert.equal(out[1], nodes[1]);
  const untouched = nodes.slice(1);
  assert.equal(tagAiNodes(untouched), untouched, 'nothing to tag: the same array back');
});

test('on open, a code cell\'s output never gets ai, whoever ran the cell; the old AI badge was not drawn on outputs', () => {
  const nodes = [
    { id: 'e', type: 'code', code: 'x = 1', createdBy: 'ai', outputNodeId: 'o' },
    { id: 'o', type: 'cell', format: 'html', content: '<pre>1</pre>', createdBy: 'ai' },
    { id: 'c', type: 'cell', format: 'markdown', content: 'note', createdBy: 'ai' },
  ];
  assert.deepEqual(tagAiNodes(nodes).map(n => n.tags), [['ai'], undefined, ['ai']]);
});
