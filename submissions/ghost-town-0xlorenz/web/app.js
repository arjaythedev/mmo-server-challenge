// Ghost Town — Haunted Frontier MMO Client
// South-to-North progression (no swamps), Safe Zones (no portals), buy upgrades anywhere,
// plasma drop & coin vacuum visual flair, dangerous Banshees, giant Rifts & Beam Distance upgrade.

import { createScene } from './scene.js?v=4';

// ------------------------------------------------------------ Protocol
const C = {
  HELLO: 0x01,
  MOVE: 0x02,
  USE: 0x03,
  LAYER: 0x04,
  DEPOSIT: 0xA1,
  BUY_UPGRADE: 0xA2,
  CHAT: 0xA3,
  CAPTURE: 0xA4,
  TRAP: 0xA5,
  CHEST: 0xA7,
  TETHER: 0xA8,
  AUTH: 0xA9,
};

const S = {
  WELCOME: 0x81,
  STATE: 0x82,
  LEAVE: 0x83,
  INFO: 0x84,
  RESULT: 0x85,
  HOTSPOT: 0x86,
  TICK_END: 0x87,
  REJECT: 0x88,
  PROFILE: 0xA1,
  CHAT: 0xA2,
  FEED: 0xA3,
  RIFTS: 0xA4,
  HAZARD: 0xA5,
  BOSS: 0xA6,
  AUTH: 0xA7,
};

const REJECT_MSG = {
  1: 'Recover first!',
  2: 'Leave the Safe Zone to hunt ghosts!',
  4: 'Upgrade your Proton Stream (or head further North) for this ghost!',
  6: 'Walk closer to a Safe Zone or Haunted Chest',
  7: 'Not enough plasma',
  8: 'Already maxed / looted!',
  11: 'Your plasma tank is empty',
  12: 'Cooldown active',
  13: 'Invalid request',
  15: 'Radar recharging (1s)',
  16: 'Stand on a Crypt Gate to enter the Northern Catacombs',
  17: 'Buy the Crypt Cloak (1,500 P) in Upgrades [B] to enter Catacombs!',
};

// Fixed, deterministic plasma per ghost tier
const GHOST_TYPES = [
  { tier: 0, name: 'Wisp',         plasma: 10,   r: 8,  pullSec: 0.72, minStream: 0, color: '#7ef9ff', aggro: 'shy' },
  { tier: 1, name: 'Shade',        plasma: 40,   r: 12, pullSec: 1.30, minStream: 0, color: '#47b8ff', aggro: 'bolt' },
  { tier: 2, name: 'Banshee',      plasma: 120,  r: 16, pullSec: 2.05, minStream: 1, color: '#39ff9c', aggro: 'banshee' },
  { tier: 3, name: 'Revenant',     plasma: 350,  r: 20, pullSec: 2.65, minStream: 2, color: '#ffd452', aggro: 'curse' },
  { tier: 4, name: 'Abyssal Lord', plasma: 1000, r: 26, pullSec: 3.45, minStream: 3, color: '#ff3b5c', aggro: 'boss' },
];

const GEAR_COLORS = ['#39ff9c', '#3ee8ff', '#ffd452', '#ff6b35', '#c86bff', '#ff3864'];
const REACH_STEPS = [100, 130, 160, 195, 235, 280];

// ------------------------------------------------------------ South-to-North Frontier World
// 0..3: Southern Starter Safe Havens (everyone spawns here!)
// 4..6: Forward Safe Camps as you travel North into deadlier lands
const SAFE_ZONES = [
  { name: 'Willow Creek',       x: 1850, y: 8950, kind: 'south' },
  { name: "Deadman's Haven",    x: 4150, y: 8820, kind: 'south' },
  { name: 'Redrock Crossing',   x: 6350, y: 8980, kind: 'south' },
  { name: 'Dusty Outpost',      x: 8350, y: 8750, kind: 'south' },
  { name: 'Lantern Camp',       x: 3150, y: 5650, kind: 'mid' },
  { name: 'Iron Rail Camp',     x: 7050, y: 5450, kind: 'mid' },
  { name: 'Frostwatch Shelter', x: 5050, y: 2950, kind: 'north' },
];

// Winding frontier trails climbing from South towns -> Mid camps -> Northern shelter & crypts
const DIRT_ROADS = [
  // Southern coastal frontier road linking the 4 starter towns
  [[1850, 8950], [3000, 9120], [4150, 8820]],
  [[4150, 8820], [5280, 9060], [6350, 8980]],
  [[6350, 8980], [7400, 8980], [8350, 8750]],
  // Climbing North from starter towns -> Mid camps
  [[1850, 8950], [2950, 7900], [3150, 5650]],
  [[4150, 8820], [3850, 7150], [3150, 5650]],
  [[6350, 8980], [6520, 7100], [7050, 5450]],
  [[8350, 8750], [8600, 6950], [7050, 5450]],
  // Mid lateral pass
  [[3150, 5650], [5100, 5880], [7050, 5450]],
  // Climbing deep North -> Frostwatch Shelter & Northern Abyss
  [[3150, 5650], [3850, 4150], [5050, 2950]],
  [[7050, 5450], [6200, 4120], [5050, 2950]],
  [[5050, 2950], [5050, 1950], [5050, 1230]],
  [[3150, 5650], [2100, 3450], [1650, 1650]],
  [[7050, 5450], [8100, 3400], [8400, 1720]],
];

// Abandoned Frontier Railroad snaking South-West -> North-East
const RAIL_PATH = [
  [950, 9150], [1850, 8950], [3150, 7450], [4950, 6550], [7050, 5450], [8350, 3650], [9100, 1850],
];

// 2 Northern Cursed Catacombs (Layer 1 — unlocked with Crypt Cloak; center-north is the Crown Citadel Boss Arena!)
const CATACOMBS = [
  { name: 'Sunken Ossuary',    x: 1550, y: 1150, r: 580 },
  { name: 'Brimstone Crypt',   x: 8450, y: 1220, r: 580 },
];

// Line icons (24x24 stroke paths)
const svgIcon = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const ICONS = {
  stream: svgIcon('<path d="M13 2 5 13h6l-1 9 9-12h-6z"/>'),
  reach: svgIcon('<path d="M3 12h15M14 7l5 5-5 5M3 8v8"/>'),
  cooler: svgIcon('<path d="M12 2v20M3.500 7l17 10M20.500 7l-17 10M9 3.500l3 2.500 3-2.500M9 20.500l3-2.500 3 2.500"/>'),
  tank: svgIcon('<path d="M9 3h6M10 3v5l-5 10a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3L14 8V3M7.500 14h9"/>'),
  armor: svgIcon('<path d="M12 3l8 3v6c0 5-3.500 8-8 9-4.500-1-8-4-8-9V6z"/>'),
  trap: svgIcon('<path d="M3 14c2-6 16-6 18 0M3 14l3 5 3-4 3 5 3-5 3 4 3-5"/><circle cx="12" cy="12" r="1.600"/>'),
  cloak: svgIcon('<path d="M12 3c-4 0-6 3-6 7l-2 11h16l-2-11c0-4-2-7-6-7zM9 10c1-2 5-2 6 0l-3 4z"/>'),
  regen: svgIcon('<path d="M12 20C5 14 3 11 3 8a4.500 4.500 0 0 1 9-1 4.500 4.500 0 0 1 9 1c0 3-2 6-9 12zM12 9v6M9 12h6"/>'),
};

// 7 Distinct Icon-Driven Upgrades (buyable ANYWHERE!)
const UPGRADES = [
  {
    id: 0, icon: ICONS.stream, name: 'Proton Stream',
    shortVals: ['Base', 'Banshees', 'Revenants', 'Lords', '+80% Spd', 'MAX Spd'],
    vals: ['Base speed • Wisps/Shades', '+22% spd • +Banshees', '+44% spd • +Revenants', '+66% spd • +Lords', '+88% capture speed', '+110% MAX speed'],
    desc: 'Pulls ghosts faster and unlocks stronger tiers (Lv1 Banshee, Lv2 Revenant, Lv3 Abyssal Lord).',
    costs: [80, 280, 900, 2800, 8000],
  },
  {
    id: 1, icon: ICONS.reach, name: 'Beam Distance',
    shortVals: ['100m', '130m', '160m', '195m', '235m', '280m'],
    vals: ['100m reach', '130m reach', '160m reach', '195m reach', '235m reach', '280m MAX reach'],
    desc: 'Extends Proton Tether distance so you can wrangle dangerous Banshees, Revenants, and Lords from safer range.',
    costs: [60, 210, 680, 2100, 5800],
  },
  {
    id: 2, icon: ICONS.cooler, name: 'Cryo-Cooler',
    shortVals: ['Base', '-18%', '-32%', '-45%', '-56%', '-66%'],
    vals: ['Base heat', '-18% heat', '-32% heat', '-45% heat', '-56% heat', '-66% heat'],
    desc: 'Slows Proton Pack heat buildup and cools faster so you can chain-capture without overheating.',
    costs: [60, 220, 700, 2200, 6000],
  },
  {
    id: 3, icon: ICONS.tank, name: 'Ecto Tank',
    shortVals: ['300p', '800p', '2k', '5k', '12k', '30k'],
    vals: ['300 plasma', '800 plasma', '2,000 plasma', '5,000 plasma', '12,000 plasma', '30,000 plasma'],
    desc: 'Increases carry capacity. Banking at 100% full in a Safe Zone gives a +20% Vault Plasma Bonus!',
    costs: [80, 240, 700, 2000, 5500],
  },
  {
    id: 4, icon: ICONS.armor, name: 'Ecto-Armor',
    shortVals: ['3 ♥', '4 ♥', '5 ♥', '6 ♥', '7 ♥', '8 ♥'],
    vals: ['3 Lives', '4 Lives', '5 Lives', '6 Lives', '7 Lives', '8 Lives'],
    desc: 'Adds extra Shield Lives (up to 8) and longer invulnerability after taking a hit. Dying respawns you at a Safe Zone with 0 plasma.',
    costs: [75, 260, 800, 2400, 6500],
  },
  {
    id: 5, icon: ICONS.trap, name: 'Electro-Trap',
    shortVals: ['Locked', '12s CD', '9s CD', '6s CD'],
    vals: ['Locked', '12s CD • 85m', '9s CD • 115m', '6s CD • 145m'],
    desc: 'Press [Space] to drop a shock snare that stuns & pulls nearby ghosts, doubles capture speed, and grants +25% bonus plasma.',
    costs: [120, 600, 2200],
  },
  {
    id: 6, icon: ICONS.cloak, name: 'Crypt Cloak',
    shortVals: ['Locked', 'Owned'],
    vals: ['Locked', 'Catacombs Open'],
    desc: 'Unlocks Layer 1: Northern Cursed Catacombs (+100% plasma, Revenants & Abyssal Lords). Stand on a Crypt Gate and press [Q].',
    costs: [1500],
    layerBit: 2,
  },
  {
    id: 7, icon: ICONS.regen, name: 'Life Regen',
    shortVals: ['Off', '1 / 20s', '1 / 10s', '1 / 5s'],
    vals: ['Off', '+1 ♥ every 20s', '+1 ♥ every 10s', '+1 ♥ every 5s'],
    desc: 'Endgame vitality core that automatically regenerates 1 lost Shield Life anywhere on the map (Lv1: 20s, Lv2: 10s, Lv3: 5s).',
    costs: [10000, 20000, 30000],
  },
];

const SAFE_ZONE_R = 180;
const WORLD_SIZE = 10000;
// Mirrors world.valk: a captured ghost can't attack or be wrangled until this many ticks later
const HAUNT_RESPAWN_TICKS = 280, RIFT_GHOST_RESPAWN_TICKS = 170;
const RISE_TICKS = 26;   // start the 1.1 s rise early enough that a ghost is solid before it can attack
const TERRAIN_GRID = 400;
const TERRAIN_CELL = 25;
const DIR8 = [
  [1, 0], [0.707, 0.707], [0, 1], [-0.707, 0.707],
  [-1, 0], [-0.707, -0.707], [0, -1], [0.707, -0.707],
];

// Custom handcrafted South -> North towns, cemeteries, mines, canyons, ruins & campfires
const LANDMARKS = [];
const LANTERNS = [];
const CAMPFIRES = [];

(function buildFrontierWorld() {
  const townSpecs = [
    // 0: Willow Creek (SW starter town)
    {
      idx: 0,
      fires: [[-110, 68], [116, -42]],
      cemetery: [40, -370, 'Willow Creek Cemetery'],
    },
    // 1: Deadman's Haven (Main South starter town)
    {
      idx: 1,
      fires: [[-126, 76], [130, -56]],
      cemetery: [-260, -390, 'Boot Hill Cemetery'],
    },
    // 2: Redrock Crossing (SE-mid starter town)
    {
      idx: 2,
      fires: [[108, -32], [-118, 86]],
      cemetery: [190, -380, 'Redrock Graveyard'],
    },
    // 3: Dusty Outpost (SE starter town)
    {
      idx: 3,
      fires: [[-105, -75], [115, 88]],
      cemetery: [-150, -390, 'Dry Gulch Graves'],
    },
    // 4: Lantern Camp (Mid-West forward Safe Camp)
    {
      idx: 4,
      fires: [[-95, 54], [98, -44]],
      cemetery: null,
    },
    // 5: Iron Rail Camp (Mid-East forward Safe Camp)
    {
      idx: 5,
      fires: [[92, -60], [-104, 62]],
      cemetery: null,
    },
    // 6: Frostwatch Shelter (Northern forward Safe Shelter)
    {
      idx: 6,
      fires: [[-92, 62], [96, 58]],
      cemetery: null,
    },
  ];

  for (const ts of townSpecs) {
    const p = SAFE_ZONES[ts.idx];
    for (const [fx, fy] of ts.fires) CAMPFIRES.push({ x: p.x + fx, y: p.y + fy });
    if (ts.cemetery) {
      const [cx, cy, cname] = ts.cemetery;
      LANDMARKS.push({
        kind: 'graveyard', name: cname, x: p.x + cx, y: p.y + cy, r: 165,
        tiers: [0, 0, 0, 0], layer: 0,
      });
    }
    for (let a = 0; a < 6; a++) {
      const ang = a * (Math.PI / 3) + ts.idx * 0.4;
      LANTERNS.push({ x: p.x + Math.cos(ang) * 144, y: p.y + Math.sin(ang) * 144 });
    }
  }

  // Band 2: Mid-South Frontier (y = 5800..7500) -> Shades & Wisps!
  const midSouthSites = [
    { kind: 'mine', name: 'Silver Creek Shaft', x: 2450, y: 7150, r: 185, tiers: [0, 1, 1, 1], layer: 0 },
    { kind: 'ruin', name: 'Old Timber Mill',    x: 4750, y: 6950, r: 190, tiers: [0, 1, 1, 1], layer: 0 },
    { kind: 'mine', name: 'Derailment Yard',    x: 6850, y: 7100, r: 185, tiers: [0, 1, 1, 1], layer: 0 },
    { kind: 'ruin', name: 'Copperhead Camp',    x: 8450, y: 6650, r: 185, tiers: [1, 1, 1, 1], layer: 0 },
  ];

  // Band 3: Central Haunted Wilds (y = 3600..5500) -> Banshees & Shades!
  const centralSites = [
    { kind: 'ruin', name: 'Gallows Hill',       x: 1950, y: 4650, r: 200, tiers: [1, 2, 2, 2], layer: 0 },
    { kind: 'mine', name: 'Widowmaker Mine',    x: 4950, y: 4750, r: 210, tiers: [1, 2, 2, 2], layer: 0 },
    { kind: 'ruin', name: 'Cinder Abbey',       x: 8150, y: 4450, r: 205, tiers: [1, 2, 2, 2], layer: 0 },
    { kind: 'mine', name: 'Shrieking Gorge',    x: 3650, y: 3950, r: 200, tiers: [2, 2, 2, 2], layer: 0 },
    { kind: 'ruin', name: 'Vulture Spire',      x: 6450, y: 3900, r: 200, tiers: [2, 2, 2, 2], layer: 0 },
  ];

  // Band 4: Northern Shadowlands & Abyss (y = 1400..3400) -> Banshees, Revenants & Abyssal Lords!
  const northSites = [
    { kind: 'ruin', name: 'Ashbone Wastes',     x: 2550, y: 2550, r: 220, tiers: [2, 3, 3, 3], layer: 0 },
    { kind: 'ruin', name: 'Obsidian Scar',      x: 7550, y: 2450, r: 220, tiers: [2, 3, 3, 3], layer: 0 },
    { kind: 'ruin', name: 'Throne of Cinders',  x: 3450, y: 1550, r: 225, tiers: [3, 3, 3, 4], layer: 0 },
    { kind: 'ruin', name: 'Harrowing Reach',    x: 6750, y: 1580, r: 225, tiers: [3, 3, 3, 4], layer: 0 },
  ];

  for (const s of [...midSouthSites, ...centralSites, ...northSites]) LANDMARKS.push(s);

  // 3 Northern Cursed Catacombs (Layer 1 -> Revenants & Abyssal Lords, +100% plasma!)
  for (const k of CATACOMBS) {
    LANDMARKS.push({
      kind: 'catacomb', name: k.name, x: k.x, y: k.y, r: k.r - 70,
      tiers: [3, 3, 3, 4, 4], layer: 1,
    });
  }

  // Assign deterministic chest index & Vault reward matching server world.valk 1-to-1!
  LANDMARKS.forEach((lm, idx) => {
    lm.chestIdx = idx;
    lm.chestReward = idx < 4 ? 100 : idx < 8 ? 250 : idx < 13 ? 600 : idx < 17 ? 1500 : 3500;
  });
})();

