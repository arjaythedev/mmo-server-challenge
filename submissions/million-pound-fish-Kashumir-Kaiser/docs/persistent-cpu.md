# Phase 3 — Persistent spatial workers and bounded sender overlap

Official target: AWS c6in.2xlarge, eight vCPU and 16 GB RAM, 20 Hz, 9k verified sustained; target 16k–20k. Do not extrapolate speedups from implementation or from a brief ramp.

## Persistent spatial ownership

TIDE_FANOUT=spatial-owned, alternative to affine-balanced (stable slot tiles), spatial (sort mutable references each tick), and rayon (default). One persistent Morton-ordered slot schedule is owned by the simulation thread. Scan authoritative cells to detect changes; stable two-pass 9-bit radix rebuilds only if a live slot joins, leaves, or changes cell. The 400x400 base grid fits the 18-bit Morton key. Buffers are retained. Each worker has an exclusive contiguous range with cuts keyed by (Morton cell, slot), not a temporary Rayon work-stealing task. Cuts are reused across changes and checked every TIDE_FAN_SPATIAL_REBALANCE=4/8(default)/16/32 ticks using smoothed per-view candidate and emitted-byte work hints. Rebalance when predicted maximum exceeds ideal by 25% and the new maximum improves at least 12.5%. Dense cells can split by slot to avoid assigning a whole crowd to one worker. A single expensive viewer remains indivisible. Exactly one visit per live slot; no worker owns a separate world or visibility subset.

Rayon broadcast uses the actual persistent worker index. The existing exclusive-view wrapper visits each slot once, all borrows end on join. Each worker flushes its own TLS UDP queues/cache without a second all-worker broadcast. Nearby viewers share a worker's grid working set and Phase 2 frame cache; this is a locality optimization, not an assumption of identical visibility.

## Bounded simulation / TX overlap

TIDE_TX_TICK_BARRIER=end (default) or pre-fanout. Only activates when async SPSC ring senders actually exist (TIDE_TX_RING>0 and --senders>0). The end control waits for every ring's completion after all producer flushes. The candidate instead permits tick N transmission to continue during the sleep, input, simulation, and immutable grid preparation for N+1. Immediately before the first N+1 fan-out publication, wait for all N completions. No N+1 packets can overtake N due to producer migration, and only one tick may be in flight. The ring capacity and normal full-ring backpressure remain intact. The final run-loop exit drains deferred work. All transmitted bytes, raw snapshots and framed bodies are owned by their queued plans. This never permits reading live mutable grid rows on a sender.

A previous tick's network completion can now fall outside that tick's server-work measurement. Compare referee end-to-end p99, delivery/drop and hold stability, not just the server fanout p99. The deferred barrier is included in the next fanout measurement. CPU contention can negate any overlap benefit.

## A/B

Use tools/bench.py named profiles:
- fanout-affine-balanced-indexed versus fanout-spatial-owned (then 4/16/32 interval variants).
- tx-ring-overlap-control versus tx-ring-overlap with the same nonzero --senders, ring capacity and all other settings.
- fanout-spatial-owned-overlap only after isolated measurements.
- Combine with tile-common-copy or tile-common-scatter using explicit --setting values after isolated holds.

Physical-core placement and further fused kernels are separate follow-ups. No assumed CPU numbering or SMT mapping. Record actual lscpu -e=CPU,CORE,SOCKET,NODE and inherited mask before testing. Keep real server thread count, bot placement, transport and network constraints identical across candidates.

Correctness: cargo test --release --locked --manifest-path submissions/million-pound-fish-Kashumir-Kaiser/Cargo.toml -p tide-server spatial_owned

Added stable radix, unchanged schedule reuse, per-slot uniqueness and worker ownership tests. Native compile and official benchmark not executed here.


## SMT-aware CPU placement and round completion barrier

TIDE_PIN_LAYOUT=off (default), physical, or split. Automatic layouts are opt-in and cannot be combined with nonempty manual TIDE_PIN_* CPU lists. Use the inherited sched_getaffinity mask and each allowed CPU's Linux sysfs thread_siblings_list. Intersect and validate reciprocal sibling groups. Never assume CPU IDs are contiguous or that adjacent IDs are physical siblings. If topology is unavailable or inconsistent, fail with an explicit message instead of silently guessing. Guest topology may not reveal actual host placement.

physical: fan CPUs are primary-first across physical core groups, then additional siblings. Service roles use the remaining logical CPUs; if fans consume the entire inherited mask, service roles share fan CPUs. split: reserve the last TIDE_PIN_SERVICE_CORES whole sibling groups (default 1) for simulation, send, receive and fish. Fan workers must fit remaining logical CPUs. Both service modes allocate role CPU lists by currently assigned logical thread counts, with modulo reuse when oversubscribed. Startup logs the actual mask, topology, per-role lists and logical thread occupancy. No scheduling privileges, RT policy, or affinity outside the inherited mask.

On an 8-vCPU machine reporting four two-thread groups, useful isolated trials are 4 fan / 2 receive / 1 send with physical, and 4 or 5 fan / 2 receive / 1 send with split. Also test 4 fan / 2 receive / 1 send with two reserved physical groups; 4 fan is then the maximum. These are test candidates, not claimed best settings. Keep bot CPU allocation and official network rules unchanged. If the actual topology differs, use the actual reported group count rather than these examples.

TIDE_TX_DRAIN_WAIT=reference (default) or round. Round captures each frozen published cursor once, stores only pending lanes in a reused simulation-local vector, retires completed lanes, notifies each active sender at most once per notification epoch, spins briefly and yields thereafter. No per-poll wake RMW for every outstanding lane. It still waits for actual completion of every captured target with no early release, time limit or change to queue ownership. Applicable to both end and pre-fanout barrier locations. Compare tx-ring-overlap-control, tx-ring-drain-round, tx-ring-overlap and tx-ring-overlap-round with the same nonzero sender count. Physical layouts can use cpu-physical, cpu-split, cpu-split-two or explicit settings. Test layout and worker/sender counts separately before combining with visibility changes.

Added synthetic topology tests (non-contiguous, partial SMT, invalid reciprocity, oversubscribed service roles) and a round-wait retirement test. Native Rust compilation and target-machine benchmark remain unverified.


## Combined deployment candidate

See [threshold-benchmark.md](threshold-benchmark.md) and [../config/threshold.env](../config/threshold.env). The default run.sh now applies the aggressive threshold profile; all isolated reference controls and explicit overrides remain available.
