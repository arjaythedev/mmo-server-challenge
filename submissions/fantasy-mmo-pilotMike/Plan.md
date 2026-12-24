# PLAN.md — Akka.NET entry for `mmo-server-challenge`

**Status:** ready to start M0
**Runtime:** .NET 11 (`net11.0`), Akka.NET 1.5.76, Akka.Hosting 1.5.76
**Scope:** decisions for the backend. Game content comes after the core loop is conforming.

---

## 1. Goal and success criteria

**Goal:** learn where the actor model belongs by shipping a correct entry.

| Target | Value | Why |
|---|---|---|
| Conformance | `tide-bot --mode check` passes clean | Non-negotiable |
| Stable bot count | 2,000, stretch 5,000 | Learning target on 8 vCPU. Section 6 shows the byte cap is not what binds here |
| Tick jitter | p95 < 20 ms, p99 < 50 ms | Rule is p95 < 50 / p99 < 100 |
| Dropped ticks | < 0.1% | Rule allows 0.5% combined with drops |
| Submission | `install.sh`, `build.sh`, `run.sh`, `web/` | Format rules, packaged at M7 |

**Non-goals:** leaderboard placement, kernel bypass, multi-machine distribution,
persistence, anti-cheat, NativeAOT, content beyond the core loop.

**Learning goals:** (1) actor boundaries that survive a 50 ms budget; (2) where actors
help and where a plain method must own the work; (3) measurable .NET performance.

---

## 2. The fixed contract

Frozen by the challenge. The design in this file exists to satisfy these, not to reinterpret them.

| Constraint | Value | Source |
|---|---|---|
| World | one 10,000 × 10,000 map | CORE.md → The world |
| Tick | 20 Hz, starts at **0**, one counter for every port | PROTOCOL.md → Ticks |
| Movement | `f32`, 5 units/tick, clamp to `[0, 10000]` | `unit_dir` + `step_pos` in `core.rs` |
| Visibility | enter at ≤150, keep until 155 (scoring `run.sh` sets `KEEP_RADIUS=150`), never a record beyond 155 | CORE.md → What every player sees |
| Rate tiers | ≤50 every tick; 50–155 at least every 4th tick, including enter/leave | same |
| STATE record | 13 bytes: `u32 id, f32 x, f32 y, u8 flags` | PROTOCOL.md |
| Datagram | ≤1,400 bytes, 21-byte `DATA` header | PROTOCOL.md |
| Lanes | unreliable: `STATE`, `TICK_END`. Reliable: everything else, ≤1,300 B | PROTOCOL.md |
| Ordering | reliable frames, then `STATE(T)`, then `TICK_END(T)`. Positions are after movement | PROTOCOL.md → Ticks |
| Budget | >100 KB or >100 datagrams per player per second fails the step | CORE.md |
| USE | cooldown 20 ticks, `RESULT` within 2 ticks, balance is the sum of USE rewards only | `data/core.json` |
| Hotspot | `f64` splitmix64 from `HOTSPOT_SEED`, radius 200, jump 3,000, bots allow 0.5 | CORE.md → The hotspot path |
| Ports | UDP `HELLO` on `PORT..PORT+15` within 30 s | CORE.md → Rules |
| Self-contained | `data/core.json` is copied into this folder. Do not read the repo's shared `data/` or `crates/` | CORE.md → Rules |

**Wire traps that shape the code:**

- UDP `HELLO` / `CHALLENGE` / `CONNECT` is not game `HELLO` (`0x01`, the name). The first allocates nothing. The second creates the player.
- `CHALLENGE` is shorter than the `HELLO` datagram and is a stateless cookie bound to source IP and port.
- Every server datagram counts toward `nseg` for the tick it names. The first one a client sees freezes `nseg`. A resend or early ack stamped with the tick you are still building makes the client drop that tick's `STATE`. Send only inside the finished snapshot.
- A `STATE` record labelled with the wrong tick counts as a visibility miss.
- `INFO` before a player's first position. `WELCOME` is the first reliable frame to a new player, and it includes the current hotspot.
- `HOTSPOT` also goes out on the tick the period changes (`tick % 1200 == 0`), not only to joiners. The bot marks it missing 40 ticks after a jump.
- A malformed or unknown core opcode (`< 0xA0`) drops that client. Opcodes `0xA0–0xFF` are ignored until the game exists.
- Five seconds of silence, or `BYE`, removes the player. Everyone who could see them gets `LEAVE`.
- A client reliable sequence names one body of whole frames (`USE`, `LAYER`, game `HELLO`, `MOVE`). Each frame in that body is applied once, in order, and then the cursor advances by one. A second apply of the same `USE` breaks the balance.
- The ack in a client `DATA` header is applied even when the `MOVE` body is discarded.

---

## 3. Architecture

```
16 UDP sockets
    │  IngressActor × 16  (single writer per port)
    ▼
per-port channels: reliable lane, move lane
    │  tick thread is the single reader
    ▼
TickSchedule  →  World.Step(tick)     plain class, no mailbox
    │  returns 16 already-ordered snapshots
    ▼
EgressActor × 16   sendmmsg (Linux) or sendto, one batch per tick
```

1. **The tick thread owns the world.** `World.Step` is the only mutator. Actors own sockets and cookies. There is no `WorldActor`, and there is no actor for hotspot or USE.
2. **One handoff per port per tick.** The tick thread `Tell`s sixteen egress actors. It does not `Ask`, and it does not wait. Session rows, visible sets, balances, and reliable cursors live in `World`. An egress restart loses a socket buffer, not the resend stream.
3. **Nothing is sent between ticks.** Resends of groups that are at least 5 ticks old ride the next snapshot. That is the whole `nseg` policy.

---

## 4. Decisions

### ADR-001 — .NET 11, Akka.NET at the edges
**Status:** accepted.
**Decision:** C# on `net11.0`. Akka.NET 1.5.76 and Akka.Hosting 1.5.76. One process, one node. No Cluster, no Sharding, no Akka.Streams, no NativeAOT.
**Consequences:**
- Akka buys supervision and a place to hang the sockets. It does not own the 50 ms loop.
- `FantasyPilotMike.csproj` is a console exe with server GC turned on. The official bridge serves `web/`; this process does not speak HTTP.
- `install.sh` (M7) installs the 11.0 SDK with `dotnet-install.sh` and `build.sh` publishes self-contained `linux-x64` on the scoring box. ReadyToRun happens there, so it crossgens for Ice Lake.

### ADR-002 — Web client: plain ES modules
**Status:** accepted. Applied at M4.
**Decision:** hand-written JS in `web/`. `protocol.js` is generated from the same constants the server uses. No Fable, no Node toolchain on the scoring box.
**Layout:** `web/index.html`, `style.css`, `app.js`, `wire.js`, and generated `protocol.js`. Regen with `dotnet run --project tools/GenProtocolJs` (commit the output; scoring box does not run the tool).

### ADR-003 — Uniform grid, 50-unit cells, 9×9 query window
**Status:** accepted.
**Decision:** `cellSize = 50` → 200 × 200 cells. Counting sort into `cellStart[]` + `cellItems[]` once per tick. Query ring is **4** cells: `cx ± 4` inclusive, a 9×9 window.
**Why the ring is 4:** 155 / 50 is 3.1, and a player on the far edge of their own cell reaches one cell further than a player on the near edge. `cx ± 3` drops a neighbor who is still inside 155. `SpatialGrid.Covers` locks this. Distance rejection still throws away the corners of the 9×9.
**Why a uniform grid:** the query radius is fixed, and essentially every point changes cell over a short time. A quadtree spends its insert cost everywhere and its deepest nodes on the hotspot.
**Why 50 and not 25:** terrain cells are 25 units and are an O(1) lookup, unrelated to visibility. A 25-unit visibility cell would need a ring of 7 (15×15) for the same 155-unit reason. Keep the grids separate.
**Cost:** the rebuild is O(N). Do it once per tick and reuse it for every observer.

