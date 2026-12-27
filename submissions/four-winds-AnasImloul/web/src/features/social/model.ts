// Talking, as rules: a line is counted in UTF-8 bytes, each channel has its own pace (say fast, clan slower, world
// slowest), '/c ', '/w ', '/s ' pick a channel; emotes come once a second; a rally waits out its cooldown. What the
// server says is turned into social:* events with names and clans for the views. This feature is the one writer of
// store.state.rally, the clan's live pings (the minimap draws them too).

import type { Point } from '../../content/data.js';
import { clanOf } from '../../content/fourwinds.js';
import type { Context } from '../../core/context.js';
import { TICK_MS } from '../../core/time.js';
import type { Channel, NewsKind } from '../../net/index.js';

export const CHANNELS: readonly Channel[] = ['say', 'clan', 'world'];
export const CHANNEL_NAME: Record<Channel, string> = { say: 'Say', clan: 'Clan', world: 'World' };

/** The server takes a say every 10 ticks and an emote every 20 (crates/server worker/ext.rs). */
const SAY_TICKS = 10, EMOTE_TICKS = 20;
/** How long a rally beacon stands, in ms. */
export const RALLY_MS = 8000;

export interface RallyPing { x: number; y: number; from: number; name: string; at: number; until: number }
export interface RallyState { pings: RallyPing[] }

declare module '../../core/store.js' {
  interface GameState { rally: RallyState }
}

/** A line of news, with the names and clans it is about (clan -1 when unknown). */
export interface News {
  kind: NewsKind | 'ko';
  a: string; aClan: number; b: string; bClan: number; n: number;
  /** For a raid: the boss's name; for a KO: the bounty taken. */
  extra: string;
  /** Rare and big: a banner too. */
  big: boolean;
  /** You are in it. */
  mine: boolean;
}

declare module '../../core/events.js' {
  interface GameEvents {
    /** A chat line for the log. */
    'social:line': { from: number; name: string; clan: number; channel: Channel; text: string; mine: boolean };
    /** A say line, as a bubble over the speaker's head (at, when in view). */
    'social:said': { id: number; text: string; at: Point | null; mine: boolean };
    /** Someone showed an emote (0 to 29) over their head. */
    'social:emote': { id: number; emote: number; at: Point | null; mine: boolean };
    /** A clanmate (or you) pinged a spot. */
    'social:rally': { ping: RallyPing; mine: boolean };
    /** A line or ping came too soon: wait ms more. */
    'social:slow': { what: Channel | 'emote' | 'rally'; wait: number };
    'social:news': News;
  }
}

declare module '../../core/commands.js' {
  interface GameCommands {
    /** Shows an emote over your head (0 to 29). */
    'social.emote': (emote: number) => void;
  }
}

export interface Chat {
  /** The most UTF-8 bytes a line may have. */
  max(): number;
  /** Keeps whole characters up to the limit: the server counts bytes, not letters. */
  clip(text: string): string;
  bytes(text: string): number;
  /** A leading /s, /c or /w picks the channel; the rest is the line. */
  parse(text: string, channel: Channel): { channel: Channel; text: string };
  /** How long before a line on this channel may go (ms), 0 when now. */
  wait(channel: Channel): number;
  /** Says a line; returns the wait (ms) when it's too soon and nothing was sent. */
  say(channel: Channel, text: string): number;
  /** Pings a spot for the clan; returns the wait when it's too soon. */
  rally(x: number, y: number): number;
}

export const initialRally = (): RallyState => ({ pings: [] });

const PREFIX: Record<string, Channel> = { '/s': 'say', '/c': 'clan', '/w': 'world', '/say': 'say', '/clan': 'clan', '/world': 'world' };

