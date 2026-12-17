/*
 * Xenofauna game extension codec, browser side, v3.
 *
 * The game layer sits on top of the frozen core frames in proto.js and reuses
 * the same envelope: u16 little-endian length (opcode included), u8 opcode,
 * payload. The browser always opts in with GAME_HELLO; the official bots never
 * do, so they see no extension frames at all. Layouts are frozen in
 * EXTENSIONS.md and match internal/game/ext.go byte for byte.
 *
 * Loaded as a classic script after proto.js; also exports CommonJS for
 * `node --test`.
 */
(function (root) {
  'use strict';

  const OP = {
    GAME_HELLO: 0xa0, // client to server, empty payload
    SCAN: 0xa3,       // client to server, u32 sequence
  };

  const SERVER = {
    GAME_ACK: 0xa0, // u8 version, u8 flags
    SPECIES: 0xa1,
    SCAN: 0xa2,
    CODEX: 0xa4,
    BEACON: 0xa5,
    FIRST: 0xa6,    // u8 count, count * (kind, variant, name length, name)
  };

  const GAME_ACK = SERVER.GAME_ACK;
  const ACK_BYTES = 2;   // u8 version, u8 flags
  const SCAN_BYTES = 4;  // u32 seq
  const decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder() : null;

  function decodeName(bytes) {
    if (decoder) return decoder.decode(bytes);
    let out = '';
    for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
    return out;
  }

  /** Decode server 0xA6 FIRST. Malformed payloads return null. */
  function decodeFirst(payload) {
    if (!payload || payload.length < 1) return null;
    const count = payload[0];
    if (count > 9) return null;
    let p = 1;
    const entries = [];
    for (let i = 0; i < count; i++) {
      if (p + 3 > payload.length) return null;
      const kind = payload[p];
      const variant = payload[p + 1];
      const nameLen = payload[p + 2];
      p += 3;
      if (kind > 2 || variant > 2 || nameLen < 1 || nameLen > 16 || p + nameLen > payload.length) return null;
      entries.push({ kind: kind, variant: variant, name: decodeName(payload.subarray(p, p + nameLen)) });
      p += nameLen;
    }
    if (p !== payload.length) return null;
    return { entries: entries };
  }

  function frame(op, payload) {
    const body = payload || new Uint8Array(0);
    const out = new Uint8Array(3 + body.length);
    new DataView(out.buffer).setUint16(0, 1 + body.length, true);
    out[2] = op;
    out.set(body, 3);
    return out;
  }

  /** Opt this session into the game. Idempotent on the server. */
  function encodeGameHello() {
    return frame(OP.GAME_HELLO, null);
  }

  /** Request one scan. The client owns seq and must never send 0. */
  function encodeScan(seq) {
    const payload = new Uint8Array(SCAN_BYTES);
    new DataView(payload.buffer).setUint32(0, seq >>> 0, true);
    return frame(OP.SCAN, payload);
  }

  /** Decode a server GAME_ACK. Short payloads return null. */
  function decodeGameAck(payload) {
    if (!payload || payload.length < ACK_BYTES) return null;
    return { version: payload[0], flags: payload[1] };
  }

  const api = {
    OP,
    SERVER,
    GAME_ACK,
    ACK_BYTES,
    SCAN_BYTES,
    frame,
    encodeGameHello,
    encodeScan,
    decodeGameAck,
    decodeFirst,
  };

  root.XenoExt = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
