# Hell Casino under load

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

Short reliable replies now use 128-byte buffers. A staging message that outgrows 128 bytes moves to a 1,300-byte buffer and is committed as one numbered chunk. Its port reuses each size separately after acknowledgement. For snapshot storage, the server reserves at most one segment per pending reliable chunk, one per 105 STATE rows rounded up, and one for the tick end and optional tip. This halves the fixed transmit arena while preserving room for a single 255-segment snapshot.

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
CROWD=256 CHASE_PERCENT=100 TIGHT_CROWD=1 RECONNECT_TICK=80 REJECT_GSO=1 \
  AUDIT=1 WARM_TICKS=1400 SAMPLE_TICKS=120 \
  LD_PRELOAD="$PWD/build/scaling/replay.so" ./build/hellcasino
REPLAY_CLOCK=1 CROWD=20000 WARM_TICKS=2400 SAMPLE_TICKS=6000 \
  LD_PRELOAD="$PWD/build/scaling/replay.so" ./build/hellcasino
```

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

To exercise the reliable queue, start `./run.sh` on the default loopback port and run `python3 checks/reliable-window.py` from the submission directory. The test delivers MOVE before HELLO, holds acknowledgements through 40 numbered replies, and reconnects on the same socket.

The transport-only control uses the production UDP queues and 20,000 recipients on real local sockets. It sends one minimum-sized 42-byte tick per guest. The first three available CPUs serve the packets and the fourth drains the sockets. The control takes about twenty seconds.

```sh
cc -std=gnu11 -O3 -Wall -Wextra -Werror -pthread -I. \
  research/scaling/udp_floor.c linux.c -lcrypto -o build/scaling/udp-floor
ulimit -Sn 8192
PORT=19360 taskset -c 0,1,2,3 ./build/scaling/udp-floor
```
