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
