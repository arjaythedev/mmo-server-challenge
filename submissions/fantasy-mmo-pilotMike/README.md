# FantasyPilotMike

An Akka.NET entry for the MMO Server Challenge: one process on one 8-vCPU box, the core loop first.

Sixteen UDP sockets cover `PORT` through `PORT+15`. Ingress actors own those sockets and the stateless cookie. A dedicated tick thread is the only mutator of the world: it calls `World.Step` and publishes one preallocated batch per port into a slot. Egress actors take that slot, send it (`sendmmsg` on Linux, `sendto` on macOS), and release it. There is no `WorldActor`. Hotspot, USE, and movement are methods on `World`. Nothing is sent between ticks; a resend rides a later snapshot.

Visibility is a 50-unit grid. Near neighbors go out every tick. Far `STATE` and far enter follow a per-player stripe. Terrain is a separate 25-unit density map in `terrain.txt` (locked layer 1 except a free/hotspot square); the interest grid stays 50 units. Stack: .NET 11 (`net11.0`), Akka.NET 1.5.76, server GC, ReadyToRun on the scoring-box publish.

## How to play

The committed `web/` client is served by the official bridge, not by this process. From the repo root, with the server already bound:

```
TIDE_SERVER=127.0.0.1:7000 tide-bridge --listen 127.0.0.1:8090 \
  --web submissions/fantasy-mmo-pilotMike/web \
  --data submissions/fantasy-mmo-pilotMike/data
```

Open `http://127.0.0.1:8090`. WASD moves; E or Space uses the hotspot. The client talks WebSocket at `/ws` on that same host.

## Scoring scripts (Ubuntu 24.04)

`install.sh` (root) installs the .NET 11 SDK with `dotnet-install.sh`. `build.sh` publishes a self-contained `linux-x64` binary into `publish/` (ReadyToRun runs on that box). `run.sh` starts that binary in the foreground with `PORT` (default 7000) and `HOTSPOT_SEED`. Rehearse the CI container path with `docker/rehearse-ci.sh`. `docker/Dockerfile` is a separate prebuilt Linux smoke image, not the scoring path.

On macOS, debug with the `FantasyPilotMike` launch profile or `dotnet run` against the SDK in `global.json`. Do not expect `run.sh`'s linux-x64 publish to execute on the Mac host.
