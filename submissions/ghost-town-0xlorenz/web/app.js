// Ghost Town — Haunted Frontier MMO Client
// South-to-North progression (no swamps), Safe Zones (no portals), buy upgrades anywhere,
// plasma drop & coin vacuum visual flair, dangerous Banshees, giant Rifts & Beam Distance upgrade.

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
  5: 'Tank FULL! Bank in any Safe Zone for +20% bonus!',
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
  [[1850, 8950], [2250, 7200], [3150, 5650]],
  [[4150, 8820], [3850, 7150], [3150, 5650]],
  [[6350, 8980], [6520, 7100], [7050, 5450]],
  [[8350, 8750], [7950, 6950], [7050, 5450]],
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

// 7 Distinct Icon-Driven Upgrades (buyable ANYWHERE!)
const UPGRADES = [
  {
    id: 0, icon: '⚡', name: 'Proton Stream',
    shortVals: ['Base', 'Banshees', 'Revenants', 'Lords', '+80% Spd', 'MAX Spd'],
    vals: ['Base speed • Wisps/Shades', '+22% spd • +Banshees', '+44% spd • +Revenants', '+66% spd • +Lords', '+88% capture speed', '+110% MAX speed'],
    desc: 'Pulls ghosts faster and unlocks stronger tiers (Lv1 Banshee, Lv2 Revenant, Lv3 Abyssal Lord).',
    costs: [80, 280, 900, 2800, 8000],
  },
  {
    id: 1, icon: '📡', name: 'Beam Distance',
    shortVals: ['100m', '130m', '160m', '195m', '235m', '280m'],
    vals: ['100m reach', '130m reach', '160m reach', '195m reach', '235m reach', '280m MAX reach'],
    desc: 'Extends Proton Tether distance so you can wrangle dangerous Banshees, Revenants, and Lords from safer range.',
    costs: [60, 210, 680, 2100, 5800],
  },
  {
    id: 2, icon: '❄️', name: 'Cryo-Cooler',
    shortVals: ['Base', '-18%', '-32%', '-45%', '-56%', '-66%'],
    vals: ['Base heat', '-18% heat', '-32% heat', '-45% heat', '-56% heat', '-66% heat'],
    desc: 'Slows Proton Pack heat buildup and cools faster so you can chain-capture without overheating.',
    costs: [60, 220, 700, 2200, 6000],
  },
  {
    id: 3, icon: '🧪', name: 'Ecto Tank',
    shortVals: ['300p', '800p', '2k', '5k', '12k', '30k'],
    vals: ['300 plasma', '800 plasma', '2,000 plasma', '5,000 plasma', '12,000 plasma', '30,000 plasma'],
    desc: 'Increases carry capacity. Banking at 100% full in a Safe Zone gives a +20% Vault Plasma Bonus!',
    costs: [80, 240, 700, 2000, 5500],
  },
  {
    id: 4, icon: '🛡️', name: 'Ecto-Armor',
    shortVals: ['3 ♥', '4 ♥', '5 ♥', '6 ♥', '7 ♥', '8 ♥'],
    vals: ['3 Lives', '4 Lives', '5 Lives', '6 Lives', '7 Lives', '8 Lives'],
    desc: 'Adds extra Shield Lives (up to 8) and longer invulnerability after taking a hit. Dying respawns you at a Safe Zone with 0 plasma.',
    costs: [75, 260, 800, 2400, 6500],
  },
  {
    id: 5, icon: '🪤', name: 'Electro-Trap',
    shortVals: ['Locked', '12s CD', '9s CD', '6s CD'],
    vals: ['Locked', '12s CD • 85m', '9s CD • 115m', '6s CD • 145m'],
    desc: 'Press [Space] to drop a shock snare that stuns & pulls nearby ghosts, doubles capture speed, and grants +25% bonus plasma.',
    costs: [120, 600, 2200],
  },
  {
    id: 6, icon: '🧥', name: 'Crypt Cloak',
    shortVals: ['Locked', 'Owned'],
    vals: ['Locked', 'Catacombs Open'],
    desc: 'Unlocks Layer 1: Northern Cursed Catacombs (+100% plasma, Revenants & Abyssal Lords). Stand on a Crypt Gate and press [Q].',
    costs: [1500],
    layerBit: 2,
  },
  {
    id: 7, icon: '❤️‍🩹', name: 'Life Regen',
    shortVals: ['Off', '1 / 20s', '1 / 10s', '1 / 5s'],
    vals: ['Off', '+1 ♥ every 20s', '+1 ♥ every 10s', '+1 ♥ every 5s'],
    desc: 'Endgame vitality core that automatically regenerates 1 lost Shield Life anywhere on the map (Lv1: 20s, Lv2: 10s, Lv3: 5s).',
    costs: [10000, 20000, 30000],
  },
];

const SAFE_ZONE_R = 180;
const WORLD_SIZE = 10000;
const TERRAIN_GRID = 400;
const TERRAIN_CELL = 25;
const DIR8 = [
  [1, 0], [0.707, 0.707], [0, 1], [-0.707, 0.707],
  [-1, 0], [-0.707, -0.707], [0, -1], [0.707, -0.707],
];

// Custom handcrafted South -> North towns, cemeteries, mines, canyons, ruins & campfires
const TOWN_BUILDINGS = [];
const LANDMARKS = [];
const LANTERNS = [];
const CAMPFIRES = [];

(function buildFrontierWorld() {
  const townSpecs = [
    // 0: Willow Creek (SW starter town)
    {
      idx: 0,
      buildings: [
        [-242, -98, 86, 46, 'SAWMILL', '#3a2a20'],
        [156, -124, 72, 44, 'STORE', '#32262c'],
        [-210, 118, 76, 44, 'CHAPEL', '#262538'],
        [168,  102, 54, 52, 'WATER TWR', '#2a303c'],
      ],
      fires: [[-110, 68], [116, -42]],
      cemetery: [40, -370, 'Willow Creek Cemetery'],
    },
    // 1: Deadman's Haven (Main South starter town)
    {
      idx: 1,
      buildings: [
        [-248, -110, 88, 48, 'SALOON', '#3b242c'],
        [152,  -132, 78, 44, 'BANK', '#2d2838'],
        [-252,   96, 70, 42, 'SHERIFF', '#322b26'],
        [166,    88, 82, 46, 'UNDERTAKER', '#242230'],
        [-50,  -244, 96, 40, 'CLOCKTOWER', '#37282b'],
      ],
      fires: [[-126, 76], [130, -56]],
      cemetery: [-260, -390, 'Boot Hill Cemetery'],
    },
    // 2: Redrock Crossing (SE-mid starter town)
    {
      idx: 2,
      buildings: [
        [-246, -92, 92, 46, 'RAIL DEPOT', '#3b2424'],
        [160, -126, 76, 44, 'CANTINA', '#442b24'],
        [158,  104, 74, 44, 'SHERIFF', '#332724'],
      ],
      fires: [[108, -32], [-118, 86]],
      cemetery: [190, -380, 'Redrock Graveyard'],
    },
    // 3: Dusty Outpost (SE starter town)
    {
      idx: 3,
      buildings: [
        [-234, -138, 80, 46, 'ASSAY OFF.', '#422823'],
        [166,   -62, 82, 46, 'SMELTER', '#3a2222'],
        [-226,  106, 74, 44, 'STABLES', '#382a20'],
      ],
      fires: [[-105, -75], [115, 88]],
      cemetery: [-150, -390, 'Dry Gulch Graves'],
    },
    // 4: Lantern Camp (Mid-West forward Safe Camp)
    {
      idx: 4,
      buildings: [
        [-222, -96, 72, 42, 'OUTPOST', '#34272a'],
        [156,  -88, 66, 42, 'BUNKER', '#2b2d3c'],
      ],
      fires: [[-95, 54], [98, -44]],
      cemetery: null,
    },
    // 5: Iron Rail Camp (Mid-East forward Safe Camp)
    {
      idx: 5,
      buildings: [
        [-228, -94, 84, 42, 'RAIL SHED', '#342428'],
        [158,   86, 68, 42, 'SIGNAL TWR', '#2c2b3a'],
      ],
      fires: [[92, -60], [-104, 62]],
      cemetery: null,
    },
    // 6: Frostwatch Shelter (Northern forward Safe Shelter)
    {
      idx: 6,
      buildings: [
        [-224, -104, 78, 44, 'WATCHHOUSE', '#24293d'],
        [152,  -100, 72, 44, 'ARMORY', '#2d2438'],
      ],
      fires: [[-92, 62], [96, 58]],
      cemetery: null,
    },
  ];

  for (const ts of townSpecs) {
    const p = SAFE_ZONES[ts.idx];
    for (const [ox, oy, w, h, label, roof] of ts.buildings) {
      TOWN_BUILDINGS.push({ x: p.x + ox, y: p.y + oy, w, h, label, roof, seed: ts.idx * 47 + ox });
    }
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
let lastGhostPopAt = 0;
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
    mc.width = 204; mc.height = 204;
    const m = mc.getContext('2d');
    // Subtle South -> North difficulty gradient on minimap!
    const grad = m.createLinearGradient(0, 0, 0, 204);
    grad.addColorStop(0.0, '#1f0d18');  // Abyssal North
    grad.addColorStop(0.32, '#17101f'); // Shadowlands
    grad.addColorStop(0.65, '#12121d'); // Central Wilds
    grad.addColorStop(1.0, '#0e1718');  // Southern Safe Frontier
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
        } else if (mask === 0) {
          m.fillStyle = 'rgba(175, 145, 135, 0.55)';
          m.fillRect(c * sc, r * sc, sc * 2.2, sc * 2.2);
        }
      }
    }
    // Bake static roads, railroad, landmarks & Safe Zones ONCE onto minimap canvas!
    const msx = (x) => (x / WORLD_SIZE) * 204;
    const msy = (y) => (y / WORLD_SIZE) * 204;
    m.strokeStyle = 'rgba(215, 165, 115, 0.24)';
    m.lineWidth = 1.2;
    for (const [p0, pc, p1] of DIRT_ROADS) {
      m.beginPath();
      m.moveTo(msx(p0[0]), msy(p0[1]));
      m.quadraticCurveTo(msx(pc[0]), msy(pc[1]), msx(p1[0]), msy(p1[1]));
      m.stroke();
    }
    m.strokeStyle = 'rgba(180, 195, 225, 0.24)';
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
loadTerrain();

