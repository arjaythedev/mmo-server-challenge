// HUD (spec 14.7): the team panel (Snow Day territory, stocking to the live target, Snowdown crowns, sleigh loads,
// MATCH POINT), the Snow Day clock, points and rank, frost points, the event ticker, the round board, the minimap,
// your role badge and the director line, pop-ups over your player, hit labels over your victims, and the top-centre slot
// (the truce banner, the join callout, the first-orders card). The pure parts are exported for tests.
// Rounds (game/rounds.rs): each starts where the last ended and runs at most 6,000 ticks; the first win ends it 200
// ticks later. The HUD learns the round's start and wipe tick from GAME_HELLO, then from each WIN.
import { TEAMS } from './ui.js';
import { TIER_NAMES } from './throws.js';
import { ROLE, beats, roleName } from './roles.js';

const TRUCE = 200, ROUND_CAP = 6000, NO_LOAD = 600, POP_MS = 1500; // rules: the last 200 ticks of a round; a round with no win; no sleigh in a round's first 600 ticks
const JUMP = 1200, PICK = 200, FROZEN = 60, MELTED = 200, SPEED = 100; // rules (ticks): drop jumps, pickups, out timers; walking speed in units/s
const THINK = 10, HOLD = 60, ORDERS = 160, CALLOUT = 60, REVEAL = 200; // ticks: the what-now cadence, a director line's hold, the card, the callout, no truce map after joining
const INK = '#12202b';
export const PATHS = ['Snowdown', 'Stuffed Stocking', 'Sleigh Ride', 'Snow Day']; // the win byte's and WIN event's path
const ROLES = [ROLE.ELF, ROLE.YETI, ROLE.QUEEN];

// The wipe tick from a WIN event's y (its low 16 bits) and the SCORES tick t: the nearest tick with those bits, so an
// instant win's wipe (ahead) and a Snow Day wipe (up to 39 ticks behind) both come back.
export const unwrapWipe = (t, y) => t + (((y - (t & 0xffff) + 0x8000) & 0xffff) - 0x8000);
// The round's clock from its wipe tick: ticks left, and the truce in the last 200.
export const clock = (tick, end) => ({ left: end - tick, truce: tick >= end - TRUCE });
// The server paints no footprints for a player who is out, nor in the truce.
export const leavesTracks = (out, tick, end) => !out && !clock(tick, end).truce;
// A round's winner: its win (the SCORES byte, or a WIN event), else Snow Day to the unique territory leader of its last SCORES.
export function winBanner(win, last) {
  if (win) return { team: win.team, path: win.path };
  const t = last?.territory, top = t ? Math.max(...t) : 0;
  return top > 0 && t.filter((v) => v === top).length === 1 ? { team: t.indexOf(top), path: 3 } : null; // none for 0-0-0-0 or a tie
}
// h: {end, s, win}, a Hud: the wipe tick, the latest SCORES (frozen in the truce) and WIN event {team, path, id}. In the
// truce, this round's result so far: an instant win's celebration, or Snow Day's frozen leader (no team on a tie), with the
// id of the player who sealed it when the WIN event agrees. null outside the truce: the result shows once (spec 14.9).
export function banner(tick, h) {
  if (!clock(tick, h.end).truce) return null;
  const w = winBanner(h.s?.win ?? h.win, h.s), ev = h.win;
  return { kind: 'truce', ...(w && ev?.id && ev.team === w.team && ev.path === w.path ? { ...w, id: ev.id } : w) };
}
// A banner's [big, small] lines; left: ticks to the wipe; who: the name of the player who sealed it, or ''.
export function bannerText(b, left, who) {
  const won = b.team === undefined ? '' : `${TEAMS[b.team].name} win by ${PATHS[b.path]}`;
  if (b.path < 3) return [`${won}${who ? `, sealed by ${who}` : ''} · Fresh Snowfall in ${fmtClock(left)}`, '']; // the celebration
  if (won) return [`${won}!`, `Christmas Truce: scores are frozen. Fresh Snowfall in ${fmtClock(left)}.`]; // Snow Day's frozen leader
  return ['Christmas Truce', `Scores are frozen. Fresh Snowfall in ${fmtClock(left)}.`]; // a tie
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
  if (c.role === ROLE.ELF && p.role === ROLE.QUEEN) return ["Crown passed on: stay near Santa's ring"]; // a stray conscript, handed on
  if (c.role === ROLE.ELF && p.role === ROLE.ELF && c.gift !== p.gift) return [c.gift ? '+1 present' : 'Delivered!'];
  return [];
}

