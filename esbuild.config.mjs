/**
 * esbuild config for Skena VS Code extension.
 *
 * Three separate bundles:
 *   1. extension   — Node.js CJS, runs in VS Code extension host
 *   2. webview     — ESM browser bundle, runs in VS Code webview sandbox
 *   3. mcp-server  — standalone Node.js CJS script, deployed to .vscode/skena-mcp.js
 *
 * Usage:
 *   node esbuild.config.mjs          # single build
 *   node esbuild.config.mjs --watch  # watch mode
 */

import * as esbuild from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { buildExportAssets } from './scripts/build-export-assets.mjs';
const require = createRequire(import.meta.url);

// - copy plotly.js dist asset (lazy-loaded by the webview via <script>, NOT bundled)
function copyPlotlyAsset() {
  mkdirSync('dist', { recursive: true });
  copyFileSync(require.resolve('plotly.js-dist-min/plotly.min.js'), 'dist/plotly.min.js');
}

const watch      = process.argv.includes('--watch');
const production = process.argv.includes('--production');

const baseOptions = {
  bundle:    true,
  minify:    production,
  sourcemap: !production,
  logLevel:  'info',
};

/** @type {esbuild.BuildOptions} */
const extensionConfig = {
  ...baseOptions,
  entryPoints: ['src/extension/extension.ts'],
  outfile:     'dist/extension.js',
  // - Node.js CJS bundle for the VS Code extension host
  platform: 'node',
  format:   'cjs',
  target:   'node20',
  // - jsonc-parser's `main` is a UMD build whose inner require("./impl/format") esbuild leaves
  //   dynamic, so the extension host cannot resolve it at runtime; bundle its ESM build instead
  alias: { 'jsonc-parser': 'jsonc-parser/lib/esm/main.js' },
  external: [
    // - VS Code API is provided by the host at runtime — never bundle it
    'vscode',
    // - native Typst compiler ships a platform .node binary esbuild can't bundle;
    // - require it at runtime from node_modules (reachable via markdown-html → typst.ts)
    '@myriaddreamin/typst-ts-node-compiler',
    '@myriaddreamin/typst-ts-node-compiler-*',
  ],
};

/** @type {esbuild.BuildOptions} */
const webviewConfig = {
  ...baseOptions,
  entryPoints: ['src/webview/index.tsx'],
  outfile:     'dist/webview.js',
  // - Browser bundle for the React webview
  platform: 'browser',
  format:   'iife',
  target:   ['es2020', 'chrome108'],
  define: {
    'process.env.NODE_ENV': production ? '"production"' : '"development"',
  },
  loader: {
    // - inline fonts as data URIs: Monaco codicon (.ttf) + KaTeX math fonts (.woff2/.woff)
    '.ttf':   'dataurl',
    '.woff2': 'dataurl',
    '.woff':  'dataurl',
    // - the pages a block palette item adds (assets/whiteboard.html), as a string
    '.html':  'text',
  },
  alias: {
    // - monaco-vim imports without the .js extension; alias to the real path
    'monaco-editor/esm/vs/editor/editor.api': 'monaco-editor/esm/vs/editor/editor.api.js',
  },
};

// - .mcp.json runs .vscode/skena-mcp.js, not dist/: copy the bundle there after every build so the
//   MCP a Claude session talks to is the build it was packaged with (it was a May copy until 2026-09-09)
const deployMcpServer = {
  name: 'deploy-mcp-server',
  setup(build) {
    build.onEnd(result => {
      if (result.errors.length) return;
      copyFileSync('dist/mcp-server.js', '.vscode/skena-mcp.js');
    });
  },
};

/** @type {esbuild.BuildOptions} */
const mcpServerConfig = {
  ...baseOptions,
  entryPoints: ['src/extension/mcp/server.ts'],
  outfile:     'dist/mcp-server.js',
  // - standalone Node.js CJS script — no VS Code, no external deps
  platform: 'node',
  format:   'cjs',
  target:   'node20',
  external: [],  // - bundle everything; only Node built-ins are external
  // - the settings reader uses jsonc-parser: its ESM build, for the reason given on extensionConfig
  alias:    { 'jsonc-parser': 'jsonc-parser/lib/esm/main.js' },
  banner:   { js: '#!/usr/bin/env node' },
  plugins:  [...(baseOptions.plugins ?? []), deployMcpServer],
};

if (watch) {
  const [extCtx, webCtx, mcpCtx] = await Promise.all([
    esbuild.context(extensionConfig),
    esbuild.context(webviewConfig),
    esbuild.context(mcpServerConfig),
  ]);
  await Promise.all([extCtx.watch(), webCtx.watch(), mcpCtx.watch()]);
  copyPlotlyAsset();
  // - written once; a stylesheet edited while watching reaches the export after the next build
  buildExportAssets('.', 'dist/export-assets');
  console.log('Watching for changes...');
} else {
  await Promise.all([
    esbuild.build(extensionConfig),
    esbuild.build(webviewConfig),
    esbuild.build(mcpServerConfig),
  ]);
  copyPlotlyAsset();
  buildExportAssets('.', 'dist/export-assets');
}
