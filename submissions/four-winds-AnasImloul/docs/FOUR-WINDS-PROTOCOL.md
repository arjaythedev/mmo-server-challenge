# Four Winds protocol

The [challenge core](../../../docs/CORE.md) defines movement, visibility, terrain and fortunes. The [transport reference](../../../docs/PROTOCOL.md) covers the core frames and UDP delivery. This document describes the game extensions used by the [server](../crates/server/src) and [browser](../web/src/net/messages).

## Read a frame

The browser connects to the bridge at `/ws`. A frame starts with a little-endian u16 length covering the opcode and payload. A u8 opcode follows. The client handles partial frames and several frames in one message. Use the direction of travel to interpret each opcode.

| Notation | Encoding |
| --- | --- |
| u8, u16, u32, u64 | Unsigned integers, little-endian for multiple bytes |
| f32 | Little-endian single-precision float |
| str | u8 byte length followed by that many UTF-8 bytes |
| aim | u8 in 256ths of a turn, with 0 along +x and 64 along +y |
| Tick | 50 ms of simulation time |

Frames below use reliable delivery unless marked **unreliable**. The [content table](../data/fourwinds.json) supplies item IDs and balance values. For a normal join, the client sends RESUME and then HELLO. A recovery session follows the [My Ninja exchange](#my-ninja-and-recovery).

## What every player record carries

**STATE / TICK_END flags** (u8), players only:

| Bits | Meaning |
| --- | --- |
| 0-1 | facing: 0 down, 1 left, 2 right, 3 up |
| 2-3 | mode: 0 normal, 1 hidden (smoke), 2 spirit (KO'd), 3 dueling |
| 4 | throwing or casting this tick (the arm pose) |
| 5 | hurt this tick |
| 6-7 | clan |

STATE carries players only. Yokai, oni and projectiles travel on the frames below.

**Look** (u32, per player, sent with `S_LOOK`):

| Bits | Meaning |
| --- | --- |
| 0-6 | outfit id (table `outfits`) |
| 7-11 | pet id + 1 (0 = none) |
| 12-13 | rank (0 Genin, 1 Chunin, 2 Jonin, 3 Kage) |
| 14 | carries a bounty |
| 15 | has learnt the second jutsu |
| 16-31 | bounty amount / 10 (0 when none) |

## Client to server

| Op | Name | Payload | Notes |
| --- | --- | --- | --- |
| 0xA0 | RESUME | u64 token | Send before HELLO. A late RESUME is accepted only before the first USE and only once. |
| 0xA1 | CLAN | u8 clan | Pick a clan. Allowed once, or again at the Hidden Village's dojo (within 120 units of it) at most once per one-hour game day. Refusal `not-now` / `too-far`. |
| 0xA2 | THROW | u8 aim | A shuriken volley (3, spread). Cooldown from the table; spirits and the rooted can't. |
| 0xA3 | JUTSU | u8 which (0 clan, 1 second), u8 aim, u8 dist | `dist` in units (capped at the jutsu's reach): where it lands. |
| 0xA4 | SMOKE | | Smoke bomb. |
| 0xA5 | TOOL | u8 tool, u8 aim, u8 dist | Uses one of a tool from the pouch. |
| 0xA6 | SHOP | u8 kind, u8 id, u8 count | Buy. kind: 0 outfit, 1 pet, 2 tool, 3 food, 4 scroll (learn). Learn scrolls within 120 units of a dojo. Buy other items at a shop or teahouse. Refusals `no-ryo`, `owned`, `too-far`, `full`. |
| 0xA7 | WEAR | u8 outfit, u8 pet (255 none) | Change outfit and pet among those owned. |
| 0xA8 | CHAT | u8 channel (0 say, 1 clan, 2 world), str text | Rate limits from the table. |
| 0xA9 | EMOTE | u8 emote | 0 to 29. At most 1 a second. |
| 0xAA | EAT | u8 food | Eats one from the pouch. All foods share a 40-tick cooldown. Duels reject food with `not-now`. |
| 0xAB | RALLY | f32 x, f32 y | Ping a spot for your clan. |
| 0xAC | DUEL | u8 op, payload | 0 challenge (u32 target, u16 stake), 1 accept (u32 challenger), 2 decline (u32 challenger), 3 bet (u32 duel, u32 on, u16 amount). |
| 0xAD | QUEST | u8 op, u8 index | 0 accept a day's quest from the elder (within 120 units of your clan's elder), 1 hand in, 2 drop. |
| 0xAE | ARCADE | u8 tag, u32 request, payload | [Ranked games and standings](#ranked-dojo-games) |
| 0xAF | ACCESS | u8 action, payload | [Device and recovery requests](#my-ninja-and-recovery) |
| 0xB1 | DEV | u8 operation, payload | [Developer mode](#developer-mode) only |

Unknown ops in 0xA0 to 0xFF are ignored. Malformed core frames still drop the client.

## Server to client

| Op | Name | Payload | When |
| --- | --- | --- | --- |
| 0xA0 | PROFILE | u64 token, u8 clan, u8 picked, u8 hp, u8 hpMax, u64 ryo, u16 scrolls, u32 merit, u8 rank, u8 learnt (bit 0 Water Step, 1 Ember Step, 2 second jutsu), u64 outfits owned, u32 pets owned, u8 outfit, u8 pet (255 none), 4 x u8 tools, 4 x u8 food, u32 kos, u32 shrines, u16 streak | On join, resume, and whenever any of it changes (coalesced to once a tick). |
| 0xA1 | VITALS | u8 hp, u8 mode, u16 spirit ticks left, u8 hidden ticks left | When hp or mode changes. **unreliable**, last one wins. |
| 0xA2 | COOLDOWNS | u16 throw, u16 jutsu, u16 second, u16 smoke, u16 tool (ticks left each) | When one starts. |
| 0xA3 | LOOK | u32 id, u32 look | For each player entering view, and when a look in view changes. |
| 0xA4 | HIT | u32 target, u32 from, u8 dmg, u8 hpPct, u8 kind (0 shuriken, 1 jutsu, 2 second, 3 tool, 4 yokai, 5 oni, 6 heal), u8 element | To players within 150 of the target. |
| 0xA5 | KO | u32 victim, u32 by, u16 bounty claimed (0 none), u8 victim clan, u8 by clan | Within 150 of the victim; a bounty claim goes to everyone (rare). |
| 0xA6 | CHAT | u32 from, u8 channel, str text | |
| 0xA7 | EMOTE | u32 from, u8 emote | Within 150. |
| 0xA8 | THROWN | u32 from, u8 kind (0 shuriken, 1 kunai, 2 bomb, 3 caltrops, 4 dynamite, 5 jutsu, 6 second, 7 smoke), u8 element, f32 x, f32 y, u8 aim, u8 dist | Within 150 of the thrower: the client animates the flight and the effect; hits come as HIT. |
| 0xA9 | SHRINE | u32 period, 4 x u16 points, u8 leader (255 none), 4 x u8 standing | Every `meter_every` ticks to players within `meter_reach` of the hotspot. **unreliable**. |
| 0xAA | TAKEN | u32 period, u8 clan (255 nobody), u8 region, u16 ryo you got, u8 scrolls you got | To everyone at the bell. |
| 0xAB | BANNERS | 16 x u8 clan (255 none) | On join and when one changes. |
| 0xAC | SEASON | 4 x u32 shrines, 4 x u32 kos, 4 x str kage name | On join and every 600 ticks to everyone. |
| 0xAD | MOBS | u32 tick, u16 n, n x (u32 id, u8 kind, f32 x, f32 y, u8 facing, u8 hpPct) | **unreliable**, each tick, yokai and oni within 155 of the player (same near / far rules as players: 50 every tick, else every 4th). `kind` < 100: a yokai kind; 100 + boss id: an oni. |
| 0xAE | MOB_GONE | u16 n, n x u32 id | When one leaves view or dies. |
| 0xAF | REWARD | u8 kind, u8 id, u32 amount | 0 ryo, 1 scrolls, 2 food, 3 tool, 4 outfit token (id: the outfit given), 5 fortune name (id: outcome index), 6 merit, 7 quest done (id: quest). |
| 0xB0 | RAID | u8 state (0 coming, 1 marching, 2 fallen, 3 reached), u8 boss, u8 village clan, u32 oni id, u8 hpPct, u16 ticks to start | To everyone on change; to players within 1,500 of the oni every 20 ticks. |
| 0xB1 | DUEL | u8 op, payload | 0 challenged (u32 from, u16 stake), 1 started (u32 duel, u32 a, u32 b, u16 stake), 2 ended (u32 duel, u32 winner), 3 bets (u32 duel, u32 on a, u32 on b), 4 cancelled (u32 peer, u8 reason, where 0 means declined, 1 failed acceptance and 2 disconnected) |
| 0xB2 | QUESTS | u8 n, n x (u8 kind, u8 target, u8 progress, u8 state (0 offered, 1 active, 2 done, 3 handed in)), optional u16 seconds to the next game hour | On join and on change. RESUME clients receive the countdown. |
| 0xB3 | RALLY | u32 from, f32 x, f32 y | To clan members within `rally.reach`. |
| 0xB4 | ANNOUNCE | u8 kind, u32 a, u32 b, u16 n | Server-wide news (0 bounty raised on a, 1 bounty claimed by b on a, 2 raid begins, 3 oni falls, 4 village reached, 5 a duel begins). Rare. |
| 0xB5 | DEV | u8 enabled switches | After a successful developer command |
| 0xB6 | ARCADE | u8 tag, u32 request, u8 reason, payload | [Ranked game reply](#ranked-dojo-games) |
| 0xB7 | ACCESS | u8 action, u8 status, payload | [Account reply](#my-ninja-and-recovery) |

## Refusals

REJECT(op, reason) for our frames: 1 `not-now`, 2 `too-far`, 3 `cooldown`, 4 `need-item`, 5 `full`,
6 `no-ryo`, 7 `too-fast`, 8 `bad-input`, 9 `owned`, 10 `need-scrolls`, 11 `spirit`, 12 `rooted`.
Core reasons stay: 15 USE too soon, 16 LAYER not here, 17 LAYER locked.

## Rules the server keeps

- **Clan by default:** a player who hasn't sent CLAN is in clan `id % 4` (bots never send it).
- **USE (fortune):** roll the core table, add the reward to the USE balance (RESULT) and to ryo; send
  REWARD(5, outcome) and, for outcome ≥ `token_from`, REWARD(4, a random outfit not yet owned).
- **Layers:** 2 and 3 are unlocked by SHOP kind 4 (the scrolls); free layers are 0 and 1.
- The shrine samples standing ninjas within the hotspot every 10 ticks. Each counts for 10 points
  for their clan. The bell rings on the last tick of the period and points reset each period.
- A player can have one invitation or duel at a time. Both ninjas must be visible, standing,
  within 120 units of the yard center and within 60 of each other at challenge and acceptance.
  Each stakes 0–1,000 ryo. Declines, failed acceptance, disconnects before acceptance and
  unanswered invitations after 10 seconds return the held stake. Disconnecting forfeits the fight.
  Both fighters start at full HP. Elemental damage is neutral, food effects are suspended, Healing Rain
  heals only its caster, and Rooting Grove affects only the opponent. Staying more than 120 units from
  the yard center for 60 consecutive ticks forfeits the fight. Simultaneous forfeits draw.
- Spectators within 150 units of the fight may place one bet per profile of 1–1,000 ryo
  during the first 10 seconds. Draws return all stakes and bets.
- **Same path for everyone:** nothing branches on whether a player is a bot.

## Ranked dojo games

Players must be at the matching dojo to start and finish a run. Standings can be read anywhere. All frames are reliable and little-endian.
The client sends 0xAE with a tag (u8) and a client request number (u32).
The tag is 4 × game index + operation. In order from zero the games are Thunder Drums (Storm),
Shuriken Master (Hidden), Bamboo Slash (Leaf), Koi Rush (Tide) and Ember Leap (Ember).
The server replies on 0xB6 with the same tag and request number, then a refusal reason
(u8, zero for success). Errors end there. Malformed envelopes use the regular REJECT.

| Operation | Request after header | Successful reply after header |
|---|---|---|
| 0 Start | Empty | Round ID (u32), also the chart seed |
| 1 Finish | Round ID (u32), then replay data | Replayed score (u32), then three lists |
| 2 Standings | Empty | Zero (u32), then three lists |

Each input starts with a timestamp in whole milliseconds since the countdown, except for
Thunder Drums which packs its lane in the same word. All fields are u16. Each replay fits
one reliable frame (at most 1,280 replay bytes). The game, profile, session and round
must match the start. Only the server computes the ranked score.

| Game | Replay record |
|---|---|
| Thunder Drums | Packed strike, at most 512 |
| Shuriken Master | Time, x, y. All accepted throws, including misses, at least 145 ms apart |
| Bamboo Slash | Time, x1, y1, x2, y2. Each segment that touched a target, including bombs. All intersections are replayed |
| Koi Rush | Time, target lane (0–4). Only changes of direction or destination are needed |
| Ember Leap | Time of each accepted jump. Third jumps and jumps while fallen are invalid |

For the two aiming games, bit 15 of time selects portrait (300 × 400) instead of landscape
(480 × 270). Coordinates are rounded to the nearest pixel and clamped to the canvas.
The four games other than Thunder Drums use xorshift32 seeded by the round ID, applying left 13, right 17,
left 5 and dividing the unsigned output by 2^32. Koi moves in 110 units per lane and
Ember uses 20,000 height units per pixel with one millisecond steps.

A Thunder Drums strike packs elapsed whole milliseconds since the end of the countdown in bits 1–15 and
the lane in bit 0 (left 0, right 1). Timestamps must be nondecreasing and below 30000.
Each two-second drum bar swaps lanes when its bit in the seed is set, starting at bit zero.
Only one run is active per player slot. A new start replaces it. A matching finish consumes the run and must arrive 31.75–45 seconds after
start, including the 1.8-second countdown. Requests of each kind are limited to one per
400 ms. No client score is accepted. Replay checks the input history. It cannot establish who generated the inputs.

Lists are daily, weekly and all-time in order. Each starts with a u8 count (0–10), then
records of name (str), clan (u8), score (u32), and own profile (u8). UTC midnight and
Monday UTC start new daily and weekly lists. Highest positive score per live profile wins,
with earlier entries first on ties. The server uses a separate random owner ID for
standings. Saved scores from before profile persistence remain visible when imported,
but they have no owner. Names alone cannot establish ownership.

### Dojo challenges

Finish and standings replies append 17 bytes after the lists. Fields are featured game
(u8), selected game's C and B minimum scores (two u16), weekly qualifying games
(bit mask u8, low bit for Drums), qualifying B runs (u8, capped at five), four pairs
of completed (u8) and reward in tens of ryo (u8), then ryo earned by this finish (u16, zero on reads).

| Period | Verified requirement | Ryo |
|---|---|---|
| Daily | C or better in any game | 100 |
| Daily | B or better in the featured game | 200 |
| Weekly | C or better in three distinct games | 500 |
| Weekly | B or better in five runs | 750 |

The featured game is the UTC Unix day modulo five in wire order. Periods roll over
with the leaderboards. A single verified score can advance multiple challenges.
The server credits each reward once per profile and period, sends REWARD and updates
PROFILE. Progress and payouts are part of the same saved profile.

## Resuming a saved player

The browser sends RESUME before HELLO, using zero on the first visit. The server
issues a nonzero, OS-generated u64 credential in PROFILE. The browser stores it
under `fourwinds.token`. Keep that token private. The most recent claimant takes
over the session. A missing or expired credential starts a new profile. Clearing
browser storage removes this device credential. Use a recovery key or another
linked browser to restore access. A display name cannot restore a profile.

The default challenge launch keeps all state in memory. For a hosted game, set
`FOURWINDS_SAVE_DIR` to an absolute path on persistent local storage before launch.
The server uses the `live/` subdirectory, or `dev/` with `FOURWINDS_DEV=1`.
Developer mode without an explicit directory uses `.fourwinds-dev/` in the working
directory. Keep all save files outside the web root and out of version control.
Run only one server per save directory.

The background writer batches changed profiles for up to 30 seconds between healthy
checkpoints. Disconnects and positive verified scores request an early checkpoint.
Duel payouts, bet refunds, oni chest shares and verified positive finishes follow the
profile across disconnects. The server must receive the finish before disconnect.
SIGINT and SIGTERM drain pending arcade work and combat mail, refund open stakes
and bets including offline bets, and save connected profiles before exit. Wait for the process to exit before
restarting. A crash can lose changes since the last successful checkpoint.

Profiles are split across 16 versioned JSON files. Each replacement uses a synced
temporary file and an atomic rename. The previous generation is retained as a
`.bak` file. Startup ignores unfinished temporary files and can recover a missing
or damaged partition from its backup. Stop the server before copying the whole
directory for an independent backup. The existing vault keeps approximately 50,000
disconnected profiles, with extra capacity for players online at the last restart.
Old dormant profiles may expire under churn.

A saved profile includes inventory, clan, merit, elder quests, dojo progress, and
both ryo and the independent USE balance. Elder quests and clan changes follow the
existing one-hour game day, aligned to UTC hours in persistent mode. Dojo periods
continue to use UTC days and weeks. Combat, location, active duels, and unfinished
rounds are transient. Resuming restores the bounty from the saved streak. A Kage
who changes clan vacates the old title. The next eligible merit update or resume
can fill the vacancy.

Standings use `drums.json`, `drums.shuriken.json`, `drums.bamboo.json`,
`drums.koi.json`, and `drums.leap.json` in the save directory. Default developer
mode also reads existing `.drums-dev*.json` files when a new board is absent.
`FOURWINDS_ARCADE_FILE` overrides the standings path independently of profile saves.
Standings and profiles are separate snapshots, so their most recent updates can
differ after a forced stop.

## My Ninja and recovery

Serve the browser over HTTPS with WSS. Terminate TLS in front of the bridge and
keep the bridge and game UDP connection on loopback. Localhost works over HTTP
for development. Treat device tokens, snapshots and backups as secrets. Never
log access frames. The server requires persistence and a loopback peer for changes.

After HELLO, send 0xAF and a u8 action. The 0xB7 reply echoes the action followed
by u8 status. Values are 0 success, 1 invalid or expired, 2 waiting, 3 throttled,
4 capacity reached and 5 unavailable. Only success includes the fields below.

| Action | Request fields | Success fields |
| --- | --- | --- |
| 0 Status | none | u8 saves, u8 hasKey, u8 devices, five u32 bests in arcade ID order |
| 1 Create or replace key | none | str key |
| 2 Start linking | none | u32 code |
| 3 Check request | u32 code | u32 match |
| 4 Approve | u32 code | none |
| 5 Cancel | u32 code | none |
| 6 Remove other devices | none | none |
| 7 Recover (legacy) | str key | u64 device, str replacementKey, str name |
| 8 Request link | u32 code | u32 match |
| 9 Collect approval | u32 code | u64 device, str name |
| 10 Prepare recovery | str key | str replacementKey |
| 11 Confirm recovery | str replacementKey | u64 device, str name |

Actions 0 through 6 require the current profile holder. The title screen uses
a temporary HELLO session for 7 through 11. Keep that session open while polling.
A six-digit code lasts five minutes and binds to the first requesting session.
Compare the four-digit match on both screens before approving. Include leading
zeroes. A profile holds up to five devices. Entering with the new credential
takes over play. Unfinished links are held in memory and expire on restart.

Keys consist of 26 random characters from ABCDEFGHJKLMNPQRSTUVWXYZ23456789.
Strip spaces and hyphens and uppercase before sending. Only the SHA-256 digest
is saved. The browser prepares a replacement and asks the player to save it
before confirming in the same session within five minutes. Preparation leaves
the original key and devices valid. If confirmation is interrupted, try the new
key first, then the original. Legacy action 7 rotates the key in one request.

Confirmation closes a live holder first, returning waiting until the
profile is available. Success replaces the key and all device credentials.
Key creation, redemption, link creation and link requests share limits of one
per caller per 15 ticks and 240 total per 1,200 ticks. Access changes request
an early asynchronous checkpoint. A crash or restoring an older backup can
roll back revocations. Device tokens from older saves work as the first device.
Personal bests count verified scores recorded for the saved profile.

## Developer mode

Use `FOURWINDS_DEV=1` only in an isolated local session. The server rejects developer commands during ordinary play. The client sends an operation byte after 0xB1. A successful command returns 0xB5 and the current switch mask.

| Operation | Remaining fields | Effect |
| --- | --- | --- |
| 0 | None | Query switches |
| 1 | u8 mask | Set invulnerability (bit 0) and rich mode (bit 1) |
| 2 | u32 ryo, u16 scrolls | Credit the pouch |
| 3 | None | Unlock equipment and techniques |
| 4 | f32 x, f32 y, u8 layer | Move to an allowed position |
| 5 | None | Request a raid |
| 6 | None | Ring the bell |
| 7 | u8 HP | Set current health |
| 8 | u32 merit | Add merit |
