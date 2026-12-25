import { randomFrom, pixel } from '../../core/arcade.js';

export type Kind = 'board' | 'gold' | 'ally';
export interface Target { slot: number; kind: Kind; born: number; life: number; phase: number }
export interface Impact { x: number; y: number; at: number; points: number; bull: boolean; ally: boolean }
export const ROUND = 30000;
export const wave = (elapsed: number) => Math.min(3, 1 + Math.floor(elapsed / 10000));
export const multiplier = (combo: number) => Math.min(5, 1 + Math.floor(combo / 4));
export const rank = (score: number) => score >= 24000 ? 'S' : score >= 14000 ? 'A' : score >= 8000 ? 'B' : score >= 3000 ? 'C' : 'D';

export function pose(t: Target, elapsed: number, w: number, h: number) {
  const age = elapsed - t.born, left = t.life - age;
  const cols = w > h ? 3 : 2, rows = 6 / cols;
  const lane = (w - 64) / cols, height = (h - 104) / rows;
  const row = Math.floor(t.slot / cols), col = t.slot % cols;
  const radius = Math.round(Math.min(23, height * 0.32, lane * 0.21));
  const angle = t.phase + age * (0.0016 + wave(t.born) * 0.0006);
  const x = 32 + lane * (col + 0.5) + Math.sin(angle) * lane * 0.22;
  const y = 55 + height * (row + 0.5) + Math.sin(angle * 1.4) * 5 + Math.max(0, 1 - age / 160) ** 2 * 22;
  const hanging = t.kind === 'gold' && row === 0;
  const anchor = 32 + lane * (col + 0.5);
  const rise = hanging ? 9 * Math.sin(angle) ** 2 : 0;
  return { x: Math.round(x), y: Math.round(y - rise), r: radius, left, hanging, anchor };
}

export class Round {
  readonly replay: number[] = [];
  private readonly random: () => number;
  constructor(readonly seed = 1) { this.random = randomFrom(seed); }

  score = 0;
  combo = 0;
  longest = 0;
  expiredAt = -Infinity;
  bulls = 0;
  shots = 0;
  hits = 0;
  targets: Target[] = [];
  impacts: Impact[] = [];
  private next = [0, 780, 300, 1000, 100, 550];
  private lastShot = -Infinity;
  private spawned = 0;

  advance(ms: number): void {
    this.impacts = this.impacts.filter(i => ms - i.at < 580);
    if (ms < 0 || ms >= ROUND) return;
    for (;;) {
      const due = Math.min(...this.next, ...this.targets.map(t => t.born + t.life));
      if (due > ms) return;
      this.spawn(due);
    }
  }

  private spawn(ms: number) {
    const level = wave(ms);
    for (let i = this.targets.length - 1; i >= 0; i--) {
      const t = this.targets[i]!;
      if (ms < t.born + t.life) continue;
      if (t.kind !== 'ally' && this.combo) { this.combo = 0; this.expiredAt = ms; }
      this.targets.splice(i, 1);
      this.next[t.slot] = ms + 320;
    }
    for (let slot = 0; slot < 6; slot++) {
      if (ms < this.next[slot]!) continue;
      const n = ++this.spawned;
      const kind = n % 6 === 0 && !this.targets.some(t => t.kind === 'ally') ? 'ally' : n % 4 === 0 ? 'gold' : 'board';
      const life = (kind === 'gold' ? 2400 : 3600) - 480 * (level - 1);
      this.targets.push({ slot, kind, born: ms, life, phase: this.random() * Math.PI * 2 });
      this.next[slot] = Infinity;
    }
  }

  throwAt(x: number, y: number, ms: number, w: number, h: number): Impact | null {
    if (ms < 0 || ms >= ROUND || ms - this.lastShot < 145) return null;
    this.advance(ms);
    x = pixel(x, w);
    y = pixel(y, h);
    this.replay.push(ms + (w < h ? 32768 : 0), x, y);
    this.lastShot = ms;
    this.shots++;
    let bull = false, ally = false, points = 0;
    for (const t of this.targets) {
      const p = pose(t, ms, w, h), dist = Math.hypot(p.x - x, p.y - y);
      if (p.left <= 0 || dist > p.r + 1) continue;
      ally = t.kind === 'ally';
      if (ally) points = -250;
      else {
        this.hits++;
        this.longest = Math.max(this.longest, ++this.combo);
        bull = dist <= p.r * 0.35;
        if (bull) this.bulls++;
        points = (bull ? 150 : 75) * (t.kind === 'gold' ? 2 : 1) * multiplier(this.combo);
      }
      this.targets.splice(this.targets.indexOf(t), 1);
      this.next[t.slot] = ms + 1100 - 165 * wave(ms) + Math.floor(this.random() * 450);
      break;
    }
    if (points <= 0) this.combo = 0;
    this.score = Math.max(0, this.score + points);
    const impact = { x, y, at: ms, points, bull, ally };
    this.impacts.push(impact);
    return impact;
  }
}
