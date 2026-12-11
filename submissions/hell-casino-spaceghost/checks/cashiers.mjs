// Run on an isolated challenge server through its stock WebSocket bridge.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

const endpoint = new URL("ws", process.argv[2] || "http://127.0.0.1:8090/");
endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:";

async function until(predicate, description, timeout = 5000) {
  const end = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() >= end) throw Error("Timed out waiting for " + description);
    await delay(15);
  }
}

class Passenger {
  seq = 0;
  seen = new Map();
  rejects = [];

  constructor(name) {
    this.socket = new WebSocket(endpoint);
    this.socket.binaryType = "arraybuffer";
    this.socket.onopen = () => this.send(1, Buffer.concat([Buffer.of(name.length), Buffer.from(name)]));
    let pending = Buffer.alloc(0);
    this.socket.onmessage = ({ data }) => {
      pending = Buffer.concat([pending, Buffer.from(data)]);
      while (pending.length >= 3) {
        const size = pending.readUInt16LE() + 2;
        if (pending.length < size) break;
        const op = pending[2], body = pending.subarray(3, size);
        pending = pending.subarray(size);
        if (op === 0x81) {
          this.id = body.readUInt32LE();
          this.spawn = [body.readFloatLE(8), body.readFloatLE(12)];
        }
        if (op === 0x86) this.cart = [body.readFloatLE(4), body.readFloatLE(8)];
        if (op === 0x82) {
          const tick = body.readUInt32LE();
          for (let i = 0; i < body.readUInt16LE(4); i++) {
            this.seen.set(body.readUInt32LE(6 + 13 * i), tick);
          }
        }
        if (op === 0x87) {
          this.tick = body.readUInt32LE();
          this.x = body.readFloatLE(8);
          this.y = body.readFloatLE(12);
          this.flags = body[16];
          this.layer = body[17];
        }
        if (op === 0x88) this.rejects.push([...body]);
      }
    };
  }
  send(op, body) {
    const frame = Buffer.alloc(3 + body.length);
    frame.writeUInt16LE(1 + body.length);
    frame[2] = op;
    body.copy(frame, 3);
    this.socket.send(frame);
  }
  move(x, y) {
    const body = Buffer.alloc(12);
    body.writeUInt32LE(++this.seq);
    body.writeFloatLE(x, 4);
    body.writeFloatLE(y, 8);
    this.send(2, body);
  }
  changeLayer(layer) {
    const body = Buffer.alloc(5);
    body.writeUInt32LE(++this.seq);
    body[4] = layer;
    this.send(4, body);
  }
  async walkTo(x, y) {
    let sentX = 0, sentY = 0;
    await until(() => {
      const dx = x - this.x, dy = y - this.y;
      const distance = Math.hypot(dx, dy);
      if (distance <= 4) return true;
      if (Math.abs(sentX - dx / distance) + Math.abs(sentY - dy / distance) > 0.001) {
        sentX = dx / distance;
        sentY = dy / distance;
        this.move(sentX, sentY);
      }
      return false;
    }, "arrival at the exchange", 60000);
    this.move(0, 0);
  }
}

const [clerk, guest] = ["Clerk", "Guest"].map((name) => new Passenger(name));
try {
  await until(() => clerk.layer === 0 && guest.layer === 0, "both passengers on foot");
  await until(() => clerk.cart && guest.cart, "the exchange location");
  for (const p of [clerk, guest]) {
    // A passenger may be up to 12 units from the desk on each axis.
    assert.ok(Math.hypot(p.spawn[0] - p.cart[0], p.spawn[1] - p.cart[1]) <= 3500 + Math.hypot(12, 12));
  }
  const rows = readFileSync(new URL("../terrain.txt", import.meta.url), "utf8").trimEnd().split(/\r?\n/).slice(2);
  const platform = (col, row) => rows[row]?.[col] === "3";
  const row = Math.floor(clerk.cart[1] / 25);
  let col = Math.floor(clerk.cart[0] / 25);
  assert.ok(platform(col, row));
  while (platform(col + 1, row)) col++;
  let top = row, bottom = row;
  while (platform(col, top - 1)) top--;
  while (platform(col, bottom + 1)) bottom++;
  const edge = 25 * (col + 1), cy = 25 * (top + bottom + 1) / 2;
  await Promise.all([clerk.walkTo(edge - 12, cy), guest.walkTo(edge - 12, cy)]);
  await until(() => clerk.flags === 0x80 && guest.flags === 0x80, "platform flags");
  clerk.changeLayer(1);
  await until(() => clerk.layer === 1, "step onto the platform");
  const start = clerk.tick;
  await until(() => clerk.seen.get(guest.id) > start && guest.seen.get(clerk.id) > start,
    "visibility in both directions across layers");
  assert.equal(guest.layer, 0);
  clerk.move(1, 1);
  await until(() => clerk.y > cy + 45, "slide along the platform edge");
  assert.ok(clerk.x >= edge - 5 && clerk.x < edge);
  clerk.changeLayer(0);
  await until(() => clerk.layer === 0 && clerk.x > edge + 10, "walk off the exchange");
  clerk.move(0, 0);
  clerk.changeLayer(1);
  await until(() => clerk.rejects.some(([op, reason]) => op === 4 && reason === 16), "LAYER rejection off the platform");
  assert.equal(clerk.flags, 0);
  assert.equal(clerk.layer, 0);
  console.log("Cashier platform entry, cross-layer visibility, edge slide, step down and rejection passed.");
} finally {
  clerk.socket.close();
  guest.socket.close();
}
