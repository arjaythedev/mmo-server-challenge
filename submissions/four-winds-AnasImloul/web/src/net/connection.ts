// The connection to the game over the bridge's WebSocket: the socket, frame reassembly and sequence numbers. It knows
// the frame format and nothing about the game: messages/ registers the server frames it reads (decoded into a typed
// event on the bus), names the client frames, and says how refusals are explained.

import type { Bus, EventName, GameEvents } from '../core/events.js';
import { Reader, Writer } from './codec.js';
import { reasonOf, type RejectReason } from './rejects.js';

/** HELLO opens a session; REJECT is the server refusing a client frame, by that frame's opcode. */
export const HELLO = 0x01, REJECT = 0x88;

/**
 * What a feature makes of a refusal of one of its frames: 'quiet' says nothing at all; true means it told the player
 * itself; false leaves it to the generic message.
 */
export type RejectOutcome = 'quiet' | boolean;

declare module '../core/events.js' {
  interface GameEvents {
    /** The server refused a client frame (not one a feature asked to keep quiet): the intent it carried, and why. */
    'net:rejected': { intent: string; reason: RejectReason; handled: boolean };
    'net:closed': void;
  }
}

export class Connection {
  private rx = new Uint8Array(0);
  private seqNo = 0;
  private ws: WebSocket | null = null;
  private readonly decoders = new Map<number, (r: Reader) => void>();
  private readonly refusals = new Map<number, (reason: number) => RejectOutcome>();
  private readonly intents = new Map<number, string>();

  constructor(private readonly bus: Bus) {
    this.receive(REJECT, (r) => {
      const op = r.u8(), reason = r.u8();
      const outcome = this.refusals.get(op)?.(reason) ?? false;
      if (outcome !== 'quiet') this.bus.emit('net:rejected', { intent: this.intents.get(op) ?? `0x${op.toString(16)}`, reason: reasonOf(reason), handled: outcome });
    });
  }

  /** Reads every server frame with this opcode. */
  receive(op: number, read: (r: Reader) => void): void {
    if (this.decoders.has(op)) throw new Error(`server opcode 0x${op.toString(16)} is read twice`);
    this.decoders.set(op, read);
  }

  /** Decodes every server frame with this opcode and emits it as the event `name`. */
  on<K extends EventName>(op: number, name: K, decode: (r: Reader) => GameEvents[K]): void {
    this.receive(op, (r) => (this.bus.emit as (n: K, p: GameEvents[K]) => number)(name, decode(r)));
  }

  /** Emits a decoded event, for a frame whose sub-operations decode to different events. */
  emitter(): <K extends EventName>(name: K, payload: GameEvents[K]) => void {
    return (name, payload) => { (this.bus.emit as (n: EventName, p: unknown) => number)(name, payload); };
  }

  /** Names client frames by the intent they carry ({ name: opcode }), for refusals. */
  name(intents: Readonly<Record<string, number>>): void { for (const [name, op] of Object.entries(intents)) this.intents.set(op, name); }

  /** How refusals of the client frame `op` are explained, by the server's reason code. */
  private onReject(op: number, fn: (reason: number) => RejectOutcome): void { this.refusals.set(op, fn); }

  /** How refusals of the frame carrying `intent` are explained, by the reason's name. */
  onRefused(intent: string, fn: (reason: RejectReason) => RejectOutcome): void {
    const op = [...this.intents].find(([, name]) => name === intent)?.[0];
    if (op === undefined) throw new Error(`no client frame carries the intent ${intent}`);
    this.onReject(op, (code) => fn(reasonOf(code)));
  }

  close(): void { this.ws?.close(); }

  connect(name: string, ready?: () => void): void {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = (this.ws = new WebSocket(`${proto}://${location.host}/ws`));
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      for (const f of this.opening) this.send(f());
      this.send(new Writer(HELLO).str(name));
      ready?.();
    };
    ws.onmessage = (e: MessageEvent<ArrayBuffer>) => this.bytes(new Uint8Array(e.data));
    ws.onclose = () => this.bus.emit('net:closed');
  }

  /** Frames sent as the socket opens, before HELLO. */
  private readonly opening: (() => Writer)[] = [];

  /** Sends `f()` each time the socket opens, just before HELLO. */
  beforeHello(f: () => Writer): void { this.opening.push(f); }

  /** A new frame to fill and send. */
  frame(op: number): Writer { return new Writer(op); }

  /** The next sequence number, for frames the server acknowledges in TICK_END. */
  seq(): number { return ++this.seqNo; }

  send(w: Writer): void { if (this.ws?.readyState === 1) this.ws.send(w.frame()); }

  private bytes(chunk: Uint8Array): void {
    const buf = new Uint8Array(this.rx.length + chunk.length);
    buf.set(this.rx);
    buf.set(chunk, this.rx.length);
    const dv = new DataView(buf.buffer);
    let p = 0;
    while (buf.length - p >= 2) {
      const len = dv.getUint16(p, true);
      if (buf.length - p - 2 < len) break;
      const op = buf[p + 2]!, read = this.decoders.get(op);
      if (read) {
        try { read(new Reader(dv, p + 3, p + 2 + len)); } catch (e) { console.error('bad frame', op.toString(16), e); }
      }
      p += 2 + len;
    }
    this.rx = buf.slice(p);
  }
}
