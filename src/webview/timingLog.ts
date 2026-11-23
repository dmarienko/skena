/**
 * A timing log for finding slowness on the user's own machine (skena.debug.timingLog, off by default).
 * While on, it records each spatial-navigation step (h/j/k/l with no modifier): the time from the key to
 * the second frame after the focus moved, the zoom level, whether a node picture was being made when the
 * key came, and the main-thread tasks over 50 ms in between; each node picture made; and every 5 s how
 * busy the page is: the animations running and on what, the long-task time, how long an idle callback
 * waited and how late 0 ms timers fired. Lines go to the host every 2 s, which appends them to a file
 * under its temp folder.
 */

type Post = (m: { type: 'timingLog'; lines: string[] }) => void;

let on = false;
let post: Post | null = null;
let lines: string[] = [];
let timer: ReturnType<typeof setInterval> | null = null;
let restTimer: ReturnType<typeof setInterval> | null = null;
let lagTimer: ReturnType<typeof setInterval> | null = null;
let lags: number[] = [];
let idleWait: { ms: number; timedOut: boolean } | null = null;
let windowStart = 0;
let longTasks: { start: number; ms: number }[] = [];
let observer: PerformanceObserver | null = null;
let frameObserver: PerformanceObserver | null = null;
// - long animation frames (Chromium's LoAF): where a slow frame's time went, script by script and in rendering
interface SlowFrame { start: number; ms: number; render: number; style: number; scripts: string }
let slowFrames: SlowFrame[] = [];
// - a node picture is being made (nodePictures.ts says so)
let pictureBusy = false;

const NAV_KEYS = new Set(['h', 'j', 'k', 'l']);

// - points in the current step, by name, as CanvasView reaches them (performance.now())
const marks = new Map<string, number>();
/** - mark a point of the step being timed: printed in its nav line as +ms from the key */
export function timingMark(name: string): void {
  if (on && !marks.has(name)) marks.set(name, performance.now());
}

/** - whether the timing log is on (skena.debug.timingLog, always in a development host): measure only then */
export function timingOn(): boolean {
  return on;
}

export function timingNote(line: string): void {
  if (on) lines.push(`${new Date().toISOString()} ${line}`);
}

export function timingPictureBusy(busy: boolean): void {
  pictureBusy = busy;
}

function selectedId(): string | null {
  return document.querySelector('.react-flow__node.selected')?.getAttribute('data-id') ?? null;
}

function onKey(e: KeyboardEvent): void {
  if (!NAV_KEYS.has(e.key) || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  const active = document.activeElement;
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active?.closest('.monaco-editor')) return;
  const t0 = performance.now(), before = selectedId(), busy = pictureBusy;
  marks.clear();
  const level = document.documentElement.getAttribute('data-skena-zoom-level');
  let moved = -1;
  const tick = () => {
    const now = performance.now();
    if (moved < 0 && selectedId() !== before) moved = now - t0;
    if (moved >= 0) {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const done = performance.now();
        // - each long task as its length @ its start from the key: one at about +0 is the key's own handling
        const long = longTasks.filter(t => t.start + t.ms >= t0 && t.start <= done).map(t => `${Math.round(t.ms)}@${Math.round(t.start - t0)}`);
        const at = [...marks].map(([k, v]) => `${k}=+${Math.round(v - t0)}`).join(' ');
        // - each slow frame of the step: its length @ start, then render = style and layout and paint (from
        //   renderStart to its end), style = style and layout alone, and the scripts that ran in it
        const frames = slowFrames.filter(f => f.start + f.ms >= t0 && f.start <= done)
          .map(f => `${Math.round(f.ms)}@${Math.round(f.start - t0)}(render ${Math.round(f.render)} style ${Math.round(f.style)}${f.scripts ? ` scripts ${f.scripts}` : ''})`);
        timingNote(`nav ${e.key} from=${before} to=${selectedId()} level=${level} pictureBusyAtKey=${busy} focusMoved=${Math.round(moved)}ms drawn=${Math.round(done - t0)}ms marks: ${at} longTasks=[${long.join(',')}] frames=[${frames.join('; ')}]`);
      }));
      return;
    }
    if (now - t0 > 5000) { timingNote(`nav ${e.key} level=${level} no focus change in 5 s`); return; }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function describe(a: Animation): string {
  const t = (a.effect as KeyframeEffect | null)?.target;
  const name = (a as CSSAnimation).animationName ?? (a as CSSTransition).transitionProperty ?? a.id ?? 'animation';
  const where = t instanceof Element ? `${t.tagName.toLowerCase()}.${Array.from(t.classList).slice(0, 2).join('.')}` : '?';
  return `${name}@${where}`;
}

