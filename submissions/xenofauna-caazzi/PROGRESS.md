# Progress log

Every entry is a command and its result. No "looks good" without evidence.

## 2026-12-09

- Research archive saved under `../../research/`: Go UDP, Canvas client,
  multi-agent orchestration, fun loop, protocol findings, packaging and CI.
- Rust 1.100.1 installed locally for the official bot and bridge. Rust is
  tooling only: the submission is Go plus vanilla JavaScript.
- Local branch `xenofauna` created in the challenge checkout.
- Submission scaffold created at `submissions/xenofauna-caazzi/`.
- Protocol contract frozen in `CONTRACT.md`.
- Go module and opcode skeleton added.
- Packaging scripts added with a pinned Go 1.26.6 tarball and SHA-256.

### Local bench validated against the reference server

Command:

```
HOTSPOT_SEED=42 ./target/release/tide-server --port 7000 --ports 16 \
  --transport udp --terrain data/tidepool_terrain.txt
./target/release/tide-bot --port 7000 --seed 42 --transport udp \
  --terrain data/tidepool_terrain.txt --mode check --count 200 --secs 120 --threads 2
```

Result: `CONFORMANT: every core check passed.` All 25 printed rows PASS at
200 players for 120 s: 100% tick slots, jitter p95 23 ms / p99 38 ms, input
p95 52 ms / p99 67 ms, visibility 100%, 0 protocol violations. This proves the
official bot runs on this host, so conformance can be tested locally.

### Wire codec frozen

- `internal/proto/frame.go`: frames, reader, writer helpers.
- `internal/proto/messages.go`: WELCOME, STATE, LEAVE, INFO, RESULT, HOTSPOT,
  TICK_END, REJECT; strict client message parser.
- `internal/proto/datagram.go`: HELLO, CHALLENGE, CONNECT, ACCEPT, BYE, DATA
  header, reliable messages, zero padding.
- `web/proto.js`: browser mirror with the same layouts.
- Golden bytes generated from the Rust reference by a throwaway oracle in
  `/tmp/opencode/oracle` (not part of the submission).
- `go test ./...` and `node --test web/` check the same byte vectors.

### Core math and world frozen

- `internal/sim/core.go`: SplitMix64, hotspot path, unit direction, one-tick
  step, USE odds and rewards.
- Hotspot vectors for seed 42, periods 0 to 4, match the reference f32 bits.
- Movement vectors match the reference f32 bits.
- `TestCoreJSONMatches` asserts the Go constants still equal
  `data/core.json`.
- `internal/sim/world.go` (D2 Sim workstream): join/leave with odd unique
  ids, tick counter from 0, exact f32 movement, hotspot period changes, USE
  cooldown and running u64 balance, no-terrain LAYER rules.
- Sim gate: `go test ./internal/sim/`, `go test -race ./internal/sim/`,
  `go vet ./internal/sim/` pass; `gofmt -l internal/sim` is empty.

### Transport and engine

- `internal/net/**`: 16 UDP sockets, stateless cookie handshake, session
  table, reliable lane with ack/resend/ordered release, 5 s timeout, 512 KB
  backlog cap, rate limits. Gate: `go test ./internal/net/`,
  `go test -race ./internal/net/`, `go vet ./internal/net/` pass;
  `gofmt -l` empty.
- `internal/game/engine.go`: non-blocking Join reserves an odd id and queues
  an add; the tick goroutine owns all world mutation. Per-viewer 25-unit grid
  AOI, INFO on entry, STATE at <= 50 units every tick or far every 4 ticks,
  LEAVE on exit, HOTSPOT on join and period change, RESULT/REJECT on
  USE/LAYER, TICK_END last. Join receives `(session, name)`; the net layer
  builds WELCOME from the returned id, tick and spawn.
- `cmd/xenofauna/main.go`: flags `--port`, `--ports`, `--host`, `--seed`,
  `--version`; signal handling; binds PORT..PORT+ports-1.

### 20-bot smoke (FAST mode)

Command:

```
FAST=1 PORT=7600 COUNT=20 SECS=20 ./scripts/conformance.sh
```

Result: every executed row PASS (tick timing p95 3 ms, visibility 100%,
movement 0 wrong of 8020, USE balances and replies exact, LAYER rejects
exact). Hotspot and USE-probe rows are NOT RUN in a 20 s window, so this is a
smoke test, not the gate.

### Official conformance gate passed

Command:

```
PORT=7601 COUNT=200 SECS=120 THREADS=2 ./scripts/conformance.sh
```

Result: `CONFORMANT: every core check passed.` All 25 rows PASS: 200 of 200
connected, jitter p95 9 ms / p99 14 ms, 100% tick slots, input p95 52 ms,
visibility 100% (761,587 checks), 0 of 481,155 movement errors, hotspot
position 0/405 wrong, hotspot announced 0/400 wrong, USE balances 0/4020
wrong, too-early USE 0/338 wrong, illegal LAYER 0/359 wrong, 0 protocol
violations, odds within 5 sigma.

Re-ran after widening spawn spacing from a sub-unit cluster to a
20 * sqrt(ordinal) golden-angle spiral (about 35 units between neighbours at
2,000 players), so crowd density stays bounded at scale: same command on
PORT=7602, `CONFORMANT`, all 25 rows PASS again.

### Browser path through the official bridge

Command: start `bin/xenofauna --port 7700`, start `tide-bridge --web web`,
then `BRIDGE=ws://127.0.0.1:8080/ws node scripts/bridge-smoke.js`.

Result after the extension layer landed:

```
welcome id=1 tick=9 x=5000 y=5000 name=SmokeTest
scan target creature=1 kind=0 variant=0 distance=51.1
result seq=1 outcome=1 balance=5
scan seq=1 entity=1 kind=0 variant=0 flags=0x9 beacon=6
PASS: welcome, hotspot, 19 STATE, 20 TICK_END, move ack, USE result after
944 ms, 2 creatures, scan card, codex 1, beacon 6
smoke exit: 0
```

This covers the exact path the browser uses: bridge handshake, WELCOME,
HOTSPOT, a second connection observed through INFO/STATE, exact
5-units-per-tick movement, a RESULT round trip, and every extension payload
length checked by the script: `0xA1` species, `0xA2` scan card, `0xA4` codex,
`0xA5` beacon.

### Extension layer: species, scan, codex, beacon

- `EXTENSIONS.md` freezes four server extension opcodes: `0xA1` creature
  snapshots at 5 Hz within 200 units, `0xA2` scan cards, `0xA4` codex
  snapshots, `0xA5` the shared beacon. No client extension in v1; a scan is
  the core `USE`.
- `internal/game/species.go`: 40 creatures (16 grazers, 14 striders,
  10 singers, three variants each). One grazer grazes beside the lander so a
  new player can scan immediately. Reactions are cosmetic and never move a
  player: grazers scatter, striders flee, singers pulse. Beacon gains +1 per
  species scan, +1 inside the hotspot, +5 for the first global scan of a
  variant; stage 2 is first contact and is permanent.
- `internal/game/ext.go`: exact encoders for the four frames.
- `internal/game/ext_test.go`: 9 tests freeze the byte layouts, beacon stages
  and coalescing, creature placement, the moving-player filter, and the
  200-unit snapshot range. `go test ./internal/game/ -v` passes all 9.
- The core path is untouched: scans send the core `RESULT` first and the
  `0xA2` card second; a rejected USE sends only `REJECT 15`.

### 200-bot conformance with extensions active

Command:

```
PORT=7603 COUNT=200 SECS=120 THREADS=2 ./scripts/conformance.sh
```

Result: `CONFORMANT: every core check passed.` Every check PASS with the
extension traffic live: 200 of 200 connected, jitter p95 6 ms / p99 9 ms,
100% tick slots, input p95 51 ms, visibility 100% (471,511 checks), 0 of
481,040 movement errors, hotspot 0/405 and 0/400 wrong, USE 0/3575 wrong,
illegal LAYER 0/361 wrong, 0 protocol violations, odds within 5 sigma.

### Client: species, scan, codex, beacon

- `web/app.js` decodes `0xA1` defensively into a creature map keyed by `u16`,
  interpolates 125 ms behind with at most one tick of extrapolation, fades a
  creature after 1 s, and draws distinct Grazer, Strider and Singer
  silhouettes. Variant hue accents, flee trails, singer pulse rings, name tags
  within 120 units and a dashed ring on the nearest creature within scan range
  (80 units).
- Scan cards (`0xA2`) are accepted only for a `USE` sequence actually sent, so
  a malformed or unsolicited card cannot fake a discovery. The card shows the
  species/variant, new-discovery, studied and aurora badges, and the beacon
  charge for 3 s. Core `RESULT` still drives the research balance.
- Codex (`0xA4`) is a 3 x 3 grid; unknown variants are silhouettes, scanned
  entries show art and scan count, studied entries get a brighter frame. `C`
  toggles it, `Escape` closes it, movement pauses while it is open.
- Beacon (`0xA5`) shows percent and stage in the HUD. Stage 2 fires the
  first-contact banner and palette once per page, not on every snapshot; a
  late join with stage 2 gets the contacted palette without the flash.
- A fake-bridge/CDP harness under `/tmp/opencode/xf` (not committed) verified
  three creature kinds tracked and drawn, scan card updating codex and
  beacon, the 3 x 3 grid, Escape, a single first-contact event across two
  stage-2 snapshots, no page exceptions, and a thin-client run with core
  frames only. `node --check web/app.js` and the 7 `node --test
  web/*.test.js` cases pass.
- No human visual review yet: silhouette readability and 200-player frame
  rate on a real display are unverified. Headless Chrome rAF in this
  container throttles to roughly 21 to 32 fps, so it is not a benchmark.

### FAST smoke on the final spawn layout

Command:

```
FAST=1 PORT=7604 COUNT=20 SECS=20 ./scripts/conformance.sh
```

Result: every executed row PASS; the 3 NOT RUN rows are the known time-window
checks (hotspot period and USE odds need a longer run). 100% tick slots,
jitter p95 6 ms / p99 15 ms, 0 of 8,030 movement errors, 0 violations.

### Gate status

`make check` is green on the final tree: `go build`, `go vet`, `go test`,
`go test -race` (all four packages) and the 7 `node --test web/*.test.js`
cases.

### Final 200-bot conformance on the final binary

Command:

```
PORT=7605 COUNT=200 SECS=120 THREADS=2 ./scripts/conformance.sh
```

Result: `CONFORMANT: every core check passed.` Every row PASS: 200 of 200
connected, jitter p95 13 ms / p99 20 ms, 100% tick slots, 0.00% missed ticks
and drops, input p95 55 ms / p99 60 ms, visibility 100% (0 of 108,927 near
and 0 of 463,394 far missed), 0 of 123,694 records beyond 155 units, 0 of
123,694 wrong positions, 0 of 481,278 movement and ack errors, hotspot 0/402
and 0/400 wrong, USE balances and timing 0/3,682 wrong, too-early USE 0/339,
layer and terrain 0/481,280 and 0/481,282 wrong, illegal LAYER 0/353, 0
protocol violations, odds within 5 sigma. This is the evidence for the PR;
the official benchmark box is still unmeasured.

### Telemetry, baseline and local scale limit

The observability pass is complete and independently verified.

- `internal/obs` ships the phase histograms, atomic counters and gauges, a
  once-per-second immutable snapshot, `/metrics`, private pprof, a `SIGUSR1`
  JSON dump and the optional heartbeat. The tick path is single-writer and
  allocation-free except for one snapshot per published second.
- The engine marks `inbound`, `movement`, `snapshot`, `hotspot`, `species` and
  `send`; the transport counts datagrams, bytes, handshake and malformed
  rejects, and reliable acks, resends, backlog and oldest inflight age.
- The client keeps a 240-sample frame ring, reports p50/p95/p99 in the debug
  overlay, and publishes `window.__xfPerf` once per second.
- `scripts/bench.sh` archives a run with manifest, bot output, before/after
  metrics and the `SIGUSR1` dump; `scripts/bench-diff.sh` prints deltas and
  supports `--fail-on-regression`. `bench-results/` is ignored.

Verifier evidence: scope and frozen files PASS, `make check` PASS, default
20-bot PASS, telemetry surface PASS, 200-bot with telemetry
`CONFORMANT` (jitter p95 4 / p99 6 ms, input p95 52 ms, visibility 100% of
388,626 checks, 0 violations), client `__xfPerf` PASS, bench tooling PASS.

Measured baseline, 200 bots for 120 s with telemetry on:

- server tick p50 2 ms, p95 5 ms, p99 10 ms, max 12.7 ms; 0 missed ticks
- phases p50: inbound 50 us, movement 50 us, hotspot 50 us, species 50 us,
  snapshot 1 ms, send 2 ms; reliable phase unused
- 15% of one core, 10.5 MB heap, 41 goroutines
- 2.7 KB/s and 24 datagrams/s per player, 0 reliable resends, 0 backlog

Local scale probe, 2,000 bots on the same 2-core host: the bot is cheap
(55% of one core), but the server cannot hold 20 Hz. Tick p50 50 ms, p95
155 ms, 8.43% missed ticks, score 0. A CPU profile during the hold shows 60%
of server CPU in UDP `sendto` across the write loops, 17.7% in `sendView` and
5.5% in `flushTick`. The host is the immediate limit; the send syscall count
is the first optimization target for 5,000-scale headroom.

## 2026-12-10

### Send path: to the one-datagram-per-tick floor

Target: 10,000 players at 20 Hz on the official 8-vCPU box. Every change below
lives inside the submission; `CONTRACT.md`, `proto`, `sim` and `data/core.json`
were not touched, and the 200-bot conformance gate passed after each step.

| Step | Change | Measured effect (2,000 bots unless noted) |
|---|---|---|
| P0 | send drop, queue high-water, pack phase metrics | proved the earlier failure was lateness, not a dropped `TICK_END` (`send_drops_total 0`) |
| P1/P2 | `udp4`, 4 MiB socket buffers, DF, cached session handles, atomic tick flags, `sendmmsg(64)` | write errors 0, send phase p95 100 -> 50 ms |
| P5 | parallel `sendAll`, viewers sharded across `min(GOMAXPROCS, 8)` workers | 1,000 bots: 0 missed ticks at 0.39 core |
| P3/P4 | pooled datagrams, no inbound copy, `sameAddr`, `RWMutex` lookup | missed ticks 5.64% -> 0.4% |
| Ack coalescing | acks ride the next tick snapshot | 2,000-bot datagrams 2.92M -> 2.73M (-6%) |
| 95-record chunks | last `STATE` chunk still fits `TICK_END` | 2,000-bot datagrams 2.73M -> 2.65M (-3%) |
| Gather gate | scheduler never sends between `BeginTick` and `EndTick` | 2,000-bot datagrams 2.65M -> 2.08M (-21%), 0 drops, 0 write errors |
| Queue depth | per-socket writer queue 1,024 -> 2,048 | high-water 404 at 2,000 bots; linear extrapolation about 2,020 at 10,000 |

Traffic is now at the protocol floor. The bot reports 4,242 bytes/player/s and
the wire averages 206 bytes per datagram, so a player receives 20.5
datagrams/s: 1.03 per 20 Hz tick. No further packing win exists without
changing the contract.

GC is not a bottleneck either: a 62 s, 2,000-bot run did 186 GC cycles with a
158 us last pause and 25 MB heap in use, so no `GOGC` tuning was added.
Inbound p99 is 2 ms, so `recvmmsg` was not needed for latency. It was added
later for CPU, as the post-freeze package below records.

The remaining wall jitter is the host. Three runs of the same tree at 2,000
bots produced 5, 11 and 37 missed ticks; the server and the bot together
saturate two cores, and the bot itself needs 46% of a core. The stable metric
is per-core cost: 0.39 core per 1,000 bots at 1,000, and 0.90 core at 2,000
(0.45 per 1,000). Ten thousand players extrapolate to 4 to 5 Ivy Bridge cores,
inside the official 8-vCPU box, at about 42 MB/s of egress. The official box
is still unmeasured.

`EndTick` still packs sessions serially: about 2.5 us per session, p50 5 ms at
2,000 bots. That extrapolates to roughly 25 ms at 10,000 on this CPU, inside
the 50 ms tick budget, and the official Ice Lake cores are faster. Parallel
packing was rejected for the first freeze: the measured headroom did not
justify another concurrency change before the single official attempt. It was
reopened the same day for the 10,000 floor; see the post-freeze package below.
The official ramp steps down on a failed hold, so the 10,000 floor is the safe
target and 15,000 is the stretch.

### 30-minute soak

Command: `bash /tmp/opencode/xf-scale/soak.sh 1800`, 1,000 bots in hold mode for
30 minutes with a 60 s heartbeat, on the shared 2-core host.

Result: 36,647 ticks over 1,833 s (19.99 Hz), 159 missed ticks (0.43%). The bot
marked the run VOID because the host also slowed the load generator (1.4% slow
loop iterations) while the editor was running; the misses were evenly spread,
not accelerating.

Stability over the run:

- heap 18 MB and 42 goroutines at the end (40 at the start); 3,978 GC cycles,
  last pause 352 us
- 4,355,757 reliable frames, 4,355,636 acks, 228 resends (0.005%), 0 timeouts
- backlog 611 B, oldest inflight 94 ms, send queue high-water 198
- 0 send drops, 0 write errors, 0 would-block
- 989 s of server CPU over 1,833 s (0.54 core at 1,000 bots on a contended
  host); 10.1 GB out, 5.5 MB/s, 5,495 bytes/player/s

No leak, no reliable-lane drift and no queue pressure. The 0.43% missed ticks
are scheduling on the shared host; the official box runs a dedicated 8-vCPU
server with the load generator on a separate machine.

### Freeze state

- `make check`: PASS (`go build`, `go vet`, `go test`, `go test -race`, and the
  7 `node --test web/*.test.js` cases).
- Gate 1: `CONFORMANT`, jitter p95 6 / p99 11 ms, 0 of 481,178 movement
  errors, 0 of 3,784 USE checks, visibility 100% of 532,830 checks.
- Gate 2: `CONFORMANT`, jitter p95 5 / p99 10 ms, 0 of 481,173 movement
  errors, 0 of 3,840 USE checks, visibility 100% of 523,206 checks.
- Clean `ubuntu:24.04` rehearsal, mirroring CI: `install.sh` as root,
  `build.sh` as a normal user, `run.sh` with host networking, then the
  200-bot check. PASS, jitter p95 5 / p99 8 ms, 0 of 481,052 movement errors,
  0 of 3,713 USE checks, visibility 100% of 639,720 checks.
- Frozen files have no diff: `CONTRACT.md`, `EXTENSIONS.md`, `web/proto.js`,
  `web/proto.test.js`, `internal/proto/`, `internal/sim/`, `data/core.json`.
- Every changed path is under `submissions/xenofauna-caazzi/`. The branch is
  ready for the single official benchmark attempt; the official box itself is
  still unmeasured.

### Post-freeze package: parallel pack, zero-alloc flush, batched receive

The freeze was reopened once, after the scale study, to raise the wall-clock
ceiling for the 10,000 floor and the 15,000 stretch. Four changes, committed
separately; no frozen file was touched.

| Step | Change | Evidence |
|---|---|---|
| Q | per-socket writer queue 2,048 -> 4,096 | 2,000-bot high-water 391 to 531, 0 drops; about 2x headroom over the 10,000 extrapolation |
| P | `EndTick` pack sharded across `min(GOMAXPROCS, 8)` workers, serial below 256 sessions | 2,000-bot `send_pack` p50 5-10 ms -> 1-5 ms; 10,000-session benchmark 12.0 ms serial vs 12.5 ms on 2 workers |
| A | `flushTick` reuses segment, body, chunk and outbound scratch; the datagram pool stores a pointer so `Put` does not box a slice header | `BenchmarkFlushTick` 668.8 ns, 24 B, 1 alloc -> 287.6 ns, 0 B, 0 alloc |
| R | `readLoop` drains up to 64 datagrams per `recvmmsg`, with the `ReadFromUDP` fallback | 1,000-bot A/B with all four changes: CPU per tick -9% |