// Your present melts 1200 ticks after the pickup; warn with 15 s (300 ticks) left, but not with the wipe (end) 200
// ticks or less away: nothing melts in the truce, and the wipe takes the present.
export const MELT_TICKS = 1200, MELT_WARN_TICKS = 900;
// The pickup tick of your own present: set on the TICK_END where an Elf's flags go from code 0 to 1, cleared when it is gone.
export const pickedAtNext = (p, c, tick, at) => (c.role !== ROLE.ELF || !c.gift ? null : p && !p.gift ? tick : at);
export const meltWarnDue = (at, tick, end) => at != null && end - tick > TRUCE && tick - at >= MELT_WARN_TICKS && tick - at < MELT_TICKS;

export const fmtClock = (ticks) => { const s = Math.max(0, Math.ceil(ticks / 20)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
// n: the round number, 0 for the warm-up, null until the first ROUND_BOARD names it.
export const clockLine = (n, left) => `${n === 0 ? 'Warm-up · ' : n ? `Round ${n} · ` : ''}${fmtClock(left)} left`;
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

// Hit labels over your victims (spec 14.9 hit-confirm): a pop from 1.4x to 1x in 180 ms, then a 20-px rise and fade over 900 ms.
const LABELS = 8, POP_IN = 180, POP_OUT = 900;
const LABEL = { freeze: ['FROZEN', 'FROZE', '#6cc4ff', 22], wrap: ['WRAPPED', 'WRAPPED', null, 22], topple: ['TOPPLED', 'TOPPLED', '#ffd23f', 32] }; // one hit, merged, colour (null: your team's), px
const easeOutBack = (t) => 1 + 2.70158 * (t - 1) ** 3 + 1.70158 * (t - 1) ** 2;
// One confirmed hit h {kind, merit, x, y} into labels: hits with the same key (your landing's tick) merge into one label
// and restart its pop; at most 8 live, the oldest dropped.
export function addLabel(labels, key, h, time) {
  const l = labels.find((q) => q.key === key);
  if (l) { l.n++; l.merit += h.merit; l.at = time; return labels; }
  labels.push({ key, kind: h.kind, n: 1, merit: h.merit, x: h.x, y: h.y, at: time });
  if (labels.length > LABELS) labels.shift();
  return labels;
}
export const labelText = (l) => `${l.n > 1 ? `${LABEL[l.kind][1]} x${l.n}` : LABEL[l.kind][0]} +${l.merit}`;

// Big throws (kinds 5, 6) reach the ticker only when they are yours or the thrower is in near (ids); SLEIGH, TOPPLE and WIN always.
export const tickerKeeps = (e, selfId, near) => e.kind >= 7 || e.id === selfId || near.has(e.id);

// ---- what now (spec 14.9): one goal, the director line, the first-orders card. st, your state at a tick:
// {tick, role, team, gift, out, outAt, pickedAt, lastPick (ticks), x, y, ring {x, y, r}, next, pass, queen ({x, y} or null),
//  suits, volunteer, stocking, target, crowns, crownsToWin (your team's), held (the director line shown, or null),
//  wipeIn (ticks to the wipe: the truce in the last 200)}
const dist = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
const liftIn = (tick) => JUMP - (tick % JUMP); // ticks to the next drop jump
// Whether Santa's lift-off at jump tick j loads a sleigh: not in a truce, nor in a round's first 600 ticks (game/rounds.rs).
export const liftLoads = (j, start, end) => (j >= end ? j - end >= NO_LOAD : j < end - TRUCE && j - start >= NO_LOAD);
// Where to go: 'ring' (Santa's ring), 'next' (Santa's next ring) or 'queen' (your Queen).
export function goalFor(st) {
  if (st.gift && st.queen) return dist(st, st.queen) > 300 && st.tick % JUMP < 600 ? 'ring' : 'queen'; // after a jump she heads for the new ring
  return st.role === ROLE.ELF && !st.gift && st.next && dist(st, st.ring) / SPEED > liftIn(st.tick) / 20 ? 'next' : 'ring';
}
const left = (at, n, tick) => Math.max(0, (at ?? tick) + n - tick);
const DIRECTOR = [ // in priority order; each gives its line, or null when it does not apply
  (st) => st.out && (st.role === ROLE.QUEEN ? `Melted: back in ${Math.ceil(left(st.outAt, MELTED, st.tick) / 20)} s` : `Frozen: thaw in ${(left(st.outAt, FROZEN, st.tick) / 20).toFixed(1)} s`),
  (st) => st.wipeIn <= TRUCE && `Truce: Fresh Snowfall in ${fmtClock(st.wipeIn)}`, // nothing scores in the truce
  (st) => st.gift && `Deliver: ${goalFor(st) === 'queen' ? `Queen ${Math.round(dist(st, st.queen) / SPEED)} s away` : "meet your Queen at Santa's ring"}` // as the arrow says
    + ` · melts ${fmtClock(left(st.pickedAt, MELT_TICKS, st.tick))}${st.pass && st.suits === 0 && st.queen && dist(st, st.pass) < dist(st, st.queen) ? ' · Yeti Pass empty' : ''}`,
  (st) => st.role === ROLE.ELF && st.lastPick != null && st.tick - st.lastPick < PICK && `Next present in ${fmtClock(st.lastPick + PICK - st.tick)}`,
  (st) => st.role === ROLE.ELF && !st.volunteer && st.ring && dist(st, st.ring) <= 400 && "Press C: be your team's Queen",
  (st) => (st.role === ROLE.QUEEN ? (st.volunteer ? `Walk into teammates carrying gift boxes: stocking ${st.stocking}/${st.target}` : "Stay near Santa's ring, or press C to keep the crown")
    : st.role === ROLE.YETI ? `Hunt enemy Queens (gold halos): ${st.crowns}/${st.crownsToWin} topples` : "Grab a present in Santa's ring"),
];
// The director line {cond (1-6), at, text}: the first condition that holds wins. A line holds at least 3 s against a less
// urgent one (a more urgent one shows at once), and keeps its object while its text is unchanged, so it is measured once.
export function director(st) {
  const h = st.held;
  for (let c = 1; c <= DIRECTOR.length; c++) {
    const text = DIRECTOR[c - 1](st);
    if (!text) continue;
    if (h && c > h.cond && st.tick - h.at < HOLD) return h;
    if (h && c === h.cond) return h.text === text ? h : { ...h, text, k: 0 };
    return { cond: c, at: st.tick, text, k: 0, w: 0 };
  }
}
const up = (r) => roleName(r).toUpperCase();
export const badgeText = (r, team, out) =>
  `You: ${up(r)} (${short(team)}${out ? (r === ROLE.QUEEN ? ', melted' : ', frozen') : ''}), beats ${up(ROLES.find((x) => beats(r, x)))}, fears ${up(ROLES.find((x) => beats(x, r)))}`;
const ORDERS_LINE = { [ROLE.ELF]: "Follow the big arrow to Santa's ring and grab a present", [ROLE.QUEEN]: "Santa crowned you Queen! Stay near Santa's ring to meet your carriers", [ROLE.YETI]: 'Hunt enemy Queens (gold halos)' };
// The first-orders card's two lines; next: the goal arrow points at Santa's next ring.
export const ordersText = (r, team, next = false) =>
  [`You're ${r === ROLE.ELF ? 'an' : 'a'} ${up(r)} on ${mid(team)}`, next ? "Follow the big arrow to Santa's next ring" : ORDERS_LINE[r]];
// The join callout when Santa's ring lifts off before you could reach it: d units to the next ring, lands in `lift` ticks.
export const calloutText = (d, lift) => `Santa's next ring: ${Math.round(d).toLocaleString('en-US')} away, lands in ${fmtClock(lift)}. Go!`;
// What C says instead of sending CROWN, or null to send it: a volunteer's crown, yours or another's, stays put, and
// the server ignores a player who is out. A conscript Queen's CROWN makes her a volunteer.
export const crownRefusal = (role, volunteer, out) =>
  volunteer ? (role === ROLE.QUEEN ? "You're already the Queen" : 'Your crown is taken by a volunteer') : out ? 'Thaw out first' : null;
// The shared top-centre slot shows one item {kind, pri, end (tick)} at a time: the highest priority still live.
export function slotTop(items, tick) {
  let top = null;
  for (const q of items) if (q.end > tick && (!top || q.pri > top.pri)) top = q;
  return top;
}
// A label {text, k, w}: the old one while the text is the same, so it keeps its measured width w (at font size k).
const keep = (old, text) => (old?.text === text ? old : { text, k: 0, w: 0 });

export class Hud {
  // names(id) -> player name or ''.
  constructor(names) {
    this.names = names;
    this.targets = { crowns: 3, loads: 3 };
    this.n = 0; this.start = 0; this.end = 600; // the round: its number (0 the warm-up, null until ROUND_BOARD names it), first tick, wipe tick
    this.s = null; this.win = null; // this round's latest SCORES and WIN event
    this.shown = [0, 0, 0, 0]; // animated territory values
    this.frost = 0; this.board = []; this.ticker = []; this.pops = [];
    this.labels = []; this.bonus = 0; this.bonusTick = 0; // hit labels, and merit shown before a SCORES from its tick has it
    // what now, rebuilt every 10 ticks by think(): the goal, arrow labels, director line, badge, lift-off label, the top-centre
    // slot's items, and the first-orders card {at, end, join, wasIn, callout} from WELCOME or the last wipe
    this.thinkAt = -Infinity; this.goal = null; this.arrows = { ring: null, next: null, pass: null, queen: null };
    this.line = null; this.badge = null; this.lift = null; this.slot = []; this.orders = null; this.joinTick = -Infinity;
  }
  hello(m) {
    if (m.roundOffset + m.roundLen <= this.start) return; // a late one from before the wipe (a TEAM_PICK reply)
    if (m.roundOffset !== this.start) this.n = m.roundOffset === 0 ? 0 : null; // only the warm-up starts at 0
    this.start = m.roundOffset; this.end = m.roundOffset + m.roundLen; this.targets = m.targets;
  }
  // Fresh Snowfall: the next round starts at `at`, at full length until a WIN says otherwise.
  next(at) {
    this.s = null; this.win = null;
    this.start = at; this.end = at + ROUND_CAP;
    if (this.n !== null) this.n++;
    this.arm(at);
  }
  // The first-orders card for 8 s from tick `at`: WELCOME (join, which also checks Santa's ring is in reach) or a wipe. An
  // older wipe (a roll on stale defaults before GAME_HELLO) does not replace it.
  arm(at, join = false) {
    if (this.orders && at <= this.orders.at) return;
    this.orders = { at, end: at + ORDERS, join, wasIn: null, callout: -1 };
    if (join) this.joinTick = at;
  }
  // Starts the next round once `tick` reaches the wipe; true when it did.
  roll(tick) {
    if (tick < this.end) return false;
    this.next(this.end);
    return true;
  }
  // selfId: your id; near: ids of the players within 150 units of you, for the ticker. True when the round changed.
  // A late SCORES from before the wipe is ignored: newer snapshots can pass a reliable gap and roll the round first.
  onScores(m, time, selfId, near) {
    if (m.tick < this.start) return false;
    if (m.tick >= this.bonusTick) this.bonus = 0; // its points now include the merit
    let fresh = this.roll(m.tick);
    for (const e of m.events) {
      if (e.kind === 9) { // an instant win's wipe is ahead; a Snow Day WIN comes on the wipe tick, for the round it ended
        const wipe = unwrapWipe(m.tick, e.y), w = { team: e.team & 3, path: e.x & 3, id: e.id };
        if (wipe > this.start) { this.win = w; this.end = wipe; } // a Snow Day WIN: its result showed in the truce
      }
      if (tickerKeeps(e, selfId, near)) this.ticker.push({ text: eventText(e, this.names), team: e.team & 3, at: time });
    }
    // backups for a wipe we missed: a WIN whose wipe has passed, or the win byte going from set to 0
    if (this.roll(m.tick)) fresh = true;
    else if (this.s?.win && !m.win) { this.next(m.tick); fresh = true; }
    const prev = this.s; // a rival's load zeroes a team that was one load from winning: say so
    this.s = m;
    if (prev?.loads && m.loads && m.events.some((e) => e.kind === 7)) {
      for (let t = 0; t < 4; t++) if (prev.loads[t] === 2 && m.loads[t] === 0) this.ticker.push({ text: `Streak broken! ${TEAMS[t].name} ${TEAMS[t].name.startsWith('The ') ? 'are' : 'is'} back to 0`, team: t, at: time });
    }
    this.ticker = this.ticker.slice(-6);
    return fresh;
  }
  // ROUND_BOARD names the round; tick: the newest tick the frame can be from. A round past ours means we are at, or
  // missed, a wipe: true when the round changed.
  onBoard(m, tick) {
    this.board = m.rows;
    const fresh = this.n !== null && m.round > this.n;
    if (fresh && !this.roll(tick)) this.next(tick);
    this.n = Math.max(this.n ?? m.round, m.round);
    return fresh;
  }
  onResult(m) { this.frost = m.balance; }
  popup(text, time) { this.pops.push({ text, at: time }); }
  // A hit your landing at server tick `tick` caused: its label, and its merit on the Points line at once.
  // A SCORES from that tick or later already has the merit: no bump then.
  hit(tick, h, time) {
    addLabel(this.labels, tick, h, time);
    if ((this.s?.tick ?? -1) < tick) { this.bonus += h.merit; this.bonusTick = tick; }
  }
  // One kind of item in the top-centre slot, or none (item falsy). An item whose lines are unchanged keeps its widths.
  put(kind, item) {
    const i = this.slot.findIndex((q) => q.kind === kind), old = this.slot[i];
    if (old && item && old.lines[0] === item.lines[0] && old.lines[1] === item.lines[1]) { old.end = item.end; return; }
    if (old) this.slot.splice(i, 1);
    if (item) this.slot.push({ kind, k: 0, w: 0, w1: 0, ...item });
  }
  // What now, on a 10-tick cadence (never per frame): every string here is rebuilt at most twice a second and measured
  // again only when its text changes. st: as for goalFor and director, without held.
  think(st) {
    const t = st.tick;
    if (t < this.thinkAt) return;
    this.thinkAt = t + THINK;
    const a = this.arrows, secs = (p) => Math.round(dist(st, p) / SPEED), lift = liftIn(t);
    this.goal = st.ring ? goalFor(st) : null;
    a.ring = st.ring && keep(a.ring, `Santa's ring: ${secs(st.ring)} s`);
    a.next = st.next && keep(a.next, `Santa's next ring: ${secs(st.next)} s (lands ${fmtClock(lift)})`);
    a.pass = st.pass && keep(a.pass, `Yeti Pass: ${secs(st.pass)} s`);
    a.queen = st.queen && keep(a.queen, `Your Queen: ${secs(st.queen)} s`);
    this.lift = keep(this.lift, `Santa lifts off ${fmtClock(lift)}${liftLoads(t + lift, this.start, this.end) ? '' : ' (no sleigh this time)'}`);
    this.line = director({ ...st, held: this.line, wipeIn: this.end - t });
    this.badge = keep(this.badge, badgeText(st.role, st.team, st.out));
    const b = banner(t, this);
    this.put('banner', b && { pri: 3, end: this.end, lines: bannerText(b, this.end - t, b.id ? this.names(b.id) : ''), color: b.team === undefined ? INK : TEAMS[b.team].color });
    const o = this.orders;
    if (!o || !st.ring || !st.next) return;
    const inRing = dist(st, st.ring) <= st.ring.r;
    if (o.wasIn === null && o.join && this.goal === 'next') o.callout = t + CALLOUT; // Santa's ring is out of reach at join
    if (inRing && o.wasIn === false) o.end = t; // cut short when you enter the ring
    o.wasIn = inRing;
    this.put('callout', t < o.callout && { pri: 2, end: o.callout, lines: [calloutText(dist(st, st.next), lift), ''] });
    this.put('card', t < o.end && { pri: 1, end: o.end, lines: ordersText(st.role, st.team, this.goal === 'next'), chip: TEAMS[st.team].color });
  }
  // overlay: g, view {w, h, k, sx, sy}, ctx2 {tick, time, paint (canvas), self, next}
  draw(g, v, o) {
    const u = Math.max(0.8, v.h / 1080), tick = o.tick, c = clock(tick, this.end), s = this.s, me = o.self;
    const font = (px, w = 600) => { g.font = `${w} ${Math.round(px * u)}px system-ui, sans-serif`; };
    const text = (str, x, y, color = INK, align = 'left') => { g.fillStyle = color; g.textAlign = align; g.fillText(str, x, y); };
    const width = (l, str = l.text) => { if (l.k !== u) { l.k = u; l.w = g.measureText(str).width; } return l.w; }; // once per text and size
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
    font(16, 700); text(clockLine(this.n, c.left), X(10), m + 134 * u);
    // personal stats, top right
    const rx = v.w - m - 200 * u;
    plate(rx, m, 200 * u, 108 * u);
    font(15, 700); text(`Points ${(s?.points ?? 0) + this.bonus}`, rx + 10 * u, m + 24 * u);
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
    // your role badge, bottom centre: your team and the triangle from where you stand, then the director line (what now),
    // with a pulsing C keycap on "Press C"
    const bl = this.badge, dl = this.line;
    if (me && bl && dl) {
      const chip = dl.cond === 5 ? 26 * u : 0; // "Press C"
      font(18, 800); const w1 = width(bl); font(15, 700); const w2 = width(dl) + chip;
      const bw = Math.max(w1, w2) + 28 * u, by = v.h - m - 52 * u, x2 = v.w / 2 - w2 / 2;
      plate(v.w / 2 - bw / 2, by, bw, 52 * u);
      font(18, 800); text(bl.text, v.w / 2, by + 22 * u, INK, 'center');
      font(15, 700); text(dl.text, x2 + chip, by + 43 * u);
      if (chip) {
        const p = 1 + 0.12 * (0.5 + 0.5 * Math.sin((o.time / 1000) * 2 * Math.PI)), cs = 18 * u * p, cx = x2 + 9 * u, cy = by + 38 * u;
        g.fillStyle = INK; g.fillRect(cx - cs / 2, cy - cs / 2, cs, cs);
        font(13 * p, 800); text('C', cx, cy + 4.5 * u * p, '#fff', 'center');
      }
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
    // hit labels over your victims, haloed with strokeText (no shadowBlur)
    for (let i = this.labels.length - 1; i >= 0; i--) if (o.time - this.labels[i].at >= POP_IN + POP_OUT) this.labels.splice(i, 1);
    for (const l of this.labels) {
      const t = o.time - l.at, f = Math.max(0, (t - POP_IN) / POP_OUT), [, , col, px] = LABEL[l.kind], str = labelText(l), sc = t < POP_IN ? 1.4 - 0.4 * easeOutBack(t / POP_IN) : 1;
      g.save(); g.translate(v.sx(l.x), v.sy(l.y) - 24 * v.k - 20 * u * f); g.scale(sc, sc);
      font(px, 800); g.textAlign = 'center'; g.lineJoin = 'round'; g.globalAlpha = 1 - f;
      g.lineWidth = 5 * u; g.strokeStyle = '#12202b'; g.strokeText(str, 0, 0);
      g.fillStyle = col || TEAMS[(me?.team ?? 0) & 3].color; g.fillText(str, 0, 0);
      g.restore();
    }
    // minimap: the paint canvas, enlarged for the territory reveal during the truce (not in your first 10 s)
    const big = c.truce && tick - this.joinTick >= REVEAL;
    const ms = big ? Math.min(v.w, v.h) * 0.6 : 150 * u, mx = big ? (v.w - ms) / 2 : v.w - m - ms, my = big ? (v.h - ms) / 2 : v.h - m - ms;
    g.fillStyle = '#eef4f8'; g.fillRect(mx, my, ms, ms);
    g.drawImage(o.paint, mx, my, ms, ms);
    g.strokeStyle = '#12202b'; g.lineWidth = 2; g.strokeRect(mx, my, ms, ms);
    const mark = (x, y, col, r) => { g.fillStyle = col; g.beginPath(); g.arc(mx + (x / 10000) * ms, my + (y / 10000) * ms, r * u, 0, 7); g.fill(); };
    if (o.next) mark(o.next.x, o.next.y, '#7a8fa0', 5);
    if (me) mark(me.x, me.y, '#12202b', 4);
    // the top-centre slot, one item at a time: the truce banner (a win's celebration up to the wipe, naming who sealed it,
    // or the frozen result in the Snow Day truce), else the join callout, else the first-orders card
    const top = slotTop(this.slot, tick);
    if (top?.kind === 'banner') {
      const [big, sub] = top.lines;
      font(40, 800); const fit = Math.min(1, (v.w * 0.94) / width(top, big)); // the celebration line is long
      if (fit < 1) font(40 * fit, 800);
      text(big, v.w / 2, v.h * 0.16, top.color, 'center');
      if (sub) { font(18); text(sub, v.w / 2, v.h * 0.16 + 32 * u, INK, 'center'); }
    } else if (top) { // a white plate at (w/2, 0.30h): line 1 at 28 px with your team's chip, line 2 at 18 px
      const [l1, l2] = top.lines, chip = top.chip ? 34 * u : 0;
      if (top.k !== u) { font(18); top.w1 = g.measureText(l2).width; }
      font(28, 800); const w1 = width(top, l1) + chip, pw = Math.max(w1, top.w1) + 48 * u, ph = (l2 ? 88 : 56) * u, py = v.h * 0.3 - ph / 2;
      g.fillStyle = '#fff'; g.fillRect(v.w / 2 - pw / 2, py, pw, ph);
      g.strokeStyle = INK; g.lineWidth = 2; g.strokeRect(v.w / 2 - pw / 2, py, pw, ph);
      if (chip) { g.fillStyle = top.chip; g.fillRect(v.w / 2 - w1 / 2, py + 16 * u, 24 * u, 24 * u); }
      text(l1, v.w / 2 - w1 / 2 + chip, py + 38 * u);
      if (l2) { font(18); text(l2, v.w / 2, py + 72 * u, INK, 'center'); }
    }
  }
}
