# Four Winds

Four ninja clans fight over a moving Moon Shrine on one shared island. You have a minute to reach the ring, drive out rival ninjas and help your clan claim the region. Between bells, defend your village from an oni, take an elder's quest or try for a record at one of five dojos.

![The eight crescent markers form a ring around the Hidden Village](web/src/features/map/chart.png)

## Your first minute

1. Enter a name and choose a clan. Open the map with **M**. The pulsing marker shows the active shrine. The other crescents mark possible destinations.
2. Follow the gold arrow and stand inside the ring. Your clan scores for every standing member in the ring every half second. Time in the ring counts, even if a rival pushes you out before the bell.
3. Aim with the pointer. Hold **Space** to throw shuriken, cast **Q** for your clan's jutsu and use **E** to escape in smoke. Press **F** on a shrine platform to climb or descend.
4. Be in the ring when the bell sounds to collect a reward. A win earns 100 ryo, a scroll and five merit. Other standing participants get 20 ryo. Follow the next arrow or spend your winnings in a village.

### Controls

| Action | Default input |
| --- | --- |
| Walk | WASD or arrow keys |
| Throw, clan jutsu, second jutsu | Left click or Space, right click or Q, R |
| Smoke bomb, tools, food | E, 1–4, 5–8 |
| Interact, pull a fortune | F, T |
| Pouch, wardrobe, quests | I or B, C, J |
| Map, clan standings | M, K or Tab |
| Chat, emotes, rally | Enter, G, X |
| Zoom, guide, menu | + or −, F1, Esc |

On touchscreens, drag with your left thumb to walk. Tap the world to aim, hold the red button to throw and pinch to zoom. The action bar holds your tools and food. The in-game guide reflects your key bindings.

### Around the island

| Dojo | Game | How to play |
| --- | --- | --- |
| Hidden Village | Shuriken Master | Aim and throw at moving targets. |
| Leaf | Bamboo Slash | Swipe through bamboo and avoid bombs. |
| Storm | Thunder Drums | Strike the two lanes to the beat with F and J or the arrow keys. |
| Tide | Koi Rush | Tap a lane or use the arrow keys to collect pearls and dodge rocks. |
| Ember | Ember Leap | Tap or press Space to jump. Jump again in midair to clear taller obstacles. |

Start and finish ranked rounds at the corresponding dojo. The server replays the inputs before it accepts a score. Use a trophy board or the menu to see the daily, weekly and all-time standings. Daily and weekly challenges award ryo automatically.

See the [player guide](docs/NINJA-DESIGN.md) for clan matchups, scrolls, raids, duels and account recovery.

## Run locally

The submission contains a Rust UDP server and a TypeScript client compiled to browser modules. The challenge's WebSocket bridge serves the client and relays messages. Run commands from the submission folder. The examples use the bridge and bot from the surrounding challenge checkout.

On a clean Ubuntu 24.04 machine, the challenge runs `install.sh` once as root. It installs Node.js 22.24.0 for the build and Rust 1.100.1 if Cargo is absent. If you already have Rust, use the matching toolchain for the bundled LLVM profile. After the challenge applies its Linux tuning, the optional root script `setup.sh` raises the receive and send buffer limits to at least 32 MiB. Run the build and server as a normal user.

On other systems, use Node.js 22.24.0 with npm and Rust 1.100.1. Build the browser client, server and two challenge tools once. The build installs the locked client dependencies with `npm ci` and generates `web/js/` from TypeScript. Keep the generated directory alongside `web/src/` when serving the game.

```sh
./build.sh
(cd ../.. && cargo build --release --locked -p tide-bridge -p tide-bot)
```

Start the game server in one terminal. It listens on UDP ports 7100 through 7115. The default challenge launch keeps profiles in memory. Set `FOURWINDS_SAVE_DIR` to an absolute path outside the web root before launch to keep progress across restarts.

```sh
PORT=7100 HOTSPOT_SEED=42 ./run.sh
```

