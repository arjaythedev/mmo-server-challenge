// HUD (spec 14.7): the team panel (Snow Day territory, stocking to the live target, Snowdown crowns, sleigh loads,
// MATCH POINT), the Snow Day clock, points and rank, frost points, the event ticker, the round board, the minimap,
// your role badge, pop-ups over your player, and the truce and winner banners. The pure parts are exported for tests.
import { TEAMS } from './ui.js';
import { TIER_NAMES } from './throws.js';
import { ROLE, beats, roleName } from './roles.js';

const TRUCE = 200, WINNER_TICKS = 160, POP_MS = 1500, WIN_MS = 6000; // rules: last 200 ticks of a round; the winner banner stays 8 s, an instant win's 6 s
export const PATHS = ['Snowdown', 'Stuffed Stocking', 'Sleigh Ride', 'Snow Day']; // the win byte's and WIN event's path
const ROLES = [ROLE.ELF, ROLE.YETI, ROLE.QUEEN];
const HINT = { // what to do next, by role ('gift': an Elf carrying a present)
  [ROLE.ELF]: "Grab a present in Santa's ring", gift: 'Take it to your Queen, or to the Yeti Pass to suit up',
  [ROLE.YETI]: 'Hunt enemy Queens: 3 topples win', [ROLE.QUEEN]: 'Meet your carriers to fill the stocking',
};

// Mirrors game/rounds.rs: round 0 is the warm-up (ticks 0..off-1), then round 1 + (tick - off) / len.
export const roundOf = (tick, len, off) => (tick < off ? 0 : 1 + Math.floor((tick - off) / len));
export function clock(tick, len, off) {
  const into = tick < off ? tick + len - off : (tick - off) % len;
  return { round: roundOf(tick, len, off), left: len - into, truce: into >= len - TRUCE };
}
// The server paints no footprints for a player who is out, nor in the truce.
export const leavesTracks = (out, tick, len, off) => !out && !clock(tick, len, off).truce;
// A round's winner: its win (the SCORES byte, or a WIN event), else Snow Day to the unique territory leader of its last SCORES.
export function winBanner(win, last) {
  if (win) return { team: win.team, path: win.path };
  const t = last?.territory, top = t ? Math.max(...t) : 0;
  return top > 0 && t.filter((v) => v === top).length === 1 ? { team: t.indexOf(top), path: 3 } : null; // none for 0-0-0-0 or a tie
}
// lastByRound: round -> its latest SCORES (frozen in the truce); wins: round -> a WIN event {team, path, id}. null when no banner applies.
export function banner(tick, len, off, lastByRound, wins = new Map()) {
  const c = clock(tick, len, off), r = c.round;
  const of = (q) => winBanner(lastByRound.get(q)?.win ?? wins.get(q), lastByRound.get(q));
  if (c.truce && lastByRound.has(r)) return { kind: 'truce', ...of(r) }; // no team on a tie
  const w = r >= 1 && tick - (off + len * (r - 1)) < WINNER_TICKS ? of(r - 1) : null;
  return w && { kind: 'winner', ...w };
}
// Teams one step from an instant win: a crown or a load short, or a stocking within 10% of the live target. None once the round is won.
export function matchPoint(s, targets) {
  if (!s || s.win) return [];
  return [0, 1, 2, 3].filter((t) => s.crowns[t] === targets.crowns - 1 || s.loads[t] === targets.loads - 1 || s.stocking[t] >= s.target * 0.9);
}
// Pop-ups from your own {role, gift, out} at two TICK_ENDs. The caller keeps the present across a throw, as main.js does.
export function selfPopups(p, c) {
  if (!p) return [];
  if (c.out) return p.out ? [] : [c.role === ROLE.QUEEN ? 'Melted! 10s' : 'Frozen 3s'];
  if (p.out) return []; // thawing
  if (c.role === ROLE.YETI && p.role !== ROLE.YETI) return ["Suit up! You're a Yeti"];
  if (c.role === ROLE.QUEEN && p.role !== ROLE.QUEEN) return ["Crowned! You're the Queen"];
  if (c.role === ROLE.ELF && p.role === ROLE.YETI) return ['Wrapped! Back to Elf'];
  if (c.role === ROLE.ELF && p.role === ROLE.ELF && c.gift !== p.gift) return [c.gift ? '+1 present' : 'Delivered!'];
  return [];
}