export function installSocial({ bus, store, server, game, commands }: Context): Chat {
  const me = store.state.player, rally = store.own('rally'), enc = new TextEncoder();
  const gap: Record<Channel, number> = { say: SAY_TICKS * TICK_MS, clan: game.chat.clan_every * TICK_MS, world: game.chat.world_every * TICK_MS };
  const said: Record<Channel, number> = { say: 0, clan: 0, world: 0 };
  let emotedAt = 0, ralliedAt = 0, lastChannel: Channel = 'say';

  const name = (id: number) => (id === me.id ? me.name : commands.run('ninjas.name', id) || 'A ninja');
  const clan = (id: number) => (id === me.id ? me.clan : commands.run('ninjas.clan', id) ?? -1);
  const at = (id: number) => commands.run('ninjas.at', id) ?? null;

  bus.on('net:chat', (m) => {
    const mine = m.from === me.id;
    bus.emit('social:line', { from: m.from, name: name(m.from), clan: m.channel === 'clan' && clan(m.from) < 0 ? me.clan : clan(m.from), channel: m.channel, text: m.text, mine });
    if (m.channel === 'say') bus.emit('social:said', { id: m.from, text: m.text, at: at(m.from), mine });
  });

  bus.on('net:emote', (m) => bus.emit('social:emote', { id: m.from, emote: m.emote, at: at(m.from), mine: m.from === me.id }));

  bus.on('net:rally', (m) => {
    const now = performance.now();
    const ping: RallyPing = { x: m.x, y: m.y, from: m.from, name: name(m.from), at: now, until: now + RALLY_MS };
    rally.pings = [...rally.pings.filter((p) => p.from !== m.from && p.until > now), ping];
    setTimeout(() => { rally.pings = rally.pings.filter((p) => p !== ping); }, RALLY_MS + 50);
    bus.emit('social:rally', { ping, mine: m.from === me.id });
  });

  bus.on('net:announce', (n) => {
    const base = { n: n.n, extra: '', big: false, mine: n.a === me.id || n.b === me.id };
    switch (n.kind) {
      case 'bounty-raised': bus.emit('social:news', { ...base, kind: n.kind, a: name(n.a), aClan: clan(n.a), b: '', bClan: -1 }); break;
      case 'bounty-claimed': bus.emit('social:news', { ...base, kind: n.kind, a: name(n.a), aClan: clan(n.a), b: name(n.b), bClan: clan(n.b), big: true }); break;
      case 'raid-begins': {
        const boss = game.oni.bosses[n.n] ?? game.oni.bosses[0];
        bus.emit('social:news', { ...base, kind: n.kind, a: '', aClan: -1, b: clanOf(game, n.b).name, bClan: n.b & 3, extra: boss?.name ?? 'An oni', big: true, mine: (n.b & 3) === me.clan });
        break;
      }
      case 'oni-falls': bus.emit('social:news', { ...base, kind: n.kind, a: '', aClan: -1, b: n.b ? name(n.b) : '', bClan: n.b ? clan(n.b) : -1 }); break;
      case 'village-reached': bus.emit('social:news', { ...base, kind: n.kind, a: '', aClan: -1, b: clanOf(game, n.b).name, bClan: n.b & 3, mine: (n.b & 3) === me.clan, big: (n.b & 3) === me.clan }); break;
      case 'duel-begins': bus.emit('social:news', { ...base, kind: n.kind, a: name(n.a), aClan: clan(n.a), b: name(n.b), bClan: clan(n.b) }); break;
      default: break;
    }
  });

  bus.on('combat:ko', (k) => {
    if (!k.by) return;
    bus.emit('social:news', {
      kind: 'ko', a: k.byName || name(k.by), aClan: k.byClan, b: k.victimName || name(k.victim), bClan: k.victimClan,
      n: k.bounty, extra: '', big: false, mine: k.mine || k.me,
    });
  });

  const slow = (what: Channel | 'emote' | 'rally', wait: number) => { bus.emit('social:slow', { what, wait }); return wait; };
  server.onReject('chat', (r) => (r === 'too-fast' ? (slow(lastChannel, gap[lastChannel]), true) : r === 'bad-input' ? 'quiet' : false));
  server.onReject('emote', (r) => (r === 'too-fast' ? 'quiet' : false));
  server.onReject('rally', (r) => (r === 'cooldown' ? (slow('rally', game.rally.cooldown * TICK_MS), true) : false));

  commands.register('social.emote', (emote) => {
    const now = performance.now(), wait = EMOTE_TICKS * TICK_MS - (now - emotedAt);
    if (!me.joined || emote < 0 || emote >= game.emotes) return;
    if (wait > 0) { slow('emote', wait); return; }
    emotedAt = now;
    server.emote(emote);
  });

  const bytes = (t: string) => enc.encode(t).length;
  const chat: Chat = {
    max: () => game.chat.max_len,
    bytes,
    clip: (text) => {
      let out = '', n = 0;
      for (const ch of text) { n += bytes(ch); if (n > game.chat.max_len) break; out += ch; }
      return out;
    },
    parse: (text, channel) => {
      const m = /^(\/\w+)\s+([\s\S]*)$/.exec(text), picked = m ? PREFIX[m[1]!.toLowerCase()] : undefined;
      return picked ? { channel: picked, text: m![2]! } : { channel, text };
    },
    wait: (channel) => Math.max(0, gap[channel] - (performance.now() - said[channel])),
    say: (channel, text) => {
      const wait = chat.wait(channel);
      if (wait > 0) return slow(channel, wait);
      const line = chat.clip(text.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim());
      if (!line) return 0;
      said[channel] = performance.now();
      lastChannel = channel;
      server.say(channel, line);
      return 0;
    },
    rally: (x, y) => {
      const now = performance.now(), wait = game.rally.cooldown * TICK_MS - (now - ralliedAt);
      if (wait > 0) return slow('rally', wait);
      ralliedAt = now;
      server.rally(x, y);
      return 0;
    },
  };
  return chat;
}
