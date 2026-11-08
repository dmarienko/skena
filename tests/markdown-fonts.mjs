// - run: npx esbuild src/shared/markdownFonts.ts --bundle --format=esm --platform=node --outfile=tests/.build/markdownFonts.mjs && node --test tests/markdown-fonts.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { markdownFontVars } from './.build/markdownFonts.mjs';

test('each font setting that is set gives its custom property; an empty one or a size of 0 gives none', () => {
  assert.deepEqual(markdownFontVars({ text: '"Inter", sans-serif', code: '"JetBrains Mono", monospace', size: 15 }), {
    '--skena-md-font': '"Inter", sans-serif', '--skena-md-code-font': '"JetBrains Mono", monospace', '--skena-md-size': '15px',
  });
  assert.deepEqual(markdownFontVars({ text: '  ', code: '', size: 0 }), {});
  assert.deepEqual(markdownFontVars(undefined), {});
});

test('a font list cannot end its value or the style it sits in; a size is capped at 48 and must be a number', () => {
  assert.deepEqual(markdownFontVars({ text: 'Inter; color: red }</style>' }), { '--skena-md-font': 'Inter color: red /style' });
  assert.deepEqual(markdownFontVars({ size: 400 }), { '--skena-md-size': '48px' });
  assert.deepEqual(markdownFontVars({ size: Number.NaN }), {});
  assert.deepEqual(markdownFontVars({ size: -3 }), {});
});
