// Chiller Queen roles and the v2 wire helpers (design section 14, README flags table). Pure, no DOM.
export const ROLE = { ELF: 0, YETI: 2, QUEEN: 3 };
export const RULES = { freeze: 60, melt: 200, effect: 80, deliver: 30, pass: 50, stray: 400 };
export const THREAT = 60; // the unaimed (bot) throw's reach: an enemy Elf this close to a Yeti is a threat
const NAMES = { 0: 'Elf', 2: 'Yeti', 3: 'Queen' };

export const roleName = (role) => NAMES[role] || 'Elf';
// Queen > Elf > Yeti > Queen.
export const beats = (a, b) => (a === ROLE.QUEEN && b === ROLE.ELF) || (a === ROLE.ELF && b === ROLE.YETI) || (a === ROLE.YETI && b === ROLE.QUEEN);

// How e looks from me ({role, team, out, gift} each), d units apart: 'prey' (I beat them; to a Queen only a carrier in
// throwing reach), 'threat' (they beat me) or null. Out players can't hit or be hit, and hits only count against another team.
export function markFor(me, e, d) {
  if (me.out || e.out || me.team === e.team) return null;
  if (beats(me.role, e.role)) return me.role !== ROLE.QUEEN || (e.gift && d <= RULES.effect) ? 'prey' : null;
  return beats(e.role, me.role) && (e.role !== ROLE.ELF || d <= THREAT) ? 'threat' : null; // Yetis and Queens are scarce: marked anywhere in view
}

// How e's present or crown reads to me (each {role, team, gift}): to a Queen her team's carriers stand out ('mine') and
// enemy carriers' boxes dim ('dim'); to a carrying Elf her own Queen stands out ('queen'); else null.
export function carryLook(me, e) {
  if (me.role === ROLE.QUEEN && e.gift) return e.team === me.team ? 'mine' : 'dim';
  return me.role === ROLE.ELF && me.gift && e.role === ROLE.QUEEN && e.team === me.team ? 'queen' : null;
}

// Whether an aimed throw at aim ([x, y]) lands close enough to you ({x, y}) to freeze, wrap, topple or suit (EFFECT_RANGE on the server).
export const inEffectRange = (self, aim) => Math.hypot(aim[0] - self.x, aim[1] - self.y) <= RULES.effect;

export const CROWD = 60, NEAR = 70; // with over CROWD players on screen, names stay within NEAR units
const nd = [], ni = []; // the k nearest so far (distance squared, id), reused every frame
export const nearest = { prey: null, threat: null }; // ids of the last crowd call's nearest prey and threat, else null
// Ids whose names are drawn, into ids (cleared first): yours, every Queen and Yeti, and the k nearest others (the rest of
// the crowd stays nameless). In a crowd: yours, your team's Queen, your nearest prey and threat (also left in nearest,
// so render.js rings the same ones), and the k nearest within NEAR. One pass, each distance once, no sort.
export function namedIds(self, ents, k = 6, crowd = false, ids = new Set()) {
  ids.clear(); ids.add(self.id);
  let n = 0, prey = null, pd = Infinity, threat = null, td = Infinity;
  for (const e of ents) {
    if (e.id === self.id) continue;
    const dx = e.x - self.x, dy = e.y - self.y, d = dx * dx + dy * dy;
    if (crowd) {
      if (e.role === ROLE.QUEEN && e.team === self.team) { ids.add(e.id); continue; }
      const m = markFor(self, e, Math.sqrt(d));
      if (m === 'prey' && d < pd) { pd = d; prey = e.id; } else if (m === 'threat' && d < td) { td = d; threat = e.id; }
      if (d > NEAR * NEAR) continue;
    } else if (e.role === ROLE.QUEEN || e.role === ROLE.YETI) { ids.add(e.id); continue; }
    if (n === k && !(d < nd[k - 1])) continue; // a tie keeps the earlier one, as a stable sort would
    let i = n < k ? n++ : k - 1;
    for (; i > 0 && nd[i - 1] > d; i--) { nd[i] = nd[i - 1]; ni[i] = ni[i - 1]; }
    nd[i] = d; ni[i] = e.id;
  }
  for (let i = 0; i < n; i++) ids.add(ni[i]);
  if (prey !== null) ids.add(prey);
  if (threat !== null) ids.add(threat);
  nearest.prey = prey; nearest.threat = threat;
  return ids;
}

// Tier 0 and 7 carry the role code in bits 5-6 (1 = Elf with a present) and bit 7 on the rooftop (layer 1); tiers 1-6 are
// a throw and keep lastRole and lastRoof.
export function decodeFlags(flags, lastRole = ROLE.ELF, lastRoof = false) {
  const tier = (flags >> 2) & 7, code = (flags >> 5) & 3, throwing = tier >= 1 && tier <= 6;
  return {
    team: flags & 3, tier, throwing, out: tier === 7,
    role: throwing ? lastRole : code === ROLE.YETI || code === ROLE.QUEEN ? code : ROLE.ELF,
    gift: !throwing && code === 1,
    roof: throwing ? lastRoof : flags >= 0x80,
  };
}

// The Yeti Pass spot for a period: midpoint of the previous (from) and current (to) Supply Drop. Null before the first drop.
// A drop under 1,000 units from the last is on the same rooftop: then the midpoint is taken from the middle of the
// world (royal.rs on_jump) and from is null, as there is no stampede lane to draw.
export const sameRoof = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2 < 1000 * 1000;
export function passAt(forecast, period) {
  if (period <= 0) return null;
  const b = forecast.at(period), prev = forecast.at(period - 1), same = sameRoof(b, prev), a = same ? { x: 5000, y: 5000 } : prev;
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, from: same ? null : prev, to: b };
}

// The pass refills at each jump and again PASS_REFILL_AT ticks later (royal.rs): ticks from `tick` to the next refill.
export const PASS_REFILL_AT = 600;
export const refillIn = (tick) => { const t = tick % 1200; return t < PASS_REFILL_AT ? PASS_REFILL_AT - t : 1200 - t; };

export function unpackMeters(v) {
  const crowns = [], loads = [];
  for (let t = 0; t < 4; t++) { crowns.push((v >> (4 * t)) & 3); loads.push((v >> (4 * t + 2)) & 3); }
  return { crowns, loads };
}

export const unpackWin = (b) => (b & 0x80 ? { team: b & 3, path: (b >> 2) & 7 } : null);
