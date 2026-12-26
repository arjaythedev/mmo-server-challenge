# Ley Wars

**A top-down wizard-dueling MMO on one shared 10,000 × 10,000 world.**

Wizards wander the ley lattice. Somewhere a **Ley Nexus** pours raw mana, and every 60 seconds it tears loose and jumps 3,000 units away. Everyone runs after it, and that is where the fights happen. Stand in the Nexus to drink mana, bolt rivals to steal theirs, throw up wards, send out decoys, and blink between the **Mortal, Astral, Shadow and Void** planes to slip away.

Built for the [MMO Server Challenge](../../README.md), forked from the Tidepool reference (Rust server + web client).

## How to play

| Input | Does |
|---|---|
| `WASD` / arrows | Move. Everyone moves at the same fixed speed (core movement) |
| Mouse | Aim |
| Left click (hold to keep firing) | **Bolt**: a projectile that damages the first wizard or decoy it touches on your plane |
| Right click or `Q` | **Ward**: a short barrier of 25-unit cells across your aim, blocks bolts on your plane |
| `E` | **Decoy**: a fake copy of you that walks toward your aim. Bolts pop it |
| `1` `2` `3` `4` | **Plane Blink** to Mortal / Astral / Shadow / Void |
| `Space` | **Wild Surge** (the core USE): a random magic effect |
| `Z` `X` `C` or click | Pick a level-up upgrade |

### Bolt elements

Before you enter, pick the element of your bolts. It's yours for the session (rejoin to change it), it colors your staff, and everyone sees your bolts in it.

| Element | Damage | Plays like |
|---|---|---|
| **Fire** | 13 on hit | Leaves a burn: 3 more per second for 3 s (22 total) |
| **Frost** | 16 | Pierces: passes through the first wizard or decoy and can hit one more |
| **Storm** | 15 | 30% faster, and a hit arcs to the nearest other wizard within 70 units for half damage |
| **Arcane** | 15 | Curves (up to 4° a tick) toward the nearest enemy ahead of it, within 80 units |

Wizards that never choose (the challenge bots) cast plain 18-damage bolts. Searing Bolt, Swift Bolt and Split Bolt stack on any element. Like every spell, no element moves, pushes, slows or teleports anyone.

### Mana is XP

- **Carried mana** pays for spells (bolt 2, ward 8, decoy 6, blink 5).
- Every point of mana you **gain** also counts as **XP**; spending never lowers XP.
- You gain mana by channelling the **Nexus** (6/s on the Mortal plane, inside its 200-unit radius), from **hits** (3 per bolt that lands) and mostly from **kills**: the killer takes 60% of the victim's carried mana plus 10. A wizard who camps the Nexus gets rich, and becomes the juiciest target.
- Off the Nexus, a dry wizard trickles back up to 10 mana so they can always cast a bolt.

### Levels and upgrades

- `level = 1 + floor(sqrt(xp / 100))`, max **10** (8,100 xp). Pure Nexus channelling takes about 22 minutes; a wizard who also fights gets there in roughly 10 to 15.
- Each level: +10 max health and **pick 1 of 3** upgrades: Searing Bolt, Quickcast, Swift Bolt, Split Bolt, Bulwark Ward, Mirror Decoy, Bloom Decoy, Phase Step, Vitality, Siphon, Ley Affinity.
- Level is visible on every wizard: **robe color** changes each level, an **aura** grows from level 3, and an Archmage at level 10 wears a **crown** (and the whole server hears about it).

### Planes (the 4 terrain layers)

Every cell allows every plane, but only **Mortal** is free. A Plane Blink (opcode `0xA3`) attunes you to a plane your level has opened (Astral at 2, Shadow at 4, Void at 6) for 2 seconds; the client then sends core `LAYER`. Bolts, wards and decoys only touch their own plane, so blinking is the escape. Other planes look ghosted. The Nexus only pours on Mortal, and every other plane drains 1 mana/s, so nobody can hide out there for free. Blink has a cooldown (8 s, shorter with Phase Step).

Bots never blink, so **bots never leave Mortal**, and the bots' `REJECT 17` check (locked layer) gets exactly that.

### Death

At 0 health you become a **harmless wisp in place for 3 seconds**: you can't cast and can't be hit, and your carried mana spills to your killer. You keep your level and upgrades and come back at full health right where you are. No teleport: spells and death never move, push, slow or teleport anyone. Only core movement decides where a wizard is.

### Wild Surge (USE)

`Space` rolls the core USE odds from `data/core.json` and shows the outcome as a random effect everyone nearby sees: sparkles, a moth swarm, a storm cloud, fireworks, dragon fire, or a meteor shower. Its total is a **separate Wild Surge score** in the HUD. It is never spent and never mixed with mana.

## Bots are wizards

There is one code path. Bots carry mana, channel the Nexus, level up, receive upgrade offers, take hits, die into wisps and drop mana to their killers under exactly the same rules as humans. They just never send the spell opcodes (or pick upgrades), so in the fun round the ~1,000 background bots are a living, leveling crowd around every Nexus.

