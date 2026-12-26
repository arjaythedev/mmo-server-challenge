// HUD (spec 14.7): the team panel (Snow Day territory, stocking to the live target, Snowdown crowns, sleigh loads,
// MATCH POINT), the Snow Day clock, points and rank, frost points, the event ticker, the round board, the minimap,
// your role card and the director line (a prompt plate over you), role-change banners, pop-ups over your player, hit labels over your victims, and the top-centre slot
// (the truce banner, the join callout, the first-orders card), and the announcer's banners and stings for big moments.
// The pure parts are exported for tests.
// Rounds (game/rounds.rs): each starts where the last ended and runs at most 6,000 ticks; the first win ends it 200
// ticks later. The HUD learns the round's start and wipe tick from GAME_HELLO, then from each WIN.
import { TEAMS, toastText } from './ui.js';
import { TIER_NAMES } from './throws.js';
import { ROLE, beats, roleName, sameRoof, refillIn, PASS_REFILL_AT } from './roles.js';
import { ROOFTOPS } from './forecast.js';
import { popAlpha, ringPct, clearSpot, HOLD_MS, OUT_MS } from './render.js';
import { drawText, measure, wrap, wrapTo } from './pixel/font.js';
import { sprite, spriteSize } from './pixel/sprites.js';
import { teamRamp } from './pixel/palette.js';
import { pixelScale } from './pixel/screen.js';

const TRUCE = 200, ROUND_CAP = 6000, NO_LOAD = 600, POP_MS = HOLD_MS + OUT_MS; // rules: the last 200 ticks of a round; a round with no win; no sleigh in a round's first 600 ticks
const JUMP = 1200, PICK = 200, FROZEN = 60, MELTED = 200, SPEED = 100; // rules (ticks): drop jumps, pickups, out timers; walking speed in units/s
const THINK = 10, HOLD = 60, ORDERS = 160, CALLOUT = 60, REVEAL = 200; // ticks: the what-now cadence, a director line's hold, the card, the callout, no truce map after joining
const SUIT_UP = 400; // ticks: a suit is worth the walk only if the round lasts this long after you reach the pass
const INK = '#12202b';
const NAVY = '#1d2244', NAVY_HI = '#34407a', DIM = '#9fb3d9', GOLD = '#ffd447', OK = '#5df08a', DANGER = '#ff8a9a'; // the pixel mockup's HUD colours
const SNOW_SH = '#c5d2e7', SNOW_DK = '#a3b4d2', YFACE = '#f4f6fc', BONE = '#efe2bf', RED = '#d7303f', HAT = '#2fa84f';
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
  const won = winBanner(h.s?.win ?? h.win, h.s), ev = h.win, w = h.n === 0 && won?.path === 3 ? null : won; // no Snow Day in the warm-up; an instant win still celebrates
  return { kind: 'truce', ...(w && ev?.id && ev.team === w.team && ev.path === w.path ? { ...w, id: ev.id } : w) };
}
// A banner's [big, small] lines; left: ticks to the wipe; who: the name of the player who sealed it, or ''.
export function bannerText(b, left, who) {
  const won = b.team === undefined ? '' : `${TEAMS[b.team].name} win by ${PATHS[b.path]}`;
  if (b.path < 3) return [`${won}!`, `${who ? `Sealed by ${who} · ` : ''}Fresh Snowfall in ${fmtClock(left)}`]; // the celebration
  if (won) return [`${won}!`, `Christmas Truce: scores are frozen. Fresh Snowfall in ${fmtClock(left)}.`]; // Snow Day's frozen leader
  return ['Christmas Truce', `Scores are frozen. Fresh Snowfall in ${fmtClock(left)}.`]; // a tie
}
// Teams one step from an instant win: a crown or a load short, or a stocking within 10% of the live target. None once the round is won.
export function matchPoint(s, targets) {
  if (!s || s.win) return [];
  return [0, 1, 2, 3].filter((t) => s.crowns[t] === targets.crowns - 1 || s.loads[t] === targets.loads - 1 || s.stocking[t] >= s.target * 0.9);
}
// Pop-ups from your own {role, gift, out} at two TICK_ENDs. The caller keeps the present across a throw, as main.js does.
// far: you lost a crown where the server hands a stray conscript's on (main.js); anywhere else a teammate's C took it.
// melted: a present you lost as an Elf melted (meltedBy), so it was not delivered.
export function selfPopups(p, c, far = false, melted = false) {
  if (!p) return [];
  if (c.out) return p.out ? [] : [c.role === ROLE.QUEEN ? 'Melted! 10s' : p.gift ? 'Frozen 3s · present dropped' : 'Frozen 3s'];
  if (p.out) return []; // thawing
  if (c.role === ROLE.YETI && p.role !== ROLE.YETI) return ["Suit up! You're a Yeti"];
  if (c.role === ROLE.QUEEN && p.role !== ROLE.QUEEN) return ["Crowned! You're the Queen"];
  if (c.role === ROLE.ELF && p.role === ROLE.YETI) return ['Wrapped! Back to Elf'];
  if (c.role === ROLE.ELF && p.role === ROLE.QUEEN) return [far ? "Crown passed on: stay near Santa's ring" : 'Crown passed to a teammate'];
  if (c.role === ROLE.ELF && p.role === ROLE.ELF && c.gift !== p.gift) return [c.gift ? '+1 present' : melted ? 'Present melted' : 'Delivered!'];
  return [];
}

// Your present melts 1200 ticks after the pickup; warn with 15 s (300 ticks) left, but not with the wipe (end) 200
// ticks or less away: nothing melts in the truce, and the wipe takes the present.
export const MELT_TICKS = 1200, MELT_WARN_TICKS = 900;
// The pickup tick of your own present: set on the TICK_END where an Elf's flags go from code 0 to 1, cleared when it is gone.
// A present still held MELT_TICKS after its pickup melted and was picked up again in that tick (in Santa's ring): the
// flags never showed the gap, so the pickup tick moves on by MELT_TICKS.
export const pickedAtNext = (p, c, tick, at) =>
  (c.role !== ROLE.ELF || !c.gift ? null : p && !p.gift ? tick : at != null && tick - at >= MELT_TICKS ? at + MELT_TICKS : at);
// A present picked up at `at` (pickedAt, still the pickup tick when it goes) that is gone at `tick` melted.
export const meltedBy = (at, tick) => at != null && tick - at >= MELT_TICKS;
export const meltWarnDue = (at, tick, end) => at != null && end - tick > TRUCE && tick - at >= MELT_WARN_TICKS && tick - at < MELT_TICKS;