// Cemetery fences are solid: these are the exact blocked cells tools/gen_terrain.py writes to terrain.txt
const FENCE_CELLS = new Set();
for (const lm of LANDMARKS) {
  if (lm.kind !== 'graveyard') continue;
  const c = Math.floor(lm.x / TERRAIN_CELL), r = Math.floor(lm.y / TERRAIN_CELL);
  lm.fence = { x: (c + 0.5) * TERRAIN_CELL, y: (r + 0.5) * TERRAIN_CELL };   // centre of the 9x9-cell ring
  for (let dr = -4; dr <= 4; dr++) for (let dc = -4; dc <= 4; dc++) {
    if (Math.max(Math.abs(dr), Math.abs(dc)) === 4 && !(dr === 4 && Math.abs(dc) <= 1)) FENCE_CELLS.add((r + dr) * TERRAIN_GRID + c + dc);
  }
}

const enc = new TextEncoder();
const dec = new TextDecoder();

class W {
  constructor(op) { this.b = []; this.op = op; }
  u8(v) { this.b.push(v & 255); return this; }
  u16(v) { this.b.push(v & 255, (v >> 8) & 255); return this; }
  u32(v) { this.b.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255); return this; }
  f32(v) { const a = new Uint8Array(new Float32Array([v]).buffer); this.b.push(...a); return this; }
  str(s) { const a = enc.encode(s).slice(0, 255); this.b.push(a.length, ...a); return this; }
  bytes() { const n = this.b.length + 1; return new Uint8Array([n & 255, n >> 8, this.op, ...this.b]); }
}

class R {
  constructor(dv, p, end) { this.dv = dv; this.p = p; this.end = end; }
  u8() { return this.dv.getUint8(this.p++); }
  u16() { const v = this.dv.getUint16(this.p, true); this.p += 2; return v; }
  u32() { const v = this.dv.getUint32(this.p, true); this.p += 4; return v; }
  u64() {
    const lo = this.dv.getUint32(this.p, true);
    const hi = this.dv.getUint32(this.p + 4, true);
    this.p += 8;
    return hi * 4294967296 + lo;
  }
  f32() { const v = this.dv.getFloat32(this.p, true); this.p += 4; return v; }
  str() {
    const n = this.u8();
    const s = dec.decode(new Uint8Array(this.dv.buffer, this.dv.byteOffset + this.p, n));
    this.p += n;
    return s;
  }
}

// ------------------------------------------------------------ Soft Procedural Web Audio Engine
let audioCtx = null;
let masterGain = null;
let noiseBuf = null;
let muted = false;
let beamAudio = null;

function ensureAudio() {
  if (muted) return null;
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    audioCtx = new AC();
    const comp = audioCtx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 6;
    masterGain = audioCtx.createGain();
    masterGain.gain.value = 0.36;
    masterGain.connect(comp);
    comp.connect(audioCtx.destination);

    const len = audioCtx.sampleRate * 2;
    noiseBuf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  }
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}

function playTone(freq, dur, type = 'sine', vol = 0.08, endFreq = null, delay = 0) {
  const ac = ensureAudio();
  if (!ac) return;
  const t0 = ac.currentTime + delay;
  const osc = ac.createOscillator();
  const g = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (endFreq !== null) osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.linearRampToValueAtTime(vol, t0 + Math.min(0.012, dur * 0.2));
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g); g.connect(masterGain);
  osc.start(t0); osc.stop(t0 + dur + 0.02);
}

function playNoise(dur, filterType, freqStart, freqEnd, q, vol, delay = 0) {
  const ac = ensureAudio();
  if (!ac || !noiseBuf) return;
  const t0 = ac.currentTime + delay;
  const src = ac.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  const flt = ac.createBiquadFilter();
  flt.type = filterType;
  flt.Q.value = q;
  flt.frequency.setValueAtTime(freqStart, t0);
  if (freqEnd !== null) flt.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), t0 + dur);
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.linearRampToValueAtTime(vol, t0 + Math.min(0.015, dur * 0.25));
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(flt); flt.connect(g); g.connect(masterGain);
  src.start(t0); src.stop(t0 + dur + 0.02);
}

function updateBeamAudio(active, locked, heatVal) {
  if (muted || !audioCtx || audioCtx.state !== 'running') {
    if (beamAudio) beamAudio.gain.gain.setTargetAtTime(0.0001, audioCtx ? audioCtx.currentTime : 0, 0.04);
    return;
  }
  const now = audioCtx.currentTime;
  if (!active) {
    if (beamAudio) beamAudio.gain.gain.setTargetAtTime(0.0001, now, 0.05);
    return;
  }
  if (!beamAudio && noiseBuf) {
    const noise = audioCtx.createBufferSource();
    noise.buffer = noiseBuf;
    noise.loop = true;
    const nFlt = audioCtx.createBiquadFilter();
    nFlt.type = 'bandpass';
    nFlt.Q.value = 1.4;
    nFlt.frequency.value = 340;
    const nGain = audioCtx.createGain();
    nGain.gain.value = 0.45;

    const hum = audioCtx.createOscillator();
    hum.type = 'sine';
    hum.frequency.value = 92;
    const hGain = audioCtx.createGain();
    hGain.gain.value = 0.0001;

    const gain = audioCtx.createGain();
    gain.gain.value = 0.0001;

    noise.connect(nFlt); nFlt.connect(nGain); nGain.connect(gain);
    hum.connect(hGain); hGain.connect(gain);
    gain.connect(masterGain);
    noise.start(); hum.start();
    beamAudio = { nFlt, hum, hGain, gain };
  }
  if (!beamAudio) return;
  beamAudio.nFlt.frequency.setTargetAtTime((locked ? 480 : 300) + heatVal * 4.5, now, 0.06);
  beamAudio.hum.frequency.setTargetAtTime(92 + heatVal * 0.55, now, 0.06);
  beamAudio.hGain.gain.setTargetAtTime(locked ? 0.35 : 0.08, now, 0.06);
  beamAudio.gain.gain.setTargetAtTime(locked ? 0.055 : 0.028, now, 0.05);
}

function sfxCapture(tier) {
  const wail = 620 - tier * 70;
  playTone(wail, 0.22, 'sine', 0.07, wail * 0.44);
  playNoise(0.20, 'bandpass', 420, 2100, 3.0, 0.08);
  const root = 330 + tier * 65;
  playTone(root, 0.15, 'triangle', 0.07, root * 1.25, 0.06);
  playTone(root * 1.5, 0.20, 'sine', 0.07, root * 2.0, 0.11);
}
function sfxPlasmaAbsorb(step = 0) {
  const f = 540 + Math.min(step, 8) * 65;
  playTone(f, 0.10, 'sine', 0.05, f * 1.35);
}
function sfxBansheeShriek() {
  playTone(980, 0.26, 'sawtooth', 0.045, 520);
  playTone(1420, 0.22, 'sine', 0.04, 740, 0.03);
}
function sfxHit(dead) {
  playTone(dead ? 115 : 145, dead ? 0.42 : 0.18, 'sine', 0.15, 36);
  playNoise(dead ? 0.38 : 0.16, 'bandpass', 900, 220, 1.5, dead ? 0.14 : 0.09);
  if (dead) {
    playTone(196, 0.85, 'triangle', 0.10, 188, 0.06);
    playTone(98, 0.95, 'sine', 0.11, 92, 0.06);
  }
}
function sfxOverheat() {
  playNoise(0.55, 'highpass', 2400, 900, 1.2, 0.10);
  playTone(520, 0.26, 'triangle', 0.06, 220);
}
function sfxTrap() {
  playTone(130, 0.12, 'triangle', 0.11, 55);
  playNoise(0.18, 'bandpass', 1800, 3600, 4.0, 0.08, 0.04);
  playTone(640, 0.18, 'square', 0.04, 980, 0.05);
}
function sfxBankSpirits() {
  playNoise(0.50, 'bandpass', 280, 1500, 2.5, 0.09);
  playTone(220, 0.42, 'sine', 0.07, 580);
  playTone(330, 0.40, 'triangle', 0.05, 880, 0.08);
}
function sfxCoinClink(step = 0) {
  const pitch = 1850 + Math.min(step, 14) * 75 + (Math.random() - 0.5) * 90;
  playTone(pitch, 0.11, 'sine', 0.055, pitch * 1.04);
  playTone(pitch * 1.505, 0.08, 'triangle', 0.032, pitch * 1.54);
}
function sfxUpgrade() {
  playTone(980, 0.12, 'triangle', 0.065, 640);
  [440, 554.37, 659.25, 880, 1108.73].forEach((f, i) => playTone(f, 0.22, 'triangle', 0.06, null, 0.04 + i * 0.055));
}
function sfxRadar() {
  playTone(840, 0.32, 'sine', 0.07, 865);
  playTone(840, 0.28, 'sine', 0.03, 855, 0.24);
}
function sfxChest() {
  [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) => {
    playTone(f, 0.26, 'triangle', 0.07, f * 1.01, i * 0.055);
  });
}

// ------------------------------------------------------------ State
const $ = (s) => document.querySelector(s);
const canvas = $('#scene');
const ctx = canvas.getContext('2d', { alpha: false });
const mini = $('#minimap');
const mctx = mini.getContext('2d', { alpha: false });

let ws = null;
let rx = new Uint8Array(0);
let joined = false;
let CW = 0, CH = 0, DPR = 1;
const ZOOM = 2.35;

const me = {
  id: 0, name: '', x: 4150, y: 8820, rx: 4150, ry: 8820,
  flags: 0, layer: 0, tick: 0, aimAngle: 0, dirX: 0, dirY: 0,
  chat: '', chatUntil: 0,
};

const prof = {
  cash: 0, plasma: 0, cap: 300,
  hp: 3, maxHp: 3,
  stream: 0, reach: 0, cooler: 0, tank: 0, armor: 0, trap: 0, regen: 0,
  layers: 1, chests: 0,
};

const hotspot = { x: 5000, y: 5000, r: 200, tick: 0 };
const BOSS_HOME = { x: 5050, y: 950, r: 260 };
const boss = { alive: true, x: 5050, y: 950, rx: 5050, ry: 950, hp: 30000, maxHp: 30000, respawnEndAt: 0 };
let tetheredBoss = false;
let serverTetherBoss = false;
let activeRifts = [];
const ents = new Map();
const popups = [];
const particles = [];
const bankSpirits = [];   // ghost-like plasma wisps streaming into Safe Zone brazier/rift when banking
const bankCoins = [];     // gold coins falling from sky & vacuuming into player 1s later
const plasmaDrops = [];   // glowing ectoplasm orbs dropped by captured ghosts & vacuumed to player!

const ghosts = [];
const bolts = [];
const hazards = [];
const traps = [];
const radarRings = [];

let terrainCells = null;
let minimapTerrainCanvas = null;

let moveSeq = 0, useSeq = 0, layerSeq = 0;
let lastDir = [0, 0];
let lastRadarAt = 0;
let trapReadyAt = 0;
let trapTotalCd = 12000;
let heat = 0;
let overheatUntil = 0;
let knockoutUntil = 0;
let invulnUntil = 0;
let hitFlashUntil = 0;
let tankMeterShowUntil = 0;
let lastFullToastAt = -Infinity;
let coinClinkSeq = 0;
let plasmaAbsorbSeq = 0;
let snapCamera = false;
let shakeMag = 0;
let tetheredGhost = null;
let serverTetherGhost = null;
let lastTetherSyncAt = 0;
let shopOpen = false;
let chatFocused = false;
let toastTimer = null;
let lastMinimapAt = 0;
let prevRadarCdStr = '';
let prevTrapCdStr = '';
let radarTarget = null; // { x, y, name, reward, until } — directional arrow + minimap ping from [F] Radar!

const keys = new Set();
const mouse = { x: 0, y: 0, down: false };

const fmtNum = (n) => Math.floor(n).toLocaleString('en-US');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function fmtTimeLeft(ticksLeft) {
  const sec = Math.max(0, Math.ceil(ticksLeft / 20));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

function showToast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
}

function triggerDamageFlash(strong = false) {
  const el = $('#damage-flash');
  el.classList.add('active');
  hitFlashUntil = performance.now() + (strong ? 900 : 450);
  shakeMag = Math.max(shakeMag, strong ? 13 : 6);
  setTimeout(() => el.classList.remove('active'), strong ? 400 : 180);
}

function sendFrame(w) {
  if (ws && ws.readyState === 1) ws.send(w.bytes());
}

