# FantasyPilotMike

This folder is one entry in the MMO Server Challenge. It is an Akka.NET server for a single 8-vCPU box. The core loop is conformant through M7. Upcoming work is three lanes: measure the server, then one hotspot boss; a paper game catalog; a canvas client. Deadline **2026-12-26**. Feature freeze **2026-12-24**.

`Plan.md` in this folder is the server spec. Read it before changing architecture, the tick, visibility, or the wire format. If any other file disagrees with it, including `ChristmasGame/Plan.md`, the server plan wins. Update `Plan.md` in the same change when a decision changes. Task lists and fiction are not a second spec.

## Read first

1. `Plan.md` sections 3, 7, 8, and 9, plus ADR-011, ADR-012, and ADR-013. `docs/phase-2.md` is the server task list. `ChristmasGame/Plan.md` is only the prompt for reviewing catalog and client ideas.
2. The challenge contract, from the repo root: `docs/CORE.md` and `docs/PROTOCOL.md`.
3. `data/core.json` in this folder. It is a copy. Do not read or write `data/` or `crates/` outside this submission. The entry has to build and run without them.

## Decisions already made

- .NET 11 (`net11.0`), Akka.NET 1.5.76, Akka.Hosting. One process. No Cluster, no Sharding, no Akka.Streams, no NativeAOT.
- The dedicated tick thread calls `World.Step` and publishes one batch per port into a slot. It tells egress to flush only when a flush is not already pending. It does not `Ask` and it does not wait. There is no `WorldActor`. Hotspot, USE, and movement are methods on `World`, not actors. On macOS the thread takes a preemptible time constraint so a background `Sleep(50)` stays on the 50 ms grid.
- Actors own sockets and the stateless UDP cookie. Session rows, visible sets, balances, and reliable cursors live in `World`.
- Nothing is sent between ticks. A resend rides a later snapshot, at least 5 ticks after the batch that carried it was claimed. Stamping a resend with the tick `Step` is still building makes clients drop that tick.
- UDP `HELLO` / `CHALLENGE` / `CONNECT` is not game `HELLO` (`0x01`). The first allocates no world row. The second creates the player.
- Visibility uses a 50-unit grid. Every tick walks the 3×3 near window (`SpatialGrid.NearCellRing` is 1) and publishes ids inside 50. The 9×9 window (`CellRing` is 4) runs on the viewer's stripe, `(tick & 3) == (playerId & 3)`, and that is when far `STATE` and far enter go out. A far id already visible stays in the set on other ticks, with no `STATE` and no `LEAVE`, unless the session is closing, the distance is past the keep radius (155 by default; scoring `run.sh` sets `KEEP_RADIUS=150`), or that stripe's far `STATE` is still unclaimed. An unclaimed stripe is repaid from the visible set. A held batch does not change which walk runs.
- Per-port `PortBatchPool`: three preallocated batches, LIFO, and one slot. The clock `Publish`es. A newer publish releases the previous unsent batch without claiming it. Egress takes the slot, claims that generation, sends the batch to completion, and `Release`s. `HandOff` is the fixture take. A batch nobody publishes or hands off is claimed when the next `Acquire` reclaims it. The pool grows only when takes are not released.
- Hot state is SoA (`x/y/dx/dy/layer/flags/sequences`); cold session metadata is AoS. Spawn is uniform over `[0, 10000]²` onto the legal-spawn mask (Q7). ADR-016/ADR-017 reject candidates within 525 units of any hotspot-legal cell; the legal-spawn mask is precomputed at map load (140,875 legal cells on the scoring open-pads map) and `DrawUniformSpawn` uses it when non-empty, with a layer-0 fallback when the mask is empty (`CreateDensity()`, legacy `CreateValley()`, and layered `CreateLayeredValley()` fixtures).
- Terrain is a separate 25-unit map in `terrain.txt` (current scoring map: experimental open pads, ADR-017). Visibility stays the 50-unit grid. Current scoring map: `free 3`, `hotspot 2`: layer 0 on every cell (default mask `1`; 160,000 layer-0 cells, 0 blocked, no crag rim). Nine 7x7 pads of mask `3` (layers 0 and 1) centered at cell columns/rows 80, 200, 320 (cols/rows 77..83, 197..203, 317..323; world centers 2000, 5000, 8000; 3000-unit spacing) are the only layer-1 and hotspot-legal cells (441 cells). A 3x3 mask-`9` patch at columns 198..200, rows 140..142 is open layer-0 floor outside every pad; layer 3 is locked since `free 3`, so it is the `REJECT 17` demo (9 cells). Layered valley fixture (`CreateLayeredValley()`): `free 7` / `hotspot 4`, layer 0 town floor, layer 1 walkable buffer, layer 2 hotspot field, locked crag layer 3 (`8`) plus layer-1 trailhead (`10` at column 183, row 239). Legacy `CreateValley()` fixture: `free 1` / `hotspot 1`, layer 0 in the basin, north trailhead `3`, crag outside locked layer 1 (`2`). No map file means the open world. Layers are not a visibility split.
- ADR-011: one boss, engagement 150, unreliable boss frame for observers within 150 of the boss anchor, ≤1 KB/tick extra on the worst observer only after histograms. No other NPCs, no WebGL. The histograms exist. The frame is ADR-013. ADR-015 (2026-12-18) moves the boss from the hotspot to fixed period anchors; ADR-014 makes presents a client-side presentation of the hotspot; ADR-016 records the layered valley and 525-unit spawn reject; ADR-017 records the experimental open-pads scoring map; ADR-018 (2026-12-20) makes boss identity defeat-driven (HP-0 hold 30 ticks, distinct trophy pieces on periods 0–3, 3-piece Santa summon at the market anchor `(4600,5400)`, Santa→Krampus on defeat, Krampus-defeat reset to Grubnas the Goblin King, reliable `0xA3` STORY). Period 0 is Grubnas the Goblin King; period 3 is The Tannenbaum (fourth trophy boss, skipped once the 3-piece gate is met); the hotspot's 1,200-tick clock no longer selects boss identity. ADR-016 is landed: generator (now fixture coverage), legal-spawn mask/reject, candidate artifacts, chase sample, local ramp (score 11,500). Scoring `terrain.txt` is the open-pads map (ADR-017), and the 525-unit reject is active over its open floor (140,875 legal cells). Published-binary ramps on open-pads: from 10 000 all steps to 15 000 PASS (cap), from 14 000 **18 000** PASS, 19 000 FAIL (tick p95/p99 543/626 ms), half 18 500 FAIL, tie-break 49 808 B/player/s, odds PASS; baseline 18 000. ADR-014/ADR-015 slices landed 2026-12-20: the boss, period floor, `CAST` range/hit, `Engaged`, `0xA0` recipients, and engaged telemetry use the fixed period anchors (`BossAnchors`, exported to `web/protocol.js` as `BOSS_ANCHORS`); the hotspot stays the core seeded point and is drawn as a deterministic falling-present shower. The tab-local present count gates client `USE` and `CAST` inputs only (server `USE`/`CAST`, wire, and bots unchanged); the client sends `USE`/`CAST` only while the count is above 0, decrements on send, and shows "No presents" at 0. F-BossAnchor, F-Cast, boss-frame, F-Defeat, and F-Story tests are green (ADR-018 landed 2026-12-20 on `ui/final-battle`).
- ADR-013 / ADR-018: `TICK_END` bit 0 is `Engaged` inside 150 of the boss anchor. `STATE` flags stay 0. `0xA0` `BOSS` is an 11-byte unreliable frame for observers within 150 of the boss anchor; its payload stays x/y-free because the client derives the anchor from the period index. `0xA1` `CAST` is the aimed player bolt (`i16 aim`). `0xA2` `PERSONAL` is the attacker-only outcome (`u8 outcome`, `u8 hpBandAfter`). `0xA3` `STORY` is the reliable 8-byte story state (`u8 period, u8 phase, u8 castId, u8 pieces, u8 defeated`); `0xA4` `TELEPORT` is a demo empty-payload move to the town square; `0xA5–0xAF` must not be sent.
- ADR-012: an actor is a consistency boundary, not a catalog noun. Ingress and egress stay the only actors. The five hotspot periods are one `BossSim` on `World` plus a static roster, not five entities and not a boss actor. Cluster, a player actor, a zone actor, and per-actor timers are not this entry. `CharacterIdeas.md` and a generic Akka taxonomy are not the actor model. `docs/game-layer-constraints.md` is the constraint note.

