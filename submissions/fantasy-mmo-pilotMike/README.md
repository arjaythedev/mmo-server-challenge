# FantasyPilotMike - Christmas or Krampus
(human description)
## Storyline
Monsters are attacking the village during the Christmas Market!  
There's Grubnash, the Goblin King who grew tired of incessant ringing of the towns bells and now uses them as a weapon.  

The Arakokra who came down from the mountains  

Nerissa, the Medussa/Leviathan who was promised an ocean but given a lake and now she seeks her revenge.

The Tannenbaum, the Chirstmas Tree come to life!

After each is defeated, a wizard appears to collect something from them so that he can summon SANTA! Or is he? (when he's defeated he turns into Krampus)

In order to defeat them, you need to collect the presents falling from the sky! (the hotspots)

## Technicals

I thought that this challenge would be a good opportunity to use the Actor pattern with Akka.NET. It turns out that's not so much, so the world tick is building up a state and then advancing it. Akka actors are right now just on the ingress/egress ports and the timer, so not really used much at all. It also relies on messages being passed as references when on the same node, so if I were to bring this project into multi-node clusters, I'd have to change some of the list clearing behaviors into a message, but I anticipate that if I were to bring something like this into a cluster, it wouldn't take too much to get it there, just with the caveat of having a lower score per node.

(end human description)

## Generated ReadMe below

An Akka.NET entry for the MMO Server Challenge: one process on one 8-vCPU box, the core loop first.

Sixteen UDP sockets cover `PORT` through `PORT+15`. Ingress actors own those sockets and the stateless cookie. A dedicated tick thread is the only mutator of the world: it calls `World.Step` and publishes one preallocated batch per port into a slot. Egress actors take that slot, send it (`sendmmsg` on Linux, `sendto` on macOS), and release it. There is no `WorldActor`. Hotspot, USE, and movement are methods on `World`. Nothing is sent between ticks; a resend rides a later snapshot.

Visibility is a 50-unit grid. Near neighbors go out every tick. Far `STATE` and far enter follow a per-player stripe. Terrain is a separate 25-unit map in `terrain.txt`; the current scoring map is the experimental open-pads map (`free 3` / `hotspot 2`): layer 0 on every cell (160,000 cells, 0 blocked), nine 7x7 layer-1 hotspot pads (441 cells), and a 3x3 mask-9 locked-layer patch (9 cells). Spawn uses the precomputed legal-spawn mask with the 525-unit reject over the open floor (140,875 legal cells). The layered valley (`free 7` / `hotspot 4`) remains a fixture. The interest grid stays 50 units. Stack: .NET 11 (`net11.0`), Akka.NET 1.5.76, server GC, ReadyToRun on the scoring-box publish.

## How to play

The committed `web/` client is served by the official bridge, not by this process. From the repo root, with the server already bound:

```
TIDE_SERVER=127.0.0.1:7000 tide-bridge --listen 127.0.0.1:8090 \
  --web submissions/fantasy-mmo-pilotMike/web \
  --data submissions/fantasy-mmo-pilotMike/data
```

Open `http://127.0.0.1:8090`. WASD moves; E, Space, or F opens a present at the glowing hotspot ring (core `USE`) and arms a bolt, then the same button throws it at the current boss. P is a demo grant of 100 tab-local presents. T teleports to the town square. The valley chart in the lower left shows you, the market, the present ring, and the current boss. Five bosses rotate on fixed period anchors with a defeat-driven Santa/Krampus finale. The client talks WebSocket at `/ws` on that same host.

## Scoring scripts (Ubuntu 24.04)

`install.sh` (root) installs the .NET 11 SDK with `dotnet-install.sh`. Since 2026-12-24 the scoring scripts run **ChristmasKrampus**, the from-scratch pinned worker-team server (design, knobs and validation levels in `ChristmasKrampus/README.md`). `build.sh` publishes it self-contained `linux-x64` into `publish/` (Release, Server GC, ReadyToRun crossgen on the scoring box); `run.sh` starts `publish/ChristmasKrampus` in the foreground with `PORT` (default 7000) and `HOTSPOT_SEED`, sets `KEEP_RADIUS=150`, and leaves stats lines off. The previous server, FantasyPilotMike, is kept as `build_old.sh` (publishes into `publish-old/`) and `run_old.sh`; this README's remaining sections describe it. Rehearse the CI container path with `docker/rehearse-ci.sh`. `docker/Dockerfile` is a separate prebuilt Linux smoke image, not the scoring path.

On macOS, debug with the `FantasyPilotMike` launch profile or `dotnet run` against the SDK in `global.json`. Do not expect `run.sh`'s linux-x64 publish to execute on the Mac host.

## Before submitting upstream

This home Gitea fork patches `.github/workflows/ci.yml` so local Actions can re-run after a leftover Docker container named `box`. Official challenge CI does not have that line, and upstream submission PRs must only touch `submissions/<entry>/`.

**Before opening or updating an upstream (GitHub) PR, undo the workflow change** so the submission matches challenge expectations and does not modify shared repo files.

In the step **Start a clean Ubuntu 24.04 box**, remove this line (it sits immediately before `docker run -d --name box …`):

```bash
docker rm -f box >/dev/null 2>&1 || true
```

Or restore the whole file from the upstream base (adjust remote/branch names):

```bash
git checkout upstream/main -- .github/workflows/ci.yml
```

Confirm the diff no longer changes `.github/workflows/ci.yml`. Leave `docker/rehearse-ci.sh` alone; its pre-rm stays inside this submission folder and is fine for local rehearsal.

## Linux laptop rehearsal

This is the CI check on a real Linux machine. It is not the official score. Plug the laptop in and leave it out of low-power mode. A coalesced 50 ms sleep looks like missed ticks.

From a fresh clone of this repo:

```bash
# repo root — the bot is Rust, whatever language the server is
cargo build --release -p tide-bot

# this folder — same scripts CI runs
sudo ./install.sh
./build.sh
PORT=7000 HOTSPOT_SEED=42 ./run.sh
```

Leave `run.sh` in the foreground. In another shell, from the repo root:

```bash
./target/release/tide-bot --port 7000 --seed 42 --transport udp --mode check \
  --terrain submissions/fantasy-mmo-pilotMike/terrain.txt
```

Stop when it prints `CONFORMANT` or `NOT CONFORMANT`. Port 7000 is correct on Linux. macOS AirPlay owns that port, so Mac runs use 7100 instead.

Do not start a ramp until this check passes. To compare with the Rust server, stop `run.sh` first, then from the repo root run one server at a time with the same seed and the same terrain file:

```bash
cargo build --release -p tide-server
HOTSPOT_SEED=42 ./target/release/tide-server --port 7000 --transport udp
```

```bash
./target/release/tide-bot --port 7000 --seed 42 --transport udp --mode check \
  --terrain submissions/fantasy-mmo-pilotMike/terrain.txt
```

A ramp on this laptop is a relative comparison only. It does not predict the `c6in.2xlarge` score.

## Work lanes

| Lane | Doc | Starts when |
|---|---|---|
| Server: measure, then one boss | [docs/phase-2.md](docs/phase-2.md) | Now. ADR-011–016 in [Plan.md](Plan.md) |
| Terrain/spawn/boss anchors/presents/final battle | [docs/terrain-world-plan.md](docs/terrain-world-plan.md) | ADR-017 open-pads map is scoring `terrain.txt` (`free 3` / `hotspot 2`, 441 hotspot cells, 140,875 legal spawn cells), legal-spawn mask/525-unit reject active; published-binary ramps scored 15,000 (10k start, cap) and **18,000** (14k start; 19,000 FAIL, half 18,500 FAIL; tie-break 49,808 B/player/s). Layered valley (`free 7` / `hotspot 4`) is a fixture. ADR-015 boss anchors, ADR-014 client presents, and ADR-018 defeat-driven final battle (HP-0 hold, distinct pieces, 3-piece Santa summon at the market anchor, Santa→Krampus on defeat, Krampus reset, reliable `0xA3` STORY) landed 2026-12-20; next is measure freeze conformance/ramp checks and the telemetry-on cliff around 18–19k (`PerformancePlan.md`) |
| Game catalog | [ChristmasGame/content.md](ChristmasGame/content.md) | Catalog rows are live: Grubnas the Goblin King, Arakokra, Medusa, The Tannenbaum, Santa/Krampus, with ADR-018 defeat-driven pieces and summon ladder. No extra NPCs until a score is locked |
| Canvas client | [docs/client.md](docs/client.md) | Boss/period floor/HUD/pieces draw from reliable STORY at fixed period anchors; hotspot ring is the falling-present shower with tab-local count and client `USE`/`CAST` gating; wizard beats on trophy defeats |
