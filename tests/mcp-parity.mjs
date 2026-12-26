// - run: npm run build && node --test tests/mcp-parity.mjs
// - stdio JSON-RPC probe over dist/mcp-server.js; fixtures are scratch .cvs.json files under /tmp,
//   so no real .canvas file is ever touched.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strict as assert } from 'node:assert';
import { test, before, after } from 'node:test';

const REPO = new URL('..', import.meta.url).pathname;
const DIR  = mkdtempSync(join(tmpdir(), 'skena-parity-'));

const SERVERS = JSON.stringify([{ name: 'probe', hubUrl: 'http://127.0.0.1:59999', token: 't' }]);

// - one server process: `call` a tool, `stop` the process
const startServer = async (cwd, env) => {
  const proc = spawn('node', [join(REPO, 'dist/mcp-server.js')], { cwd, env, stdio: ['pipe', 'pipe', 'inherit'] });
  const pending = new Map();
  let buf = '', id = 0;
  proc.stdout.on('data', d => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      const r = pending.get(msg.id);
      if (r) { pending.delete(msg.id); r(msg); }
    }
  });
  const rpc = (method, params) => new Promise(res => {
    const n = ++id; pending.set(n, res);
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
  });
  await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'probe', version: '0' } });
  return {
    call: async (name, args) => (await rpc('tools/call', { name, arguments: args })).result.content[0].text,
    stop: () => proc.kill(),
  };
};

let srv;
const call = (name, args) => srv.call(name, args);
const read = p => JSON.parse(readFileSync(p, 'utf8'));
const fresh = n => join(DIR, `${n}.cvs.json`);
const lanes = d => (d.metadata?.sections ?? []).map(l => l.y);
const pick = (d, label) => { const n = d.nodes.find(x => x.nodeLabel === label); return [n.x, n.y]; };
// - section id → the labels of its members, by the same top-edge rule the lane model uses
const deriveMembers = d => {
  const ls = [...(d.metadata?.sections ?? [])].sort((a, b) => a.y - b.y);
  const out = Object.fromEntries(ls.map(l => [l.id, []]));
  for (const n of d.nodes) {
    const pinned = ls.find(l => (l.folded ?? []).includes(n.id));
    let i = 0;
    ls.forEach((l, k) => { if (l.y <= n.y) i = k; });
    out[(pinned ?? ls[i]).id].push(n.nodeLabel ?? n.id);
  }
  return out;
};

before(async () => {
  // - plain canvases unless a test asks: skena.mosaic.default is on when nothing sets it
  srv = await startServer(REPO, { ...process.env, SKENA_JUPYTER_KERNELS: SERVERS, SKENA_RUN_IPC: '', SKENA_MOSAIC_DEFAULT: '0' });
});
after(() => srv?.stop());


test('canvas_add_node clamps to the origin and seeds the first section', async () => {
  const p = fresh('clamp');
  await call('canvas_add_node', { canvasPath: p, type: 'text', content: 'a', x: -403, y: -99 });
  const d = read(p);
  assert.deepEqual([d.nodes[0].x, d.nodes[0].y], [0, 0]);
  assert.equal(d.metadata.sections.length, 1);
  assert.equal(d.metadata.sections[0].y, 0);
});

test('an interactive html cell: created over MCP, its state set, read back and cleared', async () => {
  const p = fresh('interactive');
  const page = '<p>2+2?</p><input id="a"><script>a.oninput = () => localStorage.setItem("a", a.value)</script>';
  await call('canvas_add_node', { canvasPath: p, type: 'cell', interactive: true, content: page });
  const n = read(p).nodes[0];
  assert.deepEqual([n.type, n.format, n.interactive, n.content], ['cell', 'html', true, page]);
  assert.match(await call('canvas_add_node', { canvasPath: p, type: 'cell', interactive: true, format: 'markdown', content: 'x' }), /interactive needs format html/);
  await call('canvas_update_node', { canvasPath: p, ref: n.nodeLabel, state: { a: '4' } });
  assert.deepEqual(read(p).nodes[0].state, { a: '4' });
  assert.match(await call('canvas_read', { canvasPath: p, ref: n.nodeLabel }), /\nInteractive: yes[^\n]*\nState: \{"a":"4"\}/);
  assert.match(await call('canvas_update_node', { canvasPath: p, ref: n.nodeLabel, state: { a: 4 } }), /state must be an object of string values/);
  await call('canvas_update_node', { canvasPath: p, ref: n.nodeLabel, state: null });
  assert.equal(read(p).nodes[0].state, undefined);
  await call('canvas_update_node', { canvasPath: p, ref: n.nodeLabel, interactive: false });
  assert.equal(read(p).nodes[0].interactive, undefined);
});

