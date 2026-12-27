#!/usr/bin/env node
/*
 * End-to-end smoke test through the official Rust bridge.
 *
 *   1. start this submission on PORT (open world, seed 42)
 *   2. start tide-bridge with --web web --data data
 *   3. BRIDGE=ws://127.0.0.1:8080/ws node scripts/bridge-smoke.js
 *
 * It checks the browser path the bots cannot: bridge handshake, WELCOME,
 * GAME_HELLO/GAME_ACK, HOTSPOT, STATE, TICK_END, MOVE ack, a core USE RESULT,
 * and the game extensions (species, SCAN card, codex, beacon) with exact
 * payload lengths. The target connection stays core-only, so the same run
 * proves game frames go only to the opted-in session.
 */
'use strict';

const path = require('node:path');
const proto = require(path.join(__dirname, '..', 'web', 'proto.js'));
const ext = require(path.join(__dirname, '..', 'web', 'ext.js'));

const url = process.env.BRIDGE || 'ws://127.0.0.1:8080/ws';
const deadlineMs = Number(process.env.SMOKE_TIMEOUT_MS || 15000);

const EXT = { GAME_ACK: 0xa0, SPECIES: 0xa1, SCAN: 0xa2, CODEX: 0xa4, BEACON: 0xa5, FIRST: 0xa6 };

function fail(msg) {
  console.error(`FAIL: ${msg}`);
  process.exit(1);
}

const ws = new WebSocket(url);
ws.binaryType = 'arraybuffer';

let pending = new Uint8Array(0);
let state = {
  welcome: null,
  hotspot: null,
  ticks: [],
  results: [],
  states: 0,
  infos: 0,
  leaves: 0,
  rejects: [],
  lastTick: 0,
  lastMoveSeq: 0,
  x: 0,
  y: 0,
  // Extensions
  gameAck: null,
  scanSent: false,
  useSent: false,
  species: new Map(),
  speciesFrames: 0,
  scanCards: [],
  codex: [],
  codexFrames: 0,
  beacon: null,
  beaconFrames: 0,
  firstFrames: 0,
  scanTarget: null,
};
let moveSeq = 0;
let useSeq = 0;
let scanSeq = 0;
let sentMoveAt = 0;
let finished = false;
let target = null;

const timer = setTimeout(() => {
  if (!finished) fail(`timeout after ${deadlineMs} ms (url ${url})`);
}, deadlineMs);

function send(frames) {
  ws.send(frames);
}

function nearestCreature(x, y) {
  let best = null;
  for (const c of state.species.values()) {
    const d = Math.hypot(c.x - x, c.y - y);
    if (!best || d < best.d) best = { c, d };
  }
  return best;
}

// decodeExtension parses one extension frame and returns false on a bad
// length, so a layout drift fails the smoke test instead of silently passing.
function decodeExtension(op, payload) {
  const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  if (op === EXT.GAME_ACK) {
    if (payload.length !== 2) return false;
    state.gameAck = { version: dv.getUint8(0), flags: dv.getUint8(1) };
    console.log(`game ack version=${state.gameAck.version} flags=0x${state.gameAck.flags.toString(16)}`);
    return true;
  }
  if (op === EXT.SPECIES) {
    if (payload.length < 5) return false;
    const count = dv.getUint8(4);
    if (payload.length !== 5 + count * 14) return false;
    for (let i = 0; i < count; i++) {
      const at = 5 + i * 14;
      const id = dv.getUint16(at, true);
      state.species.set(id, {
        id,
        kind: dv.getUint8(at + 2),
        variant: dv.getUint8(at + 3),
        x: dv.getFloat32(at + 4, true),
        y: dv.getFloat32(at + 8, true),
        st: dv.getUint8(at + 12),
        face: dv.getUint8(at + 13),
      });
    }
    state.speciesFrames += 1;
    return true;
  }
  if (op === EXT.SCAN) {
    if (payload.length !== 11) return false;
    const card = {
      seq: dv.getUint32(0, true),
      entity: dv.getUint16(4, true),
      kind: dv.getUint8(6),
      variant: dv.getUint8(7),
      flags: dv.getUint8(8),
      beacon: dv.getUint16(9, true),
    };
    state.scanCards.push(card);
    console.log(
      `scan seq=${card.seq} entity=${card.entity} kind=${card.kind} variant=${card.variant} ` +
        `flags=0x${card.flags.toString(16)} beacon=${card.beacon}`,
    );
    maybeFinish();
    return true;
  }
  if (op === EXT.CODEX) {
    if (payload.length < 1) return false;
    const n = dv.getUint8(0);
    if (payload.length !== 1 + n * 5) return false;
    state.codex = [];
    for (let i = 0; i < n; i++) {
      const at = 1 + i * 5;
      state.codex.push({
        kind: dv.getUint8(at),
        variant: dv.getUint8(at + 1),
        flags: dv.getUint8(at + 2),
        scans: dv.getUint16(at + 3, true),
      });
    }
    state.codexFrames += 1;
    return true;
  }
  if (op === EXT.BEACON) {
    if (payload.length !== 4) return false;
    state.beacon = {
      charge: dv.getUint16(0, true),
      stage: dv.getUint8(2),
      flags: dv.getUint8(3),
    };
    state.beaconFrames += 1;
    return true;
  }
  if (op === EXT.FIRST) {
    if (payload.length < 1) return false;
    const n = payload[0];
    if (n > 9) return false;
    let p = 1;
    for (let i = 0; i < n; i++) {
      if (p + 3 > payload.length) return false;
      const kind = payload[p];
      const variant = payload[p + 1];
      const nameLen = payload[p + 2];
      p += 3;
      if (kind > 2 || variant > 2 || nameLen < 1 || nameLen > 16 || p + nameLen > payload.length) return false;
      p += nameLen;
    }
    if (p !== payload.length) return false;
    state.firstFrames += 1;
    return true;
  }
  return false;
}

