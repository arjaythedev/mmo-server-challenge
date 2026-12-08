import { decodeFlags, beats, ROLE } from './roles.js';
// Other players on the server tick timeline (20 ticks/s). Pure logic, no canvas: world.test.mjs runs it in Node.
export const IDLE_TICKS = 100; // 5 s without moving makes a snowman (spec 7.4)
export const THAW_TICKS = 40; // a snowman thaws only after 2 s of continuous motion
const NEAR_DELAY = 2; // ticks behind for players updated every tick
const FAR_DELAY = 5; // 250 ms behind for far players (one record every ~4 ticks)
const EXTRAP_MAX = 4;
const KEEP_SAMPLES = 16;
const MOVED = 0.01; // units
const RING = 64; // transitions kept for hit confirmation
const SIGHT_GAP = 8; // ticks without a sample after which a change happened out of sight
export const OUT_WINDOW = 4, ROLE_WINDOW = 8; // ticks after your landing (spec 14.9): out shows at once (it beats a throw), a role change can hide behind a showing throw
const MERIT = { freeze: 10, carrier: 30, wrap: 100, topple: 500 }; // the server's merit (spec 14.9 score-roles)

// e: {stillSince, runStart, snow}. stillSince = tick the player came to rest (null while moving),
// runStart = tick the current unbroken run of motion began (null while still), snow = latched snowman.
export function isSnowman(e, now) {
  if (e.runStart !== null && now - e.runStart >= THAW_TICKS) return false;
  return e.snow || (e.stillSince !== null && now - e.stillSince >= IDLE_TICKS);
}

// Feeds one position observation into the motion state of e (shared by World and the own player).
// self: the own player, who is not a snowman on first sight (only after 5 s idle).
export function observe(e, tick, x, y, self = false) {
  if (!e.s) e.s = [];
  const prev = e.s[e.s.length - 1];
  if (prev && tick <= prev.t) return;
  if (isSnowman(e, tick)) e.snow = true;
  if (!prev) {
    Object.assign(e, { stillSince: tick, runStart: null, snow: false, n: 0, everMoved: false });
  } else if (Math.hypot(x - prev.x, y - prev.y) > MOVED) {
    e.stillSince = null;
    if (e.runStart === null) e.runStart = prev.t;
    e.everMoved = true;
  } else {
    e.runStart = null;
    if (e.stillSince === null) e.stillSince = prev.t;
  }
  e.n++;
  if (e.n === 2 && !e.everMoved && !self) e.snow = true; // static across the first two updates: a snowman on first sight
  if (e.runStart !== null && tick - e.runStart >= THAW_TICKS) e.snow = false;
  e.s.push({ t: tick, x, y });
  if (e.s.length > KEEP_SAMPLES) e.s.shift();
}

function position(e, t) {
  const s = e.s, last = s[s.length - 1];
  if (t >= last.t) {
    const p = s[s.length - 2];
    if (!p || t === last.t) return [last.x, last.y];
    const k = Math.min(t - last.t, EXTRAP_MAX) / (last.t - p.t);
    return [last.x + (last.x - p.x) * k, last.y + (last.y - p.y) * k];
  }
  if (t <= s[0].t) return [s[0].x, s[0].y];
  let i = s.length - 1;
  while (s[i - 1].t > t) i--;
  const a = s[i - 1], b = s[i], u = (t - a.t) / (b.t - a.t);
  return [a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u];
}

// Your hits from one landing l {tick, x, y, r, role, target?} among World transitions: an enemy whose role you beat,
// inside r of the landing (or, for an unaimed throw, the nearest enemy `target`), going out at l.tick..+4 or wrapped
// (Yeti to Elf) at l.tick..+8. Each transition matches once, so it can run on every STATE and on your TICK_END in
// either order. A bot's hit in the same ticks looks the same: a best guess, and SCORES stays the truth.
export function matchHits(l, transitions, selfTeam) {
  const hits = [];
  for (const t of transitions) {
    const dt = t.tick - l.tick, role = t.out ? t.after : t.role; // the role hit: out flags carry it, a wrap changes it
    if (t.hit || t.team === selfTeam || dt < 0 || dt > (t.out ? OUT_WINDOW : ROLE_WINDOW) || !beats(l.role, role)) continue;
    if (l.target != null ? t.id !== l.target : Math.hypot(t.x - l.x, t.y - l.y) > l.r) continue;
    const kind = t.out ? (role === ROLE.QUEEN ? 'topple' : 'freeze') : role === ROLE.YETI && t.after === ROLE.ELF ? 'wrap' : null;
    if (!kind) continue; // a crown changing hands is no hit
    t.hit = true;
    hits.push({ id: t.id, kind, merit: kind === 'freeze' && t.gift ? MERIT.carrier : MERIT[kind], x: t.x, y: t.y });
  }
  return hits;
}

export class World {
  constructor() {
    this.players = new Map(); // id -> entity
    this.tick = 0; // latest TICK_END tick
    // {id, tick, team, x, y, role, gift (before), out (went out), after (role), hit}: a fixed ring, oldest tick overwritten first
    this.transitions = Array.from({ length: RING }, () => ({ id: 0, tick: -Infinity, team: 0, x: 0, y: 0, role: 0, gift: false, out: false, after: 0, hit: true }));
    this.ringAt = 0;
  }
  // track: false on the round's wipe, where every Queen and Yeti changes role. A change seen after a gap of more than
  // SIGHT_GAP ticks happened out of sight, so it is never recorded (it must not count as your hit).
  onState(tick, recs, track = true) {
    for (const r of recs) {
      let e = this.players.get(r.id);
      if (!e) this.players.set(r.id, (e = { id: r.id, name: '', team: 0, flags: 0, role: ROLE.ELF, gift: false, out: false, flashAt: -Infinity }));
      const d = decodeFlags(r.flags, e.role);
      const gap = e.s ? tick - e.s[e.s.length - 1].t : 0;
      if (track && gap > 0 && gap <= SIGHT_GAP && ((d.out && !e.out) || d.role !== e.role)) {
        const t = this.transitions[this.ringAt++ % RING];
        Object.assign(t, { id: e.id, tick, team: d.team, x: r.x, y: r.y, role: e.role, gift: e.gift, out: d.out && !e.out, after: d.role, hit: false });
      }
      Object.assign(e, { team: d.team, flags: r.flags, role: d.role, out: d.out, gift: d.throwing ? e.gift : d.gift });
      observe(e, tick, r.x, r.y);
    }
  }
  onLeave(ids) { for (const id of ids) this.players.delete(id); }
  onInfo(id, name) {
    const e = this.players.get(id);
    if (e) e.name = name;
    else this.names = { ...(this.names || {}), [id]: name }; // INFO can beat the first STATE
  }
  onTickEnd(te) { this.tick = te.tick; }
  // Everyone drawable at (fractional) server tick renderTick: {id, name, team, flags, role, gift, out, x, y, snowman, flashAt}.
  entities(renderTick) {
    const out = [];
    for (const e of this.players.values()) {
      if (!e.s || !e.s.length) continue;
      const n = e.s.length, far = n > 1 && e.s[n - 1].t - e.s[n - 2].t >= 2;
      const [x, y] = position(e, renderTick - (far ? FAR_DELAY : NEAR_DELAY));
      if (!e.name && this.names && this.names[e.id]) e.name = this.names[e.id];
      out.push({ id: e.id, name: e.name, team: e.team, flags: e.flags, role: e.role, gift: e.gift, out: e.out, x, y, snowman: isSnowman(e, renderTick), flashAt: e.flashAt });
    }
    return out;
  }
}
