'use strict';
// Starcatch: a Node.js MMO server speaking the v1 core (docs/CORE.md, docs/PROTOCOL.md).
// One process, one thread, 16 UDP sockets, a 50-unit spatial grid, no dependencies.

const dgram = require('dgram');
const crypto = require('crypto');

// ------------------------------------------------------------------ constants
const PORT = parseInt(process.env.PORT || '7000', 10);
let SEED;
try { SEED = BigInt.asUintN(64, BigInt(process.env.HOTSPOT_SEED || '0')); } catch { SEED = 0n; }
const NPORTS = 16;
const WORLD = 10000, STEP = 5, NEAR = 50, AOI = 150, KEEP = 155;
const TICK_MS = 50, HOT_EVERY = 1200, HOT_RADIUS = 200, HOT_MARGIN = 500, HOT_JUMP = 3000;
const USE_COOLDOWN = 20;
const OUTCOMES = [[600, 1], [250, 5], [100, 25], [40, 100], [9, 1000], [1, 10000]];
const TOTAL_W = OUTCOMES.reduce((a, o) => a + o[0], 0);

const K_HELLO = 1, K_CHALLENGE = 2, K_CONNECT = 3, K_ACCEPT = 4, K_DATA = 5, K_BYE = 6;
const DGRAM_MAX = 1400, REL_MAX = 1300, DATA_HDR = 21, HELLO_MIN = 32;
const RESEND_TICKS = 5, IDLE_MS = 5000, MAX_BACKLOG = 512 * 1024;

// core opcodes
const C_HELLO = 1, C_MOVE = 2, C_USE = 3, C_LAYER = 4;
const S_WELCOME = 0x81, S_STATE = 0x82, S_LEAVE = 0x83, S_INFO = 0x84, S_RESULT = 0x85, S_HOTSPOT = 0x86, S_TICK_END = 0x87, S_REJECT = 0x88;
// Starcatch extensions (0xA0-0xFF)
const X_CHAT = 0xa0, X_EMOTE = 0xa1; // client -> server
const X_CHAT_OUT = 0xa0, X_SHARDS = 0xa1, X_BOARD = 0xa2, X_CATCH = 0xa3; // server -> client

const f = Math.fround;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// ------------------------------------------------------------------ hotspot (splitmix64)
const M64 = (1n << 64n) - 1n;
let smState = SEED;
function smNext() {
  smState = (smState + 0x9e3779b97f4a7c15n) & M64;
  let z = smState;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & M64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & M64;
  return z ^ (z >> 31n);
}
const smF64 = () => Number(smNext() >> 11n) / 9007199254740992;
let hotK = 0;
let hotX = HOT_MARGIN + (WORLD - 2 * HOT_MARGIN) * smF64();
let hotY = HOT_MARGIN + (WORLD - 2 * HOT_MARGIN) * smF64();
function hotAdvance() {
  const a = 2 * Math.PI * smF64();
  const lo = HOT_MARGIN, hi = WORLD - HOT_MARGIN, span = hi - lo;
  const refl = (v) => { let t = (v - lo) % (2 * span); if (t < 0) t += 2 * span; if (t > span) t = 2 * span - t; return lo + t; };
  hotX = refl(hotX + Math.cos(a) * HOT_JUMP);
  hotY = refl(hotY + Math.sin(a) * HOT_JUMP);
  hotK++;
}

// ------------------------------------------------------------------ frame writer
class W {
  constructor(n = 256) { this.b = Buffer.allocUnsafe(n); this.n = 0; }
  need(k) { if (this.n + k > this.b.length) { const nb = Buffer.allocUnsafe(Math.max(this.b.length * 2, this.n + k)); this.b.copy(nb, 0, 0, this.n); this.b = nb; } }
  u8(v) { this.need(1); this.b[this.n++] = v; return this; }
  u16(v) { this.need(2); this.b.writeUInt16LE(v, this.n); this.n += 2; return this; }
  u32(v) { this.need(4); this.b.writeUInt32LE(v >>> 0, this.n); this.n += 4; return this; }
  u64(v) { this.need(8); this.b.writeBigUInt64LE(BigInt(v), this.n); this.n += 8; return this; }
  f32(v) { this.need(4); this.b.writeFloatLE(v, this.n); this.n += 4; return this; }
  str(s) { const e = Buffer.from(s, 'utf8').subarray(0, 255); this.u8(e.length); this.need(e.length); e.copy(this.b, this.n); this.n += e.length; return this; }
  begin(op) { this.at = this.n; this.u16(0).u8(op); return this; }
  end() { this.b.writeUInt16LE(this.n - this.at - 2, this.at); return this; }
  take() { const r = Buffer.from(this.b.subarray(0, this.n)); this.n = 0; return r; }
}

