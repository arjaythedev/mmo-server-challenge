# Post-benchmark optimization checklist — official run 48454523346

Work exclusively on `optimization`. Do not merge gameplay/main or modify the upstream referee, protocol, scoring rules or world to evade load. Keep the full game functional. This is a new measurement-driven backlog, not a replacement for the historical A/B registry in OPTIMIZATION.md.

## Verified baseline (2026-12-10)

- Official run: https://github.com/arjaythedev/mmo-server-challenge/actions/runs/48454523346
- Tested commit: `01488bf9e76727b984a6907c2658f3fc0e883300`; seed 739538577; server c6in.2xlarge (8 vCPU, 16 GiB), load generator c6in.8xlarge.
- Uploaded ZIP SHA-256: `f8713bcf5b61cca7f38e16d44338c531f5a037c81fdc4c1b2d6382d7a5ce878d` (verified).
- 200-player conformance PASS. 9,000-player hold PASS (p95/p99 27/57 ms, 77,362 bytes/player/s run-level tie-break). 10,000 ramp PASS (32/35 ms), hold FAIL (34/978 ms); 10,500 ramp FAIL (322/379 ms), 11,000 ramp FAIL (1358/1824 ms).
- All visibility checks passed; final hold counters show zero missed ticks, drops, movement/position/USE/layer/terrain errors and odds failures. Temporary 10k hold report did show 1.89% missed ticks during overload. ENA allowance-exceeded counters unchanged at zero; this does not rule out CPU/kernel/queue costs.
- 10k hold server-hold10000.log tick 12200: 8,933,426 candidates/tick (100-tick mean), fan-out p99 62.293 ms, work p99 62.802 ms, 98/100 overruns, late p99 857.866 ms, reported payload rate 203,871 bytes/player/s.
- Tick 12300: fan-out/work p99 62.380/62.862 ms, input/simulation/grid/wake p99 0.152/0.192/0.387/0.024 ms, late p99 1,152.824 ms. Tick 12400: work p99 back to 32.457 ms, late p99 still 412.597 ms. 10k online windows: 200/6300 work overruns; 9k hold online windows: 74/6300 (includes warmup/hold transition; not exact scored window).
- 11k ramp tick 12200: 100/100 overruns, 9,384,469 candidates/tick; tick 12300: late p99 1,943.221 ms, work p99 67.680 ms.
- Hold JSON step counters differ from top-level tie-break: 9k step 91,023 B/player/s, 10k step 89,242; distinguish payload, delivered wire, step and run-level metrics. CORE.md prioritizes hold player count, then hold p99, then bytes/player/s. Load-generator overload is not void if server exceeds 100 KB or 100 datagrams per player/s.

The primary measured critical path is fan-out, not movement or fishing. The fan-out timer includes visibility geometry, membership, event/STATE construction, UDP packing/submission and worker flush; finer attribution is still needed. 50 ms cadence means persistent 62.5 ms work accumulates about 1.25 s debt in 100 ticks. Proposed engineering target: peak work p99 <=40 ms, a ~36% reduction from 62.862 ms, not a claimed speedup.

## P0 — Reproduce the benchmark on optimization (first)

- [ ] B01: Reconcile diverged history. At inspection, optimization tip e3d231721f1c62528390c46c65e27ef3392c48fd vs tested 01488bf: 5 commits ahead of optimization and 465 behind it (GitHub compare orientation base=optimization, head=tested; merge base 18c0c774890a74bfcd2aa8e6fa9805e407bb61dc). Inspect all 5 tested-side commits and actual tree differences; port necessary release fixes/profile without losing optimization or gameplay history. No blind reset or merge to main/gameplay.
- [ ] B02: Freeze exact official baseline scripts/config in a named replay profile and manifest: native CPU, release fat LTO, codegen-units=1, seven features compact-accounts, udp-mailbox-isolated, udp-queue-soa, udp-lazy-reorder, udp-native-address, udp-class-bitmap, udp-compact-out. Official run uses 4 fan-out workers, 2 grouped RX threads, 2 async TX senders; AVX2/auto, batch 64, subcell, mask/dense/direct departures, mask state count, packed/radix-fused/direct/live grid, simd-parallel, weighted fan-out, shared GSO, planned packing, ring 32, template descriptors. Copy ALL actual env settings from tested run.sh (not this abbreviated list); compare startup diagnostics. Current optimization build.sh/run.sh and bench.py DEFAULT are not this baseline.
- [ ] B03: Add raw-log parser and per-run manifest (commit, binary/build features, effective settings, CPU topology, seed, phase/time, official JSON, ENA, RSS, CPU/perf). Extract 100-tick windows and correlate with hotspot, candidate/visible counts, actual step jitter and TX backlog. Archive controls separately.
- [ ] B04: Reproduce exact baseline with untouched official check and 300 s holds at 9k and 10k, then 10.5k/11k. Same server class, separate generator, fixed seed for A/B then independent seeds. Do not treat 45 s ramp or synthetic tests as hold wins. Cloud execution by operator.

