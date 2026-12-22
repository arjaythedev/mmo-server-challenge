// The game layer above the core (teams, catch verdicts, carrying, banking, Hollows, beacons, night,
// flares, passes, pings, the lantern trail, First Light, leaderboard) behind ONE interface.
//   wireLayer: speaks the extension frames in ../docs/EXTENSIONS.md (the game)
//   mockLayer: plays the same rules locally from rules.js, for working on the client alone (only with ?mock=1)
// main.js only reads `st`, calls the commands and receives the `on` callbacks.
import { frame } from './net.js';
import * as R from './rules.js';

export const TEAMS = ['amber', 'jade', 'violet'];
export const NIGHT_TICKS = R.NIGHT_TICKS;
export const C = { AIM: 0xA0, HUSH: 0xA1, FLARE: 0xA2, PASS: 0xA3, PING: 0xA4, BOARD_REQ: 0xA5, LOST: 0xA6 };
export const S = { NIGHT: 0xA0, CATCH: 0xA1, CARRY: 0xA2, BANK: 0xA3, SHARE: 0xA4, BEACON: 0xA5, DAWN: 0xA6, CAUGHT: 0xA7, PICKUP: 0xA8, FLARE: 0xA9, PING: 0xAA, TRAIL: 0xAB, FIRST: 0xAC, SHOWOFF: 0xAD, BOARD: 0xAE, HUNT: 0xAF, LOST: 0xB0 };
export const CARRY = { FADE: 0, PASS_OUT: 1, PASS_IN: 2, FLARE: 3, PICKUP: 4 };

// flags byte in STATE / TICK_END: bits 0-1 team + 1, bit 2 hushed, bits 3-5 min(carried, 7), bits 6-7 streak tier
export function flagInfo(f) { return { team: (f & 3) - 1, hushed: !!(f & 4), carried: (f >> 3) & 7, tier: f >> 6 }; }

const freshState = () => ({
      team: -1, night: 0, dawnTick: NIGHT_TICKS, goal: 300, share: [0, 0, 0], shareState: 0, beacons: new Map(),
      carried: [], carriedPts: 0, streak: 0, banked: 0, catches: 0, perfects: 0, best: -1, hushed: false,
      trail: null, first: null, loot: new Map(), stun: new Map(), sated: new Map(), hots: new Map(), hunt: new Map(), calm: new Map(), graceUntil: 0,
      lead: [], rescued: new Set(), taken: new Set(), // the Lost: ids you lead, brought home tonight, taken by Hollows (client)
});
function base(ctx) {
  const L = {
    st: freshState(),
    reset() { Object.assign(L.st, freshState()); }, // a new session starts clean
    on: {},
    teamOf(id, flags) { return flagInfo(flags).team; },
    // a Lost one: a player who never sent a game message, so the server never gave it a team
    isLost(id, flags) { return (flags & 3) === 0; },
    hot(period) { return L.st.hots.get(period) || null; },
    // where Hollow k is at fractional tick tf: on its path, or chasing / returning (st.hunt, one step a tick)
    hollowAt(k, tf) {
      const h = L.st.hunt.get(k);
      if (!h) return R.hollowAwake(k, R.actOf(Math.floor(tf))) ? R.hollowPos(k, tf, L.hot) : null; // dusk: most Hollows sleep
      const f = Math.max(0, Math.min(1, tf - h.tick));
      return [h.px + (h.x - h.px) * f, h.py + (h.y - h.py) * f];
    },
    dropLost(id) { L.st.lead = L.st.lead.filter(v => v !== id); },
    onHotspot(tick, x, y) { L.st.hots.set(Math.floor(tick / 1200), [x, y]); },
    ext() {}, tick() {}, result() {},
  };
  for (const k of ['hunt', 'team', 'share', 'beacon', 'dawn', 'catch', 'carry', 'bank', 'caught', 'pickup', 'flare', 'ping', 'trail', 'first', 'board', 'showoff', 'lost']) L.on[k] = () => {};
  return L;
}
const sumPts = c => c.reduce((n, s) => n + s.pts, 0);

