// Walking. Your position runs a few ticks ahead of the server's, by the round trip: the same core step from the last
// TICK_END with the keys held now. Layer switches walking makes (onto water or lava once learnt) go out from the
// server's position, where they'll be applied; climbing onto the rooftops is the layers feature's.

import type { Point } from '../../content/data.js';
import type { Context } from '../../core/context.js';
import { facingOf } from '../../world/facing.js';
import { glide } from '../../world/move.js';
import { aheadOf, predict, smooth, startOf, walkLayer, type Spot } from './predict.js';

/** Where you are and where you're heading. glide(state, now) is where you're drawn. */
export interface MovementState {
  /** The server's last word on where you are. */
  auth: Spot | null;
  /** Your drawn position glides from `from` to `to`, starting at `at`. */
  from: Point; to: Point; at: number;
  facing: number; aim?: number;
  /** From the last TICK_END's flags: throwing or casting, hurt. */
  swing?: boolean; hurt?: boolean;
  /** The last TICK_END: its tick and when it came. */
  clock: { tick: number; at: number };
  /** Round trip in ms, smoothed. */
  rtt: number;
  /** Where the player is steering: a unit vector, or zero. */
  dir: Point;
}

declare module '../../core/store.js' {
  interface GameState { movement: MovementState }
}

/** The least time between two layer switches you walk into. */
const WALK_LAYER_MS = 150;

declare module '../../core/events.js' {
  interface GameEvents {
    /** The server put you on another layer: onto the rooftops, the water, the lava, or back on foot. */
    'me:layer': { layer: number; from: number; x: number; y: number };
    /** Your position was corrected by a TICK_END. */
    'me:moved': void;
    /** The input's walking direction may have changed. */
    'input:steer': void;
  }
}

declare module '../../core/commands.js' {
  interface GameCommands {
    /** Asks to move to another layer, unless one was asked for within `gap` ms. True if it was sent. */
    'move.layer': (layer: number, gap: number) => boolean;
    /** How long ago a layer switch was last asked for, in ms. */
    'move.layerAge': () => number;
    /** Holds you where you stand (a menu that keeps the keys), or lets you walk again. */
    'move.hold': (on: boolean) => void;
  }
}

export const initialMovement = (): MovementState => ({ auth: null, from: [0, 0], to: [0, 0], at: 0, facing: 0, clock: { tick: 0, at: 0 }, rtt: 120, dir: [0, 0] });

export function installMovement({ server, bus, store, world, input, commands }: Context): void {
  const me = store.state.player, mv = store.own('movement');
  const ground = { get mask() { return world.terrain.mask; }, usable: (l: number) => world.usable(l) };
  let pending: { seq: number; at: number } | null = null, layerAt = 0, held = false;

  const layer = (l: number) => { server.layer(l); layerAt = performance.now(); };
  commands.register('move.layerAge', () => performance.now() - layerAt);
  commands.register('move.layer', (l, gap) => {
    if (performance.now() - layerAt < gap) return false;
    layer(l);
    return true;
  });

  bus.on('net:welcome', (m) => {
    Object.assign(mv, { auth: { x: m.x, y: m.y, layer: 0 }, from: [m.x, m.y], to: [m.x, m.y], at: performance.now() });
  });

  bus.on('net:tick', (m) => {
    const now = performance.now();
    mv.clock.tick = m.tick;
    mv.clock.at = now;
    if (pending && m.seq >= pending.seq) { mv.rtt = smooth(mv.rtt, now - pending.at); pending = null; }
    const was = mv.auth;
    if (was && m.layer !== was.layer) bus.emit('me:layer', { layer: m.layer, from: was.layer, x: m.x, y: m.y });
    mv.auth = { x: m.x, y: m.y, layer: m.layer };
    const f = m.flags;
    mv.swing = f.acting;
    mv.hurt = f.hurt;
    mv.facing = mv.dir[0] || mv.dir[1] ? mv.facing : f.facing;
    const [dx, dy] = mv.dir;
    if (dx || dy) {
      const want = walkLayer(ground, m.x, m.y, dx, dy, m.layer);
      if (want !== m.layer && world.usable(want) && now - layerAt > WALK_LAYER_MS) layer(want);
    }
    const to = predict(ground, m, mv.dir, aheadOf(mv.rtt));
    mv.from = startOf(glide(mv, now), to);
    mv.to = to;
    mv.at = now;
    bus.emit('me:moved');
  });

  const steer = () => {
    const next: Point = held ? [0, 0] : input.direction();
    if (next[0] === mv.dir[0] && next[1] === mv.dir[1]) return;
    mv.dir = [next[0], next[1]];
    if (next[0] || next[1]) { mv.facing = facingOf(next[0], next[1]); mv.aim = Math.atan2(next[1], next[0]); }
    if (me.joined) { const seq = server.move(next[0], next[1]); pending = { seq, at: performance.now() }; }
  };
  bus.on('input:steer', steer);
  commands.register('move.hold', (on) => { held = on; steer(); });
}
