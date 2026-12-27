export const DURATION = 30000;
export const wave = (ms: number) => ms < 10000 ? 1 : ms < 20000 ? 2 : 3;
export const grade = (score: number) => score >= 19000 ? 'S' : score >= 15000 ? 'A' : score >= 10000 ? 'B' : score >= 5000 ? 'C' : 'D';

const patterns = ['L.R.L.R.', 'L.L.R.R.', 'L.R.LR.R', 'R.L.RL.L', 'LRL.RLR.', 'L.RRLR.L'];
const chart = [0, 1, 0, 1, 0, 2, 3, 2, 3, 2, 4, 5, 4, 5, 4]
  .flatMap((p, bar) => [...patterns[p]].map((symbol, i) => ({
    lane: 'LR'.indexOf(symbol), at: bar * 2000 + i * 250,
  }))).filter(n => n.lane >= 0 && n.at >= 1000 && n.at <= 29500);

export class Round {
  score = 0;
  perfect = 0;
  good = 0;
  misses = 0;
  chain = 0;
  longest = 0;
  replay: number[] = [];
  notes: typeof chart;

  constructor(readonly seed = 0) {
    this.notes = chart.map(n => ({ ...n, lane: n.lane ^ ((seed >>> Math.floor(n.at / 2000)) & 1) }));
  }
  feedback = [0, 1].map(() => ({ at: -Infinity, label: '' }));

  private miss(lane: number, ms: number) {
    this.chain = 0;
    this.misses++;
    this.feedback[lane] = { at: ms, label: 'MISS' };
  }

  advance(ms: number) {
    while (this.notes.length && this.notes[0].at < ms - 150) this.miss(this.notes.shift()!.lane, ms);
  }

  hit(lane: number, ms: number) {
    this.advance(ms);
    if (this.replay.length <= 512) this.replay.push(ms * 2 + lane);
    const i = this.notes.findIndex(n => n.lane === lane && Math.abs(ms - n.at) <= 150);
    if (i < 0) {
      this.miss(lane, ms);
      this.score = Math.max(0, this.score - 100);
      return false;
    }
    const error = ms - this.notes.splice(i, 1)[0].at;
    const precise = Math.abs(error) <= 70;
    if (precise) this.perfect++;
    else this.good++;
    this.longest = Math.max(this.longest, ++this.chain);
    this.score += (precise ? 200 : 100) + Math.min(this.chain - 1, 10) * 10;
    this.feedback[lane] = { at: ms, label: precise ? 'PERFECT' : error < 0 ? 'EARLY' : 'LATE' };
    return true;
  }
}