## Stack

- **Server:** Rust (`crates/server`), forked from Tidepool: one game thread owns the world, a rayon pool fans out per-viewer updates, UDP on 16 ports with `sendmmsg` batching.
- **Client:** plain JavaScript + Canvas 2D in `web/` (no build step), speaking the frame stream over the bridge's `/ws`. The ground (meadow on Mortal, starfield on Astral, ash on Shadow, rifts on Void) is generated from world coordinates in `web/ground.js` and cached in 200-unit chunks, so every player sees the same land at no bandwidth cost. The camera frames the 150-unit circle the server shows you, with fog past it, so wizards fade at the edge of sight instead of popping.
- **Map:** `terrain.txt`: every cell `F` (all four planes), header `free 1` (only Mortal is free), `hotspot 1`.

## Extension protocol (0xA0+)

Client → server:

| Op | Name | Payload |
|---|---|---|
| `0xA0` | BOLT | `f32 x, f32 y` (aim point) |
| `0xA1` | WARD | `f32 x, f32 y` |
| `0xA2` | DECOY | `f32 x, f32 y` |
| `0xA3` | BLINK | `u8 plane` (then core `LAYER`) |
| `0xA4` | PICK | `u8 index` |
| `0xA6` | ELEMENT | `u8 element` 1 Fire, 2 Frost, 3 Storm, 4 Arcane; once per session |

Server → client (lane in brackets):

| Op | Name | Payload |
|---|---|---|
| `0xA0` | SELF [unreliable] | `u16 hp, u16 maxHp, u32 mana, u32 xp, u8 level, u8 picks, 4 × u32 readyTick (bolt, ward, decoy, blink), u8 attunedPlane (255 none), u32 wispUntil, u32 surgeScore`; sent only when it changes, 1 Hz keepalive |
| `0xA1` | OFFER [reliable] | `u8 picks, u8 n, n × u8 upgrade, u8 k, k × u8 rank` |
| `0xA2` | SPELLS [unreliable] | `u32 tick, u16 n, n × (u8 kind, u8 extra, u32 owner, f32 x, f32 y, f32 angle)`: bolts, ward cells, decoys within 220 units. Kinds: 1 bolt (`extra` = plane \| element << 2), 2 ward cell, 3 decoy, 4 impact (this tick only; `owner` = wizard hit or 0 if blocked), 5 storm arc (this tick only; from x,y to wizard `owner`) |
| `0xA3` | FX [unreliable] | `u16 n, n × (u32 id, u8 surge+1, u8 damage)` for players in this tick's STATE |
| `0xA4` | EVENT [reliable] | `u8 kind` + payload: 1 killed, 2 died, 3 level up, 4 attuned, 5 revived |
| `0xA6` | FEED [reliable, broadcast] | `u8 kind, u32 id, str name` (1 crowned Archmage, 2 Nexus jumped) |
| `0xA7` | WORLD [reliable, broadcast] | `u32 tick, u32 online, 1024 × u8 density` every 5 s |

`flags` byte (STATE and TICK_END): bits 0–1 plane, bit 2 wisp, bits 3–6 level − 1, bit 7 badly hurt.

REJECT reasons for extension opcodes: `1` not while a wisp, `2` cooldown, `3` not enough mana, `4` plane not opened by your level, `12` rate limited, `13` bad input.

## Server cost and bandwidth

