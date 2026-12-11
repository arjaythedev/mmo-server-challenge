# What it takes to replicate 200,000 players

Hell Casino publishes one authoritative f32 simulation at 20 Hz. Its challenge server encodes each subject's exact 13-byte position record once per tick and copies those bytes to the eligible recipients. A compressed rendering protocol is an option for a separately negotiated production client. The frozen v1 referee still requires the exact movement, visibility, frame layout, order and tick rate. [Challenge core](https://github.com/arjaythedev/mmo-server-challenge/blob/39fd6b042a6052dd4273ca612b23392121e29270/docs/CORE.md) · [Wire protocol](https://github.com/arjaythedev/mmo-server-challenge/blob/39fd6b042a6052dd4273ca612b23392121e29270/docs/PROTOCOL.md)

## What Massdrift does

Massdrift represents its 3D universe with 64 bits per axis. For each observer it computes the relative position of a subject, chooses a scale from the distance, and sends three 21-bit coordinates in one 64-bit word. One bit signals an optional packed rotation. The distant ship can tolerate a larger world-space error for a given angular error. Each batch carries an ordered list of entity IDs with scale and presence flags. The position, state and effects columns follow that order, so the decoder knows which entity consumes the next item without reading another ID. Rotation uses the smallest-three quaternion representation. [Distance and precision, 3:13](https://www.youtube.com/watch?v=nhud3vYKK3g&t=193s) · [Field layout, 7:16](https://www.youtube.com/watch?v=nhud3vYKK3g&t=436s) · [Optional fields, 9:50](https://www.youtube.com/watch?v=nhud3vYKK3g&t=590s)

The video works out 28 → 12 bytes for position and 44 → 16 with rotation. Its 225 → 82 Gbit/s is a projection for 16,000 ships seeing each other. There are 255,984,000 directed observer/subject pairs excluding self. At about 2.5 full updates/s those sizes reproduce the quoted rates. Generating each observer's coordinates spends CPU and still leaves quadratic work in a dense encounter. [Results, 12:05](https://www.youtube.com/watch?v=nhud3vYKK3g&t=725s) · [CPU trade-off, 14:14](https://www.youtube.com/watch?v=nhud3vYKK3g&t=854s)

## How much the referee requires

For a steady population N with mean K near neighbors and F additional far neighbors, the minimum position rate is N × (20K + 5F) records/s. Egress is at least 8 × N × [13 × (20K + 5F) + 20 × 42] bits/s. The 42 bytes are a single UDP DATA wrapper and the mandatory TICK_END per player/tick. Add STATE framing, extra wrappers on segmented ticks, reliable traffic, IP/UDP and link overhead to size a deployment. Hysteresis, enters, reconnects and hotspot convergence also add work. [Recalculate with budget.py](budget.py)

| Population and distribution | Mean near / extra far | Position records/s | Minimum datagrams/s | Optimistic v1 egress |
| --- | ---: | ---: | ---: | ---: |
| 100,000 uniform | 7.82 / 61.97 | 46.62M | 2M | 5.52 Gbit/s |
| 200,000 uniform | 15.64 / 123.93 | 186.50M | 4M | 20.74 Gbit/s |
| 250,000 uniform | 19.55 / 154.92 | 291.41M | 5M | 31.99 Gbit/s |
| 200,000 all within 50 units | 199,999 / 0 | 799,996M | 4M | 83.20 Tbit/s |

Uniform assumes independent uniform positions in the 10,000-unit square and includes map edges. The mandatory hotspot deliberately breaks that assumption. At 1,400 application bytes/datagram a best-case v1 tick fits at most 26,773 STATE rows across 255 segments (254 × 105 + 103, with TICK_END in the last one). That limit alone excludes a single all-near crowd of 200,000. The scoring c6in.2xlarge has four physical cores, eight hardware threads, 16 GiB, no GPU, and 12.5 Gbit/s baseline network bandwidth. A distributed design and a burst network rate cannot establish a single-box challenge score. [AWS instance specifications](https://docs.aws.amazon.com/ec2/latest/instancetypes/co.html)

## A rendering packet for a production client

The codec fixture uses the original 2D orthographic view at 1.25 canvas pixels per unit. For a quantization step q, its worst positional error is √2 × q/2 × pixels-per-unit. The two tiers bound the fixture's displacement to 0.028 and 0.221 pixels. The shipping first-person Doom map uses a perspective camera. On-screen error there also depends on depth and field of view. Exact f32 authority and v1 visibility are shared by both views. [Browser camera](../../web/world.js) · [Bend encoder](codec.bend)

A roster binds a block ID and epoch to up to 32 slots in one half-open 256 × 256 tile. An absolute tick block has six little-endian u32 words followed by three densely packed columns. Bits are written least-significant first, slots are visited in ascending order, and each column ends at a byte boundary.

| Field | Contents |
| --- | --- |
| Header, 24 bytes | tick, block ID, roster epoch, present mask, near mask, flag mask |
| Base positions | 20 bits per present slot, 10 high bits of fine X and 10 of fine Y |
| Near refinement | 6 bits per near slot, 3 low bits of fine X and 3 of fine Y |
| State flags | One byte per flagged slot. A present slot without the bit has zero flags. |

The fine coordinate is floor((position − tile origin) × 32), in 0…8191. Decode to the center of each quantization bin. Near and flag masks must be subsets of the present mask, which must be a subset of valid roster slots. Size is 24 + ceil(20S/8) + ceil(6H/8) + F bytes for S present, H near, F flagged. For 32/16/4 it is 120 bytes against 425 for one v1 STATE frame. For 1/1/0 it is 28 against 22. A full 32/32/32 block is 160 bytes. These are codec bytes and exclude outer transport and roster traffic.

Proposed transport semantics for deploying the encoder:

- Install a reliable ordered manifest with block ID u32, epoch u32, tile X/Y u16, validity mask u32, and one absolute u32 ID per occupied slot. A full roster is 144 bytes before framing. Send explicit ID/position updates until that client ACKs the manifest. On a tile crossing or slot reuse, bind the new membership to a new epoch. A roster change carries removals, and only one roster epoch owns an entity for a given tick.
- Reject an unknown epoch, an invalid mask, a length mismatch or nonzero padding. Drop duplicate/stale blocks by (block, epoch, tick) using modular sequence comparison within the half-range. If a manifest is missing, request or retransmit it over the reliable channel. Each data block is absolute. Losing it costs the selected updates until their next scheduled refresh. Reliable enter/leave controls membership. Absence of a position in a partial tick retains the last position.
- Put complete blocks in datagrams within the 1,400-byte cap, including transport and framing. Measure all bytes per recipient. Select explicit-ID records for sparse or fast-changing rosters when their total cost is lower. The break-even test over a time window is (raw payload − compact payload) > manifest + ACK + bootstrap + extension framing. Track roster changes per recipient, bootstrap duration, and the count of updates dropped for unknown epochs.
- Share the high bits and refinements per subject/tick. Each viewer chooses masks and tiers. A CPU worker can classify a whole tile from distance bounds when every member is on the same side of a threshold. Boundary tiles still need exact per-subject tests. Popcount and prefix sums give column offsets without pointer chasing.

The encoder and independent JS decoder exercise the payload today. Manifest installation, feedback, recovery and the production transport above are a design. [Decoder and 2,052 mask fixtures](verify.mjs)

## CPU and GPU experiment

Bend 2.0.40 generated native CPU and CUDA code from the same source. One measured pass encodes 4,096 distinct 32-subject blocks (131,072 updates), half near with four optional flags per block. Both modes start with the same f32 world-space fixtures. Raw writes the exact v1 STATE frame. Compact pays for quantization and packing. A host checksum reads every returned byte. CPU and GPU produced identical checksums for all 23 inputs within each format. [Benchmark source](bench.bend) · [Bend backend guide](https://github.com/bendlang/bend/blob/v2.0.40/guide/GUIDE.md)

| Format | Bytes/pass | i7-9700K, four CPU threads, median / p95 | Quadro P4000, CUDA 12.6, median / p95 |
| --- | ---: | ---: | ---: |
| v1 STATE | 1,740,800 | 13 / 17 ms | 38 / 62 ms |
| Compact | 491,520 | 9.5 / 16 ms | 24 / 32 ms |

Wall time covers fixture generation, encoding, materialization and checksum on this shared host. Timings use 20 samples after three warmups and nearest-rank p95. The GPU generates inputs on-device. Copying a real simulation snapshot to the device is additional work. The CPU led both workloads here. Avoiding 1.25 MB of output per pass also reduced checksum and memory traffic. This comparison cannot isolate the ALU cost of packing or establish full-server throughput.

From the submission directory, with Bend 2.0.40 and a supported native C compiler:

```sh
bend research/fanout/codec.bend -o /tmp/meteor-codec.mjs
node research/fanout/verify.mjs /tmp/meteor-codec.mjs
bend research/fanout/bench.bend -o /tmp/meteor-fanout
/tmp/meteor-fanout raw +RTS --threads 4 --gpu off
/tmp/meteor-fanout compact +RTS --threads 4 --gpu off
# With the native CUDA toolchain and a supported NVIDIA device
/tmp/meteor-fanout raw +RTS --threads 4 --gpu 2GB
/tmp/meteor-fanout compact +RTS --threads 4 --gpu 2GB
python3 research/fanout/budget.py 200000
```

## Engineering budget for one shared 200,000-player world

A production workload with 16 near and 112 extra far per viewer implies 44 scheduled updates/tick, 176M/s in total. Assume four stable 32-slot blocks per viewer/tick, each with 4 near and 7 scheduled far slots, and a flag on one in eight scheduled slots. Four headers plus columns cost about 226 bytes per viewer/tick, versus 581 for one 44-row v1 STATE frame. Four million datagrams/s at 226 + 21 DATA + 21 TICK_END + 28 IPv4/UDP bytes gives about 9.47 Gbit/s before link framing, manifests, reliable traffic, extra game events and retransmission. The comparable one-frame v1 estimate is 20.83 Gbit/s including the same outer headers. Real block occupancy and the rate of tile crossings determine which layout wins.

As a sizing exercise, 16 production gateways with 12,500 recipients each get 250,000 outgoing datagrams/s and 11M scheduled records/s per gateway. Four effective core-seconds/s dedicated to replication would allow 364 ns per record, or 182 ns with 2× headroom, before accounting for candidate tests that produce no record. Extra cores or separate machines must cover simulation, networking, and client input. This example assumes bounded local density in a single world. At 128 visible subjects, storing just one u32 ID per relation costs 102.4 MB across all viewers. All-near visibility at 200,000 would take about 160 GB for those IDs alone. Size the hottest worker from measured candidate/selected ratios, occupancy percentiles, and peak resident memory. The current entry has 65,536 generation-checked session slots. Beyond that, the production design would need a larger identity space or multiple authorities. [Measured capacity](../scaling/README.md)

1. A single writer advances each authoritative region once. Publish a tick-stamped immutable position/grid snapshot after movement. Exchange a visibility halo of at least 155 units around region borders with enough margin for a tick of motion (5 units). Use a tick-boundary ownership handoff and session generation when players cross a boundary. Every gateway receives the relevant halo for its viewers. One player's port or gateway never decides who they see.
2. Hell Casino's native workers share the immutable grid and dynamically claim whole UDP ports. Within a tick, each recipient, its reliable queue, visibility history and transmit buffer have one writer. Give it contiguous active subject indices per cell and per-tick reusable state rows. Balance work by candidate and emitted rows per viewer. Measure skew when all chasers gather. Per-view history is proportional to actual visible pairs and can itself become quadratic.
3. Use absolute 50 ms deadlines. An initial **target** partition is 3 ms intake, 5 ms movement/index, 15 ms classification, 12 ms packing, 7 ms UDP drain, 8 ms slack. Measure end-to-end tick and input p99 independently because phase percentiles cannot simply be added. Count stale jobs, missed deadlines, send-queue pressure and bytes delivered. Preserve exact near/far deadlines under overload. Reject a change when a valid referee hold regresses.
4. A production GPU experiment should upload shared tile arrays and viewer lists once per tick, write compact contiguous buffers, return length/offset tables and bytes, and account for queueing, host/device copies and scatter to sockets. Compare end-to-end tail latency against the CPU using identical live traces, including sparse and dense scenes and epoch churn. Keep the CPU backend if the real transfer and socket costs consume the measured gain.
5. On the official single box test ordinary UDP batching first, then same-destination GSO for multi-datagram ticks and io_uring multishot receive with provided buffers where supported. GSO cannot combine unrelated recipients into one on-wire delivery. Reserve kernel time and measure received UDP drops, application drops and p99 on a separate referee host. AF_XDP and other kernel-bypass APIs fall outside v1. [Submission rules](https://github.com/arjaythedev/mmo-server-challenge/blob/39fd6b042a6052dd4273ca612b23392121e29270/docs/CORE.md)

An earlier single-thread Meteor Relay build held visibility at 100% for 2,000 local players but failed timing (p95 90 ms, p99 476 ms). A separate diagnostic run pinned that server to one CPU and the referee to three. Over the last 6,000 instrumented ticks, median/p99 were 42.6/99.7 ms elapsed work, 14.4/21.1 ms thread CPU, and 35.9/84.0 ms elapsed inside sendmmsg. The send measurements include descheduling and kernel time. That run failed p99 jitter at 2,001 ms. This distinguishes local scheduling and delivery pressure from the computational cost of encoding. The optional probe interposes on the single server thread only. [Timing probe](tick_probe.c) · [Four-way live results](../shootout/README.md)
