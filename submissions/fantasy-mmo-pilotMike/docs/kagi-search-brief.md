# Kagi Search AI brief

This is the prompt that produced the 2026-12-13 reference reply. It is not the spec. Accepted decisions and the dated task list are in [phase-2.md](phase-2.md). If this file and [`../Plan.md`](../Plan.md) disagree, the plan wins.

Paste this file (and, if space, [world-tick-flow.md](world-tick-flow.md)) into Kagi Search AI. The goal is **advice that fits this server**, not a greenfield MMO.

Ask Kagi to **cite sources** and to **reject advice that requires Cluster, per-player actors, or sending outside the tick**.

## System one-liner

Single-process Akka.NET 1.5 game server on .NET 11: 16 UDP ports, dedicated 20 Hz tick thread, `World.Step` as the only world mutator, ingress/egress actors own sockets only, uniform-grid AoI (50-unit cells, 150/155 hysteresis, near/far stripe), pooled snapshots, Linux `sendmmsg`. Demo game must stay fun for humans while bots only speak the core protocol.

## Vocabulary to use in queries

Use these terms so results match the literature that actually applies:

| Our name | Search terms |
|---|---|
| 50 ms `World.Step` | deterministic simulation tick, game loop vs network thread, single-writer world state |
| Actors at sockets | I/O actor, boundary actor, dedicated send thread, mailbox as outbound queue |
| No `WorldActor` | “actors at the edge”, “don’t actor the ECS”, “simulation on a thread not in a mailbox” |
| 50-unit grid | uniform grid spatial hash, cell list, counting sort binning, area of interest, interest management |
| Near/far stripe | AoI LOD, update frequency by distance, replication frequency tiers |
| 150/155 hysteresis | interest hysteresis, enter/exit radius, avoid replication flapping |
| `PortBatchPool` | snapshot isolation, double/triple buffer, handoff buffer, single owner buffer |
| `nseg` / MTU 1400 | UDP MTU packing, packet coalescing, reliable vs unreliable channels |
| Same-tick USE | server-authoritative cooldown, command vs state, lockstep-free authoritative server |
| Bots vs humans | load-test bots ignore extension opcodes, protocol extension range |
| Terrain layers | navigation layers, collision layers, movement sliding along walls |
| Hotspot disc | crowd density, hotspot, AoI cost is O(visible pairs) |

**Framework names to include when they help:** Akka.NET (not Akka on JVM unless comparing patterns), Unity DOTS/ECS *only* as a layout analogy (SoA), Valve Source networking (snapshots, not the whole stack), Gabriel Gambetta / Glenn Fiedler client interpolation (web client), “don’t use an actor per entity” (Vaughn Vernon / Lightbend caveats).

## Constraints to paste as “must respect”

```
MUST:
- One process, one node. No Akka.Cluster, Sharding, Persistence, Streams on the tick.
- Tick index never skips. 20 Hz. p95 tick < 50 ms target (we aim tighter).
- World mutated only on the tick thread. Step does not Tell/Ask.
- Nothing sent between ticks. Resends ride a later snapshot after claim + 5 ticks.
- Visibility: enter 150, keep 155, never STATE beyond 155. Near ≤50 every tick; far every 4th tick.
- STATE record is 13 bytes (id, x, y, flags). Extra game data is opcodes 0xA0–0xFF or flags bits.
- Datagram ≤ 1400 bytes, ≤ 255 datagrams per player per tick, ≤ 100 KB/s per player.
- Core movement is f32, 5 units/tick, optional 25-unit terrain slide. Bots verify this.
- Unknown core opcodes < 0xA0 disconnect. 0xA0–0xFF ignored by bots.
- Same-tick ordering: LAYER, USE, move, rebuild grid, hotspot, snapshot, pack.

MUST NOT:
- PlayerActor / RegionActor / WorldActor on the hot path.
- Client-authored hits.
- Per-visible-entity HP streams every tick.
- Allocating in Step (lists, LINQ, per-packet ByteString).
- Special-casing bot IPs.
```

