// The wire protocol (docs/PROTOCOL.md core + AGI is here, bro extensions) over the bridge's WebSocket.
const enc = new TextEncoder(), dec = new TextDecoder();

export const RENT_MSG = ['', '', 'One rental every 10 s', 'Not enough cash for the fare', 'Not available'];
export const BUY_MSG = ['', 'Your rank can\'t buy this yet', 'Not enough cash', 'Slow down a little', 'Not for sale', 'You have the most you can hold'];
export const C = { HELLO: 1, MOVE: 2, USE: 3, LAYER: 4, OPP_CLAIM: 0xa0, GAME_FINISH: 0xa1, DUEL_INVITE: 0xa2, DUEL_ANSWER: 0xa3, DUEL_PROGRESS: 0xa4, DUEL_QUIT: 0xa5, GAME_INPUTS: 0xa6, CHAT: 0xa8, INSPECT: 0xa9, CANDLES: 0xaa, BOARD: 0xab, TRADE: 0xac, RENT: 0xad, EMOTE: 0xae, HQ_SET: 0xaf, HQ_VISIT: 0xb0, BUY: 0xb1, HQ_COLLECT: 0xb2, USE_ITEM: 0xb3, STAFF: 0xb4, RIDE_START: 0xb5, RIDE_END: 0xb6, DUEL_CONFIRM: 0xb7 };
/** HypePad pushes (C.SUB / C.UNSUB): MARKET takes a timeframe index, TOP takes BY. */
export const BY = { lp: 0, cash: 1 };
/** Testing only: ?lag=80 delays everything this client sends by 80 ms, like a far-away server. */
const LAG = +(globalThis.location?.search?.match(/[?&]lag=(\d+)/)?.[1] || 0);
export const REASON = { 1: 'busy', 2: 'too far', 3: 'taken', 4: 'expired', 5: 'declined', 6: 'not found', 7: 'invalid', 8: 'tired', 9: 'stake too big' };
export const TIRED = 8;

class W {
  constructor(op) { this.b = []; this.op = op; }
  u8(v) { this.b.push(v & 255); return this; }
  u16(v) { this.b.push(v & 255, (v >> 8) & 255); return this; }
  u32(v) { this.b.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255); return this; }
  u64(v) { if (typeof v === 'bigint') return this.u32(Number(v & 0xffffffffn)).u32(Number(v >> 32n)); return this.u32(v % 4294967296).u32(Math.floor(v / 4294967296)); }
  f32(v) { this.b.push(...new Uint8Array(new Float32Array([v]).buffer)); return this; }
  str(s) { const a = enc.encode(s).slice(0, 255); this.b.push(a.length, ...a); return this; }
  bytes() { const n = this.b.length + 1; return new Uint8Array([n & 255, n >> 8, this.op, ...this.b]); }
}

class R {
  constructor(dv, p) { this.dv = dv; this.p = p; }
  u8() { return this.dv.getUint8(this.p++); }
  u16() { const v = this.dv.getUint16(this.p, true); this.p += 2; return v; }
  u32() { const v = this.dv.getUint32(this.p, true); this.p += 4; return v; }
  i32() { const v = this.dv.getInt32(this.p, true); this.p += 4; return v; }
  u64() { const lo = this.u32(), hi = this.u32(); return hi * 4294967296 + lo; }
  u64n() { const v = this.dv.getBigUint64(this.p, true); this.p += 8; return v; }
  f32() { const v = this.dv.getFloat32(this.p, true); this.p += 4; return v; }
  str() { const n = this.u8(), s = dec.decode(new Uint8Array(this.dv.buffer, this.dv.byteOffset + this.p, n)); this.p += n; return s; }
}

const candle = r => ({ t: r.u32(), o: r.u64(), h: r.u64(), l: r.u64(), c: r.u64(), v: r.u64() });
const row = r => ({ id: r.u32(), name: r.str(), rank: r.u8(), rp: r.u32(), earned: r.u64() });
const list = (r, f) => Array.from({ length: r.u16() }, () => f(r));
const record = r => ({ pitchWon: r.u16(), pitchLost: r.u16(), raids: r.u16(), hires: r.u16(), duelWon: r.u16(), duelLost: r.u16(), bestWpm: r.u16() });

