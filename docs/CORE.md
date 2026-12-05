# The core contract (draft v0.5)

**Build any MMO you like. It just has to speak this core, because the core is what our bots load-test and referee.**

The theme, art, mechanics, combat, crafting, economy, progression and client are all yours. Fishing, space, fantasy, a cooking game, anything. What's fixed is a small, game-agnostic layer underneath every game: players moving around a shared world, seeing each other, and doing one server-decided action. Our bots play that layer, check every answer, and count how many players your server can hold.

Tidepool (the fishing game in this repo) is our reference entry: a complete game built on the core, with its fishing messages sent as extensions.

## Why there's a core at all

The bots are the judges. They can only judge a server if they know what "correct" looks like, and scores are only comparable if every server is doing the same base amount of work. So the core fixes exactly the things that make an MMO server hard (moving crowds, who-sees-whom, fair server-side outcomes, low lag) and nothing else.

## The world

- One shared **2D world, 10,000 × 10,000 units.** Every player is in it at the same time.
- **No splitting players up.** No shards, instances, layers, or copies of the world: two players standing next to each other must always see each other, wherever they connected and whenever they joined. (The bots check this, so a split world fails visibility on its own.)
- **Splitting the work is fine.** Inside your server, divide the map however you like: regions per thread, several processes on the one box, cores owning slices of the world. Players must not be able to tell.
- **Movement is exact and open.** A player moves at **100 units/s (5 units per tick)** in the direction of their last MOVE, clamped to the world edges. No walls or terrain block core movement. Your game can draw anything it likes on the map and add any mechanics, but it can't change where a player is.
- **20 ticks a second.** Every player gets a TICK_END every tick.
- **The hotspot.** A point that jumps to a new seeded position every 60 s (see below). Your game decides what it means (a feeding frenzy, a boss, a sale, a meteor shower). Bots crowd it, which is what makes this hard.

## What every player sees

- Everyone within **150 units**, and nobody beyond **155** (5-unit buffer against flicker).
- **Within 50 units:** a position update every tick, and they appear immediately.
- **50–155 units:** a position update at least every 4th tick (5 Hz); entering and leaving view may take up to 4 ticks.
- A position for a player farther than 155 units is never allowed.
- INFO (name) before a player's first position.

## Messages