// ------------------------------------------------------------------ state
let tick = 0;
let nextPlayerId = 1;
let nextSession = (crypto.randomBytes(4).readUInt32LE(0) | 1) >>> 0;
const players = new Map(); // id -> player
const sessByKey = []; // per socket: Map "ip:port" -> session
const sockets = [];
const secret = crypto.randomBytes(32);
const t0 = Date.now();

function cookie(addr, port, nonce, epoch) {
  return crypto.createHmac('sha256', secret).update(`${addr}|${port}|${nonce}|${epoch}`).digest().subarray(0, 8);
}

function newSession(sock, addr, port, nonce) {
  let id;
  do { id = nextSession = (nextSession + 0x9e3779b1) >>> 0; } while (id === 0);
  return {
    id, sock, addr, port, nonce, key: `${addr}:${port}`, lastRx: Date.now(),
    sendSeq: 1, out: [], outBytes: 0, recvNext: 1, ooo: new Map(),
    inbox: [], player: null, dead: false,
  };
}

function newPlayer(s, name) {
  const id = nextPlayerId++;
  // spawn anywhere in the sky: random spawns spread the crowd out
  const p = {
    id, s, name, x: f(50 + Math.random() * (WORLD - 100)), y: f(50 + Math.random() * (WORLD - 100)),
    dx: 0, dy: 0, moveSeq: 0, lastUse: -1e9, balance: 0n, shards: 0, flags: 0, emoteUntil: 0, lastChat: -1e9,
    known: new Set(), phase: id & 3, rel: new W(512), idx: -1,
  };
  players.set(id, p);
  return p;
}

function closeSession(s, sayBye) {
  if (s.dead) return;
  s.dead = true;
  sessByKey[s.sock].delete(s.key);
  if (sayBye) { const b = Buffer.alloc(5); b[0] = K_BYE; b.writeUInt32LE(s.id, 1); sockets[s.sock].send(b, s.port, s.addr); }
  if (s.player) { players.delete(s.player.id); s.player = null; }
}

// ------------------------------------------------------------------ receive
function parseFrames(s, body) {
  let p = 0;
  while (p < body.length) {
    if (p + 2 > body.length) return false;
    const len = body.readUInt16LE(p);
    if (len === 0 || p + 2 + len > body.length) return false;
    const op = body[p + 2], pl = body.subarray(p + 3, p + 2 + len);
    p += 2 + len;
    if (op < 0xa0) {
      switch (op) {
        case C_HELLO: if (pl.length < 1 || pl.length !== 1 + pl[0]) return false; s.inbox.push([op, pl.toString('utf8', 1)]); break;
        case C_MOVE: if (pl.length !== 12) return false; s.inbox.push([op, pl.readUInt32LE(0), pl.readFloatLE(4), pl.readFloatLE(8)]); break;
        case C_USE: if (pl.length !== 4) return false; s.inbox.push([op, pl.readUInt32LE(0)]); break;
        case C_LAYER: if (pl.length !== 5) return false; s.inbox.push([op, pl.readUInt32LE(0), pl[4]]); break;
        default: return false; // unknown core opcode: drop the client
      }
    } else if (op === X_CHAT && pl.length >= 1 && pl.length === 1 + pl[0]) {
      s.inbox.push([op, pl.toString('utf8', 1)]);
    } else if (op === X_EMOTE && pl.length === 1) {
      s.inbox.push([op, pl[0]]);
    } // other extensions are ignored
    if (s.inbox.length > 256) return false;
  }
  return true;
}

