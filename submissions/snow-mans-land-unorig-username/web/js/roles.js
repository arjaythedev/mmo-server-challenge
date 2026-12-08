// Chiller Queen roles and the v2 wire helpers (design section 14, README flags table). Pure, no DOM.
export const ROLE = { ELF: 0, YETI: 2, QUEEN: 3 };
export const RULES = { freeze: 60, melt: 200, effect: 80, deliver: 30, pass: 50 };
export const THREAT = 60; // the bot auto-throw range: an enemy this close who beats you is a threat
const NAMES = { 0: 'Elf', 2: 'Yeti', 3: 'Queen' };

export const roleName = (role) => NAMES[role] || 'Elf';
// Queen > Elf > Yeti > Queen.
export const beats = (a, b) => (a === ROLE.QUEEN && b === ROLE.ELF) || (a === ROLE.ELF && b === ROLE.YETI) || (a === ROLE.YETI && b === ROLE.QUEEN);

// How e looks from me ({role, team, out} each), d units apart: 'prey' (I beat them), 'threat' (they beat me, close) or null.
// Out players can't hit or be hit, and hits only count against another team.
export function markFor(me, e, d) {
  if (me.out || e.out || me.team === e.team) return null;
  if (beats(me.role, e.role)) return 'prey';
  return beats(e.role, me.role) && d <= THREAT ? 'threat' : null;
}

// Whether an aimed throw at aim ([x, y]) lands close enough to you ({x, y}) to freeze, wrap, topple or suit (EFFECT_RANGE on the server).
export const inEffectRange = (self, aim) => Math.hypot(aim[0] - self.x, aim[1] - self.y) <= RULES.effect;

// Ids whose names are drawn: yours, every Queen and Yeti, and the k nearest others (the rest of the crowd stays nameless).
export function namedIds(self, ents, k = 6) {
  const ids = new Set([self.id]), big = (e) => e.role === ROLE.QUEEN || e.role === ROLE.YETI, d = (e) => Math.hypot(e.x - self.x, e.y - self.y);
  for (const e of ents) if (big(e)) ids.add(e.id);
  for (const e of ents.filter((e) => !big(e) && e.id !== self.id).sort((a, b) => d(a) - d(b)).slice(0, k)) ids.add(e.id);
  return ids;
}

// Tier 0 and 7 carry the role code in bits 5-7 (1 = Elf with a present, 4-7 unknown: Elf); tiers 1-6 are a throw and keep lastRole.
export function decodeFlags(flags, lastRole = ROLE.ELF) {
  const tier = (flags >> 2) & 7, code = flags >> 5, throwing = tier >= 1 && tier <= 6;
  return {
    team: flags & 3, tier, throwing, out: tier === 7,
    role: throwing ? lastRole : code === ROLE.YETI || code === ROLE.QUEEN ? code : ROLE.ELF,
    gift: !throwing && code === 1,
  };
}

// The Yeti Pass spot for a period: midpoint of the previous (from) and current (to) Supply Drop. Null before the first drop.
export function passAt(forecast, period) {
  if (period <= 0) return null;
  const a = forecast.at(period - 1), b = forecast.at(period);
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, from: a, to: b };
}

export function unpackMeters(v) {
  const crowns = [], loads = [];
  for (let t = 0; t < 4; t++) { crowns.push((v >> (4 * t)) & 3); loads.push((v >> (4 * t + 2)) & 3); }
  return { crowns, loads };
}

export const unpackWin = (b) => (b & 0x80 ? { team: b & 3, path: (b >> 2) & 7 } : null);