## P1 — Instrument and select existing A/B options (highest ROI)

- [ ] F01: Split game.rs World::fanout timing into geometry, membership/departures/INFO, run construction, packet planning/packing, enqueue, flush/drain, worker wait and actual TX completion. Sample per-worker counters without hot global atomics; report p95/p99/max, worker imbalance and queue high-water, run lengths, accepted/near/far records, reuse hit rate, bytes copied, allocations, datagrams/retransmits. Profile with perf stat/record, scheduler and softirq counters; distinguish CPU, memory and blocking.
- [ ] F02: Existing fanout weighted/fine/spatial/affine/affine-balanced and borrowed/indexed dispatch A/B; tile 16/32/64/128/256 as supported. Measure last-finishing worker and rebalance cost, compare fixed 32-tick rebalance vs shorter/density-triggered variants; avoid regressions in stable regions.
- [ ] F03: Existing shared-aoi/group-aoi thresholds 0/2/4/8, batch 0/32/64; compare with subcell and affine-balanced. Measure reuse versus plan construction and per-view membership. Inspect view.rs prepare_shared/prepare_grouped/build_mode.
- [ ] F04: Existing AOI scalar/AVX2/AVX2-asm/AVX512, state count runs/mask, mask/grouped/word/word-runs, dense/window/ranked-adaptive/tagged membership and direct departures. Test feature interactions on official CPU; account for AVX512 frequency and cache effects; do not assume wider wins.
- [ ] F05: Existing owned planned packing vs queued scatter + snapshot move + compact/reuse iovecs. Compare bytes copied, sender occupancy and queue age; preserve reliable INFO-before-STATE and datagram ordering. Try only compatible combinations from tools/bench.py and tools/tune.py.
- [ ] F06: Worker/RX/TX topology A/B under 8 vCPU: 4/2/2 control, 5/1/1, 4/1/2, 3/2/2, and other viable allocations with simulation/fishing/IRQ time included. Affinity off vs physical-core-aware pinning; no fixed CPU-ID assumption. Compare tail latency, not only throughput.

## P2 — New algorithmic AOI work (implement behind independent switches)

- [ ] A01: Density-aware cell-pair joins with exact disjoint full-in/full-out/boundary classification. Reuse conservative cell/subcell pair geometry across viewers; SIMD exact tests only on boundary pairs. Existing group geometry is the control; no quantized player positions.
- [ ] A02: Symmetric pair evaluation: calculate each eligible unordered geometric pair once, then construct separate directed viewer masks respecting target phase, near vs far cadence, per-view hysteresis, self-exclusion and INFO/LEAVE. Compare tiled 2D block joins vs per-view scans, including scatter/write overhead. No double evaluation or shared membership shortcuts.
- [ ] A03: Temporal geometry reuse using conservative displacement certificates. Each player moves <=5 units/tick, so relative distance changes <=10/tick (add conservative FP margin). Reuse only membership-safe interior/exterior classifications until proven boundary risk, and invalidate on join/leave/identity/teleport or unexpected movement. Always use current authoritative coordinates in STATE; validate 50/150/155 boundaries and phase deadlines.
- [ ] A04: Dense-cell shared accepted-run plans (not just identical viewer coordinates). Reuse contiguous range/bitmap templates for fully accepted tiles; patch viewer-specific self, phase and entry/exit membership. Keep sparse path. Measure actual emitted records and runs separately from candidates.
- [ ] A05: Block-level known/due membership operations and INFO/LEAVE difference: direct word OR/ANDNOT, packed rank/slot metadata, generation-safe identity reuse, efficient sparse-to-dense transitions; avoid per-visible-ID read/modify/write when equivalent bulk operation is provable. Existing word-runs/ranked modes remain controls.
- [ ] A06: Adaptive spatial layout and scan granularity: compare finer subcell lists, dense tile SoA, phase-major Morton ordering and sorted spans; select density based on current world, not benchmark seed/bot behavior. Include grid rebuild expense; do not optimize the already-small grid in isolation.
- [ ] A07: SIMD cache-blocked fused masks/counts/run extraction (AVX2/BMI2 vs AVX512 where supported), aligned SoA, prefetch only if measured, scalar tails. Hand-tuned Rust intrinsics/assembly or isolated C kernel only if the target-host profile identifies a bottleneck. Preserve exact f32 arithmetic and no fast-math/FMA-induced boundary changes.

## P3 — Tail-latency architecture and output construction