In another terminal, from the same submission folder, start the bridge and open [the game](http://127.0.0.1:8090/).

```sh
TIDE_SERVER=127.0.0.1:7100 ../../target/release/tide-bridge \
  --listen 127.0.0.1:8090 --web web --data data
```

### Verify a checkout

For conformance, start a fresh server with the same port and seed as above. Keep browser players disconnected and run the bot from the submission folder.

```sh
../../target/release/tide-bot --mode check --transport udp \
  --port 7100 --seed 42 --terrain terrain.txt
```

Node.js is needed for development and the initial build. The built client runs in the browser without Node.js. The Rust test suite also uses Node for the shared simulation parity check.

```sh
npm ci
npm run check
npm test
npm run client
cargo test --locked
cargo run --release --locked --manifest-path tools/ninja/validate/Cargo.toml
```

## How the server handles crowds

Everything below is in the checked-in source and runs the same for bots and humans.

**Threading and the tick**

- One worker thread per CPU, each owning its connections and a share of the 16 UDP ports. Workers are pinned to their CPU on Linux (`main.rs`, `clock.rs`).
- Workers publish positions to one shared spatial index, so every player sees the same world regardless of worker or port. There are no shards or instances.
- The 20 Hz tick waits with a sleep followed by a short spin, which avoids sleep overshoot (`clock.rs`).

**Visibility and packet building**

- Players within 50 units are updated every tick. Players out to the visibility edge are updated every fourth tick (`view.rs`).
- On CPUs with AVX-512, candidate distance filtering runs 16 at a time and record copying uses 64-byte moves. Both are chosen by runtime detection (`view.rs`, `packer.rs`).
- Each player's INFO frame is encoded once at join and reused whenever that player enters another view (`pack.rs`).
- The packer groups visible records into runs and reserves room for the tick acknowledgement. Segments are 1,395 bytes, which fits a DATA header, a STATE header and 105 records with no padding (`packer.rs`, `net.rs`).
- Profile saves and dojo replay checks run outside the simulation loop (`saves.rs`, `arcade/`).

**Network I/O** (normal kernel sockets only, `net.rs`)

- `recvmmsg` for receiving, and `sendmmsg` with UDP GSO (`UDP_SEGMENT`) for sending, so each client's datagrams leave as one message.
- 32 MiB send and receive buffers per socket, backed by `setup.sh` raising `net.core.rmem_max` and `wmem_max`.
- The DF bit is set on every socket, since our datagrams always fit the MTU.
- Each worker's sockets are steered onto the NIC transmit queue whose interrupt runs on that worker's CPU, so workers do not contend for each other's queue locks. At startup the server reads `/proc/interrupts` and the per-queue counters, and sends a few tiny probe datagrams to the reserved address 192.0.2.1 to see which queue a socket uses. No client traffic is involved, and it falls back to the kernel's choice if the counters are missing.

**Build**

- Fat LTO, one codegen unit, `panic = abort` and `-C target-cpu=native` (`Cargo.toml`, `build.sh`).
- Profile-guided optimization, described below.

**Game design that affects load**

- Eight shrine sites have broad, walkable approaches. Spawns follow a Halton sequence that leaves the gathering areas and their connecting routes clear. Water and lava still reward exploration away from the route.

## Profile-guided optimization

`build.sh` first compiles the server from source for the host CPU. It then uses [the LLVM profile](pgo/mmo-server.profdata) to guide a second compilation. The profile contains execution counts from a December 23, 2026 training run on an AWS c6in.2xlarge with eight perimeter shrines, cached INFO frames and 1,395-byte segments. The instrumented server warmed up from 22,000 bots and trained at 24,000 for five minutes. The training run missed the hold thresholds. The optimized server needs a separate benchmark to establish its capacity. Both builds use the checked-in Rust source and the same locked dependencies.

The profile is compiler input. It contains no executable server. The installer pins Rust 1.100.1 to match the recording toolchain. The build uses the profile checksum in the compiler flags so Cargo rebuilds when the profile changes.

On a fresh checkout, `run.sh` selects `target/pgo/release/mmo-server` when available. If the profile is absent or the second compilation fails, it runs `target/release/mmo-server`. Both executables use the same map and gameplay rules.

[Architecture and development](docs/ARCHITECTURE.md) · [Wire protocol and persistence](docs/FOUR-WINDS-PROTOCOL.md) · [Local regression tools](docs/LOCAL-BENCH.md) · [Art and audio credits](art/LICENCES.md)
