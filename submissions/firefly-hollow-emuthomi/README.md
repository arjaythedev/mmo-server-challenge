# Firefly Hollow

A night meadow that everyone shares. You carry a lantern and a net. Fireflies drift everywhere,
but they gather in **the Swarm** (the core's hotspot), which moves on every minute. Follow it on
the map, swing your net, and fill the brightest jar in the Hollow.

- **Six kinds of firefly**, from a common Spark (1 glow) through Amber, Bluebell, Violet and
  Golden to the **Moon Moth** (10,000 glow, one swing in a thousand). A swing is the core's
  `USE`, so the odds are exactly `data/core.json`'s and the server rolls them. Your jar's glow
  is the `USE` balance.
- **Your lantern shows your best catch.** Everyone near you sees its colour, and sees your net
  swing.
- **Sightings.** When someone within 400 units catches a Golden firefly or the Moon Moth, you
  see it happen.
- **Talk.** Press Enter to say something to everyone within earshot (150 units). It appears in
  the log and as a bubble over your head.
- **The board** shows the five brightest jars in the whole meadow and how many people are out
  tonight.

The server is written in [Vyto](https://github.com/vytolang/vyto), a systems language that
compiles to C99, with a 270-line C shim for the syscalls (`recvmmsg`, `sendmmsg` with UDP GSO)
and the copy loops. The client is one HTML file with no dependencies.

## Running it

```sh
sudo ./install.sh     # build-essential + git
./build.sh            # fetches vytoc at a pinned commit, builds bin/server (~30 s)
HOTSPOT_SEED=42 PORT=7000 ./run.sh
```

`WORKERS=n` sets the number of worker processes (default: one per CPU, at most 16).

To play locally, start the server on 7100 and the bridge from the repo root:

```sh
TIDE_SERVER=127.0.0.1:7100 ./target/release/tide-bridge --listen 127.0.0.1:8090 \
    --web submissions/firefly-hollow-emuthomi/web
```

Then open http://127.0.0.1:8090. Controls: **WASD** or arrow keys, or hold the mouse button to
walk towards the pointer; **Space** (or the NET button) swings; **Enter** talks. On a phone, the
thumb stick walks and the NET button swings.

## How the server works

One process keeps time and forks one worker per CPU (Vyto's `vyto/os/worker`). The workers share
nothing but one file in `/dev/shm`, mapped by all of them (`vyto/mmap`).

- **A worker owns its players outright.** The 16 UDP ports are dealt out between the workers,
  and a worker owns each session that arrives on its ports: the handshake, the reliable lane,
  movement, `USE` and `LAYER`. No locks anywhere.
- **The world is a snapshot of wire records.** After movement, each worker writes its players
  into the shared file as 13-byte STATE records, already in wire format, in a buffer chosen by
  tick parity. A STATE record is never encoded per viewer: fan-out copies them.
- **A two-step barrier per tick.** The parent tells every worker to step tick T. When all have
  answered, it tells them to fan out. A worker cannot step T+1 before its fan-out of T is done,
  and nobody fans out T+1 before everyone has stepped it, so two buffers are enough.
- **Visibility, with the legal minimum on the wire.** Each worker radix-sorts the whole
  snapshot into 50-unit cells (by column, then stably by row, so only players are touched,
  never empty cells). Every fourth tick (staggered by slot, so the work is even) is a viewer's
  heavy tick: everyone within 150 is sent, newcomers come into view (INFO first), and anyone past
  155 leaves. On the other three ticks only the ring within 50 is scanned and sent. Players
  between 150 and 155 stay in view but cost no bytes.
- **One GSO train per player per tick.** Reliable frames due go first, then STATE records fill
  each 1,400-byte segment, then TICK_END. A worker queues trains as it goes and hands them to
  the kernel with `sendmmsg` every 64 KB, so the buffer stays in cache.
- **Handshake cookies are stateless** (a keyed hash of address, nonce and a 10-second epoch), so
  a HELLO costs nothing until the client proves its address.
- **The game layer is shared the same way.** Each worker writes its tick's talk and sightings to
  a small region of the file, and every five seconds its five brightest jars. Each event becomes
  its frame once per worker, and every viewer in range gets a copy.

Movement is exact f32: Vyto's floats are f64, so the server rounds to f32 after every operation,
as the core asks. The open world has no terrain map, so `LAYER 0` is accepted and any other
layer gets `REJECT 16`.

## Extension messages

| Op | Direction | Payload |
|---|---|---|
| `0xA0` SAY | client → server | `str text` (at most 100 bytes, one line a second) |
| `0xA1` HEARD | server → client | `u32 id, str name, str text`, to everyone within 150 of the speaker |
| `0xA2` BOARD | server → client | `u32 online, u8 n, n × (u32 id, u64 glow, str name)`, every 5 s |
| `0xA3` SIGHTING | server → client | `u32 id, u8 outcome, f32 x, f32 y, str name`, a Golden or Moon Moth catch within 400 |

**Flags byte** (STATE and TICK_END): bits 0–2 are the best firefly caught (the lantern's
colour), and bit 3 is set for six ticks after a swing. Everything goes to every player alike,
bots included, from the same code.

## What has been measured

All of it is on a 4-core laptop (i7-8565U) over loopback, with the bots on the same machine.

- `tide-bot --mode check` reports CONFORMANT with 2, 4 and 8 workers, built by `build.sh` from a
  clean folder and started by `run.sh`. With 8 workers, tick jitter is p95 2 ms and p99 4 ms.
- A ramp with 4 workers passes every step up to 6,000 players. At 7,000 the step was void because
  the load generator, on the same 4 cores, fell behind. The server's own limit on that machine is
  unknown.
- About half of a worker's time goes to `sendmmsg`. Over loopback that includes delivering every
  datagram to the bots' sockets, so on a real NIC the share should be smaller.

`STATS=1` prints, every 100 ticks, each worker's step and fan-out time (CPU µs), the grid sort and
the send time, and how late the parent's ticks start.

## Map and spawns

No terrain file: the open world. The Swarm follows the seeded path unchanged, and players spawn
uniformly at random in 200..9800 on both axes.

## Files

| Path | What |
|---|---|
| `server.vt` | the server: parent, workers, transport, world, visibility, game |
| `udpio/udpio.vt`, `udpio/native/src/udpio.c` | the shim: batched UDP I/O, GSO, record copies, splitmix64 |
| `web/index.html` | the browser client |
