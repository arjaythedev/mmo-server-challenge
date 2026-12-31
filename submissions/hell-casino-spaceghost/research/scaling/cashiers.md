# Traffic between cashier exchanges

These measurements use the previous sixteen-stop floor. See [The lower quays](quays.md) for the current map. To repeat the earlier experiments, use [c287df6](https://github.com/Spaceghost/mmo-server-challenge/commit/c287df6966c40c25eb9db9f1e51452b40d320f8e) in a separate checkout. Its terrain and routing tools match this page.

## The sixteen-stop floor

The cart visits sixteen public 100 × 100-unit exchanges. Their centers lie at 500, 3,500, 6,500 and 9,500 on both axes. Layer 0 covers the entire floor. Each exchange adds a layer 1 platform. Both layers share sight lines. The cart still follows the [seeded challenge rules](../../../../docs/CORE.md#terrain).

Reception desks are 400 units apart, at salon centers. Each desk between 1,500 and 4,800 units from the cart takes one party of up to twelve before the next round begins. Individual guests start within twelve units of the desk on each axis. The first arrivals leave space around the cashier. Across the five measured jumps in the [28,000-player replay](README.md#the-28000-player-replay), all 11,162 chasers reached their destinations in time.

### Route comparison

To separate geometry from CPU tuning, the [route driver](cashier_routes.rs) followed the referee’s flow field with 256 chasers for four jumps on each of 48 seeds. It sampled each unordered pair every 20 ticks. The weight is four for a pair at most 50 units apart and one for a pair farther out through 150 units, reflecting the two update frequencies. The mean sums the sixty samples in each leg. The peak columns use the busiest sample of each leg.

| Map | Mean weight per leg | 95th percentile peak | Worst peak | Fewest arrivals |
| --- | ---: | ---: | ---: | ---: |
| PR #3 `f71818a` | 689,678 | 20,584 | 23,353 | 256 |
| Sixteen exchanges | 671,805 | 19,482 | 21,236 | 256 |

This measures the pressure on the visibility index for the same starting distribution and target offsets. The full replay also includes boarding, other players, names and packet framing. Use the [reproduction commands](#reproduction) with seed stream 8314097216627.

A second comparison used a fresh stream of 72 seeds (114139878248533281) and the same four jumps per seed. The 100 × 100 exchanges had a 95th-percentile peak of 19,272. Halving the platform height gave 19,331, and halving its width gave 19,435. Insetting the outer rows and columns by 25, 50 or 150 units raised the worst observed peak from 21,226 to at least 25,882. The square exchanges kept the best 95th-percentile peak and at least 2,900 units between consecutive stops in this sample.

A third comparison tested 39 layouts on 24 further seeds (stream 278015811232250), including single rows, single columns, reduced grids and square widths from 25 to 250 units. All 256 chasers arrived on each of the 3,744 legs. Shrinking the sixteen exchanges to 25 × 25 trimmed four units from the 95th-percentile peak (18,683 versus 18,687), but raised the worst peak from 19,192 to 19,658 and left very little room to walk on a platform. The shipping layout keeps the 100-unit square. Some smaller grids sent the cart only a few units on a jump. Those change the walking challenge.

In a separate test I used a flow field for each map to compare 152 approaches with railings, forks and offset piers against the open floor. A screen of 16 legs per map put the best peak on a route that left 20 of 256 chasers outside the target on one leg. On a fresh 192 legs each (seed stream 15383429312559), the open floor had a 95th-percentile peak of 19,118. The best of four alternatives with all chasers arriving had a peak of 19,137 and 0.7% more total weight. The final floor keeps every walkway open. The reproduction driver below compares **open** floors only.

### Checking the distance between exchanges

All chasers can arrive even when the cart barely moves. I tested a cross of five exchanges, one in the center and four 3,000 units away along the axes. On 480 jumps per map with 256 chasers, both layouts had perfect arrivals. The cross reduced mean pair weight from 674,788 to 640,963. But on **156 of 480 jumps** the cart returned to the same exchange as its path reflected off a world boundary. Its shortest move was 5.73 units. The sixteen exchanges averaged 2,982.75 units and never fell below 2,902.63.

At 28,000 players the cross lowered mean traffic on all four routes and raised the busiest second on two, including [Subota’s route](https://github.com/arjaythedev/mmo-server-challenge/pull/18#issuecomment-8000132092). I kept the sixteen exchanges. The route test in [checks/replay.py](../../checks/replay.py) now checks displacement as well as arrivals.

| Seed | Mean Gbit/s, sixteen → five | Busiest second Gbit/s, sixteen → five |
| --- | ---: | ---: |
| 321857849 | 24.851 → 22.453 | 42.702 → 39.560 |
| 718494030 | 23.807 → 23.736 | 39.084 → 41.986 |
| 627183023 | 24.483 → 23.420 | 40.897 → 39.269 |
| 390247388 | 23.937 → 23.074 | 38.937 → 39.688 |

Each [gradual replay](README.md#gradual-admission) delivered all 168 million tick markers during the final 6,000 ticks. All 11,162 chasers arrived at each of five checks. Rates include IPv4 and UDP headers at a simulated 20 Hz.

<details>
<summary>Repeat the distance comparison</summary>

From the submission directory, build the [route driver](build_nav.py) with the [reproduction commands](#reproduction). Run the following comparison.

```sh
python3 -B - <<'PY'
from pathlib import Path
cross = Path("build/stock-nav/cross")
cross.mkdir(exist_ok=True)
cells = [["1"] * 400 for _ in range(400)]
for x, y in [(200,200), (80,200), (320,200), (200,80), (200,320)]:
    for row in cells[y-2:y+2]:
        row[x-2:x+2] = "3333"
rows = ["free 3", "hotspot 2", *map("".join, cells)]
(cross / "terrain.txt").write_text("\n".join(rows) + "\n")
PY
build/stock-nav/routes 120 4 7719395517820 terrain.txt build/stock-nav/cross/terrain.txt > build/stock-nav/check.csv
```

The last column is distance in world units between consecutive cart positions. For the full replays set `CROWD_NAMES=1` and repeat the gradual run with each seed. For the cross, use absolute paths to the server, driver and tick trace, change directory to `build/stock-nav/cross` and set `CASINO_REFERENCE_MAP="$PWD/terrain.txt"` there so both sides use the same map.

</details>

### Short piers at full population

The open floor also won a second test against four layouts with short piers between exchanges. The route model predicted a 6–11% reduction in the **mean** of the per-leg peaks. In the 28,000-player replay every candidate raised the **busiest second**. One also missed two arrivals. Only six of the 256 terrain cells in a salon are completely clear of walkable Doom sectors. Adding these barriers would have blocked playable space.

| Floor | Mean peak pair weight | Mean Gbit/s | Busiest second Gbit/s | Missed arrivals |
| --- | ---: | ---: | ---: | ---: |
| Open | 435,964 | 23.534 | 35.151 | 0 |
| Parallel (26, 6, 5, 1) | 409,765 | 24.004 | 36.916 | 2 |
| Outer post (36, 6, 6, 1) | 389,286 | 23.165 | 36.108 | 0 |
| Outer post (32, 10, 6, 1) | 390,025 | 23.275 | 36.176 | 0 |
| Inner post (32, 14, 6, −1) | 396,874 | 23.386 | 37.677 | 0 |

The second column samples 1,280 chasers over 64 jumps (16 seeds from stream 77782830445), with a fresh flow field for each layout. All arrived in that test. The last three columns use the [fixed-load replay](README.md#four-routes-at-fixed-load) with seed 627183023, 40% pursuit, 1,200 warmup ticks and 4,800 measured ticks. The replay includes other passengers, names, framing and IPv4/UDP headers. Each run produced 134,400,000 tick markers and checked 11,162 chasers at each of four stops. A single route cannot establish how often a different floor would win.

<details>
<summary>How the experimental maps were built</summary>

The experimental loader allowed blocked cells (`0`) on foot. Each tuple gives the start, length, pitch and offset in cells. With an exchange at (20,20), block (20+i,20+j) for i in the indicated span and j from −13 to 13 congruent to the offset modulo pitch. An outer post adds (start+length,j−4) for j ≥ −10 in relative coordinates. An inner post adds (start−1,j−2) for j > −13. Also reflect (i,j) to (119−i,−1−j), repeat at 120-cell intervals between exchanges and transpose for vertical journeys. Leave the central two by two cells of each salon open. These were isolated experiments. The release loader still requires an open floor.

</details>

## Earlier nine-exchange layout

The comparisons below used the previous nine public 175 × 175-unit exchanges and a 3,500-unit boarding radius unless the table specifies another configuration.

## Fixed-load comparison

The previous release at `5c5de38` used 300-unit exchanges and picked each party’s desk independently from a 400-unit grid within 3,000 units of the cart. Both releases send the same required STATE format, HOTSPOT and tick markers. The in-process replay uses the referee’s walking planner, a fixed boarding clock, 40% pursuit, two minutes of warmup and five measured minutes. Demand includes a 28-byte IPv4/UDP header per datagram at 20 Hz. [Replay counters](cashier-results.json)

| Players | Exchange width | Boarding radius | Mean Gbit/s | Busiest second Gbit/s | Peak datagrams/s | Process CPU ms/tick¹ |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 22,500 | 300 | 3,000 | 15.766 | 25.203 | 2,543,645 | 36.290 |
| 22,500 | 175 | 3,500 | 15.477 | 25.017 | 2,523,386 | 35.817 |
| 22,500 | 175 | 4,000 | 15.477 | 24.950 | 2,516,308 | 36.072 |
| 28,000 | 300 | 3,000 | 24.338 | 38.872 | 3,824,090 | 51.010 |
| 28,000 | 175 | 3,500 | 23.904 | 38.795 | 3,810,012 | 50.397 |
| 28,000 | 175 | 4,000 | 23.900 | 38.708 | 3,802,339 | 50.317 |

¹ Process CPU sums time across threads and includes the local driver. All six runs produced every expected tick marker, with 8,976 of 8,976 chasers and 11,162 of 11,162 chasers reaching all five cashiers at the two loads. These counters measure encoded traffic. The official AWS hold measures delivery timing on the competition machines and establishes the qualifying score.

## The first cashier

A separate 22,500-player replay crossed exchange width with the boarding policy. The fixture admitted 100 players per tick. By tick 240 the full population had joined. Measurement covered the final 960 ticks of the first minute. All five trials used the same hotspot seed and the same boarding RNG clock. The chaser check occurred one second before the cart's first move.

| Exchange width | Boarding radius | Desk assignment | Mean Gbit/s | Busiest second Gbit/s | Chasers in range |
| ---: | ---: | --- | ---: | ---: | ---: |
| 300 | 3,000 | Independent | 9.599 | 13.340 | 8,976 / 8,976 |
| 175 | 3,000 | Independent | 9.599 | 13.340 | 8,976 / 8,976 |
| 175 | 3,500 | Rotating | 8.389 | 13.094 | 8,976 / 8,976 |
| 300 | 4,000 | Rotating | 7.353 | 13.071 | 8,976 / 8,976 |
| 175 | 4,000 | Rotating | 7.353 | 13.071 | 8,976 / 8,976 |

The shipping desk layout reduced mean demand by 12.6% in this window. Platform width alone made no difference on this initial cashier placement.

## Live UDP at 4,000 players

The unmodified referee ran five-minute holds with two server cores and two generator cores. All configurations used the same hotspot and bot seeds within each comparison. The game takes the boarding RNG seed from the live clock, and the referee recorded slightly different numbers of chasers across holds. The previous release and the 4,000-unit trial ran back to back on the second seed. Arrival percentages below give the worst of the five one-minute checks. [Referee counters](cashier-results.json)

| Hotspot seed | Exchange width | Boarding radius | Received IPv4 bytes/player/s | Delivered Hz | p95 / p99 jitter | Lowest chaser arrival | Server CPU s² | Verdict |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 2701103229 | 300 | 3,000 | 17,051 | 20.011 | 10 / 21 ms | 99.68% | 132.3 | pass |
| 2701103229 | 175 | 3,500 | 16,705 | 20.016 | 11 / 20 ms | 99.57% | 132.7 | pass |
| 2701103229 | 175 | 4,000 | 16,271 | 20.015 | 18 / 50 ms | 99.56% | 132.4 | pass |
| 1839242640 | 300 | 3,000 | 18,127 | 20.015 | 10 / 18 ms | 99.62% | 133.5 | pass |
| 1839242640 | 175 | 3,500 | 16,951 | 20.014 | 9 / 18 ms | 99.18% | 132.9 | pass |
| 1839242640 | 175 | 4,000 | 16,633 | 20.021 | 26 / 44 ms | 99.05% | 133.1 | pass |

² CPU includes connection warmup. Raw receives include protocol traffic and IP/UDP headers. The referee’s leaderboard byte tie-break uses its own accounting. Local runs share a host and cannot identify the source of jitter in the archived AWS run.

## Separating platform size and boarding

Each hold below used 4,000 players, five minutes and the same second pair of seeds. Boarding radii and desk spacing are in world units. The previous binary served the two rows with independent desk assignment. The other rows use the compressed terrain lookup.

| Platform width | Boarding radius | Desk spacing | Desk assignment | IPv4 bytes/player/s | p95 / p99 jitter | Server CPU s | Worst arrivals |
| ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: |
| 300 | 3,000 | 400 | Independent | 18,127 | 10 / 18 ms | 133.5 | 99.62% |
| 175 | 3,000 | 400 | Independent | 16,826 | 14 / 23 ms | 134.3 | 99.55% |
| 300 | 4,000 | 200 | Rotating | 17,489 | 17 / 27 ms | 132.3 | 99.24% |
| 175 | 4,000 | 200 | Rotating | 16,633 | 26 / 44 ms | 133.1 | 99.05% |
| 175 | 3,500 | 400 | Rotating | 16,951 | 9 / 18 ms | 132.9 | 99.18% |

At a fixed 4,000 players on seed 1839242640, the 3,500-unit desks delivered 16,951 IPv4 bytes per target per second at 18 ms p99. The wider desks saved another 318 bytes/player/s and measured 44 ms p99. We selected 3,500 units to preserve more of the timing budget. All these five-minute holds passed the stock referee.

## Cashier routes and terrain lookups

In a model with 256 chasers, each leg started with passengers spread within 300 units of the previous cart. They followed the stock flow field to the new cashier and then walked to individual positions. Samples once a second weighted near pairs by four and far pairs by one. Across 48 held-out seeds and 192 jumps, the smaller squares cut mean weighted pair counts by 7.2% and the 95th percentile of per-jump peaks by 23.4%. Mean pair counts fell on 39 seeds and matched on two. Both sizes recorded 49,152 arrivals on time. A diagonal layout reduced the mean further but raised the per-jump peak. Squares of 150 and 175 units had nearly identical pair counts. Initial placement needed the specified nearest-cell fallback less often with the 175-unit squares. [Layout comparison](cashier-results.json) · [Model source](cashier_routes.rs)

On another 10,000 seeds, the stock generator used the initial fallback 344 times on the compact map and once on the previous map. Counting the full selection loop, later jumps averaged 40.9 candidate draws on the compact map and 23.7 on the previous one. Across initial placements and jumps, the selection took 1.56 µs and 0.91 µs respectively. It runs once per minute. All 100,000 subsequent compact-map jumps covered the full 3,000 units, and the cart visited all nine venues. With seed 22771 the live server reported the same fallback center as the referee, (4712.5, 1712.5). The server reads the map file and retains one copy of each distinct platform row. The shipped map takes 800 bytes of row offsets and 100 bytes of platform bits, plus one pointer. The loader uses temporary storage while reading the text file. The previous map table took 20,000 bytes. The shipping desk indices take 648 bytes. The previous build used 1,250 bytes and the 4,000-unit trial used 3,362.

On the same 300-unit map, an isolated lookup benchmark took 3.41 ns per platform query on the old implementation and 3.03 ns on the new one. Searching for the nearest eligible cell after a missed draw took 116.1 µs and 1.96 µs respectively. These are medians of five CPU-time measurements on an i7-9700K with GCC 16.2.1. The lookup check covers every cell, both neighboring floats at every cell boundary, and an independent row-major nearest-center search. [Terrain check](../../checks/terrain.c) · [Measurements](cashier-results.json)

## Earlier 300-unit exchanges

Release `5c5de38` used nine 300 × 300-unit cashier exchanges on a continuous 10,000 × 10,000-unit floor. The seeded hotspot algorithm moves the chip cart every minute and accepts destinations on those exchanges. Every cell is walkable on foot. A passenger can also step onto a cashier platform inside an exchange. Layer changes preserve visibility in both directions. Reception desks within 3,000 units of the current cart take boarding parties of up to twelve. [Challenge terrain rules](https://github.com/arjaythedev/mmo-server-challenge/blob/6df619e9f5155a57cbf3c3f9f25cf39c335bbe8f/docs/CORE.md#terrain) · [DOORBUSTER’s Grand Concourse](https://github.com/miniminh/mmo-server-challenge/commit/effe7f350b3c1dde28bbd970a9ea89cf2fa60f58)

For a pair that stays within 50 units, the core requires 20 exact position records per second in each direction. At 50–150 units it requires at least five. Each record costs 13 payload bytes. Exchanges one hotspot jump apart change where groups of players converge in transit. Once the chasers gather at the cart, the full update cost still applies. The server sends every required coordinate and the normal HOTSPOT frames. The private TICK_END value 0x80 tells a passenger the platform is accessible. Compact tips take priority on that tick. The platform map takes 20,000 bytes in memory. Storing the terrain layer in existing padding keeps the player record at 192 bytes.

### Local stock referee

Three 2,500-player runs on separate server and load-generator CPU pairs used the unmodified referee, identical hotspot and bot seeds, and five minutes at full population. All three passed with 100% sampled visibility, zero missed ticks and zero disconnects. Received IPv4 includes 28 bytes of IP and UDP headers per datagram.

| Layout and boarding | Received IPv4 bytes/player/s | First chasers within 300 | Tick jitter p95 / p99 |
| --- | ---: | ---: | ---: |
| Open floor | 11,888 | 681 / 971 | 8 / 14 ms |
| Exchanges, original boarding | 10,484 | 451 / 1,009 | 9 / 15 ms |
| Exchanges, nearby boarding | 12,261 | 1,001 / 1,002 | 9 / 14 ms |

Nearby boarding cost 3.1% more traffic than the open floor on this seed. It brought 99.6%–99.9% of chasers within 300 units at every jump. On the exchange map, worldwide boarding left the first wave below the 50% arrival requirement. The 2,500-player measurements preceded a packing change that restored the player record to its original size.

The 300-unit release passed a separate five-minute stock hold at **4,000 players** on two server cores and two generator cores. It delivered 20.011 tick markers per target player per second. Tick jitter was 10 ms p95 and 21 ms p99, sampled visibility was 100.000%, and the referee recorded 0 missed ticks and 0 disconnects. Chaser arrival rates were 99.7%–99.9% across five jumps. [Stock results and seeds](cashier-results.json)

Before changing boarding, two 1,500-player trials isolated the map using a fixed reception RNG. Across the two complete hotspot periods on each seed, the venues cut the busiest one-second block of STATE rows by 41.5% and 23.4%. Mean row counts rose by 2.5% and 6.5%. At 4,000 players on a third seed, four complete periods averaged 246,536 rows per tick on the open floor and 199,292 at the venues. The busiest second fell from 623,991 to 366,746 rows per tick. Both five-minute trials had 100% sampled visibility and zero disconnects. With one CPU for each server and one for each load generator, both failed jitter. The first wave reached the open hotspot at 35% and the venue hotspot at 36%. Across subsequent samples, 98.8% to 99.9% reached the hotspot on the two maps. These instrumented trials use the original boarding policy. [Per-period arrivals and counters](cashier-results.json)

In a separate model, 256 chasers followed the referee’s flow fields between successive hotspots. The model counted nearby and far pairs once per second and weighted them 4 to 1 for the two update rates. Across 32 held-out seeds and 128 jumps, the venues reduced the total weight by 11.5% and the 95th percentile of per-jump peak weight by 20.0%. Every modeled chaser finished within 300 units by the arrival check on both maps. This model excludes wanderers, network delivery and churn. An independent run of the upstream hotspot generator made 100,000 full 3,000-unit jumps on the venue map. Seed 22771 exercises the 1,000-draw initial fallback. The live server reported (4662.5, 1662.5), the nearest eligible cell center. [Measurements](cashier-results.json)

### At 22,500 players

The production binaries ran for 2,400 warmup ticks and 6,000 measured ticks. The fixed-clock driver steered 8,976 of 22,500 players using the stock navigation field toward the seeded hotspot and then toward individual spots within 300 units. The other guests followed the fixture’s ordinary waypoints. Both builds produced all 135,000,000 player ticks without gaps, partial snapshots or protocol errors. All 8,976 chasers reached each of the five measured hotspots on both maps.

| At 22,500 players | Open floor | Cashier exchanges |
| --- | ---: | ---: |
| Mean IPv4 demand at 20 Hz | 16.732 Gbit/s | 15.766 Gbit/s |
| Peak rolling second of IPv4 demand at 20 Hz | 44.751 Gbit/s | 25.203 Gbit/s |
| Peak datagrams per second | 4,265,113 | 2,543,645 |
| Exact position records | 45,300,787,394 | 42,743,101,224 |
| Process CPU milliseconds per tick, including driver | 37.452 | 36.145 |

The peak fell 43.7% and mean demand fell 5.8%. The earlier straight-line replay put the same open release’s peak at 12.632 Gbit/s on this seed. The crowd’s route changes the number of player pairs inside each visibility radius. No fixed player count follows from the NIC rate alone.

At **28,000 players** the same exchange build generated **24.34 Gbit/s on average and 38.87 Gbit/s at peak**. It produced all 168,000,000 player ticks. 11,162 guests chased the cart, with 55,810 arrivals in 55,810 measured chaser legs. These rates are calculated from the actual encoded datagrams at 20 Hz. The in-process replay omits kernel transmission, NIC queues and referee timing. AWS rates the c6in.2xlarge at 12.5 Gbit/s baseline and up to 40 Gbit/s while burst bandwidth is available. Both player counts need burst capacity on this trace. The official five-minute score remains 20,500. [Replay counters](cashier-results.json) · [EC2 bandwidth table](https://docs.aws.amazon.com/ec2/latest/instancetypes/co.html) · [Burst bandwidth](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-instance-network-bandwidth.html#available-instance-bandwidth) · [Official result](https://github.com/arjaythedev/mmo-server-challenge/pull/3#issuecomment-7577537204)

The release’s UDP batching stayed at 64 messages. On a fixed 22,500-player trace, doubling the batch and arena halved send calls, from 71,859 to 35,513. CPU work rose from about 144 to 145 ms per tick. A socket-wide segmentation default cut per-message control headers from 1,448,670 to 121,758 and took 144.46 ms per tick. Every trial delivered the same 12,189,687,860 UDP payload bytes to the receivers. [Kernel measurements](cashier-results.json)

## Reproduction

For the earlier 2,500-player stock hold, build the game and run these commands from the submission directory in separate terminals. The open comparison used 539a830, the same seeds and CPU sets, and the referee’s default open map. The casino’s ordinary boarding and game RNG use the live clock.

```sh
# Server terminal
BIND_ADDRESS=127.0.0.1 PORT=27680 HOTSPOT_SEED=3239080409 taskset -c 0,1 ./run.sh

# Referee terminal
ulimit -Sn 65536
taskset -c 2,3 ../../target/release/tide-bot --host 127.0.0.1 --port 27680 \
  --seed 3239080409 --bot-seed 2519185555 --transport udp --mode hold \
  --terrain terrain.txt --count 2500 --threads 2 --warmup instant --secs 300 --out build/stock-hold.json
```

The optional in-process replay links the chasers to the upstream referee’s walking planner. Run the [driver build](build_nav.py) from a challenge checkout with Python 3, Rust and GCC. It gets the paths of the referee's dependencies from Cargo. The competition build and runtime use only files in the submission directory.

```sh
python3 -B research/scaling/build_nav.py
taskset -c 0-3 env PORT=27616 BIND_ADDRESS=127.0.0.1 HOTSPOT_SEED=594494449 REPLAY_CLOCK=1 \
  CROWD=22500 CHASE_PERCENT=40 WARM_TICKS=2400 SAMPLE_TICKS=6000 \
  CASINO_REFERENCE_MAP="$PWD/terrain.txt" LD_PRELOAD="$PWD/build/stock-nav/replay.so" ./build/hellcasino
```

For the current live UDP tests, use the same terminals with `--count 4000 --secs 300`. The first hotspot and bot seeds were 2701103229 and 2492942619. The second pair used 1839242640 and 292739942. Set HOTSPOT_SEED in the server environment to match each referee run. To repeat the route model from the submission directory, build the referee libraries as above, then run the following commands.

```sh
git show f71818a:submissions/hell-casino-spaceghost/terrain.txt > build/stock-nav/prior-terrain.txt
build/stock-nav/routes 48 4 8314097216627 build/stock-nav/prior-terrain.txt terrain.txt > build/stock-nav/pairs.csv
gcc -std=c11 -O2 -Wall -Wextra -Werror -ffp-contract=off checks/terrain.c -lm -o build/check-terrain
./build/check-terrain
```

Set CROWD=28000 to reproduce the larger exchange run. For the first cashier window use WARM_TICKS=240 and SAMPLE_TICKS=960 at CROWD=22500. To reproduce the wider boarding trial, build with DESK_SPACING=200 and BOARDING_RADIUS=4000 in game.nelua. The independent-desk control used the previous executable and the 175-unit map. To compare an open release, run the same replay library and environment against that executable with CASINO_REFERENCE_MAP unset. The stock bridge also exposes a two-passenger check for the shared floor, platform edge and layer changes. [Cashier check](../../checks/cashiers.mjs)