const DECODE = {
  0x81: ['welcome', r => ({ id: r.u32(), tick: r.u32(), x: r.f32(), y: r.f32(), name: r.str() })],
  0x82: ['state', r => { const tick = r.u32(), n = r.u16(), recs = []; for (let i = 0; i < n; i++) recs.push({ id: r.u32(), x: r.f32(), y: r.f32(), flags: r.u8() }); return { tick, recs }; }],
  0x83: ['leave', r => { r.u32(); const n = r.u16(), ids = []; for (let i = 0; i < n; i++) ids.push(r.u32()); return { ids }; }],
  0x84: ['info', r => ({ id: r.u32(), name: r.str() })],
  0x85: ['result', r => ({ seq: r.u32(), outcome: r.u16(), balance: r.u64() })],
  0x86: ['hotspot', r => ({ tick: r.u32(), x: r.f32(), y: r.f32(), r: r.f32() })],
  0x87: ['tickEnd', r => ({ tick: r.u32(), seq: r.u32(), x: r.f32(), y: r.f32(), flags: r.u8() })],
  0x88: ['reject', r => ({ op: r.u8(), reason: r.u8() })],
  0xa0: ['company', r => ({ cash: r.u64(), rp: r.u32(), rank: r.u8(), oppSeed: r.u32(), earned: r.u64(), ...record(r) })],
  0xa1: ['gameStart', r => ({ id: r.u32(), kind: r.u8(), seed: r.u32(), steps: r.u16(), demoDay: r.u8() })],
  0xa2: ['gameResult', r => ({ id: r.u32(), kind: r.u8(), grade: r.u8(), cash: r.i32(), lp: r.i32(), interns: r.u16(), devs: r.u16(), lawsuits: r.u16(), maxCombo: r.u16() })],
  0xa3: ['chat', r => ({ from: r.u32(), text: r.str() })],
  0xa4: ['gameReject', r => ({ reason: r.u8() })],
  0xa5: ['duelOffer', r => ({ from: r.u32(), name: r.str(), rank: r.u8(), rp: r.u32(), stake: r.u64() })],
  0xa7: ['duelStart', r => ({ opp: r.u32(), name: r.str(), rank: r.u8(), rp: r.u32(), countdown: r.u16(), timeout: r.u16(), text: r.str(), myStake: r.u64(), oppStake: r.u64(), mult: r.u8() })],
  0xa8: ['duelOpp', r => ({ chars: r.u16(), wpm: r.u16() })],
  0xa9: ['duelEnd', r => ({ result: r.u8(), lp: r.i32(), reason: r.u8(), wpm: r.u16(), cash: r.i32(), mult: r.u8() })],
  0xaa: ['duelDeclined', r => ({ id: r.u32(), reason: r.u8() })],
  0xab: ['inspectCard', r => ({ id: r.u32(), name: r.str(), rank: r.u8(), rp: r.u32(), earned: r.u64(), ...record(r) })],
  0xbb: ['duelTerms', r => ({ opp: r.u32(), mine: r.u64(), theirs: r.u64() })],
  0xba: ['ticker', r => ({ ref: r.u64(), cash: r.u64n(), tokens: r.u64n() })],
  0xac: ['market', r => ({ price: r.u64(), ref: r.u64(), poolCash: r.u64n(), poolTokens: r.u64n(), supply: r.u64n(), mine: r.u64n(), feeBps: r.u16(), maxMoveBps: r.u16() })],
  0xad: ['candles', r => ({ tf: r.u8(), flags: r.u8(), candles: list(r, candle) })],
  0xae: ['fills', r => ({ fills: list(r, r => ({ t: r.u32(), side: r.u8(), price: r.u64(), cash: r.u64(), tokens: r.u64n() })) })],
  0xaf: ['trade', r => ({ req: r.u32(), status: r.u8(), side: r.u8(), amountIn: r.u64n(), amountOut: r.u64n(), cash: r.u64(), tokens: r.u64n() })],
  0xb0: ['board', r => ({ by: r.u8(), online: r.u16(), top: list(r, row), pos: r.u16(), me: row(r) })],
  0xb1: ['energy', r => ({ value: r.u16(), max: r.u16(), regenMs: r.u32(), nextMs: r.u32() })],
  0xb3: ['hqLayout', r => { const id = r.u32(), name = r.str(), room = r.u8(), n = r.u8(); return { id, name, room, items: Array.from({ length: n }, () => [r.u8(), r.u8(), r.u8()]) }; }],
  0xb2: ['rent', r => ({ status: r.u8(), vehicle: r.u8(), fare: r.u64(), cash: r.u64() })],
  0xb8: ['staff', r => { const flags = r.u8(), seats = r.u16(), list = r.u8(), n = r.u16(); return { flags, seats, list, people: Array.from({ length: n }, () => ({ id: r.u16(), tier: r.u8(), cost: r.u32(), income: r.u32() })) }; }],
  0xb5: ['buy', r => ({ status: r.u8(), kind: r.u8(), item: r.u8(), cash: r.u64() })],
  0xb6: ['owned', r => { const list = () => Array.from({ length: r.u8() }, () => r.u8()); return { furniture: list(), held: list() }; }],
  0xb7: ['hqStats', r => ({ incomePerMin: r.u64(), energyPerHour: r.u32(), energyMax: r.u32(), regenPct: r.u16(), incomePct: r.u16(), cashReady: r.u64(), energyReady: r.u32() })],
};

