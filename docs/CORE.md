# The core contract (v1)

**Build any MMO you like. It just has to speak this core, because the core is what our bots load-test and referee.**

The theme, art, mechanics, combat, crafting, economy, progression and client are all yours. Fishing, space, fantasy, a cooking game, anything. What's fixed is a small, game-agnostic layer underneath every game: players moving around a shared world, seeing each other, and doing one server-decided action. Our bots play that layer, check every answer, and count how many players your server can hold.

Tidepool (the fishing game in this repo) is our reference entry: a complete game built on the core, with its fishing messages sent as extensions.

## Why there's a core at all

The bots are the judges. They can only judge a server if they know what "correct" looks like, and scores are only comparable if every server is doing the same base amount of work. So the core fixes exactly the things that make an MMO server hard (moving crowds, who-sees-whom, fair server-side outcomes, low lag) and nothing else.

## The world

- One shared **2D world, 10,000 × 10,000 units.** Every player is in it at the same time.
- **No splitting players up.** No shards, instances, layers, or copies of the world: two players standing next to each other must always see each other, wherever they connected and whenever they joined. (The bots check this, so a split world fails visibility on its own.)
- **Splitting the work is fine.** Inside your server, divide the map however you like: regions per thread, several processes on the one box, cores owning slices of the world. Players must not be able to tell.
- **Movement is exact.** A player moves at **100 units/s (5 units per tick)** in the direction of their last MOVE, clamped to the world edges, except where your game's **terrain map** says they can't stand (see [Terrain](#terrain)). Your game can draw anything it likes and add any mechanics, but only the map and the movement rule below decide where a player is.
- **20 ticks a second.** Every player gets a TICK_END every tick.
- **The hotspot.** A point that jumps to a new seeded position every 60 s (see below). Your game decides what it means (a feeding frenzy, a boss, a sale, a meteor shower). Bots crowd it, which is what makes this hard.

## Terrain

A game may ship a **terrain map**: which **layers** may stand in each 25 × 25 cell of the world. A layer is whatever your game wants it to be (Tidepool: layer 0 is on foot, layer 1 is in a boat; it could be ground and air, or surface and dungeon). Every player is on exactly one layer, starting on **layer 0** when they join.

**The map file** is text: **400 lines of 400 characters**. Line *r* covers y in `[25r, 25r + 25)`, character *c* covers x in `[25c, 25c + 25)`. Each character is a hex digit: a bitmask of the layers allowed in that cell (bit 0 = layer 0 … bit 3 = layer 3; `1` = layer 0 only, `3` = layers 0 and 1, `0` = blocked for everyone). The cell of a position is `c = clamp(floor(x / 25), 0, 399)`, `r` likewise, computed in f32 (so x = 10,000 is in cell 399). The shape and limits are in [`data/core.json`](../data/core.json) (`terrain`).

**No map file means every cell is `1`**: layer 0 everywhere, the open world, so a game with no terrain needs nothing.

**The movement rule** (every tick, on the server; the bots compute the same thing in f32): let `(tx, ty)` be the usual clamped 5-unit step.

1. If `(tx, ty)`'s cell allows your layer, move there.
2. Otherwise, if `dx ≠ 0` and the cell of `(clamp(x + 5·dx), y)` allows it, move along x only.
3. Otherwise, if `dy ≠ 0` and the cell of `(x, clamp(y + 5·dy))` allows it, move along y only.
4. Otherwise, stay put.

So players slide along walls and stop in corners. The reference code is `core::step_terrain` in [`crates/common/src/core.rs`](../crates/common/src/core.rs).

**Switching layers** is the core message `LAYER` (below): it is valid when the layer is below 4 and **the player's current cell allows it** (asking for the layer you're already on is a harmless no-op), and it takes effect when the server reads it, before that tick's movement. Anything else gets `REJECT(0x04, 16)`. A game may not add its own conditions to a core layer switch (Tidepool gives everyone a free skiff rather than charging for the boat layer); what being on a layer *means* for your game's own mechanics is up to you.

**Valid maps.** Terrain decides where crowds can stand, so it's a lever on crowd density, and the bots check every map before a run (an official run refuses an invalid one):

1. At most **20%** of cells are blocked (`0`).
2. **Everything is connected:** take the (cell, layer) pairs the map allows; you can step between 4-neighbour cells that both allow your layer, or switch layer in a cell that allows both. Every pair must reach every other.
3. **No dead zones:** every aligned 10 × 10-cell window (250 × 250 units) has at least one non-blocked cell, so the hotspot always has open ground near it.
4. **Spawns** are your call, but every player must appear on a cell that allows layer 0 (the bots check every WELCOME).

**Shipping a map.** Put the file in your submission (for example `submissions/<game>-<you>/terrain.txt`) and have your server load it. Official runs (and the CI conformance check) pass the same file to the bots with `tide-bot --terrain <file>`; with no file the bots assume the open map. Tidepool's is [`data/tidepool_terrain.txt`](../data/tidepool_terrain.txt), generated from its coastline by `cargo run -p tide --example gen_terrain`.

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
| 0x04 | LAYER | `u32 seq, u8 layer` | Switch terrain layer. Valid if `layer < 4` and your current cell allows it; otherwise `REJECT(0x04, 16)`. Applied before that tick's movement. |

### Server → client

| Op | Name | Payload | When |
|---|---|---|---|
| 0x81 | WELCOME | `u32 id, u32 tick, f32 x, f32 y, str name` | First message to a new player. Spawn point is your game's choice (see the decisions below). |
| 0x82 | STATE | `u32 tick, u16 n, n × (u32 id, f32 x, f32 y, u8 flags)` | Positions of players in view (13-byte records). `flags` is yours to define. |
| 0x83 | LEAVE | `u32 tick, u16 n, n × u32 id` | Players leaving view. |
| 0x84 | INFO | `u32 id, str name` | Before a player's first STATE record. |
| 0x85 | RESULT | `u32 seq, u16 outcome, u64 balance` | Answer to USE, within 2 ticks. |
| 0x86 | HOTSPOT | `u32 tick, f32 x, f32 y, f32 radius` | On join and whenever the hotspot moves. |
| 0x87 | TICK_END | `u32 tick, u32 lastMoveSeq, f32 x, f32 y, u8 flags, u8 layer` | Every player, every tick, after everything else for that tick. Your own position, flags and terrain layer (after this tick). |
| 0x88 | REJECT | `u8 opcode, u8 reason` | A message that broke a rule (core reasons: `15` USE too soon, `16` LAYER not allowed here). |

### USE: the server-decided action

Every MMO has actions whose outcome only the server decides: loot drops, crits, crafting results. USE is the stand-in the bots can check. When a player USEs, the server rolls one outcome from the published table in [`data/core.json`](../data/core.json) (index and weight per outcome), adds that outcome's reward to the player's balance, and answers with RESULT. Your game decides what it looks like (a fish, a sword, a coin). Over a run the bots check that outcomes match the odds within 5σ and that every balance adds up exactly.

### The hotspot path

`HOTSPOT_SEED` (u64) seeds splitmix64. Period *k* covers ticks `[1200k, 1200(k+1))`. Period 0: draw `u` then `v`; `x = 500 + 9000u, y = 500 + 9000v`. Every later period moves **exactly 3,000 units**: draw `u`, angle `= 2πu`, add `(cos, sin) × 3000`, and reflect off the box `[500, 9500]` (a coordinate that runs past an edge folds back by the same amount). Radius 200.

The jump is fixed on purpose: how tightly the crowd packs depends on how far it has to run, so a fixed jump makes every minute equally hard, and the 5-minute confirmation measures the same thing the ramp did.

## What the bots do

Our bots really play the core: they walk, crowd the hotspot, USE, switch layers, disconnect and come back. About 40% wander between random waypoints, 40% chase the hotspot (and all run when it moves), and 20% stand around and USE. With a terrain map they find their way with flow fields over (cell, layer), switching layer where the map allows it (in Tidepool: launching from a dock to reach a frenzy at sea). Every few minutes each bot deliberately sends `USE` before its 1-second cooldown to check that you answer with `REJECT(0x03, 15)`, and `LAYER` to a layer its cell doesn't allow to check for `REJECT(0x04, 16)`. In general, valid core frames that break a game rule get `REJECT`, while malformed or unknown `< 0xA0` frames disconnect the client.

They know every bot's true position and inputs, so they check:

- **Timing:** tick arrival jitter (p95 under 50 ms, p99 under 100 ms), input-to-response latency, missed ticks, dropped players.
- **Movement:** every TICK_END position is exactly where the inputs and the terrain map say, every player always stands on a cell that allows their layer, and the layer only changes when they asked for a layer their cell allows.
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
5. Attempts and voids: each valid entry gets one official ramp and 5-minute confirmation hold (restarting the server fresh for the ramp and for each hold or step-down). If a step is void because the load generator fell behind, it is rerun automatically, and if a void repeats we scale up the load generator.

## Rules

- **v1 rules are frozen** for this challenge. Any protocol changes will only apply to a future season.
- **One entry per person.** Submit via Pull Request into `submissions/<game-name>-<github-username>/` before December 26, 2026 (you may update your PR until the deadline).
- **One fixed machine:** clean AWS `c6in.2xlarge` (8 vCPU, 16 GB), Ubuntu 24.04, with no preinstalled language runtimes beyond standard OS packages. Everything in memory, no other machines. `install.sh` runs once as root; `build.sh` runs on the scoring box as a normal user with network access (10-minute timeout); optional `setup.sh` runs as root after `ops/tune-linux.sh` for extra `sysctl` settings only; `run.sh` runs as a normal user with `HOTSPOT_SEED` and `PORT` (default `7000`) and must answer UDP `HELLO` on `PORT..PORT+15` within 30 s. All scripts run from inside your submission folder, in a checkout of this repo (exactly as CI runs them). **Keep your entry self-contained:** everything it builds and runs lives in your folder, so don't point at the shared `crates/` or `data/` outside it (copy what you fork).
- **Normal kernel networking:** any socket API (epoll, io_uring, `sendmmsg`, UDP GSO). No kernel bypass (AF_XDP, DPDK, raw sockets, packet-building eBPF, custom kernels or modules).
- **No special-casing bots.** Bots are players. Whatever your game sends a human player (extension messages included), it sends a bot too, from the same code path and the same build.
- **Fork freely.** You can build on Tidepool or `crates/common` (the core rules and UDP transport), or start from scratch in any language.
- **Open source (MIT).** We build and run every official benchmark directly from your submission, with a fresh `HOTSPOT_SEED` and bot seed drawn at run time. All scores and entries are published publicly.
- **Browser client required.** Ship a playable browser client in `web/index.html` (committed directly or built into `web/` by `build.sh`). We host the top 5 entries live in the browser via `crates/bridge`, which proxies the core plus any `0xA0–0xFF` extension opcodes over WebSocket. The bridge serves your `web/` folder at `/` and the game connection as a WebSocket at `/ws` on the same host and port, so your client should connect to `ws(s)://<its own host>/ws`. Binary WebSocket messages carry the plain frame stream (`u16 len, u8 opcode, payload`, both directions); one message may hold several frames, so buffer and split by length the way Tidepool's [`web/app.js`](../web/app.js) does. The bridge speaks UDP to your server for you. If your folder has a `data/` directory, it is served at `/data/` too.

## The fun round

The top 5 servers by score go live, and the community plays them and votes on the most fun game. Two categories: **Most Players** (benchmark score) and **Best MMO** (community vote).

## Design notes

- **Terrain is part of the core, through one shared map.** Walls, water and cliffs are part of what makes a world feel like a place, so a game can have them, but they have to come as a map file the bots also load: that's what keeps every step checkable. The map also decides where crowds can form, which is why the validity rules exist: no walling off most of the world, no unreachable pockets, no dead zones around the hotspot. Terrain that isn't in the map (slowdowns, damage, zones) is still fine as your own game rules, as long as core movement matches the contract.
- **Spawn points are each game's choice.** Where new players appear (a beach, towns, random coordinates) is game design, so the core does not restrict it. Spreading spawns out thins crowds and can raise your score; the fun round judges whether the game still feels great to play.
- **Lighter vs. richer games.** A server that sends minimal data outside the core can score higher than a heavier game; the top-5 fun round is the counterweight so winning takes both speed and a real game.
- **No special-casing bots.** All bots connect from the load generator's addresses, so the no-special-casing rule is enforced by auditing the open-source code of top entries.