## Where the code is

| Path | Role |
|---|---|
| `FantasyPilotMike/Program.cs` | Process entry. M0 wires Akka.Hosting and the clock here |
| `FantasyPilotMike/Simulation/World.cs` | `Step`. SoA hot state + cold rows. Phase order is fixed; later milestone bodies stay stubs |
| `FantasyPilotMike/Game/` | Boss roster, sim, cast shapes, personal outcomes. Not an actor |
| `FantasyPilotMike/Simulation/Movement.cs` | `UnitDir` / `StepPos` (f32, match core.rs) |
| `FantasyPilotMike/Simulation/TickSchedule.cs` | Absolute 50 ms deadlines. Late ticks skip to the elapsed tick beyond `TICK_CATCHUP` (default 1); `0` never skips |
| `FantasyPilotMike/World/SpatialGrid.cs` | Cell size and the 9×9 window |
| `FantasyPilotMike/Terrain/` | 25-unit map, validator, `CreateOpenPads` / `CreateValley` / `CreateLayeredValley` / `CreateDensity` |
| `terrain.txt` | Committed scoring open-pads walk mask (`free 3` / `hotspot 2`). Server loads it; bots get the same file via `--terrain` |
| `FantasyPilotMike/Transport/PortChannels.cs` | Per-port move lane and reliable lane |
| `FantasyPilotMike/Transport/PortBatchPool.cs` | Per-port batch checkout and one publish slot. `Publish` from the clock, `Release` after send |
| `FantasyPilotMike/Contracts/ProtocolConstants.cs` | Frozen numbers |
| `FantasyPilotMikeTests/` | Fixtures from `Plan.md` section 12 |
| `docs/phase-2.md` | Server tasks through 2026-12-26. Not a second spec |
| `docs/client.md` | Canvas lane. Drawing the boss waits on the boss frame |
| `docs/game-layer-constraints.md` | Where the boss may sit on the tick |
| `docs/terrain-world-plan.md` | Terrain/layer/spawn-reject and boss-anchor proposal details (ADR-014–017) |
| `ChristmasGame/Plan.md` | Review prompt for catalog and client ideas |
| `ChristmasGame/content.md` | Boss, cast, anchor, and USE rows. Only the current period identity is real |
| `ChristmasGame/GameIdeas.md` | Fiction. Camps and extra NPCs are not spawned |
| `ChristmasGame/docs/CharacterIdeas.md` | Unreviewed Kagi draft. Do not implement from it |
| `web/` | Browser client (bridge serves it). `protocol.js` generated |
| `tools/GenProtocolJs/` | Regen `web/protocol.js` from server constants |
| `tools/ticklog.py` | Median and climb summary of a `tick stats` server log. Use this instead of a one-off regex |

