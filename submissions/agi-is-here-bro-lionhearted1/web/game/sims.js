// Line-for-line port of crates/common/src/games.rs. The server replays these from the inputs,
// so only + - * / on numbers, Math.min/max/abs/floor and Math.imul are allowed, in the same order.

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1) >>> 0;
    t = (t ^ (t + Math.imul(t ^ (t >>> 7), t | 61))) >>> 0;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const KEY_PITCH = 1, KEY_LEFT = 2, KEY_RIGHT = 4;
const H0 = 28, H_MAX = 240, CHECKPOINTS = [105, 185], GAUGE_X = 160, GAUGE_W = 300;
export const progress = h => Math.min(1, Math.max(0, (h - H0) / (H_MAX - H0)));
export const safeHalf = (h, g = [24, 4]) => Math.max(g[1], g[0] - progress(h) * (g[0] - g[1]));
export const redWidth = (h, r = [18, 86]) => r[0] + progress(h) * (r[1] - r[0]);
export const GAUGE = { x: GAUGE_X, w: GAUGE_W, checkpoints: CHECKPOINTS, h0: H0, hMax: H_MAX };

/** ceo.json poach.sim (whole numbers, permille) -> the raid sim's tuning; the same maths as PoachTuning::get in ceo.rs. */
export function poachParams(c) {
  const k = v => v / 1000;
  return { firstSpawn: c.first_spawn, internOdds: k(c.intern_permille), devOdds: k(c.intern_permille + c.dev_permille), internHp: c.intern_hp, devHp: c.dev_hp,
    internTicks: c.intern_ticks, devTicks: c.dev_ticks, hrTicks: c.hr_ticks, speedup: k(c.speedup_permille), spawnMin: c.spawn_min, spawnBase: c.spawn_base,
    spawnUrgency: c.spawn_urgency, spawnJitter: c.spawn_jitter, stun: c.stun_ticks };
}
export const POACH_DEFAULT = poachParams({ first_spawn: 20, intern_permille: 520, dev_permille: 260, intern_hp: 1, dev_hp: 2, intern_ticks: 85, dev_ticks: 105, hr_ticks: 80,
  speedup_permille: 280, spawn_min: 14, spawn_base: 32, spawn_urgency: 16, spawn_jitter: 10, stun_ticks: 32 });

/** ceo.json pitch.physics (thousandths) -> the numbers the sim uses. */
export function pitchPhysics(c) {
  const k = v => v / 1000;
  return { rise: k(c.rise), push: k(c.push), noiseRaise: k(c.noise_raise), noiseIdle: k(c.noise_idle), control: k(c.control), controlGain: k(c.control_gain), damping: k(c.damping), volatility: k(c.volatility),
    larpGain: k(c.larp_gain), larpDrain: k(c.larp_drain), larpStart: k(c.larp_start), larpStars: c.larp_stars,
    green: [c.green_start, c.green_end], red: [c.red_start, c.red_end] };
}

export class PitchSim {
  constructor(seed, maxSteps, ph) {
    this.rng = mulberry32(seed); this.ph = ph;
    this.step = 0; this.maxSteps = maxSteps;
    this.height = H0; this.wobble = this.rng() > 0.5 ? 8 : -8; this.vel = 0; this.larp = 0; this.armed = false;
    this.passed = [false, false]; this.clean = 0; this.status = 'playing';
  }

  // Returns what happened this step, for the visuals: { outside, raising, checkpoint: { i, clean } | null }.
  tick(keys) {
    if (this.status !== 'playing') return null;
    const raising = (keys & KEY_PITCH) !== 0;
    const p = progress(this.height);
    const ph = this.ph;
    const hm = 1 + p * ph.volatility;
    if (raising) {
      this.height += ph.rise;
      const out = this.wobble >= 0 ? 1 : -1;
      this.vel += out * (ph.push * hm);
      this.vel += (this.rng() - 0.5) * (ph.noiseRaise * hm);
    } else {
      this.vel += (this.rng() - 0.5) * (ph.noiseIdle * hm);
    }
    const control = ph.control + p * ph.controlGain;
    if (keys & KEY_LEFT) this.vel -= control;
    if (keys & KEY_RIGHT) this.vel += control;
    this.vel *= ph.damping;
    this.wobble += this.vel;

    const safe = safeHalf(this.height, this.ph.green);
    const abs = Math.abs(this.wobble);
    if (abs > safe) {
      if (raising) this.height = Math.max(H0, this.height - 0.35);
      this.larp = Math.max(0, this.larp - ph.larpDrain);
    } else if (raising) {
      this.larp = Math.min(100, this.larp + ph.larpGain);
    }
    if (this.larp >= ph.larpStart) this.armed = true;
    let checkpoint = null;
    for (let i = 0; i < 2; i++) {
      if (!this.passed[i] && this.height >= CHECKPOINTS[i]) {
        this.passed[i] = true;
        if (abs <= safe) this.clean++;
        checkpoint = { i, clean: abs <= safe };
      }
    }

    const red = redWidth(this.height, this.ph.red);
    const needle = GAUGE_X + GAUGE_W / 2 + this.wobble * (GAUGE_W / 2 / 92);
    this.step++;
    if (needle <= GAUGE_X + red || needle >= GAUGE_X + GAUGE_W - red) this.status = 'collapsed';
    else if (this.armed && this.larp <= 0) this.status = 'drained';
    else if (this.height >= H_MAX) this.status = 'won';
    else if (this.step >= this.maxSteps) this.status = 'timedout';
    return { outside: abs > safe, raising, checkpoint };
  }

