# Four-way MMO shootout

The official UDP referee drives four complete game servers. All four use the frozen v1 contract, a 20 Hz world, sixteen ports and a 1,400-byte datagram limit. The final Hell Casino package has its own runs below.

## Local referee results

These are the fixed comparison builds from before the casino rules and boarding salons. Each cell gives the referee verdict and p99 tick jitter for a 300-second hold. The additional port-worker prototype reuses the native simulation and distributes outgoing snapshots across two CPU workers. [Executable hashes, judged latencies, traffic and failure reasons](results.json)

| Implementation | 1,000 players | 1,500 players | 2,000 players |
| --- | --- | --- | --- |
| Upstream Nelua, single thread | Pass / 11 ms | Pass / 38 ms | Fail / 294 ms |
| Nelua + Bend, single game thread | Pass / 17 ms | Pass / 16 ms | Fail / 143 ms |
| Native Bend, both Signal Drift builds | Fail / 2,001 ms each | — | — |
| Upstream Rust, Tidepool | Pass / 32 ms | Pass / 43 ms | Fail / 197 ms |
| Nelua, two port workers | — | Pass / 26 ms | Pass / 20 ms |

This comparison selected upstream Nelua with two port workers for the first Hell Casino release. Subsequent releases size the port pool to the available CPUs. [Current replication and capacity tests](../scaling/README.md) At 2,000 the prototype passed with 13 ms p95 jitter, all visibility checks correct, zero missed ticks and zero dropped connections. It used 10,602 bytes/player/s during the hold and 9,400 over the whole run. The single-thread and hybrid exchanged the lead at smaller populations. The hybrid remains a comparison build. Both standalone Bend builds missed over 63% of ticks at 1,000 (63.37% initial, 63.67% packaged). We retired that server from higher-load trials. Bend's packing experiments and Tidepool's batched sockets remain independently useful. These verdicts apply to the measured programs and workload.

## Original playable Hell Casino build

The original playable server built on Ubuntu 24.04 with GCC 13.3 and upstream Nelua. The official referee passed every core check with 200 players over 120 seconds. In a five-minute hold, **1,500 passed** at 15 ms p95 and 25 ms p99 tick jitter, 57 ms p95 input latency, full visibility, zero missed ticks and zero drops. The held traffic was 7,288 bytes/player/s (6,584 across ramp and hold). **2,000 failed** at 117 ms p95 and 136 ms p99 tick jitter. That run also had full visibility, zero missed ticks and zero drops. The compiled server hash begins `9ec2a994d3dd`. These are local measurements of the playable game. The WebAssembly and WebGPU renderers run on clients. [Full referee measurements](results.json)

## Entrants

| Entrant | Code under test |
| --- | --- |
| Nelua | Meteor Relay built with upstream edubart/nelua-lang at `a58450563e2d2ec49bff499865c8b5cfdf6ff81a`. One thread advances the world, caches each exact f32 STATE row and builds the outgoing snapshots in the first round. |
| Nelua + Bend | The same game and socket shim. A native Bend 2.0.40 function classifies the exact 50/150/155-unit radii. It runs in-process, with link-time optimization across the generated C. Each call takes two f32s and returns one band. |
| Bend | Signal Drift, a separate real game built with upstream Bend's native backend. This tests the complete session, simulation, replication and UDP implementation. |
| Upstream fishing game | The release build of the original Rust Tidepool, with its own gameplay extensions, layers, spawn policy and terrain file on both server and referee. |