`World.Step` calls methods and returns batches. It does not `Tell`. Do not add an `Actors/` folder for the world.

## Build and run

`global.json` pins the .NET 11 SDK. On this machine that SDK is `~/.dotnet` (11.0.100). `/usr/local/share/dotnet` is .NET 10 and cannot build this project. Put `~/.dotnet` first on `PATH`, or point the IDE at that SDK, before `dotnet build` or `dotnet test`.

Launch profile `FantasyPilotMike` sets `PORT=7000` and `HOTSPOT_SEED=1`. The server must answer UDP on `PORT` through `PORT+15`. Scoring uses `install.sh` / `build.sh` / `run.sh` on Ubuntu. Debug on the host with `dotnet run`; `docker/Dockerfile` is a prebuilt Linux smoke image, not the debugger.

Before an upstream (GitHub) submission PR: revert the home-Gitea `docker rm -f box` line in `.github/workflows/ci.yml` (see `README.md` → **Before submitting upstream**). Do not ship that workflow change upstream.

Tests:

```
dotnet test FantasyPilotMikeTests/FantasyPilotMikeTests.csproj
```

F-Window, F-Tick, F-Hello, F-Bye, F-Move, F-Hotspot, F-Use, F-Layer, and F-Resend are green. A milestone is not done while its fixtures in `Plan.md` section 12 are red.

Regen protocol constants for the browser (after changing `Opcodes` / `ProtocolConstants`):

```
dotnet run --project tools/GenProtocolJs
```

## Upcoming work

ADR-013 is the boss frame. The catalog and the client may be edited on paper in parallel. History of M0–M7 is `Plan.md` §9. Do not reopen the M6.3 `LEAVE` abort or the M7 scripts unless a Linux check fails.

**Last local score.** M6.5, macOS, 2026-12-12: **3500**, tie-break 22,197 bytes/player/s. That figure is a mean, not the hotspot observer. 4000 failed on send (p99 about 236 ms, interest p99 about 13 ms), not on the 100 KB cap. Do not regress 3500. Ramp detail is `Plan.md` §9 and `results/m6.5-egress-slot-ramp.json`. The 2026-12-14 re-run with the boss frame, `--start 2500 --step 500 --max 4000`, scored **3500**, tie-break 26,745 bytes/player/s, and failed 4000. A cold start at 3000 earlier that day scored 0 and does not replace this. Detail is `docs/phase-2.md`.

**Scale (this laptop, not an official score):** interest fans out across sessions, one scratch per core, chunks of 64 (`Plan.md` ADR-004). Pack stays one body per port. Current open-pads map (ADR-017), published ReadyToRun binary, 8-core pin, seed 42, powersave: **18 000** local ramp baseline; 19 000 fails (tick p95/p99 543/626 ms), half 18 500 fails, tie-break 49,808 B/player/s. The valley maps (old/layered) previously capped at 13 000; the historical atrium map scored 14 000. The working note is `PerformancePlan.md`. Read a ramp's `tick stats` lines with `python3 tools/ticklog.py`. Do not match those lines with a new regular expression.

