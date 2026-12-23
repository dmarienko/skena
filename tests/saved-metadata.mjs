// - run: npx esbuild src/shared/savedMetadata.ts --bundle --format=esm --platform=node --outfile=tests/.build/savedMetadata.mjs --log-level=error && node --test tests/saved-metadata.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { savedMetadata } from './.build/savedMetadata.mjs';

const sections = [{ id: 's1', y: 0, createdAt: 1 }];

test('a mosaic canvas the webview saves is written with its layout flag and section spacing', () => {
  const host = { sections };
  const sent = { sections, layout: 'mosaic', sectionSpacing: 'mosaic' };
  const m = savedMetadata(host, sent);
  assert.equal(m.layout, 'mosaic');
  assert.equal(m.sectionSpacing, 'mosaic');
});

test('turning the mosaic off in the webview clears the flag the file had, the section spacing stays', () => {
  const host = { sections, layout: 'mosaic', sectionSpacing: 'mosaic' };
  const sent = { sections, sectionSpacing: 'mosaic' };
  const m = savedMetadata(host, sent);
  assert.equal(m.layout, undefined);
  assert.equal(m.sectionSpacing, 'mosaic');
});

test('undoing the conversion clears both fields the file had', () => {
  const host = { sections, layout: 'mosaic', sectionSpacing: 'mosaic' };
  const m = savedMetadata(host, { sections });
  assert.equal(m.layout, undefined);
  assert.equal(m.sectionSpacing, undefined);
});

test('the host keeps its chat model and the live kernel id of a kernel the webview sent', () => {
  const host = {
    aiModel: 'opus',
    sections,
    kernels: [{ id: 'k-1', server: 'local', spec: 'py3', kernelId: 'live-42', colorIndex: 0 }],
  };
  // - the webview recoloured the kernel; its copy has no live id
  const sent = { sections, kernels: [{ id: 'k-1', server: 'local', colorIndex: 3 }] };
  const m = savedMetadata(host, sent);
  assert.equal(m.aiModel, 'opus');
  assert.deepEqual(m.kernels, [{ id: 'k-1', server: 'local', spec: 'py3', kernelId: 'live-42', colorIndex: 3 }]);
});
