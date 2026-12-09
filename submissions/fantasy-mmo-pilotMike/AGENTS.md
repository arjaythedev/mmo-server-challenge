# FantasyPilotMike

This folder is one entry in the MMO Server Challenge. It is an Akka.NET server for a single 8-vCPU box. The goal is a correct core loop, then a game on top of it. Game ideas are out of scope until `tide-bot --mode check` passes.

`Plan.md` in this folder is the spec. Read it before changing architecture, the tick, visibility, or the wire format. If this file and the plan disagree, the plan wins. Update the plan in the same change when a decision changes. Do not start a second design document.

## Read first

1. `Plan.md` sections 3, 7, 8, and 9 (architecture, the tick, sessions, the current milestone).
2. The challenge contract, from the repo root: `docs/CORE.md` and `docs/PROTOCOL.md`.
3. `data/core.json` in this folder. It is a copy. Do not read or write `data/` or `crates/` outside this submission. The entry has to build and run without them.

## Decisions already made

- .NET 11 (`net11.0`), Akka.NET 1.5.76, Akka.Hosting. One process. No Cluster, no Sharding, no Akka.Streams, no NativeAOT.
- The dedicated tick thread calls `World.Step` and then `Tell`s sixteen egress actors. It does not `Ask` and it does not wait. There is no `WorldActor`. Hotspot, USE, and movement are methods on `World`, not actors.
- Actors own sockets and the stateless UDP cookie. Session rows, visible sets, balances, and reliable cursors live in `World`.
- Nothing is sent between ticks. A resend rides a later snapshot, at least 5 ticks after it was first sent. Stamping a resend with the tick `Step` is still building makes clients drop that tick.
- UDP `HELLO` / `CHALLENGE` / `CONNECT` is not game `HELLO` (`0x01`). The first allocates no world row. The second creates the player.
- Visibility uses a 50-unit grid and a 9×9 window (`SpatialGrid.CellRing` is 4). Each session owns its visible-id list. A far-tier skip omits a `STATE` record and does not emit `LEAVE`.
- Two batch buffers, flipped each tick, because the next `Step` can start before egress has copied the last one.
- Hot state is SoA (`x/y/dx/dy/layer/flags/sequences`); cold session metadata is AoS. Spawn is uniform over `[0, 10000]²` (Q7).
- Terrain is a separate 25-unit map in `terrain.txt` (M6). Visibility stays the 50-unit grid. `free 1`, `hotspot 1`: layer 0 on cells `[160, 240)`, north edge `3`, everywhere else locked layer 1 (`2`). No map file means the open world.

## Where the code is

| Path | Role |
|---|---|
| `FantasyPilotMike/Program.cs` | Process entry. M0 wires Akka.Hosting and the clock here |
| `FantasyPilotMike/Simulation/World.cs` | `Step`. SoA hot state + cold rows. Phase order is fixed; later milestone bodies stay stubs |
| `FantasyPilotMike/Simulation/Movement.cs` | `UnitDir` / `StepPos` (f32, match core.rs) |
| `FantasyPilotMike/Simulation/TickSchedule.cs` | Absolute 50 ms deadlines. The tick index never skips |
| `FantasyPilotMike/World/SpatialGrid.cs` | Cell size and the 9×9 window |
| `FantasyPilotMike/Terrain/` | 25-unit map, validator, density generator |
| `terrain.txt` | Committed density map. Server loads it; bots get the same file via `--terrain` |
| `FantasyPilotMike/Transport/PortChannels.cs` | Per-port move lane and reliable lane |
| `FantasyPilotMike/Contracts/ProtocolConstants.cs` | Frozen numbers |
| `FantasyPilotMikeTests/` | Fixtures from `Plan.md` section 12 |
| `web/` | Browser client (bridge serves it). `protocol.js` generated |
| `tools/GenProtocolJs/` | Regen `web/protocol.js` from server constants |

`World.Step` calls methods and returns batches. It does not `Tell`. Do not add an `Actors/` folder for the world.

## Build and run

`global.json` pins the .NET 11 SDK. On this machine that SDK is `~/.dotnet` (11.0.100). `/usr/local/share/dotnet` is .NET 10 and cannot build this project. Put `~/.dotnet` first on `PATH`, or point the IDE at that SDK, before `dotnet build` or `dotnet test`.

Launch profile `FantasyPilotMike` sets `PORT=7000` and `HOTSPOT_SEED=1`. The server must answer UDP on `PORT` through `PORT+15`. There is no Dockerfile. Debug on the host.

Tests:

```
dotnet test FantasyPilotMikeTests/FantasyPilotMikeTests.csproj
```

F-Window, F-Tick, F-Hello, F-Bye, F-Move, F-Hotspot, F-Use, F-Layer, and F-Resend are green. A milestone is not done while its fixtures in `Plan.md` section 12 are red.

Regen protocol constants for the browser (after changing `Opcodes` / `ProtocolConstants`):

```
dotnet run --project tools/GenProtocolJs
```

## Current work

M6 landed: `PublishReadyToRun`, a throwaway 400-player disc for 100 ticks before the clock, and validated `terrain.txt`. The snapshot stays one thread. The open problem is the bot's 2-second `LAYER` probe timeout, not the tick budget. Read `docs/layer-probe-findings.md` before changing the reliable lane or snapshot. Branch `experiment/tidepool-like-reliable` drops the 16-chunk admission cap and REJECT priority lane: every aged unacked chunk resends like Tidepool. Prior density-map ramps: pre-cap 1,000; with the admission cap 500 (1,000 failed 3/757, rejects still acked with `ahead` 0 or 1).

Send path is on this branch: one `Socket` per port, `recvfrom` on an ingress thread, `sendmmsg` (Linux) or `sendto` (macOS) from the egress actor. Phase timers gate `Parallel.For`. The 5k disc probe shows interest + pack at about 44 ms, and `Step` still allocates every tick. M7 packaging (`install.sh`, `build.sh`, `run.sh`) stays after that. Do not start those scripts until then.
