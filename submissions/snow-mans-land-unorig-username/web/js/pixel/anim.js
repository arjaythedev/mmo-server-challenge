// Picks each player's sprite pose from how they move and their flags, one step per frame. Pure, no DOM.

const WALK = ['walk0', 'walk1', 'walk2', 'walk3'], THROW = ['throw0', 'throw1', 'throw2'];
const SPEED = 0.03, WALK_MS = 120, BREATHE_MS = 600, THROW_MS = 300; // SPEED: units/ms to count as walking (players run at 0.1)

export class Animator {
  constructor() {
    this.st = new Map(); // id -> what the last step saw
    this.out = new Map(); // id -> {pose, facing, bob}, the same object every step
    this.gen = 0;
  }

  // ents: [{id, x, y, throwing, out, gift}]; nowMs: the frame's clock. Ids not in ents are forgotten.
  step(ents, nowMs) {
    const gen = ++this.gen;
    for (const e of ents) {
      let s = this.st.get(e.id), o = this.out.get(e.id);
      if (!s) {
        this.st.set(e.id, (s = { x: e.x, y: e.y, at: nowMs, born: nowMs, walkMs: 0, walking: false, still: 0, facing: 1, throwing: false, throwAt: -Infinity, gen }));
        this.out.set(e.id, (o = { pose: 'idle', facing: 1, bob: 0 }));
      }
      // Speed, not distance per frame, so 240 Hz screens walk too; one still frame (an interpolation hold) keeps the cycle going.
      const dx = e.x - s.x, dy = e.y - s.y, min = SPEED * (nowMs - s.at);
      const moving = (dx !== 0 || dy !== 0) && dx * dx + dy * dy > min * min;
      s.still = moving ? 0 : s.still + 1;
      const walking = moving || (s.walking && s.still === 1);
      if (moving && Math.abs(dx) > min) s.facing = Math.sign(dx);
      if (e.throwing && !s.throwing) s.throwAt = nowMs;
      const sinceThrow = nowMs - s.throwAt;
      let pose, bob = 0;
      if (e.out) pose = 'out';
      else if (sinceThrow < THROW_MS) pose = THROW[Math.floor(sinceThrow / (THROW_MS / 3))];
      else if (walking) pose = WALK[Math.floor(s.walkMs / WALK_MS) % 4];
      else { pose = e.gift ? 'carry' : 'idle'; bob = Math.floor((nowMs - s.born) / BREATHE_MS) % 2; }
      s.walkMs = walking ? s.walkMs + nowMs - s.at : 0; // a stop resets the cycle, so the next walk starts on walk0
      s.x = e.x; s.y = e.y; s.at = nowMs; s.throwing = !!e.throwing; s.walking = walking; s.gen = gen;
      o.pose = pose; o.facing = s.facing; o.bob = bob;
    }
    for (const [id, s] of this.st) if (s.gen !== gen) { this.st.delete(id); this.out.delete(id); }
    return this.out;
  }
}