  grade() {
    if (this.status !== 'won') return 0;
    return this.larp >= this.ph.larpStars[1] ? 3 : this.larp >= this.ph.larpStars[0] ? 2 : 1;
  }
}


export class PoachSim {
  constructor(seed, steps, p = POACH_DEFAULT) {
    this.p = p; this.rng = mulberry32(seed);
    this.steps = steps; this.timeLeft = steps;
    this.cells = Array(9).fill(null);
    this.interns = 0; this.devs = 0; this.lawsuits = 0; this.combo = 0; this.maxCombo = 0;
    this.stun = 0; this.spawnCd = p.firstSpawn; this.done = false;
  }
  get step() { return this.steps - this.timeLeft; }
  urgency() { return 1 - this.timeLeft / this.steps; }

  // Events: { t: 'spawn'|'escape'|'miss'|'bonk'|'hired'|'lawsuit', cell, role? }
  whack(cell, ev) {
    if (this.done || this.stun > 0 || cell < 0 || cell >= 9) return;
    const occ = this.cells[cell];
    if (!occ) { this.combo = 0; ev.push({ t: 'miss', cell }); return; }
    if (occ.role === 'hr') {
      this.cells[cell] = null; this.lawsuits++; this.combo = 0; this.stun = this.p.stun;
      ev.push({ t: 'lawsuit', cell }); return;
    }
    occ.hp -= 1;
    if (occ.hp > 0) { ev.push({ t: 'bonk', cell }); return; }
    this.cells[cell] = null;
    this.combo++;
    this.maxCombo = Math.max(this.maxCombo, this.combo);
    if (occ.role === 'dev') this.devs++; else this.interns++;
    ev.push({ t: 'hired', cell, role: occ.role });
  }

  spawn(ev) {
    const empty = [];
    for (let i = 0; i < 9; i++) if (!this.cells[i]) empty.push(i);
    if (!empty.length) return;
    const cell = empty[Math.floor(this.rng() * empty.length)];
    const roll = this.rng();
    const p = this.p, speed = 1 - this.urgency() * p.speedup;
    const [role, hp, base] = roll < p.internOdds ? ['intern', p.internHp, p.internTicks] : roll < p.devOdds ? ['dev', p.devHp, p.devTicks] : ['hr', 1, p.hrTicks];
    const dur = Math.floor(base * speed);
    this.cells[cell] = { role, hp, timer: dur, maxTimer: dur };
    ev.push({ t: 'spawn', cell, role });
  }

  tick(ev) {
    if (this.done) return;
    this.timeLeft -= 1;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.done = true; return; }
    if (this.stun > 0) this.stun -= 1;
    this.spawnCd -= 1;
    if (this.spawnCd <= 0) {
      this.spawn(ev);
      const p = this.p;
      this.spawnCd = Math.max(p.spawnMin, Math.floor(p.spawnBase - this.urgency() * p.spawnUrgency + this.rng() * p.spawnJitter));
    }
    for (let i = 0; i < 9; i++) {
      const o = this.cells[i];
      if (!o) continue;
      o.timer -= 1;
      if (o.timer <= 0) {
        if (o.role !== 'hr') this.combo = 0;
        this.cells[i] = null;
        ev.push({ t: 'escape', cell: i });
      }
    }
  }
}

export function replayPitch(seed, maxSteps, ph, inputs, end) {
  const sim = new PitchSim(seed, maxSteps, ph);
  let keys = 0, next = 0;
  while (sim.status === 'playing' && sim.step < end) {
    while (next < inputs.length && inputs[next][0] === sim.step) keys = inputs[next++][1];
    sim.tick(keys);
  }
  return sim;
}

export function replayPoach(seed, steps, inputs, end, p = POACH_DEFAULT) {
  const sim = new PoachSim(seed, steps, p), ev = [];
  let next = 0;
  while (!sim.done && sim.step < end) {
    while (next < inputs.length && inputs[next][0] === sim.step) sim.whack(inputs[next++][1], ev);
    sim.tick(ev);
    ev.length = 0;
  }
  return sim;
}
