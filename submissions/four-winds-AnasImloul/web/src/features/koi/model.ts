import { randomFrom } from '../../core/arcade.js';

export const DURATION = 30000;
export const wave = (ms: number) => ms < 10000 ? 1 : ms < 20000 ? 2 : 3;
export const grade = (score: number) => score >= 14500 ? 'S' : score >= 11000 ? 'A' : score >= 7000 ? 'B' : score >= 3500 ? 'C' : 'D';
export const spacing = (width: number) => Math.round(width / 7);
export const laneX = (width: number, lane: number) => width / 2 + (lane - 2) * spacing(width);
export function distance(ms: number) {
  return ms / 2000 + Math.max(0, ms - 10000) / 8000 + Math.max(0, ms - 20000) / 8000;
}

function course(seed: number) {
  const random = randomFrom(seed);
  const rows = [];
  let pearl = 2;
  for (let at = 1500; at < DURATION - 250; at += [850, 680, 510][wave(at) - 1]) {
    const level = wave(at);
    const lanes = [0, 1, 2, 3, 4].filter(i => i !== pearl && Math.abs(i - pearl) <= (level === 1 ? 1 : 2));
    pearl = lanes[Math.floor(random() * lanes.length)];
    const free = [0, 1, 2, 3, 4].filter(i => i !== pearl);
    const rocks = [];
    while (rocks.length < level) rocks.push(free.splice(Math.floor(random() * free.length), 1)[0]);
    rows.push({ at, pearl, rocks, gold: rows.length % 5 === 4 });
  }
  return rows;
}

export class Round {
  readonly replay: number[] = [];
  readonly course: ReturnType<typeof course>;
  readonly rows: ReturnType<typeof course>;
  constructor(readonly seed = 1) {
    this.course = course(seed);
    this.rows = this.course.slice();
  }

  private position = 220;
  get lane() { return this.position / 110; }
  target = 2;
  score = 0;
  pearls = 0;
  gold = 0;
  crashes = 0;
  longest = 0;
  chain = 0;
  feedback = { at: -Infinity, points: 0, lane: 2 };
  private last = 0;

  steer(lane: number) {
    const target = Math.max(0, Math.min(4, lane));
    if (target === this.target) return;
    if (this.replay.length <= 640) this.replay.push(this.last, target);
    this.target = target;
  }

  private move(ms: number) {
    const step = ms - this.last;
    this.position += Math.max(-step, Math.min(step, this.target * 110 - this.position));
    this.last = ms;
  }

  advance(ms: number) {
    if (ms <= this.last) return;
    while (this.rows.length && this.rows[0].at <= ms) {
      const row = this.rows.shift()!;
      this.move(row.at);
      const lane = Math.round(this.lane);
      let points = 0;
      if (lane === row.pearl) {
        this.pearls++;
        if (row.gold) this.gold++;
        this.longest = Math.max(this.longest, ++this.chain);
        points = (row.gold ? 300 : 100) * Math.min(5, 1 + Math.floor((this.chain - 1) / 3));
      } else {
        this.chain = 0;
        if (row.rocks.includes(lane)) {
          this.crashes++;
          points = -250;
        }
      }
      this.feedback = { at: row.at, points, lane };
      this.score = Math.max(0, this.score + points);
    }
    this.move(ms);
  }
}