// ------------------------------------------------------------ Terrain Loader
async function loadTerrain() {
  try {
    let res = await fetch('./terrain.txt');
    if (!res.ok) res = await fetch('/data/ghost_town_terrain.txt');
    if (!res.ok) return;
    const text = await res.text();
    const lines = text.split(/\r?\n/).filter((l) => l.length > 0 && !l.startsWith('free ') && !l.startsWith('hotspot '));
    if (lines.length < TERRAIN_GRID) return;
    const cells = new Uint8Array(TERRAIN_GRID * TERRAIN_GRID);
    for (let r = 0; r < TERRAIN_GRID; r++) {
      const row = lines[r];
      for (let c = 0; c < TERRAIN_GRID; c++) cells[r * TERRAIN_GRID + c] = parseInt(row[c], 16) || 0;
    }
    terrainCells = cells;
    const mc = document.createElement('canvas');
    mc.width = 408; mc.height = 408;
    const m = mc.getContext('2d');
    m.scale(2, 2);
    // Subtle South -> North difficulty gradient on minimap!
    const grad = m.createLinearGradient(0, 0, 0, 204);
    grad.addColorStop(0.0, '#4a2030');  // Ash north
    grad.addColorStop(0.33, '#43263c');
    grad.addColorStop(0.36, '#3c2c4a'); // Canyon
    grad.addColorStop(0.63, '#34304a');
    grad.addColorStop(0.67, '#1f4642'); // Southern pines
    grad.addColorStop(1.0, '#1c4a42');
    m.fillStyle = grad;
    m.fillRect(0, 0, 204, 204);

    const sc = 204 / TERRAIN_GRID;
    for (let r = 0; r < TERRAIN_GRID; r += 2) {
      for (let c = 0; c < TERRAIN_GRID; c += 2) {
        const mask = cells[r * TERRAIN_GRID + c];
        if ((mask & 2) !== 0) {
          // Northern Cursed Catacombs (Layer 1)
          m.fillStyle = (mask & 1) === 0 ? 'rgba(155, 55, 225, 0.58)' : 'rgba(220, 145, 255, 0.72)';
          m.fillRect(c * sc, r * sc, sc * 2.2, sc * 2.2);
        } else if ((mask & 4) !== 0) {
          // Spectral Convergence Site (Layer 2)
          m.fillStyle = 'rgba(120, 235, 215, 0.36)';
          m.fillRect(c * sc, r * sc, sc * 2.2, sc * 2.2);
        } else if (mask === 0 && !FENCE_CELLS.has(r * TERRAIN_GRID + c)) {
          m.fillStyle = 'rgba(175, 145, 135, 0.55)';
          m.fillRect(c * sc, r * sc, sc * 2.2, sc * 2.2);
        }
      }
    }
    // Bake static roads, railroad, landmarks & Safe Zones ONCE onto minimap canvas!
    const msx = (x) => (x / WORLD_SIZE) * 204;
    const msy = (y) => (y / WORLD_SIZE) * 204;
    m.strokeStyle = '#c67642';
    m.lineWidth = 1.5;
    for (const [p0, pc, p1] of DIRT_ROADS) {
      m.beginPath();
      m.moveTo(msx(p0[0]), msy(p0[1]));
      m.quadraticCurveTo(msx(pc[0]), msy(pc[1]), msx(p1[0]), msy(p1[1]));
      m.stroke();
    }
    m.lineWidth = 1;
    m.strokeStyle = 'rgba(200, 214, 240, 0.5)';
    m.setLineDash([3, 3]);
    m.beginPath();
    RAIL_PATH.forEach(([x, y], i) => i === 0 ? m.moveTo(msx(x), msy(y)) : m.lineTo(msx(x), msy(y)));
    m.stroke();
    m.setLineDash([]);
    m.fillStyle = 'rgba(120, 240, 220, 0.45)';
    for (const lm of LANDMARKS) {
      if (lm.layer === 0) m.fillRect(msx(lm.x) - 1, msy(lm.y) - 1, 2.2, 2.2);
    }
    m.fillStyle = '#ffd452';
    for (const sz of SAFE_ZONES) {
      m.beginPath(); m.arc(msx(sz.x), msy(sz.y), 3.2, 0, Math.PI * 2); m.fill();
    }
    minimapTerrainCanvas = mc;
  } catch (_) {}
}
const terrainReady = loadTerrain();

function terrainMaskAt(x, y) {
  if (!terrainCells) return 1;
  const c = Math.max(0, Math.min(TERRAIN_GRID - 1, Math.floor(x / TERRAIN_CELL)));
  const r = Math.max(0, Math.min(TERRAIN_GRID - 1, Math.floor(y / TERRAIN_CELL)));
  return terrainCells[r * TERRAIN_GRID + c];
}

// Same wall sliding as the server's step_terrain, so prediction never pushes into a fence or boulder
function slideStep(x, y, dx, dy) {
  const open = (px, py) => ((terrainMaskAt(px, py) >> me.layer) & 1) === 1;
  if (!open(x, y) || open(x + dx, y + dy)) return [x + dx, y + dy];
  if (dx !== 0 && open(x + dx, y)) return [x + dx, y];
  if (dy !== 0 && open(x, y + dy)) return [x, y + dy];
  return [x, y];
}

function nearestSafeZone(x, y) {
  let best = SAFE_ZONES[0], bestD = Infinity;
  for (const p of SAFE_ZONES) {
    const d = Math.hypot(p.x - x, p.y - y);
    if (d < bestD) { bestD = d; best = p; }
  }
  return { zone: best, dist: bestD };
}

function inSanctuary(x, y) {
  return nearestSafeZone(x, y).dist <= SAFE_ZONE_R;
}

function getAllRifts() {
  if (activeRifts.length > 0) return activeRifts;
  return [{ x: hotspot.x, y: hotspot.y, r: 380, expiresTick: me.tick + 1200 }];
}

function nearestRift(x, y) {
  const list = getAllRifts();
  let best = list[0], bestD = Infinity, bestIdx = 0;
  for (let i = 0; i < list.length; i++) {
    const d = Math.hypot(list[i].x - x, list[i].y - y);
    if (d < bestD) { bestD = d; best = list[i]; bestIdx = i; }
  }
  return { rift: best, dist: bestD, idx: bestIdx };
}

function isChestOpened(idx) {
  return ((prof.chests >>> idx) & 1) === 1;
}

function nearbyUnopenedChest(x, y, maxDist = 88) {
  for (const lm of LANDMARKS) {
    if (isChestOpened(lm.chestIdx)) continue;
    if (lm.layer > 0 && me.layer < lm.layer) continue;
    if (Math.hypot(lm.x - x, lm.y - y) <= maxDist) return lm;
  }
  return null;
}

function isInAnyRift(x, y, pad = 25) {
  for (const rf of getAllRifts()) {
    if (Math.hypot(x - rf.x, y - rf.y) <= rf.r + pad) return true;
  }
  return false;
}

// ------------------------------------------------------------ Persistent South-to-North Ghost World (Zero random pop-ins!)
let lastTickAt = 0;
let renderTick = 0;
let lastAutoDepositAt = 0;
let nextGhostId = 1;
const HAUNT_SLOTS = []; // Persistent world spawn slots: { x, y, r, tier, layer, kind, ghost, respawnTick }
const RIFT_SLOTS = [];  // Persistent slots anchored to the 3 Giant Rifts

function hauntPosAt(sl, tickF) {
  const t = tickF * 0.05;
  if (sl.kind === 'rift') {
    const baseA = (sl.riftSlot / 8) * Math.PI * 2 + sl.riftIdx;
    const dir = (sl.riftSlot % 2 === 0) ? 1 : -1;
    const ang = baseA + t * (0.22 + (sl.riftSlot % 3) * 0.07) * dir;
    const rad = 75 + sl.riftSlot * 33 + Math.sin(t * 0.45 + sl.riftSlot) * 35;
    return [sl.homeX + Math.cos(ang) * rad, sl.homeY + Math.sin(ang) * rad];
  }
  const idx = sl.hauntIdx;
  const spdX = 0.28 + ((idx * 17) % 13) * 0.015;
  const spdY = 0.23 + ((idx * 29) % 11) * 0.015;
  const phX = idx * 2.13;
  const phY = idx * 1.37;
  const pr = Math.min(sl.homeR * 0.42, 62);
  let gx = sl.x + Math.cos(t * spdX + phX) * pr;
  let gy = sl.y + Math.sin(t * spdY + phY) * pr;
  const ns = nearestSafeZone(gx, gy);
  if (ns.dist < SAFE_ZONE_R + 20) {
    const pushA = Math.atan2(gy - ns.zone.y, gx - ns.zone.x);
    gx = ns.zone.x + Math.cos(pushA) * (SAFE_ZONE_R + 24);
    gy = ns.zone.y + Math.sin(pushA) * (SAFE_ZONE_R + 24);
  }
  return [gx, gy];
}

function buildPersistentHaunts() {
  if (HAUNT_SLOTS.length > 0) return;

  // 1. Handcrafted Landmark Haunts (exact 1-to-1 match with server world.valk!)
  for (const lm of LANDMARKS) {
    for (let i = 0; i < lm.tiers.length; i++) {
      const a = (i / lm.tiers.length) * Math.PI * 2 + (lm.x * 0.01);
      const rad = lm.r * (0.32 + ((i * 37) % 50) / 100);
      HAUNT_SLOTS.push({
        hauntIdx: HAUNT_SLOTS.length,
        x: lm.x + Math.cos(a) * rad,
        y: lm.y + Math.sin(a) * rad,
        homeX: lm.x, homeY: lm.y, homeR: lm.r,
        tier: lm.tiers[i], layer: lm.layer,
        kind: lm.kind, ghost: null, respawnTick: 0,
      });
    }
  }

  // 2. Deterministic Frontier Bands (exact 1-to-1 match with server world.valk!)
  let seed = 0x51A7F00D;
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };

  const bands = [
    { yMin: 7700, yMax: 9550, clusters: 16, tiers: [0, 0, 0] },          // South Outskirts: Wisps only
    { yMin: 5700, yMax: 7650, clusters: 16, tiers: [0, 1, 1] },          // Mid-South: Wisps & Shades
    { yMin: 3600, yMax: 5650, clusters: 15, tiers: [1, 2, 2] },          // Central Wilds: Shades & Banshees
    { yMin: 1850, yMax: 3550, clusters: 13, tiers: [2, 3, 3] },          // Northern Shadowlands: Banshees & Revenants
    { yMin:  450, yMax: 1800, clusters: 10, tiers: [3, 3, 4] },          // Abyssal North: Revenants & Abyssal Lords
  ];

  // The server works in f32, so round the same way
  const f = Math.fround, d2 = (x, y, p) => (x - p.x) ** 2 + (y - p.y) ** 2;
  const centers = [];
  for (const b of bands) {
    for (let made = 0, tries = 0; made < b.clusters && tries < b.clusters * 35; tries++) {
      const cx = f(480 + rnd() * (WORLD_SIZE - 960));
      const cy = f(b.yMin + rnd() * (b.yMax - b.yMin));
      if (SAFE_ZONES.some((z) => d2(cx, cy, z) < 520 ** 2)) continue;
      if (d2(cx, cy, BOSS_HOME) < 580 ** 2) continue;
      if (LANDMARKS.some((lm) => d2(cx, cy, lm) < (lm.r + 230) ** 2)) continue;
      if (centers.some((c) => d2(cx, cy, c) < 540 ** 2)) continue;
      centers.push({ x: cx, y: cy });
      made++;
      for (const tier of b.tiers) {
        const a = rnd() * Math.PI * 2;
        const rad = 35 + rnd() * 90;
        HAUNT_SLOTS.push({
          hauntIdx: HAUNT_SLOTS.length,
          x: cx + Math.cos(a) * rad,
          y: cy + Math.sin(a) * rad,
          homeX: cx, homeY: cy, homeR: 165,
          tier, layer: 0,
          kind: 'haunt', ghost: null, respawnTick: 0,
        });
      }
    }
  }
}

function makeGhost(x, y, tier, homeX, homeY, homeR, layer, slot = null, materialize = false) {
  const spec = GHOST_TYPES[tier];
  return {
    id: nextGhostId++,
    tier, slot,
    x, y, homeX, homeY, homeR, layer,
    vx: (Math.random() - 0.5) * 26,
    vy: (Math.random() - 0.5) * 26,
    phase: Math.random() * Math.PI * 2,
    spawnAnim: materialize ? 0 : 1, // 0..1 smooth rise-from-mist animation on respawn!
    progress: 0,
    stunUntil: 0,
    atkCd: tier === 2 ? (1.2 + Math.random() * 0.9) : (1.5 + Math.random() * 1.6),
    atkStep: 0,
    lungeTimer: 0,
    lungeDx: 0, lungeDy: 0,
    telegraph: 0,
    capturingSent: false,
    r: spec.r,
  };
}

function initWorldGhosts() {
  buildPersistentHaunts();
  ghosts.length = 0;
  for (const sl of HAUNT_SLOTS) {
    sl.respawnTick = 0;
    const [gx, gy] = hauntPosAt(sl, me.tick || 0);
    const g = makeGhost(gx, gy, sl.tier, sl.homeX, sl.homeY, sl.homeR, sl.layer, sl, false);
    sl.ghost = g;
    ghosts.push(g);
  }
  RIFT_SLOTS.length = 0;
  syncRiftGhosts();
}

function syncRiftGhosts() {
  // Rebuild the slots of rifts that moved; a rift that stayed keeps its ghosts and respawn timers
  const rifts = getAllRifts();
  // Tiered vertical-band Rifts matching server world.valk 1-to-1:
  // 0 = South Rift (Wisps & Shades), 1 = Mid Rift (up to Revenant), 2 = North Rift (Banshee/Revenant/Abyssal Lord)
  const riftTierTables = [
    [0, 0, 0, 1, 1, 1, 1, 1],
    [1, 1, 2, 2, 2, 3, 3, 3],
    [2, 2, 3, 3, 3, 4, 4, 4],
  ];
  const kept = RIFT_SLOTS.filter((sl) => rifts[sl.riftIdx]?.x === sl.x && rifts[sl.riftIdx].y === sl.y);
  for (const sl of RIFT_SLOTS) if (!kept.includes(sl)) removeGhost(sl.ghost);
  RIFT_SLOTS.length = 0;
  RIFT_SLOTS.push(...kept);
  for (let ri = 0; ri < rifts.length; ri++) {
    if (kept.some((sl) => sl.riftIdx === ri)) continue;
    const rf = rifts[ri];
    const riftTiers = riftTierTables[Math.min(ri, riftTierTables.length - 1)];
    for (let i = 0; i < riftTiers.length; i++) {
      const sl = {
        riftIdx: ri, riftSlot: i,
        x: rf.x, y: rf.y, homeX: rf.x, homeY: rf.y, homeR: rf.r - 20,
        tier: riftTiers[i], layer: 0, kind: 'rift', ghost: null, respawnTick: 0,
      };
      const [sx, sy] = hauntPosAt(sl, me.tick || 0);
      const g = makeGhost(sx, sy, sl.tier, sl.homeX, sl.homeY, sl.homeR, 0, sl);
      sl.ghost = g;
      RIFT_SLOTS.push(sl);
      ghosts.push(g);
    }
  }
}

function removeGhost(g) {
  const i = ghosts.indexOf(g);
  if (i >= 0) ghosts.splice(i, 1);
  if (tetheredGhost === g) tetheredGhost = null;
  if (serverTetherGhost === g) serverTetherGhost = null;
}

function checkGhostRespawns() {
  for (const slots of [HAUNT_SLOTS, RIFT_SLOTS]) {
    for (const sl of slots) {
      if (sl.ghost || me.tick < sl.respawnTick - RISE_TICKS) continue;
      const [gx, gy] = hauntPosAt(sl, me.tick);
      sl.ghost = makeGhost(gx, gy, sl.tier, sl.homeX, sl.homeY, sl.homeR, sl.layer, sl, true);
      ghosts.push(sl.ghost);
    }
  }
}

function beamRange() { return REACH_STEPS[Math.min(prof.reach, REACH_STEPS.length - 1)] || 100; }
function pullSpeedMult() { return 1 + prof.stream * 0.22; }
function heatBuildRate() { return Math.max(14, 42 * (1 - prof.cooler * 0.13)); }
function heatCoolRate() { return 34 + prof.cooler * 12; }
function trapRadius() { return 60 + prof.trap * 28; }

function ghostHauntId(g) {
  if (!g || !g.slot) return 0xFFFF;
  return g.slot.kind === 'rift' ? (10000 + g.slot.riftIdx * 16 + g.slot.riftSlot) : g.slot.hauntIdx;
}

function syncTetherToServer(g, isBoss, now) {
  if (isBoss) {
    if (!serverTetherBoss || now - lastTetherSyncAt >= 150) {
      serverTetherBoss = true;
      serverTetherGhost = null;
      lastTetherSyncAt = now;
      sendFrame(new W(C.TETHER).u8(5).f32(boss.rx).f32(boss.ry).u16(60000));
    }
    return;
  }
  if (!g) {
    if (serverTetherGhost || serverTetherBoss) {
      serverTetherGhost = null;
      serverTetherBoss = false;
      sendFrame(new W(C.TETHER).u8(255).f32(0).f32(0).u16(0xFFFF));
    }
    return;
  }
  if (serverTetherGhost !== g || serverTetherBoss || now - lastTetherSyncAt >= 150) {
    serverTetherGhost = g;
    serverTetherBoss = false;
    lastTetherSyncAt = now;
    sendFrame(new W(C.TETHER).u8(g.tier).f32(g.x).f32(g.y).u16(ghostHauntId(g)));
  }
}