## Prompts to run (copy one at a time)

### 1. Architecture confirmation

> I have a 20 Hz authoritative MMO sim on a dedicated thread and Akka.NET actors only for UDP recv/send. Search for best practices that **support** this split. Summarize when entity-per-actor is appropriate and why it fails a 50 ms AoI snapshot of thousands of players. Prefer Akka.NET, Erlang game servers, and ECS networking writeups.

### 2. Interest management

> Best practices for uniform-grid area-of-interest with hysteresis (enter 150, exit 155) and two update rates (every tick inside 50, every 4 ticks inside 155). How do games pack snapshots under a 1400-byte UDP MTU? What extra game events are safe to piggyback vs what should be client-predicted cosmetics?

### 3. Fun but cheap demo

> Design patterns for a small multiplayer action demo (seasonal event, 2–3 bosses, simple combat) on top of an existing position-replication protocol that only has an 8-bit flags field plus an unused opcode range 0xA0–0xFF. Optimize for **player-perceived fun** and **low reliable-channel usage** in a dense hotspot. Humans see extensions; load-test bots ignore them.

### 4. Combat on a snapshot world

> Server-authoritative melee and AoE on a 20 Hz tick using an existing spatial hash rebuilt each tick. How to resolve hits after movement, encode results without per-tick HP for every observer, and keep work O(visible neighbors) not O(N²). No physics engine.

### 5. Akka.NET I/O only

> Akka.NET 1.5: dedicated thread vs actor for the game loop; using actor mailboxes as a **single outbound send queue**; supervision of raw Sockets; why Akka.IO.Udp and Ask are poor on a 50 ms budget. Include pitfalls of mixing `ReceiveAsync` with a tight tick.

### 6. .NET 11 tick performance

> .NET 8/9/11 server GC, pooling, SoA, avoiding allocations in a 50 ms loop, `sendmmsg` from C#, Parallel.For over 16 ports for snapshot packing, frozen objects / POH for MTU buffers. What actually moves p99 at a few thousand UDP clients.

### 7. Client interpolation

> Browser canvas client: interpolate 20 Hz STATE, camera on local player, stacked 2D boss sprites. How to hide 50–200 ms stripe delay for far players. Must work as static ES modules, no bundler on the server box.

### 8. Anti-advice filter

> List common MMO-server blog recommendations that would **break** a single-box 20 Hz UDP interest server with a hard per-player byte cap. For each, say the failure mode (jitter, nseg freeze, visibility flap, GC).

## What a good Kagi answer looks like

- Names **where** work runs: tick thread vs ingress vs egress vs browser.
- Treats **visible pairs** as the cost unit.
- Puts combat/NPC after movement + grid, before pack.
- Uses **flags / rare reliable events / client VFX**, not a second 20 Hz replica.
- Uses Akka for **failure isolation and I/O**, not for spatial queries.
- Stays inside MTU, `nseg`, and “no send while Step is filling tick T”.

## What to discard immediately

- “Make each player an actor and message neighbors.”
- “Use Cluster.Sharding for locations.”
- “Delta compress STATE and skip unchanged” — our protocol forbids dropping far entities from the **set**; we already skip **records** on the stripe.
- “Send combat as soon as it happens” (between ticks).
- Physics middleware, NavMesh agents per bot, PhysX.
- Persistence / inventories that allocate per tick.

## Follow-up after Kagi replies

Bring proposals back against [game-layer-constraints.md](game-layer-constraints.md) and [phase-2.md](phase-2.md):

1. Does it add work inside `World.Step` as a **method**?
2. Does it add reliable bytes in the hotspot disc?
3. Can bots keep conforming if humans get the extra opcode?
4. Does it need a new spatial structure, or can it reuse the 50-unit grid?
5. Can the web client fake it with flags?

Keep [../ChristmasGame/GameIdeas.md](../ChristmasGame/GameIdeas.md) as flavor. Architecture changes still go through `Plan.md` ADRs.