- [ ] T01: Current weighted work hint is previous candidates + bytes/32. Fit measured geometry/membership/copy/queue costs; use density-aware estimate and small cost-balanced tiles, dynamic work distribution with cache affinity. Rebalance promptly on actual crowd changes.
- [ ] T02: Split immutable tick snapshot construction from per-view plans and TX; compare bounded producer/consumer overlap with joined reference. Preallocate epoch-owned buffers and track lifetime, per-client tick ordering, reliable ordering, and true wire completion. Never hide backlog by measuring only enqueue time; never skip ticks or shed required records.
- [ ] T03: Extend shared STATE record/run templates from view.rs grid.wire into packet planner: common full-run payload reuse, per-client headers/tails and exceptions; compare scatter/gather vs contiguous memcpy, GSO/sendmmsg. Wire format fixed, 1400-byte datagrams. No cross-client delivery shortcuts.
- [ ] T04: Audit repeated copying/allocation/Arc refcounts, session locks, per-client queue publication and completion barriers in udp.rs send_tick/flush_workers. Instrument before optimizing. Try existing ring group, read burst, quantum, recycle, shared GSO and descriptor variants only when wait/copy metrics justify them.
- [ ] T05: Far updates already use target phase; test a legal balanced phase assignment across dense areas and churn, preserving <=4-tick update/entry/leave obligations, near updates every tick and INFO first. Do not defer due updates under overload.
- [ ] T06: Optimize packet/frame packing and reliable resend overhead without reducing required coverage: fill datagrams, count header overhead and actual packets, retain correct partial send and loss/reorder handling. Compare bytes and datagrams against generator budgets and official tie-break; distinguish protocol minimum from avoidable overhead.
- [ ] T07: Evaluate absolute-deadline scheduler/overlap and fair wake strategy only after reducing work. Maintain authoritative 20 Hz, one TICK_END/player/tick, exact 5-unit movement and actual arrival timing. No clock reset, tick dropping, or simulation speed tricks. Record deadline debt and catch-up behavior.

## P4 — CPU, proof and regression gates

- [ ] V01: Differential scalar reference vs each AOI/membership/STATE path, randomized worlds, edge distances and float ULPs, dense crowds, cross-layer, churn/reused slots, partial reliable sends, stale snapshots. Exact per-view record identity/position and cadence; test all combinations selected for release.
- [ ] V02: Formalize conservative distance bounds, symmetric pairs, phase deadlines, bitmap membership and epoch ownership (Lean4 for discrete invariants, explicit IEEE-754 bounds or exhaustive boundary tests where required). Formal proof is not performance evidence; native measurements still decide.
- [ ] V03: CPU profiling and compile A/B: native target vs portable, existing fat LTO/CGU=1 vs alternatives; PGO/BOLT only rule-compliant and reproducible, no training or prebuilt binary in official build unless explicitly permitted. Inspect generated assembly and instruction/branch/cache counters. No wholesale Zig/C rewrite without measured benefit.
- [ ] V04: Stress reliable transport with loss/reorder/duplicate traffic, reconnects, simultaneous real fishing extensions; monitor memory high-water, pool retention, queue age and kernel stats over longer runs. Preserve full gameplay and protocol.
- [ ] V05: Expand existing bench.py/tune.py registry with named official baseline and per-stage profiles, full env/build manifest, safe compatibility constraints, reproducible result bundles and explicit promotion criteria. Keep variants opt-in until validated.
- [ ] V06: Final release check: standard install/build/run, no devtools, all 16 UDP ports, unchanged referee/map/core rules, valid check, 300 s holds across independent seeds, longer soak. Select best population then p99 then bytes/player/s. Commit winning profile only after measurements; retain fallback. Do not merge other branches.

## Acceptance milestones (proposed, not forecasts)

1. Reproduce 9k hold and exact baseline configuration.
2. 10k hold PASS with p95 <50 ms and p99 <100 ms; engineering margin: target <=40 ms peak-window work p99, no sustained debt.
3. 11k–12k sustained holds; maintain 100% observed visibility and zero correctness errors; keep generator and network margins.
4. Explore 15k then 20k only if measured scaling and required wire workload permit. Dense visibility has a real output lower bound: for a clique of k players within 50 units, k(k-1) directed 13-byte STATE records/tick, excluding headers. Geometry reuse cannot eliminate these mandatory bytes. No promised score.
5. At equal score, improve hold p99 first, then bandwidth below 77,362 B/player/s if feasible without compromising timing/correctness.

Order: B01–B04 -> F01–F06 -> A01–A07 (prioritize measured cost) -> T01–T07 -> V01–V06 (correctness gates run throughout). 30 open work items; new coding should be driven by profiles, not by exhaustive Cartesian search. Native tests and official performance measurements remain pending.