function updateCombatAndHazards(dt, now) {
  if (!joined) return;
  checkGhostRespawns();
  const simTick = (me.tick || 0) + Math.min(1, Math.max(0, (now - lastTickAt) / 50));

  // Update Electro-Traps (visual pull/stun; server tracks real trap position & bonus!)
  for (let i = traps.length - 1; i >= 0; i--) {
    const tr = traps[i];
    tr.life -= dt;
    if (tr.life <= 0) { traps.splice(i, 1); continue; }
    for (const g of ghosts) {
      // Judge by the patrol position, like the server: a ghost that drifts out of the trap can attack again
      const [px, py] = hauntPosAt(g.slot, simTick);
      if (g.layer === me.layer && Math.hypot(px - tr.x, py - tr.y) <= tr.r) {
        g.stunUntil = Math.max(g.stunUntil, now + 100);
        g.x += (tr.x - g.x) * Math.min(1, dt * 3.5);
        g.y += (tr.y - g.y) * Math.min(1, dt * 3.5);
      }
    }
  }

  // Active Proton Tether aiming & Pack Heat (100% synced with server C_TETHER!)
  const overheated = now < overheatUntil;
  const spectral = now < knockoutUntil;
  const canFire = mouse.down && !shopOpen && !chatFocused && !overheated && !spectral && !inSanctuary(me.rx, me.ry);

  if (canFire) {
    const wx = me.rx + (mouse.x - CW / 2) / ZOOM;
    const wy = me.ry + (mouse.y - CH / 2) / ZOOM;
    const maxR = beamRange();

    // Check targeting the Shared World Boss first (works even with full tank or Lv0 stream!)
    const bossInRange = boss.alive && me.layer === 0 && Math.hypot(boss.rx - me.rx, boss.ry - me.ry) <= maxR + 68;
    const cursorOnBoss = bossInRange && Math.hypot(boss.rx - wx, boss.ry - wy) < 92;
    if (tetheredBoss && !bossInRange) tetheredBoss = false;
    if (cursorOnBoss) {
      tetheredBoss = true;
      tetheredGhost = null;
    }

    if (tetheredBoss) {
      const bHeatRate = Math.max(12, 38 * (1 - prof.cooler * 0.13));
      heat = Math.min(100, heat + bHeatRate * dt);
      if (Math.random() < dt * 16) spawnParticles(boss.rx + (Math.random() - 0.5) * 30, boss.ry + (Math.random() - 0.5) * 30, '#ffd452', 1, 75);
    } else {
      if (tetheredGhost) {
        const alive = ghosts.includes(tetheredGhost) && tetheredGhost.layer === me.layer;
        const dist = alive ? Math.hypot(tetheredGhost.x - me.rx, tetheredGhost.y - me.ry) : 9999;
        if (!alive || dist > maxR + 28) tetheredGhost = null;
      }
      if (!tetheredGhost) {
        let best = null, bestScore = Infinity;
        for (const g of ghosts) {
          if (g.layer !== me.layer || g.spawnAnim < 1) continue;
          if (Math.hypot(g.x - me.rx, g.y - me.ry) > maxR) continue;
          const dCursor = Math.hypot(g.x - wx, g.y - wy);
          if (dCursor < 56 && dCursor < bestScore) { bestScore = dCursor; best = g; }
        }
        tetheredGhost = best;
      }

      if (tetheredGhost) {
        const spec = GHOST_TYPES[tetheredGhost.tier];
        if (prof.stream < spec.minStream) {
          if (Math.random() < dt * 1.5) showToast(`Upgrade Proton Stream to Lv ${spec.minStream} [B] for ${spec.name}!`);
          tetheredGhost = null;
        }
      }

      if (tetheredGhost) {
        heat = Math.min(100, heat + heatBuildRate() * dt);
      } else {
        heat = Math.max(0, heat - heatCoolRate() * dt);
      }
    }
  } else {
    tetheredGhost = null;
    tetheredBoss = false;
    heat = Math.max(0, heat - heatCoolRate() * dt);
  }

  syncTetherToServer(tetheredGhost, tetheredBoss, now);
  updateBeamAudio(canFire && now >= overheatUntil, Boolean(tetheredGhost || tetheredBoss), heat);

  // Update Nearby Ghosts (synced 1-to-1 with server deterministic patrol so bullets ALWAYS fire from visible monsters!)
  for (let i = ghosts.length - 1; i >= 0; i--) {
    const g = ghosts[i];
    const dMe = Math.hypot(g.x - me.rx, g.y - me.ry);
    if (dMe > 950) {
      if (g.slot) {
        const [tx, ty] = hauntPosAt(g.slot, simTick);
        g.x = tx; g.y = ty;
      }
      continue;
    }

    if (g.spawnAnim < 1) {
      g.spawnAnim = Math.min(1, g.spawnAnim + dt * 0.9);
      if (g.slot) {
        const [tx, ty] = hauntPosAt(g.slot, simTick);
        g.x = tx; g.y = ty;
      }
      continue;
    }

    const spec = GHOST_TYPES[g.tier];
    const isTethered = tetheredGhost === g;
    const isStunned = now < g.stunUntil;
    g.phase += dt * 3.2;
    if (g.telegraph > 0) g.telegraph = Math.max(0, g.telegraph - dt);

    if (!isStunned) {
      if (isTethered) {
        const sway = g.tier === 2 ? Math.sin(g.phase * 2.8) * 1.25 : Math.sin(g.phase * 1.9) * 0.9;
        const ang = Math.atan2(g.y - me.ry, g.x - me.rx) + sway;
        const pullAway = g.tier === 0 ? 32 : g.tier === 2 ? 56 : (30 + g.tier * 8);
        g.x += Math.cos(ang) * pullAway * dt;
        g.y += Math.sin(ang) * pullAway * dt;
      } else if (g.slot) {
        const [tx, ty] = hauntPosAt(g.slot, simTick);
        const k = Math.min(1, dt * 8);
        g.x += (tx - g.x) * k;
        g.y += (ty - g.y) * k;
      }
      const ns = nearestSafeZone(g.x, g.y);
      if (ns.dist < SAFE_ZONE_R + 20) {
        const pushA = Math.atan2(g.y - ns.zone.y, g.x - ns.zone.x);
        g.x = ns.zone.x + Math.cos(pushA) * (SAFE_ZONE_R + 24);
        g.y = ns.zone.y + Math.sin(pushA) * (SAFE_ZONE_R + 24);
      }
    }

    // Smooth client capture bar (server sends PROF_CAPTURED when capture completes!)
    if (isTethered) {
      const rate = (pullSpeedMult() * (isStunned ? 2.0 : 1.0)) / spec.pullSec;
      g.progress = Math.min(0.98, g.progress + rate * dt);
    } else if (g.progress > 0) {
      g.progress = Math.max(0, g.progress - dt * 0.65);
    }
  }

  // Advance Visual Mirrors of Server-Authoritative Hostile Bolts (damage is computed on server!)
  for (let i = bolts.length - 1; i >= 0; i--) {
    const b = bolts[i];
    b.x += b.vx * dt; b.y += b.vy * dt; b.life -= dt;
    if (b.life <= 0 || inSanctuary(b.x, b.y)) { bolts.splice(i, 1); continue; }
    if (Math.hypot(b.x - me.rx, b.y - me.ry) < b.r + 9) {
      spawnParticles(b.x, b.y, '#ff2442', 10, 75);
      bolts.splice(i, 1);
    }
  }

  // Advance Visual Mirrors of Server-Authoritative Curse Rings (damage is computed on server!)
  for (let i = hazards.length - 1; i >= 0; i--) {
    const h = hazards[i];
    h.age += dt;
    if (!h.triggered && h.age >= h.telegraph) {
      h.triggered = true;
      spawnParticles(h.x, h.y, h.color, 20, 115);
    }
    if (h.age >= h.telegraph + 0.35) hazards.splice(i, 1);
  }

  // Radar Rings
  for (let i = radarRings.length - 1; i >= 0; i--) {
    radarRings[i].r += 320 * dt;
    radarRings[i].alpha -= dt * 1.05;
    if (radarRings[i].alpha <= 0) radarRings.splice(i, 1);
  }

  // Ghost Capture Visual Flair: Plasma Orbs drop, bounce, then vacuum into player!
  for (let i = plasmaDrops.length - 1; i >= 0; i--) {
    const pd = plasmaDrops[i];
    pd.age += dt;
    pd.spin += dt * 9;
    if (pd.age < pd.vacAt) {
      if (pd.z > 0 || pd.vz > 0) {
        pd.x += pd.vx * dt;
        pd.y += pd.vy * dt;
        pd.vz -= 290 * dt;
        pd.z += pd.vz * dt;
        if (pd.z <= 0) {
          pd.z = 0;
          if (Math.abs(pd.vz) > 26) {
            pd.vz = -pd.vz * 0.42;
            pd.vx *= 0.6; pd.vy *= 0.6;
          } else {
            pd.vz = 0; pd.vx = 0; pd.vy = 0;
          }
        }
      }
    } else {
      const vt = pd.age - pd.vacAt;
      const dx = me.rx - pd.x;
      const dy = me.ry - pd.y;
      const dist = Math.hypot(dx, dy);
      const speed = 155 + vt * 620;
      pd.z += (6 - pd.z) * Math.min(1, dt * 10);
      if (Math.random() < 0.4) {
        particles.push({ x: pd.x, y: pd.y - pd.z * 0.5, vx: 0, vy: 0, color: '#39ff9c', r: 1.4, born: now, dur: 180 });
      }
      if (dist <= Math.max(10, speed * dt)) {
        spawnParticles(me.rx, me.ry - 4, '#39ff9c', 5, 55);
        sfxPlasmaAbsorb(plasmaAbsorbSeq++);
        plasmaDrops.splice(i, 1);
        continue;
      }
      pd.x += (dx / dist) * speed * dt;
      pd.y += (dy / dist) * speed * dt;
    }
  }

  // Banking Flair: Plasma Spirits streaming like ghosts into Safe Zone brazier or Rift!
  for (let i = bankSpirits.length - 1; i >= 0; i--) {
    const sp = bankSpirits[i];
    if (sp.delay > 0) { sp.delay -= dt; continue; }
    sp.age += dt;
    const u = Math.min(1, sp.age / sp.dur);
    const inv = 1 - u;
    const x = inv * inv * sp.sx + 2 * inv * u * sp.cx + u * u * sp.tx;
    const y = inv * inv * sp.sy + 2 * inv * u * sp.cy + u * u * sp.ty;
    sp.x = x; sp.y = y;
    if (Math.random() < 0.45) {
      particles.push({
        x, y, vx: (Math.random() - 0.5) * 18, vy: (Math.random() - 0.5) * 18,
        color: '#39ff9c', r: 1.4, born: now, dur: 220,
      });
    }
    if (u >= 1) {
      spawnParticles(sp.tx, sp.ty, '#39ff9c', 5, 55);
      bankSpirits.splice(i, 1);
    }
  }
}

function spawnPlasmaDropFlair(gx, gy, tier) {
  plasmaAbsorbSeq = 0;
  const count = Math.min(6, 1 + tier);
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2;
    plasmaDrops.push({
      x: gx + Math.cos(a) * 4,
      y: gy + Math.sin(a) * 4,
      z: 10 + Math.random() * 14,
      vx: Math.cos(a) * (24 + Math.random() * 34),
      vy: Math.sin(a) * (24 + Math.random() * 34),
      vz: 68 + Math.random() * 38,
      age: 0,
      vacAt: 0.42 + i * 0.06,
      r: 3.6 + Math.min(tier, 3) * 0.55,
      color: GHOST_TYPES[tier]?.color || '#39ff9c',
      spin: Math.random() * Math.PI * 2,
    });
  }
}

function triggerBankFlair(bankedPlasma, earnedCash, isRiftDeposit) {
  const target = isRiftDeposit ? nearestRift(me.rx, me.ry).rift : nearestSafeZone(me.rx, me.ry).zone;
  const tx = target.x, ty = target.y;
  sfxBankSpirits();
  coinClinkSeq = 0;

  const spiritCount = Math.max(6, Math.min(18, Math.ceil((bankedPlasma || 30) / 28)));
  for (let i = 0; i < spiritCount; i++) {
    const midX = (me.rx + tx) * 0.5;
    const midY = (me.ry + ty) * 0.5;
    const side = (i % 2 === 0 ? 1 : -1) * (28 + Math.random() * 52);
    const ang = Math.atan2(ty - me.ry, tx - me.rx) + Math.PI / 2;
    bankSpirits.push({
      sx: me.rx + (Math.random() - 0.5) * 10,
      sy: me.ry + (Math.random() - 0.5) * 10,
      cx: midX + Math.cos(ang) * side,
      cy: midY + Math.sin(ang) * side,
      tx: tx + (Math.random() - 0.5) * 10,
      ty: ty + (Math.random() - 0.5) * 10,
      x: me.rx, y: me.ry,
      age: 0,
      dur: 0.44 + Math.random() * 0.16,
      delay: i * 0.032,
      r: 4.5 + Math.random() * 2.5,
      phase: Math.random() * Math.PI * 2,
    });
  }
}

function spawnParticles(x, y, color, count = 14, speed = 85) {
  const now = performance.now();
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2;
    const sp = speed * (0.3 + Math.random() * 0.9);
    particles.push({
      x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
      color, r: 1.5 + Math.random() * 2.5,
      born: now, dur: 350 + Math.random() * 350,
    });
  }
}

function addPopup(x, y, text, color = '#39ff9c') {
  popups.push({ x, y, text, color, born: performance.now(), dur: 1450 });
}