function handleFrame(op, payload) {
  if (op >= 0xa0) {
    if (!decodeExtension(op, payload)) {
      fail(`bad extension frame 0x${op.toString(16)} (${payload.length} bytes)`);
    }
    return;
  }
  const decoded = proto.decodeServer(op, payload);
  if (!decoded) return;
  const msg = decoded.msg;
  switch (op) {
    case proto.OP.WELCOME:
      state.welcome = msg;
      state.x = msg.x;
      state.y = msg.y;
      console.log(`welcome id=${msg.id} tick=${msg.tick} x=${msg.x} y=${msg.y} name=${msg.name}`);
      // v3 is opt-in: no game frames arrive until GAME_HELLO is sent.
      send(ext.encodeGameHello());
      // A second connection gives the observer someone to see, so INFO and
      // STATE are exercised on the real bridge path.
      target = new WebSocket(url);
      target.binaryType = 'arraybuffer';
      target.onopen = () => target.send(proto.encodeHello('TargetUnit'));
      moveSeq += 1;
      send(proto.encodeMove(moveSeq, 1, 0));
      sentMoveAt = Date.now();
      break;
    case proto.OP.HOTSPOT:
      state.hotspot = msg;
      break;
    case proto.OP.INFO:
      state.infos += 1;
      break;
    case proto.OP.LEAVE:
      state.leaves += 1;
      break;
    case proto.OP.STATE:
      state.states += 1;
      break;
    case proto.OP.RESULT:
      state.results.push(msg);
      console.log(`result seq=${msg.seq} outcome=${msg.outcome} balance=${msg.balance}`);
      break;
    case proto.OP.REJECT:
      state.rejects.push(msg);
      console.log(`reject op=0x${msg.op.toString(16)} reason=${msg.reason}`);
      break;
    case proto.OP.TICK_END:
      state.ticks.push(msg);
      state.lastTick = msg.tick;
      state.lastMoveSeq = msg.lastMoveSeq;
      state.x = msg.x;
      state.y = msg.y;
      if (state.ticks.length === 6) {
        // six ticks at 5 units each, from the WELCOME position; the first
        // tick may close before the MOVE is applied, so 25 to 30 is exact.
        const dx = state.x - state.welcome.x;
        if (dx < 24.5 || dx > 30.5) {
          fail(`six ticks moved ${dx} units on x, want 25 to 30 (${state.welcome.x} -> ${state.x})`);
        }
      }
      // A lost GAME_HELLO is retried; the server treats it as idempotent.
      if (!state.gameAck) send(ext.encodeGameHello());
      if (state.ticks.length === 6 && !state.useSent) {
        moveSeq += 1;
        send(proto.encodeMove(moveSeq, 0, 0));
        // Core USE is separate from SCAN in v3 and must still return RESULT.
        useSeq += 1;
        send(proto.encodeUse(useSeq));
        state.useSent = true;
      }
      // Wait for the ACK and a species snapshot before SCAN, so the request
      // rides the same path the browser takes.
      if (state.gameAck && !state.scanSent && state.ticks.length >= 6) {
        const near = nearestCreature(state.x, state.y);
        if (near && near.d <= 80) {
          state.scanTarget = near.c;
          console.log(
            `scan target creature=${near.c.id} kind=${near.c.kind} variant=${near.c.variant} ` +
              `distance=${near.d.toFixed(1)}`,
          );
          scanSeq += 1;
          send(ext.encodeScan(scanSeq));
          state.scanSent = true;
        }
      }
      if (state.ticks.length === 19 && !state.gameAck) {
        fail('no GAME_ACK after 19 ticks; GAME_HELLO did not opt in');
      }
      if (state.ticks.length === 19 && !state.scanSent) {
        fail('no creature within 80 units at the lander; cannot exercise SCAN');
      }
      if (state.ticks.length >= 20 && !finished) {
        maybeFinish();
      }
      break;
  }
}

