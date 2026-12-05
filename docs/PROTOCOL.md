# Tidepool wire protocol (v1)

Little-endian. The game messages below are the same over both transports: **TCP** (a byte stream of packets) and **UDP** (see [UDP transport](#udp-transport) at the end). Every packet in both directions is

```
u16 len      bytes after this field (opcode + payload), 1..=65535
u8  opcode
...payload
```

Types: `u8 i8 u16 u32 u64` integers, `f32 f64` IEEE-754, `str` = `u8 n` + `n` bytes of UTF-8.
A server must drop a client that sends a malformed packet (unknown opcode below 0xA0, short payload, trailing bytes, zero length). Our reference server also drops clients that send more than 256 packets or 256 KB per tick (extension packets included), that never send HELLO within 5 s, or whose unsent output passes 512 KB.

Opcodes **0xA0–0xFF** in either direction are reserved for extensions. The core game and the load-test bot ignore them.

Game data (species, boats, boxes, odds, stats, world constants) lives in [`data/game_data.json`](../data/game_data.json) and is part of the rules. Every formula is in [`crates/common/src/rules.rs`](../crates/common/src/rules.rs); the map is [`terrain.rs`](../crates/common/src/terrain.rs); the fight minigame is [`sim.rs`](../crates/common/src/sim.rs) (JS port: [`web/sim.js`](../web/sim.js), kept bit-identical by a test).

## Client → server

| Op | Name | Payload | Notes |
|---|---|---|---|
| 0x01 | HELLO | `str name` | First packet. Anything else first = disconnect. Names: characters other than letters, digits, space, `_ - .` are stripped; if the result is empty or over 16 bytes the server picks `angler<id>`. |
| 0x02 | MOVE | `u32 seq, f32 dx, f32 dy` | Direction (normalized by the server; 0,0 = stop). Stays in effect until the next MOVE. A non-zero MOVE while fishing reels in (ESCAPED reason 2). |
| 0x03 | CAST | `f32 x, f32 y` | Must be stopped, idle, cooler not full, target within 80 units, open water, zone ≤ current vessel. |
| 0x04 | HOOK | — | During WAITING = spooked. During BITING within the window = fight starts. Late = MISSED. |
| 0x05 | FIGHT_END | `u16 n, n × u16 toggleTick` | Strictly increasing 60 Hz sim ticks where the button changed. n ≤ 7200. |
| 0x06 | SELL | — | On foot, within 60 units of a town building (same for BUY_BOAT and OPEN_BOX); otherwise REJECT 6. |
| 0x07 | BUY_BOAT | `u8 level` | Next level only (1 then 2). At a town building. |
| 0x08 | OPEN_BOX | `u8 tier` | 0 Tackle, 1 Bay, 2 Offshore. At a town building. No unpicked box pending. |
| 0x09 | PICK | `u8 index` | Keep card 0, 1 or 2 from the pending box. |
| 0x0A | CHAT | `str text` | 1–120 bytes, no control chars, at most one per 2 s (40 ticks). |

## Server → client

| Op | Name | Payload |
|---|---|---|
| 0x81 | WELCOME | `u32 playerId, u32 tick, f32 x, f32 y, str name` |
| 0x82 | STATE | `u32 tick, u16 n, n × record` — record = `u32 id, f32 x, f32 y, u8 state, i8 bobDx, i8 bobDy` (15 bytes) |
| 0x83 | LEAVE | `u32 tick, u16 n, n × u32 id` |
| 0x84 | INFO | `u32 id, str name, u8 boatLevel` — sent when a player enters your view, before its first STATE record. boatLevel is as of that moment; refreshing it later is optional. |
| 0x85 | FISH | `u8 type` + see below (only to you) |
| 0x86 | WALLET | see below (only to you) |
| 0x87 | CHAT | `u32 fromId, str text` — to everyone within 150 units of the speaker, including the speaker |
| 0x88 | FEED | `u8 type, u32 playerId, str name, u16 species, u32 weightHundredths, u8 band, u8 extra` — to everyone online |
| 0x89 | WORLD | `u32 tick, u8 n, n × [u8 zone, f32 x, f32 y, f32 radius, u32 endTick], 1024 × u8 density` |
| 0x8A | TICK_END | `u32 tick, u32 lastMoveSeq, f32 x, f32 y, u8 state` — every player, every tick, last packet of the tick |
| 0x8B | REJECT | `u8 opcode, u8 reason` |

**state byte:** bits 0–1 vessel (0 on foot, 1 bay boat, 2 offshore boat), bits 2–4 activity (0 idle, 1 waiting, 2 biting, 3 fighting). **bobDx/bobDy:** bobber offset from the player in whole units (0,0 when idle).

**Tick structure:** for each tick a client receives, in order: its own FISH/WALLET/REJECT/WELCOME events, global FEED/WORLD, INFO for players entering view, one or more STATE packets (split at 64 KB), LEAVE, CHAT, then TICK_END. A player not mentioned in a tick keeps its last state.

### Visibility rules

- Every other player within **150** units is visible; nobody farther than **155** (5-unit hysteresis: once visible, kept until 155).
- Within **50** units: a STATE record every tick. 50–155: at least every 4th tick (5 Hz). A visible player whose state byte changed must be sent that tick.
- **Entering view:** INFO, then a record. Within 50 units that happens immediately; in the 50–150 ring it may take up to **4 ticks** (the ring runs at 5 Hz).
- **Leaving view:** its id in LEAVE, within **4 ticks** of passing 155. A STATE record for a player farther than 155 is never allowed.
- What the bot enforces: a player within 49 units of you for 5 ticks must appear in this tick's STATE; one within 148 for 5 ticks must appear at least once in the last 4 ticks; no record may describe a player more than 155.5 units from you.

### FISH types

| type | name | payload |
|---|---|---|
| 1 | CAST_OK | `f32 bx, f32 by, u8 zone, u8 inFrenzy` |
| 2 | NIBBLE | — (0–2 fake-outs before the bite) |
| 3 | BITE | `u16 windowMs` |
| 4 | FIGHT | `u32 seed, u8 style, f64 h, f64 fill, f64 drain, f64 sc, f64 rs, u16 maxTicks` |
| 5 | CAUGHT | `u16 species, u32 weightHundredths, u8 band, u64 valueCents, u64 bountyCents, u64 dexRewardCents, u8 flags` |
| 6 | ESCAPED | `u8 reason, u16 species, u8 band` — reasons: 0 lost the fight, 1 spat the hook, 2 reeled in (moved), 3 fight timed out, 4 replay faster than real time, 5 replay much slower than real time. Species and band are revealed only if the fish had already bitten; otherwise `0xFFFF` / `0xFF` (revealing a pre-bite roll would let players re-roll for free). |
| 7 | SPOOKED | — hooked a nibble |
| 8 | MISSED | — hooked after the window |

`band`: 0 normal, 1 trophy, 2 record-class. CAUGHT `flags`: 1 first of species, 2 frenzy, 4 release-only, 8 inhuman input (kept off feeds), 16 personal best.

### WALLET

```
u64 cents, u8 cooler, u8 coolerCap, u8 boatLevel, u8 vessel,
3 × u16 boxesBought, 3 × u8 sinceEpic, 3 × u8 sinceLegendary,
6 × f64 statTotals, u32 dexMask,
u8 hasPendingBox [, u8 tier, 3 × (u8 stat, u8 rarity, f64 boost)],
u8 kind, kind payload
```

| kind | meaning | payload |
|---|---|---|
| 0 | update | — |
| 1 | sold | `u16 fish, u64 cents` |
| 2 | bought a boat | `u8 level` |
| 3 | opened a box | `u8 tier, u64 priceCents` |
| 4 | picked a card | `u8 stat, f64 boost` |

### FEED types

1 notable catch (trophy, record-class, or Epic/Legendary species) · 2 new server-best for a species (trophy+ only) · 3 boat bought (`extra` = level) · 4 Legendary box card (`extra` = tier) · 5 zone Fishdex completed (`extra` = zone) · 6 frenzy started/moved (`extra` = zone; id 0)

### REJECT reasons

1 not allowed right now · 2 out of range · 3 not water · 4 zone locked · 5 cooler full · 6 not at a town · 7 not enough money · 8 already owned · 9 need the previous boat · 10 sold out · 11 cooler empty · 12 rate limited · 13 bad input · 14 pick your pending box first

## Boarding and docking

On foot, standing on a dock, owning a boat: a move that would take you into open water puts you in your best boat. In a boat: a move onto a dock steps you out and auto-sells your cooler (WALLET kind 1).

## Structure

`game_data.json` lists fixed `structures` (rigs, wrecks, reefs). A cast whose target is within `r` of a structure's center (`rules::on_structure`) has its bite delay multiplied by `world.structure_bite_factor`, on top of the frenzy factor. Nothing tells the player; the bot checks bite timing against it.

## Big Frenzy path

`FRENZY_SEED` (u64) seeds splitmix64. Period *k* covers ticks `[1200k, 1200(k+1))`. A cast processed on the first tick of a period may be judged against either the old or the new position (the bot ignores ±3 ticks around the boundary). Draw `u` then `v` per period:
period 0: `y = 500 + 9000u`; later: `y = clamp(prev + (2u − 1)·3000, 500, 9500)`; always `x = coast_x(y) + 60 + 120v`. Radius 200. The first WORLD entry (zone 0) is always the Big Frenzy.

## UDP transport

Same packets ("frames"), carried in datagrams instead of a stream. The reference implementation is [`crates/common/src/udp.rs`](../crates/common/src/udp.rs) (wire format and the client side) and [`crates/server/src/udp.rs`](../crates/server/src/udp.rs).

- **Two lanes.** STATE and TICK_END are *unreliable*: sent once, never resent; the next tick replaces a lost one. Everything else (client input, FISH/WALLET/REJECT/WELCOME, FEED/WORLD, INFO, LEAVE, CHAT) is *reliable*: grouped into numbered messages of whole frames, resent until acked, delivered in order.
- **Order within a tick**, as a client reassembles it: reliable frames, then STATE, then TICK_END.
- **Datagrams are at most 1,400 bytes**, so they survive an ordinary internet path. The bot fails a server that sends a bigger one. A STATE or LEAVE frame must therefore be split so that it fits.
- **Handshake** (blocks spoofed addresses): HELLO (padded to ≥ 32 bytes) → CHALLENGE (cookie) → CONNECT (cookie) → ACCEPT (session id). A server must not answer HELLO with more bytes than it received, and must not create state before a valid CONNECT.
- **DATA header:** `u8 5, u32 session, u32 ack, u32 tick, u32 rel_next, u16 nrel`, then nrel × `u32 seq, u16 len, bytes`, then unreliable frames. `ack` = the next reliable sequence number the sender expects. `rel_next` = the sender's own next sequence number, so a receiver knows when it's missing a message even if the datagram that carried it was lost. A datagram may end in zero padding (lets a sender use equal-size UDP GSO segments).
- **Clients** ack at least every 100 ms when there's something to ack, drop snapshots for a tick older than one already shown, and drop snapshots until WELCOME (the first reliable message) has arrived. After that they show snapshots even while a reliable message is being resent, and simply don't draw a player whose INFO hasn't arrived yet.
- **Sessions** end with BYE, or after 5 s without a datagram from the client. Clients send at least one datagram a second (an empty DATA is fine), even when they have nothing to say.
- **Loss is real.** On the reference box, about 2 datagrams in a million vanish inside the cloud network without any counter noticing. A UDP server must recover without letting that show up in the bot's checks.

Run it with `tide-server --transport udp`, `tide-bot --transport udp` and `tide-bridge --transport udp` (the browser still talks WebSocket to the bridge; the bridge is the UDP client).

