// - run: npx esbuild src/shared/media.ts --bundle --format=esm --platform=node --outfile=tests/.build/media.mjs && node --test tests/media.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mediaKind } from './.build/media.mjs';

test('video and audio extensions, any case, are media; anything else is not', () => {
  for (const e of ['.mp4', '.MP4', '.m4v', '.webm', '.ogv', '.mov', '.mkv']) assert.equal(mediaKind(e), 'video', e);
  for (const e of ['.mp3', '.wav', '.ogg', '.oga', '.opus', '.m4a', '.aac', '.FLAC']) assert.equal(mediaKind(e), 'audio', e);
  for (const e of ['.png', '.html', '.md', '', '.mp']) assert.equal(mediaKind(e), null, e);
});