- **Cosmetics ride the unreliable lane.** SELF, FX and SPELLS go in the per-tick unreliable tail next to STATE and TICK_END and are never resent; the next tick replaces a lost one. Only state that must arrive (offers, kills, level-ups) is reliable.
- **Effects ride the visibility pass.** A Wild Surge or a hit marks the player for one tick, and the same grid scan that builds STATE lists them in that viewer's FX frame. No separate spatial query, and no extra STATE record: the client draws the effect at the wizard's last known spot, at most 4 ticks old.
- **SELF is diffed.** A 39-byte self packet goes out only when a visible number changes (about 6×/s while channelling), with a 1 Hz keepalive.
- **Spells cost nothing when nobody casts.** Bolts, decoys and wards are bucketed into 250-unit cells once a tick; a viewer reads only the buckets around it, and the whole step is skipped when there are none (always, in the benchmark: bots don't cast).
- **Bolt collision reuses the visibility grid** built for the fan-out, so a bolt checks only the 3 × 3 cells around each 7-unit substep.
- Measured locally in `tide-bot --mode check` (200 bots): about **1.7 KB per player per second**, tick work ~3 ms, jitter p99 12 ms.

Everything else (lock-free fan-out, struct-of-arrays hot data, `sendmmsg` with UDP GSO, per-port IO threads) is inherited from Tidepool.

### Optimizations on top of Tidepool

**Official benchmark** (AWS `c6in.2xlarge`, v13): **14,000 players**, tick p95 28 ms in the 5-minute hold. The changes after it (stable send order, pacing, receive threads) target that box's 4 cores and its bandwidth metering.

Measured with the official ramp in a Linux container (Docker on an 8-core M1, bots in the same VM, so the server got about 3 of the 8 cores): **12,000 → 15,000 players**. Profiled with `perf`.

- **Staggered far ring.** The rules want players within 50 units every tick, but far players (50–150) only every 4th tick, with up to 4 ticks to enter or leave view. So each viewer scans the full 155-unit ring on one tick in four (staggered across viewers, so every tick carries a quarter of them) and only the 50-unit ring on the other three. Far players whose flags changed or who flashed an effect that tick come from a short per-tick list, so the browser client never misses a hit. About a quarter less visibility work; the bots' checks and the bytes sent are unchanged.
- **Visibility loop without branches or reloads.** The per-viewer grid scan writes each candidate into every output list's spare capacity and only advances the length when it qualifies, so near/far, seen/unseen and in/out of range never mispredict; the lists are owned locals, so their lengths stay in registers.
- **STATE written straight into the datagrams.** Records go from the world's encoded records into the packet buffer, with no staging copy per viewer.
- **Serial counting-sort grid.** One pass to count per cell, one to place: 2.6 ms → 0.7 ms a tick at 13,000 players, on the tick's critical path.
- **Stable send order.** The bots judge each player's tick lateness against that player's own best tick, so a player who is sent first one tick and last the next looks jittery even when the tick is on time. Players are now processed in index order, a block of 128 at a time: workers take the next block from a shared counter, so the load still balances, and each block is sent as soon as it's built. Each player's place in the tick, and so its delivery time, barely moves from tick to tick.
- **Paced sends** (`--pace-ms 30` in `run.sh`). When a tick has time to spare, its blocks are spread over at least 30 ms instead of leaving in one burst. AWS meters instance bandwidth over short windows, and the first official run hit that limit (`bw_out_allowance_exceeded`). Under load the fan-out takes longer than 30 ms anyway, so pacing never adds delay there.
- **Built for the machine it runs on.** `build.sh` runs on the scoring box, so it compiles with `-C target-cpu=native` (AVX2/AVX-512 and BMI2 on Ice Lake) on top of fat LTO and one codegen unit.
- **A tighter keep-in-view buffer.** Players appear at 150 units and are dropped at 151, not at the 155 the rules allow: a smaller far ring means fewer records to scan and send, at the cost of a little more enter/leave churn at the edge.
- **Tuning flags for the official box:** `--pin` keeps each fan-out worker on its own vCPU, and `--batch N` sets clients per `sendmmsg` (default 32; smaller means smaller bursts for AWS's bandwidth metering). Both are off or at their defaults until an official run says otherwise.
- **Fewer receive threads, batched receives.** Half the cores serve the 16 ports (several ports each), and `recvmmsg` reads up to 32 datagrams per system call instead of one, leaving more of a 4-core, 8-thread box to the fan-out and the kernel.
- **Leave pass skipped when nobody left.** The scan counts last tick's visible players it saw again; if that equals last tick's count, there are no LEAVEs to look for.
- **32-bit visibility stamps** (generation | low 16 bits of the id): half the cache footprint of the per-thread seen-last-tick array.
- **One clock read per receive wakeup**, not per datagram.

Tried and dropped: sender threads (`--senders 2`: lower tick time, but they fell behind in the ramp and input latency blew up), per-viewer visibility bitsets (clearing 1.6 KB per viewer per tick cost more than it saved), stamps indexed by grid slot so the scan reads them in order (no change: the array already fits in L1), and 64 clients per `sendmmsg` (no gain).

## Files

| File | |
|---|---|
| `install.sh` | Installs the Rust toolchain system-wide (from Tidepool) |
| `build.sh` | `cargo build --release -p tide-server` |
| `run.sh` | Starts the server on `PORT..PORT+15` with `terrain.txt` |
| `terrain.txt` | The open four-plane map |
| `web/` | The browser client |
| `dev.sh` | Local play: server + bridge + 150 spell-casting duelists, then open http://127.0.0.1:8090 (`BOTS=40` for fewer, `SKILL=0.6` for harder ones, `SMART=0` for the challenge's own dummy bots instead) |
| `crates/duelist` | `ley-duelist`: local playtest opponents. Ordinary clients that send the same spell messages a human does (they hunt, strafe, aim, ward, decoy, blink away when hurt and pick upgrades; `--skill` 0..1 scales all of it, default 0.35). A dev tool only: not run by `build.sh`, `run.sh` or the benchmark |
| `crates/` | Server, shared core/protocol, and copies of the bot and bridge |

## Run it locally

```bash
./dev.sh
```

Check conformance (macOS uses port 7100):

```bash
PORT=7100 HOTSPOT_SEED=42 ./run.sh &
cargo build --release -p tide-bot
./target/release/tide-bot --port 7100 --seed 42 --transport udp --terrain terrain.txt --mode check
```