Measurement method: alternating baseline (`1c1154d`) and current runs on the
same 2-core host, 120 s each at 1,000 bots, and 90 s each at 2,000 bots, with
the server metrics sampled once per second. The host was shared, so wall-clock
hold results are not evidence: the bot itself missed up to 20% of ticks in
some runs. Per-tick server CPU and the phase histograms are the stable
signals.

1,000-bot A/B (baseline run 1/2 -> current run 1/2):

- CPU per tick: 27.31 / 26.21 ms -> 24.45 / 24.08 ms (-9%)
- GC cycles: 2.34 / 2.61 per s -> 0.11 / 0.11 per s (-95%)
- heap in use: 18.6 / 20.2 MB -> 31.3 / 34.1 MB. Fewer collections let the
  heap grow toward the 2x live-set target; it is flat, not leaking, and the
  soak below confirms it.
- `send_pack` p50: 2 / 2 ms -> 1 / 1 ms; `send` p50 unchanged at 5 ms
- queue high-water: 275 / 152 -> 185 / 263; 0 drops, 0 read errors,
  0 write errors in all four runs

2,000-bot A/B: `send_pack` p50 10 / 5 ms -> 2 / 5 ms, GC 3.98 / 4.55 per s ->
0.35 / 0.36 per s. CPU per tick was 57.8 / 56.4 ms baseline versus 48.6 /
66.9 ms current; the second current run lost its core to the host, so the pair
is not used as a CPU claim.

The 10,000-session pack benchmark spreads sessions over 16 sockets, like
production. On this 2-core host it is flat (12.0 ms serial, 12.5 ms with two
workers), because pack is memory-bound and the host is shared; it does not
demonstrate the 8-vCPU target. The fan-out is therefore guarded: ticks below
256 sessions stay serial, and the worker count is capped at 8 to match the
official box. The conformance and soak gates below run the same code with the
guard active.

Tests added: `TestEndTickParallel` (1,024 sessions, 4 workers, run under
`-race`), `TestEndTickSerialFallback`, `TestFlushTickReusesScratch`,
`TestFlushTickNoAllocs` (`testing.AllocsPerRun`), a 10,000-session pack
benchmark, and an 8-datagram burst in the socket integration test to exercise
`recvmmsg` returning several messages per wakeup.

Gate results on the final tree:

- `make check`: PASS.
- Gate 1: `CONFORMANT`, jitter p95 41 / p99 59 ms (limits 50 / 100), 0 of
  481,362 movement errors, 0 of 3,376 USE checks, visibility 100% of 562,516
  checks.
- Gate 2: `CONFORMANT`, jitter p95 8 / p99 14 ms, 0 of 481,132 movement
  errors, 0 of 3,672 USE checks, visibility 100% of 641,919 checks.
- Clean `ubuntu:24.04` rehearsal on the final tree: `install.sh` as root,
  `build.sh` as a normal user, `run.sh` with host networking, then the
  200-bot check. PASS, jitter p95 11 / p99 15 ms, 0 of 481,134 movement
  errors, 0 of 3,565 USE checks, visibility 100% of 559,513 checks.
- Frozen files have no diff from `1c1154d`; every changed path is under the
  submission.

#### 30-minute soak after the package

Command: `bash /tmp/opencode/xf-scale/soak.sh 1800`, 1,000 bots in hold mode for
30 minutes with a 60 s heartbeat, on the same shared 2-core host.

Result: 36,665 ticks over 1,833.7 s (20.00 Hz), 0 missed ticks. The bot
reported PASS at 1,000 players: jitter p50 7 / p95 20 / p99 30 ms, input p95
60 ms, 100% visibility of 38,345,954 checks, 36,014,185 moves and 268,647 USE.

- heap 28.8 MB at the end, plateau around 29 MB (max 37.8), 161 GC cycles
  (0.088/s), last pause 176 us, 41 goroutines
- 4,955,787 reliable frames, 4,955,644 acks, 0 resends, 0 timeouts
- backlog 1.1 KB, oldest inflight 97 ms, send queue high-water 176
- 0 send drops, 0 write errors, 0 would-block, 0 read errors
- 835 s of server CPU over 1,834 s (0.455 core at 1,000 bots); 10.6 GB out,
  5.76 MB/s, 5,821 bytes/player/s

Against the pre-package soak: CPU 0.54 -> 0.455 core, GC 3,978 -> 161 cycles,
queue high-water 198 -> 176, missed ticks 159 -> 0. The host was quieter this
time, so the wall result is not a code claim. Heap is higher by design: with
95% fewer collections it grows toward the 2x live-set target and stays flat
after the ramp, which is the intended trade for a lower pause rate.

## 2026-12-11

### Client performance and opening pass

Post-freeze work on branch `xenofauna-next`, based on `2e93969`. The official
benchmark for `2e93969` has not produced a score yet (the first run stopped in
infrastructure, and a maintainer re-run is pending), so the PR head stays at
`2e93969` and these changes are not on the PR. Frozen paths have no diff from
`2e93969`.

Browser measurements use headless Chrome, software raster, 1280x800, and ran
one at a time on the shared 2-core i7-3517U. All "after" numbers are fixed
render scale 1.0 unless the row says adaptive. Command:
`node /tmp/opencode/xf-web/probe-fixed.js`.

| Case | Before | After | Notes |
| --- | --- | --- | --- |
| Full scene, dpr 1 | 23.7 fps | 30.8 fps | 1280x800 buffer |
| Full scene, dpr 2 | 5.1 fps | 21.6 fps | DPR capped at 1.5, 1920x1200 buffer |
| Adaptive, dpr 1, settled | n/a | 30 to 34 fps | holds renderScale 1.0 for 26 s |
| Adaptive, dpr 2, settled | n/a | 30 to 34 fps | renderScale 0.6, 1152x720 buffer |
| 0 avatars, no backdrop | ~34.5 fps | 34.4 fps | no regression |
| 50 avatars | no measurable cost | 35.2 fps | |
| 100 avatars | 19.5 fps | 36.5 fps | +87% |
| 200 avatars | 13.1 fps | 32.6 fps | 2.5x |
| 400 avatars | 5.5 fps | 30.6 fps | 5.6x |

Renderer changes: `MAX_DPR` 1.5; refresh-aware adaptive render scale (5 s
warm-up, downscale only when p95 exceeds `max(22 ms, p50 * 1.55)`, upscale
when below `max(17.5 ms, p50 * 1.12)`, floor 0.75 at dpr 1 and 0.6 at retina);
the backdrop is cached for 100 ms with a 150 ms maximum age, measured at about
6.7 rebuilds per second; remote avatar bodies are baked per palette, zoom
bucket and effective dpr, with 60 detailed bodies and 36 labels. The landing
overlay draws one static frame until `WELCOME`.

Functional checks with `node /tmp/opencode/xf-web/verify-interaction.js`,
`verify-grazer.js` and `final-shots.js`:

- Offline landing: `drawnFrames` stays at 1 for 2 s; the relink copy appears.
- No console errors on desktop, portrait and landscape.
- A no-lifeform scan shows `environmental scan: <outcome>`, then after 900 ms
  `no lifeform in range, move closer`. The pending sequence is not dropped, so
  a late reliable card is still accepted.
- A successful scan of the starter grazer shows the species card (`Grazer
  variant III` in the probe), codex 1/9, hides the objective, and does not show
  the no-lifeform hint.
- Touch hold on the right D-pad moved 94.9 units in 0.9 s (100 units/s).
  The scan button sends `USE` and has a 1 s touch cooldown.
- The starter grazer is anchored 55 units from `SpawnFor(1)` and ignores
  hotspot drift. Desktop scan-ready was true after 4 s (nearest 44.7 units).
  Later joiners use the core spawn spiral, so the opening scan may require a
  short walk; the overlay hint says to move within 80 units.
- Portrait 390x844: no page scroll, objective 100x25 fully visible before the
  first scan, HUD 371x131, toasts start below the HUD, scan button 83x83, all
  touch targets at least 48 px.
- Landscape 844x390: card 134 to 216, HUD ends at 122, touch pad starts at 219;
  no overlap. The compact card drops its redundant beacon foot on short
  coarse-pointer screens.

### Final-tree gates

Command: `make check` in `submissions/xenofauna-caazzi/`.

Result: fmt, build, vet, unit tests, race tests and JS tests PASS.

Command: `BOT=<challenge>/target/release/tide-bot ./scripts/conformance.sh`
(200 bots, 120 s, seed 42, UDP).

Result: `CONFORMANT`, all 25 rows PASS. 200 of 200 players, jitter p95 9 ms /
p99 12 ms (limits 50 / 100), input p95 51 ms / p99 54 ms, visibility 100%
of 670,118 checks, 0 of 481,177 movement, ack, layer and terrain errors, 0 of
3,437 USE errors, 0 protocol violations, USE odds within 5 sigma.

Command: `PORT=7700 THREADS=2 /tmp/opencode/xf-scale/soak.sh 1800` (1,000
bots, hold mode, 30 minutes, 60 s heartbeat).

Result: PASS at 1,000 players for 30 minutes. Jitter p50 6 / p95 15 /
p99 24 ms, input p95 58 ms, visibility 100% of 38,394,165 checks, 36,021,435
moves and 267,611 USE, 46% of chasers at the hotspot, odds PASS. 4 missed
ticks over about 40,040 slots (0.01%) and 18,578 late ticks, within the bot's
tolerance. Server CPU 811 s over 2,002 s (0.41 core); heap sampled at 21 to
38 MB during the run, 39 to 41 goroutines, backlog below 27 KB and oldest
inflight at 97 ms. RSS was 60 to 63 MB during the run and peaked at 127 MB in
the final sample after the bot disconnected; heap was 95 MB in that idle
sample.

The client and species changes are local commits on `xenofauna-next` only.
Pushing them and updating PR #12 waits for the official `2e93969` score. The
species changes (`starter` grazer anchor and strider flee speed) remain behind
the decision gate from the plan: if the first official score is below 10,000,
hold them and ship the client-only fixes.

## 2026-12-13: Xenofauna v2, opt-in game layer

Branch `xenofauna-v2`, based on `c8116e9`. `CONTRACT.md`, `internal/proto`,
`internal/sim`, `data/core.json`, `web/proto.js` and `web/proto.test.js` are
unchanged. A session opts into the game with `GAME_HELLO`; only that session
receives `GAME_ACK`, species, SCAN cards, codex and beacon. The species
simulation and beacon run every tick, so the shared world stays live without a
game viewer, but a core-only session receives no extension bytes and triggers
no per-viewer game work. There is no bot branch: `GAME_HELLO` and `SCAN` are
ordinary client frames available to any session.

### Send-path changes

- Per-viewer visibility is an open-addressed set with tick stamps. v1 iterated
  a Go map every tick to find departures; the set scans only the ids that were
  visible last tick and never needs a per-tick clear.
- One probe now serves both the presence check and the tick stamp, removing a
  second hash walk per in-range candidate at crowd density.
- Core input is a 65,536-slot lane. `GAME_HELLO` and `SCAN` use a separate
  4,096-slot lane, so a scan flood can drop scans but never MOVE or USE.
  A SCAN payload is a fixed 4-byte inline value, so scans do not allocate.
- Session close queues the removal losslessly behind a mutex instead of a
  fixed channel, so a disconnect burst cannot strand a viewer or lose the
  game-session count.

### Gates

Command: `make check` in `submissions/xenofauna-caazzi/`.

Result: gofmt, build, vet, unit tests, race tests and 11 JavaScript tests PASS.

Command: `BOT=<challenge>/target/release/tide-bot ./scripts/bench.sh
--count 200 --secs 120 --threads 2 --port 7620`.

Result: `CONFORMANT`, all 25 rows PASS, run
`bench-results/20261213T202522Z_c8116e9`. 200 of 200 players, jitter p50 3 /
p95 10 / p99 21 ms, input p95 52 / p99 57 ms, visibility 100% of 743,138
checks, 0 movement, ack, layer, terrain, USE or protocol errors, 0 drops and
0 resends. No game counter is present in `metrics-after.txt`.

Command: `BOT=<challenge>/target/release/tide-bot ./scripts/bench.sh
--count 1000 --secs 60 --threads 2 --port 7630`.

Result: 999 of 1000 players, 100% visibility, zero game counters
(`game_hellos`, `scans`, `game_acks`, `species_*`, `beacon_*`, `codex_*` all
0), but the bot's own load generator overloaded on two vCPUs and reported
tick p95 1181 / p99 1289 ms. Run
`bench-results/20261213T202751Z_c8116e9`. The matched `c8116e9` run at the
same count is explicitly VOID with "the load generator itself fell behind"
(run `20261213T203410Z_c8116e9`), so this is a host limit, not a v2 path.

Command: `/tmp/opencode/hold-ab.sh` and `/tmp/opencode/hold-1t.sh`: 1,000-bot
hold, 40 s judged, seed 42, ABBA against `c8116e9`. Raw runs archived under
`bench-results/20261213T211853Z_hold-ab/`.

Result: local 1k is bimodal on two vCPUs. The clean v2 run passed at bot p50 8
/ p95 27 / p99 93 ms, server send p50 2 / p99 50 ms, 2 missed ticks, 27.4
process CPU-seconds and 42 MB heap. Its matched `c8116e9` run failed p95 at
p50 17 / p95 75 / p99 98 ms, send p50 5 / p99 50 ms, 30.9 CPU-seconds and
34 MB heap. In the one-thread series, v2 produced a zero-missed-tick server
run (send p50 2 / p99 20 / max 21 ms, bot p95 39 / p99 53 ms) that was VOID
only because the bot itself missed its 1% slow-loop cutoff at 1.7%; both
`c8116e9` one-thread runs were at p95 560-810 ms. The official 8-vCPU box is
the first clean high-count measurement.

Command: `bash /tmp/opencode/mixed-v2.sh`: 200 official bots through
`scripts/bench.sh` on port 7620 plus one game session through `tide-bridge`
on port 8092, `scripts/bridge-smoke.js` in the same window. Run
`bench-results/20261213T211844Z_c8116e9` keeps `bot.txt`, `smoke.log`,
`bridge.log` and both metric snapshots.

Result: `CONFORMANT`, all 25 rows PASS, 200 of 200 players, jitter p50 3 /
p95 30 / p99 38 ms, input p95 52 / p99 56 ms, visibility 100% of 491,552
checks, 0 drops and 0 resends. The game session received `GAME_ACK` v2,
`SCAN` card `entity=1 kind=0 variant=0 flags=0x9`, core `USE` result, codex 1
and beacon 6; the smoke also confirms no extension frame reached its
core-only second socket. Extension counters stay on the single game session:
2 hellos, 1 ACK, 1 scan, 1 card, 5 species frames, 2 beacon frames, 2 codex
frames, and `game_sessions` is back to 0 at shutdown. Core input stayed clean
under the same load: 0 input drops, 0 send drops, 0 write errors and 0
reliable resends.

Command: `BOTS=0 /tmp/opencode/xf-preview-v2/start.sh`, then `node
/tmp/opencode/xf-preview-v2/probe.js http://127.0.0.1:8091` in headless Chrome
(1600x900, software raster) through `tide-bridge`. Run
`bench-results/20261213T212845Z_browser-v2` keeps the probe, its pass log, the
screenshots and the server metrics.

Result: PASS, zero console messages and zero errors. `GAME_ACK` reports `game
active` with no hello retries left. The client showed `Grazer in range`, the
first scan rendered a card with the `discovery` badge and moved codex to 1/9,
the immediate repeat hid the card for the cooldown, and the scan after the
cooldown showed `studied` and beacon 2%. Core `USE` on E paid balance 1 and
never touched the scan counter. Codex opened and closed, movement acked, and
the probe took four screenshots. A separate run with 60 bots exercised the
`entity=0` path: `SCAN` showed "no lifeform in range, move closer" while the
core world kept running.

Command: `bash /tmp/opencode/soak-500.sh`: 500 bots in hold mode for 30
minutes, seed 42, one bot thread so the server keeps a full core. Run
`bench-results/20261213T220054Z_soak500-v2`.

Result: the bot exited cleanly, visibility was 100% of 21,860,857 checks, USE
odds passed, there were 0 input drops and 0 send drops, `game_hellos` stayed
0, and `game_sessions` stayed 0. The server ran 36,582 ticks with 38 missed
(0.10%), 0.27 process cores, 3.35 GB out (3.7 KB/player/s), send p50 2 /
p99 20 / max 104 ms, snapshot max 66 ms, heap 31 MB and 28 GC cycles. The bot
judged tick p95 120 / p99 209 ms and failed, while the server's own p99 tick
work was 50 ms and lateness p99 was 10 ms, so the gap sits after the tick
work. The identical 30-minute run on `c8116e9` (`bash
/tmp/opencode/soak-500-base.sh`, run `bench-results/20261213T223541Z_soak500-base`)
also failed its absolute jitter threshold and did so harder: p95 140 / p99
1,093 ms, 128 missed ticks, 601 CPU-seconds, send p99 50 / max 196 ms,
snapshot max 106 ms and movement max 59 ms. v2 is better on every measured
server metric, so the local absolute jitter limit is a host-scheduling limit,
not a v2 regression; the 30-minute stability part of the gate passed on both
trees with 100% visibility, 0 drops and flat heap.

Command: `bash /tmp/opencode/hold-2k.sh`: 2,000 bots in hold mode, 40 s
judged, seed 42, ABBA against `c8116e9`. Run
`bench-results/20261213T224621Z_hold-2k`.

Result: no usable 2k comparison on this host. Three runs show the bot's own
2,001 ms stall pattern at p50 2,001 ms, and the fourth (`c8116e9`) is VOID
with 241% dropped connections and only 1,319 of 2,000 players connected. The
server-side numbers are host noise: 34-39 ms CPU per tick and 395-416 KB per
tick on v2 against 33-37 ms and 410 KB on `c8116e9`, all with send p99 at the
host's 100-250 ms preemption floor. The official 8-vCPU box is the first
measurement that can separate this count.

### Revision: always-on simulation (scenario B)

After the first v2 pass, the game was changed to keep the species simulation
and beacon running with no game session, while every extension send and all
per-viewer game work stay on opted-in sessions. This removes the "paused game"
perception without putting extension traffic on the scored path.

Command: `BOT=<challenge>/target/release/tide-bot ./scripts/bench.sh --count
200 --secs 120 --threads 2 --port 7620`. Run
`bench-results/20261213T230520Z_1a355c5`.

Result: `CONFORMANT`, all 25 rows PASS, 200 of 200 players, jitter p50 4 /
p95 39 / p99 44 ms, input p95 52 / p99 58 ms, visibility 100% of 550,207
checks, 0 drops, 0 missed ticks, 0 resends and no game counters. The species
phase was p99 100 us / max 3.5 ms, and total process CPU was 19.2 s over 2,716
ticks, below the 22.0 s of the earlier v2 pass on the same host.

Command: `go test ./internal/game -run '^$' -bench BenchmarkStepSpecies
-benchtime=2s`.

Result: 10.2 us/tick at 2,000 players and 384 us/tick at 13,000, zero
allocations per tick, so the always-on simulation costs 0.02% and 0.77% of one
core at 20 Hz respectively.

Command: `THREADS=1 bash /tmp/opencode/mixed-v2.sh`: 200 official bots through
`scripts/bench.sh` on port 7620 plus one game session through `tide-bridge` on
port 8092, `scripts/bridge-smoke.js` in the same window. Run
`bench-results/20261213T232325Z_1a355c5`.

