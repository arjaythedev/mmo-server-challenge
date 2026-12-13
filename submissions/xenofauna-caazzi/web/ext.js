/*
 * Xenofauna game extension codec, browser side, v2.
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

  const GAME_ACK = 0xa0; // same opcode, server to client
  const ACK_BYTES = 2;   // u8 version, u8 flags
  const SCAN_BYTES = 4;  // u32 seq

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
    GAME_ACK,
    ACK_BYTES,
    SCAN_BYTES,
    frame,
    encodeGameHello,
    encodeScan,
    decodeGameAck,
  };

  root.XenoExt = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
