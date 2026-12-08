// Chiller Queen roles and the v2 wire helpers (design section 14, README flags table). Pure, no DOM.
export const ROLE = { ELF: 0, YETI: 2, QUEEN: 3 };
export const RULES = { freeze: 60, melt: 200, effect: 80, deliver: 30, pass: 50 };
const NAMES = { 0: 'Elf', 2: 'Yeti', 3: 'Queen' };

export const roleName = (role) => NAMES[role] || 'Elf';
// Queen > Elf > Yeti > Queen.
export const beats = (a, b) => (a === ROLE.QUEEN && b === ROLE.ELF) || (a === ROLE.ELF && b === ROLE.YETI) || (a === ROLE.YETI && b === ROLE.QUEEN);

// Tier 0 and 7 carry the role code in bits 5-7 (1 = Elf with a present); tiers 1-6 are a throw and keep lastRole.
export function decodeFlags(flags, lastRole = ROLE.ELF) {
  const tier = (flags >> 2) & 7, code = flags >> 5, throwing = tier >= 1 && tier <= 6;
  return {
    team: flags & 3, tier, throwing, out: tier === 7,
    role: throwing ? lastRole : code === 1 ? ROLE.ELF : code,
    gift: !throwing && code === 1,
  };
}

// The Yeti Pass spot for a period: midpoint of the previous and current Supply Drop. Null before the first drop.
export function passAt(forecast, period) {
  if (period <= 0) return null;
  const a = forecast.at(period - 1), b = forecast.at(period);
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

export function unpackMeters(v) {
  const crowns = [], loads = [];
  for (let t = 0; t < 4; t++) { crowns.push((v >> (4 * t)) & 3); loads.push((v >> (4 * t + 2)) & 3); }
  return { crowns, loads };
}

export const unpackWin = (b) => (b & 0x80 ? { team: b & 3, path: (b >> 2) & 7 } : null);