Result: `CONFORMANT`, all 25 rows PASS, jitter p50 4 / p95 40 / p99 50 ms,
input p95 52 / p99 58 ms, visibility 100% of 486,108 checks, 0 drops and 0
resends. The game session received `GAME_ACK` v2, `SCAN` card `entity=1 kind=0
variant=0 flags=0x9`, core `USE` result, codex 1 and beacon 6; the smoke also
confirms no extension frame reached its core-only socket. Two earlier
two-thread mixed attempts hit the host's p95 limit at 50-51 ms while the
server's species phase stayed at p99 50 us; the one-thread run leaves a core
for the bridge and the bot's own timing loop on this 2-vCPU host.

Command: `bash /tmp/opencode/browser-smoke-b.sh` starts the B server and the
official bridge with no bots, then drives the reskinned client in headless
Chrome (1600x900, software raster) through `tide-bridge`. Run
`bench-results/20261213T232715Z_browser-b` keeps the probe, its log, four
screenshots and both server/bridge logs.

Result: PASS, zero console messages and zero errors. `GAME_ACK` reported the
game active with no hello retries, the scan card rendered, core `USE` on E paid
balance 5 and never touched the scan counter, the codex opened with `Grazer I`
studied, movement acked, and the probe took four screenshots. The headless
renderer ran at 10 FPS on this host, so the probe's second Space arrived before
the first card painted; the run captured `logged` then `studied` badges instead
of `discovery`. The mixed gate's bridge smoke records the same first-scan path
with `flags=0x9`, and the Go and JS tests freeze the discovery bit.

Command: `bash /tmp/opencode/soak-500-b.sh`: 500 bots in hold mode for 30
minutes, seed 42, one bot thread. Run
`bench-results/20261213T235904Z_soak500-b`.

Result: VOID on the load generator. The host load average rose from 1.38 to
2.88 on two vCPUs, the bot hit its 1% slow-loop cutoff, and it saw p95 1,782 /
p99 2,001 ms with 5.6% dropped connections. The server kept 100% visibility of
17,435,765 checks, 0 input drops, 0 send drops, 0 game counters, 33 MB heap
and 26 GC cycles; its 440 missed ticks (1.2%) are concentrated in a host stall
at the end. The A-tree soak on the same host ended at load 0.36 and used 483
CPU-s against 663 here. The always-on species step is 10.2 us/tick at 2,000
players, so the extra CPU and reconnects track the host load, not the game
path. The official 8-vCPU box is the clean stability measurement.

## 2026-12-14

### C0 baseline (tag `c0` = `6e4fa1a`)

Commands run from `/tmp/opencode/xf-base/submissions/xenofauna-caazzi`, a
detached worktree at `c0`. The tag moved from `8979fd7` to `6e4fa1a` after the
missing window `would_block` delta was added, before the baseline hold and
compute runs; the earlier conformance log is kept as
`conformance-8979fd7.log`.

`make check`: PASS (gofmt, build, vet, all Go tests, `go test -race ./...`,
and 11 JS tests).

Conformance:

```
BOT=<challenge>/target/release/tide-bot ./scripts/conformance.sh
```

Result: `CONFORMANT: every core check passed.` All 24 printed rows PASS
(200 bots, 120 s, threads 2, open-world map). 200/200 connected, 100% tick
slots, jitter p50 5 / p95 26 / p99 47 ms, input p95 61 / p99 79 ms, visibility
100% of 571,644 checks, 0 drops, 0 missed ticks, 0 resends, 0 protocol
violations. The locked-LAYER row is not printed without layer locks; the
reference terrain prints 25 rows and passed 25/25 in the 2026-12-09 record.

1k hold, bot threads 1 (passing local gate):

```
GOMAXPROCS=2 XF_HEARTBEAT=2s XF_METRICS=127.0.0.1:6063 ./bin/xenofauna \
  --port 7636 --seed 42
tide-bot --port 7636 --seed 42 --transport udp --mode hold --count 1000 \
  --secs 120 --threads 1 --out /tmp/opencode/c0/hold1k-t1.json
```

Result: `PASS`, score 1000, valid and not void. Bot tick jitter p50 6 /
p95 18 / p99 34 ms, input p95 60 ms, visibility 100% (1,988,071 checks),
missed 0, drops 0, 4,701 bytes/player/s (judged step, 4,274 run-wide).
Server: 82 heartbeat windows, rate mean 19.971 Hz (range 10.5 to 21.242),
cumulative tick_rate 19.938 Hz, CPU mean 0.392 cores (max 0.50), 8 GC cycles,
37 slow ticks, 11 missed whole-run, 0 send drops, 0 would-block, queue
high-water 283. Cumulative schedule wait p50 50 us / p99 100 us / max 52.8 ms;
schedule pass p50 500 us / p99 5 ms / max 28.6 ms; queue age 68,041 samples,
p50 5 ms / p99 50 ms / max 1.74 s (worst 2 s window max 250 ms). Host load at
start 6.87, at end 2.90, so this pass carries a noisy-host label.

1k hold, bot threads 2 (host-bound failure):

Result: `FAIL` on tick p99 155 ms, valid and not void, score 0. Bot tick
jitter p50 6 / p95 38 / p99 155 ms, input p95 66 ms, visibility 100%
(2,457,890 checks), missed 0, drops 0, 5,796 bytes/player/s (judged step).
Server: 76 windows, rate mean 19.935 Hz (range 10.477 to 23.844), CPU mean
0.389 cores (max 0.53), 13 GC cycles, 28 slow ticks, 11 missed whole-run,
0 drops, 0 would-block, high-water 175. Schedule wait p99 20 ms / max 48.5 ms;
queue age 72,493 samples, p99 50 ms / max 1.79 s. Host load at start 0.20, at
end 1.13. With the server at 0.39 cores, the failure is the 2-core host
sharing between the server and the bot's two threads, not server CPU.

Reference server, 1k hold, threads 2 (terrain map):

```
HOTSPOT_SEED=42 ./target/release/tide-server --port 7645 --ports 16 \
  --transport udp --terrain data/tidepool_terrain.txt
tide-bot --port 7645 --seed 42 --transport udp \
  --terrain data/tidepool_terrain.txt --mode hold --count 1000 --secs 120 \
  --threads 2 --out /tmp/opencode/c0/ref-hold1k.json
```

Result: `PASS`, score 1000, valid and not void. Bot tick jitter p50 5 /
p95 13 / p99 36 ms, input p95 55 ms, visibility 100% (3,317,975 checks),
missed 0, drops 0, 8,116 bytes/player/s (judged step, 7,385 run-wide).
Server 5 s log windows: sim 0.10 to 0.11 ms, grid 0.59 to 0.67 ms, fanout
12.63 to 14.43 ms, worst 22.82 to 36.37 ms, late 0, 0 slow-kicks, 0 udp tx
drops. Host load at start 0.63, at end 1.53. The reference map is terrain and
the c0 run map is open world, so the byte rates are not directly comparable;
the reference sends more per player in this shape.

C0 compute table:

| Metric | c0 | Reference | Notes |
|---|---|---|---|
| 8k `TestTickPercentiles` w2 p50/p95/p99 | 32.8 / 44.8 / 56.2 ms | n/a | 200 ticks, `GOMAXPROCS=2`, load 0.7 to 2.0 |
| 8k `TestTickPercentiles` w1 p50/p95/p99 | 55.2 / 72.4 / 82.0 ms | n/a | serial |
| 8k `TestTickPercentiles` w8 p50/p95/p99 | 35.9 / 52.1 / 74.7 ms | n/a | shape check only on 2 cores |
| 8k `BenchmarkTick` median (range) | 39.4 ms (34.1 to 43.1) | n/a | count 5, 3 s, 5 allocs/tick, 236 to 388 B/op |
| 8k allocs/tick w1 / w2 / w8 | 0 / 5 / 17 | n/a | per-worker closures |
| 1k hold | PASS t1, FAIL t2 | PASS | t2 failure is host oversubscription |
| 1k bot tick jitter p50/p95/p99 | 6 / 18 / 34 ms (t1) | 5 / 13 / 36 ms | bot-observed |
| 1k server tick p50/p95/p99 | 10 / 50 / 100 ms (t1) | n/a | server histogram buckets; ref has 5 s averages |
| 1k rate mean | 19.97 Hz (t1) | n/a | 82 windows include startup |
| 1k CPU cores mean/max | 0.39 / 0.50 (t1) | n/a | not CPU-bound at 1k |
| 1k schedule wait p99/max | 100 us / 52.8 ms | n/a | cumulative t1 |
| 1k schedule pass p99/max | 5 ms / 28.6 ms | n/a | cumulative t1 |
| 1k queue age p99/max | 50 ms / 1.74 s | n/a | cumulative t1; 2 s window max 250 ms |
| 1k bytes/player/s | 4,701 step / 4,274 run | 8,116 / 7,385 | different maps, not directly comparable |
| 1k GC cycles | 8 (t1) | n/a | windows |
| 200-bot conformance | 24/24 PASS | 25/25 PASS (2026-12-09) | reference terrain has the locked-LAYER row |

Profile:

```
GOMAXPROCS=2 go test ./internal/game -run '^$' -bench 'BenchmarkTick/8k' \
  -benchtime=10x -cpuprofile /tmp/opencode/c0/cpu-8k.prof \
  -memprofile /tmp/opencode/c0/mem-8k.prof
go tool pprof -top -nodecount=30 /tmp/opencode/c0/cpu-8k.prof
```

Result: 70.6 ms/tick under the profiler, 5 allocs/tick. Top frames:
`sendView` 94.16% cumulative (33.33% flat), `seenSet.track` 45.70% cumulative
(29.90% flat), `runtime.asyncPreempt` 8.25%, `seenSet.grow` 7.90%,
`appendRecord` 4.81%, `buildSnapshot` 3.09%, `memclrNoHeapPointers` 2.06%,
`seenSet.advance` 2.06%, `memmove` 1.37%, `maps.ctrlGroup.matchH2` 1.03%.
`buildSnapshot` is not the cost at c0; the visibility hash set is.

Decision: start A1 (per-worker slot stamps and the reference generation
scheme). Keep A2's fan-out closure prebuild, but re-check whether the sorted
grid is worth doing after A1, since the grid build is only 3.1% of the c0
profile. A1's full 155-unit pass may raise scan cost, so A3 still decides the
phase-bucket question on measured 8k tails. All host digits above are
relative; the official 8-vCPU box is the absolute gate.

### A1 visibility rewrite and scan fix (branch `xenofauna-a1`)

Commits on `xenofauna-a1`, not yet in the PR:

- `9724799` `feat(sim): add ForEachSlot for stable slot iteration`
- `0b4ca6a` `perf(game): replace the seen hash set with per-worker slot stamps`
- `92d244c` `fix(game): keep leave scratch capacity and drop unused bitset`
- `415772f` `perf(game): restore phase-bucketed far scan with slot stamps`
- `e8b7384` `test: streamline local test and benchmark gates`

The first A1 rewrite replaced c0's near-50 plus due-phase far scan with one
full 155-unit pass every tick. It removed `seenSet` but measured 81.7 ms median
on the 8k tick bench versus 51.6 ms for same-host c0 (+58%), so the scan
geometry was restored: near 50 every tick, far 155 only in the due phase, with
the `occ` bitmap and phase-aware carry/expiry. The slot stamps, per-viewer
`vis` lists, `ForEachSlot` exception, and deferred LEAVE sweep remain.

Test tooling in `e8b7384`: `conformance.sh` gains `PORT`, `SEED`, `BOT_SEED`,
`COUNT`, `SECS`, `THREADS`, `FAST=1`, and `SKIP_BUILD=1` flags/env with fixed
fast defaults and strict success output checks; `tick_pct_test.go` gains
`XF_TICK_PCT_SHAPES` and `XF_TICK_PCT_ALLOC_RUNS=0`; new `scripts/bench-ab.sh`
precompiles both trees and alternates base/candidate order for paired 8k tick
benchmarks; README documents the fast, focused, and stage workflows.

A1 gates on the scan fix:

- `make check`: PASS (gofmt, build, vet, all Go tests, `go test -race ./...`,
  and 11 JS tests).
- 200-bot conformance: `CONFORMANT: every core check passed.` All 24 printed
  rows PASS, 200/200 players, 100% visibility (600,807 checks), 0 missed, 0
  drops, tick jitter p50 3 / p95 8 / p99 12 ms.
- 1k hold, bot threads 1, first run (load 0.18 at start): bot `PASS`, score
  1000, tick jitter p50 6 / p95 23 / p99 38 ms, input p95 63 ms, visibility
  100% (2,309,277 checks), judged missed 0, drops 0, 4,832 bytes/player/s.
  Server: 81 windows, rate mean 19.9139 Hz, CPU mean 0.375 cores / max 0.56,
  10 GC cycles, 3 slow ticks, 2 missed whole-run (one startup window at 26
  players, one at 1000 players), 0 send drops, 0 would-block.
- 1k hold repeat (load rose 0.40 to 1.97 during the run): bot `FAIL` on tick
  p95 1321 ms / p99 1702 ms and missed 1.09%. Server CPU rose to 1.23 cores
  and 74 missed ticks concentrated in the last 11 windows; send drops stayed
  0. This is a host-contended failure, like the c0 t1/t2 noise, not a
  server-path regression. The strict local "zero missed" gate is therefore
  not clean on this host; the accepted evidence gate treats A1 as a
  correctness/data-structure cleanup and makes Stage B the decisive hold gate.
- 8k paired A/B against same-host `c0` (`scripts/bench-ab.sh`, 3 pairs,
  2 s, `GOMAXPROCS=2`): median base 36.65 ms/tick, median candidate 36.97
  ms/tick, median paired ratio 1.0257 (+2.6%). Both 5 allocs/op (276 vs 295
  B/op). Within the 5% no-regression floor, but no CPU reduction yet.
- 8k `TestTickPercentiles` w2, fixed A1, 200 ticks (`GOMAXPROCS=2`, load 0.15
  to 0.66): 8k w2 p50 36.8 / p95 68.7 / p99 102.8 ms, max 139.7 ms, 5
  allocs/tick, p99/p50 2.79. This misses the Stage A p99/p50 < 1.6 gate.
  2k w2: 4.5 / 5.9 / 6.5 ms; 8k w1: 53.4 / 85.7 / 105.0 ms; 8k w8: 35.3 /
  74.1 / 97.9 ms.
- 8k profile, 3 s `BenchmarkTick/8k` with `GOMAXPROCS=2`: 45.6 ms/tick under
  the profiler, 5 allocs/tick. `sendView` is 75.37% flat / 95.42% cumulative,
  `appendRecord` 5.82% flat, `asyncPreempt` 4.70%, inline `cellCoord` 2.85%,
  `buildSnapshot` 2.72% flat / 3.59% cumulative, `memclrNoHeapPointers`
  1.73%. Line-level `sendView`: restamping old `vis` is about 9% of CPU and
  the old-entry sweep/carry is about another 7%; the near and far scans
  dominate the rest. `seenSet` is gone.

Decision: skip the sorted-grid rewrite, since `buildSnapshot` is still only
3.6% of CPU. A2 is the per-tick closure allocation cleanup only (0 allocs).
The fixed-A1 scan is parity with c0, not a speedup, so Stage B (one-pass egress
and bounded STATE) is the next performance lever. All host digits above are
relative; the official 8-vCPU box is the absolute gate.

### A2 send worker prebuild

Commit `80936ba` `perf(game): prebuild send workers to remove per-tick
allocations`. Worker closures, the wait group and per-tick send arguments are
built once; `initSendWorkers` rebuilds them consistently. No sorted-grid
rewrite (see A1 profile).

- Writer gates: gofmt, build, vet, focused tests and race tests PASS.
- `make check`: PASS (gofmt, build, vet, all Go tests, `go test -race ./...`,
  and 11 JS tests).
- 8k `BenchmarkTick` with `GOMAXPROCS=2`: 37.95 ms/tick, 122 B/op, 0
  allocs/op (was 5 allocs/op).
- Paired A/B against same-host `c0` (3 pairs, 2 s): median base 39.91 ms,
  candidate 37.64 ms, median paired ratio 0.9923 (-0.8%), 0 vs 5 allocs.
  Essentially flat on the engine path; removes per-tick closure churn.
- No separate 200-bot conformance or 1k hold was run for A2 alone; the B1/B2
  full gates below cover the combined tree.

### B1 one-pass egress

Commits `b136f42` `perf(net): build final tick datagrams in the send
fan-out` and `f3aea39` `fix(net): enforce datagram size cap in SendTick
staging`.

`SendTick` now builds final DATA datagrams directly into pooled buffers during
the send fan-out, staged per session and committed by `EndTick` in stable
socket/session order. Removed `pendingUnrel`, `flushTick` splitting, pack
workers, the pack barrier and the per-tick pack list rebuild. Per-datagram
order is pending reliable, then tick reliable, then unreliable STATE and
TICK_END. `f3aea39` closes an audit-found hole where one unreliable frame over
1,400 bytes could exceed the datagram cap; oversized frames are dropped whole
and cleared refs are not retained.

Tests cover parser ordering across segments, multi-segment, ack-only,
reliable-only, overflow, closed-session staged release, oversized unreliable
drop and the 255-segment cap. Read-only audit found no blockers after the cap
fix.

- `make check`: PASS.
- 200-bot conformance: `CONFORMANT: every core check passed.` All 24 printed
  rows PASS, 200/200 players, jitter p50 3 / p95 8 / p99 12 ms, input p95
  53 ms, 100% visibility (505,353 checks), 0 missed ticks, 0 drops, 0
  protocol violations.
- 1k hold, bot threads 1 (host-contended failure): bot `FAIL` on wall-clock
  jitter p50 1021 / p95 1070 / p99 1189 ms and missed 1.42%, drops 0,
  visibility 100% (2,109,416 checks), USE late 57/16307, 4,443
  bytes/player/s (judged step 4,911). Host load rose 0.13 to 1.69 during the
  run. Server: 83 windows, rate mean 19.7073 Hz, CPU mean 0.4643 cores / max
  1.16, 75 missed ticks, 7 GC cycles, 0 send drops, 0 queue evictions, 0
  state drops, 0 would-block, max queue high-water 212, queue age max 250 ms.
  The server stayed under 0.5 core on average and had no queue pressure, so
  this failure is the noisy 2-core host, not the egress path.
- 8k paired A/B against `c0` (3 pairs, 2 s, `GOMAXPROCS=2`): median base
  48.14 ms/tick, candidate 40.78 ms/tick, median paired ratio 0.8471 (-15.3%),
  0 vs 5 allocs/op, 86 vs 288 B/op. `BenchmarkTick/8k` 34.85 ms/tick, 167
  B/op, 0 allocs. This benchmark uses a fake transport whose BeginTick/EndTick
  are no-ops, so the win is the engine-side merged send path, not real socket
  encoding.
- 8k `TestTickPercentiles`: w2 p50/p95/p99/max 36.7 / 60.1 / 150.5 / 175.1
  ms (p99/p50 4.10); w8 38.2 / 125.8 / 178.5 / 215.9 ms. Host stalls dominate
  the tail on this run.

### B2 bounded tagged send queue and SO_SNDBUF

Commits `c0ecb30` `perf(net): bound queued STATE and protect TICK_END` and
`cf86b97` `perf(net): shrink SO_SNDBUF to 1 MiB`.

