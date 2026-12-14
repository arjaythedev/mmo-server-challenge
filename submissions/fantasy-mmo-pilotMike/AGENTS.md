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
- Visibility uses a 50-unit grid. Every tick walks the 3×3 near window (`SpatialGrid.NearCellRing` is 1) and publishes ids inside 50. The 9×9 window (`CellRing` is 4) runs on the viewer's stripe, `(tick & 3) == (playerId & 3)`, and that is when far `STATE` and far enter go out. A far id already visible stays in the set on other ticks, with no `STATE` and no `LEAVE`, unless the session is closing, the distance is past 155, or that stripe's far `STATE` is still unclaimed. An unclaimed stripe is repaid from the visible set. A held batch does not change which walk runs.
- Per-port `PortBatchPool`: three preallocated batches, LIFO, and one slot. The clock `Publish`es. A newer publish releases the previous unsent batch without claiming it. Egress takes the slot, claims that generation, sends the batch to completion, and `Release`s. `HandOff` is the fixture take. A batch nobody publishes or hands off is claimed when the next `Acquire` reclaims it. The pool grows only when takes are not released.
- Hot state is SoA (`x/y/dx/dy/layer/flags/sequences`); cold session metadata is AoS. Spawn is uniform over `[0, 10000]²` (Q7).
- Terrain is a separate 25-unit map in `terrain.txt` (M6). Visibility stays the 50-unit grid. `free 1`, `hotspot 1`: layer 0 on cells `[160, 240)`, north edge `3`, everywhere else locked layer 1 (`2`). No map file means the open world. Layers are not a visibility split.
- ADR-011: one boss, position = hotspot, engagement 150, unreliable boss frame for observers within 150, ≤1 KB/tick extra on the worst observer only after histograms. No other NPCs, no WebGL, spawn stays uniform. The histograms exist. The frame is ADR-013. `ChristmasGame/docs/CharacterIdeas.md` is an unreviewed draft, not this decision.
- ADR-013: `TICK_END` bit 0 is `Engaged` inside 150. `STATE` flags stay 0. `0xA0` `BOSS` is an 11-byte unreliable frame for observers within 150. `0xA1` `CAST` and `0xA2` `PERSONAL` are reserved and not sent. `0xA3–0xAF` must not be sent.
- ADR-012: an actor is a consistency boundary, not a catalog noun. Ingress and egress stay the only actors. The five hotspot periods are one `BossSim` on `World` plus a static roster, not five entities and not a boss actor. Cluster, a player actor, a zone actor, and per-actor timers are not this entry. `CharacterIdeas.md` and a generic Akka taxonomy are not the actor model. `docs/game-layer-constraints.md` is the constraint note.

## Where the code is

| Path | Role |
|---|---|
| `FantasyPilotMike/Program.cs` | Process entry. M0 wires Akka.Hosting and the clock here |
| `FantasyPilotMike/Simulation/World.cs` | `Step`. SoA hot state + cold rows. Phase order is fixed; later milestone bodies stay stubs |
| `FantasyPilotMike/Game/` | ADR-013 boss roster, sim, and range check. Not an actor |
| `FantasyPilotMike/Simulation/Movement.cs` | `UnitDir` / `StepPos` (f32, match core.rs) |
| `FantasyPilotMike/Simulation/TickSchedule.cs` | Absolute 50 ms deadlines. The tick index never skips |
| `FantasyPilotMike/World/SpatialGrid.cs` | Cell size and the 9×9 window |
| `FantasyPilotMike/Terrain/` | 25-unit map, validator, density generator |
| `terrain.txt` | Committed density map. Server loads it; bots get the same file via `--terrain` |
| `FantasyPilotMike/Transport/PortChannels.cs` | Per-port move lane and reliable lane |
| `FantasyPilotMike/Transport/PortBatchPool.cs` | Per-port batch checkout and one publish slot. `Publish` from the clock, `Release` after send |
| `FantasyPilotMike/Contracts/ProtocolConstants.cs` | Frozen numbers |
| `FantasyPilotMikeTests/` | Fixtures from `Plan.md` section 12 |
| `docs/phase-2.md` | Server tasks through 2026-12-26. Not a second spec |
| `docs/client.md` | Canvas lane. Drawing the boss waits on the boss frame |
| `docs/game-layer-constraints.md` | Where the boss may sit on the tick |
| `ChristmasGame/Plan.md` | Review prompt for catalog and client ideas |
| `ChristmasGame/content.md` | Boss, cast, and USE rows. Only the current hotspot identity is real |
| `ChristmasGame/GameIdeas.md` | Fiction. Camps and extra NPCs are not spawned |
| `ChristmasGame/docs/CharacterIdeas.md` | Unreviewed Kagi draft. Do not implement from it |
| `web/` | Browser client (bridge serves it). `protocol.js` generated |
| `tools/GenProtocolJs/` | Regen `web/protocol.js` from server constants |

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

