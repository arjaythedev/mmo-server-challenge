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
- Open world until M6. No terrain map yet.

## Where the code is

| Path | Role |
|---|---|
| `FantasyPilotMike/Program.cs` | Process entry. M0 wires Akka.Hosting and the clock here |
| `FantasyPilotMike/Simulation/World.cs` | `Step`. SoA hot state + cold rows. Phase order is fixed; later milestone bodies stay stubs |
| `FantasyPilotMike/Simulation/Movement.cs` | `UnitDir` / `StepPos` (f32, match core.rs) |
| `FantasyPilotMike/Simulation/TickSchedule.cs` | Absolute 50 ms deadlines. The tick index never skips |
| `FantasyPilotMike/World/SpatialGrid.cs` | Cell size and the 9×9 window |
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

M5 measurement checkpoint: `TickTelemetry`, reliable OOO + REJECT-before-INFO + aged resends, `bench/ramp-m5.json` (local score **500**; 1k fails LAYER probe timeouts, not jitter). `tide-bot --mode check` green. Disc `--alloc-probe` still 0 B/Step.

Next: deeper diagnostics (OTel / metrics) on LAYER apply→send→ack before chasing 1k→5k or M6 `sendmmsg`. Packaging scripts stay M7 — do not start `install.sh` until then.