**Parallel paper (worktree-friendly):** [`docs/client-dressing-plan.md`](docs/client-dressing-plan.md) is iterative canvas polish (tokens, winter place, snow, boss silhouette; boss frame and anchors are on the wire/canvas). [`docs/terrain-world-plan.md`](docs/terrain-world-plan.md) is the plan for terrain (ADR-016 layered fixture, ADR-017 open-pads scoring map), boss anchors (ADR-015), and client presents (ADR-014). Current scoring `terrain.txt` is the open-pads map (`free 3` / `hotspot 2`): layer 0 on 160,000 cells, nine 7x7 layer-1 pads (441 hotspot cells), 3x3 mask-9 locked patch (9 cells), 525-unit spawn reject active over open floor (140,875 legal cells). `tools/GenTerrain` emits the open-pads candidate/biome/preview. Published-binary ramps: from start 10,000 all steps 10,000–15,000 PASS (cap hit); from start 14,000, 14,000–18,000 PASS, 19,000 FAIL (tick p95/p99 543/626 ms), half 18,500 FAIL; score **18,000**, tie-break 49,808 B/player/s, odds PASS. No standalone `tide-bot --mode check` or telemetry-on tick stats yet. The layered valley (`free 7` / `hotspot 4`) remains a fixture (its 2026-12-18 gate: CONFORMANT, 11,500 local ramp, superseded). Boss anchors (ADR-015) and client presents (ADR-014) landed 2026-12-20; performance next is a telemetry-on cliff around the 18–19k fail and top-leaderboard technique review (`PerformancePlan.md`).

**Deferred, not M7:** `Plan.md` §14 is a to-do list for a later session. It covers the 11 write-only members the sweep reports, one authoritative metrics flow (three paths exist, and `move_drop` / `pauses` are counted twice), and a metrics best-practice pass. Each item is a decision to record, not work to start. `dotnet run --project tools/WriteOnlyFieldSweep` produces the findings; FPM0001 is not wired into the build.
An official benchmark is a pull request plus the `benchmark` label, after that check is green. It is not a rewrite of `install.sh`.

### Game catalog — paper

`ChristmasGame/content.md` is the roster (five hotspot periods, one cast each, USE names only). `ChristmasGame/GameIdeas.md` is flavor. `ChristmasGame/docs/CharacterIdeas.md` is an unreviewed Kagi draft: names, cast shapes, and USE reward names. Review it with `ChristmasGame/Plan.md` before copying any of it into `content.md`. Do not spawn it, and do not treat its telegraph timings as accepted.

`ChristmasGame` is not on the tick. No camps, adds, shops, or a second boss. Loot stays the core USE balance.

### Client — canvas draws the boss frame

`docs/client.md`. `web/` draws the boss, HP band, cast bar, telegraph, period floor, and pieces HUD (`pieces X/3`) from the reliable `STORY` identity and fixed period anchor (`BOSS_ANCHORS`), draws falling presents at the `HOTSPOT` ring with a tab-local count and catch flourish, and gates its own `USE` (`E`/`Space`) and `CAST` (`F`) inputs on that count (one present per send; `"No presents"` at 0, nothing sent). The valley chart in the HUD is client-only and marks you, nearby players, the present ring, and the current boss. Defeat/spawn beats are driven by `STORY`: trophy defeats run the wizard grab; no wizard on Santa or Krampus; Santa→Krampus uses the path swap; Krampus→Grubnas resets the cycle. It sends `0xA1` with `F` and toasts `0xA2`. No WebGL or npm build. `build.sh` does not compile JavaScript. Dress smoke: `web/?dress=1`, `web/?dress=square`, `web/?dress=market`, `web/?dress=mere`, `web/?dress=path`; `B` steps the arc on `?dress=` fixtures.

### After the aimed-cast slice

The 2026-12-14 Mac ramps are in `docs/phase-2.md`. Aimed cast (`0xA1` / `0xA2`), boss telegraph, and canvas HUD are on the main entry. Boss-offense `PERSONAL` fan-out stays deferred (ADR-012). No send-path edit in that slice.

**Next prompt.** Dec 24 feature freeze. Dec 25–26: conformance, a local ramp at the 18,000 baseline on the scoring `terrain.txt` (open-pads map), and PR updates. Boss anchors (ADR-015), client presents (ADR-014), and the defeat-driven final battle (ADR-018, `ui/final-battle`) landed 2026-12-20; verify conformance and the observer-set ramp before freeze. Performance follow-up is in `PerformancePlan.md`: one telemetry-on short cliff around the 18–19k fail, then investigate the top-leaderboard AOI/egress/join techniques. Ubuntu laptop lane stays separate.

### Deferred

`Plan.md` §14: write-only field sweep, one metrics path (`move_drop` / `pauses` are counted twice). Not this window. `dotnet run --project tools/WriteOnlyFieldSweep` reports them. FPM0001 is not in the submission build.
