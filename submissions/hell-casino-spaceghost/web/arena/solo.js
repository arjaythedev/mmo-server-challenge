// Local 20 Hz drills. Only the drill owns these actors, shots and hit points.
import { canStand, wallDepth } from "./district.js";
import { guns } from "./roster.js";
import { clearLine, inPillar } from "./geometry.js";

import { cast, drills, mobHeight } from "./cast.js";

const waves = [
  [0, 3],
  [1, 5],
  [4, 2, 3],
];
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const lift = (m) => cast[m.kind].float || 0;
function sight(s,x,y,tx,ty) {
  return s.layout ? wallDepth(s.layout,x,y,tx-x,ty-y)>1 : clearLine(x,y,tx,ty);
}
function outside(s,x,y) {
  return s.layout ? !canStand(s.layout,x,y) : Math.abs(x)>146 || Math.abs(y)>106;
}
function move(s, actor, dx, dy) {
  if (s.layout) {
    if (canStand(s.layout,actor.x+dx,actor.y)) actor.x+=dx;
    if (canStand(s.layout,actor.x,actor.y+dy)) actor.y+=dy;
    return;
  }
  const x = clamp(actor.x + dx, -138, 138),
    y = clamp(actor.y + dy, -98, 98);
  if (!inPillar(x, actor.y)) actor.x = x;
  if (!inPillar(actor.x, y)) actor.y = y;
}
const berths = [
  [0, 78],
  [65, 82],
  [-63, 76],
  [122, 60],
  [-122, 60],
  [0, -80],
  [65, -82],
  [-63, -76],
  [122, -60],
  [-122, -60],
];
function addMob(s, kind) {
  const distance = ([x, y]) => Math.hypot(x - s.x, y - s.y);
  const marks = s.layout ? s.layout.LAND : berths;
  const sites = marks.filter(([x, y]) =>
    s.mobs.every((m) => !m.hp || Math.hypot(x - m.x, y - m.y) > 40),
  );
  // For the first approach put the first boarder in sight straight down the deck.
  const [x, y] =
    s.tick === 0 && s.nextId < 2
      ? berths[s.nextId]
      : (sites.length ? sites : marks).reduce((a, b) => (distance(a) >= distance(b) ? a : b));
  const id = ++s.nextId;
  s.mobs.push({
    id,
    kind,
    x,
    y,
    hp: cast[kind].hp,
    ready: s.tick + 24 + (id % 4) * 6,
    tell: 0,
    hurt: 0,
    small: 0,
    large: 0,
    chilled: 0,
    stride: 0,
    aim: 0,
  });
}
function hit(s, m, gun, damage) {
  if (!m.hp) return;
  const kind = guns[gun][1];
  m.hp = Math.max(0, m.hp - damage - (kind === "expand" && m.small ? 18 : 0));
  m.hurt = 5;
  if (!m.hp) {
    s.kills++;
    return;
  }
  if (kind === "ice") {
    m.chilled = 32;
    m.tell = 0;
  }
  if (kind === "shrink") {
    m.small = 38;
    m.large = 0;
  }
  if (kind === "expand") {
    m.large = 30;
    m.small = 0;
  }
}
function fire(s, { yaw, horizon, gun }) {
  const [, effect, damage, recovery, reach, radius] = guns[gun];
  const sn = Math.sin(yaw),
    cs = Math.cos(yaw),
    pitch = horizon / 320;
  s.nextShot = s.tick + recovery;
  s.shots++;
  if (["contact", "ray", "fan", "expand", "shrink"].includes(effect)) {
    let target,
      nearest = Infinity;
    for (const m of s.mobs) {
      const dx = m.x - s.x,
        dy = m.y - s.y,
        depth = sn * dx + cs * dy,
        z = 41 + depth * pitch;
      const width = (m.small ? 5 : 11) + radius + (effect === "fan" ? depth * 0.055 : 0);
      if (
        !m.hp ||
        depth < 0 ||
        depth > Math.min(reach, nearest) ||
        Math.abs(cs * dx - sn * dy) > width ||
        z < lift(m) - 4 ||
        z > lift(m) + mobHeight(m) ||
        !sight(s,s.x,s.y,m.x,m.y)
      )
        continue;
      target = m;
      nearest = depth;
    }
    if (target) hit(s, target, gun, damage);
  } else {
    s.shotsInAir.push({
      x: s.x,
      y: s.y,
      z: effect === "mine" ? 4 : 41,
      dx: sn * reach,
      dy: cs * reach,
      dz: pitch * reach,
      gun,
      age: 0,
      owner: 0,
    });
  }
}
function attack(s, m) {
  const c = cast[m.kind];
  if (m.kind === 1) {
    const dx = s.x - m.x,
      dy = s.y - m.y;
    if (
      Math.hypot(dx, dy) < 42 &&
      Math.cos(Math.atan2(dx, dy) - m.aim) > 0.65 &&
      sight(s,m.x,m.y,s.x,s.y)
    )
      s.hp = Math.max(0, s.hp - c.damage);
    return;
  }
  const offsets = m.kind === 4 ? [-0.17, 0, 0.17] : m.kind === 3 ? [-0.045, 0.045] : [0];
  for (const off of offsets) {
    const a = m.aim + off;
    s.shotsInAir.push({
      x: m.x,
      y: m.y,
      z: 34,
      dx: Math.sin(a) * c.bolt,
      dy: Math.cos(a) * c.bolt,
      dz: 0,
      owner: m.id,
      color: c.color,
      damage: c.damage,
      age: 0,
    });
  }
}
function think(s, m) {
  const c = cast[m.kind];
  m.hurt = Math.max(0, m.hurt - 1);
  if (!m.hp) return;
  m.small = Math.max(0, m.small - 1);
  m.large = Math.max(0, m.large - 1);
  if (m.chilled) {
    m.chilled--;
    return;
  }
  if (m.tell) {
    if (!--m.tell) {
      attack(s, m);
      m.ready = s.tick + c.recovery;
    }
    return;
  }
  const dx = s.x - m.x,
    dy = s.y - m.y,
    dist = Math.max(1, Math.hypot(dx, dy));
  const clear = sight(s,m.x,m.y,s.x,s.y);
  if (clear && dist <= c.reach && s.tick >= m.ready) {
    m.aim = Math.atan2(dx, dy);
    m.tell = c.tell;
    return;
  }
  let tx = s.x,
    ty = s.y;
  if (!clear && s.layout) {
    const corners=s.layout.PIER.flatMap(([a,b,c,d])=>[[a-18,b-18],[a-18,d+18],[c+18,b-18],[c+18,d+18]]);
    let best=Infinity;
    for (const [x,y] of corners) {
      const score=Math.hypot(x-m.x,y-m.y)+Math.hypot(x-s.x,y-s.y);
      if (score<best && Math.hypot(x-m.x,y-m.y)>8 && sight(s,m.x,m.y,x,y) && sight(s,x,y,s.x,s.y)) {
        best=score; tx=x; ty=y;
      }
    }
  } else if (!clear) {
    // Go around the end of the obstructing post on the boarder's own side.
    const post = (m.x + s.x) / 2 >= 0 ? 78 : -78;
    if (Math.abs(m.y) < 33) {
      tx = m.x;
      ty = m.y >= 0 ? 38 : -38;
    } else {
      tx = post + (s.x >= post ? 26 : -26);
      ty = m.y >= 0 ? 38 : -38;
    }
  }
  let vx = tx - m.x,
    vy = ty - m.y;
  const n = Math.max(1, Math.hypot(vx, vy));
  vx /= n;
  vy /= n;
  if (clear && m.kind !== 1 && dist < c.reach * 0.8) {
    const strafe = Math.sin(s.tick * 0.037 + m.id * 2.4) > 0.1 ? 0.72 : -0.72;
    const approach = dist < 58 ? -0.58 : 0.05;
    vx = (dx / dist) * approach + (dy / dist) * strafe;
    vy = (dy / dist) * approach - (dx / dist) * strafe;
  }
  for (const other of s.mobs) {
    if (other === m || !other.hp) continue;
    const x = m.x - other.x,
      y = m.y - other.y,
      d = Math.max(1, Math.hypot(x, y));
    if (d < 30) {
      vx += (x / d) * (1 - d / 30);
      vy += (y / d) * (1 - d / 30);
    }
  }
  const oldX = m.x,
    oldY = m.y;
  move(s,m, vx * c.speed, vy * c.speed);
  m.stride += Math.hypot(m.x - oldX, m.y - oldY);
}
function projectiles(s) {
  s.shotsInAir = s.shotsInAir.filter((p) => {
    p.age++;
    const nx = p.x + p.dx,
      ny = p.y + p.dy,
      nz = p.z + p.dz;
    const wall = outside(s,nx,ny) || !sight(s,p.x,p.y,nx,ny);
    if (p.owner) {
      if (wall || p.age > 100) return false;
      p.x = nx;
      p.y = ny;
      if (Math.hypot(s.x - nx, s.y - ny) < 11) {
        s.hp = Math.max(0, s.hp - p.damage);
        return false;
      }
      return true;
    }
    const [, effect, damage, , , radius] = guns[p.gun];
    // Sample the flight segment so a fast plasma bolt cannot skip a small target.
    const steps = Math.max(1, Math.ceil(Math.hypot(p.dx, p.dy, p.dz) / 7));
    let impact = false;
    for (let i = 0; i < steps; i++) {
      const x = p.x + p.dx / steps,
        y = p.y + p.dy / steps,
        z = p.z + p.dz / steps;
      if (outside(s,x,y) || !sight(s,p.x,p.y,x,y)) {
        impact = true;
        break;
      }
      p.x = x;
      p.y = y;
      p.z = z;
      if (z < 1 || z > 92) {
        impact = true;
        break;
      }
      if (effect === "orb") continue;
      if (effect === "mine" && p.age < 12) continue;
      if (
        s.mobs.some(
          (m) =>
            m.hp &&
            Math.hypot(x - m.x, y - m.y) < (effect === "mine" ? radius * 0.76 : m.small ? 6 : 13) &&
            (effect === "mine" || (z >= lift(m) - 4 && z <= lift(m) + mobHeight(m) + 4)),
        )
      ) {
        impact = true;
        break;
      }
    }
    if (effect === "orb") {
      p.dz -= 0.5;
      if (p.z < 2) {
        p.z = 2;
        p.dx *= 0.62;
        p.dy *= 0.62;
        p.dz = Math.abs(p.dz) * 0.5;
        impact = wall;
      }
    }
    if (!impact && p.age < (effect === "orb" ? 19 : effect === "mine" ? 120 : 80)) return true;
    for (const m of s.mobs) {
      const vertical = Math.max(0, lift(m) - p.z, p.z - lift(m) - mobHeight(m));
      if (m.hp && Math.hypot(m.x - p.x, m.y - p.y, vertical) < radius && sight(s,p.x,p.y,m.x,m.y))
        hit(s, m, p.gun, damage);
    }
    return false;
  });
}

