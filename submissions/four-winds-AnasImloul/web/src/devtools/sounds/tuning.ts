// The numbers the board tunes on a sound, and the JSON it gives back: the loaded sfx.json with the tuned values,
// leaving out a default the file never stated.

import type { SfxJson, SfxSound } from '../../audio/sfx.js';

export type Tuned = 'vol' | 'jitter' | 'gap';

export interface Knob { type: 'range' | 'number'; min: number; max: number; step: number; fallback: number }

export const KNOBS: Record<Tuned, Knob> = {
  vol: { type: 'range', min: 0, max: 1, step: 0.01, fallback: 0.5 },
  jitter: { type: 'range', min: 0, max: 0.3, step: 0.01, fallback: 0 },
  gap: { type: 'number', min: 0, max: 2000, step: 10, fallback: 40 },
};

export const valueOf = (s: SfxSound, key: Tuned): number => s[key] ?? KNOBS[key].fallback;

export function dump(json: SfxJson, meta: Record<string, SfxSound>, start: Record<string, SfxSound>): string {
  const out: Record<string, Partial<SfxSound>> = {};
  for (const [name, m] of Object.entries(meta)) {
    out[name] = Object.fromEntries(Object.entries(m).filter(([k, v]) => v !== undefined
      && !(k === 'jitter' && v === 0 && start[name]?.jitter === undefined)
      && !(k === 'gap' && v === 40 && start[name]?.gap === undefined)));
  }
  return `${JSON.stringify({ ...json, sounds: out }, null, 1)}\n`;
}