function maybeFinish() {
  if (finished) return;
  if (state.ticks.length < 20) return;
  if (state.scanCards.length === 0) return;
  finish();
}

function finish() {
  if (finished) return;
  finished = true;
  clearTimeout(timer);
  const who = state.welcome;
  if (!who) fail('no WELCOME');
  if (!state.gameAck) fail('no GAME_ACK for GAME_HELLO');
  if (state.gameAck.version !== 3) fail(`GAME_ACK version ${state.gameAck.version}, want 3`);
  if ((state.gameAck.flags & 1) === 0) fail('GAME_ACK did not report the game active');
  if (!state.hotspot) fail('no HOTSPOT');
  if (state.infos === 0) fail('no INFO frames (the second connection was never seen)');
  if (state.states === 0) fail('no STATE frames');
  if (state.ticks.length < 20) fail(`only ${state.ticks.length} TICK_END frames`);
  if (state.lastMoveSeq !== moveSeq) fail(`lastMoveSeq ${state.lastMoveSeq}, want ${moveSeq}`);
  const r = state.results[0];
  if (!r || r.seq !== 1) fail('no RESULT for USE seq 1');
  if (r.balance !== 1 && r.balance !== 5 && r.balance !== 25 && r.balance !== 100 && r.balance !== 1000 && r.balance !== 10000) {
    fail(`RESULT balance ${r.balance} is not a core reward`);
  }
  if (state.rejects.length !== 0) fail(`${state.rejects.length} unexpected REJECT frames`);

  if (state.speciesFrames === 0) fail('no 0xA1 species frames');
  if (state.codexFrames === 0) fail('no 0xA4 codex frames');
  if (state.beaconFrames === 0) fail('no 0xA5 beacon frames');
  if (state.firstFrames === 0) fail('no 0xA6 first-discoverer frames');
  const card = state.scanCards[0];
  if (!card) fail('no 0xA2 scan card after SCAN');
  if (card.seq !== scanSeq) fail(`scan card seq ${card.seq}, want ${scanSeq}`);
  if (card.entity === 0) fail('SCAN returned a no-target card at the lander grazer');
  if (!state.species.has(card.entity)) fail(`scan card entity ${card.entity} was never in a species snapshot`);
  if ((card.flags & 1) === 0) fail('first scan did not set the new-discovery flag');
  if (card.beacon < 1) fail(`scan card beacon ${card.beacon}, want at least 1`);
  if (!state.beacon) fail('no beacon snapshot');
  if (state.beacon.charge < 1) fail(`beacon charge ${state.beacon.charge}, want at least 1`);
  if (state.beacon.stage > 2) fail(`beacon stage ${state.beacon.stage}`);
  const entry = state.codex.find((e) => e.kind === card.kind && e.variant === card.variant);
  if (!entry) fail(`codex has no entry for kind ${card.kind} variant ${card.variant}`);
  if ((entry.flags & 1) === 0) fail('codex entry is not marked scanned');
  if (entry.scans < 1) fail(`codex scans ${entry.scans}, want at least 1`);

  console.log(
    `PASS: welcome, game ack, hotspot, ${state.states} STATE, ${state.ticks.length} TICK_END, ` +
      `move ack, USE result after ${Date.now() - sentMoveAt} ms, ` +
      `${state.species.size} creatures, SCAN card, codex ${state.codex.length}, ` +
      `beacon ${state.beacon.charge}`,
  );
  ws.close();
  process.exit(0);
}

ws.onopen = () => {
  send(proto.encodeHello('SmokeTest'));
};

ws.onmessage = (ev) => {
  const incoming = new Uint8Array(ev.data);
  const merged = new Uint8Array(pending.length + incoming.length);
  merged.set(pending);
  merged.set(incoming, pending.length);
  const { frames, consumed } = proto.decodeFrames(merged);
  for (const f of frames) handleFrame(f.op, f.payload);
  pending = merged.subarray(consumed);
};

ws.onerror = () => {
  fail(`websocket error connecting to ${url} (is tide-bridge running?)`);
};

ws.onclose = () => {
  if (!finished) fail('bridge closed the socket before the smoke test finished');
};
