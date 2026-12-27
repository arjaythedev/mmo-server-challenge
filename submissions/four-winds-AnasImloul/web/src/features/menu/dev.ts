// Developer mode: the server says so (and which switches are on) only while it runs with FOURWINDS_DEV=1, in answer
// to a hello sent when you join. The settings' Developer tab reads and sets them through these commands.

import type { Context } from '../../core/context.js';

const CELL = 25;

export interface DevState { ready: boolean; on: number }

declare module '../../core/events.js' {
  interface GameEvents {
    /** The server's developer switches changed (or it said it runs in developer mode). */
    'dev:changed': void;
  }
}

declare module '../../core/commands.js' {
  interface GameCommands {
    'dev.state': () => DevState;
    'dev.set': (on: number) => void;
    'dev.all': () => void;
    'dev.fill': () => void;
    'dev.raid': () => void;
    'dev.bell': () => void;
  }
}

export function installDev({ bus, server, commands, prefs }: Context): void {
  const s: DevState = { ready: false, on: 0 };
  bus.on('player:joined', () => server.dev.hello());
  bus.on('net:dev', ({ on }) => { s.ready = true; s.on = on; bus.emit('dev:changed'); });
  commands.register('dev.state', () => ({ ...s }));
  commands.register('dev.set', (on) => server.dev.switches(on));
  commands.register('dev.all', () => server.dev.all());
  commands.register('dev.fill', () => server.dev.fill());
  commands.register('dev.raid', () => server.dev.raid());
  commands.register('dev.bell', () => server.dev.bell());
  bus.on('map:picked', ({ cx, cy }) => {
    if (s.ready && prefs.get('devTeleport')) server.dev.go(cx * CELL + CELL / 2, cy * CELL + CELL / 2, 0);
  });
}