Little-endian. Each message ("frame") is `u16 len` (bytes after it) + `u8 opcode` + payload. `str` = `u8 n` + n bytes of UTF-8. Frames travel over the UDP transport described in [PROTOCOL.md → UDP transport](PROTOCOL.md#udp-transport) (two lanes, ≤ 1,400-byte datagrams, cookie handshake).

**Opcodes 0xA0–0xFF in both directions are yours**, for everything your game adds. Bots ignore them.

### The wire format is fixed; how you use it is not

What the bytes look like is fixed, so one bot can read every entry and nobody can push work onto the load generator: the frame layout above, the datagram layout, the handshake, and the 1,400-byte datagram limit.

How you get them there is up to you, and that's most of where speed comes from:

- how frames are packed into datagrams, and how datagrams are batched (`sendmmsg`, UDP GSO, io_uring)
- how many sockets and threads, and how clients are spread over the 16 ports
- when and how often an unacked reliable message is resent
- which lane your own extension messages use
- anything else short of kernel bypass: socket options, `sysctl` tuning, CPU pinning, memory layout

A client must keep working when datagrams are lost, duplicated or reordered (they are, a few in a million, on the official box), so your choices have to survive that too.

### Client → server

| Op | Name | Payload | Rules |
|---|---|---|---|
| 0x01 | HELLO | `str name` | First message. Name ≤ 16 bytes of letters, digits, space, `_ - .`; otherwise the server picks one. |
| 0x02 | MOVE | `u32 seq, f32 dx, f32 dy` | A direction (the server normalizes it; 0,0 = stop). Stays in effect until the next MOVE. |
| 0x03 | USE | `u32 seq` | The generic action. At most once per second per player; earlier → REJECT. |

### Server → client

| Op | Name | Payload | When |
|---|---|---|---|
| 0x81 | WELCOME | `u32 id, u32 tick, f32 x, f32 y, str name` | First message to a new player. Spawn point is your game's choice (see the decisions below). |
| 0x82 | STATE | `u32 tick, u16 n, n × (u32 id, f32 x, f32 y, u8 flags)` | Positions of players in view (13-byte records). `flags` is yours to define. |
| 0x83 | LEAVE | `u32 tick, u16 n, n × u32 id` | Players leaving view. |
| 0x84 | INFO | `u32 id, str name` | Before a player's first STATE record. |
| 0x85 | RESULT | `u32 seq, u16 outcome, u64 balance` | Answer to USE, within 2 ticks. |
| 0x86 | HOTSPOT | `u32 tick, f32 x, f32 y, f32 radius` | On join and whenever the hotspot moves. |
| 0x87 | TICK_END | `u32 tick, u32 lastMoveSeq, f32 x, f32 y, u8 flags` | Every player, every tick, after everything else for that tick. Your own position and flags. |
| 0x88 | REJECT | `u8 opcode, u8 reason` | A message that broke a rule. |

### USE: the server-decided action

Every MMO has actions whose outcome only the server decides: loot drops, crits, crafting results. USE is the stand-in the bots can check. When a player USEs, the server rolls one outcome from the published table in [`data/core.json`](../data/core.json) (index and weight per outcome), adds that outcome's reward to the player's balance, and answers with RESULT. Your game decides what it looks like (a fish, a sword, a coin). Over a run the bots check that outcomes match the odds within 5σ and that every balance adds up exactly.

### The hotspot path

`HOTSPOT_SEED` (u64) seeds splitmix64. Period *k* covers ticks `[1200k, 1200(k+1))`. Period 0: draw `u` then `v`; `x = 500 + 9000u, y = 500 + 9000v`. Every later period moves **exactly 3,000 units**: draw `u`, angle `= 2πu`, add `(cos, sin) × 3000`, and reflect off the box `[500, 9500]` (a coordinate that runs past an edge folds back by the same amount). Radius 200.

The jump is fixed on purpose: how tightly the crowd packs depends on how far it has to run, so a fixed jump makes every minute equally hard, and the 5-minute confirmation measures the same thing the ramp did.

## What the bots do

Our bots really play the core: they walk, crowd the hotspot, USE, disconnect and come back. About 40% wander between random points, 40% chase the hotspot (and all run when it moves), and 20% stand around and USE. Every few minutes each bot deliberately breaks a rule (USE too soon, a malformed message) to check that you reject it.

They know every bot's true position and inputs, so they check:

- **Timing:** tick arrival jitter (p95 under 50 ms, p99 under 100 ms), input-to-response latency, missed ticks, dropped players.
- **Movement:** every TICK_END position is exactly where the inputs say.
- **Visibility:** near players every tick, far players at least every 4 ticks, nobody beyond 155.5 units, positions exact.
- **USE:** answered within 2 ticks, too-early ones rejected, balances exact, odds within 5σ.
- **Hotspot:** at the seeded position.
- **The transport:** valid frames, datagrams ≤ 1,400 bytes.

If the load generator itself falls behind, the step is void and gets rerun, unless your server was sending more than **100 KB or 100 datagrams per player per second**. Above that budget, an overloaded load generator is your doing, and the step fails. (The reference game peaks around 57 KB.)

Run `tide-bot --mode check` to check your server against all of this on your own machine in two minutes, before any scored run (see the README).

## Scoring

1. Start at 1,000 bots and add 1,000 every minute. When a step fails, drop 500 and judge once more.
2. The ramp's best count is where confirmation starts.
3. Confirm it: a fresh run ramps up to that count, then holds it for 5 minutes. If the hold fails, step down 1,000 and hold again until one passes. **Your score is the highest count that passes the hold.**
4. Ties: steadier timing (tick jitter p99 during the hold), then fewer bytes per player.

## Rules

- **One fixed machine:** AWS `c6in.2xlarge` (8 vCPU, 16 GB), Ubuntu 24.04. Everything in memory, no other machines.
- **Normal kernel networking:** any socket API (epoll, io_uring, `sendmmsg`, UDP GSO). No kernel bypass (AF_XDP, DPDK, raw sockets, packet-building eBPF, custom kernels or modules).
- **No special-casing bots.** Bots are players. Whatever your game sends a human player (extension messages included), it sends a bot too, from the same code path and the same build.
- **Fork freely.** You can build on Tidepool or `crates/common` (the core rules and UDP transport), or start from scratch.
- **Open source.** We build and run every official benchmark from your repo, with a fresh `HOTSPOT_SEED` and bot seed drawn at run time.
- **Your game, your client.** Ship a client people can play in the fun round (browser clients can use our WebSocket bridge, which speaks the core plus any extension opcodes).

## The fun round

The top 5 servers by score go live, and everyone votes on the most fun game. Two prizes: **Most Players** and **Best MMO**.

## Open decisions (draft)

1. **No walls for movement.** Keeping core movement exact on an open plane is what lets the bots check every step. Allowing walls means publishing a collision map every game must share.
2. **A lighter game scores higher.** A server that sends nothing beyond the core will beat one with a rich game, all else equal. The fun round is the counterweight. Alternatives: require a minimum extension payload, or score the fun round first.
3. **USE is the only checked game action.** We could add a second (say, player-to-player trade) to cover economy bugs between players.

4. **Spotting bots.** All bots connect from the load generator's addresses, so a server could tell them apart from humans. The no-special-casing rule is enforced by reading the code, which is why entries must be open source.

**Decided: spawn points are each game's choice.** Where new players appear is game design (a beach, a town, a random spot), so the core doesn't fix it. It does change the load: players who stay near where they spawned form crowds there, so spreading spawns out makes crowds thinner and the score higher. That's a legitimate design lever, like everything else outside the core, and the fun round judges whether the game still makes sense.
