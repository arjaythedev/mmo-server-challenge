# Million-Pound Fish performance review

This review covers the changes through [d67349e](https://github.com/Kashumir-Kaiser/mmo-server-challenge/commit/d67349e575da74c4fa564b87d03a33fc34828b7c). The [next round of measurements](offshore-load.md) uses that revision as the control.

This pass keeps the fishing economy, quest progression, crew and duel rules, map coordinates, collision data and protocol intact. Only the Million-Pound Fish submission changed. The baseline is [52bfd5a](https://github.com/Kashumir-Kaiser/mmo-server-challenge/commit/52bfd5a9c32f7add284c83fc4394d9a7c7a08aa8), which adds the missing array initializer to 9ccb701 so it builds with Rust 1.100.1. The [server revision](https://github.com/Kashumir-Kaiser/mmo-server-challenge/commit/bc1d3b74f3b581edb77bdc2bedd5ed1188d8ba5b) contains the performance changes.

## Local referee runs

**The profile-guided build passed a five-minute local hold at 4,000 players.** Tick jitter was 5 ms at p50, 46 ms at p95 and 53 ms at p99. All 21,507,891 visibility checks passed. The referee recorded zero missed ticks, dropped connections, protocol violations or late replies to 170,591 USE commands. Input latency was 54 ms at p95. This was one hold with instant warmup, seed 739538577 and the separate CPU sets described below. The 6,000-player trials were shorter screening runs. The official score requires the organizer's hardware, full ramp and confirmation hold.

The unmodified challenge referee passed the 200-player, 120-second check against the updated native binary with seed 739538577. Tick jitter was 25 ms at p95 and 36 ms at p99. The referee reported no missed ticks, disconnects, visibility misses or malformed frames. Four of 3,476 USE replies exceeded two ticks. The result met the referee's tolerance. This run overlapped compilation on the same machine.

After compilation finished, the profile-guided build passed the same 200-player check. Jitter was 2 ms at p95 and 19 ms at p99. All 3,660 USE responses arrived within two ticks. All 48,307 near checks and 284,185 far checks passed, with no missed ticks, dropped connections or protocol violations. The different CPU load prevents attributing the full timing change to compiler optimization.

### Shared CPUs at 6,000 players

Each fresh server ran one 75-second ramp step with a 45-second judgment window that included a hotspot relocation. The native server and three referee threads shared logical CPUs 0–7 of one virtual Xeon Platinum 8573C host. An independent seven-player bridge check was confined to CPU 8. The control ran first on seed 42 and second on seed 617. Both used the same threshold settings with fanout diagnostics off. Builds had finished.

Work and fanout columns give medians of the server's five-second window percentiles at 99% or more of the target population. Overruns count ticks with more than 50 ms of server work in those windows. The referee separately measures arrival jitter across players. Late USE counts responses that took more than two ticks.

| Seed | Build | Work p95 | Fanout p99 | Overruns | Jitter p95 / p99 | Late USE | Referee |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | --- |
| 42 | Control | 34.35 ms | 44.83 ms | 15/800 | 98 / 146 ms | 12/36,893 | Fail |
| 42 | Updated | 29.82 ms | 36.32 ms | 6/800 | 221 / 306 ms | 163/37,038 | Fail |
| 617 | Control | 20.16 ms | 24.20 ms | 3/800 | 120 / 126 ms | 4/37,407 | Fail |
| 617 | Updated | 21.31 ms | 27.54 ms | 3/800 | 28 / 45 ms | 0/36,768 | Pass |

All four runs reported 100% visibility, zero missed ticks and zero drops. On seed 42, server work went down while delivery jitter and late responses got worse. On seed 617, the control failed on jitter and the updated build passed. The different outcomes make a general capacity claim premature.

### Separate CPU sets at 6,000 players

The server used CPUs 0–4 and four referee threads used CPUs 5–8. The lightweight bridge check remained on CPU 8. This changes both CPU placement and the number of referee threads from the previous experiment. Compare the two builds within each seed and setup. The short tests do not isolate the effect of affinity alone.

| Seed | Build | Work p95 | Fanout p99 | Overruns | Jitter p95 / p99 | Late USE | Referee |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | --- |
| 42 | Control | 31.81 ms | 36.09 ms | 30/800 | 52 / 147 ms | 0/36,215 | Fail |
| 42 | Updated | 24.79 ms | 27.22 ms | 2/800 | 19 / 42 ms | 0/36,521 | Pass |
| 617 | Control | 28.09 ms | 41.60 ms | 9/800 | 41 / 87 ms | 0/36,921 | Pass |
| 617 | Updated | 22.92 ms | 25.63 ms | 4/800 | 17 / 50 ms | 0/37,140 | Pass |

With separate CPU sets, the median of server work p95 fell by 22% on seed 42 and 18% on seed 617. The updated build exceeded 50 ms on 6 of 1,600 sampled ticks, down from 39. Both builds retained 100% visibility with zero missed ticks, dropped clients or late USE replies in this setup. A longer test is needed to establish sustained capacity at 6,000.

## Where the work went

- **Visibility.** A row bitmap and its population counts locate the first and last occupied cells that intersect a viewer's scan. The survey checks single occupants directly, combines adjacent spans and counts transitions in partial masks without enumerating every run. Packet builders expand the selection only if they need a range list.
- **Simulation.** Movement publishes a cell change once. The pressure forecast and spawn scoring skip empty columns. In each 700-tick forced burst, the first 699 forecasts cannot affect the worker decision. The last one restores the history needed for recovery. Full diagnostics still collect all forecasts. The differential test compares worker choices against the full path through a relocation and recovery.
- **Delivery.** Each worker reuses exact-size packet buffers. A single outstanding reliable sequence fits inline. The packet path borrows shared tuning data, and normal ticks accumulate only the demand counters that affect scheduling. Tests include short sends, dirty pooled buffers, mixed selection masks and pressure recovery.
- **Fishing.** The worker moves its bounded frame buffer to the simulation. Identical broadcasts serialize once, with a separate personal echo. New accounts reuse ten default frames. Tokens and existing account state remain private. These savings apply to active fishing sessions.

The release microbenchmark ran the reference and optimized operations in alternating order for seven trials. The synthetic grid contained 22,000 positions. It also exercised 16,384 masks, including full and fragmented groups. Each trial asserted the same occupied-cell count, total run count and maximum runs per packet frame.

| Operation | Reference median | Optimized median |
| --- | ---: | ---: |
| Find occupied cells in one queried row | 41.82 ns | 4.38 ns |
| Count runs and track frame boundaries for one mask | 92.87 ns | 10.15 ns |

The reference and optimized routines run in one binary. Their ratios apply to these operations alone. They exclude the cost of building a grid, moving players, sending packets and waiting for the next tick.

## Build and validation

The final automatic build completed in 355 seconds, within the 600-second limit on this host. Its instrumented training server completed the 1,200-client scene with 51 ms p95 jitter, one millisecond over the scoring limit. The builder accepted the completed profile for compilation. Training results are kept separate from the normal binaries.

- 563 tests passed in the native release workspace run, including the common crate. The server passed 555 tests with developer tools and 557 with the competition features and threshold environment. The suites overlap. Eight optional probes were excluded from each main server run.
- All 63 client checks passed. The live two-account bridge test covered First Fish, a two-sided trade, stale confirmation, duplicate settlement, cancelled trade on disconnect, party recovery, a private catch and the four duel checks.
- The seven-account live smoke test passed on the profile-guided build. It exercised crew limits, theft and defense, owner disconnect, recovery without payout, physical ferry travel and all five Leviathan phases. Reconnecting restored the million-pound trophy, relics and progression. Repeating the sale credited the wallet only once.
- The movement helper now waits for the server to acknowledge the stop command before evaluating position. The multiplayer fixture respects the starter skiff, the quest reward and the spacing rule for concurrent casts.

## What competitors showed

These are published five-minute holds on the challenge hardware. The links point to the measured revisions. The local runs above share a host with the load generator, so they cannot establish a leaderboard score.

| Published entry | Revision | Players | Tick p99 | Bytes/player/s |
| --- | --- | ---: | ---: | ---: |
| [Snow Man's Land](https://github.com/arjaythedev/mmo-server-challenge/pull/7#issuecomment-7815889238) | f1d7b3b | 22,000 | 16 ms | 56,773 |
| [Hell Casino](https://github.com/arjaythedev/mmo-server-challenge/pull/3#issuecomment-7718913767) | f71818a | 22,000 | 40 ms | 63,783 |
| [Subota](https://github.com/arjaythedev/mmo-server-challenge/pull/18#issuecomment-7861319814) | 59f96ba | 21,500 | 42 ms | 71,105 |
| [Million-Pound Fish](https://github.com/arjaythedev/mmo-server-challenge/pull/11#issuecomment-7644969920) | 569d9ae | 10,000 | 24 ms | 38,301 |

The earlier Million-Pound Fish run failed at 11,000 players with 144 ms p99 jitter despite 100% visibility. [Snow Man's Land](https://github.com/unorig-username/mmo-server-challenge/blob/f1d7b3b3f7487e7b1506e6ce86a23401f0b0ce42/submissions/snow-mans-land-unorig-username/crates/server/src/vis.rs#L99-L179) scans contiguous row ranges. [Hell Casino](https://github.com/Spaceghost/mmo-server-challenge/blob/f71818acbacae0d2a418f5d96a9b2f5d9d22c208/submissions/hell-casino-spaceghost/server.nelua#L1537-L1555) classifies whole groups against the current and previous survey. Both informed the decision to reuse this server's existing occupied-row index. The Rust implementation keeps its viewer phases and five-snapshot history.

[Subota's map experiment](https://github.com/aresrolls/mmo-server-challenge/blob/a5bf6ce122c08075ba969ca298044e35c77d0d41/submissions/subota-aresrolls/README.md#L306-L322) showed that geography affects migration traffic. Million-Pound Fish already separates its three grounds along a free surface. Changing the routes would have changed the measured workload as well as player travel. The landmarks below distinguish the grounds without adding obstacles.

## Map and browser

| Lantern Shoal | Ternhaven |
| --- | --- |
| ![Lantern pavilion and crosscurrents at Lantern Shoal](lantern-shoal.png) | ![Ternhaven quay, stalls and shoreline](ternhaven.png) |

Glasswater Station now has a glazed dome and Marlin Exchange has a striped canopy with a fish vane. The water texture follows world coordinates, including across tile boundaries. The chart, marker locations and underwater permissions are unchanged.

In a [repeatable layout comparison](../OPTIMIZATION.md#browser-crowd-rendering), 1,000 synthetic skiffs took 2.950 ms before and 0.519 ms after. The 22,000-skiff layout fell from 73.489 to 14.502 ms. A single pile of 22,000 took 1.407 and 0.901 ms respectively. Chrome produced identical pixels for 385 cached and reference frames with the new artwork. Empty-scene timings varied. These layout timings exclude drawing and network processing.

## Reproduction

From the repository root, build the unchanged load generator. Use an archive for the control so the working branch stays in place. Both native binaries use the same shipping features with profile-guided optimization disabled for this comparison.

~~~sh
set -eu
entry=submissions/million-pound-fish-Kashumir-Kaiser
scratch=$(mktemp -d)
git archive 52bfd5a "$entry" | tar -x -C "$scratch"
cargo build --release --locked -p tide-bot
TIDE_BUILD_PGO=off bash "$scratch/$entry/build.sh"
TIDE_BUILD_PGO=off bash "$entry/build.sh"
cd "$entry"
python3 tools/bench.py --mode check --count 200 --secs 120 --profiles threshold \
  --seeds 739538577 --bot-threads 2 --port 17010 --out "$scratch/check"
taskset -c 0-7 python3 tools/bench.py --mode ramp --ramp-start 6000 --count 6000 \
  --step-secs 75 --judgment-window 45 --seeds 42 617 --profiles baseline threshold \
  --baseline-profile threshold --baseline-server "$scratch/$entry/target/release/tide-server" \
  --server target/release/tide-server --bot-threads 3 --out "$scratch/comparison"
RUSTFLAGS="-C target-cpu=native" CARGO_PROFILE_RELEASE_LTO=off \
  CARGO_PROFILE_RELEASE_CODEGEN_UNITS=12 CARGO_PROFILE_RELEASE_DEBUG=0 \
  cargo test --release --locked -p tide-server --bins benchmark_survey_windows_and_masks \
  -- --ignored --nocapture
~~~

For the separate CPU comparison, run the same ramp command without the outer `taskset`, replace `--bot-threads 3` with `--server-cpus 0-4 --bot-cpus 5-8 --bot-threads 4` and use a fresh output directory. The logical CPU numbers are specific to this machine.

Build the profile-guided version from the submission directory and repeat the check with a new output directory. The following local hold uses an immediate population target. See [the benchmark guide](threshold-benchmark.md) for the competition's full ramp and five-minute confirmation procedure.

~~~sh
bash build.sh
python3 tools/bench.py --mode hold --warmup instant --count 4000 --secs 300 \
  --seeds 739538577 --profiles threshold --server-cpus 0-4 --bot-cpus 5-8 \
  --bot-threads 4 --out "$scratch/hold"
~~~
