# Scaling Million-Pound Fish above 5,000 players

**Historical results.** These tests used the earlier 5,000-player launch threshold and regional offshore sites. The [current placement rules](current.md#world-and-protocol) allow starts anywhere on land or water once 2,152 players are online. The measurements below cover the earlier builds only.

**The server sent less data at 6,500 players. Both five-minute holds at 5,500 still failed on timing.** In the two native 6,500-player comparisons with eight workers, traffic per player fell by 10.5–14.5% and server work fell on both seeds. Jitter improved on one seed and worsened on the other. Both updated runs missed the timing limits. All results below are local unless marked as organizer results.

## Paired 6,500-player runs

The control is [d67349e](https://github.com/Kashumir-Kaiser/mmo-server-challenge/commit/d67349e575da74c4fa564b87d03a33fc34828b7c), rebuilt on the same host and byte-identical to the saved native binary. Both sides used Rust 1.100.1, native CPU instructions, thin LTO, the shipping features and threshold settings, with profile-guided optimization and optional fanout counters off. The unmodified referee used four threads on CPUs 5–8. The server used eight fanout workers sharing CPUs 0–4 on the same virtual Xeon Platinum 8573C machine. This deliberately reproduces the [previous comparison layout](optimization-results.md#separate-cpu-sets-at-6000-players) with a longer run and 500 more players.

Each fresh server ran a single 95-second ramp step. The referee judged the final 55 seconds, covering the end of the join wave, the relocation and the next 35 seconds. The control ran first on seed 42 and second on seed 617. Work and fanout are medians of five-second server percentiles for windows ending at 99% or more of target population. Overruns count ticks above 50 ms of server work. Jitter, input latency and bytes per player come from the referee's judged window. All times are milliseconds.

| Seed | Build | Work p95 | Fanout p99 | Overruns | Jitter p95 / p99 | Input p99 | Bytes/player/s | Late USE | Referee |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 42 | Control | 38.50 | 55.83 | 31/1,000 | 142 / 202 | 94 | 16,587 | 30/48,787 | fail |
| 42 | Updated | 35.91 | 55.04 | 24/1,000 | 81 / 114 | 92 | 14,187 | 1/50,011 | fail |
| 617 | Control | 35.48 | 42.12 | 31/1,000 | 41 / 79 | 88 | 13,849 | 0/50,086 | pass |
| 617 | Updated | 30.23 | 54.64 | 22/1,000 | 56 / 143 | 80 | 12,393 | 51/48,986 | fail |

The new server used **14.5% and 10.5% fewer bytes per player** and reduced median window work p95 by 6.7% and 14.8%. It exceeded the 50 ms work budget on 46 of 2,000 sampled ticks, down from 62. All 6,165,396 visibility checks on the updated build passed, with zero missed ticks, disconnects, movement acknowledgement errors or protocol violations.

**Both updated runs failed on jitter.** On seed 42, p99 improved from 202 to 114 ms. On seed 617, p99 worsened from 79 to 143 ms and the fanout tail grew. The referee saw 51 late USE replies on that run. Both versions met the input and accuracy limits. The server's own timing excludes several sources of delay, including late starts and the time before the referee processes a packet.

Offshore placement has a visible cost in the join wave. At the first jump, the share of chasers within 300 units changed from 72.3% to 66.7% on seed 42 and from 69.1% to 64.4% on seed 617. These are single-step samples. The 50% threshold is enforced on each period in the longer hold.

### Four workers on the same five server CPUs

A second pair used seed 617 and four workers, allowing an even split of the 16 ports. All other ramp arguments were unchanged. The control ran first.

| Build | Guest CPU steal | Work p95 | Overruns | Jitter p95 / p99 | Bytes/player/s | Referee |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Control | 16.80% | 57.09 | 122/1,000 | 293 / 418 | 14,312 | fail |
| Updated | 5.57% | 28.24 | 13/1,000 | 51 / 100 | 11,714 | fail |

The updated run missed both strict thresholds, p95 below 50 ms and p99 below 100 ms. The drop in CPU steal between runs prevents attributing the timing difference to the code or choosing a production worker count from this test. Both versions delivered 100% visibility with zero missed ticks and zero drops. The eight-worker production setting on the challenge machine remains unchanged.

## Five-minute local holds

### First run

The profile-guided build **failed at 5,500** with seed 739538577 and instant warmup. It used four server workers on CPUs 0–4 and four referee threads on CPUs 5–8. The release build finished in 281 seconds including profile collection. This test checks sustained behavior under local constraints. It changes the compiler profile, worker count, player count, seed and duration from the eight-worker runs.

| Measure | Result |
| --- | ---: |
| Tick jitter p50 / p95 / p99 | 21 / 337 / 800 ms |
| Input latency p95 / p99 | 76 / 145 ms |
| USE replies later than two ticks | 653 / 236,924 |
| Server ticks over 50 ms in sampled windows | 338 / 6,000 |
| Visibility checks passed | 29,303,339 / 29,303,339 |
| Chasers close enough at the five jumps | 90%, 99%, 100%, 100%, 99% |
| Missed ticks / drops / protocol violations | 0 / 0 / 0 |

The referee failed the run on jitter and late USE. It also counted 32 movement acknowledgement errors and 37 unexpected rejections, both below its failure limits. At tick 4,300 the preceding five seconds had 30 overruns. Fanout took 143.2 ms at p99 against 144.2 ms for total server work at p99. Schedule lateness reached 1,045 ms at p99 in that window. A long tick delays subsequent ticks even after server work drops below 50 ms.

During the final 93 one-second samples, guest-wide CPU steal averaged 21.4% and peaked at 49.7%. The virtual machine lost substantial execution time during this interval. These samples began after the initial slowdown, so they cannot explain every spike. The local runner now reports `host_steal_pct` from Linux CPU counters for the entire referee process, including warmup. The field is blank where the counters are unavailable. It never changes the verdict.

### Repeat with CPU sampling from startup

The **second 5,500-player hold also failed**, this time only on jitter. Both holds used identical binaries, settings, terrain and seeds. Only the referee report path changed in its command. The second run recorded 7.57% CPU steal across the entire process. The first sample covers only the last 93 seconds of the first hold, so the two CPU averages cover different intervals.

Tick jitter p50 / p95 / p99 was 19 / 174 / 273 ms. Input latency was 60 / 93 ms at p95 / p99. There were 116 overruns in 6,000 sampled ticks and 167 late replies to 236,043 USE requests. All 28,467,659 visibility checks passed with zero missed ticks, drops or protocol violations. The five approach rates were 92%, 99%, 100%, 100% and 99%.

These runs share one virtual host with the referee. They cannot establish a new official capacity. The main unresolved problem is the tail of fanout during sustained movement. The relevant next comparison is a full ramp and confirmation on separate server and load-generator machines.

## What changes in a crowded world

With 5,000 online, the next arrival launches offshore. Current skiffs keep their locations. Everyone can still talk to Old Tern, fish, move, trade and follow the same event. The extra distance to the current frenzy is the main gameplay cost. The straight-line upper bound at launch increases from 3,973 to 4,973 units, or ten seconds of straight-line sailing at full speed. Individual trips vary by more than that. Once population falls to 4,999, the next arrival draws from the regular deck.

Above 5,000, the production scheduler sends directly and skips a second geometry pass that would otherwise predict crowd pressure. The earlier server tried a queued path seven times in one overloaded 8,500-player diagnostic run. All seven trials ended, and the log recorded producer stalls exceeding 100 ms in aggregate. This diagnostic had counters enabled and is excluded from the paired runs.

The visibility and packet optimizations apply at all populations. Short runs of cells share distance checks. A compact identity history follows live players across row changes. The sender writes sparse selections directly into a reserved packet buffer, shares Linux segmentation headers only for matching strides and keeps packet counters local to sending threads. [Implementation and fallback details](current.md) cover the 20 Hz update, four-tick survey and recovery rules.

## Evidence from other entries

The organizers [confirmed 23,000 players for AGI is here, bro](https://github.com/arjaythedev/mmo-server-challenge/pull/20#issuecomment-7876859452) at 36 ms p99 jitter. Its 24,000-player ramp passed, then the hold failed at 268 ms p99. The [measured revision](https://github.com/Lionhearted1/mmo-server-challenge/blob/73ac0fd63938c5667997916a3daf70f6004ccc08/submissions/agi-is-here-bro-lionhearted1/crates/server/src/game.rs#L449-L490) tried 24 random positions with a 1,500-unit event exclusion. [Snow Man's Land](https://github.com/unorig-username/mmo-server-challenge/blob/f1d7b3b3f7487e7b1506e6ce86a23401f0b0ce42/submissions/snow-mans-land-unorig-username/crates/server/src/vis.rs#L99-L179) processes spatial rows together.

Million-Pound Fish uses 16 draws from prevalidated water, counts moving skiffs and bounds the distance to the active ground. The [organizer's guidance](https://github.com/arjaythedev/mmo-server-challenge/pull/8#issuecomment-7640002049) requires one game path for everyone. Only live population controls this change. The server never inspects names, client type, gameplay activity or seeds to decide whether to enter this mode.

## What the isolated tests tell us

The launch test freezes skiffs where they spawn. It starts fresh at each venue with seed 42 and counts pairs involving a later arrival above 5,000, measured at their actual coordinates. A pair within 50 units needs four updates per direction over four ticks. A pair beyond 50 and within 150 needs one. For a stationary population, the last column counts that recurring work in one direction summed across three independent worlds. It excludes initial visibility, movement, event messages, packet overhead and other traffic.

| Online per world | Launch rule | Near pairs | Far-only pairs | Updates per four ticks |
| ---: | --- | ---: | ---: | ---: |
| 10,000 | Regular throughout | 64,306 | 0 | 257,224 |
| 10,000 | Offshore above 5,000 | 3,263 | 114,007 | 127,059 |
| 22,000 | Regular throughout | 415,939 | 0 | 1,663,756 |
| 22,000 | Offshore above 5,000 | 76,011 | 847,344 | 1,151,388 |

This reduces the stationary pair workload by **50.6% at 10,000** and **30.8% at 22,000**. It also creates more far-only neighbors who need initial introductions. The old deck spaces distinct sites over 155 units apart, then reuses those same sites. That accounts for its zero far-only pairs in this stationary case. Real players converge at the frenzy, so the launch test alone cannot predict a score.

In a separate synthetic visibility comparison, 8,800 of 22,000 players started within 300 units of one point. Players moved and approximately one in 107 slots was replaced per tick. Across 13 publications both paths selected 80,726,945 STATE rows, including 25,928,266 near rows. The combined hash of expanded row ranges and event IDs matched. The internal selection list shrank from 5,562,609 entries to 2,421,283. The wider scans examined 131,855,335 candidates, up from 111,684,474. These are in-process counts from a temporary comparison harness. They use IDs for INFO payloads and exclude UDP delivery.

## Gameplay and correctness

Three accounts used the official bridge alongside 5,200 referee clients. Two joined offshore and finished First Fish, earning 97 and 19 XP. Reconnecting restored the account during the hold. Inventory, progression and ecology survived the drain to three players, a normal-deck reconnect and a subsequent catch worth another 12 XP. This ran on the intermediate build with placement and scheduling changes. Its 60-second timing window failed at 103 / 178 ms jitter p95 / p99. Visibility passed all 5,023,943 checks, with no missed ticks, drops, protocol violations or late replies across 43,923 USE actions. Compilation overlapped its initial ramp.

The combined changes passed 559 default server tests, 561 with developer tools, 563 with the release features and threshold environment, 10 common tests and 63 client checks. The counts overlap. Coverage includes crossing back through 5,000, slot reuse and tick wrap, padded SIMD tails, every possible first packet split and mixed GSO strides. The launch comparison runs separately. The native arithmetic audit sampled 4,590,042 coordinates. The independent terrain check verified 6,711, 10,187 and 6,627 eligible offshore launch points.

The release binary passed the unmodified referee's 200-player, 120-second conformance check with both event moves. Tick jitter p95 / p99 was 2 / 7 ms and input latency p95 / p99 was 45 / 49 ms. It passed all 309,687 visibility checks, all 481,138 movement and acknowledgement checks and all 3,559 USE deadlines. This low-population conformance result does not measure capacity.

## Reproduce

From the repository root, keep the working branch in place and extract the earlier submission into a scratch directory. Use a host with at least nine available logical CPUs for this affinity layout. The unmodified referee comes from the challenge workspace. The submission itself builds independently.

~~~sh
set -eu
entry=submissions/million-pound-fish-Kashumir-Kaiser
scratch=$(mktemp -d)
git archive d67349e "$entry" | tar -x -C "$scratch"
cargo build --release --locked -p tide-bot
TIDE_BUILD_PGO=off bash "$scratch/$entry/build.sh"
cd "$entry"
cargo test --locked -p tide-server compare_fleet_launch_density -- --ignored --nocapture
python3 tools/verify-current.py
bash build.sh
run=$(ls -dt target/auto-pgo/runs/* | head -1)
python3 tools/bench.py --profiles baseline threshold --baseline-profile threshold \
  --baseline-server "$scratch/$entry/target/release/tide-server" \
  --server "$run/control/tide-server" --mode ramp --ramp-start 6500 --count 6500 \
  --step-secs 95 --judgment-window 55 --seeds 42 617 --server-cpus 0-4 \
  --bot-cpus 5-8 --bot-threads 4 --out "$scratch/paired" || cat "$scratch/paired/summary.csv"
python3 tools/bench.py --profiles threshold --server target/release/tide-server \
  --mode hold --warmup instant --count 5500 --secs 300 --seeds 739538577 \
  --server-cpus 0-4 --workers 4 --bot-cpus 5-8 --bot-threads 4 --out "$scratch/hold" || cat "$scratch/hold/summary.csv"
python3 tools/bench.py --profiles baseline threshold --baseline-profile threshold \
  --baseline-server "$scratch/$entry/target/release/tide-server" \
  --server "$run/control/tide-server" --mode ramp --ramp-start 6500 --count 6500 \
  --step-secs 95 --judgment-window 55 --seeds 617 --server-cpus 0-4 --workers 4 \
  --bot-cpus 5-8 --bot-threads 4 --out "$scratch/workers4" || cat "$scratch/workers4/summary.csv"
python3 tools/bench.py --profiles threshold --server target/release/tide-server \
  --mode check --count 200 --secs 120 --seeds 739538577 --bot-threads 2 --out "$scratch/check"
python3 tools/bench.py --profiles threshold --server target/release/tide-server \
  --mode hold --warmup instant --count 5500 --secs 300 --seeds 739538577 \
  --server-cpus 0-4 --workers 4 --bot-cpus 5-8 --bot-threads 4 --out "$scratch/repeat"
~~~