// ---------------------------------------------------------------------------------------- wire
export function wireLayer(ctx) {
  const L = base(ctx), st = L.st, send = f => ctx.net && ctx.net.send(f);
  L.aim = (releaseQ, wisp, practice) => send(frame(C.AIM, w => { w.u32(releaseQ); w.u8(wisp); w.u8(practice ? 1 : 0); }));
  L.flare = () => send(frame(C.FLARE));
  L.pass = () => send(frame(C.PASS));
  L.ping = kind => send(frame(C.PING, w => w.u8(kind)));
  let boardAt = -100; // the server answers at most one BOARD_REQ every 40 ticks
  L.requestBoard = () => { if (ctx.tick() - boardAt < 45) return; boardAt = ctx.tick(); send(frame(C.BOARD_REQ)); };
  L.lost = (mode, id) => send(frame(C.LOST, w => { w.u8(mode); w.u32(id); }));
  const f32 = r => r.f32();
  // Hollows off their path. The server says when a chase starts (1), turns back (2) or ends (0), and repeats the
  // position every 20 ticks; between those the client walks them with the server's own rule.
  const hunted = (k, mode, target, x, y) => {
    const h = st.hunt.get(k), wasMine = !!h && h.mode === 1 && h.target === ctx.myId(), tick = ctx.tick();
    if (mode === 0) st.hunt.delete(k);
    else st.hunt.set(k, { mode, target, tick, heard: tick, px: h ? h.x : x, py: h ? h.y : y, x, y });
    const mine = mode === 1 && target === ctx.myId();
    if (mine !== wasMine) L.on.hunt(k, mine);
  };
  const walkHunts = tick => {
    for (const [k, h] of st.hunt) {
      if (tick - h.heard > 60) { st.hunt.delete(k); continue; } // out of earshot: no resync for 3 s
      if (h.tick >= tick) continue;
      const n = Math.min(5, tick - h.tick); h.px = h.x; h.py = h.y; h.tick = tick;
      if ((st.stun.get(k) || 0) > tick) continue;
      let to = null, sp = R.RETURN_SPEED;
      if (h.mode === 2) to = R.hollowPos(k, tick, L.hot);
      else if (h.target === ctx.myId()) { const m = ctx.me(); to = [m.x, m.y]; sp = R.chaseSpeed(st.carried.length); }
      else { const o = ctx.player(h.target); if (o) { to = [o.x, o.y]; sp = R.chaseSpeed(flagInfo(o.flags).carried); } }
      if (!to) continue;
      const dx = to[0] - h.x, dy = to[1] - h.y, d = Math.hypot(dx, dy), step = Math.min(d, sp * n);
      if (d > 0.001) { h.x += dx / d * step; h.y += dy / d * step; }
    }
  };
  let hushAt = 0; // last HUSH sent, to resend if the server missed it
  const leadAt = new Map(); // Lost id -> tick you took it (the server forgets a lead after LOST_TTL)
  L.hush = on => { st.hushed = on; hushAt = ctx.tick(); send(frame(C.HUSH, w => w.u8(on ? 1 : 0))); };
  const reset = L.reset; L.reset = () => { reset(); leadAt.clear(); hushAt = 0; boardAt = -100; };
  L.ext = (op, r) => {
    switch (op) {
      case S.HUNT: { const k = r.u8(), mode = r.u8(), target = r.u32(); hunted(k, mode, target, f32(r), f32(r)); break; }
      case S.LOST: {
        const pl = r.u32(), id = r.u32(), mode = r.u8(), pts = r.u16();
        if (pl !== ctx.myId()) break;
        if (mode === 0) { leadAt.set(id, ctx.tick()); if (!st.lead.includes(id)) st.lead.push(id); }
        else { st.lead = st.lead.filter(v => v !== id); st.rescued.add(id); st.banked += pts; }
        L.on.lost(id, mode, pts); break;
      }
      case S.NIGHT: st.team = r.u8(); st.night = r.u32(); st.dawnTick = r.u32(); st.goal = r.u32(); L.on.team(); break;
      case S.CATCH: {
        const seq = r.u32(), verdict = r.u8(), oc = r.u8(), streak = r.u8(), pts = r.u16(), n = r.u8(), carriedPts = r.u16();
        st.streak = streak; st.catches++; if (verdict === 2) st.perfects++; if (verdict) st.best = Math.max(st.best, oc);
        if (verdict) st.carried.push({ oc, pts });
        while (st.carried.length > n) st.carried.shift();
        st.carriedPts = carriedPts;
        L.on.catch({ seq, verdict, oc, pts, streak }); break;
      }
      case S.CARRY: {
        const reason = r.u8(), n = r.u8(), pts = r.u16(), other = r.u32();
        if (n < st.carried.length) st.carried.sort((a, b) => b.pts - a.pts).length = n;
        while (st.carried.length < n) st.carried.push({ oc: 0, pts: 1, unknown: true }); // picked up or passed: the frame carries no rarity
        st.carriedPts = pts; L.on.carry(reason, other); break;
      }
      case S.BANK: { const id = r.u32(), n = r.u8(), pts = r.u16(); r.f32(); r.f32(); if (id !== ctx.myId()) break; const extra = Math.max(0, pts - st.carriedPts); st.banked += pts; st.carried = []; st.carriedPts = 0; L.on.bank(n, pts, extra); break; } // extra: what a village's request added
      case S.SHARE: r.u32(); st.share = [r.u32(), r.u32(), r.u32()]; st.goal = r.u32(); st.shareState = r.u8(); L.on.share(); break;
      case S.BEACON:
        for (let n = r.u8(); n > 0; n--) {
          const slot = r.u8(), x = f32(r), y = f32(r), team = r.u8(), name = r.str(), old = st.beacons.get(slot);
          if (team === 255) st.beacons.delete(slot);
          else { st.beacons.set(slot, { x, y, team, name }); L.on.beacon(st.beacons.get(slot), old && old.team !== team); }
        }
        break;
      case S.DAWN: { st.night = r.u32(); const w = r.u8(), c = [r.u8(), r.u8(), r.u8()]; st.dawnTick = r.u32(); st.beacons.clear(); const banked = st.banked; st.banked = 0; L.on.dawn(w, c, banked); break; }
      case S.CAUGHT: {
        const id = r.u32(), x = f32(r), y = f32(r), n = r.u8(), loot = r.u16(), k = r.u8();
        st.loot.set(loot, { x, y, n, until: ctx.tick() + 600 }); st.sated.set(k, ctx.tick() + 100);
        if (id === ctx.myId()) { st.carried = []; st.carriedPts = 0; st.streak = 0; st.graceUntil = ctx.tick() + R.GRACE_TICKS; }
        L.on.caught(id, x, y, n); break;
      }
      case S.PICKUP: { const loot = r.u16(), id = r.u32(); st.loot.delete(loot); L.on.pickup(id); break; }
      case S.FLARE: { const id = r.u32(), x = f32(r), y = f32(r); stunAround(L, x, y, ctx.tick()); L.on.flare(id, x, y); break; }
      case S.PING: { const id = r.u32(), x = f32(r), y = f32(r); L.on.ping(id, x, y, r.u8()); break; }
      case S.TRAIL: { const t = r.u32(), x = f32(r), y = f32(r); st.trail = { tick: t, x, y }; st.hots.set(Math.floor(t / 1200), [x, y]); L.on.trail(x, y); break; }
      case S.FIRST: st.first = { team: r.u8(), left: r.u8() }; L.on.first(); break;
      case S.SHOWOFF: { const id = r.u32(), oc = r.u8(); L.on.showoff(id, oc, f32(r), f32(r)); break; }
      case S.BOARD: {
        const rows = [];
        for (let n = r.u8(); n > 0; n--) rows.push({ id: r.u32(), name: r.str(), team: r.u8(), banked: r.u32(), catches: r.u16(), perfects: r.u16(), best: r.u8() });
        L.on.board(rows); break;
      }
    }
  };
  L.tick = () => {
    const t = ctx.tick();
    for (const [k, v] of st.loot) if (v.until < t) st.loot.delete(k);
    for (const id of st.lead) if (t - (leadAt.get(id) ?? t) > R.LOST_TTL) L.dropLost(id);
    walkHunts(t);
    // the flags byte is what the server believes: say it again if a HUSH was dropped (it takes 4 a second)
    if (st.team >= 0 && t - hushAt > 20 && flagInfo(ctx.flags()).hushed !== st.hushed) L.hush(st.hushed);
  };
  return L;
}