function onMessage(si, d, rinfo) {
  if (d.length === 0) return;
  const map = sessByKey[si];
  const key = `${rinfo.address}:${rinfo.port}`;
  switch (d[0]) {
    case K_HELLO: {
      if (d.length < HELLO_MIN) return;
      const nonce = d.readBigUInt64LE(1);
      const r = Buffer.allocUnsafe(17);
      r[0] = K_CHALLENGE; r.writeBigUInt64LE(nonce, 1);
      cookie(rinfo.address, rinfo.port, nonce, Math.floor((Date.now() - t0) / 10000)).copy(r, 9);
      sockets[si].send(r, rinfo.port, rinfo.address);
      return;
    }
    case K_CONNECT: {
      if (d.length < 17) return;
      const nonce = d.readBigUInt64LE(1), ck = d.subarray(9, 17);
      const e = Math.floor((Date.now() - t0) / 10000);
      if (!ck.equals(cookie(rinfo.address, rinfo.port, nonce, e)) && !ck.equals(cookie(rinfo.address, rinfo.port, nonce, e - 1))) return;
      let s = map.get(key);
      if (s && s.nonce !== nonce) { closeSession(s, false); s = null; }
      if (!s) { s = newSession(si, rinfo.address, rinfo.port, nonce); map.set(key, s); }
      const r = Buffer.allocUnsafe(13);
      r[0] = K_ACCEPT; r.writeBigUInt64LE(nonce, 1); r.writeUInt32LE(s.id, 9);
      sockets[si].send(r, rinfo.port, rinfo.address);
      return;
    }
    case K_DATA: {
      if (d.length < DATA_HDR) return;
      const s = map.get(key);
      if (!s || d.readUInt32LE(1) !== s.id) return;
      s.lastRx = Date.now();
      const ack = d.readUInt32LE(5);
      while (s.out.length && s.out[0].seq < ack) s.outBytes -= s.out.shift().buf.length;
      const nrel = d.readUInt16LE(19);
      let p = DATA_HDR;
      for (let i = 0; i < nrel; i++) {
        if (p + 6 > d.length) return;
        const seq = d.readUInt32LE(p), len = d.readUInt16LE(p + 4);
        p += 6;
        if (p + len > d.length) return;
        const body = d.subarray(p, p + len);
        p += len;
        if (seq < s.recvNext) continue;
        if (seq > s.recvNext) { if (s.ooo.size < 64 && !s.ooo.has(seq)) s.ooo.set(seq, Buffer.from(body)); continue; }
        if (!parseFrames(s, body)) { closeSession(s, true); return; }
        s.recvNext++;
        let b;
        while ((b = s.ooo.get(s.recvNext))) {
          s.ooo.delete(s.recvNext);
          if (!parseFrames(s, b)) { closeSession(s, true); return; }
          s.recvNext++;
        }
      }
      return;
    }
    case K_BYE: {
      const s = map.get(key);
      if (s && d.length >= 5 && d.readUInt32LE(1) === s.id) closeSession(s, false);
      return;
    }
  }
}

// ------------------------------------------------------------------ game logic
function roll() {
  let r = Math.random() * TOTAL_W;
  for (let i = 0; i < OUTCOMES.length; i++) { if (r < OUTCOMES[i][0]) return i; r -= OUTCOMES[i][0]; }
  return OUTCOMES.length - 1;
}

function hotspotFrame(w) { w.begin(S_HOTSPOT).u32(tick).f32(hotX).f32(hotY).f32(HOT_RADIUS).end(); }

const CHAT_OK = /^[^\x00-\x1f\x7f]{1,120}$/;