The official compiler and original fishing game are pinned. [Upstream Nelua](https://nelua.io/) · [Bend 2.0.40](https://github.com/bendlang/bend/tree/v2.0.40) · [Pinned challenge](https://github.com/arjaythedev/mmo-server-challenge/tree/39fd6b042a6052dd4273ca612b23392121e29270)

## Method

The local host ran Fedora Linux 7.1.10 on an i7-9700K. Four physical cores were available to the batch. Servers got CPUs 0 and 1, and the two referee threads got CPUs 2 and 3. One hold ran at a time with a fresh process, hotspot seed 42 and bot seed 718. The referee used the normal join ramp, then judged 300 s at the target count. The v1 seeds control hotspot and bot behavior. The games choose their own spawns and gameplay RNG, and scheduling affects movement. Tidepool and Signal Drift do different game work. The Nelua/hybrid pair controls those implementation differences more closely.

Read `valid`, `void`, the whole-run odds result and the judged step verdict together. A failed step can have a zero referee process exit code. Upstream ranks the highest passing five-minute hold, then lower held tick-jitter p99, then fewer bytes/player/s. The results include bytes/player/s over the judged window and over the whole run. A server that misses ticks also sends fewer updates. Mean CPU cores are process CPU seconds divided by wall seconds including warmup. RSS is the server's peak resident KiB. Official scoring requires the designated AWS machine. Upstream reports a 13,000-player confirmation on its earlier pre-terrain build. [Scoring method and historical reference](https://github.com/arjaythedev/mmo-server-challenge/blob/39fd6b042a6052dd4273ca612b23392121e29270/README.md#tidepool-the-reference-entry)

## Matched visibility kernel

All three language variants process the same 4,194,304 generated f32 displacement pairs per sample. Each computes the inclusive squared-distance bands and folds every output into the same ordered hash. Generation and hashing are timed alongside classification. Two runs use reversed implementation order, three warmups and 20 measured samples each, all pinned to one CPU. All 23 checksums match across both runs and all three implementations. The millisecond clock limits the resolving power of this measurement.

| Implementation | Median | p95 | Median ns/pair including input and hash |
| --- | ---: | ---: | ---: |
| Nelua | 11 ms | 12 ms | 2.62 |
| Nelua + Bend | 11 ms | 12 ms | 2.62 |
| Bend | 11 ms | 13 ms | 2.62 |

The native predicate earns Bend a place for further batch experiments. It buys no measurable advantage at this per-pair boundary. The host shim calls an internal generated numeric routine with a live Bend runtime environment. Its ABI is pinned to 2.0.40. The shipping Nelua server needs neither that ABI nor the runtime. [Nelua kernel](aoi.nelua) · [Bend kernel](aoi.bend) · [Hybrid host](hybrid/host.c)

## Reproduction

Use the full checkout of the pinned challenge above and upstream Nelua and Bend. Run the examples from the submission directory. The paired build emits both variants through the same Clang front end with `-O3 -flto -ffp-contract=off`. The independent shipping build uses `./install.sh` and `./build.sh` on stock Ubuntu 24.04. Run each hold against an unused range of sixteen UDP ports. Adjust the CPU masks if the host's allowed CPUs differ.

```sh
CC=clang NELUA=/path/to/upstream/nelua BEND=/path/to/bend ./research/shootout/build.sh
python3 research/shootout/kernels.py --cpu 0 --output /tmp/meteor-kernels
challenge=/path/to/pinned/challenge
(cd "$challenge" && cargo build --release --locked -p tide-server -p tide-bot)
referee="$challenge/target/release/tide-bot"
python3 research/shootout/run.py nelua --server build/shootout/nelua --bot "$referee" --output /tmp/meteor-hold-nelua
python3 research/shootout/run.py hybrid --server build/shootout/hybrid --bot "$referee" --output /tmp/meteor-hold-hybrid
python3 research/shootout/run.py bend --server /path/to/signal-drift/build/server --bot "$referee" --output /tmp/meteor-hold-bend
python3 research/shootout/run.py tidepool --server "$challenge/target/release/tide-server" --bot "$referee" --upstream-root "$challenge" --output /tmp/meteor-hold-tidepool
```

Each output directory is new and contains both logs, the referee report, the executable hashes and host CPU/RSS counters. Pass `--count 1500 --seconds 300` for a second load. The optional compact codec exercises a different production rendering format; its CPU and GPU measurements are described separately. [Compression and scale study](../fanout/README.md)

Tidepool’s Linux transport pools buffers, groups segments for one destination with UDP_SEGMENT and uses sendmmsg to submit batches. The revised Nelua entry implements those ideas with an ordered queue per port and a fallback for routes that reject segmentation. [Tidepool UDP implementation](https://github.com/arjaythedev/mmo-server-challenge/blob/39fd6b042a6052dd4273ca612b23392121e29270/crates/server/src/udp.rs#L356) · [Hell Casino measurements](../scaling/README.md)