### ADR-004 — Sessions are rows. Egress is 16 actors.
**Status:** accepted.
**Decision:**
- A session is a row in `World`: slot, monotonic player id, port, stripe, position, direction, reliable cursors, visible-id list.
- Sixteen ingress actors and sixteen egress actors, one pair per bound port. Clients stay on the port they picked.
- Player ids are never reused. A slot is not recycled until the snapshot that emits its `LEAVE` has been packed.
- Interest fans out across welcomed sessions. Worker count is `Environment.ProcessorCount` (the reference server's fan-out default). Each worker has private interest scratch (stamp and distance list) and takes sessions in chunks of 64, so a crowded port does not hold one core for every session on that socket. Pack stays `Parallel.For` over the 16 ports: frame buffers, reliable-body buckets, and the batch stay per port. Still one `Step`, still one handoff per port. The 16 egress actors already send those sockets concurrently. Region actors are not the plan: a boundary exchange delays a neighbor who just walked inside 50 units, and that appearance has to be the same tick.

### ADR-005 — The clock calls `World.Step`
**Status:** accepted.
**Decision:** one dedicated thread. `TickSchedule.StartTimestamp(origin, n)` is `origin + n * 50ms` in `Stopwatch` ticks. When the deadline is reached, the thread calls `World.Step(n)`, then `Tell`s the sixteen egress actors. It does not publish a `Tick` message to an actor, and it does not use `TimerScheduler`.
**On overrun:** normally run `completed + 1`. **Amended 2026-12-23:** when the clock is more than `TICK_CATCHUP` whole 50 ms intervals (default 1; 0 disables) past the next tick's deadline, `TickSchedule.NextIndexAfter` jumps to the elapsed tick and counts the skipped indices, so a late tick does not run the following ticks back-to-back. Skipped ticks count against the 0.5% missed-tick budget and need conformance to pass. Do not sleep an extra 50 ms to "recover."
**Measures:** `tickStart`, `simDone`, `sendDone`. `sendDone` is observed from the egress side. The tick thread does not block on it.

### ADR-006 — STATE is a snapshot
**Status:** accepted.
**Decision:** every player who should be visible is eligible every tick. Near players (≤50) are written every tick. Far players are written when `(tick & 3) == (playerId & 3)`. No unchanged-suppression and no deltas.
**The stripe skips a record. It does not remove anyone from the visible set.** A skipped far player who then looks "absent" would get a spurious `LEAVE` and a new `INFO` four ticks later.
**Empty views:** omit the `STATE` frame. Still send `TICK_END`.
**Enforced by:** F-Snapshot and F-FarSkip in section 12.

### ADR-007 — Dataflow stays off the tick
**Status:** accepted.
**Decision:** the tick is a barrier pull (`Channel.Reader.TryRead` in a loop). Dataflow is not used for ingress, the snapshot, packing, or resend. A later chat or feed fan-out may use it. M0 does not add that pipeline.
**Decode** happens on the receive thread the ingress actor starts, into plain structs, before the channel write. That thread is the lane's single writer. The tick thread does not run `Parallel.For` over datagrams and does not share the SoA arrays with any other thread.

### ADR-008 — Two inbound lanes per port
**Status:** accepted.
**Decision:** 16 ports. Each lane is `SingleWriter` (the receive thread for that port) and `SingleReader` (the tick thread). `TryWrite` only. `FullMode = DropWrite`, so a mistaken `WriteAsync` cannot block the socket. `AllowSynchronousContinuations = false`. The channel's deque starts empty and doubles, so each lane is filled to capacity and drained once at creation. After that, a `TryWrite` that fits does not allocate.
- **Move lane**, capacity 1024. `TryWrite` returning false is a counted drop of the direction only.
- **Reliable lane**, capacity 16384. Carries acks, `USE`, `LAYER`, game `HELLO`, `BYE`, and malformed-frame signals. `TryWrite` returning false means the actor stops reading that socket until the next tick drains it. It does not discard the datagram. `inbound_dropped_reliable` must stay 0.
- UDP `HELLO` / `CHALLENGE` never enter these lanes. `CONNECT`, once the cookie checks out, is a reliable-lane signal that asks `Step` to allocate a row.
**Capacity** on the move lane is about 10–40 ms of burst, not a backlog. A deep queue is stale input.

### ADR-009 — Per-session visible ids, shared stamp scratch
**Status:** accepted. Closes Q3.
**Decision:** each session owns a `List<int>` of the player ids it could see last tick. A shared `stamp[]`, indexed by **player id** and grown to the high-water id, is scratch for the observer currently being scanned. The generation increases by 2 per observer. `gen` marks the previous set and `gen + 1` marks this scan, so a previous observer's marks cannot match. The array is zeroed only when that generation would pass `int.MaxValue - 2`. The stamp is not a substitute for the per-session list. One shared "who is visible" array cannot represent hysteresis, `INFO`, or `LEAVE`.
**Hysteresis:** id in the previous list → keep until 155²; otherwise enter at 150². Compare squared distance with `>`. **Amended 2026-12-23:** the keep radius is configurable through `KEEP_RADIUS`; the code default stays 155 for tests, and the scoring `run.sh` sets `KEEP_RADIUS=150` so the 150–155 band is not sent. Leaving at the enter radius is legal under CORE (sooner than the four-tick allowance, never a record beyond 155), and conformance passes with 150.
**LEAVE** is "in the previous list, not in this scan," emitted the same tick they pass the keep radius (150 with the scoring setting, otherwise 155). Sooner than the four-tick allowance is legal. A record beyond 155 is not.
**INFO** is queued for ids that pass the distance test and were not in the previous list. Both `INFO` and `LEAVE` are reliable and precede `STATE` in that tick.
**Wire id** is the monotonic player id. The grid stores slots. Disconnect removes the slot from the grid *before* the snapshot, so every observer's diff emits `LEAVE`, and the slot is freed only after that snapshot is packed.

### ADR-010 — Hotspot, USE, and movement run inside `Step`
**Status:** accepted.
**Decision:** these are a few dozen instructions with a same-tick ordering constraint. They are methods on `World`.
- **Direction.** `f32` length. If `len > 1e-6` and finite, divide. Otherwise `(0, 0)`. Greatest `MOVE` sequence in the tick wins; an older sequence is ignored. `TICK_END` echoes the sequence that was applied.
- **LAYER, then movement.** `LAYER` is applied when the tick reads it, before the step. The current layer again is a no-op. The map is checked first: `layer >= 4`, or a cell that does not allow the layer, is `REJECT(0x04, 16)`. A cell that allows it but the player has not unlocked it is `REJECT(0x04, 17)`. Both is 16. Open world (no map): every cell allows layer 0 only and every layer is free, so any other layer is 16. A new player’s unlock mask is the map’s `free` mask. Core messages never unlock a layer.
- **Step.** `clamp(x + dx * 5, 0, 10000)` in `f32`, same for `y`. With no map that point is the move. With a map, take it if the cell allows the player’s layer; otherwise slide on x, otherwise on y, otherwise stay (`step_terrain`).
- **USE.** Accept when `tick >= nextUseTick`; otherwise `REJECT(0x03, 15)`. On accept, `nextUseTick = tick + 20`, roll one weighted outcome from the copied `data/core.json` (any RNG), add that reward and nothing else to the balance, and queue `RESULT` in the same tick. Same-tick is the target because the latency gate is p95 < 100 ms and two ticks is already 100 ms.
- **Hotspot.** `f64` for the whole path, cast to `f32` only when writing the frame. Period `k = tick / 1200`. Period 0 draws `u` then `v`: `x = 500 + 9000u`, same for `y`. Later periods draw one `u`, `angle = 2πu`, step 3000, and reflect into `[500, 9500]` with the formula in CORE.md (`rem_euclid` into `[0, 18000]`, fold above 9000). Advance the generator one period at a time so the draw count stays aligned with the seed. On a terrain map, a draw whose cell (f64 `floor(x / 25)`, clamped) allows no hotspot layer is drawn again, up to 1,000 tries, then snapped to the centre of the nearest hotspot cell (ties: lower `r * 400 + c`). The open map accepts the first draw. Queue `HOTSPOT` to every welcomed player on the tick the period changes, and to a player on the tick they are welcomed. Radius 200.

### ADR-011 — One hotspot boss, engagement 150
**Status:** accepted. The Phase 2 histograms exist (2026-12-13). The frame, flag bits, and opcodes are ADR-013. **Position is superseded by ADR-015 (2026-12-18): the boss sits at a fixed period anchor, not the hotspot.** **Identity timing is superseded by ADR-018 (2026-12-20): bosses fall at HP 0 and identity advances on defeat, not on the 1,200-tick clock.** One entity, engagement 150, frame budget, and opcode layout stand.
**Decision:** one boss entity. Its position is the hotspot position in the original ADR-011; ADR-015 replaces that with the fixed period-anchor table and leaves the hotspot as the core seeded point and present shower. Identity advances on defeat under ADR-018 (originally a new identity on each period boundary, `tick / 1200`). No other NPCs until a score is locked. Engagement range is 150 (the enter radius) against the boss anchor. An id kept visible out to 155 cannot hit. Casts are a direction; the server checks range. At most one cast per 10 ticks.
**Wire:** the per-tick boss frame is an extension on the unreliable tail of that tick's snapshot (after `STATE`, before `TICK_END`), only for observers within 150, same path for bots. Target ≤25 bytes per such observer per tick. If it does not fit the current datagram it is another datagram in the **same** snapshot, with the same `nseg`. Nothing is sent between ticks. A personal outcome is reliable and goes only to the attacker, like `RESULT`.
**Budget:** ≤1 KB/tick of extra bytes on the worst observer, and only after per-observer histograms exist. That is a ceiling. Steady state is the boss frame plus rare personal events. Eight `flags` bits are free for the client; bots discard them. The bit layout and the opcode numbers are ADR-013.
**Not this decision:** layer-based fan-out (visibility stays x/y), a melee ring, scattered NPCs, WebGL (ADR-002 stands), town spawns (Q7 stands; ADR-016 later reopens it for the layered valley), or a second USE balance. Core `USE` may be the diegetic loot roll; the balance is still the sum of USE rewards only.
**Consequences:** boss identity, cast checks, and the frame are methods on `World` inside `Step`, after the hotspot point is known and before pack. Tasks and the rejected Kagi items are `docs/phase-2.md`. Which noun lives where is ADR-012.

### ADR-012 — Game nouns are not actors
**Status:** accepted. `Game/` landed with ADR-013 after the histograms. ADR-011's wire and budget are unchanged.
**Decision:** an actor is a consistency boundary, not a noun in the catalog. The only actors are `IngressActor` and `EgressActor`, sixteen of each. They own sockets and the UDP cookie. They do not own game state. The tick thread calling `World.Step` is the single writer for every fact that has to appear in one snapshot.
- **Player.** A cold `SessionRow` plus hot SoA. `playerId` is a row id. Balance changes only in `ApplyParkedUses`. A cast cooldown, when it exists, is one `uint` beside `NextUseTick`.
- **Boss.** One `BossSim` struct on `World`, not one struct per period and not a mailbox. Position is the fixed period anchor from ADR-015 (before ADR-015 it was `HotspotPath.X/Y`). Under ADR-018 the period index and phase are defeat-driven: `BossSim` holds the popcount piece bitmask for periods 0–3, the 30-tick defeat hold, and the spawn ladder (3 distinct pieces summon Santa at period 4; Santa's defeat spawns Krampus as phase 1; Krampus's defeat resets to Grubnas the Goblin King). The struct also holds cast phase, cast start tick, aim angle, a scalar HP when the frame needs a band, and a state version for reliable `STORY` broadcasts.
- **The five periods.** Rows in a static `BossRoster`: Grubnas the Goblin King, Arakokra, Medusa, The Tannenbaum, Santa with Krampus as phase 1 of period 4. They are not entities, not actors, and not grid ids. `ChristmasGame/docs/CharacterIdeas.md` is an unreviewed draft. Its proper names, 18/22-tick rhythm, and hold/root effects enter the roster only after a review copies them into `ChristmasGame/content.md`.
- **Cast shapes.** A value type (wedge, lane, band, circle, annulus) and a pure `Hits` of boss point, player point, and aim. The tick advances one cast phase on the single `BossSim`. No timer on the shape.
- **Player attack.** The Dec 19–23 thin loop. Direction in, range 150 against the boss anchor (ADR-015), cooldown 10 ticks, reliable result to the attacker only, same class as `RESULT`.
- **Boss offense.** Holds, chains, and lost casts from the unreviewed draft use that same pure function, only for observers already inside 150, writing at most one `uint` on the session. That slice waits until the histograms say the worst observer can afford an O(observers in 150) test. The thin demo ships the frame so the client can draw the telegraph.
- **USE.** Stays `UseTable`. Reward names are client strings. No second balance.
- **Camps, townsfolk, shops, the wizard, adds.** Paper in `ChristmasGame/GameIdeas.md`. A later score-locked world that spawns them steps them as structs in one array inside `World`, on this same tick.
**Not this decision:** Cluster, Sharding, a player actor, a zone actor, a boss actor, an inventory or shopkeeper actor, per-actor timers in place of `TickSchedule`, persistence, journals, content-version stamps, Lua or Roslyn, and a YAML content pack. A generic Akka taxonomy that recommends those describes a different program. A new actor appears only for a consistency boundary this process does not have: another process, or a durable account. Gameplay that must be true in the same snapshot as positions stays inside `Step`. `Ask` during `Step` stays forbidden.
**Consequences:** the code is `FantasyPilotMike/Game/BossRoster.cs`, `BossSim.cs`, and `CastGeometry.cs`. `World.Step` calls `Boss.Sync` after `AdvanceHotspot` and before snapshot/pack. It does not `Tell`. The frame carries period, phase, cast id, aim, ticks left in the phase, and an HP band. Byte layout and the eight `flags` bits are ADR-013. `ChristmasGame/` is the review surface, not a runtime assembly. The constraint note is `docs/game-layer-constraints.md`. If that note and this ADR disagree, this ADR wins.

### ADR-013 — Flag bits and opcodes `0xA0–0xAF`
**Status:** accepted 2026-12-14. Closes Q11. The per-observer histograms and the M6.5 send cliff were already recorded, so this ADR landed before the Dec 17 date on the task list. The aimed cast, the personal result, and the canvas HUD stay the Dec 19–23 loop. A cold 3000 step the same day scored 0. The follow-up `--start 2500 --step 500 --max 4000` scored 3500 (tie-break 26,745 bytes/player/s) and failed 4000. The aimed cast and the canvas HUD may start. No send-path edit in that slice. Detail is `docs/phase-2.md`.
**Flags.** The same eight bits sit on `STATE` records and on `TICK_END`. Bots discard the byte. Bit 0 is `Engaged` (`PlayerFlags.Engaged = 1`): this phase writes it on `TICK_END` when that observer's distance to the boss anchor (ADR-015; the hotspot before that ADR landed) is ≤ 150, and leaves every `STATE` flags byte at 0. Copying the bit onto each visible id would be a write per visible record; the histograms do not ask for that. Bits 1–7 are reserved and must be 0.
**Opcodes.** No chat.

| Opcode | Name | Lane | This ADR |
|---|---|---|---|
| `0xA0` | `BOSS` | Server → client, unreliable tail, after `STATE` and before `TICK_END` | Sent each tick to observers within 150 of the boss anchor (ADR-015; hotspot before), bots included |
| `0xA1` | `CAST` | Client → server, reliable | Aimed player bolt. Payload `i16 aim`. Accepted on the reliable lane |
| `0xA2` | `PERSONAL` | Server → client, reliable, attacker only, same class as `RESULT` | Cast outcome. Payload `u8 outcome`, `u8 hpBandAfter` |
| `0xA3` | `STORY` | Server → client, reliable | Boss story state (ADR-018). 8 bytes on the wire: payload `u8 periodIndex`, `u8 phase`, `u8 castId`, `u8 pieces` (0–4 distinct), `u8 defeated` (0/1). Sent on join with WELCOME/HOTSPOT and to every welcomed session on each story change |
| `0xA4` | `TELEPORT` | Client → server, reliable | Demo only. Empty payload. Moves the sender to the town square `(4600, 5400)` and clears direction. Bots ignore it |
| `0xA5–0xAF` | reserved | — | Must not be sent |

**Amended 2026-12-20 (ADR-018):** `0xA3` is defined as `STORY`; boss identity and phase advance on defeat, not on the hotspot clock. The `0xA0` layout is unchanged.
**Amended 2026-12-21:** `0xA4` is demo `TELEPORT`. The client `T` key sends it. Position stays server-owned; `TICK_END` reports the town square.

**`BOSS` layout.** 11 bytes on the wire (`u16` length, opcode, 8-byte payload), under the 25-byte target. Payload, little-endian: `u8 periodIndex` (current boss row, 0–4; defeat-driven per ADR-018, no longer `Hotspot.Period % 5`), `u8 phase` (0, or 1 for Santa's Krampus phase; Krampus spawns when Santa is defeated), `u8 castId`, `i16 aim` (0 is +x, positive is counterclockwise, a full circle is 65536; telegraph aim while the cast phase is not idle), `u16 ticksLeft` (countdown in the current cast phase), `u8 hpBand` (`floor(hp * 255 / MaxHp)`, MaxHp is 10_000). The snapshot tick is the datagram tick. The frame does not repeat x/y; the boss position is the period anchor from ADR-015 (the hotspot before that ADR landed), which the client derives from the period index and shared constants.
**`CAST` / `PERSONAL`.** `CAST` is direction only (2-byte payload). Cooldown is 10 ticks. Range is 150 against the boss anchor (ADR-015; hotspot before). Hit test is `CastGeometry.Hits` with the player-bolt wedge (origin = player, target = boss). Outcomes: 0 hit, 1 miss, 2 out of range, 3 cooldown. A hit subtracts 100 from the scalar HP; the USE balance is unchanged. `PERSONAL` is 5 bytes on the wire and goes only to the attacker.
**Cast ids.** 0 Grubnas the Goblin King, 1 Arakokra, 2 Medusa, 3 The Tannenbaum, 4 Santa, 5 Krampus. Krampus is phase 1 of period 4, not a sixth row. Period 3 is The Tannenbaum (ADR-018).
**Pack.** For an observer inside 150 of the boss anchor the packer reserves those 11 bytes with `TICK_END` on the last segment, so the frame fits and `STATE` records are not dropped to make room. If the reservation needs another datagram, that datagram is part of the same snapshot and `nseg` includes it before the first datagram is sent. An observer kept out to 155 gets neither the frame nor bit 0. `0xA1` is ingress-only. `0xA2` rides the reliable prefix like `RESULT`.
**Not this decision:** boss-offense fan-out of `PERSONAL` to every observer in 150 (ADR-012 still waits on that budget), any write of `STATE` flags, WebGL, extra NPCs.

### ADR-014 — Hotspot presents are client-side (2026-12-18)
**Status:** accepted 2026-12-18; client slice implemented 2026-12-20 (present field, tab-local count, catch flourish, client `USE`/`CAST` input gating). No server, opcode, or wire change.
**Decision:** the core hotspot stays server-owned and seeded (`HotspotPath`, `HOTSPOT` `0x86`, radius 200). What changes is presentation: the browser draws a shower of presents inside the hotspot ring, seeded deterministically from `(hotspot.x, hotspot.y, period tick)` so nearby clients show the same field. Contact is tested against the local player's `TICK_END` position; a contact increments a present count held only in that browser tab. The client sends the core `USE` input only while that local count is above 0 and decrements it when a `USE` is sent; at 0 it draws "no presents" and does not send. The client gates its own `CAST` (`F`) input the same way: one local present per sent `USE` or `CAST`, and at 0 it shows "No presents" and sends neither. Server `CAST` remains independent: it never reads a present count, never rejects for zero, and bots are unaffected. This is client input gating only.
The server's `USE` is unchanged: every accepted `USE` rolls `UseTable`, adds the reward to the balance, and answers `RESULT` within 2 ticks; the only `USE` reject is `REJECT(0x03, 15)` for cooldown. The server never reads a present count and never refuses `USE` for zero; bots run the same server path.
**Not this decision:** a server-side present count or present entity, a new opcode or flag bit, a second balance or inventory, a change to `UseTable` weights/rewards/odds, a client-chosen hotspot position, or any special-case for bots. A later server-authoritative count needs its own ADR, a cold `SessionRow` field beside `NextUseTick`, and a rare reliable personal frame; it still cannot change the core `USE` odds or balance.
**Consequences:** client work in `web/app.js`, `web/index.html`, `docs/client.md`, and `ChristmasGame/content.md` gift labels. The hotspot ring is the present-drop visual; the period floor moves to the boss anchor under ADR-015. No `HOTSPOT` frame, seed, or radius changes. The `web/` fixture seeds a tab-local count for `?dress=1`; live tabs start at 0 and persist the count across hotspot jumps until reload. The wizard trophy hand-off on the four trophy period changes is a client-side drawing in the browser (flat canvas paths and purple smoke, a seeded speech-bubble line, and an extended readable linger); it is not a server entity, wire field, or new opcode.

### ADR-015 — Boss positions are fixed period anchors (2026-12-18)
**Status:** accepted 2026-12-18; server, boss-frame, generated constants, and client slices implemented 2026-12-20 (F-BossAnchor green; `BossAnchors` exported as `BOSS_ANCHORS` in `web/protocol.js`; published-binary conformance run on the scoring open-pads map CONFORMANT, 200 bots/120 s). Periods 0 and 1 nudged to open snow off the center hotspot pad (Goblin King `(5000,4350)`, Arakokra `(5000,5650)`, both outside the 525-unit hotspot bubble); Medusa stays on the frozen mere and Tannenbaum/Santa/Krampus at the square. Supersedes the "position is the hotspot" half of ADR-011, ADR-012, and ADR-013. One entity, engagement 150, the frame budget, and the 11-byte `0xA0` layout stand. (Identity timing is superseded by ADR-018: the roster rows and anchor table stand, but bosses now advance on defeat, not on the 1,200-tick clock.)
**Decision:** one boss per 1,200-tick period, anchored at a static point. Period index is `Hotspot.Period % 5`; period 4 phase 1 (Krampus) shares the period-4 anchor.

| Period | Boss | Anchor `(x, y)` | Place |
|---|---|---|---|
| 0 | Grubnas the Goblin King | `(5000, 4350)` | Open snow just south of the center pad/hotspot bubble (575 from nearest hotspot cell) |
| 1 | Arakokra | `(5000, 5650)` | Open snow north of the center pad (550 from nearest hotspot cell) |
| 2 | Medusa | `(5400, 4600)` | Center of the frozen mere; ice stays walkable on layers 0 and 1 |
| 3 | The Tannenbaum | `(4600, 5400)` | Tree at the square center |
| 4 | Santa / Krampus | `(4600, 5400)` | Christmas market / square; Krampus is phase 1 at the same anchor (spawns when Santa is defeated, ADR-018) |

The anchor table is static data beside `BossRoster` and is exported to `web/protocol.js` by `tools/GenProtocolJs`. Engagement, `CAST` range and hit target, `TICK_END` bit 0 `Engaged`, `0xA0` recipients, and the engaged telemetry split use the anchor instead of `Hotspot.X/Y`. The `0xA0` payload does not gain x/y; the client derives the anchor from the period index already in the frame. `HotspotPath` and `HOTSPOT` remain the core seeded point that bots chase and the client presents as the present shower (ADR-014).
Medusa's mere is frozen walkable ice in this slice; do not make it non-walkable water (its 140-unit short axis would leave most of the 150 cast range unreachable). Spawn rejection (ADR-016) targets hotspot cells only; the town floor around the square may overlap the period 3/4 anchor.
**Not this decision:** per-period hotspot masks, a moving or pathing boss, extra NPCs, cast range past 150, new wire bytes or opcodes.
**Consequences:** landed 2026-12-20. `FantasyPilotMike/Game/BossAnchors.cs` holds the public table beside `BossRoster`; `World.ApplyParkedCasts`, `SnapshotPacker` `Engaged`/`0xA0`/pack, and the engaged telemetry split call the period anchor. Tests F-BossAnchor added; F-Cast and boss-frame tests updated to the anchor. `tools/GenProtocolJs` exports `BOSS_ANCHORS`; the client draws boss, floor, telegraph, and HUD at the anchor and the hotspot ring as the present visual. Updated `docs/client.md`, `ChristmasGame/docs/terrain-plan.md` ring skin, `docs/game-layer-constraints.md`, and `docs/world-tick-flow.md`. Bots ignore `0xA0` and still chase the core hotspot, so core score should not regress; a local ramp is still required because the boss-frame observer set changes.

### ADR-016 — Layered valley and 525-unit spawn reject (2026-12-18)
**Status:** accepted 2026-12-18 (paper); Phase 1 generator landed 2026-12-18; Phase 2 legal-spawn mask/reject landed 2026-12-18; scoring map swapped 2026-12-18; **scoring map then swapped again the same day to the experimental open-pads map (ADR-017), so the layered valley is a generator/fixture and scoring `terrain.txt` is `CreateOpenPads()` with the 525-unit spawn reject active over open floor**. Reopens Q7 for terrain-conditioned spawn. Phase 1 (`CreateLayeredValley()` + `TerrainLayeredValleyTests` F-SpawnFloor): `TerrainValidator.Validate` empty, 1,468 spawn cells, 2,315 hotspot cells, 6,352 basin cells, minimum cell-square gap 525.5949, trailhead `(column 183, row 239)`; generator counts match the paper. Phase 2 precomputes the legal-spawn mask at map load (`TerrainMap.AllowsSpawn`, 1,468 legal cells on the layered valley, 525-unit cell-square reject) and `DrawUniformSpawn` accepts only legal-spawn cells when the mask is non-empty, falling back to the layer-0 rule when it is empty (`CreateDensity()` and the old `CreateValley()` fixture); `TerrainSpawnRejectTests` (F-SpawnReject) cover the mask, parse round-trip, boundary, spawn behavior, and legacy fallback. Phase 3 artifacts and gate landed 2026-12-18: `tools/GenTerrain` emitted the layered candidate/biome/preview and `terrain.txt` was byte-identical to `ChristmasGame/terrain-candidate.txt` at that gate; `tide-bot --mode check` on the candidate is CONFORMANT (200 bots, 120 s, visibility 100%, chase hold 100% within 1.5 radii each period, REJECT 17 probes 27/27); the telemetry-off 8-core full ramp on the candidate scored **11,500** (tie-break 69,268 B/player/s, first fail 12,000 on tick p95/p99 only, half-step 11,500 PASS, every passing step 100% visibility and ~99%+ within 1.5 radii). The old `CreateValley()` stays as a validator fixture. Geometry and counts are worked through in `docs/terrain-world-plan.md`.
**Decision (historical; superseded for scoring by ADR-017):** the scoring valley is layered with headers `free 7` / `hotspot 4`. Cell is 25 units; `spawn cell` is layer 0; `hotspot cell` is layer 2.

| Layer | Bit | Valley cells | Mask | Role |
|---|---|---|---|---|
| 0 | `1` | Basin cells within 540 units of square center `(4600, 5400)` — the town spawn floor (1,468 cells on paper) | `3` (layers 0 and 1) | Spawn and walking. Not a hotspot layer |
| 1 | `2` | Rest of the basin outside the town floor and hotspot field | `2` (shared cells carry `3`, `6`, or `10`) | Walkable transit and 525-unit buffer. Not spawn, not hotspot |
| 2 | `4` | Hotspot/present field: basin cells whose cell square is more than 525 from every layer-0 cell square (2,315 cells on paper) | `6` (layers 1 and 2) | Hotspot landing. Free, so bots can stand and walk there |
| 3 | `8` | Crag (everything outside the basin), plus one north-rim trailhead cell | `8`; trailhead `10` (layers 1 and 3) | Locked. The trailhead keeps a `REJECT 17` cell within free-layer walking range of spawn |

Layer 0 is the only spawn layer and no layer-0 cell square is within 525 units of any hotspot-legal cell square (minimum paper gap 525.59 units; corner slack 12.5√2). `HotspotPath` still redraws up to 1,000 times and snaps to the nearest hotspot cell; on this mask period 0 lands in the layer-2 field and later 3,000-unit jumps usually snap to a field cell. Spawn stays a uniform world draw onto layer 0; the server precomputes a legal-spawn mask at map load and rejects any candidate within 525 units of any hotspot-legal cell, falling back to the layer-0 rule when that mask is empty. No authored spawn point, no spawn bias, and no second mask.
**Gate:** met 2026-12-18. A seeded generator next to `CreateValley()` produces the layered map; `TerrainValidator.Validate` is empty; a count test proves every spawn cell square is >525 from every hotspot cell square and the spawn count is the town floor, not the crag; `tide-bot --mode check` is CONFORMANT; the chase hold is ≥50% of chasers; a local ramp clears the last locked score (no prior current-branch baseline was recorded, so the candidate ramp is the new baseline; the historical 14,000 was on the old atrium map). Scoring `terrain.txt` changed only after that gate, and Q6/Q7 were updated in the same change.
**Not this decision:** per-period hotspot cells, changing `CreateDensity()`, making the mere non-walkable or a new ice layer, changing `HotspotPath` math, spawn scattering beyond the reject, or any map swap before the gate.
**Consequences:** landed. `FantasyPilotMike/Terrain/TerrainMap.cs` holds the layered generator and the legal-spawn mask/reject in `DrawUniformSpawn`. The layered valley remains a generator/fixture (`CreateLayeredValley()` + `TerrainLayeredValleyTests`; `TerrainSpawnRejectTests` keeps layered coverage); after ADR-017 the scoring `terrain.txt` is the open-pads map (`CreateOpenPads()`, `free 3` / `hotspot 2`, layer 0 on almost every cell, nine 7x7 layer-1 pads, 525-unit spawn reject active over open floor with 140,875 legal cells). `TerrainValleyTests` checks the committed scoring files against `CreateOpenPads()`, and `tools/GenTerrain` emits the open-pads candidate/biome/preview. `docs/terrain-world-plan.md`, `ChristmasGame/docs/terrain-plan.md`, `AGENTS.md`, `README.md`, `docs/phase-2.md`, `docs/game-layer-constraints.md`, `docs/server-overview.md`, and this plan's Q6/Q7 are updated in the same change. Next ADR-016-adjacent slices are boss anchors (ADR-015), client presents (ADR-014), or a performance baseline.

### ADR-017 — Experimental open-pads scoring map (2026-12-18)
**Status:** experimental, accepted 2026-12-18; **kept after local ramp gate 2026-12-18**. Supersedes the scoring-file half of ADR-016 (`terrain.txt`); ADR-016's legal-spawn mask and 525-unit reject remain landed and active. Ramp results on the published ReadyToRun binary (8-core pin, seed 42, telemetry off): from `--start 10000`, every step 10 000–15 000 PASS (cap hit, score 15 000, tie-break 34 859 B/player/s, visibility 100%); from `--start 14000 --max 20000`, 14 000–18 000 PASS, **19 000 FAIL** (tick p95/p99 543/626 ms, input p95 112 ms, vis 100%, chasers 43%), half-step 18 500 FAIL (821/899 ms), score **18 000**, tie-break 49 808 B/player/s, odds PASS. No standalone `tide-bot --mode check` or telemetry-on tick stats were recorded; the ramp checks all passed. This moved the local baseline from 13 000 (valley maps) to 18 000.
**Decision:** replace scoring `terrain.txt` with `TerrainMap.CreateOpenPads()` (top-leaderboard style: open walkable world plus tiny layer-masked hotspot pads). Headers `free 3` / `hotspot 2`. Grid stays 400×400 cells of 25 units. Every cell allows layer 0 (default mask `1`; 160,000 layer-0 cells, 0 blocked, no crag rim). Nine 7x7 pads of mask `3` (layers 0 and 1) are centered at cell columns/rows 80, 200, 320 (cols/rows 77..83, 197..203, 317..323; world centers 2000, 5000, 8000; 3000-unit spacing). Those 441 cells are the only layer-1 and hotspot-legal cells. A 3x3 mask-`9` patch (layers 0 and 3) at columns 198..200, rows 140..142 is open layer-0 floor outside every pad; layer 3 is not in `free 3`, so it is the locked-layer demo for `REJECT 17`. Biome keeps the valley stamps (snow/pine/cobble/ice) as client tint only.
**Why:** test whether the tiny 4%-basin layered map was the bottleneck before spending more time on terrain shaping. The layered valley generator (`CreateLayeredValley()`) and its geometry stay as a fixture (`TerrainLayeredValleyTests`, `TerrainSpawnRejectTests` layered coverage); `CreateValley()` remains the legacy fixture.
**Consequences:** `TerrainMap.CreateOpenPads()` added beside the fixtures; `tools/GenTerrain` emits the open-pads candidate/biome/preview; scoring `terrain.txt` is byte-identical to `ChristmasGame/terrain-candidate.txt`; `TerrainValleyTests` checks committed files against `CreateOpenPads()`, validator empty, headers `3`/`2`, 160,000 layer-0 cells, 441 hotspot cells, 9 mask-9 cells, and 140,875 legal spawn cells. Q6/Q7, `docs/terrain-world-plan.md`, `ChristmasGame/docs/terrain-plan.md`, `AGENTS.md`, `README.md`, `docs/phase-2.md`, `docs/game-layer-constraints.md`, and `docs/server-overview.md` name the open-pads map as scoring. ADR-015 anchors remain paper points; all five are on walkable floor on this map (period 0 at the center pad). The open-pads map is kept (18 000 local ramp vs 13 000 on the valley maps); the layered valley stays a fixture. Remaining story-lane slices are boss anchors (ADR-015) and client presents (ADR-014), with details in `docs/terrain-world-plan.md` and `PerformancePlan.md`.

### ADR-018 — Defeat-driven bosses, pieces, and the Santa/Krampus arc (2026-12-20)

**Status:** accepted 2026-12-20; implemented on `ui/final-battle`. Supersedes the clock-driven identity and phase rules in ADR-011, ADR-012, ADR-013, and ADR-015. Keeps the one-boss design, the ADR-015 anchor table, engagement 150, cast cooldown, the `0xA0` layout, `Engaged`, the hotspot's core 1,200-tick seed clock, ADR-014 presents, and bots unchanged.

**Decision:**
- **HP death.** A boss falls when its scalar HP reaches 0 on a player hit. The defeat holds for `DefeatHoldTicks = 30` ticks (1.5 s) with `defeated = true` and `hpBand = 0`; casts during the hold answer `PERSONAL` `Miss` with the current `hpBand` and never damage or credit a piece again.
- **Distinct pieces.** On defeat, each trophy boss (periods 0–3: Grubnas the Goblin King, Arakokra, Medusa, The Tannenbaum) credits its bit in a distinct piece mask; `pieces` is the popcount (0–4). A piece is credited once per defeat cycle. Santa/Krampus (period 4) credit no piece.
- **Santa summon.** When a trophy boss falls and `pieces >= 3`, the next spawn is Santa (period 4, phase 0) at the market anchor `(4600, 5400)`. Otherwise the next unfought trophy period in 0–3 order spawns. With the 3-piece gate, a straight run is Grubnas the Goblin King → Arakokra → Medusa → Santa; The Tannenbaum is the fourth trophy boss and is skipped once the gate is met.
- **Santa → Krampus.** Defeating Santa spawns Krampus (period 4, phase 1, `CastKrampus`, same market anchor, full HP); this replaces the `tick % 1200 >= 600` phase flip.
- **Loop.** Defeating Krampus resets the piece mask/count and spawns Grubnas the Goblin King (period 0) at full HP.
- **Hotspot clock.** `tick / 1200` still advances the core hotspot path and `HOTSPOT` frames for bots and the present shower; it no longer selects boss identity or anchor. Boss anchor is `BossAnchors.ForPeriod(Boss.PeriodIndex)` for the live identity.
- **Reliable `STORY` frame (`0xA3`).** 8 bytes on the wire, payload `u8 period, u8 phase, u8 castId, u8 pieces, u8 defeated (0/1)`. Sent reliably on join in the WELCOME/HOTSPOT group and to every welcomed session whenever the story-visible state changes (defeat or spawn). It is the client's authoritative identity/anchor/floor/piece state; `0xA0` remains the local per-tick aim/ticksLeft/hpBand frame and its layout does not change.
- **Names.** Period 0 is `Grubnas the Goblin King`; period 3 is `The Tannenbaum`.

**Not this decision:** the hotspot period clock, ADR-014 present field/input gate, a server inventory or second balance, a wizard server entity, new `STATE`/`TICK_END` flag bits, more than one live boss, changes to cast range 150 or cooldown 10 ticks, or any bot/send-path change.

**Consequences:** `BossRoster` (names, `PiecesToSummonSanta = 3`, `TrophyPeriodCount = 4`, `DefeatHoldTicks = 30`, `CastTannenbaum`) and `BossSim` (piece mask/count, defeated hold, defeat-driven advance, `StateVersion`, `Sync(uint tick)`); `World.Step` marks all welcomed sessions `NeedsStory` when `StateVersion` changes and new welcomes get `NeedsStory`; `World.ApplyParkedCasts` uses the live `Boss.PeriodIndex` anchor and returns `Miss` while defeated; `SnapshotPacker.PackSession` appends `STORY` after HOTSPOT; `SessionRow.NeedsStory`; `Opcodes.Story`/`Wire.AppendStory`/`Wire.StoryFrameBytes`; `GenProtocolJs` exports `S.STORY`, `P.STORY_FRAME_BYTES`, and `P.PIECES_TO_SANTA`. Client `web/app.js` uses reliable STORY for identity, anchor, floor color, HUD name, pieces HUD, and defeat/wizard/spawn beats (wizard anchors captured at defeat time; no wizard on Santa or Krampus; Santa→Krampus uses the existing path-swap beat). Tests: `BossStoryTests` (F-Story/F-Defeat) added; `BossSimTests`, `BossFrameTests`, `BossAnchorTests`, `BossRosterTests`, `HelloTests`, and `HotspotTests` updated. Docs updated in the same change: `ChristmasGame/content.md`, `ChristmasGame/GameIdeas.md`, `ChristmasGame/Plan.md`, `docs/client.md`, `docs/game-layer-constraints.md`, `docs/world-tick-flow.md`, `docs/phase-2.md`, `docs/terrain-world-plan.md`, `ChristmasGame/docs/terrain-plan.md`, `ChristmasGame/docs/terrain-picture.md`, `docs/client-dressing-plan.md`, `AGENTS.md`, and `README.md`.

---

## 5. Open questions

| # | Question | Default | Revisit |
|---|---|---|---|
| Q1 | Ingress: `Akka.IO.Udp` or a raw socket? | **Closed.** One blocking `Socket` per port. The ingress actor binds it and runs `recvfrom` on a dedicated thread (Linux: `recvmmsg` takes up to 64 datagrams per syscall on that same thread). Akka.IO is off the data path | reopen if receive threads show up in the wall |
| Q2 | Egress: `Udp.Send` or `sendmmsg`? | **Closed.** Same socket. Linux `sendmmsg` from the egress actor. macOS `sendto` loop, same batch, for local runs. No per-datagram `ByteString` | M6.1+ if mailbox / `send_ms` wall at 3k (`docs/egress-timeline-findings.md`) |
| Q3 | Visible-set structure | **Closed.** ADR-009 | — |
| Q4 | Reliable lane: port Rust or reimplement? | Reimplement from PROTOCOL.md, golden frames beside it | M3 |
| Q5 | SoA or AoS? | **Closed.** SoA for x, y, dx, dy, layer, flags, sequences. AoS for the cold row (name, endpoint) | — |
| Q6 | Terrain map? | **Closed for current scoring (updated 2026-12-18, ADR-017).** `terrain.txt` is the experimental open-pads map (`CreateOpenPads()`): `free 3`, `hotspot 2`; layer 0 is allowed on every cell (default mask `1`; 160,000 layer-0 cells, 0 blocked, no crag rim). Nine 7x7 pads of mask `3` (layers 0 and 1) centered at cell columns/rows 80, 200, 320 (cols/rows 77..83, 197..203, 317..323; world centers 2000, 5000, 8000; 3000-unit spacing) are the only layer-1 and hotspot-legal cells (441 cells). A 3x3 mask-`9` patch at columns 198..200, rows 140..142 is open layer-0 floor outside every pad with locked layer 3 for `REJECT 17`. Validator runs before the file is trusted. No file is the open map. `CreateLayeredValley()` (`free 7` / `hotspot 4`, ADR-016) remains a generator/fixture, `CreateValley()` stays a validator fixture, and `CreateDensity()` remains a test fixture only | — |
| Q7 | Spawn policy | **Closed for current scoring (updated 2026-12-18, ADR-016/ADR-017).** Spawn cells are open layer-0 floor with the 525-unit reject active: the server precomputes a legal-spawn mask at map load (`TerrainMap.AllowsSpawn`, 140,875 legal cells on the scoring open-pads map) and rejects any candidate whose cell square is within 525 units of any hotspot-legal cell square; an empty mask falls back to the layer-0 rule (fixtures and open map). Uniform draw onto the legal mask; no spawn bias or authored spawn point | — |
| Q8 | Web rendering | **Closed at M4.** Canvas, `requestAnimationFrame`, interpolate, camera on the player. Phase 2 does not replace this with WebGL | — |
| Q9 | Cluster.Sharding as a learning exercise? | No | after the entry is submitted |
| Q10 | Persistence | None. The USE balance lives in the row for the run | never in v1 |
| Q11 | `STATE` / `TICK_END` flag bits, and `0xA0–0xAF` opcodes | **Closed.** ADR-013 / ADR-018. Bit 0 is `Engaged` on `TICK_END` inside 150 of the boss anchor (ADR-015; hotspot before). `0xA0` is the boss frame. `0xA1` / `0xA2` are the aimed cast and personal result loop. `0xA3` is reliable `STORY` (identity, pieces, defeated). `0xA4` is demo `TELEPORT` to the town square. `0xA5–0xAF` remain reserved | — |

---

## 6. The budget model

**Visible pairs per tick** is the metric. Local density sets it. Player count does not.

Per player, the cap is 100 KB/s, so 5,000 bytes per tick. A `TICK_END` frame is 21 bytes and a `STATE` frame header is 9 (`u16 len`, opcode, `u32 tick`, `u16 n`), and every datagram spends another 21 on the `DATA` header. After those headers the practical headroom is roughly **350 records per tick**, not 5,000 / 13. The 100-datagram cap allows 5 datagrams per tick, so bytes bind first.

| Tier | Records/s | Payload bytes/s |
|---|---:|---:|
| Near (≤50), every tick | 20 | 260 |
| Far (50–155), every 4th tick | 5 | 65 |

**What the crowd actually is.** Forty percent of bots are swarmers. After one reaches the hotspot it picks a personal point uniformly in a disc of radius `1.5 × 200 = 300` and stops within 6 units. The disc is 600 units across, so it is not a clique, and only the inner 50 units is updated at 20 Hz. The hotspot also jumps 3,000 units every 60 seconds, which is 30 seconds of walking, so for about half of each period the crowd is still in transit.

This table is an **upper bound** for one observer at the center, assuming every swarmer has already settled and the spots are uniform. `near = N / 36`, `within 155 = N × 155² / 300²`, `records/tick = near + far/4`.

| Settled swarmers | Near | Far | Records / tick | Payload / s |
|---|---:|---:|---:|---:|
| 800 (2,000 bots) | 22 | 191 | 70 | ~18 KB |
| 2,000 (5,000 bots) | 56 | 478 | 175 | ~46 KB |
| 4,000 | 111 | 957 | 350 | ~91 KB |

Tidepool's published measurement on the official box is looser than this bound: at 13,000 players a swarmer saw about 400 others, about 44 of them inside 50, about 130 records per tick, about 40–50 KB/s, and the confirmed hold was 13,000. Their fan-out reached 49 ms of the 50 ms budget around 14,000–15,000, in Rust with `sendmmsg`.

So at 2,000–5,000 the conformance risk is a gen-2 pause, a drifting clock, or an allocating send path. It is not the 100 KB rule and it is not the 9×9 scan. The M2 benchmark is this disc: 40% of entities inside radius 300, the rest scattered. Report records emitted and nanoseconds per emitted record. A uniform 13,000 × 13,000 query answers a question the bots will not ask.

---

## 7. The per-tick pipeline

`World.Step(uint tick)`, on the clock thread, in this order.

```
1. Drain both lanes with TryRead. Apply acks now. Park everything else.
   Coalesce parked MOVE values to the greatest sequence.
2. Session signals. CONNECT allocates a row that is not yet in the world.
   BYE, the 5 s timeout, and malformed-frame drops mark rows closing.
   Closing rows are excluded from the grid this tick.
3. Game inputs for rows that are still live. Ignore a frame whose row does not
   exist yet. Game HELLO welcomes and spawns. Then LAYER, then USE, then movement.
   Rejects join the reliable prefix. A player gets at most one HOTSPOT this tick.
4. Rebuild the grid from live, welcomed slots only. Cell index is SpatialGrid.CellOf.
5. Hotspot. The path is constructed at period 0 when the process starts.
   When tick / 1200 increases, advance exactly one period. On a terrain map,
   redraw a miss up to 1,000 times, then snap (ADR-010). Queue HOTSPOT
   to every welcomed player on that tick, and to a player on the tick they
   are welcomed. Then `BossSim.Sync(tick)` (ADR-018): first sync spawns
   Grubnas the Goblin King (period 0). A boss at HP 0 holds defeated for
   `DefeatHoldTicks = 30` ticks, then the next identity spawns: three
   distinct trophy pieces (periods 0–3) summon Santa at period 4; Santa's
   defeat spawns Krampus (period 4 phase 1); Krampus's defeat resets the
   pieces and spawns Grubnas. When `Boss.StateVersion` changes, every
   welcomed session is marked for a reliable STORY frame. The hotspot clock
   no longer selects boss identity. The boss anchor is the static period
   table from ADR-015 for `Boss.PeriodIndex`; it is not `Hotspot.X/Y`.
6. Snapshot. Near 3×3 every tick. Full 9×9 on that viewer's stripe
   (`(tick & 3) == (playerId & 3)`). Hysteresis, INFO, LEAVE, STATE bytes.
   Near records are packed ahead of far records.
7. Pack one snapshot per welcomed session: reliable frames (WELCOME, HOTSPOT,
   STORY, INFO, LEAVE, RESULT, REJECT, resends that are at least 5 ticks old),
   then STATE if any records, then BOSS (`0xA0`) when that observer is within
   150 of the boss anchor (ADR-015), then TICK_END. TICK_END flags bit 0
   matches that same range. STATE flags stay 0. STORY is sent on join and on
   each story change (defeat or spawn) per ADR-018.
   Return the 16 port batches. The clock publishes each batch into that port's slot.
   Egress takes the slot when the previous send returns. Step does not send.
```

A player is excluded from step 6 until game `HELLO` has been applied and `WELCOME` is in that same snapshot's reliable prefix. `WELCOME.tick` is this tick. Spawn is the uniform draw from Q7, redrawn until the cell allows layer 0; under ADR-016, when the map's precomputed legal-spawn mask is non-empty (the scoring open-pads map) the draw must also land on a legal-spawn cell (more than 525 cell-square units from every hotspot-legal cell), while an empty mask keeps the layer-0 rule. On the open map the first draw stands.

### 7.1 Grid rebuild

```csharp
Array.Clear(_cellCounts);
for (int i = 0; i < _live; i++)
{
    _cellOf[i] = SpatialGrid.CellOf(_y[i]) * SpatialGrid.GridSize
               + SpatialGrid.CellOf(_x[i]);
    _cellCounts[_cellOf[i]]++;
}
int acc = 0;
for (int c = 0; c < SpatialGrid.CellCount; c++)
{
    _cellStart[c] = acc;
    acc += _cellCounts[c];
    _cursor[c] = 0;
}
for (int i = 0; i < _live; i++)
    _items[_cellStart[_cellOf[i]] + _cursor[_cellOf[i]]++] = i;
```

### 7.2 Snapshot, per observer

Each session owns two `List<uint>` buffers, `Visible` and `VisibleScratch`, and swaps those two with itself at the end of its scan. A single scratch list handed from a small observer to a crowded one reallocates every tick (the 5k probe was ~400 KB/step, almost all of it in interest). `_stamp` and the distance list are per interest worker, indexed by player id. The generation increases by 2 per observer on that worker. A stale mark cannot equal the next observer's `gen` or `gen + 1`, so the scratch is not zeroed between observers. If the generation would pass `int.MaxValue - 2`, zero that worker's stamp and start again at 2.

The 9×9 window is the stripe scan. Each row is clipped to the keep-radius circle (one extra cell of slack) before the inner scan. The grid stores x, y, and id in cell order so that scan reads them sequentially. Pair counts on the settled disc did not change.

A non-stripe tick does not walk 9×9. It walks the 3×3 near window (`SpatialGrid.NearCellRing` is 1) and publishes only ids inside 50. An id already visible and absent from that walk stays in the set with no `STATE` and no `LEAVE` while it is still inside 155 and the session is live. Closing, a missing slot, or a distance past 155 emits `LEAVE` on that tick. The stripe tick is the full walk: far enter, far `STATE`, and any leave the near walk has not already emitted. A handed-off batch does not change which walk runs.

```csharp
const float EnterR2 = 150f * 150f;
const float KeepR2 = 155f * 155f;
const float NearR2 = 50f * 50f;
```

```csharp
int gen = _scratchGen += 2;
foreach (var id in session.Visible) _stamp[id] = gen;

_current.Clear();
_dist2.Clear();
var window = SpatialGrid.Window(sx, sy);
for (int r = window.R0; r <= window.R1; r++)
for (int c = window.C0; c <= window.C1; c++)
{
    int cell = r * SpatialGrid.GridSize + c;
    for (int k = _cellStart[cell]; k < _cellStart[cell] + _cellCounts[cell]; k++)
    {
        int slot = _items[k];
        if (slot == selfSlot) continue;
        int id = _playerId[slot];
        float dx = _x[slot] - sx, dy = _y[slot] - sy;
        float d2 = dx * dx + dy * dy;
        bool wasVisible = _stamp[id] == gen;
        if (d2 > (wasVisible ? KeepR2 : EnterR2)) continue;
        _current.Add(id);
        _dist2.Add(d2);
    }
}

foreach (var id in _current)
{
    if (_stamp[id] != gen) QueueInfo(session, id);
    _stamp[id] = gen + 1;
}
foreach (var id in session.Visible)
    if (_stamp[id] == gen) QueueLeave(session, id);

bool emitFar = (tick & 3) == (session.PlayerId & 3);
for (int n = 0; n < _current.Count; n++)
{
    if (_dist2[n] > NearR2 && !emitFar) continue;
    writer.Copy(_encoded[_current[n]]); // 13 bytes, encoded once this tick
}

// _current is this session's VisibleScratch. Do not reuse it for the next observer.
// Do not zero _stamp here. The next observer takes gen + 2.
(session.Visible, session.VisibleScratch) = (_current, session.Visible);
```

`QueueInfo` / `QueueLeave` append to the reliable prefix. They do not write a socket. Every new reliable chunk enqueues the same way: `REJECT` / `RESULT` first in the tick, then `INFO` / `LEAVE` / a new `HOTSPOT` (Tidepool's `events` then `view.out`). In-place `HOTSPOT` coalesce does not add a chunk. A chunk stays due until the batch that copied it is claimed. The resend wait is 5 ticks after that claim. Due chunks then ride the snapshot in order, oldest first, up to 255 datagrams (`nseg` is a `u8`). The tail stays queued and is still due next tick. There is no REJECT priority lane. Past 512 KB unacked, the session is dropped.

Each welcomed player's 13-byte record (`u32 id, f32 x, f32 y, u8 flags`) is encoded once per tick during the grid rebuild, in grid-cell order and indexed by grid position rather than player id. A session's `Visible` list still holds player ids, near then far; the view also records the grid positions of the records it emits (near, stamp band, middle, edge) and pack copies each 13-byte record straight from grid storage into the datagram slot. The wire layout and the near-then-far order do not change.

A far id's `STATE` is owed from the stripe walk until a batch that copied those records is claimed. While it is owed, a non-stripe tick packs it from the visible set. That repays a stripe snapshot the slot replaced before egress took it. Near records in that tick are still this tick's positions.

### 7.3 Who owns what

| Piece | Count | Owns |
|---|---|---|
| `IngressActor` | 16 | one socket, the stateless cookie, a receive thread (Linux `recvmmsg(64)`) that parses into the two lanes |
| Tick thread + `World` | 1 | every row, the grid, visible lists, hotspot path, USE balances, snapshot bytes |
| `EgressActor` | 16 | one socket. `sendmmsg` or `sendto` of a finished batch. Does not decide who is visible |

That is 32 actors, the tick thread, and 16 receive threads blocked in `recvfrom` (Linux `recvmmsg(64)`). Say this in the README when it exists, so the actor count reads as a choice.

**Buffers.** A batch has one owner. The clock does not wait for egress, and the next `Step` can start before egress has sent, so `Step` must publish a buffer it will not write again. `PortBatchPool` keeps a per-port LIFO of batches (three preallocated, more if takes are not released) and one slot. `Step` acquires a free batch and clears it on the tick thread. The clock `Publish`es into the slot. A newer publish releases the previous unsent batch and does not claim it. Egress `TryTake`s the slot, claims that generation before the first syscall, sends every datagram, and `Release`s in a `finally`. A `Flush` tell is only the wake-up, and only when one is not already pending. `HandOff` is the fixture stand-in for a take: the bytes stay intact and the generation is claimed. A batch nobody publishes or hands off is claimed when the next `Acquire` reclaims it. Retained MTU slots are pinned-object-heap arrays, so the address `sendmmsg` uses is stable without a `GCHandle` or a `Free`. Two owners of one array is a use-after-return.

**Backlog.** If a session's unacked reliable bytes exceed 512 KB, drop the session through the same `LEAVE` path. One client does not get to stall the port.

---

## 8. Session lifecycle

| State | What is true | What is allocated |
|---|---|---|
| Cookie | UDP `HELLO` in, `CHALLENGE` out | Nothing in `World` |
| Connected | Cookie checked, row allocated, not in the snapshot | Slot, session id, player id |
| Welcomed | Game `HELLO` applied this tick or earlier | Spawn, name, `WELCOME`, current `HOTSPOT`, included in the snapshot |
| Closing | `BYE`, 5 s of silence, malformed core frame, or the 512 KB backlog | `LEAVE` to every observer who still lists the id, then the slot is freed |

Name rules on game `HELLO`: keep ASCII letters, digits, space, `_`, `-`, `.`. If the result is empty or longer than 16 bytes, the server picks a name. Spawn on a point the open map allows (any point in range). `flags` are 0 until the game defines them. Layer on the wire is 0.

The reliable cursor moves forward when the ack arrives, including acks whose `MOVE` was dropped or whose datagram carried no game frame. A sequence number names one reliable body of whole frames. Each frame in that body is applied once, then the cursor advances by one. A sequence already applied is ignored. A gap waits. Do not apply `USE` number 4 because number 3 has not arrived, and do not apply number 3 twice when the resend shows up.

---

## 9. Milestones

Each gate is blocking.

### M0 — Handshake, clock, empty world
Console host, Akka.Hosting, 16 port bindings, stateless cookie, `CONNECT`, game `HELLO`, `WELCOME`, `TICK_END` with a fixed position, `BYE`, 5 s timeout, malformed-frame drop. `World.Step` runs on the clock thread. No sends between ticks.
**Gate:** `tide-bot --mode check` connects, stays connected, sees a monotonic `TICK_END`, and reports no protocol errors. The counter starts at 0 when the process starts. A bot that connects later sees the current value, and the hotspot period is computed from that same counter. F-Tick, F-Hello, F-Bye are green.

### M1 — Movement
`unit_dir`, the 5-unit step, clamp, sequence rules, `lastMoveSeq` in `TICK_END`. SoA hot layout (Q5) and uniform spawn (Q7) land here.
**Gate:** check mode reports 0 wrong positions and 0 missed ticks at 100 bots. F-Move is green.

### M2 — Interest management
Grid, the snapshot in §7.2, stripe, `INFO`, `LEAVE`, `seg`/`nseg`, pooled buffers.
**Gate:** 0 visibility misses at 200 bots. `visible pairs/tick` is recorded. The snapshot path allocates nothing (`dotnet-counters`). F-Window (already green), F-FarSkip, F-Leave, F-Info, F-Budget are green.

### M3 — Reliable lane, USE, hotspot, LAYER
In-order reliable apply, resend at 5 ticks inside a later snapshot, `RESULT`, `REJECT` 15 and 16, hotspot path, `HOTSPOT` on join and on the jump.
**Gate:** full `--mode check`. 0 wrong balances. Odds within 5σ. F-Hotspot, F-Use, F-Resend, F-Layer are green.

### M4 — Web client
`web/index.html`, frame splitter, canvas, camera. Playable through the official bridge.
**Done:** lean ES modules (`wire.js` splitter + `app.js` lerp/camera); `protocol.js` from `tools/GenProtocolJs`; HELLO / MOVE / USE; HOTSPOT ring; no game extensions yet.

### M5 — The first real numbers
Ramp 1,000 → 2,000 → 5,000. Publish jitter, mailbox time, datagrams/s, bytes/player/s, GC pauses, and visible pairs. The benchmark input is the settled disc from section 6.
**Gate:** a written curve of bots versus p99, and a one-paragraph statement of the ceiling.

**Local results (macOS, `PORT=7100`, seed 1; see `bench/`):** `tide-bot --mode check` CONFORMANT. Official-style ramp failed at 1,000 on `illegal LAYER accepted` (probe timeouts; `layer_fail=0`), half-step **500 PASS**. Tick path stayed cheap (`step_ms` p99 ≈ 0, egress mailbox p99 ≈ 1–7 ms, ingress held/pauses 0). Settled-disc `--alloc-probe`: 800/2000 swarmers **0 B/Step**, pairs ≈ 30.8k / 201k.

| Bots | tick p50/p95/p99 (ms) | bytes/player/s | notes |
|---|---|---|---|
| 200 (check) | 1 / 2 / 2 | — | LAYER probes 0–1 fails (allowed) |
| 500 (ramp half-step) | 2 / 3 / 3 | ~2.0–2.6 KB | PASS; score so far |
| 1000 (ramp) | 3 / 6 / 7 | ~1.6 KB | FAIL: LAYER probe timeouts ~3–5 / ~500–600 |

**Ceiling (local):** On this laptop the conformance ceiling is **~500 bots**, and it is **not** tick jitter or snapshot CPU. The binder is **reliable-lane LAYER probe answers under load** (REJECT applied/`layer_fail=0` but bots time out waiting). Q1 and Q2 are closed on the raw socket so the steady send path does not allocate a `ByteString` per datagram. The 5k settled-disc step is about 10 ms after the port split. Official 8 vCPU numbers still TBD.

### M6 — Optimisation
OTel on the 1,000-bot ramp did not show a send wall (`docs/layer-reject-metrics.md`). `rej_age_ms` p99 was 100–250 ms and step / mailbox / tell p99 stayed about 0–2 ms. The later 5k disc probe put interest + pack at about 44 ms of the 50 ms budget, and `Step` still allocated on every tick after the first.

**Done (baseline):**

1. `PublishReadyToRun` is set. It applies when M7 `build.sh` publishes on the scoring box, so crossgen targets Ice Lake. Server GC is already on. Before the clock starts, a throwaway world welcomes 400 disc players and steps 100 ticks. The live world’s player ids stay empty.
2. **Send path.** One socket per port. Linux `sendmmsg`, macOS `sendto`, retained slots, no per-datagram `ByteString`. `send_ms`, `send_calls`, and `send_dgrams` are the readout. A syscall count of one per batch is a Linux measurement.
3. **`Parallel.For` over the 16 ports is on.** The allocation in the 5k probe was the shared visible-list swap, not the snapshot itself. After each session kept its own pair of lists, the first measured step allocated 0 B and interest + pack was still ~41 ms. Splitting ports dropped that to ~10 ms (interest ~6, pack ~4) at 5,000 swarmers on this laptop, with the same pair and record counts. `Parallel.For` itself leaves about 5 KB/step. Probe: `dotnet run -c Release --project FantasyPilotMikeBenchmarks -- --phase-probe`.
4. Terrain, validator first. `terrain.txt` is the density lever: `free 1`, `hotspot 1`, layer 0 on cells `[160, 240)` (world `[4000, 6000)²`), row 239 is `3` so a locked layer 1 is in walking range, every other cell is `2`. Nothing is blocked. Spawn and the hotspot both stay on that square. The 50% chase hold is a bot measurement, not a static check.

**Gate (baseline):** F-Slide, F-Layer17, F-SpawnCell, F-HotspotSnap, and the validator fixtures are green. Open-map fixtures stay green.

**Local check** (`PORT=7200`, seed 1, `--terrain terrain.txt`, 200 bots, 120 s): terrain, movement, positions, hotspot, USE, and locked `REJECT 17` (31/31) passed. Chasers within 1.5 radii were 100% at both jumps. The one red check is `illegal LAYER rejected` 6/408. Server counters for that run were `rej_q/sent/hand/ack` 417/417/417/417, `rej_slow` 0, `rej_age_ms` p99 250. Same probe-timeout gap as the M5 ramp, not a wrong layer in `TICK_END` (`layer switches exact` 0 wrong). The send path does not explain that gap.

Timeline at ~3k bots (`docs/egress-timeline-findings.md`) shows a different wall: egress `sendto` / mailbox saturation. Reliable and STATE share one `PortBatch`; A/B reuse can `Clear` a batch still in the mailbox when lag exceeds ~one tick. The track below keeps messages flowing without superseding sequenced `REJECT` / RESULT.

#### M6.1 — Egress performance analysis
Release density-map ramp (not Debug+Timeline for scoring numbers). Export `egress_mailbox_ms` p50/p99, `send_ms` / `send_calls` / `send_dgrams`, step / interest / pack, and `rej_*` / `rej_age_ms` as player count climbs 1k→3k (`tide-bot --mode ramp --start 1000 --step 1000 --step-secs 60 --max 3000`). Correlate mailbox p99 with datagrams/tick and reject age. Classify cliff traffic: reliable-only vs STATE-bearing share. Attach Timeline late around the cliff only.

**Gate:** Note the player count where mailbox p99 crosses ~50 ms (one tick) and ~100 ms. If p99 stays under one tick through 3k, next work is datagram reduction / packing; if it exceeds one tick at N, proceed M6.2 then M6.3. Record the note in `docs/egress-timeline-findings.md`.

**Result (macOS Release, 2026-12-10):** mailbox p99 stayed under 50 ms through 3k (median about 3 / 9 / 14 ms at 1k / 2k / 3k), crossed ~50 ms only as the 2500 half-step tore down (72 then 89 ms), and never reached 100 ms, so next work is datagram reduction / packing. STATE was about 72% of packed datagrams and about 97% of packed bytes. `Collection was modified` still fired at 3k while `send_ms` p99 was 40–43 ms (`docs/egress-timeline-findings.md`).

#### M6.2 — PortBatch ownership
Replace depth-2 A/B reuse with a model egress can finish before the tick reclaims the buffer (per-port ring of N≥3, or hand-off with release after send). Keep retained MTU slots and Linux pin behavior; no per-datagram `ByteString`.

**Gate:** No `Collection was modified` under forced slow egress / mailbox lag &gt; one tick.

**Done:** `PortBatchPool` is a per-port LIFO. Three empty batches are preallocated; a port grows only while every one of its batches is still in flight, and the extra batch stays. `Step` acquires and `Clear`s on the tick thread. The clock calls `HandOff` before `Tell`. Egress `Release`s in a `finally` after send (including the null-socket path); a second `Release` is a no-op. Fixtures that never hand off reuse the previous batch. F-BatchHold is green.

**Result (macOS Release, 2026-12-10):** same ramp as M6.1 (`PORT=7200`, seed 1, `terrain.txt`). Bot: **1000 PASS** (tick p99 11 ms), **2000 PASS** (tick p99 16 ms), **3000 PASS** (tick p99 32 ms, 0 drops, 0 missed ticks, 0 login timeouts). Score **3000** (M6.1 score was 2000; that 3000 step failed on drops and missed ticks). Settled mailbox p99 about 3 / 8 / 14 ms and send p99 about 4 / 10 / 17 ms, in line with M6.1, so the checkout did not make `sendto` cheaper. No `Collection was modified`. `udp_fail` stayed 0 (M6.1 had about 65k in the 3000 minute). In the last seconds of that minute aged resends ran away and the process aborted (`exit 134`) on `DATA datagram 1816 exceeds 1400`. Logs: `bench/m6.2-ramp.json`. Next is M6.3.

#### M6.3 — Pack-time snapshot omission
The 3000-bot abort is one `LEAVE` of 445 ids. `AppendLeave` writes a single frame (`9 + 4n` bytes). `SplitReliableChunks` splits only between frames, so `PackData` sees `21 + 6 + 1789 = 1816`. PROTOCOL requires that `LEAVE` fit in 1,400 bytes. Separately, `nseg` is a `u8`. `EmitSnapshotDatagrams` counts `nseg > 255` and still emits every due chunk stamped with `(byte)nseg`. The teardown resend storm is that path. `aged_skip` is already on the telemetry line and stays at 0.

An egress drop of an unsent STATE suffix is illegal: the first datagram a client sees freezes `nseg`. Egress does not decide visibility (§7.3). The legal omission is the empty view this file already allows: no `STATE` frame, still `TICK_END`.

One `PortBatch` per port per tick. One `Tell`. `PortBatchPool` and egress stay as they are. Egress sends the batch it is given and `Release`s after send.

1. **LEAVE split.** Cut the id list into frames of at most 322 ids (`(1300 - 9) / 4`), so each frame is ≤ `ReliableGroupMaxBytes`. A max chunk plus the 21-byte header, the 6-byte reliable wrapper, and the 21-byte `TICK_END` is 1,348. A server frame that still exceeds 1,300 bytes fails the fixture instead of reaching `PackData`.
2. **255 cap.** Send the oldest due chunks first. There is no REJECT priority lane. Chunks past the cap stay in `Outbound` and are still due next tick. `FirstSentTick` is written only when a datagram is actually packed, and 0 remains a legal send on tick 0. Enqueue sets `Due` and leaves `FirstSentTick` at 0. `TryCoalesceHotspot` sets `Due` without recording a send. A slot the cap skips keeps `Due` or its previous `FirstSentTick`, so it is still due next tick. Uncongested F-Resend is unchanged: the next ride is 5 ticks after the first send. Deferred chunks count in `aged_skip`. `nseg_trunc` means the tail was deferred, and the header `nseg` equals the datagrams packed for that session.
3. **In-flight omission.** `Acquire` already runs serially before `Parallel.For`. After it drains releases, in-flight is `allocated - free - 1` (the batch just acquired). Store that per port and read it in `PackSession`. When a handed-off batch is still unreleased, or STATE would push the tick past 255, pack reliable + `TICK_END` only. Interest still runs, so visible lists, `INFO`, and `LEAVE` stay correct. `StateRecordsThisTick` stays the interest count. `StateDatagramsThisTick` is what was packed. Fixtures that never `HandOff` have nothing in flight, so they still pack `STATE`.
4. **Counter.** `snapshot_omit`, one per port per tick when STATE is omitted. This counts the pack-time event. The earlier name `egress_snapshot_dropped` described an egress discard, which this milestone does not do.

Settled 3k send p99 was about 17 ms, so omission is the backlog case (the teardown minute), not the steady ramp. This milestone still builds the full interest scan. M6.4 removes the in-flight STATE omit and walks the far ring only on the stripe.

**Gate:** The existing fixtures stay green, including F-FarSkip, F-Info, F-Leave, F-Resend, and F-BatchHold. F-LeaveSplit, F-NsegCap, and F-SnapshotOmit are green. A held batch's next step carries `REJECT` and `TICK_END` and no `STATE`, `snapshot_omit` increments, and the step after `Release` packs `STATE` again. `rej_hand` still moves because those `REJECT` datagrams are in the batch egress sends. No new actor test.

**Result (macOS Release, 2026-12-10):** gate met. `tide-bot --mode check` on `PORT=7100`, seed 1, `terrain.txt`, 200 bots, 120 s: **CONFORMANT** (visibility 0 missed of 886,052, jitter p99 2 ms). Ramp with tick logs off, `PORT=7200`, seed 1, `terrain.txt`, `--start 1000 --step 1000 --step-secs 60 --max 10000`: **1000 PASS** (tick p99 8 ms), **2000 PASS** (tick p99 15 ms), **3000 PASS** (tick p99 18 ms, 0 drops, 0 missed ticks). Score **3000**, tie-break 25,727 bytes/player/s. **4000 FAIL** (tick p99 47 ms, input p95 125 ms, visibility 99.490%, 271 late `USE` replies). **3500 FAIL** (tick p99 27 ms, visibility 99.763%). The process stayed up; no `DATA datagram exceeds 1400`. Tick logs were off, so mailbox, send, and `snapshot_omit` were not sampled. The score not moving is the M6.4 case: interest still runs, and the next step misses visibility. Report: `results/m6.3-ramp.json`.

#### M6.4 — Always-on near and far tiers
M6.3 walked 155 for every session every tick and, while a batch was in flight, dropped the whole `STATE` set. Two sheds measured on `m6.4-interest-shed` (review: `docs/m6.4-shed-review.md`) scored 1500 and 2000. Skipping the far stripe for one in-flight tick made the next publish about eight ticks later. The bot allows four. `InFlight == 1` is one unreleased batch, and those overlaps were shorter than a tick.

This attempt, from `2efc56a`, does not shed interest on `InFlight`. Near and far stay on the contract schedule the Rust reference uses:

1. **Near, every tick.** 3×3 walk. New ids inside 50 get `INFO` and `STATE`. Not gated on a held batch.
2. **Held far ids, every tick, without the 155 walk.** Closing, a missing slot, or `d2 > 155²` emits `LEAVE` the same tick. Otherwise the id stays visible with no `STATE` and no `LEAVE`.
3. **Far, only on that viewer's stripe.** Full 155 walk, far enter, far `STATE`. This includes ticks where a batch is still unreleased. There is no forced publish of every far id on a lagging tick.
4. **No in-flight `STATE` omit.** A held batch still packs near `STATE`, and far `STATE` when this tick is the stripe. Reliable frames and `TICK_END` are unchanged.
5. **255 cap.** Near records are a prefix of the state array. If due chunks plus `STATE` segments would pass 255, drop the far tail and replan. Drop the remaining `STATE` only when the near prefix itself does not fit. `snapshot_omit` counts that port. It does not count a held batch.

`InFlight >= 2` is not an interest gate. The stripe is still due. Ingress, movement, the grid, the near walk, the stripe far walk, and reliable frames are not skipped. On macOS the tick thread requests interactive scheduling so a background `Sleep(50)` stays on the 50 ms grid.

**Gate:** F-FarSkip, F-Info, F-Leave, F-Resend, F-BatchHold, F-LeaveSplit, and F-NsegCap stay green. F-SnapshotOmit: a held batch's next step carries `REJECT`, `TICK_END`, and near `STATE`, and `snapshot_omit` stays 0. A stripe tick while that batch is held packs the far `STATE`. A non-stripe tick, held or not, keeps a far id visible with no `STATE` and no `LEAVE`. Moving past 155, or closing that session, still emits `LEAVE` on a non-stripe tick. The 255 cap drops far records before near records. No new actor test.

**Result (macOS Release, 2026-12-12):** same bot command as M6.3, tick logs on, `PORT=7200`, seed 1, `terrain.txt`. **1000 PASS** (tick p99 47 ms, visibility 100%), **2000 PASS** (tick p99 32 ms, visibility 100%), **3000 PASS** (tick p99 30 ms, visibility 100%, 0 drops). Score **3000**, tie-break 19,612 bytes/player/s. **4000 FAIL** (tick p99 2001 ms, visibility 99.913% on 56,608 checks, missed ticks 66.98%, login timeouts 93.09%, 0 of 4000 connected). **3500 FAIL** (no ticks, login timeouts 100%). The process stayed up. At the 4000 collapse the mailbox p99 was about 40 s, `snapshot_omit` stayed 0, and interest p99 stayed about 16 ms while aged resends ran away. The half-step never got a tick because that backlog was still draining. Report: `results/m6.4-always-tier-ramp.json`. Server log: `results/m6.4-always-tier-ramp-server.log`.

**Non-goals:** superseding sequenced `REJECT` / RESULT / INFO; region actors or splitting `World.Step`; treating macOS `sendto` vs Linux `sendmmsg` as the primary fix.

#### M6.5 — One unsent snapshot per port
M6.4 kept the schedules and still `Tell`ed every tick's batch into an unbounded mailbox. At 4000 that mailbox was about 40 seconds deep, `aged_sent` copied reliable bytes into each queued batch, and the 3500 half-step received no ticks.

Each port has one slot. The tick thread publishes the sealed snapshot (`nseg` already written). A newer tick replaces an unsent batch and releases its buffer. Egress takes the slot when the previous send returns and finishes every datagram of the batch it took. A flush tell wakes an idle actor, and a second flush is not queued while one is pending. On macOS the tick thread takes a preemptible time constraint so a background `Sleep(50)` stays on the 50 ms grid. Interactive QoS alone still coalesces that sleep to about 125 ms, and the catch-up publish then drops the snapshot egress has not taken.

`FirstSentTick` is written when that generation is claimed, not when the chunk is copied. Until then the chunk stays due, so an unsent replace recopies it into the one live batch and does not count as `aged_sent`. The 255 tail is not stamped. The 512 KB cap still closes that session. `HOTSPOT` still coalesces in `Outbound`.

Far `STATE` packed on a stripe stays owed until a batch that contains it is claimed. A non-stripe tick repays it from the visible set, with no second 155-walk. `INFO` and `LEAVE` stay in the reliable prefix of the snapshot that is actually taken.

**Gate:** F-BatchHold, F-Resend, F-SnapshotOmit, F-NsegCap, F-FarSkip, F-Info, F-Leave, and F-LeaveSplit stay green. A publish that is not taken leaves the reliable chunk due, and the replaced batch is not the one a later take returns. A take keeps the chunk out for four ticks and sends it on the fifth. A published stripe is repaid as far `STATE` on the next non-stripe tick, and after that repay is taken a later non-stripe omits it, with no `LEAVE`.

**Result (macOS Release, 2026-12-12):** `tide-bot --mode check` on `PORT=7200`, seed 1, `terrain.txt`, 200 bots, 120 s: **CONFORMANT** (visibility 0 missed of 923,817, jitter p99 17 ms, missed ticks 0). Ramp with tick logs on, same port, seed, and terrain, `--start 1000 --step 1000 --step-secs 60 --max 10000`: **1000 PASS** (tick p99 26 ms, visibility 100%), **2000 PASS** (tick p99 15 ms, visibility 100%), **3000 PASS** (tick p99 21 ms, visibility 100%). Score **3500**, tie-break 22,197 bytes/player/s. **4000 FAIL** (tick p99 52 ms, input p95 141 ms, input p99 370 ms, visibility 99.991% on 5,030,668 checks, missed ticks 1.13%, 0 drops, USE late 770/26,189). **3500 PASS** (tick p99 27 ms, visibility 100%, 0 missed ticks). The process stayed up. At the 4000 stall the mailbox p99 was 55 ms, send p99 rose to 236 ms, `snapshot_omit` stayed 0, and interest p99 stayed about 13 ms. `aged_sent` was 0 on the passing steps and reached about 152,000 in one stall window, with `slot_replace` up to 258. That is a late send, not a multi-second queue. The half-step received a full minute of ticks. Report: `results/m6.5-egress-slot-ramp.json`. Server log: `results/m6.5-egress-slot-ramp-server.log`.

### M7 — Submission packaging
`install.sh`, `build.sh` (10 minutes, network), `run.sh` (`PORT`, `HOTSPOT_SEED`), `web/` committed, README with this architecture in a few paragraphs. Rehearse `build.sh` on a clean Ubuntu 24.04. That rehearsal is the point at which a container is worth having. Until then, debug on the host.

**Done:** `install.sh` puts channel 11.0 at `/usr/share/dotnet` and a `DOTNET_ROOT` wrapper on `/usr/local/bin/dotnet`. `build.sh` publishes self-contained `linux-x64` into `publish/` (R2R from the csproj, on the scoring CPU). `run.sh` execs that binary with `PORT` / `HOTSPOT_SEED`. `web/` stays committed. `docker/rehearse-ci.sh` is the clean Ubuntu 24.04 path; `docker/Dockerfile` stays the prebuilt sendmmsg smoke image.

**Gate:** the four required files exist; `web/index.html` is present without a scoring-box JS toolchain; `build.sh` finishes inside 10 minutes on Ubuntu 24.04.

**Result (Ubuntu 24.04 `linux/amd64` container, 2026-12-13):** `docker/rehearse-ci.sh` installed SDK 11.0.101, `build.sh` published in **93 s**, `run.sh` logged `UDP 7000-7015` seed 42 and loaded `publish/terrain.txt`. Host fixtures: 97 passed.

### Phase 2 — Measure, then one boss
Window 2026-12-13 through 2026-12-26. Feature freeze 2026-12-24. ADR-011 is the game. `docs/phase-2.md` is the task list.

Through Dec 16 the work was measurement: per-observer packed bytes (p50/p95/p99/max and the tick of the max), visible-set size (p99/max, hotspot vs not, near vs far), and Linux evidence that `late_ms` is or is not the clock thread competing. No `GCHeapCount` change. Read `docs/egress-timeline-findings.md` and the M6.5 ramp before any send-path code. An official benchmark is a human step once those histograms exist. Packaging is not reopened unless that box disagrees with the 93 s rehearsal.

The histogram gate was met on the 2026-12-13 laptop cliff. ADR-013 (2026-12-14) is the flag bits, the opcode table, and the boss frame on the unreliable tail. An engagement-150 split (`eng_*` / `uneng_*` on the tick line) sits beside the hotspot-200 buckets. Dec 19–23 is the aimed cast and the canvas HUD. The 2026-12-14 step-500 ramp cleared 3500 with the frame.

**Result (macOS Release, 2026-12-14):** port 7200, seed 1, `terrain.txt`, tick logs on. Check, 200 bots, 120 s: **CONFORMANT**. Ramp `--start 3000 --step 1000 --step-secs 60 --window 45 --half 500 --max 4000`: **3000 FAIL** (tick p99 141 ms, input p99 285 ms, missed ticks 2.95%, visibility 100%, USE late 235/19,053). Score **0**. Tie-break 19,500 bytes/player/s. 4000 and the 3500 half-step did not run. Once the crowd was up, `late_ms` p99 was 0 and step p99 median was 9 ms; the bot window includes the cold login of all 3,000. Engaged packed-byte max on that plateau is 12,412, the same observer as the overall max. The 11-byte frame is inside that total. Detail is `docs/phase-2.md`.

**Result (macOS Release, 2026-12-14, step 500):** same port, seed, and terrain. `--start 2500 --step 500 --step-secs 60 --window 45 --max 4000`: **2500 PASS**, **3000 PASS**, **3500 PASS** (tick p99 25 ms, visibility 100%), **4000 FAIL** (tick p99 56 ms, input p99 218 ms, missed ticks 1.45%, visibility 99.999%). Score **3500**. Tie-break 26,745 bytes/player/s. Settled 3,500: `late_ms` p99 0, engaged packed-byte max 13,523, the same observer as the overall max. Detail is `docs/phase-2.md`.

**Gate:** the histograms exist, the M6.5 send cliff has been read, and a local ramp with the frame still scores 3500. Met.

**Aimed cast + canvas (Dec 19–23 slice, 2026-12-14).** Player `CAST` / attacker `PERSONAL`, boss telegraph on the frame, canvas boss + HP/cast HUD. F-Cast green. Boss-offense fan-out still deferred. No WebGL, no extra NPCs, no `GCHeapCount` change, no send-path edit.

**Terrain (current scoring map, ADR-017).** Scoring `terrain.txt` is the experimental open-pads map (`CreateOpenPads()`, `free 3` / `hotspot 2`): layer 0 on every cell (160,000 cells, 0 blocked), nine 7x7 layer-1 hotspot pads (441 cells) at cols/rows 80/200/320 (world 2000/5000/8000, 3000-unit spacing), and a 3x3 mask-9 locked-layer patch for `REJECT 17` (9 cells). The legal-spawn mask and 525-unit reject are active over the open floor (140,875 legal cells). Ramp gate on the published ReadyToRun binary (8-core pin, seed 42, telemetry off): from start 10 000, all steps 10 000–15 000 PASS (cap hit; tie-break 34 859 B/player/s); from start 14 000, 14 000–18 000 PASS, **19 000 FAIL** (tick p95/p99 543/626 ms, input p95 112 ms, vis 100%), half 18 500 FAIL (821/899 ms), score **18 000**, tie-break **49 808 B/player/s**, odds PASS. Local baseline moved from 13 000 on the valley maps to 18 000 here. Layered valley (`CreateLayeredValley()`, `free 7` / `hotspot 4`, ADR-016) remains a fixture (its earlier gate: CONFORMANT, 11 500 local ramp). Detail `docs/terrain-world-plan.md` and `PerformancePlan.md`.

**2026-12-18 planning decisions; 2026-12-20 story slices landed; ADR-018 final battle landed.** ADR-014 (client-side presents at the hotspot), ADR-015 (fixed boss period anchors), ADR-016 (layered valley and 525-unit spawn reject), and ADR-017 (experimental open-pads scoring map) are recorded decisions. Implementation order and geometry are in [`docs/terrain-world-plan.md`](docs/terrain-world-plan.md). ADR-016 status: the layered map was scoring before the same-day experimental open-pads swap (ADR-017); the 525-unit spawn reject is active on the open-pads map. ADR-015 (boss anchors) and ADR-014 (client presents, tab-local count, client `USE`/`CAST` input gating) landed 2026-12-20; ADR-018 landed 2026-12-20 on `ui/final-battle` (defeat-driven bosses, distinct pieces, 3-piece Santa summon at the market anchor, Santa→Krampus on defeat, cycle reset on Krampus defeat, reliable `0xA3` STORY frame, names Grubnas the Goblin King / The Tannenbaum). Server `UseTable`, bots, and send path are unchanged. Feature freeze on Dec 24 still applies.

**Next prompt.** Dec 24 feature freeze. Dec 25–26: conformance, a local ramp at the last good count on the scoring `terrain.txt` (the open-pads map, 18 000 local baseline), and PR updates. Story state: ADR-014–018 landed 2026-12-20 (open-pads map scoring, layered valley fixture, spawn reject active, boss anchors, client presents, defeat-driven final battle on `ui/final-battle`). Performance follow-up is in `PerformancePlan.md`: telemetry-on cliff around the 18–19k fail and paper review of top-leaderboard AOI/egress/join techniques. Boss-offense `PERSONAL` fan-out only if the engaged-observer budget still allows it.

---

## 10. Repo layout and local run

```
submissions/fantasy-mmo-pilotMike/
  install.sh                  root: .NET 11 SDK via dotnet-install.sh
  build.sh                    non-root: self-contained linux-x64 publish
  run.sh                      non-root: publish/FantasyPilotMike, PORT / HOTSPOT_SEED
  README.md
  global.json                 SDK 11.0.100, roll forward within 11.0
  Plan.md
  data/core.json              copied contract
  FantasyPilotMike.slnx
  terrain.txt                 Open-pads walk mask (free 3 / hotspot 2; ADR-017). Copied to the build output
  FantasyPilotMike/           console exe, net11.0, server GC
    Program.cs
    Contracts/ProtocolConstants.cs
    Terrain/                   parser, validator, CreateOpenPads / CreateValley / CreateLayeredValley / CreateDensity
    World/SpatialGrid.cs
    Simulation/World.cs
    Simulation/TickSchedule.cs
    Transport/PortChannels.cs
    Net/OutboundOrder.cs
    Properties/launchSettings.json
  FantasyPilotMikeTests/
  FantasyPilotMikeBenchmarks/
  tools/GenProtocolJs/        emits web/protocol.js (dev-time)
  web/                        index.html, app.js, wire.js, protocol.js, style.css
  docker/Dockerfile           prebuilt linux-x64 smoke (not scoring)
  docker/rehearse-ci.sh       clean Ubuntu 24.04 install + build + boot
  docs/phase-2.md             task list through 2026-12-26 (ADR-011)
  docs/server-overview.md     process shape
  docs/world-tick-flow.md     one tick
  docs/game-layer-constraints.md
  docs/client.md              canvas lane (stub)
  ChristmasGame/content.md    boss / cast / item rows (stub)
  ChristmasGame/GameIdeas.md  plot only
```

`web/` arrived at M4. `install.sh`, `build.sh`, `run.sh`, and `README.md` arrived at M7. There is no `Actors/` project folder on purpose: adding `WorldActor` back would undo ADR-005.

**Bridge play (M4).** From the repo root, with the server on `PORT=7000`: `TIDE_SERVER=127.0.0.1:7000 tide-bridge --listen 127.0.0.1:8090 --web submissions/fantasy-mmo-pilotMike/web --data submissions/fantasy-mmo-pilotMike/data`, then open `http://127.0.0.1:8090`.

**Local run.** The debugger is the loop. The launch profile `FantasyPilotMike` sets `PORT=7000` and `HOTSPOT_SEED=1`. Host debug does not use the scoring scripts. `docker/rehearse-ci.sh` is the Ubuntu packaging rehearsal; `docker/Dockerfile` is only the prebuilt sendmmsg smoke image.

**SDK.** This folder pins .NET 11. On this machine the 11 SDK is the user install at `~/.dotnet` (11.0.100). `/usr/local/share/dotnet` is .NET 10 and cannot build `net11.0`. Point Rider at the 11 SDK, or put `~/.dotnet` first on `PATH`, before `dotnet build`.

---

## 11. Risks

| Risk | Mitigation |
|---|---|
| `build.sh` has 10 minutes and no preinstalled SDK | `dotnet-install.sh` channel 11.0, then a self-contained publish. Rehearse at M7, not the night before |
| Send path allocates or stalls | Egress actor calls `sendmmsg` / `sendto` on the retained slots. `send_ms` and `alloc_B` are the readout. The actor stays |
| Egress mailbox backs up at ~3k; a handed-off batch must not be cleared | M6.2 `PortBatchPool` releases only after send. M6.3 splits `LEAVE` and caps `nseg` at 255. M6.4 keeps near and far on their schedules while a batch is in flight. The always-tier ramp scored 3000; at 4000 the mailbox p99 was about 40 s and the 3500 half-step got no ticks (`results/m6.4-always-tier-ramp.json`) |
| GC pauses on the first ramp | Server GC is on. No allocations in `Step`. Warm up before M5. Pool the send path |
| Snapshot cost at the hotspot | Track visible pairs. The disc in section 6 is the bench. Do not "fix" it by skipping records |
| An actor creeps into `Step` | Review rule: `Step` calls methods and returns batches. It does not `Tell` |
| A resend stamped with the in-progress tick | F-Resend. One send per tick, resends live inside a finished snapshot |
| Reliable lane grows a second protocol | Golden frames first. The spec is a few hundred lines |
| Terrain validator | Runs at startup on `terrain.txt`. An invalid file refuses to boot. The chase hold is still a bot measurement |

---

## 12. Fixtures

Each one fails if the named rule regresses. F-Window and F-Tick are already in the test project. The others are written in the milestone that first has the behavior, and the milestone is not done while they are red.

| Id | Assertion | Green at |
|---|---|---|
| F-Window | A neighbor 155 units beyond the far edge of the observer's cell, and one 155 units before the near edge, both fall inside the query window. The interior window is 9×9. The map corner clamps to cell 0 | now (`SpatialGridTests`) |
| F-Tick | Two ticks ahead is 100 ms on the stopwatch timeline. `NextIndex(41)` is 42. `NextIndexAfter` returns `completed + 1` unless the clock is more than `catchupTicks` intervals past the next deadline, then returns the elapsed tick and the skipped count; `catchupTicks = 0` never skips | now (`TickScheduleTests`) |
| F-Hello | UDP `HELLO` does not create a row. Game `HELLO` does, and `WELCOME` plus the current `HOTSPOT` precede any `STATE` or `TICK_END` for that player | M0 |
| F-Bye | `BYE`, and a session silent for 5 s, both produce `LEAVE` for observers and no further frames for the leaver. A malformed core opcode does the same | M0 |
| F-Move | `unit_dir(3, -4)` then a step from a known point matches an independent `f32` expected value. A step that would leave `[0, 10000]` clamps. An older `MOVE` sequence does not replace a newer one | M1 |
| F-FarSkip | On a non-stripe tick a far id stays in the visible list, no `STATE` record is written for it, and no `LEAVE` is written either | M2 |
| F-Leave | An id whose distance passes 155 is absent from `STATE` and present in `LEAVE` on that tick | M2 |
| F-Info | The first time an id passes the enter test, `INFO` is in the reliable prefix before the first `STATE` record that carries it | M2 |
| F-Budget | A settled center observer with 2,000 swarmers stays under 100 KB/s, using the section 6 distribution | M2 |
| F-Hotspot | Periods 0 and 1 for a fixed seed match the `f64` formula within 0.5. A player who joins mid-period receives the current point on the join tick | M3 |
| F-Use | The same `USE` sequence applied twice does not change the balance. An accepted `USE` on tick T has `RESULT` in tick T. A `USE` before `nextUseTick` is `REJECT(0x03, 15)` | M3 |
| F-Layer | On the open map, `LAYER` 0 is a no-op and `LAYER` 1 is `REJECT(0x04, 16)`, applied before movement | M3 |
| F-Resend | A reliable group still unacked after 5 ticks is carried in that later snapshot. No datagram is built for the tick `Step` is currently filling except by that `Step` | M3 |
| F-Slide | A step into a disallowed cell slides on x when that cell allows the layer, otherwise on y, otherwise the player stays | M6 |
| F-Layer17 | A layer the cell allows but the player has not unlocked is `REJECT(0x04, 17)`. A disallowed cell, or `layer >= 4`, is 16. The current layer is a no-op. Open-map F-Layer stays 16 | M6 |
| F-SpawnCell | A welcomed player stands on a cell that allows layer 0. The open map still consumes one uniform draw | M6 |
| F-HotspotSnap | A draw on a cell with no hotspot layer is drawn again. After 1,000 misses the hotspot snaps to the nearest hotspot cell, ties to the lower `r * 400 + c` | M6 |
| F-BatchHold | A handed-off batch is unchanged across the next three `Step`s. After `Release`, unpublished steps reuse that batch and its MTU slot. An unpublished `Acquire` allocates 0 B. Exhausting the three preallocated batches allocates another without clearing the one still held | M6 |
| F-LeaveSplit | A `LEAVE` of more than 322 ids is several `LEAVE` frames. Each datagram is ≤ 1,400 bytes, every id is present, and pack does not throw. A server frame that still exceeds 1,300 bytes fails this fixture | M6.3 |
| F-NsegCap | More than 255 due reliable chunks: this snapshot sends at most 255 datagrams, the header `nseg` equals that count, and the tail stays queued with `FirstSentTick` unchanged so it is still due next tick. The oldest chunks go first | M6.3 |
| F-SnapshotOmit | After `HandOff` and before `Release`, the next `Step` packs `REJECT`, `TICK_END`, and near `STATE`, and `snapshot_omit` stays 0. A stripe tick while that batch is held packs far `STATE`. A non-stripe tick, held or not, keeps a far id visible with no `STATE` and no `LEAVE`. Past 155, or a closing session, still emits `LEAVE` on a non-stripe tick. The 255 cap drops far records before near records | M6.4 |
| F-Cast | An aimed `CAST` inside 150 of the boss anchor (ADR-015; hotspot before) that points at the boss emits `PERSONAL` hit same tick, drops HP, and leaves the USE balance unchanged. Out of range, miss, and cooldown each emit `PERSONAL` with no HP change | Phase 2 |
| F-BossAnchor | Periods 0–4 resolve to the ADR-015 anchor table; period 4 phase 1 (Krampus) shares period 4's anchor. `CAST` range/hit, `TICK_END` bit 0, and `0xA0` delivery use the live boss anchor, not `Hotspot.X/Y` | ADR-015/ADR-018 (green 2026-12-20) |
| F-Defeat | HP 0 sets the boss defeated for `DefeatHoldTicks` with `hpBand 0`; a cast while defeated answers `PERSONAL` `Miss` with no damage or piece credit; the hold advance spawns the next identity at full HP. Three distinct trophy pieces summon Santa (period 4 phase 0) at the market anchor; defeating Santa spawns Krampus (period 4 phase 1); defeating Krampus resets pieces and spawns Grubnas | ADR-018 slice (green 2026-12-20) |
| F-Story | `0xA3` `STORY` is 8 bytes (`u8 period, u8 phase, u8 castId, u8 pieces, u8 defeated`); it is reliably sent on join (WELCOME, HOTSPOT, STORY, TICK_END) and to every welcomed session on each defeat and spawn change. `0xA0` stays 11 bytes | ADR-018 slice (green 2026-12-20) |
| F-SpawnFloor | The layered valley generator validates clean; layer-0 spawn cells are the town floor only; every spawn cell square is >525 units from every hotspot-legal cell square; hotspot cells are layer 2 only. Open-map fixture still consumes one uniform draw. Scoring map swapped to open-pads (ADR-017); layered fixture tests stay green | ADR-016/017 run (Phase 1 tests green; scoring map is open-pads) |
| F-SpawnReject | The load-time legal-spawn mask accepts only layer-0 cells whose square is more than 525 units from every hotspot-legal cell square (525 exactly rejects). `DrawUniformSpawn` accepts only legal-spawn cells when the mask is non-empty and falls back to the layer-0 rule when it is empty. The layered valley fixture has 1,468 legal cells; the scoring open-pads map has 140,875 legal cells; a parsed map round-trips the mask; the open map still consumes one uniform draw | ADR-016/017 run (Phase 2 tests green; active on scoring open-pads terrain) |

---

## 13. Definition of done for the first week

- [x] Console host on `net11.0`, server GC, Akka 1.5.76. The web template and `Akka.Streams` are gone.
- [x] `data/core.json` copied into the submission.
- [x] F-Window and F-Tick green.
- [x] Debugger start of profile `FantasyPilotMike` prints the port range and seed, and stops on Ctrl+C.
- [x] M0 gate green (connect, stay up, monotonic `TICK_END`, 0 protocol violations; F-Hello / F-Bye green). Full checklist rows for movement / visibility / USE wait on later milestones.

The rest of section 12 is the backlog, tied to M1–M3. The settled-disc benchmark lands with M2, not before the snapshot exists.

---

## 14. Deferred follow-ups: metrics flow and dead-state audit

Not M7 work and not a ramp blocker. This is the to-do list for a later session. Each item is a decision to make and record, not a change to start now.

**Tool.** `dotnet run --project tools/WriteOnlyFieldSweep` reports fields and auto-properties that are written and never read, across all three projects. It uses `MSBuildWorkspace` and unions use counts by a `type|member|kind` key, so a reader in the test project counts. `tools/WriteOnlyFieldAnalyzer` (FPM0001) is the same rule as a per-project analyzer. It is not wired into `FantasyPilotMike.csproj`, so the submission build stays warning-free.

### 14.1 Flagged members

The sweep currently reports 11 of 453 candidates. Verify the flow of each before deleting: a member can look dead because the read was planned and never added, or because two mechanisms bookkeep the same event and one is ignored.

| Id | Finding | Where |
|---|---|---|
| FL-1 | `GameMetrics.Window` delta fields `LayerDuplicate`, `LayerOooBuffered`, `OooEvictRecvAdvance`, `LayerApplied`, `LayerDroppedClosing`, `RejectPacked`, `RejectDroppedUnacked`, `IngressDatagrams`, `MoveDropped`, `ReliablePauses`. `ConsumeWindow` fills every one and `TickTelemetry.Report` prints none of them | `GameMetrics.cs:548-572` |
| FL-2 | `SessionRow.WelcomeTick` is set once and never read. Decide whether it should feed a login-latency metric, or go | `SessionRow.cs:18`, written at `World.cs:245` |
| FL-3 | The sweep does not report a member with **no** references at all, which is how `PortBatch.EnqueuedTimestamp` survived. Decide whether that case belongs in the sweep (public members have no compiler warning) | `tools/WriteOnlyFieldSweep` |
| FL-4 | Analyzer limits: mutator list is a heuristic, cross-assembly reads need the sweep, interface members are aliased to implementations. Decide whether FPM0001 is wired into the build once FL-1 is settled, or deleted | `tools/WriteOnlyFieldAnalyzer` |
| FL-5 | The sweep pulls `Microsoft.Build.Tasks.Core` 17.7.2 transitively, which NuGet flags as `NU1903` (high severity). Dev-only, not shipped. Bump or accept | `tools/WriteOnlyFieldSweep.csproj` |

### 14.2 One authoritative metrics flow

Three paths exist today. Nothing states which one owns a given number, and at least two events are counted twice.

| Path | Carrier | Consumer | State |
|---|---|---|---|
| Counters and histograms | `GameMetrics` statics → `Meter` observable instruments | OTLP, opt-in through `OTEL_EXPORTER_OTLP_ENDPOINT` | Accurate and complete, but dark unless the env var is set |
| Window deltas | `GameMetrics.ConsumeWindow` → `Window` struct | Intended for the console line | Mostly unused; see FL-1 |
| Ring buffers | `TickTelemetry` arrays | Console percentiles | This is what every ramp readout actually reads |

Decisions to record:

- **Per-metric authority.** Pick one owner for each family (`tick_*`, `egress_*`, `reject_*`, `ingress_*`, `packed_*`) and delete the other bookkeeping. Today `NoteStep` records the same durations into both `GameMetrics` histograms and `TickTelemetry` arrays.
- **Double-counted ingress signals.** `move_drop` and `pauses` are incremented in `GameMetrics` (`IngressRouter.cs:202`, `:280`) **and** in `LaneStats`. The console prints the `LaneStats` values through `NoteIngressPressure`; the `GameMetrics` copies land in `Window.MoveDropped` / `Window.ReliablePauses` and are never printed. Keep one source.
- **`rej_age_ms p99` is not a percentile.** `GameMetrics.Percentile` returns the upper edge of the containing bucket, so the printed value is quantized to `AgeEdges`. Either record a real quantile or relabel the column as a bucket bound. The OTLP histogram is the accurate view.
- **Duplicated bucket edges.** `RejectDepth` repeats the `DepthEdges` literal instead of referencing it, so the two can drift.
- **`ingress_datagrams`** is counted per datagram and never printed. Add it or drop it.

### 14.3 Best-practice pass

- **Naming.** Metric names are prefixed (`tick_step_ms`, `egress_send_ms`, `reject_age_ms`); console keys are abbreviated and sometimes unrelated (`dgrams/s`, `dgram_rel`, `rej_q`). Record the metric-to-column map for the ones that are not obvious.
- **Units.** `By` for bytes on some instruments, plain counts on others, `ms` on histograms. Confirm every instrument has a unit where one exists.
- **Cardinality.** Instruments deliberately carry no session, player, or sequence tags. Keep that, and say so where the meters are declared so it is not "fixed" later.
- **Switches.** There are two independent ones: `Features:LogTickTelemetry` (default `false` in `appsettings.json`) and the OTLP env var. Document which ramp and smoke runs set which.
- **Allocation.** `TickTelemetry.ToSortedMs` allocates and sorts per report on the timer thread. Acceptable, but confirm it stays off the tick thread.
- **Lifecycle.** `Meter` is a static that is never disposed, and `TickTelemetry` is `IDisposable` with a timer. Confirm shutdown ordering in `Program.cs` flushes or ignores a final report deliberately.

### 14.4 Exit criteria

- FL-1 through FL-5 each closed with a recorded decision.
- A small table, in this section, naming the single owner of each metric family.
- The console line and the OTLP view agree within one reporting window for every metric that both carry.
- `dotnet run --project tools/WriteOnlyFieldSweep` reports 0 findings, or each remaining finding is listed above with a reason.
