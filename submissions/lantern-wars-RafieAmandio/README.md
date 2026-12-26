# Lantern Wars

Catch spirits in the dark, carry them home through the Hollows, bank them at a brazier, and light your team's beacons before dawn.

![Catch, carry, run, bank](docs/shots/play.gif)

| The crowd at the Great Spirit | A Hollow on your tail | A beacon lights |
|---|---|---|
| ![Crowd](docs/shots/crowd.png) | ![Chase](docs/shots/chase.png) | ![Beacon](docs/shots/beacon.png) |

## The game

- Three teams (Amber, Jade, Violet) share one night-time valley: nine festival squares joined by lantern-lit roads, with villages, ruins, graveyards, woods and lakes between them. Your lantern lights about 150 units; everything past that is fog.
- **Catch:** hold Space near a wisp and release on its beat. Perfect timing scores x2, and a streak of perfects scores up to x3. Rarer spirits are worth more (1 to 50).
- **Carry:** caught spirits orbit you but don't score yet. The more you carry, the brighter you glow.
- **Bank:** walk into a brazier (one about every 400 units, and one in the middle of every festival square) or one of your team's beacons. Only banked points count.
- **Hollows:** 72 shadows patrol the dark, and 8 hunters circle the Great Spirit. A Hollow that sees a lit lantern chases it. Touching one drops everything you carry, and anyone can pick up the dropped spirits.
- **The Great Spirit** sits at the hotspot, always in one of the nine squares: Old Bell Square, Lantern Market, Gravesong Yard, Crooked Tree Court, Spirit Crown, Ember Chapel, Three Wells, Archway Fair or Mothlight Stones. Banked points fill its bar. When the bar fills, the top team lights a beacon there. The team with the most beacons at dawn (every 30 minutes) wins the night. Ten seconds before the hotspot jumps, a lantern trail shows where it goes next. The first team to reach the new spot gets First Light: its next 10 catches score x2.

- **The Lost:** players who haven't acted yet sleepwalk with dim lanterns. Walk close and one follows your light. Bring it to a brazier for 5 points.
- **The night has three acts:** quiet dusk, then the witching hour (catches score x2), then the chorus just before dawn, when everyone gathers to sing the Great Spirit down.

## How to play

Open the client, type a name and press Enter. A short tutorial covers the first catch and the first bank.

| Key | Action |
|---|---|
| WASD | Walk |
| Space (hold, release) | Catch on the beat |
| J (hold) | Hush: dims your lantern so Hollows lose you, but carried spirits slowly fade |
| K | Flare: burns 3 carried spirits, stuns nearby Hollows, and breaks nearby rivals' streaks |
| U | Pass everything you carry to a teammate within 50 units |
| H | Ping your team (double tap for "help") |
| I | Map and leaderboard |

## Running it

```bash
sudo ./install.sh   # once, installs Rust
./build.sh
HOTSPOT_SEED=1 PORT=7000 ./run.sh
```

The server binds UDP `PORT..PORT+15`. The browser client is in `web/` and is served by the challenge bridge. It plays against this server, with keys or by touch on a phone; `?mock=1` runs the game rules in the browser instead, on any server that speaks the core protocol.

## The map, and why it looks like this

The map is shaped to steer the crowd, and we'd rather say so than have you find it.

- The hotspot may land only on nine plots of 100 x 100 units, centred on x and y = 1,500, 4,500 and 7,500. `terrain.txt` does this with the challenge's own header (`free 3`, `hotspot 2`) and value `3` on those cells.
- The plots are 3,000 units apart, exactly one hotspot jump. So each minute the crowd runs straight along x or y to a neighbouring square.
- Nothing is blocked within 450 units of those lines, because obstacles beside a moving crowd make it zigzag, and that costs bandwidth. Villages, woods and water sit in the blocks between the lanes. About 3% of the map is blocked.
- **What it buys:** on our own load rig, 22% fewer bytes per player and a 48% lower peak after a move, compared with our previous map of 256 small plazas. These are local paired tests, not official results.
- **What it costs:** the hotspot visits nine places instead of anywhere. The game leans into that, so each square has its own name, look and mark on the map.

`node web/gen-terrain.mjs` writes `terrain.txt` from the same function the client draws. `node web/plaza-check.mjs` checks these rules.

## Stack

- **Server:** Rust (`server/`), with std, `mio` and `libc`. No async runtime.
- **Client:** plain JavaScript on a canvas (`web/`). The sprites were made with an AI image generator, then cut, cleaned up and animated by our own scripts.
- **Wire spec:** core protocol plus the extension messages in [`docs/EXTENSIONS.md`](docs/EXTENSIONS.md).

## Server architecture

- **Coordinator thread:** owns all game state and runs the 20 Hz tick. It moves players, builds a counting-sort visibility grid, and runs the game rules. Each tick it publishes an immutable snapshot that already holds every player's 13-byte STATE record, encoded once.
- **Network workers:** one per vCPU, 8 on the official box. Each owns 2 of the 16 UDP sockets and does the per-player fan-out from the snapshot, copying whole runs of records from the grid.
- **Game layer:** stays off the per-tick path.
  - Hollows follow seeded paths, so they cost zero packets. Only a chase sends a short HUNT message, and only to players within 400 units.
  - Team, hush, carried count and streak ride the STATE flags byte.
  - Everything else goes to one player or a small area on the reliable lane. Nothing is broadcast to the crowd per catch.

## Server optimizations

Each change was measured on a local load rig, scoring base and candidate in alternating holds. We also tried and dropped dedicated sender threads, work stealing, spreading out spawns and leave hysteresis: none of them helped on our rig.

- **Zero allocations per tick:** snapshots are pooled and refilled.
- **USE answered on arrival:** the worker that owns the session replies at once, in its own reliable-only datagram between ticks. Late USE replies dropped to zero.
- **sendmmsg with UDP GSO:** many datagrams per system call.
- **Paced fan-out:** each tick's bytes leave evenly over 40 ms in 1 ms, byte-sized steps instead of one burst. This cut the 1 ms send peak about 3x, which matters on cloud NICs that police microbursts.
- **One worker per vCPU:** the default. On our own rig, where the bots share the machine, half as many did better, so `LW_WORKERS` overrides it.
- **Per-viewer survey every 4th tick:** each viewer works out who it sees once every 4 ticks, staggered by join tick. On the other ticks it gets only players within 50 units, and newcomers there at once. This cut server CPU 17% at 17k.
- **Cell-by-cell surveys:** each survey is compared with the last one by grid cell. Cells in view both times are copied whole, and cells out of view both times are skipped.
- **Built for the box it runs on:** build.sh compiles with `target-cpu=native`, since the build runs on the scoring box itself.