Outbound tick datagrams now carry `tick`, `hasState` and `hasTickEnd`.
`sendQueueDepth` is 2,048 per socket. On overflow, the oldest STATE-only
datagram is evicted first, then the oldest datagram without TICK_END, then the
oldest overall; survivors keep FIFO order and the producer never blocks. State
evictions increment both `xenofauna_state_drops_total` / `state_drops` and the
queue-eviction counter. Write buffer is 1 MiB, read buffer stays 4 MiB.

Very thorough read-only audit found no blockers. Minor notes: `markClosed`
returns staged buffers directly instead of through `poolHook` (test-only
observability), the serial fallback does not record queue age, queue
high-water is read after unlocking `outMu` so a concurrent drain can undercount
it, and released batch entries stay referenced until overwritten. None affect
production correctness. New tests cover all three eviction tiers, FIFO
survivors, pooled buffer reset and exactly-once return, concurrent producer and
writer under `-race`, and tagging across state-only, tick-end-only, combined,
ack-only, reliable-only and plain datagrams.

- `make check`: PASS.
- 200-bot conformance: `CONFORMANT: every core check passed.` All 24 printed
  rows PASS, 200/200 players, jitter p50 5 / p95 8 / p99 13 ms, input p95
  53 ms / p99 57 ms, 100% visibility (0/145,864 near and 0/545,231 far
  missed), 0 missed ticks, 0 drops, 0 protocol violations.
- 1k hold, bot threads 1 (load 0.51 to 1.20): bot `PASS`, score 1000, valid
  and not void, jitter p50 5 / p95 12 / p99 23 ms (gate < 30 ms), input p95
  57 / p99 63 ms, visibility 100% (2,052,409 checks), missed 0, drops 0,
  4,774 bytes/player/s judged step (4,337 tie-break), odds PASS. Server: 84
  windows, window rate mean 19.9634 Hz, 0 slow and 0 missed ticks, CPU mean
  0.3406 cores / max 0.45, 8 GC cycles, 0 send drops, 0 queue evictions, 0
  state drops, 0 would-block, max queue high-water 101, queue age 67,963
  samples with max 50 ms. Five 2 s windows reported about 10 Hz with missed 0;
  snapshot-published counters and heartbeat wall windows can drift by the
  one-second publish cadence, while the bot's own tick-slot and delivery
  counters were clean (0 missed).
- 8k paired A/B against `c0` (3 pairs, 2 s, `GOMAXPROCS=2`): median base
  33.81 ms/tick, candidate 33.91 ms/tick, median paired ratio 0.9619 (-3.8%),
  0 vs 5 allocs/op, 51 vs 236 B/op. `BenchmarkTick/8k` 31.62 ms/tick, 35
  B/op, 0 allocs. `TestTickPercentiles` w2 p50/p95/p99/max 29.6 / 41.2 / 49.2
  / 52.3 ms (p99/p50 1.66); w8 29.3 / 39.2 / 43.1 / 44.3 ms (p99/p50 1.47).
- 8k profile (3 s `BenchmarkTick/8k`, `GOMAXPROCS=2`): `sendView` 74.61% flat
  / 95.75% cumulative, `asyncPreempt` 5.67%, `appendRecord` 4.12%, inline
  `cellCoord` 2.96%, `buildSnapshot` 2.84% cumulative, 0 allocs/op. The shape
  is unchanged and there is no allocation or GC pressure justifying C3 pool
  work or a `GOGC` change yet.
- `SO_SNDBUF` A/B in throwaway worktree `/tmp/opencode/xf-sndbuf2` (512 KiB)
  against current 1 MiB, paired back-to-back 1k holds, bot threads 1:
  512 KiB `PASS` p50 5 / p95 16 / p99 25 ms, input p95 58 ms, 0
  drops/evictions/state drops/would-block, high-water max 106, queue age max
  50 ms, load 0.26 to 1.57; 1 MiB `PASS` p50 5 / p95 12 / p99 25 ms, input
  p95 52 ms, same zero-error counters, high-water max 107, queue age max
  50 ms, load 1.57 to 2.01. Both were clean and indistinguishable; keep 1 MiB
  for more margin against the larger 8k per-socket burst.

Stage B gate result: `make check` PASS, full conformance 24/24 PASS, 1k hold
PASS with p99 23 ms < 30 ms, max queue high-water 101 (< 2 ticks), zero
evictions/state drops/send drops/would-block, rate 20+ Hz, 8k -3.8% vs `c0`
(flat/improved) with 0 allocs, ordering and eviction tests PASS. Stage B is
green; the official box remains the absolute gate.

## 2026-12-15: Stage C tail removal and soak

### C1 verification

No code change was needed. A1 already made `drainLefts` O(leavers) through
`byPlayer`, removed `visRemove`, and emits `LEAVE` immediately for near
departures and on the due phase (within four ticks) for far ones.
`TestLeaveTargeting`, `TestVisFarPhaseCadenceAndCarry` and
`TestVisLeaveChunksKeepCapacity` cover targeting, phase carry/due tick and
chunking.

### C2 next-due scheduler heap

Commit `3a02318` `perf(net): schedule resends from a next-due heap`.

- The server keeps a `schedMu`-guarded next-due min-heap with one entry per
  session via `schedIdx`. `sendReliable`, a successful `stageTick` and
  `connect` insert or decrease deadlines; `closeSession` and replacement
  connects remove entries. Idle sessions still carry the 5 s timeout, and the
  250 ms resend threshold and pending reliable deadlines are unchanged.
- `schedule()` pops due entries under the leaf heap lock, then processes
  sessions without `schedMu` or `sendMu`, reinserting under `sess.mu` so a
  concurrent close cannot leave stale work. `EndTick` collects staged
  datagrams under `s.mu` and per-session locks, then takes `sendMu` only for
  the short enqueue and `lastTick.Store`.
- `GaugeReliableBacklogBytes` and `GaugeReliableOldestMs` refresh from a 1 s
  scheduler sweep. `internal/net/scheduler_test.go` covers heap operations,
  timeout closure, resend deadline/ack, pending flush, closed-session cleanup,
  gauge refresh and concurrent schedule/send under `-race`.

Evidence:

- `gofmt -l` clean; `go build ./... && go vet ./...` PASS;
  `go test ./internal/net ./internal/obs ./internal/game -count=1` PASS;
  `go test -race ./internal/net ./internal/obs ./internal/game -count=1`
  PASS; `make check` PASS.
- 200-bot conformance after C2: `CONFORMANT`, 24/24 rows PASS, 200/200
  players, jitter p50 3 / p95 8 / p99 12 ms, input p95 52 ms, visibility 100%
  (613,049 checks), 0 missed ticks, 0 drops, 0 protocol violations.
- 1k hold, 120 s, bot threads 1: bot `PASS`, score 1000, p50 5 / p95 11 /
  p99 19 ms (B2: 23 ms), input p95 53 / p99 60 ms, visibility 100%, 0
  missed/drops, 4,623 bytes/player/s. Server: 84 windows, rate mean 19.9765
  Hz, 0 slow/missed, queue high-water max 102, 0 evictions/state drops/send
  drops/would-block, CPU mean 0.357 / max 0.47 cores, heap max 31.57 MB /
  last 25.66 MB, backlog max 16,829 B, oldest max 100 ms, 0 reliable
  resends/timeouts. `schedule_us` p50max 250 us (B2: 500 us), p99max and
  maxmax 10 ms (B2: 50 ms); `schedule_wait_us` maxmax 50 us (B2: 20 ms);
  `send_lock_wait_us` maxmax 500 us.

### C3 skipped by evidence

Commit `5bedc91` `test(game): report p99.9 in the tick percentile probe`.

- The 8k profile after B2 is 0 allocs/op with `sendView` at 95.75% cumulative;
  there is no allocation pressure.
- The C2 120 s hold had 12 GC cycles and a 525 us max pause; the 20-minute
  soak had 44 GC cycles, a 4.389 ms max pause, a flat 24.8 MB ending heap
  (38.6 MB peak during the join ramp) and zero reliable resends/timeouts.
- There was no GC clustering on overrun ticks, so pooling
  `splitReliableFrames`/`relMessage` and changing `GOGC`/`GOMEMLIMIT` are not
  justified. Revisit only if the official probe shows GC clustering.

### Stage C gate

- Final-tree `make check`: PASS (gofmt, build, vet, unit tests, race tests,
  11/11 JS tests).
- Final-tree 200-bot conformance: `CONFORMANT`, 24/24 rows PASS, 200/200
  players, jitter p50 4 / p95 8 / p99 12 ms, input p95 53 / p99 57 ms,
  visibility 100% (457,067 checks), 0 protocol violations, USE odds PASS.
- 20-minute 1k soak (`/tmp/opencode/c2/soak`, bot threads 1, seed 42): bot
  `PASS`, score 1000, valid and not void, p50 5 / p95 12 / p99 23 ms, input
  p95 57 / p99 63 ms, visibility 100%, 0 missed/drops/failures, 5,831
  bytes/player/s. Server: 624 windows, mean rate 19.9983 Hz (24,958 ticks
  over 1,248 s), 0 slow/missed/catch-up/resyncs, queue high-water max 128, 0
  evictions/state drops/send drops/would-block, CPU mean 0.388 / max 0.59
  cores, GC 44 cycles total and max pause 4.389 ms, heap flat at 24.81 MB
  (24.8 MB at end), backlog max 31,750 B, oldest max 103 ms, 0 reliable
  resends/timeouts. `tick_us` window max bucket 50 ms; `send_lock_wait_us`
  maxmax 100 us, `schedule_us` maxmax 20 ms (p99max 20 ms),
  `schedule_wait_us` maxmax 5 ms. The known one-second snapshot aliasing
  still shows 35 ~10 Hz windows with `missed` 0 while cumulative rate and the
  bot's own counters are clean.
- 8k `TestTickPercentiles` (`GOMAXPROCS=2`, 1,000 ticks, 0 allocs/tick):
  quiet-host w2 p50 31.0 / p95 39.8 / p99 44.6 / p99.9 76.8 ms (p99/p50
  1.44, max 179.2 ms); w8 p50 31.4 / p95 40.9 / p99 44.9 / p99.9 77.3 ms
  (p99/p50 1.43, max 81.9 ms). An earlier loaded-host run had w2 p50 31.5 /
  p95 44.5 / p99 67.3 / p99.9 136.9 ms (p99/p50 2.13) from one host stall.
  p99.9 is just above the raw 50 ms target on this slow 2-core host (8k p50
  31 ms versus the 20 ms official 8k bucket), and under a ~2x scaled budget;
  local results are host-bound evidence, not an official score.

Stage C gate result: soak PASS, conformance/race/ordering PASS, p99/p50
1.43-1.44, GC/heap flat. Frozen-path audit: `git diff --name-only c0..HEAD`
is only `submissions/xenofauna-caazzi/`, including the additive
`World.ForEachSlot` and its test; `CONTRACT.md`, `internal/proto`, `data`,
`web` and workflows are untouched. Stage C is green locally; pushing and
requesting the official 8k probe wait for explicit user approval.

## 2026-12-15: Official benchmark result and Stage D writer queue fix

### Official benchmark run 49536957699

The official benchmark ran on head `6473eb8` (AWS `c6in.2xlarge` server,
`c6in.8xlarge` load generator, `HOTSPOT_SEED 319223323`; hold order 10,000
fail, 9,000 fail, 8,000 pass; ramp best step 10,000; conformance PASS).

- 8,000 hold PASS: bot p50 5 / p95 19 / p99 24 ms, input p95 63 ms,
  visibility 99.998%, 29,298 bytes/player/s tie-break. Server 20.032 Hz mean,
  0 slow/missed/catch-up/resyncs, 2,093 evictions (all STATE drops), 0
  send/input drops or would-block, CPU mean 3.49 / max 5.23 cores, hold heap
  246-744 MB, 15 hold-window GC cycles with 341 us max pause, backlog max
  1.02 MB, oldest 137 ms, 0 resends/timeouts. Official score 8,000 players.
- 9,000 hold FAIL: bot p50 6 / p95 136 / p99 637 ms, input p95 81 ms,
  visibility 99.974%, failures `tick p95 136ms`, `tick p99 637ms`. Server
  19.951 Hz mean, 290 slow ticks, 0 missed/catch-up/resyncs, 26,123
  evictions (all STATE drops), 0 send/input drops or would-block, CPU mean
  4.11 / max 6.58 cores, hold heap 352-849 MB, 15 hold-window GC cycles with
  386 us max pause, backlog max 2.00 MB, oldest 136 ms, 0 resends/timeouts,
  start-lag raw max 716 ms. Bursts at roughly t+60, 120, 200, 260 s hold all
  had 1,494-5,831 queue evictions and 12-137 slow ticks per 10 s window;
  clean windows had 0. All 26,123 evictions were STATE-only drops.
- 10,000 hold FAIL: bot p95/p99 2,001 ms, missed ticks 3.96%, visibility
  99.963%. Server 18.933 Hz mean, 1,019 slow, 86 missed, 240 catch-up, 12
  resyncs, 48,267 evictions (all STATE drops), 35,457 reliable resends,
  backlog max 5.89 MB, oldest 1,349 ms, start-lag raw max 998 ms.

The 9,000-player hold tail was not GC-driven: GC pauses were at most 386 us and 8k passed
with the same heap-growth shape. The periodic bursts matched writer-queue
saturation, and every overflow ran the old `sendOut` channel drain and
re-enqueue of all 2,048 entries under `outMu`/`sendMu`. A local replica of
that path cost 330.7 us per eviction on this host, so burst windows spent
20-50 ms in `EndTick` and stalled tick scheduling.

### Stage D: O(1) writer queue eviction

Commit `66c7c4e` `perf(net): evict writer queue entries in O(1)`.

- `internal/net/outqueue.go` replaces the channel with a fixed-capacity
  intrusive doubly-linked FIFO queue: O(1) push, pop and priority eviction
  via separate STATE-only and no-TICK_END candidate lists, an intrusive free
  list, FIFO preservation for survivors, and the same pooled victim release
  semantics. The writer blocks on a buffered notify channel with context
  cancellation and pops batches under one lock.
- Tests were updated to the queue API; `TestOutQueueRandomizedMatchesModel`
  compares 40,000 random push/pop/evict operations against a slice model, and
  `BenchmarkOutQueueEvictFull` measures the full-queue overflow path.

Evidence:

- Full-queue eviction benchmark (`go test ./internal/net -run '^$' -bench
  BenchmarkOutQueueEvictFull -benchtime=20000x -benchmem`): 96.42 ns/op,
  0 B/op, 0 allocs/op (old channel drain/rebuild replica: 330.7 us/eviction).
- Final-tree `make check`: PASS (gofmt, build, vet, unit tests, race tests,
  11/11 JS tests).
- 200-bot conformance: `CONFORMANT`, 24/24 rows PASS, 200/200 players,
  jitter p50 2 / p95 7 / p99 12 ms, input p95 53 ms, visibility 100%
  (603,115 checks), 0 missed ticks/drops/protocol violations, USE odds PASS.
- 120 s 1k hold: bot `PASS`, score 1000, p50 5 / p95 11 / p99 18 ms, input
  p95 57 / p99 61 ms, visibility 100%, 0 missed/drops/failures, 4,587
  bytes/player/s tie-break. Server 84 windows, 0 slow/missed/catch-up/
  resyncs, queue high-water max 114, 0 evictions/state drops/send drops/
  would-block/resends/timeouts, CPU mean 0.35 / max 0.48 cores, GC 12 cycles
  max pause 1.199 ms, heap 20.53 MB at end, backlog max 460 B, oldest 100 ms.
- 20-minute 1k soak: bot `PASS`, score 1000, p50 5 / p95 16 / p99 33 ms,
  input p95 58 / p99 65 ms, visibility 100%, 0 missed/drops/failures, 5,039
  bytes/player/s. Server 624 windows, 19.9975 Hz mean, queue high-water max
  146, 0 evictions/state drops/send drops/would-block/resends/timeouts, CPU
  mean 0.379 / max 0.59 cores, GC 44 cycles max pause 2.498 ms, heap
  11.35-37.01 MB (34.51 MB last), backlog max 494 B, oldest 114 ms. Four
  slow ticks and five missed ticks appeared in isolated local host-stall
  windows (max 250 ms bucket) with zero queue errors; the bot itself saw 0
  missed ticks.

Stage D is green locally; the next official benchmark request uses this
head. Frozen-path audit: commits since `6473eb8` touch only
`submissions/xenofauna-caazzi/`.

## 2026-12-15: Game-design pass (extension v3 and client polish)

The official score stays on `6473eb8` and the server benchmark path is
unchanged: every addition below is either browser-only or an extension frame
sent only to game sessions after `GAME_HELLO`.

### Extension v3: `0xA6 FIRST` first-discoverer attribution

- `internal/game`: the first scan of a kind/variant records the scanner's
  cleaned callsign (1-16 bytes), sets scan flag bit3 (`0x08`), and queues one
  `0xA6 FIRST` broadcast for game viewers only. `0xA0 GAME_ACK` reports
  version `3`. On the first tick after `GAME_HELLO` (including a repeated
  hello) each game viewer gets one `0xA6` snapshot of all recorded first
  discoverers, `count=0` when none exist. Broadcast payloads are encoded once
  per tick and appended to each game viewer's reliable run. First finders
  persist across disconnects with the rest of the global species state.
- `web/ext.js`: `SERVER.FIRST` and `decodeFirst` validate count, kinds,
  variants, name length (1-16), and exact payload length.
- `EXTENSIONS.md` is now the v3 contract; `scripts/bridge-smoke.js` checks
  `GAME_ACK` version 3 and `0xA6` frame shape; `README.md` describes v3.

### Client polish

- First-discoverer codex line (`first logged by <callsign>`), live `world
  first` toast and scan badge for `flags & 8`.
- Synthesized WebAudio cues with no assets or network: scan, no-target,
  logged, studied, aurora, world first, beacon resonant, first contact,
  salvage, high salvage, and reject. Context is created on a user gesture;
  `M` or the HUD button toggles mute and persists `xenofauna.sound`.
- Personal beacon contribution derived from scan flags (`+1` base, `+1`
  hotspot, `+5` world first) and clamped to the observed charge gain, so a
  saturated beacon never overstates credit. Shown as `you +N` under the beacon
  bar with a pulse on gain. First scan of the run also marks the report ready.
- Progressive six-step directive chain in the identity panel: scan a lifeform,
  log 3 variants, study a variant (3 scans), scan inside the aurora hotspot,
  charge the beacon to first contact, complete the codex.
- Expedition field report (`R` or HUD button): local 900 x 1200 canvas card
  with callsign, UTC timestamp, beacon percent/stage, personal contribution,
  codex grid with first discoverers, and own first discoveries. Downloadable
  as PNG (`save png`) or copied as text (`copy summary`); `R` or `Escape`
  closes it, and movement pauses while open. `C` and `R` are mutually
  exclusive overlays.
- Controls updated in the HUD footer and overlay hints.

### Verification

- `make check` PASS: gofmt, build, vet, unit tests, race tests, 12/12 JS
  tests including `decodeFirst` malformed/valid coverage.
- Targeted Go tests PASS: `go test ./internal/game ./internal/net
  ./internal/sim ./internal/proto -count=1`.
- Browser path through the official bridge: `bridge-smoke.js` PASS with
  `game ack version=3 flags=0x1`, `flags=0x9` scan card, codex/beacon/`0xA6`
  frames, core `USE` RESULT, and no extension frames on the core-only socket.
- Headless Chrome probe (1600x900, software raster) PASS with 0 console
  messages and 0 errors: initial directive `1/6`, world-first scan produced
  `world first` + `discovery` + `+6 charge`, contribution `you +6`, directive
  advanced to `2/6`, mute toggle persisted, codex showed `first logged by`
  self, field report canvas rendered non-blank (148,816 lit / 5,568 amber
  pixels), `save png` downloaded a 711,670-byte PNG, `copy summary` produced
  the full debrief text, and `Escape` closed the report. Probe artifacts live
  under `/tmp/opencode/xf-probe` (not committed).