export const fmtClock = (ticks) => { const s = Math.max(0, Math.ceil(ticks / 20)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
// n: the round number, 0 for the warm-up, null until the first ROUND_BOARD names it.
export const clockLine = (n, left) => `${n === 0 ? 'Warm-up · ' : n ? `Round ${n} · ` : ''}${fmtClock(left)} left`;
const short = (i) => TEAMS[i & 3].name.replace(/^(Team|The) /, '');
const mid = (i) => TEAMS[i & 3].name.replace(/^The /, 'the '); // mid-sentence
// One SCORES event as a ticker line (kinds 5-10). names(id) -> player name or ''.
export function eventText(e, names) {
  const who = `${names(e.id) || 'Someone'} (${short(e.team)})`;
  if (e.kind === 7) return `Santa's sleigh loads up for ${mid(e.team)}!`;
  if (e.kind === 8) { const q = mid(e.team >> 4); return `${who} toppled ${q}${q.endsWith('s') ? "'" : "'s"} Queen!`; }
  if (e.kind === 10) return `BLIZZARD! Everyone made it snow: ${e.x} presents and topples`;
  if (e.kind === 9) { const n = e.id ? names(e.id) : ''; return `${TEAMS[e.team & 3].name} win by ${PATHS[e.x & 3]}${n ? `, thanks to ${n}` : ''}!`; }
  return `${who} triggered ${(TIER_NAMES[e.kind - 1] || 'a throw').toUpperCase()}!`;
}

// Hit labels over your victims (spec 14.9 hit-confirm): a pop from 1.4x to 1x in 180 ms, a hold (1.5 s for TOPPLED, so a
// topple is never missed), then a 20-px rise and fade over 900 ms.
const LABELS = 8, POP_IN = 180, POP_OUT = 900;
const LABEL = { freeze: ['FROZEN', 'FROZE', '#6cc4ff', 22, 0], wrap: ['WRAPPED', 'WRAPPED', null, 22, 0], topple: ['TOPPLED', 'TOPPLED', '#ffd23f', 32, 1500] }; // one hit, merged, colour (null: your team's), px, hold ms
// A label's opacity t ms after its pop starts: 0 once it has faded.
export const labelAlpha = (kind, t) => Math.max(0, 1 - Math.max(0, (t - POP_IN - LABEL[kind][4]) / POP_OUT));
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
//  wipeIn (ticks to the wipe: the truce in the last 200), foeYeti (the nearest enemy Yeti in view {x, y, team}, or null),
//  crownsAll (every team's crowns), share (painted cells in Santa's ring by team), start and end (the round's, as Hud's)}
const dist = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
const liftIn = (tick) => JUMP - (tick % JUMP); // ticks to the next drop jump
// Whether Santa's lift-off at jump tick j loads a sleigh: not in a truce, nor in a round's first 600 ticks (game/rounds.rs).
export const liftLoads = (j, start, end) => (j >= end ? j - end >= NO_LOAD : j < end - TRUCE && j - start >= NO_LOAD);
// Where to go: 'ring' (Santa's ring), 'next' (Santa's next rooftop) or 'queen' (your Queen). A next drop on the ring's
// rooftop is the same place, so the goal stays the ring.
export function goalFor(st) {
  if (st.gift && st.queen) return dist(st, st.queen) > 300 && st.tick % JUMP < 600 ? 'ring' : 'queen'; // after a jump she heads for the new ring
  return st.role === ROLE.ELF && !st.gift && st.next && dist(st, st.ring) / SPEED > liftIn(st.tick) / 20 && !sameRoof(st.ring, st.next) ? 'next' : 'ring';
}
const left = (at, n, tick) => Math.max(0, (at ?? tick) + n - tick);
// The lift-off rush: your team's share of Santa's painted ring against the best rival's, `left` ticks before he lifts
// off. You lead only on more cells: a tie loads no sleigh.
export function rushText(share, team, left) {
  const t = team & 3, rival = [0, 1, 2, 3].filter((i) => i !== t).reduce((a, i) => (share[i] > share[a] ? i : a)), mine = ringPct(share, t), theirs = ringPct(share, rival);
  return share[t] > share[rival] ? `Lift-off ${fmtClock(left)}: you lead Santa's ring ${mine}% to ${theirs}%, keep splatting`
    : `Lift-off ${fmtClock(left)}: splat Santa's ring! ${short(t)} ${mine}% vs ${short(rival)} ${theirs}%`;
}
// The carrier line's other use of a present, when the Yeti Pass is at most twice as far as her Queen (or the ring): too
// late (the round wipes within the walk plus 20 s), a suit, or when the empty pass refills.
function passOption(st) {
  const to = st.queen ?? st.ring;
  if (st.role !== ROLE.ELF || !st.pass || !to || dist(st, st.pass) > 2 * dist(st, to)) return '';
  const secs = Math.round(dist(st, st.pass) / SPEED);
  return st.wipeIn < secs * 20 + SUIT_UP ? ' · too late to suit up' : st.suits > 0 ? ` · or Yeti Pass ${secs} s (${st.suits} suit${st.suits === 1 ? '' : 's'})`
    : ` · Yeti Pass refills in ${fmtClock(refillIn(st.tick))}`;
}
const DIRECTOR = [ // in priority order; each gives its line, or null when it does not apply
  (st) => st.out && (st.role === ROLE.QUEEN ? `Melted: back in ${Math.ceil(left(st.outAt, MELTED, st.tick) / 20)} s` : `Frozen: thaw in ${(left(st.outAt, FROZEN, st.tick) / 20).toFixed(1)} s`),
  (st) => st.wipeIn <= TRUCE && `Truce: Fresh Snowfall in ${fmtClock(st.wipeIn)}`, // nothing scores in the truce
  (st) => st.gift && `Deliver: ${goalFor(st) === 'queen' ? `Queen ${Math.round(dist(st, st.queen) / SPEED)} s away` : "meet your Queen at Santa's ring"}` // as the arrow says
    + ` · melts ${fmtClock(left(st.pickedAt, MELT_TICKS, st.tick))}${passOption(st)}`,
  (st) => st.foeYeti && (st.role === ROLE.QUEEN ? `Enemy Yeti ${Math.round(dist(st, st.foeYeti) / SPEED)} s away: it topples you, keep moving`
    : st.role === ROLE.ELF && !st.gift ? `Splat that Yeti (green arrow): +100${st.crownsAll?.[st.foeYeti.team] === st.crownsToWin - 1 ? ' · one topple from winning!' : ''}` : null),
  (st) => st.role === ROLE.ELF && !st.gift && st.share && st.ring && liftIn(st.tick) <= 200 && liftLoads(st.tick + liftIn(st.tick), st.start, st.end)
    && dist(st, st.ring) <= st.ring.r + 120 && rushText(st.share, st.team, liftIn(st.tick)), // the last 10 s before a lift-off that loads a sleigh
  (st) => st.role === ROLE.ELF && st.lastPick != null && st.tick - st.lastPick < PICK && `Next present in ${fmtClock(st.lastPick + PICK - st.tick)}${st.volunteer ? '' : ' · or press C to be Queen'}`,
  (st) => st.role === ROLE.ELF && !st.volunteer && st.ring && dist(st, st.ring) <= 400 && "Press C: be your team's Queen",
  (st) => st.role === ROLE.ELF && !st.gift && st.ring && dist(st, st[goalFor(st)] ?? st.ring) / SPEED > 20 && `Hold Space as you walk: your splats paint snow for ${mid(st.team)}`,
  (st) => (st.role === ROLE.QUEEN ? (st.volunteer ? `Walk into teammates carrying gift boxes: stocking ${st.stocking}/${st.target}` : "Stay near Santa's ring, or press C to keep the crown")
    : st.role === ROLE.YETI ? `Hunt enemy Queens (gold halos): ${st.crowns}/${st.crownsToWin} topples`
      : st.ring && goalFor(st) === 'next' ? "Head for Santa's next rooftop (big arrow)" : "Grab a present in Santa's ring"),
];
// The director line {cond (1-9), at, text}: the first condition that holds wins. A line holds at least 3 s against a less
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
const UPS = { [ROLE.ELF]: 'ELVES', [ROLE.YETI]: 'YETIS', [ROLE.QUEEN]: 'QUEENS' };
export const badgeText = (r, team, out) =>
  `You: ${up(r)} (${short(team)}${out ? (r === ROLE.QUEEN ? ', melted' : ', frozen') : ''}), beats ${up(ROLES.find((x) => beats(r, x)))}, fears enemy ${UPS[ROLES.find((x) => beats(x, r))]}`;
const VERB = { [ROLE.ELF]: 'Wrap', [ROLE.YETI]: 'Topple', [ROLE.QUEEN]: 'Freeze' };
const prey = (r) => ROLES.find((x) => beats(r, x)), foe = (r) => ROLES.find((x) => beats(x, r));
// The role card's and the role-change banner's beats line.
export const beatsLine = (r) => `${VERB[r]} ${UPS[prey(r)]} · Run from ${UPS[foe(r)]}`;
const youAre = (r) => `YOU'RE ${r === ROLE.ELF ? 'AN' : 'A'}`;
// A director line as a prompt: the key drawn as a pixel keycap (C or SPACE) and the text after it. A line that only
// mentions C later on (the waiting line's "or press C") gets no keycap.
export function promptKey(text) {
  if (text.startsWith('Press C')) return { key: 'C', text: text.replace(/^Press C:?\s*/, '') };
  if (text.startsWith('Hold Space')) return { key: 'SPACE', text: `Hold${text.slice(10)}` };
  return { key: /^Splat\b/.test(text) ? 'SPACE' : null, text };
}
// The round board's rows {n, name, team, points, you}: the top 5, then your own row when you are lower: your board row,
// else your rank and points from SCORES. shortcut: the board has no ids, so you are found by name; a namesake can stand in.
export function boardRows(rows, name, rank, points, team = 0) {
  const out = rows.slice(0, 5).map((r, i) => ({ n: i + 1, name: r.name, team: r.team, points: r.points, you: !!name && r.name === name }));
  if (!name || out.some((r) => r.you)) return out;
  const i = rows.findIndex((r) => r.name === name);
  if (i >= 0) out.push({ n: i + 1, name, team: rows[i].team, points: rows[i].points, you: true });
  else if (rank) out.push({ n: rank, name, team, points, you: true });
  return out;
}
const ORDERS_LINE = { [ROLE.ELF]: "Follow the big arrow to Santa's ring and grab a present", [ROLE.QUEEN]: "Santa crowned you Queen! Stay near Santa's ring to meet your carriers", [ROLE.YETI]: 'Hunt enemy Queens (gold halos)' };
// The first-orders card's two lines; next: the goal arrow points at Santa's next rooftop.
export const ordersText = (r, team, next = false) =>
  [`You're ${r === ROLE.ELF ? 'an' : 'a'} ${up(r)} on ${mid(team)}`, next ? "Follow the big arrow to Santa's next rooftop" : ORDERS_LINE[r]];
// The join callout when Santa's ring lifts off before you could reach it: secs to walk to the next ring (to Santa's ring
// when same, a bounce onto its rooftop), where he lands in `lift` ticks.
export const calloutText = (secs, lift, same) => (same ? `Santa lands on this rooftop again in ${fmtClock(lift)}: ${secs} s walk`
  : `Santa's next rooftop: ${secs} s walk, lands in ${fmtClock(lift)}. Follow the big arrow`);
// What C says instead of sending CROWN, or null to send it: a volunteer's crown, yours or another's, stays put, and
// the server ignores a player who is out. A conscript Queen's CROWN makes her a volunteer. Crowning takes your present,
// so a carrier's first C only warns; armed: a second C within 2 s of it, which sends.
export const crownRefusal = (role, volunteer, out, gift = false, armed = false) =>
  volunteer ? (role === ROLE.QUEEN ? "You're already the Queen" : 'Your crown is taken by a volunteer') : out ? 'Thaw out first'
    : gift && !armed ? 'C again to be Queen: you lose your present' : null;
// Whether a volunteer holds your team's crown: the SCORES bit (scVol, from SCORES tick scTick), or you, a Queen whose C
// went at tick crownAt, after that SCORES (the next one shows the bit up to 40 ticks later).
export const isVolunteer = (scVol, role, crownAt, scTick) => scVol || (role === ROLE.QUEEN && crownAt > scTick);
// The crown across a drop: the round start `start` when you drop as your team's volunteer Queen and not melted (an
// automatic C must not end a melt), else null. A restore presses C again only in that round: the wipe resets roles (14.8).
export const crownBackAt = (role, volunteer, out, start) => (role === ROLE.QUEEN && volunteer && !out ? start : null);
export const recrown = (back, start) => back !== null && back === start;
// Each TICK_END after the C a restore sent at tick crownAt: 'ok' once you are Queen, 'taken' when a SCORES newer than that
// C (bit scVol, tick scTick) shows a volunteer and you are not, else null (wait on). A throw showing keeps the last role
// (decodeFlags), so that TICK_END decides nothing; a SCORES from before the drop has the bit but is not news.
export const crownWaitDone = (role, throwing, scVol, scTick, crownAt) =>
  throwing ? null : role === ROLE.QUEEN ? 'ok' : scVol && scTick > crownAt ? 'taken' : null;
// The shared top-centre slot shows one item {kind, pri, end (tick)} at a time: the highest priority still live.
export function slotTop(items, tick) {
  let top = null;
  for (const q of items) if (q.end > tick && (!top || q.pri > top.pri)) top = q;
  return top;
}
// A label {text, k, w}: the old one while the text is the same, so it keeps its measured width w (at font size k).
const keep = (old, text) => (old?.text === text ? old : { text, k: 0, w: 0 });

// ---- the announcer: a banner and a sting for round-defining beats, worked out from SCORES and the round clock (0 wire
// bytes). Kinds, commonest first: of beats that fire together the rarest wins, and the rarest queued shows first. The round
// win's banner is the truce banner, so the win gets only its sting (Hud.think).
const BEATS = ['topple', 'sleigh', 'lead', 'match', 'blizzard', 'final'];
const SHOW = 50, STALE = 100, LEAD_GAP = 400, FINAL = 600, CAP = 3; // ticks: a banner's 2.5 s, the oldest beat still shown, a lead change's quiet time, the last 30 s; the queue's size
const rarity = (b) => BEATS.indexOf(b.kind);
export class Announcer {
  constructor() { this.reset(); }
  // WELCOME, a join or a rejoin: the next SCORES and clock reading only set state (the late-join baseline).
  reset() { this.primed = false; this.left = null; this.round(); }
  // A new round: no stocking leader nor match point yet, and nothing left to say.
  round() { this.lead = null; this.leadAt = -Infinity; this.seen = new Set(); this.clear(); }
  clear() { this.q = []; this.cur = null; }
  // Beats that fired together at `tick`: the rarest replaces any of its kind in the queue, which keeps its CAP rarest.
  push(beats, tick) {
    if (!beats.length) return;
    const b = beats.reduce((a, c) => (rarity(c) > rarity(a) ? c : a));
    this.q = this.q.filter((q) => q.kind !== b.kind);
    this.q.push({ ...b, t: tick });
    this.q.sort((x, y) => rarity(y) - rarity(x));
    this.q.length = Math.min(this.q.length, CAP);
  }
  // The banner starting at `tick`, else null: one every SHOW ticks at most, the rarest queued under STALE ticks old.
  next(tick) {
    if (this.cur && tick - this.cur.at < SHOW) return null;
    this.q = this.q.filter((q) => tick - q.t < STALE);
    const b = this.q.shift();
    return (this.cur = b ? { ...b, at: tick, k: 0, w: 0 } : null);
  }
}
const is = (t, one, many) => (TEAMS[t].name.startsWith('The ') ? many : one);
const say = (kind, t, big, small) => ({ kind, color: TEAMS[t].color, lines: [big, small] });
// The beats in SCORES m: topples, sleigh loads and the shared Blizzard, a team's first match point of the round, and a new stocking leader
// (not the round's first) on a quarter of the target, LEAD_GAP after the last. a: the Announcer, whose round state it keeps.
export function scoreBeats(a, m, targets, names) {
  const out = [], s = m.stocking, top = Math.max(...s), lead = top > 0 && s.indexOf(top) === s.lastIndexOf(top) ? s.indexOf(top) : null;
  for (const e of m.events) {
    if (e.kind === 8) out.push(say('topple', e.team & 3, 'QUEEN TOPPLED!', eventText(e, names)));
    if (e.kind === 7) out.push(say('sleigh', e.team & 3, 'SLEIGH LOADED!', eventText(e, names)));
    if (e.kind === 10) out.push({ kind: 'blizzard', color: INK, lines: ['BLIZZARD!', `Everyone made it snow: ${e.x} presents and topples from every team`] });
  }
  for (const t of matchPoint(m, targets)) {
    if (a.seen.has(t)) continue;
    a.seen.add(t);
    const n = m.target - s[t], [why, act] = m.crowns[t] === targets.crowns - 1 ? ['one topple', 'Elves, splat their Yeti! Queens, keep moving']
      : m.loads[t] === targets.loads - 1 ? ['one sleigh load', "out-paint them in Santa's ring before lift-off"] : [`${n} present${n === 1 ? '' : 's'}`, 'Queens, freeze their carriers'];
    out.push(say('match', t, 'MATCH POINT!', `${TEAMS[t].name} ${is(t, 'is', 'are')} ${why} from winning: ${act}`)); // and how to stop it
  }
  if (lead !== null && lead !== a.lead) {
    if (a.lead !== null && top * 4 >= m.target && m.tick - a.leadAt >= LEAD_GAP) {
      a.leadAt = m.tick;
      out.push(say('lead', lead, 'LEAD CHANGE!', `${TEAMS[lead].name} ${is(lead, 'takes', 'take')} the stocking lead, ${top}/${m.target}`));
    }
    a.lead = lead;
  }
  const first = !a.primed;
  a.primed = true;
  return first ? [] : out;
}

export class Hud {
  // names(id) -> player name or ''; sting(kind): plays the announcer's sting for a beat kind or 'win'.
  constructor(names, sting = () => {}) {
    this.names = names; this.sting = sting;
    this.pa = new Announcer();
    this.targets = { crowns: 3, loads: 3 };
    this.n = 0; this.start = 0; this.end = 600; // the round: its number (0 the warm-up, null until ROUND_BOARD names it), first tick, wipe tick
    this.s = null; this.win = null; // this round's latest SCORES and WIN event
    this.shown = [0, 0, 0, 0]; // animated territory values
    this.frost = 0; this.board = []; this.boardRound = null; this.ticker = []; this.pops = [];
    this.boxes = []; // the panels last drawn, [x, y, w, h] in device px: world labels and arrows keep clear of them (main.js)
    this.plate = null; // the director plate last drawn, [x, y, w, h] with its pointer, or null: world labels keep clear of it too
    this.labels = []; this.bonus = 0; this.bonusTick = 0; // hit labels, and merit shown before a SCORES from its tick has it
    // what now, rebuilt every 10 ticks by think(): the goal, arrow labels, director line, badge, lift-off label, the top-centre
    // slot's items, and the first-orders card {at, end, join, wasIn, callout} from WELCOME or the last wipe
    this.thinkAt = -Infinity; this.goal = null; this.arrows = { ring: null, next: null, pass: null, queen: null };
    this.line = null; this.badge = null; this.lift = null; this.slot = []; this.orders = null; this.joinTick = -Infinity;
  }
  hello(m) {
    this.thinkAt = -Infinity; // it can move you to another team (a TEAM_PICK or RESUME reply): the card and badge follow at once
    if (m.roundOffset + m.roundLen <= this.start) return; // a late one from before the wipe (a TEAM_PICK reply)
    if (m.roundOffset !== this.start) this.n = m.roundOffset === 0 ? 0 : null; // only the warm-up starts at 0
    this.start = m.roundOffset; this.end = m.roundOffset + m.roundLen; this.targets = m.targets;
  }
  // Fresh Snowfall: the next round starts at `at`, at full length until a WIN says otherwise.
  next(at) {
    this.s = null; this.win = null;
    this.start = at; this.end = at + ROUND_CAP;
    if (this.n !== null) this.n++;
    this.pa.round();
    this.arm(at);
  }
  // The first-orders card for 8 s from tick `at`: WELCOME (join, which also checks Santa's ring is in reach) or a wipe. An
  // older wipe (a roll on stale defaults before GAME_HELLO) does not replace it. WELCOME also resets the announcer.
  arm(at, join = false) {
    if (join) this.pa.reset();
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
      let warm = false; // a Snow Day WIN for the warm-up: the warm-up must not announce a win
      if (e.kind === 9) { // an instant win's wipe is ahead; a Snow Day WIN comes on the wipe tick, for the round it ended
        const wipe = unwrapWipe(m.tick, e.y), w = { team: e.team & 3, path: e.x & 3, id: e.id };
        if (wipe > this.start) { this.win = w; this.end = wipe; } // a Snow Day WIN: its result showed in the truce
        warm = w.path === 3 && (wipe > this.start ? this.n : this.n - 1) === 0; // n null: unknown, kept
      }
      if (!warm && tickerKeeps(e, selfId, near)) this.ticker.push({ text: eventText(e, this.names), team: e.team & 3, at: time });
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
    this.pa.push(scoreBeats(this.pa, m, this.targets, this.names), m.tick);
    this.thinkAt = -Infinity; // the next TICK_END thinks again: the banner, director line and badge agree with the pips
    return fresh;
  }
  // ROUND_BOARD names the round; tick: the newest tick the frame can be from. A round past ours means we are at, or
  // missed, a wipe: true when the round changed.
  onBoard(m, tick) {
    this.board = m.rows; this.boardRound = m.round;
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
  // Your first delivery of a round, with no volunteer on your team: offer the crown for 6 s from tick t.
  offerCrown(t, team) {
    this.put('offer', { pri: 1, end: t + 120, lines: ["Be your team's Queen: press C", "Walk into carriers to fill the stocking. You're the one who wins it"], chip: TEAMS[team].color, keyC: true });
  }
  // What now, on a 10-tick cadence (never per frame): every string here is rebuilt at most twice a second and measured
  // again only when its text changes. st: as for goalFor and director, without held.
  think(st) {
    const t = st.tick;
    if (t < this.thinkAt) return;
    this.thinkAt = t + THINK;
    const a = this.arrows, secs = (p) => Math.round(dist(st, p) / SPEED), lift = liftIn(t);
    const same = !!st.ring && !!st.next && sameRoof(st.ring, st.next), late = !!st.ring && dist(st, st.ring) / SPEED > lift / 20; // a bounce; Santa lifts off first
    this.goal = st.ring ? goalFor(st) : null;
    a.ring = st.ring && keep(a.ring, `Santa's ring: ${secs(st.ring)} s${same && late ? ` (lands again ${fmtClock(lift)})` : ''}`);
    a.next = st.next && keep(a.next, `Santa's next rooftop: ${secs(st.next)} s (lands ${fmtClock(lift)})`);
    // the pass arrow only for a carrier who can still use a suit: suits left, or the mid refill lands before she would
    const walk = st.pass ? secs(st.pass) * 20 : 0;
    a.pass = st.pass && st.role === ROLE.ELF && st.gift && this.end - t >= walk + SUIT_UP && (st.suits > 0 || (t % JUMP < PASS_REFILL_AT && refillIn(t) <= walk))
      ? keep(a.pass, `Yeti Pass: ${secs(st.pass)} s`) : null;
    a.queen = st.role === ROLE.ELF && st.queen ? keep(a.queen, `Your Queen: ${secs(st.queen)} s`) : null; // a Queen's own SCORES position is up to 2 s old
    this.lift = keep(this.lift, `Santa lifts off ${fmtClock(lift)}${liftLoads(t + lift, this.start, this.end) ? '' : ' (no sleigh this time)'}`);
    this.line = director({ ...st, held: this.line, wipeIn: this.end - t, start: this.start, end: this.end });
    this.badge = keep(this.badge, badgeText(st.role, st.team, st.out));
    // a role change in this round (not the wipe's reset, nor your first think): the big banner for 2.5 s, unless the
    // first-orders card is up, whose first line already names your new role
    const me = this.was;
    if (me && me.start === this.start && me.role !== st.role && !(this.orders && t < this.orders.end)) this.put('role', { pri: 2.5, end: t + SHOW, lines: [`${youAre(st.role)} ${up(st.role)}!`, beatsLine(st.role)], chip: TEAMS[st.team & 3].color });
    this.was = { role: st.role, start: this.start };
    const b = banner(t, this);
    this.put('banner', b && { pri: 3, end: this.end, lines: bannerText(b, this.end - t, b.id ? this.names(b.id) : ''), color: b.team === undefined ? INK : TEAMS[b.team].color });
    // the announcer: in the truce only the win's sting, as it starts; else the last 30 s once, and the next banner, low
    // when the goal is above you (the arrow points up), so it never covers the goal arrow
    const pa = this.pa, was = pa.left, tgt = st[this.goal];
    pa.left = this.end - t;
    if (b) {
      if (was > TRUCE && b.team !== undefined) this.sting('win');
      pa.clear();
    } else {
      if (was > FINAL && pa.left <= FINAL) pa.push([{ kind: 'final', color: INK, lines: ['LAST 30 SECONDS!', 'Christmas Truce at 0:10: the most snow painted wins Snow Day'] }], t);
      const n = pa.next(t);
      if (n) { n.up = !!tgt && tgt.y < st.y; this.sting(n.kind); }
    }
    const o = this.orders;
    if (!o || !st.ring || !st.next) return;
    const inRing = dist(st, st.ring) <= st.ring.r;
    if (o.wasIn === null && o.join && late) o.callout = t + CALLOUT; // Santa's ring is out of reach at join
    if (inRing && o.wasIn === false) o.end = t; // cut short when you enter the ring
    o.wasIn = inRing;
    this.put('callout', t < o.callout && { pri: 2, end: o.callout, lines: [calloutText(secs(same ? st.ring : st.next), lift, same), ''] });
    this.put('card', t < o.end && { pri: 1, end: o.end, lines: ordersText(st.role, st.team, this.goal === 'next'), chip: TEAMS[st.team].color });
  }
  // The frame's one layout pass, before the world's labels are placed (main.js runs it from render.draw): the fixed panels
  // (team panel and its tags, badge, round board, ticker, role card, minimap), then the director plate, the top-centre
  // slot, the announcer and the toast, each 2 HUD pixels clear of everything before it, shrinking or wrapping before it
  // would overlap. v and o as for draw. Returns the plan draw() paints; its cover is every rect laid out but you, for the
  // world labels, arrows and names to keep clear of.
  layout(v, o) {
    const u = Math.max(0.8, v.h / 1080), q = Math.max(2, pixelScale(v.h) - 1), tick = o.tick, c = clock(tick, this.end), s = this.s, me = o.self;
    const fit = (str, want, max) => { let sc = want; while (sc > 1 && measure(str, sc) > max) sc--; return sc; }; // the biggest whole scale that fits
    const m = Math.round(16 * u) + (v.inset || 0), X = (n) => m + n * q; // inset: clear of the TV frame when it is on
    const mp = matchPoint(s, this.targets), cr = this.targets.crowns || 0, ld = this.targets.loads || 0, CX = 118, LX = CX + 6 * cr + 3, PW = LX + Math.max(6 * ld + 2, 39); // SLEIGH and 3 pixels of panel after it
    const L = { u, q, m, c, mp, cr, ld, CX, LX, PW, tags: [] }, boxes = [[m, m, PW * q, 63 * q]];
    TEAMS.forEach((t, i) => { // WON / MATCH POINT beside a team's row
      const y = X(13 + 10 * i), tag = s?.win?.team === i ? ['WON', t.color] : mp.includes(i) ? ['MATCH POINT', '#c81e1e'] : null;
      if (!tag) return;
      const w = measure(tag[0], q) + 4 * q;
      L.tags.push({ y, w, text: tag[0], color: tag[1] }); boxes.push([X(PW + 4), y - q, w, 9 * q]); // 4 pixels off the panel, so the two never read as one
    });
    const BW = 124, rx = v.w - m - BW * q;
    boxes.push([rx, m, BW * q, 44 * q]);
    Object.assign(L, { BW, rx, rows: null });
    if (this.board.length) { // under a header row while it is still last round's (a new round's board comes up to 200 ticks after the wipe)
      L.old = this.boardRound < this.n ? 1 : 0; L.rows = boardRows(this.board, me?.name, s?.rank, (s?.points ?? 0) + this.bonus, (me?.team ?? 0) & 3); L.by = m + 46 * q;
      boxes.push([rx, L.by, BW * q, (5 + (L.rows.length + L.old) * 10) * q]);
    }
    // the ticker, bottom left over the role card, its plate 4 HUD pixels over the card
    const CH = 41 * q, cy = v.h - m - CH;
    this.ticker = this.ticker.filter((e) => o.time - e.at < 9000);
    const tickTop = cy - 4 * q - this.ticker.length * 11 * q, tw = Math.max(0, ...this.ticker.map((e) => measure(e.text, q) + 2 * q));
    Object.assign(L, { CH, cy, tickTop });
    if (me) { // the role card, as wide as its words
      const r = me.role ?? ROLE.ELF, [h1, h2] = beatsLine(r).split(' · '), wx = 37 + measure(youAre(r));
      L.cw = Math.max(wx + measure(up(r), 2), 45 + Math.max(measure(h1), measure(h2))) + 4;
      boxes.push([m, cy, L.cw * q, CH]);
    }
    // minimap: the paint canvas, enlarged for the territory reveal in the Snow Day truce, where the map is the result (not
    // after an instant win, whose win byte is set, nor in the warm-up, which has no winner, nor in your first 10 s)
    const big = c.truce && !s?.win && this.n !== 0 && tick - this.joinTick >= REVEAL;
    L.ms = 150 * u; L.mx = v.w - m - L.ms; L.my = v.h - m - L.ms;
    if (!big) boxes.push([L.mx - q, L.my - q, L.ms + 2 * q, L.ms + 2 * q]); // the big truce map is sized later, under the truce banner
    this.boxes = boxes;
    const lay = tw ? [...boxes, [m, tickTop, tw, cy - 6 * q - tickTop]] : [...boxes], G = 4 * q, top0 = me ? (v.you ? v.you.y0 : v.sy(me.y) - 30 * v.k) : v.h / 2;
    const full = [m, m, v.w - m, v.h - m];
    let youAt = -1;
    if (me) { const x0 = v.you ? v.you.x0 : v.sx(me.x) - 12 * v.k, x1 = v.you ? v.you.x1 : v.sx(me.x) + 12 * v.k; youAt = lay.push([x0, top0, x1 - x0, (v.you?.y2 ?? v.sy(me.y) + 4 * q) - top0]) - 1; } // you: your tag down to your shadow ring
    const cx = v.w / 2;
    // the lift-off label and its bar when they cannot sit over Santa's ring (v.lift: their size, from render.js): a fixed
    // piece at the top centre, centred in the free run between the panels and tags on that row, else the nearest spot
    // under them in the top half, 3 HUD pixels clear; everything movable below is laid out around it
    L.lift = null;
    if (v.lift) {
      const { w: lw, h: lh } = v.lift, B = [m, m, v.w - m, v.h / 2], S = v.S || 1;
      let at = clearSpot(lay, B, lw, lh, cx - lw / 2, m, 3 * q, true);
      if (at) {
        const row = lay.filter(([, ry, , rh]) => ry < at[1] + lh && at[1] < ry + rh);
        const l = Math.max(m, ...row.filter(([rx, , rw]) => rx + rw <= at[0]).map(([rx, , rw]) => rx + rw)), r = Math.min(v.w - m, ...row.filter(([rx]) => rx >= at[0] + lw).map(([rx]) => rx));
        at = [(l + r - lw) / 2, at[1]];
      } else at = clearSpot(lay, B, lw, lh, cx - lw / 2, m, 3 * q);
      if (at) { L.lift = [Math.round(at[0] / S) * S, Math.ceil(at[1] / S) * S, lw, lh]; lay.push(L.lift); } // whole buffer pixels
    }
    // the top-centre slot, one item at a time: the truce banner (a win's celebration up to the wipe, naming who sealed it,
    // or the frozen result in the Snow Day truce), else the role-change banner, the join callout, the first-orders card or
    // the crown offer
    const top = slotTop(this.slot, tick);
    // A big line over a small one in white-outlined text on a snow plate (so amber reads on pale snow and on paint), its
    // big line's foot wanted at y0 on the centre line: the biggest scale (3 HUD pixels down to 1) whose block has a clear
    // spot inside bounds B, the small line on one line, else wrapped to the big one's width; with none, the smallest
    // anywhere clear on screen. grow: drawn that much bigger than laid out (the announcer's pop).
    const shout = (hi, sub, color, y0, B, grow = 0) => {
      const s2 = fit(sub, q, v.w * 0.94 - 4 * q);
      let ls, sc, w, h, at = null;
      for (sc = fit(hi, 3 * q, v.w * 0.94 - 4 * q); ; sc--) {
        const hw = measure(hi, sc);
        for (let k = 0; k < 2 && !at; k++) {
          ls = k ? wrap(sub, Math.max(1, Math.floor(hw / s2))) : [sub];
          w = Math.max(hw, ...ls.map((l) => measure(l, s2))) + 2 * sc + 4 * q; h = 8 * sc + 4 * q + ls.length * 9 * s2 - s2 + 4 * q;
          at = clearSpot(lay, B, w, h, cx - w / 2, y0 - 8 * sc - 2 * q, G);
        }
        if (at || sc <= q) break;
      }
      const [bx, by] = at || clearSpot(lay, full, w, h, cx - w / 2, y0 - 8 * sc, G)
        || clearSpot(boxes, full, w, h, cx - w / 2, y0 - 8 * sc, G) || [cx - w / 2, y0 - 8 * sc]; // over a movable piece before a panel
      lay.push([bx, by, w, h]);
      return { kind: 'shout', hi, ls, color, sc, s2, bx, by, w, h, grow };
    };
    // the truce banner first, over you (or anywhere in the top half over the truce map, which covers you): it outranks
    // the director plate, which lays out round it
    L.slot = null;
    if (top?.kind === 'banner') L.slot = shout(top.lines[0], top.lines[1], top.color, v.h * 0.16, [m, m, v.w - m, big ? v.h / 2 : top0 - G]);
    if (big) { // the reveal: the biggest square up to 0.6 of the short side, as near the centre as it fits clear of the panels and the banner (not you: it covers you)
      const others = lay.filter((_, i) => i !== youAt), min = Math.min(v.w, v.h);
      let ms = Math.floor(min * 0.6), at = null;
      for (; ms > min * 0.2 && !(at = clearSpot(others, full, ms + 2 * q, ms + 2 * q, (v.w - ms) / 2 - q, (v.h - ms) / 2 - q, G)); ms -= 2 * q);
      at ||= [(v.w - ms) / 2 - q, (v.h - ms) / 2 - q];
      Object.assign(L, { ms, mx: at[0] + q, my: at[1] + q });
      const r = [at[0], at[1], ms + 2 * q, ms + 2 * q];
      boxes.push(r); lay.push(r); // world labels, the plate and banners keep off it
    }
    // the director line as a prompt plate docked over your YOU tag, its key (C or SPACE) as a keycap: on one line if it
    // is short and fits beside the panels at that height, else in 2 or 3 balanced lines; with no room over your tag, the
    // nearest clear spot on screen (never onto a panel), its pointer only when it is over you
    L.popY = 0; L.plate = null; this.plate = null;
    let plateTop = Infinity;
    if (me) {
      const ax = v.sx(me.x);
      L.popY = top0 - 4 * q;
      if (this.line) {
        const pk = promptKey(this.line.text), kw = pk.key ? keyW(pk.key, q) + 3 * q : 0, over = [m, m, v.w - m, top0 - 4 * q];
        const one = kw + measure(pk.text, q) + 6 * q <= v.w / 2; // a long line on one row jumps across the screen as the text changes
        let lines, w, h, at = null;
        for (const [B, slide] of [[over, true], [over, false], [full, false]]) {
          for (let n = one ? 1 : 2; n <= 3 && !at; n++) {
            lines = n === 1 ? [pk.text] : wrapTo(pk.text, n);
            w = kw + Math.max(...lines.map((l) => measure(l, q))) + 6 * q; h = 15 * q + (lines.length - 1) * 9 * q;
            at = clearSpot(lay, B, w, h, ax - w / 2, top0 - h - 4 * q, G, slide);
          }
          if (at) break;
        }
        const [bx, by] = at || [Math.max(m, Math.min(v.w - m - w, ax - w / 2)), top0 - h - 4 * q], px = Math.max(bx + 2 * q, Math.min(bx + w - 3 * q, ax)), tip = by + h <= top0 - 4 * q;
        lay.push([bx, by, w, h]); this.plate = [bx, by, w, h + 2 * q];
        L.plate = { pk, kw, lines, bx, by, w, h, px, tip };
        if (tip) { L.popY = by - 4 * q; plateTop = by; }
      }
    }
    // pop-ups over the plate on ink plates, newest lowest, rising 3 pixels: laid out here, over their whole rise, so
    // names give way to them and banners keep off them; each at the nearest clear spot on screen, else left out
    this.pops = this.pops.filter((pp) => o.time - pp.at < POP_MS);
    L.pops = [];
    if (me) {
      const x = v.sx(me.x);
      for (let i = this.pops.length - 1; i >= 0; i--) { // newest first, so it gets the spot nearest you
        const pp = this.pops[i], t = o.time - pp.at, w = measure(pp.text, q) + 6 * q, y0 = L.popY - 11 * q - (this.pops.length - 1 - i) * 16 * q;
        const at = clearSpot(lay, full, w, 15 * q, x - w / 2, y0 - 3 * q, q); // its rise and the shadow under it
        if (!at) continue;
        L.pops.push({ text: pp.text, x: at[0] + w / 2, y: at[1] + 3 * q - 3 * q * (t / POP_MS), w, a: popAlpha(t) });
        lay.push([at[0], at[1], w, 15 * q]);
      }
    }
    // a panel's top: at 0.30h; raised clear of the director line while that stays under the team panel, else under you, over the ticker
    const dock = (ph) => { const y = v.h * 0.3 - ph / 2, up = plateTop - ph - 2 * q; return y <= up ? y : up >= m + 64 * q ? up : Math.min(v.h * 0.64, tickTop - ph - 2 * q); };
    // the slot panel at the nearest spot to its dock clear of all laid out so far, else over a movable piece before a panel
    const slotAt = (w, h) => {
      const at = clearSpot(lay, full, w, h, cx - w / 2, dock(h), G) || clearSpot(boxes, full, w, h, cx - w / 2, dock(h), G) || [cx - w / 2, dock(h)];
      lay.push([at[0], at[1], w, h]);
      return at;
    };
    const above = Math.min(plateTop, top0) - G;
    if (top?.kind === 'role') { // "YOU'RE A YETI!" over its beats line, on a panel edged in your team colour, docked
      // as the other slot panels (clear of the director line), and narrow enough to sit between the team panel and the badge
      const gap = 2 * Math.min(cx - (m + PW * q), rx - cx) - 4 * q, [hi, sub] = top.lines, sc = fit(hi, 2 * q, Math.min(v.w * 0.9, gap) - 12 * q);
      const w = Math.max(measure(hi, sc), measure(sub, q)) + 12 * q, h = 7 * sc + 21 * q, [px, py] = slotAt(w, h);
      L.slot = { kind: 'role', hi, sub, sc, w, h, px, py, chip: top.chip };
    } else if (top && top.kind !== 'banner') { // a panel at 0.30h: line 1 big after your team's chip (and the crown offer's C key after it), line 2 small
      const [l1, l2] = top.lines, chip = top.chip ? 11 * q : 0, kw = top.keyC ? keyW('C', q) + 3 * q : 0, sc = fit(l1, 2 * q, v.w * 0.9 - chip - kw), s2 = l2 ? fit(l2, q, v.w * 0.9) : q;
      const w1 = chip + measure(l1, sc) + kw, pw = Math.max(w1, l2 ? measure(l2, s2) : 0) + 12 * q, ph = 10 * q + Math.max(7 * sc, 12 * q) + (l2 ? 5 * q + 7 * s2 : 0), [px, py] = slotAt(pw, ph);
      L.slot = { kind: 'panel', l1, l2, chip: top.chip, keyC: top.keyC, sc, s2, w1, kw, pw, ph, px, py, ch: chip };
    }
    // the announcer's banner for 2.5 s, a size bigger as it pops in, fading out: high, above you and clear of the slot
    // panel, or low (under your feet, over the ticker) when the goal arrow points up; none in the truce, whose banner is the win's
    const a = this.pa.cur, f = a && !c.truce ? (tick - a.at) / SHOW : 1;
    L.ann = null;
    if (f >= 0 && f < 1) {
      const low = [m, (me ? v.sy(me.y) + 4 * q : v.h / 2) + G, v.w - m, v.h - m];
      L.ann = shout(a.lines[0], a.lines[1], a.color, a.up ? Math.min(v.h * 0.72, tickTop - 13 * q) : v.h * 0.16, a.up ? low : [m, m, v.w - m, above], f < 0.08 ? q : 0);
      L.ann.alpha = Math.min(1, (1 - f) * 5); // the last 0.5 s fades
    }
    // the toast (ui.js), last: white pixel text on a HUD plate at 0.86h, centred, wrapped to 90% of the width
    const msg = toastText();
    L.toast = null;
    if (msg) {
      const ls = toastLines(msg, v.w * 0.9, q), w = Math.max(...ls.map((l) => measure(l, q))) + 8 * q, h = 6 * q + ls.length * 9 * q - 2 * q;
      const [bx, by] = clearSpot(lay, full, w, h, cx - w / 2, v.h * 0.86 - h, G) || [cx - w / 2, v.h * 0.86 - h];
      lay.push([bx, by, w, h]);
      L.toast = { ls, bx, by, w, h };
    }
    L.cover = lay.filter((_, i) => i !== youAt);
    return L;
  }
  // overlay: g, view {w, h, k, sx, sy, you}, o {tick, time, paint (canvas), self, next, drop, makeCanvas (for the portrait)}.
  // Pixel style at full resolution: q device px per HUD pixel, the 5x7 font, panels with a 1-pixel ink border. L: this
  // frame's layout() (main.js runs it before the world's labels), else laid out here.
  draw(g, v, o, L = this.layout(v, o)) {
    const { u, q, m, c, CX, LX, PW, cr, ld, BW, rx, CH, cy } = L, s = this.s, me = o.self;
    const R = (col, x, y, w, h) => { g.fillStyle = col; g.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); };
    const T = (str, x, y, opt) => drawText(g, str, Math.round(x), Math.round(y), { scale: q, color: '#fff', ...opt });
    const panel = (x, y, w, h, edge = INK) => { R(edge, x, y, w, h); R(NAVY, x + q, y + q, w - 2 * q, h - 2 * q); R(NAVY_HI, x + q, y + q, w - 2 * q, q); };
    const keycap = (k, x, y) => drawKeycap(R, T, k, x, y, q, Math.floor(o.time / 500) % 2);
    const icon = (r, x, y) => { // a 9-pixel role icon: a Yeti's face, a crown, an Elf's hat
      const p = (col, a, b, w = 1, h = 1) => R(col, x + a * q, y + b * q, w * q, h * q);
      if (r === ROLE.YETI) { p(INK, 0, 0, 9, 8); p(YFACE, 1, 1, 7, 6); p(INK, 2, 3); p(INK, 6, 3); p(INK, 3, 5, 3, 1); p(BONE, -1, -2, 2, 3); p(BONE, 8, -2, 2, 3); }
      else if (r === ROLE.QUEEN) { p(INK, 0, 1, 9, 6); p(INK, 0, -1, 3, 3); p(INK, 3, -2, 3, 3); p(INK, 6, -1, 3, 3); p(GOLD, 1, 2, 7, 4); p(GOLD, 1, 0, 1, 2); p(GOLD, 4, -1, 1, 3); p(GOLD, 7, 0, 1, 2); p(RED, 4, 3); }
      else { p(INK, 2, 0, 5, 6); p(INK, 5, -2, 4, 3); p(INK, 0, 4, 9, 4); p(HAT, 3, 1, 3, 4); p(HAT, 6, -1, 2, 2); p('#fff', 1, 5, 7, 2); p(GOLD, 8, -2); }
    };
    const X = (n) => m + n * q;
    // team panel, top left: per team a colour chip, territory %, the stocking bar, crown and load pips, WON / MATCH POINT
    // tags beside it; the Snow Day clock under the rows
    for (let i = 0; i < 4; i++) this.shown[i] += ((s?.territory[i] || 0) - this.shown[i]) * 0.1;
    const sum = this.shown.reduce((a, b) => a + b, 0);
    panel(m, m, PW * q, 63 * q);
    T('LAND', X(12), X(3), { color: DIM }); T('STOCKING', X(39), X(3), { color: DIM }); icon(ROLE.QUEEN, X(CX), X(3)); T('SLEIGH', X(LX), X(3), { color: DIM });
    TEAMS.forEach((t, i) => {
      const y = X(13 + 10 * i), st = s?.stocking[i] || 0, ramp = teamRamp(i);
      if (me && (me.team & 3) === i) R(NAVY_HI, X(2), y - q, (PW - 4) * q, 9 * q); // your team
      R(INK, X(3), y, 7 * q, 7 * q); R(t.color, X(4), y + q, 5 * q, 5 * q);
      T(`${sum ? Math.round((100 * this.shown[i]) / sum) : 0}%`, X(35), y, { align: 'right' });
      R(INK, X(39), y, 32 * q, 7 * q); R(ramp.dark, X(40), y + q, 30 * q, 5 * q); R(t.color, X(40), y + q, Math.round(30 * Math.min(1, st / (s?.target || 1))) * q, 5 * q);
      T(`${st}/${s?.target || '-'}`, X(74), y, { color: DIM });
      for (let k = 0; k < cr; k++) { const col = k < (s?.crowns[i] || 0) ? GOLD : NAVY_HI, x = X(CX + 6 * k); R(col, x, y + 3 * q, 5 * q, 3 * q); for (const a of [0, 2, 4]) R(col, x + a * q, y + q, q, 2 * q); }
      for (let k = 0; k < ld; k++) { const on = k < (s?.loads[i] || 0), x = X(LX + 6 * k); R(on ? t.color : NAVY_HI, x, y + q, 5 * q, 5 * q); if (on) R('#fff', x + 2 * q, y + q, q, 5 * q); }
    });
    for (const t of L.tags) { R(INK, X(PW + 4), t.y - q, t.w, 9 * q); R(t.color, X(PW + 5), t.y, t.w - 2 * q, 7 * q); T(t.text, X(PW + 6), t.y, {}); }
    T(clockLine(this.n, c.left), X(4), X(54));
    // corner badge, top right: points, rank, frost points and players; the round board under it (top 5 and you)
    const Rx = (n) => rx + n * q;
    panel(rx, m, BW * q, 44 * q);
    T(`Points ${(s?.points ?? 0) + this.bonus}`, Rx(4), X(4), { color: GOLD });
    T(`Rank ${s?.rank || '-'}`, Rx(4), X(14));
    T(`Frost ${this.frost}`, Rx(4), X(24), { color: '#a8eaff' });
    T(`${s ? s.players.reduce((a, b) => a + b, 0) : 0} players`, Rx(4), X(34), { color: DIM });
    if (L.rows) {
      const { rows, old, by } = L;
      panel(rx, by, BW * q, (5 + (rows.length + old) * 10) * q);
      if (old) T(`${this.boardRound ? `Round ${this.boardRound}` : 'Warm-up'} final`, Rx(4), by + 4 * q, { color: DIM });
      rows.forEach((r, i) => {
        const y = by + (4 + (i + old) * 10) * q;
        if (r.you) R(NAVY_HI, Rx(2), y - q, (BW - 4) * q, 9 * q);
        T(`${r.n}. ${r.name.slice(0, 10)}`, Rx(4), y, { color: teamRamp(r.team & 3).light });
        T(String(r.points), Rx(BW - 4), y, { align: 'right' });
      });
    }
    // the ticker: light team text on a thin ink plate, so it reads on pale snow and on paint, aligned with the card's edge
    this.ticker.forEach((e, i) => {
      const y = cy - 4 * q - (this.ticker.length - i) * 11 * q + q; // 2 HUD pixels between plates
      R(INK, m, y - q, measure(e.text, q) + 2 * q, 9 * q);
      T(e.text, m + q, y, { color: teamRamp(e.team).light });
    });
    // the role card, bottom left: your portrait (frozen or melted while out), "YOU'RE AN ELF", and who you beat and run from
    if (me) {
      const r = me.role ?? ROLE.ELF, ramp = teamRamp(me.team & 3), [h1, h2] = beatsLine(r).split(' · '), lead = youAre(r), word = up(r), wx = 37 + measure(lead);
      const cw = L.cw, C = (n) => m + n * q, Cy = (n) => cy + n * q;
      panel(m, cy, cw * q, CH, ramp.light);
      R(INK, C(4), Cy(4), 26 * q, 32 * q); R(ramp.dark, C(5), Cy(5), 24 * q, 30 * q); R(SNOW_SH, C(5), Cy(30), 24 * q, 5 * q);
      if (o.makeCanvas) {
        const { w: sw, h: sh } = spriteSize(r), smooth = g.imageSmoothingEnabled;
        g.imageSmoothingEnabled = false;
        g.drawImage(sprite(r, me.out ? 'out' : 'idle', me.team & 3, 1, o.makeCanvas), C(17 - sw / 2), Cy(33 - sh), sw * q, sh * q);
        g.imageSmoothingEnabled = smooth;
      }
      T(lead, C(33), Cy(6));
      T(word, C(wx), Cy(3), { scale: 2 * q, color: ramp.light, shadow: INK });
      for (let i = 33; i < cw - 4; i += 2) R(NAVY_HI, C(i), Cy(18), q, q);
      icon(prey(r), C(33), Cy(22)); T(h1, C(45), Cy(22), { color: OK });
      icon(foe(r), C(33), Cy(31)); T(h2, C(45), Cy(31), { color: DANGER });
    }
    // the director plate and its pointer down to you; pop-ups above it on ink plates, newest lowest, rising a little: 1.2 s
    // at full opacity, then a 0.4-s fade
    const p = L.plate;
    if (p) {
      panel(p.bx, p.by, p.w, p.h);
      if (p.tip) { R(INK, p.px - q, p.by + p.h, 3 * q, q); R(INK, p.px, p.by + p.h + q, q, q); } // the plate's pointer
      if (p.pk.key) keycap(p.pk.key, p.bx + 3 * q, p.by + 2 * q);
      p.lines.forEach((l, i) => T(l, p.bx + 3 * q + p.kw, p.by + (4 + 9 * i) * q));
    }
    for (const { text, x, y, w, a } of L.pops) {
      g.globalAlpha = a;
      R('rgba(18,32,43,0.35)', x - w / 2 + q, y + q, w, 11 * q); R(INK, x - w / 2, y, w, 11 * q);
      T(text, x, y + 2 * q, { align: 'center' });
    }
    g.globalAlpha = 1;
    const { ms, mx, my } = L;
    R(INK, mx - q, my - q, ms + 2 * q, ms + 2 * q); R('#eef4f8', mx, my, ms, ms); // the minimap
    g.drawImage(o.paint, mx, my, ms, ms);
    g.strokeStyle = '#7f95a5'; g.lineWidth = 1; // the nine rooftops, outlined over the paint
    for (const r of ROOFTOPS) g.strokeRect(mx + (r.x / 10000) * ms, my + (r.y / 10000) * ms, Math.max(3 * u, (r.w / 10000) * ms), Math.max(3 * u, (r.w / 10000) * ms));
    const mark = (x, y, col, r) => R(col, mx + (x / 10000) * ms - r * u, my + (y / 10000) * ms - r * u, 2 * r * u, 2 * r * u); // square, as a pixel
    if (o.next) mark(o.next.x, o.next.y, '#7a8fa0', 5);
    if (o.drop) { mark(o.drop.x, o.drop.y, INK, 6); mark(o.drop.x, o.drop.y, '#fff', 4); } // Santa's ring
    if (me) mark(me.x, me.y, INK, 4);
    // hit labels over your victims (and over the minimap), ink-outlined, a size bigger for the pop's first 180 ms
    for (let i = this.labels.length - 1; i >= 0; i--) if (!labelAlpha(this.labels[i].kind, o.time - this.labels[i].at)) this.labels.splice(i, 1);
    for (const l of this.labels) {
      const t = o.time - l.at, a = labelAlpha(l.kind, t), [, , col, px] = LABEL[l.kind], sc = Math.max(2, Math.round((px * u) / 8)) + (t < POP_IN ? 1 : 0);
      g.globalAlpha = a;
      T(labelText(l), v.sx(l.x), v.sy(l.y) - 24 * v.k - 20 * u * (1 - a) - 7 * sc, { scale: sc, color: col || TEAMS[(me?.team ?? 0) & 3].color, outline: INK, align: 'center' });
    }
    g.globalAlpha = 1;
    // a shout: a snow plate edged in its colour, the big line over the small one in white-outlined text
    const shout = (b) => {
      const mx = b.bx + b.w / 2;
      R(b.color, b.bx, b.by, b.w, b.h); R(SNOW_PLATE, b.bx + q, b.by + q, b.w - 2 * q, b.h - 2 * q);
      T(b.hi, mx, b.by + 2 * q + b.sc - b.grow * 3.5, { scale: b.sc + b.grow, color: b.color, outline: '#fff', align: 'center' });
      b.ls.forEach((l, i) => T(l, mx, b.by + 2 * q + 8 * b.sc + 4 * q + 9 * b.s2 * i, { scale: b.s2, color: INK, outline: '#fff', align: 'center' }));
    };
    const sl = L.slot;
    if (sl?.kind === 'shout') shout(sl);
    else if (sl?.kind === 'role') {
      const mx = sl.px + sl.w / 2;
      panel(sl.px, sl.py, sl.w, sl.h, sl.chip);
      T(sl.hi, mx, sl.py + 5 * q, { scale: sl.sc, color: GOLD, shadow: INK, align: 'center' });
      T(sl.sub, mx, sl.py + 9 * q + 7 * sl.sc, { color: OK, align: 'center' });
    } else if (sl) {
      const mx = sl.px + sl.pw / 2, x1 = mx - sl.w1 / 2;
      panel(sl.px, sl.py, sl.pw, sl.ph);
      if (sl.chip) { R(INK, x1, sl.py + 5 * q, 8 * q, 8 * q); R(sl.chip, x1 + q, sl.py + 6 * q, 6 * q, 6 * q); }
      T(sl.l1, x1 + sl.ch, sl.py + 5 * q, { scale: sl.sc });
      if (sl.keyC) keycap('C', x1 + sl.w1 - sl.kw + 3 * q, sl.py + 4 * q);
      if (sl.l2) T(sl.l2, mx, sl.py + 10 * q + Math.max(7 * sl.sc, 12 * q), { scale: sl.s2, color: SNOW_SH, align: 'center' });
    }
    if (L.ann) { g.globalAlpha = L.ann.alpha; shout(L.ann); g.globalAlpha = 1; }
    const ts = L.toast;
    if (ts) {
      panel(ts.bx, ts.by, ts.w, ts.h);
      ts.ls.forEach((l, i) => T(l, ts.bx + ts.w / 2, ts.by + (3 + 9 * i) * q, { align: 'center' }));
    }
  }
}

const SNOW_PLATE = '#f4f8fb';
const keyW = (k, q) => measure(k, q) + 6 * q; // a 1-pixel rim and 2 pixels of face either side of the legend
// A 12-pixel key, pressed (down = 1) every other half second: a light rim, a dark face with a white legend (dark strokes
// on a white face bled away under the CRT bloom), 1 pixel of face over and under it, and a shaded lip under the face
// that the press sinks into, the rim's bottom row always showing. Snapped to whole pixels so rim, face and legend never
// drift apart. R and T: the HUD's rect and text painters; q: px per HUD pixel.
export function drawKeycap(R, T, k, x, y, q, down) {
  const d = down ? q : 0, w = keyW(k, q);
  x = Math.round(x); y = Math.round(y);
  R(SNOW_SH, x, y + d, w, 12 * q - d); if (!d) R(SNOW_DK, x + q, y + 10 * q, w - 2 * q, q);
  R(INK, x + q, y + q + d, w - 2 * q, 9 * q);
  T(k, x + 3 * q, y + 2 * q + d);
}
// The toast's lines at q px per HUD pixel: one line when it fits in max px, else wrapped to it. Shared with the title.
export const toastLines = (msg, max, q) => (measure(msg, q) > max ? wrap(msg, Math.floor(max / q)) : [msg]);
