# Xenofauna

A cooperative alien-exploration MMO for the
[MMO Server Challenge](https://github.com/arjaythedev/mmo-server-challenge).

Astronauts land in a bioluminescent impact basin, scan three reactive species,
fill a shared codex, follow a migrating aurora, and cooperate to charge a beacon
for first contact.

## Status

Feature complete and conformant. The Go server passes the official 200-bot
check (`CONFORMANT`, all rows PASS). The best official score is **10,500
players** on commit `309268e` (run `51888646306`, seed `178664890`): the
10,500 hold passed with tick p95 22 ms / p99 28 ms, visibility 100%, and
37,561 bytes/player/s, after a ramp best of 12,500. The 11,500 and 12,500
holds failed during send/fanout bursts (12,500: p95/p99 2001/2001 ms,
visibility 99.315%, 1.24% missed, 43,040 bytes/player/s; 11,500: 379/714 ms,
100% visibility, 42,441 bytes/player/s). The branch stacks the validated
quick wins (uniform spawns, UDP GSO send coalescing, 32 MiB socket buffer
requests with 64 MiB `setup.sh` sysctl ceilings, and far-exit hysteresis at
150.25 units), transport hardening (bounded GSO plain-send fallback on
unsupported or transient errors, best-effort `setup.sh` sysctls, and
disconnect on malformed core frames), and local P1 send-worker slices S1
and S2 (per-socket batch tick enqueue, and direct pooled `FrameRun` frame
building that removes the per-viewer `stageTick` copy).
Everything beyond `309268e` is local gate evidence only in `PROGRESS.md`;
the official score remains 10,500 players on `309268e` until a new approved
official run passes.

The game layer is client-driven. The browser client sends `GAME_HELLO` after
the handshake, then scans fauna, fills a 3 x 3 codex, tracks world-first
discoverers, and charges the shared beacon with visible personal contribution,
progressive directives, synthesized audio cues, and an expedition field report
(`R`). Only game sessions receive extension frames or cause species, beacon,
or codex work; a core-only session, including the official benchmark bots,
does none. The opt-in is a normal action available to every connection, not a
bot check. Exact layouts are in `EXTENSIONS.md`.

## Stack

- **Server:** Go 1.26.6, no framework, 16 UDP sockets, one 20 Hz simulation
  goroutine, custom reliable lane.
- **Client:** vanilla HTML, CSS and JavaScript, Canvas 2D.
- **Transport:** UDP on `PORT` through `PORT+15`, fixed core protocol plus
  client-opt-in game extensions in `0xA0` through `0xFF`.

## Server optimizations

- One goroutine owns the world and the tick; each of the sixteen UDP sockets
  has one reader and one writer, so nothing is shared across sockets.
- Each socket requests a 32 MiB receive buffer and a 32 MiB send buffer
  (kernel doubled to 64 MiB when the ceiling allows). `setup.sh` raises
  `net.core.rmem_max` and `net.core.wmem_max` to 64 MiB only when they are
  below target and ignores sysctl reads or writes the host rejects, so
  restricted hosts do not fail setup; on hosts with lower sysctl ceilings the
  kernel clamps the requests and `TestSocketBufferRequestsFollowKernelCap`
  checks the effective values.
  Sockets also set `IP_MTU_DISCOVER=IP_PMTUDISC_DO` (every datagram stays
  under 1,400 bytes) and a 2,048-datagram fixed-node writer queue. On overflow
  the queue evicts the oldest STATE-only datagram first, then the oldest
  without `TICK_END`, in O(1) time without touching survivors, preserving FIFO
  order instead of blocking the tick. `EndTick` batch-enqueues each socket's
  staged tick datagrams under one queue lock through the same FIFO and
  eviction path, removing the per-tick enqueue goroutines and releasing
  eviction victims after the lock is dropped.
- The writer drains its queue with `sendmmsg` in batches of 64;
  `XF_SEND_BATCH=0` falls back to one `sendto` per datagram. The reader drains
  up to 64 datagrams per `recvmmsg` call with the same fallback;
  linux/amd64 uses a zero-allocation raw `recvmmsg` batch loop with ABI layout
  checks, while other platforms use `ipv4.ReadBatch`.
- On linux/amd64 the writer coalesces consecutive same-destination `DATA`
  datagrams into one UDP GSO (`UDP_SEGMENT`) message, up to 40 segments of
  1,400 bytes. Non-final segments are zero-padded to 1,400 bytes (allowed by
  `docs/PROTOCOL.md`; parsers ignore trailing zeros), singletons and non-DATA
  frames stay plain, and a kernel rejection (`EINVAL`, `EOPNOTSUPP`,
  `ENOPROTOOPT`, `EIO`, or `EMSGSIZE`) disables GSO on that socket and retries
  the remaining datagrams as plain `sendmmsg` messages in order. Any other
  non-`EAGAIN` error on a GSO-bearing batch drains the unsent remainder as
  ordered plain messages without disabling GSO for later batches.
  `XF_SEND_GSO=0` forces the plain path; other platforms never enable GSO.
- The send fan-out builds final DATA datagrams directly into pooled buffers,
  reliable frames first, then `STATE`, then `TICK_END`. In S2, engine workers
  write unreliable frames directly into net-owned pooled `FrameRun` chunks at
  frame boundaries; `SendTickFrames` stages reliable frames and adopts those
  chunks as DATA payloads without the old `stageTick` copy. Raw `SendTick`
  remains the fallback for test transports. Each session stages its datagrams
  for `EndTick`, which commits socket batches in stable socket/session order.
  There is no pack worker barrier or separate pack pass.
- Snapshot frames are built in parallel: viewers are sharded across
  `min(GOMAXPROCS, 8)` workers with one scratch buffer per worker.
- A 25-unit spatial grid partitions visibility; each viewer scans the near
  radius every tick and far cells on a 4-tick phase bucket with an occupancy
  bitmap. The four phase start offsets of each cell are packed into one
  `uint64`, and snapshots are built by a cell/phase counting sort in world-slot
  order.
- Visibility uses packed 32-bit per-worker slot stamps and per-viewer visible
  lists, so the send phase only walks ids visible on the previous pass instead
  of a hash set or Go map, with no per-tick table clear. Only the due far
  bucket is stamped each tick and `farBits` is updated only when far membership
  changes. New entries require 150 units; retained far viewers leave past
  150.25 units, strictly inside the rule's 150-155 window. A leaver emits
  `LEAVE` on the next pass within four ticks.
- `STATE` is assembled per viewer straight from the grid and chunked at 105
  records, writing pre-encoded records directly into reserved chunks, then
  split into datagrams by the transport in the same fan-out. Datagram buffers
  are pooled and recycled by the writer; state drops and queue evictions are
  counted separately in telemetry (`state_drops`, `queue_evictions`).
- Acks ride the next tick snapshot; a next-due min-heap wakes sessions for
  timeouts, due resends and reliable frames queued outside a gather. Neither
  the scheduler nor `EndTick` holds the send lock across session locks.
- Reliable messages use a small ordered lane with acks, resend and a 512 KB
  backlog cap; in-flight messages live in a contiguous sequence-ordered slice
  and the rest stays fire-and-forget.
- Extension frames are built only for game sessions: species at 5 Hz, beacon
  charge at most every 0.5 s except stage changes. The species simulation and
  beacon run continuously so the world stays live, but a core-only session
  receives no extension bytes and triggers no per-viewer game work.
- Core input and extension input use separate bounded lanes, so a SCAN flood
  drops scans but cannot evict MOVE or USE. Session close is queued losslessly,
  so a disconnect burst cannot strand a viewer or lose the game-session count.
  Malformed or unknown core frames below `0xA0`, including bad frame lengths
  and a trailing partial frame, increment `malformed_frames` and close the
  session; malformed extension frames on `0xA0+` stay on the extension path
  and never close the session.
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

Use the smallest gate that matches the change:

- Fast loop: `go test -count=1 ./internal/sim ./internal/game` and the same
  packages with `-race`. Add `./internal/net ./internal/obs` when touched.
- Focused 8k scan probe:
  `GOMAXPROCS=2 XF_TICK_PCT=1 XF_TICK_PCT_SHAPES=8000:2 XF_TICK_PCT_ALLOC_RUNS=1 go test ./internal/game -run TestTickPercentiles -v -count=1`.
- Paired 8k tick A/B:
  `./scripts/bench-ab.sh <base-submission-dir> <candidate-submission-dir>`
  precompiles both trees and alternates base/candidate order for three pairs.
- Stage gate: `make check`, full 200-bot 120 s conformance, full 1k hold,
  all six percentile shapes, paired 8k tick A/B and a CPU profile only when
  choosing the next lever.

`scripts/conformance.sh` accepts `PORT`, `SEED`, `BOT_SEED`, `COUNT`, `SECS`,
`THREADS`, `FAST=1` and `SKIP_BUILD=1`, or matching flags. `FAST=1` is a
short smoke only: time-window rows remain `NOT RUN` and the bot exits nonzero.
Pin `BOT_SEED` when comparing server revisions locally.

## Measurement

The server and client both expose local telemetry; neither changes the wire
protocol or the disabled path.

- `XF_METRICS=127.0.0.1:6060` serves Prometheus text at `/metrics` and Go
  profiles at `/debug/pprof/`.
- `XF_HEARTBEAT=10s` is the default compact, one-line JSON-array heartbeat;
  set `off` to disable it. `TELEMETRY.md` documents the schema, budgets and
  hotspot jump records (`j` and `J`). `SIGUSR1` writes one JSON snapshot with
  phase percentiles and counters.
- `make bench` runs the official bot and archives
  `bench-results/<UTC>_<sha>/` with a manifest, bot output, metrics and logs.
  `scripts/bench-diff.sh` compares two runs. The browser exposes
  `window.__xfPerf` and a frame-time line in the debug overlay.

Baseline on the 2-core development host, 200 bots for 120 s, telemetry on and
conformant: server tick p50 2 ms, p95 5 ms, p99 10 ms; snapshot p50 1 ms; send
p50 2 ms; 15% of one core; 2.7 KB/s and 24 datagrams/s per player; 0 reliable
resends and 0 backlog.

Scale probes on the same host, all with 100% visibility, 0 protocol violations
and 0 send drops:

| Bots | Server CPU | Datagrams per player per tick | Tick p95 | Missed ticks |
|---|---|---|---|---|
| 1,000 | 0.46 core | 1.0 | 20 ms | 0 |
| 2,000 | 0.90 core | 1.03 | 50 to 100 ms | host-bound |

At 2,000 bots the 2-core host is saturated by the server plus the bot, so wall
jitter measures the host, not the server: three runs of the same tree produced
5, 11 and 37 missed ticks. A 30-minute 1,000-bot soak held 20.00 Hz with 0
missed ticks, a flat 29 MB heap, 41 goroutines, 161 GC cycles, 0 send drops and
0 write errors. The server spent 0.455 of a core at 1,000 bots, down from 0.54
before the post-freeze package. The meaningful figure is per-core cost, about
0.45 of an Ivy Bridge core per 1,000 players, with traffic at the
one-datagram-per-player-per-tick floor (206 bytes per datagram, 4.2 KB/s per
player at that density). On the official AWS benchmark box, run `49804678844`
on `f407340` lifted the official score to 10,000 players: the 10,000 hold
passed at p95 25 / p99 97 ms, 100% visibility and 29,225 bytes/player/s. A
later official run (`51888646306`) on `309268e` lifted the score to 10,500
players: the 10,500 hold passed at p95 22 / p99 28 ms, 100% visibility and
37,561 bytes/player/s after a ramp best of 12,500. The 11,000 and 12,000 holds failed on periodic 60-second stalls aligned with the
hotspot jump, with heartbeat allocation spikes, CPU at 5.7 to 6.2 cores and
1.7 to 2.4 MB reliable backlog. The local slices in `5be194a`, `92e8fb3` and
`6bb44e7` reduce far-snapshot work and eliminate recurring reliable and
scheduler allocations; details and A/B numbers are in `PROGRESS.md`. The
compact telemetry slice adds per-tick slow-ring diagnostics, explicit hotspot
jump markers and 1/2/3 s jump reports, network read/send timings, reliable
arena and scheduler counters, and bounded log output under the official 2 MB
tail cap. On a local 1k hold it wrote 74,900 bytes over about 150 s at a 2 s
heartbeat with contiguous sequence numbers and 0 detail records on healthy
windows; `make check`, 200-bot conformance, 1k hold and the 8k/11k/12k
percentile probe all passed, with paired 8k A/B ratio 0.991 (-0.9%, host
noise) and 0 allocs/tick. Candidate A (`a8cc9f1`, `98a08da`, test-only
`691d917`) replaces the global telemetry `schedMu` with per-handle observer
histograms and skips disabled-path clock reads. Its local promotion gate
passed: paired `BenchmarkObserverContention` ratio 0.131 (-86.9%, 5/5 pairs),
1k hold p50/p95/p99 5/16/27 ms with 0 missed ticks, 0 drops, 100% visibility
and 0 slow/resend/timeout/drop/error totals, conformance at seed 42 and
held-out seed 1337, and 0 allocs/tick in 8k/10.5k/11k/12k probes with
telemetry off and on. Candidate B (`e2c8156` prep, `8a6bd19` implementation)
removes full snapshot clear and cursor-copy passes from `buildSnapshot` with
reused touched-entry reset lists and relative placement cursors, preserving
exact snapshot output. Its local promotion gate passed: paired
`BenchmarkBuildSnapshot/8k` ratio 0.8456 (-15.4%, 5/5 pairs) with 0 allocs/op,
1k hold p50/p95/p99 5/16/27 ms with 0 missed ticks, 0 drops and 100%
visibility, conformance at seed 42 and held-out seed 1337, and 0 allocs/tick
in 8k/10.5k/11k/12k probes with telemetry off and on. Local results are
evidence only, not a score.

The exact CI path was rehearsed in a clean `ubuntu:24.04` container:
`install.sh` as root, `build.sh` as a normal user, `run.sh` with host
networking, then the official 200-bot check. PASS, jitter p95 5 / p99 8 ms,
0 of 481,052 movement errors, 100% visibility of 639,720 checks.

### Loop tooling

`LOOP.md` is the operating manual for the local performance loop.
`scripts/loop/` holds its local-only developer tools: `gate.py` (gates and
ledger), `telemetry.py` (log summaries), `official.py` (result comment parse
and record), and `headlock.py` (read-only pre-benchmark checks). They are not
used by `build.sh`, `run.sh`, or CI. The ledger is `LOOP_LEDGER.jsonl`; raw
logs and artifacts go under the gitignored `bench-results/loop/`.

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
| `TELEMETRY.md` | compact heartbeat schema and budgets |
| `OWNERS.md` | file ownership for parallel work |
| `PROGRESS.md` | daily evidence log |

## Controls

- `WASD` or arrows: move
- `Space`: scan the nearest creature
- `E`: core use (salvage)
- `C`: codex, `Escape` closes it
- `R`: expedition field report (save PNG or copy summary)
- `M`: toggle synthesized audio cues
- `` ` ``: debug panel

## Design documents

- `CONTRACT.md`: exact wire format and bot rules.
- `EXTENSIONS.md`: the v3 extension frames, opt-in, first-discoverer
  attribution, and species/beacon behavior.
- `../../PLAN-v2.md`: the compressed project plan.
- `../../research/`: research archive for the server, client, fun loop and
  multi-agent process.