// ------------------------------------------------------------ Networking
function connect(name) {
  $('#conn-status').textContent = 'Connecting to Ghost Town...';
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}/ws`);
  ws.binaryType = 'arraybuffer';

  ws.onopen = () => {
    rx = new Uint8Array(0);
    sendFrame(new W(C.HELLO).str(name));
  };

  ws.onmessage = (ev) => {
    const chunk = new Uint8Array(ev.data);
    const next = new Uint8Array(rx.length + chunk.length);
    next.set(rx, 0);
    next.set(chunk, rx.length);
    rx = next;
    let p = 0;
    const dv = new DataView(rx.buffer, rx.byteOffset, rx.byteLength);
    while (rx.length - p >= 2) {
      const len = dv.getUint16(p, true);
      if (len === 0 || rx.length - p - 2 < len) break;
      const op = rx[p + 2];
      handleFrame(op, new R(dv, p + 3, p + 2 + len));
      p += 2 + len;
    }
    if (p > 0) rx = rx.slice(p);
  };

  ws.onclose = () => {
    joined = false;
    updateResetSaveBtn();
    $('#join-overlay').classList.remove('hidden');
    $('#conn-status').textContent = 'Disconnected. Click Enter to reconnect.';
  };
  ws.onerror = () => { $('#conn-status').textContent = 'Connection error. Is the server running?'; };
}

function handleFrame(op, r) {
  if (op === S.WELCOME) {
    me.id = r.u32();
    me.tick = r.u32();
    lastTickAt = performance.now();
    renderTick = me.tick;
    me.x = me.rx = r.f32();
    me.y = me.ry = r.f32();
    me.name = r.str();
    joined = true;
    ents.clear();
    bolts.length = 0;
    hazards.length = 0;
    plasmaDrops.length = 0;
    initWorldGhosts();
    $('#join-overlay').classList.add('hidden');
    $('#hud-left').classList.remove('hidden');
    $('#hud-right').classList.remove('hidden');
    $('#hud-chat').classList.remove('hidden');
    $('#hud-dock').classList.remove('hidden');
    $('#hud-plasma').classList.remove('hidden');
    $('#btn-shop').disabled = false;
    updateHud();
    let savedTok = '';
    try { savedTok = localStorage.getItem('gt_auth_token') || ''; } catch (_) {}
    sendFrame(new W(C.AUTH).str(savedTok));
    return;
  }

  if (op === S.AUTH) {
    const tok = r.str();
    if (tok && tok.length === 64) {
      try { localStorage.setItem('gt_auth_token', tok); } catch (_) {}
      updateResetSaveBtn();
    }
    return;
  }

  if (op === S.HOTSPOT) {
    hotspot.tick = r.u32();
    hotspot.x = r.f32();
    hotspot.y = r.f32();
    hotspot.r = r.f32();
    return;
  }

  if (op === S.RIFTS) {
    const n = r.u8();
    const list = [];
    for (let i = 0; i < n; i++) {
      list.push({ x: r.f32(), y: r.f32(), r: r.f32(), expiresTick: r.u32() });
    }
    const hadRifts = activeRifts.length > 0;
    activeRifts = list;
    if (joined) syncRiftGhosts();
    if (joined && hadRifts) showToast('A giant Hell-Rift opened! Follow the big purple arrow!');
    renderRiftsHud();
    return;
  }

  if (op === S.BOSS) {
    const wasAlive = boss.alive;
    boss.alive = r.u8() !== 0;
    boss.x = r.f32();
    boss.y = r.f32();
    boss.hp = r.u32();
    boss.maxHp = r.u32() || 30000;
    const remTicks = r.u32();
    boss.respawnEndAt = boss.alive ? 0 : (performance.now() + remTicks * 50);
    if (!wasAlive && boss.alive) {
      boss.rx = boss.x; boss.ry = boss.y;
    }
    if (!boss.alive) {
      tetheredBoss = false;
      serverTetherBoss = false;
      if (wasAlive && Math.hypot(me.rx - boss.rx, me.ry - boss.ry) < 700) {
        spawnParticles(boss.rx, boss.ry, '#ffd452', 42, 175);
        spawnParticles(boss.rx, boss.ry, '#ff3b5c', 36, 150);
        shakeMag = Math.max(shakeMag, 9);
      }
    }
    return;
  }

  if (op === S.HAZARD) {
    // 100% Server-Authoritative Hostile Bullet or Curse Ring (originates directly from a real visible monster!)
    const kind = r.u8();
    const x = r.f32(), y = r.f32(), p0 = r.f32(), p1 = r.f32();
    const colId = r.u8();
    if (kind === 0) {
      bolts.push({ x, y, vx: p0, vy: p1, color: '#ff2442', r: Math.max(5.5, colId), life: colId >= 7 ? 2.95 : colId === 6 ? 2.85 : 2.45 });   // at least as long as the server's bullet lives
      spawnParticles(x, y, '#ff3b5c', 6, 48);
      // Flash the firing monster so the shot visibly bursts right out of it
      let bestG = null, bestD = 90;
      for (const g of ghosts) {
        const d = Math.hypot(g.x - x, g.y - y);
        if (d < bestD) { bestD = d; bestG = g; }
      }
      if (bestG) bestG.telegraph = 0.28;
    } else {
      sfxBansheeShriek();
      hazards.push({ x, y, r: p0, age: 0, telegraph: p1, color: colId === 1 ? '#ffd452' : '#ff2442', triggered: false });
    }
    return;
  }

  if (op === S.INFO) {
    const id = r.u32();
    const name = r.str();
    let e = ents.get(id);
    if (!e) {
      e = { id, name, x: me.x, y: me.y, rx: me.x, ry: me.y, flags: 0, seen: false, chat: '', chatUntil: 0, snaps: [], cadence: 1.5 };
      ents.set(id, e);
    } else e.name = name;
    return;
  }

  if (op === S.STATE) {
    const tick = r.u32();
    const n = r.u16();
    for (let i = 0; i < n; i++) {
      const id = r.u32(), x = r.f32(), y = r.f32(), flags = r.u8();
      if (id === me.id) continue;
      let e = ents.get(id);
      if (!e) {
        e = { id, name: `buster${id}`, x, y, rx: x, ry: y, flags, seen: true, chat: '', chatUntil: 0, snaps: [{ tick, x, y }], cadence: 1.5 };
        ents.set(id, e);
      } else {
        e.x = x; e.y = y; e.flags = flags;
        if (!e.seen) {
          e.rx = x; e.ry = y; e.seen = true;
          e.snaps = [{ tick, x, y }];
          e.cadence = 1.5;
        } else {
          const snaps = e.snaps;
          const last = snaps.length > 0 ? snaps[snaps.length - 1] : null;
          if (!last || tick > last.tick) {
            if (last) {
              const gap = Math.min(6, Math.max(1, tick - last.tick));
              // Fast-adapt upward when switching from near (1 tick) to far (4 ticks), gentle decay back down
              e.cadence = gap > e.cadence ? (e.cadence * 0.4 + gap * 0.6) : (e.cadence * 0.85 + gap * 0.15);
            }
            snaps.push({ tick, x, y });
            if (snaps.length > 10) snaps.shift();
          } else if (tick === last.tick) {
            last.x = x; last.y = y;
          }
        }
      }
    }
    return;
  }

  if (op === S.LEAVE) {
    r.u32();
    const n = r.u16();
    for (let i = 0; i < n; i++) ents.delete(r.u32());
    return;
  }

  if (op === S.TICK_END) {
    me.tick = r.u32();
    lastTickAt = performance.now();
    r.u32();
    const nx = r.f32(), ny = r.f32();
    if (snapCamera || Math.hypot(nx - me.x, ny - me.y) > 220) {
      me.rx = nx; me.ry = ny;
      snapCamera = false;
    }
    me.x = nx; me.y = ny;
    me.flags = r.u8();
    me.layer = r.u8();
    $('#nearby-val').textContent = `${ents.size}`;
    $('#coords-val').textContent = `${Math.round(me.x)}, ${Math.round(me.y)}`;
    updateProximityButtons();
    if (me.tick % 10 === 0) renderRiftsHud();
    return;
  }

  if (op === S.RESULT) {
    r.u32(); r.u16(); r.u64();
    sfxRadar();
    radarRings.push({ x: me.rx, y: me.ry, r: 12, alpha: 0.9 });
    // Point Radar to the nearest UNOPENED reachable Haunted Chest (fallback: nearest landmark)!
    let best = null, bestD = Infinity;
    for (const lm of LANDMARKS) {
      if (isChestOpened(lm.chestIdx)) continue;
      if (lm.layer > 0 && !(prof.layers & (1 << lm.layer))) continue;
      const d = Math.hypot(lm.x - me.rx, lm.y - me.ry);
      if (d < bestD) { bestD = d; best = lm; }
    }
    if (!best) {
      for (const lm of LANDMARKS) {
        if (lm.layer > 0 && !(prof.layers & (1 << lm.layer))) continue;
        const d = Math.hypot(lm.x - me.rx, lm.y - me.ry);
        if (d < bestD) { bestD = d; best = lm; }
      }
    }
    if (best) {
      const hasChest = !isChestOpened(best.chestIdx);
      radarTarget = {
        x: best.x, y: best.y,
        name: best.name,
        hasChest,
        reward: best.chestReward,
        until: performance.now() + 6500,
      };
      const tag = hasChest ? `CHEST (+${fmtNum(best.chestReward)} P)` : best.name;
      addPopup(me.rx, me.ry - 26, `RADAR → ${tag} (${Math.round(bestD)}m)`, '#3ee8ff');
    }
    return;
  }

  if (op === S.PROFILE) {
    const prevPlasma = prof.plasma;
    prof.cash = r.u64();
    prof.plasma = r.u32();
    prof.cap = r.u32();
    prof.hp = r.u8();
    prof.maxHp = r.u8();
    prof.stream = r.u8();
    prof.reach = r.u8();
    prof.cooler = r.u8();
    prof.tank = r.u8();
    prof.armor = r.u8();
    prof.trap = r.u8();
    prof.layers = r.u8();
    const reason = r.u8();
    const delta = r.u32();
    prof.chests = r.u32();
    prof.regen = r.u8();
    const capturedId = r.u16();

    if (reason === 1) {
      const now = performance.now();
      const full = prof.plasma >= prof.cap;
      tankMeterShowUntil = now + 2000;
      const slot = capturedId >= 10000
        ? RIFT_SLOTS.find((sl) => 10000 + sl.riftIdx * 16 + sl.riftSlot === capturedId)
        : HAUNT_SLOTS[capturedId];
      const capG = slot?.ghost;
      if (capG) {
        const spec = GHOST_TYPES[capG.tier];
        sfxCapture(capG.tier);
        spawnParticles(capG.x, capG.y, spec.color, 18 + capG.tier * 6, 110);
        if (delta > 0) spawnPlasmaDropFlair(capG.x, capG.y, capG.tier);
        shakeMag = Math.max(shakeMag, 2.5 + capG.tier * 1.2);
        slot.ghost = null;
        slot.respawnTick = me.tick + (slot.kind === 'rift' ? RIFT_GHOST_RESPAWN_TICKS : HAUNT_RESPAWN_TICKS);
        removeGhost(capG);
      }
      if (delta > 0) addPopup(me.rx, me.ry - 22, `+${fmtNum(delta)}`, '#39ff9c');
      else addPopup(me.rx, me.ry - 22, 'Tank full', '#ffcf5a');
      if (full && now - lastFullToastAt > 15000) {
        lastFullToastAt = now;
        showToast('Tank full! You can keep hunting, but bank in a Safe Zone to earn more (+20% bonus).');
      }
    } else if (reason === 13) {
      const hasAny = prof.cash > 0 || prof.plasma > 0 || prof.stream > 0 || prof.reach > 0 || prof.cooler > 0 || prof.tank > 0 || prof.armor > 0 || prof.trap > 0 || prof.regen > 0 || prof.chests !== 0 || (prof.layers & 2) !== 0;
      if (hasAny) showToast('Progress restored!');
    } else if (reason === 12) {
      sfxChest();
      spawnParticles(me.rx, me.ry, '#ffd452', 36, 150);
      spawnParticles(me.rx, me.ry, '#ff3b5c', 20, 120);
      addPopup(me.rx, me.ry - 34, `Crown earned! +${fmtNum(delta)} P`, '#ffd452');
      showToast(`The Phantom Emperor is defeated! You earned the Sovereign Crown + ${fmtNum(delta)} Vault Plasma!`);
    } else if (reason === 11) {
      overheatUntil = performance.now() + delta * 50;
      heat = 100;
      tetheredGhost = null;
      tetheredBoss = false;
      serverTetherGhost = null;
      serverTetherBoss = false;
      sfxOverheat();
      addPopup(me.rx, me.ry - 26, 'OVERHEATED!', '#ff3b5c');
      spawnParticles(me.rx, me.ry, '#ff8855', 16, 80);
    } else if (reason === 2 || reason === 4 || reason === 9) {
      triggerBankFlair(prevPlasma, delta, reason === 4);
      const tag = reason === 4 ? ' (RIFT +25%!)' : reason === 9 ? ' (+20% FULL!)' : '';
      addPopup(me.rx, me.ry - 28, `+${fmtNum(delta)} P BANKED${tag}`, '#39ff9c');
    } else if (reason === 10) {
      sfxChest();
      spawnParticles(me.rx, me.ry, '#ffd452', 24, 125);
      spawnParticles(me.rx, me.ry, '#39ff9c', 18, 105);
      addPopup(me.rx, me.ry - 30, `CHEST +${fmtNum(delta)} P VAULT!`, '#ffd452');
      showToast(`Haunted Chest looted! +${fmtNum(delta)} P added straight to your Safe Vault!`);
      if (radarTarget && Math.hypot(radarTarget.x - me.x, radarTarget.y - me.y) < 130) radarTarget = null;
    } else if (reason === 3) {
      sfxUpgrade();
      spawnParticles(me.rx, me.ry, '#3ee8ff', 28, 130);
      showToast('Upgrade installed!');
    } else if (reason === 5) {
      invulnUntil = performance.now() + (1200 + prof.armor * 200);
      sfxHit(false);
      triggerDamageFlash(false);
      addPopup(me.rx, me.ry - 28, '-1 ♥', '#ff3b5c');
    } else if (reason === 6) {
      sfxHit(true);
      triggerDamageFlash(true);
      knockoutUntil = performance.now() + 20000;
      invulnUntil = knockoutUntil;
      tetheredGhost = null;
      tetheredBoss = false;
      serverTetherGhost = null;
      serverTetherBoss = false;
      bolts.length = 0;
      hazards.length = 0;
      heat = 0;
      overheatUntil = 0;
      spawnParticles(me.rx, me.ry, '#7ef9ff', 28, 130);
      addPopup(me.rx, me.ry - 30, 'SPECTRAL 20s (0 PLASMA)', '#7ef9ff');
      showToast(`Knocked out! Spectral for 20s — cannot attack${delta > 0 ? ` (lost ${fmtNum(delta)} unbanked plasma)` : ''}.`);
    } else if (reason === 7) {
      addPopup(me.rx, me.ry - 24, '+1 ♥', '#39ff9c');
    } else if (reason === 8) {
      sfxTrap();
      trapTotalCd = delta * 50;
      trapReadyAt = performance.now() + trapTotalCd;
      traps.push({ x: me.rx, y: me.ry, r: trapRadius(), life: 4.5, maxLife: 4.5 });
      spawnParticles(me.rx, me.ry, '#ffd452', 18, 95);
    }

    updateHud();
    if (shopOpen) renderShop();
    return;
  }

  if (op === S.CHAT) {
    const fromId = r.u32();
    const text = r.str();
    const who = fromId === me.id ? me.name : (ents.get(fromId)?.name || `buster${fromId}`);
    if (fromId === me.id) { me.chat = text; me.chatUntil = performance.now() + 5000; }
    else { const e = ents.get(fromId); if (e) { e.chat = text; e.chatUntil = performance.now() + 5000; } }
    const log = $('#chat-log');
    const div = document.createElement('div');
    div.className = 'chat-line';
    div.innerHTML = `<span class="who">${esc(who)}:</span>${esc(text)}`;
    log.appendChild(div);
    while (log.children.length > 6) log.removeChild(log.firstChild);
    return;
  }

  if (op === S.FEED) {
    const kind = r.u8();
    r.u32();
    const name = r.str();
    const extra = r.u16();
    const msg = kind === 1
      ? `${name} captured an Abyssal Lord!`
      : kind === 3
        ? `${name} slew the Phantom Emperor! (${extra} Crown${extra === 1 ? '' : 's'} awarded)`
        : kind === 4
          ? `The Phantom Emperor has awakened at the Northern Citadel!`
          : `${name} maxed ${UPGRADES[extra]?.name || 'gear'}!`;
    const log = $('#feed-log');
    const div = document.createElement('div');
    div.className = 'feed-item';
    div.textContent = msg;
    log.appendChild(div);
    while (log.children.length > 4) log.removeChild(log.firstChild);
    setTimeout(() => div.remove(), 12000);
    return;
  }

  if (op === S.REJECT) {
    r.u8();
    const reason = r.u8();
    showToast(REJECT_MSG[reason] || `Rejected (${reason})`);
  }
}

// ------------------------------------------------------------ HUD & Buy-Anywhere Forge
function updateHud() {
  $('#cash-val').textContent = `${fmtNum(prof.cash)} P`;
  $('#plasma-cur').textContent = fmtNum(prof.plasma);
  $('#plasma-cap').textContent = `/ ${fmtNum(prof.cap)}`;
  const pct = prof.cap > 0 ? Math.min(100, (prof.plasma / prof.cap) * 100) : 0;
  $('#plasma-fill').style.width = `${pct}%`;
  const isFull = prof.plasma >= prof.cap;
  $('#plasma-panel').classList.toggle('full', isFull);
  $('#plasma-bonus').classList.toggle('hidden', !isFull);
}

function renderRiftsHud() {
  const listEl = $('#rifts-list');
  if (!listEl) return;
  const rifts = getAllRifts();
  const dirs = ['E', 'SE', 'S', 'SW', 'W', 'NW', 'N', 'NE'];
  let html = '';
  const riftLabels = ['South Rift', 'Mid Rift', 'North Rift'];
  for (let i = 0; i < rifts.length; i++) {
    const rf = rifts[i];
    const d = Math.hypot(rf.x - me.x, rf.y - me.y);
    const ang = Math.atan2(rf.y - me.y, rf.x - me.x);
    const dir = dirs[Math.round(((ang + Math.PI * 2) % (Math.PI * 2)) / (Math.PI / 4)) % 8];
    const leftTicks = Math.max(0, rf.expiresTick - me.tick);
    const inside = d <= rf.r;
    const expiring = leftTicks < 400;
    const rname = riftLabels[i] || `Rift #${i + 1}`;
    html += `<div class="rift-row${inside ? ' near' : ''}${expiring ? ' expiring' : ''}">
      <span class="r-left"><span class="r-dot"></span>${rname}</span>
      <span class="r-dist">${inside ? 'inside' : `${Math.round(d)}m ${dir}`}</span>
      <span class="r-timer">${fmtTimeLeft(leftTicks)}</span>
    </div>`;
  }
  listEl.innerHTML = html;
}

