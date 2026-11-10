// - run: npx esbuild src/shared/frameState.ts --bundle --format=esm --platform=node --outfile=tests/.build/frameState.mjs && node --test tests/frame-state.mjs
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import vm from 'node:vm';
import { framePage, isFrameState, FRAME_STATE_LIMIT } from './.build/frameState.mjs';

// - the storage script framePage puts in the page, run against a stand-in window whose parent records what it is sent
const run = (state) => {
  const page = framePage('<!doctype html><html><head><title>t</title></head><body></body></html>', state);
  const script = page.slice(page.indexOf('<script>') + 8, page.indexOf('</script>'));
  const sent = [], timers = [], listeners = {};
  const parent = { postMessage: m => sent.push(JSON.parse(JSON.stringify(m))) };
  const win = {
    parent,
    setTimeout: (f) => { timers.push(f); return timers.length; }, clearTimeout: () => { timers.length = 0; },
    addEventListener: (t, f) => { listeners[t] = f; }, DOMException,
  };
  win.window = win;
  vm.createContext(win);
  vm.runInContext(script, win);
  // - a message event as the canvas sends one (from the parent), or as another frame might (another source)
  const deliver = (data, source = parent) => listeners.message?.({ source, data });
  return { win, sent, deliver, flush: () => { while (timers.length) timers.shift()(); }, hide: () => listeners.pagehide?.() };
};

test('the storage script goes right after <head>, before the page\'s own scripts', () => {
  const page = framePage('<!doctype html><html><head><script>own()</script></head><body></body></html>', {});
  assert.ok(page.indexOf('<head><script>(function') > 0, page.slice(0, 80));
  assert.ok(page.indexOf('own()') > page.indexOf('<head><script>'));
  assert.ok(framePage('<p>q</p>', {}).startsWith('<script>'));
});

test('a page reads what the node kept, and each change goes to the parent once it settles', () => {
  const { win, sent, flush } = run({ answers: '{"w1":"0.16"}' });
  assert.equal(win.localStorage.getItem('answers'), '{"w1":"0.16"}');
  assert.deepEqual(sent, [{ skenaReady: true }], 'the page says it is ready as it starts');
  sent.length = 0;
  win.localStorage.setItem('answers', '{"w1":"0.17"}');
  win.localStorage.setItem('hint', 2);
  assert.equal(sent.length, 0, 'not on every keystroke');
  flush();
  assert.deepEqual(sent, [{ skenaState: { answers: '{"w1":"0.17"}', hint: '2' } }]);
  assert.equal(win.localStorage.length, 2);
  win.localStorage.removeItem('hint');
  flush();
  assert.deepEqual(sent.at(-1), { skenaState: { answers: '{"w1":"0.17"}' } });
});

test('a change still waiting goes out when the page goes away; sessionStorage is kept in the page only', () => {
  const { win, sent, hide } = run({});
  sent.length = 0;
  win.sessionStorage.setItem('s', '1');
  win.localStorage.setItem('k', 'v');
  hide();
  assert.deepEqual(sent, [{ skenaState: { k: 'v' } }]);
  assert.equal(win.sessionStorage.getItem('s'), '1');
});

test('writing past the limit throws QuotaExceededError and keeps the old value', () => {
  const { win } = run({});
  assert.throws(() => win.localStorage.setItem('big', 'x'.repeat(FRAME_STATE_LIMIT)), e => e.name === 'QuotaExceededError');
  assert.equal(win.localStorage.getItem('big'), null);
});

test('a kept value that holds </script> or a line separator does not end or break the script', () => {
  const tricky = { a: '</script><b>', b: 'x y' };
  const { win } = run(tricky);
  assert.equal(win.localStorage.getItem('a'), '</script><b>');
  assert.equal(win.localStorage.getItem('b'), 'x y');
});

test('isFrameState: an object of strings only', () => {
  assert.equal(isFrameState({ a: '1' }), true);
  for (const v of [null, [], 'x', { a: 1 }, { a: null }]) assert.equal(isFrameState(v), false, JSON.stringify(v));
});

test('messages from the canvas reach skena.onMessage, the early ones once it is called; skena.send posts an event', () => {
  const { win, sent, deliver } = run({});
  sent.length = 0;
  deliver({ skena: 'message', data: { step: 1 } });          // - before the page asked: kept
  deliver({ skena: 'message', data: 'from elsewhere' }, {});   // - another source: ignored
  deliver({ other: true });                                   // - not a skena message: ignored
  const got = [];
  win.skena.onMessage(d => got.push(d));
  assert.deepEqual(got, [{ step: 1 }]);
  deliver({ skena: 'message', data: { step: 2 } });
  assert.deepEqual(got, [{ step: 1 }, { step: 2 }]);
  win.skena.send({ ask: 'why 1/3?', step: 2 });
  assert.deepEqual(sent, [{ skenaEvent: { ask: 'why 1/3?', step: 2 } }]);
});
