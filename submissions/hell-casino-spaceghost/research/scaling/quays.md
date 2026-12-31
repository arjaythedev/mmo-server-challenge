# The lower quays

The [seeded cart](../../server.nelua) moves between thirteen exchanges. A diagram of the public paths is available in the **Passage register** aboard the ship. Each S below marks a raised cashier platform. Five paths curve between every pair of diagonally adjacent platforms.

```text
S       S       S
  \   /   \   /
    S       S
  /   \   /   \
S       S       S
  \   /   \   /
    S       S
  /   \   /   \
S       S       S
```

[Subota](https://github.com/arjaythedev/mmo-server-challenge/pull/18) showed how the spacing of exchanges affects crowd movement. [Ventborn](https://github.com/arjaythedev/mmo-server-challenge/pull/30) showed how curved roads can spread arrivals out in time. Our [generator](quays.py) samples cubic curves, rotates one section for each diagonal and offsets the openings of the three middle paths. The bends give groups approaching from different parts of the old exchange different distances to walk. A crossing can still be busy.

## One shared floor

The [map](../../terrain.txt) has 400 × 400 cells. The header permits layers 0 and 1 immediately and places the hotspot on cells with bit 1 set. Layer 2 requires a gallery pass.

| Cell | Walk on the quays (0) | Stand on a platform (1) | Walk in the gallery (2) |
| --- | --- | --- | --- |
| 4 | No | No | Yes |
| 5 | Yes | No | Yes |
| 7 | Yes | Yes | Yes |

There are 288 platform cells and 14,602 railing cells. The exchange centres follow a 2,125-unit checkerboard starting at (750, 750). Each of the five inner platforms covers cells whose centres lie within 75 units of the exchange. The eight outer platforms are 100-unit squares. This keeps every stop within one salon, with space for both feet of the cart. The [carrier](../../web/lantern/carrier.js) checks the same cell centres and uses the native deck's floor heights, ceilings and lines of sight to place the illuminated chip cart. At the very edge a wall can hide the entire raised platform. In that case the sign and lamps stand in the adjoining visible aisle in the same salon. The cart's protocol position and the platform cells stay fixed. A table pavilion uses its own local coordinates.

Parties of up to twelve board at salon centres between 1,500 and 4,800 units from the cart. The [server](../../terrain.h) runs a breadth-first search once per stop. Each legal desk must have all four cells under its 24 × 24 spawn square within 202 steps of the cashier on public ground. No corner can be on a railing. Each eligible desk gets one party before another round starts.

Any client can redeem a gallery pass by sending opcode `0xB2` with one byte `02`. A successful first redemption returns opcode `0xB3` and the same byte. The ordinary LAYER request still checks the cell first (reason 16), then ownership (reason 17). A fresh connection starts on layer 0 with no pass. The visibility, movement speed, USE and tick rules are identical on all three layers. The [challenge rules](../../../../docs/CORE.md#terrain) apply to every guest.

The [guide](../../web/boardwalk.js) reads a compressed copy of the same map. For each new goal it works back from the cart, charging 29 for a straight step and 41 for a diagonal. Both neighbours of a diagonal must be clear. Along the resulting path it chooses shortcuts up to 500 units long that leave at least nine units between the centre line and any rail. It counts each extra stop as two five-unit strides to allow for braking and confirmation. A guest standing over a rail walks to a safe landing upstairs first. The guide uses ordinary MOVE and LAYER requests. Near a platform edge, one final stride keeps the landing inside the cart's cell.

### How long does the walk take?

[The route check](../../checks/quay-trips.mjs) follows every directed trip between platform cell centres on diagonally adjacent quays, 20,480 trips in all. It rounds the direction to the wire format, advances in single precision and checks every stride against the public map. These times count movement at 20 Hz. Stops, network delays and interruptions add to them.

| Guide and map | Mean seconds | 95th percentile | Longest | Mean legs |
| --- | ---: | ---: | ---: | ---: |
| [Earlier guide](https://github.com/Spaceghost/mmo-server-challenge/blob/a356dd1a28eb2d793fe2fc2f31399cb0895526bd/submissions/hell-casino-spaceghost/web/boardwalk.js) | 37.386 | 39.60 | 40.80 | 34.34 |
| Current guide, same map | 33.835 | 34.65 | 35.10 | 13.48 |
| Current guide, open crossings | 33.171 | 33.95 | 34.45 | 10.48 |

On this set the new guide saves 3.55 seconds of movement and about 21 stops per trip. Removing the short cross rails on the three middle paths saves a further 0.66 seconds and three stops. To try that last case, write a separate test map with `python3 -B research/scaling/quays.py --open-crossings build/open.txt` and run `node checks/quay-trips.mjs build/open.txt`. The server and browser keep their regular maps.

## Verify the map

Run these checks in the submission directory. Use `--write` on the generator to regenerate both files. Without that switch it compares them in memory.

```sh
python3 -B research/scaling/quays.py
mkdir -p build
gcc -std=c11 -O2 -ffp-contract=off checks/terrain.c -lm -o build/check-terrain
./build/check-terrain
node checks/boardwalk.mjs
node checks/quay-trips.mjs
node checks/glass.mjs
```

With a fresh server and the stock bridge, run the two live checks from the same directory. The browser test needs Chromium and Playwright. It boards, consults the chart, interrupts a walk, resumes and follows the current cart.

```sh
node checks/cashiers.mjs http://127.0.0.1:8090/
node checks/boardwalk.mjs http://127.0.0.1:8090/
```

The [earlier floor](cashiers.md) remains available for reproducing the sixteen-stop measurements.

## Replay the walk

From the submission directory on Linux, build the server and the [navigation fixtures](build_nav.py). The replay uses the referee’s own `nav.rs`, an independent deterministic stream per guest and, on arrival, up to eight attempts to pick a personal seat with a clear path. The checks compare one worker against four, exercise port boundaries and check arrivals over 32 jumps.

```sh
./build.sh
python3 -B research/scaling/build_nav.py
python3 -B checks/replay.py
```

The following run grows by groups of 1,000, varies names and measures the last 6,000 ticks with all 30,000 guests present. It uses a simulated clock and in-memory datagrams. The resulting bandwidth estimates assume 20 Hz. It cannot measure network jitter or establish an official player count.

```sh
HOTSPOT_SEED=718494030 PORT=29667 BIND_ADDRESS=127.0.0.1 \
FANOUT_WORKERS=4 FANOUT_SENDERS=0 FANOUT_RECEIVERS=0 FANOUT_ADVANCE_US=0 \
FANOUT_GATHER=1 FANOUT_TX_QUEUES=0 TICK_END_SKIP=0 REPLAY_CLOCK=1 \
CROWD_NAMES=1 SAMPLE_TICKS=6000 CROWD=30000 CASINO_REFERENCE_MAP="$PWD/terrain.txt" \
CROWD_TICK_TRACE="$PWD/build/quays.csv" LD_PRELOAD="$PWD/build/stock-nav/quays.so" \
  ./build/hellcasino > build/quays.json 2> build/quays.log
```

Use `python3 -B research/scaling/quays.py --earlier build/first.txt` to reconstruct the 14,032-rail layout in `526e95f`. To reconstruct the pilot with round platforms at all thirteen stops, run `python3 -B research/scaling/quays.py --pilot build/pilot.txt`. For comparisons, give each run its own directory with that map named `terrain.txt`. Set `CASINO_REFERENCE_MAP` to the same file and use absolute paths to the server and replay library.

### Counting the five walks

`CROWD_CHART_TRACE` records the cart, the number inside the 300-unit circle, and 256 chasers at half-second intervals. The markers cover the whole admission order. Add `CROWD_CHART_ALL=1` to follow every chaser. This costs about 157 MB of scratch space at 30,000 players. Use separate runs for timing, since writing the chart adds work between ticks.

From the submission directory, start a fresh run with the current map. To measure the first thirteen-stop layout, substitute its terrain file and add `--earlier` to the last command. The open-crossing layout uses the current curves.

```sh
entry=$PWD
mkdir build/visitors
cp terrain.txt build/visitors/
cd build/visitors || exit 1
HOTSPOT_SEED=718494030 PORT=29667 BIND_ADDRESS=127.0.0.1 \
FANOUT_WORKERS=4 FANOUT_SENDERS=0 FANOUT_RECEIVERS=0 FANOUT_ADVANCE_US=0 \
FANOUT_GATHER=1 FANOUT_TX_QUEUES=0 TICK_END_SKIP=0 REPLAY_CLOCK=1 \
CROWD_NAMES=1 SAMPLE_TICKS=6000 CROWD=30000 CASINO_REFERENCE_MAP="$PWD/terrain.txt" \
CROWD_CHART_ALL=1 CROWD_CHART_TRACE="$PWD/all.csv" CROWD_TICK_TRACE="$PWD/ticks.csv" \
LD_PRELOAD="$entry/build/stock-nav/quays.so" "$entry/build/hellcasino" > results.json 2> replay.log
python3 -B "$entry/research/scaling/footfall.py" all.csv .
```

[The counter](footfall.py) turns each trip into the orientation used by the map generator and interpolates where each guest first crosses the middle of the five paths. It writes the original 256 markers to `positions.csv` and counts arrivals at that line in half-second bins in `crossings.json`. The first and last trips extend beyond the recording. The four complete trips must account for every chaser exactly once each.

On seed 718494030, the busiest walk carried 3,281, 3,777, 3,289 and 3,490 guests on the four complete trips. That averages 28.8% of the 11,997 chasers. The full census reproduced the shorter trace byte for byte after reduction and matched every tick’s payload and datagram count.

## How the bends affect arrivals

On the first quays the railings started in a straight line. In this revision the middle railings start farther back from the cashier. Each half curves away from the straight diagonal and returns to meet the other half. Guests can take five walks with different lengths. Moving the openings farther apart also spreads traffic through the three central crossings. The exchanges and their platform cells stayed in place.

The table compares the busiest rolling second in each 30,000-player replay. Rates include the UDP and IPv4 headers. The last column averages all 6,000 measured ticks on the revised quays. Over these five seeds the mean of the peak rates fell **13.5%** relative to the first thirteen-stop map and **33.1%** relative to the sixteen-stop floor.

| Cart seed | Sixteen stops, peak Gbit/s | First quays, peak Gbit/s | Revised quays, peak Gbit/s | Revised quays, mean Gbit/s |
| ---: | ---: | ---: | ---: | ---: |
| 718494030 | 44.568 | 35.746 | 31.974 | 23.909 |
| 188726638 | 45.768 | 36.361 | 31.152 | 23.271 |
| 321857849 | 49.361 | 36.792 | 31.785 | 23.468 |
| 42 | 45.184 | 35.419 | 30.612 | 22.899 |
| 371462461 | 48.034 | 35.963 | 30.347 | 23.409 |

In each run, the decoder received 180,000,000 tick endings without gaps. All 11,997 chasers reached the 300-unit circle by each of five checks, one second before the cart moved on. On the revised map the first sample showing 99% inside was 38.5–39.5 seconds after each jump, measured twice per second. The 20 Hz replay includes simulated admission in groups of 1,000, varied names and the unmodified navigation code. It does not model packet loss or measure network latency.

The sixteen-stop runs and the first quays used server revision `526e95f`. The revised quays used `225bb0f`. Each ran with four workers, inline receive and send, gathering enabled, all snapshots enabled and the same per-guest random seeds. Use the replay commands above to compare them on one binary.

## Five minutes on four shared CPUs

The [round-platform pilot](holds-pilot.json) passed one full 5,850-player hold. The [five-walk map in 526e95f](holds-quays.json) failed all seven holds on jitter, including the run with that same population and seed. The threshold is strictly below 50 ms at p95 and below 100 ms at p99. A value of 100 fails.

| Map | Players | Cart seed | Jitter p95 / p99 ms | Input p95 / p99 ms | Visibility checks | Late USE | Result |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Pilot | 5,850 | 188726638 | 25 / 40 | 71 / 83 | 24,797,890 | 0 | pass |
| Pilot | 6,000 | 188726638 | 58 / 100 | 78 / 98 | 25,780,045 | 0 | fail |
| Pilot | 6,000 | 718494030 | 82 / 143 | 83 / 109 | 23,395,515 | 27 | fail |
| Quays | 5,850 | 188726638 | 45 / 119 | 76 / 93 | 23,636,194 | 1 | fail |
| Quays | 6,000 | 188726638 | 106 / 372 | 82 / 111 | 23,791,827 | 11 | fail |
| Quays | 6,000 | 718494030 | 99 / 286 | 85 / 115 | 24,468,724 | 26 | fail |
| Quays | 6,000 | 42 | 128 / 301 | 88 / 123 | 23,590,613 | 22 | fail |
| Quays | 6,000 | 321857849 | 356 / 1549 | 89 / 130 | 23,788,008 | 18 | fail |
| Quays | 6,250 | 188726638 | 52 / 282 | 79 / 99 | 25,886,005 | 24 | fail |
| Quays | 6,250 | 718494030 | 64 / 223 | 80 / 99 | 26,222,401 | 6 | fail |

The pilot's passing run delivered 35,064,651 player ticks and passed all 10,733 locked-layer probes. On the quays, the seven holds delivered 254,189,316 player ticks with zero missed ticks, zero drops and 171,383,772 successful visibility checks. All 76,959 locked-layer probes passed. Of 1,827,843 USEs, 108 replies arrived late and none went unanswered. The referee briefly flagged overload early in the first 6,250-player run. Its final verdict was a failure on jitter.

The server and unmodified referee shared CPUs 0–3 on an i7-9700K. At 6,000 players on the quays, the server used about 0.62 of a CPU. On average each server thread spent 25–29% of the measured time runnable and waiting for CPU time. The corresponding range for the referee threads was 44–48%. These figures come from the change in each thread's Linux `schedstat` counters over the last 299–300 seconds. The host also handled other workloads. This sample cannot isolate the map's effect on jitter.

Run a fresh server and referee from the directory containing the chosen `terrain.txt`. Launch each process separately. Both maps used the same [server revision](https://github.com/Spaceghost/mmo-server-challenge/commit/526e95f25800e924302bbd6c754c1268257cc9cc) and referee binary. The archives include their SHA-256 checksums. Set `SERVER` and `BOT` to the absolute paths of the two executables.

```sh
# Server
BIND_ADDRESS=127.0.0.1 PORT=29502 HOTSPOT_SEED=188726638 \
FANOUT_WORKERS=3 FANOUT_RECEIVERS=0 FANOUT_SENDERS=0 FANOUT_GATHER=1 \
FANOUT_TX_QUEUES=0 FANOUT_ADVANCE_US=10500 TICK_END_SKIP=0 \
  chrt --batch 0 taskset -c 0-3 "$SERVER"

# Referee
ulimit -Sn 65536
taskset -c 0-3 "$BOT" --host 127.0.0.1 --port 29502 --seed 188726638 \
  --bot-seed 713921 --threads 3 --terrain terrain.txt --transport udp \
  --mode hold --count 5850 --secs 300 --out hold.json
```

Run `python3 -B checks/traffic.py` in the submission directory to check the recorded thresholds, tick counts and map identities.

## Two minutes at 6,000 players

Two of [twelve local UDP trials](holds-slices.json) passed at 6,000 clients. These used **instant admission and a 120-second hold**. Nine trials missed the jitter limits. The referee voided the 6 ms trial because more than 1% of its loop iterations ran slowly. A five-minute hold after gradual admission is a separate test.

Each trial used [225bb0f](https://github.com/Spaceghost/mmo-server-challenge/commit/225bb0f24dd484a0c67e8aec49f6fde891d4df18) on the 14,032-cell rail layout from [526e95f](https://github.com/Spaceghost/mmo-server-challenge/commit/526e95f25800e924302bbd6c754c1268257cc9cc), seed 188726638. The first and last rows repeat the same control. The two rows marked *split* use one worker and two senders. All other trials used three workers sending inline. Both programs ran on CPUs 0–3. The referee always used the normal policy with three threads.

| Server policy | Server slice µs | Referee slice µs | Jitter p95 / p99 ms | Input p95 / p99 ms | Late USE | Verdict |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| BATCH | 2800 | 2800 | 85 / 235 | 85 / 112 | 0 | fail |
| BATCH | 500 | 2800 | 69 / 187 | 84 / 109 | 0 | fail |
| BATCH | 500 | 500 | 51 / 78 | 79 / 94 | 0 | fail |
| OTHER | 500 | 500 | 97 / 161 | 84 / 110 | 13 | fail |
| OTHER | 500 | 2800 | 31 / 55 | 78 / 94 | 0 | pass |
| BATCH | 100 | 100 | 431 / 640 | 108 / 175 | 168 | fail |
| OTHER | 100 | 100 | 105 / 218 | 90 / 124 | 13 | fail |
| BATCH | 1200 | 1200 | 33 / 45 | 76 / 88 | 0 | pass |
| OTHER | 6000 | 6000 | 1902 / 2001 | 98 / 150 | 31 | void |
| BATCH *split* | 2800 | 2800 | 55 / 207 | 96 / 132 | 9 | fail |
| BATCH *split* | 500 | 500 | 97 / 185 | 105 / 140 | 4 | fail |
| BATCH | 2800 | 2800 | 78 / 239 | 83 / 113 | 0 | fail |

Across all twelve runs the referee counted 173,319,976 player ticks, no missed ticks or drops and 112,524,824 successful visibility checks. All 55,094 lock probes passed. Of 1,231,915 USE replies, 238 arrived late and none went unanswered. Both passes had zero late replies.

In the two passes, server threads spent an average of 21.7% and 20.4% of the sample runnable and waiting for CPU time. In the two controls the figures were 26.0% and 25.9%. The archive includes per-thread scheduling counters, queue timings, host load and the complete referee reports. The shared host's load changed during the sweep. One pass per configuration is too little evidence to change the default.

### Reproduce the two passes

Use the five-minute commands above with the 14,032-rail map, the specified binary and the following changes. The test host used Linux 7.1.10 and util-linux 2.42.4. The `-T` values here are in **nanoseconds**. The time slice applies to the launched process and its threads. Both policies ran at ordinary priority.

| Jitter p95 / p99 ms | Replace server launch prefix with | Replace referee launch prefix with |
| --- | --- | --- |
| 31 / 55 | `chrt -o -T 500000 0 taskset -c 0-3` | `chrt -o -T 2800000 0 taskset -c 0-3` |
| 33 / 45 | `chrt -b -T 1200000 0 taskset -c 0-3` | `chrt -o -T 1200000 0 taskset -c 0-3` |

Use `--mode hold --count 6000 --secs 120 --warmup instant`, with a fresh server and a different output file for each trial.


## Checking the revised quays over UDP

Only **one of [28 local trials](holds-crossings.json)** passed. That was a two-minute test at 6,000 players after instant admission. The same settings failed on the repeat. No five-minute trial passed. The new paths reduce peak traffic in the replay. These runs give no evidence of a higher live score.

All 28 trials used the server, referee, bot seed and two scheduling profiles from the [short holds above](#reproduce-the-two-passes). The server collected input up to 10.5 ms early, used shared rows and sent every snapshot inline. Both processes shared the same four CPUs. The tables show **p95 / p99 tick jitter in ms**. Unmarked results failed. The host also ran other jobs, and the archive includes CPU and I/O pressure sampled during each trial.

### Five minutes after gradual admission

Both programs used three threads for traffic. The first column of measurements uses OTHER with a 500 µs server slice and 2,800 µs for the referee. The second uses BATCH on the server with 1,200 µs for both processes. Each column ran from top to bottom.

| Map | Players | Cart seed | OTHER | BATCH |
| --- | ---: | ---: | ---: | ---: |
| First | 6,000 | 188726638 | 86 / 282 | 925 / 1395 |
| Revised | 6,000 | 188726638 | 214 / 616 | 50 / 298 |
| Revised | 6,000 | 718494030 | 83 / 235 | 2001 / 2001 (void) |
| Revised | 6,250 | 188726638 | 133 / 292 | 1101 / 2001 |
| Revised | 5,850 | 188726638 | 82 / 196 | 1838 / 2001 (void) |

The 50 ms p95 result fails the strict limit. In the two void runs the referee exceeded its slow-loop allowance. The 2,001 ms values are the last [histogram bucket](../../../../crates/bot/src/metrics.rs). The referee counted 125,111 fewer player ticks than expected (0.349%) at 6,000 players and 120,980 fewer (0.346%) at 5,850. Neither run showed gaps in the packet sequences.

### Repeating the 6,000-player test

For the next eight runs, admission was instant, the hold was 120 seconds and the cart seed was 188726638. Both programs used OTHER. Run the first column downwards, then the repeat column upwards. The CPU lists give the server first and the referee second.

| Workers + referee threads | Allowed CPUs | First | Repeat |
| --- | --- | ---: | ---: |
| 3 + 3 | 0–3 / 0–3 | 175 / 302 | 36 / 217 |
| 2 + 2 | 0–1 / 2–3 | 131 / 264 | 131 / 307 |
| 3 + 3 | 0–2 / 1–3 | 102 / 381 | 53 / 88 |
| 2 + 2 | 0–3 / 0–3 | 47 / 64 (pass) | 139 / 311 |

In the passing run, input latency was 87 / 99 ms. All 8,577,978 visibility checks passed. The two-worker configuration on CPUs 0–3 also ran six times for 300 seconds.

| Players | Cart seed | Instant admission | Gradual admission |
| ---: | ---: | ---: | ---: |
| 6,000 | 188726638 | 138 / 317 | 2001 / 2001 |
| 6,250 | 188726638 | 2001 / 2001 | 1061 / 1472 |
| 6,000 | 718494030 | 209 / 507 | 1702 / 1840 |

The six longer runs delivered 219,337,315 player ticks with zero missed ticks or drops. Of 1,566,486 USE replies, 400 came late. The referee counted 19 unexpected rejections, all in one 6,250-player run. This counter combines USE and layer changes.

### Checking the clock as well as the sequence

The final four 120-second trials had one worker and two or three referee threads. At 6,000 clients they fell **28.5–30.4%** short of the expected player ticks. The packet sequences stayed consecutive. A server that completes too few ticks per second can fail this way even over lossless loopback. [The archive check](../../checks/traffic.py) uses the larger of the sequence gaps and the shortfall against the wall clock in each run.

Across all 28 trials the referee counted 736,099,943 player ticks, 472,894,597 successful visibility checks, 228,925 successful lock probes and zero drops. There were 1,157 late replies to 5,375,906 USE requests and 418 unexpected rejections. The four single-worker trials accounted for 395 of these. Every USE received a reply. The archive includes the two void trials and all four single-worker trials.

To reproduce a trial, use the commands in [Five minutes on four shared CPUs](#five-minutes-on-four-shared-cpus) with the recorded worker count, thread count, CPU lists and scheduling prefixes. Add `--warmup instant` only for instant admission. The first row of the gradual comparison uses `--earlier` on the terrain generator. The remaining rows use the checked-in map. Keep the server and referee on identical terrain and start fresh processes for every hold.