// Your present melts 1200 ticks after the pickup; warn with 15 s (300 ticks) left.
export const MELT_TICKS = 1200, MELT_WARN_TICKS = 900;
// The pickup tick of your own present: set on the TICK_END where an Elf's flags go from code 0 to 1, cleared when it is gone.
export const pickedAtNext = (p, c, tick, at) => (c.role !== ROLE.ELF || !c.gift ? null : p && !p.gift ? tick : at);
export const meltWarnDue = (at, tick) => at != null && tick - at >= MELT_WARN_TICKS && tick - at < MELT_TICKS;

export const fmtClock = (ticks) => { const s = Math.max(0, Math.ceil(ticks / 20)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const short = (i) => TEAMS[i & 3].name.replace(/^(Team|The) /, '');
const mid = (i) => TEAMS[i & 3].name.replace(/^The /, 'the '); // mid-sentence
// One SCORES event as a ticker line (kinds 5-9). names(id) -> player name or ''.
export function eventText(e, names) {
  const who = `${names(e.id) || 'Someone'} (${short(e.team)})`;
  if (e.kind === 7) return `Santa's sleigh loads up for ${mid(e.team)}!`;
  if (e.kind === 8) { const q = mid(e.team >> 4); return `${who} toppled ${q}${q.endsWith('s') ? "'" : "'s"} Queen!`; }
  if (e.kind === 9) { const n = e.id ? names(e.id) : ''; return `${TEAMS[e.team & 3].name} win by ${PATHS[e.x & 3]}${n ? `, thanks to ${n}` : ''}!`; }
  return `${who} triggered ${(TIER_NAMES[e.kind - 1] || 'a throw').toUpperCase()}!`;
}

// Big throws (kinds 5, 6) reach the ticker only when they are yours or the thrower is in near (ids); SLEIGH, TOPPLE and WIN always.
export const tickerKeeps = (e, selfId, near) => e.kind >= 7 || e.id === selfId || near.has(e.id);

export class Hud {
  // names(id) -> player name or ''.
  constructor(names) {
    this.names = names;
    this.len = 6000; this.off = 600; this.targets = { crowns: 3, loads: 3 };
    this.lastByRound = new Map(); this.wins = new Map(); this.instant = null; // instant: {round, at, team, path} of this round's win
    this.shown = [0, 0, 0, 0]; // animated territory values
    this.reset();
    this.frost = 0; this.board = []; this.ticker = []; this.pops = [];
  }
  reset() { this.s = null; } // the latest SCORES of this round
  hello(m) { this.len = m.roundLen; this.off = m.roundOffset; this.targets = m.targets; }
  // selfId: your id; near: ids of the players within 150 units of you, for the ticker.
  onScores(m, time, selfId, near) {
    const r = roundOf(m.tick, this.len, this.off), first = !this.lastByRound.size;
    const prev = this.s; // a rival's load zeroes a team that was one load from winning: say so
    this.s = m; this.lastByRound.set(r, m);
    // a win already standing in your first SCORES (a reload) is recorded as long expired: the WON pill tells you
    if (m.win && this.instant?.round !== r) this.instant = { round: r, at: first ? -Infinity : time, ...m.win };
    for (const e of m.events) {
      if (e.kind === 9) this.wins.set(e.x === 3 ? r - 1 : r, { team: e.team & 3, path: e.x & 3, id: e.id }); // Snow Day comes on the wipe tick
      if (tickerKeeps(e, selfId, near)) this.ticker.push({ text: eventText(e, this.names), team: e.team & 3, at: time });
    }
    if (prev?.loads && m.loads && m.events.some((e) => e.kind === 7)) {
      for (let t = 0; t < 4; t++) if (prev.loads[t] === 2 && m.loads[t] === 0) this.ticker.push({ text: `Streak broken! ${TEAMS[t].name} ${TEAMS[t].name.startsWith('The ') ? 'are' : 'is'} back to 0`, team: t, at: time });
    }
    this.ticker = this.ticker.slice(-6);
  }
  onBoard(m) { this.board = m.rows; }
  onResult(m) { this.frost = m.balance; }
  popup(text, time) { this.pops.push({ text, at: time }); }
  // overlay: g, view {w, h, k, sx, sy}, ctx2 {tick, time, paint (canvas), self, next}
  draw(g, v, o) {
    const u = Math.max(0.8, v.h / 1080), tick = o.tick, c = clock(tick, this.len, this.off), s = this.s, me = o.self;
    const font = (px, w = 600) => { g.font = `${w} ${Math.round(px * u)}px system-ui, sans-serif`; };
    const text = (str, x, y, color = '#12202b', align = 'left') => { g.fillStyle = color; g.textAlign = align; g.fillText(str, x, y); };
    const plate = (x, y, w, h) => { g.fillStyle = 'rgba(255,255,255,0.78)'; g.fillRect(x, y, w, h); };
    const pill = (str, x, y, color) => { font(11, 800); g.fillStyle = color; g.fillRect(x, y - 12 * u, g.measureText(str).width + 10 * u, 16 * u); text(str, x + 5 * u, y, '#fff'); };
    const pips = (n, of, x, y, color) => {
      for (let i = 0; i < of; i++) { g.beginPath(); g.arc(x + i * 12 * u, y, 4.5 * u, 0, 7); g.fillStyle = i < n ? color : '#fff'; g.fill(); g.strokeStyle = '#46606f'; g.lineWidth = 1; g.stroke(); }
    };
    const m = 16 * u, X = (n) => m + n * u;
    // team panel, top left: one row per team under the four ways to win, then the Snow Day clock
    const mp = matchPoint(s, this.targets);
    plate(m, m, 540 * u, 144 * u); // wide enough for the WON and MATCH POINT pills at 436
    font(10); [['Snow Day', 100], ['Stuffed Stocking', 155], ['Snowdown', 325], ['Sleigh (in a row)', 385]].forEach(([h, x]) => text(h, X(x), m + 14 * u, '#46606f'));
    TEAMS.forEach((t, i) => {
      const y = m + 24 * u + i * 22 * u, st = s?.stocking[i] || 0;
      this.shown[i] += ((s?.territory[i] || 0) - this.shown[i]) * 0.1;
      if (me && (me.team & 3) === i) { g.fillStyle = 'rgba(18,32,43,0.08)'; g.fillRect(X(4), y, 532 * u, 20 * u); } // your team
      font(13, 700); text(short(i), X(10), y + 15 * u, t.color);
      font(12); text(String(Math.round(this.shown[i])), X(100), y + 15 * u);
      g.fillStyle = '#fff'; g.fillRect(X(155), y + 5 * u, 100 * u, 10 * u);
      g.fillStyle = t.color; g.fillRect(X(155), y + 5 * u, Math.min(1, st / (s?.target || 1)) * 100 * u, 10 * u);
      g.strokeStyle = '#46606f'; g.lineWidth = 1; g.strokeRect(X(155), y + 5 * u, 100 * u, 10 * u);
      text(`${st}/${s?.target || '-'}`, X(262), y + 15 * u);
      pips(s?.crowns[i] || 0, this.targets.crowns, X(335), y + 10 * u, t.color);
      pips(s?.loads[i] || 0, this.targets.loads, X(390), y + 10 * u, t.color);
      if (s?.win?.team === i) pill('WON', X(436), y + 15 * u, t.color);
      else if (mp.includes(i)) pill('MATCH POINT', X(436), y + 15 * u, '#c81e1e');
    });
    font(16, 700); text(`${c.round === 0 ? 'Warm-up' : 'Round ' + c.round}  ·  Snow Day in ${fmtClock(c.left)}`, X(10), m + 134 * u);
    // personal stats, top right
    const rx = v.w - m - 200 * u;
    plate(rx, m, 200 * u, 108 * u);
    font(15, 700); text(`Points ${s?.points ?? 0}`, rx + 10 * u, m + 24 * u);
    font(13); text(`Rank ${s?.rank || '-'}`, rx + 10 * u, m + 44 * u);
    text(`Frost points ${this.frost}`, rx + 10 * u, m + 62 * u, '#46606f');
    text(`${s ? s.players.reduce((a, b) => a + b, 0) : 0} players`, rx + 10 * u, m + 80 * u, '#46606f');
    // round board
    if (this.board.length) {
      plate(rx, m + 116 * u, 200 * u, (14 + this.board.length * 16) * u);
      font(12);
      this.board.forEach((r, i) => text(`${i + 1}. ${r.name}  ${r.points}`, rx + 10 * u, m + 134 * u + i * 16 * u, TEAMS[r.team & 3].color));
    }
    // event ticker, bottom left
    this.ticker = this.ticker.filter((e) => o.time - e.at < 9000);
    font(14, 700);
    this.ticker.forEach((e, i) => text(e.text, m, v.h - m - (this.ticker.length - 1 - i) * 20 * u, TEAMS[e.team].color));
    // your role badge, bottom centre: the triangle from where you stand, what to do next, and the crown key
    if (me) {
      const r = me.role, up = (x) => roleName(x).toUpperCase();
      const line = `You: ${up(r)}${me.out ? (r === ROLE.QUEEN ? ' (melted)' : ' (frozen)') : ''}, beats ${up(ROLES.find((x) => beats(r, x)))}, fears ${up(ROLES.find((x) => beats(x, r)))}`;
      const hint = (me.gift ? HINT.gift : HINT[r]) + (r !== ROLE.QUEEN && !me.out && !s?.volunteer ? '   ·   C: take the crown' : '');
      font(18, 800); const w1 = g.measureText(line).width; font(13); const w2 = g.measureText(hint).width;
      const bw = Math.max(w1, w2) + 28 * u, by = v.h - m - 50 * u;
      plate(v.w / 2 - bw / 2, by, bw, 50 * u);
      font(18, 800); text(line, v.w / 2, by + 22 * u, '#12202b', 'center');
      font(13); text(hint, v.w / 2, by + 41 * u, '#12202b', 'center');
    }
    // pop-ups rising over your player for 1.5 s, newest lowest
    this.pops = this.pops.filter((p) => o.time - p.at < POP_MS);
    if (me) {
      font(20, 800); g.lineWidth = 4; g.strokeStyle = '#fff'; g.textAlign = 'center';
      this.pops.forEach((p, i) => {
        const a = (o.time - p.at) / POP_MS, x = v.sx(me.x), y = v.sy(me.y) - (30 + 12 * a) * v.k - (this.pops.length - 1 - i) * 24 * u;
        g.globalAlpha = 1 - a * a; g.strokeText(p.text, x, y); g.fillStyle = '#12202b'; g.fillText(p.text, x, y);
      });
      g.globalAlpha = 1;
    }
    // minimap: the paint canvas, enlarged for the territory reveal during the truce
    const ms = c.truce ? Math.min(v.w, v.h) * 0.6 : 150 * u, mx = c.truce ? (v.w - ms) / 2 : v.w - m - ms, my = c.truce ? (v.h - ms) / 2 : v.h - m - ms;
    g.fillStyle = '#eef4f8'; g.fillRect(mx, my, ms, ms);
    g.drawImage(o.paint, mx, my, ms, ms);
    g.strokeStyle = '#12202b'; g.lineWidth = 2; g.strokeRect(mx, my, ms, ms);
    const mark = (x, y, col, r) => { g.fillStyle = col; g.beginPath(); g.arc(mx + (x / 10000) * ms, my + (y / 10000) * ms, r * u, 0, 7); g.fill(); };
    if (o.next) mark(o.next.x, o.next.y, '#7a8fa0', 5);
    if (me) mark(me.x, me.y, '#12202b', 4);
    // banners: an instant win for 6 s when it happens, the frozen result in the truce, then the round's winner and the path
    // for 8 s; a winner names the player who sealed it
    const b = banner(tick, this.len, this.off, this.lastByRound, this.wins), iw = this.instant;
    const fresh = !b && !c.truce && iw && o.time - iw.at < WIN_MS, won = b?.kind === 'winner' ? b : fresh ? iw : null;
    if (b || c.truce || fresh) {
      font(40, 800); text(won ? `${TEAMS[won.team].name} win by ${PATHS[won.path]}!` : 'Christmas Truce', v.w / 2, v.h * 0.16, won ? TEAMS[won.team].color : '#12202b', 'center');
      const ev = this.wins.get(fresh ? iw.round : c.round - 1), who = won && ev?.id && ev.team === won.team && ev.path === won.path ? this.names(ev.id) : '';
      const sub = won ? (who ? `${who} sealed it!` : '') : b ? `Scores are frozen. Fresh Snowfall in ${fmtClock(c.left)}.${b.team !== undefined ? ` ${TEAMS[b.team].name} win by ${PATHS[b.path]}.` : ''}` : '';
      if (sub) { font(18); text(sub, v.w / 2, v.h * 0.16 + 32 * u, '#12202b', 'center'); }
    }
  }
}