function updateProximityButtons() {
  const ns = nearestSafeZone(me.x, me.y);
  const inSafe = ns.dist <= SAFE_ZONE_R;
  const now = performance.now();

  // Auto-bank plasma as soon as you step into any Safe Zone!
  if (joined && prof.plasma > 0 && inSafe && now - lastAutoDepositAt >= 600) {
    lastAutoDepositAt = now;
    sendFrame(new W(C.DEPOSIT));
  }

  // Upgrades can be bought ANYWHERE!
  $('#btn-shop').disabled = !joined;

  const trapBtn = $('#btn-trap');
  const trapLbl = $('#trap-btn-label');
  if (prof.trap === 0) {
    trapBtn.disabled = true;
    trapLbl.textContent = 'Locked';
  } else {
    trapBtn.disabled = now < trapReadyAt;
    trapLbl.textContent = now < trapReadyAt ? `${Math.ceil((trapReadyAt - now) / 1000)}s` : 'Trap';
  }

  // South-to-North Progression Zone Pill
  const zp = $('#zone-pill');
  const setZone = (name, hint, cls) => {
    const key = name + hint;
    if (zp.dataset.key === key) return;
    zp.dataset.key = key;
    zp.innerHTML = `<span>${esc(name)}</span><em>${esc(hint)}</em>`;
    zp.className = `zone-pill ${cls}`;
  };
  if (inSafe) {
    setZone(ns.zone.name, 'safe zone', 'sanctuary');
  } else if (me.layer === 1) {
    setZone('North Catacomb', '+100% plasma', 'catacomb');
  } else if (me.y <= 1800) {
    setZone('Abyssal North', 'lords, revenants', 'badlands');
  } else if (me.y <= 3500) {
    setZone('Shadowlands', 'revenants', 'catacomb');
  } else if (me.y <= 5600) {
    setZone('Central Wilds', 'banshees', 'swamp');
  } else if (me.y <= 7600) {
    setZone('Mid-South Frontier', 'shades', 'midwilds');
  } else {
    setZone('South Outskirts', 'head north', 'outskirts');
  }

  const mask = terrainMaskAt(me.x, me.y);
  const btnL = $('#btn-layer');
  const lblL = $('#layer-btn-label');
  if ((mask & 3) === 3) {
    btnL.classList.remove('hidden');
    lblL.textContent = me.layer === 1 ? 'Exit crypt' : 'Enter crypt';
  } else {
    btnL.classList.add('hidden');
  }
}

const tooltipEl = $('#forge-tooltip');
function showForgeTooltip(u, lv, anchorEl) {
  const maxed = lv >= u.costs.length;
  const prog = maxed ? `MAX (${u.vals[lv]})` : `${u.vals[lv]} → ${u.vals[lv + 1]}`;
  tooltipEl.innerHTML = `
    <div class="tt-title">${u.name} (Lv ${lv}/${u.costs.length})</div>
    <div>${u.desc}</div>
    <div class="tt-next">${prog}</div>
  `;
  tooltipEl.classList.remove('hidden');
  const rect = anchorEl.getBoundingClientRect();
  const tw = tooltipEl.offsetWidth || 235;
  const th = tooltipEl.offsetHeight || 90;
  let left = rect.right + 10;
  if (left + tw > window.innerWidth - 10) left = rect.left - tw - 10;
  let top = rect.top - 10;
  if (top + th > window.innerHeight - 10) top = window.innerHeight - th - 10;
  tooltipEl.style.left = `${Math.max(8, left)}px`;
  tooltipEl.style.top = `${Math.max(8, top)}px`;
}
function hideForgeTooltip() { tooltipEl.classList.add('hidden'); }

function openShop() {
  if (!joined) return;
  shopOpen = true;
  renderShop();
  $('#shop-modal').classList.remove('hidden');
}

function closeShop() {
  shopOpen = false;
  hideForgeTooltip();
  $('#shop-modal').classList.add('hidden');
}

function renderShop() {
  const totalPlasma = prof.cash + prof.plasma;
  $('#shop-cash-val').textContent = `${fmtNum(totalPlasma)} P`;
  const levels = [prof.stream, prof.reach, prof.cooler, prof.tank, prof.armor, prof.trap, 0, prof.regen];
  const grid = $('#shop-grid');
  grid.innerHTML = '';

  for (const u of UPGRADES) {
    const lv = u.layerBit ? ((prof.layers & u.layerBit) ? 1 : 0) : (levels[u.id] || 0);
    const maxLv = u.costs.length;
    const maxed = lv >= maxLv;
    const cost = maxed ? 0 : u.costs[lv];
    const canAfford = !maxed && totalPlasma >= cost;

    const tile = document.createElement('div');
    tile.className = `forge-tile${canAfford ? ' affordable' : ''}${maxed ? ' maxed' : ''}`;

    let pipsHtml = '';
    for (let i = 0; i < maxLv; i++) pipsHtml += `<span class="pip${i < lv ? ' on' : ''}"></span>`;

    tile.innerHTML = `
      <div class="forge-icon">${u.icon}</div>
      <div class="forge-mid">
        <div class="forge-name-row">
          <span class="forge-name">${u.name}</span>
          <span class="info-icon" aria-label="Info">?</span>
        </div>
        <div class="forge-pips">${pipsHtml}</div>
        <div class="forge-stat">${u.shortVals[lv]}${maxed ? '' : ` → ${u.shortVals[lv + 1]}`}</div>
      </div>
    `;

    const infoBtn = tile.querySelector('.info-icon');
    infoBtn.addEventListener('mouseenter', () => showForgeTooltip(u, lv, infoBtn));
    infoBtn.addEventListener('mouseleave', hideForgeTooltip);

    const btn = document.createElement('button');
    btn.className = `buy-btn${maxed ? ' is-max' : ''}`;
    btn.textContent = maxed ? 'MAX' : `${fmtNum(cost)} P`;
    btn.disabled = maxed || !canAfford;
    btn.onclick = () => sendFrame(new W(C.BUY_UPGRADE).u8(u.id));
    tile.appendChild(btn);

    grid.appendChild(tile);
  }
}

// ------------------------------------------------------------ Input
function sendMoveIfChanged() {
  if (!joined || chatFocused) return;
  let dx = 0, dy = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) dy -= 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) dy += 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) dx -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) dx += 1;
  if (dx !== lastDir[0] || dy !== lastDir[1]) {
    lastDir = [dx, dy];
    me.dirX = dx; me.dirY = dy;
    moveSeq += 1;
    sendFrame(new W(C.MOVE).u32(moveSeq).f32(dx).f32(dy));
  }
}

function tryRadar() {
  if (!joined || shopOpen) return;
  const now = performance.now();
  if (now - lastRadarAt < 1030) return;
  lastRadarAt = now;
  useSeq += 1;
  sendFrame(new W(C.USE).u32(useSeq));
}

function tryTrap() {
  if (!joined || shopOpen) return;
  if (performance.now() < knockoutUntil) { showToast('Spectral recovery — cannot deploy traps yet!'); return; }
  if (prof.trap === 0) { showToast('Buy Electro-Trap (120 P) in Upgrades [B]!'); return; }
  if (performance.now() < trapReadyAt) return;
  sendFrame(new W(C.TRAP));
}

function tryOpenChest() {
  if (!joined) return;
  const ch = nearbyUnopenedChest(me.x, me.y);
  if (ch) {
    sendFrame(new W(C.CHEST).u8(ch.chestIdx));
  }
}

function tryToggleLayer() {
  if (!joined) return;
  const mask = terrainMaskAt(me.x, me.y);
  if ((mask & 3) !== 3) { showToast('Stand on a Northern Crypt Gate to enter/exit Catacombs'); return; }
  const target = me.layer === 1 ? 0 : 1;
  layerSeq += 1;
  sendFrame(new W(C.LAYER).u32(layerSeq).u8(target));
}

window.addEventListener('keydown', (e) => {
  if (!joined) return;
  if (chatFocused) { if (e.code === 'Escape') $('#chat-input').blur(); return; }
  if (e.code === 'Enter') { e.preventDefault(); $('#chat-input').focus(); return; }
  if (e.code === 'Escape' && shopOpen) { closeShop(); return; }
  if (e.code === 'KeyE') { tryOpenChest(); return; }
  if (e.code === 'KeyB') { shopOpen ? closeShop() : openShop(); return; }
  if (e.code === 'KeyF') { tryRadar(); return; }
  if (e.code === 'KeyQ') { tryToggleLayer(); return; }
  if (e.code === 'Space') { e.preventDefault(); tryTrap(); return; }
  keys.add(e.code);
  sendMoveIfChanged();
});

window.addEventListener('keyup', (e) => { keys.delete(e.code); sendMoveIfChanged(); });
window.addEventListener('blur', () => { keys.clear(); mouse.down = false; sendMoveIfChanged(); });

canvas.addEventListener('mousemove', (e) => {
  mouse.x = e.clientX; mouse.y = e.clientY;
  me.aimAngle = Math.atan2(mouse.y - CH / 2, mouse.x - CW / 2);
});
canvas.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || !joined || shopOpen) return;
  ensureAudio();
  mouse.down = true;
  if (inSanctuary(me.rx, me.ry)) showToast('Safe Zone is ghost-free — head North to hunt!');
});
window.addEventListener('mouseup', () => { mouse.down = false; });

$('#btn-trap').onclick = () => { ensureAudio(); tryTrap(); };
$('#btn-radar').onclick = () => { ensureAudio(); tryRadar(); };
$('#btn-shop').onclick = () => { ensureAudio(); shopOpen ? closeShop() : openShop(); };
$('#btn-layer').onclick = () => { ensureAudio(); tryToggleLayer(); };
$('#shop-close').onclick = closeShop;
$('#mute-btn').onclick = () => { muted = !muted; $('#mute-btn').classList.toggle('muted', muted); };

$('#chat-input').addEventListener('focus', () => { chatFocused = true; keys.clear(); sendMoveIfChanged(); });
$('#chat-input').addEventListener('blur', () => { chatFocused = false; });
$('#chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const inp = $('#chat-input');
  const txt = inp.value.trim();
  if (txt && joined) sendFrame(new W(C.CHAT).str(txt));
  inp.value = ''; inp.blur();
});

function updateResetSaveBtn() {
  const btn = $('#btn-reset-save');
  if (!btn) return;
  let hasSave = false;
  try { hasSave = !!localStorage.getItem('gt_auth_token'); } catch (_) {}
  btn.classList.toggle('hidden', !hasSave);
}

try {
  const savedName = (localStorage.getItem('gt_player_name') || '').trim().slice(0, 16);
  if (savedName) $('#name-input').value = savedName;
} catch (_) {}
updateResetSaveBtn();

$('#btn-reset-save').addEventListener('click', () => {
  if (!confirm('Forget saved progression and start fresh?')) return;
  try { localStorage.removeItem('gt_auth_token'); } catch (_) {}
  updateResetSaveBtn();
  $('#conn-status').textContent = 'Saved progress cleared — you will start fresh.';
});

$('#join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  ensureAudio();
  const inp = $('#name-input');
  const name = inp.value.trim();
  if (!name) {
    $('#conn-status').textContent = 'Please enter a Ghostbuster name.';
    inp.focus();
    return;
  }
  try { localStorage.setItem('gt_player_name', name); } catch (_) {}
  connect(name);
});

// ------------------------------------------------------------ Rendering (Zero shadowBlur, Zero per-frame gradients!)
function resize() {
  DPR = Math.min(window.devicePixelRatio || 1, 1.5);
  CW = window.innerWidth; CH = window.innerHeight;
  canvas.width = Math.floor(CW * DPR); canvas.height = Math.floor(CH * DPR);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
}
window.addEventListener('resize', resize);
resize();

// ------------------------------------------------------------ World art (sprites + ground come from scene.js / art-worker.js)
const SPECTRAL_GEAR = GEAR_COLORS.length;            // extra hunter palette used while knocked out
const scene = createScene([...GEAR_COLORS, '#7ef9ff']);
const GHOST_GLOW = ['cyan', 'blue', 'green', 'gold', 'red'];
const FONT = '"Barlow Condensed", "Arial Narrow", sans-serif';
const SIGN_FONT = 'Rye, "Barlow Condensed", serif';
const HEART = new Path2D('M0 4.6C-4.2 1.4-5.2-.4-5.2-2A2.6 2.6 0 0 1 0-3 2.6 2.6 0 0 1 5.2-2C5.2-.4 4.2 1.4 0 4.6z');

function layoutScene() { scene.resize(CW, CH, DPR, ZOOM); }
function initScene() {
  buildPersistentHaunts();
  const seen = new Set(), clearings = [];
  for (const s of HAUNT_SLOTS) {
    const key = `${s.homeX},${s.homeY}`;
    if (s.kind !== 'haunt' || seen.has(key)) continue;
    seen.add(key); clearings.push([s.homeX, s.homeY, s.homeR * 0.72]);
  }
  scene.setWorld({ zones: SAFE_ZONES, zoneR: SAFE_ZONE_R, landmarks: LANDMARKS, lanterns: LANTERNS, fires: CAMPFIRES, roads: DIRT_ROADS, rail: RAIL_PATH, boss: BOSS_HOME, cells: terrainCells && terrainCells.map((m, i) => (FENCE_CELLS.has(i) ? 1 : m)), clearings });
}
terrainReady.then(initScene);
layoutScene();
window.addEventListener('resize', layoutScene);

// Crisp outlined label in world units
function label(text, x, y, size, color, { weight = 600, font = FONT, align = 'center' } = {}) {
  ctx.font = `${weight} ${size}px ${font}`;
  ctx.textAlign = align;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(11, 10, 20, 0.88)';
  ctx.lineWidth = size * 0.26;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}
function bar(x, y, w, h, pct, color) {
  ctx.fillStyle = '#0d0b16';
  ctx.fillRect(x - w / 2, y, w, h);
  ctx.fillStyle = color;
  ctx.fillRect(x - w / 2 + 1, y + 1, (w - 2) * Math.max(0, Math.min(1, pct)), h - 2);
}
const onScreen = (x, y, pad = 60) => Math.abs(x - me.rx) < CW / ZOOM / 2 + pad && Math.abs(y - me.ry) < CH / ZOOM / 2 + pad;

