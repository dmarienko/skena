// - run from a folder with playwright-core installed and a harness page harness-csp.html that loads skena's dist/webview.js with an acquireVsCodeApi stub (see scripts/lens/lens.py)
// - the whole canvas as skena draws it, at one zoom, in tiles stitched later: each tile a fresh load at a
//   viewport that puts the next part of the canvas in the pane. Overlays (chat, block strip, controls) hidden.
//   usage: node rendercanvas.cjs <canvas> <outdir> <zoom> <tileW> <tileH>
const { chromium } = require('playwright-core');
const fs = require('fs');
const [file, outDir, zoomS, twS, thS] = process.argv.slice(2);
const zoom = +zoomS, TW = +twS, TH = +thS;
const canvas = JSON.parse(fs.readFileSync(file, 'utf-8'));
const HIDE = '.cc-root, .skena-block-palette, .react-flow__controls, .react-flow__minimap, .react-flow__attribution { display: none !important; }';
(async () => {
  const b = await chromium.launch();
  const page = await b.newPage({ viewport: { width: TW, height: TH } });
  const load = async (x, y) => {
    await page.goto('file://' + __dirname + '/harness-csp.html');
    await page.addStyleTag({ content: HIDE });
    await page.evaluate(() => window.postMessage({ type: 'nodePicturesConfig', on: false }, '*'));
    await page.evaluate(() => window.postMessage({ type: 'markdownConfig', config: { theme: 'factors', styles: [], fonts: { text: 'Inter, sans-serif', code: '"JetBrains Mono", monospace', size: 14 } } }, '*'));
    await page.evaluate(([c, x, y, zoom]) => window.postMessage({ type: 'canvasLoaded', canvas: { ...c, viewport: { x, y, zoom } }, canvasPath: '/tmp/skena-harness/render.canvas', version: 1 }, '*'), [canvas, x, y, zoom]);
    await page.waitForTimeout(14000);
    // - nothing selected: no focus ring in the picture. A click on empty canvas clears the selection.
    const at = await page.evaluate(() => {
      for (let y = 20; y < innerHeight - 20; y += 37) for (let x = 80; x < innerWidth - 20; x += 37) {
        const e = document.elementFromPoint(x, y);
        if (e && e.classList.contains('react-flow__pane')) return { x, y };
      }
      return null;
    });
    if (at) { await page.mouse.click(at.x, at.y); await page.waitForTimeout(600); }
    await page.mouse.move(2, 2);
  };
  // - the pane's place in the window, and the drawn extent of the canvas (display coordinates)
  await load(0, 0);
  const geo = await page.evaluate(() => {
    const pane = document.querySelector('.react-flow').getBoundingClientRect();
    let right = 0, bottom = 0;
    for (const n of document.querySelectorAll('.react-flow__node')) {
      const m = /translate\(([-\d.]+)px, ?([-\d.]+)px\)/.exec(n.style.transform);
      if (!m || n.style.visibility === 'hidden' || n.offsetParent === null) continue;
      right = Math.max(right, +m[1] + n.offsetWidth); bottom = Math.max(bottom, +m[2] + n.offsetHeight);
    }
    return { left: pane.left, top: pane.top, width: pane.width, height: pane.height, right, bottom, transform: document.querySelector('.react-flow__viewport').style.transform };
  });
  const PW = Math.floor(geo.width), PH = Math.floor(geo.height);
  const cols = Math.ceil(geo.right * zoom / PW), rows = Math.ceil((geo.bottom * zoom + 40) / PH);
  console.log(`pane ${PW}x${PH} at ${geo.left},${geo.top}; canvas drawn to ${geo.right} x ${geo.bottom}; ${cols} x ${rows} tiles; first transform ${geo.transform}`);
  const tiles = [];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    if (i || j) await load(-i * PW, -j * PH);
    const t = await page.evaluate(() => document.querySelector('.react-flow__viewport').style.transform);
    const f = `${outDir}/tile-${j}-${i}.png`;
    await page.screenshot({ path: f, clip: { x: geo.left, y: geo.top, width: PW, height: PH } });
    tiles.push({ i, j, file: f, transform: t });
    console.log(`tile ${j},${i}: ${t}`);
  }
  fs.writeFileSync(`${outDir}/tiles.json`, JSON.stringify({ zoom, tileW: PW, tileH: PH, cols, rows, drawnRight: geo.right, drawnBottom: geo.bottom, tiles }, null, 1));
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
