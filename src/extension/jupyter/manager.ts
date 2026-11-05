import * as vscode from 'vscode';
import { pickCanvasKernelServers, type KernelLookup, type KernelServerConfig } from './config';
import { readLocalSettingsSync } from '../settings';
import { listKernels, startKernel, executeCell, completeCode, inspectCode, restartKernel, shutdownKernel, interruptKernel, kernelState, evaluateExpressions, type LiveKernel } from './client';
import type { CollectedOutput, CompleteResult, InspectResult } from './protocol';
import type { KernelStatusEntry } from '../../shared/types';

// - read fresh on each call; the order of the sources is pickCanvasKernelServers'. `canvasPath` puts
//   the settings.local.json nearest above the canvas first.
export function loadKernelServers(canvasPath?: string): KernelLookup {
  const setting = vscode.workspace.getConfiguration('skena').get<unknown>('jupyter.kernels');
  return pickCanvasKernelServers(setting, readLocalSettingsSync(canvasPath), process.env);
}

export class KernelManager {
  private lookup:  KernelLookup;
  private timer:   ReturnType<typeof setInterval> | null = null;
  // - kernel ids currently running a cell, so the LED blinks the right kernel
  private running = new Set<string>();

  constructor(private readonly canvasPath: string, private readonly push: (kernels: KernelStatusEntry[]) => void) {
    this.lookup = loadKernelServers(canvasPath);
  }

  reloadConfig(): void { this.lookup = loadKernelServers(this.canvasPath); }

  serverByName(name: string): KernelServerConfig | undefined {
    return this.lookup.servers.find(s => s.name === name);
  }

  allServers(): KernelServerConfig[] { return this.lookup.servers; }

  /** Every place the last lookup tried and what was missing there; never a token. */
  looked(): string[] { return this.lookup.looked; }

  startPolling(): void {
    if (this.timer) return;
    const tick = () => void this.poll();
    tick();
    this.timer = setInterval(tick, 2000);
  }

  stopPolling(): void {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  private async poll(): Promise<void> {
    const entries: KernelStatusEntry[] = [];
    for (const s of this.lookup.servers) {
      try {
        const kernels = await listKernels(s);
        for (const k of kernels) entries.push({ server: s.name, kernelId: k.id, state: this.ledFor(k), connections: k.connections });
      } catch { /* - server unreachable: report nothing for it (nodes go grey) */ }
    }
    this.push(entries);
  }

  private ledFor(k: LiveKernel): KernelStatusEntry['state'] {
    if (k.state === 'dead') return 'dead';
    if (this.running.has(k.id) || k.state === 'busy') return 'busy';
    return 'idle';
  }

  async ensureKernel(server: KernelServerConfig, kernelId?: string, spec?: string): Promise<string> {
    if (kernelId) return kernelId;
    const k = await startKernel(server, spec);   // - spec undefined → startKernel defaults to 'python3'
    return k.id;
  }

  async restart(server: KernelServerConfig, kernelId: string): Promise<void> {
    await restartKernel(server, kernelId);
    void this.poll();
  }

  async shutdown(server: KernelServerConfig, kernelId: string): Promise<void> {
    await shutdownKernel(server, kernelId);
    this.running.delete(kernelId);
    void this.poll();
  }

  async interrupt(server: KernelServerConfig, kernelId: string): Promise<void> {
    await interruptKernel(server, kernelId);
  }

  async complete(
    server: KernelServerConfig,
    kernelId: string,
    code: string,
    cursorPos: number,
    ids: { msgId: string; session: string; date: string },
  ): Promise<CompleteResult> {
    return completeCode(server, kernelId, code, cursorPos, ids);
  }

  async inspect(
    server: KernelServerConfig,
    kernelId: string,
    code: string,
    cursorPos: number,
    ids: { msgId: string; session: string; date: string },
  ): Promise<InspectResult> {
    return inspectCode(server, kernelId, code, cursorPos, ids);
  }

  /** - running and running nothing: no cell of this window runs on it and the server says idle */
  async isIdle(server: KernelServerConfig, kernelId: string): Promise<boolean> {
    if (this.running.has(kernelId)) return false;
    try {
      return (await kernelState(server, kernelId)) === 'idle';
    } catch {
      return false;
    }
  }

  async evaluate(
    server: KernelServerConfig,
    kernelId: string,
    expressions: Record<string, string>,
    ids: { msgId: string; session: string; date: string },
    timeoutMs: number,
  ): Promise<Record<string, unknown> | null> {
    return evaluateExpressions(server, kernelId, expressions, ids, timeoutMs);
  }

  async run(
    server: KernelServerConfig,
    kernelId: string,
    code: string,
    ids: { msgId: string; session: string; date: string },
    onDelta?: (o: CollectedOutput) => void,
    timing?: { open?: number; first?: number },
  ): Promise<CollectedOutput> {
    this.running.add(kernelId);
    void this.poll();
    try {
      return await executeCell(server, kernelId, code, ids, onDelta, timing);
    } finally {
      this.running.delete(kernelId);
      void this.poll();
    }
  }
}
