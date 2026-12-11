# Tick delivery and the bandwidth required by the core protocol

## The official five-minute result

Hell Casino held **20,500 players** on `13822c0`. The referee counted 123,027,983 delivered player ticks in the 300-second window, or about **20.005 per target player per second**. That calculation uses the nominal window and population. Jitter was **45 ms p95 and 99 ms p99**, input latency was **76 / 89 ms**, visibility was **99.9984%**, and zero connections dropped. The hold received 14.821 Gbit/s of UDP payload, approximately **15.188 Gbit/s over IPv4**. The 21,500-player hold also averaged 20.005 delivered ticks per target player per second (129,029,714 total). It received approximately 16.669 Gbit/s over IPv4 and failed on jitter at **891 / 1,440 ms**. [Official score](https://github.com/arjaythedev/mmo-server-challenge/pull/3#issuecomment-7577537204) · [Archived hold counters and logs](https://github.com/arjaythedev/mmo-server-challenge/actions/runs/48477631454)

The referee evaluates a **20 Hz** schedule. It checks expected connected-player tick slots, delivered and missed ticks, drops, and the distribution of arrival jitter. The qualification result has no separate server-clock Hz field. The archive recorded 122,976,560 expected connected-player slots for the winning hold. Our largest five-minute local crowd run reporting exactly 20.000 Hz averaged over real clients had 12,500 players with 40% pursuing the hotspot. A 20,000-player wandering workload measured 19.999 Hz. [Scoring code](https://github.com/arjaythedev/mmo-server-challenge/blob/6df619e9f5155a57cbf3c3f9f25cf39c335bbe8f/crates/bot/src/main.rs#L157-L196) · [Slot accounting](https://github.com/arjaythedev/mmo-server-challenge/blob/6df619e9f5155a57cbf3c3f9f25cf39c335bbe8f/crates/bot/src/shard.rs#L434-L439) · [Local workloads](README.md#earlier-fedora-measurements-3e82be4-and-predecessors)

## What the clients must receive

The scored build wrote zero to the eight game-defined flag bits. Hell Casino now uses self flags for private coin tips. A STATE record contains a 4-byte identity, two 4-byte coordinates and the flag byte. TICK_END carries self flags and a separate terrain-layer byte. The open map uses terrain layer zero. The destination-specific DATA header and segment numbers let the client assemble the complete tick. The stock decoder requires these fields even when their value is constant. HOTSPOT is a reliable 19-byte frame with the tick, coordinates and radius. We send it on join and at each seeded jump, every 1,200 ticks. At 20,500 players one scheduled broadcast averages 0.052 Mbit/s of frame data over the minute, before transport and retries. The winning hold recorded 103,489 hotspot checks with zero errors and zero missing announcements. [Core wire formats](https://github.com/arjaythedev/mmo-server-challenge/blob/6df619e9f5155a57cbf3c3f9f25cf39c335bbe8f/docs/PROTOCOL.md#server--client-core)

**20,500 is a measured score. The wire limit depends on crowd density.** For a group of `K` players all mutually within 50 units, every viewer needs every other player's 13-byte record on each of 20 ticks per second. The records alone require `2,080 × K × (K − 1)` bits/s. A group of **2,452** requires 12.5005 Gbit/s. A group of **4,386** requires 40.0038 Gbit/s. Other players, headers and reliable events add to that demand. AWS lists a 12.5 Gbit/s baseline and up to 40 Gbit/s on the c6in.2xlarge. Burst availability depends on credits and network conditions. [Visibility rules](https://github.com/arjaythedev/mmo-server-challenge/blob/6df619e9f5155a57cbf3c3f9f25cf39c335bbe8f/docs/CORE.md#what-every-player-sees) · [Instance bandwidth](https://docs.aws.amazon.com/ec2/latest/instancetypes/co.html) · [EC2 bursting](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-instance-network-bandwidth.html)

We counted required updates from the players' own post-movement coordinates in two deterministic **local** replays. Each held 22,500 players over 600 counted ticks, or 30 seconds of game time. The official referee generates its own movement.

| Players pursuing the hotspot | Required directed position records | Records alone | Minimum IPv4 traffic |
| --- | ---: | ---: | ---: |
| 40%, standard pursuit fraction | 3,360,657,824 | 11.650 Gbit/s | 12.221 Gbit/s |
| 75%, density stress test | 11,565,866,796 | 40.095 Gbit/s | 41.874 Gbit/s |

Each disjoint four-tick block counts every near pair on each tick and one far update per direction for pairs continuously inside 150 units for eight ticks and outside 50 throughout the last four. This grants four full ticks for a far entry. A 0.001-unit margin excludes borderline pairs from each test. For `R` required records in a block, at most 105 fit in a datagram. At least `F = ceil(R/105)` STATE frames and `D = max(F, 4 × players)` datagrams are needed. The IPv4 byte floor is `13R + 9F + (21 + 28)D + 21 × 4 × players`. Aggregating the counts relaxes the separate packet boundaries for each recipient. Reliable traffic and link-layer overhead also add to actual demand. [Counts and trace hashes](jitter-results.json) · [Independent census from positions](visibility_floor.cpp)

## Where jitter accumulated in the local replay

A local build of the scored revision ran with a fixed simulation clock and identical inputs after 2,400 warmup ticks. We paced 240 measured ticks against real 50 ms deadlines. Two i7-9700K cores ran the server and in-process protocol validation with synchronous sends. Two other cores drained Linux loopback sockets. For sampled sessions on all 16 server ports we matched every segment of a snapshot to the tick start, final batch submission, kernel receive timestamp and userspace read. The receiver-side measurement starts with the first observed tick of the sample. [Referee timing algorithm](https://github.com/arjaythedev/mmo-server-challenge/blob/6df619e9f5155a57cbf3c3f9f25cf39c335bbe8f/crates/bot/src/shard.rs#L958-L969)

| 9,000 fixed players | Actual UDP bytes received | Datagrams received | p99 jitter |
| --- | ---: | ---: | ---: |
| Full snapshots | 3,026,337,061 | 3,709,872 | 1,475 ms at receiver |
| 64-byte transport control, same destinations and datagram count | 237,431,808 | 3,709,872 | 1,234 ms at receiver |
| Full game frames validated in memory, socket send bypassed | 0 | 0 | 4 ms at submission |

All three arms produced 219,224,444 position records and 2,160,000 tick ends. For the full-payload arm, among the worst 1% of 11,520 complete sampled snapshots the mean excess arrival delay was 1,483.643 ms. **1,483.058 ms had already elapsed as accumulated tick-start lateness**. The mean contributions after tick start were 0.352 ms to submission, 0.026 ms to kernel receipt and 0.207 ms to the reader. Each decomposition uses the same viewer's best arrival as its reference. At 21,500, two runs in opposite order again exceeded the referee histogram's 2,001 ms ceiling with both payload sizes. Bypassing the socket gave 8 and 16 ms p99 at submission. [Per-run results](jitter-results.json) · [Raw 9,000-player trace](jitter-trace.csv.gz) · [Recompute the attribution](check_jitter.py)

**The cause of the official 21,500-player jitter is still open.** The AWS artifacts contain empty server timing logs and one pair of ENA counter readings covering the entire benchmark. They show 31,908,120 outbound-bandwidth allowance events and 152,814 packet-rate allowance events across the run. The local result isolates sender-side schedule drift under synchronous loopback delivery. The official run used a separate generator, asynchronous send workers and a real ENA interface. [AWS artifacts](https://github.com/arjaythedev/mmo-server-challenge/actions/runs/48477631454) · [ENA metrics](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/monitoring-network-performance-ena.html)

The submission now logs ten-second intervals with a wall-clock end time, server ticks/s, the largest delay at tick start, the last block's ready and flush times per port relative to its tick deadline, its queue wait and both ENA allowance counter deltas. A flush measures completion of the userspace send attempt. These are independent interval maxima. An ENA delta of `-1` means unavailable. This gives the next official hold server-side observations to compare with the referee.

## Fixed-load changes in Hell Casino

Workers keep offsets for contiguous visible rows and bit masks for partial rows until reliable INFO has been committed. They then copy exact rows from the shared position table into the destination's final UDP buffer. That buffer remains owned by its sender through the flush. This removes one intermediate write and read of each 13-byte record. Freshly announced identities use a per-worker bit set after checking the live session generation. The zero flag byte is initialized once in the shared position table.

With 22,500 players, both versions produced 3,379,718,006 records and 13,500,000 complete player ticks per 600-tick replay. The new path avoided 43.94 GB of intermediate row writes and the corresponding reads. These are logical copies, independent of how much reached DRAM. Static zero-initialized storage fell from 117.83 to 104.99 MiB. Mean process CPU across two runs went from 36.69 to 36.39 ms/tick, including the in-process clients. Peak resident memory including clients averaged 90.63 and 88.41 MiB, respectively. Elapsed-time p99 varied across repeats. A separate 21,500-player replay compared SHA-256 hashes of every destination and complete UDP payload on each port, including padding. All 16 port digests matched across 818,031,055 position records. A forced reconnect and UDP segmentation fallback passed 98,990,420 directed pair checks. A 600-player stock conformance run with two asynchronous senders passed at 3 ms p95 and 4 ms p99 jitter.

On real loopback UDP at 21,500 players, every arm delivered 11,086,888,288 payload bytes over 160 game ticks. The control used 139.057 and 138.749 process CPU-ms/tick. The row-span writer used 138.703 and 138.757, including in-process validation. Socket delivery costs were effectively flat. [Fixed-load results](jitter-results.json)

Million-Pound Fish's latest revision caches clean 16-row visibility masks and shared UDP blocks. Our standard position trace had 82,336 bit-identical coordinate pairs out of 13,500,000 player observations one tick apart (0.61%), and 32,405 four ticks apart (0.24%). Unchanged-payload reuse depends on how many of those subjects are visible together. Sharing rows within the current tick works even while they move. Ghost Town also keeps absolute tick deadlines and batches GSO writes. DOORBUSTER orders ports by the bytes sent four ticks earlier, and ABYSS reduced its send batch to 16 to test burst pacing. The other entries contribute batched receives, AOI cell bounds and staggered far updates already exercised in our earlier comparisons. [Million-Pound Fish](https://github.com/arjaythedev/mmo-server-challenge/commit/c392445ae83949e55220ee9ff796b632ec8fb6e4) · [Ghost Town](https://github.com/arjaythedev/mmo-server-challenge/commit/3a76c38201867ae75e796237322ef75dbd07d1a6) · [DOORBUSTER](https://github.com/arjaythedev/mmo-server-challenge/commit/effe7f350b3c1dde28bbd970a9ea89cf2fa60f58) · [ABYSS](https://github.com/arjaythedev/mmo-server-challenge/commit/57ad540e35a63b4626c19cae61a9ce65218260e5) · [Earlier comparisons](README.md#changes-tested-against-the-other-submissions)

We tried the port-order and batch-size changes separately on the same 9,000-player inputs for 200 paced ticks. Each arm delivered exactly 3,092,044 datagrams and 2,516,479,289 bytes. Receiver p99 jitter was 430 and 452 ms with our 32-message batches, 535 and 451 ms with the heaviest port first, and 497 and 388 ms with 16-message batches. Neither change gave a repeatable improvement on loopback. The release keeps the existing port order and 32-message batches. [All six runs](jitter-results.json)

### Private tip flags and larger send batches

At 9,000 fixed players we repeated 200 paced ticks per run on two server cores and two receiver cores. Each run delivered the same 182,712,712 position records. In the initial pair and two interleaved repeats, receiver p99 jitter was **420, 491 and 579 ms** on `03ff4f3` and **433, 434 and 368 ms** with the compact encoding, smaller reliable buffers and 64-entry batches. Two runs with the same new code and 32-entry batches gave **414 and 363 ms**. The largest component of the worst 1% of deliveries in every run was a late server tick start. The 64-entry default reduces kernel calls. These local measurements leave the AWS jitter attribution open. [Memory, send calls and wire bytes](README.md#memory-send-calls-and-wire-bytes-at-fixed-load)

## Reproduce the density census

Build the scored server from `13822c0`. From the current submission directory, set `RANKED_SERVER` to its executable and run the commands below on Linux. Each captured frame is a native pair of 32-bit floats per client in stable index order. The output hashes are in the results file.

```sh
mkdir -p build/census
cc -O3 -std=gnu11 -ffp-contract=off -shared -fPIC research/scaling/replay.c -ldl -lm -o build/census/replay.so
c++ -O3 -std=c++17 -ffp-contract=off research/scaling/visibility_floor.cpp -o build/census/visibility-floor
for pct in 40 75; do
  REPLAY_CLOCK=1 HOTSPOT_SEED=594494449 CROWD=22500 CHASE_PERCENT=$pct WARM_TICKS=2400 SAMPLE_TICKS=608 \
    BIND_ADDRESS=127.0.0.1 PORT=26224 CROWD_POSITION_TRACE="$PWD/build/census/$pct.f32" \
    LD_PRELOAD="$PWD/build/census/replay.so" "$RANKED_SERVER"
  build/census/visibility-floor 22500 "build/census/$pct.f32" > "build/census/$pct.csv"
done
python3 research/scaling/check_jitter.py
```