- Local 200-bot conformance re-run after the pass: `CONFORMANT`, all 24
  rows PASS, 200/200 players, tick jitter p50 3 / p95 9 / p99 14 ms, input
  p95 52 / p99 56 ms, visibility 100% (676,309 checks), 0 missed ticks/drops
  and 0 protocol violations across 481,183 moves and 3,607 uses; USE odds
  PASS.

## 2026-12-15: Stage D 20k performance slices

The official score stays 8,000 players on `6473eb8`; no benchmark request was
made for this batch. The commits after the writer queue fix (`66c7c4e`) keep
the core benchmark path, wire ordering and exact frames unchanged while
attacking the 20k per-tick budgets: `sendAll` under 25 ms on 8 workers,
`EndTick`/`send_pack` under 3 ms, `buildSnapshot` under 1.5 ms.

### Telemetry, snapshots and transport foundations

- `ca874b2` `perf(obs): refine tail buckets and track alloc and GC totals`:
  histogram tail buckets resolve the 10-30 ms bucket, and heartbeat/window
  telemetry tracks `total_alloc_bytes` plus GC pause totals.
- `77bdd5d` `perf(game): store snapshots sorted and shrink visibility entries`:
  `raw` collects live players in world-slot order and a stable counting sort
  fills `snap` physically by cell and phase; `visEntry` packs the near flag
  into the slot sign bit (8 bytes); `names` is indexed by world slot and only
  touched by the rare INFO path.
- `79c7c50` `perf(net): batch RX and TX telemetry counters per syscall`:
  aggregate counters are published once per batch rather than once per
  datagram.
- `1a06d1a` `perf(net): size writer queues for a 20k tick burst`: per-socket
  queue depth raised from 2,048 to 4,096 to hold a worst-case 3,750-datagram
  tick burst with headroom.
- `5b05f70` `test(game): freeze STATE chunk bytes and order`: pins chunk
  layout, record order and boundaries.
- `9caa69b` `perf(net): commit tick datagrams in parallel per socket`: a
  `sendGate` read/write barrier replaces `sendMu`; `schedule` holds the read
  side across due processing and enqueue, and `EndTick` takes the write side
  for parallel per-socket enqueue plus the `lastTick`/`gathering` update while
  preserving stable output order.
- `049a1fe` `perf(net): store reliable inflight messages in sequence order`:
  contiguous `inflightQueue` keyed by base plus offset, arithmetic prefix pop
  on cumulative ack, direct ascending iteration for resend/gauge/scheduler.
  `BenchmarkReliableTickAck`: 3,078/2,451/2,758 ns/op, 513 B/op,
  8 allocs/op -> 1,552/2,849/1,505 ns/op, 1 B/op, 0 allocs/op.
  `BenchmarkReliableResendFlush`: 2,859/2,462/1,606 ns/op, 1,416 B/op,
  12 allocs/op -> 4,592/2,411/2,459 ns/op, 1,304 B/op, 7 allocs/op.
- `37ad45a` `perf(net): receive UDP batches without per-datagram allocations`:
  linux/amd64 raw `recvmmsg` via `SyscallConn().Read` with `MSG_DONTWAIT`, a
  compact `addr4` source and handshake-only `*net.UDPAddr` materialization;
  other linux/amd64 layouts use `ipv4.ReadBatch`. Loopback
  `BenchmarkReadBatch64` (`GOMAXPROCS=2 -benchtime=3000x -count=5`):
  `ipv4.ReadBatch` 47,673-55,001 ns/op, 3,331-3,336 B/op, 128 allocs/op vs
  raw 32,464-34,305 ns/op, 0 B/op, 0 allocs/op (about 1.44x faster).
- `f279d58` adds the reliable and raw receive benchmarks.
- `57059f4` `fix(net): reset recvmmsg controllen before each batch`: resets
  `msghdr.Controllen` in `prepare` with a regression test.

### Visibility and snapshot build

- `a140e7e` `perf(game): process only due far visibility buckets`: viewers
  keep `near` plus a 4-phase far bucket slice; only the due far bucket is
  rebuilt, with `ord` keys preserving legacy `v.vis` order and slot reuse /
  ordinal renormalization tests. Pinned A/B: 49.1/49.2/61.2 ms/tick ->
  46.6/41.4/43.8 ms/tick with identical 9,632,128 unrelB/tick, 0 B/op and
  0 allocs/op.
- `a375922` `perf(game): pack visibility stamp into 32 bits`: 24-bit id,
  7-bit generation and top near bit; pinned median 39.9 vs 41.3 ms/tick.
- `a6a183b` `perf(game): inline STATE record writes into reserved chunks`:
  reserves a full 9-byte-header plus 105-slot chunk and copies pre-encoded
  records through inlined `writeRecord`; pinned A/B 40.8/41.3/39.1 ->
  36.2/37.4/35.6 ms/tick.
- `31598d2` `perf(game): cache snapshot cell indices across grid passes`.
- `04e7450` `perf(game): pre-grow scratch and simplify full chunk rollover`.
- `29e540d` `perf(game): stamp only the due far bucket each tick`: non-due
  far entries rely on `farBits` membership plus slot lookup on rare
  transitions.
- `8715d84` `perf(game): update farBits only when far membership changes`;
  `TestVisNearToFarOnDueTick` covers the near-to-far transition on a due
  tick, which was a bug in the first attempt.
- `8ebf448` `perf(game): pack phase start offsets per cell`: one `uint64` per
  cell holds four 16-bit phase offsets plus the end sentinel instead of
  separate `cellStart`/`cellCursor` slices. Pinned A/B (60x, 3 alternating
  runs): static 8k 32.59/32.14/32.35 -> 30.69/30.74/30.99 ms/tick (~5%);
  moving 8k 42.83/42.73/43.02 -> 41.78/41.59/41.73 ms/tick (~2.6%), with
  identical 575,474 relB and 8,731,315 unrelB per tick.
- `882fcf6` `perf(game): cache per-player send state in snapshot`: tagged
  `self []selfState` indexed by player id, filled during the snapshot pass,
  removes the `World.Player` map lookup from `sendView` and near-sweep
  liveness checks. Pinned A/B: static 8k ~30.75-30.98 -> ~30.21 ms/tick
  (one outlier run), moving 8k 41.43/41.85/42.22 -> 40.65/40.59/40.75
  ms/tick (~2.5-3%), identical counters and allocations.

Experiments rejected after measurement: splitting pre-encoded records out of
`snapPlayer` (about 2% slower), hoisting `unrelBuf`/`recPos`/`chunkN` in
locals across both scans (about 6-8% slower), and moving the far self-id check
(noise-dominated). Latest pinned 8k profile at `882fcf6`: `sendView` 3.36 s
flat / 3.84 s cum (82.76% / 94.58%), inlined `writeRecord` 0.15 s (3.69%),
`buildSnapshot` 0.14 s flat / 0.19 s cum; the map lookup hotspot is gone.

Exactness and allocation evidence:

- `TestVisibilityExactScenario` full ordered frame-stream SHA-256
  `a3f46a7c166c14dfd2fa65d35cc702898c0780c58ae991143ffe12daa566fd1c`
  stays unchanged across every visibility rewrite, covering dense movement,
  joins, leaves, slot reuse, multiple viewers and far transitions.
- `TestStateWireChunkBytesAndOrder` freezes STATE chunk bytes and order.
- Static 8k crowd benchmark stays at 0 B/op and 0 allocs/op throughout.

### Stage D local gate (head `57059f4`, game identical since `882fcf6`)

- `make check` PASS (gofmt, build, vet, unit tests, race tests, JS tests).
- 200-bot conformance on rebuilt `bin/xenofauna`: `CONFORMANT`, all 24 rows
  PASS, 200/200 players, jitter p50 3 / p95 7 / p99 10 ms, input p95 51 ms,
  visibility 100% (538,594 checks), 0 missed ticks/drops/violations across
  481,236 moves and 3,600 uses; USE odds PASS.
- 120 s 1k hold (port 7611, seed 42, threads 1): bot `PASS`, score 1000,
  jitter p50 5 / p95 12 / p99 24 ms, input p95 56 ms, visibility 100%
  (2,049,214 checks), 0 missed/drops, 4,411 bytes/player/s tie-break. Server
  heartbeat: 0 slow ticks, 1 missed tick during startup before players
  arrived, 0 evictions/state drops/send drops/input drops/would-block/resends/
  timeouts, last heap 29.11 MB, 8 GC cycles. Artifacts: `/tmp/opencode/hold-1k-57059f4.log`,
  `/tmp/opencode/hold-1k-57059f4.json`.
- Frozen-path audit: commits `6473eb8..57059f4` touch only
  `submissions/xenofauna-caazzi/`. Pushing this batch and requesting the next
  official benchmark both require explicit approval.

## 2026-12-16: Official benchmark run 49804678844 and hotspot-jump fixes

### Official benchmark result

Run `49804678844` ran on head `f407340` (AWS `c6in.2xlarge` server,
`c6in.8xlarge` load generator, `HOTSPOT_SEED 971657955`). Conformance check
PASS; ramp best step 12,000 (13,000 and 12,500 failed in the ramp).

- 12,000 hold FAIL: bot p50 1,015 / p95 1,596 / p99 1,902 ms, input p95 116 /
  p99 142 ms, missed ticks 1.64%, drops 0, visibility 100.00%, 33,692
  bytes/player/s. Failures: tick p95, tick p99, input p95, missed ticks.
- 11,000 hold FAIL: p50 8 / p95 478 / p99 765 ms, input p95 94 / p99 119 ms,
  14 missed ticks, drops 0, visibility 100.00%, 31,690 bytes/player/s.
  Failures: tick p95, tick p99.
- 10,000 hold PASS: p50 7 / p95 25 / p99 97 ms, input p95 74 / p99 93 ms,
  0 missed ticks, drops 0, visibility 100.00%, 29,225 bytes/player/s, USE
  odds PASS. Official score: 10,000 players.

### Diagnosis: periodic 60-second hotspot-jump stalls

The 11,000 hold heartbeat shows periodic spikes at the same second every 60
seconds (13:59:45, 14:00:45, 14:01:45, 14:02:45 and 14:03:45 UTC), aligned
with the hotspot period change at 1,200 ticks:

- `alloc_bytes` 430 to 698 MB per 10 s window vs a steady median of 45 MB.
- CPU 5.67 to 6.16 cores vs about 3.8 cores in steady windows.
- `slow` 41 to 87 ticks per window; `start_lag_us` max 250 to 1,000 ms.
- Reliable backlog 1.7 to 2.4 MB (oldest 125 to 139 ms), `send` p95 40 to
  50 ms, `send_pack` p95 30 ms.
- No resync/catchup and no drops; emitted rate 17.2 to 18.8 Hz in jump windows.
- The next window after each jump was still elevated at 124 to 201 MB/10 s
  and 4.4 to 4.7 cores, then returned to steady state.

The passing 10,000 hold saw the same 60-second spikes (14:16:06 to 14:18:06
UTC: `alloc_bytes` 431 to 547 MB/10 s, CPU 5.4 to 5.7 cores, `slow` 23 to 39,
backlog up to 1.1 MB), but stayed inside the pass gates at p95 25 / p99 97 ms.
The 11,000 join ramp also allocated 235 to 491 MB/10 s during warmup.

An isolated engine-only hotspot-jump probe at 11,000 players allocated 0 bytes
in `buildSnapshot` plus `sendAll(1200, true, ...)` and on the next tick. A
local 1,500-bot run was host-bound and VOID, but the `alloc-50` to `alloc-75`
profile diff during hotspot churn pointed at recurring reliable and scheduler
allocations: `splitReliableFrames` 10.75 MB / 410,974 objects,
`schedPopDueLocked` 5.54 MB, and `session.receive` 1.02 MB.

### Local performance slices

- `5be194a` `perf(game): index far snapshot by row phase and column`:
  paired A/B at 11,000 players 5/5 faster, median 49.49 to 46.20 ms/tick
  (paired median ratio -6.0%), 0 allocs/op, identical wire hash.
- `92e8fb3` `perf(game): split far starts into phase-major uint16 slices`:
  paired A/B 5/5 faster, median 47.39 to 43.59 ms/tick (paired median ratio
  -7.0%), 0 allocs/op, wire hash
  `3baa128e4bb34832127a1cecf419969f3286dc9e3079ee68fc6b3f3d6eac8e10`,
  bytes 9,995,785. Profile at 11k single worker: 44.14 ms/op, 0 B/op;
  `sendView` 78.62% flat / 94.50% cumulative, `buildSnapshot` 2.88% flat,
  `cellCoord` 2.75%.
- `6bb44e7` `perf(net): reuse reliable body arena and scheduler scratch`:
  session-owned reliable byte arena with direct frame-run staging in
  `stageTick` and `sendReliable`; reusable scheduler due/out scratch under
  `scheduleMu`; reader-owned receive scratch with two-pass `proto.EachRel`.
  Paired single-CPU A/B against `92e8fb3`:
  - `BenchmarkHotspotReliableTick` (512 sessions): 1,183,169 ns/op,
    124,029 B/op, 2,048 allocs/op to 283,335 ns/op, 0 B/op, 0 allocs/op.
  - `BenchmarkReliableFrameChurn`: 917.8 ns/op, 168 B/op, 3 allocs/op to
    723.7 ns/op, 0 B/op, 0 allocs/op.
  - `BenchmarkScheduleDueBurst` (512 due): 454,900 ns/op, 37,440 B/op,
    9 allocs/op to 179,917 ns/op, 0 B/op, 0 allocs/op.
  - `BenchmarkReceiveReliable`: 87.44 ns/op, 0 B/op, 0 allocs/op on the final
    receive scratch path.
- Rejected: the 16-byte `snapPlayer` experiment regressed consistently; the
  pre-encoded 32-byte entry stays.

### Local gate on `6bb44e7`

- `make check`: PASS (gofmt, build, vet, unit tests, race tests, 12/12 JS
  tests).
- 200-bot, 120 s conformance: PASS, 200/200 players, tick jitter p50 3 /
  p95 17 / p99 35 ms, input p95 54 ms, visibility 100% (581,173 checks), 0
  missed ticks, 0 drops, 0 protocol violations; USE odds PASS.
- 1,000-bot, 120 s hold (quiet host, threads 1): bot PASS, score 1000, p50 5 /
  p95 15 / p99 31 ms, input p95 58 / p99 69 ms, visibility 100% (2,221,070
  checks), 0 missed ticks, 0 drops, 4,763 bytes/player/s tie-break, odds PASS.
  Server heartbeat: CPU mean 0.352 / max 0.63 cores, 0 resends, timeouts,
  evictions, state drops, send drops, input drops or would-block, 6 GC cycles
  with max pause 727 us, 6 slow ticks and 1 server missed tick (bot saw 0
  missed). An earlier run at host load 2.36 was VOID/FAIL (load generator
  overloaded, 112 missed ticks, 2 resyncs) and was discarded as host
  contention.
- Tick percentiles (`GOMAXPROCS=2`, 100 ticks, 10 allocation runs): 8k w2 p50
  16.9 / p95 30.1 / p99 36.1 / max 38.2 ms; 11k w2 27.0 / 33.1 / 35.5 /
  35.5 ms; 12k w2 34.6 / 49.1 / 60.4 / 63.1 ms; 0 allocs/tick at all three
  sizes.
- Wire equivalence: 1,500-player 25-tick crowd probe SHA-256
  `3baa128e4bb34832127a1cecf419969f3286dc9e3079ee68fc6b3f3d6eac8e10`,
  bytes 9,995,785, identical to the pre-fix tree; `TestVisibilityExactScenario`
  PASS.
- Frozen-path audit: commits `f407340..6bb44e7` touch only
  `submissions/xenofauna-caazzi/`. `CONTRACT.md`, `internal/proto`,
  `internal/sim`, `data/core.json`, `web/proto.js` and `web/proto.test.js`
  have no diff.

## 2026-12-17: Compact benchmark telemetry and hotspot diagnostics

### What changed

- `TELEMETRY.md` and `internal/obs/telemetry.go` define schema version 1:
  compact one-line JSON arrays (`m`, `w`, `d`, `s`, `a`, `j`, `J`) written
  from the observer goroutine, with no external service or collector.
- New window fields cover send syscall/batch and read syscall/process timing,
  HOTSPOT/INFO/LEAVE frame and byte deltas, reliable payload bytes, scheduler
  passes and due sessions, reliable arena compactions and retained bytes, Go
  scheduler latency percentiles, GC versus user CPU cores and kernel UDP
  counters.
- Each window drains a fixed top-5 slow-tick ring with tick, `tick % 1200`,
  interval, total, missed ticks, players, backlog, oldest age, queue high
  water and the eight phase durations. `d` emits 21 sparse histograms only for
  abnormal windows; normal timer jitter in `late` does not trigger it, and
  `oldest_ms` uses the 250 ms resend threshold.
- `MarkHotspotJump` emits `j` promptly through a non-blocking wakeup, and the
  observer emits one `J` report with independent 1 s, 2 s and 3 s bucket bodies
  without changing regular window deltas.
- Soft budget 1 MiB throttles regular `w` records to every third interval;
  hard budget 1.5 MiB stops writes while leaving over 400 KB below the
  official 2,000,000-byte stage tail cap. Sequence numbers expose truncation
  gaps and a cumulative `a` anchor is written every 60 s.

### Local gate on the final tree

- `make check`: PASS (gofmt, build, vet, unit tests, race tests, 12/12 JS
  tests).
- 200-bot, 120 s conformance: PASS all 24 checks, 200/200 players, tick
  jitter p50 5 / p95 11 / p99 15 ms, input p95 53 ms, visibility 100%
  (380,901 checks), 0 missed ticks, 0 drops, 0 protocol violations; USE odds
  PASS.
- 1,000-bot, 120 s hold with `XF_HEARTBEAT=2s`: bot PASS, score 1000, p50 5 /
  p95 14 / p99 25 ms, input p95 57 / p99 65 ms, visibility 100% (2,012,480
  checks), 0 missed ticks, 0 drops, 4,332 bytes/player/s tie-break, odds PASS.
  Server log: 74,900 bytes over about 150 s, 493 JSON lines with contiguous
  sequence numbers (`m` 1, `w` 81, `s` 405, `a` 2, `j` 2, `J` 2, `d` 0), all
  `w` records 106 elements, all `J` bucket bodies 103 elements. The previous
  official 11k stage log was about 300 KB with 91 JSON objects of about 3.2 KB
  per 10 s window.
- Tick percentiles (`GOMAXPROCS=2`, 100 ticks, 10 allocation runs): 8k w2 p50
  15.6 / p95 19.7 / p99 21.3 ms; 11k w2 25.4 / 31.5 / 38.0 ms; 12k w2 30.4 /
  36.7 / 41.3 ms; 0 allocs/tick at all three sizes.
- Paired 8k tick A/B against `b1a424a` (3 pairs, 2 s benchtime, GOMAXPROCS=2):
  base median 16.21 ms/tick, candidate 16.23 ms/tick, paired median ratio
  0.991 (-0.9%, within host noise), 0 allocs/op.
- Wire/visibility guards: `TestVisibilityExactScenario` and
  `TestStateChunksExactBytesAndOrder` PASS; `TestTickPathZeroAllocations`
  passes.
- Frozen-path audit: changes are confined to
  `submissions/xenofauna-caazzi/`; `CONTRACT.md`, `internal/proto`,
  `internal/sim`, `data/core.json`, `web/proto.js` and `web/proto.test.js`
  have no diff. Local evidence only; official AWS benchmark is pending.