function handleInputs(s) {
  for (const m of s.inbox) {
    const op = m[0];
    if (op === C_HELLO) {
      if (s.player) continue;
      let name = m[1].replace(/[^A-Za-z0-9 _.\-]/g, '');
      if (name.length === 0 || name.length > 16) name = 'star' + nextPlayerId;
      const p = newPlayer(s, name);
      s.player = p;
      p.rel.begin(S_WELCOME).u32(p.id).u32(tick).f32(p.x).f32(p.y).str(p.name).end();
      hotspotFrame(p.rel);
      p.rel.begin(X_SHARDS).u32(0).end();
      continue;
    }
    const p = s.player;
    if (!p) continue;
    switch (op) {
      case C_MOVE: {
        const dx = m[2], dy = m[3];
        const len = f(Math.sqrt(f(f(dx * dx) + f(dy * dy))));
        if (len > 1e-6 && Number.isFinite(len)) { p.dx = f(dx / len); p.dy = f(dy / len); } else { p.dx = 0; p.dy = 0; }
        p.moveSeq = m[1];
        break;
      }
      case C_USE: {
        if (tick - p.lastUse < USE_COOLDOWN) { p.rel.begin(S_REJECT).u8(C_USE).u8(15).end(); break; }
        p.lastUse = tick;
        const o = roll();
        p.balance += BigInt(OUTCOMES[o][1]);
        p.rel.begin(S_RESULT).u32(m[1]).u16(o).u64(p.balance).end();
        // game layer: a catch inside the meteor shower also yields a star shard
        const ddx = p.x - hotX, ddy = p.y - hotY;
        const inShower = ddx * ddx + ddy * ddy <= HOT_RADIUS * HOT_RADIUS;
        if (inShower) { p.shards += 1 + (o >= 3 ? o : 0); p.rel.begin(X_SHARDS).u32(p.shards).end(); }
        if (o >= 4) catches.push([p.id, p.name, o]);
        break;
      }
      case C_LAYER: {
        // open world: every cell allows layer 0 only
        if (m[2] !== 0) p.rel.begin(S_REJECT).u8(C_LAYER).u8(16).end();
        break;
      }
      case X_CHAT: {
        if (tick - p.lastChat < 40 || !CHAT_OK.test(m[1])) break;
        p.lastChat = tick;
        chats.push([p, m[1]]);
        break;
      }
      case X_EMOTE: {
        if (m[1] >= 1 && m[1] <= 7) { p.flags = (p.flags & 0x80) | m[1]; p.emoteUntil = tick + 60; }
        break;
      }
    }
  }
  s.inbox.length = 0;
}

let catches = [];
let chats = [];

// ------------------------------------------------------------------ spatial grid
const CELL = 50, GN = WORLD / CELL; // 200 x 200
const head = new Int32Array(GN * GN).fill(-1);
let nextIdx = new Int32Array(1024);
let plist = [];
const cellOf = (v) => { const c = Math.floor(v / CELL); return c < 0 ? 0 : c >= GN ? GN - 1 : c; };

function buildGrid() {
  head.fill(-1);
  plist = Array.from(players.values());
  if (nextIdx.length < plist.length) nextIdx = new Int32Array(plist.length * 2);
  for (let i = 0; i < plist.length; i++) {
    const p = plist[i];
    p.idx = i;
    const c = cellOf(p.y) * GN + cellOf(p.x);
    nextIdx[i] = head[c];
    head[c] = i;
  }
}

// ------------------------------------------------------------------ packing and sending
const recs = new W(16384);
const leaves = [];

function sendTick(p) {
  const s = p.s;
  // 1. this tick's reliable frames -> numbered messages of whole frames
  if (p.rel.n > 0) {
    const buf = p.rel.b;
    let start = 0, q = 0;
    while (q + 2 <= p.rel.n) {
      const len = 2 + buf.readUInt16LE(q);
      if (q + len - start > REL_MAX && q > start) {
        const body = Buffer.from(buf.subarray(start, q));
        s.out.push({ seq: s.sendSeq++, buf: body, sent: -1e9 }); s.outBytes += body.length;
        start = q;
      }
      q += len;
    }
    if (q > start) { const body = Buffer.from(buf.subarray(start, q)); s.out.push({ seq: s.sendSeq++, buf: body, sent: -1e9 }); s.outBytes += body.length; }
    p.rel.n = 0;
  }
  if (s.outBytes > MAX_BACKLOG) { closeSession(s, true); return; }

  // 2. assemble datagrams: reliable (new + due resends), then STATE, then TICK_END
  const dgs = [];
  let cur = null;
  const open = () => {
    cur = Buffer.allocUnsafe(DGRAM_MAX);
    cur[0] = K_DATA; cur.writeUInt32LE(s.id, 1); cur.writeUInt32LE(s.recvNext, 5); cur.writeUInt32LE(tick, 9);
    cur.writeUInt32LE(s.sendSeq, 13); cur.writeUInt16LE(0, 19);
    cur.n = DATA_HDR; cur.nrel = 0;
    dgs.push(cur);
  };
  open();
  for (const m of s.out) {
    if (tick - m.sent < RESEND_TICKS) continue;
    if (cur.n + 6 + m.buf.length > DGRAM_MAX) open();
    cur.writeUInt32LE(m.seq, cur.n); cur.writeUInt16LE(m.buf.length, cur.n + 4); m.buf.copy(cur, cur.n + 6);
    cur.n += 6 + m.buf.length; cur.nrel++;
    m.sent = tick;
  }
  // STATE records (already in recs, 13 bytes each)
  let nrec = recs.n / 13, r = 0;
  while (nrec > 0) {
    let room = Math.floor((DGRAM_MAX - cur.n - 9) / 13);
    if (room < 1) { open(); continue; }
    const k = Math.min(room, nrec);
    cur.writeUInt16LE(7 + 13 * k, cur.n); cur[cur.n + 2] = S_STATE; cur.writeUInt32LE(tick, cur.n + 3); cur.writeUInt16LE(k, cur.n + 7);
    recs.b.copy(cur, cur.n + 9, r * 13, (r + k) * 13);
    cur.n += 9 + 13 * k; r += k; nrec -= k;
  }
  if (cur.n + 21 > DGRAM_MAX) open();
  cur.writeUInt16LE(19, cur.n); cur[cur.n + 2] = S_TICK_END; cur.writeUInt32LE(tick, cur.n + 3); cur.writeUInt32LE(p.moveSeq, cur.n + 7);
  cur.writeFloatLE(p.x, cur.n + 11); cur.writeFloatLE(p.y, cur.n + 15); cur[cur.n + 19] = p.flags; cur[cur.n + 20] = 0;
  cur.n += 21;
  const sock = sockets[s.sock];
  for (let i = 0; i < dgs.length; i++) {
    const d = dgs[i];
    d[17] = i; d[18] = dgs.length; d.writeUInt16LE(d.nrel, 19);
    sock.send(d.subarray(0, d.n), s.port, s.addr);
  }
}

