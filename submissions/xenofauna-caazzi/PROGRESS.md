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
