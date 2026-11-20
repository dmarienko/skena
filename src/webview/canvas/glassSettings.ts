import type { LookingGlassConfig } from '../../shared/types';
import { GLASS_DEFAULTS, type GlassOptions } from './glassLayout';

/** - skena.lookingGlass.*, as the host last sent them, kept in range; read when the looking glass opens */
let current: GlassOptions = GLASS_DEFAULTS;

const within = (v: unknown, lo: number, hi: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;

export function glassSettings(): GlassOptions {
  return current;
}

export function setGlassSettings(c: LookingGlassConfig): void {
  current = {
    band:  within(c.band, 0.05, 0.4, GLASS_DEFAULTS.band),
    start: within(c.startScale, 0.02, 1, GLASS_DEFAULTS.start),
    minPx: within(c.minMarker, 2, 60, GLASS_DEFAULTS.minPx),
  };
}
