/**
 * Skena settings helpers.
 *
 * Reading strategy (in priority order):
 *   1. `.vscode/settings.local.json` in the workspace folder — personal overrides,
 *      not committed to git (vault paths, personal preferences).
 *   2. `.vscode/settings.json` in the workspace folder — committed project config.
 *   3. VS Code's getConfiguration() API — user-level settings, machine defaults.
 *
 * We read the JSON files directly rather than relying solely on
 * vscode.workspace.getConfiguration because extensionKind:"workspace" combined
 * with certain VS Code trust / scope restrictions can cause workspace-level
 * values to be silently ignored by the configuration API.
 *
 * Merge rules:
 *   • If a key is present in settings.local.json it completely replaces the
 *     value from settings.json (arrays are replaced, not merged).
 *   • Keys absent from the local file fall through to settings.json, then
 *     to VS Code's configuration API.
 */

import * as vscode from 'vscode';
import * as fs     from 'fs/promises';
import * as path   from 'path';
import { CodeConfig, LookingGlassConfig, MarkdownConfig, VaultConfig, VimConfig } from '../shared/types';
import type { MarkdownFonts } from '../shared/markdownFonts';
import type { KnowledgeServerConfig } from '../shared/knowledge/types';
import type { SettingsRead } from './jupyter/config';
import { parseSettingsJson } from './settingsJson';
import { readSettingsSync, workspaceDirAbove } from './settingsFiles';

// ─── file reader ──────────────────────────────────────────────────────────────

/** Read a settings JSON file; returns null if missing or unparseable. */
async function readJson(filePath: string): Promise<Record<string, unknown> | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    return parseSettingsJson(raw);
  } catch {
    return null;
  }
}

/** The `.vscode` folder of the first workspace folder; null without a workspace. */
function workspaceVscodeDir(): string | null {
  const wsFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  return wsFolder ? path.join(wsFolder, '.vscode') : null;
}

/**
 * The `settings.local.json` files the kernel lookup reads, synchronously: it runs while a canvas
 * panel is being set up and when the AI companion writes its MCP config, neither of which awaits.
 * That of the nearest folder above the canvas that has a .vscode directory comes first, as the MCP
 * server reads it, then the first workspace folder's, the file the readers below use. A missing or
 * broken file says why instead of throwing.
 */
export function readLocalSettingsSync(canvasPath?: string): SettingsRead[] {
  const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const dirs = [canvasPath ? workspaceDirAbove(path.dirname(canvasPath)) : null, ws ? path.resolve(ws) : null]
    .filter((d, i, all): d is string => d !== null && all.indexOf(d) === i);
  if (!dirs.length) return [{ file: '.vscode/settings.local.json', problem: 'no workspace folder' }];
  return dirs.map(d => readSettingsSync(path.join(d, '.vscode', 'settings.local.json')));
}

/**
 * Read workspace settings from disk, merging local overrides on top.
 * Returns [localSettings, baseSettings] — either may be null if missing.
 */
async function readWorkspaceSettings(): Promise<[
  local: Record<string, unknown> | null,
  base:  Record<string, unknown> | null,
]> {
  const vscodeDir = workspaceVscodeDir();
  if (!vscodeDir) return [null, null];

  const [local, base] = await Promise.all([
    readJson(path.join(vscodeDir, 'settings.local.json')),
    readJson(path.join(vscodeDir, 'settings.json')),
  ]);
  return [local, base];
}

// ─── typed accessors ──────────────────────────────────────────────────────────

/**
 * Return the effective `skena.vaults` list.
 * Priority: settings.local.json → settings.json → VS Code user config.
 */
export async function getVaults(): Promise<VaultConfig[]> {
  const [local, base] = await readWorkspaceSettings();

  if (Array.isArray(local?.['skena.vaults'])) {
    return local!['skena.vaults'] as VaultConfig[];
  }
  if (Array.isArray(base?.['skena.vaults'])) {
    return base!['skena.vaults'] as VaultConfig[];
  }

  // - fall back to VS Code user-level config (e.g. set in ~/.config/Code/User/settings.json)
  return vscode.workspace.getConfiguration('skena').get<VaultConfig[]>('vaults') ?? [];
}

/**
 * Return the effective `skena.vaultDirectories` list.
 * Priority: settings.local.json → settings.json → VS Code user config.
 */