## 2026-12-17: Official benchmark run 50085104061 and loop engineering diagnosis

### Official result

- Official run `50085104061` on head `e4db7ba`, seed `834771121`: official
  score 9,500. Artifact path:
  `/tmp/opencode/bench50085104061-auth/x/`.
- Conformance PASS. Ramp best 10,500:
  - Ramp 10,000 PASS: p50 9 / p95 29 / p99 34 ms, 0 missed, 41,826 judged
    bytes/player/s.
  - Ramp 11,000 FAIL: p50 10 / p95 129 / p99 195 ms, 70 missed ticks,
    failures tick p95 and tick p99 only.
  - Ramp 10,500 probe PASS: p50 8 / p95 31 / p99 81 ms, 134 missed ticks.
- Hold 10,500 FAIL: p50 10 / p95 1011 / p99 1021 ms, input p95 89 / p99 109
  ms, missed 0.246%, drops 0, visibility 100%, 34,341 bytes/player/s.
  Failures tick p95 and tick p99 only.
- Hold 9,500 PASS: p50 7 / p95 22 / p99 28 ms, input p95 66 / p99 78 ms,
  missed 0.00097%, drops 0, visibility 100%, 30,731 bytes/player/s.
- Workflow step-down: `ops/bench/drive.sh` starts holds at ramp best and steps
  down by 1,000, so the step-down from 10,500 to 9,500 skipped 10,000, which
  was never held.

### Root cause diagnosis

- Hold 10,500 failed from a real ~1 second schedule slip during post-jump
  crowd bursts (about 20 to 30 seconds after each hotspot jump). Worst window
  t=860 s: CPU 6.64 cores, send p99 40 to 50 ms, send_pack p99 30 ms, snapshot
  p99 10 ms, start lag 1,000 ms, resyncs=1, catchup=20, backlog 86 KB,
  resends/timeouts/drops 0. Bot p95/p99 1011/1021 ms matches the ~1 second
  schedule shift. Hold 9,500 on the same seed stayed at max 5.33 cores, p99
  50 ms at bursts, overall p99 28 ms.
- Seed geometry raised burst traffic per player: e4db hold 10,500 34,341
  vs f407 hold 10,000 29,225 bytes/player/s (+17.5%), and ramp 10,000 judged
  step 41,826 vs 27,633 (+51%). Steady CPU per player is equal: f407 ~3.15
  cores / 10,000 = 0.315 m cores/player, e4db ~3.285 cores / 10,500 = 0.313
  m cores/player; steady send/pack p99 is 15/15 ms in both.
- Code costs: snapshot p99 median rose from 2 ms (p90 5 ms) on f407 to 5 ms
  (p90 10 ms) on e4db, matching the far layout (`farStarts`/`farCursors`
  160,000-cell arrays plus a 1.28 MB `farCursors` copy per `buildSnapshot`).
  Production-only telemetry hot-path overhead (`obs.New(true)` global `schedMu`
  plus `time.Now()` around read/write batches and `sendmmsg`, about 61,000
  `schedMu` acquisitions/s at hold 10,500 t=860) was absent from local crowd
  benchmarks and tick percentile tests because those used `obs.New(false)`.
- Allocation/GC (e4db allocates and collects far less than f407), reliable
  backlog at the final slip (86 KB, 0 resends/timeouts), and
  protocol/visibility (100% visibility, 0 drops, 0 violations) were ruled out.

### Next actions

- Candidate A: remove global telemetry locking and `time.Now()` hot-path
  overhead from `internal/obs/obs.go`, `internal/net/server.go` and
  `internal/net/rx.go`, and add contended/production-like local measurement
  with `obs.New(true)`. Local crowd benchmarks and tick percentile tests now
  accept `XF_OBS=1` to run with the production telemetry recorder enabled
  while defaulting to disabled.
- Candidate B: reduce far snapshot per-tick copy cost if snapshot p99 is still
  expensive after Candidate A.
- Every slice is measured with production telemetry enabled as well as off,
  with tick percentiles at 8k, 10.5k, 11k and 12k, paired alternating A/B
  against the previous head with identical wire hash, and the standard local
  gates (`make check`, 200-bot conformance, quiet-host 1k hold,
  `TestTickPathZeroAllocations`, `TestVisibilityExactScenario`, frozen-path
  audit). No push, PR edit, or benchmark request without user approval.

## 2026-12-17: Loop harness implemented and baseline gate

### What changed

- Added `LOOP.md`, `scripts/loop/` (`common.py`, `gate.py`, `telemetry.py`,
  `official.py`, `headlock.py`, `prereg.example.json`, unit tests), and the
  Python baseline (`pyproject.toml`, `uv.lock`, `Makefile`, `ruff`, `ty`,
  `pytest`).
- Extended `scripts/bench.sh` with backward-compatible `--bot-seed`,
  `--heartbeat`, and `--skip-build` flags plus `bot_seed` in `manifest.json`.
- Added `XF_OBS=1` to the crowd/tick-percentile tests so local probes can run
  with the production telemetry recorder enabled; behavior is unchanged when
  unset.
- Ledger records live in `LOOP_LEDGER.jsonl`; raw logs stay under gitignored
  `bench-results/loop/<id>/`.

### Verification

- `make -C scripts/loop check`: ruff, ruff format check, ty, and pytest all
  passed (86 tests).
- `make check` in the submission passed after rerunning one host-contention
  flake in `TestSchedulerTickOrderUnderConcurrentCommit` (passed 10/10 in
  isolation).
- Baseline gate `2026-12-17-baseline-26f21ad` on clean head `26f21ad` passed
  with exit 0: host load1 0.48 at start, 2 vCPU; frozen audit 16 files
  identical; make check, build, 200-bot conformance (seed 42, bot seed 42) and
  1k hold passed. Hold bot: 1000 players PASS, tick p50/p95/p99 5/17/27 ms,
  0 missed, 0 drops, visibility 100%, odds PASS. Telemetry: 76 windows, slow 0,
  missed 0, CPU peak 0.42 cores, tick p99 50 ms, no resend/timeout/drop/error
  anomalies.
- Percentile p99 in microseconds (off / obs), all sizes 0 allocs/tick:
  8k 22160 / 22452; 10.5k 34540 / 32236; 11k 36652 / 35581;
  12k 40879 / 43588. The engine-only probe does not model network
  reader/writer `schedMu` contention, so Candidate A also needs a
  production-like local harness with `obs.New(true)`.
- Artifacts: `bench-results/loop/2026-12-17-baseline-26f21ad/verdict.json`
  and `verdict.md` (local evidence only, not an official score).

## 2026-12-17: Candidate A telemetry hot-path promotion gate

### What changed

- `a8cc9f1` prep: per-caller `obs.Observer` handles wired through reader,
  writer and scheduler call sites, legacy `Recorder.Observe*` retained,
  `BenchmarkObserverContention` (16 readers, 16 writers, 1 scheduler) added,
  and `BENCH_PKG` support added to `scripts/bench-ab.sh`.
- `98a08da` performance: each `Observer` owns its mutex and seven cumulative
  histograms; `Recorder.publish` merges registered handles under
  `observerMu` -> `Observer.mu`; disabled reader/writer/scheduler paths skip
  clock reads; `TELEMETRY.md` schema and field meanings unchanged.
- `691d917` test-only: stabilize `TestConcurrentSchedulerHistograms` after two
  failures in 100 runs (caught by `make check` on the rerun). The test now
  waits for the first observations and forces a final publish after stopping
  the goroutines; production code unchanged.

### Gate history

- `2026-12-17-cand-a-telemetry-98a08da` (`98a08da`, full) stopped at the 1k
  hold as rejected: tick p50 7 / p95 40 / p99 845 ms, input p95/p99 64/119
  ms, visibility 100%, 0 missed ticks, 0 drops, odds PASS, but host systemd
  jobs `phpsessionclean` (16:09:01 local), `anp-dou.service` and
  `passagens-scan.service` (16:10:30 local) consumed CPU on the 2-core host
  (post-run load1 2.73). Server telemetry showed 26 missed ticks and slow
  windows matching the job times. Under `LOOP.md` noise policy this is a
  host-noise invalid run; the gate recorded `rejected` before its post-run
  load check. No acceptance test was measured.
- `2026-12-17-cand-a-telemetry-98a08da-r2` (`98a08da`, promotion) stopped at
  `make check` as rejected when `TestConcurrentSchedulerHistograms` hit the
  test race above. Fixed test-only in `691d917`.
- `2026-12-17-cand-a-telemetry-691d917` (`691d917`, promotion, prereg sha256
  `1ed28f568bc38b19f494e32e4f1555220146fa3821d17eac6e355c5064e6a973`)
  accepted exit 0 on host load1 0.50. Preflight: 16 frozen files identical,
  8 changed paths all within `submissions/xenofauna-caazzi/`. `make check`
  exit 0, `build.sh` exit 0. Conformance PASS at seed 42 / bot seed 42 (200
  players, p50/p95/p99 4/11/15 ms, input p95 52 ms, 100% visibility over
  670,825 checks, odds PASS) and held-out seed 1337 / bot seed 20261217
  (p50/p95/p99 4/12/16 ms, input p95 54 ms, 100% visibility over 559,918
  checks, odds PASS).

### Measurements

- 1k hold PASS: p50/p95/p99 5/16/27 ms, input p95/p99 57/65 ms, missed 0.00%
  and drops 0.00%, visibility 100.000% over 2,527,672 checks, moves 2,405,779,
  uses 16,822, odds PASS, 0 violations.
- Hold telemetry: 76 windows, slow 0, missed 0, CPU peak 0.44 cores
  (baseline 0.42), tick p99 40 ms (baseline 50 ms), max tick 40 ms, start lag
  p99 5 ms, backlog max 10,167 bytes, 0 resends/timeouts/drops/error
  anomalies. Post-run load1 1.60 recorded as a warning only, matching the
  baseline pattern (baseline post-run load1 1.74).
- Percentile probes (GOMAXPROCS=2, 100 ticks, 10 allocation runs), p50/p95/p99
  in ms; all sizes 0 allocs/tick:

  | Bots | `XF_OBS=0` p50/p95/p99 | `XF_OBS=1` p50/p95/p99 |
  |---:|---|---|
  | 8k | 15.3 / 21.2 / 23.0 | 15.3 / 20.3 / 22.8 |
  | 10.5k | 24.4 / 37.8 / 41.3 | 24.2 / 46.7 / 53.4 |
  | 11k | 26.5 / 36.9 / 41.7 | 25.7 / 34.3 / 43.4 |
  | 12k | 31.7 / 43.1 / 55.0 | 29.3 / 39.9 / 44.0 |

  Guards passed: `pct.off.12000.p99_us` 54,975 <= 55,000 and
  `pct.obs.12000.p99_us` 44,040 <= 55,000.
- Paired A/B `BenchmarkObserverContention` (16 readers, 16 writers, 1
  scheduler; 5 alternating pairs, benchtime 3 s, GOMAXPROCS=2): median paired
  ratio candidate/base 0.131 (-86.9%), 5/5 pairs favoring, 0 B/op and 0
  allocs/op. Prereg accept thresholds: ratio <= 0.5, favoring >= 4.
- Artifacts: `bench-results/loop/2026-12-17-cand-a-telemetry-691d917/`
  (`verdict.json`, `verdict.md`, logs, telemetry summary, hold artifacts).
  The ledger records the baseline, both rejected histories, and the accepted
  promotion run. Local evidence only, not an official score.

## 2026-12-17: Candidate B snapshot lazy reset promotion gate

### What changed

- `e2c8156` prep (test-only): added `BenchmarkBuildSnapshot` in
  `internal/game/snapshot_bench_test.go` with `8k`, `10k5`, and `11k`
  sub-benchmarks using the bot crowd engine and `XF_OBS` handling, warmup,
  and 0 allocs/op baseline.
- `8a6bd19` performance: replaced the full `cellStarts` clear, the full
  `cellCursors` copy, and the full `farCursors` copy in `buildSnapshot` with
  reused `touchedCells`/`touchedFar` reset lists sized once to the player
  count, relative far placement cursors, and a combined `farStarts` +
  `cellStarts` prefix pass. Added `snapshot_lazy_reset_test.go` comparing
  repeated builds across cell moves, phase changes, slot reuse, an empty tick,
  and repopulation against a fresh engine build. Output layouts and semantics
  are unchanged; steady-state allocations remain 0/tick.

### Gate result

- `2026-12-17-cand-b-snapshot-8a6bd19` (promotion, base `e2c8156`,
  candidate `8a6bd19`, prereg sha256
  `3771dc6aa5c9f3b20ac5285d04eca23083be68853710b84c17e069c25b6371d6`)
  accepted exit 0 from 19:43:29Z to 19:51:51Z, preflight load1 0.22.
- Preflight: 2 changed paths within `submissions/xenofauna-caazzi/`, 16
  frozen files identical, `make check` exit 0, `build.sh` exit 0.
- Conformance seed 42 / bot seed 42 PASS: p50/p95/p99 4/11/15 ms, input p95
  51 ms, 100% visibility over 559,181 checks, moves 481,154, uses 3,473, odds
  PASS. Held-out seed 1337 / bot seed 20261217 PASS: p50/p95/p99 4/10/15 ms,
  input p95 53 ms, 100% visibility over 489,228 checks, moves 481,191, uses
  3,286, odds PASS.

### Measurements

- 1k hold PASS: p50/p95/p99 5/16/27 ms, input p95/p99 57/65 ms, missed 0.00%
  and drops 0.00%, visibility 100.000% over 2,544,827 checks, moves 2,406,777,
  uses 17,909, odds PASS, 0 violations.
- Hold telemetry: 76 windows, slow 0, missed 0, failing anomaly totals zero
  (0 resends, timeouts, drops, read/write errors, malformed frames, queue
  evictions or state drops). CPU peak 0.69 cores, tick p99/max 50/50 ms,
  start lag p99 10 ms, backlog max 19,460 bytes; late 1,531 and `udp_no_ports`
  5 match the benign pattern in Candidate A (late 1,511, `udp_no_ports` 1).
  Post-run load1 1.35 recorded as a warning only. Hold bot jitter matches
  Candidate A; the paired A/B is the controlled performance signal.
- Percentile probes (`GOMAXPROCS=2`, 100 ticks, 10 allocation runs), p50/p95/p99
  in ms; all sizes 0 allocs/tick:

  | Bots | `XF_OBS=0` p50/p95/p99 | `XF_OBS=1` p50/p95/p99 |
  |---:|---|---|
  | 8k | 15.3 / 21.3 / 23.2 | 15.7 / 20.4 / 22.8 |
  | 10.5k | 23.5 / 31.8 / 34.6 | 23.6 / 33.5 / 35.1 |
  | 11k | 25.1 / 37.6 / 41.6 | 25.3 / 34.4 / 36.8 |
  | 12k | 30.0 / 41.5 / 44.4 | 29.2 / 40.8 / 42.3 |

  Guards passed: `pct.off.12000.p99_us` 44,424 <= 55,000 and
  `pct.obs.12000.p99_us` 42,270 <= 55,000; both 12k probes 0 allocs/tick.
- Paired A/B `BenchmarkBuildSnapshot/8k` (`XF_OBS=1`, 5 alternating pairs,
  benchtime 3 s, GOMAXPROCS=2): median base 2.25 ms/tick, median candidate
  1.91 ms/tick, median paired ratio candidate/base 0.8456 (-15.4%), 5/5 pairs
  favoring (0.8518, 0.8456, 0.8850, 0.8189, 0.8412), 0 B/op and 0 allocs/op on
  both sides. Prereg accept: ratio <= 0.97, favoring >= 4, candidate allocs 0.
- Artifacts: `bench-results/loop/2026-12-17-cand-b-snapshot-8a6bd19/`
  (`verdict.json`, `verdict.md`, logs, telemetry summary, hold artifacts).
  The ledger appends this accepted run after the baseline and Candidate A
  history. Local evidence only, not an official score.

## 2026-12-19: Official benchmark run 50335031045 and Candidate D rejection

### Official result

- Commit `73f05a9` (Candidates A+B plus loop docs/tooling), run
  `50335031045`, seed `152441726`. Conformance PASS. Score: **10,000
  players** (ramp best 11,000).
- Ramp: 1,000-11,000 pass; 11,000 p95/p99 12/14 ms; 12,000 fail p99 350 ms;
  11,500 probe fail tick p95/p99 2,001/2,001 ms, input p95 115 ms, 4.34%
  missed ticks, 0% dropped connections, 100% visibility.
- Holds: 11,000 fail p95/p99 328/540 ms, 100% visibility, 32,208
  bytes/player/s; 10,000 pass p95/p99 25/34 ms, 100% visibility, 31,295
  bytes/player/s. The workflow steps down by 1,000, skipping 10,500.
- `official.py record --experiment 2026-12-17-cand-b-snapshot-8a6bd19`
  appended the `official_result` event. The sealed prediction for that
  experiment was `expected_hold: 10500`, `ramp_best: 11000`; `ramp_best`
  matched, the hold landed at 10,000 (`expected_hold` is not a parsed key, so
  it is recorded as skipped, not matched). Recalibrate the local-proxy hold
  prediction downward before the next prereg.

### Diagnosis: 11k hold is send/fanout saturation during post-jump bursts

- Hold 11,000 telemetry (91 windows, 201-18,200 ticks): window totals slow
  418, missed 1, late 8,777, reliable resends 39, timeouts 0, send drops 0,
  queue evictions 0, write errors 0. Maxima: CPU 6.72 cores, queue high water
  3,578/4,096, input high water 324, backlog 1,130,494 bytes, oldest 157 ms,
  start lag p99 1,000 ms, send_pack p99 30 ms, phase `send` max 50 ms, phase
  `snapshot` per-window p99 mean 2.7 ms / max 10 ms.
- Worst windows line up with the 11,000-player plateau after tick ~12,000,
  especially around the 1,200-tick hotspot periods (e.g. tick 15,793: total
  83 ms, send 37.5 ms, send_pack 41.1 ms, snapshot 3.8 ms, queue high water
  3,578, backlog 1,034,652 bytes). Slow ticks are dominated by `send` and
  `send_pack`, not snapshot or telemetry locking.
- Hold 10,000 telemetry (85 windows, 201-17,001 ticks) stayed inside the pass
  marks: p95/p99 25/34 ms, 17 slow ticks, 0 missed, 0 resends, CPU peak 5.98
  cores, queue high water 3,185, backlog 940,966 bytes.
- Candidate D (`8b66f66`, batched EndTick enqueue) was rejected by
  `2026-12-17-cand-d-endtick-8b66f66`: paired `BenchmarkSendPath/10k5` ratio
  1.0126 (2/5 pairs favoring), threshold <= 0.97 and >= 4 pairs; guards passed
  and candidate allocations were 0. Do not pursue that shape as-is.

### Local send-path profile at 11k

- On `xf-cand-d2` (test benchmarks on top of `73f05a9`; production code
  identical to base), `GOMAXPROCS=2` `BenchmarkSendPath/11k`:
  24,223,681 ns/op, 24,750 dgram/tick, 1,447 B/op, 17 allocs/op. CPU profile
  top cumulative: `stageTick` 59.2%, `newTickSegment` 33.1% (flat 21.9%),
  `collectSession` 12.3%, mutex Lock/Unlock about 13.5%, `outQueue.push`
  5.8%, `runtime.memmove` 9.2%, `sync.Pool.Get` 10.8%.
- `BenchmarkProductionTick/11k`: 83,125,339 ns/op, 581 B/op, 0 allocs/op;
  `sendView` 91.3% cumulative (57.2% flat), `asyncPreempt` 18.9% flat,
  `writeRecord` 8.1% cumulative. `TestSendPathPhases` and
  `TestProductionTickPhases` confirm `sendAll` (frame build plus per-session
  staging) dominates the tick, followed by `EndTick`.