function labelLandmark(lm) {
  if (!isChestOpened(lm.chestIdx)) {
    const reward = `+${fmtNum(lm.chestReward)} P`;
    if (lm.layer > 0 && me.layer < lm.layer) label(`Chest ${reward}, crypt only`, lm.x, lm.y + 19, 8.5, '#d9a8ff');
    else if (Math.hypot(lm.x - me.rx, lm.y - me.ry) <= 105) label(`[E] Open chest ${reward}`, lm.x, lm.y + 20, 9.5, '#ffdc8f', { weight: 700 });
    else label(`Chest ${reward}`, lm.x, lm.y + 19, 8.5, '#ffdc8f');
  }
  const top = lm.kind === 'graveyard' ? 122 : 118;
  label(lm.name, lm.x, lm.y - top, 11, lm.kind === 'catacomb' ? '#e2b8ff' : '#dfe6f0', { font: SIGN_FONT, weight: 400 });
}

function labelSafeZone(z) {
  // Town name painted on the hanging sign
  ctx.font = `400 8px ${SIGN_FONT}`;
  const size = Math.min(6.4, 8 * 36 / ctx.measureText(z.name).width);
  ctx.font = `400 ${size}px ${SIGN_FONT}`;
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffe2a8';
  ctx.fillText(z.name, z.x + 0.5, z.y - 98 - 17.2 + size * 0.36);
  label('Safe zone, auto-bank', z.x, z.y + 50, 8, '#a6ffd0');
}

function drawRiftGround(rf, t) {
  scene.area(rf.x, rf.y, rf.r, '#8a3fd1', 0.1);
  scene.ring(rf.x, rf.y, rf.r, '#c98aff', 0.7, 2, [18, 12], -t * 14);
  scene.glow('purple', rf.x, rf.y, 3.4, 0.9);
  scene.ground(`rift${Math.floor(t * 10) % 8}`, rf.x, rf.y);
}

function drawTrapGround(tr, t) {
  scene.area(tr.x, tr.y, tr.r, '#ffcf5a', 0.12);
  scene.ring(tr.x, tr.y, tr.r, '#ffcf5a', 0.85, 2, [9, 6], -t * 40);
  scene.sprite('trap', tr.x, tr.y);
  scene.glow('gold', tr.x, tr.y, 0.9 + Math.sin(t * 20) * 0.08);
}

function queueGhost(g, t, now) {
  const spec = GHOST_TYPES[g.tier];
  const bob = Math.sin(t * 4.5 + g.phase) * 3;
  const wrongLayer = g.layer !== me.layer;
  const stunned = now < g.stunUntil;
  const sa = g.spawnAnim !== undefined ? g.spawnAnim : 1;
  const foot = g.y + spec.r * 1.5;
  scene.shadow(g.x, foot, spec.r * 1.05, (wrongLayer ? 0.12 : 0.42) * sa);
  if (!wrongLayer) scene.glow(stunned ? 'gold' : GHOST_GLOW[g.tier], g.x, foot - 2, spec.r / (tetheredGhost === g ? 14 : 19), 0.75 * sa);
  // Rising mist ring when a captured ghost respawns at its haunt
  if (sa < 1) scene.ring(g.x, foot, spec.r * (1.7 - sa * 0.5), spec.color, (1 - sa) * 0.7, 2);
  if (g.telegraph > 0 && !wrongLayer) {
    const ang = Math.atan2(me.ry - g.y, me.rx - g.x);
    scene.line(g.x, g.y, g.x + Math.cos(ang) * 125, g.y + Math.sin(ang) * 125, '#ff3b52', 3, [8, 5]);
  }
  const shiver = stunned ? Math.sin(t * 60) * 1.2 : 0;
  scene.sprite(`ghost${g.tier}${Math.floor(t * 6 + g.phase) & 3}`, g.x + shiver, g.y + bob - (1 - sa) * 4, foot, (wrongLayer ? 0.28 : prof.stream < spec.minStream ? 0.72 : 1) * sa);
}

function labelGhost(g, now) {
  const spec = GHOST_TYPES[g.tier];
  const isTeth = tetheredGhost === g;
  const below = g.y + spec.r * 1.5 + 13;
  if (g.progress > 0 || isTeth) bar(g.x, g.y - spec.r * 1.35 - 11, Math.max(28, spec.r * 2.2), 5, g.progress, '#4dffa4');
  if (g.layer !== me.layer) { ctx.globalAlpha = 0.65; label('Crypt [Q]', g.x, below, 8, '#d9a8ff'); ctx.globalAlpha = 1; }
  else if (prof.stream < spec.minStream) label(`${spec.name}, needs Stream Lv ${spec.minStream}`, g.x, below, 8.5, '#ffdc8f');
  else if (now < g.stunUntil) label('Stunned', g.x, below, 8.5, '#ffcf5a');
  else if (isTeth || g.tier >= 2) label(`${spec.name} ${spec.plasma} P`, g.x, below, 8.5, spec.color);
}

// Hearts, tank meter and heat gauge around the player
function drawSelfVitals(now, t, x, y) {
  const isOver = now < overheatUntil;
  ctx.save();
  ctx.translate(x, y);
  const maxH = prof.maxHp, perRow = maxH > 5 ? Math.ceil(maxH / 2) : maxH;
  const beat = now < hitFlashUntil ? 1.25 : 1;
  for (let i = 0; i < maxH; i++) {
    const row = Math.floor(i / perRow), cols = Math.min(perRow, maxH - row * perRow);
    ctx.save();
    ctx.translate(((i % perRow) - (cols - 1) / 2) * 10.6, -45 - row * 10);
    ctx.scale(0.86 * beat, 0.86 * beat);
    ctx.lineWidth = 2; ctx.strokeStyle = '#0b0a16'; ctx.stroke(HEART);
    ctx.fillStyle = i < prof.hp ? '#ff4a62' : '#4a3550'; ctx.fill(HEART);
    ctx.restore();
  }

  const isFull = prof.cap > 0 && prof.plasma >= prof.cap;
  const meterRem = tankMeterShowUntil - now;
  if (isFull || meterRem > 0) {
    ctx.globalAlpha = isFull ? 1 : Math.min(1, meterRem / 500);
    const mx = -24, mh = 26, fill = (mh - 2) * (prof.cap > 0 ? Math.min(1, prof.plasma / prof.cap) : 0);
    ctx.fillStyle = '#0d0b16'; ctx.fillRect(mx, -32, 5, mh);
    ctx.fillStyle = isFull ? (Math.floor(t * 8) % 2 === 0 ? '#ffcf5a' : '#ff8a3c') : '#4dffa4';
    ctx.fillRect(mx + 1, -7 - fill, 3, fill);
    if (isFull) label('Full', mx + 2.5, 2, 7.5, '#ffcf5a', { weight: 700 });
    ctx.globalAlpha = 1;
  }

  if (heat > 1 || isOver) {
    const pct = isOver ? 1 : Math.min(1, heat / 100);
    const col = isOver ? (Math.floor(t * 14) % 2 === 0 ? '#ff3b52' : '#ffcf5a') : heat > 78 ? '#ff4a62' : heat > 50 ? '#ffcf5a' : '#7ef0ff';
    bar(0, 7, 34, 4.6, pct, col);
    if (isOver) label(`Overheat ${Math.max(0.1, (overheatUntil - now) / 1000).toFixed(1)}s`, 0, 21, 8.5, '#ff7a86', { weight: 700 });
  }
  ctx.restore();
}

function drawCrownIcon(cx, cy, sc = 1.0) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(sc, sc);
  ctx.fillStyle = '#ffcf5a';
  ctx.strokeStyle = '#0b0a16';
  ctx.lineWidth = 1.6;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(-7, 4);
  ctx.lineTo(-8, -4);
  ctx.lineTo(-3.2, -0.2);
  ctx.lineTo(0, -6.5);
  ctx.lineTo(3.2, -0.2);
  ctx.lineTo(8, -4);
  ctx.lineTo(7, 4);
  ctx.closePath();
  ctx.stroke();
  ctx.fill();
  ctx.fillStyle = '#ff4a62';
  ctx.fillRect(-1.3, 0, 2.6, 2.4);
  ctx.restore();
}

