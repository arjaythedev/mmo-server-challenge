# Starfall Meadow

A night meadow full of lantern spirits. Somewhere a **Starfall** is coming
down: a shower of falling stars that drifts to a new place every minute.
Carry your lantern there and catch stars with everyone else.

- **Catch** (`Space`, once a second): the sky decides what you get: Stardust,
  Spark, Shard, Comet, Nova or, one time in a thousand, a **Supernova**.
  Everything you catch adds to your **Starlight**, which ranks you on the
  board. The top five wear a crown; anyone who has caught a Supernova keeps a halo.
- **Glow** is what you spend. Every catch gives Glow too, **double inside the
  Starfall**, so it pays to follow the crowd when the stars move.
- **Lantern styles** (`B`): eight lights from Ember to Aurora, unlocked with Glow.
- **Talk**: `Enter` to chat with lanterns near you, `1`–`8` for emotes.
- Your lantern lights 150 units around you. That is exactly what the server
  lets you see, so the darkness *is* the area of interest.

Move with `WASD` / arrows, or hold the mouse (or a finger) to drift toward it.
The wheel zooms.

## Running it

| Script | What it does |
| --- | --- |
| `install.sh` | (root) installs the Rust toolchain into `/usr/local` |
| `setup.sh` | (root, optional) raises `rmem_max` / `wmem_max` so the server's 64 MB socket buffers are honored |
| `build.sh` | `cargo build --release --locked`, tuned for the CPU it runs on |
| `run.sh` | starts the server in the foreground on UDP `PORT..PORT+15` (default 7000), hotspot from `HOTSPOT_SEED` |

The map is open: one layer, nothing blocked, no `terrain.txt`. Every lantern
can go everywhere; the grass, flowers, glowing mushrooms and fireflies are
drawn by the client from a hash of world position and never cross the wire.

The browser client is plain HTML, CSS and JS in `web/`, with no build step. Behind the bridge:

```bash
TIDE_SERVER=127.0.0.1:7100 ./target/release/tide-bridge --listen 127.0.0.1:8090 --web submissions/starfall-stohirov/web
```

Server flags (all optional): `--workers N` fan-out threads (default: every
CPU), `--rx N` receive threads (2), `--keep R` leave radius 150–155 (150),
`--pin` pins workers to CPUs, `--quiet`.

## Protocol extensions

Core frames are exactly docs/CORE.md. On top, all little-endian, `str` is `u8 len` + UTF-8:

| Dir | Op | Name | Payload |
| --- | --- | --- | --- |
| C→S | `0xA1` | CHAT | `str text` (1–100 bytes, one per 1.5 s) |
| C→S | `0xA2` | EMOTE | `u8 kind` (0–7, one per 0.5 s) |
| C→S | `0xA3` | STYLE | `u8 style` (one you've unlocked) |
| C→S | `0xA4` | UNLOCK | `u8 style` (spends Glow, then lights it) |
| S→C | `0xA1` | CHAT | `u32 id, str text` to everyone within 150 of the speaker |
| S→C | `0xA2` | EMOTE | `u32 id, u8 kind` to everyone within 150 |
| S→C | `0xA3` | WALLET | `u64 glow, u8 unlocked mask, u8 style, u8 last catch doubled` |
| S→C | `0xA4` | FEED | `u8 outcome, u32 id, str name` (a Supernova at most every 2 s, a Nova every 6 s) |
| S→C | `0xA5` | BOARD | `u32 online, u8 n, n × (u32 id, u64 starlight, str name)` every 10 s |

Game rejects use core `REJECT (0x88)`: 1 bad input, 2 too fast, 3 not enough Glow, 4 locked.

What other players need to know about you rides in the STATE `flags` byte the
core sends anyway: bits 0–2 lantern style, bits 3–5 a catch flash (outcome + 1,
for 16 ticks), bit 6 crown, bit 7 halo. So the game adds no per-player bytes
to the hot path: a bot that never chats costs exactly the core.

## How the server is built

Rust, one dependency (`libc`), about 2,300 lines in `src/`:

| File | Job |
| --- | --- |
| `core.rs` | the rules: movement, odds, hotspot path (tested against `data/core.json`) |
| `net.rs` | UDP: 16 sockets, receive threads, cookie handshake, reliable ordering, flood limits |
| `tx.rs` | datagram packing and sending (`sendmmsg` + UDP GSO on Linux) |
| `fan.rs` | the spatial grid, visibility, and building each player's tick |
| `pool.rs` | a spin-then-park thread pool for the per-tick fan-out |
| `world.rs` | the tick: input, simulation, grid, fan-out, timeouts |
| `game.rs` | Starfall Meadow on top of the core |

The ideas that matter for the player count:

- **The tick thread never touches a socket.** Receive threads (`epoll` +
  `recvmmsg`) own the address map, the handshake, reliable ordering and
  flood control, and hand the tick thread a flat list of events. The tick
  thread swaps the list in at the start of the tick.
- **Everything hot is a flat array.** Positions, ids, flags and pre-encoded
  13-byte STATE records live in slot-indexed arrays. The grid (25-unit cells)
  is rebuilt each tick by counting sort into contiguous position and record
  arrays, so a range query is a few row slices.
- **Each record goes out only as often as the rules demand.** A player whose
  `id % 4` matches the tick's phase is due for far viewers; everyone within 50
  goes out every tick. Each viewer keeps its visible set split by phase and
  does a full recompute only every 4th tick (staggered across viewers). On
  the other ticks it scans the 50-unit ring and walks the quarter of its set
  that's due. Far records go out exactly every 4th tick and never more,
  which is the floor the rules allow.
- **Fan-out in parallel, sending in bulk.** Workers claim viewers in chunks
  (sorted by socket) and pack each viewer's whole tick into one buffer. They
  send whole runs with `sendmmsg`, where each message carries all of a
  viewer's datagrams as UDP GSO segments, so a tick costs a few hundred
  syscalls rather than one per datagram. If GSO isn't available, it falls back to plain datagrams.
- **Reliable traffic is per-client and bounded.** Pending frames are packed
  into ≤1,300-byte messages, resent after 6 ticks unacked, with a per-tick
  resend budget. A client more than 512 KB behind is dropped rather than
  allowed to grow memory.

On an 18-vCPU Linux VM (server pinned to 8 CPUs, bots on the rest, loopback),
the bots' 5-minute-hold checks all pass at 12,000 players, with the
fan-out averaging 10–12 ms of the 50 ms tick. At 18,000 the server still
keeps every tick (fan-out ≤ 23 ms, zero late ticks, zero kernel drops on its
side), but the same box can't also run that many bots. On the real
c6in.2xlarge I expect the NIC to be the wall: when the swarmers converge on
the hotspot, the bytes the rules require grow roughly with the square of the
crowd, about 2.6 GB/s at 18,000 players.