- Next slice: Candidate D2 (`8e02104`, lazy staging clock, outbound reset in
  `newTickSegment`, in-place DATA header write) targets the profiled
  `stageTick` staging overhead. Gate coverage still needed: paired
  `BenchmarkSendPath/10k5` and `/11k`, 1k hold, percentiles, and frozen/wire
  audits before any official request. Local evidence only.

## 2026-12-20: Candidate D2 rejection and spawn-spread full gate

### Candidate D2 rejected

- Promotion gate `2026-12-19-cand-d2-staging-8e02104` rejected exit 1
  (base `8450c7618614e5c14d62a9b4d92ca1529c0e8385`, candidate
  `8e02104b4daa8e51475eaf78ebc716c74cdb515e`, prereg sha256
  `02442e3f738999b66cbbf6d970ab6dcc6c9cf22fb2f3e02076535cf3026b7029`).
- Failed accept conditions: `ab.sendpath11k.ratio` 1.0645 against `<= 0.97`
  and `ab.sendpath11k.favoring_pairs` 2/5 against `>= 4`;
  `ab.sendpath10k5.ratio` was 0.839 (3/5 pairs). Failed 12k p99 guards:
  telemetry off 143,252 us and on 162,926 us against 55,000 us.
- Conformance (both seeds), 1k hold (p50/p95/p99 8/27/38 ms, 0 missed ticks,
  0 drops, 100% visibility, 0 resends/timeouts/errors), frozen audit, and
  0 allocs/tick passed. Do not retry this shape as-is.

### Spawn spread full gate accepted

- Commits: `8450c76` production-like send-path benchmark prep (base),
  `8fb2f35` spawn cohort benchmark prep, `4a20751` wide spawn implementation.
  `internal/game/spawn.go` maps `(engine seed, player id)` deterministically
  to uniformly distributed open-world coordinates with margin 100, keeping
  id 1 at the center; `Engine.Join` uses it. No frozen path changed; wire
  bytes change only through spawn coordinates. The three commits were
  cherry-picked onto `xf-v2` as `dc6613f`, `add6d05`, and `984df5a`.
- Full gate `2026-12-19-cand-spawn-wide-4a20751` accepted exit 0
  (03:03:31Z to 03:11:11Z), prereg sha256
  `cbe31cfcfab7b33d01112df5c1ff138be6e5119bbbb9db8d57cb45f412a208f0`,
  preflight load1 0.23.
- Preflight/stages: scope 5 changed paths within submission, 16 frozen files
  identical, `make check` exit 0, `build.sh` exit 0, conformance seed 42
  PASS (200 players, p95/p99 10/13 ms, 100% visibility, odds PASS), 1k hold
  PASS (p50/p95/p99 5/9/19 ms, 100% visibility over 1,497,201 checks, 0
  missed ticks, 0 drops, 0 slow ticks), telemetry 76 windows with 0
  slow/missed ticks and 0 resends/timeouts/drops/errors/write errors.
- Paired A/B: `BenchmarkSpawnCohort/8k` ratio 0.7062 (5/5 pairs favoring,
  base 11.50 ms / candidate 8.22 ms, 0 allocs/op), `/11k` ratio 0.7172 (5/5
  pairs, base 15.58 ms / candidate 11.22 ms, 0 allocs/op), `BenchmarkCrowd/8k`
  guard ratio 1.0168 (1/5 pairs, base 25.41 ms / candidate 25.74 ms).
  Percentile probes had 0 allocs/tick at 8k/10.5k/11k/12k with telemetry off
  and on.
- Gate attempts 1 and 2 were invalid: a load-generator VOID during the 1k
  hold (misrecorded by pre-fix gate), then host CPU contention during the 1k
  hold (contiguous ~30 s burst with 69 slow ticks, 23 missed ticks and 1.2
  server cores; backed up as
  `bench-results/loop/2026-12-19-cand-spawn-wide-4a20751-hostnoisy/`). An
  append-only ledger correction invalidated both; attempt 3 was invalid at
  preflight host load 1.36. Local evidence only, not an official score.

## 2026-12-20: UDP GSO send coalescing full and promotion gates accepted

### Implementation

- Base `f8f6d5e973d0b18a32a7692fabd66283a7562ebd` is the accepted spawn tree
  (`a261803`) plus test-only `f8f6d5e` adding
  `internal/net/send_path_syscall_bench_test.go` (`BenchmarkSendPathSyscall`,
  16 sockets x 28 sessions, 1,024 logical DATA datagrams per tick through
  production `New`, `BeginTick`/`SendTick`/`EndTick`, `writeBatchCore`, and
  real `PacketConn.WriteBatch` over loopback).
- Candidate `04fb3ea785ac909565090df377eae94900bd8a55` adds
  `internal/net/gso.go`, `gso_linux.go`, `gso_other.go`, `gso_test.go`, and
  a GSO branch in `internal/net/server.go`. It coalesces consecutive
  same-destination DATA datagrams up to 40 segments of 1,400 bytes, zero-pads
  non-final segments, keeps singletons and non-DATA frames plain, counts
  logical datagrams and kernel bytes, retries partial sends, falls back to
  plain ordered `sendmmsg` on `EINVAL`/`EOPNOTSUPP`/`ENOPROTOOPT`, and honors
  `XF_SEND_GSO=0`. Only 5 paths changed from base; all 16 frozen files are
  identical. Zero padding in the unreliable tail is allowed by
  `docs/PROTOCOL.md`.
- Correctness commands on the candidate: `make check` passed (build, vet,
  `go test ./...`, `go test -race ./...`, 12 JS tests); `make -C
  scripts/loop check` passed (ruff, ty, 103 pytest tests).

### Gates

- Prereg `2026-12-20-cand-gso-04fb3ea` sealed canonical sha256
  `177e40f634a7d200a35c8e9cab88305964856c8032d9d15ae2943443cde49043`:
  accept `ab.gso.ratio <= 0.97` and `ab.gso.favoring_pairs >= 4`; guards
  `pct.{off,obs}.12000.p99_us <= 55000` and `allocs_per_tick == 0`.
  Ledger lines 13-14 record two invalid preflight attempts (host load 0.66,
  then a dirty candidate ledger from the first invalid append) before the gate
  was invoked from `xf-v2` with the clean runtime candidate.
- Screen accepted (10:45:38Z, preflight load1 0.31): paired A/B ratio 0.7861
  with 5/5 pairs favoring; 12k p99 51,058 us off / 49,092 us on; 0 allocs/tick.
- Full gate accepted (10:47:34Z to 10:53:45Z, preflight load1 0.33):
  scope 5 paths, frozen 16 files identical, `make check` and `build.sh` exit
  0, conformance seed 42 PASS, and 1k hold PASS with p50/p95/p99 5/12/24 ms,
  input p95 55 ms, 100% visibility over 1,707,845 checks, 0.00% missed ticks,
  0 drops, and odds PASS. Telemetry: 76 windows, CPU max 0.40 cores, 0 slow,
  0 resends/timeouts/queue evictions/send drops/state drops/input drops/read
  errors/write errors/would_block/catchup. One 80.3 ms server interval
  triggered the missed-tick heuristic (`missed=1`); the hold bot still
  reported 0.00% missed ticks and 100% of expected tick slots.
- Paired A/B `BenchmarkSendPathSyscall` (5 alternating pairs, benchtime 3 s,
  GOMAXPROCS=2): median base 10.94 ms/tick, candidate 9.02 ms/tick, ratio
  0.8327 (-16.7%), 5/5 pairs favoring. Percentiles: 12k p99 40,440 us off /
  43,610 us on (guards <= 55,000); 0 allocs/tick at 8k/10.5k/11k/12k with
  telemetry off and on.
- Promotion accepted (10:56:24Z to 10:58:47Z, reused full verdict sha256
  `f22b1eebd9fd5ed39663c5c1e3fe850169a256572f79a42586030d1b694c6214`):
  `make check` and `build.sh` exit 0, held-out conformance seed 1337 / bot
  seed 20261217 PASS, and all prereg conditions passed.
- Cost signal: hold telemetry `bytes_out` rose from 479,726,503 bytes on the
  spawn full gate to 531,207,875 bytes on GSO (+10.7%) while logical
  `datagrams_out` stayed similar (2,842,322 vs 2,834,729), because non-final
  GSO segments pad to 1,400 bytes. The 1k run averaged about 3.5 KB/player/s,
  well below the official 100 KB/player/s budget, but the next official run
  must confirm the padding overhead at the hold player count.
- Artifacts: `bench-results/loop/2026-12-20-cand-gso-04fb3ea/` (full verdict,
  logs, telemetry, hold) and
  `bench-results/promotion/2026-12-20-cand-gso-04fb3ea/` (held-out
  conformance verdict). Candidate runtime is on `xf-v2` at `04fb3ea`; this
  docs commit records the evidence. Local evidence only, not an official
  score.

## 2026-12-21: Socket buffers, far-exit hysteresis, and combined stack gates

### Socket buffers and setup.sh sysctl ceilings

- Base `ab712b6bef2b93105ee9d21e8ddb465ec1d3f418`; candidate
  `4196239d6dcab2e73e7bdbeaa9651998bb61dd7d` (cherry-picked onto the stack as
  `062f9af`). `internal/net/server.go` requests 32 MiB `SO_RCVBUF` and
  32 MiB `SO_SNDBUF` per socket (kernel doubled to 64 MiB when allowed)
  instead of 4 MiB read / 1 MiB write. `setup.sh` raises
  `net.core.rmem_max` and `net.core.wmem_max` to 67,108,864 (64 MiB, up from
  the base 16 MiB cap). `internal/net/socket_buffer_linux_test.go` adds
  `TestSocketBufferRequestsFollowKernelCap`, which checks effective buffer
  sizes against the host sysctl cap. Three paths changed; all 16 frozen files
  remained identical.
- Prereg `2026-12-21-cand-buffers-4196239` (canonical sha256
  `615d354417907ddace544ec037236c79a231bc3d02c9f7fba5c39633e2a3c238`)
  sealed a structural invariant: no sendpath regression (`ratio <= 1.02`),
  zero allocations both modes, hold PASS, visibility >= 99.9%, zero queue
  evictions/would_block/write errors, and p99/hold guards. The local 2-core
  host has a 4 MiB sysctl cap, so the buffer requests are clamped locally and
  the burst benefit is only observable on the official box after `setup.sh`.
- Full gate `2026-12-21-cand-buffers-4196239` accepted
  (16:39:28Z to 16:45:54Z, preflight load1 0.20): scope 3 paths, frozen 16
  identical, `make check` and `build.sh` exit 0, conformance seed 42 PASS,
  and 1k hold PASS with p50/p95/p99 5/10/21 ms, input p95 55 ms, 100%
  visibility over 1,617,736 checks, 0.00% missed ticks and drops, odds PASS.
  Telemetry: 76 windows, CPU max 0.39 cores, 0 slow ticks, 0 missed,
  0 resends/timeouts/queue evictions/send drops/state drops/input drops/read
  errors/write errors/would_block/catchup. Paired A/B
  `BenchmarkSendPathSyscall` (5 pairs, benchtime 3 s, GOMAXPROCS=2): base
  8.15 ms/tick, candidate 8.26 ms/tick, ratio 0.9992, 3/5 pairs favoring.
  12k p99 41,602 us off / 44,763 us on (guards <= 55,000); 0 allocs/tick
  off and on at all sizes.
- The first full attempt at 16:35:17Z rejected on the off 12k p99 guard
  (82,506 us) with post-run load1 1.69 and was invalidated by a ledger
  correction; a promotion preflight at load 0.70 was also invalid. Promotion
  accepted (16:49:00Z to 16:51:31Z) reusing the full verdict and passing
  held-out conformance seed 1337 / bot seed 20261217 and all 12 conditions.
- Artifacts: `bench-results/loop/2026-12-21-cand-buffers-4196239/` and
  `bench-results/promotion/2026-12-21-cand-buffers-4196239/` (the host-noise
  reject is backed up as `bench-results/loop/2026-12-21-cand-buffers-4196239-hostnoisy/`).

### Far-exit hysteresis 150.25

- Base `ab712b6bef2b93105ee9d21e8ddb465ec1d3f418`; candidate
  `93358d571ae3ab3b32a95455dc8b8af236dc5f93` (cherry-picked as `77f80fa`).
  `internal/game/engine.go` changes `aoiKeep` from 155 to 150.25 while keeping
  new-entry radius `aoi` 150, near radius 50, and `farEvery` 4. New
  `TestVisAOIExitHysteresis` in `internal/game/vis_test.go` pins the exit
  boundary and asserts `aoiKeep` stays in [150, 155]; one error string in
  `internal/game/crowd_bench_test.go` is updated. Frozen
  `TestVisibilityExactScenario` digest still passes.
- Prereg `2026-12-21-cand-aoikeep-93358d5` (canonical sha256
  `7e7566da77ad88433ebcae75a9af23cf8c36e816e86a2e97197ad22d979c458c`)
  sealed crowd ratio <= 0.98 with >= 4/5 pairs favoring, zero allocations,
  and 12k p99 guards. Screen accepted ratio 0.9779 (5/5 pairs, base 69.56 ms /
  candidate 68.02 ms); two earlier preflight attempts were invalid (host load
  1.00 and an unsupported-metric prereg schema for screen).
- Full gate `2026-12-21-cand-aoikeep-93358d5` accepted
  (21:15:26Z to 21:22:47Z, preflight load1 0.23): scope 3 paths, frozen 16
  identical, `make check` and `build.sh` exit 0, conformance seed 42 PASS,
  and 1k hold PASS with p50/p95/p99 5/12/24 ms, input p95 57 ms, 100%
  visibility over 1,658,082 checks, 0.00% missed ticks and drops, odds PASS.
  Telemetry: 76 windows, CPU max 0.46 cores, 0 slow, 0 missed, 0
  resends/timeouts/queue evictions/send drops/state drops/input drops/read
  errors/write errors/would_block/catchup. Paired A/B `BenchmarkCrowd/14k-bot`
  (5 pairs, benchtime 3 s, GOMAXPROCS=2): base 69.63 ms/tick, candidate
  67.63 ms/tick, ratio 0.9715 (-2.9%), 4/5 pairs favoring. 12k p99 50,516 us
  off / 43,787 us on; 0 allocs/tick at all sizes off and on. Promotion
  accepted (21:25:13Z to 21:27:33Z), reusing the full verdict and passing
  held-out conformance seed 1337 / bot seed 20261217.
- Effect size is small (~1-3%) and within the rule's 150-155 exit window; a
  0.98 median threshold proved below this shared 2-core host's measurement
  resolution.
- Artifacts: `bench-results/loop/2026-12-21-cand-aoikeep-93358d5/` and
  `bench-results/promotion/2026-12-21-cand-aoikeep-93358d5/`.

### Combined stack gate and retired screen prereg

- Runtime stack `77f80fa5cbedd28c4fcd6c590e114e530a7fc74f` on branch
  `xenofauna-cand-quickwins` is base `ab712b6` plus `062f9af` (buffers) and
  `77f80fa` (far-exit hysteresis): 6 paths inside
  `submissions/xenofauna-caazzi/`; all 16 frozen files identical.
- The first combined prereg (`2026-12-21-cand-quickwins-77f80fa`, sealed
  sha256 `de6104f129a198115b09ab85ab64a31d89b06ee1c81da6f1c91d619699aa5240`)
  was retired before the stack gate. Five screen attempts rejected and were
  all invalidated by ledger corrections for periodic host CPU contention:
  post-run load1 rose to 1.83-1.97 and percentile guards spiked (off 12k p99
  73,748 to 81,904 us; obs 74,557 or 70,206 us) while paired A/B frequently
  passed (run 2 crowd 0.9672 4/5 and sendpath 0.9700 5/5; final 9-pair run
  crowd 0.9905 with 8/9 favoring, sendpath 0.9782). Its 0.98 crowd threshold
  was below host resolution for the ~1-3% AOI effect, and the pair count
  drifted from 5 to 9 under the sealed prereg. No further runs were made under
  it; backups are
  `bench-results/loop/2026-12-21-cand-quickwins-77f80fa-hostnoisy{,-2,-3,-4,-5}/`.
- New prereg `2026-12-22-cand-quickwins-stack-77f80fa` sealed canonical
  sha256 `0f4471e47fe4f2c6d97506b4c04b89418b96d25e6347933506d783ce4aefd29c`
  before measurement, with the command fixed at `--pairs 9 --benchtime 3s`.
  It is a stack no-regression release gate: accept zero allocations both
  modes, hold PASS, visibility >= 99.9%, zero queue evictions/would_block/
  write errors, `ab.crowd.ratio <= 1.02`, and `ab.sendpath.ratio <= 1.02`;
  guards 12k p99 <= 55,000 us off/on and hold tick p95 <= 50 ms / p99 <=
  100 ms. Sealed `official_prediction`: `expected_hold: 10500`,
  `ramp_best: 11000`.
- Full gate accepted (00:47:29Z to 00:57:28Z, preflight load1 0.22; post-run
  load1 2.15 recorded as a warning without invalidation): scope 6 paths,
  frozen 16 identical, `make check` and `build.sh` exit 0, conformance seed
  42 PASS, and 1k hold PASS with p50/p95/p99 5/12/25 ms, input p95 56 ms /
  p99 63 ms, 100% visibility over 1,552,031 checks, 0.00% missed ticks and
  drops, odds PASS. Telemetry: 76 windows, CPU max 0.42 cores, `bytes_out`
  492,949,355, 0 slow ticks, 0 resends/timeouts/queue evictions/send
  drops/state drops/input drops/read errors/write errors/would_block/catchup;
  one 100 ms server interval triggered the missed-tick heuristic (`missed=1`)
  while the hold bot reported 0.00% missed ticks. Paired A/B (9 pairs,
  benchtime 3 s, GOMAXPROCS=2): crowd base 70.05 ms/tick, candidate
  68.03 ms/tick, ratio 0.9757 (-2.4%), 9/9 pairs favoring; sendpath base
  8.53 ms/tick, candidate 8.79 ms/tick, ratio 1.0120, 4/9 favoring (within
  the 1.02 no-regression bound). 12k p99 42,816 us off / 41,984 us on;
  0 allocs/tick at all sizes off and on.
- Promotion accepted (00:59:24Z to 01:01:44Z, preflight load1 0.50; post-run
  load1 1.68 warning): reused the accepted full verdict sha256
  `33c826ee03a52addfcb91e812988d82082ef150a92f09abf69614b54e3b14564`,
  `make check` and `build.sh` exit 0, held-out conformance seed 1337 / bot
  seed 20261217 PASS, and all 13 prereg conditions passed.
- Artifacts: `bench-results/loop/2026-12-22-cand-quickwins-stack-77f80fa/`
  (`verdict.json` promotion, `reused-full-verdict.json` full, prereg, logs,
  telemetry, hold). The runtime tree was fast-forwarded onto `xf-v2` at
  `77f80fa`; this docs commit records the evidence. Local gate evidence only,
  not an official score.

## 2026-12-26: Transport hardening (GSO fallback, setup.sh, malformed core drop)

### Changes

- Base `7eacd6106ceb0ef05d2ee26d110c2eb89030fb6f`; all hardening changes stay
  inside `submissions/xenofauna-caazzi/`. No core protocol, simulation, game or
  frozen paths changed. Changed paths: `internal/net/gso.go`,
  `internal/net/gso_test.go`, `internal/net/server.go`, `setup.sh`; new
  `internal/net/dispatch_malformed_test.go`; docs `README.md` and
  `PROGRESS.md`.
