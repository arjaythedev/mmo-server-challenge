# Starfall Arena — Kamkmgamer

A competitive open-world arena game built on the challenge protocol. Instead of ships and fish, players are storm runners chasing a migrating **starstorm** across the open 10,000 × 10,000 map.

## Game

- Stand inside the starstorm to charge with **shards**. Shards are currency; lifetime charge is score.
- **Pulse** nearby runners to steal part of their carried shards.
- Spend shards on four upgrade tracks (maximum level 5):
  1. **Capacitor** — more storm charge per second
  2. **Pulse array** — wider pulse radius
  3. **Shield** — reduces stolen shards
  4. **Magnet** — bonus harvest from the core USE action
- Rare core USE rolls pay a 5× bonus when Magnet is upgraded.
- A density minimap, top-eight leaderboard, personal upgrade state, pulse feedback, and chat are implemented as clean extension messages. Core movement, visibility, USE, layers, hotspot timing, frame format, and datagram limits are unchanged.

### Controls

`WASD` move · `T` USE/harvest · `Space` or click pulse · `1–4` buy upgrades · `Enter` chat

## Running

The game intentionally ships **no terrain file**, so the official harness uses the open world.

```bash
./install.sh   # once, as root, on a clean machine
./setup.sh     # optional extra UDP/sysctl headroom, as root
./build.sh
PORT=7000 ./run.sh
```

`run.sh` executes the release server in the foreground on UDP ports `PORT..PORT+15` at 20 ticks/s.

For a local browser client, run the included bridge in a second terminal and open <http://127.0.0.1:8080>:

```bash
TIDE_SERVER=127.0.0.1:7000 ./target/release/tide-bridge --listen 127.0.0.1:8080 --web web --data data
```

The included client is static files in `web/`; the bridge serves it at `/` and carries the binary frame stream over `/ws`.

## Architecture and performance work

The server is a single deterministic game loop with flat player arrays. Sixteen nonblocking UDP sockets distribute handshake/input load; fan-out is parallelized across worker threads.

Protocol and core implementation:

- Exact 5 units/tick clamped movement and exact USE balances/cooldown/rejects
- Reliable ordered lanes for joins/leaves, INFO, rejects, results, announcements, and extension state
- Unreliable position snapshots with reliable/unreliable sequence verification
- Open-map layer handling without a terrain grid

Optimizations beyond the reference design:

- Counting-sort spatial index over 25-unit cells instead of parallel key sorting
- Near-ring scan every tick plus staggered far-ring scans: each viewer performs only one quarter of the expensive outer AOI scan per tick while preserving the required cadence
- Persistent visibility lists with generation-tagged `(slot,id)` entries and per-viewer bitsets, eliminating linear membership scans and duplicate re-join traffic
- STATE records are pre-serialized once per tick into a shared flat array and copied directly into packet segments, removing the intermediate visibility-buffer serialization/copy for the bulk of traffic
- Reused `sendmmsg`/`mmsghdr`/iovec scratch memory per worker or sender thread
- Batched `recvmmsg` input on Linux, reducing one syscall per datagram to batches of up to 64
- Optional sender threads and UDP segmentation/GSO packing retained for high outbound bursts
- Buffers are pooled and reused instead of allocating per player/tick
- Leaderboard plus density minimap broadcast only every five seconds

## Validation performed locally

The official bot harness (`tide-bot`) passed every core conformance check at 200 players:

- all connected players, exact movement, positions, layer behavior, terrain expectation, hotspot position/announcements, visibility cadence/range, USE timing/balances/rejects/odds, input latency, valid frames, and datagram-size checks
- a 1,000-player local hold also passed the harness's live correctness checks with zero late ticks

Local hardware is a 14-vCPU KVM VM rather than the official AWS instance, so capacity measurements are indicative rather than a claimed official score.

## Layout

- `crates/server` — game simulation, fan-out, UDP/TCP networking
- `crates/common` — exact core rules, protocol constants/helpers, hotspot math
- `crates/bridge` — local WebSocket/static-file bridge
- `web/` — playable canvas client
- `data/core.json` — required core probabilities/payouts