// - one idle callback per window: how long it waited, and whether it ran only at its timeout
function askIdle(): void {
  const t0 = performance.now();
  const ric = (window as unknown as { requestIdleCallback?: (cb: (d: { didTimeout: boolean }) => void, o?: { timeout: number }) => number }).requestIdleCallback;
  ric?.(d => { idleWait = { ms: Math.round(performance.now() - t0), timedOut: d.didTimeout }; }, { timeout: 4000 });
}

function restRecord(): void {
  const now = performance.now();
  const running = document.getAnimations().filter(a => a.playState === 'running');
  const names = new Map<string, number>();
  for (const a of running) names.set(describe(a), (names.get(describe(a)) ?? 0) + 1);
  const busy = longTasks.filter(t => t.start >= windowStart).reduce((sum, t) => sum + t.ms, 0);
  const lagMax = lags.length ? Math.max(...lags) : 0;
  const lagMean = lags.length ? lags.reduce((a, b) => a + b, 0) / lags.length : 0;
  const top = [...names.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, n]) => `${k}x${n}`).join(' ');
  timingNote(`rest ${Math.round((now - windowStart) / 1000)}s: animations=${running.length} [${top}] longTaskMs=${Math.round(busy)} idleWait=${idleWait ? `${idleWait.ms}ms${idleWait.timedOut ? ' (timed out)' : ''}` : 'none yet'} timer0Lag mean=${lagMean.toFixed(1)}ms max=${Math.round(lagMax)}ms`);
  lags = [];
  idleWait = null;
  windowStart = now;
  askIdle();
}

export function setTimingLog(enabled: boolean, send: Post): void {
  post = send;
  if (enabled === on) return;
  on = enabled;
  if (on) {
    window.addEventListener('keydown', onKey, { capture: true });
    try {
      observer = new PerformanceObserver(list => {
        for (const e of list.getEntries()) longTasks.push({ start: e.startTime, ms: e.duration });
        if (longTasks.length > 500) longTasks = longTasks.slice(-250);
      });
      observer.observe({ type: 'longtask', buffered: true });
    } catch { observer = null; }
    try {
      frameObserver = new PerformanceObserver(list => {
        for (const e of list.getEntries() as unknown as {
          startTime: number; duration: number; renderStart: number; styleAndLayoutStart: number;
          scripts: { duration: number; invoker: string; sourceFunctionName: string; sourceURL: string; sourceCharPosition: number }[];
        }[]) {
          const end = e.startTime + e.duration;
          const scripts = [...e.scripts].sort((a, b) => b.duration - a.duration).slice(0, 3)
            .map(s => `${Math.round(s.duration)}ms ${s.invoker}${s.sourceFunctionName ? ` ${s.sourceFunctionName}` : ''}@${s.sourceCharPosition}`).join(', ');
          slowFrames.push({ start: e.startTime, ms: e.duration, render: e.renderStart ? end - e.renderStart : 0, style: e.styleAndLayoutStart ? end - e.styleAndLayoutStart : 0, scripts });
        }
        if (slowFrames.length > 300) slowFrames = slowFrames.slice(-150);
      });
      frameObserver.observe({ type: 'long-animation-frame', buffered: true } as PerformanceObserverInit);
    } catch { frameObserver = null; }
    timer = setInterval(() => {
      if (lines.length && post) { post({ type: 'timingLog', lines }); lines = []; }
    }, 2000);
    // - how late a 0 ms timer fires, sampled 4 times a second
    lagTimer = setInterval(() => { const t0 = performance.now(); setTimeout(() => lags.push(performance.now() - t0), 0); }, 250);
    windowStart = performance.now();
    askIdle();
    restTimer = setInterval(restRecord, 5000);
    timingNote(`timing log on; devicePixelRatio=${window.devicePixelRatio}; pictures=${document.documentElement.hasAttribute('data-skena-pictures')}; ${navigator.userAgent}`);
  } else {
    window.removeEventListener('keydown', onKey, { capture: true });
    observer?.disconnect();
    frameObserver?.disconnect();
    observer = null;
    if (timer) clearInterval(timer);
    if (restTimer) clearInterval(restTimer);
    if (lagTimer) clearInterval(lagTimer);
    timer = restTimer = lagTimer = null;
    lines = [];
  }
}