const respawnClock = (now) => {
  const s = Math.max(0, Math.ceil((boss.respawnEndAt - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function queueWorldBoss(t) {
  const { x, y, r } = BOSS_HOME;
  if (boss.alive) scene.ring(x, y, r * 0.8, '#ff4a62', 0.5, 2, [21, 15], t * 24);
  if (!boss.alive) return;
  const bob = Math.sin(t * 3.1) * 5;
  scene.shadow(boss.rx, boss.ry + 56, 46, 0.5);
  scene.glow('red', boss.rx, boss.ry + 30, 2.6, 0.9);
  scene.sprite(`ghost5${Math.floor(t * 5) & 3}`, boss.rx, boss.ry + bob, boss.ry + 56);
}

function labelWorldBoss(now) {
  const { x, y, r } = BOSS_HOME;
  if (boss.alive) {
    label('The Phantom Emperor', boss.rx, boss.ry - 80, 13, '#ffcf5a', { font: SIGN_FONT, weight: 400 });
    bar(boss.rx, boss.ry - 75, 104, 7, boss.maxHp > 0 ? boss.hp / boss.maxHp : 0, '#ff4a62');
    label('Crown Citadel', x, y + r - 22, 11, '#ffdc8f', { font: SIGN_FONT, weight: 400 });
  } else {
    label('Crown Citadel', x, y - 4, 14, '#ffcf5a', { font: SIGN_FONT, weight: 400 });
    label(`The Emperor returns in ${respawnClock(now)}`, x, y + 11, 10, '#dfe6f0');
  }
}

function drawBossHudBar(now) {
  if (Math.hypot(me.rx - BOSS_HOME.x, me.ry - BOSS_HOME.y) > 640) return;
  const bw = Math.min(420, CW - 80);
  const x = (CW - bw) / 2, y = 18;
  ctx.save();
  ctx.fillStyle = '#0d0b1c'; ctx.fillRect(x - 14, y - 6, bw + 28, 56);
  ctx.fillStyle = '#8a6a52'; ctx.fillRect(x - 10, y - 2, bw + 20, 48);
  ctx.fillStyle = '#221d3d'; ctx.fillRect(x - 8, y, bw + 16, 44);
  ctx.font = `400 16px ${SIGN_FONT}`;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffcf5a';
  ctx.fillText('The Phantom Emperor', x, y + 18);
  ctx.font = `600 16px ${FONT}`;
  ctx.textAlign = 'right';
  ctx.fillStyle = '#fff6e2';
  ctx.fillText(boss.alive ? `${fmtNum(boss.hp)} / ${fmtNum(boss.maxHp)}` : `Returns in ${respawnClock(now)}`, x + bw, y + 18);
  bar(x + bw / 2, y + 25, bw, 13, boss.alive && boss.maxHp > 0 ? boss.hp / boss.maxHp : 0, '#ff4a62');
  ctx.restore();
}

// Everything about how one hunter looks this frame, shared by the sprite pass and the label pass
function playerPose(p, x, y, flags, isMe, now) {
  const tier = flags & 7;
  const spectral = tier === 7 || (isMe && now < knockoutUntil);
  const firing = spectral ? false : (isMe ? (mouse.down && !shopOpen && !chatFocused && now >= overheatUntil && !inSanctuary(me.rx, me.ry)) : (flags & 0x08) !== 0);
  const d8 = (flags >> 5) & 7;
  const aim = isMe ? me.aimAngle : Math.atan2(DIR8[d8][1], DIR8[d8][0]);
  const moved = Math.hypot(x - (p.lastX ?? x), y - (p.lastY ?? y));
  p.lastX = x; p.lastY = y;
  if (moved > 0.12 && moved < 60) { p.stride = (p.stride || 0) + moved / 8.5; p.movedAt = now; }
  const walking = now - (p.movedAt || -1e9) < 90;
  // Keep facing steady when aiming straight up or down
  if (Math.abs(Math.cos(aim)) > 0.12) p.right = Math.cos(aim) > 0;
  return { tier, spectral, firing, aim, frame: walking ? 1 + (Math.floor(p.stride) & 3) : 0, right: !!p.right, crown: (flags & 0x10) !== 0 };
}

function queuePlayer(p, x, y, flags, isMe, t, now) {
  const o = playerPose(p, x, y, flags, isMe, now);
  const gear = o.spectral ? SPECTRAL_GEAR : Math.min(o.tier, GEAR_COLORS.length - 1);
  let alpha = 1;
  if (o.spectral) alpha = 0.42 + Math.sin(t * 6) * 0.08;
  else if (isMe && now < invulnUntil && Math.floor(now / 70) % 2 === 0) alpha = 0.45;
  scene.shadow(x, y + 0.5, 11, 0.5 * alpha);
  if (isMe && prof.plasma >= prof.cap && !o.spectral) scene.glow('gold', x, y - 8, 0.6, 0.6);
  const hx = x + (o.right ? 1 : -1) * 0.8, hy = y - 11, dir = ((Math.round(o.aim / (Math.PI / 8)) % 16) + 16) % 16;
  const behind = Math.sin(o.aim) < -0.5;
  scene.sprite(`hunter${gear}${o.right ? 'R' : 'L'}${o.frame}`, x, y, y, alpha);
  scene.sprite(`thrower${gear}_${dir}`, hx, hy, y + (behind ? -0.02 : 0.02), alpha);
  if (!o.firing) return;

  const atBoss = boss.alive && (isMe ? tetheredBoss : Math.hypot(x - boss.rx, y - boss.ry) <= 350);
  const target = atBoss ? [boss.rx, boss.ry] : isMe && tetheredGhost ? [tetheredGhost.x, tetheredGhost.y] : null;
  if (target) {                                      // stop at the body's edge so the face stays visible
    const d = Math.hypot(target[0] - hx, target[1] - hy) || 1, edge = Math.min(d * 0.5, atBoss ? 36 : tetheredGhost.r * 0.95);
    target[0] -= (target[0] - hx) / d * edge; target[1] -= (target[1] - hy) / d * edge;
  }
  const reach = isMe ? beamRange() * 0.72 : 58;
  const [tx, ty] = target || [x + Math.cos(o.aim) * reach, hy + Math.sin(o.aim) * reach];
  const a = Math.atan2(ty - hy, tx - hx);
  const color = atBoss ? '#ffcf5a' : isMe && heat > 75 ? '#ff8a3c' : GEAR_COLORS[gear] || '#7ef0ff';
  beams.push([hx + Math.cos(a) * 14, hy + Math.sin(a) * 14, tx, ty, color, isMe && !!target]);
}

function labelPlayer(p, x, y, name, isMe, t, chatText, now) {
  const crown = ((isMe ? me.flags : p.flags) & 0x10) !== 0;
  const rows = isMe && prof.maxHp > 5 ? 2 : 1;
  let top = -39;
  if (isMe) {
    drawSelfVitals(now, t, x, y);
    if (now < knockoutUntil) label(`Spectral ${Math.ceil((knockoutUntil - now) / 1000)}s`, x, y + 14, 9, '#8df0ff', { weight: 700 });
    top = rows > 1 ? -62 : -52;
  } else label(name, x, y + 12, 9, crown ? '#ffcf5a' : '#fff6e2');
  if (crown) { drawCrownIcon(x, y + top - 5 + Math.sin(t * 4) * 1.2, 1.05); top -= 14; }
  if (chatText) {
    ctx.font = `600 9px ${FONT}`;
    const text = chatText.slice(0, 40), tw = ctx.measureText(text).width + 12;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.35)'; ctx.fillRect(x - tw / 2, y + top - 14.5, tw, 16);
    ctx.fillStyle = '#fff1d3'; ctx.fillRect(x - tw / 2, y + top - 16, tw, 16);
    ctx.fillStyle = '#2a1b17'; ctx.textAlign = 'center'; ctx.fillText(text, x, y + top - 5);
  }
}
const beams = [];

function drawCompassArrow(targetX, targetY, color, text, scale = 1.0, sub = '') {
  const dx = targetX - me.rx, dy = targetY - me.ry;
  const dist = Math.hypot(dx, dy);
  if (dist < (scale > 1.3 ? 390 : 185)) return;
  const ang = Math.atan2(dy, dx);
  const r = Math.min(CW, CH) * (scale > 1.3 ? 0.33 : 0.28);
  const sx = CW / 2 + Math.cos(ang) * r;
  const sy = CH / 2 + Math.sin(ang) * r;

  ctx.save();
  ctx.translate(sx, sy); ctx.rotate(ang);
  ctx.scale(scale, scale);
  ctx.beginPath();
  ctx.moveTo(14, 0); ctx.lineTo(-9, -8.5); ctx.lineTo(-4, 0); ctx.lineTo(-9, 8.5);
  ctx.closePath();
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#0d0b1c';
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();

  const size = 13 + scale * 3;
  label(`${text} ${Math.round(dist)}m`, sx, sy + 18 * scale + 4, size, color, { weight: 700 });
  if (sub) label(sub, sx, sy + 18 * scale + 4 + size, size * 0.86, '#fff6e2');
}

// Fast 10 Hz minimap (static terrain, roads, rail, landmarks & safe zones pre-baked once!)
function drawMinimap() {
  const W = mini.width / 2, H = mini.height / 2;
  mctx.setTransform(2, 0, 0, 2, 0, 0);
  if (minimapTerrainCanvas) mctx.drawImage(minimapTerrainCanvas, 0, 0, W, H);
  else { mctx.fillStyle = '#0c0e18'; mctx.fillRect(0, 0, W, H); }

  const sx = (x) => (x / WORLD_SIZE) * W;
  const sy = (y) => (y / WORLD_SIZE) * H;

  // Shared World Boss marker at Top-Center Crown Citadel
  mctx.fillStyle = boss.alive ? '#ff2442' : 'rgba(160, 155, 180, 0.5)';
  mctx.beginPath(); mctx.arc(sx(BOSS_HOME.x), sy(BOSS_HOME.y), 4.8, 0, Math.PI * 2); mctx.fill();
  mctx.strokeStyle = boss.alive ? '#ffd452' : 'rgba(200, 200, 220, 0.5)';
  mctx.lineWidth = 1.4;
  mctx.stroke();

  // Unopened Haunted Chests on minimap (bright gold squares)
  mctx.fillStyle = '#ffd452';
  for (const lm of LANDMARKS) {
    if (!isChestOpened(lm.chestIdx)) {
      mctx.fillRect(sx(lm.x) - 1.5, sy(lm.y) - 1.5, 3, 3);
    }
  }

  // Active [F] Radar Ping beacon on minimap
  if (radarTarget && performance.now() < radarTarget.until) {
    mctx.strokeStyle = '#3ee8ff';
    mctx.lineWidth = 1.8;
    mctx.beginPath(); mctx.arc(sx(radarTarget.x), sy(radarTarget.y), 6.5, 0, Math.PI * 2); mctx.stroke();
  }

  // 3 GIANT Active Staggered Hell-Rifts
  for (const rf of getAllRifts()) {
    const rr = Math.max(7.5, (rf.r / WORLD_SIZE) * W);
    mctx.strokeStyle = '#d48aff'; mctx.lineWidth = 2.0;
    mctx.beginPath(); mctx.arc(sx(rf.x), sy(rf.y), rr, 0, Math.PI * 2); mctx.stroke();
    mctx.fillStyle = 'rgba(185, 107, 255, 0.36)'; mctx.fill();
  }

  // Nearby Players
  mctx.fillStyle = 'rgba(62,232,255,0.85)';
  for (const e of ents.values()) mctx.fillRect(sx(e.rx) - 1, sy(e.ry) - 1, 2.2, 2.2);

  // Self
  mctx.fillStyle = '#ffffff';
  mctx.beginPath(); mctx.arc(sx(me.rx), sy(me.ry), 3.3, 0, Math.PI * 2); mctx.fill();
}

let prevFrame = performance.now();

function sampleEntityInterp(e, curRenderTick, dt) {
  const snaps = e.snaps;
  if (!snaps || snaps.length === 0) return;
  if (snaps.length === 1) {
    const k = Math.min(1, dt * 14);
    e.rx += (snaps[0].x - e.rx) * k;
    e.ry += (snaps[0].y - e.ry) * k;
    return;
  }
  const delay = Math.max(1.6, e.cadence + 0.6);
  const sampleT = curRenderTick - delay;

  // Prune old snapshots no longer needed for interpolation
  while (snaps.length > 2 && snaps[1].tick <= sampleT) {
    snaps.shift();
  }

  // Find bracketing pair [a, b] with a.tick <= sampleT <= b.tick
  if (sampleT <= snaps[0].tick) {
    e.rx = snaps[0].x;
    e.ry = snaps[0].y;
    return;
  }
  for (let i = 0; i < snaps.length - 1; i++) {
    const a = snaps[i], b = snaps[i + 1];
    if (sampleT <= b.tick) {
      if (Math.hypot(b.x - a.x, b.y - a.y) > 120) {
        e.rx = b.x; e.ry = b.y;
      } else {
        const span = Math.max(0.001, b.tick - a.tick);
        const u = Math.max(0, Math.min(1, (sampleT - a.tick) / span));
        e.rx = a.x + (b.x - a.x) * u;
        e.ry = a.y + (b.y - a.y) * u;
      }
      return;
    }
  }

  // Slightly ahead of latest snapshot: gently extrapolate up to 1.2 ticks, then hold
  const a = snaps[snaps.length - 2];
  const b = snaps[snaps.length - 1];
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  const span = Math.max(1, b.tick - a.tick);
  if (dist > 0.01 && dist <= 120) {
    const extra = Math.min(1.2, sampleT - b.tick);
    e.rx = b.x + ((b.x - a.x) / span) * extra;
    e.ry = b.y + ((b.y - a.y) / span) * extra;
  } else {
    e.rx = b.x;
    e.ry = b.y;
  }
}

function loop(now) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.05, (now - prevFrame) / 1000);
  prevFrame = now;
  const t = now / 1000;

  // Steady 20 Hz client tick clock softly phase-locked to server tick (absorbs packet jitter!)
  if (joined) {
    renderTick += dt * 20;
    const drift = (me.tick || 0) - renderTick;
    if (Math.abs(drift) > 6) renderTick = me.tick || 0;
    else renderTick += drift * Math.min(1, dt * 3.5);
  }

  // Smooth local player prediction + authoritative server reconciliation
  if (joined && (me.dirX !== 0 || me.dirY !== 0)) {
    const dl = Math.hypot(me.dirX, me.dirY) || 1;
    const [predX, predY] = slideStep(me.rx, me.ry, (me.dirX / dl) * 100 * dt, (me.dirY / dl) * 100 * dt);
    if (Math.hypot(predX - me.x, predY - me.y) < 35) {
      me.rx = predX;
      me.ry = predY;
    }
  }
  const selfLerp = Math.min(1, dt * 14);
  me.rx += (me.x - me.rx) * selfLerp;
  me.ry += (me.y - me.ry) * selfLerp;

  // Smooth snapshot-buffered interpolation for all other players (1.6..4.6 ticks behind)
  for (const e of ents.values()) {
    sampleEntityInterp(e, renderTick, dt);
  }
  // Smooth shared Boss hover interpolation
  const bLerp = Math.min(1, dt * 8);
  boss.rx += (boss.x - boss.rx) * bLerp;
  boss.ry += (boss.y - boss.ry) * bLerp;

  updateCombatAndHazards(dt, now);

  const cdPct = Math.max(0, Math.min(100, ((now - lastRadarAt) / 1030) * 100));
  const radarW = cdPct >= 100 ? '0%' : `${Math.round(100 - cdPct)}%`;
  if (radarW !== prevRadarCdStr) { prevRadarCdStr = radarW; $('#cd-bar').style.width = radarW; }
  const trapW = (prof.trap > 0 && now < trapReadyAt) ? `${Math.round(Math.max(0, ((trapReadyAt - now) / trapTotalCd) * 100))}%` : '0%';
  if (trapW !== prevTrapCdStr) { prevTrapCdStr = trapW; $('#trap-cd-bar').style.width = trapW; }

  const sxOff = shakeMag > 0.1 ? (Math.random() - 0.5) * shakeMag * 2 : 0;
  const syOff = shakeMag > 0.1 ? (Math.random() - 0.5) * shakeMag * 2 : 0;
  shakeMag *= Math.pow(0.04, dt);

  const cam = scene.begin(me.rx + sxOff / ZOOM, me.ry + syOff / ZOOM, t);
  beams.length = 0;

  // ---- Ground effects (under every sprite)
  const rifts = getAllRifts();
  for (const rf of rifts) if (onScreen(rf.x, rf.y, rf.r + 40)) drawRiftGround(rf, t);
  for (const tr of traps) drawTrapGround(tr, t);
  for (const h of hazards) {
    scene.area(h.x, h.y, h.r * Math.min(1, h.age / h.telegraph), h.color, h.triggered ? 0.5 : 0.2);
    scene.ring(h.x, h.y, h.r, h.color, 1, h.triggered ? 4 : 2);
  }
  for (const rr of radarRings) scene.ring(rr.x, rr.y, rr.r, '#7ef0ff', rr.alpha, 3);

  // ---- Depth-sorted world
  const seenGhosts = ghosts.filter((g) => onScreen(g.x, g.y));
  scene.scenery([{ x: me.rx, y: me.ry }, ...seenGhosts], rifts, (lm) => isChestOpened(lm.chestIdx), (lm) => lm.layer > 0 && me.layer < lm.layer);
  const nearBoss = onScreen(BOSS_HOME.x, BOSS_HOME.y, 320);
  if (nearBoss) queueWorldBoss(t);
  for (const g of seenGhosts) queueGhost(g, t, now);
  const seenPlayers = [...ents.values()].filter((e) => onScreen(e.rx, e.ry));
  for (const e of seenPlayers) queuePlayer(e, e.rx, e.ry, e.flags, false, t, now);
  if (joined) queuePlayer(me, me.rx, me.ry, me.flags, true, t, now);
  scene.flush();

  // ---- Effects above the sprites
  for (const b of beams) { scene.beam(...b); if (b[5]) scene.glow('cyan', b[2], b[3], 0.32, 0.6); }
  for (const b of bolts) {
    const l = Math.hypot(b.vx, b.vy) || 1;
    for (let i = 5; i > 0; i--) scene.disc(b.x - (b.vx / l) * i * 4, b.y - (b.vy / l) * i * 4, b.r * (1 - i * 0.15), '#ff2442', 0.45 - i * 0.06);
    scene.disc(b.x, b.y, b.r + 2.6, '#1a0812');
    scene.disc(b.x, b.y, b.r + 1, '#ff3b52');
    scene.disc(b.x, b.y, b.r * 0.5, '#fff3f5');
  }
  for (const pd of plasmaDrops) {
    scene.shadow(pd.x, pd.y + 2, pd.r * Math.max(0.4, 1 - pd.z / 75), 0.4);
    const oy = pd.y - pd.z * 0.55;
    scene.glow('green', pd.x, oy, pd.r / 16, 0.8);
    scene.disc(pd.x, oy, pd.r, '#1fb574');
    scene.disc(pd.x, oy, pd.r * 0.7, '#4dffa4');
    scene.disc(pd.x - pd.r * 0.25, oy - pd.r * 0.3, pd.r * 0.28, '#eafff4');
  }
  for (const sp of bankSpirits) {
    if (sp.delay > 0) continue;
    const y = sp.y + Math.sin(t * 14 + sp.phase) * 1.4, r = sp.r;
    scene.glow('green', sp.x, y, r / 14, 0.7);
    scene.disc(sp.x, y + r * 0.5, r * 0.8, '#1fb574');
    scene.disc(sp.x, y, r, '#8dffc8');
    scene.disc(sp.x - r * 0.35, y - r * 0.1, 0.6, '#10101f');
    scene.disc(sp.x + r * 0.35, y - r * 0.1, 0.6, '#10101f');
  }
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    const age = (now - p.born) / p.dur;
    if (age >= 1) { particles.splice(i, 1); continue; }
    p.x += p.vx * dt; p.y += p.vy * dt;
    p.vx *= 0.94; p.vy *= 0.94;
    scene.disc(p.x, p.y, p.r * (1 - age * 0.5) * 0.7, p.color, 1 - age);
  }
  scene.present(ctx, CW, CH);

  // ---- Crisp full-resolution text and gauges
  ctx.save();
  ctx.translate(CW / 2, CH / 2);
  ctx.scale(ZOOM, ZOOM);
  ctx.translate(-cam.x, -cam.y);
  for (const lm of LANDMARKS) if (onScreen(lm.x, lm.y, 130)) labelLandmark(lm);
  for (const sz of SAFE_ZONES) if (onScreen(sz.x, sz.y, 130)) labelSafeZone(sz);
  rifts.forEach((rf, i) => {
    if (!onScreen(rf.x, rf.y, 120)) return;
    label(`Hell-Rift ${i + 1}`, rf.x, rf.y - 62, 15, '#efd2ff', { font: SIGN_FONT, weight: 400 });
    label(`3× ectoplasm, closes in ${fmtTimeLeft(rf.expiresTick - me.tick)}`, rf.x, rf.y + 66, 10, '#e2b8ff');
  });
  if (nearBoss) labelWorldBoss(now);
  for (const g of seenGhosts) labelGhost(g, now);
  for (const e of seenPlayers) labelPlayer(e, e.rx, e.ry, e.name, false, t, e.chatUntil > now ? e.chat : '', now);
  if (joined) labelPlayer(me, me.rx, me.ry, me.name, true, t, me.chatUntil > now ? me.chat : '', now);
  for (let i = popups.length - 1; i >= 0; i--) {
    const pop = popups[i];
    const age = (now - pop.born) / pop.dur;
    if (age >= 1) { popups.splice(i, 1); continue; }
    ctx.globalAlpha = Math.min(1, (1 - age) * 1.6);
    label(pop.text, pop.x, pop.y - 26 - age * 28, 11, pop.color, { weight: 700 });
    ctx.globalAlpha = 1;
  }
  ctx.restore();

  // BIG Compass Arrow toward the closest Giant Rift + [F] Radar Directional Arrow + Safe Zone arrow
  if (joined) {
    drawBossHudBar(now);
    const nr = nearestRift(me.rx, me.ry);
    const left = fmtTimeLeft(nr.rift.expiresTick - me.tick);
    drawCompassArrow(nr.rift.x, nr.rift.y, '#d284ff', `Rift ${nr.idx + 1}`, 1.5, `closes in ${left}`);
    if (radarTarget && now < radarTarget.until) {
      const rSub = radarTarget.hasChest ? `chest +${fmtNum(radarTarget.reward)} P` : radarTarget.name;
      drawCompassArrow(radarTarget.x, radarTarget.y, '#3ee8ff', 'Radar', 1.35, rSub);
    }
    if (prof.plasma >= prof.cap || prof.hp <= 1) {
      const ns = nearestSafeZone(me.rx, me.ry);
      drawCompassArrow(ns.zone.x, ns.zone.y, '#ffd452', prof.hp <= 1 ? 'Heal' : 'Bank', 1.1);
    }
    // Throttle minimap redraws to 10 Hz (every 100ms)
    if (now - lastMinimapAt >= 100) {
      lastMinimapAt = now;
      drawMinimap();
    }
  }
}

requestAnimationFrame(loop);