function terrainMaskAt(x, y) {
  if (!terrainCells) return 1;
  const c = Math.max(0, Math.min(TERRAIN_GRID - 1, Math.floor(x / TERRAIN_CELL)));
  const r = Math.max(0, Math.min(TERRAIN_GRID - 1, Math.floor(y / TERRAIN_CELL)));
  return terrainCells[r * TERRAIN_GRID + c];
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
const HAUNT_SLOTS = []; // Persistent world spawn slots: { x, y, r, tier, layer, kind, ghost, respawnAt }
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
        kind: lm.kind, ghost: null, respawnAt: 0,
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

  const placedCenters = [];
  for (const b of bands) {
    let made = 0, tries = 0;
    while (made < b.clusters && tries < 400) {
      tries++;
      const cx = 480 + rnd() * (WORLD_SIZE - 960);
      const cy = b.yMin + rnd() * (b.yMax - b.yMin);
      if (nearestSafeZone(cx, cy).dist < SAFE_ZONE_R + 180) continue;
      if (Math.hypot(cx - BOSS_HOME.x, cy - BOSS_HOME.y) < 480) continue;
      // Keep clusters nicely spaced from each other & from landmarks
      let tooClose = false;
      for (const lm of LANDMARKS) if (Math.hypot(cx - lm.x, cy - lm.y) < lm.r + 170) { tooClose = true; break; }
      if (!tooClose) {
        for (const pc of placedCenters) if (Math.hypot(cx - pc[0], cy - pc[1]) < 460) { tooClose = true; break; }
      }
      if (tooClose) continue;

      placedCenters.push([cx, cy]);
      made++;
      const homeR = 145 + rnd() * 55;
      for (let i = 0; i < b.tiers.length; i++) {
        const a = rnd() * Math.PI * 2;
        const rad = 25 + rnd() * (homeR * 0.75);
        HAUNT_SLOTS.push({
          hauntIdx: HAUNT_SLOTS.length,
          x: cx + Math.cos(a) * rad,
          y: cy + Math.sin(a) * rad,
          homeX: cx, homeY: cy, homeR,
          tier: b.tiers[i], layer: 0,
          kind: 'haunt', ghost: null, respawnAt: 0,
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
    sl.respawnAt = 0;
    const [gx, gy] = hauntPosAt(sl, me.tick || 0);
    const g = makeGhost(gx, gy, sl.tier, sl.homeX, sl.homeY, sl.homeR, sl.layer, sl, false);
    sl.ghost = g;
    ghosts.push(g);
  }
  syncRiftGhosts(false);
}

function syncRiftGhosts(materialize = true) {
  // Remove previous rift ghosts and rebuild slots anchored to the current 3 Giant Rifts
  for (let i = ghosts.length - 1; i >= 0; i--) {
    if (ghosts[i].slot && ghosts[i].slot.kind === 'rift') {
      if (tetheredGhost === ghosts[i]) tetheredGhost = null;
      ghosts.splice(i, 1);
    }
  }
  RIFT_SLOTS.length = 0;
  const rifts = getAllRifts();
  // Tiered vertical-band Rifts matching server world.valk 1-to-1:
  // 0 = South Rift (Wisps & Shades), 1 = Mid Rift (up to Revenant), 2 = North Rift (Banshee/Revenant/Abyssal Lord)
  const riftTierTables = [
    [0, 0, 0, 1, 1, 1, 1, 1],
    [1, 1, 2, 2, 2, 3, 3, 3],
    [2, 2, 3, 3, 3, 4, 4, 4],
  ];
  for (let ri = 0; ri < rifts.length; ri++) {
    const rf = rifts[ri];
    const riftTiers = riftTierTables[Math.min(ri, riftTierTables.length - 1)];
    for (let i = 0; i < riftTiers.length; i++) {
      const sl = {
        riftIdx: ri, riftSlot: i,
        x: rf.x, y: rf.y, homeX: rf.x, homeY: rf.y, homeR: rf.r - 20,
        tier: riftTiers[i], layer: 0, kind: 'rift', ghost: null, respawnAt: 0,
      };
      const [sx, sy] = hauntPosAt(sl, me.tick || 0);
      const g = makeGhost(sx, sy, sl.tier, sl.homeX, sl.homeY, sl.homeR, 0, sl, materialize);
      sl.ghost = g;
      RIFT_SLOTS.push(sl);
      ghosts.push(g);
    }
  }
}

function checkGhostRespawns(now) {
  if (!joined) return;
  for (const sl of HAUNT_SLOTS) {
    if (!sl.ghost && sl.respawnAt > 0 && now >= sl.respawnAt) {
      sl.respawnAt = 0;
      const [gx, gy] = hauntPosAt(sl, me.tick || 0);
      const g = makeGhost(gx, gy, sl.tier, sl.homeX, sl.homeY, sl.homeR, sl.layer, sl, true);
      sl.ghost = g;
      ghosts.push(g);
    }
  }
  for (const sl of RIFT_SLOTS) {
    if (!sl.ghost && sl.respawnAt > 0 && now >= sl.respawnAt) {
      sl.respawnAt = 0;
      const [gx, gy] = hauntPosAt(sl, me.tick || 0);
      const g = makeGhost(gx, gy, sl.tier, sl.homeX, sl.homeY, sl.homeR, 0, sl, true);
      sl.ghost = g;
      ghosts.push(g);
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
  if (now - lastGhostPopAt >= 300) {
    lastGhostPopAt = now;
    checkGhostRespawns(now);
  }

  // Update Electro-Traps (visual pull/stun; server tracks real trap position & bonus!)
  for (let i = traps.length - 1; i >= 0; i--) {
    const tr = traps[i];
    tr.life -= dt;
    if (tr.life <= 0) { traps.splice(i, 1); continue; }
    for (const g of ghosts) {
      if (Math.hypot(g.x - tr.x, g.y - tr.y) <= tr.r) {
        g.stunUntil = Math.max(g.stunUntil, now + 600);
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
          if (g.layer !== me.layer || g.spawnAnim < 0.7) continue;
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
        } else if (prof.plasma >= prof.cap) {
          if (Math.random() < dt * 1.5) showToast('Tank FULL! Bank in a Safe Zone for +20% bonus!');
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
  const simTick = (me.tick || 0) + Math.min(1, Math.max(0, (now - lastTickAt) / 50));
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
    if (joined) syncRiftGhosts(hadRifts);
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
      bolts.push({ x, y, vx: p0, vy: p1, color: '#ff2442', r: Math.max(5.5, colId), life: 2.4 });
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
    prof.regen = r.p < r.end ? r.u8() : 0;

    if (reason === 1 && delta > 0) {
      const now = performance.now();
      tankMeterShowUntil = now + 2000;
      const capG = tetheredGhost || serverTetherGhost;
      if (capG) {
        const spec = GHOST_TYPES[capG.tier];
        sfxCapture(capG.tier);
        spawnParticles(capG.x, capG.y, spec.color, 18 + capG.tier * 6, 110);
        spawnPlasmaDropFlair(capG.x, capG.y, capG.tier);
        shakeMag = Math.max(shakeMag, 2.5 + capG.tier * 1.2);
        if (capG.slot) {
          capG.slot.ghost = null;
          capG.slot.respawnAt = now + (capG.slot.kind === 'rift' ? 8500 : 14000);
        }
        const gi = ghosts.indexOf(capG);
        if (gi >= 0) ghosts.splice(gi, 1);
      }
      tetheredGhost = null;
      serverTetherGhost = null;
      addPopup(me.rx, me.ry - 22, `+${fmtNum(delta)}`, '#39ff9c');
    } else if (reason === 13) {
      const hasAny = prof.cash > 0 || prof.plasma > 0 || prof.stream > 0 || prof.reach > 0 || prof.cooler > 0 || prof.tank > 0 || prof.armor > 0 || prof.trap > 0 || prof.regen > 0 || prof.chests !== 0 || (prof.layers & 2) !== 0;
      if (hasAny) showToast('Progress restored!');
    } else if (reason === 12) {
      sfxChest();
      spawnParticles(me.rx, me.ry, '#ffd452', 36, 150);
      spawnParticles(me.rx, me.ry, '#ff3b5c', 20, 120);
      addPopup(me.rx, me.ry - 34, `👑 CROWN EARNED! +${fmtNum(delta)} P`, '#ffd452');
      showToast(`👑 THE PHANTOM EMPEROR DEFEATED! You earned the Sovereign Crown + ${fmtNum(delta)} Vault Plasma!`);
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
      ? `⚡ ${name} captured an ABYSSAL LORD!`
      : kind === 3
        ? `👑 ${name} slew THE PHANTOM EMPEROR! (${extra} Crown${extra === 1 ? '' : 's'} awarded)`
        : kind === 4
          ? `👑 THE PHANTOM EMPEROR has awakened at the Northern Citadel!`
          : `🔥 ${name} maxed ${UPGRADES[extra]?.name || 'gear'}!`;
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
      <span class="r-left"><span class="r-dot"></span>${rname} • ${inside ? 'INSIDE!' : `${Math.round(d)}m ${dir}`}</span>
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
    trapLbl.textContent = '🪤 LOCKED';
  } else {
    trapBtn.disabled = now < trapReadyAt;
    trapLbl.textContent = now < trapReadyAt ? `🪤 ${Math.ceil((trapReadyAt - now) / 1000)}s` : '🪤 TRAP';
  }

  // South-to-North Progression Zone Pill
  const zp = $('#zone-pill');
  if (inSafe) {
    zp.textContent = `SAFE ZONE • ${ns.zone.name.toUpperCase()}`;
    zp.className = 'zone-pill sanctuary';
  } else if (me.layer === 1) {
    zp.textContent = 'NORTH CATACOMB • +100% • BOSSES';
    zp.className = 'zone-pill catacomb';
  } else if (me.y <= 1800) {
    zp.textContent = 'ABYSSAL NORTH • LORDS & REVENANTS';
    zp.className = 'zone-pill badlands';
  } else if (me.y <= 3500) {
    zp.textContent = 'SHADOWLANDS • REVENANTS & BANSHEES';
    zp.className = 'zone-pill catacomb';
  } else if (me.y <= 5600) {
    zp.textContent = 'CENTRAL WILDS • BANSHEES (DANGER!)';
    zp.className = 'zone-pill swamp';
  } else if (me.y <= 7600) {
    zp.textContent = 'MID-SOUTH FRONTIER • SHADES';
    zp.className = 'zone-pill midwilds';
  } else {
    zp.textContent = 'SOUTH OUTSKIRTS • WISPS (HEAD NORTH ↑)';
    zp.className = 'zone-pill outskirts';
  }

  const mask = terrainMaskAt(me.x, me.y);
  const btnL = $('#btn-layer');
  const lblL = $('#layer-btn-label');
  if ((mask & 3) === 3) {
    btnL.classList.remove('hidden');
    lblL.textContent = me.layer === 1 ? 'EXIT CRYPT' : 'ENTER CRYPT';
  } else {
    btnL.classList.add('hidden');
  }
}

const tooltipEl = $('#forge-tooltip');
function showForgeTooltip(u, lv, anchorEl) {
  const maxed = lv >= u.costs.length;
  const prog = maxed ? `MAX (${u.vals[lv]})` : `${u.vals[lv]} → ${u.vals[lv + 1]}`;
  tooltipEl.innerHTML = `
    <div class="tt-title">${u.icon} ${u.name} (Lv ${lv}/${u.costs.length})</div>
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
          <span class="info-icon" aria-label="Info">i</span>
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
$('#mute-btn').onclick = () => { muted = !muted; $('#mute-btn').textContent = muted ? '🔇' : '🔊'; };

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

function drawBuilding(b, t) {
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.48)';
  ctx.fillRect(b.x + 5, b.y + 6, b.w, b.h);
  ctx.fillStyle = '#241b1e';
  ctx.fillRect(b.x - 3, b.y + b.h - 4, b.w + 6, 8);
  ctx.fillStyle = '#211921';
  ctx.fillRect(b.x, b.y, b.w, b.h);
  ctx.fillStyle = b.roof || '#33252d';
  ctx.fillRect(b.x + 3, b.y + 3, b.w - 6, b.h - 6);
  ctx.strokeStyle = 'rgba(0,0,0,0.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(b.x + 3, b.y + b.h / 2);
  ctx.lineTo(b.x + b.w - 3, b.y + b.h / 2);
  ctx.stroke();
  ctx.strokeStyle = '#5c4445';
  ctx.strokeRect(b.x, b.y, b.w, b.h);

  const glow = 0.5 + 0.3 * Math.sin(t * 3.5 + b.seed);
  ctx.fillStyle = `rgba(255, 195, 95, ${glow * 0.7})`;
  ctx.fillRect(b.x + 11, b.y + b.h - 4, 10, 4);
  ctx.fillRect(b.x + b.w - 21, b.y + b.h - 4, 10, 4);

  ctx.font = '800 7px Inter, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(242, 212, 185, 0.8)';
  ctx.fillText(b.label, b.x + b.w / 2, b.y + b.h / 2 + 2.5);
  ctx.restore();
}

function drawLandmark(lm) {
  ctx.save();
  ctx.translate(lm.x, lm.y);
  if (lm.kind === 'graveyard') {
    ctx.fillStyle = 'rgba(65, 145, 130, 0.08)';
    ctx.beginPath(); ctx.arc(0, 0, lm.r, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(65, 145, 130, 0.09)';
    ctx.beginPath(); ctx.arc(0, 0, lm.r * 0.55, 0, Math.PI * 2); ctx.fill();

    ctx.strokeStyle = 'rgba(135, 160, 180, 0.34)';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(-lm.r * 0.62, -lm.r * 0.52, lm.r * 1.24, lm.r * 1.04);
    ctx.setLineDash([]);

    ctx.fillStyle = '#3b4052';
    ctx.fillRect(-16, -54, 32, 22);
    ctx.strokeStyle = '#6c748c';
    ctx.strokeRect(-16, -54, 32, 22);
    ctx.fillStyle = '#5e667a';
    for (let r = -1; r <= 2; r++) {
      for (let c = -3; c <= 3; c++) {
        if ((r + c) % 2 !== 0) continue;
        const gx = c * 26 + ((r * 7) % 5), gy = r * 24;
        ctx.fillRect(gx - 5, gy - 7, 10, 13);
      }
    }
  } else if (lm.kind === 'mine') {
    ctx.fillStyle = 'rgba(75, 130, 215, 0.09)';
    ctx.beginPath(); ctx.arc(0, 0, lm.r * 0.85, 0, Math.PI * 2); ctx.fill();

    ctx.strokeStyle = '#745e4d';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-72, -6); ctx.lineTo(72, -6);
    ctx.moveTo(-72, 6); ctx.lineTo(72, 6);
    for (let tx = -64; tx <= 64; tx += 14) {
      ctx.moveTo(tx, -9); ctx.lineTo(tx, 9);
    }
    ctx.stroke();
    ctx.fillStyle = '#120f1a';
    ctx.strokeStyle = '#82644e';
    ctx.beginPath(); ctx.arc(0, 0, 23, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  } else if (lm.kind === 'ruin') {
    ctx.fillStyle = 'rgba(175, 75, 110, 0.09)';
    ctx.beginPath(); ctx.arc(0, 0, lm.r * 0.85, 0, Math.PI * 2); ctx.fill();

    ctx.fillStyle = '#363144';
    ctx.strokeStyle = '#605875';
    ctx.lineWidth = 1.4;
    for (const [rx, ry, rw, rh] of [[-52, -38, 42, 10], [18, -32, 10, 44], [-40, 28, 56, 10]]) {
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeRect(rx, ry, rw, rh);
    }
  }

  // Landmark Haunted Treasure Chest (puts Vault Plasma straight into your Safe Bank!)
  const opened = isChestOpened(lm.chestIdx);
  const wrongLayer = lm.layer > 0 && me.layer < lm.layer;
  ctx.save();
  if (wrongLayer) ctx.globalAlpha = 0.32;
  if (!opened) {
    // Soft golden-green chest aura
    ctx.fillStyle = 'rgba(255, 212, 82, 0.18)';
    ctx.beginPath(); ctx.arc(0, 0, 18, 0, Math.PI * 2); ctx.fill();
    // Closed treasure chest body & golden latch
    ctx.fillStyle = '#4f301b';
    ctx.strokeStyle = '#ffd452';
    ctx.lineWidth = 1.6;
    ctx.fillRect(-10, -7, 20, 14);
    ctx.strokeRect(-10, -7, 20, 14);
    ctx.fillStyle = '#6c4223';
    ctx.fillRect(-10, -7, 20, 5);
    ctx.fillStyle = '#39ff9c';
    ctx.fillRect(-2.5, -2.5, 5, 5);
    // Prompt when player approaches
    const dPlayer = Math.hypot(lm.x - me.rx, lm.y - me.ry);
    ctx.font = '800 7px Inter, sans-serif';
    ctx.textAlign = 'center';
    if (wrongLayer) {
      ctx.fillStyle = '#d59bff';
      ctx.fillText(`CHEST (+${fmtNum(lm.chestReward)} P) • CRYPT [Q]`, 0, 18);
    } else if (dPlayer <= 105) {
      ctx.fillStyle = '#ffd452';
      ctx.fillText(`[E] OPEN CHEST (+${fmtNum(lm.chestReward)} P)`, 0, 18);
    } else {
      ctx.fillStyle = 'rgba(255, 224, 130, 0.85)';
      ctx.fillText(`CHEST +${fmtNum(lm.chestReward)} P`, 0, 18);
    }
  } else {
    // Opened / looted chest (dark & empty)
    ctx.fillStyle = '#251a14';
    ctx.strokeStyle = 'rgba(130, 110, 95, 0.5)';
    ctx.lineWidth = 1.1;
    ctx.fillRect(-9, -4, 18, 10);
    ctx.strokeRect(-9, -4, 18, 10);
    ctx.fillStyle = '#140e0b';
    ctx.fillRect(-9, -9, 18, 5);
  }
  ctx.restore();

  ctx.font = '700 8px Inter, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = lm.kind === 'catacomb' ? 'rgba(225,180,255,0.72)' : 'rgba(205,220,235,0.62)';
  ctx.fillText(lm.name.toUpperCase(), 0, -lm.r * 0.64 - 6);
  ctx.restore();
}

// Cozy Safe Zone Sanctuary (no radial gradients!)
function drawSafeZone(x, y, name, t) {
  ctx.save();
  ctx.translate(x, y);

  ctx.fillStyle = 'rgba(255, 200, 115, 0.06)';
  ctx.beginPath(); ctx.arc(0, 0, SAFE_ZONE_R, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = 'rgba(255, 205, 120, 0.06)';
  ctx.beginPath(); ctx.arc(0, 0, SAFE_ZONE_R * 0.55, 0, Math.PI * 2); ctx.fill();

  ctx.beginPath();
  ctx.arc(0, 0, SAFE_ZONE_R, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(255, 205, 120, 0.36)';
  ctx.lineWidth = 2;
  ctx.setLineDash([10, 7]);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.fillStyle = 'rgba(42, 38, 48, 0.65)';
  ctx.strokeStyle = 'rgba(130, 120, 145, 0.35)';
  ctx.lineWidth = 1.4;
  ctx.beginPath(); ctx.arc(0, 0, 36, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

  const pulse = 0.85 + 0.15 * Math.sin(t * 4);
  ctx.fillStyle = 'rgba(57, 255, 156, 0.16)';
  ctx.beginPath(); ctx.arc(0, 0, 26 * pulse, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = 'rgba(255, 232, 130, 0.28)';
  ctx.beginPath(); ctx.arc(0, 0, 17 * pulse, 0, Math.PI * 2); ctx.fill();

  ctx.fillStyle = '#2b2733';
  ctx.strokeStyle = '#d6a45c';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(0, 0, 13, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

  ctx.fillStyle = '#7dffba';
  ctx.beginPath(); ctx.arc(0, 0, 5.5 * pulse, 0, Math.PI * 2); ctx.fill();
  ctx.restore();

  ctx.font = '800 9.5px Inter, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffd9a0';
  ctx.fillText(name.toUpperCase(), x, y - 44);
  ctx.font = '700 7.5px Inter, sans-serif';
  ctx.fillStyle = 'rgba(165, 255, 205, 0.72)';
  ctx.fillText('SAFE ZONE • AUTO-BANK', x, y + 48);
}

// Giant Staggered Hell-Rift (fast nested glow rings, zero gradients!)
function drawGiantRift(x, y, name, t, zoneR, subLabel) {
  ctx.save();
  ctx.translate(x, y);

  ctx.fillStyle = 'rgba(155, 65, 240, 0.08)';
  ctx.beginPath(); ctx.arc(0, 0, zoneR, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = 'rgba(185, 107, 255, 0.11)';
  ctx.beginPath(); ctx.arc(0, 0, zoneR * 0.52, 0, Math.PI * 2); ctx.fill();

  ctx.beginPath();
  ctx.arc(0, 0, zoneR, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(200, 125, 255, 0.52)';
  ctx.lineWidth = 3.2;
  ctx.setLineDash([12, 8]);
  ctx.stroke();
  ctx.setLineDash([]);

  const coreR = 82;
  ctx.fillStyle = 'rgba(185, 107, 255, 0.22)';
  ctx.beginPath(); ctx.arc(0, 0, coreR * 1.25, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = 'rgba(235, 195, 255, 0.35)';
  ctx.beginPath(); ctx.arc(0, 0, coreR * 0.72, 0, Math.PI * 2); ctx.fill();

  ctx.rotate(t * -1.4);
  ctx.lineWidth = 3.0;
  for (let i = 0; i < 8; i++) {
    ctx.rotate(Math.PI / 4);
    ctx.beginPath();
    ctx.arc(coreR * 0.34, 0, coreR * 0.34, 0, Math.PI * 1.15);
    ctx.strokeStyle = i % 2 === 0 ? '#f3d1ff' : '#b96bff';
    ctx.stroke();
  }
  ctx.beginPath(); ctx.arc(0, 0, coreR * 0.34, 0, Math.PI * 2); ctx.fillStyle = '#090612'; ctx.fill();
  ctx.restore();

  ctx.font = '900 11px Inter, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = '#efd2ff';
  ctx.fillText(name.toUpperCase(), x, y - 92);
  ctx.font = '800 8.5px Inter, sans-serif';
  ctx.fillStyle = 'rgba(240, 210, 255, 0.9)';
  ctx.fillText(subLabel, x, y + 98);
}

function drawGhost(g, t, now) {
  const spec = GHOST_TYPES[g.tier];
  const bob = Math.sin(t * 4.5 + g.phase) * 3;
  const stunned = now < g.stunUntil;
  const wrongLayer = g.layer !== me.layer;
  const locked = prof.stream < spec.minStream;
  const isTeth = tetheredGhost === g;

  ctx.save();
  ctx.translate(g.x, g.y + bob);

  if (g.telegraph > 0 && !wrongLayer) {
    const ang = Math.atan2(me.ry - g.y, me.rx - g.x);
    ctx.strokeStyle = 'rgba(255, 36, 66, 0.95)';
    ctx.lineWidth = 3.0;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(ang) * 125, Math.sin(ang) * 125);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  const col = stunned ? '#ffe58f' : spec.color;
  const r = spec.r;
  const sa = g.spawnAnim !== undefined ? g.spawnAnim : 1;

  // Spectral rising mist ring when a captured ghost naturally respawns at its haunt!
  if (sa < 1) {
    ctx.strokeStyle = col;
    ctx.globalAlpha = (1 - sa) * 0.7;
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.ellipse(0, r * 0.65, r * (1.5 - sa * 0.5), r * 0.55, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.scale(0.4 + sa * 0.6, 0.35 + sa * 0.65);
    ctx.translate(0, (1 - sa) * 14);
  }

  // Fast soft aura halo (replaces expensive shadowBlur!)
  if (!wrongLayer) {
    ctx.globalAlpha = (isTeth ? 0.32 : 0.18) * sa;
    ctx.fillStyle = col;
    ctx.beginPath(); ctx.arc(0, 0, r * (isTeth ? 1.55 : 1.32), 0, Math.PI * 2); ctx.fill();
  }

  ctx.fillStyle = col;
  ctx.globalAlpha = (wrongLayer ? 0.25 : (locked ? 0.55 : 0.92)) * sa;
  ctx.beginPath();
  ctx.arc(0, -r * 0.2, r, Math.PI, 0);
  ctx.lineTo(r, r * 0.8);
  ctx.lineTo(r * 0.45, r * 0.45);
  ctx.lineTo(0, r * 0.9);
  ctx.lineTo(-r * 0.45, r * 0.45);
  ctx.lineTo(-r, r * 0.8);
  ctx.closePath();
  ctx.fill();

  if (g.tier >= 3) {
    ctx.beginPath();
    ctx.moveTo(-r * 0.65, -r * 0.85);
    ctx.lineTo(-r * 0.95, -r * 1.45);
    ctx.lineTo(-r * 0.25, -r * 1.05);
    ctx.moveTo(r * 0.65, -r * 0.85);
    ctx.lineTo(r * 0.95, -r * 1.45);
    ctx.lineTo(r * 0.25, -r * 1.05);
    ctx.fill();
  }

  ctx.fillStyle = g.tier >= 3 ? '#fff' : '#090a12';
  ctx.beginPath();
  ctx.arc(-r * 0.32, -r * 0.25, r * 0.2, 0, Math.PI * 2);
  ctx.arc(r * 0.32, -r * 0.25, r * 0.2, 0, Math.PI * 2);
  ctx.fill();

  ctx.globalAlpha = 1;
  if (g.progress > 0 || isTeth) {
    const bw = Math.max(26, r * 2.2);
    ctx.fillStyle = 'rgba(0,0,0,0.75)';
    ctx.fillRect(-bw / 2, -r - 12, bw, 4.5);
    ctx.fillStyle = '#39ff9c';
    ctx.fillRect(-bw / 2, -r - 12, bw * g.progress, 4.5);
  }

  ctx.font = '800 7px Inter, sans-serif';
  ctx.textAlign = 'center';
  if (wrongLayer) {
    ctx.globalAlpha = 0.65;
    ctx.fillStyle = '#d59bff';
    ctx.fillText('CRYPT [Q]', 0, r + 11);
  } else if (locked) {
    ctx.fillStyle = '#ff8a9e';
    ctx.fillText(`🔒 STREAM LV${spec.minStream}`, 0, r + 11);
  } else if (isTeth || g.tier >= 2) {
    ctx.fillStyle = spec.color;
    ctx.fillText(`${spec.name} • ${spec.plasma}p`, 0, r + 11);
  }
  ctx.restore();
}

// Diegetic On-Character HUD (Zero shadowBlur!)
function drawSelfVitals(now, t) {
  const isOver = now < overheatUntil;
  const hitPulse = now < hitFlashUntil ? 1.25 : 1.0;

  ctx.save();
  const maxH = prof.maxHp;
  const curH = prof.hp;
  const perRow = maxH > 5 ? Math.ceil(maxH / 2) : maxH;
  const spacing = 8.4;
  ctx.font = `900 ${Math.round(9.5 * hitPulse)}px Inter, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (let i = 0; i < maxH; i++) {
    const row = Math.floor(i / perRow);
    const col = i % perRow;
    const colsInRow = Math.min(perRow, maxH - row * perRow);
    const hx = (col - (colsInRow - 1) / 2) * spacing;
    const hy = -23 - row * 8.5;
    ctx.fillStyle = i < curH ? '#ff3b5c' : 'rgba(255, 255, 255, 0.22)';
    ctx.fillText('♥', hx, hy);
  }
  ctx.restore();

  const isFull = prof.cap > 0 && prof.plasma >= prof.cap;
  const meterRem = tankMeterShowUntil - now;
  if (isFull || meterRem > 0) {
    const alpha = isFull ? 1.0 : Math.min(1.0, meterRem / 500);
    const fillPct = prof.cap > 0 ? Math.min(1, prof.plasma / prof.cap) : 0;
    const mx = -30, my = -13, mw = 5, mh = 24;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = 'rgba(8, 12, 20, 0.88)';
    ctx.strokeStyle = isFull ? '#ffd452' : 'rgba(57, 255, 156, 0.72)';
    ctx.lineWidth = 1.1;
    ctx.fillRect(mx, my, mw, mh);
    ctx.strokeRect(mx, my, mw, mh);

    const fh = Math.max(0, (mh - 2) * fillPct);
    if (fh > 0.2) {
      ctx.fillStyle = isFull ? ((Math.floor(t * 8) % 2 === 0) ? '#ffd452' : '#ff7b3a') : '#39ff9c';
      ctx.fillRect(mx + 1, my + mh - 1 - fh, mw - 2, fh);
    }

    if (isFull) {
      ctx.font = '900 6px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#ffd452';
      ctx.fillText('FULL', mx + mw / 2, my + mh + 7);
    }
    ctx.restore();
  }

  if (heat > 1 || isOver) {
    const pct = isOver ? 1 : Math.min(1, heat / 100);
    const arcR = 20;
    const startA = Math.PI * 0.16;
    const endA = Math.PI * 0.84;
    const span = endA - startA;

    ctx.save();
    ctx.beginPath(); ctx.arc(0, 0, arcR, startA, endA);
    ctx.strokeStyle = 'rgba(8, 10, 18, 0.82)';
    ctx.lineWidth = 5.4; ctx.lineCap = 'round'; ctx.stroke();

    let hCol = '#3ee8ff';
    if (isOver) hCol = (Math.floor(t * 14) % 2 === 0) ? '#ff2a4b' : '#ffd452';
    else if (heat > 78) hCol = '#ff3b5c';
    else if (heat > 50) hCol = '#ffd452';

    ctx.beginPath(); ctx.arc(0, 0, arcR, startA, startA + span * pct);
    ctx.strokeStyle = hCol;
    ctx.lineWidth = 3.4; ctx.lineCap = 'round'; ctx.stroke();

    if (isOver) {
      const rem = Math.max(0.1, (overheatUntil - now) / 1000).toFixed(1);
      ctx.font = '900 7.5px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#ff526d';
      ctx.fillText(`OVERHEAT ${rem}s`, 0, arcR + 10);
    }
    ctx.restore();
  }
}

function drawCrownIcon(cx, cy, sc = 1.0) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(sc, sc);
  ctx.fillStyle = '#ffd452';
  ctx.strokeStyle = '#6b3e00';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(-7, 4);
  ctx.lineTo(-8, -4);
  ctx.lineTo(-3.2, -0.2);
  ctx.lineTo(0, -6.5);
  ctx.lineTo(3.2, -0.2);
  ctx.lineTo(8, -4);
  ctx.lineTo(7, 4);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#ff3b5c';
  ctx.beginPath(); ctx.arc(0, 1.1, 1.35, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#fff5cc';
  ctx.beginPath(); ctx.arc(0, -6.5, 1.1, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

function drawBossArena(t, now) {
  const { x, y, r } = BOSS_HOME;
  ctx.save();
  ctx.translate(x, y);
  // Dark obsidian floor aura
  ctx.fillStyle = 'rgba(34, 8, 20, 0.56)';
  ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = 'rgba(255, 59, 92, 0.08)';
  ctx.beginPath(); ctx.arc(0, 0, r * 0.62, 0, Math.PI * 2); ctx.fill();

  // Outer golden-crimson citadel ring
  ctx.strokeStyle = boss.alive ? 'rgba(255, 212, 82, 0.62)' : 'rgba(150, 140, 170, 0.35)';
  ctx.lineWidth = 3.2;
  ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.stroke();

  // Rotating arcane sigil ring
  ctx.save();
  ctx.rotate(t * 0.22);
  ctx.strokeStyle = boss.alive ? 'rgba(255, 59, 92, 0.42)' : 'rgba(130, 125, 150, 0.22)';
  ctx.lineWidth = 2;
  ctx.setLineDash([14, 10]);
  ctx.beginPath(); ctx.arc(0, 0, r * 0.78, 0, Math.PI * 2); ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();

  // Center altar + respawn status when defeated
  ctx.strokeStyle = 'rgba(255, 212, 82, 0.35)';
  ctx.lineWidth = 1.6;
  ctx.beginPath(); ctx.arc(0, 0, 44, 0, Math.PI * 2); ctx.stroke();
  if (!boss.alive) {
    const remSec = Math.max(0, Math.ceil((boss.respawnEndAt - now) / 1000));
    const m = Math.floor(remSec / 60), s = remSec % 60;
    ctx.font = '800 10px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffd452';
    ctx.fillText('CROWN CITADEL • BOSS DEFEATED', 0, -8);
    ctx.fillStyle = '#c8d2ec';
    ctx.fillText(`RESPAWNS IN ${m}:${s < 10 ? '0' : ''}${s}`, 0, 9);
  } else {
    ctx.font = '800 8.5px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(255, 212, 82, 0.72)';
    ctx.fillText('CROWN CITADEL', 0, r - 14);
  }
  ctx.restore();
}

function drawWorldBoss(t) {
  if (!boss.alive) return;
  const bob = Math.sin(t * 3.1) * 5;
  ctx.save();
  ctx.translate(boss.rx, boss.ry + bob);

  // Outer crimson-gold aura
  ctx.fillStyle = 'rgba(255, 42, 78, 0.16)';
  ctx.beginPath(); ctx.arc(0, 0, 56, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = 'rgba(255, 212, 82, 0.14)';
  ctx.beginPath(); ctx.arc(0, 0, 44, 0, Math.PI * 2); ctx.fill();

  // Rotating spectral crown halo
  ctx.save();
  ctx.rotate(-t * 1.15);
  ctx.strokeStyle = '#ffd452';
  ctx.lineWidth = 2.4;
  ctx.setLineDash([10, 7]);
  ctx.beginPath(); ctx.arc(0, 0, 42, 0, Math.PI * 2); ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();

  // Spectral monarch cloak & body
  const r = 34;
  ctx.fillStyle = '#240814';
  ctx.strokeStyle = '#ff3b5c';
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.arc(0, -4, r, Math.PI, 0);
  ctx.lineTo(r + 4, r * 0.85);
  ctx.lineTo(r * 0.55, r * 0.45);
  ctx.lineTo(r * 0.18, r * 0.98);
  ctx.lineTo(-r * 0.18, r * 0.52);
  ctx.lineTo(-r * 0.55, r * 0.92);
  ctx.lineTo(-r - 4, r * 0.85);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Inner fiery core
  ctx.fillStyle = '#ff2442';
  ctx.beginPath(); ctx.arc(0, -4, 21, 0, Math.PI * 2); ctx.fill();

  // Menacing glowing gold eyes
  ctx.fillStyle = '#fff5b8';
  ctx.beginPath();
  ctx.ellipse(-9, -8, 4.6, 3.2, 0.25, 0, Math.PI * 2);
  ctx.ellipse(9, -8, 4.6, 3.2, -0.25, 0, Math.PI * 2);
  ctx.fill();

  // Giant Sovereign Crown floating above boss
  drawCrownIcon(0, -44 + Math.sin(t * 4.5) * 2.5, 2.0);

  // World-space nameplate & compact HP bar above Boss
  ctx.font = '900 10px Inter, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffd452';
  ctx.fillText('THE PHANTOM EMPEROR', 0, -64);

  const bw = 92, bh = 7;
  const pct = boss.maxHp > 0 ? Math.max(0, Math.min(1, boss.hp / boss.maxHp)) : 0;
  ctx.fillStyle = 'rgba(8, 6, 14, 0.9)';
  ctx.fillRect(-bw / 2, -59, bw, bh);
  ctx.fillStyle = '#ff2442';
  ctx.fillRect(-bw / 2 + 1, -58, (bw - 2) * pct, bh - 2);
  ctx.strokeStyle = '#ffd452';
  ctx.lineWidth = 1;
  ctx.strokeRect(-bw / 2, -59, bw, bh);
  ctx.restore();
}

function drawBossHudBar(now) {
  if (Math.hypot(me.rx - BOSS_HOME.x, me.ry - BOSS_HOME.y) > 640) return;
  const bw = Math.min(420, CW - 80), bh = 18;
  const x = (CW - bw) / 2, y = 18;
  ctx.save();
  ctx.fillStyle = 'rgba(14, 8, 20, 0.88)';
  ctx.strokeStyle = boss.alive ? '#ffd452' : 'rgba(160, 155, 185, 0.45)';
  ctx.lineWidth = 1.6;
  ctx.fillRect(x - 10, y - 4, bw + 20, 44);
  ctx.strokeRect(x - 10, y - 4, bw + 20, 44);

  ctx.font = '900 11px Inter, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffd452';
  ctx.fillText('👑 THE PHANTOM EMPEROR', x, y + 11);

  ctx.textAlign = 'right';
  if (boss.alive) {
    ctx.fillStyle = '#ffccd5';
    ctx.fillText(`${fmtNum(boss.hp)} / ${fmtNum(boss.maxHp)} HP`, x + bw, y + 11);
  } else {
    const remSec = Math.max(0, Math.ceil((boss.respawnEndAt - now) / 1000));
    const m = Math.floor(remSec / 60), s = remSec % 60;
    ctx.fillStyle = '#c8d2ec';
    ctx.fillText(`RESPAWNS IN ${m}:${s < 10 ? '0' : ''}${s}`, x + bw, y + 11);
  }

  ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
  ctx.fillRect(x, y + 18, bw, bh - 4);
  if (boss.alive) {
    const pct = boss.maxHp > 0 ? Math.max(0, Math.min(1, boss.hp / boss.maxHp)) : 0;
    ctx.fillStyle = '#ff2442';
    ctx.fillRect(x, y + 18, bw * pct, bh - 4);
    ctx.fillStyle = 'rgba(255, 212, 82, 0.55)';
    ctx.fillRect(x, y + 18, bw * pct, 3);
  }
  ctx.restore();
}

function drawPlayer(x, y, name, flags, isMe, t, chatText, now) {
  const tier = flags & 7;
  const spectral = isMe ? (now < knockoutUntil || tier === 7) : (tier === 7);
  const firing = spectral ? false : (isMe ? (mouse.down && !shopOpen && !chatFocused && now >= overheatUntil && !inSanctuary(me.rx, me.ry)) : ((flags & 0x08) !== 0));
  const hasCrown = (flags & 0x10) !== 0;
  const full = isMe ? (prof.plasma >= prof.cap) : false;
  const d8 = (flags >> 5) & 7;
  const accent = spectral ? '#7ef9ff' : (GEAR_COLORS[tier] || GEAR_COLORS[0]);
  const aim = isMe ? me.aimAngle : Math.atan2(DIR8[d8][1], DIR8[d8][0]);

  ctx.save();
  ctx.translate(x, y);

  const otherBeamingBoss = !isMe && firing && boss.alive && Math.hypot(x - boss.rx, y - boss.ry) <= 350;
  const beamTarget = (isMe && tetheredBoss && boss.alive) ? { x: boss.rx, y: boss.ry, isBoss: true }
    : (isMe && tetheredGhost) ? { x: tetheredGhost.x, y: tetheredGhost.y, isBoss: false }
    : otherBeamingBoss ? { x: boss.rx, y: boss.ry, isBoss: true }
    : null;

  if (beamTarget) {
    const dx = beamTarget.x - x, dy = beamTarget.y - y;
    const dist = Math.hypot(dx, dy);
    const ang = Math.atan2(dy, dx);
    const col = beamTarget.isBoss ? '#ffd452' : (isMe && heat > 75 ? '#ff5b2e' : accent);
    ctx.save();
    ctx.rotate(ang);
    ctx.beginPath();
    ctx.moveTo(10, 0);
    for (let s = 1; s <= 10; s++) {
      const px = 10 + (dist - 10) * (s / 10);
      const py = s < 10 ? Math.sin(t * 48 + s * 2.6) * 5.5 : 0;
      ctx.lineTo(px, py);
    }
    // Fast double-stroke glow (replaces shadowBlur!)
    ctx.strokeStyle = col;
    ctx.globalAlpha = 0.28;
    ctx.lineWidth = 8.5;
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.lineWidth = 2.8;
    ctx.stroke();
    ctx.restore();
  } else if (firing) {
    const beamLen = isMe ? beamRange() * 0.72 : 58;
    ctx.save();
    ctx.rotate(aim);
    ctx.beginPath();
    ctx.moveTo(10, 0);
    for (let s = 1; s <= 6; s++) {
      const px = 10 + (beamLen - 10) * (s / 6);
      const py = Math.sin(t * 36 + s * 2.2) * (2.5 + s * 0.7);
      ctx.lineTo(px, py);
    }
    ctx.strokeStyle = accent;
    ctx.globalAlpha = 0.22;
    ctx.lineWidth = 6.5;
    ctx.stroke();
    ctx.globalAlpha = 0.8;
    ctx.lineWidth = 2.2;
    ctx.stroke();
    ctx.restore();
  }

  if (spectral) {
    ctx.globalAlpha = 0.34 + Math.sin(t * 6) * 0.06;
  } else if (isMe && now < invulnUntil && Math.floor(now / 70) % 2 === 0) {
    ctx.globalAlpha = 0.45;
  }

  ctx.beginPath();
  ctx.ellipse(0, 10, 10, 4.5, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0,0,0,0.48)';
  ctx.fill();

  ctx.save();
  ctx.rotate(aim);
  ctx.fillStyle = full ? '#ff5b2e' : '#252c44';
  ctx.strokeStyle = full ? '#ffd452' : accent;
  ctx.lineWidth = 1.4;
  ctx.fillRect(-13, -6, 6, 12);
  ctx.strokeRect(-13, -6, 6, 12);

  ctx.beginPath(); ctx.arc(0, 0, 9.5, 0, Math.PI * 2);
  ctx.fillStyle = isMe ? '#1a253a' : '#181c2e'; ctx.fill();
  ctx.lineWidth = isMe ? 2.4 : 1.8;
  ctx.strokeStyle = isMe ? '#ffffff' : accent; ctx.stroke();

  ctx.fillStyle = accent;
  ctx.beginPath(); ctx.arc(4.5, 0, 3.2, -1.1, 1.1); ctx.fill();
  ctx.fillStyle = '#a0aec8';
  ctx.fillRect(6, 2.5, 8, 2.6);
  ctx.restore();

  ctx.globalAlpha = 1;
  const selfHeartRows = isMe && prof.maxHp > 5 ? 2 : 1;
  if (isMe) {
    drawSelfVitals(now, t);
    if (spectral && now < knockoutUntil) {
      const remS = Math.ceil((knockoutUntil - now) / 1000);
      ctx.font = '800 7.5px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#7ef9ff';
      ctx.fillText(`SPECTRAL ${remS}s`, 0, 21);
    }
    if (hasCrown) {
      const crownBaseY = selfHeartRows > 1 ? -46 : -36;
      drawCrownIcon(0, crownBaseY + Math.sin(t * 4) * 1.4, 1.05);
    }
  } else {
    ctx.font = '600 8px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = hasCrown ? '#ffd452' : 'rgba(220,230,255,0.78)';
    ctx.fillText(name, 0, -15);
    if (hasCrown) drawCrownIcon(0, -29 + Math.sin(t * 4) * 1.4, 1.0);
  }

  if (chatText) {
    const cy = isMe
      ? (hasCrown ? (selfHeartRows > 1 ? -68 : -58) : (selfHeartRows > 1 ? -53 : -44))
      : (hasCrown ? -48 : -37);
    ctx.font = '600 8.5px Inter, sans-serif';
    const tw = Math.min(140, ctx.measureText(chatText).width + 12);
    ctx.fillStyle = 'rgba(12,14,24,0.92)';
    ctx.strokeStyle = 'rgba(62,232,255,0.6)';
    ctx.lineWidth = 1;
    ctx.fillRect(-tw / 2, cy, tw, 16);
    ctx.strokeRect(-tw / 2, cy, tw, 16);
    ctx.fillStyle = '#eef2ff';
    ctx.textAlign = 'center';
    ctx.fillText(chatText.slice(0, 32), 0, cy + 11);
  }
  ctx.restore();
}

function drawCompassArrow(targetX, targetY, color, label, scale = 1.0, sub = '') {
  const dx = targetX - me.rx, dy = targetY - me.ry;
  const dist = Math.hypot(dx, dy);
  if (dist < (scale > 1.3 ? 390 : 185)) return;
  const ang = Math.atan2(dy, dx);
  const r = Math.min(CW, CH) * (scale > 1.3 ? 0.37 : 0.33);
  const sx = CW / 2 + Math.cos(ang) * r;
  const sy = CH / 2 + Math.sin(ang) * r;

  ctx.save();
  ctx.translate(sx, sy); ctx.rotate(ang);
  ctx.scale(scale, scale);
  // Soft outer glow circle (no shadowBlur!)
  ctx.fillStyle = 'rgba(200, 120, 255, 0.22)';
  ctx.beginPath(); ctx.arc(0, 0, 15, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(14, 0); ctx.lineTo(-9, -8.5); ctx.lineTo(-4, 0); ctx.lineTo(-9, 8.5);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.restore();

  ctx.font = `900 ${Math.round(10 + scale * 2.2)}px Inter, sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(0,0,0,0.8)';
  ctx.fillText(`${label} ${Math.round(dist)}m`, sx + 1, sy + 18 * scale + 1);
  ctx.fillStyle = color;
  ctx.fillText(`${label} ${Math.round(dist)}m`, sx, sy + 18 * scale);
  if (sub) {
    ctx.font = '800 10px ui-monospace, monospace';
    ctx.fillStyle = '#f2d9ff';
    ctx.fillText(sub, sx, sy + 18 * scale + 13);
  }
}

// Fast 10 Hz minimap (static terrain, roads, rail, landmarks & safe zones pre-baked once!)
function drawMinimap() {
  const W = mini.width, H = mini.height;
  if (minimapTerrainCanvas) mctx.drawImage(minimapTerrainCanvas, 0, 0);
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
    const predX = me.rx + (me.dirX / dl) * 100 * dt;
    const predY = me.ry + (me.dirY / dl) * 100 * dt;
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

  // Smooth South -> North biome ground atmosphere!
  ctx.fillStyle = me.ry <= 2200 ? '#160b14' : me.ry <= 4500 ? '#150f19' : me.ry <= 7200 ? '#131018' : '#0f1318';
  ctx.fillRect(0, 0, CW, CH);

  ctx.save();
  ctx.translate(CW / 2 + sxOff, CH / 2 + syOff);
  ctx.scale(ZOOM, ZOOM);
  ctx.translate(-me.rx, -me.ry);

  const viewW = CW / ZOOM / 2 + 190;
  const viewH = CH / ZOOM / 2 + 190;

  // Regional South -> North natural scenery (South=pines/plains, Mid=red canyon/cacti, North=ash/bones/fissures)
  const gx0 = Math.max(0, Math.floor((me.rx - viewW) / 130) * 130);
  const gx1 = Math.min(WORLD_SIZE, Math.ceil((me.rx + viewW) / 130) * 130);
  const gy0 = Math.max(0, Math.floor((me.ry - viewH) / 130) * 130);
  const gy1 = Math.min(WORLD_SIZE, Math.ceil((me.ry + viewH) / 130) * 130);
  for (let gy = gy0; gy <= gy1; gy += 130) {
    for (let gx = gx0; gx <= gx1; gx += 130) {
      const h = ((gx * 73856093) ^ (gy * 19349663)) >>> 0;
      const px = gx + (h % 95);
      const py = gy + ((h >> 8) % 95);
      if (inSanctuary(px, py)) continue;
      if ((terrainMaskAt(px, py) & 1) === 0) continue;

      if ((h & 7) === 0) {
        if (py <= 3400) {
          // Northern Shadowlands & Abyss: cracked crimson earth & bone ribs
          ctx.fillStyle = 'rgba(85, 22, 36, 0.34)';
          ctx.beginPath(); ctx.ellipse(px, py, 24, 14, h % 3, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = 'rgba(210, 198, 185, 0.38)';
          ctx.lineWidth = 1.4;
          ctx.beginPath(); ctx.arc(px, py, 7, 0.2, 2.3); ctx.stroke();
        } else if (py <= 6500) {
          // Central Haunted Canyons: sandstone mesas & saguaro
          ctx.fillStyle = 'rgba(72, 38, 34, 0.4)';
          ctx.beginPath(); ctx.ellipse(px, py, 22, 13, (h % 4) * 0.6, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = 'rgba(64, 115, 76, 0.55)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(px, py + 4); ctx.lineTo(px, py - 8);
          ctx.moveTo(px, py - 2); ctx.lineTo(px + 4, py - 2); ctx.lineTo(px + 4, py - 6);
          ctx.stroke();
        } else {
          // Southern Frontier: pine trees & grassy scrub
          ctx.fillStyle = 'rgba(14, 34, 30, 0.72)';
          ctx.beginPath(); ctx.arc(px, py, 12, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = 'rgba(28, 62, 52, 0.65)';
          ctx.beginPath(); ctx.arc(px - 2, py - 2, 7.5, 0, Math.PI * 2); ctx.fill();
        }
      } else if ((h & 15) === 3) {
        ctx.fillStyle = 'rgba(46, 36, 44, 0.25)';
        ctx.beginPath(); ctx.ellipse(px, py, 26, 15, h % 3, 0, Math.PI * 2); ctx.fill();
      }
    }
  }

  // Winding Curved Dirt Trails (culled by viewport bounds!)
  const vx0 = me.rx - viewW - 60, vx1 = me.rx + viewW + 60;
  const vy0 = me.ry - viewH - 60, vy1 = me.ry + viewH + 60;
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(72, 54, 42, 0.44)';
  ctx.lineWidth = 34;
  ctx.beginPath();
  for (const [p0, pc, p1] of DIRT_ROADS) {
    const rx0 = Math.min(p0[0], pc[0], p1[0]), rx1 = Math.max(p0[0], pc[0], p1[0]);
    const ry0 = Math.min(p0[1], pc[1], p1[1]), ry1 = Math.max(p0[1], pc[1], p1[1]);
    if (rx1 < vx0 || rx0 > vx1 || ry1 < vy0 || ry0 > vy1) continue;
    ctx.moveTo(p0[0], p0[1]); ctx.quadraticCurveTo(pc[0], pc[1], p1[0], p1[1]);
  }
  ctx.stroke();

  // Abandoned Railroad Track
  ctx.strokeStyle = 'rgba(82, 62, 48, 0.55)';
  ctx.lineWidth = 14;
  ctx.setLineDash([3, 8]);
  ctx.beginPath();
  RAIL_PATH.forEach(([x, y], i) => i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y));
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = 'rgba(155, 165, 185, 0.35)';
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  RAIL_PATH.forEach(([x, y], i) => i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y));
  ctx.stroke();

  // Terrain Cells (Northern Cursed Catacombs Layer 1, Crypt Gates, Canyon Boulders — NO SWAMPS!)
  if (terrainCells) {
    const c0 = Math.max(0, Math.floor((me.rx - viewW) / TERRAIN_CELL));
    const c1 = Math.min(TERRAIN_GRID - 1, Math.ceil((me.rx + viewW) / TERRAIN_CELL));
    const r0 = Math.max(0, Math.floor((me.ry - viewH) / TERRAIN_CELL));
    const r1 = Math.min(TERRAIN_GRID - 1, Math.ceil((me.ry + viewH) / TERRAIN_CELL));
    for (let r = r0; r <= r1; r++) {
      const y = r * TERRAIN_CELL;
      const base = r * TERRAIN_GRID;
      for (let c = c0; c <= c1; c++) {
        const m = terrainCells[base + c];
        if (m === 1) continue;
        const x = c * TERRAIN_CELL;
        if (m === 2) {
          // Deep Northern Cursed Catacomb
          ctx.fillStyle = 'rgba(66, 20, 114, 0.62)';
          ctx.fillRect(x, y, TERRAIN_CELL + 0.5, TERRAIN_CELL + 0.5);
          if (((r * 11 + c * 17) & 15) === 0) {
            ctx.strokeStyle = 'rgba(255, 70, 95, 0.38)';
            ctx.lineWidth = 1;
            ctx.beginPath(); ctx.moveTo(x + 4, y + 4); ctx.lineTo(x + 20, y + 20); ctx.stroke();
          }
        } else if (m === 3) {
          // Crypt Gate entrance tiles
          ctx.fillStyle = '#38264e';
          ctx.fillRect(x, y, TERRAIN_CELL + 0.5, TERRAIN_CELL + 0.5);
          ctx.strokeStyle = 'rgba(215, 160, 255, 0.52)';
          ctx.lineWidth = 1.2;
          ctx.strokeRect(x + 1, y + 1, TERRAIN_CELL - 2, TERRAIN_CELL - 2);
        } else if (m === 0) {
          ctx.fillStyle = '#3c2e33';
          ctx.fillRect(x + 1, y + 1, TERRAIN_CELL - 2, TERRAIN_CELL - 2);
          ctx.strokeStyle = '#6b5358';
          ctx.lineWidth = 1.4;
          ctx.strokeRect(x + 1.5, y + 1.5, TERRAIN_CELL - 3, TERRAIN_CELL - 3);
        }
      }
    }
  }

  // World Border
  ctx.strokeStyle = 'rgba(255, 75, 75, 0.55)';
  ctx.lineWidth = 4;
  ctx.strokeRect(0, 0, WORLD_SIZE, WORLD_SIZE);

  // Landmarks
  for (const lm of LANDMARKS) {
    if (Math.abs(lm.x - me.rx) < viewW + lm.r && Math.abs(lm.y - me.ry) < viewH + lm.r) {
      drawLandmark(lm, t);
    }
  }

  // Handcrafted Town Buildings
  for (const b of TOWN_BUILDINGS) {
    if (Math.abs(b.x - me.rx) < viewW + 110 && Math.abs(b.y - me.ry) < viewH + 110) {
      drawBuilding(b, t);
    }
  }

  // Campfires (fast translucent circles — zero radial gradients!)
  for (const cf of CAMPFIRES) {
    if (Math.abs(cf.x - me.rx) < viewW && Math.abs(cf.y - me.ry) < viewH) {
      const fl = 0.85 + 0.15 * Math.sin(t * 11 + cf.x);
      ctx.fillStyle = 'rgba(255, 130, 40, 0.16)';
      ctx.beginPath(); ctx.arc(cf.x, cf.y, 32 * fl, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(255, 165, 65, 0.28)';
      ctx.beginPath(); ctx.arc(cf.x, cf.y, 15 * fl, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#ffd452';
      ctx.beginPath(); ctx.arc(cf.x, cf.y, 3.8 * fl, 0, Math.PI * 2); ctx.fill();
    }
  }

  // Lanterns (fast translucent circles — zero radial gradients!)
  for (const l of LANTERNS) {
    if (Math.abs(l.x - me.rx) < viewW && Math.abs(l.y - me.ry) < viewH) {
      const flick = 0.85 + 0.15 * Math.sin(t * 7 + l.x);
      ctx.fillStyle = 'rgba(255, 195, 95, 0.14)';
      ctx.beginPath(); ctx.arc(l.x, l.y, 20 * flick, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#ffd478';
      ctx.beginPath(); ctx.arc(l.x, l.y, 2.2, 0, Math.PI * 2); ctx.fill();
    }
  }

  // 7 Safe Zones (NO portals!)
  for (const sz of SAFE_ZONES) {
    if (Math.abs(sz.x - me.rx) < viewW + 220 && Math.abs(sz.y - me.ry) < viewH + 220) {
      drawSafeZone(sz.x, sz.y, sz.name, t);
    }
  }

  // 3 GIANT Active Staggered Hell-Rifts!
  const rifts = getAllRifts();
  for (let i = 0; i < rifts.length; i++) {
    const rf = rifts[i];
    if (Math.abs(rf.x - me.rx) < viewW + rf.r + 120 && Math.abs(rf.y - me.ry) < viewH + rf.r + 120) {
      const left = fmtTimeLeft(rf.expiresTick - me.tick);
      drawGiantRift(rf.x, rf.y, `GIANT HELL-RIFT #${i + 1}`, t, rf.r, `3× ECTOPLASM • CLOSES IN ${left}`);
    }
  }

  // Deployed Electro-Traps
  for (const tr of traps) {
    ctx.save();
    ctx.translate(tr.x, tr.y);
    ctx.beginPath(); ctx.arc(0, 0, tr.r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 212, 82, 0.12)'; ctx.fill();
    ctx.strokeStyle = 'rgba(255, 212, 82, 0.78)'; ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]); ctx.rotate(t * 3.2); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = '#ffd452'; ctx.fillRect(-5, -5, 10, 10);
    ctx.restore();
  }

  // Ground Hazards
  for (const h of hazards) {
    const pct = Math.min(1, h.age / h.telegraph);
    ctx.save();
    ctx.translate(h.x, h.y);
    ctx.beginPath(); ctx.arc(0, 0, h.r, 0, Math.PI * 2);
    ctx.strokeStyle = h.color; ctx.lineWidth = h.triggered ? 3.5 : 1.6; ctx.stroke();
    ctx.beginPath(); ctx.arc(0, 0, h.r * pct, 0, Math.PI * 2);
    ctx.fillStyle = h.color; ctx.globalAlpha = h.triggered ? 0.55 : 0.18; ctx.fill();
    ctx.restore();
  }

  // Radar Rings
  for (const rr of radarRings) {
    ctx.save();
    ctx.beginPath(); ctx.arc(rr.x, rr.y, rr.r, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(62, 232, 255, ${rr.alpha})`; ctx.lineWidth = 2.5; ctx.stroke();
    ctx.restore();
  }

  // Shared World Boss Arena & THE PHANTOM EMPEROR (Top-Center Crown Citadel!)
  if (Math.abs(BOSS_HOME.x - me.rx) < viewW + 300 && Math.abs(BOSS_HOME.y - me.ry) < viewH + 300) {
    drawBossArena(t, now);
    drawWorldBoss(t);
  }

  // Haunted Ghosts (viewport-culled!)
  for (const g of ghosts) {
    if (Math.abs(g.x - me.rx) < viewW && Math.abs(g.y - me.ry) < viewH) {
      drawGhost(g, t, now);
    }
  }

  // Other Players
  for (const e of ents.values()) {
    drawPlayer(e.rx, e.ry, e.name, e.flags, false, t, e.chatUntil > now ? e.chat : '', now);
  }

  // Self
  if (joined) {
    drawPlayer(me.rx, me.ry, me.name, me.flags, true, t, me.chatUntil > now ? me.chat : '', now);
  }

  // Hostile Bolts (fiery crimson-red danger orbs + comet tail, zero shadowBlur/gradients!)
  for (const b of bolts) {
    const ang = Math.atan2(b.vy, b.vx);
    ctx.save();
    ctx.translate(b.x, b.y);
    ctx.rotate(ang);
    ctx.fillStyle = 'rgba(255, 36, 66, 0.45)';
    ctx.beginPath();
    ctx.moveTo(0, -b.r * 0.75);
    ctx.lineTo(-20, 0);
    ctx.lineTo(0, b.r * 0.75);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = 'rgba(10, 4, 14, 0.92)';
    ctx.beginPath(); ctx.arc(0, 0, b.r + 3.4, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#ff2442';
    ctx.beginPath(); ctx.arc(0, 0, b.r + 1.0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff3f5';
    ctx.beginPath(); ctx.arc(0, 0, b.r * 0.52, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  // Ghost Capture Flair: Dropped Ectoplasm Orbs vacuuming into player (zero shadowBlur!)
  for (const pd of plasmaDrops) {
    ctx.save();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
    const sh = Math.max(0.4, 1 - pd.z / 75);
    ctx.beginPath(); ctx.ellipse(pd.x, pd.y + 2, pd.r * sh, pd.r * 0.45 * sh, 0, 0, Math.PI * 2); ctx.fill();
    ctx.translate(pd.x, pd.y - pd.z * 0.55);
    ctx.fillStyle = 'rgba(57, 255, 156, 0.24)';
    ctx.beginPath(); ctx.arc(0, 0, pd.r * 1.65, 0, Math.PI * 2); ctx.fill();
    ctx.rotate(pd.spin);
    ctx.fillStyle = '#39ff9c';
    ctx.beginPath();
    ctx.moveTo(0, -pd.r * 1.25);
    ctx.lineTo(pd.r * 0.9, 0);
    ctx.lineTo(0, pd.r * 1.25);
    ctx.lineTo(-pd.r * 0.9, 0);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#dcffed';
    ctx.beginPath(); ctx.arc(0, 0, pd.r * 0.4, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  // Banking Flair: Plasma Spirits transferring like ghosts into Safe Zone brazier/rift (zero shadowBlur!)
  for (const sp of bankSpirits) {
    if (sp.delay > 0) continue;
    const r = sp.r;
    const wob = Math.sin(t * 14 + sp.phase) * 1.4;
    ctx.save();
    ctx.translate(sp.x, sp.y + wob);
    ctx.fillStyle = 'rgba(57, 255, 156, 0.25)';
    ctx.beginPath(); ctx.arc(0, 0, r * 1.5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#5bffb2'; ctx.globalAlpha = 0.92;
    ctx.beginPath();
    ctx.arc(0, -r * 0.15, r, Math.PI, 0);
    ctx.lineTo(r, r * 0.75);
    ctx.lineTo(r * 0.35, r * 0.4);
    ctx.lineTo(0, r * 0.85);
    ctx.lineTo(-r * 0.35, r * 0.4);
    ctx.lineTo(-r, r * 0.75);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#091812';
    ctx.beginPath();
    ctx.arc(-r * 0.3, -r * 0.2, r * 0.18, 0, Math.PI * 2);
    ctx.arc(r * 0.3, -r * 0.2, r * 0.18, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Particles
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    const age = (now - p.born) / p.dur;
    if (age >= 1) { particles.splice(i, 1); continue; }
    p.x += p.vx * dt; p.y += p.vy * dt;
    p.vx *= 0.94; p.vy *= 0.94;
    ctx.globalAlpha = 1 - age;
    ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r * (1 - age * 0.5), 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Floating Popups
  for (let i = popups.length - 1; i >= 0; i--) {
    const pop = popups[i];
    const age = (now - pop.born) / pop.dur;
    if (age >= 1) { popups.splice(i, 1); continue; }
    ctx.save();
    ctx.globalAlpha = 1 - age;
    ctx.font = '800 9.5px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = pop.color;
    ctx.fillText(pop.text, pop.x, pop.y - age * 28);
    ctx.restore();
  }

  ctx.restore();

  // BIG Compass Arrow toward the closest Giant Rift + [F] Radar Directional Arrow + Safe Zone arrow
  if (joined) {
    drawBossHudBar(now);
    const nr = nearestRift(me.rx, me.ry);
    const left = fmtTimeLeft(nr.rift.expiresTick - me.tick);
    drawCompassArrow(nr.rift.x, nr.rift.y, '#d284ff', `RIFT #${nr.idx + 1}`, 1.85, `CLOSES ${left}`);
    if (radarTarget && now < radarTarget.until) {
      const rSub = radarTarget.hasChest ? `+${fmtNum(radarTarget.reward)} P CHEST` : radarTarget.name.toUpperCase();
      drawCompassArrow(radarTarget.x, radarTarget.y, '#3ee8ff', 'RADAR', 1.35, rSub);
    }
    if (prof.plasma >= prof.cap || prof.hp <= 1) {
      const ns = nearestSafeZone(me.rx, me.ry);
      drawCompassArrow(ns.zone.x, ns.zone.y, '#ffd452', prof.hp <= 1 ? 'HEAL' : 'BANK', 1.1);
    }
    // Throttle minimap redraws to 10 Hz (every 100ms)
    if (now - lastMinimapAt >= 100) {
      lastMinimapAt = now;
      drawMinimap();
    }
  }
}

requestAnimationFrame(loop);
