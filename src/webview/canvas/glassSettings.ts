import type { LookingGlassConfig } from '../../shared/types';
import { FISHEYE_DEFAULTS } from './glassLayout';

/** - skena.lookingGlass.*, as the host last sent them, kept in range; read when the looking glass opens and draws */
export interface GlassSettings { reach: number; focusScale: number; nextScale: number; focusColor: string; editColor: string }

const DEFAULTS: GlassSettings = { reach: FISHEYE_DEFAULTS.ring, focusScale: FISHEYE_DEFAULTS.focusBoost, nextScale: FISHEYE_DEFAULTS.nextBoost, focusColor: '#00a048', editColor: '#ffb02e' };
let current: GlassSettings = DEFAULTS;

const within = (v: unknown, lo: number, hi: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;

export function glassSettings(): GlassSettings {
  return current;
}

export function setGlassSettings(c: LookingGlassConfig): void {
  current = {
    reach:      within(c.reach, 100, 4000, DEFAULTS.reach),
    focusScale: within(c.focusScale, 1, 3, DEFAULTS.focusScale),
    nextScale:  within(c.nextScale, 1, 3, DEFAULTS.nextScale),
    focusColor: typeof c.focusColor === 'string' && c.focusColor.trim() ? c.focusColor.trim() : DEFAULTS.focusColor,
    editColor:  typeof c.editColor === 'string' && c.editColor.trim() ? c.editColor.trim() : DEFAULTS.editColor,
  };
  // - the canvas's focus frame (FocusFrame.tsx) takes the same colour
  document.documentElement.style.setProperty('--skena-focus-color', current.focusColor);
  document.documentElement.style.setProperty('--skena-edit-color', current.editColor);
}