// ------------------------------------------------------------------ the tick
let boardFrame = null;

function doTick() {
  const now = Date.now();
  // hotspot period
  const k = Math.floor(tick / HOT_EVERY);
  let hotMoved = false;
  while (hotK < k) { hotAdvance(); hotMoved = true; }

  // sessions: timeouts and inputs
  for (const map of sessByKey) {
    for (const s of map.values()) {
      if (now - s.lastRx > IDLE_MS) { closeSession(s, true); continue; }
      if (s.inbox.length) handleInputs(s);
    }
  }

  // movement (exact core rule, f32)
  for (const p of players.values()) {
    if (p.dx !== 0 || p.dy !== 0) {
      p.x = clamp(f(p.x + f(p.dx * STEP)), 0, WORLD);
      p.y = clamp(f(p.y + f(p.dy * STEP)), 0, WORLD);
    }
    if (p.emoteUntil && tick >= p.emoteUntil) { p.flags &= 0x80; p.emoteUntil = 0; }
    const ddx = p.x - hotX, ddy = p.y - hotY;
    if (ddx * ddx + ddy * ddy <= HOT_RADIUS * HOT_RADIUS) p.flags |= 0x80; else p.flags &= 0x7f;
  }

  buildGrid();

  // global extension messages
  const ext = new W(256);
  if (hotMoved) hotspotFrame(ext);
  for (const [id, name, o] of catches) ext.begin(X_CATCH).u32(id).str(name).u8(o).end();
  catches = [];
  if (tick % 100 === 0 && plist.length) {
    const top = plist.slice().sort((a, b) => b.shards - a.shards).slice(0, 5);
    ext.begin(X_BOARD).u8(top.length);
    for (const t of top) ext.u32(t.id).u32(t.shards).str(t.name);
    ext.end();
  }
  const extBuf = ext.n ? ext.take() : null;

  // chat goes to everyone within 150 units of the speaker
  for (const [sp, text] of chats) {
    if (!players.has(sp.id)) continue;
    const x0 = cellOf(sp.x - AOI), x1 = cellOf(sp.x + AOI), y0 = cellOf(sp.y - AOI), y1 = cellOf(sp.y + AOI);
    for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) {
      for (let i = head[cy * GN + cx]; i !== -1; i = nextIdx[i]) {
        const q = plist[i], ex = q.x - sp.x, ey = q.y - sp.y;
        if (ex * ex + ey * ey <= AOI * AOI) q.rel.begin(X_CHAT_OUT).u32(sp.id).str(text).end();
      }
    }
  }
  chats = [];

  // visibility + send, per player
  for (let pi = 0; pi < plist.length; pi++) {
    const p = plist[pi];
    if (!p.s || p.s.dead) continue;
    if (extBuf) { p.rel.need(extBuf.length); extBuf.copy(p.rel.b, p.rel.n); p.rel.n += extBuf.length; }
    const far = (tick & 3) === p.phase;
    const R = far ? AOI : NEAR, R2 = R * R;
    recs.n = 0;
    const x0 = cellOf(p.x - R), x1 = cellOf(p.x + R), y0 = cellOf(p.y - R), y1 = cellOf(p.y + R);
    for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) {
      for (let i = head[cy * GN + cx]; i !== -1; i = nextIdx[i]) {
        if (i === pi) continue;
        const q = plist[i], ex = q.x - p.x, ey = q.y - p.y;
        if (ex * ex + ey * ey > R2) continue;
        if (!p.known.has(q.id)) { p.known.add(q.id); p.rel.begin(S_INFO).u32(q.id).str(q.name).end(); }
        recs.need(13);
        recs.b.writeUInt32LE(q.id, recs.n); recs.b.writeFloatLE(q.x, recs.n + 4); recs.b.writeFloatLE(q.y, recs.n + 8); recs.b[recs.n + 12] = q.flags;
        recs.n += 13;
      }
    }
    if (far && p.known.size) {
      leaves.length = 0;
      for (const id of p.known) {
        const q = players.get(id);
        if (q) { const ex = q.x - p.x, ey = q.y - p.y; if (ex * ex + ey * ey <= KEEP * KEEP) continue; }
        leaves.push(id);
      }
      for (let a = 0; a < leaves.length; a += 300) {
        const n = Math.min(300, leaves.length - a);
        p.rel.begin(S_LEAVE).u32(tick).u16(n);
        for (let j = 0; j < n; j++) { p.known.delete(leaves[a + j]); p.rel.u32(leaves[a + j]); }
        p.rel.end();
      }
    }
    sendTick(p);
  }
  // sessions that connected but have not said HELLO yet still get acks
  for (const map of sessByKey) for (const s of map.values()) {
    if (!s.player && !s.dead) sendHandshakeAck(s);
  }
}

