import type { LookingGlassConfig } from '../../shared/types';
import { FISHEYE_DEFAULTS } from './glassLayout';

/** - skena.lookingGlass.*, as the host last sent them, kept in range; read when the looking glass opens and draws */
export interface GlassSettings { reach: number; focusScale: number; focusColor: string }

const DEFAULTS: GlassSettings = { reach: FISHEYE_DEFAULTS.ring, focusScale: FISHEYE_DEFAULTS.focusBoost, focusColor: '#00a048' };
let current: GlassSettings = DEFAULTS;

const within = (v: unknown, lo: number, hi: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;

export function glassSettings(): GlassSettings {
  return current;
}

export function setGlassSettings(c: LookingGlassConfig): void {
  current = {
    reach:      within(c.reach, 100, 4000, DEFAULTS.reach),
    focusScale: within(c.focusScale, 1, 2, DEFAULTS.focusScale),
    focusColor: typeof c.focusColor === 'string' && c.focusColor.trim() ? c.focusColor.trim() : DEFAULTS.focusColor,
  };
  // - the canvas's focus frame (FocusFrame.tsx) takes the same colour
  document.documentElement.style.setProperty('--skena-focus-color', current.focusColor);
}
