# The MMO Server Challenge

**Build any MMO you like, then see how many players its server can hold.**

As the title says, you can literally build any MMO you want (within the rules outlined below).

I will score your entry based on how many bots your server holds for 5 minutes, then the top 5 entries will be ranked by my community in a "fun" round.

Please don't build something mega-performant that isn't fun, that's not the spirit of this challenge. Make it fast, but make it fun!!

| Read this | For |
|---|---|
| [docs/CORE.md](docs/CORE.md) | **The rules.** The core contract, what the bots check, scoring, open decisions |
| [docs/PROTOCOL.md](docs/PROTOCOL.md) | The UDP transport (handshake, two lanes, datagram layout) and Tidepool's extension messages |
| [PRD.md](PRD.md) | The full challenge design and the reasoning behind it |

## Challenge Rules

- **The world:** one shared 10,000 × 10,000 map, 20 ticks a second. No shards or instances: players next to each other always see each other. Splitting the work across threads or processes on the one box is fine. Movement is exact (5 units a tick, no walls) so the bots can check every step.
- **Visibility:** everyone within 150 units, nobody beyond 155. Players within 50 update every tick; farther ones at least 5 times a second.
- **USE:** the generic server-decided action (a loot drop, a catch, a crit), rolled from the published odds in [data/core.json](data/core.json).
- **The hotspot:** a seeded point that jumps 3,000 units every minute. Bots crowd it, which is what makes this hard.
- **The wire format is fixed; how you send it is not.** Pack, batch, thread and tune however you like, short of kernel bypass.
- **Scoring:** ramp up 1,000 bots a minute until a step fails, then confirm with a 5-minute hold, stepping down 1,000 until one passes. Your score is the highest count that holds. I will probably need to do some custom tiebreaking here at some point, but this is the initial plan. 
- **The machine:** AWS `c6in.2xlarge` (8 vCPU, 16 GB), Ubuntu 24.04, normal kernel networking. Entries must be open source.
- **Prizes:** **Most Players** (the score) and **Best MMO** (voted in the fun round).

## What's in this repo

| Piece | Where |
|---|---|
| The core's numbers (world, hotspot, USE odds) | [data/core.json](data/core.json) |
| Shared code: core rules, protocol, UDP transport | [crates/common](crates/common/src) |
| **The bots:** load generator and referee | [crates/bot](crates/bot/src) |
| **Tidepool**, our reference entry (Rust server) | [crates/server](crates/server/src) |
| Tidepool's browser client | [web/](web) |
| WebSocket bridge, so browser clients can speak the core | [crates/bridge](crates/bridge/src) |
| Box tuning (fd limits, sysctl, network queues) | [ops/tune-linux.sh](ops/tune-linux.sh) |
| Submission scripts for an entry | [entry/](entry) |

### Tidepool, the reference entry

Tidepool is a top-down fishing MMO built on the core: USE is casting a line, the hotspot is a feeding frenzy, and the fishing, shop, boats and chat ride on extension messages (opcodes 0xA0–0xFF, which the bots ignore). It's here to prove the core can carry a real game, and to set the baseline. **You're welcome to fork it** and build your game on top, or start from scratch.

**Tidepool's score: 13,000 players.** Its 5-minute hold passed with tick jitter of 31 ms (p95) and 35 ms (p99), and 100% of 62.9 million visibility checks. 14,000 and 15,000 pass the ramp but fail the hold. There's plenty of room to beat it, with better server code and with game design choices (spawn points, for one, are each game's call).

## Play Tidepool locally

```bash
./scripts/dev.sh
```

Then open http://127.0.0.1:8090. This builds everything and starts the server on ports 7100–7115 (macOS uses 7000 for AirPlay), the bridge on 8090, and 150 background bots. `BOTS=0 ./scripts/dev.sh` runs it without bots.

**Controls:** WASD to walk and steer · point at the water and click (or press Space) to cast · Space or click to hook, then hold to reel · T to USE · walk up to any fish house to sell, buy boats and open boxes · Enter to chat · mouse wheel to zoom. On phones: thumb stick to move, tap the water to cast, tap to hook, hold to reel.

## Check your server conforms

Before renting AWS, check that your server speaks the core correctly. Start your server with a `HOTSPOT_SEED`, then:

```bash
./target/release/tide-bot --port 7100 --seed 42 --transport udp --mode check
```

It runs 200 bots for 2 minutes on your own machine and prints every core check with PASS, FAIL or NOT RUN (a check your server never gave the bots a chance to make, which also fails). It ends with CONFORMANT or NOT CONFORMANT, and exits 0 or 1, so it works in CI too. `--count` and `--secs` change the size and length.

## Run the benchmark

```bash
cargo build --release
HOTSPOT_SEED=42 ./target/release/tide-server --port 7100 --transport udp
```

```bash
./target/release/tide-bot --port 7100 --seed 42 --transport udp --mode ramp --start 1000 --step 1000 --step-secs 60 --out results/ramp.json
```

- `--seed` must match the server's `HOTSPOT_SEED`, since the bots check the hotspot's position. Official runs draw a fresh one.
- **`--mode ramp`** adds `--step` bots every `--step-secs`. A step passes if every check holds during its last `--window` seconds (default 45). At the first failing step it drops `--half` bots (default 500), judges once more, and prints the best count.
- **`--mode hold --count N --secs 300`** is the 5-minute confirmation. It ramps up to N at the ramp's pace first, so it sees the same crowd the ramp did. `--warmup instant` connects everyone at once instead (much harsher).
- **Void steps:** if the bot's own loop falls behind, the step is VOID (the load generator's fault) and gets rerun. The exception: a server sending more than 100 KB or 100 datagrams per player per second overloaded it on purpose or not, and the step fails.
- **Exit codes:** 0 valid run, 2 invalid (odds or protocol), 3 void.
- **One bot process per run,** because bots only cross-check bots in the same process. Give the load generator a machine at least as big as the server, in the same network.
- **Tests:** `cargo test --release`.

## What the bots check

They play the core (40% wander, 40% chase the hotspot, 20% stand and USE), know every bot's true position and inputs, and check:

- **Timing:** tick jitter (p95 under 50 ms, p99 under 100 ms), input-to-response latency, missed ticks, dropped players.
- **Movement:** every reported position is exactly where the inputs say.
- **Visibility:** near players every tick, far players at least every 4th tick, nobody beyond 155 units, positions exact.
- **USE:** answered within 2 ticks, too-early ones rejected, balances exact, odds within 5σ over the run.
- **The hotspot:** at the seeded position.
- **The transport:** valid frames, datagrams ≤ 1,400 bytes.
- **Rule-breaking:** every few minutes each bot deliberately breaks a rule, and the server must reject it.

## Official box setup

```bash
sudo ./ops/tune-linux.sh
```

Run it on the server and on the load generator. It raises the file-descriptor limit to 1,000,000, deepens the network queues and UDP buffers, and turns on packet steering only when the network card has fewer queues than cores.