function sendHandshakeAck(s) {
  const d = Buffer.allocUnsafe(DATA_HDR);
  d[0] = K_DATA; d.writeUInt32LE(s.id, 1); d.writeUInt32LE(s.recvNext, 5); d.writeUInt32LE(tick, 9);
  d.writeUInt32LE(s.sendSeq, 13); d[17] = 0; d[18] = 1; d.writeUInt16LE(0, 19);
  sockets[s.sock].send(d, s.port, s.addr);
}

// ------------------------------------------------------------------ boot
let bound = 0;
for (let i = 0; i < NPORTS; i++) {
  const sock = dgram.createSocket({ type: 'udp4', recvBufferSize: 8 << 20, sendBufferSize: 8 << 20 });
  sessByKey.push(new Map());
  sock.on('message', (d, r) => onMessage(i, d, r));
  sock.on('error', (e) => { console.error(`udp ${PORT + i}: ${e.message}`); process.exit(1); });
  sock.bind(PORT + i, '0.0.0.0', () => { if (++bound === NPORTS) start(); });
  sockets.push(sock);
}

function start() {
  console.log(`starcatch: UDP ${PORT}-${PORT + NPORTS - 1}, seed ${SEED}, hotspot (${hotX.toFixed(1)}, ${hotY.toFixed(1)})`);
  const begin = process.hrtime.bigint();
  let lastLog = 0;
  const loop = () => {
    const elapsed = Number(process.hrtime.bigint() - begin) / 1e6;
    let ran = 0;
    while (elapsed >= tick * TICK_MS && ran < 4) {
      const a = process.hrtime.bigint();
      doTick();
      const ms = Number(process.hrtime.bigint() - a) / 1e6;
      if (tick - lastLog >= 200) { lastLog = tick; console.log(`tick ${tick} players ${players.size} tick_ms ${ms.toFixed(2)}`); }
      tick++;
      ran++;
    }
    const wait = tick * TICK_MS - Number(process.hrtime.bigint() - begin) / 1e6;
    setTimeout(loop, Math.max(0, wait - 0.5));
  };
  loop();
}

process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
