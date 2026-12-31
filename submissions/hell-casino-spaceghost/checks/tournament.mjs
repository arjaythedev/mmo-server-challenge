// Node 22+. Run against the challenge bridge of an isolated test server.
import { TipReader } from "../web/tips.js";
import assert from "node:assert/strict";
const endpoint = new URL("ws", process.argv[2] || "http://127.0.0.1:8090/");
endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:";
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, what) {
  for (let i = 0; i < 130; i++) {
    if (check()) return;
    await delay(40);
  }
  throw Error("Timed out: " + what);
}
class Passenger {
  constructor(name) {
    this.name = name;
    this.socket = new WebSocket(endpoint);
    this.socket.binaryType = "arraybuffer";
    this.seq = 0;
    this.useSeq = 0;
    this.moveSeq = 0;
    this.chips = -1;
    this.events = [];
    this.states = [];
    this.pops = [];
    const tips = new TipReader();
    const recordTip = (actor, hit, tick) => this.pops.push([actor, hit, tick]);
    this.known = new Set();
    let pending = Buffer.alloc(0);
    this.socket.onopen = () =>
      this.frame(1, Buffer.concat([Buffer.of(name.length), Buffer.from(name)]));
    this.chat = [];
    this.chatErrors = [];
    this.socket.onerror = () => {};
    this.socket.onmessage = (e) => {
      pending = Buffer.concat([pending, Buffer.from(e.data)]);
      while (pending.length >= 3) {
        const n = pending.readUInt16LE();
        if (pending.length < n + 2) break;
        const op = pending[2],
          b = pending.subarray(3, n + 2);
        pending = pending.subarray(n + 2);
        if (op === 0xab) {
          const n = b[5];
          this.chat.push([b[0], b.readUInt32LE(1), b.toString("utf8", 6, 6 + n), b.toString("utf8", 6 + n)]);
        }
        if (op === 0x88 && b[0] === 0xaa) this.chatErrors.push(b[1]);
        if (op === 0x81) this.id = b.readUInt32LE();
        if (op === 0x87) {
          this.x = b.readFloatLE(8);
          this.y = b.readFloatLE(12);
        }
        if (op === 0x84) this.known.add(b.readUInt32LE());
        tips.read(op, new DataView(b.buffer, b.byteOffset, b.byteLength), this.id, recordTip);
        if (op === 0xa1) this.chips = b.readUInt32LE();
        if (op === 0xa2) {
          this.state = {
            rev: b.readUInt32LE(),
            kind: b[4],
            phase: b[5],
            hand: b[6],
            street: b[7],
            who: b[8],
            turn: b[9],
            raised: b[10],
            ready: b[11],
            leg: b[44],
            other: b.readUInt32LE(48),
            cards: [...b.subarray(33, 38)],
            foe: [...b.subarray(38, 43)],
            board: [...b.subarray(28, 33)],
          };
          this.states.push(this.state);
          this.chips = b.readUInt32LE(52);
        }
        if (op === 0xa3) {
          this.events.push(b[0]);
          this.chips = b.readUInt32LE(4);
        }
      }
    };
  }
  frame(op, payload) {
    const f = Buffer.alloc(3 + payload.length);
    f.writeUInt16LE(payload.length + 1);
    f[2] = op;
    payload.copy(f, 3);
    this.socket.send(f);
  }
  cmd(verb, arg = 0, lane = 1) {
    const f = Buffer.alloc(11);
    f.writeUInt32LE(++this.seq);
    f[4] = verb;
    f[5] = arg;
    f[6] = lane;
    f.writeUInt32LE(this.state?.rev || 0, 7);
    this.frame(0xa0, f);
    return f;
  }
  close() {
    this.socket.close();
  }
  move(dx, dy) {
    const f = Buffer.alloc(12);
    f.writeUInt32LE(++this.moveSeq);
    f.writeFloatLE(dx, 4);
    f.writeFloatLE(dy, 8);
    this.frame(2, f);
  }
  pop(id) {
    const f = Buffer.alloc(4);
    f.writeUInt32LE(id);
    this.frame(0xa4, f);
    const use = Buffer.alloc(4);
    use.writeUInt32LE(++this.useSeq);
    this.frame(3, use);
  }
}
for (const kind of [0, 1]) {
  const party = Array.from(
    { length: 4 },
    (_, i) => new Passenger("Guest" + kind + i),
  );
  try {
    await until(
      () => party.every((p) => p.chips === 100),
      "four welcome wallets",
    );
    let tipper, target;
    await until(() => {
      tipper = party.find((p) => party.some((q) => p.known.has(q.id)));
      target = party.find((q) => tipper?.known.has(q.id));
      return target;
    }, "two nearby passengers");
    tipper.pop(target.id);
    tipper.pop(target.id);
    await until(
      () => tipper.pops.length && target.pops.length,
      "confetti reached both passengers",
    );
    await delay(250);
    assert.deepEqual(tipper.pops, target.pops);
    assert.deepEqual(tipper.pops[0].slice(0, 2), [tipper.id, target.id]);
    for (const p of party) {
      assert.equal(p.pops.length, p === tipper || p === target ? 1 : 0);
      assert.equal(p.chips, 100);
    }
    for (const p of party) p.cmd(3, kind);
    await until(() => party.every((p) => p.state?.leg === 1), "two semifinals");
    await delay(1100);
    tipper.pop(target.id);
    await delay(180);
    assert.equal(tipper.pops.length, 1);
    assert.equal(target.pops.length, 1);
    for (const p of party) {
      assert.equal(p.chips, 75);
      assert.equal(p.state.foe[0], 255);
      if (kind === 0) {
        assert(p.state.foe.every((c) => c === 255));
        assert(p.state.board.every((c) => c === 255));
      } else assert.notEqual(p.state.foe[1], 255);
    }
    const a = party[0],
      b = party.find((p) => p.id === a.state.other);
    const c = party.find((p) => p !== a && p !== b),
      d = party.find((p) => p.id === c.state.other);
    // The challenge movement lane stays active at a table. Separate the
    // opponents to prove their private chat uses the seat, not floor range.
    await until(() => Number.isFinite(a.x) && Number.isFinite(b.x), "two self positions");
    if (Math.hypot(a.x - b.x, a.y - b.y) <= 170) {
      b.move(a.x < 5000 ? 1 : -1, 0);
      await until(() => Math.hypot(a.x - b.x, a.y - b.y) > 170, "separate opponents");
      b.move(0, 0);
    }
    a.frame(0xaa, Buffer.from([1, 0xc0, 0xaf]));
    await until(() => a.chatErrors.includes(1), "malformed table speech rejected");
    a.frame(0xaa, Buffer.concat([Buffer.of(1), Buffer.from("Votre jeu ♦")]));
    await until(() => a.chat.length && b.chat.length, "two-seat private table speech");
    assert.deepEqual(a.chat, b.chat);
    assert.deepEqual(a.chat[0], [1, a.id, a.name, "Votre jeu ♦"]);
    a.frame(0xaa, Buffer.from([1, 101]));
    await until(() => a.chatErrors.includes(2), "speaker cooldown");
    c.frame(0xaa, Buffer.from([0, 101]));
    await until(() => c.chatErrors.includes(3), "seated speaker cannot address promenade");
    assert.equal(c.chat.length + d.chat.length, 0);
    assert.equal(b.chat.length, 1);
    const maximum = "♦".repeat(40);
    b.frame(0xaa, Buffer.concat([Buffer.of(1), Buffer.from(maximum + "!")]));
    await until(() => b.chatErrors.includes(1), "121-byte message rejected");
    b.frame(0xaa, Buffer.concat([Buffer.of(1), Buffer.from(maximum)]));
    await until(() => a.chat.length === 2 && b.chat.length === 2, "120-byte message delivered");
    assert.deepEqual(a.chat[1], [1, b.id, b.name, maximum]);
    assert.equal(c.chat.length + d.chat.length, 0);
    // Play all four streets in one semifinal; exercise raises, calls and duplicate commands.
    let moves = 0;
    while (a.state.phase === 1) {
      const player = a.state.turn === a.state.who ? a : b;
      const rev = player.state.rev;
      const command = player.cmd(
        4,
        moves === 0 ? 2 : player.state.raised ? 4 : 0,
        1,
      );
      player.frame(0xa0, command);
      moves++;
      await until(
        () => a.state.rev > rev && b.state.rev > rev,
        "new street or action",
      );
      if (moves > 12) throw Error("Hand failed to complete");
    }
    assert.equal(a.state.phase, 2);
    assert.equal(a.state.hand, 1);
    for (const p of [a, b]) assert.notEqual(p.state.foe[0], 255);
    a.cmd(5, 1, 0);
    b.cmd(5, 0, 0);
    await until(
      () => a.state.hand === 2 && b.state.hand === 2,
      "both simultaneous upgrades",
    );
    // A forfeit advances the opponent. A disconnected semifinalist also releases their seat.
    b.cmd(6);
    await until(() => a.events.includes(4), "first finalist");
    d.close();
    await until(
      () => a.state.leg === 2 && c.state.leg === 2,
      "final starts after disconnect",
    );
    assert.equal(a.state.other, c.id);
    a.cmd(6);
    await until(() => c.events.includes(6), "champion purse");
    assert.equal(c.chips, 175);
    console.log(
      (kind ? "Stud" : "Hold’em") +
        " four-player bracket, private UTF-8 chat, hidden cards, raises, upgrades, disconnect and 100-chip purse passed",
    );
  } finally {
    party.forEach((p) => p.close());
  }
}
