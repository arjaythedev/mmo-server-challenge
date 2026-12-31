# Hell Casino under load

The [lower quays](quays.md) now connect thirteen exchanges with five curved walks. The earlier measurements below used the [sixteen-stop floor](cashiers.md) unless stated otherwise. Choose the matching terrain and navigation driver when repeating a run.

## The 28,000-player replay

The last published [Hell Casino result](https://github.com/arjaythedev/mmo-server-challenge/pull/3#issuecomment-7718913767) held 22,000. [Subota](https://github.com/arjaythedev/mmo-server-challenge/pull/18#issuecomment-8000132092) held 28,000 and [PR #20](https://github.com/arjaythedev/mmo-server-challenge/pull/20#issuecomment-8098307324) held 27,000. During the [PR #20 rerun](https://github.com/arjaythedev/mmo-server-challenge/pull/20#issuecomment-8127918330), it reached 28,000 on the way up. Its five-minute hold at that population recorded 189 ms p99 jitter, over the 100 ms limit. It passed at 27,000 with 56 ms p99. These scores include five minutes of live delivery on the competition hardware. A replay can isolate work and traffic demand, but cannot award a score.

Three changes address different parts of that load.

* **Crowd movement.** The [Subota map](https://github.com/arjaythedev/mmo-server-challenge/blob/635f37eea0f7fd0eb7b1bbba90b122e7afba6c75/submissions/subota-aresrolls/terrain.txt) spaces exchanges one hotspot jump apart along the axes. This keeps more chasers in parallel lanes. Hell Casino pairs that layout with a clear area around the cart and rotates boarding parties through eligible reception desks. [Map details](cashiers.md)
* **Visibility.** Inspired by the [strip index in PR #20](https://github.com/arjaythedev/mmo-server-challenge/blob/082843395ac557213911662265b1269e7ee1ec56/submissions/agi-is-here-bro-lionhearted1/crates/server/src/fan3.rs), each 32-unit strip uses 32-unit buckets on quiet stretches and 4-unit buckets starting at 192 occupants. The [direction of the strips](#packing-along-the-crowd) follows the crowd. A circle covers entire runs in the middle. The edge masks use exact distances. The existing four survey phases and shared position history still determine INFO and LEAVE across all layers and ports. The writer uses [PR #13’s approach](https://github.com/arjaythedev/mmo-server-challenge/pull/13) to gather sparse rows at a circle’s edge.
* **Delivery.** The workers share complete runs of 105 records between recipients, keeping headers, reliable data and partial runs private. A socket returns to the queue after 128 viewers. Completion counts sockets, so a delayed idle thread cannot stall a completed tick. Background receivers fill a second inbox while the previous one is consumed. Only the simulation thread applies inputs. Recipients on each socket stay in the same group as they walk. Workers send the groups in sequence and visit neighboring players together within each one. The default advances one tick at a time, even when late.

[Subota’s author](https://github.com/arjaythedev/mmo-server-challenge/pull/18#issuecomment-8130832253) attributed part of the p99 improvement to jumping over late ticks. One earlier 28,000-player attempt failed with 0.62% missed ticks despite p99 of 71 ms. [PR #20’s author](https://github.com/arjaythedev/mmo-server-challenge/issues/21#issuecomment-8116400397) reported 27,000 with skipping off. The [wire contract](../../../../docs/PROTOCOL.md) calls for a TICK_END for every player on every tick. All measurements below use that setting unless the experiment explicitly says otherwise.

### Gradual arrivals with varied names

On the #13 and #18 routes I replayed the climbs on the original [f71818a](https://github.com/Spaceghost/mmo-server-challenge/commit/f71818acbacae0d2a418f5d96a9b2f5d9d22c208) and [f6f85a5](https://github.com/Spaceghost/mmo-server-challenge/commit/f6f85a5cd9121759fc1ae67e6ad73edc059d4547), including the [smaller scans](#measuring-the-smaller-scans) and [spatially ordered names](#reading-names-in-spatial-order). The next two routes came from [Four Winds](https://github.com/arjaythedev/mmo-server-challenge/pull/25#issuecomment-8201055751) and [The Nether’s Farm](https://github.com/arjaythedev/mmo-server-challenge/pull/26#issuecomment-8201034567). Both held 27,000 on the official machine. I compared the original server with [0910229](https://github.com/Spaceghost/mmo-server-challenge/commit/09102297e9f524c6064a79e6f9f1498154418123) on those two routes, reversing the order on the second one. The new build’s optional early receive was off.

Each server used its own map, four workers and the same in-memory client driver. The PR numbers identify the seeds. The busiest second is the 20 consecutive ticks with the most IPv4 bytes in each run. Server CPU adds up work across threads inside each tick and excludes the input generator and client decoder.

| Players and route | Server CPU ms/tick | CPU ms/tick in busiest second | Peak IPv4 Gbit/s | Longest queue at 40 Gbit/s, ms | Ticks with over 50 ms queued |
| --- | ---: | ---: | ---: | ---: | ---: |
| 28,000 · #18 · 718494030 | 53.59 → 29.88 | 82.86 → 49.63 | 46.02 → 39.08 | 662.66 → 0.00 | 273 → 0 |
| 28,000 · #13 · 321857849 | 54.24 → 30.15 | 92.05 → 46.04 | 41.53 → 42.70 | 57.84 → 172.00 | 16 → 68 |
| 30,000 · #18 · 718494030 | 59.19 → 33.27 | 95.66 → 55.57 | 52.81 → 44.42 | 3,445.26 → 231.23 | 1,337 → 222 |
| 30,000 · #25 · 371462461 | 55.53 → 31.98 | 94.09 → 51.25 | 47.64 → 47.30 | 815.85 → 601.80 | 666 → 440 |
| 30,000 · #26 · 188726638 | 55.62 → 32.23 | 89.56 → 53.93 | 51.44 → 45.31 | 3,434.92 → 313.65 | 818 → 258 |

At 28,000 the two runs averaged **44.3% less CPU**. Peak demand fell 15.1% on #18 and rose 2.8% on #13. At 30,000, mean CPU across the three routes fell from 56.78 to 32.49 ms per tick (**42.8%**). The busiest seconds averaged 93.10 → 53.58 ms of CPU per tick. Peak demand fell 15.9% on #18, 0.7% on #25 and 11.9% on #26. Even on an ideal 40 Gbit/s link the new server would still have over 100 ms of data queued on 144, 365 and 175 ticks respectively. The [live referee](#live-checks-on-the-shared-host) measures arrival times on real sockets.

| Players and route | Elapsed p99 ms | Ticks taking over 50 ms | Shift in send order, p99 in percentage points | Payload B/player/s including climb |
| --- | ---: | ---: | ---: | ---: |
| 28,000 · #18 | 141.25 → 111.88 | 2,440 → 1,103 | 99.09 → 10.65 | 80,267 → 76,219 |
| 28,000 · #13 | 183.31 → 124.29 | 3,555 → 1,048 | 98.47 → 10.98 | 80,058 → 77,854 |
| 30,000 · #18 | 159.32 → 103.53 | 3,989 → 1,122 | 98.97 → 10.76 | 85,707 → 81,477 |
| 30,000 · #25 | 54.62 → 45.17 | 96 → 44 | 99.11 → 11.46 | 86,412 → 83,327 |
| 30,000 · #26 | 54.86 → 37.15 | 97 → 16 | 99.12 → 10.93 | 86,062 → 81,969 |

Host load varied between sets, so compare elapsed times within each pair. Both builds exceeded the 50 ms work budget on some ticks in every replay. Each measured run delivered all 168 million or 180 million TICK_ENDs to the decoder with zero gaps, incomplete snapshots or decode errors. All 11,162 or 11,997 chasers reached the cart at each of five checks. At 30,000 the climb takes 35,120 ticks and follows two more cart jumps than the climb to 28,000.

To repeat, use the [gradual admission command](#gradual-admission) with `CROWD_NAMES=1`, the population and seed from the table, and `WARM_TICKS` unset. Use the same driver for both revisions. The [ten traces](admission.json.gz) include every measured tick, the driver reports and the five arrival counts. [Open the interactive comparison](#compare-traffic-and-backlog) and select **Varied names** to inspect the bursts.

### Four routes at fixed load

The tables compare PR #3 at [f71818a](https://github.com/Spaceghost/mmo-server-challenge/commit/f71818acbacae0d2a418f5d96a9b2f5d9d22c208) with the server at [f9be357](https://github.com/Spaceghost/mmo-server-challenge/commit/f9be357e3a3e2e87d923c9361faca560c3b3d295). All runs use the same instrumented driver, each binary’s own terrain, four fanout workers and the same four logical CPUs on a shared i7-9700K. The seeds come from the official holds linked above, including both #20 results. The subsequent [reliable tip change](https://github.com/Spaceghost/mmo-server-challenge/commit/8aee09ca9ef647f018824640a52a4cccf9a8e968) affects aimed coin throws in the game extension.

The fixed-load driver admits 100 clients per tick, uses fixed destination offsets for the chasers, warms up for 2,400 ticks and measures 6,000. Each of the eight runs delivered 168,000,000 TICK_END frames with zero gaps, incomplete snapshots or decode errors. All 11,162 chasers reached the cart on all five measured legs of each run.

![Rolling IPv4 demand at 28,000 players after fixed and gradual admission](load.svg)

Each plot shows the final five minutes. The cart moves every minute. The right-hand plots use the [gradual admission schedule](#gradual-admission) and fresh destination offsets. The two schedules reach full population at different points along the hotspot path. [Explore the traces and change the link rate](#compare-traffic-and-backlog)

Each cell reads **PR #3 → this build**. CPU is the sum across threads for a tick, less the measured input generator and client decoder. It excludes the kernel send. Elapsed time covers the entire tick’s work including both callbacks and scheduling delays. The simulation clock runs as fast as possible. Traffic is the amount to send at the required 20 Hz. Only live tests measure delivery jitter.

| Seed from | CPU ms | Mean IPv4 Gbit/s | Peak IPv4 Gbit/s | Elapsed p95 ms | Elapsed p99 ms | Ticks over 50 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| #3 · 121010970 | 51.42 → 35.09 | 23.51 → 23.17 | 34.40 → 32.25 | 397.15 → 264.37 | 990.26 → 580.19 | 4,743 → 3,798 |
| #18 · 718494030 | 50.47 → 33.57 | 23.25 → 23.41 | 33.14 → 34.12 | 266.48 → 144.11 | 528.45 → 285.32 | 3,562 → 2,681 |
| #20 · 148577804 | 52.20 → 34.63 | 23.83 → 23.07 | 36.25 → 34.70 | 245.78 → 169.19 | 419.18 → 322.81 | 4,493 → 2,573 |
| #20 · 627183023 | 50.92 → 32.52 | 23.28 → 23.20 | 40.09 → 35.15 | 374.06 → 101.90 | 849.07 → 285.58 | 5,099 → 1,244 |

Estimated server CPU fell **33.7%** (51.251 to 33.955 ms per tick) across these four routes. With both callbacks included the reduction was 22.4% (59.015 to 45.822 ms). The decoder has to join the outgoing scatter/gather segments to parse them. The mean of the four peak rates fell **5.3%**. On #18’s seed the peak **rose 3.0%** here. Both builds had long elapsed tails.

| Seed from | Shift in send order, p99 in percentage points | STATE records over five minutes |
| --- | ---: | ---: |
| #3 · 121010970 | 99.14 → 9.77 | 63,912,180,347 → 62,993,246,373 |
| #18 · 718494030 | 99.33 → 9.69 | 63,199,865,054 → 63,693,672,461 |
| #20 · 148577804 | 99.18 → 9.47 | 64,790,046,688 → 62,745,408,765 |
| #20 · 627183023 | 99.25 → 9.53 | 63,302,548,429 → 63,097,865,447 |

### Two-worker comparison

| 28,000 players, 6,000 measured ticks | PR #3 head `f71818a` | New index, map and delivery |
| --- | ---: | ---: |
| TICK_END frames | 168,000,000 | 168,000,000 |
| Incomplete snapshots / gaps / decode errors | 0 / 0 / 0 | 0 / 0 / 0 |
| STATE records | 65,001,800,434 | 62,688,257,552 |
| Process CPU including driver, ms/tick | 54.746 | 40.063 |
| Of which client decode, ms/tick | 5.447 | 9.652 |
| CPU excluding client decode, ms/tick | 49.299 | 30.411 |
| Mean / peak rolling second at 20 Hz, IPv4 Gbit/s | 23.904 / 38.795 | 23.032 / 33.883 |
| Peak datagrams per 20 ticks | 3,810,012 | 3,377,910 |
| Elapsed work p95 / p99, ms | 110.894 / 214.119 | 226.954 / 366.352 |
| Elapsed work over 50 ms, ticks | 2,635 | 3,978 |

Both binaries ran with their respective terrain files on two logical CPUs of the same machine. Forty percent of clients used the referee's navigation, with 11,162 of 11,162 chasers in range at each measured jump. The fixture reconstructs scatter/gather payloads before decoding. Subtracting its measured decode CPU leaves input generation, protocol handling and replication, excluding the kernel send. CPU excluding decode fell 38.3% and peak IPv4 bandwidth fell 12.7%. The host was busy, including a simultaneous software rendering job, and the second run had worse elapsed tails. These elapsed times include scheduling delays and are different from the referee's network jitter.

Build the [stock navigation driver](cashiers.md#reproduction) once. Run each binary in its own submission directory with the same absolute path to the driver. For the four routes above, use CPUs `0-3`, set `FANOUT_WORKERS=4 TRACK_ORDER=1` and substitute each seed in turn.

```sh
driver="$PWD/build/stock-nav"   # Set in the new submission before changing directories.
taskset -c 0,1 env PORT=28400 BIND_ADDRESS=127.0.0.1 HOTSPOT_SEED=594494449 REPLAY_CLOCK=1 \
  FANOUT_WORKERS=2 CROWD=28000 CHASE_PERCENT=40 WARM_TICKS=2400 SAMPLE_TICKS=6000 \
  CASINO_REFERENCE_MAP="$PWD/terrain.txt" LD_PRELOAD="$driver/replay.so" ./build/hellcasino
```

Set `CROWD_TICK_TRACE=trial.csv` to record one row per measured tick. Each row includes payload bytes, datagram count, elapsed nanoseconds and process CPU nanoseconds. Subtract `decode_ns` for the two-worker estimate above. Also subtract `input_ns` for the four-worker comparisons. Add 28 bytes per datagram, sum over 20 consecutive ticks and multiply by eight to get the IPv4 demand in bits per second at the target rate.

### Finishing on the 20 Hz clock

Set `CROWD_PACE=1` to release measured ticks at 50 ms intervals. Warmup still runs as fast as the host allows. A late tick leaves less time for the next one. The driver keeps the original schedule and runs every tick. Leave `REPLAY_CLOCK=1` on to give both builds the same game clock and random seed. Pacing uses the host's monotonic raw clock separately.

```sh
python3 -B research/scaling/build_nav.py
env PORT=28400 BIND_ADDRESS=127.0.0.1 HOTSPOT_SEED=718494030 REPLAY_CLOCK=1 \
  FANOUT_WORKERS=4 CROWD=30000 CROWD_NAMES=1 WARM_TICKS=2400 SAMPLE_TICKS=6000 \
  CROWD_PACE=1 CROWD_TICK_TRACE="$PWD/build/paced.csv" \
  CASINO_REFERENCE_MAP="$PWD/terrain.txt" LD_PRELOAD="$PWD/build/stock-nav/replay.so" \
  ./build/hellcasino >build/paced.json
```

The CSV gains one column, `completion_ns`, measured from the scheduled start to the end of the tick. Subtract `elapsed_ns` to find how late that tick began. For example, 15 ms of work starting 40 ms late finishes at 55 ms and counts as one missed deadline. The JSON reports `completion_p95_ms`, `completion_p99_ms`, `completion_max_ms` and `missed_deadlines`. A tick finishing exactly at 50 ms meets its deadline.

These timings include input generation, decoding, worker scheduling and any delay carried over from diagnostics on the previous tick. The command above runs entirely in memory. It can't measure network delivery or the referee's jitter. The [replay check](../../checks/replay.py) verifies the schedule, traffic, send order and visibility against an unpaced run.

#### Two paced pairs at 30,000

I ran the command above on CPUs 0–3 of the shared i7-9700K with the same driver ([157f862](https://github.com/Spaceghost/mmo-server-challenge/commit/157f8628a14729b8574d1ad4095b8f98a0f785a1)). Each server used its own terrain, fixed admission of 100 players per tick, names of one to sixteen bytes and the seed from [#18](https://github.com/arjaythedev/mmo-server-challenge/pull/18#issuecomment-8000132092). The second pair reversed the order. Each row covers 6,000 ticks after 2,400 warmup ticks.

| Run | Server | Server CPU ms/tick | Work over 50 ms | Missed deadlines | Finish p95 / p99 ms | Latest finish ms |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | f71818a | 51.320 | 78 | 164 | 41.494 / 110.401 | 308.017 |
| 2 | 7e4e028 | 28.758 | 7 | 7 | 24.229 / 32.290 | 73.790 |
| 3 | 7e4e028 | 28.528 | 6 | 6 | 20.171 / 25.795 | 72.500 |
| 4 | f71818a | 51.217 | 31 | 68 | 35.265 / 52.824 | 196.972 |

Across the two runs per build, mean server CPU fell **44.1%**, from 51.27 to 28.64 ms per tick. This sums work on all threads and subtracts input generation and decoding. Work and finish times use elapsed time, including the clients. A long tick can make later ticks late too. The first run missed 164 deadlines despite only 78 ticks taking over 50 ms to execute. The host was shared, and delays varied even between repeats of the same binary.

Each run delivered **180,000,000 TICK_ENDs**, with no gaps, incomplete snapshots or decoding errors. All 11,997 chasers reached all five stops. Each build repeated its own traffic counts exactly on every tick. The new server sent 73,588,012,041 position records per run, up from 72,984,009,162. Mean IPv4 demand rose from 26.854 to 27.052 Gbit/s. The busiest second rose from 38.307 to 39.452 Gbit/s. The [gradual runs](#gradual-arrivals-with-varied-names) start the measurement later on a different stretch of the route.

[All four traces and reports](paced.json.gz) · [Archive checks](../../checks/traffic.py) · [Open the interactive chart](#compare-traffic-and-backlog)

#### From 30,000 to 44,000 on the same clock

At **32,000** the busiest second would need **45.03 Gbit/s**. That burst matters even with an average below 31 Gbit/s. If an empty 40 Gbit/s link received the stream, the queue would grow to one second of unsent packets. At 40,000 even mean demand exceeds that capacity. A faster visibility scan alone cannot deliver this traffic on the challenge machine.

The first row repeats run 3 above. I ran the same binary and driver once at each higher population. These are five-minute **in-memory** replays at 20 Hz. They include no network, kernel sends or referee. The four new runs delivered all **912 million tick markers** and **481,552,452,066 position records** to the decoder without a gap, incomplete snapshot or decode error. Every chaser reached all five checks at each population. Finish time includes the simulated clients. CPU is the server's share across all four workers.

| Players | Chasers | CPU ms/tick | Finish p95 / p99 ms | Late / 6,000 | IPv4 mean / peak Gbit/s | Max queue at 40 Gbit/s, ms | Gbit/s for ≤50 ms queue |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 30,000 | 11,997 | 28.528 | 20.171 / 25.795 | 6 | 27.052 / 39.452 | 0.1 | 38.674 |
| 32,000 | 12,810 | 31.559 | 25.087 / 33.802 | 9 | 30.858 / 45.027 | 1002.1 | 44.139 |
| 36,000 | 14,395 | 38.073 | 31.408 / 41.064 | 31 | 38.948 / 56.846 | 6133.1 | 55.725 |
| 40,000 | 16,026 | 45.024 | 37.641 / 62.286 | 103 | 48.220 / 70.503 | 61651.8 | 69.121 |
| 44,000 | 17,649 | 52.411 | 45.484 / 78.976 | 194 | 58.491 / 85.612 | 138681.3 | 83.929 |

The final column gives the lowest constant rate that keeps the [modelled backlog](traffic.py) at or below one tick. The model adds 28 bytes per UDP datagram to the recorded payload, drains the queue every 50 ms and ignores lower-layer overhead, packet loss and burst credits. The 50 ms bound describes that queue alone. Referee jitter depends on the complete path to each socket. A different hotspot route or [arrival schedule](#gradual-arrivals-with-varied-names) changes the traffic.

Choose **vs 30,000** in the [interactive chart](#compare-traffic-and-backlog) to compare any row to the reference. Try the 40 and 80 Gbit/s presets. To repeat the sweep, run the [paced command](#finishing-on-the-20-hz-clock) separately for each `CROWD`, saving each CSV and JSON under its own name. The [four traces](headroom.json.gz) include all 24,000 completion times and the counts at each stop. The [archive check](../../checks/traffic.py) verifies the queue bound and recomputes every timing column.

### Gradual admission

The published bytes per player per second use the [whole run](../../../../crates/bot/src/main.rs), including the initial climb. The five-minute check uses the final population. To separate these, `ramp.so` starts after three seconds, adds groups of 1,000 every minute at 40 per tick, then allows thirteen seconds from the start of the final group before measuring. At 28,000 players that is 32,720 warmup ticks and 6,000 measured ticks. All traffic measurements count game payload, unless explicitly labelled IPv4.

Chasers (about 40%) choose a new offset in the destination disc every jump. Wanderers (40%) choose the nearest of four reachable waypoint fields and use the referee’s planner. The remainder occasionally take a short walk. Handshakes, movement, USE, visibility and replies still pass through the game code. This approximates the load. It has its own random draws and no network latency, packet loss or churn. The driver turns off the background receivers and senders so each tick has a deterministic boundary.

Each build handles 628,488,000 player ticks per route, including the climb. The tables use four workers and the same two builds and CPU calculation as the [fixed-load run](#four-routes-at-fixed-load). Read the figures as **PR #3 → this build**.

| Seed from | CPU ms/tick | Bytes/player/s, full run | Bytes/player/s, hold | IPv4 mean Gbit/s | IPv4 peak Gbit/s |
| --- | ---: | ---: | ---: | ---: | ---: |
| #3 · 121010970 | 57.11 → 36.39 | 79,837 → 77,334 | 108,180 → 106,423 | 24.81 → 24.41 | 40.70 → 40.05 |
| #18 · 718494030 | 54.21 → 34.13 | 80,120 → 76,079 | 112,679 → 103,610 | 25.84 → 23.77 | 45.73 → 38.76 |
| #20 · 148577804 | 57.72 → 36.83 | 80,547 → 76,558 | 110,112 → 105,767 | 25.25 → 24.26 | 44.54 → 40.78 |
| #20 · 627183023 | 57.35 → 37.62 | 79,303 → 76,864 | 109,704 → 106,560 | 25.16 → 24.44 | 41.77 → 40.59 |

Across the four holds, estimated server CPU fell **36.0%** (56.595 to 36.243 ms per tick). Including both client callbacks, process CPU fell 24.6% (65.81 to 49.62 ms). The mean of the peaks fell **7.3%** (43.19 to 40.04 Gbit/s). At the full population the new version sent 105,590 payload bytes per player per second on average. Including the ramp brings that down to 76,709.

| Seed from | Elapsed p95 ms | Elapsed p99 ms | Ticks over 50 ms | Peak datagrams per 20 ticks |
| --- | ---: | ---: | ---: | ---: |
| #3 · 121010970 | 1,499.50 → 165.36 | 3,261.68 → 304.62 | 4,429 → 2,871 | 3,969,617 → 3,916,762 |
| #18 · 718494030 | 374.46 → 119.82 | 906.42 → 390.29 | 5,404 → 1,304 | 4,413,969 → 3,804,955 |
| #20 · 148577804 | 872.35 → 248.85 | 1,655.45 → 554.83 | 5,646 → 3,864 | 4,307,706 → 3,979,588 |
| #20 · 627183023 | 771.70 → 499.96 | 1,520.98 → 1,005.65 | 5,993 → 5,630 | 4,065,874 → 3,965,783 |

Every hold still had ticks over 50 ms. There were 21,472 such ticks in 24,000 on the original and 13,669 on the new build. These runs spanned hours of heavy contention on the shared host. Scheduling delays alone can dwarf the actual work. The simulated link neither drops nor delays traffic. Three of the four new peaks exceed 40 Gbit/s.

| Seed from | Shift in send order, p99 in percentage points | STATE records over five minutes |
| --- | ---: | ---: |
| #3 · 121010970 | 99.06 → 9.40 | 67,170,560,842 → 66,177,939,303 |
| #18 · 718494030 | 99.10 → 8.23 | 70,062,172,771 → 64,413,487,895 |
| #20 · 148577804 | 99.00 → 9.17 | 68,447,342,181 → 65,727,541,315 |
| #20 · 627183023 | 99.02 → 9.17 | 68,174,234,523 → 66,249,811,511 |

Each hold had 168 million TICK_END frames, zero gaps, zero incomplete snapshots and zero decode errors. All 11,162 chasers were within 300 units at each of the five checks per run. STATE records made up 94% of IPv4 bytes. [Send order](#stable-send-order) measures how far a player slips back in the byte stream, independently of elapsed time.

```sh
python3 -B research/scaling/build_nav.py
python3 -B checks/replay.py
env PORT=28400 BIND_ADDRESS=127.0.0.1 HOTSPOT_SEED=718494030 REPLAY_CLOCK=1 \
  FANOUT_WORKERS=4 CROWD=28000 SAMPLE_TICKS=6000 TRACK_ORDER=1 CROWD_TICK_TRACE=build/ramp.csv \
  CASINO_REFERENCE_MAP="$PWD/terrain.txt" LD_PRELOAD="$PWD/build/stock-nav/ramp.so" ./build/hellcasino
```

#### Compare traffic and backlog

The [interactive chart source](traffic.html.in) and the [plotter](traffic.py) use the same [archived traces](load.json.gz). Each entry starts with the first measured tick. Its 6,000 traffic samples pair payload bytes with datagram counts. Each timing sample records elapsed, process CPU, input generation and decoder time in nanoseconds. Generate the interactive page and the static graphic from the submission directory. Open `build/traffic.html` locally, choose a seed and select either peak. The slider and arrow keys track both charts in steps of one tick. The lower chart has queue and CPU views. On paced runs **Tick finish** shows the elapsed time since each scheduled start, with a dashed line at the 50 ms budget. In this view, the peak buttons jump to the latest finish and the table shows both kinds of delay. The CPU trace averages the 20 ticks ending at the cursor. The link rate changes only the queue estimate. The five-minute summary stays visible as you move the cursor.

The [paced UDP replays](#delivery-and-cpu-placement-on-four-shared-cores) add five comparisons. Two compare revisions at 6,000 sockets. The other three compare CPU placement with the same workload at 6,000 and 7,500 sockets. On these runs the CPU graph includes sending through the kernel. Set a delay threshold under **UDP delivery jitter** to see how many tick markers arrived at least that late. The two receivers pool their counts across the entire run. The archive has no per-tick receiver times, so moving the chart cursor leaves those totals unchanged.

```sh
mkdir -p build
python3 -B research/scaling/traffic.py --archive research/scaling/load.json.gz \
  --admission research/scaling/admission.json.gz --paced research/scaling/paced.json.gz \
  --udp research/scaling/udp-paced.json.gz --headroom research/scaling/headroom.json.gz \
  --html build/traffic.html build/load.svg
# Optional browser test with Playwright and Chromium
node checks/traffic.mjs build/traffic.html
```

To record fresh data, collect a `CROWD_TICK_TRACE` for each build and seed. Use `fixed/SEED-before.csv` for the old build and `fixed/SEED-after.csv` for the new one, replacing `SEED` with the number in the table. Repeat in `gradual/` with `ramp.so`, then run `python3 -B research/scaling/traffic.py fixed gradual build/load.svg --save build/load.json.gz --html build/traffic.html`. The plotter checks the 6,000 consecutive ticks and adds 28 bytes per datagram for IPv4 and UDP.

A short burst can leave a queue even when the average load fits the link. The estimate starts empty at the beginning of the hold. Each tick adds its measured IPv4 bytes and drains up to `6,250,000 × rate in Gbit/s` bytes. Dividing the remaining bytes by this allowance and multiplying by 50 gives the time in milliseconds to drain the queue if arrivals stop. This assumes a perfectly paced sender, a constant service rate and no loss. It cannot measure the referee's jitter or predict dropped datagrams. For the c6in.2xlarge, [AWS lists 12.5 Gbit/s baseline and 40 Gbit/s burst](https://docs.aws.amazon.com/ec2/latest/instancetypes/co.html#co_network). [Burst availability depends on credits and conditions](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-instance-network-bandwidth.html). All four gradual holds demand more than the baseline.

| Gradual admission at 40 Gbit/s | Longest queue, ms | Ticks with over 50 ms queued |
| --- | ---: | ---: |
| #3 · 121010970 | 21.45 → 2.90 | 0 → 0 |
| #18 · 718494030 | 632.36 → 0.00 | 262 → 0 |
| #20 · 148577804 | 511.18 → 24.22 | 241 → 0 |
| #20 · 627183023 | 73.72 → 17.23 | 28 → 0 |

On the #18 route the old build needs 632 ms to drain its worst burst. With the new map and the same seed, every tick fits in one 50 ms slot on this ideal link. Even where the one-second peak crosses 40 Gbit/s the new queue never takes more than 25 ms to drain.

#### Correctness checks

The [circle test](../../checks/visibility.c) compares the generated server with an exhaustive distance check for every viewer. It starts with 191 guests on each of three lines, adds guests across the 192-player indexing threshold, then moves the lines together on one axis while spreading out on the other. It also puts stationary guests exactly 50 and 150 units apart, one float step on either side and on diagonal radii. Eight runs cover the two orientations at the map edges and near the center.

Run `build/visibility` from the [offline checks](../../README.md#reproducing-checks). It verifies the serialized positions, introductions, departures, cell ranges used for chat and distance to the nearest tip recipient. The test consumes all reliable messages on each tick. The [reliable window test](#reusing-the-reliable-window) covers delayed acknowledgements separately.

Each tick’s process timer stops before the audit, queue diagnostics and trace output. Subtracting measured input and decoding CPU inside that interval gives the estimate shown as `server_cpu_ms_per_tick`. The whole-run process timer includes those diagnostics. The [fixture check](../../checks/replay.py) compares serial and parallel delivery through two group boundaries. It independently counts client ticks, reconstructs payload rates, checks the highest 20-tick IPv4 total and reconciles the input and decode CPU counters with the CSV. For small populations the pair oracle checks every viewer and subject.

For a large population use `AUDIT_VIEWERS=32`. The [visibility check](audit.h) samples observers across the arrival order, rotating through all 16 sockets when there are at least 16 clients per stratum. For each observer it compares **every** other guest's exact TICK_END coordinates against the STATE records, including during warmup. It tracks near and far deadlines, names before positions, duplicate rows and missing departures independently of the server's spatial index. `AUDIT=1` still checks everyone for populations up to 512. Turn both off for timing runs.

The client fixture sends the name `Guest` by default to preserve the old comparisons. Set `CROWD_NAMES=1` to exercise every length from one through sixteen. The audit now checks the length and bytes of each INFO against the HELLO. [The regression check](../../checks/replay.py) enables varied names and compares delivery with one and four workers. Both the old and new name writers passed all 872,155,740 pair checks in that suite, including trials with all clients on one socket.

I repeated two routes with [8aee09c](https://github.com/Spaceghost/mmo-server-challenge/commit/8aee09ca9ef647f018824640a52a4cccf9a8e968) and 32 observers, including 14 chasers. Both audits passed, including the warmups. All 6,000 per-tick byte and packet counts in each hold matched the runs at f9be357. Each delivered all 168,000,000 TICK_END frames with zero audit errors, gaps, incomplete snapshots or decode failures.

| Admission and seed | Warmup ticks | Directed pair checks | Near deadlines | Far deadlines | STATE records in hold |
| --- | ---: | ---: | ---: | ---: | ---: |
| Fixed · 718494030 | 2,400 | 7,357,554,128 | 44,359,661 | 236,053,502 | 63,693,672,461 |
| Gradual · 627183023 | 32,720 | 15,108,971,648 | 92,361,113 | 504,352,850 | 66,249,811,511 |

```sh
env PORT=28760 BIND_ADDRESS=127.0.0.1 HOTSPOT_SEED=718494030 REPLAY_CLOCK=1 \
  FANOUT_WORKERS=4 CROWD=28000 WARM_TICKS=2400 SAMPLE_TICKS=6000 AUDIT_VIEWERS=32 \
  CASINO_REFERENCE_MAP="$PWD/terrain.txt" LD_PRELOAD="$PWD/build/stock-nav/replay.so" ./build/hellcasino
```

#### What drives the peak

On the gradual route above, the most expensive second starts **28.05 seconds after a jump**. By then the chasers are converging on the new platform. Pairs of chasers account for 98% of the position records. Even the near updates alone require 16.58 Gbit/s of position records. This is why a change to the way people approach the cart can matter more than a faster packet builder.

The [independent census](visibility_floor.cpp) reads the TICK_END positions of all 28,000 players. The [lower bound](jitter.md#reproduce-the-density-census) gives distant players four ticks to enter view and excludes borderline pairs. It adds minimum frame, tick marker, IPv4 and UDP headers. It does not include reliable announcements, acknowledgements of actions, padding or link-layer overhead. The optional final argument reconstructs this server’s four-tick survey rotation separately, using normal 16-port arrival order, a stable population and the fixture’s default 40% chase probability. The chaser and near shares both use the reconstructed row count as their denominator.

| Admission | First tick of peak | Mandatory records | Survey records | Between chasers | Within 50 units | Minimum IPv4 Gbit/s | Measured IPv4 Gbit/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Fixed · #18 | 7,704 | 309,311,804 | 310,721,338 | 98.35% | 50.61% | 33.63 | 34.12 |
| Gradual · #20 rerun | 32,961 | 333,445,620 | 356,282,668 | 98.05% | 44.74% | 36.25 | 40.59 |
| Gradual · [#13](#openwaters-route-at-three-populations), varied names | 36,558 | 353,507,972 | 374,442,497 | 98.44% | 46.26% | 38.42 | 42.70 |

To reproduce the second row, repeat the [gradual run](#gradual-admission) with seed 627183023, `AUDIT_VIEWERS=32` and `CROWD_POSITION_TRACE=build/positions.f32` (1.34 GB). The second starts 241 ticks into the measured hold. Include eight earlier frames as history and five consecutive four-tick blocks. For the fixed route instead, add the position trace to the command above and use `skip=5296` and `7704` as the final argument.

```sh
c++ -O3 -std=c++17 -ffp-contract=off research/scaling/visibility_floor.cpp -o build/visibility-floor
dd if=build/positions.f32 of=build/peak.f32 bs=224000 skip=233 count=28
build/visibility-floor 28000 build/peak.f32 0 5 32961
python3 -B checks/traffic.py build/visibility-floor
```

Sum the four near columns and `far_once` over the five output rows to get the minimum record count. The last three columns give total survey records, near records and records between chasers. These estimates apply to these positions. A different route or a different set of movements changes the lower bound.

On the Openwater route, the floor for the busiest second accounts for **90.0%** of the measured traffic. The survey records alone cost 38.94 Gbit/s before any headers. A separate run with [32 sampled viewers](open-audit.json) made 15,108,971,648 pair checks with zero errors, including 14 viewers following the cart. Its payload bytes and packet counts matched the uninstrumented run on every measured tick.

To reproduce the [32-block census](open-census.csv), repeat the gradual 28,000-player run with `HOTSPOT_SEED=321857849 CROWD_NAMES=1 AUDIT_VIEWERS=32 CROWD_POSITION_TRACE=build/positions.f32`. Start the extract at tick 36,490. The first eight frames provide history. The one-second peak falls in blocks 15 through 19, counting from zero.

```sh
dd if=build/positions.f32 of=build/river.f32 bs=224000 skip=3770 count=136
sha256sum build/river.f32  # compare with open-audit.json
build/visibility-floor 28000 build/river.f32 0 32 36498 >build/river.csv
cmp build/river.csv research/scaling/open-census.csv
```

### Live checks on the shared host

[Upstream CI on a81ef9b](https://github.com/arjaythedev/mmo-server-challenge/actions/runs/52236401999/job/161535600424) held all 200 players at 20 Hz for two minutes. It reported 1 / 1 ms p95 / p99 jitter and 45 / 45 ms input latency. All 481,184 movement checks, 58,398 near checks and 271,537 far checks passed.

[Upstream CI on c000966](https://github.com/arjaythedev/mmo-server-challenge/actions/runs/52198728424/job/161415316304) passed the submission check with 200 players for 120 seconds. It recorded 1 / 1 ms p95 / p99 tick jitter, 45 / 45 ms input latency, all 481,274 movement checks correct and no misses in 60,153 near or 216,516 far visibility checks. All expected ticks arrived. The referee recorded zero drops and zero protocol violations.

I ran the [CI conformance command](../../../../.github/workflows/ci.yml) twice against `./run.sh` with the shipped terrain, seed 42 and default workers. The second run started with a clean Ubuntu 24.04 container, ran `install.sh` as root, then built and ran the entry as an unprivileged user with GCC 13.3. Both checks connected all 200 clients for 120 seconds. Each recorded all expected tick slots, zero drops, zero missed visibility updates, correct movements and no malformed datagrams.

| Build | Tick jitter p95 / p99 | Input p95 / p99 | Visibility checks | Movement checks |
| --- | ---: | ---: | ---: | ---: |
| Local | 6 / 10 ms | 49 / 53 ms | 501,940 | 481,185 |
| Ubuntu 24.04 | 2 / 4 ms | 46 / 49 ms | 357,626 | 481,121 |

For the larger local runs the server and unmodified referee shared four logical CPUs, each using two workers, hotspot seed 42 and bot seed 713921. One of four five-minute holds at 2,000 players with instant warmup passed. All four saw 100% measured visibility, zero dropped sessions and zero missed tick slots. The p99 limit is strictly below 100 ms.

| Trial | Jitter p95 / p99 | Result |
| --- | ---: | --- |
| First | 98 / 325 ms | Failed. One tick started 615 ms late |
| Second | 40 / 100 ms | Failed at the p99 limit |
| During the Ubuntu build | 76 / 181 ms | Failed |
| After the build | 32 / 49 ms | Passed. Input p95 / p99 was 69 / 86 ms. All 9,832,767 visibility checks passed |

The stock one-minute ramp passed 3,000 players at 22 / 29 ms. It failed at 4,000 (52 / 309 ms) and 3,500 (846 / 1,028 ms). A separate 3,000-player hold with the referee's normal ramp warmup recorded 342 / 1,218 ms jitter and 115 ms p95 input latency, also a failure. All 15,084,434 visibility checks passed and no ticks or connections were lost. The largest logged delay starting a tick exceeded a second. The ramp result does not certify a five-minute capacity.

I repeated the five-minute holds with instant warmup and the final socket diagnostics enabled. All runs below used stock `tide-bot` and the same four shared CPUs. The host was quieter during the 3,000-player test. No client or referee code was changed.

| Players | Jitter p95 / p99 | Input p95 / p99 | Visibility checks | Movement checks | Missed ticks / drops | Result |
| ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 2,500 | 34 / 63 ms | 68 / 90 ms | 12,171,725 | 15,032,625 | 0 / 0 | Pass |
| 3,000 | 17 / 25 ms | 63 / 71 ms | 14,231,657 | 18,017,583 | 0 / 0 | Pass |
| 4,000 | 68 / 150 ms | 81 / 113 ms | 19,678,168 | 24,057,832 | 0 / 0 | Failed jitter |
| 4,000 repeat | 493 / 1,202 ms | 100 / 195 ms | 19,053,716 | 24,056,400 | 0 / 0 | Failed jitter and input latency |

All measured visibility checks passed. The largest recorded tick start delays for the last three trials were 20, 431 and 1,195 ms respectively. None of those trials logged an exhausted receive budget, send retry, unsent datagram or GSO fallback. These counters cover the server's socket calls and cannot rule out delays elsewhere on the host.

[Upstream CI on 5c61580](https://github.com/arjaythedev/mmo-server-challenge/actions/runs/52208499263/job/161446531550) also passed with 200 players for 120 seconds, 1 / 1 ms p95 / p99 tick jitter and 45 / 45 ms input latency. All 481,139 moves and acknowledgements were correct. The referee saw every tick and all 347,336 visibility checks passed.

Two further 4,000-player trials on that build tested CPU placement under heavy contention. Both used the same seeds and instant warmup. With four server and two referee threads sharing CPUs 0–3 the referee **voided** the run (6.5% slow loop iterations). Tick jitter was 1,664 / 2,001 ms, with 20,059,874 visibility checks passed. Pinning one server thread to CPU 3 and three referee workers to CPUs 0–2 **failed** with 2,001 / 2,001 ms jitter and connection losses. A late sample of Linux `/proc/<pid>/schedstat` on the latter run showed 76 s of execution and 146 s waiting to run on the server thread. Neither run established a higher live count.

A 3,500-player hold on the same shared CPUs with two workers per process and inline receive also **failed**. The referee logged 2,001 / 2,001 ms jitter, 145 / 292 ms input latency and 6.69% dropped connections. It also flagged 746 of 147,090 USEs as late and reported 44% of chasers at the hotspot. All 18,287,462 measured visibility checks passed. None of the live hold counts here are official challenge results.

The next local trials used the unmodified referee, instant warmup and the same seeds. Each hold lasted five minutes. Two server workers handled input inline. They shared all four CPUs with the referee for the second 4,500-player run and the first two 5,000-player runs. Otherwise the server ran on CPUs 0–1. All measured moves, move acknowledgements and visibility checks passed. The server reported no exhausted receive budgets, send retries, unsent datagrams or GSO fallbacks.

| Players | Server | Referee threads and CPUs | Jitter p95 / p99 ms | Input p95 / p99 ms | Visibility checks | Moves | Missed ticks / drops | Verdict |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| 3,500 | a81ef9b | 2 on 2–3 | 43 / 69 | 65 / 80 | 16,306,364 | 21,016,099 | 0 / 0 | Pass |
| 4,000 | a81ef9b | 2 on 2–3 | 97 / 165 | 70 / 92 | 20,886,807 | 24,043,476 | 0 / 0 | Failed jitter |
| 4,000 | 452b788 | 3 on 1–3 | 24 / 43 | 68 / 80 | 21,066,725 | 24,021,990 | 0 / 0 | Pass |
| 4,500 | 452b788 | 3 on 1–3 | 37 / 118 | 73 / 90 | 22,769,703 | 27,031,704 | 0 / 0 | Failed jitter |
| 4,500 | 452b788 | 3 on 0–3 | 42 / 64 | 73 / 87 | 22,128,588 | 27,025,985 | 0 / 0 | Pass |
| 5,000 | 452b788 | 3 on 0–3 | 58 / 143 | 81 / 108 | 25,638,310 | 30,048,714 | 0 / 0 | Failed jitter |
| 5,000 | 452b788 | 4 on 0–3 | 49 / 268 | 76 / 97 | 24,479,475 | 30,029,966 | 0 / 0 | Failed jitter |
| 5,000 | 452b788 | 3 on 2–3 | 105 / 467 | 78 / 112 | 24,798,035 | 30,071,827 | 0 / 0 | Failed jitter |

The [full referee output](local-holds.json) includes the failed steps. In the first 4,000-player run, a late reading of `/proc/<pid>/task/<tid>/schedstat` showed 59 seconds of CPU queueing for each referee worker. For the repeat, three referee threads ran on CPUs 1–3, sharing CPU 1 with the server. Changing the thread count also changes the population sampled from the seed.

With all four CPUs available to both processes, the **4,500-player** run passed with 191,986 USEs and no late results. In the first 5,000-player run, each referee thread had spent about 119 seconds waiting for CPU time by the end of the run. Fifteen of 212,136 USEs were late. Adding a fourth referee thread brought p95 below 50 ms but made p99 worse. Dividing the CPUs evenly between the referee and the server produced the worst jitter of these trials. The [separate replay](#names-at-the-edge-of-the-circle) isolates the server change.

#### Five minutes with 5,000 live clients

Three server workers and three referee threads sharing CPUs 0–3 **passed with 5,000 players**. The server ran at 20 Hz with no missed ticks, dropped connections, send retries or unsent datagrams. The referee checked every move acknowledgement and recorded nine late USE results out of 218,490. This is a local loopback result on a shared host. Official scoring uses separate machines.

| Players | Server workers | Referee threads | Jitter p95 / p99 ms | Input p95 / p99 ms | Slow loops | Visibility checks | Moves | Verdict |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 5,000 | 1 | 3 | 2001 / 2001 | 103 / 116 | 0.003% | 21,856,896 | 26,152,463 | Fail |
| 5,000 | 4 | 3 | 40 / 71 | 72 / 92 | 1.989% | 25,083,656 | 30,063,939 | Void |
| 5,000 | 4 | 4 | 50 / 212 | 74 / 106 | 1.346% | 25,888,922 | 30,071,830 | Void |
| 5,000 | 3 | 3 | 35 / 65 | 73 / 93 | 0.397% | 24,604,854 | 30,065,039 | Pass |

These four trials ran the same server at `452b788` with inline receives and the same five-minute hold as above. For the first, the server used only CPU 0 and the referee used CPUs 1–3. Loopback packet handling saturated that core, and the referee measured 13.10% missed ticks. Both processes shared all four CPUs for the other three trials. With four server workers, the referee spent over 10 ms in more than 1% of its loop iterations. It marked both steps void, including the one with 40 / 71 ms jitter. The [raw reports](local-holds.json) include the CPU assignments for each trial.

Run the following in two terminals in the submission directory to reproduce the 5,000-player test. Change CPU numbers and the path to the referee as needed. Use `FANOUT_WORKERS=2` and `--count 4500` for the earlier 4,500-player pass.

```sh
# Server
taskset -c 0-3 env PORT=28600 BIND_ADDRESS=127.0.0.1 HOTSPOT_SEED=42 \
  FANOUT_WORKERS=3 FANOUT_RECEIVERS=0 ./run.sh

# Referee
ulimit -Sn 65536
taskset -c 0-3 ../../target/release/tide-bot --host 127.0.0.1 --port 28600 \
  --transport udp --terrain terrain.txt --seed 42 --bot-seed 713921 --threads 3 \
  --mode hold --warmup instant --count 5000 --secs 300 --out build/hold.json
```

#### Where the local hold failed at 5,500

Changing the count above to 5,500 crossed both jitter limits in four trials. All five runs shared CPUs 0–3. The first three used three server workers and three referee threads. The second set `FANOUT_RECEIVERS=2`. The third restored inline reception and pinned the main thread to CPU 3 and the two additional workers to CPUs 0 and 1 after startup.

| Configuration | Jitter p95 / p99 ms | Input p95 / p99 ms | Slow loops | Visibility checks | Moves | Late USEs | Verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Inline | 86 / 203 | 83 / 117 | 0.694% | 28,730,786 | 33,066,183 | 5 | Fail |
| Two receivers | 98 / 354 | 84 / 128 | 0.664% | 27,454,432 | 33,115,236 | 7 | Fail |
| Inline, pinned | 131 / 285 | 82 / 136 | 0.771% | 28,277,904 | 33,017,891 | 157 | Fail |
| Three senders | 120 / 191 | 79 / 126 | 0.320% | 29,236,542 | 33,098,594 | 170 | Fail |
| Two referee threads | 101 / 196 | 92 / 135 | 2.468% | 25,751,899 | 33,053,815 | 50 | Void |

The fourth trial used `FANOUT_WORKERS=1 FANOUT_SENDERS=3` with three referee threads. The last repeated the first trial with `--threads 2`. The referee voided that run because more than 1% of its own loops were slow. Across the four [non-void runs](local-holds.json), all 113,699,664 visibility checks and 132,297,904 movement checks passed with zero missed ticks or dropped connections. The server reported no receive budget hits, retries or unsent datagrams. The longest delays starting a tick were 294, 469, 582 and 235 ms respectively. Individual runs on a shared desktop cannot establish the best worker placement on a dedicated machine.

#### Confirmation on a shared host

The server from [f6f85a5](https://github.com/Spaceghost/mmo-server-challenge/commit/f6f85a5cd9121759fc1ae67e6ad73edc059d4547) held **5,000 with instant admission**. A separate run following the [ramp and confirmation procedure](../../../../docs/CORE.md#scoring) confirmed **3,500**. Both programs shared CPUs 0–3 on an i7-9700K. These are loopback measurements on a busy desktop. The official benchmark runs the referee on a separate machine.

| Admission | Players | Workers | Jitter p95 / p99 ms | Input p95 / p99 ms | Visibility checks | Verdict |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Instant hold | 5,500 | 3 | 380 / 898 | 98 / 156 | 26,962,248 | Fail |
| Instant hold | 5,500 | 2 | 184 / 364 | 87 / 122 | 27,081,697 | Fail |
| Instant hold, split CPUs | 5,250 | 2 | 85 / 272 | 82 / 108 | 27,112,844 | Fail |
| Instant hold | 5,000 | 3 | 40 / 81 | 73 / 96 | 26,019,339 | Pass |
| Ramp step | 5,000 | 3 | 61 / 115 | 78 / 115 | 2,957,824 | Fail |
| Ramp half step | 4,500 | 3 | 37 / 61 | 69 / 86 | 3,394,551 | Pass |
| Gradual hold | 4,500 | 3 | 48 / 191 | 70 / 97 | 23,437,294 | Fail |
| Gradual hold | 3,500 | 3 | 16 / 28 | 60 / 70 | 18,662,969 | Pass |

Each hold used a fresh server and 300 measured seconds. The ramp passed its first four steps from 1,000 through 4,000. Each ramp verdict covers 45 seconds. All visibility checks passed and there were no dropped connections or unsent datagrams. The first trial had 0.293% missed ticks and seven failed MOVE acknowledgements. Every other trial had zero of both. A tick started 457 ms late in the failed confirmation. The longest such delay in the passing confirmation was 172 ms.

Use the [5,000-client commands](#five-minutes-with-5000-live-clients) above with three referee threads. For the split trial, give the server CPUs 0–1 and the referee CPUs 1–3. To reproduce the climb, replace the arguments starting at `--mode` with `--mode ramp --max 10000 --out build/ramp.json`. Start fresh for each confirmation and use `--mode hold --count 4500 --secs 300 --out build/hold-4500.json`, then 3,500 after a failure. Omitting `--warmup instant` lets the referee admit 1,000 players per minute. [Raw referee reports, CPU sets and server counters](referee.json) · [Counter checks](../../checks/traffic.py)

Two further five-minute holds on the same four cores tested the limits of that result. An independent gradual hold at 5,000 produced 45 / 119 ms of jitter and 75 / 101 ms of input latency. An instant hold at 5,250 with all three workers produced 66 / 117 ms and 78 / 104 ms respectively. Both failed on jitter. The two runs passed all 51,901,043 visibility checks and 61,567,508 movement checks with no missed ticks or dropped connections. Four of 210,628 USE replies were late at 5,000 and 15 of 230,584 at 5,250.

#### Five-minute confirmation at 5,000

The [stock ramp](../../../../docs/CORE.md#scoring) passed 1,000 through 5,000, failed at 6,000 and failed again at 5,500. A fresh process admitted 1,000 players per minute up to **5,000** and then passed all five measured minutes. The referee counted 29,998,220 movement checks and 216,623 USEs during confirmation, with zero failed acknowledgements, late replies, dropped connections or missed ticks.

| Admission | Players | Jitter p95 / p99 ms | Input p95 / p99 ms | Visibility checks | Verdict |
| --- | ---: | ---: | ---: | ---: | --- |
| Instant hold | 5,100 | 42 / 74 | 75 / 95 | 26,083,418 | Pass |
| Instant hold | 5,250 | 61 / 82 | 76 / 96 | 27,726,430 | Fail |
| Ramp step | 5,000 | 39 / 60 | 75 / 95 | 3,100,266 | Pass |
| Ramp step | 6,000 | 50 / 69 | 83 / 104 | 3,868,751 | Fail |
| Ramp half step | 5,500 | 98 / 227 | 83 / 124 | 4,475,525 | Fail |
| Gradual hold | 5,000 | 34 / 66 | 73 / 88 | 26,067,805 | Pass |

All visibility checks passed. A p95 of exactly 50 ms fails. The 5,100 run used instant admission for an independent five-minute test. The confirmed count comes from the gradual hold. During that hold the referee measured 19,099 bytes per player per second and reported 16,100 for the run including warmup.

We used the same release binary as in the [thread trials](#does-moving-work-between-threads-help), with three server workers, inline receive and send, three referee threads, CPU affinity 0–3 for both programs and seeds 42 and 713921. These runs started in the interactive shell while the earlier tests ran as background services. Scheduling and competing load varied on this desktop. The [earlier confirmation](#confirmation-on-a-shared-host) reached 3,500 on the same code.

For a repeat, use the commands above with `--mode ramp --max 10000`, restart both programs and pass the ramp score as `--mode hold --count 5000 --secs 300`. Add `--warmup instant` only for the two independent holds. [All four reports, binary digest and counters](confirmation.json) · [Checks](../../checks/traffic.py)

#### Collecting input before the tick at 5,500

With inline receive, a tick normally starts by draining every socket. The server can now spend part of the preceding wait collecting input into the unpublished half of each inbox. It visits all 16 ports in batches of 64, stopping half a millisecond before the next deadline or as soon as the queues run dry. The usual worker pass appends the remaining input in order. Both passes share the 4,096-datagram limit per socket, including rejected packets. The simulation still consumes a complete turn in port order, starting no earlier than the scheduled tick.

Set `FANOUT_RECEIVERS=0 FANOUT_ADVANCE_US=10500` to start this pass 10.5 ms before each deadline. It needs at least 1,024 players and a long enough wait. The default is zero. Dedicated receive threads already collect into the unpublished half and never use this option. The [input check](../../checks/udp-input.c) sends 70 messages before a wait, then sends the rest on that same port before collection.

| Admission | Seconds | Early read, ms | Jitter p95 / p99 ms | Input p95 / p99 ms | B/player/s | Verdict |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Gradual, previous binary | 300 | 0 | 61 / 144 | 81 / 107 | 20,317 | Fail |
| Instant | 120 | 0 | 79 / 253 | 82 / 116 | 20,331 | Fail |
| Instant | 120 | 10.5 | 27 / 42 | 73 / 87 | 20,343 | Pass |
| Instant | 120 | 18.5 | 30 / 48 | 76 / 91 | 19,773 | Pass |
| Instant | 120 | 5.5 | 56 / 74 | 81 / 106 | 19,271 | Fail |
| Gradual | 300 | 10.5 | 42 / 87 | 77 / 98 | 21,405 | Pass |

A fresh gradual hold at **5,500 players** passed every one of 29,188,816 visibility checks and acknowledged all 32,973,159 moves. All 233,055 USEs got timely replies. No connections dropped and the referee reported zero missed ticks. The table counts traffic during scoring. The referee’s tie-break including admission was 17,828 bytes per player per second.

All trials used the same terrain, stock referee, seeds and CPU assignments as the [5,000-player confirmation](#five-minute-confirmation-at-5000). We restarted both processes for each row. The first ran `f6f85a5` and the other five ran the same new binary. The short tests informed the choice of lead time. Contention, timing and traffic varied across trials, so the two long runs leave the effect on jitter uncertain. This was an independent hold on one shared desktop.

The same configuration at **5,750** failed the five-minute test at 123 / 528 ms jitter and 89 / 131 ms input latency. The referee reported five late USEs and 15 unexpected rejections. It passed all 30,402,633 visibility checks and saw no missed ticks or disconnects. [Raw results including failures and binary digests](receive.json) · [Archive checks](../../checks/traffic.py)

To repeat the gradual 5,500-player hold, use the two commands [above](#five-minutes-with-5000-live-clients) with `FANOUT_ADVANCE_US=10500` on the server and `--mode hold --count 5500 --secs 300` on the referee. Omit `--warmup instant` for gradual admission. Leave `TICK_END_SKIP` off.

I then repeated the 5,500-player hold four times with instant admission on the same new binary. In run order, the table shows how far clock jitter varied even with the same lead time. Only the first control passed. Both controls and both early reads passed all **115,273,683** visibility checks with zero missed ticks and zero failed move acknowledgements. One USE was late on the second run. These trials do not establish a latency benefit from starting the read early, so the option stays off by default.

| Run | Early read, ms | Jitter p95 / p99 ms | Input p95 / p99 ms | B/player/s | Verdict |
| ---: | ---: | ---: | ---: | ---: | --- |
| 1 | 0 | 47 / 98 | 79 / 103 | 21,215 | Pass |
| 2 | 10.5 | 48 / 104 | 79 / 99 | 21,225 | Fail |
| 3 | 10.5 | 56 / 99 | 78 / 101 | 21,226 | Fail |
| 4 | 0 | 65 / 123 | 80 / 105 | 20,854 | Fail |

At 5,600 players I tried two five-minute holds after gradual admission. Both used three server workers, three referee threads, inline receive 10.5 ms early and the same seeds on CPUs 0–3. The previous build recorded 64 / 126 ms of jitter (p95 / p99) and passed all 28,981,666 visibility checks. The new build recorded 60 / 112 ms and passed all 29,512,576. Both missed the jitter limits.

#### Four routes at 5,600

[Server 7e4e028](https://github.com/Spaceghost/mmo-server-challenge/commit/7e4e028210e9c4f32b4934ab3102ad9a7d982284) and the unmodified referee shared CPUs 0–3 on the desktop. I first tried ten combinations and repeats with instant admission, seed 42 and 120 measured seconds. Two passed, three failed and five were void. All 110,849,300 visibility checks passed. The two configurations with a pass went on to the full hold.

The table shows fresh starts with gradual admission and 300 measured seconds. Seed 718494030 comes from [#18](https://github.com/arjaythedev/mmo-server-challenge/pull/18#issuecomment-8000132092), 371462461 from [#25](https://github.com/arjaythedev/mmo-server-challenge/pull/25#issuecomment-8201055751) and 188726638 from [#26](https://github.com/arjaythedev/mmo-server-challenge/pull/26#issuecomment-8201034567). Those seeds choose a cart route on our map. The other games used their own maps and separate load generators.

| Seed | Workers / referee threads | Jitter p95 / p99 ms | Input p95 / p99 ms | Latest start ms | Slow loops | Late USE | Verdict |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 42 | 3 / 3 | 74 / 708 | 76 / 105 | 791.17 | 0.28% | 36 | Fail |
| 718494030 | 3 / 3 | 44 / 105 | 80 / 103 | 302.71 | 0.47% | 2 | Fail |
| 371462461 | 3 / 3 | 48 / 83 | 76 / 95 | 187.50 | 0.36% | 0 | Pass |
| 188726638 | 3 / 3 | 57 / 202 | 82 / 109 | 362.52 | 0.59% | 0 | Fail |
| 42 | 4 / 6 | 29 / 61 | 73 / 87 | 103.93 | 0.26% | 0 | Pass |
| 718494030 | 4 / 6 | 46 / 302 | 74 / 92 | 437.15 | 0.27% | 0 | Fail |
| 371462461 | 4 / 6 | 42 / 194 | 76 / 92 | 388.95 | 0.30% | 0 | Fail |
| 188726638 | 4 / 6 | 19 / 28 | 69 / 79 | 29.59 | 0.18% | 0 | Pass |

**3 of 8 five-minute holds passed.** The lowest passing p99 was 28 ms on seed 188726638. That run acknowledged 33,566,343 moves and passed 28,828,625 visibility checks. The whole run including admission averaged 17,504 bytes per player per second.

Across the eight holds the referee recorded 231,624,293 visibility checks, 268,618,967 moves and 1,948,582 USEs. It reported 0 missed ticks, 0 drops, 0 failed visibility checks, 38 late USEs and 6 unexpected rejections.

“Latest start” measures the server's worst reported delay starting a tick, including admission. “Slow loops” is the percentage of referee iterations taking over 10 ms during scoring. Above 1% the referee voids an under-budget run. Host load varied, so this series can't isolate the effect of route or thread count.

To repeat a row, use the [two commands above](#five-minutes-with-5000-live-clients). Match `HOTSPOT_SEED` and `--seed` to the first column. Set `FANOUT_WORKERS` and `--threads` to the second column. On the server set `FANOUT_ADVANCE_US=10500 FANOUT_RECEIVERS=0 FANOUT_SENDERS=0 FANOUT_GATHER=1 TICK_END_SKIP=0`. On the referee use `--count 5600 --secs 300 --warmup ramp` and leave `--bot-seed 713921` in place. [All eighteen reports and file digests](holds-5600.json) · [Archive checks](../../checks/traffic.py)

#### Five routes at 5,750

I repeated the [5,600-player setup](#four-routes-at-5600) at 5,750, adding the route from [#13](https://github.com/arjaythedev/mmo-server-challenge/pull/13#issuecomment-8120216170). **None of the ten five-minute holds qualified.** Nine missed the timing limits and the referee voided one. The lowest p99 was 123 ms. All 299,333,306 visibility checks passed. The referee counted 344,878,576 player ticks with no misses or dropped connections. It recorded 286 late USE results, no unanswered USEs and 8 unexpected rejections. All 286 late results came from the three-worker runs.

| Seed | Workers / referee threads | Jitter p95 / p99 ms | Input p95 / p99 ms | CPU cores | Time waiting for CPU | Late USE | Verdict |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 42 | 3 / 3 | 85 / 241 | 85 / 119 | 0.604 / 0.825 | 26.1% / 45.1% | 12 | Fail |
| 371462461 | 3 / 3 | 71 / 127 | 82 / 108 | 0.600 / 0.800 | 24.1% / 43.1% | 4 | Fail |
| 321857849 | 3 / 3 | 124 / 327 | 89 / 138 | 0.601 / 0.793 | 25.6% / 44.7% | 73 | Fail |
| 188726638 | 3 / 3 | 330 / 701 | 101 / 159 | 0.608 / 0.826 | 31.1% / 50.6% | 107 | Void |
| 718494030 | 3 / 3 | 94 / 273 | 85 / 125 | 0.604 / 0.816 | 25.4% / 44.0% | 90 | Fail |
| 42 | 4 / 6 | 47 / 123 | 79 / 99 | 0.609 / 0.760 | 34.8% / 54.4% | 0 | Fail |
| 371462461 | 4 / 6 | 66 / 438 | 78 / 101 | 0.607 / 0.749 | 33.0% / 52.5% | 0 | Fail |
| 321857849 | 4 / 6 | 61 / 299 | 77 / 97 | 0.607 / 0.752 | 33.5% / 53.2% | 0 | Fail |
| 188726638 | 4 / 6 | 219 / 906 | 81 / 105 | 0.606 / 0.752 | 35.9% / 55.1% | 0 | Fail |
| 718494030 | 4 / 6 | 175 / 537 | 80 / 102 | 0.609 / 0.756 | 35.1% / 54.5% | 0 | Fail |

The two CPU columns give the server first and the referee second. CPU usage sums the active threads’ run times as fractions of the measured window. Wait is the mean fraction of that window a thread spent ready to run, waiting for a CPU. These [thread samples and referee reports](holds-5750.json) show how the processes shared CPUs 0–3. The two sets ran at different times, so the figures also reflect other work on the machine.

Repeat the same [hold commands](#four-routes-at-5600) with `--count 5750` and each seed and thread count above. Run `python3 -B checks/traffic.py` to verify the tables.

#### Batch scheduling at 5,750

One more run crossed the five-minute threshold on the same four CPUs. With Linux `SCHED_BATCH` on the server and normal scheduling on the referee, seed 188726638 passed. It delivered **34,465,650 player ticks** at 21,822 payload bytes per player per second. The referee recorded 29,820,705 successful visibility checks, 248,670 USEs, zero late results and zero unexpected rejections on that run.

| Seed | Jitter p95 / p99 ms | Input p95 / p99 ms | Visibility checks | Late USE | Verdict |
| ---: | ---: | ---: | ---: | ---: | --- |
| 42 | 80 / 222 | 82 / 110 | 30,251,786 | 5 | Fail |
| 188726638 | 34 / 58 | 75 / 87 | 29,820,705 | 0 | Pass |
| 718494030 | 68 / 102 | 81 / 104 | 31,284,120 | 9 | Fail |

All three holds had zero missed ticks, drops, visibility failures and unexpected rejections. Jitter exceeded both limits in the two failures. The earlier [ten runs with normal scheduling](#five-routes-at-5750) produced nine failures and one void.

Before these holds, I ran two short trials of each scheduling combination on seed 42, first in the order below and then in reverse. Each used instant admission and 120 measured seconds.

| Processes using batch scheduling | First jitter p95 / p99 ms | Second jitter p95 / p99 ms |
| --- | ---: | ---: |
| Neither | 86 / 226 | **44 / 77** |
| Server | **38 / 71** | 51 / 86 |
| Referee | 38 / 221 | **27 / 52** |
| Both | 78 / 187 | 31 / 208 |

Bold entries passed. The server alone had the most consistent p99 in this small sample, so I tried it with gradual admission and the full duration. The control also passed once and host load varied. This evidence doesn't establish an advantage on a dedicated host. Normal scheduling remains the default.

Use the [5,600 setup](#four-routes-at-5600) with three workers, three referee threads and `--count 5750`. For the five-minute rows put `chrt --batch 0` immediately before the server executable, after the environment assignments. Keep the referee on its default policy. For the shorter runs, apply that prefix to the indicated process or processes and switch to `--warmup instant --secs 120`. The [eleven reports, thread samples and file digests](holds-batch.json) use server 7e4e028. Verify them with `python3 -B checks/traffic.py`.

#### Transmit queues at 5,850 and 6,000

These [four five-minute holds](holds-queues.json) use the same scheduling, worker count and gradual admission as the 5,750 pass, with server [ff8fa87](https://github.com/Spaceghost/mmo-server-challenge/commit/ff8fa875ac06caa0a39914cd613e9efbe3db9180). Set `FANOUT_TX_QUEUES` to the value in the second column. Four selects sockets for CPU/queue pairs 0/0, 1/1 and 2/2. Zero keeps the ordinary sockets.

| Players | Queues | Seed | Jitter p95 / p99 ms | Input p95 / p99 ms | Visibility checks | Late USE | Verdict |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 5,850 | 0 | 188726638 | 77 / 196 | 84 / 114 | 29,944,731 | 7 | Fail |
| 5,850 | 4 | 188726638 | 100 / 160 | 79 / 113 | 29,429,794 | 150 | Fail |
| 6,000 | 0 | 188726638 | 90 / 162 | 89 / 125 | 30,700,033 | 18 | Fail |
| 6,000 | 4 | 718494030 | 82 / 119 | 82 / 108 | 31,270,076 | 40 | Void |

The referee counted 142,234,793 player ticks and passed all 121,344,634 visibility checks. It saw zero missed ticks, drops, unanswered USEs or unexpected rejections. All four runs exceeded both jitter limits. In the final run 9,320 of 906,286 load generator iterations were slow, crossing the 1% void threshold.

Loopback exercises the socket selection logic. This host has only one physical transmit queue and the two 6,000-player runs used different routes. Measuring the benefit on ENA needs a separate load generator and per-queue counters from the real interface.

#### How 6,500 on a ramp became 4,500 in confirmation

On a separate run of [7e4e028](https://github.com/Spaceghost/mmo-server-challenge/commit/7e4e028210e9c4f32b4934ab3102ad9a7d982284), the stock referee passed 1,000 through 6,000 in steps of 1,000. At 7,000 it measured 398 / 516 ms jitter. Its final ramp step at **6,500 passed at 34 / 46 ms**. That population failed when we restarted both processes for five minutes of scoring.

| Fresh hold | Jitter p95 / p99 ms | Input p95 / p99 ms | Latest start ms | Visibility checks passed | Verdict |
| ---: | ---: | ---: | ---: | ---: | --- |
| 6,500 | 556 / 1,003 | 92 / 123 | 1,130.18 | 34,558,719 | Fail |
| 5,500 | 96 / 851 | 76 / 99 | 1,441.13 | 28,487,707 | Fail |
| 4,500 | 20 / 31 | 65 / 76 | 25.01 | 22,750,250 | Pass |

The server delivered every tick. The referee recorded zero drops, one late USE at 6,500 and no failed visibility checks. “Latest start” includes admission. At 5,500, a lower p95 coincided with a longer single delay than at 6,500.

The processes shared CPUs 0–3 with other applications. The table below measures how much time each set of threads spent running and waiting for a CPU. A thread waiting for its next tick or for network input is asleep and contributes to neither column.

| Players | Server cores | Server wait | Referee cores | Referee wait |
| ---: | ---: | ---: | ---: | ---: |
| 6,500 | 0.704 | 41.5% | 0.909 | 62.6% |
| 5,500 | 0.581 | 33.1% | 0.719 | 51.6% |
| 4,500 | 0.464 | 23.7% | 0.549 | 38.9% |

I sampled Linux `/proc/PID/task/TID/schedstat` once a second. The [archive](live-ramp.json) stores differences for each worker over the last 299 seconds of each hold. Cores sum the run time divided by elapsed time for each thread. Wait is the mean percentage of elapsed time that a thread was runnable but waiting. The four server and six referee threads all had zero major page faults in those windows. These figures show contention on the shared desktop. They cannot attribute individual delays to a particular thread.

Repeat the [local commands](#five-minutes-with-5000-live-clients) with seed 42, bot seed 713921, `FANOUT_WORKERS=4 FANOUT_GATHER=1 FANOUT_RECEIVERS=0 FANOUT_SENDERS=0 FANOUT_ADVANCE_US=10500 TICK_END_SKIP=0` and `--threads 6`. Use `--mode ramp` without a count or duration. Restart for each row with `--mode hold --count N --secs 300 --warmup ramp`. The [archive check](../../checks/traffic.py) recomputes the verdicts and thread statistics.

#### Two runs per build at 5,000

We restarted the server and the stock referee four times, alternating which build ran first in each pair. Every hold used instant admission, seed 42, bot seed 713921 and 300 measured seconds. Both programs shared CPUs 0–3. Each server used its own terrain and three workers, with inline receive and send. The referee used three threads.

| Run | Server | Jitter p95 / p99 ms | Input p95 / p99 ms | B/player/s | Latest tick start, ms late | Verdict |
| ---: | --- | ---: | ---: | ---: | ---: | --- |
| 1 | `f71818a` | 46 / 128 | 77 / 107 | 19,163 | 337.36 | Fail |
| 2 | `f6f85a5` | 39 / 60 | 73 / 90 | 18,028 | 77.95 | Pass |
| 3 | `f6f85a5` | 40 / 81 | 73 / 93 | 18,088 | 172.52 | Pass |
| 4 | `f71818a` | 38 / 86 | 75 / 99 | 19,715 | 257.70 | Pass |

Mean bytes per player per second during scoring fell **7.1%**, from 19,439 to 18,058. All four holds passed every visibility and movement check, with zero late USE replies, missed ticks or dropped connections. Jitter varied even on the same revision. Two runs per build on a shared machine cannot establish a consistent latency gain. [All four reports in `comparison`](referee.json)

A second comparison at **5,100** used the same settings and order, in the same interactive session as the [confirmation](#five-minute-confirmation-at-5000). Both runs on the new server passed. The original passed once, matching the best p99 of 61 ms. Average traffic during scoring fell **6.0%**, from 20,491 to 19,266 bytes per player per second. All four held every tick and passed every visibility and movement check. [Raw reports and file digests](confirmation.json)

| Run | Server | Jitter p95 / p99 ms | Input p95 / p99 ms | B/player/s | Late USEs | Verdict |
| ---: | --- | ---: | ---: | ---: | ---: | --- |
| 1 | `f71818a` | 48 / 103 | 75 / 93 | 19,692 | 1 | Fail |
| 2 | `f6f85a5` | 36 / 80 | 73 / 86 | 18,640 | 0 | Pass |
| 3 | `f6f85a5` | 33 / 61 | 73 / 89 | 19,892 | 0 | Pass |
| 4 | `f71818a` | 32 / 61 | 76 / 92 | 21,290 | 0 | Pass |

#### What happened above 5,000

A 110-second test at 5,250 passed with 28 / 47 ms jitter. The same three server workers and three referee threads recorded **80 / 286 ms** over five minutes. The other six short trials either failed or overloaded the referee. Two 120-second controls with one server worker missed over 15% of tick slots.

These are the full 300-second holds with instant admission on `f6f85a5`. Both programs shared CPUs 0–3, with the same seeds and inline network settings as the comparison above. Each row starts fresh. The last column counts the fraction of referee loop iterations flagged as slow. Over 1% voids the result.

| Players | Server workers | Referee threads | Jitter p95 / p99 ms | Input p95 / p99 ms | Verdict | Slow iterations |
| ---: | ---: | ---: | ---: | ---: | --- | ---: |
| 5,250 | 3 | 4 | 57 / 120 | 78 / 106 | Fail | 0.358% |
| 5,250 | 3 | 3 | 80 / 286 | 78 / 118 | Fail | 0.648% |
| 5,250 | 2 | 4 | 54 / 123 | 79 / 101 | Fail | 0.016% |
| 5,250 | 4 | 4 | 55 / 112 | 74 / 102 | Void | 1.600% |
| 5,100 | 2 | 3 | 76 / 155 | 80 / 102 | Fail | 0.024% |
| 5,100 | 3 | 3 | 74 / 174 | 78 / 112 | Fail | 0.624% |
| 5,100 | 2 | 4 | 62 / 99 | 77 / 94 | Fail | 0.012% |

All seven full runs passed every visibility check, with zero missed ticks and zero dropped connections. The final 5,100-player run passed the p99 limit but exceeded the 50 ms p95 limit. [All 16 reports in `limits`](referee.json) include the CPU assignments, durations and counters for the short tests.

#### Does moving work between threads help?

Three of seven fresh 120-second trials at 5,250 passed. None of the three configurations held for five minutes in the follow-up. The table shows jitter p95 / p99 in milliseconds. The referee shared CPUs 0–3 with the server. Each run started from a fresh process with instant admission, hotspot seed 42 and bot seed 713921.

| Server workers | Send threads | Referee threads | 120 seconds | 300 seconds |
| ---: | ---: | ---: | ---: | ---: |
| 2 | 0 | 4 | 40 / 86 | 77 / 210 |
| 1 | 3 | 4 | 34 / 52 | 80 / 209 |
| 3 | 0 | 3 | 44 / 91 | 65 / 685 |

Reserving CPUs 0–1 for the server and 2–3 for the referee gave 162 / 272 ms at 5,250 with two threads per process. At 5,500 the same split gave 206 / 280 and 136 / 251 ms. A control at 5,000 with four workers, two receivers and four referee threads was void because the load generator fell behind. The largest delay starting a tick in that control was 1,258 ms.

The [23 reports on the same release binary](scheduling.json) include the CPU assignments, network settings, process counters and host pressure samples. All recorded 100% visibility, zero missed ticks and zero dropped connections. Of the 16 five-minute trials, 15 failed and one was void. These runs give no evidence for raising the five-minute result above 5,000 on this machine.

### Bandwidth at 30,000 and 32,000

Repeating the two-worker fixed-load replay with `HOTSPOT_SEED=718494030` exercised a different path. The driver found no tick gaps, incomplete snapshots or decode errors in either run. Every chaser was in range at all five checks.

| Replay, 6,000 measured ticks | `CROWD=30000` | `CROWD=32000` |
| --- | ---: | ---: |
| Chasers | 11,997 | 12,810 |
| TICK_END frames | 180,000,000 | 192,000,000 |
| STATE records | 73,588,012,041 | 84,012,523,585 |
| Process CPU including driver, ms/tick | 46.103 | 50.505 |
| Of which client decode, ms/tick | 11.118 | 12.520 |
| CPU excluding client decode, ms/tick | 34.985 | 37.985 |
| Mean / peak rolling second at 20 Hz, IPv4 Gbit/s | 27.026 / 39.430 | 30.829 / 45.002 |
| Elapsed work p95 / p99, ms | 218.934 / 462.796 | 112.579 / 270.483 |
| Elapsed work over 50 ms, ticks | 4,455 | 3,101 |

At 30,000 the peak leaves just 0.57 Gbit/s of the [instance's 40 Gbit/s burst rating](https://docs.aws.amazon.com/ec2/latest/instancetypes/co.html). At 32,000 the stream exceeds that rating even before link-layer overhead. The local replays measure the bytes that would need to be delivered. Sustaining the clock and meeting jitter limits require live testing. For example, [Openwater](https://github.com/arjaythedev/mmo-server-challenge/pull/13#issuecomment-8120216170) passed 27,000 on the official ramp and held 26,000 over the full five minutes.

### UDP loopback

For real UDP sends with the referee's route planner, run the following from the submission directory on Linux with GSO and GRO. The [runner](forward.py) uses the first two allowed CPUs for the server and the next two for receivers, sharing CPUs on smaller hosts. It binds loopback sockets, waits for both receivers, then checks their combined payload byte count against the sender after the last tick.

```sh
python3 -B research/scaling/build_nav.py
python3 -B research/scaling/forward.py
```

The defaults follow 28,000 guests through 1,650 warmup ticks in memory and send the next 180 ticks through the kernel. Override `CROWD`, `HOTSPOT_SEED`, `WARM_TICKS` or `SAMPLE_TICKS` in the environment. To compare an earlier build, run the same script by absolute path from that build's submission directory, passing the server executable as its argument. The driver reads `terrain.txt` from the working directory. The client decoder checks frames before loopback delivery. The receivers count bytes, so a matching total alone cannot establish correct client ordering or latency.

I first ran this test in the order PR #3, updated, updated, PR #3, with the default seed 594494449 and each version's terrain. CPU subtracts the two client callbacks as in the [gradual comparison](#gradual-admission). It includes the server's calls into Linux. The input side runs in memory and the receivers use UDP GRO. Elapsed time includes the client decoder and any scheduling delays.

| Build | Received payload per run | STATE records per run | Server CPU ms/tick | Elapsed p99 ms | Peak IPv4 at 20 Hz |
| --- | ---: | ---: | ---: | ---: | ---: |
| PR #3 | 33,623,666,716 B | 2,495,100,680 | 201.42 / 201.37 | 447 / 410 | 33.59 Gbit/s |
| This build | 36,196,082,825 B | 2,687,670,319 | 192.37 / 190.32 | 488 / 405 | 37.01 Gbit/s |

Both builds produced 5,040,000 tick markers per run without gaps, incomplete snapshots or decode errors. Each received byte count matched the sender. The new route required 7.7% more STATE records during this short window. Mean server CPU fell 5.0% with delivery included (201.40 to 191.35 ms per tick). Including both client callbacks the reduction was 1.2%. Every measured tick took over 50 ms on two server CPUs. This test measures the cost of sending the updates. It does not demonstrate a live 28,000-player hold.

#### One UDP receive queue per player

The [stock referee](../../../../crates/bot/src/shard.rs) binds an individual UDP socket for each player. The original fixture shares a receive queue across up to sixteen clients. In a repeat of the shared-queue trial one run of the earlier build received 23,530,725 fewer bytes than it sent. The other three totals matched. To measure individual deliveries, give each of the sixteen server ports its own loopback destination address. Every client then has a distinct address and port pair. The two receivers increase their own soft file descriptor limits if needed, without changing system settings.

```sh
python3 -B research/scaling/build_nav.py
python3 -B checks/udp-forward.py
python3 -B research/scaling/forward.py --per-player
```

I repeated the original, updated, updated, original order with 28,000 separate sockets. This used [the server at 5c61580](https://github.com/Spaceghost/mmo-server-challenge/commit/5c6158062c718ef427f5b279df44af22be8b5279) for the updated entry. The route driver and nine-second measurement window are the same as above.

| Server | Payload per run | Sockets with a byte mismatch | Server CPU ms/tick | Elapsed p99 ms |
| --- | ---: | ---: | ---: | ---: |
| PR #3 `f71818a` | 33,623,666,716 B | 0 / 0 | 202.82 / 203.76 | 440 / 413 |
| Hell Casino `5c61580` | 36,196,068,755 B | 0 / 0 | 201.71 / 199.67 | 2,187 / 364 |

All 112,000 per-player totals matched, accounting for 139,639,470,942 payload bytes. The simulation produced 5,040,000 tick markers on each run with no gaps or decode errors. The updated build sent 7.7% more STATE records in this window. Mean server CPU including Linux sends fell 1.3%. The largest p99 exceeded two seconds on the shared host. These are throughput and delivery measurements. The checks on individual sockets compare byte counts, so they cannot detect reordering or equal-length substitutions.

#### Checking ticks on the receiving sockets

Use `--verify-ticks` to check a fixed population with one UDP socket per player. Start the measurement after everyone has joined. Each [receiver](udp_drain.c) splits any Linux GRO batches at the reported segment size, including the short tail. It checks the session, tick and segment numbers, STATE frame lengths and final TICK_END. The [runner](forward.py) compares the number of delivered records and ticks to the sender’s decoder. This loopback check requires in-order delivery. The live client can reassemble packets that arrive out of order.

```sh
CROWD=13500 CROWD_NAMES=1 WARM_TICKS=800 SAMPLE_TICKS=90 HOTSPOT_SEED=718494030 \
  python3 -B research/scaling/forward.py --verify-ticks
```

The [receiver test](../../checks/udp-stream.c) changes individual bytes without changing the size of the batch. It also checks a lost tick, a duplicate, a truncated message and a shorter final segment. Run it with `python3 -B checks/udp-forward.py` after building the stock navigation driver.

With the server at `be0d0b6`, these 90 ticks crossed loopback in 2,248,540 datagrams. The receivers recovered 126,488,723 STATE records and 1,215,000 TICK_END frames. Every queue matched its byte total, accounting for 1,806,511,951 bytes. The replay advances the simulation clock directly. Elapsed work reached 319 ms at p99 on the shared host, far above a 50 ms real-time tick.

#### Measuring delivery at 20 Hz

`--paced` implies `--verify-ticks` and schedules the measured ticks every 50 ms. Warmup still runs in memory. Each player has one real UDP receive queue and the sender uses the regular batching, scatter/gather and segmentation paths. The client inputs and the sender-side decoder still run inside the driver. This measures one-way delivery on the local machine. For a scored hold with movement, visibility and input checks, use the [stock referee](#live-checks-on-the-shared-host).

```sh
CROWD=7500 CROWD_NAMES=1 WARM_TICKS=2400 SAMPLE_TICKS=6000 HOTSPOT_SEED=718494030 \
  CROWD_TICK_TRACE="$PWD/build/udp-paced.csv" \
  python3 -B research/scaling/forward.py --paced --server-cpus 3
```

- **Sender finish** measures elapsed time from the tick's scheduled start to the end of work, including the driver. A finish over 50 ms counts as a missed deadline even if every packet arrives. The next tick keeps its original start time.
- **Delivery jitter** measures when each socket's TICK_END reaches the receiving process. The receiver takes one monotonic timestamp as soon as each `recvmmsg` batch returns, before parsing it. That includes time in the queue and waiting for CPU. Each socket tracks its best 50 ms schedule in the current and previous 600-tick windows, starting at its first measured tick. Both receivers pool the counts in millisecond buckets before taking percentiles. The last bucket includes all delays of 2 seconds or longer. The first delivery establishes a reference, so these numbers cannot measure constant latency.
- **CPU placement** selects the first requested CPUs in the process affinity mask for the server, with that many workers. The two receivers use the next two CPUs, or share the remaining CPU. If none remain, both sides share the available set. Without the option the server uses up to two CPUs.

#### Delivery and CPU placement on four shared cores

The [eleven local replays](udp-paced.json.gz) received **450,000,000 tick markers** over 757,559,291 datagrams. Both receiving processes together counted 43,628,510,181 STATE rows. The [archive check](../../checks/traffic.py) verifies the sender and receiver totals, each histogram percentile, all five arrivals and the 6,000 deadlines per run. Every run used seed 718494030, varied names and 2,400 warmup ticks. Server CPU excludes input generation and client decoding. Its cost includes sending over UDP. The receivers ran in separate processes.

The first seven runs used [7e4e028](https://github.com/Spaceghost/mmo-server-challenge/commit/7e4e028210e9c4f32b4934ab3102ad9a7d982284) on CPUs 0–3. At 7,500 sockets the server sent exactly the same 65,112,005,599 payload bytes in 78,811,199 datagrams on both CPU layouts. Giving the sender three CPUs reduced late finishes in both orders. Jitter still varied substantially. Only one of the four 7,500-socket runs stayed under 100 ms at p99. At 9,000 sockets over a third of ticks finished late, so the sweep stopped.

| Sockets | Sender / receiver CPUs | Server CPU ms/tick | Finish p95 / p99 ms | Finishes over 50 ms | Delivery p95 / p99 ms |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 6,000 | 2 / 2 | 29.930 | 43.7 / 66.9 | 137 | 13 / 30 |
| 7,500 | 2 / 2 | 38.344 | 161.0 / 750.7 | 1,219 | 119 / 709 |
| 6,000 | 3 / 1 | 30.564 | 42.9 / 61.7 | 111 | 15 / 31 |
| 7,500 | 3 / 1 | 39.136 | 53.9 / 88.7 | 434 | 21 / 58 |
| 9,000 | 3 / 1 | 48.079 | 339.2 / 533.7 | 2,013 | 302 / 499 |
| 7,500 | 3 / 1 | 39.115 | 59.6 / 167.3 | 551 | 26 / 132 |
| 7,500 | 2 / 2 | 38.308 | 92.8 / 233.1 | 1,089 | 52 / 193 |

The last four runs compared [f71818a](https://github.com/Spaceghost/mmo-server-challenge/commit/f71818acbacae0d2a418f5d96a9b2f5d9d22c208) and [7e4e028](https://github.com/Spaceghost/mmo-server-challenge/commit/7e4e028210e9c4f32b4934ab3102ad9a7d982284) with 6,000 sockets, three sender CPUs and one receiver CPU. The sender used each revision’s executable and map. The driver, route seed, receiver and CPU assignments stayed the same. The different maps change traffic demand. The two-run means were 32.562 → 30.576 (-6.1%) for CPU ms/tick and 41,345,210,221 → 41,751,248,134 (+1.0%) for payload bytes. Late finishes fell from 358 to 266 across 12,000 ticks per version. Delivery p99 fell in the first pair and rose in the second.

| Revision | Datagrams | Server CPU ms/tick | Finish p95 / p99 ms | Finishes over 50 ms | Delivery p95 / p99 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| f71818a | 55,939,649 | 32.495 | 46.4 / 94.1 | 201 | 16 / 63 |
| 7e4e028 | 56,264,733 | 30.549 | 42.7 / 73.2 | 126 | 15 / 41 |
| 7e4e028 | 56,264,733 | 30.602 | 43.8 / 71.4 | 140 | 17 / 39 |
| f71818a | 55,939,649 | 32.628 | 45.4 / 62.8 | 157 | 14 / 29 |

These measurements include loopback queueing and time waiting to run on this desktop. Only the [live referee](#live-checks-on-the-shared-host) measures a two-way session, tests visibility and scores the hold.

#### Five simulated minutes through 30,000 UDP sockets

I sent a short test followed by 6,000 measured ticks from `b51ada9` on the same route. One player occupied each socket. The driver uses an in-memory clock and generates input locally. After warmup, all output goes through the kernel to two receivers on this machine. Both the server and the receivers used two CPUs each, shared with other work. **This checks delivery at a fixed population. It does not establish a live 20 Hz score.**

| Warmup + measured ticks | Datagrams received | Payload bytes received | STATE records | TICK_ENDs | Wall seconds |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1,200 + 150 | 19,517,833 | 22,556,122,026 | 1,669,187,850 | 4,500,000 | 47.137 |
| 2,400 + 6,000 | 844,218,441 | 990,815,220,177 | 73,588,012,041 | 180,000,000 | 2,010.838 |

Both times, all 30,000 byte totals agreed and the receivers counted exactly as many STATE records and tick endings as the sender. There were no malformed streams, gaps or incomplete ticks. In the longer run, all 11,997 chasers arrived before each of five jumps. Sending the measured payload averaged **3.942 Gbit/s** in elapsed time. Tick work reached 645.957 ms at p99. Matching the simulated tick rate would have required 27.052 Gbit/s of IPv4 traffic on average and **39.452 Gbit/s** over the busiest 20 ticks.

```sh
ulimit -Sn 65536
CROWD=30000 CROWD_NAMES=1 WARM_TICKS=2400 SAMPLE_TICKS=6000 HOTSPOT_SEED=718494030 \
  CROWD_TICK_TRACE="$PWD/build/udp-30000.csv" \
  python3 -B research/scaling/forward.py --verify-ticks
```

#### Earlier queue and flush comparisons

The [earlier loopback test](#reproduction) used the fixed waypoint driver with 28,000 clients, 1,100 warmup ticks and 150 measured ticks. Two CPUs ran the server and two drained UDP. With `FANOUT_GATHER` set to 0, 1, 1, 0 in succession, CPU excluding decode was 192.420, 178.255, 176.670 and 182.594 ms per tick. The two receivers accounted for all 17.62 GB in each run. Sharing rows reduced mean CPU time by 5.4% including kernel delivery. This test runs without a 20 Hz clock.

A second loopback comparison varied the maximum queued inline payload per flush, holding the same 28,000 clients for 180 measured ticks after 1,100 warmup ticks. Each run delivered 21,141,747,305 payload bytes and 1,563,450,430 STATE rows. The order was 256, 64, 128, 128, 64, 256 KiB.

| Flush size, KiB | CPU excluding decode, ms/tick | Elapsed p99, ms |
| ---: | ---: | ---: |
| 256 | 190.13 / 187.47 | 528 / 598 |
| 64 | 191.58 / 191.42 | 501 / 708 |
| 128 | 189.20 / 186.35 | 519 / 485 |

128 KiB limits bursts without the extra calls of a 64 KiB target. The differences are small and host scheduling makes the elapsed tails noisy.

### Sending to nearby viewers

I first tried giving each socket the same order as the spatial grid. This keeps nearby viewers' data together through a turn and removes a separate list update on join and departure. The cursor can move to another worker only after its owner has finished the turn.

I repeated the 180-tick UDP workload above with the release compiler flags, in both orders. All eight runs ended with the same byte and row counts as the flush comparison. CPU times are process CPU less the fixture's decode cost. They include the cost of sending to Linux loopback. The two drain processes run separately.

| Order | Maximum messages per sendmmsg | Calls per run | CPU, ms/tick | Elapsed p99, ms |
| --- | ---: | ---: | ---: | ---: |
| Join order | 64 | 150,304 | 191.48 / 186.08 | 623 / 480 |
| Grid order | 64 | 188,504 | 182.78 / 180.90 | 811 / 496 |
| Grid order | 128 | 167,365 | 179.06 / 179.88 | 514 / 787 |
| Grid order | 64 | 188,504 | 179.79 / 179.53 | 616 / 509 |

Grid order reduced average CPU time by 3.7% in the first pair of comparisons despite making more calls. Raising the message limit saved only 0.1% in the second pair. The release retains 64. There was no consistent reduction in elapsed p99.

#### Stable send order

An entire moving crowd can cross a row boundary in one tick. In the grid experiment some passengers went from first on their socket to last as the crowd moved. The [referee](../../../../crates/bot/src/shard.rs) compares each passenger’s arrival time with their best recent schedule. Large shifts in send order make that comparison harder to pass even if the total tick time stays the same.

Each socket now has 16 groups. Four consecutive arrivals go to the same group, one per survey phase, then the next group takes four. A player keeps their group for the life of the connection. The grid sort orders viewers **within** each group. We still use a single index to find all visible subjects across all groups and sockets.

Set `TRACK_ORDER=1` in either replay. The [diagnostic](send_order.h) records the fraction of a socket’s IPv4 bytes sent through the viewer’s last datagram on each tick. It subtracts that viewer’s lowest fraction across the current and preceding 600-tick windows. The histogram reports movement back in the queue in percentage points. It excludes scheduling delays, transmission time and losses. The numbers below come from a development comparison on seed 121010970 with 28,000 players, four workers, 1,800 warmup ticks, 2,400 measured ticks and the fixed-load planner.

| Order on a socket | Median shift | p95 shift | p99 shift | Process CPU less decode, ms/tick |
| --- | ---: | ---: | ---: | ---: |
| Grid | 0.87 | 98.59 | 99.32 | 32.36 / 31.43 |
| 16 groups, grid within group | 1.81 | 7.07 | 9.58 | 34.39 |
| Arrival order | 1.33 | 4.55 | 6.29 | 34.48 |

The 16 groups trade a little CPU for a much smaller tail. Arrival order gave the smallest p99 shift in this experiment. In a separate comparison with seed 718494030 and 3,000 measured ticks, arrival order used 34.19 ms per tick, compared with 31.15 and 31.48 for the grid. Exact timing depends on host load. To exercise a single queue, the in-process driver also accepts `SINGLE_PORT=0` through `15` up to 4,096 players. [The fixture tests](../../checks/replay.py) cover both sides of the 128-recipient turn boundary.

### Packing rows along the edge

[Openwater](https://github.com/arjaythedev/mmo-server-challenge/pull/13) expands sparse visibility masks with an eight-bit lookup table. Hell Casino builds its [4 KiB table](../../linux.h) once before the workers start. At the edge of each visibility circle, an exact distance test selects up to 32 subjects at a time. When those bits describe one run, the worker only needs its bounds. Otherwise the worker takes each byte of the mask in turn, adds the base index to eight precomputed offsets, and advances by the number of set bits.

A viewer’s temporary list holds long runs and a separate vector of 16-bit row indices for scattered records and runs of one to four. The worker writes INFO first. It can then point the kernel at complete blocks of 105 contiguous STATE records, gather scattered records together into the private part of the packet, and copy the remaining runs. Only the last index vector can extend beyond the used portion of the scratch space, which has seven spare indices. Unaligned 16-byte copies overlap inside a packet. A three-byte pad protects the source at slot 65,535. Each final copy writes exactly 13 bytes.

The [row tests](../../checks/row-spans.c) exercise byte masks, packet boundaries, the last legal row, and exact distance tests on both sides of the circle. The new worker buffers reduced the uninitialized data segment by 4,609,376 bytes relative to the intermediate implementation with a separate span for each sparse mask. The incoming queues reserve their worst case in virtual memory and touch only the bytes that arrive.

#### Keeping both radius scans small

The near and far scans now compile as separate functions. On x86-64 with glibc and GCC 11 or later, each has a baseline and an x86-64-v3 version. The CPU selects a version when the program loads. The compiler can inline the circle math in each scan without pulling in copies of the allocation, reliable queue and tip code. During input the server prefetches the session six packets ahead, after checking the datagram length and type. The ordinary dispatch still checks the ID, port and peer. During movement it looks sixteen active slots ahead.

On AVX2 the [circle test](../../aoi.h) checks eight coordinates for a short edge or 32 for a wider one. Each coordinate array has 31 spare entries. The mask drops every extra bit before any ID lookup. [The boundary test](../../checks/row-spans.c) puts the last real point at the end of the array and places padding inside the circle to catch a leaked bit.

With 4,096 guests and every 23rd guest reconnecting, the previous and new builds matched on position, reliable and tip digests, payload bytes and datagram counts. The independent audit checked 111,487,651 pairs. The smaller [visibility test](../../checks/visibility.c) checked 136,964,520 pairs with both GCC and Clang, including a Clang run under AddressSanitizer and UndefinedBehaviorSanitizer.

#### Removing redundant work from dense strips

The maximum search radius over a four-tick history is 170.02 units. A dense strip has an empty margin of 43 four-unit buckets at each end. A search beyond the map reads the prefix count at the edge without clamping the endpoints of each chord. Quiet strips keep their original layout. The [packet writer](../../linux.h) gathers four scattered rows at a time and copies continuous runs in 64-byte blocks. Its final copy stays inside the run, including at the end of a packet.

I compared this change against [e8c372f](https://github.com/Spaceghost/mmo-server-challenge/commit/e8c372f9b4ed6a40d1b4d0cd7ac35b8c80ca37ca) in the fixed-load replay. Four workers served 30,000 guests on seed 188726638 with varied names, 1,330 warmup ticks and 741 timed ticks. This short window examines CPU cost during a single leg. It omits the full climb and later stops in the [longer trials](#gradual-arrivals-with-varied-names).

| Build | Four runs, CPU ms/tick | Mean | CPU ms/tick in busiest second |
| --- | --- | ---: | ---: |
| Previous | 29.06, 29.17, 29.24, 29.19 | 29.165 | 30.115 |
| Empty margins and packet copies | 28.54, 28.47, 28.75, 28.77 | 28.632 | 29.564 |

Mean CPU fell 1.8%. Each run delivered 9,813,868,898 STATE rows and 22,230,000 tick markers. Payload bytes and datagram counts matched on every tick. In separate tests with 4,096 players, every 23rd guest reconnected at tick 384. Position, reliable message and tip digests matched on seeds 148577804, 718494030 and 188726638. Each of the six reconnect runs checked 111,487,651 pairs.

The [row tests](../../checks/row-spans.c) allocate exactly enough input and output space for every run from 1 through 105 records. GCC and Clang passed both the packet tests and the moving [map-edge test](../../checks/visibility.c), including 136,964,520 membership checks per run. The Clang runs used AddressSanitizer and UndefinedBehaviorSanitizer.

#### Measuring the smaller scans

I replayed four fixed routes on [c0098cb](https://github.com/Spaceghost/mmo-server-challenge/commit/c0098cbb664f8dea2f2dfa56ee842b46a515dc66) and [c7af745](https://github.com/Spaceghost/mmo-server-challenge/commit/c7af7451fff556756e0765a99093b26dab9829cc). Each pair ran in both orders. The table shows the average for each build and seed, with the earlier build on the left. Both builds used four workers and 28,000 guests with varied name lengths. Each run had 2,400 warmup ticks and 6,000 timed ticks. The busiest second is the 20 consecutive ticks with the most IPv4 traffic.

| Seed | CPU ms/tick | CPU p99 ms | CPU ms/tick in busiest second | Elapsed p99 ms |
| ---: | ---: | ---: | ---: | ---: |
| 321857849 | 30.122 → 28.705 | 35.634 → 34.444 | 31.481 → 29.499 | 97.94 → 116.45 |
| 718494030 | 31.739 → 28.081 | 38.410 → 33.364 | 33.670 → 30.108 | 140.22 → 94.57 |
| 627183023 | 28.953 → 28.523 | 34.619 → 34.198 | 32.557 → 31.605 | 55.64 → 102.86 |
| 390247388 | 31.068 → 28.968 | 37.405 → 35.121 | 34.163 → 31.475 | 109.26 → 99.68 |
| Mean | 30.470 → 28.569 | 36.517 → 34.282 | 32.968 → 30.672 | 100.77 → 103.39 |

Mean server CPU fell **6.2%** and CPU in the busiest second fell **7.0%**. Elapsed p99 rose 2.6% on average on the shared host. It rose on two routes and fell on the other two. Elapsed time includes input generation and decoding. Server CPU excludes both. Each in-memory run delivered all 168 million tick markers with zero gaps, incomplete snapshots or decoding errors.

To check a pair, save each [fixed-load replay](#four-routes-at-fixed-load) as a JSON report and a tick CSV with the same stem. Set `CROWD_NAMES=1` for both. Run `python3 -B research/scaling/cost.py build/before.json build/after.json`. The [comparison](cost.py) requires matching counts of STATE records and USE results. It also compares payload bytes and datagram counts for every tick. All eight pairs matched.

#### Packing along the crowd

The chasers often approach a cashier in a long column. Cutting across that column breaks the same circle into many short runs. Every tick the server samples every fourth entry in the active list and compares the sum of squared occupancies of the 32-unit rows and columns. Each sum counts pairs sharing a strip. The larger sum chooses the direction for the entire tick. Ties use rows. Positions come from the previous tick and unoccupied slots are ignored.

Only the spatial index changes direction. The server still writes world coordinates on the wire. It looks up both the old and current positions in the new order, so a change of direction cannot make a stationary pair leave and reenter. A partial four-tick history after a reconnect uses the same rule. The [visibility check](../../checks/visibility.c) forces both directions in every scene. Across 136,964,520 directed comparisons it verified 71,164,770 rows, 2,952,626 introductions and 181,890 departures. GCC and Clang with AddressSanitizer and UndefinedBehaviorSanitizer gave the same counts.

The [4,096-player reconnect run](#reusing-the-reliable-window) matched the fixed direction on the position and tip digests, with 111,487,651 successful checks and 280,331 reliable chunks each. Changing the traversal order can reorder the names in a reliable message, which changes its byte digest and sometimes the packet boundaries.

#### Names at the edge of the circle

A crossing can require many introductions at once. [Openwater’s author](https://github.com/arjaythedev/mmo-server-challenge/pull/13#issuecomment-8140362965) described preparing reliable data directly during fanout. Hell Casino already frames each INFO once at login and reserves space in a numbered message. A comparison with Openwater’s spatially sorted name table pointed to a cheaper operation here. Every INFO occupies eight header bytes followed by a name of length `n` from 1 to 16. Three eight-byte copies at offsets 0, `floor(n/2)` and `n` cover exactly that range. No padding goes into the message or beyond the end of a chunk.

On the shared host I compared `a81ef9b` with the new [name writer](../../server.nelua) in old, new, new, old order. Each trial used four workers, 28,000 guests and one measured minute after a minute of warmup. These timings exclude both client callbacks. The busiest second by IPv4 bytes began at tick 1,719.

| Writer | CPU ms/tick | CPU ms/tick in busiest second | Wall time per tick p99 ms | Ticks over 50 ms |
| --- | ---: | ---: | ---: | ---: |
| Variable copy | 30.421 / 30.190 | 34.118 / 33.904 | 38.393 / 29.963 | 4 / 1 |
| Three fixed copies | 29.363 / 29.473 | 32.540 / 32.492 | 29.872 / 30.695 | 1 / 2 |

Mean server CPU fell 2.9% overall and 4.4% in the busiest second. The 1,200 byte counts and datagram counts matched across all four trials. Every run produced 33,600,000 tick markers and 12,341,502,780 position records. A separate 4,096-player comparison reconnected every 23rd guest at tick 384 during warmup. Both writers passed 111,487,651 visibility checks and produced matching position, reliable and tip digests over 400 measured ticks. The 22,352 legal combinations of name length and starting offset in a 128- or 1,300-byte chunk also passed with address and undefined-behaviour sanitizers.

```sh
# Use the same replay library for both binaries
env PORT=28332 BIND_ADDRESS=127.0.0.1 HOTSPOT_SEED=718494030 REPLAY_CLOCK=1 \
  FANOUT_WORKERS=4 CROWD=28000 WARM_TICKS=1200 SAMPLE_TICKS=1200 CROWD_NAMES=1 \
  CROWD_TICK_TRACE=build/names.csv CASINO_REFERENCE_MAP="$PWD/terrain.txt" \
  LD_PRELOAD="$PWD/build/stock-nav/replay.so" ./build/hellcasino
```

#### Reading names in spatial order

In [Openwater](https://github.com/arjaythedev/mmo-server-challenge/pull/13), the name rows follow the same grid order as the positions. Hell Casino now copies each joined player’s immutable INFO frame into its position in the sorted table. At 28,000 guests the indexer copies 672,000 bytes per tick. When a crowd crosses the edge of the survey, the worker can read those names together. Slot numbers still identify sessions. Only the scan uses the temporary row number.

I compared this with [c7af745](https://github.com/Spaceghost/mmo-server-challenge/commit/c7af7451fff556756e0765a99093b26dab9829cc), which indexed names by session slot. I ran both builds in both orders with varied name lengths. The 28,000-player trials used four workers and 1,510 measured ticks after 990 warmup ticks on seeds 321857849, 718494030, 627183023 and 390247388. The 5,500-player trials used three workers and 2,090 measured ticks after 1,210 warmup ticks on the first two seeds.

| Guests | Paired runs | Server CPU ms/tick | CPU p99 ms | CPU ms/tick in busiest second | Elapsed p99 ms |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 28,000 | 8 | 29.874 → 29.339 | 35.695 → 34.682 | 31.154 → 29.899 | 105.74 → 113.73 |
| 5,500 | 4 | 2.849 → 2.862 | 3.569 → 3.589 | 3.179 → 3.072 | 20.47 → 22.38 |

CPU in the 20 consecutive ticks carrying the most IPv4 bytes fell **4.0%** at 28,000 guests. Mean CPU fell 1.8% at 28,000 and grew 0.4% at 5,500. Elapsed p99 rose in both groups on the busy shared host. These in-memory measurements exclude client CPU and do not measure UDP delivery. Every pair matched on payload and datagram counts for every tick, total STATE records and USE results. No client missed a tick in the replay. The [visibility test](../../checks/visibility.c) checks every name byte for lengths 1–16 while players change rows, join and reuse slots.

#### Reusing the reliable window

Following [Openwater’s description of its reliable writer](https://github.com/arjaythedev/mmo-server-challenge/pull/13#issuecomment-8140362965), a passenger now keeps the numbered messages in one contiguous buffer. Each message already has its six-byte sequence and length header. A send or retry copies the framed bytes directly. A separate ring holds lengths and retry times for up to 128 messages. A partial acknowledgement advances the first live byte, even when a game action has already started another message. The next write compacts the live suffix only if it reaches the end of the allocation.

Storage starts at 192 bytes and grows on demand. A fully acknowledged, idle window releases any buffer bigger than two full messages (2,612 bytes). This limits the memory retained after a large group comes into view together. The sender still charges retries against the 24 KiB budget after five ticks. Out-of-order incoming commands keep their own storage.

The [differential test](../../checks/reliable-store.c) runs the generated sender, parser and packet writer against an independent ring of 1,300-byte arrays. It checks a completely full window, overflow, reordering of acknowledgements, compaction, every split across an open message and byte-for-byte retry contents. The address and undefined behaviour sanitizers passed 20,641 ticks, 67,917 message deliveries and 8,932 acknowledgements during open messages.

```sh
./build.sh
"${NELUA:-nelua}" --no-cache --release --cc=gcc --print-code server.nelua > build/reliable-server.c
gcc -std=gnu11 -I. -O1 -fwrapv -fno-strict-aliasing -ffp-contract=off \
  checks/reliable-store.c build/linux.o -pthread -lcrypto -lm -o build/reliable-store
./build/reliable-store
```

For the sanitizer run, use a compiler with the sanitizer runtimes installed and add `-g -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer` to the test compilation. The [UDP check](../../checks/reliable-window.py) exercises the same acknowledgement path through a live socket.

With 4,096 players, 32 observers and a reconnect for every 23rd player at tick 384, the previous writer and this one agreed on all 400 measured tick sizes, datagram counts, position digests, reliable digests and tip digests. Each run passed 111,487,651 visibility checks and delivered 280,331 numbered messages. To repeat it on Linux, use the same [stock navigation library](build_nav.py) for both servers. Run the following from this submission and set `SERVER` to the binary under test.

```sh
python3 -B research/scaling/build_nav.py
gcc -std=gnu11 -O3 -ffp-contract=off -Wall -Wextra -Werror -shared -fPIC \
  -DCROWD_STOCK_NAV -DCROWD_STATE_DIGEST research/scaling/replay.c \
  -L build/stock-nav '-Wl,-rpath,$ORIGIN' -lscorepath -ldl -lm -o build/stock-nav/compare.so
env PORT=29110 BIND_ADDRESS=127.0.0.1 HOTSPOT_SEED=148577804 REPLAY_CLOCK=1 \
  CROWD=4096 FANOUT_WORKERS=4 WARM_TICKS=480 SAMPLE_TICKS=400 AUDIT_VIEWERS=32 \
  CROWD_NAMES=1 RECONNECT_TICK=384 RECONNECT_STRIDE=23 CROWD_TICK_TRACE=build/reconnect.csv \
  CASINO_REFERENCE_MAP="$PWD/terrain.txt" LD_PRELOAD="$PWD/build/stock-nav/compare.so" \
  "${SERVER:-./build/hellcasino}"
```

#### Cost of the reliable window at 28,000

I ran two five-minute, fixed-load replays per binary on each of two routes from [Subota](https://github.com/arjaythedev/mmo-server-challenge/pull/18#issuecomment-8000132092) and [Openwater](https://github.com/arjaythedev/mmo-server-challenge/pull/13#issuecomment-8120216170). Both builds used the same terrain. The table compares the [previous writer](https://github.com/Spaceghost/mmo-server-challenge/commit/e6747a3963d69a585d242650b15981ff66535b9a) with [the reusable window](https://github.com/Spaceghost/mmo-server-challenge/commit/b4c651164a51a8452da5784ee4e7e391929966f2) in run order. CPU excludes the replay's input generation and packet decoding. The busy column is the average CPU per tick across the 20 consecutive ticks with the most IPv4 bytes.

| Hotspot seed | Build | CPU ms/tick | Busy ms/tick | Wall time p95 / p99 ms | Ticks over 50 ms | Peak RSS MiB |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 718494030 | `e6747a3` | 30.065 | 31.436 | 80.02 / 121.17 | 1,529 | 99.51 |
| 718494030 | `b4c6511` | 28.571 | 30.764 | 76.42 / 111.74 | 1,178 | 119.25 |
| 718494030 | `b4c6511` | 28.477 | 31.244 | 73.80 / 102.48 | 1,314 | 117.71 |
| 718494030 | `e6747a3` | 29.875 | 32.086 | 76.66 / 108.39 | 1,565 | 99.16 |
| 321857849 | `b4c6511` | 28.739 | 32.651 | 91.60 / 133.39 | 2,198 | 124.55 |
| 321857849 | `e6747a3` | 29.725 | 34.281 | 77.23 / 112.47 | 1,398 | 98.06 |
| 321857849 | `e6747a3` | 29.820 | 34.038 | 78.97 / 116.31 | 1,502 | 97.35 |
| 321857849 | `b4c6511` | 28.321 | 32.600 | 77.60 / 118.27 | 1,337 | 124.65 |

Mean server CPU fell 4.5% from 29.871 to 28.527 ms/tick. Mean peak resident memory for the whole process grew from 98.52 to 121.54 MiB. The four CPUs were shared with other work including a low-priority Retina bake. Mean wall p99 rose from 114.59 to 116.47 ms. These in-memory runs show a CPU saving at a memory cost. They give no evidence of better live jitter.

For each seed, all four runs matched on payload bytes and datagram count for every tick. Each run delivered 168,000,000 TICK_END frames with zero gaps, incomplete snapshots or decode errors.

| Seed | Position records | Payload bytes | Datagrams | Peak IPv4 at 20 Hz |
| --- | ---: | ---: | ---: | ---: |
| 718494030 | 63,693,672,461 | 858,065,543,319 | 737,482,282 | 34.141 Gbit/s |
| 321857849 | 61,209,459,134 | 824,621,370,485 | 713,357,311 | 32.054 Gbit/s |

Use the same replay library for both executables. Change `tag`, `HOTSPOT_SEED` and `SERVER` for each run. Compare the first three columns of the CSV files for the same seed.

```sh
python3 -B research/scaling/build_nav.py
tag=window-a-718494030-b4c6511
env PORT=28332 BIND_ADDRESS=127.0.0.1 HOTSPOT_SEED=718494030 REPLAY_CLOCK=1 \
  CROWD=28000 CROWD_NAMES=1 CHASE_PERCENT=40 FANOUT_WORKERS=4 \
  WARM_TICKS=2400 SAMPLE_TICKS=6000 CROWD_TICK_TRACE="build/$tag.csv" \
  CASINO_REFERENCE_MAP="$PWD/terrain.txt" LD_PRELOAD="$PWD/build/stock-nav/replay.so" \
  "${SERVER:-./build/hellcasino}" >"build/$tag.json"
```

#### CPU cost on the busiest second at 28,000

I compared [the adaptive strip direction](#packing-along-the-crowd) in [b51ada9](https://github.com/Spaceghost/mmo-server-challenge/commit/b51ada9182a3fafaa641b18c4894bee9f8d6d6f5) with the fixed direction in `3771c8e`. The cost of choosing an axis is paid on every tick, while most of the savings come from copying long columns of riders on the way to a cashier.

I used the fixed-load command above on four seeds, once per build in each order, for sixteen five-minute runs. CPU excludes the input and decode callbacks. Each number averages two runs. Busy is the mean CPU time in the 20 consecutive ticks with the most IPv4 bytes in that run.

| Seed | CPU ms/tick | CPU p99 ms | Busy ms/tick | Peak IPv4 Gbit/s |
| --- | ---: | ---: | ---: | ---: |
| 321857849 | 28.591 → 28.939 | 35.025 → 34.514 | 32.901 → 30.396 | 32.054 |
| 390247388 | 29.827 → 29.967 | 37.794 → 36.541 | 35.927 → 31.099 | 35.137 |
| 627183023 | 29.085 → 29.059 | 35.010 → 34.660 | 31.931 → 31.478 | 35.175 |
| 718494030 | 28.683 → 28.754 | 34.669 → 34.523 | 30.344 → 30.686 | 34.141 |

Busy CPU fell **5.7%** on average (32.776 → 30.915 ms), with a regression on the fourth route. CPU p99 fell on all four. Whole-run CPU grew 0.5% (29.046 → 29.180 ms). Wall p99 averaged 132.93 → 135.51 ms on four cores shared with the light bake. This comparison measures the cost of preparing updates in memory. It gives no live capacity score.

Each run accounted for all 168 million TICK_ENDs with zero gaps, incomplete snapshots or decode errors. Each pair matched on position and USE result counts. Packing INFO frames in a different order changed the payload by at most 45,935 bytes and the datagram count by at most 1,096 over five minutes. All four traffic peaks match to three decimals. A separate 4,096-player reconnect test against the exact radius calculation checked 111,487,651 directed pairs. See [the visibility test](../../checks/visibility.c) for the smaller deterministic case that exercises both orientations.

#### Five minutes with names of all lengths

I repeated the fixed-load test above with the [original entry](https://github.com/Spaceghost/mmo-server-challenge/commit/f71818acbacae0d2a418f5d96a9b2f5d9d22c208) and [452b788](https://github.com/Spaceghost/mmo-server-challenge/commit/452b78880f292dbd8fafd553f9d085accf09db42). These runs include both the map and server changes. Use each revision’s own terrain, the same replay library and the command above with `WARM_TICKS=2400 SAMPLE_TICKS=6000`. The two seeds come from [#18](https://github.com/arjaythedev/mmo-server-challenge/pull/18#issuecomment-8000132092) and [#20](https://github.com/arjaythedev/mmo-server-challenge/pull/20#issuecomment-8127918330). The rows follow execution order.

| Seed | Build | Server CPU ms/tick | CPU ms/tick in busiest second | Wall time p95 / p99 ms | Ticks over 50 ms | Peak IPv4 Gbit/s |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 718494030 | 452b788 | 29.294 | 34.796 | 23.24 / 30.06 | 8 | 34.141 |
| 718494030 | f71818a | 45.658 | 52.122 | 31.32 / 39.68 | 11 | 33.161 |
| 627183023 | f71818a | 45.495 | 54.881 | 32.02 / 40.68 | 16 | 40.122 |
| 627183023 | 452b788 | 29.255 | 34.956 | 22.83 / 30.85 | 9 | 35.175 |

Server CPU averaged 35.8% less over the two seeds and 34.8% less in the busiest seconds. CPU excludes the input and decode callbacks. Each peak spans 20 consecutive ticks. The traffic peak **rose 3.0%** on the first route and **fell 12.3%** on the second. Each run produced all 168 million tick markers with zero gaps, incomplete snapshots or decode errors. The shared host was quieter here than during the earlier runs. This in-memory test omits UDP delivery, and the wall times measure work per tick on an accelerated clock. Only a live hold measures the jitter that players see.

#### Openwater’s route at three populations

[Openwater’s official run](https://github.com/arjaythedev/mmo-server-challenge/pull/13#issuecomment-8120216170) reached 28,000 in the climb and held 26,000. I used its seed with Hell Casino’s own terrain and server. To reproduce the [four local traces](openwater.json.gz), use the [gradual admission command](#gradual-admission) with `HOTSPOT_SEED=321857849 CROWD_NAMES=1` and the indicated `CROWD`. Leave `WARM_TICKS` unset. Each extra thousand advances the start of the measured five minutes by another 1,200 ticks, so the three holds cover different parts of the route.

| Players | Build | Server CPU ms/tick | Work p99 ms | Mean / peak IPv4 Gbit/s | Maximum queue ms | Ticks queued over 50 ms | Payload B/player/s, climb + hold / hold only |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 28,000 | f71818a | 49.39 | 44.62 | 25.18 / 41.53 | 57.84 | 16 | 80,058 / 109,811 |
| 28,000 | 452b788 | 32.57 | 33.93 | 24.85 / 42.70 | 172.00 | 68 | 77,854 / 108,360 |
| 27,000 | 452b788 | 30.64 | 32.41 | 23.20 / 39.79 | 1.04 | 0 | 75,343 / 104,927 |
| 26,000 | 452b788 | 28.44 | 28.38 | 21.08 / 34.50 | 0.00 | 0 | 72,279 / 98,950 |

At 28,000 the new binary used **34.1% less CPU**, but its busiest second sent **2.8% more bytes**. The model drains a constant 40 Gbit/s and samples the remaining queue after each 50 ms slot. In that model, the longer burst could delay even an on-time server by more than three ticks. The climb also dilutes the per-player average. At 27,000 the five-minute stretch alone exceeds 100,000 B/player/s even though the whole run averages 75,343.

All four in-memory replays delivered every tick marker with zero gaps, incomplete snapshots or decode errors. Every chaser arrived at all five checks per run. [The archive test](../../checks/traffic.py) recomputes the peaks, queue lengths, per-player rates and timings. A live referee on the target host is still needed to measure delivery jitter and score the entry.

### Compiler comparison

[PR #26](https://github.com/arjaythedev/mmo-server-challenge/pull/26) trains GCC on a crowd before the release build. For comparison, I trained the same generated C code with `-fprofile-generate -fprofile-update=single` using a single worker and the in-memory driver (4,608 players, 80% chasing, 1,196 ticks), then rebuilt with `-fprofile-use -fprofile-partial-training`. For the table, the fixed-waypoint driver used 40% chasing, seed 213208811, 1,050 warmup ticks and 180 measured ticks. Each row gives the two runs in ms of process CPU per tick after deducting the driver's decode CPU. The order was A, B, C, C, B, A.

| GCC options for the server | 16,500 players | 28,000 players |
| --- | ---: | ---: |
| A · Nelua release defaults (`-O2`) | 15.043 / 15.581 | 34.879 / 34.961 |
| B · `-O3` with training | 14.866 / 14.793 | 34.016 / 33.384 |
| C · `-O3` | 14.870 / 14.866 | 34.126 / 33.187 |

At 28,000, all six delivered 1,508,370,102 STATE records. Plain `-O3` used 3.6% less CPU than the default and matched the trained build within 0.2%. The release uses `-O3` without a training stage. Both keep FP contraction off to preserve the scorer's distance and movement arithmetic.

### Sharing position rows across ticks

When a separate sender is still draining one tick, the simulation can already be building the next. Each sender drains its queue in order. At the start of a tick the simulation records each queue’s tail and rotates to the next of four position tables. Before writing that table again it checks the completed count under the queue lock. If a send is still outstanding it waits for that sender. This lets the simulation reuse the same 105-player rows for many viewers without a lock per packet. Inline sends still use a single table. The extra three tables together reserve 2,555,913 bytes.

The [stalled sender test](../../checks/async-rows.c) holds each sender at its first send until four tables are in use. It then checks the header and every borrowed byte of 3,200 blocks. The [delivery check](../../checks/senders.py) uses 2,816 bunched players, transient errors, a run rejecting scatter/gather GSO and nine audited viewers. It compares packet counts per tick, decoded positions, reliable events and tips. Packet order can move a tip from a patch to a STATE record. Padding can also differ after a GSO fallback. The check compares exact byte counts for each repeated layout.

```sh
./build.sh
python3 -B research/scaling/build_nav.py
python3 -B checks/senders.py --measure
```

Omit `--measure` for just the dense check. The larger replay uses 30,000 players, the referee’s navigation code, hotspot seed 718494030, 2,400 warmup ticks and 1,200 measured ticks. These timings came from an unpaced in-memory replay on a shared i7-9700K with four available cores. The [replay wrapper](drain.c) waits for the last sender before generating the next input. Real UDP play has no such barrier. CPU excludes replay input and decode work. Wall time includes them.

| Order | Workers | Separate senders | Position rows | CPU ms/tick | Wall p99 ms | Ticks over 50 ms |
| --- | ---: | ---: | --- | ---: | ---: | ---: |
| A | 2 | 2 | Copied | 37.325 | 36.788 | 0 |
| B | 2 | 2 | Shared | 31.958 | 39.589 | 2 |
| B | 2 | 2 | Shared | 31.782 | 42.042 | 2 |
| A | 2 | 2 | Copied | 37.908 | 45.737 | 7 |
| Inline | 4 | 0 | Shared | 29.912 | 36.124 | 5 |
| Inline before change | 4 | 0 | Shared | 29.618 | 31.174 | 0 |

Sharing reduced mean CPU for separate senders by 15.3%. Each of the six runs delivered 36,000,000 tick endings, 14,159,571,908 STATE records and 299,088 use results without gaps or decode errors. Inline sends remain the default because they used the least CPU here. Tail times varied even on repeats. The table does not measure a hold score or kernel send cost.

A separate loopback run used the unmodified referee in `--mode check --count 3000 --secs 120` with three bot threads, bot seed 713921 and the same hotspot seed. The live server used `FANOUT_WORKERS=2 FANOUT_SENDERS=2 FANOUT_RECEIVERS=0 FANOUT_TX_QUEUES=0` on the [five-walk map](quays.md). All checks passed with 2,999 of the requested 3,000 connected, p95/p99 jitter 16/21 ms, input 55/63 ms, 4,702,244 visibility checks, 7,204,499 exact moves and 50,829 USE results. The referee reported zero missed ticks or drops.

### Controls

| Variable | Default | Effect |
| --- | --- | --- |
| `FANOUT_WORKERS` | Affinity count, up to 16 | Includes the simulation thread during fanout |
| `FANOUT_RECEIVERS` | 2 with at least four CPUs, otherwise 0 | Start at 2,048 connections. Zero drains sockets on the worker pool |
| `FANOUT_ADVANCE_US` | 0 | With inline receive, collect into the next inbox this many microseconds before the tick. Maximum 40,000 |
| `FANOUT_SENDERS` | 0 | Positive values start separate senders at 512 connections |
| `FANOUT_GATHER` | 1 | Share position rows with either send mode. Set to 0 for a packed baseline |

The replay driver disables background receive, background transmit and early reads so it can advance all clients in lockstep. An extra sleep for the early read would advance the replay twice in one tick. `checks/udp-input.c` exercises the real socket handoff. The visibility audit also accepts `REJECT_GSO=1` for all segmented messages or `REJECT_GSO=2` for segmented scatter/gather messages and `TRANSIENT_ERRORS=1` to exercise send retries.

The server writes a `capacity` line to stderr every ten seconds while occupied. Alongside the interface and ENA measurements, four interval counts help diagnose the socket path. `rx_budget_hits` counts inboxes that reached the 4,096-datagram limit, including invalid input. `tx_retries` counts extra attempts after EAGAIN or ENOBUFS. `tx_unsent` counts individual datagrams the kernel did not accept, even in a partially sent batch. `gso_fallbacks` counts segmented messages retried as separate datagrams. A fallback can succeed without any loss. The [output test](../../checks/udp-output.c) exercises partial sends, transient pressure, persistent failures and GSO rejection with shared rows.

### Experimental late-tick comparison

The default is `TICK_END_SKIP=0`. For a local A/B test, start the server with `TICK_END_SKIP=1 ./run.sh`, run the referee, then restart with `TICK_END_SKIP=0 ./run.sh` and repeat with the same seeds, terrain, CPU allocation and referee arguments.

When enabled, a tick starting at least 50 ms late can omit its outbound snapshots, including STATE and TICK_END. The following tick always sends. Movement, actions and visibility history still advance, and reliable events remain queued. The server prints each skipped tick. Count the resulting gaps in the referee report. The [core rules](../../../../docs/CORE.md) require TICK_END every tick, so keep any skip-on results separate from challenge scores.

### Earlier measurements

On December 13, `dd6158f` held **21,500** for five minutes at 18 ms p95 and 25 ms p99. Its 22,000 ramp step passed at 22 ms p99. The official driver then tested the best ramp step of 22,500 for five minutes, saw 156 ms p99 against the 100 ms limit, and lowered the hold by 1,000. There was no 22,000 hold in that run. The seed changed between runs. Both the 22,500 and 21,500 holds had 100% measured visibility and zero drops. [December 13 benchmark](https://github.com/arjaythedev/mmo-server-challenge/pull/3#issuecomment-7681819605) · [December 12 benchmark](https://github.com/arjaythedev/mmo-server-challenge/pull/3#issuecomment-7659888467)

The 22,500 hold’s server log counted 414,104 outbound ENA allowance events in two consecutive ten-second windows. In the second window the NIC sample peaked at 27.611 Gbit/s, the tick start ran up to 185.21 ms late, and the last flush finished up to 236.09 ms after its deadline origin. PPS allowance events stayed at zero. The passing 21,500 hold also recorded 122,388 outbound allowance events. These interval maxima show bandwidth shaping and late server work in the same window. They cannot apportion the client-side p99 between them. [AWS run and benchmark artifact](https://github.com/arjaythedev/mmo-server-challenge/actions/runs/49164411108)

A fixed-load replay compared the December 12 winner, the December 13 scored server and the parlor build. Each ran 22,000 in-process clients with the December 13 hotspot seed, 40% pursuit, 2,200 warmup ticks and 200 measured ticks. All three emitted **1,084,137,386 STATE rows** and **13,896,644 datagrams**, totaling **15,033,288,061 IPv4 bytes**. The byte and datagram counts matched on every measured tick. This checks wire demand for identical movement. A five-minute AWS hold measures qualification.

On `979cfe7` the official AWS five-minute hold passed **22,000 players** at 17 ms p95 and 23 ms p99 tick jitter, with 100% measured visibility and zero drops. The 23,000-player ramp step passed. The five-minute hold there recorded 120 ms p99 and failed. [Official result](https://github.com/arjaythedev/mmo-server-challenge/pull/3#issuecomment-7614875573)

The previous official five-minute benchmark held **20,500 players** on `13822c0` with 45 ms p95 tick jitter, 99 ms p99, 99.9984% visibility and zero dropped connections. This was the first published challenge hold over 20,000. Ghost Town’s best published hold was 18,000 on `1adb7e4`. Hell Casino also passed 21,500 during the ramp. Its five-minute hold there failed the jitter thresholds, reaching 891 ms p95 and 1,440 ms p99. The EC2 server registered outbound bandwidth and packet-rate allowance exceedances over the full run. [Official Hell Casino result](https://github.com/arjaythedev/mmo-server-challenge/pull/3#issuecomment-7577537204) · [AWS run](https://github.com/arjaythedev/mmo-server-challenge/actions/runs/48477631454) · [Official Ghost Town result](https://github.com/arjaythedev/mmo-server-challenge/pull/6#issuecomment-7564494583)

DOORBUSTER subsequently held 20,000 at 27 ms p95 and 34 ms p99. Its 21,000 hold reached 136 ms p99. Its terrain and seed differ from Hell Casino’s. [DOORBUSTER’s official result](https://github.com/arjaythedev/mmo-server-challenge/pull/8#issuecomment-7604106733)

## What qualified at 20 Hz

At 22,000 the referee counted 132,041,900 delivered player ticks over the nominal 300 seconds, **20.006 per target player per second**, with zero missed ticks. The final 30 ten-second server samples at full load averaged **20.002 Hz**. The referee checks expected tick-slot coverage, misses, drops and arrival jitter. The sampled server-clock Hz is a separate diagnostic. [AWS logs and hold JSON](https://github.com/arjaythedev/mmo-server-challenge/actions/runs/48734340191) · [Referee qualification](https://github.com/arjaythedev/mmo-server-challenge/blob/6df619e9f5155a57cbf3c3f9f25cf39c335bbe8f/crates/bot/src/main.rs#L157-L196)

The 22,000-player window received 552,420,308,171 UDP payload bytes across 493,542,741 datagrams. Adding 28 IPv4/UDP header bytes per datagram gives **15.10 Gbit/s** over 300 seconds. The same calculation at 23,000 gives **16.96 Gbit/s**. The instance provides 12.5 Gbit/s baseline and up to 40 Gbit/s in burst. The required 13-byte rows scale with the number of visible player pairs, so the ceiling varies with the crowd. [AWS run](https://github.com/arjaythedev/mmo-server-challenge/actions/runs/48734340191) · [EC2 network specifications](https://docs.aws.amazon.com/ec2/latest/instancetypes/co.html) · [Visibility and wire census](jitter.md)

Hell Casino’s cashier exchanges change where the crowd travels between hotspot jumps. The local stock holds, the 22,500-player replay with the referee’s walking planner, and commands for both workloads are recorded separately. [Cashier exchanges and measured traffic](cashiers.md)

## Port load at 22,500 players

The server gives successive arrivals on each UDP port different turns for their 150-unit surveys. Each guest gets a full survey on arrival, exact positions within 50 units every tick, and a wider survey every fourth tick. On glibc x86-64 with GCC 11 or later, GCC selects a port worker for the available CPU at startup. The x86-64-v3 version can inline bit counts and vector operations through the visibility and packing loops. [Core visibility rules](https://github.com/arjaythedev/mmo-server-challenge/blob/6df619e9f5155a57cbf3c3f9f25cf39c335bbe8f/docs/CORE.md#what-every-player-sees)

Four i7-9700K cores ran the server and deterministic clients in one process, with 40% pursuing the hotspot. After 2,400 warmup ticks, both builds delivered all 135,000,000 player ticks across 6,000 measured ticks. The simulation clock ran faster than wall time and the clients decoded the datagrams in memory. Changing a guest's survey turn changes which exact far positions are due on any given tick.

| Five minutes of game time, hotspot seed 594494449 | Previous PR head `119ad02` | Per-port turns and CPU dispatch |
| --- | ---: | ---: |
| Process CPU per tick, including clients | 35.717 ms | 33.820 ms |
| Elapsed work per tick, p95 / p99 | 18.59 / 23.88 ms | 16.95 / 19.89 ms |
| Most IPv4 bytes on one server port in one tick | 6,551,677 | 5,653,801 |
| Mean / peak rolling second of IPv4 traffic at 20 Hz | 12.454 / 12.633 Gbit/s | 12.454 / 12.632 Gbit/s |
| Exact position records | 33,647,323,163 | 33,647,334,276 |

Across a second hotspot seed, 287573953, the busiest port fell from 6,469,073 to 5,648,356 bytes in a 600-tick window. The figures count the 16 server sockets. ENA assigns hardware queues separately.

At 20 Hz, a 12.5 Gbit/s link can carry 78,125,000 bytes per tick across all ports. The release's biggest tick needed 81,410,625 IPv4 bytes. An ideal link serving exactly the baseline rate, starting empty, would accumulate up to 396.14 MB after a tick, equivalent to 253.5 ms of service. This calculation includes 28 bytes per UDP datagram for IPv4 and UDP headers. The official 21,500-player hold averaged 16.67 Gbit/s with the referee's movement. AWS rates the instance for up to 40 Gbit/s while burst capacity is available. [Official AWS run](https://github.com/arjaythedev/mmo-server-challenge/actions/runs/48477631454) · [EC2 instance specifications](https://docs.aws.amazon.com/ec2/latest/instancetypes/co.html) · [EC2 bandwidth and credits](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-instance-network-bandwidth.html#available-instance-bandwidth)

In a matched 160-tick Linux loopback test, two cores ran the server and protocol validation and two drained the sockets. All 3,600,000 player ticks arrived on both builds. CPU per tick changed from 146.06 to 144.23 ms and UDP payload throughput from 4.25 to 4.27 Gbit/s. Both runs hit the receiver jitter histogram's 2,001 ms cap. [Jitter measurement method](jitter.md)

The stock referee's separate five-minute **local hold failed at 22,500**. The two-core server and two-core generator used hotspot seed 594494449, bot seed 971101, and 4,500-player warmup steps six seconds apart. The referee recorded 41,448,874 delivered player ticks, about **6.14 per target player per second**, with 69.26% of expected tick slots missed. Sampled visibility was 100%, dropped connections were zero, and p95 and p99 jitter both reached 2,001 ms. The official AWS score stands at 20,500.

At 200 players, the stock referee passed every core check over 120 seconds with 1 ms p95 and 2 ms p99 jitter. An independent oracle checked 98,990,420 directed player pairs through session reuse and forced UDP segmentation fallback. It found zero visibility or ordering errors. With the same per-port turns, the portable and CPU-dispatched builds produced identical digests for 147,407,105 position rows, 15,351 reliable chunks and 3,594 private tip deliveries.

To reproduce the five-minute simulation, build the replay library as described below and run from the submission directory.

```sh
BIND_ADDRESS=127.0.0.1 PORT=28480 REPLAY_CLOCK=1 HOTSPOT_SEED=594494449 \
  CROWD=22500 CHASE_PERCENT=40 WARM_TICKS=2400 SAMPLE_TICKS=6000 \
  LD_PRELOAD="$PWD/build/scaling/replay.so" taskset -c 0-3 ./build/hellcasino
```

## What fits in the eight flag bits

Hell Casino’s public STATE rows carry the full ID, both exact coordinates and a zero public flag byte. The required TICK_END already has a private self flag byte. A coin tip involves its recipient and one other identity. The current tick and the recipient’s session ID are already known at both ends. The same encoder runs for everyone. [Fixed core frames](https://github.com/arjaythedev/mmo-server-challenge/blob/6df619e9f5155a57cbf3c3f9f25cf39c335bbe8f/docs/PROTOCOL.md#server--client-core)

| Low seven bits | How the client obtains the other identity |
| --- | --- |
| 0 | No tip |
| 1–103 | Count back this many rows from the end of the STATE immediately preceding TICK_END in the same UDP datagram |
| 104–111 | XOR the recipient’s session ID with 1–8 |
| 112–126 | Outgoing tip to the indexed member of the shared staff roster |
| 127 | XOR the recipient’s session ID with a one- to four-byte little-endian patch in the immediately preceding 0xA5 frame |

For compact tips with a nonzero low code, the high bit marks an incoming passenger tip. The separate value 0x80 advertises an accessible cashier platform on a tick with no compact tip. A row reference, small ID patch or staff reference adds zero bytes. The longer patch uses four to seven bytes including framing. The former effect used 15 bytes per recipient. Only the two passengers receive the effect. A staff tip goes to the giver. The stock bridge can release a partial tick, so a reference and all the data it needs travel in the same datagram. An old cached game client needs refreshed assets to display these effects. The new client also decodes the old server’s 12-byte payload. [Bridge release behavior](https://github.com/arjaythedev/mmo-server-challenge/blob/6df619e9f5155a57cbf3c3f9f25cf39c335bbe8f/crates/common/src/udp.rs#L340) · [Flag decoder checks](../../checks/tip-flags.mjs)

### Memory, send calls and wire bytes at fixed load

The control is the previous PR head, `03ff4f3`. Each pair used the same core wire format, fixed clock, seed `594494449`, 40% hotspot pursuit and 2,400 warmup ticks on the same i7-9700K. Two runs of each build contribute to each mean. The in-process comparison used four cores. The real UDP comparison used two cores for the server and protocol decoder, and two for independent socket receivers. Peak RSS includes the in-process clients.

| Workload and measurement | Previous head | This build |
| --- | ---: | ---: |
| 22,500 players, 600 ticks, peak RSS | 88.85 MiB | 50.79 MiB |
| Same run, process CPU per tick | 36.01 ms | 36.43 ms |
| Same run, p95 elapsed tick work | 16.78 ms | 20.36 ms |
| 21,500 players, 160 ticks over real UDP, peak RSS | 81.18 MiB | 46.73 MiB |
| Same run, process CPU per tick | 138.77 ms | 138.52 ms |
| Same run, calls to kernel `sendmmsg` | 124,815 | 67,775 |
| Same run, UDP payload bytes at the receivers | 11,086,888,288 | 11,085,775,066 |

At 22,500 both versions delivered all 13.5 million player ticks and 3,379,718,006 position records. At 21,500 they delivered all 3.44 million player ticks and 818,031,055 position records. The required rows accounted for 95.92% of the control’s UDP bytes. The flag codec and resulting packet packing saved 1,113,222 bytes, or 0.0100% of all UDP payload. Kernel CPU still dominates the real UDP replay. The four-core replay traded 0.42 CPU-ms/tick for 38.06 MiB of resident memory.

This earlier version used 128-byte buffers for short reliable replies. The current server [reuses the reliable window](#reusing-the-reliable-window). The earlier staging buffer grew to 1,300 bytes before committing a large message as one numbered chunk. The port reused each size separately after acknowledgement. For snapshot storage, the server reserves at most one segment per pending reliable chunk, one per 105 STATE rows rounded up, and one for the tick end and optional tip. This halves the fixed transmit arena while preserving room for a single 255-segment snapshot.

Ghost Town builds directly into UDP segmentation buffers and flushes a 64-entry batch at 58 entries or 256 KiB. DOORBUSTER estimates a viewer’s snapshot size, uses 64-entry send batches and refreshes its viewer order every 16 ticks. Hell Casino adopted bounded reservations and 64-entry batches. On our identical 21,500-player stream, changing only the batch size from 32 to 64 reduced kernel calls from 125,928 to 67,775. Adding 96 or 160 KiB block limits to the 32-entry version raised calls to 186,974 or 140,507. Refreshing viewer order every 16 ticks gave mixed CPU results at 22,500, so this build retains the per-tick spatial order. [Ghost Town fanout](https://github.com/0xlorenz/mmo-server-challenge/blob/62f95de200afe512f8bc118b8d4375183c0cf263/submissions/ghost-town-0xlorenz/src/fanout.valk) · [DOORBUSTER UDP reservations](https://github.com/miniminh/mmo-server-challenge/blob/effe7f350b3c1dde28bbd970a9ea89cf2fa60f58/submissions/doorbuster-miniminh/src/udp.rs#L1317) · [DOORBUSTER viewer ordering](https://github.com/miniminh/mmo-server-challenge/blob/effe7f350b3c1dde28bbd970a9ea89cf2fa60f58/submissions/doorbuster-miniminh/src/game.rs#L1000)

A separate decode pass compared every position, all 840,570 delivered reliable chunks and all 55,780 directed tip deliveries at 21,500 players. The position, reliable and tip hashes matched the previous head. Of the tips, 27,338 cost zero extra bytes and 28,442 carried an ID patch. The reconnect test replaced 128 of 256 sessions and forced UDP segmentation fallback. Its independent visibility oracle passed all 98,867,108 pair checks, including under AddressSanitizer and UndefinedBehaviorSanitizer.

The stock referee passed all core checks with 200 players over 120 seconds at 1 ms p95 and 2 ms p99 jitter. The two-browser bridge test passed two-way tips, private chat and seated protection. With two asynchronous senders and two fanout workers, 5,000 real loopback clients averaged 19.993 Hz for 30 seconds with zero gaps, incomplete ticks or decoding errors.

The browser now updates a guest’s existing position object in place. In four paired V8 trials of the actual STATE handler, 4,944,000 records for 1,200 guests took a median **264.93 CPU-ms before and 105.33 after**, a 2.52× handler speedup. Both handlers produced identical final guest maps. The test excludes rendering, network delivery and the server. To reproduce it from the submission directory, save the previous browser source and run the fixture. [Browser benchmark](browser_state.mjs)

```sh
git show 03ff4f3:submissions/hell-casino-spaceghost/web/lobby.js > build/previous-lobby.js
node research/scaling/browser_state.mjs build/previous-lobby.js
```

## Working above the 20,500-player score

The official 20,500-player hold received 14.82 Gbit/s of UDP payload and 1.64 million datagrams per second. At 21,500 those figures rose to 16.27 Gbit/s and 1.78 million datagrams per second, or approximately 16.67 Gbit/s including 28 bytes of IPv4 and UDP headers per datagram. Both holds were valid load-generator windows and recorded zero clients stalling for a second. The 21,500 hold exceeded the jitter thresholds. The ENA counters cover the entire run, including the ramp. AWS lists 12.5 Gbit/s baseline and up to 40 Gbit/s burst for this instance. Bursting uses network I/O credits and shared capacity. [Official result](https://github.com/arjaythedev/mmo-server-challenge/pull/3#issuecomment-7577537204) · [Run and artifacts](https://github.com/arjaythedev/mmo-server-challenge/actions/runs/48477631454) · [Instance specifications](https://docs.aws.amazon.com/ec2/latest/instancetypes/co.html) · [AWS bandwidth and credits](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-instance-network-bandwidth.html#available-instance-bandwidth)

### What travels on the wire

At a fixed 21,500 players, the previous head sent 3,071,202,924 position records in 600 measured ticks. Those records alone accounted for 39.93 GB of the 41.71 GB UDP payload, or 95.7%. Each visible subject costs 13 bytes for its identity, exact x/y coordinates and flags. IDs and coordinates must reach each viewer at the required near and far update rates. The stock client has no opcode for a shared block reference or coordinate delta. The server can share row storage and use masks and offsets internally. [Challenge visibility rules](https://github.com/arjaythedev/mmo-server-challenge/blob/6df619e9f5155a57cbf3c3f9f25cf39c335bbe8f/README.md) · [STATE frame](https://github.com/arjaythedev/mmo-server-challenge/blob/6df619e9f5155a57cbf3c3f9f25cf39c335bbe8f/docs/PROTOCOL.md#server--client)

The server encodes an authoritative row once per subject per tick. A worker copies contiguous visible runs and compacts the selected rows at the edges of a circle. On the newer submission workers retain selections as offsets or masks and copy the chosen rows straight into the final STATE frames. A position-only datagram fills 1,395 bytes with 105 records. When the reliable prefix fits, Linux uses that stride for UDP segmentation. Longer reliable prefixes use the 1,400-byte stride. A private tip fits the selected stride for its recipient. Each destination keeps its own tick, sequence numbers and delivery order.

### Fixed-workload results and game headroom

| Workload on the local i7-9700K | Previous head `c3077ac` | Release `08261d3` |
| --- | ---: | ---: |
| 22,500 players, 6,000 ticks, in-process CPU per tick | 38.58 ms | 35.91 ms |
| Same replay, elapsed tick work p99 | 27.25 ms | 21.97 ms |
| Same replay, peak resident memory including the clients | 118.6 MiB | 91.4 MiB |
| 21,500 players, 600 ticks, real UDP and validation, CPU per tick | 140.71 ms | 138.46 ms |
| Same UDP workload, payload received | 41.711 GB | 41.611 GB |
| 22,500 players, 75% hotspot pursuit, real UDP CPU per tick | 209.26 ms | 202.27 ms |
| Same dense UDP workload, peak resident memory including the client fixture | 117.8 MiB | 84.9 MiB |
| Same dense UDP workload, received payload per wall-clock second | 11.45 Gbit/s | 11.60 Gbit/s |

At 22,500, the full simulation delivered all **135,000,000 player ticks** and **33,647,323,163 position records** on both builds. In a separate comparison, both produced identical hashes of 818,031,055 records including recipient, tick, subject, exact coordinate bits and flags.

The matched real-UDP comparison used two cores for the server and two for the receivers. Each receiver pair accounted for every byte. The table averages two current-head UDP runs at 21,500. Their p99 elapsed tick work was 272.46 and 188.03 ms against 165.20 ms previously. Every measured tick in these socket runs exceeded 50 ms. The 17,000-player build used 178.07 CPU-ms/tick over that same UDP workload, giving 1.29× the delivered player ticks per CPU-second on this revision.

At 75% hotspot pursuit, the earlier 17,000-player build used 197.65 CPU-ms/tick in process and this revision used 71.13, a 2.78× gain on the same 11,582,631,219 records. Against the previous PR head, CPU fell from 77.33 to 71.13 ms. Dense in-process p99 elapsed work rose from 38.23 to 46.22 ms and 4 ticks exceeded 50 ms. The dense workload would require 42.34 Gbit/s including IPv4/UDP at its busiest nominal 20 Hz second. The last table row measures actual loopback delivery. [Per-run measurements and receiver receipts](results.json)

In a separate five-minute wall-clock run, 22,500 UDP clients stayed connected and received 4,442,903,070 positions at 6.55 Hz. The drivers observed 0 tick gaps, 0 partial ticks and 0 protocol errors. The server and receiver sockets recorded 0 drops. The server alone reached 75.9 MiB peak RSS. In its last minute, the server used 157.74 CPU-ms per tick, including an estimated 110.34 inside `sendmmsg`. The challenge requires 20 Hz. The official score remains the independently refereed 20,500-player hold.

At 21,500, doubling delivered work per CPU-second from the previous build would require 70.36 CPU-ms for the entire tick. The measured sending system calls alone consumed an estimated 101.18 CPU-ms per tick on this Linux loopback workload. At the same crowd and update cadence, removing every byte outside the exact position records could save at most 4.3% of the previous UDP payload. Both measurements include the same player movement and visibility requirements.

The reliable lanes now start with eight outgoing slots. They can grow through 16, 32 and 64 while preserving every unacknowledged sequence. Staging hands the filled chunk directly to the resend queue. A session allocates its receive-reordering table on the first out-of-order message. This reduces fixed session storage from **2,192 to 216 bytes per slot**, and the executable's zero-initialized data from 236.3 to 117.8 MiB. The measured replay recovered 27.3 MiB of peak resident memory.

The Linux executable occupies 80.8 KiB on disk. The bridge serves the 8.89 MiB of browser assets separately. World updates and casino actions run in memory. In 30 seconds of the dense real-UDP test, Linux charged the server 0 bytes of block reads and 4,096 bytes of block writes, including writes to its diagnostic log.

A scatter/gather experiment described shared position runs as offsets into immutable world rows. At 32- and 64-row minimums, 14.4% and 32.9% of the UDP bytes came from borrowed slices. The experiment copied groups with more than 16 slices into contiguous memory. It sent exactly the same 24.257 GB as an owned copy. The copy used 140.76 CPU-ms/tick and the 32/64-row scatter variants used 142.90/143.35. Sampled time inside the kernel send call was 101.10, 102.40 and 103.64 CPU-ms/tick respectively. Release `08261d3` used the contiguous gather. It took 141.23 CPU-ms/tick with the same reassembly in the driver. [Scatter experiment](results.json)

A smaller transmit buffer used the known row and reliable-message counts to reserve space for each viewer. It reduced the number of batch sends at 21,500 by 2.3%, and changed full-replay resident memory by only 24 KiB. Under the dense real-UDP workload it used 204.05 CPU-ms/tick and 89.3 MiB, against 202.27 CPU-ms/tick and 84.9 MiB for the release. The release keeps the larger buffer.

The server logs a ten-second mean and the largest one-second interface TX sample, along with interface packet rate, live sessions, tick rate, process user/system CPU cores and peak resident memory. On AWS these lines appear in the server log for each hold. Interface counters include other traffic on that device. The referee supplies the independent delivery and jitter measurements.

### Sources and experiments

Massdrift’s four publisher-provided English transcripts describe sharing visibility decisions, releasing finished batches while other workers continue, and carrying visibility masks through encoding. In the fan-out talk, positions are compressed relative to a viewer. Hell Casino uses the mask idea with the challenge’s exact coordinates. The architecture and NATS talks distinguish replaceable position updates from durable events. In this server the reliable UDP lane carries names, departures and game actions. [Two-phase tick, 14:51](https://www.youtube.com/watch?v=CNIDpY90jIU&t=891s) · [Sending completed batches, 15:45](https://www.youtube.com/watch?v=CNIDpY90jIU&t=945s) · [Fan-out, 10:30](https://www.youtube.com/watch?v=nhud3vYKK3g&t=630s) · [World ownership](https://www.youtube.com/watch?v=_q6SmNYa06U&t=240s) · [NATS delivery choices](https://www.youtube.com/watch?v=FQTWNjfk6Ps&t=540s)

The last two reviewed commits on Million-Pound Fish introduced shared interior STATE blocks and dense tile plans, then added guarded temporal visibility and persistent payload reuse. In a 500-tick test at 21,500, grouping nearby viewers into tiles took 36.14 to 37.87 CPU-ms/tick against 36.29 to 36.41 for the previous Hell Casino head. A direct gather of selected rows took 34.25 and 34.32 in two runs with identical output. Exact reuse for whole stationary neighborhoods took 34.44. An experimental packer that removed all padding increased kernel messages by roughly 10% because differently sized segments split batches. [Dense tiles and shared STATE](https://github.com/arjaythedev/mmo-server-challenge/pull/11/commits/ad99fa5ffe6c5aa409e7497009fdf3b3fe46a8ba) · [Guarded visibility and persistent reuse](https://github.com/arjaythedev/mmo-server-challenge/pull/11/commits/56b745ed5ca20d47857a4558b41fc385d09a573d)

Trash Panda points `sendmmsg` at worker-owned scratch until its flush returns. Hell Casino likewise retains ownership of finished buffers until Linux finishes the send. On the same EC2 instance type, Trash Panda measured 2,001 ms p99 jitter with four pinned workers at 13,000 players and 232 ms with eight unpinned workers. That comparison changed both worker count and affinity. Hell Casino already sizes its worker pool from the CPUs available to the process and lets Linux schedule the threads. [Scratch lifetime](https://github.com/Benedikt-Frenzel/mmo-server-challenge/commit/ee16eea506febe989d3c63a4bd4559eb17004b86) · [AWS worker comparison](https://github.com/Benedikt-Frenzel/mmo-server-challenge/blob/933eb15589132cf492a4b558eb98733caa9c8512/submissions/trash-panda-Benedikt-Frenzel/BENCHMARKS.md)

Starfall’s fork tests 16 positions at a time with AVX-512 and compacts the matches. Across 135,168 selection tests, including exact radius boundaries and short final batches, its native AVX2 filter, a portable execution of its AVX-512 filter, Hell Casino’s native AVX2 mask and the scalar reference agreed. The local CPU supports AVX2. Native AVX-512 throughput on the challenge machine is unmeasured. [Starfall filter](https://github.com/AmmarkoV/mmo-server-challenge/blob/b7c15083f12d45bfa7a232c5073ed51670686228/submissions/starfall-AmmarkoV/src/simd.h) · [Portable intrinsics used for the correctness check](https://github.com/simd-everywhere/simde/tree/71fd833d9666141edcd1d3c109a80e228303d8d7)

## CPU cost at a fixed 20,000 players

The earlier ranked build (`3ae75c5`), the 20,500-player build (`13822c0`) and `c3077ac` ran the same moving crowd on an i7-9700K with hotspot seed `287573953`. In the 6,000 measured ticks every build delivered all 120,000,000 player ticks, 26,435,617,835 positions and 998,088 USE results. A separate comparison hashed 675,108,285 position records by recipient, tick, subject, exact coordinates and flags. The original and newest builds produced the same digest.

| Aggregate process CPU per server tick | `3ae75c5` | `13822c0` | `c3077ac` | Speedup vs. `3ae75c5` |
| --- | ---: | ---: | ---: | ---: |
| In-process delivery, 6,000 ticks | 64.22 ms | 40.79 ms | 32.03 ms | 2.00× |
| Real loopback UDP plus in-process validation, 1,200 ticks | 159.65 ms | 137.16 ms | 127.69 ms | 1.25× |
| Portion spent in the kernel send call, sampled | 93.57 ms | 93.46 ms | 93.39 ms | |

With real UDP, CPU per delivered player tick went from **7.98 µs to 6.38 µs**. In each trial the two-core server issued about 24 million kernel messages. Receivers on the other two cores accounted for all 71.15 GB and all builds produced 5,239,118,834 position records with zero gaps or partial ticks. The four-core in-process runs include the protocol driver. With kernel delivery switched off on the same two server cores and the same 1,200 ticks, CPU per tick was 63.31, 40.41 and 31.52 ms, respectively. The baseline and this revision each ran twice. The table gives their means. The 20,500-player build ran once. [Measurements for each run](results.json) · [Reproduction](#reproduction)

Ghost Town keeps frequently used player fields separate and writes fixed-width fields directly into outgoing packets. Hell Casino’s frequently traversed record shrank from 2,376 to 192 bytes while reliable buffers and casino state stay in session storage. Within each 64-unit visibility cell, 16-unit subcells keep nearby position records contiguous. The server uses the current and four-tick-old coordinate bounds to skip distance checks on whole cells. Ambiguous rows use AVX2 when available, with SSE2 and scalar fallbacks. [Ghost Town’s fan-out](https://github.com/0xlorenz/mmo-server-challenge/blob/62f95de200afe512f8bc118b8d4375183c0cf263/submissions/ghost-town-0xlorenz/src/fanout.valk)

Between `3ae75c5` and `13822c0`, visibility alone went from 44.38 to 19.29 CPU-ms per tick. Linux still consumed roughly 93 CPU-ms per tick sending the required updates. Doubling efficiency in this UDP test would give the entire tick a budget of 79.8 CPU-ms on this machine. Trying Ghost Town’s 64-message, 256 KiB batches on the previous Hell Casino build moved total CPU by less than 1% in either configuration. The release uses 32-message batches. The default Linux build and an explicit `CC=gcc` build produced the same executable on this host.

## Crowded-cell visibility

The December 8 official run of `3ae75c5` held **17,000 players** for five minutes with 24 ms p99 tick jitter. At 18,000, visibility stayed at 100% and the referee recorded zero drops or missed ticks, but p99 jitter reached 310 ms. Ghost Town subsequently held 18,000 with 27 ms p99 jitter. [Hell Casino result](https://github.com/arjaythedev/mmo-server-challenge/pull/3#issuecomment-7533391545) · [Ghost Town result](https://github.com/arjaythedev/mmo-server-challenge/pull/6#issuecomment-7564494583)

The server indexes the occupied cells in each grid row. When players crowd the edge of a visibility circle, it compares up to 32 positions at once. Current positions and positions from the last four-tick survey share the same row order, so the changed bits identify who needs an INFO or LEAVE.

On an i7-9700K with four available cores, the in-process replay ran 20,000 players for 2,400 warmup ticks and 6,000 measured ticks. It used the fixed game clock, hotspot seed `287573953` and 40% hotspot pursuit. Both builds delivered all 120,000,000 tick markers and 26,435,617,835 position records with zero gaps, incomplete ticks or protocol errors. The driver decodes each datagram synchronously as the server produces it.

| 20,000-player replay | `3ae75c5` | Updated visibility |
| --- | ---: | ---: |
| CPU time per tick | 64.09 ms | 40.79 ms |
| Elapsed work p95 | 29.00 ms | 20.47 ms |
| Elapsed work p99 | 33.99 ms | 24.89 ms |

The stock referee ran on two local cores with two other cores serving UDP. Both builds passed the 3,000-player five-minute hold with 7 ms p95 tick jitter, 100% visibility, zero missed ticks and zero drops. P99 jitter was 14 ms on `3ae75c5` and 15 ms on the update. Both used hotspot seed `287573953` and bot seed `718`. The update also passed the 200-player, 120-second conformance check and all 98,867,108 pair checks in the reconnect and UDP segmentation fallback test.

At 19,000 players, a single-core loopback driver dropped more than six million datagrams on each build. For the repeat, two cores ran the server and two ran independent UDP drivers with 9,504 and 9,496 players. Each driver used 64 sockets, 40% hotspot pursuit and 1% chat for five minutes. Both builds kept all 19,000 connections with zero socket drops, tick gaps, incomplete ticks or protocol errors. Mean delivery rose from 7.99 Hz to 8.33 Hz. Both fell short of the required 20 Hz on this host. [Machine-readable results](results.json) · [Reproduction](#reproduction)

## Fedora measurements for `2c77041`

The release uses the standard upstream Nelua release settings with GCC. The two compiler profiles consumed within 1% of each other’s CPU time on the same replay. The standard profile had the lower p95 elapsed time in both comparisons. The build preserves upstream integer wrapping and aliasing settings when the C compiler is invoked as `cc`. [Game source](https://github.com/Spaceghost/mmo-server-challenge/tree/2c77041f169266a8f70b59c1802d3c1a5ac7f3a3/submissions/hell-casino-spaceghost) · [Machine-readable results](results.json)

In the five-minute real-UDP hold, all **20,000** passengers stayed connected. Forty percent pursued the moving hotspot and one percent attempted a nearby chat message every ten seconds. The mean delivered rate was **9.943 Hz** and the slowest guest saw **9.941 Hz**. The clients recorded 0 missing tick markers, 0 incomplete ticks and 0 protocol errors. They sent 6,138 chat requests and received 1,862,267 copies, including 6,138 sender echoes. They observed 0 rejections. The kernel counted 0 receive-buffer errors across the two ends and 0 server-socket drops.

The stock referee’s 3,000-player five-minute hold **failed**, at 267 ms p95 and 573 ms p99 tick jitter. It recorded 100.00% visibility, 0 missed ticks and 0 drops. The 200-player, two-minute conformance check passed. The independent oracle passed all 98,867,108 directed pair checks while replacing half of 256 sessions and forcing a segmented-write fallback.

## Changes tested against the other submissions

- Starfall Arena batches reads and reuses socket structures. Hell Casino now accepts up to 64 datagrams per read and prepares each send vector, destination structure and UDP segmentation header once. Its port queues recycle packet storage. Starfall Arena scored 15,000 on the official hardware. [UDP implementation](https://github.com/arjaythedev/mmo-server-challenge/blob/df5a3f96f62d28ac0d7ab654077cd9db6b132339/submissions/starfall-arena-Kamkmgamer/crates/server/src/udp.rs) · [Official result](https://github.com/arjaythedev/mmo-server-challenge/pull/4#issuecomment-7490218045)
- Starfall Meadow separates socket input from the tick and supports a 150-unit exit radius. We compared a dedicated socket reader with direct batched input, and compared 150 and 155 units with real game movement. Reliable retries have a 24 KiB budget per recipient per tick. New identity records still precede positions. Starfall Meadow scored 14,000 officially. [Visibility implementation](https://github.com/arjaythedev/mmo-server-challenge/blob/684956238dc4da9133ef2a90a45945c168ab71f5/submissions/starfall-stohirov/src/fan.rs) · [Official result](https://github.com/arjaythedev/mmo-server-challenge/pull/5#issuecomment-7490711051)
- Ghost Town classifies interior spatial runs and copies pre-encoded records for everyone in the run. Hell Casino now also proves when an entire cell was inside or outside the previous survey, so only ambiguous rows call for individual history lookups. [Ghost Town fan-out](https://github.com/arjaythedev/mmo-server-challenge/blob/6a9ce5ec4153a3a373077db3d1b589e18df1be25/submissions/ghost-town-0xlorenz/src/fanout.valk)
- Snow Man’s Land counting-sorts backwards in one array and groups far subjects by phase. We adopted its in-place counting sort and tested its subject-phase bitset approach against surveying a quarter of viewers each tick. Its PR lists per-client send pacing as future work. [Spatial index](https://github.com/arjaythedev/mmo-server-challenge/blob/1eda0f6e8b21372d67501030d7695394a8ae21b1/submissions/snow-mans-land-unorig-username/crates/server/src/grid.rs) · [Subject-phase visibility](https://github.com/arjaythedev/mmo-server-challenge/blob/1eda0f6e8b21372d67501030d7695394a8ae21b1/submissions/snow-mans-land-unorig-username/crates/server/src/vis.rs)

### Five minutes over real UDP with chat and the -O3/LTO build

One percent of sessions attempted a nearby line every ten seconds while every client moved and used the game. The game was pinned to three shared Fedora cores and the lightweight UDP client to the fourth. The receiver had 64 loopback sockets and every guest had a distinct endpoint on its server port.

| Players | Movement | Mean / slowest tick rate | Requests | Recipient deliveries | Rejected | Gaps / incomplete ticks |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 10,000 | 40% chasing hotspot | 18.997 / 18.996 Hz | 2,880 | 581,082 | 0 | 0 / 0 |
| 12,500 | 40% chasing hotspot | 17.012 / 17.002 Hz | 3,559 | 885,034 | 0 | 32,592 / 1 |
| 20,000 | 40% chasing hotspot | 11.588 / 11.583 Hz | 6,149 | 2,199,322 | 0 | 54,260 / 1 |
| 20,000 | Wandering | 14.384 / 14.382 Hz | 6,166 | 94,507 | 0 | 0 / 0 |

The stock referee’s separate five-minute hold at 3,000 players returned **fail**, with 178 ms p95 and 237 ms p99 tick jitter, 100.000% visibility and 0% dropped connections. The 200-player, two-minute conformance check passed. The first official run held 5,000 on commit `579b7b1`. [Official result](https://github.com/arjaythedev/mmo-server-challenge/pull/3#issuecomment-7489344994) · [Machine-readable runs and hashes](results.json)

### Repeated 20,000-player hotspot holds

These runs used the same UDP workload, 40% hotspot pursuit and 1% speaking. Each started a fresh server and ran the full five-minute measurement.

| Game build | Mean / slowest | Tick gaps | Incomplete | Chat requests / deliveries |
| --- | ---: | ---: | ---: | ---: |
| -O3/LTO, first hold | 11.588 / 11.583 Hz | 54,260 | 1 | 6,149 / 2,199,322 |
| First chat release (fc179e6) | 9.667 / 9.655 Hz | 253,052 | 1 | 6,125 / 2,138,773 |
| -O3/LTO, repeat | 7.199 / 7.196 Hz | 0 | 0 | 6,098 / 1,535,070 |

The first chat release falls between the two runs of the -O3/LTO build. The end-to-end effect on this shared host remains unresolved.

The isolated network namespace recorded 253,299 receive-buffer errors and 0 server-socket drops on the first chat release and 0 receive-buffer errors and 0 server-socket drops on the -O3/LTO repeat hold. These counters cover both ends of the loopback test. At 10,000 players the kernel recorded zero receive-buffer errors and zero server-socket drops, and the clients reported zero tick gaps.

In the first 20,000-player holds, the population with 40% pursuing the hotspot received 24.8 kB/s per guest on average. The roaming population averaged 2.2 kB/s. The respective client totals were 10,837,075,667 and 597,362,680 decoded position records.

### Competing visibility and I/O paths

Each simulation used the same fixed game clock, 20,000 clients, 2,400 warmup ticks and 600 measured ticks. The two lowest initial p95 times were retested in reverse order. Selection used the mean p95 across the two runs. The rightmost column counts position records across all 600 ticks. Changing the exit radius or the phase assignment can change that count within the visibility rules.

| Visibility | p50 | p95 | Repeat p95 | p99 | Position records |
| --- | ---: | ---: | ---: | ---: | ---: |
| 32-unit cells, 155-unit exit | 31.7 ms | 47.1 ms | — | 60.7 ms | 2,730,310,493 |
| Occupied cell bounds, 155-unit exit | 31.8 ms | 43.4 ms | — | 52.4 ms | 2,730,310,493 |
| Occupied cell bounds, 150-unit exit | 29.6 ms | 39.7 ms | 33.1 ms | 44.7 ms | 2,675,873,610 |
| 32-unit cells, 150-unit exit | 29.9 ms | 39.7 ms | 74.6 ms | 45.2 ms | 2,675,873,610 |
| Phase by subject with membership bitsets | 47.1 ms | 61.7 ms | — | 76.7 ms | 2,730,304,308 |
Changing from full 32-unit cell bounds and a 155-unit exit to the chosen 150-unit survey removed 54,436,883 position records in the same 600 ticks. At 13 bytes per record that is 707,679,479 bytes of position payload.


The two retests varied with host load. The selected implementation uses **occupied cell bounds, 150-unit exit**. Its independent oracle checked 98,990,420 directed passenger pairs through crowd movement, session reuse and a forced UDP segmentation fallback. The 120-second socket trials at 20,000 with chat averaged **16.402 Hz** with direct batched input and **15.124 Hz** with a dedicated reader. The socket trials use freshly spawned populations. The release uses direct batched input.

To include speech in the UDP workload below, set `CHAT_PERCENT=1` on the loopback client. Zero is the default.

During one 12.2-second sample of the 20,000-player socket hold, CPU utilization across the four allowed cores ranged from 87% to 96%. The server received 1.41 cores of CPU time on average. The load generator received 0.43. These Fedora measurements share the host with other workloads.

Starfall Arena, Starfall Meadow and Snow Man’s Land enable compiler link-time optimization. With the same Nelua code, the 600-tick replay took 30.9 / 47.3 / 74.8 ms (p50 / p95 / p99) with the existing compiler settings and 49.6 / 76.9 / 114.4 ms with GCC `-O3 -flto` across the network and game code. Both produced 2,675,873,610 position records. Both keep exact float operations.

A second pair ran concurrently in separate network namespaces on the same two cores. Each used one game worker, the same 2,400 warmup ticks and the same 600 measured ticks. The original compiler settings consumed 68.31 ms of process CPU per measured tick. The `-O3 -flto` build consumed 67.88 ms. Each produced 2,675,873,610 position records. Process CPU includes the in-process clients and excludes the time Linux scheduled other workloads.

The -O3/LTO binary also passed 98,867,108 pair checks during simultaneous replacement of 128 out of 256 sessions, including a forced GSO fallback.

The real-UDP transport control sent only a 42-byte tick marker to each of 20,000 endpoints. It delivered 7,200,000 of 7,200,000 markers in 18.03 seconds (19.965 Hz). The full game holds above also carry player positions, actions and chat.

We also tried building each reliable frame directly in pooled storage. The same simulation measured 42.9 ms p50 and 76.8 ms p95, against 49.6 and 76.9 ms with per-player staging. This did not meet the trial threshold of a lower median and a 5% reduction in p95 at equal output.

## Earlier capacity revision (3e82be4)

- One simulation advances everyone’s movement, wallets and tables. It builds a counting-sorted grid of 32-unit cells and writes each player’s exact 13-byte STATE row once per tick.
- Each viewer sees nearby players every tick. One quarter of viewers survey the wider area on each tick. Whole cells inside a distance band become runs of rows. At the edges the worker checks the exact squared distance. New passengers receive reliable INFO before their first position. LEAVE carries up to 256 departing identities per frame.
- Five ticks of exact positions let neighboring viewers reuse rows for whole cells that were visible at both surveys. A viewer keeps a short list for the 150–155-unit buffer and new arrivals. Disconnects use full session identities. During mass departures a spatial index limits the search to passengers who could have been in view.
- The sixteen UDP ports divide snapshot construction among the CPUs available to the process. Finished datagrams remain immutable in bounded per-port queues until the sending thread returns their storage. When a sender falls behind, the producer waits for a free block. Linux can segment one large write per destination into legal datagrams. Routes that reject UDP segmentation use ordinary UDP. Each port retains its order through either path.
- Cookie-validated reconnects look up the peer in a hash table. The 65,536 session slots carry generation-checked identities. Humans and load clients go through the same handshake, game, visibility and socket code. Browser assets stay with the bridge.

## Earlier Fedora measurements (3e82be4 and predecessors)

The Fedora tests used an i7-9700K with four available CPU cores. The stock referee and server each received two. The lightweight UDP driver used one core and the server received the other three. Each socket test ran over Linux loopback. The world seed was 390247388 and the stock referee’s bot seed was 718.

| Stock referee on Fedora | Players | Tick jitter p95 / p99 | Result |
| --- | ---: | ---: | --- |
| Five-minute hold, initial revision | 2,500 | 8 / 11 ms | **Pass**. All visibility checks passed, 0% missed ticks, 0% drops.  |
| Five-minute hold, 3e82be4 | 3,000 | 10 / 13 ms | **Pass**. All visibility checks passed, 0% missed ticks, 0% drops.  |
| One-minute ramp, 3e82be4 | 1,000 | 3 / 5 ms | **Pass**.  |
| One-minute ramp, 3e82be4 | 2,000 | 6 / 8 ms | **Pass**.  |
| One-minute ramp, 3e82be4 | 3,000 | 75 / 123 ms | **Fail**. tick p95 75ms tick p99 123ms USE answered late 51/19582 |
| One-minute ramp, 3e82be4 | 2,500 | 66 / 88 ms | **Fail**. tick p95 66ms |
| One-minute ramp, initial revision | 3,000 | 72 / 74 ms | **Fail** on p95 jitter. All visibility checks passed. The 2,500-player half-step passed. |

| Real UDP workload | Players | Duration | Mean rate | Slowest guest |
| --- | ---: | ---: | ---: | ---: |
| 40% pursuing the hotspot, packed UDP and spatial runs | 10,000 | 300 s | **20.000 Hz** | 19.999 Hz |
| 40% pursuing the hotspot, 64 receive sockets | 12,500 | 300 s | **20.000 Hz** | 19.999 Hz |
| 40% pursuing the hotspot, 64 receive sockets | 15,000 | 300 s | **19.832 Hz** | 19.832 Hz |
| 40% pursuing the hotspot, packed UDP and spatial runs | 20,000 | 300 s | **13.140 Hz** | Unrecorded |
| 40% pursuing the hotspot, shared position history | 20,000 | 300 s | **13.555 Hz** | 13.552 Hz |
| 40% pursuing the hotspot, shared position history, 64 receive sockets | 20,000 | 300 s | **14.221 Hz** | 14.219 Hz |
| Wandering between waypoints | 20,000 | 120 s | **19.677 Hz** | 19.671 Hz |
| Wandering between waypoints, 64 receive sockets | 20,000 | 300 s | **19.999 Hz** | 19.999 Hz |

At 10,000 the five-minute crowded run delivered 60,003,210 tick ends and 5,533,720,373 position records. Every passenger stayed online and the driver reported zero tick gaps or incomplete snapshots. At 20,000 the initial revision delivered 78,849,369 tick ends in five minutes. Sustaining 20 Hz at that population requires 120 million. The 42-byte transport control delivered all 7.2 million expected datagrams at 19.98 Hz. [Machine-readable results, failures and build hashes](results.json)

The matched two-minute stock-referee hold at 3,000 went from 287 ms p99 on the previous build to 48 ms on the first revision. An intermediate build passed a five-minute hold at 3,000 with 90 ms p99. The results include the original binary hashes. Each official score requires the challenge host.

The in-process replay drove 20,000 sessions through 6,000 measured simulation ticks after 2,400 warmup ticks. Work took 29.9 ms p50, 42.5 ms p95 and 52.8 ms p99. 90 ticks exceeded the 50 ms budget. Wall-clock UDP delivery is measured in the table above. At the required cadence the busiest rolling second would send 1,203,842 UDP datagrams and peak at 10.23 Gbit/s including IPv4 and UDP headers.

The 256-player oracle made 98,990,420 pair checks, found 0 errors and exercised 15 kernel-segmentation fallbacks. Disconnecting and reconnecting half of a concentrated group at once passed another 98,867,108 checks, including removal of the previous session identities.

### Visibility comparison

Each variant produced 2,684,355,337 STATE rows apiece across the same 600 measured ticks at 20,000 players. The clients followed the same trajectories and the seeded game dealt the same outcomes. These times include client callbacks in the in-process replay.

| Snapshot implementation | Work p50 | Work p95 | Work p99 |
| --- | ---: | ---: | ---: |
| Packed UDP and spatial runs | 34.4 ms | 45.4 ms | 52.0 ms |
| Spatial recipient order | 31.4 ms | 41.2 ms | 46.7 ms |
| Shared position history prototype | 28.6 ms | 39.1 ms | 43.7 ms |

## Reproduction

Build from the submission directory with the upstream Nelua compiler pinned in install.sh. The stock referee comes from the challenge repository. Each hold starts with a fresh server and includes the normal join ramp before the five-minute measurement. Select disjoint sets of available CPUs on the local host. [Referee source](https://github.com/arjaythedev/mmo-server-challenge/tree/39fd6b042a6052dd4273ca612b23392121e29270/crates/bot)

```sh
./build.sh
(cd "$CHALLENGE" && cargo build --release --locked -p tide-bot)
python3 research/shootout/run.py nelua --server build/hellcasino \
  --bot "$CHALLENGE/target/release/tide-bot" --seed 390247388 --bot-seed 718 \
  --server-cpus 0,1 --bot-cpus 2,3 --mode hold --count 2500 --seconds 300 \
  --output /tmp/hellcasino-hold
```

The additional driver connects exclusively to 127.0.0.1. By default one socket hosts up to sixteen distinct sessions, one on each server port. Set `CROWD_CHANNELS=64` to batch across sessions on 64 receive sockets. In that mode each group uses its own 127/8 address and the sockets bind exclusively to the loopback device. Every player still has a unique UDP flow and a separate authenticated session. Each guest steers using its own acknowledged position, sends MOVE up to five times per second and uses the house action. With a 40% chase rate, those guests pick destinations within 300 units of the live hotspot and follow it when it moves. The others walk between waypoints. The timer starts once everyone is welcomed. The driver checks framing, segment completeness, tick gaps and the delivered rate. The official referee additionally judges jitter, movement, visibility and game rules.

```sh
mkdir -p build/scaling
cc -std=gnu11 -O3 -ffp-contract=off -Wall -Wextra -Werror \
  research/scaling/loopback.c -lm -o build/scaling/loopback
cc -std=gnu11 -O3 -ffp-contract=off -Wall -Wextra -Werror -shared -fPIC \
  research/scaling/replay.c -ldl -lm -o build/scaling/replay.so

# In one terminal, on an unused group of sixteen local UDP ports.
BIND_ADDRESS=127.0.0.1 PORT=19632 HOTSPOT_SEED=390247388 \
  taskset -c 0,1,2 ./build/hellcasino

# In another terminal on the same host.
ulimit -Sn 8192
CROWD_SWEEP=1 taskset -c 3 ./build/scaling/loopback 19632 20000 300 40
```

The replay driver sends the same protocol to the built executable in process. It replaces the UDP syscalls and the tick sleep, and decodes every produced datagram. Delivery is synchronous at the worker barrier. The reported tick work includes fixture callbacks and omits kernel transmission and wall-clock pacing. Set `REPLAY_CLOCK=1` to fix the clock that seeds spawns and casino decisions when comparing builds. The driver measures elapsed work on the host clock and reports process CPU milliseconds per measured tick. A small independent oracle compares every directed player pair against authoritative self positions every tick. The stress case forces reconnects, a concentrated crowd and kernel rejection of segmented writes.

```sh
export BIND_ADDRESS=127.0.0.1 PORT=19600 HOTSPOT_SEED=390247388
for mode in 0 1 2; do
  HOTSPOT_SEED=594494449 REPLAY_CLOCK=1 FANOUT_WORKERS=2 \
    CROWD=384 CHASE_PERCENT=100 TIGHT_CROWD=1 RECONNECT_TICK=80 RECONNECT_STRIDE=2 \
    REJECT_GSO="$mode" TRANSIENT_ERRORS=1 AUDIT=1 WARM_TICKS=1400 SAMPLE_TICKS=120 \
    LD_PRELOAD="$PWD/build/scaling/replay.so" ./build/hellcasino || exit 1
done
REPLAY_CLOCK=1 CROWD=20000 WARM_TICKS=2400 SAMPLE_TICKS=6000 \
  LD_PRELOAD="$PWD/build/scaling/replay.so" ./build/hellcasino
```

The three 384-player tests each passed 222,622,280 directed visibility checks, including reconnects and forced transient send errors. The 8,000-player digest comparison with packing and gathering produced identical positions, reliable data and tip digests across 133,326,019 STATE records and 245,635 reliable chunks.

The 22,500-player comparisons use the same fixed world seed as the official 20,500 hold. The local drivers and the official referee generate their own movement. The fixed-clock replay gives each tested build identical inputs. The first command runs the standard 40% hotspot crowd for 6,000 measured ticks. The second concentrates 75% of the same clients for a burst-demand stress case. Each JSON result reports the peak resident set of the server process including the in-process clients.

```sh
export BIND_ADDRESS=127.0.0.1 PORT=19600 HOTSPOT_SEED=594494449 REPLAY_CLOCK=1
CROWD=22500 CHASE_PERCENT=40 WARM_TICKS=2400 SAMPLE_TICKS=6000 \
  LD_PRELOAD="$PWD/build/scaling/replay.so" taskset -c 0-3 ./build/hellcasino
CROWD=22500 CHASE_PERCENT=75 WARM_TICKS=2400 SAMPLE_TICKS=600 \
  LD_PRELOAD="$PWD/build/scaling/replay.so" taskset -c 0-3 ./build/hellcasino
```

To compare the exact positions delivered by two builds, add `-DCROWD_STATE_DIGEST` to the replay library build. Run both executables with hotspot seed `287573953`, the same fixed clock, 2,400 warmup ticks and 160 sample ticks. The library hashes the viewer, tick, subject, coordinate bits and flags. Summing and XORing those hashes makes the result independent of the order of subjects within a tick. The same option reports a digest over newly delivered reliable chunks and an independent digest keyed by the recipient, tick, tipper and target. The flag comparison above used 21,500 players and seed `594494449` with 160 measured ticks.

For a fixed-input replay with kernel delivery, build the following two programs. Start the two receivers in separate terminals on a Linux host with UDP segmentation and receive offload (GSO/GRO). Each prints `ready` after binding its share of the loopback sockets. The default 20,000-player run uses 1,250 sockets on ports 17300 through 18549 on 127.66.22.4. For 21,500 or 22,500 players, pass that count as the second argument to **both** receivers and set `CROWD` to the same value. Those runs use 1,344 or 1,407 sockets, respectively, shared evenly between the receivers.

```sh
cc -std=gnu11 -O3 -ffp-contract=off -Wall -Wextra -Werror -DCROWD_FORWARD_UDP \
  -shared -fPIC research/scaling/replay.c -ldl -lm -o build/scaling/forward.so
cc -std=gnu11 -O3 -Wall -Wextra -Werror research/scaling/udp_drain.c -o build/scaling/udp-drain

# One receiver per terminal.
taskset -c 2 ./build/scaling/udp-drain 0
taskset -c 3 ./build/scaling/udp-drain 1

# After both receivers report ready, run the server in a third terminal.
BIND_ADDRESS=127.0.0.1 PORT=26128 HOTSPOT_SEED=287573953 REPLAY_CLOCK=1 \
  CROWD=20000 WARM_TICKS=2400 SAMPLE_TICKS=1200 \
  LD_PRELOAD="$PWD/build/scaling/forward.so" taskset -c 0,1 ./build/hellcasino
```

The `loopback_payload_gbps` field uses elapsed wall time for the measured sends. The `peak_payload_gbps` and `peak_ipv4_gbps` fields describe demand per 20 game ticks. After the server exits, press Ctrl-C in both receiver terminals. Their two byte counts must add up to the server’s `wire bytes`. Restart the receivers before testing another build. During the measured ticks the fixture forwards each batch through the kernel and validates the protocol frames in process. Server process CPU includes both operations. The receivers run on the other two cores.

To exercise the reliable queue, start `./run.sh` on the default loopback port and run `python3 checks/reliable-window.py` from the submission directory. The test delivers MOVE before HELLO, holds acknowledgements through 80 numbered replies, acknowledges half the window, and checks the exact set of retries after 32 more replies. It then reconnects on the same socket and checks reliable tips.

The transport-only control uses the production UDP queues and 20,000 recipients on real local sockets. It sends one minimum-sized 42-byte tick per guest. The first three available CPUs serve the packets and the fourth drains the sockets. The control takes about twenty seconds.

```sh
cc -std=gnu11 -O3 -Wall -Wextra -Werror -pthread -I. \
  research/scaling/udp_floor.c linux.c -lcrypto -o build/scaling/udp-floor
ulimit -Sn 8192
PORT=19360 taskset -c 0,1,2,3 ./build/scaling/udp-floor
```