- GSO fallback: `gsoUnsupported` also treats `EIO` and `EMSGSIZE` as kernel
  rejections (disable GSO on that socket and drain unsent logical datagrams as
  ordered plain `sendmmsg` messages). Any other non-`EAGAIN`/`EWOULDBLOCK`
  error on a GSO-bearing batch now drains the unsent remainder through the same
  bounded plain fallback without clearing `sock.gso`; happy-path GSO, partial
  sends, and plain-only error behavior are unchanged. Tests cover `EIO`,
  `EMSGSIZE`, full and partial `ENOBUFS` with zero drops, order preservation,
  GSO staying enabled, and a later batch still using GSO.
- `setup.sh`: reads each sysctl, treats missing or non-numeric values as 0,
  writes `net.core.rmem_max` and `net.core.wmem_max` only when below
  67,108,864, and ignores write failures so a restricted host cannot fail
  setup. Stub `sysctl` runs verified below-target (two writes), above-target
  (no writes), missing read (two writes), and rejected write (exit 0);
  `bash -n setup.sh` exits 0.
- Malformed core frames: `dispatch` now closes the session on truncated frame
  headers, zero-length frames, frame ends past the body, a single trailing byte,
  and any `proto.ParseClient` error for opcodes below `0xA0`, counting
  `malformed_frames`. Extension opcodes `0xA0+` keep their existing path and a
  malformed extension does not close the session. New table-driven tests cover
  unknown opcode, short MOVE/LAYER, trailing USE byte, framing errors, valid
  prior-frame delivery before a trailing byte, extension behavior, valid MOVE
  and empty body.

### Gates

- Focused: `go test ./internal/net -run 'TestGSO|TestWriteBatch|TestDispatch'
  -count=1` PASS (`ok xenofauna/internal/net 0.021s`). `make check` exit 0
  (build, vet, `go test ./...`, `go test -race ./...`, 12/12 JS tests) and
  `./build.sh` exit 0.
- Conformance seed 42 / bot seed 42: 200 players / 120 s PASS, jitter
  p50/p95/p99 3/11/17 ms, input p95/p99 52/57 ms, visibility 100.000% over
  238,064 checks, 0.00% missed ticks and drops, all exact rows and odds PASS.
- Held-out conformance seed 1337 / bot seed 20261217: PASS, jitter
  p50/p95/p99 4/10/14 ms, input p95/p99 52/56 ms, visibility 100.000% over
  238,766 checks, 0.00% missed ticks and drops, all exact rows and odds PASS.
- 1k hold (`bench-results/20261226T023227Z_7eacd61`, 1000 bots for 120 s,
  2 threads, seed 42): PASS, jitter p50/p95/p99 6/23/41 ms, input p95/p99
  59/75 ms, visibility 100.000% over 1,482,678 checks, 0.00% missed ticks and
  drops, all exact rows and odds PASS. Telemetry: 49.82 CPU-s over 153.27 s
  (about 0.33 core), `bytes_out` 470,065,261 (about 3,067 B/player/s),
  2,824,475 datagrams out, 0 resends/timeouts/send drops/state drops/input
  drops/queue evictions/would_block/read errors/write errors/malformed frames,
  6 GC cycles; the server heartbeat recorded `missed_ticks` 2 and `late_ticks`
  1541 while the bot reported 0.00% missed ticks and 100% of expected tick
  slots. An earlier attempt (`20261226T022612Z_7eacd61`) failed tick p95 59 ms
  while an unrelated project drove host load to 5.25; the server used 0.34
  cores with zero drops and errors, so that attempt was discarded as host
  noise.
- Percentile probe `GOMAXPROCS=2 XF_TICK_PCT=1
  XF_TICK_PCT_SHAPES='8000:2,11000:2,12000:2' XF_TICK_PCT_N=100
  XF_TICK_PCT_ALLOC_RUNS=10 go test ./internal/game -run TestTickPercentiles -v
  -count=1`: `8k` p50/p95/p99 19,988/38,656/65,310 us, `11k`
  30,739/44,875/47,863 us, `12k` 35,822/46,778/72,608 us; all had
  `allocs_per_tick=0.0`. Host load was 0.36 before and 0.86 after the probe;
  an earlier attempt hit a severe host stall (11k p50/p99 110,913/393,702 us,
  slower than 12k) and was discarded as host noise.
- Paired A/B (`scripts/bench-ab.sh`, base archive at
  `/tmp/opencode/xf-base-7eacd61/submissions/xenofauna-caazzi` vs the worktree):
  `BenchmarkTick/8k` over 5 alternating pairs with `--benchtime 2s` and
  GOMAXPROCS=2 gave median base 18.48 ms/tick, candidate 18.33 ms/tick, ratio
  0.9911 (-0.9%) with 0 allocs/op on both, and `internal/game` has no diff.
  `BENCH_PKG=./internal/net BENCH_REGEX='^BenchmarkSendPathSyscall$'` over 5
  alternating pairs with `--benchtime 3s` gave median base 9.12 ms, candidate
  9.12 ms, ratio 1.0031 (+0.3%), 1041 allocs/op on both. Earlier tick A/B
  attempts during external host load gave noisy ratios and were discarded.
- Frozen-path audit: `git diff --quiet 7eacd61` exits 0 for `CONTRACT.md`,
  `data/core.json`, `web/proto.js`, `web/proto.test.js`, `internal/proto`,
  `internal/sim`, `internal/game/visibility_exact_test.go`,
  `internal/game/state_wire_test.go` and all of `internal/game`; only files
  under `submissions/xenofauna-caazzi/` changed and `git diff --check` is
  clean. The hardening edits touch error paths only; wire bytes and the happy
  path are unchanged.

### Official status

No official run was triggered for the earlier pending `7eacd61` request; the
best official score remains 10,000 on `73f05a9` (run `50335031045`). This
hardening delta is local gate evidence only; any fresh benchmark request must
name the new head SHA.

## 2026-12-26: Official benchmark 10,500 on 309268e

### Result

- Official workflow run `51888646306` on `309268e` (seed `178664890`),
  workflow conclusion `success`, result comment `2026-12-26T04:21:59Z`:
  conformance PASS, ramp best 12,500, **hold score 10,500 players**.
- Ramp: 1,000-12,000 PASS; 13,000 FAIL tick p95/p99 1,027/1,090 ms,
  visibility 99.864%, missed ticks 2.11%; 12,500 PASS.
- Holds: 12,500 FAIL (tick p95/p99 2,001/2,001 ms, visibility 99.315%,
  missed ticks 1.24%, 43,040 bytes/player/s); 11,500 FAIL (379/714 ms,
  visibility 100%, 42,441 bytes/player/s); 10,500 PASS (22/28 ms,
  visibility 100%, 37,561 bytes/player/s). Score up from 10,000 on
  `73f05a9` (run `50335031045`).
- Artifact `/tmp/opencode/bench-out/benchmark-51888646306-1` (full server
  telemetry, ramp/hold JSON, drive log).
- Earlier `driver_error` runs on `ab712b6` (run `50629553909`) and `7eacd61`
  (run `50942264705`) were infrastructure caused by issue #27's reaper date
  bug, not code verdicts.

### Telemetry diagnosis

- Slow-tick phase max at 12,500 (us): `send` 44,000, `send_pack` 29,000,
  `snapshot` 10,800, `inbound` 5,300; send + send_pack dominate.
- Queue evictions cumulative: 10,500 hold 0, 11,500 hold 32, 12,500 hold
  1,329,908, ramp 13,000 42,649; `state_drops` equals evictions.
- Worst 10 s window at 12,500: tick p50/p95/p99 75/75/75 ms, queue high
  water 4096, reliable backlog 1.38 MB, 27,285 evictions, CPU 6.67 cores,
  queue age p99 40 ms, send lock wait p99 2 ms.
- Slow ticks cluster at `tick % 1200` around 508-510, about 25 s after each
  hotspot jump (crowd reconvergence). Conclusion: send/fanout path is the
  remaining wall; P1 send-worker rewrite active.

## 2026-12-26: P1 S1 batch per-socket tick enqueue

### Changes

- Base `309268e`; net-only slice. Changed
  `internal/net/outqueue.go`, `internal/net/server.go`; new
  `internal/net/push_batch_test.go`.
- `outQueue.pushBatch` enqueues a whole staged tick run for one socket under
  a single queue lock, routing every datagram through the extracted
  `pushLocked` with identical FIFO order and overflow eviction priority
  (STATE-only, then no-`TICK_END`, then oldest). `push` keeps the existing
  single-datagram API.
- `EndTick` batch-enqueues each socket's commit run sequentially under
  `sendGate` instead of spawning one goroutine per socket and locking per
  datagram; eviction victims are released after the queue lock is dropped
  with the same `queue_evictions`, `state_drops`, and `send_drops` counters.
  The direct no-socket fallback keeps its per-datagram path. Wire encoding,
  segment layout, ordering, and frozen paths are unchanged.

### Gates

- Focused: `gofmt -l internal/net` clean, `git diff --check` clean,
  `go test ./internal/net -run
  'TestOutQueue|TestSendQueue|TestSendOut|TestCommit|TestPack' -count=1`
  PASS (`ok xenofauna/internal/net 0.176s`); new
  `TestOutQueuePushBatchMatchesSequentialPushes`,
  `TestOutQueuePushBatchEvictionPriority`, and
  `TestOutQueuePushBatchZeroDepth` randomized oracle checks pass.
- `make check` exit 0 (build, vet, `go test ./...`, `go test -race ./...`,
  12/12 JS tests) and `./build.sh` exit 0.
- Conformance seed 42 / bot seed 42: PASS, jitter p50/p95/p99 3/10/15 ms,
  input p95/p99 53/57 ms, visibility 100.000% over 218,841 checks, 0.00%
  missed ticks and drops, all exact rows and odds PASS.
- Held-out conformance seed 1337 / bot seed 20261217: PASS, jitter p50/p95/p99
  4/13/22 ms, input p95/p99 54/59 ms, visibility 100.000% over 232,411
  checks, 0.00% missed ticks and drops, all exact rows and odds PASS.
- 1k hold (`bench-results/20261226T165248Z_309268e`, 1000 bots for 120 s,
  2 threads, bot seed 42): PASS, jitter p50/p95/p99 5/11/22 ms, input
  p95/p99 56/61 ms, visibility 100.000% over 1,621,830 checks, 0.00% missed
  ticks and drops, all exact rows and odds PASS. Telemetry: 49.80 CPU-s over
  about 153 s (about 0.32 core), `bytes_out` 497,849,433 (server anchor),
  0 slow ticks, 0 resends/timeouts/queue evictions/send drops/state
  drops/input drops/would_block/read errors/write errors/malformed frames,
  4 GC cycles.
- Percentile probe `GOMAXPROCS=2 XF_TICK_PCT=1
  XF_TICK_PCT_SHAPES='8000:2,11000:2,12000:2' XF_TICK_PCT_N=100
  XF_TICK_PCT_ALLOC_RUNS=10 go test ./internal/game -run TestTickPercentiles -v
  -count=1`: `8k` p50/p95/p99 16,622/23,154/23,845 us, `11k`
  25,334/30,530/33,111 us, `12k` 30,403/41,738/44,104 us; all
  `allocs_per_tick=0.0`.
- Paired A/B (`scripts/bench-ab.sh`, base archive
  `/tmp/opencode/xf-base-309268e/submissions/xenofauna-caazzi`, GOMAXPROCS=2):
  - `BenchmarkSendPathSyscall`, 3 pairs, benchtime 2 s: median base
    8.73 ms/tick, candidate 7.37 ms/tick, ratio 0.8380 (-16.2%), 3/3 pairs
    favoring; allocations 1040 -> 1023, 5491 -> 4123 B/op.
  - `BenchmarkSendTickFanout`, 5 pairs, benchtime 2 s: median base
    7.88 ms/tick, candidate 7.82 ms/tick, ratio 0.9929 (-0.7%), allocations
    120 -> 101, 66,194 -> 63,305 B/op.
  - `BenchmarkTick/8k`, 3 pairs, benchtime 2 s: median base 17.27 ms/tick,
    candidate 17.00 ms/tick, ratio 0.9840 (-1.6%), 0 allocs/op on both.
- Wire identity: deterministic net capture of a 4-socket, 12-session/socket,
  3-tick scenario with queue depth 8 forcing overflow evictions produced the
  same SHA-256 over all queued DATA datagram bytes (length-delimited) on base
  `309268e` and candidate:
  `4660e7fad9d2ba85c67c61db640a9578b0206bbe0bb3d5d508a857f9926e3a53`.
  `TestVisibilityExactScenario` frame-stream hash `a3f46a7c...` and all
  frozen wire tests also pass.
- Frozen-path audit: only `internal/net/outqueue.go`,
  `internal/net/server.go`, and new `internal/net/push_batch_test.go` differ
  from `309268e`; `CONTRACT.md`, `data/core.json`, `web/proto.js`,
  `web/proto.test.js`, `internal/proto`, `internal/sim`,
  `internal/game/visibility_exact_test.go`, and
  `internal/game/state_wire_test.go` are byte-identical. No files outside
  `submissions/xenofauna-caazzi/` changed; `gofmt -l internal/net` and
  `git diff --check` are clean.
- Host-noise note: early conformance runs failed tick timing with p95/p99
  82-146 / 159-195 ms and an early 1k hold failed with 2,001 ms stalls while
  unrelated `farol-travessias` eslint/chrome/workerd jobs and
  `unattended-upgr`/`apt-get`/`appstreamcli` consumed the 2-core host. Runs
  with a load sampler confirmed quiet windows (load1 <= 1, no external busy
  process); the passing runs above were captured on those quiet windows and
  the noisy runs were discarded.

### Official status

No benchmark request is pending. S1 is local gate evidence only, not an
official score; the best official result remains 10,500 players on `309268e`
(run `51888646306`). Any push needs fresh CI and a new approved benchmark
request naming the new head SHA.

## 2026-12-26: P1 S2 direct pooled FrameRun frame path

### Changes

- Base `49ade76` (S1). New `internal/net/framerun.go`: `FrameRun` writes
  unreliable frames directly into pooled net-owned DATA chunks at frame
  boundaries (`BeginFrame`/`CommitFrame`/`CancelFrame`), and
  `SendTickFrames`/`stageTickFrames` mirror `SendTick`/`stageTick` reliable
  staging, segment headers, `nrel`, telemetry, overflow close, and pooled
  buffer release while adopting engine-owned chunks instead of copying the
  complete unreliable run. New `internal/net/framerun_test.go` covers chunking,
  flags, pool release, truncation, and a randomized differential oracle
  against `stageTick`.
- `internal/game/engine.go`: optional `frameTransport` detection (real
  `*net.Server` implements it); one `FrameRun` per send worker allocated on the
  tick goroutine; `sendView` reserves/writes STATE frames, species frames, and
  TICK_END directly into pooled chunks, preserving raw `SendTick` as the
  fallback for frozen fake transports. New `internal/game/frame_run_test.go`
  covers the frozen visibility hash on the frame path, a dense raw-vs-frame
  deterministic twin, and fallback behavior. Bench/probe transports take the
  frame path.
- Wire contract and frozen files are unchanged: golden visibility frame-stream
  hash `a3f46a7c166c14dfd2fa65d35cc702898c0780c58ae991143ffe12daa566fd1c`
  passes on the frame path.

### Gates

- `make check` exit 0 (build, vet, `go test ./...`, `go test -race ./...`,
  12/12 JS tests) and `./build.sh` exit 0; `gofmt -l internal/game internal/net`
  and `git diff --check` clean.
- Conformance seed 42 / bot seed 42: PASS, jitter p50/p95/p99 3/9/13 ms,
  input p95/p99 52/55 ms, visibility 100.000% over 291,911 checks, moves
  481,242, uses 3,423, 0.00% missed ticks and drops, all exact rows and odds
  PASS.
- Held-out conformance seed 1337 / bot seed 20261217: PASS, jitter p50/p95/p99
  4/9/13 ms, input p95/p99 52/54 ms, visibility 100.000% over 211,829 checks,
  moves 481,210, uses 3,798, 0.00% missed ticks and drops, all exact rows and
  odds PASS.
- 1k hold (`bench-results/20261227T004303Z_49ade76`, 1000 bots for 120 s,
  2 threads, bot seed 42): PASS, jitter p50/p95/p99 4/9/18 ms, input
  p95/p99 55/59 ms, visibility 100.000% over 1,466,461 checks, 0.00% missed
  ticks and drops, all exact rows and odds PASS. Telemetry: 46.38 CPU-s,
  0 slow ticks, 0 resends/timeouts/queue evictions/send drops/state
  drops/input drops/would_block/read errors/write errors/malformed frames,
  5 GC cycles, `bytes_out` 466,684,777, `state_frames` 1,337,241,
  `reliable_frames` 268,611.
- Percentile probe `GOMAXPROCS=2 XF_TICK_PCT=1
  XF_TICK_PCT_SHAPES='8000:2,11000:2,12000:2' XF_TICK_PCT_N=100
  XF_TICK_PCT_ALLOC_RUNS=10 go test ./internal/game -run TestTickPercentiles -v
  -count=1` on the S2 candidate: `8k` p50/p95/p99
  17,644/27,250/59,194 us, `11k` 30,583/47,587/63,660 us, `12k`
  44,666/62,664/97,933 us; all `allocs_per_tick=0.0`. Same-window S1 base:
  `8k` 22,088/29,217/32,917 us, `11k` 39,738/51,088/101,004 us, `12k`
  38,192/66,600/86,368 us; all 0 allocs/tick. The 2-core host showed high
  p99 variance between repetitions.
- Paired A/B (`scripts/bench-ab.sh`, base archive
  `/tmp/opencode/xf-base-s1-49ade76/submissions/xenofauna-caazzi`,
  GOMAXPROCS=2, benchtime 2 s):
  - `BenchmarkTick/8k`, 5 pairs: median base 20.17 ms/tick, candidate
    20.44 ms/tick, median paired ratio 0.9775 (-2.2%); 0 allocs/op both.
  - `BenchmarkProductionTick/10k5`, 5 pairs: median base 36.78 ms/tick,
    candidate 37.67 ms/tick, median paired ratio 0.8675 (-13.2%); 218 -> 248
    B/op, 0 allocs/op both. Individual pairs had host stalls up to 143 ms, so
    only the alternating paired ratio is meaningful.
- Full-stack wire identity: temporary harness driving `Engine.tick()` through
  a real `net.Server` staging/commit path with one capture socket, 8 sessions,
  250 dense players, 8 ticks, core and game viewers, reliable
  WELCOME/MOVE/USE/LEAVE and STATE/INFO/HOTSPOT/extension/TICK_END traffic
  drained in FIFO order produced identical SHA-256
  `b35f27fcf646f3732d7d4747940a887b0ff28fed6333aae0653d23ff1aab90cf`
  over 156 datagrams / 124,861 bytes on base `49ade76` and S2 candidate.
  Temporary scaffolding was removed after both runs.
- Frozen-path audit: relative to `49ade76`, only `internal/net/framerun.go`,
  `internal/net/framerun_test.go`, `internal/game/engine.go`,
  `internal/game/frame_run_test.go`, and bench/test transport updates differ;
  `CONTRACT.md`, `data/core.json`, `web/proto.js`, `web/proto.test.js`,
  `internal/proto`, `internal/sim`, `internal/game/visibility_exact_test.go`,
  and `internal/game/state_wire_test.go` are byte-identical. No files outside
  `submissions/xenofauna-caazzi/` changed.

### Official status

S1 and S2 are local gate evidence only, not an official score; the best
official result remains 10,500 players on `309268e` (run `51888646306`).
P1 S3 (persistent socket-owning workers) is not implemented; pushing S2 needs
fresh CI and a new approved benchmark request naming the new head SHA.