**Last local score.** M6.5, macOS, 2026-12-12: **3500**, tie-break 22,197 bytes/player/s. That figure is a mean, not the hotspot observer. 4000 failed on send (p99 about 236 ms, interest p99 about 13 ms), not on the 100 KB cap. Do not regress 3500. Ramp detail is `Plan.md` §9 and `results/m6.5-egress-slot-ramp.json`. The 2026-12-14 re-run with the boss frame failed a cold start at 3000 (score 0, tick p99 141 ms). That run did not replace 3500. Detail is `docs/phase-2.md`.

### Server — now through 2026-12-16

`docs/phase-2.md`. The per-observer histograms and the M6.5 cliff are recorded. Tick logs also split observers inside engagement 150 (`eng_*` / `uneng_*`) from the hotspot-200 buckets. ADR-013 is the boss frame. Do not add aimed-cast handling, personal results, or a canvas HUD until a climb clears 3500 with the frame. No `GCHeapCount` change. Read `docs/egress-timeline-findings.md`, the M6.5 ramp, and the 2026-12-14 cold-3000 ramp before any further send-path change.

Linux CI proof is still open. `docker/rehearse-ci.sh` boots the binary and does not run `tide-bot`. The laptop sequence is `README.md`: `install.sh`, `build.sh`, `run.sh` on port 7000, then `tide-bot --mode check` with `terrain.txt`. Compare with `tide-server` only after `CONFORMANT`. A laptop ramp is not the official score.

**Parallel paper (worktree-friendly):** [`docs/client-dressing-plan.md`](docs/client-dressing-plan.md) is iterative canvas polish (tokens, winter place, snow; boss draw still waits on the gate). [`ChristmasGame/docs/terrain-plan.md`](ChristmasGame/docs/terrain-plan.md) is the valley map (generator and candidate files on `feat/terrain`; do not swap `terrain.txt` until its score gate). [`docs/terrain-world-plan.md`](docs/terrain-world-plan.md) is that gate. Q7 spawn stays uniform.

**Deferred, not M7:** `Plan.md` §14 is a to-do list for a later session. It covers the 11 write-only members the sweep reports, one authoritative metrics flow (three paths exist, and `move_drop` / `pauses` are counted twice), and a metrics best-practice pass. Each item is a decision to record, not work to start. `dotnet run --project tools/WriteOnlyFieldSweep` produces the findings; FPM0001 is not wired into the build.
An official benchmark is a pull request plus the `benchmark` label, after that check is green. It is not a rewrite of `install.sh`.

### Game catalog — paper

`ChristmasGame/content.md` is the roster (five hotspot periods, one cast each, USE names only). `ChristmasGame/GameIdeas.md` is flavor. `ChristmasGame/docs/CharacterIdeas.md` is an unreviewed Kagi draft: names, cast shapes, and USE reward names. Review it with `ChristmasGame/Plan.md` before copying any of it into `content.md`. Do not spawn it, and do not treat its telegraph timings as accepted.

`ChristmasGame` is not on the tick. No camps, adds, shops, or a second boss. Loot stays the core USE balance.

### Client — paper until the canvas task draws the frame

`docs/client.md`. `web/` stays the canvas client (move, USE, hotspot ring). The boss frame is on the wire (ADR-013). Drawing it waits until a local climb clears 3500. Do not add WebGL or an npm build. `build.sh` does not compile JavaScript.

### After ADR-013

The 2026-12-14 Mac re-run is recorded in `docs/phase-2.md`. Check passed. A cold ramp from 3000 failed, score 0, and did not reach 3500 or 4000. Settled seconds at that crowd had `late_ms` p99 0 and an engaged packed-byte max of 12,412, the same observer as the overall max.

**Next prompt.** Do not start the aimed cast (`0xA1` / `0xA2`) or the canvas HUD. Read that ramp and the M6.5 send cliff before any further boss or send-path change. The last passing local score is still M6.5 at 3500. A later proof uses the M6.5 climb, `--start 1000 --step 1000`, with the frame already on the wire. No WebGL, no extra NPCs, no `GCHeapCount` change, and no send-path edit in that slice. The Ubuntu laptop lane and the terrain candidate stay separate. Dec 24 is still the feature freeze. Dec 25–26 is conformance, a local ramp at the last good count, and PR updates.

### Deferred

`Plan.md` §14: write-only field sweep, one metrics path (`move_drop` / `pauses` are counted twice). Not this window. `dotnet run --project tools/WriteOnlyFieldSweep` reports them. FPM0001 is not in the submission build.
