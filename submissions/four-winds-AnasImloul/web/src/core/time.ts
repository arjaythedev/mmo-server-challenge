/** One server tick. */
export const TICK_MS = 50;

/** Milliseconds as m:ss, rounding up. */
export const mmss = (ms: number): string => { const s = Math.ceil(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/** How long a swing shows after you attack, before the server's flags catch up; also the basic attack's least cooldown. */
export const SWING_MS = 400;