export async function getVaultDirectories(): Promise<string[]> {
  const [local, base] = await readWorkspaceSettings();

  if (Array.isArray(local?.['skena.vaultDirectories'])) {
    return local!['skena.vaultDirectories'] as string[];
  }
  if (Array.isArray(base?.['skena.vaultDirectories'])) {
    return base!['skena.vaultDirectories'] as string[];
  }

  return vscode.workspace.getConfiguration('skena').get<string[]>('vaultDirectories') ?? ['.'];
}

/**
 * Return the effective `skena.knowledge.servers` list.
 * Priority: settings.local.json → settings.json → VS Code user config.
 */
export async function getKnowledgeServers(): Promise<KnowledgeServerConfig[]> {
  const [local, base] = await readWorkspaceSettings();

  if (Array.isArray(local?.['skena.knowledge.servers'])) {
    return local!['skena.knowledge.servers'] as KnowledgeServerConfig[];
  }
  if (Array.isArray(base?.['skena.knowledge.servers'])) {
    return base!['skena.knowledge.servers'] as KnowledgeServerConfig[];
  }

  return vscode.workspace.getConfiguration('skena').get<KnowledgeServerConfig[]>('knowledge.servers') ?? [];
}

/**
 * Return the effective `skena.knowledge.refreshAfterHours`.
 * Priority: settings.local.json → settings.json → VS Code user config; 24 if unset or not a number.
 */
export async function getKnowledgeRefreshAfterHours(): Promise<number> {
  const [local, base] = await readWorkspaceSettings();

  const v = local?.['skena.knowledge.refreshAfterHours']
    ?? base?.['skena.knowledge.refreshAfterHours']
    ?? vscode.workspace.getConfiguration('skena').get<number>('knowledge.refreshAfterHours');

  return typeof v === 'number' && v >= 0 ? v : 24;
}

/** - skena.vim.* for the webview: the jump-label leader key and the label characters, as set */
export function getVimConfig(): VimConfig {
  const cfg = vscode.workspace.getConfiguration('skena.vim');
  return {
    leader:     cfg.get<string>('leader') ?? ';',
    jumpLabels: cfg.get<string>('jumpLabels') ?? 'asdfghjklqwertyuiopzxcvbnm',
  };
}

/** - skena.lookingGlass.* for the webview, as set (glassSettings.ts keeps them in range) */
export function getLookingGlassConfig(): LookingGlassConfig {
  const cfg = vscode.workspace.getConfiguration('skena.lookingGlass');
  return {
    reach:      cfg.get<number>('reach') ?? 600,
    focusScale: cfg.get<number>('focusScale') ?? 1.8,
    nextScale:  cfg.get<number>('nextScale') ?? 1.5,
    focusColor: cfg.get<string>('focusColor') ?? '#00a048',
    editColor:  cfg.get<string>('editColor') ?? '#ffb02e',
  };
}

/** - skena.code.* for the webview: the code cells' theme, as set */
export function getCodeConfig(): CodeConfig {
  return { theme: vscode.workspace.getConfiguration('skena.code').get<string>('theme') ?? 'ayu-dark' };
}

/** - the markdown settings for the webview: VS Code's markdown preview font and styles, and skena's own */
export function getMarkdownConfig(): MarkdownConfig {
  const skena = vscode.workspace.getConfiguration('skena');
  const preview = vscode.workspace.getConfiguration('markdown.preview');
  return {
    fontFamily:         preview.get<string>('fontFamily'),
    fontSize:           preview.get<number>('fontSize'),
    lineHeight:         preview.get<number>('lineHeight'),
    styles:             vscode.workspace.getConfiguration('markdown').get<string[]>('styles') ?? [],
    notebookShowSource: skena.get<{ showSourceCells?: boolean }>('notebook')?.showSourceCells ?? false,
    theme:              skena.get<'vscode' | 'factors'>('markdownTheme') ?? 'vscode',
    maxWidth:           skena.get<number>('markdownMaxWidth') ?? 0,
    fonts:              getMarkdownFonts(),
  };
}

/** - the factors theme's fonts, as set (markdownFonts.ts turns them into CSS) */
export function getMarkdownFonts(): MarkdownFonts {
  const skena = vscode.workspace.getConfiguration('skena');
  return { text: skena.get<string>('markdownFontFamily'), code: skena.get<string>('markdownCodeFontFamily'), size: skena.get<number>('markdownFontSize') };
}

/** - skena.mosaic.default: a new canvas starts with the mosaic layout */
export function mosaicDefaultOn(): boolean {
  return vscode.workspace.getConfiguration('skena.mosaic').get<boolean>('default') ?? true;
}
