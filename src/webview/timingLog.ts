/**
 * A timing log for finding slowness on the user's own machine (skena.debug.timingLog, off by default).
 * While on, it records each spatial-navigation step (h/j/k/l with no modifier): the time from the key to
 * the second frame after the focus moved, the zoom level, whether a node picture was being made when the
 * key came, and the main-thread tasks over 50 ms in between; and each node picture made. Lines go to the
 * host every 2 s, which appends them to a file under its temp folder.
 */

type Post = (m: { type: 'timingLog'; lines: string[] }) => void;

let on = false;
let post: Post | null = null;
let lines: string[] = [];
let timer: ReturnType<typeof setInterval> | null = null;
let longTasks: { start: number; ms: number }[] = [];
let observer: PerformanceObserver | null = null;
// - a node picture is being made (nodePictures.ts says so)
let pictureBusy = false;

const NAV_KEYS = new Set(['h', 'j', 'k', 'l']);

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
  const level = document.documentElement.getAttribute('data-skena-zoom-level');
  let moved = -1;
  const tick = () => {
    const now = performance.now();
    if (moved < 0 && selectedId() !== before) moved = now - t0;
    if (moved >= 0) {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const done = performance.now();
        const long = longTasks.filter(t => t.start + t.ms >= t0 && t.start <= done).map(t => Math.round(t.ms));
        timingNote(`nav ${e.key} level=${level} pictureBusyAtKey=${busy} focusMoved=${Math.round(moved)}ms drawn=${Math.round(done - t0)}ms longTasks=[${long.join(',')}]`);
      }));
      return;
    }
    if (now - t0 > 5000) { timingNote(`nav ${e.key} level=${level} no focus change in 5 s`); return; }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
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
    timer = setInterval(() => {
      if (lines.length && post) { post({ type: 'timingLog', lines }); lines = []; }
    }, 2000);
    timingNote(`timing log on; devicePixelRatio=${window.devicePixelRatio}; ${navigator.userAgent}`);
  } else {
    window.removeEventListener('keydown', onKey, { capture: true });
    observer?.disconnect();
    observer = null;
    if (timer) clearInterval(timer);
    timer = null;
    lines = [];
  }
}
