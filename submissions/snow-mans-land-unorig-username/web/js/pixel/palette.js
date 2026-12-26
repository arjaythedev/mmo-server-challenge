// Pixel-art colours: ink, snow tones, and light/dark ramps derived from the team colours of record (TEAMS in ui.js).
import { TEAMS } from '../ui.js';

export const INK = '#12202b';
export const SNOW = ['#f4f8fb', '#e2ebf2', '#c8d6e2'];

// f < 1 scales each channel toward black, f > 1 blends toward white (2 is white); always a valid '#rrggbb'
export const shade = (hex, f) => '#' + [1, 3, 5].map((i) => {
  const c = parseInt(hex.slice(i, i + 2), 16);
  const v = f < 1 ? c * Math.max(0, f) : c + (255 - c) * Math.min(1, f - 1);
  return Math.round(v).toString(16).padStart(2, '0');
}).join('');

const RAMPS = TEAMS.map(({ color }) => ({ dark: shade(color, 0.6), base: color, light: shade(color, 1.4) }));
export const teamRamp = (team) => RAMPS[team];