function stunAround(L, x, y, tick) {
  for (let k = 0; k < R.HOLLOWS; k++) {
    const p = L.hollowAt(k, tick);
    if (p && Math.hypot(p[0] - x, p[1] - y) < R.FLARE_R) L.st.stun.set(k, tick + R.STUN_TICKS);
  }
}

// ---------------------------------------------------------------------------------------- mock
// ctx: { net, myId(), myName(), me() {x,y}, tick(), players() [{id,x,y,flags,name}], seed }
export function mockLayer(ctx) {
  const L = base(ctx), st = L.st;
  let rnd = (() => { let s = 0x2545F491; return () => ((s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x6b43a9b5 | 0) >>> 0) / 4294967296; })();
  const mt = id => (Math.imul(id, 2654435761) >>> 16) % 3; // the server balances teams; the mock spreads them
  L.teamOf = (id, flags) => (flags & 3) ? (flags & 3) - 1 : mt(id);
  L.isLost = (id, flags) => (flags & 3) === 0 && (Math.imul(id, 2246822519) >>> 28) % 4 !== 0;
  // the Lost, judged as the server would: take within LOST_TAKE_R, deliver at a brazier after a real walk
  const leads = new Map(); // id -> { tick, x, y } where you took it
  L.lost = (mode, id) => {
    const me = ctx.me(), tick = ctx.tick(), o = ctx.players().find(p => p.id === id);
    if (mode === 0) {
      if (!o || !L.isLost(id, o.flags) || st.rescued.has(id) || leads.has(id) || leads.size >= R.LOST_MAX || Math.hypot(o.x - me.x, o.y - me.y) > R.LOST_TAKE_R) return false;
      leads.set(id, { tick, x: me.x, y: me.y }); st.lead.push(id); L.on.lost(id, 0, 0); return true;
    }
    const l = leads.get(id), b = R.nearestBrazier(me.x, me.y);
    if (!l || !b || b[2] >= R.BANK_R || tick - l.tick < R.LOST_MIN_TICKS || tick - l.tick > R.LOST_TTL || Math.hypot(b[0] - l.x, b[1] - l.y) < R.LOST_MIN_TRAVEL) return false;
    leads.delete(id); st.lead = st.lead.filter(v => v !== id); st.rescued.add(id);
    const pts = R.LOST_PTS; st.banked += pts; st.share[st.team] += pts; mineThisSpirit += pts;
    L.on.lost(id, 1, pts); L.on.share(); return true;
  };
  L.dropLost = id => { leads.delete(id); st.lead = st.lead.filter(v => v !== id); };
  const path = R.valleyPath(ctx.seed, ctx.map);
  let pathOk = null; // does the seed's path match the server's HOTSPOT? then the mock can show the trail
  L.onHotspot = (tick, x, y) => {
    const k = Math.floor(tick / 1200);
    st.hots.set(k, [x, y]);
    if (pathOk === null) { const p = path.at(k); pathOk = Math.hypot(p[0] - x, p[1] - y) < 1; }
  };
  const aims = [];
  let lastSec = -1, hushSince = 0, firstAt = 0, firstPeriod = -1, mineThisSpirit = 0, flareSeen = 0, botTeamOfId = new Map();
  const mine = () => st.team;

  L.aim = (releaseQ, wisp, practice) => aims.push({ releaseQ, wisp, practice });
  L.hush = on => { st.hushed = on; hushSince = ctx.tick(); };
  L.flare = () => {
    if (st.carried.length < 3) return false;
    st.carried.sort((a, b) => a.pts - b.pts).splice(0, 3); st.carriedPts = sumPts(st.carried);
    const me = ctx.me(); stunAround(L, me.x, me.y, ctx.tick());
    L.on.carry(CARRY.FLARE, 0); L.on.flare(ctx.myId(), me.x, me.y);
    return true;
  };
  L.pass = () => {
    const me = ctx.me(), mate = ctx.players().filter(p => L.teamOf(p.id, p.flags) === st.team && Math.hypot(p.x - me.x, p.y - me.y) < 50)
      .sort((a, b) => Math.hypot(a.x - me.x, a.y - me.y) - Math.hypot(b.x - me.x, b.y - me.y))[0];
    if (!mate || !st.carried.length) return false;
    st.carried = []; st.carriedPts = 0; L.on.carry(CARRY.PASS_OUT, mate.id);
    return true;
  };
  L.ping = kind => { const me = ctx.me(); L.on.ping(ctx.myId(), me.x, me.y, kind); };
  L.requestBoard = () => setTimeout(() => {
    const rows = ctx.players().slice(0, 9).map(p => ({ id: p.id, name: p.name || '?', team: L.teamOf(p.id, p.flags), banked: (p.id * 7919) % 400, catches: 5 + (p.id * 31) % 60, perfects: (p.id * 13) % 30, best: [0, 0, 1, 1, 2, 3][(p.id * 13) % 6] }));
    rows.push({ id: ctx.myId(), name: ctx.myName(), team: st.team, banked: st.banked, catches: st.catches, perfects: st.perfects, best: st.best });
    rows.sort((a, b) => b.banked - a.banked); L.on.board(rows);
  }, 60);

  // a RESULT arrived: judge the AIM sent with it, exactly as the server will
  L.result = (seq, oc) => {
    const a = aims.shift() || { releaseQ: ctx.tick() * 4, wisp: 0, practice: false };
    const me = ctx.me(), tick = ctx.tick(), h = L.hot(Math.floor(tick / 1200)), act = R.actOf(tick);
    const chorus = a.wisp === R.CHORUS_WISP, atSpirit = !!h && Math.hypot(h[0] - me.x, h[1] - me.y) < R.CHORUS_R;
    const verdict = chorus ? (act === 2 && atSpirit ? R.judge(a.releaseQ, 0, R.BEAT) : 0) : R.judge(a.releaseQ, a.wisp, a.practice ? R.PRACTICE_BEAT : R.BEAT);
    const inner = !!h && Math.hypot(h[0] - me.x, h[1] - me.y) < 100;
    const first = !!st.first && st.first.team === st.team && st.first.left > 0;
    const gathered = chorus ? 1 + ctx.players().filter(p => Math.hypot(p.x - h[0], p.y - h[1]) < R.CHORUS_R).length : 0;
    const pts = chorus ? R.chorusPoints(verdict, gathered) : R.points(oc, verdict, st.streak, inner, first, act);
    st.catches++;
    if (verdict) {
      st.carried.push({ oc, pts }); st.carriedPts += pts; st.best = Math.max(st.best, oc);
      if (first) { st.first.left--; L.on.first(); }
    }
    st.streak = verdict === 2 ? st.streak + 1 : verdict === 1 ? st.streak : 0;
    if (verdict === 2) st.perfects++;
    L.on.catch({ seq, verdict, oc, pts, streak: st.streak });
    if (verdict && oc >= 3) L.on.showoff(ctx.myId(), oc, me.x, me.y);
  };

  let huntTick = -1;
  L.tick = () => {
    const tick = ctx.tick(), me = ctx.me(), period = Math.floor(tick / 1200);
    if (st.team < 0) {
      if (ctx.myId() == null || !st.hots.size) return;
      st.team = mt(ctx.myId()); st.night = Math.floor(tick / NIGHT_TICKS); st.dawnTick = (st.night + 1) * NIGHT_TICKS;
      seedBeacons(tick); L.on.team();
      for (const b of st.beacons.values()) L.on.beacon(b, false);
    }
    if (tick >= st.dawnTick) {
      const c = [0, 0, 0]; for (const b of st.beacons.values()) c[b.team]++;
      st.night++; st.dawnTick += NIGHT_TICKS; st.beacons.clear(); const top = Math.max(...c), banked = st.banked; st.banked = 0; L.on.dawn(c.filter(v => v === top).length === 1 ? c.indexOf(top) : 255, c, banked);
    }
    // the lantern trail: 200 ticks before each jump, toward the next spot (when the seed matches the server)
    const jump = (period + 1) * 1200;
    if (pathOk && tick >= jump - 200 && (!st.trail || st.trail.tick !== jump)) {
      const [x, y] = path.at(period + 1); st.trail = { tick: jump, x, y }; st.hots.set(period + 1, [x, y]); L.on.trail(x, y);
    }
    // a new Great Spirit: the bar starts again, and First Light is up for grabs
    if (firstPeriod !== period) {
      if (firstPeriod >= 0) { st.share = [0, 0, 0]; st.shareState = 0; mineThisSpirit = 0; L.on.share(); }
      firstPeriod = period; firstAt = tick + 160 + Math.floor(rnd() * 400); st.first = null; L.on.first();
    }
    const h = L.hot(period);
    if (h && !st.first) {
      if (Math.hypot(h[0] - me.x, h[1] - me.y) < 100) { st.first = { team: st.team, left: 10 }; L.on.first(true); }
      else if (tick >= firstAt) { st.first = { team: Math.floor(rnd() * 3), left: 10 }; L.on.first(); }
    }
    // hush: carried spirits fade, one every 100 ticks of continuous hush
    if (st.hushed && st.carried.length && tick - hushSince >= 100) {
      hushSince = tick; st.carried.sort((a, b) => b.pts - a.pts).pop(); st.carriedPts = sumPts(st.carried); L.on.carry(CARRY.FADE, 0);
    }
    // bank at a brazier or your team's beacon
    if (st.carried.length) {
      const b = R.nearestBrazier(me.x, me.y);
      const atBeacon = [...st.beacons.values()].some(v => v.team === st.team && Math.hypot(v.x - me.x, v.y - me.y) < R.BANK_R);
      if ((b && b[2] < R.BANK_R) || atBeacon) {
        const rq = b && b[2] < R.BANK_R ? R.requestBonus(ctx.map.feat, me.x, me.y, st.night, st.carried) : null, extra = rq ? rq.extra : 0;
        const n = st.carried.length, pts = st.carriedPts + extra;
        st.banked += pts; st.share[st.team] += pts; mineThisSpirit += pts; st.carried = []; st.carriedPts = 0;
        L.on.bank(n, pts, extra); L.on.share();
      }
    }
    // Hollows: the chase (one step per server tick)
    if (tick !== huntTick) {
      huntTick = tick;
      const bz = R.nearestBrazier(me.x, me.y);
      const safe = (bz && bz[2] < R.SAFE) || [...st.beacons.values()].some(v => Math.hypot(v.x - me.x, v.y - me.y) < R.SAFE);
      const lit = !st.hushed && !safe && tick >= st.graceUntil;
      for (let k = 0; k < R.HOLLOWS; k++) {
        const h = st.hunt.get(k), stunned = (st.stun.get(k) || 0) > tick, sated = (st.sated.get(k) || 0) > tick;
        if (!h) {
          if (!lit || stunned || sated || (st.calm.get(k) || 0) > tick) continue;
          const p = R.hollowPos(k, tick, L.hot);
          if (p && Math.hypot(p[0] - me.x, p[1] - me.y) < R.SIGHT) { st.hunt.set(k, { mode: 1, t0: tick, tick, x: p[0], y: p[1], px: p[0], py: p[1] }); L.on.hunt(k, true); }
          continue;
        }
        h.px = h.x; h.py = h.y; h.tick = tick;
        if (stunned) continue;
        const d = Math.hypot(me.x - h.x, me.y - h.y);
        if (h.mode === 1 && (!lit || sated || d > R.GIVEUP || tick - h.t0 > R.CHASE_TICKS)) { h.mode = 2; L.on.hunt(k, false); }
        const [tx, ty] = h.mode === 1 ? [me.x, me.y] : R.hollowPos(k, tick, L.hot) || [h.x, h.y];
        const dd = Math.hypot(tx - h.x, ty - h.y), sp = h.mode === 1 ? R.chaseSpeed(st.carried.length) : R.RETURN_SPEED;
        if (h.mode === 2 && dd <= sp) { st.hunt.delete(k); st.calm.set(k, tick + R.NOTICE_COOLDOWN); continue; }
        if (dd > 0.001) { h.x += (tx - h.x) / dd * Math.min(sp, dd); h.y += (ty - h.y) / dd * Math.min(sp, dd); }
      }
    }
    // Hollows: the catch
    if (st.carried.length && !st.hushed && tick >= st.graceUntil) {
      const reach = R.hollowReach(st.carried.length, false), b = R.nearestBrazier(me.x, me.y);
      const safe = (b && b[2] < R.SAFE) || [...st.beacons.values()].some(v => Math.hypot(v.x - me.x, v.y - me.y) < R.SAFE);
      if (!safe) for (let k = 0; k < R.HOLLOWS; k++) {
        if ((st.stun.get(k) || 0) > tick || (st.sated.get(k) || 0) > tick) continue;
        const p = L.hollowAt(k, tick);
        if (p && Math.hypot(p[0] - me.x, p[1] - me.y) < reach) {
          const n = st.carried.length;
          st.loot.set(tick & 0xffff, { x: me.x, y: me.y, n, pts: st.carriedPts, until: tick + 600, mineUntil: tick + R.LOOT_OWNER_LOCK });
          st.carried = []; st.carriedPts = 0; st.streak = 0; st.sated.set(k, tick + 100); st.graceUntil = tick + R.GRACE_TICKS;
          L.on.caught(ctx.myId(), me.x, me.y, n); break;
        }
      }
    }
    // pick up dropped loot by walking over it
    for (const [id, v] of st.loot) {
      if (v.until < tick) { st.loot.delete(id); continue; }
      if ((v.mineUntil || 0) <= tick && Math.hypot(v.x - me.x, v.y - me.y) < R.LOOT_R) {
        st.loot.delete(id);
        for (let i = 0; i < v.n; i++) st.carried.push({ oc: 0, pts: Math.max(1, Math.round((v.pts || v.n) / v.n)) });
        st.carriedPts = sumPts(st.carried); L.on.carry(CARRY.PICKUP, 0); L.on.pickup(ctx.myId());
      }
    }
    // once a second: the other lanterns bank too (SHARE is 1 Hz on the wire)
    const sec = Math.floor(tick / 20);
    if (sec !== lastSec) {
      lastSec = sec;
      if (st.shareState === 0) {
        for (let t = 0; t < 3; t++) if (rnd() < 0.3) st.share[t] += 2 + Math.floor(rnd() * 8);
        const sum = st.share[0] + st.share[1] + st.share[2];
        if (sum >= st.goal && h) {
          st.shareState = 1;
          const top = st.share.indexOf(Math.max(...st.share));
          let slot = [...st.beacons].find(([, b]) => Math.hypot(b.x - h[0], b.y - h[1]) < 600)?.[0];
          const old = slot != null ? st.beacons.get(slot) : null;
          if (slot == null) slot = 100 + (period % 100);
          const b = { x: h[0], y: h[1], team: top, name: top === st.team && mineThisSpirit * 3 >= st.share[top] ? ctx.myName() : ['Ode', 'Mira', 'Kip', 'Juno'][period % 4] };
          st.beacons.set(slot, b); L.on.beacon(b, !!old && old.team !== top);
        }
        L.on.share();
      }
      // a lantern near you catches something epic
      const near = ctx.players().filter(p => Math.hypot(p.x - me.x, p.y - me.y) < 50);
      if (near.length && sec > flareSeen + 12 && rnd() < 0.05) { flareSeen = sec; const p = near[0]; L.on.showoff(p.id, 3 + (rnd() < 0.2 ? 1 : 0), p.x, p.y); }
    }
  };

  function seedBeacons(tick) {
    const k = Math.floor((tick % NIGHT_TICKS) / 1200), me = ctx.me(), past = new R.HotspotPath(ctx.seed, () => true);
    for (let i = 0; i < Math.min(k, 29); i++) {
      const p = i < 2 ? [me.x + (rnd() - 0.5) * 900, me.y + (rnd() - 0.5) * 900] : past.at(Math.floor(tick / NIGHT_TICKS) * 30 + i);
      st.beacons.set(i, { x: Math.max(300, Math.min(9700, p[0])), y: Math.max(300, Math.min(9700, p[1])), team: Math.floor(rnd() * 3), name: ['Mira', 'Ode', 'Kip', 'Juno', 'Rook', 'Tam'][i % 6] });
    }
  }
  return L;
}