export function createDrill(mode,layout=null) {
  if (!Object.hasOwn(drills, mode)) throw new Error("Unknown solo drill");
  const s = {
    mode, layout, caches:layout ? 15 : 0, lamps:0,
    x: 0,
    y: -82,
    hp: 100,
    tick: 0,
    ticks: mode === "lantern" ? 1200 : 2400,
    wave: 1,
    kills: 0,
    nextId: 0,
    nextWave: 0,
    nextSpawn: 100,
    nextShot: 0,
    shots: 0,
    mobs: [],
    shotsInAir: [],
    result: "",
  };
  for (const kind of waves[0]) addMob(s, kind);
  return s;
}
export function stepDrill(s, control) {
  if (s.result) return;
  s.tick++;
  s.ticks--;
  const { buttons, yaw, gun } = control;
  const forward = Number(!!(buttons & 1)) - Number(!!(buttons & 2)),
    side = Number(!!(buttons & 8)) - Number(!!(buttons & 4));
  const stride = (s.layout ? 11 : 7)*(forward && side ? Math.SQRT1_2 : 1);
  move(
    s, s,
    stride * (Math.sin(yaw) * forward + Math.cos(yaw) * side),
    stride * (Math.cos(yaw) * forward - Math.sin(yaw) * side),
  );
  if (s.layout && s.mode==="lantern") {
    for (const [i,[x,y]] of s.layout.CACHE.entries()) {
      if ((s.caches & (1<<i)) && Math.hypot(s.x-x,s.y-y)<40) {
        s.caches &= ~(1<<i); s.lamps++; s.hp=Math.min(100,s.hp+15);
        if (s.lamps===3) {s.result=drills.lantern.win;return;}
      }
    }
  }
  if (buttons & 16 && s.tick >= s.nextShot) fire(s, control);
  for (const m of s.mobs) think(s, m);
  projectiles(s);
  s.mobs = s.mobs.filter((m) => m.hp || m.hurt);
  if (!s.hp) {
    s.result = "Overrun";
    return;
  }
  if (s.mode === "boarding" && !s.mobs.length) {
    if (s.wave === waves.length) {
      s.result = drills.boarding.win;
      return;
    }
    if (!s.nextWave) {
      s.nextWave = s.tick + 28;
      s.hp = Math.min(100, s.hp + 18);
      s.shotsInAir = s.shotsInAir.filter((p) => !p.owner);
    }
    if (s.tick >= s.nextWave) {
      for (const kind of waves[s.wave++]) addMob(s, kind);
      s.nextWave = 0;
    }
  }
  if (!s.ticks) {
    s.result = s.mode === "lantern" ? drills.lantern.win : "Time at the bell";
    return;
  }
  if (s.mode === "lantern") {
    s.wave = 1 + Math.min(2, Math.floor(s.tick / 400));
    if (s.tick >= s.nextSpawn && s.mobs.length < (s.tick < 400 ? 2 : 3)) {
      addMob(s, [0, 3, 1, 5, 4, 2][s.nextId % 6]);
      s.nextSpawn = s.tick + Math.max(14, 50 - s.wave * 10);
    }
  }
}
