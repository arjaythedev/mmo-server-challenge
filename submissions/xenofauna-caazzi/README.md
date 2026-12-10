# Xenofauna

A cooperative alien-exploration MMO for the
[MMO Server Challenge](https://github.com/arjaythedev/mmo-server-challenge).

Astronauts land in a bioluminescent impact basin, scan three reactive species,
fill a shared codex, follow a migrating aurora, and cooperate to charge a beacon
for first contact.

## Status

Feature complete for v1 and conformant. The Go server passes the official
200-bot check locally: every row PASS (`CONFORMANT`), with 100% tick slots,
jitter p95 13 ms / p99 20 ms, 0 of 481,278 movement errors, 0 of 3,682 USE
errors, 0 protocol violations and 100% visibility across 572,321 checks. That
run is on a 2-core laptop, so the official benchmark box has not been
measured.

The browser client is playable through the official Rust bridge: predicted
movement, scanning, a 3 x 3 codex and the shared beacon. Species, scan cards,
codex and beacon use server-only extension opcodes (`0xA0` to `0xFF`), so bots
that ignore unknown opcodes are unaffected; the exact layouts are in
`EXTENSIONS.md`.

## Stack

- **Server:** Go 1.26.6, no framework, 16 UDP sockets, one 20 Hz simulation
  goroutine, custom reliable lane.
- **Client:** vanilla HTML, CSS and JavaScript, Canvas 2D.
- **Transport:** UDP on `PORT` through `PORT+15`, fixed core protocol plus
  game extensions in `0xA0` through `0xFF`.

## Server optimizations

- One goroutine owns the world and the tick; sockets only read and write.
  No locks in the simulation path.
- Sixteen sockets with one reader and one writer each, so no socket is shared
  across goroutines.
- A 25-unit spatial grid partitions visibility; each viewer considers only its
  neighbourhood and the near/far radius rules.
- `STATE` is assembled per viewer straight from the grid and chunked at 100
  records per frame, with the send buffers reused every tick instead of
  reallocated.
- Reliable messages use a small ordered lane with acks, resend and a 512 KB
  backlog cap; the rest stays fire-and-forget.
- Extension frames are encoded once and coalesced: species at 5 Hz, beacon
  charge at most every 0.5 s except stage changes.
- Movement, hotspot and USE math are ported exactly from the frozen core, with
  golden vectors in Go and JavaScript.

## Build and run

```bash
./install.sh              # root, clean Ubuntu 24.04, installs Go 1.26.6
./build.sh                # normal user, builds bin/xenofauna
HOTSPOT_SEED=42 PORT=7000 ./run.sh
```

The server must bind UDP ports 7000 through 7015 within 30 seconds.

## Test

```bash
make check
```

## Measurement

The server and client both expose local telemetry; neither changes the wire
protocol or the disabled path.

- `XF_METRICS=127.0.0.1:6060` serves Prometheus text at `/metrics` and Go
  profiles at `/debug/pprof/`.
- `XF_HEARTBEAT=10s` is the default one-line JSON heartbeat; set `off` to
  disable it. `SIGUSR1` writes one JSON snapshot with phase percentiles and
  counters.
- `make bench` runs the official bot and archives
  `bench-results/<UTC>_<sha>/` with a manifest, bot output, metrics and logs.
  `scripts/bench-diff.sh` compares two runs. The browser exposes
  `window.__xfPerf` and a frame-time line in the debug overlay.

Baseline on the 2-core development host, 200 bots for 120 s, telemetry on and
conformant: server tick p50 2 ms, p95 5 ms, p99 10 ms, max 12.7 ms; snapshot
phase p50 1 ms; send phase p50 2 ms; 15% of one core; 2.7 KB/s and 24
datagrams/s per player; 0 reliable resends and 0 backlog. A 2,000-bot probe on
the same host saturates UDP send syscalls and misses ticks, so the 200-bot gate
is a regression baseline, not a scale forecast; the official benchmark box is
the scale measurement.

## Layout

| Path | Purpose |
|---|---|
| `cmd/xenofauna/` | process entry point |
| `internal/proto/` | frame codec, opcodes, datagram layout |
| `internal/net/` | sockets, handshake, sessions, reliability |
| `internal/sim/` | world state, movement, hotspot, USE odds |
| `internal/game/` | tick loop, AOI grid, species, scan, codex, beacon |
| `web/` | browser client |
| `data/core.json` | copied core numbers and USE odds |
| `CONTRACT.md` | frozen wire contract |
| `OWNERS.md` | file ownership for parallel work |
| `PROGRESS.md` | daily evidence log |

## Controls

- `WASD` or arrows: move
- `Space`: use / scan the nearest creature
- `C`: codex, `Escape` closes it
- `` ` ``: debug panel

## Design documents

- `CONTRACT.md`: exact wire format and bot rules.
- `EXTENSIONS.md`: the four extension frames and species/beacon behavior.
- `../../PLAN-v2.md`: the compressed project plan.
- `../../research/`: research archive for the server, client, fun loop and
  multi-agent process.
