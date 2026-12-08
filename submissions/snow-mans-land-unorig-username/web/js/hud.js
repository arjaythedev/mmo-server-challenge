// HUD: team bars, round clock, Fresh Tracks and rank, frost points, player count, event ticker, round board,
// minimap, truce and winner banners. The clock and banners are pure functions of the tick and GAME_HELLO's values.
import { TEAMS } from './ui.js';
import { TIER_NAMES } from './throws.js';

const TRUCE = 200, WINNER_TICKS = 160; // rules: last 200 ticks of a round; the winner banner stays 8 s

// Mirrors game/rounds.rs: round 0 is the warm-up (ticks 0..off-1), then round 1 + (tick - off) / len.
export const roundOf = (tick, len, off) => (tick < off ? 0 : 1 + Math.floor((tick - off) / len));
export function clock(tick, len, off) {
  const into = tick < off ? tick + len - off : (tick - off) % len;
  return { round: roundOf(tick, len, off), left: len - into, truce: into >= len - TRUCE };
}
export const winnerOf = (team) => team.reduce((best, v, i) => (v > team[best] ? i : best), 0); // ties: lowest team
// scoresByRound: round -> the latest team scores seen in it (frozen during the truce). null when no banner applies.
export function banner(tick, len, off, scoresByRound) {
  const c = clock(tick, len, off), r = c.round;
  if (c.truce && scoresByRound.has(r)) return { kind: 'truce', team: winnerOf(scoresByRound.get(r)) };
  if (r >= 1 && tick - (off + len * (r - 1)) < WINNER_TICKS && scoresByRound.has(r - 1)) {
    const s = scoresByRound.get(r - 1), top = Math.max(...s);
    if (top > 0 && s.filter((v) => v === top).length === 1) return { kind: 'winner', team: winnerOf(s) }; // no banner for 0-0-0-0 or a tie
  }
  return null;
}
export const fmtClock = (ticks) => { const s = Math.max(0, Math.ceil(ticks / 20)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const short = (i) => TEAMS[i & 3].name.replace(/^(Team|The) /, '');

export class Hud {
  // names(id) -> player name or ''.
  constructor(names) {
    this.names = names;
    this.len = 6000; this.off = 600;
    this.scoresByRound = new Map();
    this.shown = [0, 0, 0, 0]; // animated bar values
    this.reset();
    this.frost = 0; this.board = []; this.ticker = [];
  }
  reset() { this.team = [0, 0, 0, 0]; this.players = [0, 0, 0, 0]; this.fresh = 0; this.rank = 0; }
  hello(m) { this.len = m.roundLen; this.off = m.roundOffset; }
  onScores(m, time) {
    this.team = m.territory; this.players = m.players; this.fresh = m.points; this.rank = m.rank;
    this.scoresByRound.set(roundOf(m.tick, this.len, this.off), m.territory);
    for (const e of m.events) {
      const text = e.kind === 7 ? `${TEAMS[e.team & 3].name} claimed the Supply Drop!`
        : `${this.names(e.id) || 'Someone'} (${short(e.team)}) triggered ${(TIER_NAMES[e.kind - 1] || 'a throw').toUpperCase()}!`;
      this.ticker.push({ text, team: e.team & 3, at: time });
    }
    this.ticker = this.ticker.slice(-4);
  }
  onBoard(m) { this.board = m.rows; }
  onResult(m) { this.frost = m.balance; }
  // overlay: g, view {w, h, sx, sy}, ctx2 {tick, time, paint (canvas), self, next}
  draw(g, v, o) {
    const u = Math.max(0.8, v.h / 1080), tick = o.tick, c = clock(tick, this.len, this.off);
    const font = (px, w = 600) => { g.font = `${w} ${Math.round(px * u)}px system-ui, sans-serif`; };
    const text = (s, x, y, color = '#12202b', align = 'left') => { g.fillStyle = color; g.textAlign = align; g.fillText(s, x, y); };
    const plate = (x, y, w, h) => { g.fillStyle = 'rgba(255,255,255,0.78)'; g.fillRect(x, y, w, h); };
    const m = 16 * u;
    // team bars (animated) and clock, top left
    const bw = 230 * u, max = Math.max(1, ...this.team);
    plate(m, m, bw + 20 * u, 118 * u);
    TEAMS.forEach((t, i) => {
      this.shown[i] += (this.team[i] - this.shown[i]) * 0.1;
      const y = m + 10 * u + i * 22 * u;
      g.fillStyle = t.color; g.fillRect(m + 10 * u, y, Math.max(2, (this.shown[i] / max) * bw * 0.8), 15 * u);
      font(12); text(`${Math.round(this.shown[i])}  ${short(i)}`, m + 14 * u, y + 12 * u, '#12202b');
    });
    font(18, 700); text(`${c.round === 0 ? 'Warm-up' : 'Round ' + c.round}  ${fmtClock(c.left)}`, m + 10 * u, m + 112 * u);
    // personal stats, top right
    const rx = v.w - m - 200 * u;
    plate(rx, m, 200 * u, 108 * u);
    font(15, 700); text(`Fresh Tracks ${this.fresh}`, rx + 10 * u, m + 24 * u);
    font(13); text(`Rank ${this.rank || '-'}`, rx + 10 * u, m + 44 * u);
    text(`Frost points ${this.frost}`, rx + 10 * u, m + 62 * u, '#46606f');
    text(`${this.players.reduce((a, b) => a + b, 0)} players`, rx + 10 * u, m + 80 * u, '#46606f');
    // round board
    if (this.board.length) {
      plate(rx, m + 116 * u, 200 * u, (14 + this.board.length * 16) * u);
      font(12);
      this.board.forEach((r, i) => text(`${i + 1}. ${r.name}  ${r.fresh}`, rx + 10 * u, m + 134 * u + i * 16 * u, TEAMS[r.team & 3].color));
    }
    // event ticker, bottom left
    this.ticker = this.ticker.filter((e) => o.time - e.at < 9000);
    font(14, 700);
    this.ticker.forEach((e, i) => text(e.text, m, v.h - m - (this.ticker.length - 1 - i) * 20 * u, TEAMS[e.team].color));
    // minimap: the paint canvas, enlarged for the territory reveal during the truce
    const ms = c.truce ? Math.min(v.w, v.h) * 0.6 : 150 * u, mx = c.truce ? (v.w - ms) / 2 : v.w - m - ms, my = c.truce ? (v.h - ms) / 2 : v.h - m - ms;
    g.fillStyle = '#eef4f8'; g.fillRect(mx, my, ms, ms);
    g.drawImage(o.paint, mx, my, ms, ms);
    g.strokeStyle = '#12202b'; g.lineWidth = 2; g.strokeRect(mx, my, ms, ms);
    const mark = (x, y, col, r) => { g.fillStyle = col; g.beginPath(); g.arc(mx + (x / 10000) * ms, my + (y / 10000) * ms, r * u, 0, 7); g.fill(); };
    if (o.next) mark(o.next.x, o.next.y, '#7a8fa0', 5);
    if (o.self) mark(o.self.x, o.self.y, '#12202b', 4);
    // banners
    const b = banner(tick, this.len, this.off, this.scoresByRound);
    if (b || c.truce) {
      font(40, 800); text(b?.kind === 'winner' ? `${TEAMS[b.team].name} holds Snow Man's Land` : 'Christmas Truce', v.w / 2, v.h * 0.16, b ? TEAMS[b.team].color : '#12202b', 'center');
      if (b?.kind === 'truce') { font(18); text(`Scores are frozen. Fresh Snowfall in ${fmtClock(c.left)}. ${TEAMS[b.team].name} lead.`, v.w / 2, v.h * 0.16 + 32 * u, '#12202b', 'center'); }
    }
  }
}