/** Emits one event per server message, named as in DECODE ('welcome', 'state', ...), plus 'open' and 'close'. */
export class Net extends EventTarget {
  connect(name) {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    this.rx = new Uint8Array(0);
    this.ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws.binaryType = 'arraybuffer';
    this.ws.onopen = () => { this.send(C.HELLO, w => w.str(name)); this.emit('open'); };
    this.ws.onmessage = e => this.onBytes(new Uint8Array(e.data));
    this.ws.onclose = () => this.emit('close');
  }
  close() { if (this.ws) { this.ws.onclose = null; this.ws.close(); this.ws = null; } }
  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  send(op, fill = () => {}) {
    if (this.ws?.readyState !== 1) return;
    const w = new W(op); fill(w);
    const bytes = w.bytes();
    if (LAG) setTimeout(() => this.ws?.readyState === 1 && this.ws.send(bytes), LAG); else this.ws.send(bytes);
  }
  onBytes(chunk) {
    const buf = new Uint8Array(this.rx.length + chunk.length);
    buf.set(this.rx); buf.set(chunk, this.rx.length);
    const dv = new DataView(buf.buffer);
    let p = 0;
    while (buf.length - p >= 2) {
      const len = dv.getUint16(p, true);
      if (buf.length - p - 2 < len) break;
      const d = DECODE[buf[p + 2]];
      if (d) { try { this.emit(d[0], d[1](new R(dv, p + 3))); } catch (e) { console.error('bad frame', buf[p + 2], e); } }
      p += 2 + len;
    }
    this.rx = buf.slice(p);
  }

  move(seq, dx, dy) { this.send(C.MOVE, w => w.u32(seq).f32(dx).f32(dy)); }
  layer(seq, layer) { this.send(C.LAYER, w => w.u32(seq).u8(layer)); }
  claim(id) { this.send(C.OPP_CLAIM, w => w.u64(id)); }
  /** Long games go in pieces of 400 inputs (a reliable UDP message is 1300 bytes); the last piece rides on GAME_FINISH. */
  finish(id, endStep, inputs) {
    const PIECE = 400;
    let at = 0;
    for (; inputs.length - at > PIECE; at += PIECE) this.send(C.GAME_INPUTS, w => { w.u32(id).u16(PIECE); for (const [s, v] of inputs.slice(at, at + PIECE)) w.u16(s).u8(v); });
    const rest = inputs.slice(at);
    this.send(C.GAME_FINISH, w => { w.u32(id).u16(endStep).u16(rest.length); for (const [s, v] of rest) w.u16(s).u8(v); });
  }
  duelInvite(id, stake = 0) { this.send(C.DUEL_INVITE, w => w.u32(id).u64(stake)); }
  duelAnswer(from, accept, stake = 0) { this.send(C.DUEL_ANSWER, w => w.u32(from).u8(accept ? 1 : 0).u64(stake)); }
  duelProgress(chars) { this.send(C.DUEL_PROGRESS, w => w.u16(chars)); }
  duelQuit() { this.send(C.DUEL_QUIT); }
  chat(text) { this.send(C.CHAT, w => w.str(text)); }
  inspect(id) { this.send(C.INSPECT, w => w.u32(id)); }
  candles(tf) { this.send(C.CANDLES, w => w.u8(tf)); }
  board(by) { this.send(C.BOARD, w => w.u8(by)); }
  /** side 0 buy (amountIn = cash, $1K units) or 1 sell (amountIn = token base units); BigInt or Number. */
  trade(req, side, amountIn, minOut) { this.send(C.TRADE, w => w.u32(req).u8(side).u64(amountIn).u64(minOut)); }
  rent(vehicle) { this.send(C.RENT, w => w.u8(vehicle)); }
  buy(kind, item) { this.send(C.BUY, w => w.u8(kind).u8(item)); }
  hqCollect(take) { this.send(C.HQ_COLLECT, w => w.u8(take ? 1 : 0)); }
  useItem(item) { this.send(C.USE_ITEM, w => w.u8(item)); }
  staff(action, ids) { for (let k = 0; k < ids.length || k === 0; k += 100) { const part = ids.slice(k, k + 100); this.send(C.STAFF, w => { w.u8(action).u8(part.length); for (const id of part) w.u16(id); }); if (!ids.length) break; } }
  duelConfirm(ok) { this.send(C.DUEL_CONFIRM, w => w.u8(ok ? 1 : 0)); }
  rideEnd() { this.send(C.RIDE_END, () => {}); }
  rideStart(vehicle, x, y) { this.send(C.RIDE_START, w => w.u8(vehicle).f32(x).f32(y)); }
  emote(meme) { this.send(C.EMOTE, w => w.u8(meme)); }
  hqSet(items) { this.send(C.HQ_SET, w => { w.u8(items.length); for (const [i, x, y] of items) w.u8(i).u8(x).u8(y); }); }
  hqVisit(id) { this.send(C.HQ_VISIT, w => w.u32(id)); }
}
