# Sonar

A submarine MMO in total darkness. Pinging reveals everything nearby for a moment, and tells everyone it reaches
where you are. Hide, hunt, or be hunted. You never know what else might be lurking out there...

> [!TIP]
> Play against Sonar's own AI subs instead of the load-test bots. See [Run It](#run-it).

![A ping reveals the subs hiding in the dark, and the hunt begins](media/ping.gif)

## Inspiration

I've always had an itch to build a game like this so this challenge was a great opportunity! This game heavily
borrows from some of my personal favorite games namely the ones below and I highly recommend them to anyone
interested!

- **[Diep.io](https://diep.io)** for the combat: simple controls, readable fights, and a build that grows with every
  level.
- **[Barotrauma](https://barotraumagame.com)** for the atmosphere: a cramped sub, a hostile dark ocean, and sonar as
  your only window on it.
- **[Subnautica](https://store.steampowered.com/app/264710/Subnautica/)** for the dread that something much bigger
  is out there in the dark.

## The Game

- **Ping or stay hidden.** Echoes show subs and rocks for a moment, and tell everyone else where you are.
- **Silent torpedoes.** Shots make no light; others only hear the direction they came from. Lead your target.
- **Level up.** Kills earn XP up to level 30. Each level gives a point to spend on Hull, Repair, Damage, Ping Range,
  Ping Recharge, Hearing or Stealth.
- **Four classes.** At level 5 pick a class, each with its own Q and E. Specialize at level 12.
- **Death is a phase-out.** You're a phantom for 8 seconds, untouchable and unheard, then you rematerialize where you
  are, back at level 1.
- **Never an empty ocean.** Thirty AI subs play the same game by the same rules, and step aside as real players join.

![The four classes and their abilities](media/classes.svg)

## How To Play

| Input           | Action                         |
| --------------- | ------------------------------ |
| **W A S D**     | Move                           |
| **Mouse**       | Aim                            |
| **Left Click**  | Fire silent torpedoes          |
| **Right Click** | Ping                           |
| **Q · E**       | Class abilities (from level 5) |
| **H**           | How to play                    |

## AI Subs

The AI subs are full players, not load bots. Each one only knows what a player in its seat could know: its own pings,
echoes, the sounds it hears and its floodlight. From that they hunt, lead their shots, dodge torpedoes, retreat to
repair, level up, pick classes and use their abilities. Each has its own temperament and aim, and they spread out over
the map instead of clumping.

## Language And Stack

The server is Rust in one process (`mio`, `rayon`, `libc`, `serde`). The client is TypeScript and Canvas 2D. It talks
to the server through the challenge's WebSocket bridge, using the core frames plus Sonar's own `0xA0`–`0xFF` messages.
The client build is committed in `web/`, so `build.sh` only builds the server.

| Path              | What's there                                                 |
| ----------------- | ------------------------------------------------------------ |
| `crates/server/`  | The game server: tick loop, simulation, AI subs, UDP         |
| `crates/common/`  | Wire format and tuning shared by the server and tools        |
| `data/sonar.json` | Every gameplay number (speeds, damage, XP, timings)          |
| `web/`            | The built client the bridge serves                           |
| `setup.sh`        | Optional host tuning: socket buffers, NAPI budget, NIC rings |

## Server Optimizations

![400 of the challenge's load-test bots in one arena](media/crowd.gif)

- **Allocation-free 20 Hz tick.** Input, simulation, grid rebuild, then fan-out, with every buffer reused.
- **Grid visibility.** Cells entirely within 150 units are taken whole, and only edge cells are distance-tested, with
  SIMD. Who-sees-whom is rebuilt every 16th tick, with a margin nobody can close in between.
- **Parallel fan-out.** Rayon workers build updates in grid order, so neighbours share cache.
- **Only the required sends.** Players within 50 units get every tick. Farther ones get the 5 Hz minimum, staggered
  across ticks.
- **Batched UDP.** One GSO message per client per tick, sent by `sendmmsg` sender threads. Receive threads read
  with `recvmmsg`.
- **Tuned build and kernel.** Fat LTO, `target-cpu=native` and malloc on huge pages. `setup.sh` raises socket
  buffers and NIC rings.
- **A map that spreads the load.** The hotspot rotates between nine arenas 3,000 units apart, and players spawn
  anywhere.
- **Telemetry.** Every 5 seconds the server log records tick-time percentiles, the NIC's bandwidth and drop
  counters, and kernel UDP and CPU load, so a run shows what limited it.

## Run It

From the challenge repo root, build and start the server. It fills the ocean with 30 AI subs on its own:

```bash
(cd submissions/sonar-bambieven && ./build.sh && ./run.sh)
```

Then, in a second terminal, start the bridge and open <http://127.0.0.1:8090>:

```bash
cargo build --release -p tide-bridge && TIDE_SERVER=127.0.0.1:7000 ./target/release/tide-bridge --listen 127.0.0.1:8090 --web submissions/sonar-bambieven/web --data submissions/sonar-bambieven/data
```

To play against Sonar's AI, don't start the challenge's `tide-bot` load bots: each one that joins retires an AI sub.
For a busier ocean, set the number of AI subs when starting the server:

```bash
(cd submissions/sonar-bambieven && SONAR_AI=100 ./run.sh)
```

`SONAR_AI=0` starts an empty ocean.
