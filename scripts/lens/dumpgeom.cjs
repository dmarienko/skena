// - run from a folder with playwright-core installed and a harness page harness-csp.html that loads skena's dist/webview.js with an acquireVsCodeApi stub (see scripts/lens/lens.py)
// - the drawn rectangle (display canvas coordinates), type and label of every visible node, and the edges
//   between visible nodes, as skena lays the canvas out (folded sections closed)
const { chromium } = require('playwright-core');
const fs = require('fs');
const [file, out] = process.argv.slice(2);
const canvas = JSON.parse(fs.readFileSync(file, 'utf-8'));
(async () => {
  const b = await chromium.launch();
  const page = await b.newPage({ viewport: { width: 1600, height: 1000 } });
  await page.goto('file://' + __dirname + '/harness-csp.html');
  await page.evaluate(() => window.postMessage({ type: 'nodePicturesConfig', on: false }, '*'));
  await page.evaluate(c => window.postMessage({ type: 'canvasLoaded', canvas: { ...c, viewport: { x: 0, y: 0, zoom: 0.5 } }, canvasPath: '/tmp/skena-harness/geom.canvas', version: 1 }, '*'), canvas);
  await page.waitForTimeout(12000);
  const nodes = await page.evaluate(() => Array.from(document.querySelectorAll('.react-flow__node')).flatMap(n => {
    const m = /translate\(([-\d.]+)px, ?([-\d.]+)px\)/.exec(n.style.transform);
    if (!m || n.offsetParent === null || getComputedStyle(n).visibility === 'hidden') return [];
    const type = (Array.from(n.classList).find(c => c.startsWith('react-flow__node-')) || '').replace('react-flow__node-', '');
    return [{ id: n.getAttribute('data-id'), type, x: +m[1], y: +m[2], w: n.offsetWidth, h: n.offsetHeight }];
  }));
  const label = new Map(canvas.nodes.map(n => [n.id, n.nodeLabel ?? '']));
  const color = new Map(canvas.nodes.map(n => [n.id, n.color ?? '']));
  nodes.forEach(n => { n.label = label.get(n.id) ?? ''; n.color = color.get(n.id) ?? ''; });
  const shown = new Set(nodes.map(n => n.id));
  const edges = canvas.edges.filter(e => shown.has(e.fromNode) && shown.has(e.toNode)).map(e => ({ from: e.fromNode, to: e.toNode, fromSide: e.fromSide, toSide: e.toSide }));
  fs.writeFileSync(out, JSON.stringify({ nodes, edges }, null, 0));
  console.log(`${nodes.length} visible nodes, ${edges.length} edges between them -> ${out}`);
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
