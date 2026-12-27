// The network layer's public face: the only way the rest of the client talks to the server. Features call intents on
// Server and listen to the net:* events declared in messages/; opcodes, sub-operations, byte layouts, sequence numbers
// and reason codes stay inside net/. See docs/FOUR-WINDS-PROTOCOL.md.

import type { Bus } from '../core/events.js';
import { Connection, type RejectOutcome } from './connection.js';
import { access } from './messages/access.js';
export type { Account, Action } from './messages/access.js';
import { arcade, type ARCADE_INTENTS } from './messages/arcade.js';
import { combat, type COMBAT_INTENTS } from './messages/combat.js';
import { core, type CORE_INTENTS } from './messages/core.js';
import { dev, type DEV_INTENTS } from './messages/dev.js';
import { duel, type DUEL_INTENTS } from './messages/duel.js';
import { economy, type ECONOMY_INTENTS } from './messages/economy.js';
import { mobs } from './messages/mobs.js';
import { profile, type PROFILE_INTENTS } from './messages/profile.js';
import { shrine } from './messages/shrine.js';
import { social, type SOCIAL_INTENTS } from './messages/social.js';
import type { RejectReason } from './rejects.js';

export type { ArcadeGame, Standing, DojoGoals } from './messages/arcade.js';
export type { RejectOutcome } from './connection.js';
export { MODE, type Look, type PlayerFlags } from './flags.js';
export type { HitKind, ThrownKind } from './messages/combat.js';
export type { StateRecord } from './messages/core.js';
export type { QuestRecord, QuestState, ShopKind } from './messages/economy.js';
export { ONI_KIND, type MobRecord, type RaidState } from './messages/mobs.js';
export type { Cooldowns, Profile, RewardKind } from './messages/profile.js';
export type { Channel, NewsKind } from './messages/social.js';
export type { RejectReason } from './rejects.js';

/** A client frame by what it asks for. */
export type Intent =
  | keyof typeof CORE_INTENTS | keyof typeof PROFILE_INTENTS | keyof typeof COMBAT_INTENTS | keyof typeof ECONOMY_INTENTS
  | keyof typeof SOCIAL_INTENTS | keyof typeof DUEL_INTENTS | keyof typeof DEV_INTENTS | keyof typeof ARCADE_INTENTS;

const areas = (net: Connection) => ({
  ...access(net), ...core(net), ...profile(net), ...combat(net), ...shrine(net), ...mobs(net), ...economy(net), ...social(net), ...duel(net), ...dev(net), ...arcade(net),
});

/** What the client can ask of the server, one method per client frame or sub-operation. */
export type Server = ReturnType<typeof areas> & {
  /** How refusals of an intent's frame are explained. */
  onReject(intent: Intent, fn: (reason: RejectReason) => RejectOutcome): void;
};

export function createServer(bus: Bus): Server {
  const net = new Connection(bus);
  return { ...areas(net), onReject: (intent, fn) => net.onRefused(intent, fn) };
}