test('a parameter a tool does not take is refused by name, and an update that changes nothing says so', async () => {
  const p = fresh('unknown-args');
  await call('canvas_add_node', { canvasPath: p, type: 'code', content: '', x: 0, y: 0 });   // - E1
  await call('canvas_add_node', { canvasPath: p, type: 'text', content: 'n', x: 0, y: 400 }); // - N1
  await call('canvas_add_edge', { canvasPath: p, from: 'E1', to: 'N1' });
  const before = readFileSync(p, 'utf8');
  // - text= is not content=: refused, the file untouched, and the reply lists what the tool takes
  const out = await call('canvas_update_node', { canvasPath: p, ref: 'E1', text: 'x = 1' });
  assert.match(out, /^Error: canvas_update_node does not take text — nothing was changed\. It takes: canvasPath, ref, content, /);
  assert.equal(readFileSync(p, 'utf8'), before);
  // - inside a list too
  assert.match(await call('canvas_layout', { canvasPath: p, nodes: [{ ref: 'E1', x: 0, y: 0, label: 'E9' }] }), /^Error: canvas_layout does not take nodes\[0\]\.label/);
  assert.match(await call('canvas_update_node', { canvasPath: p, ref: 'E1' }), /^Nothing changed: canvas_update_node got no field to change \(content, /);
  assert.match(await call('canvas_update_edge', { canvasPath: p, ref: { from: 'E1', to: 'N1' } }), /^Nothing changed: canvas_update_edge got no field to change/);
  assert.equal(readFileSync(p, 'utf8'), before);
  // - content= on a code cell still applies
  assert.match(await call('canvas_update_node', { canvasPath: p, ref: 'E1', content: 'x = 1' }), /^Updated node E1/);
  assert.equal(read(p).nodes.find(n => n.nodeLabel === 'E1').code, 'x = 1');
});

test('canvas_update_node / canvas_layout clamp, and leave an unsupplied axis alone', async () => {
  const p = fresh('clamp2');
  await call('canvas_add_node', { canvasPath: p, type: 'text', content: 'a', x: 0, y: 0 });
  await call('canvas_add_node', { canvasPath: p, type: 'text', content: 'b', x: 500, y: 300 });
  await call('canvas_update_node', { canvasPath: p, ref: 'N2', x: -900, y: -900 });
  assert.deepEqual(pick(read(p), 'N2'), [0, 0]);
  await call('canvas_update_node', { canvasPath: p, ref: 'N2', x: 700 });
  await call('canvas_update_node', { canvasPath: p, ref: 'N2', y: -50 });
  assert.deepEqual(pick(read(p), 'N2'), [700, 0]);
  await call('canvas_layout', { canvasPath: p, nodes: [{ ref: 'N2', x: -1000, y: -1000 }] });
  assert.deepEqual(pick(read(p), 'N2'), [0, 0]);
  await call('canvas_layout', { canvasPath: p, nodes: [{ ref: 'N2', y: 400 }] });
  await call('canvas_layout', { canvasPath: p, nodes: [{ ref: 'N2', x: -33 }] });
  assert.deepEqual(pick(read(p), 'N2'), [0, 400]);
});

test('canvas_layout past a section bottom edge shifts the sections below', async () => {
  const p = fresh('fit');
  await call('canvas_add_node', { canvasPath: p, type: 'text', content: 'a', x: 0, y: 0 });
  await call('canvas_add_section', { canvasPath: p });
  const before = lanes(read(p));
  assert.equal(before.length, 2);
  await call('canvas_layout', { canvasPath: p, nodes: [{ ref: 'N1', y: 600 }] });
  const after = lanes(read(p));
  assert.ok(after[1] > before[1], `S2 should move down: ${before} → ${after}`);
});

test('canvas_add_section appends under the last section, and inserts at a given y', async () => {
  const p = fresh('add');
  await call('canvas_add_node', { canvasPath: p, type: 'text', content: 'a', x: 0, y: 0 });
  const t1 = await call('canvas_add_section', { canvasPath: p, title: 'second' });
  assert.match(t1, /^Created section S2 \(id sec-[a-z0-9-]+\) at y=\d+$/);
  const y2 = lanes(read(p))[1];
  const t2 = await call('canvas_add_section', { canvasPath: p, y: y2 + 1049 });
  assert.match(t2, /^Created section S3 /);
  const after = lanes(read(p));
  assert.equal(after.length, 3);
  // - the tool reports the post-fit y, which is what the file holds
  assert.equal(Number(/at y=(\d+)$/.exec(t2)[1]), after[2]);
  assert.equal(read(p).metadata.sections[1].title, 'second');
  // - y is snapped before the lookup: 49 lands on the lane at 0
  assert.equal(await call('canvas_add_section', { canvasPath: p, y: 49 }), 'error: a section already starts at y=0');
});

test('canvas_add_section refuses a negative y and a y a section already starts at', async () => {
  const p = fresh('addbad');
  await call('canvas_add_node', { canvasPath: p, type: 'text', content: 'a', x: 0, y: 0 });
  assert.equal(await call('canvas_add_section', { canvasPath: p, y: -40 }), 'error: y must be ≥ 0');
  assert.equal(await call('canvas_add_section', { canvasPath: p, y: 0 }), 'error: a section already starts at y=0');
  assert.equal(lanes(read(p)).length, 1);
});

test('canvas_update_section: rename, clear, fold shrinks and unfold round-trips', async () => {
  const p = fresh('upd');
  await call('canvas_add_node', { canvasPath: p, type: 'text', content: 'a', x: 0, y: 0 });
  await call('canvas_add_node', { canvasPath: p, type: 'text', content: 'b', x: 0, y: 400 });
  await call('canvas_add_section', { canvasPath: p });
  const y2before = lanes(read(p))[1];

  assert.match(await call('canvas_update_section', { canvasPath: p, ref: 'S1', title: 'intro' }), /title "intro"/);
  assert.equal(read(p).metadata.sections[0].title, 'intro');
  await call('canvas_update_section', { canvasPath: p, ref: 'S1', title: '' });
  assert.equal('title' in read(p).metadata.sections[0], false);

  const folded = await call('canvas_update_section', { canvasPath: p, ref: 'S1', folded: true });
  assert.match(folded, /folded \(2 node\(s\) hidden\)/);
  const dF = read(p);
  assert.deepEqual(dF.metadata.sections[0].folded.length, 2);
  assert.ok(lanes(dF)[1] < y2before, 'a folded section shrinks the ones below');
  assert.equal(dF.nodes.length, 2, 'folded nodes stay in the file');

  await call('canvas_update_section', { canvasPath: p, ref: 'S1', folded: false });
  const dU = read(p);
  assert.equal('folded' in dU.metadata.sections[0], false);
  assert.deepEqual(lanes(dU), lanes(read(p)));
  assert.equal(lanes(dU)[1], y2before, 'unfold round-trips the geometry');
  assert.equal(dU.nodes.find(n => n.nodeLabel === 'N2').y, 400, 'members return to their own lane');

  const before = readFileSync(p, 'utf8');
  assert.equal(await call('canvas_update_section', { canvasPath: p, ref: 'S1', folded: false }), 'Section S1: already unfolded');
  assert.equal(readFileSync(p, 'utf8'), before, 'a no-op fold change does not rewrite the file');
});

test('canvas_remove_section deletes the section, its nodes and their edges', async () => {
  const p = fresh('rm');
  await call('canvas_add_node', { canvasPath: p, type: 'text', content: 'a', x: 0, y: 0 });
  await call('canvas_add_section', { canvasPath: p });
  const y2 = lanes(read(p))[1];
  await call('canvas_add_node', { canvasPath: p, type: 'text', content: 'b', x: 0, y: y2 });
  await call('canvas_add_edge', { canvasPath: p, from: 'N1', to: 'N2' });
  assert.equal(read(p).edges.length, 1);

  const out = await call('canvas_remove_section', { canvasPath: p, ref: 'S2' });
  assert.match(out, /^Removed section S2 and 1 node\(s\)$/);
  const d = read(p);
  assert.equal(d.nodes.length, 1);
  assert.equal(d.edges.length, 0);
  assert.equal(d.metadata.sections.length, 1);
  assert.equal(d.metadata.sections[0].y, 0, 'the first lane re-parks at the origin');
  assert.equal(await call('canvas_remove_section', { canvasPath: p, ref: 'S9' }), 'error: no section matches S9');

  await call('canvas_remove_section', { canvasPath: p, ref: 'S1' });
  const last = read(p);
  assert.equal(last.nodes.length, 0);
  assert.equal('sections' in last.metadata, false, 'the last section gone leaves no empty sections key');
});

test('canvas_add_kernel with start:false records the kernel and binds the section', async () => {
  const p = fresh('kadd');
  await call('canvas_add_node', { canvasPath: p, type: 'code', content: 'x = 1', x: 0, y: 0 });
  const out = await call('canvas_add_kernel', { canvasPath: p, server: 'probe', spec: 'python3', displayName: 'probe-k', bindSection: 'S1', start: false });
  assert.match(out, /^Added kernel k-[a-z0-9]+ \(probe-k\) on probe, live id \(not started\), bound to S1$/);
  const d = read(p);
  assert.equal(d.metadata.kernels.length, 1);
  assert.equal(d.metadata.kernels[0].server, 'probe');
  assert.equal(d.metadata.kernels[0].spec, 'python3');
  assert.equal(d.metadata.kernels[0].colorIndex, 0);
  assert.equal('kernelId' in d.metadata.kernels[0], false);
  assert.equal(d.metadata.sections[0].kernelId, d.metadata.kernels[0].id);
  assert.equal(await call('canvas_add_kernel', { canvasPath: p, server: 'nope', start: false }), 'error: unknown server nope — known: probe (from SKENA_JUPYTER_KERNELS)');
});

test('canvas_remove_kernel unbinds the section and un-runs its cells', async () => {
  const p = fresh('krm');
  await call('canvas_add_node', { canvasPath: p, type: 'code', content: 'x = 1', x: 0, y: 0 });
  await call('canvas_add_kernel', { canvasPath: p, server: 'probe', displayName: 'probe-k', bindSection: 'S1', start: false });
  // - a cell that has run: canvas_remove_kernel must clear the flag
  const d0 = read(p);
  d0.nodes[0].lastStatus = 'ok';
  writeFileSync(p, JSON.stringify(d0, null, 2));

  const out = await call('canvas_remove_kernel', { canvasPath: p, ref: 'probe-k' });
  assert.match(out, /^Removed kernel k-[a-z0-9]+ \(probe-k\); 1 cell\(s\) un-run$/);
  const d = read(p);
  assert.equal(d.metadata.kernels.length, 0);
  assert.equal('kernelId' in d.metadata.sections[0], false);
  assert.equal(d.nodes[0].lastStatus, undefined);
  assert.equal(await call('canvas_remove_kernel', { canvasPath: p, ref: 'ghost' }), 'error: no kernel record matches ghost — a record id or display name');
});

test('canvas_run_section reports the section without code cells, and needs a live kernel', async () => {
  const p = fresh('run');
  await call('canvas_add_node', { canvasPath: p, type: 'text', content: 'not code', x: 0, y: 0 });
  assert.equal(await call('canvas_run_section', { canvasPath: p, ref: 'S1' }), 'error: no code cells in S1');
  assert.equal(await call('canvas_run_section', { canvasPath: p, ref: 'S7' }), 'error: no section matches S7');

  await call('canvas_add_node', { canvasPath: p, type: 'code', content: 'x = 1', x: 500, y: 0 });
  assert.equal(
    await call('canvas_run_section', { canvasPath: p, ref: 'S1' }),
    'error: no kernel bound to this cell — connect it to a kernel node, or bind a kernel to its section from the rail',
  );
  await call('canvas_add_kernel', { canvasPath: p, server: 'probe', bindSection: 'S1', start: false });
  assert.equal(
    await call('canvas_run_section', { canvasPath: p, ref: 'S1' }),
    'error: kernel has no live kernelId (open the canvas so Skena starts it)',
  );
});

test('canvas_add_kernel fits the lanes like every other write', async () => {
  const p = fresh('kfit');
  await call('canvas_add_node', { canvasPath: p, type: 'text', content: 'a', x: 0, y: 500 });
  // - an unfitted fixture: the first lane sits below the origin, the second past its content
  const d0 = read(p);
  d0.metadata.sections = [{ id: 'sec-a', y: 500, createdAt: 1 }, { id: 'sec-b', y: 2900, createdAt: 2 }];
  writeFileSync(p, JSON.stringify(d0, null, 2));
  assert.deepEqual(lanes(read(p)), [500, 2900]);

  await call('canvas_add_kernel', { canvasPath: p, server: 'probe', start: false });
  assert.equal(lanes(read(p))[0], 0, 'the first lane parks at the origin');
});

// - a section of code cells built by successive adds: each add already goes through the engine, so
//   the fixture is what the engine itself considers packed
const codeAt = async (p, x, y) => call('canvas_add_node', { canvasPath: p, type: 'code', content: '', x, y, width: 700, height: 300 });

test('canvas_add_node after inserts below the cell and pushes its column only', async () => {
  const p = fresh('after');
  await codeAt(p, 1600, 400);    // - E1
  await codeAt(p, 1600, 800);    // - E2
  await codeAt(p, 1600, 1200);   // - E3
  await codeAt(p, 3100, 800);    // - E4, a fork column of its own
  assert.deepEqual([pick(read(p), 'E1'), pick(read(p), 'E2'), pick(read(p), 'E3'), pick(read(p), 'E4')],
    [[1600, 400], [1600, 800], [1600, 1200], [3100, 800]]);

  const out = await call('canvas_add_node', { canvasPath: p, after: 'E2', width: 700, height: 300, x: 9000, y: 9000 });
  console.log(`--- canvas_add_node after ---\n${out}\n---`);
  assert.match(out, /^Created node E5 \(id: ai-\d+-[0-9a-f]{6}\)\nType: code\nPosition: \(1600, 1200\)  Size: 700×300\nx\/y ignored: placed after E2\nMoved: E3\nCanvas: .*after\.cvs\.json$/);
  const d = read(p);
  assert.deepEqual(pick(d, 'E5'), [1600, 1200], 'the new cell takes the slot under E2');
  assert.deepEqual(pick(d, 'E3'), [1600, 1600], 'the cell below is pushed one gap down');
  assert.deepEqual(pick(d, 'E1'), [1600, 400]);
  assert.deepEqual(pick(d, 'E4'), [3100, 800], 'the fork column is untouched');
  assert.equal(d.nodes.find(n => n.nodeLabel === 'E5').type, 'code', 'after defaults the type to code');
});

test('canvas_add_node after a text node makes a text node and pushes the column', async () => {
  const p = fresh('afternote');
  await call('canvas_add_node', { canvasPath: p, type: 'text', content: 'a', x: 1600, y: 400, width: 700, height: 300 });   // - N1
  await call('canvas_add_node', { canvasPath: p, type: 'text', content: 'b', x: 1600, y: 800, width: 700, height: 300 });   // - N2

  const out = await call('canvas_add_node', { canvasPath: p, after: 'N1', content: 'c' });
  console.log(`--- canvas_add_node after a note ---\n${out}\n---`);
  assert.match(out, /Type: text\nPosition: \(1600, 800\)/);
  const d = read(p);
  assert.equal(d.nodes.find(n => n.nodeLabel === 'N3').type, 'text', 'after a note defaults the type to text');
  assert.deepEqual(pick(d, 'N3'), [1600, 800], 'the new note takes the slot under N1');
  assert.deepEqual(pick(d, 'N2'), [1600, 1200], 'the note below is pushed one gap down');
  assert.deepEqual(pick(d, 'N1'), [1600, 400]);
});

test('canvas_add_node after keeps the new cell in the anchor section, which grows instead', async () => {
  // - the H5 shape: S1 at its minimum height (800) holds a note and a code cell, S2 starts at 800,
  //   and the slot under E1 is exactly the boundary
  const p = fresh('grow');
  await call('canvas_add_node', { canvasPath: p, type: 'text', content: 'a', x: 0, y: 0, width: 700, height: 300 });   // - N1
  await codeAt(p, 0, 400);                              // - E1
  await call('canvas_add_section', { canvasPath: p });  // - S2, right under S1's minimum height
  assert.deepEqual(lanes(read(p)), [0, 800]);

  const out = await call('canvas_add_node', { canvasPath: p, after: 'E1' });
  console.log(`--- canvas_add_node after, at the section's bottom edge ---\n${out}\n---`);
  const listed = await call('canvas_list', { canvasPath: p });
  console.log(listed.split('\n').filter(l => /^ {2}S\d/.test(l)).join('\n'));

  const d = read(p);
  assert.deepEqual(pick(d, 'E2'), [0, 800], 'the new cell takes the slot under E1');
  assert.deepEqual(lanes(d), [0, 1000], 'S1 grows to hold the 100-tall cell and a gap, and S2 moves down');
  assert.deepEqual(deriveMembers(d)[d.metadata.sections[0].id], ['N1', 'E1', 'E2']);
  assert.match(listed, /S1 {2}y=0 .*nodes=3/);
  assert.match(listed, /S2 {2}y=1000.*nodes=0/);
});

test('canvas_add_node forkOf right starts a column pair after the source pair', async () => {
  const p = fresh('fork');
  await codeAt(p, 1600, 400);    // - E1
  const out = await call('canvas_add_node', { canvasPath: p, forkOf: 'E1', width: 700, height: 300 });
  console.log(`--- canvas_add_node forkOf right ---\n${out}\n---`);
  // - E1's pair ends at 1600 + 700 + 100 + 600 = 3000; the fork starts one gap after it
  assert.deepEqual(pick(read(p), 'E2'), [3100, 400]);
  assert.match(out, /Position: \(3100, 400\)  Size: 700×300\n/);
});

test('canvas_add_node forkOf left is refused at the origin and taken further right', async () => {
  const p = fresh('forkleft');
  await codeAt(p, 0, 0);         // - E1, hard against the origin
  const refused = await call('canvas_add_node', { canvasPath: p, forkOf: 'E1', side: 'left', width: 700, height: 300 });
  console.log(`--- canvas_add_node forkOf left at the origin ---\n${refused}\n---`);
  assert.equal(refused, 'a left fork does not fit before the origin');
  assert.equal(read(p).nodes.length, 1, 'a refused fork writes nothing');

  await codeAt(p, 1600, 400);    // - E2, far enough from the origin for a pair to fit before it
  const out = await call('canvas_add_node', { canvasPath: p, forkOf: 'E2', side: 'left', width: 700, height: 300 });
  assert.match(out, /Position: \(100, 400\)/, out);   // - 1600 − 100 − (700 + 100 + 600) = 100
  assert.equal(await call('canvas_add_node', { canvasPath: p, forkOf: 'N9' }), 'Node not found: N9');
});

test('canvas_add_node with x/y onto a code cell pushes that column down, and nothing else', async () => {
  const p = fresh('drop');
  await codeAt(p, 1600, 400);    // - E1
  await codeAt(p, 1600, 800);    // - E2
  await codeAt(p, 3100, 400);    // - E3, its own pair
  const out = await call('canvas_add_node', { canvasPath: p, type: 'code', x: 1600, y: 400, width: 700, height: 300 });
  assert.match(out, /Position: \(1600, 400\)\s+Size: 700×300\nMoved: E1, E2\n/, out);
  const d = read(p);
  assert.deepEqual(pick(d, 'E4'), [1600, 400], 'the dropped cell keeps the slot it was given');
  assert.deepEqual(pick(d, 'E1'), [1600, 800]);
  assert.deepEqual(pick(d, 'E2'), [1600, 1200]);
  assert.deepEqual(pick(d, 'E3'), [3100, 400], 'the pair to the right is not pulled or pushed');
});

test('canvas_reflow_section snaps an off-column cell, closes the hole and pulls the pairs in', async () => {
  const p = fresh('reflow');
  await codeAt(p, 1600, 400);
  // - a hand-placed mess the engine never made: an off-column cell, a hole, a pair parked far right
  const d0 = read(p);
  const code = (label, x, y) => ({ id: `n-${label}`, type: 'code', nodeLabel: label, x, y, width: 700, height: 300, code: '', language: 'python' });
  d0.nodes = [code('E1', 1600, 400), code('E2', 1650, 900), code('E3', 1600, 1700), code('E4', 5000, 400)];
  d0.metadata = { sections: [{ id: 'sec-a', y: 0, createdAt: 1 }] };
  writeFileSync(p, JSON.stringify(d0, null, 2));

  assert.equal(await call('canvas_reflow_section', { canvasPath: p, ref: 'S9' }), 'error: no section matches S9');
  const first = await call('canvas_reflow_section', { canvasPath: p, ref: 'S1' });
  console.log(`--- canvas_reflow_section (1st) ---\n${first}\n---`);
  assert.equal(first, 'Reflowed S1: 3 node(s) moved');
  const d = read(p);
  assert.deepEqual(pick(d, 'E1'), [1600, 400], 'the first cell of the first column keeps its place');
  assert.deepEqual(pick(d, 'E2'), [1600, 800], 'the off-column cell snaps onto the column');
  assert.deepEqual(pick(d, 'E3'), [1600, 1200], 'the hole closes to one gap');
  // - none of E1..E3 has an output, so column 1600 keeps no output slot on Reflow and ends at 2300
  assert.deepEqual(pick(d, 'E4'), [2400, 400], 'the far column is pulled in to one gap after column 1600');

  const before = readFileSync(p, 'utf8');
  const second = await call('canvas_reflow_section', { canvasPath: p, ref: 'S1' });
  console.log(`--- canvas_reflow_section (2nd) ---\n${second}\n---`);
  assert.equal(second, 'Reflowed S1: nothing moved');
  assert.equal(readFileSync(p, 'utf8'), before, 'a reflow that moves nothing does not rewrite the file');
});

test('a column pack grows its section instead of pushing a cell into the next one', async () => {
  const p = fresh('cross');
  await codeAt(p, 1600, 0);
  // - S1 [0, 1200) holds E1..E3, S2 starts at 1200 with E4 on its top edge
  const d0 = read(p);
  const code = (label, y) => ({ id: `n-${label}`, type: 'code', nodeLabel: label, x: 1600, y, width: 700, height: 300, code: '', language: 'python' });
  d0.nodes = [code('E1', 0), code('E2', 400), code('E3', 800), code('E4', 1200)];
  d0.metadata = { sections: [{ id: 'sec-a', y: 0, createdAt: 1 }, { id: 'sec-b', y: 1200, createdAt: 2 }] };
  writeFileSync(p, JSON.stringify(d0, null, 2));

  const out = await call('canvas_layout', { canvasPath: p, nodes: [{ ref: 'E1', y: 400 }] });
  console.log(`--- canvas_layout across a section edge ---\n${out}\n---`);
  const d = read(p);
  assert.deepEqual(pick(d, 'E3'), [1600, 1200], 'the pack puts E3 on what was S2s top edge');
  assert.deepEqual(lanes(d), [0, 1600], 'S1 grows to hold it; S2 moves down by the same step');
  assert.deepEqual(pick(d, 'E4'), [1600, 1600], 'S2s member travels with it — no overlap left on disk');
  const members = deriveMembers(d);
  assert.deepEqual(members['sec-a'], ['E1', 'E2', 'E3'], 'E3 stays in S1');
  assert.deepEqual(members['sec-b'], ['E4']);
});

test('after inserts into a FOLDED section as a hidden member of it', async () => {
  const p = fresh('folded');
  await codeAt(p, 1600, 0);      // - E1
  await codeAt(p, 1600, 400);    // - E2
  await call('canvas_add_section', { canvasPath: p });
  assert.match(await call('canvas_update_section', { canvasPath: p, ref: 'S1', folded: true }), /folded \(2 node\(s\) hidden\)/);
  assert.equal(read(p).metadata.sections[0].folded.length, 2);

  const out = await call('canvas_add_node', { canvasPath: p, after: 'E2' });
  console.log(`--- canvas_add_node after, into a folded section ---\n${out}\n---`);
  const d = read(p);
  const added = d.nodes.find(n => n.nodeLabel === 'E3');
  assert.equal(added.type, 'code');
  assert.deepEqual([added.width, added.height], [700, 100], 'an MCP code cell is the webview size');
  assert.equal(d.metadata.sections[0].folded.length, 3, 'the new cell is pinned to the folded section');
  assert.ok(d.metadata.sections[0].folded.includes(added.id));
  assert.match(await call('canvas_list', { canvasPath: p }), /S1 {2}y=0.*nodes=3/);

  // - unfolding releases all three into S1, none adopted by S2
  await call('canvas_update_section', { canvasPath: p, ref: 'S1', folded: false });
  const dU = read(p);
  assert.equal('folded' in dU.metadata.sections[0], false);
  assert.deepEqual(deriveMembers(dU)[dU.metadata.sections[0].id], ['E1', 'E2', 'E3']);
});

test('a second canvas_pin_output on the same cell does not land on the first', async () => {
  const p = fresh('pin');
  await codeAt(p, 0, 0);   // - E1
  await call('canvas_pin_output', { canvasPath: p, sourceRef: 'E1', content: 'first' });
  const first = read(p).nodes.find(n => n.nodeLabel === 'C1');
  // - the first pin becomes E1's output: the engine's slot, one gap right of the code cell
  assert.equal(read(p).nodes.find(n => n.nodeLabel === 'E1').outputNodeId, first.id);

  await call('canvas_pin_output', { canvasPath: p, sourceRef: 'E1', content: 'second' });
  const d = read(p);
  const second = d.nodes.find(n => n.nodeLabel === 'C2');
  assert.equal(d.nodes.find(n => n.nodeLabel === 'E1').outputNodeId, first.id, 'the cell keeps the output it had');
  assert.notDeepEqual([second.x, second.y], [first.x, first.y]);
  const apart = second.x >= first.x + first.width || first.x >= second.x + second.width
             || second.y >= first.y + first.height || first.y >= second.y + second.height;
  assert.ok(apart, `the two pinned cells overlap: C1 ${first.x},${first.y} ${first.width}×${first.height} C2 ${second.x},${second.y} ${second.width}×${second.height}`);
});

test('a copy that names the original\'s output does not own it: read shows no output, a pin becomes its own', async () => {
  const p = fresh('copyout');
  await codeAt(p, 0, 0);                                                        // - E1, the original
  await call('canvas_pin_output', { canvasPath: p, sourceRef: 'E1', content: 'E1 result' });   // - C1, with the edge E1 → C1
  await codeAt(p, 0, 800);                                                      // - E2, the copy
  // - what an older paste wrote: the copy names the original's output, with no edge to it
  const d0 = read(p);
  const c1 = d0.nodes.find(n => n.nodeLabel === 'C1');
  d0.nodes.find(n => n.nodeLabel === 'E2').outputNodeId = c1.id;
  writeFileSync(p, JSON.stringify(d0, null, 2));

  assert.ok((await call('canvas_read', { canvasPath: p, ref: 'E1' })).includes(`Output: C1 (id: ${c1.id})`));
  assert.ok(!(await call('canvas_read', { canvasPath: p, ref: 'E2' })).includes('Output:'));
  assert.ok((await call('canvas_read', { canvasPath: p, ref: 'C1' })).includes('Output of: E1 '));

  // - the copy has no output of its own, so a pin onto it becomes that output, as a first run's would
  await call('canvas_pin_output', { canvasPath: p, sourceRef: 'E2', content: 'E2 result' });
  const d = read(p);
  const c2 = d.nodes.find(n => n.nodeLabel === 'C2');
  assert.equal(d.nodes.find(n => n.nodeLabel === 'E2').outputNodeId, c2.id);
  assert.equal(d.nodes.find(n => n.nodeLabel === 'E1').outputNodeId, c1.id);
  assert.equal(d.nodes.find(n => n.id === c1.id).content, 'E1 result');
  assert.ok(d.edges.some(e => e.fromNode === d.nodes.find(n => n.nodeLabel === 'E2').id && e.toNode === c2.id));
});

// - mirrors src/shared/constants.ts (CODE_LINE_H_ESTIMATE 18, CODE_CHROME_ESTIMATE 39,
//   CODE_H_STEP 50, CODE_MIN_H 100, CODE_MAX_H 900); this probe talks to the built server,
//   not to a bundle it could import the real ones from
const codeHeightFor = text => Math.min(900, Math.max(100, Math.ceil((text.split('\n').length * 18 + 39) / 50) * 50));
const lines = n => Array.from({ length: n }, (_, i) => `x${i} = ${i}`).join('\n');

test('an MCP code cell is as tall as its text needs, and its column re-packs when the text changes', async () => {
  const p = fresh('codeheight');
  const long = lines(30);
  await call('canvas_add_node', { canvasPath: p, type: 'code', content: long, x: 0, y: 0 });
  const tall = read(p).nodes.find(n => n.nodeLabel === 'E1');
  assert.ok(tall.height > 300, `30 lines should not stay at the default 300: ${tall.height}`);
  assert.equal(tall.height, codeHeightFor(long), '30 lines → 600');

  // - a cell under it, one gap below the tall row
  await call('canvas_add_node', { canvasPath: p, after: 'E1' });
  assert.deepEqual(pick(read(p), 'E2'), [0, tall.height + 100]);

  const out = await call('canvas_update_node', { canvasPath: p, ref: 'E1', content: 'a = 1\nb = 2' });
  console.log(`--- canvas_update_node, new code content ---\n${out}\n---`);
  assert.equal(read(p).nodes.find(n => n.nodeLabel === 'E1').height, 100, 'two lines shrink the cell back to one row');
  assert.deepEqual(pick(read(p), 'E2'), [0, 200], 'the column pulls up behind the shrunk cell');
  assert.match(out, /moved E2/);
});

test('a code cell given an explicit height keeps it, on the add and on the update', async () => {
  const p = fresh('codeheight-explicit');
  await call('canvas_add_node', { canvasPath: p, type: 'code', content: lines(30), x: 0, y: 0, height: 300 });
  assert.equal(read(p).nodes.find(n => n.nodeLabel === 'E1').height, 300);
  await call('canvas_update_node', { canvasPath: p, ref: 'E1', content: 'a = 1', height: 500 });
  assert.equal(read(p).nodes.find(n => n.nodeLabel === 'E1').height, 500);
});

test('re-sending a code cell the same text re-sizes nothing, so a height set by hand is kept', async () => {
  const p = fresh('codeheight-same');
  await call('canvas_add_node', { canvasPath: p, type: 'code', content: 'x = 1', x: 0, y: 0 });
  await call('canvas_add_node', { canvasPath: p, after: 'E1' });
  assert.equal(read(p).nodes.find(n => n.nodeLabel === 'E1').height, 100);

  await call('canvas_update_node', { canvasPath: p, ref: 'E1', height: 600 });
  assert.equal(read(p).nodes.find(n => n.nodeLabel === 'E1').height, 600);
  const parked = pick(read(p), 'E2');   // - the column packed under the taller cell

  const out = await call('canvas_update_node', { canvasPath: p, ref: 'E1', content: 'x = 1' });
  console.log(`--- canvas_update_node, the same code content ---\n${out}\n---`);
  assert.equal(read(p).nodes.find(n => n.nodeLabel === 'E1').height, 600, 'the hand-set height is kept');
  assert.deepEqual(pick(read(p), 'E2'), parked, 'no engine run, so nothing below moved');
  assert.doesNotMatch(out, /moved/);
});

// - the fields an agent passes to canvas_add_knowledge; the MCP process never calls a knowledge server
const HIT = {
  server: 'crtx',
  uri:    'crtx://crtx/projects/skena.md#2026-09-19 — state',
  title:  'skena.md › 2026-09-19 — state',
  text:   '## state\n\nthe knowledge node caches this text',
};

test('canvas_add_knowledge after a text node takes the slot canvas_add_node takes, and caches every field', async () => {
  const twoNotes = async name => {
    const p = fresh(name);
    await call('canvas_add_node', { canvasPath: p, type: 'text', content: 'a', x: 1600, y: 400, width: 700, height: 300 });
    await call('canvas_add_node', { canvasPath: p, type: 'text', content: 'b', x: 1600, y: 800, width: 700, height: 300 });
    return p;
  };
  // - the slot a text node gets under N1, to compare the knowledge node's against
  const pn = await twoNotes('wslot');
  await call('canvas_add_node', { canvasPath: pn, after: 'N1', content: 'c' });
  const slot = pick(read(pn), 'N3');
  assert.deepEqual(slot, [1600, 800]);

  const p   = await twoNotes('wafter');
  const out = await call('canvas_add_knowledge', { canvasPath: p, after: 'N1', ...HIT, x: 9000, y: 9000 });
  console.log(`--- canvas_add_knowledge after a note ---\n${out}\n---`);
  assert.match(out, /^Created node W1 \(id: ai-\d+-[0-9a-f]{6}\)\nType: knowledge\nSource: crtx crtx:\/\/crtx\/projects\/skena\.md#2026-09-19 — state\nPosition: \(1600, 800\)  Size: 700×300\nx\/y ignored: placed after N1\nMoved: N2\nCanvas: .*wafter\.cvs\.json$/);

  const d = read(p);
  const w = d.nodes.find(n => n.nodeLabel === 'W1');
  assert.deepEqual([w.x, w.y], slot, 'the knowledge node takes the same slot a text node would');
  assert.deepEqual([w.width, w.height], [700, 300]);
  assert.equal(w.type, 'knowledge');
  assert.equal(w.server, HIT.server);
  assert.equal(w.uri, HIT.uri);
  assert.equal(w.title, HIT.title);
  assert.equal(w.text, HIT.text);
  assert.equal(w.createdBy, 'ai');
  assert.ok(Date.now() - Date.parse(w.fetchedAt) < 60_000, `fetchedAt should be now: ${w.fetchedAt}`);
  assert.equal('changed' in w, false, 'a node just fetched has nothing to compare against');
  assert.deepEqual(pick(d, 'N2'), [1600, 1200], 'the note below is pushed one gap down');
});

test('canvas_add_knowledge with no anchor is placed right of everything and fits the lanes', async () => {
  const p = fresh('wplace');
  await call('canvas_add_node', { canvasPath: p, type: 'text', content: 'a', x: 0, y: 500, width: 400, height: 300 });
  // - an unfitted fixture: the one lane starts below the origin
  const d0 = read(p);
  d0.metadata.sections = [{ id: 'sec-a', y: 500, createdAt: 1 }];
  writeFileSync(p, JSON.stringify(d0, null, 2));
  assert.deepEqual(lanes(read(p)), [500]);

  const out = await call('canvas_add_knowledge', { canvasPath: p, ...HIT });
  console.log(`--- canvas_add_knowledge with no anchor ---\n${out}\n---`);
  const d = read(p);
  assert.deepEqual(lanes(d), [0], 'the lane parks at the origin, as on every other write');
  assert.deepEqual(pick(d, 'W1'), [500, 500], 'placed one gap right of the note, on its row');
  assert.deepEqual(pick(d, 'N1'), [0, 500], 'the lane moved, its members did not');
  assert.deepEqual(deriveMembers(d)[d.metadata.sections[0].id], ['N1', 'W1']);
});

test('canvas_refresh_knowledge dates the node back, and refuses a node that is not knowledge', async () => {
  const p = fresh('wrefresh');
  await call('canvas_add_node', { canvasPath: p, type: 'text', content: 'a', x: 0, y: 0 });
  await call('canvas_add_knowledge', { canvasPath: p, after: 'N1', ...HIT });
  assert.notEqual(read(p).nodes.find(n => n.nodeLabel === 'W1').fetchedAt, '1970-01-01T00:00:00.000Z');

  const out = await call('canvas_refresh_knowledge', { canvasPath: p, ref: 'W1' });
  console.log(`--- canvas_refresh_knowledge ---\n${out}\n---`);
  assert.equal(out, 'Marked W1 for refresh on the next open');
  const w = read(p).nodes.find(n => n.nodeLabel === 'W1');
  assert.equal(w.fetchedAt, '1970-01-01T00:00:00.000Z');
  assert.equal(w.text, HIT.text, 'the cached text is kept');

  assert.equal(await call('canvas_refresh_knowledge', { canvasPath: p, ref: 'N1' }), 'Node N1 is not a knowledge node');
  assert.equal(await call('canvas_refresh_knowledge', { canvasPath: p, ref: 'W9' }), 'Node not found: W9');
});

test('canvas_update_node refuses to set the content of a knowledge node', async () => {
  const p = fresh('wupdate');
  await call('canvas_add_knowledge', { canvasPath: p, ...HIT });
  assert.equal(
    await call('canvas_update_node', { canvasPath: p, ref: 'W1', content: 'edited by hand' }),
    'content is not settable on a knowledge node — use canvas_add_knowledge',
  );
});

test('canvas_read shows a knowledge node as knowledge, with its source and cached text', async () => {
  const p = fresh('wread');
  await call('canvas_add_knowledge', { canvasPath: p, ...HIT });
  const out = await call('canvas_read', { canvasPath: p, ref: 'W1' });
  console.log(`--- canvas_read of a knowledge node ---\n${out}\n---`);
  assert.match(out, /^Node W1 \(id: ai-/);
  assert.match(out, /\nType: knowledge\n/);
  assert.match(out, /\nFormat: knowledge\n/);
  assert.ok(out.includes(`Server: ${HIT.server}`));
  assert.ok(out.includes(`Source: ${HIT.uri}`));
  assert.ok(out.includes(HIT.text), 'the cached text is what canvas_read returns');
});

// - the §3.5 shape: a wide cell in column 0 reaching over column 800, and the cell in that column
//   sitting under it. E6 → E8 right/left is the edge that puts E8 on E6's row.
const anchorFixture = async p => {
  await call('canvas_add_node', { canvasPath: p, type: 'code', content: 'x = 1', x: 0, y: 0 });
  const d = read(p);
  const cell = (n, x, y, w = 700, h = 300) => ({ id: `code-${n}`, type: 'code', x, y, width: w, height: h, code: `x = ${n}`, language: 'python', nodeLabel: `E${n}` });
  d.nodes = [
    cell(1, 0, 200, 700, 100),
    cell(2, 0, 400, 700, 200),
    cell(3, 0, 700, 1500, 300),
    cell(4, 0, 1100), cell(5, 0, 1500), cell(6, 0, 1900),
    cell(7, 800, 200), cell(8, 800, 1100),
  ];
  writeFileSync(p, JSON.stringify(d, null, 2));
};

test('canvas_add_edge moves nothing: a target off its source row gets keepRow false, and canvas_remove_edge moves nothing', async () => {
  const p = fresh('anchor');
  await anchorFixture(p);

  const added = await call('canvas_add_edge', { canvasPath: p, from: 'E6', to: 'E8', fromSide: 'right', toSide: 'left' });
  console.log(`--- canvas_add_edge ---\n${added}\n---`);
  assert.match(added, /^Connected E6 → E8/);
  assert.equal(added.includes('moved'), false, added);
  assert.deepEqual(pick(read(p), 'E8'), [800, 1100], 'holding E8 on E6 row would move it');
  assert.equal(read(p).edges[0].keepRow, false);

  const removed = await call('canvas_remove_edge', { canvasPath: p, ref: read(p).edges[0].id });
  assert.doesNotMatch(removed, / — moved/);
  assert.deepEqual(pick(read(p), 'E8'), [800, 1100]);
});

test('canvas_add_edge M1 → M6 on H3 moves nothing and stores keepRow false', async () => {
  const p = fresh('m1m6');
  const d = JSON.parse(readFileSync(join(REPO, 'tests', 'fixtures', 'H3-M1M6.json'), 'utf8'));
  d.nodes = d.nodes.map(n => ({ ...n, nodeLabel: n.id }));
  writeFileSync(p, JSON.stringify(d, null, 2));
  const out = await call('canvas_add_edge', { canvasPath: p, from: 'M1', to: 'M6', fromSide: 'right', toSide: 'left' });
  console.log(`--- canvas_add_edge M1 → M6 ---\n${out}\n---`);
  assert.equal(out.includes('moved'), false, out);
  const after = read(p);
  assert.deepEqual(after.nodes.map(n => [n.id, n.x, n.y]), d.nodes.map(n => [n.id, n.x, n.y]));
  assert.equal(after.edges[0].keepRow, false);
});

test('canvas_add_edge from a code cell to a note on its row gets keepRow true: the note follows the cell, and canvas_remove_edge lets it pack up', async () => {
  const p = fresh('anchor-note');
  await anchorFixture(p);
  const d = read(p);
  d.nodes = d.nodes.map(n => (n.nodeLabel === 'E8' ? { id: 'text-1', type: 'text', x: 800, y: 1900, width: 700, height: 300, text: 'a note', nodeLabel: 'N1' } : n));
  writeFileSync(p, JSON.stringify(d, null, 2));

  const added = await call('canvas_add_edge', { canvasPath: p, from: 'E6', to: 'N1', fromSide: 'right', toSide: 'left' });
  console.log(`--- canvas_add_edge code → note ---\n${added}\n---`);
  assert.match(added, /^Connected E6 → N1/);
  assert.equal(added.includes('moved'), false, added);
  assert.equal(read(p).edges[0].keepRow, true);

  // - a one-line cell (100 tall) inserted under E4 pushes E5 and E6 200 down, and N1 with them
  const inserted = await call('canvas_add_node', { canvasPath: p, type: 'code', content: 'y', after: 'E4' });
  console.log(`--- canvas_add_node after E4 ---\n${inserted}\n---`);
  assert.deepEqual(pick(read(p), 'E6'), [0, 2100]);
  assert.deepEqual(pick(read(p), 'N1'), [800, 2100], 'N1 keeps E6 row');

  const removed = await call('canvas_remove_edge', { canvasPath: p, ref: read(p).edges[0].id });
  console.log(`--- canvas_remove_edge code → note ---\n${removed}\n---`);
  assert.match(removed, / — moved N1$/);
  assert.deepEqual(pick(read(p), 'N1'), [800, 1100], 'released, it packs up under the wide cell');
});

test('a bottom-to-top edge anchors nothing', async () => {
  const p = fresh('anchor-down');
  await anchorFixture(p);
  const out = await call('canvas_add_edge', { canvasPath: p, from: 'E6', to: 'E8', fromSide: 'bottom', toSide: 'top' });
  assert.equal(out.includes('moved'), false, out);
  assert.deepEqual(pick(read(p), 'E8'), [800, 1100]);
  assert.equal(read(p).edges[0].keepRow, false);
});

test('canvas_update_edge that turns an edge right → left tests keepRow again: off its row the target gets false and stays', async () => {
  const p = fresh('anchor-update');
  await anchorFixture(p);
  await call('canvas_add_edge', { canvasPath: p, from: 'E6', to: 'E8', fromSide: 'bottom', toSide: 'top' });
  const edgeId = read(p).edges[0].id;
  const out = await call('canvas_update_edge', { canvasPath: p, ref: edgeId, fromSide: 'right', toSide: 'left' });
  console.log(`--- canvas_update_edge to right/left ---\n${out}\n---`);
  assert.equal(out.includes('moved'), false, out);
  assert.deepEqual(pick(read(p), 'E8'), [800, 1100]);
  assert.equal(read(p).edges[0].keepRow, false);

  // - the same edge onto a cell on E6's row gets true
  const d = read(p);
  d.nodes = d.nodes.map(n => (n.nodeLabel === 'E8' ? { ...n, y: 1900 } : n));
  d.edges[0] = { ...d.edges[0], fromSide: 'bottom', toSide: 'top', keepRow: false };
  writeFileSync(p, JSON.stringify(d, null, 2));
  const on = await call('canvas_update_edge', { canvasPath: p, ref: edgeId, fromSide: 'right', toSide: 'left' });
  assert.equal(on.includes('moved'), false, on);
  assert.equal(read(p).edges[0].keepRow, true);
});

test('canvas_update_edge that turns a held edge downward releases the target', async () => {
  const p = fresh('anchor-release');
  await anchorFixture(p);
  const d = read(p);
  d.nodes = d.nodes.map(n => (n.nodeLabel === 'E8' ? { ...n, y: 1900 } : n));
  writeFileSync(p, JSON.stringify(d, null, 2));
  await call('canvas_add_edge', { canvasPath: p, from: 'E6', to: 'E8', fromSide: 'right', toSide: 'left' });
  assert.equal(read(p).edges[0].keepRow, true);

  const edgeId = read(p).edges[0].id;
  const out = await call('canvas_update_edge', { canvasPath: p, ref: edgeId, fromSide: 'bottom', toSide: 'top' });
  console.log(`--- canvas_update_edge to bottom/top ---\n${out}\n---`);
  assert.match(out, / — moved E8$/);
  assert.deepEqual(pick(read(p), 'E8'), [800, 1100], 'released, it packs up under the wide cell');
  assert.equal(read(p).edges[0].keepRow, false);

  // - a label-only update changes no geometry and leaves the field alone
  const plain = await call('canvas_update_edge', { canvasPath: p, ref: edgeId, label: 'then' });
  assert.equal(plain.includes('moved'), false, plain);
  assert.equal(read(p).edges[0].keepRow, false);
});

test('canvas_update_edge with a label and the sides already stored moves nothing; a hold off its row is let go on read (user, 2026-11-26)', async () => {
  const p = fresh('anchor-same-sides');
  await anchorFixture(p);
  const d = read(p);
  // - E8 sits off E6's row: the read lets the stored hold go (it would pull E8 onto E6's row)
  d.nodes = d.nodes.map(n => (n.nodeLabel === 'E8' ? { ...n, y: 1500 } : n));
  d.edges = [{ id: 'held', fromNode: 'code-6', fromSide: 'right', toNode: 'code-8', toSide: 'left', toEnd: 'arrow', keepRow: true }];
  writeFileSync(p, JSON.stringify(d, null, 2));

  const out = await call('canvas_update_edge', { canvasPath: p, ref: 'held', label: 'then', fromSide: 'right', toSide: 'left' });
  console.log(`--- canvas_update_edge label + same sides ---\n${out}\n---`);
  assert.equal(out.includes('moved'), false, out);
  assert.deepEqual(pick(read(p), 'E8'), [800, 1500]);
  assert.equal(read(p).edges[0].keepRow, false);
  assert.equal(read(p).edges[0].label, 'then');
});

test('an MCP write keeps keepRow false, lets go a true whose target is off the row, and marks an edge that has none', async () => {
  const p = fresh('keep-row-survives');
  await anchorFixture(p);
  const d = read(p);
  const id = l => d.nodes.find(n => n.nodeLabel === l).id;
  d.nodes = d.nodes.map(n => (n.nodeLabel === 'E8' ? { ...n, y: 1900 } : n));
  d.edges = [
    { id: 'on-row', fromNode: id('E6'), fromSide: 'right', toNode: id('E8'), toSide: 'left' },
    { id: 'off', fromNode: id('E4'), fromSide: 'right', toNode: id('E7'), toSide: 'left', keepRow: false },
    { id: 'held-off-row', fromNode: id('E5'), fromSide: 'right', toNode: id('E7'), toSide: 'left', keepRow: true },
  ];
  writeFileSync(p, JSON.stringify(d, null, 2));
  await call('canvas_update_edge', { canvasPath: p, ref: 'off', label: 'x' });
  assert.deepEqual(read(p).edges.map(e => [e.id, e.keepRow]), [['on-row', true], ['off', false], ['held-off-row', false]]);
});

test('canvas_read and canvas_list name a code cell\'s output, and the output\'s code cell', async () => {
  // - C1 is E1's output; C2 is only connected to E1 by an edge, the way a pinned cell is
  const p = fresh('outputs');
  writeFileSync(p, JSON.stringify({
    nodes: [
      { id: 'n-e1', type: 'code', nodeLabel: 'E1', x: 0, y: 0, width: 700, height: 300, code: '1+1', language: 'python', outputNodeId: 'n-c1' },
      { id: 'n-c1', type: 'cell', nodeLabel: 'C1', x: 800, y: 0, width: 600, height: 300, format: 'html', content: '2' },
      { id: 'n-c2', type: 'cell', nodeLabel: 'C2', x: 800, y: 400, width: 600, height: 300, format: 'html', content: 'pinned' },
    ],
    edges: [
      { id: 'q1', fromNode: 'n-e1', fromSide: 'right', toNode: 'n-c1', toSide: 'left' },
      { id: 'q2', fromNode: 'n-e1', fromSide: 'right', toNode: 'n-c2', toSide: 'left' },
    ],
  }, null, 2));
  assert.match(await call('canvas_read', { canvasPath: p, ref: 'E1' }), /^Output: C1 \(id: n-c1\)$/m);
  assert.match(await call('canvas_read', { canvasPath: p, ref: 'C1' }), /^Output of: E1 \(id: n-e1\)$/m);
  assert.doesNotMatch(await call('canvas_read', { canvasPath: p, ref: 'C2' }), /^Output/m);
  const list = await call('canvas_list', { canvasPath: p });
  assert.match(list, /^ {2}E1 .*\(output: C1\)$/m);
  assert.match(list, /^ {2}C1 .*\(output of: E1\)$/m);
  assert.doesNotMatch(list, /^ {2}C2 .*output/m);
});

test('canvas_follow resolves a vault:// portal through skena.vaults, as it does a vault:// file', async () => {
  // - the settings sit next to the canvas, so the server's walk up from the canvas finds them first
  const root = join(DIR, 'vault-follow');
  const vault = join(DIR, 'vault-notes');
  mkdirSync(join(root, '.vscode'), { recursive: true });
  writeFileSync(join(root, '.vscode', 'settings.json'), JSON.stringify({ 'skena.vaults': [{ name: 'notes', path: vault }] }));
  const p = join(root, 'follow.cvs.json');
  writeFileSync(p, JSON.stringify({
    nodes: [
      { id: 'n-p', type: 'portal', nodeLabel: 'P1', x: 0, y: 0, width: 400, height: 200, canvas: 'vault://notes/maps/sub.canvas' },
      { id: 'n-f', type: 'file', nodeLabel: 'F1', x: 500, y: 0, width: 400, height: 200, file: 'vault://notes/maps/a.md' },
      { id: 'n-u', type: 'portal', nodeLabel: 'P2', x: 0, y: 300, width: 400, height: 200, canvas: 'vault://other/sub.canvas' },
    ],
    edges: [],
  }, null, 2));
  assert.equal(await call('canvas_follow', { canvasPath: p, ref: 'P1' }), `Sub-canvas path: ${join(vault, 'maps', 'sub.canvas')}\nVault URI: vault://notes/maps/sub.canvas`);
  assert.equal(await call('canvas_follow', { canvasPath: p, ref: 'F1' }), `File path: ${join(vault, 'maps', 'a.md')}\nVault URI: vault://notes/maps/a.md`);
  assert.match(await call('canvas_follow', { canvasPath: p, ref: 'P2' }), /^Vault URI: vault:\/\/other\/sub\.canvas\n\(vault not configured/);
});

// - the size the canvas UI gives a new node of each type: NODE_SIZE (text, file, link, portal),
//   YOUTUBE_NODE for a link to a video, the pin's 480×320 (`addCellNode`) and the pasted reference's
//   400×64 strip (`insertPastedNode`); this probe cannot import them, so they are written out
const UI_SIZE = {
  text: [700, 300], file: [700, 700], link: [300, 100], youtube: [500, 320], portal: [200, 200], cell: [480, 320], noderef: [400, 64],
};

test('canvas_add_node gives each type the size the canvas UI gives it, and snaps a supplied size', async () => {
  const p = fresh('ui-sizes');
  const add = args => call('canvas_add_node', { canvasPath: p, ...args });
  await add({ type: 'text', content: 'a', x: 0, y: 0 });                                              // - N1
  await add({ type: 'file', file: '/tmp/x.md', x: 1000, y: 0 });                                      // - M1
  await add({ type: 'link', url: 'https://example.com/a', x: 2000, y: 0 });                           // - L1
  await add({ type: 'link', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', x: 3000, y: 0 });     // - L2
  await add({ type: 'portal', canvas: './sub.canvas', x: 4000, y: 0 });                               // - R1
  await add({ type: 'cell', content: 'c', x: 5000, y: 0 });                                           // - C1
  await add({ type: 'noderef', canvas: 'maps/other.canvas', label: 'N2', x: 6000, y: 0 });            // - D1
  await add({ type: 'link', url: 'https://example.com/b', x: 7000, y: 0, width: 333, height: 149 });  // - L3
  const d = read(p);
  const size = l => { const n = d.nodes.find(x => x.nodeLabel === l); return [n.width, n.height]; };
  assert.deepEqual(size('N1'), UI_SIZE.text);
  assert.deepEqual(size('M1'), UI_SIZE.file);
  assert.deepEqual(size('L1'), UI_SIZE.link);
  assert.deepEqual(size('L2'), UI_SIZE.youtube, 'a YouTube link gets room for its thumbnail, unsnapped as in the UI');
  assert.deepEqual(size('R1'), UI_SIZE.portal);
  assert.deepEqual(size('C1'), UI_SIZE.cell);
  assert.deepEqual(size('D1'), UI_SIZE.noderef);
  assert.deepEqual(size('L3'), [300, 100], 'a supplied size is snapped to the grid');
});

test('canvas_add_node refuses an unknown type, names the accepted ones, and writes nothing', async () => {
  const p = fresh('bad-type');
  const out = await call('canvas_add_node', { canvasPath: p, type: 'chat', content: 'x' });
  assert.equal(out, 'error: unknown node type "chat" — canvas_add_node makes text, code, cell, file, link, portal, noderef');
  assert.equal(existsSync(p), false, 'no file is created for a refused node');
  assert.match(await call('canvas_add_node', { canvasPath: p, type: 'knowledge' }), /makes .*noderef \(a knowledge node: canvas_add_knowledge\)$/);

  await call('canvas_add_node', { canvasPath: p, type: 'text', content: 'a', x: 0, y: 0 });
  assert.match(await call('canvas_add_node', { canvasPath: p, type: 'Text' }), /^error: unknown node type "Text"/);
  assert.equal(read(p).nodes.length, 1, 'an existing canvas keeps its nodes');
});

test('canvas_add_node makes a noderef with the fields the webview reads, its canvas relative to the workspace folder', async () => {
  const ws = join(DIR, 'ref-ws');
  mkdirSync(join(ws, '.vscode'), { recursive: true });
  mkdirSync(join(ws, 'maps'), { recursive: true });
  const p = join(ws, 'maps', 'here.cvs.json');
  const out = await call('canvas_add_node', { canvasPath: p, type: 'noderef', canvas: join(ws, 'notes', 'plan.canvas'), label: 'N3', title: 'the plan', x: 0, y: 0 });
  assert.match(out, /^Created node D1 .*\nType: noderef\n/);
  await call('canvas_add_node', { canvasPath: p, type: 'noderef', canvas: 'notes/other.canvas#E10', x: 400, y: 0 });
  await call('canvas_add_node', { canvasPath: p, type: 'noderef', canvas: '/elsewhere/far.canvas', label: 'K1', x: 800, y: 0 });

  const d = read(p);
  const ref = l => { const { type, canvas, label, title } = d.nodes.find(n => n.nodeLabel === l); return { type, canvas, label, title }; };
  assert.deepEqual(ref('D1'), { type: 'noderef', canvas: 'notes/plan.canvas', label: 'N3', title: 'the plan' }, 'an absolute path inside the workspace is stored workspace-relative, as Copy node reference writes it');
  assert.deepEqual(ref('D2'), { type: 'noderef', canvas: 'notes/other.canvas', label: 'E10', title: undefined }, 'a whole reference is split into canvas and label');
  assert.deepEqual(ref('D3'), { type: 'noderef', canvas: '/elsewhere/far.canvas', label: 'K1', title: undefined }, 'outside the workspace the path stays absolute');
  assert.match(await call('canvas_list', { canvasPath: p }), /^ {2}D1 +noderef +→ notes\/plan\.canvas#N3 "the plan"/m);
  assert.match(await call('canvas_read', { canvasPath: p, ref: 'D1' }), /\nReference: notes\/plan\.canvas#N3\nTitle: the plan\n/);

  const refused = 'error: a noderef needs canvas (a path ending in .canvas) and label (the target node\'s label, e.g. N3, or a section\'s label, e.g. S3), or canvas as path.canvas#N3';
  assert.equal(await call('canvas_add_node', { canvasPath: p, type: 'noderef', canvas: 'notes/plan.canvas', label: 'n3' }), refused);
  assert.equal(await call('canvas_add_node', { canvasPath: p, type: 'noderef', canvas: 'notes/plan.md', label: 'N3' }), refused);
  assert.equal(await call('canvas_add_node', { canvasPath: p, type: 'noderef', canvas: 'notes/plan.canvas' }), refused);
  assert.equal(read(p).nodes.length, 3, 'a refused noderef writes nothing');
});

test('canvas_add_node makes a noderef to a section, in both forms, and canvas_list / canvas_read say it names a section', async () => {
  const ws = join(DIR, 'secref-ws');
  mkdirSync(join(ws, '.vscode'), { recursive: true });
  const p = join(ws, 'here.cvs.json');
  await call('canvas_add_node', { canvasPath: p, type: 'noderef', canvas: 'notes/plan.canvas', label: 'S3', title: 'Lesson 3', x: 0, y: 0 });
  await call('canvas_add_node', { canvasPath: p, type: 'noderef', canvas: join(ws, 'notes', 'plan.canvas#S12'), x: 400, y: 0 });

  const d = read(p);
  const ref = l => { const { type, canvas, label, title } = d.nodes.find(n => n.nodeLabel === l); return { type, canvas, label, title }; };
  assert.deepEqual(ref('D1'), { type: 'noderef', canvas: 'notes/plan.canvas', label: 'S3', title: 'Lesson 3' });
  assert.deepEqual(ref('D2'), { type: 'noderef', canvas: 'notes/plan.canvas', label: 'S12', title: undefined }, 'a whole absolute reference is split and made workspace-relative');
  const list = await call('canvas_list', { canvasPath: p });
  assert.match(list, /^ {2}D1 +noderef +→ notes\/plan\.canvas#S3 \(section\) "Lesson 3"/m);
  assert.match(list, /^ {2}D2 +noderef +→ notes\/plan\.canvas#S12 \(section\) 🤖 {2}\[ai\]$/m);
  assert.match(await call('canvas_read', { canvasPath: p, ref: 'D1' }), /\nReference: notes\/plan\.canvas#S3 \(section\)\nTitle: Lesson 3\n/);
});

test('canvas_add_node refuses a group and writes nothing', async () => {
  const p = fresh('group');
  await call('canvas_add_node', { canvasPath: p, type: 'text', content: 'a', x: 0, y: 0 });
  const out = await call('canvas_add_node', { canvasPath: p, type: 'group', label: 'Data', x: 0, y: 0, width: 1000, height: 800 });
  assert.equal(out, 'error: unknown node type "group" — canvas_add_node makes text, code, cell, file, link, portal, noderef (the canvas does not show groups; a section holds a set of nodes: canvas_add_section)');
  assert.equal(read(p).nodes.length, 1);
});

test('a group already in the file is kept as it is through a write, in no section, and listed as not shown', async () => {
  const p = fresh('group-kept');
  // - written by hand, as another JSON Canvas editor leaves it: no nodeLabel
  const group = { id: 'g1', type: 'group', label: 'Data', color: '4', x: 0, y: 0, width: 1700, height: 1000 };
  const text = (id, label, x, y) => ({ id, type: 'text', text: label, nodeLabel: label, x, y, width: 700, height: 300 });
  writeFileSync(p, JSON.stringify({
    nodes: [group, text('a', 'N1', 100, 100), text('b', 'N2', 100, 500)],
    edges: [],
    metadata: { sections: [{ id: 's1', y: 0, createdAt: 0 }] },
  }, null, 2));
  const out = await call('canvas_add_node', { canvasPath: p, after: 'N1', content: 'x' });
  assert.match(out, /^Created node N3 /);
  const d = read(p);
  assert.deepEqual(d.nodes.find(n => n.id === 'g1'), group, 'not moved, not resized, not labelled');
  assert.deepEqual([pick(d, 'N1'), pick(d, 'N3'), pick(d, 'N2')], [[100, 100], [100, 500], [100, 900]], 'laid out as if the group were not there');
  const list = await call('canvas_list', { canvasPath: p });
  assert.match(list, /^ {2}g1 +group \(not shown\) +"Data"$/m);
  assert.match(list, /nodes=3$/m, 'the section counts N1, N2, N3 and not the group');
  assert.match(await call('canvas_read', { canvasPath: p, ref: 'g1' }), /\nType: group \(not shown\)\n/);
});

// - the environment of an agent that starts the server from the workspace .mcp.json: no list from the
//   AI companion, and no Jupyter variables unless a test sets them
const bareEnv = extra => {
  const env = { ...process.env, SKENA_RUN_IPC: '', SKENA_MOSAIC_DEFAULT: '0', ...extra };
  for (const k of ['SKENA_JUPYTER_KERNELS', 'JUPYTER_SERVER_URL', 'JUPYTER_API_TOKEN']) if (!(k in extra)) delete env[k];
  return env;
};
const TOKEN = 'tok-never-in-replies';
const hub = name => ({ name, hubUrl: 'http://127.0.0.1:59997/user/q', token: TOKEN });
const NOWHERE = join(DIR, 'no-settings');
mkdirSync(NOWHERE, { recursive: true });

// - a workspace folder with the given settings files (raw text, so comments can be in them)
const workspace = (name, files) => {
  const ws = join(DIR, name);
  mkdirSync(join(ws, '.vscode'), { recursive: true });
  mkdirSync(join(ws, 'deep', 'er'), { recursive: true });
  for (const [f, text] of Object.entries(files)) writeFileSync(join(ws, '.vscode', f), text);
  return ws;
};

test('kernel servers: settings.local.json wins over settings.json, found by walking up from the canvas', async () => {
  const ws = workspace('k-local', {
    // - a URL with // in a string, a comment and a trailing comma: the settings reader must read all three
    'settings.local.json': `{\n  // personal\n  "skena.jupyter.kernels": [${JSON.stringify(hub('local-hub'))},],\n}`,
    'settings.json': JSON.stringify({ 'skena.jupyter.kernels': [hub('shared-hub')] }),
  });
  const s = await startServer(NOWHERE, bareEnv({}));
  try {
    const p = join(ws, 'deep', 'er', 'k.cvs.json');
    await s.call('canvas_add_node', { canvasPath: p, type: 'code', content: 'x = 1', x: 0, y: 0 });
    assert.match(await s.call('canvas_add_kernel', { canvasPath: p, server: 'local-hub', start: false }), /^Added kernel k-[a-z0-9]+ \(kernel\) on local-hub, live id \(not started\)$/);
    const out = await s.call('canvas_add_kernel', { canvasPath: p, server: 'shared-hub', start: false });
    assert.equal(out, `error: unknown server shared-hub — known: local-hub (from ${join(ws, '.vscode', 'settings.local.json')})`);
    assert.equal(out.includes(TOKEN), false);
  } finally { s.stop(); }
});

test('kernel servers: settings.json is read when settings.local.json has no list', async () => {
  const ws = workspace('k-shared', {
    'settings.local.json': JSON.stringify({ 'skena.jupyter.kernels': [], 'skena.vaults': [] }),
    'settings.json': JSON.stringify({ 'skena.jupyter.kernels': [hub('shared-hub')] }),
  });
  const s = await startServer(NOWHERE, bareEnv({}));
  try {
    const p = join(ws, 'k.cvs.json');
    await s.call('canvas_add_node', { canvasPath: p, type: 'code', content: 'x = 1', x: 0, y: 0 });
    assert.match(await s.call('canvas_add_kernel', { canvasPath: p, server: 'shared-hub', start: false }), /^Added kernel .* on shared-hub,/);
  } finally { s.stop(); }
});

test('kernel servers: the working directory\'s settings are read when the canvas has none above it', async () => {
  const ws = workspace('k-cwd', { 'settings.json': JSON.stringify({ 'skena.jupyter.kernels': [hub('cwd-hub')] }) });
  const s = await startServer(ws, bareEnv({}));
  try {
    const p = join(NOWHERE, 'cwd.cvs.json');
    await s.call('canvas_add_node', { canvasPath: p, type: 'code', content: 'x = 1', x: 0, y: 0 });
    assert.match(await s.call('canvas_add_kernel', { canvasPath: p, server: 'cwd-hub', start: false }), /^Added kernel .* on cwd-hub,/);
  } finally { s.stop(); }
});

test('kernel servers: JUPYTER_SERVER_URL + JUPYTER_API_TOKEN make a server named default when no settings list one', async () => {
  const ws = workspace('k-env', { 'settings.json': JSON.stringify({ 'skena.vaults': [] }) });
  const s = await startServer(NOWHERE, bareEnv({ JUPYTER_SERVER_URL: 'http://127.0.0.1:59996/user/q', JUPYTER_API_TOKEN: TOKEN }));
  try {
    const p = join(ws, 'k.cvs.json');
    await s.call('canvas_add_node', { canvasPath: p, type: 'code', content: 'x = 1', x: 0, y: 0 });
    assert.match(await s.call('canvas_add_kernel', { canvasPath: p, server: 'default', start: false }), /^Added kernel .* on default,/);
    const out = await s.call('canvas_add_kernel', { canvasPath: p, server: 'hub', start: false });
    assert.equal(out, 'error: unknown server hub — known: default (from JUPYTER_SERVER_URL + JUPYTER_API_TOKEN)');
  } finally { s.stop(); }
});

test('kernel servers: the list from the AI companion wins, and an empty one falls through to the settings', async () => {
  const ws = workspace('k-harness', { 'settings.json': JSON.stringify({ 'skena.jupyter.kernels': [hub('shared-hub')] }) });
  const p = join(ws, 'k.cvs.json');
  // - the main server was given SERVERS ('probe')
  await call('canvas_add_node', { canvasPath: p, type: 'code', content: 'x = 1', x: 0, y: 0 });
  assert.equal(await call('canvas_add_kernel', { canvasPath: p, server: 'shared-hub', start: false }), 'error: unknown server shared-hub — known: probe (from SKENA_JUPYTER_KERNELS)');

  const s = await startServer(NOWHERE, bareEnv({ SKENA_JUPYTER_KERNELS: '[]' }));
  try {
    assert.match(await s.call('canvas_add_kernel', { canvasPath: p, server: 'shared-hub', start: false }), /^Added kernel .* on shared-hub,/);
  } finally { s.stop(); }
});

test('kernel servers: with none found, canvas_run_cell and canvas_add_kernel say every place they looked', async () => {
  const ws = workspace('k-none', { 'settings.json': '{ "skena.vaults": [] }' });
  const s = await startServer(NOWHERE, bareEnv({}));
  try {
    const p = join(ws, 'k.cvs.json');
    await s.call('canvas_add_node', { canvasPath: p, type: 'code', content: 'x = 1', x: 0, y: 0 });
    // - a kernel record on a server this process cannot find, live id set: the run must stop before any request
    const d = read(p);
    d.metadata.kernels = [{ id: 'k-1', server: 'hub', kernelId: 'abc', displayName: 'k', colorIndex: 0 }];
    d.metadata.sections[0].kernelId = 'k-1';
    writeFileSync(p, JSON.stringify(d, null, 2));

    const looked = [
      'SKENA_JUPYTER_KERNELS (not set)',
      `${join(ws, '.vscode', 'settings.local.json')} (missing)`,
      `${join(ws, '.vscode', 'settings.json')} (no skena.jupyter.kernels)`,
    ].join('; ');
    const run = await s.call('canvas_run_cell', { canvasPath: p, cellRef: 'E1' });
    console.log(`--- canvas_run_cell with no servers ---\n${run}\n---`);
    assert.ok(run.startsWith(`error: unknown server hub — no Jupyter servers configured; looked in: ${looked}; `), run);
    assert.ok(run.endsWith('JUPYTER_SERVER_URL and JUPYTER_API_TOKEN (not set)'), run);
    const add = await s.call('canvas_add_kernel', { canvasPath: p, server: 'hub', start: false });
    assert.ok(add.startsWith(`error: unknown server hub — no Jupyter servers configured; looked in: ${looked}`), add);
  } finally { s.stop(); }
});

test('skena.mosaic.default: a canvas the server creates starts on the mosaic unless the setting or SKENA_MOSAIC_DEFAULT turns it off', async () => {
  const flags = p => { const m = JSON.parse(readFileSync(p, 'utf-8')).metadata ?? {}; return [m.layout ?? null, m.sectionSpacing ?? null]; };
  const env = bareEnv({});
  delete env.SKENA_MOSAIC_DEFAULT;
  const on = await startServer(NOWHERE, env);
  try {
    const a = join(NOWHERE, 'mosaic-on.cvs.json');
    await on.call('canvas_create', { canvasPath: a });
    assert.deepEqual(flags(a), ['mosaic', 'mosaic']);
    // - created by its first node: on the mosaic too, so the node gets a mosaic size
    const b = join(NOWHERE, 'mosaic-first-node.cvs.json');
    await on.call('canvas_add_node', { canvasPath: b, type: 'text', content: 'x' });
    assert.deepEqual(flags(b), ['mosaic', 'mosaic']);
    // - the workspace setting off
    const ws = workspace('mosaic-off', { 'settings.json': '{ "skena.mosaic.default": false }' });
    const c = join(ws, 'deep', 'er', 'plain.cvs.json');
    await on.call('canvas_create', { canvasPath: c });
    assert.deepEqual(flags(c), [null, null]);
  } finally { on.stop(); }
  const off = await startServer(NOWHERE, bareEnv({ SKENA_MOSAIC_DEFAULT: '0' }));
  try {
    const d = join(NOWHERE, 'mosaic-env-off.cvs.json');
    await off.call('canvas_create', { canvasPath: d });
    assert.deepEqual(flags(d), [null, null]);
  } finally { off.stop(); }
});

test('every node an agent makes is tagged ai, after the tags it was given, once', async () => {
  const p = fresh('ai-tag');
  await call('canvas_add_node', { canvasPath: p, type: 'text', content: 'a', x: 0, y: 0 });                        // - N1
  await call('canvas_add_node', { canvasPath: p, type: 'text', content: 'b', x: 0, y: 600, tags: ['x'] });         // - N2
  await call('canvas_add_node', { canvasPath: p, type: 'text', content: 'c', x: 0, y: 1200, tags: ['ai', 'x'] });  // - N3
  await codeAt(p, 1600, 0);   // - E1
  await call('canvas_pin_output', { canvasPath: p, sourceRef: 'E1', content: 'out', tags: ['y'] });
  await call('canvas_add_knowledge', { canvasPath: p, ...HIT, x: 4000, y: 0 });
  const tags = Object.fromEntries(read(p).nodes.map(n => [n.nodeLabel, n.tags]));
  assert.deepEqual(tags, { N1: ['ai'], N2: ['x', 'ai'], N3: ['ai', 'x'], E1: ['ai'], C1: ['y', 'ai'], W1: ['ai'] });
});
