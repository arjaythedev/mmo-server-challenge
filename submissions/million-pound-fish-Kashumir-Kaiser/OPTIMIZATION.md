# Gameplay V1 synchronization (2026-12-09)

The `optimization` branch is the performance-development branch. `gameplay` records feature development and `main` remains untouched. This merge starts from the complete gameplay tree at `e8b56fd` (restored by `0f0b277`), retaining the previous optimization history at `054b26d`.

Integrated: Linux batched receive, allocation-free reliable parsing, fixed send descriptors, shared GSO buffers, shorter session-lock ownership, SIMD/SoA AOI, phase membership, direct spatial prefixes, radix experiment, optional thread affinity, specialized movement (preserves developer and ferry logic), per-stage timing, PGO training and benchmark scripts, and formal verification files. The local chat query and current gameplay tests are preserved. The final gameplay fishery and browser files remain authoritative; their earlier optimization changes (including fishery affinity and minigame/rendering kernels) require targeted porting. The original gameplay build script is retained pending build-time review. Old benchmark numbers below are historical and do not measure this merge. No new compilation, proof execution, conformance or hold result is claimed.

## Fixed remaining implementation scope (after adaptive sender scheduling)

This is a bounded pre-benchmark plan, not an objective percentage of all possible optimization. The branch already contains the main AOI, movement, spatial, reliability, gameplay, allocation, SIMD, scheduling, compiler and browser alternatives. Further speculative variants have diminishing value without real target-host measurements. Finish these four work packages only, unless a correctness issue is found:

- [x] 1. Persistent transmit descriptors: reusable sender-local storage and exact descriptor rearming; preserve stack reference and scatter/native-address/GSO/partial-send semantics. Implemented with stack/rearm/template A/B modes; native validation deferred.
- [x] 2. Compact sender queue/staging metadata: checked narrow Out metadata and inline four-owner staging Cargo alternatives, with startup layout diagnostics; native validation deferred.
- [x] 3. Whole-system source audit: reviewed simulation/fan-out, AOI, fish reply flow, RX descriptor rearming, ingress handoff, TX ownership/completion and registry wiring. Added indexed affine dispatch, eligible fish frame ownership transfer and exact spare accounting. Native validation deferred.
- [x] 4. Cloud handoff: consolidate interacting runtime/build choices into a manageable staged comparison matrix, document exact commands, controls, measurements, fallback and feature compatibility; source-check registry and handoff. Implemented staged handoff and saved-config replay; execution deferred.

Packages 1-3 are the remaining optimization/source passes; 4 is the handoff pass. Native compilation, correctness/conformance tests, concurrency validation, official 300-second hold, profiling and selection of winning settings remain separate cloud validation tasks. No further unmeasured optimization is assumed necessary before that measurement phase.

## A/B configuration registry (start here for cloud benchmarking)

All runtime settings and named alternatives are version-controlled in `tools/bench.py` (`DEFAULT`, `PROFILES`); `tools/tune.py` (`GROUPS`) holds bounded search combinations. The server documents supported settings at the top of `crates/server/src/main.rs`. The continuation entries below explain the exact implementation, assumptions and fallback behavior. From this submission directory, no build or server is needed to inspect the registry:

```sh
python3 tools/bench.py --list-profiles > ab-profiles.json
python3 tools/tune.py --list-groups
python3 tools/bench.py --help
```

The JSON export contains the current defaults, each profile's overrides, build_variants (separate Cargo build recipes for physical layout experiments), and browser_variants (local renderer URL options). Profiles are not all enabled together; merge the chosen overrides with defaults or use the benchmark runner's `--setting KEY=VALUE` options. For sender-dependent experiments use the same explicit `--senders` count for the control and alternative. Example: `python3 tools/bench.py --profiles default tx-queued-scatter --senders 2 --count 2000 --secs 300 --seeds 42 617`. Use `--baseline-server` and `--baseline-profile` for older binary controls. This registry is the authoritative list for later cloud testing; recorded synthetic model checks are not native measurements.

### Cloud handoff: staged search, not a Cartesian product

Start with a clean checkout of optimization. Build the unmodified upstream bot
from the repository root (cargo build --release --locked -p tide-bot), then
enter this submission. Keep all output directories distinct. Run
`cargo build --release --locked -p tide-server` for the initial control.
Native compilation and all following commands are for the cloud operator;
none were executed in this handoff.

1. Establish a passing default population with the official check and a
   local 300 s hold: `python3 tools/bench.py --profiles default --count 2000 --secs 300 --seeds 42 617 --out results/cloud/control`.
   2000 is only a starting point. Increase near the observed ceiling; if the
   generator voids, address generator capacity rather than treating it as a
   server failure. The local runner shares the server host and is not an
   official score; use separate load generation in the official workflow.
2. Use the following ordered search families. Each row is a separate tuner
   invocation; carry the prior winner into the next row with --config.
   Budgets are suggested maximum distinct configurations per pass; the
   coordinate search can exhaust a budget before reaching later groups.

| Pass | --groups | --max-configs |
|---|---|---:|
| 1 | threads io rx-index rx-adaptive | 24 |
| 2 | grid grid-lookup grid-incremental grid-dirty-rows | 32 |
| 3 | aoi cell-bounds aoi-batch membership mem-storage shared-aoi group-aoi | 48 |
| 4 | movement fanout fanout-affine-jobs | 24 |
| 5 | packing planned-pack reliable ack-owner ack-clear | 24 |
| 6 | queues queued-scatter scatter-compact tx-desc tx-ring-fused-wake tx-ring-group-send tx-recycle-reverse | 48 |
| 7 | fish fish-deadlines fish-members account-keys progress-rows fish-event-move | 24 |

Example, after selecting a useful fixed screening load:

```sh
N=2000
python3 tools/tune.py --count "$N" --secs 90 --seeds 42 --final-seeds 617 2027 --groups threads io rx-index rx-adaptive --max-configs 24 --out results/cloud/pass1
python3 tools/tune.py --config results/cloud/pass1/selected.json --count "$N" --secs 90 --seeds 42 --final-seeds 617 2027 --groups grid grid-lookup grid-incremental grid-dirty-rows --max-configs 32 --out results/cloud/pass2
python3 tools/bench.py --config results/cloud/pass2/selected.json --profiles default --count "$N" --secs 300 --seeds 84 9182 --out results/cloud/replay2
```

The saved JSON includes all registry keys and worker/sender counts. Both
tools accept selected.json, exploratory-best.json or a bare config object
with settings/workers/senders. Explicit profile overrides and --setting
win over the saved runtime settings; explicit --workers/--senders win over
saved counts. The tuner normalizes dependencies, while bench replays exact
settings (server-side compatibility rules still apply). A registry mismatch
is rejected rather than silently inventing defaults. The baseline without
--baseline-profile uses its own runtime defaults; --baseline-profile default
applies the saved anchor to both binaries for an identical-setting A/B.

The 90-second stage is a screen, never a scored hold. The tuner ranks only
valid full-population passes on every selected seed, then worst-seed jitter,
bytes and input p99. It is greedy and can miss interacting optima. Repeat
promising families in reverse order or compare combined profiles. Keep a
previous passing config if the new pass fails or regresses on fresh seeds.
Reuse 42/617/2027 only for exploration and selection, not final confirmation.
Use fresh independent seeds and official ramp/300-second holds for final
capacity; report invalid/void separately. Compare peak RSS, CPU/softirq,
context switches, allocation/cache behavior, actual drops, p99 latency,
visibility and wire bytes, not only tuner rank.

3. Compare physical layouts after selecting a runtime anchor. Build each
   BUILD_VARIANTS recipe with its own CARGO_TARGET_DIR (see registry export).
   Use the same selected.json, workers, senders, load, seeds and binary
   compiler settings. Example:

```sh
CARGO_TARGET_DIR=target/ab-udp-ref cargo build --release --locked -p tide-server
CARGO_TARGET_DIR=target/ab-udp-compact-tx cargo build --release --locked -p tide-server --features udp-compact-out,udp-inline-stage
python3 tools/bench.py --config results/cloud/pass2/selected.json --profiles baseline default --baseline-profile default --baseline-server target/ab-udp-ref/release/tide-server --server target/ab-udp-compact-tx/release/tide-server --count "$N" --secs 300 --seeds 84 9182 --out results/cloud/layout
```

   For sender layouts use a selected config with positive senders; choose
   ring publication staging for inline-stage, split reliable with queue
   SoA for reliable SIMD, and appropriate recycle paths for class/reverse
   features. Check actual startup diagnostics and effective modes. Explicit
   AVX512/assembly requires supported ISA; do not force unsupported
   instructions. Test feature combinations and devtools correctness separately.
   Never use devtools binaries for performance comparison.
4. Use build_matrix.py --list, pgo.py --help and bolt.py --help for compiler,
   training and post-link experiments. Compare the exact same runtime
   settings by replaying candidate binaries with bench.py --config and
   --baseline-profile default; training and final seeds must differ.
   Profile before selecting additional C/assembly or other language work.
   Browser query variants are independent and evaluated at identical viewport,
   DPR, world and actor load. Keep default graphics and gameplay semantics.
5. Validate the winning settings on the actual official host with the
   unmodified referee, fresh seeds, official ramp and 300-second hold. Re-run
   release and feature regressions including reconnect, multiplayer,
   transaction, fishing, movement and UDP concurrency. Keep a known-passing
   binary and config for rollback. Do not deploy selected.env as official
   defaults until changes are reviewed and validated with only PORT and
   HOTSPOT_SEED provided by the organizer.

All four bounded implementation packages are now complete in source.
Native compilation, tests, profiling and capacity remain unverified.
The staged matrix is a deliberately bounded engineering choice, not a
measured optimum or exhaustive search.

### Build-time A/B: account row layout

Runtime switches cannot make a Rust struct physically smaller. The optional `compact-accounts` Cargo feature changes the layout; the default binary keeps the original inline records. Build and compare both on the same host, with identical runtime profile, seed, sender and worker settings:

```sh
CARGO_TARGET_DIR=target/ab-inline cargo build --release -p tide-server
CARGO_TARGET_DIR=target/ab-compact cargo build --release -p tide-server --features compact-accounts
python3 tools/bench.py --profiles baseline default --baseline-profile default \
  --baseline-server target/ab-inline/release/tide-server \
  --server target/ab-compact/release/tide-server --count 2000 --secs 300 --seeds 42 617
```

The fishery startup log reports `account_layout` and `gear_bytes` (actual compiled row stride, not total process RSS). These recipes are exported under `build_variants`; do not treat them as runtime settings or build with devtools for performance measurement. For the later native test pass use `cargo test -p tide-server` and `cargo test -p tide-server --features compact-accounts`, plus the corresponding devtools suites. Measure connection/catch-heavy, reconnect/churn and social-active workloads, not only idle accounts.

## V1 continuation: fishing and browser hot paths

- `6538718`: compile-time 96-board knotwork endpoint and adjacency tables; retain the original validator under cfg(test) for differential tests. Recycle fishery command and change-list allocations, restore optional fishery CPU affinity, and encode OS-random tokens in one allocation without changing the token format. An independently implemented JS model checked 1,048,576 seed/cell combinations, 4,608 valid path variants and 27,648 single-cell mutations without disagreement. Rust tests are added, not yet executed.
- `deb962d`: complete WebSocket frames decode directly from received bytes; only fragmented tails are copied. Static terrain is decoded to a 160,000-byte mask. Crowd placement uses numeric row/column keys, avoids sorting already ordered IDs, and memoizes only geometrically blocked origins per layer/ferry collision class. Preserve per-player terrain predicates and all ferry/boat collision rules. Reuse occlusion maps. Exact standalone browser regression functions passed in V8 (fragmentation, map parity and mixed ferry/boat crowd layouts); full browser integration tests remain pending.
- All changes are on `optimization`; no feature edits or main merge. The current environment cannot execute Rust or connect directly to GitHub via git. No official capacity or server speedup is claimed for these commits.

## V1 continuation: active encounter indexes

- `b66e076`: index live casts in layer-specific 64-unit cells, direct 256-entry species counts, reverse invitation owners and stable five-member stack rank sorting. No all-fight scan for casts, duel eligibility, boss/roamer occupancy or disconnect invitation cleanup. The authoritative `Place::near` hypot predicate remains the final check. A separation at most 40 implies each coordinate differs by at most 40, which is below the 64-unit bin width; the 3x3 neighbor stencil is complete for legal coordinates. Species are indexed on first round only, released on terminal payout, snapped/cancelled owner line or duel termination. Round progression, temporary join takes and helper departures retain the index. Fixture-only species overrides maintain counters.
- Independently modeled 12,000 spatial queries against full scans with 1,500 interleaved removals, and all 3,905 ordering patterns with up to five members and five timing classes. All passed. Added Rust tests for boundary coordinates, four layers, index consistency, expiration, decline, join, departure, payout, simultaneous species occupancy and duel completion/cancellation; not executed here. No benchmark speedup claimed.

## V1 continuation: direct fishing wire serialization

- `8f5c3c0`: serialize inventory, tide contracts, progression, bag, notice, skill, combat and fight messages directly from typed borrowed/fixed data into extension frames. Production outbox retains encoded bytes instead of JSON trees; less frequent messages keep their compatibility path. Fight ranks, crew plans and eight-entry bag pages use stack arrays. Preserve explicit nulls in inventory, omitted optional fight fields, mixed-type tuple arrays, message order and all V1 schema fields.
- Ordinary multiplayer encounters with no personalized combat, contract, mastery or crew-plan fields now encode the shared fight frame once, copy for earlier recipients and move the last buffer. Personalized fields retain separate encoding, and skill messages retain their interleaved ordering.
- Static field audit matched all 29 inventory keys and 21 fight keys against the previous V1 builders. Added Rust reference-builder and wire-frame differential tests, including existing payload-limit tests. The tests are not executed here because Cargo and direct git network access are unavailable. No official benchmark gain is claimed.

## V1 continuation: dense account slots and combat lookup

- `a2062fe`: retain persistent token identity and existing social APIs, but resolve the token to an integer account slot at session creation. Account records use a dense vector, online status is indexed, and 94 direct gear accesses avoid a second string hash. Slots are never reused while the saved account exists; duplicate login and waiting/retry rules remain. The worker retains one lazily opened OS entropy descriptor and retries a random-token collision without weakening randomness or changing the 32-character format. Added growth/reconnect/unknown-token regression coverage. Dense-vector growth can move the large records, so measure join bursts and resident memory before considering chunked storage.
- Combat catalog compiled once from the existing JSON into 256 indexed optional profiles with bounded phase/attack arrays. The previous profile validation, family mapping, dynamic intensity, phase clamp and turn arithmetic remain. The independent JS model checked all 256 species IDs and 252,000 attack combinations, including maximum u32 turns. Added equivalent Rust tests. No compiled server performance result claimed; Rust tests and official benchmarks remain pending.
- Independent token-vs-slot lifecycle model matched 50,000 mixed login, resume, disconnect and credit events, including busy sessions and unknown tokens. This checks the modeled transition rules, not the compiled Rust implementation.

## V1 continuation: conservative visibility row bands

- Added opt-in `TIDE_CELL_BOUNDS=on` (default off pending benchmark evidence). Compile near/far row bands at build time, using 25-unit grid cells padded by one unit at each endpoint. Two padded cells at index separation d give component bounds max(0,25(d-1)-2) and 25(d+1)+2. Exact small-integer extrema bound the original monotone f32 subtraction, squaring, addition for legal positions. Skip whole outer rows/columns, accept full interior spans for the stricter entry threshold (150 due / 50 near), run the existing distance kernel on every remaining boundary span. Membership, identity exclusion, stable phases, leave hysteresis, output order and cross-layer rules are unchanged. Small rows retain exact masks instead of paying for an additional prefix lookup.
- Added independent Rust boundary tests and full-view differential tests for lane/mask/word membership. Extended the Lean integer rule prototype with rectangle acceptance/rejection lemmas (not a complete IEEE-754 proof). Benchmark case `cell-bounds` isolates the new path. Candidate counts with this option represent candidates after conservative rejection, not actual distance-kernel lane counts. Rust/Lean tests and official measurements remain pending.

- Independent float32 model: 2,400 boundary-adjacent coordinate samples, 999,996 classified cell pairs and 320 phase-view comparisons passed. For the modeled 56,309 candidate observations, 17,141 were eligible for bulk acceptance and 2,337 for rejection. The native small-row threshold means realized savings can differ. Hoisted the identical near windows out of the three non-due phases (eight coordinate-to-cell conversions instead of sixteen, excluding optional bound-center lookup). Added ignored `benchmark_cell_bounds` to compare complete view builds under three distributions with repeated off/on/on/off order. Run `cargo test --release -p tide-server benchmark_cell_bounds -- --ignored --nocapture` in the submission root; this is a microbenchmark, not a scored capacity run.

## V1 continuation: compact and incremental grid rebuild

- `TIDE_GRID_RECORD=full|compact|incremental` (full default). Compact sorts key/id/slot records, 16 bytes instead of 32 on the target 64-bit architecture, then gathers authoritative position/flags once. Supports comparison and radix backends. Incremental retains unchanged identities/keys in sorted order, sorts only moved/new identities, and merges by (cell key, identity). Checks slot reuse explicitly and preserves cross-layer visibility. Incremental uses comparison sorting on the moved subset irrespective of the full-sort backend. Different tie ordering can affect which equal-cell chat candidates are considered first under the existing candidate cap; the same live identity/range/layer checks and cap remain.
- `TIDE_INFO_CACHE=on` (off default) encodes immutable S_INFO once per identity into fixed 24-byte frame storage in a separate cold array; refreshes when a slot is reused. No protocol modifications. Chat queries use the published sorted key/slot/ID arrays instead of retaining a dependence on full sort records.
- Benchmark profiles: grid-compact, grid-compact-radix, grid-incremental, info-cache, grid-combined. Added source regressions for cache bytes and rebuild/slot churn. Native testing deferred to cloud A/B as requested.

## V1 continuation: variable-width BMI2 membership

- `TIDE_MEMBERSHIP=word-runs`: precompute variable-width, same-cell, same-phase, ascending identity groups within one dense membership word. Use PDEP/PEXT for 8–16 lanes even when not globally aligned; other spans keep exact lane membership. Store suffix metadata once per snapshot; no per-view group construction. The fallback width stops before the next eligible group, preserving original scan order. Self exclusion, entry/exit hysteresis and stable IDs are unchanged. The existing mask, lanes and aligned word modes remain selectable.
- Added benchmark profiles membership-word-runs and word-runs-incremental. This path can reduce bitset updates and improve bulk mask handling at dense hotspots, but metadata traffic, shorter SIMD chunks and CPU-specific BMI2 latency may offset the gains. Leave the default mask mode until cloud comparisons.

## V1 continuation: active movement traversal

- `TIDE_SIM_ITER=scan|active|adaptive|parallel` (scan default). Active mode uses a dense slot set and reverse index, updated on movement commands, developer stops/jumps, and disconnect. Swap-remove is constant time; stationary players are not traversed. Authoritative movement and terrain arithmetic are shared by all modes. Adaptive switches to the contiguous scan when more than one third of allocated player slots are moving; that crossover is deliberately experimental. Parallel mode uses existing Rayon workers with minimum 256-slot tasks; movement is independent per player, terrain is immutable, and extension replies remain after movement on the simulation thread. All four retain one authoritative world and identical tick ordering.
- Added sim-active, sim-adaptive, sim-parallel cloud profiles and a slot-lifecycle regression. Native execution deferred as requested.

## V1 continuation: workload-aware fan-out

- `TIDE_FANOUT=rayon|fine|weighted` (rayon default). Fine requests Rayon splits of at most 32 viewers. Weighted estimates work from each previous tick's actual candidate count and sent/queued byte count, using a reusable prefix array and recursive cost-midpoint splits. The target task weight is total estimated work divided by four times the worker count. New players receive a minimum weight; vacant slots cost one. The disjoint mutable viewer slices are split safely with Rayon join, preserving every viewer, all update rates, the single authoritative world and thread-local UDP flushing.
- Added fanout-fine, fanout-weighted and core-combined profiles. Previous-tick load is only a scheduling heuristic: sudden hotspot movement and connection churn may defeat it, and finer tasks/prefix construction can cost more than they save. No changes to event ordering inside a viewer or transport reliability. Native validation deferred.

## V1 continuation: UDP rate windows and session lock scope

- `TIDE_RX_LAZY_LIMITS=on` replaces the per-flush full connection counter reset with an IO-thread epoch, applied to each session on its next valid DATA datagram. The flush observation, rate thresholds, malformed input handling and counters are preserved. The old eager reset remains default. Reuse the idle-sweep address scratch vector.
- `TIDE_TX_EARLY_UNLOCK=on` releases the session mutex as soon as the reliable prefix has been copied and resend ticks updated; immutable STATE and TICK_END packing and final segment header patching happen outside it. The ack/sequence header is the same snapshot captured under the lock. Existing later release is default.
- `TIDE_RX_WIDTH=1..64` selects the actual Linux receive batch width (default 16), retaining the full 64 KiB buffer per slot, original datagram boundaries and recv_from fallback. Wider batches trade syscall frequency for descriptor setup, receive working set and scheduling delay. Bench profiles rx-width-8/32/64, rx-lazy-limits and tx-early-unlock. Native performance selection deferred to the cloud.

## V1 continuation: sharded asynchronous send recycling

- `TIDE_TX_SHARDED_POOL=on` (off default, requires --senders > 0). Shard returned packet buffers by their owning sender, refill the fan-out worker's existing local pool in batches, and recycle the drained Vec<Out> allocation itself. Producer refill/replacement use try_lock and fall back to allocating if busy; the sender takes one recycle lock per completed batch. Packet buffers retained in the shared recycle caches have a 64 MiB aggregate capacity budget and per-shard count limit, plus at most 64 batch-vector allocations per shard. Worker-local pools retain their existing policy. This budget does not bound queued live traffic or reliable backlog. Shared GSO buffer ownership is unchanged.
- Benchmark profiles tx-sharded-pool and udp-combined; use the same positive --senders count for control and treatment, e.g. --senders 2. With inline sends (default 0), the recycle toggle has no effect. Shard imbalance and try-lock allocation fallback can offset savings; select after cloud measurement. Existing unbounded async channel unchanged.

## V1 continuation: grouped UDP receivers

- `TIDE_UDP_IO=1..port_count` (default one receiver per port). Group ports round-robin into fewer Mio event loops and share a single receive scratch/batch per group. All original listening ports, session ownership, source-port replies, cookie verification and per-session limits remain. There is one simulation inbox per group. Group service uses 256-datagram per-port budgets (batch width may round up the actual service count), rotating the start port and polling without sleep if a budget was exhausted. Every socket is checked on each group pass, so unread edge-triggered data cannot be stranded. Per-group flushing observes the same flush signal semantics; inter-port scheduling/order can differ. Default one-port loops still drain until WouldBlock.
- Profiles udp-io-2, udp-io-4, udp-io-8; the benchmark helper always uses the required 16 ports and explicitly sets 16 as control. On an 8-vCPU target this exposes 2/4/8 receivers instead of 16; fewer threads and receive allocations may reduce scheduling/cache pressure, but grouping can raise receive latency or bottleneck hot ports. Evaluate alongside fan-out and sender counts.

## V1 continuation: receive/send reliability ownership

- `TIDE_UDP_SPLIT_RELIABLE=on` (off default). Move in-order delivery and out-of-order buffering to the connection's receive-loop-owned state. Fan-out owns the resend backlog and consumes an atomic cumulative ACK frontier before adding new reliable messages. RX publishes its next expected sequence atomically; TX publishes its assigned frontier before any packets leave. ACKs are capped at that published frontier, so a malformed future ACK cannot silently discard messages assigned later. Common ACK-only traffic avoids the shared session mutex entirely; split mode still uses the existing TX mutex for exclusive backlog access, but RX no longer contends for it. Resend interval, 64-entry reorder limit, packet bytes, ordered delivery, rate limits and backlog policy remain unchanged for valid traffic.
- Late ACKs arriving after TX's snapshot are consumed on the following tick; an already-acked message may be resent, which the existing reliable protocol tolerates. Added udp-split-reliable A/B profile. The locked path remains available. Native validation deferred.

## V1 continuation: bounded async send queues

- `TIDE_TX_QUEUE=0|positive` (0 retains unbounded channel). Each async sender uses a bounded FIFO channel of the configured number of batches in the alternative. No queue-full drop policy: producers wait for capacity, preserving normal reliable/unreliable behavior and socket ownership. If a sender has exited, recover its unsent batch and use inline sendmmsg instead of silently discarding it. Ordinary send errors still use existing drop accounting. Bounds cover queued batch count, not exact bytes, because GSO slices can share large buffers; producers and the active sender may also hold live batches.
- Profiles tx-queue-8/32/128 and udp-ownership. Compare with identical positive --senders counts. Backpressure may improve memory stability but hurt tick p99 when sender throughput is saturated. Default remains unbounded; no performance claims before cloud measurements.

## V1 continuation: capacity-aware packet allocation

- `TIDE_TX_SIZE_CLASSES=on` (off default). Nine power-of-two size classes from 2 KiB to 512 KiB, with per-class 32-buffer and 8 MiB total retained-capacity limits per producer. Select a suitably sized buffer using the exact STATE record count plus a conservative-size hint for datagram framing and reliable payloads (reliable allowance capped at 4 datagrams solely for allocation planning). Probe the requested class and at most one larger class. Oversize allocations bypass retention and are not a traffic limit. Both inline and asynchronous recycling feed the same local classes; existing shared GSO ownership remains. Hoist record counting before the session lock and reuse it for exact header packing, rather than recomputing the count.
- Profiles tx-size-classes, udp-pools and udp-split-combined. The last combines split reliability, early unlock, sharded/size-class pools, bounded queues, lazy limits, 32-wide RX and four grouped receivers. Use positive async senders for the sender-specific settings. Buffer class thresholds and capacity budget are experimental; neither native execution nor speedup is claimed.

## V1 continuation: bounded SPSC sender rings

- `TIDE_TX_RING=0|power-of-two (2..1024)`, default 0. Positive async senders only. One bounded SPSC lane per fan-out producer/sender pair, uniquely claimed once into thread-local Tx. Fixed slot allocation, acquire/release cursor publication, 128-byte-aligned read/written/completed cursors, ownership transfer of existing packet batch vectors. Sender scans each lane in bounded groups of four; producer uses spin/yield backpressure, no queue-full drop policy. Retained unpark tokens avoid lost wakes.
- Since Rayon can migrate a viewer between workers across ticks, the simulation drains all rings to **send completion** after flushing producer batches, before the next tick. This preserves cross-tick submission ordering (UDP itself may reorder packets). A full ring may block a producer; the completion barrier intentionally gives up cross-tick asynchronous pipelining. The ring can reduce channel allocation and shared producer contention, but the wake, scanning and barrier costs can outweigh it; compare against inline, unbounded and bounded FIFO backends. `TIDE_TX_QUEUE` is ignored for ring mode. Ring capacity is per lane, not per sender.
- Profiles tx-ring-8/32/128 and tx-ring-pools, using a positive --senders count. Included source-only wraparound/full/closed regression. Native execution deferred.

## V1 continuation: direct STATE frame construction

- `TIDE_TX_DIRECT_PACK=on` (off default). Monomorphized packet-writing backend reserves each complete STATE frame once, copies the initialized 9-byte header and checked contiguous 13-byte record spans into reserved storage, and publishes the frame with one length update. The safe backend retains extend_from_slice. No speculative read, fast-math, wire compression or payload truncation. Unsafe blocks are confined to writes into the pre-reserved destination; source ranges retain their bounds checks and the length is published only after complete initialization.
- The existing 400-case exact packer regression now compares both safe and direct output to the prior reference, including large GSO splits and mixed reliable prefixes. Profiles tx-direct-pack and tx-direct-pools. Native regression/benchmark execution deferred. Modern compilers can already optimize slice copies well; this backend may not improve throughput on the target CPU.

## V1 continuation: hot/cold authoritative player rows

- Move names, connection handles, USE totals/cooldowns and chat admission state into a parallel slot-indexed cold vector. The movement/visibility Player row contains only fixed numeric state (32-byte target row; actual Option<Player> slot stride reported at startup). Join/disconnect update both vectors together; slot reuse resets cold state. Grid sorting and movement scan the hot vector; the view builder accesses the cold name only when needed for S_INFO, and fan-out loads the peer from the same slot. No per-player box, pointer chase for movement, duplicate authoritative positions or feature change.
- Structural refactor rather than an additional runtime mode; compare this commit to its parent with identical environment settings if the separate cold stream costs more during fan-out. Added source-only cold slot lifecycle and hot size regression; native execution deferred.

## V1 continuation: packed 64-bit spatial records

- `TIDE_GRID_RECORD=packed`: encode 20-bit cell/phase key, 24-bit identity and 20-bit live slot into one u64. Full records and compact records remain selectable. No identity or population cap is imposed: any unrepresentable record triggers whole-snapshot compact fallback. Comparison sorting uses integer ordering by key/ID/slot; optional key-only stable radix sorts eight-byte records, with integer comparison sorting for BMI2 membership to preserve ascending IDs. Coordinate and flag values are gathered from the original authoritative slots after sorting, without quantizing positions.
- Profiles grid-packed, grid-packed-radix and grid-packed-word. Sorting record size is 8 instead of 16 bytes compact or 32 bytes full. Gather and fallback costs, cache effects, and equal-cell tie ordering (notably capped local chat) remain reasons to A/B. Added source regressions for packing bounds, ordering and whole-grid fallback. Native execution deferred.

## V1 continuation: exact terrain boundary table and cell hints

- `TIDE_MOVEMENT=table|cached` (default specialized). Compute 399 exact rounded-f32 transition points once by monotone binary search on positive float bit patterns. Table mode uses integer quotient floor(v)/25 and a comparison to the next threshold, correcting any rounded division crossing without approximate reciprocals. The final cell includes 10000. Cached mode adds a 32-bit packed row/column hint per slot; check the exact threshold interval, adjacent cells, then fall back to the table, so arbitrary stale hints or developer jumps cannot change terrain decisions. Retain the original multiply/add/clamp sequence, map layer predicate and X-before-Y slide priority. All traversal backends use the same movement mode.
- Profiles movement-table, movement-cached, movement-cached-active, movement-cached-parallel. The cached path trades division for comparisons, a small table and another stream of slot-indexed data. No assumptions about legal moves beyond finite world-bounded coordinates; no skipped collision checks. Existing boundary differential test extended with table and deliberately stale-cache cases. Native execution deferred.

## V1 continuation: AVX2 tiled movement

- `TIDE_SIM_ITER=simd|simd-parallel` (default scan). With AVX2 detected and specialized movement selected, gather eight authoritative player rows into a stack AoSoA tile, issue packed multiply/add/clamp and exact float division/truncation for proposed coordinates and terrain indices, resolve the original map masks and X-before-Y slides, then scatter only moving lanes. No FMA, reciprocal approximation, coordinate quantization, terrain gather approximation or duplicate persistent player positions. Fewer than four active lanes use scalar steps; developer fast movement stays scalar. Parallel variant schedules disjoint 256-slot tiles on existing Rayon workers. Unsupported CPUs or other movement modes use scalar scan/parallel traversal instead.
- Profiles sim-avx2 and sim-avx2-parallel. The gather/scatter cost, vector division latency and terrain-cache traffic can outweigh arithmetic savings. Source differential test added against the reference using randomized maps, exact cell boundaries and partial tiles. Native tests deferred.

## V1 continuation: hierarchical terrain permissions

- `TIDE_MOVEMENT=region`: precompute 8x8-cell and 32x32-cell region permission intersections from the immutable map. A layer bit survives only if every actual cell in the region permits that layer; partial world-edge regions are included exactly. Use the previous cell hint to locate a region, then check the proposed coordinate against its exact rounded-f32 cell boundaries. On success, the full step is legal with no coordinate-to-cell divisions or individual map-cell lookup; otherwise use the existing exact cached-cell step and slide sequence. Cache hints can be stale and are checked on every fast-path use. No assumptions about the map layout, approximate reciprocals, or collision bypass.
- Shared region tables occupy 2,500 + 169 bytes of mask data for the 400x400 map; the existing per-slot four-byte cache is reused. Profiles movement-region, movement-region-active and movement-region-parallel. More branches and failed probes can make this slower in heterogeneous terrain. Map is immutable throughout World lifetime. Default remains specialized; native testing deferred.

## V1 continuation: indexed visibility word storage

- `TIDE_MEM_STORAGE=dense|indexed|adaptive` (dense control). Retain the same dense identity range and sparse high-ID fallback, but pack only occupied 64-bit words into the vector. Up to eight words use linear lookup over the existing active-word list; the ninth distinct word builds a 256-byte direct directory. One-based entries map word identity to packed value. Indexed mode promotes to the original dense representation before inserting its 256th occupied word; adaptive promotes at the 97th. Promotion is permanent for that set's lifetime (the scratch/phase sets still swap). Active-word order is preserved, and clearing resets only occupied entries. Supports scalar, mask and BMI2 membership without changing visibility, IDs or hysteresis.
- Dense storage may use 2,048 bytes of bit payload per set even for a single high-index word. Indexed with one word uses eight logical bit-payload bytes and no directory; with 32 occupied words it uses 256 logical bit-payload bytes + 256 directory bytes, excluding active-word list, vector capacities, allocator overhead and struct metadata. Actual RSS depends on allocation growth and previous crowds. Profiles mem-indexed, mem-adaptive and mem-adaptive-word. Small-list lookup, indirection and promotion thresholds need A/B. Added source-only lifecycle and dense parity regression. Native testing deferred.

## V1 continuation: borrowed scatter/gather GSO

- `TIDE_TX_SCATTER=on` (off default). Linux inline sends only: when no reliable message is due, there are at least 256 STATE records, at most 32 visibility runs, and the entire snapshot including the single TICK_END fits one existing <=40-segment GSO message, build stack DATA/STATE headers and bounded iovecs over the immutable grid record spans, original tail and static zero padding. Send synchronously with UDP_SEGMENT using sendmsg. No user-space copying of the STATE record payload, no borrowed data crosses a tick or sender queue, and frame counts/bytes/segment numbering are those of the owned packer. Reliable, fragmented, larger, async and error cases use the ordinary owned/batched path. A failed atomic UDP sendmsg is retried via normal packing/queueing; no additional intentional packet drop.
- Profiles tx-scatter and tx-scatter-direct; compare with --senders 0. Unlike the regular per-worker sendmmsg batches, this trades one synchronous syscall per eligible viewer for reduced payload-copy traffic. The kernel still copies/handles the data; this is not kernel zero-copy. Fragmented runs and high churn reduce eligibility. Added source-only byte-parity regression for padding, split runs and tail placement; native testing deferred.

## V1 continuation: owner-local UDP traffic diagnostics

- `TIDE_NET_STATS_BATCH=on` (off default): aggregate actual received/sent byte counts and kernel send failures on the existing owner threads. RX publishes after a polling/drain pass (one group-wide aggregate with grouped receivers); inline fan-out publishes at worker flush; async senders aggregate up to eight already-queued batches or one ring scan. Publish early at 1 MiB accumulated bytes or 32 dropped datagrams. No intentional delay waiting for more traffic. Never substitute estimated bytes, omit failures, or alter protocol rate counters. The diagnostic atomics can briefly lag actual traffic, especially around ring completion; external load-generator/referee measurements are unaffected. TCP counters remain unchanged.
- Profile net-stats-batch. Reduces shared counter cache-line traffic under concurrent send/receive load; additional branches and accumulator writes may outweigh benefits at low traffic. Native comparison deferred.

## V1 continuation: quiet reliable-prefix skipping

- `TIDE_TX_RESEND_HINT=on` (off default). Remember the minimum remaining resend wait among the messages already inspected in the previous tick. ACK removals can only make the deadline conservative (too early). Before appending new messages, record the old queue length; if the deadline has not arrived, skip that entire prefix with the VecDeque iterator and process only newly appended messages. Once due, scan normally and recompute the minimum wait. Preserve original resend interval, queue order, backlog limits, byte layout, and NEVER sentinel at the wrapping tick. Scatter checks use the same quiet-prefix bound and invalidate stale hints when necessary. No new timer thread, heap allocations, or changed reliability policy.
- Profiles tx-resend-hint and udp-resend-stats. Added source-only model regression covering ACK removals, new suffixes, skipped ticks, repeated ticks and u32 wrap. Two additional u32 fields per session; savings depend on reliable backlog size and ACK timing. Default full scan remains available. Native tests deferred.

## V1 continuation: native AVX2 assembly visibility kernel

- `TIDE_AOI=avx2-asm` selects an explicit x86_64 AVX2 inline-assembly implementation after the existing CPU/OS feature check. For full sixteen-lane blocks, interleave four independent coordinate subtraction and square chains across two YMM vectors, then perform the exact rounded addition and ordered <= comparisons. Eight-lane blocks use a separate path; incomplete tails remain the scalar reference. Near classification performs one comparison; far classification retains both entry and exit masks. Scratch registers use early outputs to prevent aliasing live inputs. No FMA, approximate reciprocal, unchecked tail reads, altered thresholds or protocol effects.
- Profiles avx2-asm and avx2-asm-bounds. Existing differential boundary test and kernel microbenchmark include the new dispatch. Assembly is opt-in: LLVM may already schedule the equivalent intrinsic implementation as well or better, and opaque assembly can restrict surrounding optimizations. Native compilation and measurement deferred.

## V1 continuation: reliable payload allocation and reorder storage

- `TIDE_REL_BODY=vec|inline|slab` (vec default). Inline holds up to 23 body bytes in the existing queue element instead of allocating a separate Vec. Slab additionally shares one Arc<[u8]> for whole-frame chunks of a valid reliable stream larger than REL_MAX and at most 64 KiB; each chunk holds its original byte range and sequence number. Larger streams keep per-chunk storage. No protocol, frame boundaries, ACK, resend or logical backlog limit changes. Cumulative ACK can retain the already-acknowledged prefix of one partially acknowledged slab until its last shared chunk is released. Slab mode uses a second frame-split pass and atomic reference counts; compare rather than assume faster. The enlarged Body enum may affect even the vec control layout, so compare against the parent commit for exact layout isolation.
- `TIDE_RX_FLAT_REORDER=on`: replace the receive-owned BTreeMap with a descending sorted flat Vec, capped at the same 64 pending entries. Binary-search inserts preserve the first accepted duplicate; in-order release normally pops the end without moving the remaining elements. Retains vector allocation between reorder bursts; adversarial reorder patterns may cause more shifts. RX uses the selected inline body mode, never retains borrowed datagram storage. Added rel-inline, rel-slab, rx-flat-reorder, rel-combined profiles and source parity regressions. Native execution deferred.

## V1 continuation: compiler and allocator comparison tools

- `tools/build_matrix.py` builds separate generic/native, fat/thin/off LTO, 1/4/16-codegen-unit and opt-level 2/3 release variants with Cargo environment overrides. Existing `Cargo.toml`, lockfile and competition `build.sh` are unchanged. Named LLVM CPU may replace native. Records compiler/host, commit, tracked source status, settings, binary SHA-256 and size. Keeps copied binaries; deletes isolated intermediate directories unless requested. With `--run`, compares all successfully built variants using the same unmodified local bot, runtime profile, worker settings and seeds, reversing order on alternating seeds. Failed builds/holds are recorded, not silently treated as passes. Build outputs are not portable if CPU-specific.
- `tools/pgo.py` now accepts CPU, LTO, codegen-unit and opt-level settings and a selected runtime profile, with matching control/training/evaluation worker and sender configuration. Training and evaluation seeds remain disjoint. `bench.py --baseline-profile` applies the same runtime settings to a control binary. Optional `--server-preload` and `--baseline-preload` allow installed allocator shared libraries (e.g. jemalloc or mimalloc, supplied by the cloud user) to be compared on the identical binary, recording library hash. Explicit server-only preload; inherited preload removed from both processes. No allocator dependency or competition defaults changed.

Examples from the submission directory:

```sh
python3 tools/build_matrix.py --list
python3 tools/build_matrix.py --variants generic-fat native-fat native-thin native-off
python3 tools/build_matrix.py --run --count 2000 --secs 300 --workers 6 --senders 2 --profile udp-split-combined
python3 tools/pgo.py --target-cpu native --lto thin --codegen-units 1 --runtime-profile udp-split-combined --workers 6 --senders 2
python3 tools/bench.py --profiles default baseline --baseline-profile default --server target/release/tide-server --baseline-server target/release/tide-server --server-preload /absolute/path/to/installed/allocator.so
```

Use an identical unmodified referee/load generator. Local runs share host resources; confirm finalists with the actual competition environment. No builds, PGO training, allocator or performance tests run in this session.

## V1 continuation: bounded runtime configuration search

- `bench.py --setting KEY=VALUE` and `--baseline-setting KEY=VALUE` allow explicit, logged combinations of known runtime options. `tools/tune.py` performs a budgeted coordinate search over selected knob families (threads, IO, grid, AOI, membership, movement, fan-out, identity cache, packing, queues, reliability, statistics), deduplicates configurations, and normalizes ineffective combinations (e.g. async-only queues with zero senders). Unsupported CPU paths remain ordinary startup failures; nothing modifies the referee or hides a failure.
- Every promoted configuration must pass every exploratory seed at the requested population. Rank by worst-seed tick p99, then worst-seed bytes/player/s, then worst-seed input p99. Void, invalid, failed, missing-metric or partial trials are not ranked. Select finalists plus a passing control and compare them on disjoint seeds with at least 300-second holds, alternating order. Write `selected.env` only for a complete passing final result. All raw configs/logs/reports remain under the output directory. Fixed-population coordinate search is not global optimization, official capacity, or a substitute for conformance/official holds. Search budget counts configurations, with multiple holds per configuration; final holds are separate.

```sh
python3 tools/tune.py --list-groups
python3 tools/tune.py --count 2000 --groups threads io grid aoi --max-configs 24
python3 tools/tune.py --count 5000 --groups membership movement fanout packing reliable --start-profile core-combined --max-configs 30 --seeds 42 84 --final-seeds 617 2027
```

Use a population near the locally observed capacity, then validate independently and re-ramp on the official target. No local or cloud runs performed here.

## V1 continuation: persistent SIMD motion tiles

- `TIDE_SIM_ITER=persistent|persistent-parallel`: maintain an optional array of eight-lane movement tiles as a derived cache, updated on MOVE/layer changes and slot lifecycle. Every simulation writes both tile coordinates and authoritative player coordinates before other subsystems observe them. Empty tiles skip all player reads; active tiles avoid repeated gather of directions, layers and positions. Dense tiles use the existing AVX2 proposal kernel with exact scalar terrain resolution; sparse tiles retain scalar movement. Parallel variant owns disjoint slices of tiles/rows. No additional authority, protocol change, or delayed positions. Developer overrides enabled at startup, incompatible movement modes, or missing AVX2 use ordinary scalar traversal; join/reuse/stop clear cached lanes. Default scan unchanged. Memory increases by one tile per eight allocated slots; frequent commands may offset gather savings.
- Profiles sim-persistent and sim-persistent-parallel; tuner movement family extended. Added source-only command/churn differential regression. Native testing deferred.

## V1 continuation: fishery reply recycling

- `TIDE_FISH_RECYCLE=on`: after the simulation copies a fishery reply's encoded frames and applies its player flags, return bounded empty frame allocations and reply-array capacities on the next ordinary command/deadline batch. Worker reuses them in the existing direct JSON frame encoder and common fight-frame copies. No extra wake, message batching delay or change in action/reply ordering. Each retained frame pool is bounded to 512 KiB, 256 buffers and 8 KiB per buffer, plus reusable reply vectors of up to 4096 capacity; in-flight replies and the normal outbox are not subject to these retention caps. The worker and simulation own separate pools. Oversize messages keep normal allocation behavior. Default remains off.
- Combine boat/deep/ferry lookups into a single account lookup when publishing player flags; identical original conditions and role lookup. Added fish-recycle profile and optional fish tuning family. Source regression covers frame reuse, budget, and flags; native execution deferred.

## V1 continuation: BOLT post-link optimization

- `tools/bolt.py` builds a separate unstripped server with linker relocations (`--emit-relocs`), optionally from matching LLVM PGO profile data, or accepts an existing relocation-enabled ELF. Checks .rela.text/.symtab, instruments it with llvm-bolt, collects separate per-process profiles on independent training holds, merges them with merge-fdata, and emits block-layout, function-layout and hot/cold-split variants. Each rewritten binary is compared against its exact pre-BOLT binary under identical runtime options and disjoint evaluation seeds (at least 300 seconds). Tool/version compatibility, profile creation, rewrite failures, binary hashes, and local hold results are recorded. Missing profiles fail rather than reusing stale data.
- Training-only normal exit uses the existing signal hook, with an explicit 60-second shutdown timeout for instrumentation output. Normal benchmark and competition defaults are unchanged. BOLT can improve instruction-cache/branch locality but is not guaranteed to improve Rust/LLVM code; some BOLT builds may not support this ELF, instrumentation runtime or selected layout. This experiment requires compatible tools on Linux x86_64, not a new dependency in the submission. No instrumented/rewritten binary or profile is checked in. See upstream guide https://github.com/llvm/llvm-project/blob/main/bolt/README.md.

```sh
python3 tools/bolt.py --target-cpu native --layouts blocks functions split --runtime-profile core-combined --workers 6 --senders 0
python3 tools/bolt.py --pgo-profile /absolute/path/to/matching/merged.profdata --target-cpu native --lto thin --runtime-profile core-combined
```

BOLT training, rewriting and evaluation are deferred to the cloud. Rebuild with the same settings as the PGO profile when combining the two.

## V1 continuation: lazy quest progress storage

- Structural optimization: untouched quest books hold an optional pointer, active mask and unlock/permit counters instead of an inline 48-entry progress array. An immutable default array supplies snapshot/prerequisite/completion reads, and successful accept/claim or explicit developer/test mutation allocates private progress. Invalid interactions and catch/gear events with no active quests do not allocate. Active quest credit keeps the existing bitset iteration and mutation logic, including repeat generations/cooldowns. No quest/reward/availability change. For accounts with no quest progress this removes 48 progress records from their account row (the original 12-byte Progress layout implies 576 bytes before alignment; actual size depends on compiler); progressed accounts pay one separate allocation and pointer indirection. Compare this commit to its parent for structural A/B. Source regression covers shared read defaults, rejected interaction, isolated mutation and reset; native tests deferred.

## V1 continuation: paged fishing session directory

- `TIDE_FISH_SESSIONS=hash|paged` (hash default). Direct two-level ID lookup for IDs below 2^20, with 256 entries per allocated page. Pages allocated on first live session, freed on last removal; directory grows only as needed and is bounded to 4096 pointer slots. High IDs use the original hash map, without admission or identity truncation. No token, reconnect, account slot or social membership changes. Hot gear lookup and player flag publication avoid hashing normal IDs. Sparse live sessions within pages may consume more memory than hashing; dense sessions should benefit from direct indexing. Source regression covers page boundaries, overflow and reuse. Profiles fish-paged and fish-paged-recycle, fish tuner extended; native tests deferred.

## V1 continuation: allocation-bounded ranking boards

- `TIDE_RANK_BOARD=sort|top` (sort default). Instead of cloning every enrolled name and sorting the whole season, scan borrowed rows once; maintain a fixed ten-entry ordered stack array and count positive scores plus the rows strictly ahead of the requesting player. Original key (descending score, ascending ID), zero-score rank, enrollment count, own row outside the top ten, and all four ranking categories remain identical. Only the returned own row and at most ten leaders clone strings. Cost is O(N) for fixed K=10, with O(K) auxiliary candidate storage; the original full sort remains the control. Season caps remain unchanged. Profiles rank-top and fish-social; optional rank tuner family. Source differential regression compares serialized boards at all ranks, ties, missing identities and rollover. Native testing deferred.

## V1 continuation: compact social roster identities and guild contributions

- Structural social-state optimization: party/guild roster entries and their reverse membership indexes share a single Arc<str> account-token allocation; invitation indexes share the invitation's allocation, and successful acceptance reuses that same identity instead of copying it. Ranked team rosters similarly share identities with their reverse index. Borrowed str lookups preserve exact string equality; nothing introduces token hashing collisions as identity, global token interning, connection-ID substitution, or token exposure on the wire. Public roster interfaces remain unchanged. Each roster/index pair saves one string allocation, with reference-count overhead on ownership changes; there is no new atomic operation per lookup.
- Guild contribution state uses fixed parallel arrays of eight full u32 seat IDs and u16 capped XP (48 bytes payload), replacing a per-guild contribution hash table. The existing nonzero, nonreused seat IDs remain exact; on departure, both the seat and XP slot are cleared. Original XP cap, claim checks, revision validation, and contribution credit order remain unchanged. Full seats are bounded by the existing eight-member roster, not a new restriction. Source tests cover allocation sharing, disband and seat reuse. These structural changes are compared against their parent commit; native tests deferred.

## V1 continuation: exact catalog-derived fishing tables

- `TIDE_FISH_TABLES=on` (off default): precompute complete outcomes of the 400 ordinary and 4000 shoal open-water rolls; regional/depth catch value and pull-count results indexed by the original chosen species and weight; five rod quality rows (0..150, with higher quality saturated at the validated maximum threshold). Tables call the original formulas, warmed once in the fishing worker. Preserve the same RNG calls, ordering, probabilities, secret/mutation/tide substitutions, and exact integer rounding. No probability approximation, generated fish, cached random number or economy change. Tide variants share their identical base weight results only after comparing formula inputs. Weight table payload bounded to 1 MiB with formula fallback for oversize ranges, plus 4400 Catch entries and 755 rod bytes. Larger shared tables trade arithmetic/division and repeated catalog access for extra cache/memory traffic; actual speed is unmeasured.
- Profiles fish-tables and fish-tables-paged; optional fish-tables tuning family. Added source-only exhaustive checks of all current catalog weights, open-water rolls and rod quality values. Native execution deferred.

## V1 continuation: lazy village/association/festival progress

- Structural account layout: the five association commission rows and five rival rows now have independent optional boxed arrays. Membership is inline; board reads, joining alone, rejected claims and ordinary catch events without an accepted rival do not allocate the rival array. Allocate commission records on actual credit/spending or successful claim, rival records on accepted challenge. Festival progress allocates on successful enrollment/deal completion, and village delivery window history allocates on completed delivery. Immutable defaults serve all untouched reads; existing active masks, cooldown windows, marks, standing, rewards and developer presets retain their semantics. The untouched account removes the inline 10 association records, 5 festival records and 15 optional market-window entries in exchange for four optional pointers; progressed accounts incur extra allocations/indirection. Compare to parent commit for structural A/B. Added source-only allocation/lifecycle checks; native execution deferred.

## V1 continuation: validated direct UDP receive index

- `TIDE_RX_INDEX=hash|direct` (hash default). Keep authoritative address lookup, but place receive-local sessions in a dense vector and cache 4096 candidate row indices per socket using the server-generated session cookie (excluding its forced low bit). On DATA, accept a cached candidate only after checking the complete SocketAddr and full cookie. A miss uses the authoritative address map and validates the cookie before refreshing the hint. Swap-remove updates the address index; stale hints, cookie collisions, spoofed/invalid addresses and reused slots cannot authenticate a different connection. No changed cookie generation, packet validation, rate limits, ACK policy or admission. Dense rows also make timeout/rate-reset scans contiguous; simultaneous timeout notifications can be ordered differently than hash iteration. Costs 32 KiB of hint storage per socket on x86_64 plus a separate address index, and collision-heavy traffic may be slower. Profiles rx-direct-index and rx-direct-split; optional rx-index tuner family. Source differential regression exercises deliberately colliding cookies, churn, IPv6 and timeout collection; native tests deferred.

## V1 continuation: socket buffer and receive scheduling alternatives

- Requested UDP socket memory can be varied independently with `TIDE_UDP_RCVBUF` and `TIDE_UDP_SNDBUF` (64 KiB..128 MiB, defaults 32 MiB). Startup logs each actual SO_RCVBUF/SO_SNDBUF result and any setsockopt error. Linux reports internally doubled/capped values; different requested sizes may be equivalent under unchanged sysctl caps. No privileged force-buffer option or host sysctl is applied by this code. Smaller buffers may save kernel memory but can drop bursts; excessive buffering can worsen latency.
- `TIDE_RX_BUDGET` 64..8192 (default 256): grouped receiver per-port work budget, still round-robin with nonblocking repoll after possible exhaustion. A recvmmsg batch may overshoot the exact budget by up to width-1; single-port drain policy unchanged. `TIDE_RX_POLL_MS` 1..20 (default 20): idle poll timeout; readiness and flush wakers still wake immediately. `TIDE_UDP_BUSY_POLL` 0..100 microseconds (default 0): optional Linux SO_BUSY_POLL, logs effective value/errors; benefit depends on kernel/NIC support and CPU availability. No changed wire limit, rate limits, tick frequency, or admission policy. Busy polling is opt-in and can hurt on the eight-vCPU target.
- Profiles udp-buf-4m/16m/64m, rx-budget-64/1024 (grouped receivers), rx-poll-5, rx-busy-poll-20. Optional socket-buffers and rx-schedule tuner families. Runtime defaults unchanged. Native and cloud measurements deferred.

## V1 continuation: spatial gather prefetch and trivial incremental merge

- `TIDE_GRID_PREFETCH=0|4|8|16|32` (0 default). Compact, packed and incremental sorted records gather positions/flags indirectly from authoritative hot player rows. Optional x86_64 T0 prefetch hints issue bounded in-allocation addresses several records ahead, also hinting the identity-frame cache when enabled. No speculative unchecked loads, change in sorting order, stale data, or protocol modifications. Separate compile-time specializations keep the zero-distance path free of prefetch branches inside the loop. Full-record layout does not gather and ignores the option. Other architectures treat hints as no-ops. Profiles grid-packed-prefetch-4/8/16/32 and grid-incremental-prefetch; optional prefetch tuner family. Distance and cache pollution require A/B. Source grid lifecycle regression exercises the prefetched modes, stationary ticks and wide-ID fallback.
- Incremental rebuild: if no records moved or joined, the retained sorted subsequence is already the result. For a completely unchanged set, leave original records untouched (positions/flags are gathered live); for deletion-only changes swap in the retained records; for an all-moved set swap in the sorted moved records. This removes the second full record copy in these cases while keeping the general ordered merge for mixed changes. Structural shortcut, compared against parent if needed. Native tests and measurements deferred.

## V1 continuation: optional Linux UDP GRO receive aggregation

- `TIDE_RX_GRO=on` (off default, Linux batched receive required): request UDP_GRO on sockets and supply aligned ancillary storage per recvmmsg slot. The kernel reports original segment size in UDP_GRO control metadata (native int, see https://github.com/torvalds/linux/blob/master/include/linux/udp.h); parse it with checked bounds and accept a shorter final segment. Run the unchanged packet parser, source/cookie validation, byte/message limits and reliable receive state separately for every reconstructed original datagram, in order. Count original datagrams against receive budgets; an already-read aggregate/batch can overshoot a budget. Unaggregated/empty datagrams retain their boundaries. Reject malformed/truncated metadata, never feed an aggregate as one DATA message. If recvmmsg is unavailable, GRO scratch retains recvmsg ancillary reception; unsupported socket option reports an error and stays ordinary receive. No change to clients or referee, no UDP payload/MTU increase.
- Profiles rx-gro, rx-gro-32, rx-gro-direct; optional rx-gro tuner family. Benefit depends on actual aggregation of same-flow ingress, NIC/kernel and client behavior. Ancillary parsing and additional per-slot control memory can cost more when traffic is not aggregated. Source regressions cover both control value sizes, short final segment, malformed metadata and unchanged ordinary loopback path; not run natively.

## V1 continuation: parallel spatial snapshot publication

- `TIDE_GRID_PARALLEL=0|1024|4096|8192` (0 default): above the selected live-row threshold, reuse initialized output vectors and publish six disjoint zipped Rayon slices (keys, coordinates, IDs, slots, 13-byte STATE records). Full/compact/packed/incremental sort results retain the identical ordered indices. Each task writes only its own position, with no per-record lock, temporary worker copy, atomic cursor or unchecked initialization. Separate slot-indexed INFO cache refresh when enabled; all tasks join before row lookup/membership or fan-out. Below threshold use existing sequential publication. Software gather prefetch applies to the sequential backend only; above threshold it is not used. Extra scheduling/initialization overhead and shared memory bandwidth may outweigh gains; tune threshold and workers together.
- Profiles grid-parallel-1024/4096/8192, grid-packed-parallel and grid-incremental-parallel; optional grid-publish tuner family. Extended grid lifecycle regression to compare exact same-backend wire ordering across parallel/sequential rebuild, movement, churn and wide IDs. Native tests deferred.

## V1 continuation: exact BMI2 membership shortcut

- `TIDE_WORD_FAST=on` (off default, word/word-runs BMI2 only): for an ordered validated block with identity bitmask B and n lanes, PDEP(full_n,B)=B and PEXT(PDEP(m,B),B)=m. If outer mask is a subset of entry, then candidates intersect (old union entry) equals candidates (after exact self exclusion). Use the block mask directly for full outer acceptance, omit entry deposit for full/zero entry, and reuse the original outer mask whenever visible equals the original deposited bits. Zero/new-all masks bypass extraction as well. Partial masks and actual removed self lanes still use exact deposits/extractions. Same insert/departures and STATE runs, no loosened visibility thresholds. Dense all-accepted, fully-known blocks with no self can skip all four BMI2 operations; partial/hysteresis blocks may incur extra branches. Runtime dispatch preserves original path. Profiles membership-word-fast, membership-runs-fast, membership-runs-fast-bounds; optional word-fast tuner family. Source differential checks across 8..16 lanes, sparse ordered IDs, self/no-self, full/zero/partial masks and fresh/known states. Native testing deferred.

## V1 continuation: portable grouped visibility membership

- `TIDE_MEMBERSHIP=grouped` (opt-in; mask default): aggregate accepted dense identities belonging to the same membership word within each SIMD block, regardless of lane order. Read the old word once per run and commit pending bits with a single OR insertion; sparse IDs retain their exact original hash-set path. Due scans use the unchanged old membership to implement entry/exit hysteresis; non-due scans include pending insertions when deciding freshness. First-visit dense word order, fresh INFO order, STATE masks, self exclusion and departure sets remain unchanged. No BMI2 instruction, sorting change, new identity cap or approximate arithmetic. For k accepted identities in the same word the grouped path does one word read and at most one word update instead of k per-lane operations (due scans still update the separate next set). Isolated words may cost extra branches and bit arithmetic; measure before choosing it.
- Profiles membership-grouped, membership-grouped-adaptive, membership-grouped-bounds; optional membership-grouped tuner family. Added source differential regression for all three storage layouts, sparse IDs, mixed/repeated words, arbitrary lane order, masks and self exclusion. Native tests and cloud benchmarks deferred as requested.

## V1 continuation: bitmap-ranked spatial rows and fused radix

- `TIDE_GRID_LOOKUP=bitmap` (direct remains default): store seven 64-bit occupied-column masks and prefix popcounts per phase/row, plus one exact sorted offset per occupied column and one end sentinel per row. The number of offsets is <= occupied cells + 1600, instead of the span including gaps in every row. A boundary's rank is prefix[word] + popcount(word & lower_bits); both inclusive range endpoints map to the identical binary-search indices. No truncation of player counts, coordinate approximation, ordering or visibility changes. A 1601-entry next-nonempty-row directory skips empty rows during fan-out, preserving phase/row order and candidate counts. Bitmap metadata is larger than the old row headers; popcounts may cost more than direct reads in dense contiguous rows.
- `TIDE_GRID_SORT=radix-fused` (comparison remains default): count both 10-bit digit histograms in a single traversal, because stable low-digit sorting cannot change the high-digit histogram. Skip either constant digit and use a contiguous copy instead of the second scatter if necessary. Preserve stable equal-key order of the existing radix backend. Full, compact and packed key-only paths supported; packed BMI2 ordering retains the existing integer comparison fallback and incremental retains its own merge. Counting and scatter locality still require cloud A/B.
- Profiles radix-fused, grid-bitmap, grid-bitmap-bounds, grid-packed-fused, grid-packed-fused-bitmap; tuner grid-lookup and grid families extended. Source regressions compare exact indices, empty-row iteration and full record identity/order, including constant digit cases. Native tests and benchmarks deferred.

## V1 continuation: lazy UDP expiration and receive scheduling

- `TIDE_RX_IDLE_INDEX=on` (off default): one ordered timeout deadline per live socket address. Valid DATA updates only last_rx, and a due check either expires at the original strict >5-second threshold or reschedules using the latest activity. Early close removes the scheduled entry; address reuse never inherits the old deadline. Cross-thread kill requests publish the flag and enqueue one (address, connection identity) notice on the receive owner's queue. Drain notices at the original 50ms sweep cadence, validate identity, and ignore stale notifications. No all-session timeout/kill scan in indexed mode, no per-packet tree update, no extra wake or queue entry for duplicate kill requests. Kill and timeout notifications may be ordered differently from the previous hash/row scan; normal receive, rate windows, cookies, retransmission and source-port replies unchanged. Index storage O(live sessions), insert/delete/due checks O(log live sessions); ordinary active traffic amortizes timeout rescheduling to roughly once per five seconds per session. The extra session pointer/metadata and BTreeSet allocations are a trade-off.
- `TIDE_RX_BATCH_CLOCK=on` (off default, Linux batched receive): one monotonic timestamp per successful recvmmsg batch, including separately parsed GRO segments. DATA refreshes last_rx monotonically using the syscall-return timestamp rather than the per-datagram processing timestamp. Handshakes retain exact clock reads; single recv_from retains the old timestamp. Timeout reference shifts by batch processing delay (usually small, not guaranteed); keep off if strict per-datagram processing-time semantics are required. No changes to tick windows, cookie epochs, ACKs, or message admission.
- `TIDE_RX_READY_ONLY=on` (off default, grouped receivers only): mark socket tokens from Mio events, retain budget-exhausted ports across nonblocking polls, and probe all ports at least on the existing 50ms sweep interval as a recovery path. Avoid recv syscalls on unready ports in ordinary passes. Original round-robin order, drain budget, flush wake and event publication retained. Unexpected socket errors still get periodic probes. Benefits depend on actual ready-port density; compare at identical positive grouped receiver counts.
- Profiles rx-idle-index, rx-idle-direct, rx-batch-clock, rx-ready-only, rx-indexed-ready; optional rx-idle, rx-clock, rx-ready tuner families. Source regression compares deadline results against the full scan across refresh, exact timeout boundary, forced close, duplicate notices and address reuse on both RX directories. Native compilation and benchmark execution deferred.

## V1 continuation: exact shared geometry and Morton fan-out

- `TIDE_SHARED_AOI=0|2..64` (0 default). Count bit-identical (x,y) coordinates in the immutable grid snapshot. For groups meeting the threshold, compute the normal candidate window, row bands and SIMD/word-run masks once for the current due phase and share nonempty geometry blocks. Each viewer still separately excludes its own ID, applies old membership/entry hysteresis, inserts fresh INFO, produces STATE runs and departures, and emits its own tail and reliable UDP state. The same streaming scan is used for cache misses. No coordinate rounding, approximate distance, cross-tick reuse, shared membership or shared transport identity. Rebuild invalidates all plans; the snapshot tick must match. Cache storage is bounded to 262144 geometry blocks and 16384 plans (coordinate counting scratch is O(live population)); groups beyond the budget fall back exactly. Stable snapshot traversal determines the cached groups. This is an exact coincident-viewer optimization, not yet general reuse for nearby noncoincident viewers. Counting/scratch cost and reduced parallelism during precomputation can outweigh savings at dispersed positions.
- `TIDE_FANOUT=spatial` (rayon default): collect one disjoint mutable View reference per live slot, sort by exact Morton-interleaved cell coordinates (across phases) then slot, and process adjacent sorted ranges with Rayon. No raw pointer aliasing, lock around views, authoritative slot reorder or skipped viewer. One temporary ordering allocation and O(N log N) sorting can cost more than improved cache reuse; compare to existing contiguous and weighted modes. UDP packing and per-viewer event order unchanged, but order across viewers can differ.
- Profiles shared-aoi-2/4/8, fanout-spatial, shared-aoi-spatial; optional shared-aoi and fanout tuner families. Added source regressions for individual histories, coordinate-bit distinction, all membership modes/bounds, and live slot visits after churn. Native execution and performance selection deferred.

## V1 continuation: exact subcell bounds and rebased membership words

- `TIDE_CELL_BOUNDS=subcell` (off default; on retains the older 25-unit cell-pair bands): precompute signed row bands for each of 25 viewer subcells (5x5 within a 25-unit cell) and both update radii. The viewer's exact nonnegative integer floor chooses a closed 5-unit interval; the last interval includes 10000. Subject cells keep their original rounded-f32 classification padded by one unit. Compute exact integer min/max absolute differences between intervals, square and add; monotonic correctly rounded f32 subtraction, multiplication and addition give conservative rejection/full-entry acceptance. Signed bounds permit asymmetric rows. Only candidate elimination and provably full-entry spans use the table; all remaining positions are processed by the unchanged exact kernel. Existing rectangular window, phase cadence, old membership, output order and self exclusion remain authoritative. The tables use 2*25*17*4=3400 bytes payload. The tighter bounds can reduce candidate and SIMD work for noncoincident viewers without any coordinate quantization in the actual distance comparison. Added subcell-vs-reference source tests, world-edge and signed-column checks.
- `TIDE_MEM_STORAGE=window` (dense default): a rebased contiguous word vector spans only the minimum through maximum touched dense word. Reads subtract its checked first-word offset, high IDs use the same sparse set, and low-word growth shifts the old range safely while preserving absolute active-word order. Clear retains capacity but resets logical length and base, so the next due scan can start at a new high word without zero-filling preceding words. A set with one word numbered 250 stores one logical u64 rather than 251 (capacity may differ). Widely separated IDs or repeated lower-word growth may cost more than dense/indexed/adaptive; select via A/B. Added source coverage for all four layouts, mixed IDs and rebasing.
- Profiles cell-subcell, cell-subcell-bitmap, mem-window, mem-window-grouped, cell-subcell-window; optional cell-bounds and mem-storage tuner families. Native compilation and performance testing deferred.

## V1 continuation: hierarchical counting sort and persistent row-relative directories

- `TIDE_GRID_SORT=hierarchical` (comparison default): stable 1600-row counting scatter, then stable within-row column sorting, using one reusable 400-counter histogram instead of a flat 640000-counter table. Return directly if all keys are already sorted; copy already sorted rows; use stable insertion for rows of <=16 records, otherwise count/scatter only the used column span. Histograms use 2000 usize counters (16 KiB on 64-bit); one reused record scratch vector. Exact stable order matches the key-only radix reference, including ties, and the same authoritative coordinates and flags are published. Full, compact, packed key-only paths supported; packed ordered BMI2 retains comparison fallback and incremental retains its merge. Costs O(N+1600+sum of occupied large-row spans) with the bounded small-row insertion term O(16N); may lose to radix on densely dispersed rows or comparison on small loads.
- `TIDE_GRID_LOOKUP=persistent` (direct default): retain each row's occupied-column bitmap, rank prefix and relative offsets across ticks. Swap the prior published key/row vectors into reusable scratch before publishing current positions; equality of complete old/new sorted row key slices proves that every relative offset is unchanged. Only changed rows rebuild, and changes in a preceding row merely change the current base offset. The small next-nonempty-row directory is rebuilt only if emptiness changes. No stale geometry, hashed equality, cached identities, suppressed updates, or new population cap. Costs an extra key/row vector and retained row-local allocations; the worst case still compares/scans keys and rebuilds every changed row. Exact reference query results and phase order are preserved.
- Five profiles: grid-hierarchical, grid-packed-hierarchical, grid-persistent, grid-incremental-persistent, grid-hierarchical-persistent. Extended grid and grid-lookup tuner families. Source regressions compare stable record order, relative offsets through insert/remove/churn, skipped rebuild counts, row traversal, full snapshot multiset and parallel/incremental order. Native testing and performance selection deferred.

## V1 continuation: tagged world identity directories

- `TIDE_WORLD_INDEX=paged` (hash default): replace both simulation-owned connection-to-slot and player-ID-to-slot hash tables with a 1024-entry lazy page directory. A page holds 256 compact u32 slots, the full upper identity tag and a live count; absent slots are marked by u32::MAX. Page and within-page selection use shifts/masks, with a full page tag check. Empty pages are released. Page collisions and slots outside the compact representation use the exact full-key usize hash fallback. Replacement/removal checks both representations, and no high identity is narrowed or aliased to a reused slot. Common live lookup is two indexed loads plus tag/empty checks, without hashing. Directory pointer payload 8 KiB per map on 64-bit; 1 KiB of slot payload per touched page.
- `TIDE_WORLD_INDEX=flat`: fixed 65536-entry u64 tagged directory (512 KiB per map). Full 32-bit key in the upper half, slot+1 in the lower half; zero is empty. One indexed load, full tag check and exact overflow fallback. Tags make all identity values including zero and u32::MAX unambiguous. Live collisions remain losslessly in overflow; no admission cap, no external protocol changes. Both backends preserve join, close, fishing target and reply routing semantics. Pending handshake map stays unchanged. Pages trade an extra pointer load and churn allocations for smaller memory; flat trades fixed memory for fewer pointer loads. Existing hash control remains available.
- Profiles world-paged, world-flat, world-paged-udp; optional world-index tuner family. Added source regressions for collisions across page/flat windows, high IDs/slots, replacement, deletion, empty-page reclamation, stale connection messages and slot reuse. Native execution and performance selection deferred.

## V1 continuation: cached live-slot snapshot gathering

- `TIDE_GRID_LIVE=on` (off default): maintain a packed occupancy bitmap of authoritative live slots at join/close, and rebuild the ascending slot list only when occupancy changes. Ordinary ticks reuse the cached list; churn enumerates set bits with trailing-zeros/clear-lowest-bit instead of loading every vacant Player row. Full, compact, packed (including overflow fallback) and incremental newcomer gathering use independently monomorphized live or scan iterators. Both produce identical ascending slot order, preserving stable spatial tie order, full visibility and packed fallback. No change to authoritative arrays, per-tick positions or stable IDs. The incremental seen bitmap clear and optional parallel INFO cache traversal still operate over the slot array; those are separate costs. Additional memory is one bit per allocated slot through the highest live slot, plus one usize per cached live slot (retained capacities may exceed lengths). Dense worlds may favor the original contiguous scan; sparse/churned worlds can avoid touching large vacant rows.
- Profiles grid-live, grid-live-persistent, world-paged-live; optional grid-live tuner family. Source regressions exercise idempotent updates, bit/word boundaries, trailing empty-word trimming, sparse slots, slot reuse, all four snapshot record modes, stable wire order and wide-ID fallback. Native compilation and benchmarking deferred.

## V1 continuation: stable parallel counting scatter and row sorting

- `TIDE_GRID_SORT=radix-parallel` or `hierarchical-parallel` (comparison default); `TIDE_GRID_SORT_MIN=4096` by default, configurable 1..1048576. Reuse the global Rayon pool and reusable per-chunk histograms. Partition the immutable source into contiguous chunks (at most the worker count, about 512 records minimum); count private histograms, prefix in digit-major then original chunk order, and scatter directly into preassigned disjoint intervals. For chunk c/digit d, start = sum_{e<d} sum_j H[j,e] + sum_{j<c} H[j,d]. These intervals partition the initialized destination, prove no write aliasing, and preserve equal-key input order regardless of execution scheduling. The only new unsafe operation is a bounded pointer write inside the private synchronous scatter; initialized Copy records, stable pure digit functions, immutable source and exclusive destination, joined workers, and exact counted intervals are required. No new threads, atomics or locks in the per-record scatter. No uninitialized storage. Constant-digit pass is the identity and leaves destination untouched. Parallel radix recomputes high-digit chunk histograms after the first pass because the first scatter changes the per-chunk distributions; the fused sequential path is used below threshold or with one worker.
- Hierarchical parallel mode scatters into phase/row buckets first, then recursively partitions disjoint mutable row slices by approximate population and sorts each row independently with stable column counting, small-row insertion or direct copy. Already sorted input bypasses scatter; a single occupied row uses the sequential hierarchical fallback. Extremely skewed rows may leave some workers idle. Both modes integrate full, compact and packed key-only sort, retain packed ordered BMI2 comparison fallback and incremental merge. Extra scratch is O(chunks*1024) or O(chunks*1600) counters plus existing record scratch; barriers, prefix cost, false sharing at interval edges and concurrent memory bandwidth may outweigh benefits. Defaults unchanged.
- Profiles grid-radix-parallel, grid-hierarchical-parallel, grid-packed-radix-parallel, grid-packed-hierarchical-parallel, grid-packed-parallel-all; optional grid-parallel-sort tuner family. Source regressions cover 1/2/4/8 Rayon workers, constant digits, one row, high skew, ties and exact record bits. Native execution and performance selection deferred.

## V1 continuation: persistent cache-affine fan-out and fused worker flush

- `TIDE_FANOUT=affine` (rayon default): assign fixed contiguous viewer-slot tiles to the existing persistent Rayon workers. Initial owner is tile index modulo worker count; growing the slot array does not shift earlier tile ownership. `TIDE_FAN_TILE=16|32|64|128|256` (64 default). Dispatch once with Rayon broadcast, which runs the closure on each actual worker, unlike stealable ordinary tasks. Scoped disjoint mutable tile slices are handed to each worker under one queue lock per worker; no per-viewer locks, unsafe pointers, new threads or changes to authoritative slot layout. The plan persists but scoped job-reference vectors are allocated each tick. Each worker reuses its existing TLS UDP batching, recycling and SPSC lanes. Optional TIDE_PIN_FAN continues to apply.
- `TIDE_FANOUT=affine-balanced`: same sticky ownership, with a population/work-hint-weighted greedy reassignment considered every 32 ticks. Only consider when the estimated heaviest worker exceeds 125% of ideal average; accept a new plan only if estimated peak work improves by at least 12.5%, preferring existing owners on ties. Preserve every tile exactly once. Estimates use previous candidates and encoded bytes, so fixed ownership can be worse for moving hotspots, isolated expensive tiles or variable OS scheduling. Both modes are opt-in A/B, not automatic performance claims.
- Workers flush their own thread-local UDP queues and traffic counters before returning from the joined broadcast. This fuses the previous separate all-worker flush dispatch into the fan-out. The caller still flushes its TLS and waits for asynchronous ring completion before the next tick; the existing channel behavior and reliable resend semantics are retained. Every worker flushes even if no assigned viewers. No new producer endpoints or skipped sends.
- Added fanout-affine, fanout-affine-32, fanout-affine-128, fanout-affine-balanced, fanout-affine-rings profiles; expanded fanout and optional fanout-affine tuner families. Source regressions check exact actual worker index, stable owners under growth, all live/vacant slot visits, one finish per worker, and reassignment gating. Native compilation, concurrency tests and benchmarks deferred.

## V1 continuation: grouped noncoincident visibility geometry

- `TIDE_GROUP_AOI=0|2..64` (0 default). Group actual viewers by the full near/far rectangular window endpoints and, when enabled, exact cell/subcell band anchor. Per-axis bit packing is injective for the fixed grid and band class; HashMap equality checks the entire key. Members need not have equal coordinates. Construct the original ordered block plan once per qualifying group, using the independent minimum x/y coordinates (identical window key), then bound each subject's exact rounded f32 squared distance over the group's actual min/max rectangle. Rounded subtraction is monotone; absolute distance extrema occur at the endpoints or zero when inside the interval; nonnegative squaring and addition are monotone. This proves full-entry, outside, or outer-only classifications for all group members. Uncertain lanes still run the original exact calculation: up to four scalar lanes or the unchanged full SIMD block otherwise. Existing full-entry cell bands bypass even the group-bound classification. No approximated position or change to entry/exit thresholds, self exclusion, phase cadence, per-viewer membership, INFO/LEAVE or STATE ordering. Group queries validate both the full key and exact extent, and plans are invalidated each rebuild. Exact coincident sharing has priority; viewers already covered by that cache need not populate group extents.
- Each group cache is independently bounded by the existing 262144-block and 16384-plan constants; overflow discards incomplete plans and uses exact streaming fallback. Coordinate grouping scratch is O(live population), retained allocations reused. Group preparation remains serial and may cost more than the savings when groups are small or boundary-heavy; dense uncertainty deliberately retains SIMD. Candidate metrics preserve the original block-plan candidate count rather than counting only uncertain lanes. Added group-aoi-2/4/8, group-aoi-subcell and group-aoi-affine profiles plus optional group-aoi tuner family. Source regressions cover all membership and bound modes, distinct viewer positions, boundary crossings and hysteresis, and scalar/SIMD mask equivalence. Native compilation and benchmarking deferred.

## V1 continuation: tick-bucket and exact timing-wheel fishing deadlines

- `TIDE_FISH_DEADLINES=bucket` (tree default): group active rounds by absolute deadline tick, with a stable round-ID-ordered contiguous vector for each distinct tick. Normal globally increasing round IDs append; arbitrary insertion and duplicate-key replacement retain full map semantics. Deadline ties resolve by original ascending round ID, including early completion and cancellation. Head removal is O(1) within a bucket (amortized tombstone skipping); other removals binary search then mark an entry absent, rather than shifting a dense tail. Stable compaction limits logical entries to at most 2*live+64 per nonempty bucket; empty buckets are removed immediately. Reuse at most 16 empty vector allocations with at most 4096 entries capacity each (~1 MiB entry payload for 16-byte entries). Live vector capacity can exceed logical length. Normal deadlines are tick+132 or tick+232, so ordinary outstanding distinct tick count is bounded by the deadline horizon, not the number of anglers; overdue batches can temporarily exceed that horizon.
- `TIDE_FISH_DEADLINES=wheel`: same bucket ordering, plus a lazy 256-slot direct calendar with full absolute tick tags. An ordered set tracks occupied direct ticks; the tree stores colliding absolute ticks (including overdue/new work). The earliest of both directories determines the next wake, never modulo order or a truncated timestamp. Existing overflow buckets are found before creating a replacement direct bucket. No per-tick empty wheel scan, no round cap, no dropped cancellation or stale scheduled wake. Common same-tick insert/remove bypasses the per-round tree and the tick lookup tree. First-deadline selection and creating/removing distinct buckets still use ordered indexes. Both variants keep the existing worker input-before-deadline execution and RNG/reward order; no changes to round start, validation, duration, progression or protocol. Dense same-tick workloads can reduce tree entries and node allocations, while very sparse buckets may cost more memory or CPU than tree mode.
- Profiles fish-deadline-bucket, fish-deadline-wheel, fish-wheel-combined and optional fish-deadlines tuner family. Added source regressions for same-tick collisions, u32 boundary keys, duplicate replacements, exact earliest selection, cancellation, bucket cleanup and real encounter lifecycle. Native compilation and benchmarking deferred.

## V1 continuation: compact fishing member storage and bounded crew snapshots

- `TIDE_FISH_MEMBERS=inline` (vec default): hold an initialized solo Member directly in the encounter, promote to an ordered Vec with capacity five only on the first crew join, and retain that allocation through later departures and rounds. Both variants expose the original mutable slices and ordered iteration. No unsafe storage or new member limit; the existing admission rule remains authoritative. Inline solo lines avoid a member allocation and pointer chase; the enum makes every Fight larger (including Vec-mode control), so large crew-heavy hash tables may pay more storage/move cost. Vec mode retains the original allocation strategy within the wrapper.
- `TIDE_FISH_DEPARTED=slots` (tokens default): track unique append-only account slots in a small Vec, rather than cloning persistent token strings and maintaining a hash set. Accounts.rows never removes or reuses slots in this server session; reconnect resolves the same token to the same slot. Missing sessions do not match. Linear lookup is bounded by existing encounter replacement rules, not a new storage cap; simultaneous departures may exceed MAX_DEPARTED and remain recorded. Existing rejoin restrictions, invite admission, solo proofs and multiplayer reward rules are unchanged. Tokens mode retains the old identity representation.
- `TIDE_FISH_CREW_SCRATCH=stack` (vec default): use initialized five-element arrays with an exposed logical prefix for transient combo, contract, guild and ranking participant snapshots. Each admitted member is projected exactly once; unused tail values are never consumed. Empty/wider input defensively falls back to Vec. No heap allocation for these normal bounded projections. Stack-frame size and larger enum return values are trade-offs. Also remove the redundant nested member-position scan in payout tie-breaking by enumerating the unique admitted members directly, preserving priority for owner and earliest join.
- Profiles fish-inline-members, fish-departed-slots, fish-stack-crew, fish-compact-encounter, fish-compact-wheel; three optional tuner families. Source regressions cover promotion, retained mutable combat/skill state, stable compaction, scratch prefix/order, reconnect identity, duplicate departures and full fight lifecycle. Native compilation and benchmarking deferred.

## V1 continuation: inline invitation directories and exact raw account tokens

- `TIDE_FISH_INVITES=inline` (hash default): the encounter's existing four-reservation maximum fits in an initialized array of four (u32 recipient, u32 absolute expiry) pairs, with a logical length. Exact lookup, replacement, stable removal and expiry retention over the prefix; a fifth distinct key promotes to the original HashMap instead of imposing a new cap. No extra allocation for ordinary encounter invitations. The reverse index stores a singleton inviting owner directly in its value and promotes to a full HashSet on a second distinct owner; multiple invitations, duplicate insertions, pruning, decline and disconnect remain exact. Reverse iteration order may differ, but its consumers only remove forward entries and emit no messages. Both enum wrappers can increase metadata size compared with the old container headers even in control mode; crowded multi-owner recipients retain the existing hash cost.
- `TIDE_ACCOUNT_KEYS=raw` (text default): store canonical 32-character lowercase hexadecimal account keys as their bijective [u8;16] representation in the account-to-slot map. This removes the separately allocated 32-byte string payload from the canonical index; session and social-system tokens retain their exact original string form. Noncanonical strings use a separate exact string map, with no uppercase normalization or alternate accepted identity. Full 128-bit equality and the existing randomized hash protection remain; no truncation, token entropy change or wire change. Decode adds work to token-based lookups and the fallback map adds fixed metadata; raw mode is experimental. Additionally bypass redundant account-token hashing in invitation safety/rate checks, chat sender/recipient account accesses, duel and trade readiness/boards, and guild board gear access by using the already cached stable session slot. The original ignore comparisons and social identity strings are preserved. These exact lookup substitutions apply to both modes.
- Profiles fish-inline-invites, fish-raw-accounts, fish-compact-social, fish-compact-all; optional fish-invites and account-keys tuner families. Source regressions cover expiry and mutation, promotion, duplicate owners, arbitrary keys, exact canonical decoding, reconnects and reverse-index cleanup. Native compilation and benchmarking deferred.

## V1 continuation: sparse bitmap-ranked progression records

- `TIDE_PROGRESS_ROWS=sparse` (dense default): share a generic safe indexed store across the 57-species personal atlas and 48-quest book. An untouched store allocates nothing; first valid mutation lazily creates an occupancy u64 and sorted Vec of full, unmodified rows. The exact rank of identity i is popcount(mask & ((1<<i)-1)); absent reads return the original immutable/default row, existing mutation has no allocation, and new rows insert at their rank. When a new row would take occupancy above half (28 atlas or 24 quest rows), promote once to a full dense array, scattering the existing values by their exact bit identities. Never discard claimed, expired, completed, or inactive rows. All state fields retain their original widths, including saturated counters, repeat generations, cooldowns, rewards and wire snapshots. No unsafe code, identity hash or extra limit. Dense control retains a single lazy array allocation, but the shared storage enum adds a discriminant/header overhead to both layouts. Sparse mode adds a small metadata allocation and potentially excess Vec capacity, and popcounts/ranked insertion can cost more than direct array indexing. The promotion thresholds are fixed engineering choices, not measured optima.
- Atlas aggregates iterate stored rows only (implicit zero rows are the identity of each sum/max); dense results and reward eligibility remain exact, including safe-integer saturation of total weight. Quest snapshot/prerequisite/active-event paths use the same indexed access; no inactive scan or state allocation is introduced. Source regressions cover 48/57/64-row rank/promotion, highest bit, repeated mutations, exact full atlas and quest wire snapshots, replay/cooldown and saturating totals. Existing dense/sparse defaults, devtools and fixtures are routed through the same store. Profiles fish-sparse-progress and fish-sparse-compact; optional progress-rows tuner family. Native compilation and benchmarking deferred.

## V1 continuation: wide native AOI masks with exact block reconstruction

- `TIDE_AOI_BATCH=0|32|64` (0 default): classify contiguous uncertain spans using a 64-bit outer/entry mask ABI, with one runtime dispatch per selected batch rather than per 16-lane or variable-width membership block. The AVX2 intrinsics and existing hand-scheduled AVX2 assembly share broadcast registers across the full batch; compile-time near/far specialization skips the redundant entry compare when the outer radius is within the entry radius. AVX512 similarly broadcasts once and uses complete or masked loads; scalar handles incomplete tails. The original two rounded multiplications plus addition and inclusive comparisons are unchanged, with no FMA, quantization, overread, padded candidate or protocol change. Assembly retains its original per-vector instruction sequence, with broadcast/entry specialization factored into a reusable helper. No claim about generated register spills or actual speed until native testing.
- A constant-size mask cursor reconstructs the exact original membership blocks, including a block that crosses two native batches, by consuming low bits and combining the old remainder with the next prefix. Never change phase, row, full-entry acceptance span, word-run width, self exclusion, entry/exit hysteresis, event/run order or candidate metric. Full-entry spans and spans of <=16 keep their original path; exact coincident plan preparation uses the selected batch backend, grouped noncoincident preparation/uncertain resolution still uses its original block classifiers. Existing dispatch options and default narrow path remain. A dense 64-candidate span with four aligned 16-lane blocks needs one rather than four dispatch/broadcast setups (not four times less distance arithmetic). Short scattered spans, extra mask shifts, wide-vector frequency effects or ABI spills can negate the savings; all options remain A/B.
- Added aoi-batch-32/64, aoi-batch-asm, aoi-batch-avx512, aoi-batch-runs, aoi-batch-shared profiles and optional aoi-batch tuner family. Source regressions cover 0..64 exact-size native input slices, threshold cases, variable membership-block stitching and full View output across all supported membership and bound modes. Native compilation and benchmarking deferred.

## V1 continuation: quiet reliable ACKs and preplanned owned packet layout

- `TIDE_REL_ACK_FAST=on` (off default, effective with split reliable): read the monotonic cumulative peer ACK first; duplicate/older ACKs return before loading the TX publication frontier. Any advancing ACK still acquires the published bound, clamps and uses the original release fetch_max. Even a malformed high ACK cannot acknowledge beyond the published prefix. TX publication under the existing session mutex skips a repeated numeric frontier (no payload is read through this atomic). No change to RX message validation, resend order, retransmission timing, rates, sequence wrap policy or backlog limits. The added comparison/read may outweigh saved stores on busy reliable streams; old code path retained.
- `TIDE_TX_PLANNED_PACK=on` (off default): for a fresh empty DATA segment, more than one segment of STATE records, and the ordinary single TICK_END tail, compute every final segment boundary and total byte count before copying. Reserve once, reuse the full-segment header template, set final segment count immediately, copy the original record runs directly, pad each nonfinal segment exactly, append the tail in its original last segment or a new one. No separate final count patch pass and no new unsafe code. Every record and tail byte still copied once into the owned buffer, so this works with asynchronous senders and existing shared GSO chunking. Synchronous scatter retains priority and its syscall-error owned fallback can use the new packer. Small snapshots, due reliable bytes, alternate tails and >255 segments fall back unchanged; direct-pack still applies on fallback. The preplan only optimizes the layout of already selected records, never caches stale state or alters visibility/packet size. Extra planning checks and safe vector extensions may cost more on some workloads. The preplanned path deliberately doesn't reuse borrowed grid data beyond the tick.
- Added tx-planned-pack, tx-planned-direct, tx-planned-rings, rel-ack-fast and rel-ack-planned profiles and optional planned-pack/ack-fast tuner families. Source regressions compare clamped frontiers and complete owned byte streams across exact segment boundaries, fragmented/empty runs, reliable prefixes, separate tails, GSO splitting and fallback limits. Native compilation, network concurrency tests and benchmarks deferred.

## V1 continuation: shared immutable tick fragments for asynchronous UDP

- `TIDE_TX_QUEUED_SCATTER=on` (off default; Linux and positive sender count required): clone the current encoded 13-byte record array into one immutable Arc-owned tick snapshot before fan-out, only when there are at least 256 rows. Dense eligible views with no due reliable payload use the existing exact scatter plan (at least 256 records, at most 32 runs and 40 GSO segments, one TICK_END tail); the queued version additionally limits tail storage to 64 bytes. Each queued plan owns the snapshot reference, initialized headers, bounded run offsets and tail, with one Box allocation; no queued raw pointers or per-recipient STATE payload copy. Ineligible views use the original owned packer. Snapshot ownership survives grid rebuilds and channel/ring completion timing; no change to the send/receive tick, state selection, reliability, byte layout or GSO segment limits. The full tick copy costs O(N) even if few views qualify; Arc refcount traffic, per-plan allocation and descriptor metadata may outweigh savings in sparse worlds.
- Linux sendmmsg now accepts mixed owned and shared-fragment datagrams: create all fragment iovecs in a bounded scratch Vec before taking descriptor pointers, retain the original stack iovecs for contiguous messages, and keep the original GSO ancillary data and batch order. A layout-specific EINVAL/EMSGSIZE/EOPNOTSUPP on the first unsent scatter message retries only that message after materializing the identical bytes. Other errors retain the original drop accounting and retry rules; no reliability prefix is moved to the scatter path. Synchronous scatter remains independent. The sender-side fragment vector currently allocates once per mixed batch; this and snapshot-copy overhead are explicit A/B costs, not measured wins.
- Profiles tx-queued-scatter, tx-queued-scatter-rings, tx-queued-scatter-combined; optional queued-scatter tuner family normalizes off when senders=0. Added source regression checking snapshot lifetime, exact packed bytes and bounded descriptor count. The benchmark runner now exports the complete defaults/profile registry with --list-profiles (JSON; no binaries needed), and this document starts with a durable cloud benchmarking index. Native compilation, Linux GSO integration and performance tests deferred.

## V1 continuation: transfer encoded snapshot allocations and reuse sender iovecs

- `TIDE_TX_SNAPSHOT_MOVE=on` (off default, with queued scatter and positive sender count): publish the grid's existing encoded wire Vec by ownership transfer into an Arc instead of copying all 13-byte rows. Grid readers still see exactly those rows through an immutable dereference. At the next sequential or parallel publication, recover the allocation only with successful Arc::try_unwrap; outstanding queued owners keep their original bytes, while the simulation writes a different allocation. Retain at most four previous Arc references solely to recover capacity, dropping surplus references without affecting sends. Reuse the largest available allocation and drop smaller recovered buffers. No grid copy, unsafe mutable alias, queue pointer or waiting for old snapshots. Default copy mode keeps the original Vec-only publication; wrapper adds small grid metadata. One Arc header allocation per published snapshot remains, and backlogged senders may force fresh Vec allocations or retain old snapshot memory. This is an alternative to the copy path, not an assertion about real throughput.
- `TIDE_TX_IOV_REUSE=on` (off default): retain a sender-local Vec of Linux fragment descriptors across mixed sendmmsg batches. Rebuild the exact descriptors for every batch before taking pointers; clear all descriptor entries before reuse and after syscall completion. Capacity is bounded by BATCH*MAX_IOVS requests (allocator growth may exceed the requested capacity). Contiguous batches use their existing stack iovecs; a layout-specific materialized retry uses an independent empty scratch, so it cannot invalidate descriptors of the outer batch. No raw pointers are queued or shared across threads, no changes to GSO, send order, packet sizes, error accounting or protocol. Scratch reuse trades per-thread retained memory for fewer allocations.
- Four profiles tx-scatter-move, tx-scatter-iov-reuse, tx-scatter-reuse and tx-scatter-reuse-rings plus optional scatter-reuse tuner family. Source regressions verify actual moved pointer identity, recovery only after exclusive ownership, unchanged held snapshots and bounded retirement. Native compilation, Linux network testing and benchmarks deferred.

## V1 continuation: compact deferred scatter plans and recycled plan boxes

- `TIDE_TX_SCATTER_COMPACT=on` (off default, requires queued scatter): compute the exact existing admission/layout once on the producer, but queue only the four full u32 header values, layout counts/size, immutable snapshot reference, up to 32 checked u32 endpoint pairs and the logical tail prefix. Do not build or copy the 40-element header/count arrays on the producer. Wider endpoints fall back to the original full-width boxed plan. The sender reconstructs the original headers once per compact message before constructing any iovec pointer; all header arrays stay immovable through the synchronous syscall. The two layouts can mix with ordinary contiguous messages in a batch, including materialized retry. `TIDE_TX_IOV_REUSE=on` now retains both descriptor and deferred header-array capacity. The outgoing enum continues to own a box, avoiding a large inline variant in all normal queue entries. On x86-64 the compact metadata is approximately 368-384 bytes versus approximately 2.1 KiB for the full plan (exact Rust layout not measured); there is still a box allocation in nonpooled mode. This trades producer work and queue bytes for sender computation and temporary header capacity. No visibility, packet order, ACK, GSO, tail, or reliable-prefix changes.
- `TIDE_TX_SCATTER_POOL=on` (off default, requires compact queued scatter and sharded recycle pools): return completed compact plan boxes through the existing per-sender batch recycle lock, releasing their snapshot Arc immediately and resetting logical lengths. Retain at most 256 boxes per sender and refill a producer-local cache in groups of at most BATCH (32), with try_lock and fresh allocation fallback. No new lock per record or per header, no raw-pointer recycling, no dependency on pool hits for delivery. Pool capacity and scratch headers add bounded retained memory; cross-thread recycling, fragmentation and sender pressure can offset the savings. The existing full-width plans and nonsharded completion path retain their allocation behavior.
- Profiles tx-scatter-compact, tx-scatter-compact-reuse, tx-scatter-compact-pool, tx-scatter-compact-all and optional scatter-compact tuner family. Source regressions check complete byte equality, checked wide endpoint fallback, repeated initialization with preserved box identity, Arc release before pooling and bounded refill. Native compilation, network integration and benchmarks deferred.

## V1 continuation: cardinality-proven lazy incremental grid and structural reuse

- `TIDE_GRID_INCREMENTAL=reference|lazy|reuse` (reference default; only active with incremental record mode). The previous incremental rebuild clears a slot-sized seen map, writes the entire retained subsequence and walks the entire live population each tick. Lazy mode first validates the maximal unchanged prefix of the old sorted (key,id,slot) rows. When every row still identifies the same current player in the same cell, and the exact live cardinality matches, those distinct rows exhaust the current live set: no newcomer or reorder is possible. Return immediately without touching merge scratch. Otherwise retain the verified prefix and partition the rest as before; only clear/mark the seen map and walk newcomers when the number of represented old identities is strictly less than the live cardinality. Same-size close/join replacement is detected by the exact ID comparison, and pure departures do not require a newcomer scan. Stable total (key,id) merge order and full-width identity are unchanged. Use TIDE_GRID_LIVE=on to obtain cardinality in O(1); without it lazy mode counts the scan iterator, so there may be less benefit.
- Reuse mode also preserves the entire structural publication when the sorted (key,id,slot) sequence is unchanged and the previous incremental publication is valid. Avoid rebuilding row offsets, direct/bitmap/persistent lookup directories, word blocks/runs, or re-writing key/id/slot arrays. Refresh actual f32 x/y and 13-byte STATE records every tick, including flags, with the original exact encoding; refresh INFO cache if enabled. Sequential and parallel publication both supported. Shared AOI plans are invalidated each rebuild even when the structure is unchanged. Persistent lookup only captures old arrays when a full rebuild follows, so relative offsets remain comparable after arbitrarily many reused ticks. Wire ownership transfer still reclaims exclusively owned buffers before writing; queued earlier snapshots remain immutable. Test-only mode/lookup changes invalidate reuse. Reuse does not skip geometry, visibility events, membership transitions or packet output. High motion/churn may reduce the hit rate; prefix validation and scan cardinality are costs. The full rebuild path and existing defaults remain available.
- Four profiles grid-incremental-lazy, grid-incremental-reuse, grid-incremental-reuse-persistent, grid-incremental-reuse-parallel, plus optional grid-incremental tuner family. Added source regressions across all lookup/membership modes, unchanged subcell motion, equal-cardinality replacements, moves, close/join, parallel publication, INFO, view output and held wire snapshots. Native compilation and benchmarking deferred.

## V1 continuation: exact dirty-row journals and sparse directory updates

- `TIDE_GRID_DIRTY_ROWS=on` (off default, effective with incremental record mode + reuse + persistent lookup): during the existing incremental reconciliation, journal every removed, added or moved key in a 1600-bit phase-row bitmap and signed per-row population deltas. A within-row column move marks the row even if its net population delta is zero. Retained identities and unchanged prefix require no marks. Replacements (including same-cardinality close/join and same-key replacement) journal both old and new identities; the dirty set is conservative and no hash or approximate coordinate is used. Reset only previously touched deltas when starting a changed reconciliation. Initial publication, invalidated modes and other backends use their original full path. Unchanged ticks still take the existing structural reuse fast path.
- For each row boundary, the new offset is the old offset plus the cumulative signed population delta of preceding rows. Apply only contiguous endpoint ranges whose cumulative shift is nonzero, including the final sentinel. The exact old/new key journal proves that an untouched row retains the same multiset of column keys, hence the same relative sorted column offsets even if preceding populations changed. Rebuild only marked PersistentRow directories, and refresh next_nonempty only if a marked row changes occupancy. This removes the full row-boundary scan over all sorted keys, the previous-key vector swap and all per-row key-slice comparisons on journaled publications. Actual positions, flags, complete wire encoding, word-run metadata, sorting, visibility, INFO/LEAVE and packet output are still refreshed/reconciled normally. Checked offsets and exact final-count assertion protect the prefix update. Scratch costs ~13 KiB on x86-64; dense motion may make marking and dirty traversal less attractive than the original scans. No actual performance claim without native measurement.
- Three profiles grid-dirty-rows, grid-dirty-rows-parallel, grid-dirty-rows-word-runs and optional grid-dirty-rows tuner family. Source regressions compare prefix boundaries, exact ranges, empty rows, same-row motion, churn and complete viewer outputs with the full reference. Native compilation and benchmarking deferred.

## V1 continuation: persistent row-relative BMI2 word-run metadata

- `TIDE_WORD_RUN_LAYOUT=rows` (flat default; active only in word-runs membership): build variable-width BMI2 suffix metadata in separate row-relative vectors instead of a flat global array. The original same-key ascending identity/phase/word recurrence cannot cross a phase-row boundary. The fallback distance can extend beyond a row, but every original scan span lies wholly inside one row: both the global recurrence and the row-local recurrence produce the same width after clipping to the span's remaining length. Thus exact group admission, word bits, SIMD width, geometry order, event order and word dispatch are preserved; no new approximation, ID cap or ISA requirement. The flat mode and aligned word backend remain available.
- With incremental reuse, persistent lookup and dirty-row journal enabled, rebuild only the marked row vectors after updating exact prefixes. All unaffected row-relative metadata remains valid even when their global indices shift; no copies of unchanged metadata. Without the journal, rebuild the row vectors from the full current snapshot; unchanged structure still follows the prior reuse path. Cache is lazily allocated only in row mode. Trim large historical row capacities when population falls, retaining small allocations for reuse; allocator shrink requests may not return all memory. Per-row Vec headers (~38.4 KiB on x86-64), an extra row lookup in the hot path, allocator fragmentation and full-row traversal on nonjournaled publication are explicit trade-offs. Neither visibility nor STATE/INFO/LEAVE encoding is skipped.
- Added word-runs-row-layout, word-runs-dirty-layout and word-runs-dirty-wide profiles, optional word-run-layout tuner family. Source regressions compare exact word, length, bits, clipped fallback, dirty/empty row transitions and complete view outputs, including same-cardinality churn and parallel publication. Native compilation and benchmarking deferred.

## V1 continuation: generation-tagged membership and specialized ordered departures

- `TIDE_MEM_STORAGE=tagged` (dense default): retain dense absolute-word payload storage, but reuse the existing optional 256-byte directory field for nonzero 8-bit generation tags and the existing rebasing field for generation 1..255. Allocate tags lazily on first dense insertion. A word is live exactly when its tag equals the current generation; inserting into an inactive word overwrites stale payload and appends its absolute index to the original ordered active-word list. Clearing nonempty dense state advances the generation instead of touching each active payload word. Before recycling generation 1, zero all tags; empty clears do not advance it. Sparse high-ID HashSet operations and order are unchanged. No per-set inline structure growth, ID narrowing, new cap or stale visibility; up to 256 extra tag bytes per allocated set and extra tag loads/branches on membership access, in exchange for skipping active-word payload clears. Clearing remains O(1) in the number of active dense words aside from the bounded wrap reset, but sparse clearing and eventual vector growth still have costs.
- `TIDE_MEM_DEPARTURES=direct` (reference default): select the old and new word storage layouts outside the active-word walk. Read old dense/tagged words directly because active_words already proves validity; zip packed words with their ordered index list instead of performing a second directory search; rebase window indices once. Hoist the new set's tag generation/directory or window base and use direct lookups, falling back to the existing small-list search for compact indexed sets. Emit exactly the original dense active-word order and ascending set bits, then the unchanged sparse HashSet difference. Compatible with every layout and scalar/grouped/BMI2 membership. More monomorphized loop code can increase instruction-cache pressure; no measured throughput claim.
- Five profiles mem-tagged, mem-departures-direct, mem-tagged-direct, mem-tagged-word and mem-adaptive-direct; mem-storage family extended and optional mem-departures family added. Source regressions exercise tag wrapping, stale payload retention, empty clears, duplicate insertions, all ordered pairs of layouts, dense promotion, full active word range and high-ID departure ordering. Native compilation and benchmarking deferred.

## V1 continuation: bitmap-ranked compact membership

- `TIDE_MEM_STORAGE=ranked|ranked-adaptive` (dense default): for each phase set, the existing bits Vec lazily holds four u64 occupancy words (256 bits/32 bytes) followed by sorted nonzero u64 payload words. The absolute word's rank is the number of occupied words below it, computed with up to four popcounts. No separate 256-byte slot directory or per-word hash; absence is exact. Existing words update directly; a new word inserts at its rank, while the existing active_words vector independently preserves original first-insertion order. Clear truncates the Vec logically and retains capacity; first reuse reinitializes only the occupancy prefix. Supports every dense word including 255, and arbitrary sparse high IDs through the unchanged HashSet. No inline Membership structure growth or wire/event changes. Compared with indexed storage after its small-list threshold, the logical directory payload is 32 instead of 256 bytes (87.5% smaller); indexed sets with <=8 words never allocate their directory, and Vec growth/capacity means total allocation savings need measurement. Ranked insertion may shift up to the number of existing payload words, and popcounts can cost more than byte lookup.
- Ranked-adaptive promotes once on the 97th distinct word, using the existing 96-word adaptive threshold: scan occupancy in ascending order, scatter packed payloads to an ordinary full dense vector, preserve active-word order, then stay dense after clears. Pure ranked supports all 256 words without promoting. Both work with reference/direct departures, lane/grouped/BMI2 paths and all spatial layouts. Specialized departure loops use rank for old/new packed values and keep exact old dense and sparse output order. No ID renumbering, high-ID hashing change, lossy compression, new cap or unsafe code. Source regressions cover full 256-word insertion permutations, duplicate bits, every rank boundary, all layout pairs, promotion, clear/reuse, sparse identities and grouped membership.
- Five profiles mem-ranked, mem-ranked-adaptive, mem-ranked-direct, mem-ranked-adaptive-grouped and mem-ranked-adaptive-word, extended mem-storage and optional mem-ranked tuner family. Threshold is an engineering control, not a measured optimum. Native compilation and benchmarking deferred.

## V1 continuation: build-time hot/cold account separation

- Cargo feature `compact-accounts` (disabled by default): move eight optional per-account records (tavern, starter deliveries, crew contracts, guild account, social safety, chat rate, trade rate, duel record) behind individual Option<Box<T>> fields. The inline control is a plain generic type alias, so it does not retain a large enum variant or pointer wrapper. Compact rows use a pointer-sized nullable field for each of these records; untouched accounts have no per-book allocation, and immutable reads use a per-concrete-type shared OnceLock default. Every mutable access creates a private default record before applying the original action, including rate-limited requests, failed mutations with rate effects, ignore settings and received invitations. No mutable defaults, unsafe code, account eviction, generation loss, identity change or state serialization change. Keep the dense account slots and ordinary progression, combat/equipment, atlas/quest, voyage/prestige and catch-credit state inline.
- The unconditional tavern catch-credit call is skipped only for an unmaterialized book: default active_favor is None, so the original call is provably a no-op. All other calls that could have effects retain the original behavior. Explicit developer tavern grants materialize the supplied record; dev resets use mem::take to preserve the exact existing social records, including the now non-Copy wrappers, while resetting gameplay progression as before. Disconnect/reconnect does not release persistent records; growing the account Vec moves only their owning pointers, never shares a mutable book. Existing boards read defaults without allocation.
- Register both physical binary build recipes in bench.py BUILD_VARIANTS and the --list-profiles JSON export, and document the identical-profile comparison at the beginning of this file. The startup log reports compiled Gear size. Benefits depend on optional-system adoption and allocator overhead: lower dense account stride for mostly untouched records, but more indirection, allocation on first mutation, and potentially greater total memory for fully materialized accounts. No exact native layout or RSS result is claimed. Source regressions cover shared-default isolation, lazy reads, optional mutation, rate windows, Vec growth and reconnect. Existing social, quest, devtools and contract tests remain available in both builds. Native compilation and benchmark runs deferred.

## V1 continuation: persistent browser viewport queries and reflection clipping

- Browser URL `?render=scenery` caches the exact static-scene geometry per original visible bin when the integer camera offset, canvas size and visible chunk rectangle are unchanged. While moving within 64 pixels of the candidate anchor and retaining the same visible bins/dimensions, reuse candidates culled against a 64-pixel padded viewport and repeat the exact reach/body test. An item outside the padded rectangle cannot enter the viewport within the permitted displacement. Deduplicate after the exact reach test, in original row-major bin and insertion order, preserving tie ordering, glow-only extents, roof overhangs and occlusion bounds. Keep only one candidate and one exact viewport cache, reset on surface/underwater transition. All dynamic shadows, wind, NPCs, birds, lighting, animations and depth ordering are still evaluated each frame. No canvas-resolution, visual-budget, gameplay or network changes.
- `?render=chunks` keeps a row-major window of references to the existing visible terrain canvases. Identical visible chunk bounds reuse the window without touching LRU entries or doing repeated Map lookups; on a changed rectangle, request chunks in exactly the original order. No other code accesses the LRU between frames. Invalidate before surface/underwater swaps. Reuse static reflection geometry at identical viewport positions when the window is the same. Animated water and all other draw passes still execute.
- `?render=paths` builds a Path2D from the same water-only clip rectangles for both static and boat reflections. A stationary window retains the path until the camera, size or layer changes. Browsers lacking Path2D keep the rectangle loop. The default `?render=cached` combines all three caches. Use `?render=reference` for the previous query path with the current artwork. Unknown modes also use reference. The server does not select these modes.
- The five browser variants are listed in `tools/bench.py --list-profiles`. For a local comparison append a query to the bridge URL, e.g. `http://127.0.0.1:8091/?render=reference`. Hold the viewport, device scale, clock, weather and positions constant. In headless Chrome 151, clear weather, software Canvas, the default and reference produced identical RGBA output for 385 frames. These included 13 scenes with resizes and transitions plus 320 moving-camera frames across town, the three berths, the trench, shorelines and world edges. Cache-only timing differences varied by scene. This check measures visual parity.

## Browser crowd rendering

State packets now sample the receive clock once per frame. Each peer keeps a reusable screen projection and retains motion across frames. The boarding-float lookup runs only for visible, placed walkers. Terrain checks and interactions still use the world coordinates.

At 256 or more integer-screen portraits, layout marks forbidden candidate centers in a packed bit plane per active body class. Each placement blocks exactly the strict overlap rectangle for walkers/divers, skiffs and ferries. Each plane is capped at 128 KiB. Sparse, oversized and fractional layouts use the original bucket search. Half-pixel local reservations on odd canvases are supported. Both paths preserve focus priority, offsets, terrain constraints and overflow counts.

Run from this submission directory with Node 22+ to compare against the pre-change standalone module. The normal acceptance suite checks parity without depending on Git history or timings.

```sh
baseline=$(mktemp --suffix=.mjs)
git show 9ccb701:submissions/million-pound-fish-Kashumir-Kaiser/web/visibility.js > "$baseline"
node tools/check-render-hotpaths.mjs --compare-layout "$baseline"
rm "$baseline"
```

The table shows milliseconds per layout on Node 24.24.0. Each of three runs on the same logical CPU used nine alternating batches. The table gives the median of those three medians. The fixture uses a seeded 191-pixel radius crowd, a selected peer and an odd-size local origin. A pile puts every skiff at the same center.

| Visible peers | Arrangement | 9ccb701 | Current |
| ---: | --- | ---: | ---: |
| 1,000 | Skiffs | 2.950 | 0.519 |
| 1,000 | Mixed | 6.494 | 0.623 |
| 3,000 | Skiffs | 9.911 | 1.431 |
| 22,000 | Skiffs | 73.489 | 14.502 |
| 22,000 | Mixed | 194.257 | 14.510 |
| 22,000 | Pile | 1.407 | 0.901 |

Consecutive arrivals at an exhausted origin reuse the same overflow group. Timings vary with host load, especially for sub-millisecond cases. These synthetic layout results exclude Canvas draws, server processing and network delivery.

## V1 continuation: exact ingress frame decoding and allocation handoff

- `TIDE_RX_FAST_FRAME=on` selects a specialized single-frame reliable-body decoder. The exact u16 frame length plus opcode and total byte length gate direct little-endian reads for MOVE (15 bytes), USE (7) and LAYER (8). MOVE preserves all finite f32 bit patterns, including signed zero and subnormals, and rejects NaN/infinity. Other exact single frames use the shared client parser; multi-frame, truncated and zero-length bodies retain the original ordered reference loop. Reliable sequencing, rate counters, duplicate handling, extension handling and game rules remain unchanged. Both receive ownership modes use the same decoder.
- `TIDE_RX_INBOX_SWAP=on` transfers a nonempty producer's Vec allocation when its destination tick inbox is empty, eliminating the event-element copy for that publication. Otherwise append in exactly the previous order. The same mutex, grouped-port publication order, world drain and tick boundaries remain. Capacity migration can affect allocation/cache behavior, so keep the original append as the default. No queue overflow policy, lock removal or dropped events.
- Registered independent `rx-fast-frame`, `rx-inbox-swap`, combined `rx-fast-ingress` and `rx-fast-grouped` profiles and the four-way `rx-ingress` tune group. All new switches default off. Differential source tests cover valid and malformed core/extension frames, exact float bytes, concatenation, partial tails, event counts, publication order and allocation transfer. No native compilation, tests or benchmarks executed in this continuation.

## V1 continuation: bounded owned ingress batches and exact reorder minimum

- `TIDE_RX_INBOX_BATCHES=0` (default) retains the flat tick inbox, including the earlier swap option. A value 2..64 transfers each nonempty producer vector into an ordered batch list under the same inbox mutex until that list reaches its configured limit. Further publications append to the final batch; the limit is on vector headers, not events. The world takes the whole list once per IO handle per tick and drains each batch in publication order outside the lock. Empty drained vectors return to the same handle's pool under the following tick's existing lock; at most the configured number of vectors and 32,768 event slots retained there, with individual vectors capped at 8,192 retained slots. Oversize buffers are released. This avoids element copies on each unsaturated publication without adding a queue, tick boundary, event cap, or dropping/coalescing any moves, joins, commands or closes. Both TCP and UDP use the same inbox abstraction; grouped ports still publish under a single lock in original port order.
- `TIDE_RX_REORDER_HINT=on` caches the minimum accepted pending reliable sequence on insertion/removal only. If the set is empty or its minimum exceeds the expected key, that key cannot be present. Otherwise use the original exact removal, including unusual lower-key histories. Both tree and flat reorder storage, 64-entry limit, first duplicate body retention, sequence counters and malformed-body behavior are preserved. The receive path now resolves shared tuning once per reliable region rather than again for each delivered body.
- Registry: `rx-inbox-batches-8/32/64`, `rx-reorder-hint`, `rx-reorder-hint-flat`, `rx-owned-ingress`, `rx-owned-grouped`; tune groups `rx-inbox-batches` and `rx-reorder-hint`. All new switches default to the reference. Added source regressions for multiple producers, empty ticks, saturated lists, allocation transfer/reuse, reliable gaps, duplicates, limits and malformed bodies. No native build, native test, official conformance or benchmark run in this continuation. Batch allocation/cache behavior and tail latency remain A/B questions.

## V1 continuation: single-owner ACK and exact small-snapshot layout

- `TIDE_REL_ACK_OWNER=on` in split reliability replaces advancing ACK atomic max with a release store after the existing monotonicity and published-frontier checks. Exactly one receive owner writes each mailbox's peer_ack; send workers only load it. No writer can invalidate the receiver's observed old value, so the locked read-modify-write is not needed. On TX skip the ACK acquire only when its backlog is empty (the original call could remove nothing). Existing acquire/release synchronization and invalid high ACK clamping remain. Independent of `TIDE_REL_ACK_FAST`.
- `TIDE_REL_ACK_CLEAR=on` clears an entirely acknowledged outbound queue of at least four contiguous, nonwrapping sequence entries in one container operation. Production assigns consecutive sequence keys, removes only prefixes, and the endpoint/length check guards wraparound. If last < ACK, every key in that interval is < ACK. Set exact remaining payload bytes to zero instead of loading/subtracting each body length; body destructors still run. Partial ACKs, unusual intervals and smaller queues take the original loop. Applies to both reliability ownership modes.
- `TIDE_TX_SINGLE_PACK=on` handles the exact single-datagram quiet reliable case. With no reliable bytes and one complete TICK_END tail, compute total size from DATA_HDR + optional STATE header + 13*count + tail bytes. If the exact size fits DGRAM_MAX, reserve once, set final segment count, emit a single STATE header (none for zero records) and copy ordered runs without a segment/span splitting loop or final header-patch loop. Otherwise fall back to the existing planned/general packer without modifying the buffer. No wire fields, record order, segment policy, or visibility change.
- Added seven named profiles and independent tune groups ack-owner, ack-clear, quiet-pack. All new options default off. Source regressions cover stale/duplicate/clamped ACKs, monotone single-writer frontier, partial/full ACKs and sequence wrap boundaries, zero-record through multi-segment snapshots, fragmented runs, reliable prefixes and alternate tails. Native build/tests and benchmarks deliberately deferred; no actual performance gain claimed.

## V1 continuation: owned reliable event bytes and fused visibility counts

- `TIDE_REL_EVENT_MOVE=single` transfers the original per-view event Vec into the reliable queue when split_frames confirms it contains exactly one complete chunk (128 bytes minimum, 64 KiB maximum, capacity no more than twice payload). `shared` also transfers eligible multi-chunk streams into Arc<Vec<u8>> and retains exact byte ranges for each original chunk; small chunks in inline/slab body mode still use inline storage. At least two noninline chunks are required for the shared path. No second payload allocation/copy is needed on successful transfer. Malformed tails, small/oversized or overallocated buffers and other ineligible cases use the original body_chunks implementation. Existing chunk/sequence boundaries, event order, bytes, broadcast sharing, ACK lifetimes and backlog rules remain unchanged. Moving the view allocation may increase later allocation cost, and sharing may prolong payload lifetime until the last ACK; compare independently.
- `TIDE_STATE_COUNT=mask` counts final accepted nonself lanes during geometry application (one per accepted lane in lanes mode, popcount of the final visible mask otherwise). Geometry traversal emits disjoint ordered blocks and append_run only coalesces adjacent ranges, so the sum of accepted lane cardinalities equals the later sum of run lengths. Pass the exact count to UDP packing to avoid a second run traversal. The const-generic reference path omits accumulation; `runs` remains default. Shared/grouped geometry and hysteresis still use each viewer's final membership mask. Debug builds check the exact sum.
- Registry: tx-state-count, tx-state-count-wide, rel-event-move, rel-event-shared, rel-event-shared-inline, tx-owned-counted; tune groups state-count and event-move. Added regression source for frame/ownership parity including invalid tails, buffer capacity limits, chunked streams and exact AOI counts. Native builds, tests, conformance and cloud performance comparisons deliberately deferred.

## V1 continuation: physical UDP mailbox and reliable queue layouts

- Cargo feature `udp-mailbox-isolated` groups RX-written peer_ack/recv_next and TX-written published_next into separate repr(C), align(64) structures. Their size and alignment isolate the two writer groups and adjacent Session fields on 64-byte-cache-line hardware. Acquire/release, the unique receive owner, ACK clamps, send mutex, and wire frontiers are unchanged. True communication between owners still requires cache coherence; separation only targets unrelated writes. The larger Session may hurt cache footprint and RSS. Unfeatured control retains adjacent atomics.
- Cargo feature `udp-queue-soa` splits the outbound reliable VecDeque<RelOut> into two index-aligned VecDeque rings: 8-byte (u32 sequence,u32 sent_tick) metadata and the original Body ownership objects. Quiet checks and resend filtering touch the metadata ring only; load the indexed body only on due sends, or when dropping ACKed entries. Insert/pop/clear maintain both logical lengths and order. No sequence derivation or new wrap assumptions; same skip prefix, resend ages, sentinel, tracking, body bytes, byte accounting and ownership. The unfeatured build retains the interleaved queue. Two rings may cost more allocations or memory for short queues; benchmark the tradeoff rather than assume a gain.
- Both are build-time A/Bs, not runtime flags. Added four recipes under build_variants (udp-layout-reference, udp-mailbox-isolated, udp-queue-soa, udp-layout-combined); export with tools/bench.py --list-profiles. Use identical runtime profiles for each binary. Test mailbox isolation with the split reliability profile, and queue layout with both quiet and reliable-heavy workloads. Startup prints compiled Session alignment/size, mailbox size, queue size, metadata stride and Body size (not RSS).
- Added native source regressions for writer-frontier alignment, compiled metadata stride, and reliable queue equivalence to a reference deque across insert/pop/clear, quiet checks, resend skip/due order, tick wrap, sentinel and wait tracking. Existing full ACK and payload tests use the shared queue API. No native compilation/tests, concurrency measurement, or cloud benchmark performed.

## V1 continuation: AVX2 reliable metadata classification and lazy reorder storage

- `TIDE_REL_SCAN=auto` enables AVX2 only in a binary built with udp-queue-soa on a supported x86-64 CPU; scalar (default) retains the previous traversal, explicit avx2 rejects incompatible binaries/CPUs. Four repr(C) metadata rows fit in a 32-byte load. In odd lanes calculate age = tick - sent_tick modulo 2^32; XOR the sign bit to compare unsigned ages against RESEND_TICKS with signed AVX2 comparison, excluding the NEVER sentinel separately. Extract the four quiet bits, iterate only due bits in ascending lane order and load only those payload objects. For tracking the earliest resend, mask nonquiet and sequence lanes to zero and reduce the maximum quiet age; min(RESEND_TICKS - age) = RESEND_TICKS - max(age). No approximate comparisons or overreads: complete four-row slices only, scalar tail, each physical deque span independently with its logical body offset. The skip prefix, wrap arithmetic, sequence order, tracking and sent_tick writes remain exact.
- Cargo feature `udp-lazy-reorder` replaces the embedded Reorder container in RxReliable with an optional Box and a flat/tree mode bit. Allocate the existing container only when the first out-of-order sequence actually arrives. Empty lookup/removal does not allocate; retain the allocation after first use for reuse. Both receive ownership modes and the existing 64-entry, first-body-wins and exact minimum rules remain. Saves fixed per-session storage at the cost of an extra indirection/allocation for sessions experiencing gaps. Startup logs actual Local, RxReliable, ReorderSlot sizes and selected scan backend.
- New runtime profiles rel-scan-auto, rel-scan-avx2, rel-scan-owner, rel-scan-hint; tune group rel-scan compares scalar/auto (auto is a fallback on an unfeatured binary). Added build_variants udp-lazy-reorder and udp-layout-all. Use the same SoA binary for scalar vs AVX2 and the same runtime settings for the separate lazy-reorder layout. Source regressions compare exact masks, max ages, sentinel, high-bit/wrap edges, deque wrap/skip/churn against the reference, plus lazy tree/flat insertion and release. Native compilation, test execution and performance measurement remain deferred.

## V1 continuation: exact tagged IPv4 receive lookup and descriptor rearming

- `TIDE_RX_INDEX=tagged` uses a 16-byte tag (48-bit IPv4+port key in u64, full u32 cookie, u32 dense row index). `tagged4` uses four-way sets with the same 4096 total entries, exact tag comparisons and local round-robin replacement. The IPv4 key is injective over address/port; IPv6 (including mapped addresses, flow and scope) always uses the authoritative SocketAddr map. RX exclusively owns cache and rows: insert publishes only a live row, removal invalidates its exact tag, swap-remove rewrites the moved row's exact tag, and fallback lookup installs a tag only after full address-map and cookie validation. Thus tagged hits do not chase the shared Session Arc for identity validation in release; debug asserts check this invariant. Cookie collisions, spoofed/invalid IDs, same cookie at different peers and reconnects cannot alias a cached identity. Unrepresentable row indices fall back to the map. Both hash and original direct modes remain. The tag cache trades larger entries and more comparisons in four-way sets for fewer dependent loads and conflict misses; compare independently.
- `TIDE_RX_DESC_REUSE=on` initializes fixed iovec lengths and input vector counts once in Linux RxBatch, then rearms all kernel-modified lengths/outputs and refreshes every backing pointer per syscall without reconstructing full zeroed descriptor structs. This applies to recvmmsg and the existing GRO recvmsg fallback; no change to slot size, flags, ancillary parsing, error handling, receive budget or packet order. All backing pointers are reacquired from owned allocations each call. Original full descriptor initialization remains the default.
- Added runtime profiles rx-tagged-index, rx-tagged4-index, rx-desc-reuse, rx-tagged-reuse, rx-tagged-grouped and expanded rx-index / added rx-descriptors tune groups. Regression source exercises full cookie collisions, repeated swap-removes/reconnects, distinct IPv4 and IPv6 addresses, four-way replacement/relocation, timeout/kill parity, rearming modified output fields and loopback datagram boundaries. Native build/test execution and cloud benchmarks remain deferred.

## V1 continuation: dense receive prefixes and single reliable DATA decoding

- `TIDE_RX_BUFFER_LAYOUT=split-1536` or `split-2048` separates the usual datagram bytes into compact hot slots and routes any remainder to the original cold 64 KiB slot using two kernel iovecs. Total writable bytes are exactly SLOT = prefix + (SLOT - prefix) for every message. Ordinary packets including every legal <=1400-byte datagram borrow the dense prefixes directly; for a larger message, copy only the initial prefix into reserved cold headroom before the original contiguous parser/GRO splitter. No truncation-policy change, smaller maximum length, selective dropping, altered traffic counts or lost GRO metadata. Original full buffers remain default. Dense prefixes target cache-set/TLB pressure from the 64 KiB stride; cold memory is still reserved and prefix memory/extra descriptors are added. The extra kernel iovec and large-message prefix copy may outweigh locality improvements. Compatible with descriptor rearming and recvmsg fallback.
- `TIDE_RX_FAST_DATA=on` recognizes nrel==1 after the unchanged DATA header validation. Bounds-check the full reliable header and declared body before any session state access, then carry the decoded sequence and borrowed body in a single-item iterator. This eliminates a second reliable header parse for one-message DATA. ACK-only and multi-message datagrams use the reference borrowed iterator; ignored unreliable tails and malformed-body, sequence, duplicate and rate-limit behavior are unchanged. The enum adds a dispatch to the iterator and therefore the performance control must be compared, not assumed.
- Registered seven named profiles and the rx-buffer-layout / rx-fast-data tuning groups. Added source regressions for exact decoder parity, truncation and iterator length, two-iovec capacities/rearming, large payload reconstruction, GRO-style segmentation and loopback across all layout/reuse combinations. Native build/tests/benchmark execution remain deferred; no measured gain is claimed.

## V1 continuation: adaptive submitted receive width and shared GSO control

- `TIDE_RX_ADAPTIVE=on` maintains an independent width hint per receive-owned socket, even when grouped sockets share one scratch allocation. Start at min(4, configured maximum), double on a full result up to that maximum, round a short positive result plus one up to a bounded power of two, and halve after empty/WouldBlock down to min(4,max). Only the requested leading descriptors are prepared and submitted; fixed mode still submits the configured width. This changes the batching heuristic, not the size of a receive slot or GRO handling. A short result never ends the drain: continue until the existing budget, zero progress, WouldBlock or other original error path. Count actual datagrams/GRO segments, retain readiness on budget exhaustion and preserve per-socket order. Grouped scheduling boundaries and syscall/timestamp patterns can differ, so compare jitter/latency as well as throughput. The single recvmsg GRO fallback re-arms only slot zero.
- `TIDE_TX_SHARED_GSO=on` initializes one aligned UDP_SEGMENT ancillary record lazily on the first multi-segment message in each sendmmsg chunk, then points subsequent GSO descriptors at that same read-only storage. Linux sendmsg/sendmmsg reads the user control data (only msg_len is output here), all GSO segment sizes are the identical DGRAM_MAX, and the synchronous call finishes before stack storage is released. Non-GSO descriptors remain control-free. Partial sends, EINTR and scatter-to-owned retries retain their previous behavior and accounting. The reference allocates/initializes per-message controls; the new path reduces initialization, not the number of datagrams or kernel control parses.
- Registered seven runtime profiles: rx-adaptive-16/32/64, rx-adaptive-grouped, tx-shared-gso, tx-shared-gso-scatter and udp-adaptive-shared; tune groups rx-adaptive and tx-shared-gso. Both options default off. Source regressions cover width bounds/growth, unsubmitted descriptors, changing receive widths across all buffer layouts/reuse modes, and mixed GSO/ordinary loopback with a reference support probe. No native compilation, tests, official conformance or benchmarks executed; neither heuristic is claimed faster without measurements.

## V1 continuation: pre-encoded native destinations and fused batch classification

- Linux Cargo feature `udp-native-address` encodes the immutable peer destination into a typed sockaddr_in or sockaddr_in6 once when Session is created. Queued Out entries carry an owned copy of this compact enum instead of SocketAddr. sendmmsg descriptors point directly into the borrowed queue, and synchronous scatter sendmsg uses the same typed destination; no per-packet address-family conversion, byte swapping or sockaddr_storage stack array in the featured batch path. No raw pointer survives a synchronous syscall or crosses a queue. Linux reads the destination; IPv4/IPv6 address, port, family, IPv6 flowinfo/scope and native/network endian conversion exactly match the old encoding. Session's original SocketAddr stays authoritative for RX and disconnects; queued values survive session teardown. Other platforms and unfeatured builds retain their original address paths. This is a physical layout experiment (larger Session, possibly different Out stride; no assumed performance gain). Startup reports compiled SendAddress and Out sizes. Build variants udp-native-address and udp-layout-native are exported by tools/bench.py; prior udp-layout-all recipe is unchanged.
- `TIDE_TX_BATCH_CLASSIFY=on` combines scatter and compact-plan counting in one traversal of a sendmmsg batch, reusing counts for scratch selection, exact fragment reservation and compact-header reservation. Reference mode retains original any/filter/count probes. All message order, headers, payloads, fragment counts, partial-send handling and scatter fallback remain unchanged. The fallback after a scatter error has exactly one owned message, so its preclassified counts are zero. This is most relevant with queued scatter and mixed batches; on contiguous-only batches the extra classification may not help. Kernel-returned msg_len remains the authoritative byte count, not an estimate.
- Registered tx-batch-classify, tx-batch-classify-scatter, tx-batch-classify-compact plus tune group tx-batch-classify. Added source regressions for exact native IPv4/IPv6 representation and mixed ordinary/GSO loopback, and reference/ preclassified contiguous batches. Native compilation, tests, conformance and benchmark runs deferred. Compare separate build variants with identical runtime settings.

## V1 continuation: specialized contiguous send and cached SPSC frontiers

- `TIDE_TX_CONTIG_SEND=on` dispatches fully contiguous chunks to a const-generic send_chunk_mode<false> instantiation of the existing sender. It omits scatter reservation, compact header materialization, fragment-range selection and scatter-specific error retry branches by construction; actual descriptor layout, native-address option, GSO control selection, syscall flags, sendmmsg partial progress/EINTR handling, kernel msg_len accounting and unsent datagram counts remain shared with send_chunk_mode<true>. Mixed chunks always take the original scatter-capable path. Exact admission uses the existing batch classification if enabled or checks every packet's buffer kind before dispatch; Shared byte ranges are contiguous. The reference remains default. The extra admission check and second code body can cost instruction-cache bandwidth; compare alone and with batch classification/GSO settings.
- `TIDE_TX_RING_CACHE=on` caches each endpoint's own cursor and the last acquired peer frontier. The producer refreshes the consumer read frontier only before reporting full; because the cached read is conservative, wrapping distance from it must be <= mask before a slot can be written. The consumer refreshes the producer written frontier when it reaches that frontier; it never reads beyond the acquired published prefix. Each advance still releases the original shared cursor; completion still releases only after send/recycle, and the closed check is unchanged. This eliminates unconditional shared cursor loads in eligible push/pop operations without changing publication ordering, wakeups, capacity, completion barriers or ownership. Wraparound remains modulo usize; an endpoint cannot advance more than the ring capacity without refreshing the peer frontier. Uncached mode retains the original loads. Applies only to asynchronous SPSC senders.
- Registered tx-contiguous, tx-contiguous-gso, tx-contiguous-ring, tx-ring-cache-8/32/128 and tx-ring-cache-pools, plus tx-contiguous and tx-ring-cache tune groups. Source regressions exercise contiguous IPv4/IPv6 and GSO byte parity, cached/uncached full and empty behavior, actual usize wrap, completion-before-return and two-thread FIFO. No native compilation, tests, conformance or benchmark run. The source-level specialization and cursor proof are not claims of measured machine-code size or speedup.

## V1 continuation: conditional ring wakeups, burst completion, nonblocking recycling

- `TIDE_TX_RING_WAKE_GATE=on` replaces unconditional unpark calls with a per-sender armed flag. Producers publish a lane before an AcqRel swap(false); only a notifier observing true calls unpark. The idle worker AcqRel swap(true) arms, freshly acquire-checks every lane, parks only when all appear empty, then AcqRel swap(false) disarms. All mutations are RMWs: a publication before arm is ordered through the flag's RMW chain, whereas a publication after arm either disarms/unparks or observes a prior notifier that has already claimed the wake. Thread unpark's retained token handles notification before actual park. Disarm also uses RMW, not a plain store that could break this ordering chain. Full-ring retries and tick drain use the same gate; the default remains unconditional unpark. The shared RMW may itself become a contended cache line, so compare throughput, idle CPU, wake latency and p99 jitter. This is a synchronization experiment requiring native concurrency validation, not a measured improvement.
- `TIDE_TX_RING_COMPLETION_BURST=on` preserves the four-batch fair-service limit per producer lane, and advances the read/reuse cursor per item exactly as before. Publish the completed cursor once after all callbacks in the burst return. A completion may lag by up to the current service burst, but cannot precede actual send/recycle or mark unprocessed packets complete. The tick drain still checks the shared completed vs published frontiers. A short/empty burst publishes only the actual completed count (no store for empty); the original per-batch publication remains default.
- `TIDE_TX_RECYCLE_TRY=on` uses try_lock on the existing returned-buffer cache (sharded or global) after the send syscall and stats accounting. On contention, drop only the processed batch's allocations instead of blocking the sender or adding a new retention queue. Actual transmission, error accounting, reliable resends, queue admission and byte counts are unchanged. This trades fewer blocking waits for potentially more allocations/deallocations; the original blocking cache path remains available.
- Registered seven runtime profiles and tune groups tx-ring-wake-burst / tx-recycle-try. Source regressions cover the two wake/arm orderings, bounded two-thread notification handshakes, full/short/empty burst completion and usize wrap, and contention/drop ownership of processed allocations. The wake test's timed polling is a diagnostic watchdog and does not prove absence of every lost-wakeup interleaving; native concurrency testing/model checking and cloud benchmarking remain deferred.

## V1 continuation: sparse producer flush and fixed-target tick drain

- `TIDE_TX_DIRTY_FLUSH=on` tracks nonempty per-worker socket queues in a u64 bitmask. Every push sets its socket bit; every flush clears it before transferring or sending the queue, including full batches and closed-sender inline fallback. No callback can reenter the TLS Tx during flush. After fan-out, visit set bits in ascending index order using trailing_zeros and mask &= mask - 1, preserving the old socket order. All stats publication and end-of-tick flushing remain. Debug asserts compare the mask to the actual queue lengths. Workers with more than 64 addressable queues use the full scan; this is not a socket or traffic limit. For S slots and K nonempty queues, the end-of-tick queue visits change from S to K for S<=64, at the expense of marking/clearing bits during enqueue/flush. Dense workload may prefer the reference.
- `TIDE_TX_RING_DRAIN_ONCE=on` is valid only at the existing joined fan-out barrier (including caller flush). With all producer publications frozen until the barrier returns, each lane's written cursor is constant. Acquire it once, and poll completion against that exact target, preserving the closed-receiver handling and the original wake/yield behavior. The completed cursor advances only after send/recycle, never past the frozen target; wrapping equality is sufficient. A lane that has satisfied the target cannot become unfinished, so avoid rescanning completed prefixes or reloading the fixed written cursor. The barrier is not removed, no cross-tick delivery is relaxed, and channel-based senders are unchanged. The default retains the original any() loop.
- Registered tx-dirty-flush, tx-ring-drain-once, tx-ring-sparse-flush and tx-ring-low-sync-sparse; tune groups tx-dirty-flush and tx-ring-drain. Added regression source for queue-mask parity with immediate full flushes, ascending order and >64 socket fallback, and fixed drain targets under empty/full/partial bursts, cursor wrap and receiver close. Both settings default off. Native compilation, tests, conformance and cloud benchmarking remain deferred.

## V1 continuation: staged allocation recycling and lazy producer queues

- `TIDE_TX_RECYCLE_STAGE=on` prepares a completed batch outside the sharded recycle mutex: move eligible Vec ownership into bounded stack slots, release shared Arc owners, reset eligible compact plans and retain the emptied batch Vec. A <=BATCH batch can contribute at most BATCH buffers or plans. Under the lock, perform the same existing capacity/count admission checks and transfer accepted owners into the cache; rejected owners remain in the staging record and drop after unlock. Original buffer/plan/batch limits and per-kind order are retained. Staging does not change global returned-cache behavior or packet delivery/accounting and combines with try-lock recycling. May trade extra stack work and initialization for shorter critical sections.
- `TIDE_TX_BATCH_CACHE=1..16` bulk-refills a producer-local cache of empty batch allocations from the sharded pool when empty, using one try_lock and preserving the source pool's pop order within the refill. All cached vectors are empty, capacity <=2*BATCH, usable for any socket, with at most 16 cached vectors per producer. Zero retains the original one-vector lookup. This reduces shared pool acquisitions when refills succeed, but redistributes existing cache storage and can temporarily increase total retained allocations by the bounded local cache.
- `TIDE_TX_LAZY_QUEUE=on` transfers a nonempty async socket queue by mem::take without allocating its replacement in advance. Only the next actual push obtains a replacement (using the batch-cache setting or original pool path); the inline sender and sync queues are unchanged. Closed async sender fallback processes the existing batch and may retain its empty bounded allocation locally. No change to full-batch threshold, socket order, tick flushing, async admission or packet ownership. Inactive async queues no longer retain a newly allocated replacement, but dense queues may incur the same work at the next push.
- Registered eight profiles (tx-recycle-stage, tx-recycle-stage-try, tx-batch-cache-4/8/16, tx-lazy-queue, tx-lazy-batches, tx-recycle-local-all) and tune groups tx-recycle-stage, tx-batch-cache, tx-lazy-queue. Staging and local cache target async sharded pools. Added source regressions for reference capacity admission, ownership of rejected allocations, single last-owner Arc recycling and bounded LIFO refill. No native compilation, test execution, conformance or benchmark measurements performed.

## V1 continuation: capacity-indexed shared recycling and targeted direct refills

- `TIDE_TX_SHARED_CLASSES=on` activates only when async sharded recycling and local size classes are enabled. Shared buffers enter the same nine physical capacity classes as SizePool (floor log2 of actual capacity in 2 KiB..512 KiB); unsuitable allocations are released instead of retained for a local class that cannot accept them. The shared 4096-buffer and byte-budget checks apply across all bins; compact plans and empty batch allocations are unaffected. Original flat LIFO shared storage remains the default. An optional boxed directory avoids allocating nine extra vectors in the reference. Staged and direct admission use the same capacity/count logic.
- `TIDE_TX_CLASS_REFILL=1..32` (default 8) limits the number of buffers transferred directly into the local SizePool on a miss. Probe only the rounded request's class and its next larger class, in that order. Actual capacity >= rounded request follows from class membership; neither an undersized allocation nor an arbitrarily larger class can be transferred. Reserve local descriptor slots before try_lock, check local per-class and byte limits before popping a shared allocation, update both capacity totals and shared count exactly, and allocate normally on miss/lock contention/out-of-range need. No intermediate returned-buffer vector or unrelated-class transfers in the classified path. Reference sharded refill remains arbitrary LIFO followed by local classification. These are cache-policy changes, not protocol capacity limits.
- Registered an explicit control, 1/4/8/16/32-refill profiles and staged/combined profiles, plus tx-shared-classes tune group. Select nonzero async senders. Source regressions verify class eligibility, non-power-of-two capacities, shared/local byte accounting, rejected staged ownership and oversized-request fallback. Different class mix, local hoarding and lock duration can affect hit rate/RSS, so compare on the full workload. Native compilation, tests, conformance and benchmarking remain deferred.

## V1 continuation: producer-affine recycling and exact class occupancy

- `TIDE_TX_RECYCLE_AFFINE=on` is effective only with asynchronous SPSC rings and sharded recycling. Attach the lane index to the unique producer endpoint when it is claimed; its matching consumer returns processed allocations into the same lane's pool. The producer uses that pool for byte buffers, compact plans and empty batch refills, including when the first allocation request precedes the first enqueue. Each mutex now has one producer-side caller and one sender-side caller instead of every fan-out producer sharing a sender shard. Divide the existing RECYCLE_BUDGET by sender count times producer count (integer floor), so aggregate shared payload-capacity budget does not increase. Per-pool object count limits are unchanged; their aggregate metadata/plan/batch retention can increase with the number of lanes, and partitioning can reduce cache hit rate. No pointer or pool identifier is added to queued messages, and no packet routing or lane service ordering changes. Non-ring configurations and unclaimed-lane inline fallback retain original behavior. The default remains per-sender pools.
- Cargo feature `udp-class-bitmap` stores exact nonempty-class u16 bitmaps in local SizePool and the shared classified directory. Every push sets the bit and every last pop clears it; refill updates both sides. Intersect with the existing two-class eligibility mask, traverse ascending set bits, and skip empty bins in the compatibility refill. No bitmap storage or maintenance in the unfeatured build. Reference class ordering, budgets and allocation capacity checks remain intact. Separately compute the rounded request/class key once per Tx::buf size-class lookup and reuse it for the miss/refill/retry; allocation fallback still receives the same rounded capacity. This exact scalar simplification applies to both builds.
- Added build variants udp-class-bitmap and udp-layout-class-bitmap, runtime profiles tx-recycle-affine, tx-recycle-affine-classes, tx-recycle-affine-staged, tx-recycle-affine-local and tune group tx-recycle-affine. Startup reports compiled class directory sizes and active lane count/budget. Regression source covers class occupancy churn, class ordering and byte totals, reverse endpoint claims, lane-specific allocation identity, and aggregate shared byte budget. Native builds/tests, concurrency validation and benchmarks remain deferred. Compare with identical sender/worker counts; this is a locality versus partitioning experiment, not a verified gain.

## V1 continuation: bounded mutex-free reverse allocation recycling

- `TIDE_TX_RECYCLE_REVERSE=2/4/8/16/32` (default 0) activates with async SPSC forward queues and sharded recycling, taking precedence over the locked per-sender/per-lane caches. Pair each forward producer with the unique reverse consumer at endpoint claim; the sender retains the matching reverse producer. After actual send and accounting, extract recyclable byte owners, reset compact plans (release snapshot owners), and retain the original empty batch Vec using PreparedRecycle. No additional per-record heap allocation. A single nonblocking push returns the ownership record; full/closed or oversized records discard only processed allocations. No reverse notification, wait, retry, or completion dependency is added to forward delivery. The forward completion publication remains after the callback; packet ordering, actual send/drop accounting and reliable retransmission are unchanged.
- Bound each return slot's retained heap capacity by floor(RECYCLE_BUDGET / (senders * producer_lanes * depth)). Account actual byte-vector capacities, empty batch capacity times Out stride, and fixed compact-plan sizes; no retained snapshot Arc. Reject unsuitable classified capacities and over-budget owners before publishing. Total heap capacity in occupied reverse slots is <=64 MiB (excludes fixed ring storage, allocator overhead, in-flight sender staging and existing producer-local caches). Very deep rings may leave less useful byte capacity per slot. The bounded record may copy more metadata than the mutex pool transfers; this is an A/B tradeoff, not a measured speedup.
- On a local allocation miss, drain at most four ready records from the matching reverse lane. Transfer owners directly to the existing local size-class pool (same 8 MiB and class limits) or flat cache (256-buffer limit), up to BATCH reset compact plans, and at most max(1,batch_cache) empty batch vectors. Unaccepted owners drop. No shared recycle mutex on this active path; existing allocation fallback handles empty returns. The local flat cache retains its existing count-based rather than byte-based policy. Reverse slots and local caches are distinct retention bounds. Shared class/refill/staging/try-lock knobs are superseded by the reverse path; tune normalizes them where appropriate. Reference locked pools and forward queue options remain available.
- Registered seven runtime profiles tx-recycle-reverse-2/4/8/16/32, tx-recycle-reverse-classes and tx-recycle-reverse-local, plus the tx-recycle-reverse tuning group comparing locked sharded, locked affine and reverse depths at common local settings. Source regressions check retained capacities, actual Vec identity, full/closed return behavior and local limits. Native compilation, concurrency testing, conformance and cloud benchmarks remain deferred.

## V1 continuation: compact return ownership and reverse-only cursor publication

- Cargo feature `udp-reverse-compact` selects a distinct reverse ring element type containing just the original Vec<Out> (three machine words on the target), rather than the two fixed owner arrays in PreparedRecycle. The locked staged pool still uses PreparedRecycle. After send/accounting, stable retain_mut converts entries in place to owned cleared Vec buffers or reset CompactPlan boxes, releases all shared snapshot owners, and discards unsuitable/over-budget entries. The existing batch allocation is the return record; no extra record heap allocation. The receiver drains this vector into the same bounded local caches and may reuse the empty allocation. Count actual batch descriptor capacity, buffer capacity and plan size against the same per-slot budget. Oversized batch vectors or vectors that cannot fit the slot's allowance are dropped entirely. Admission order is original message order (instead of prioritizing byte buffers before plan boxes); this can change recycling hit rate, not delivery. The original array record remains the unfeatured control. Startup reports actual reverse ring element size and mode.
- `TIDE_TX_REVERSE_SYNC=tracked/untracked/burst` applies exclusively to cache_channel's private CacheConsumer, which exposes no Progress handle. Tracked retains one completion release per nonempty <=4-record drain; untracked releases read per slot but omits completion; burst acquires the written frontier once and moves the initialized prefix of at most four records to a fixed local owner array before one read release. Invoke cache callbacks only after publication so a panic drops local owners without double-dropping ring slots. A stale acquired frontier can only reduce the chosen prefix. Full/empty, modulo cursor wrap, close and FIFO remain intact; no waiting to fill a burst. Forward Producer/Consumer and Progress semantics are unchanged. For a full four-record drain the original five cursor stores (four read, one completed) become four read stores or one read store, respectively. The last option increases temporary stack ownership and delays reuse until the prefix is moved.
- Registered build variants udp-reverse-compact and udp-layout-reverse-compact, runtime profiles tx-reverse-untracked, tx-reverse-burst, tx-reverse-burst-local, tune group tx-reverse-sync. Compare identical runtime settings across builds and select a nonzero reverse depth. Source regression covers identity/last-owner reuse, capacity rejection, selected record roundtrip, full/closed ring, cursor wrap and panic-safe owner drop. Native compilation, tests, concurrency validation and benchmarks remain deferred; operation counts are not measured latency/throughput.

## V1 continuation: sparse sender lane scheduling and forward read bursts

- `TIDE_TX_RING_SPARSE=on` activates a per-sender AtomicU64 ready mask when there are <=64 producer lanes; larger configurations retain the full scan. Every successful forward publication marks its lane with AcqRel fetch_or before the existing notification. Full-ring retries also mark their lane. The sender takes the entire ready mask with an AcqRel exchange at round boundaries, ORs it with a local carry mask, and services ascending set bits for at most the original four batches per lane. A full quantum sets a local carry bit for the next round, possibly causing one harmless empty revisit. Never clear a lane bit after service: marks after the exchange belong to the next round. Short service may miss a concurrent publication only if its new mark remains available, or the producer has not yet marked and will notify. Idle gated mode arms before acquire-checking the ready mask; ungated mode uses the original retained unpark token with a pending-mask check. No work is removed from the forward ring by the scheduler. Per-lane FIFO, four-batch quantum, and the joined tick barrier remain intact; cross-lane scheduling can differ from the full scan. This trades fewer empty-lane cursor probes for a shared ready-mask RMW on each enqueue; dense contention and notification latency require measurement.
- `TIDE_TX_RING_READ_BURST=on` moves an already-published prefix of up to four forward batch owners to a fixed local array, then advances the read cursor with one release. It never waits to fill a burst. Reuse the same ownership-transfer primitive as reverse cache bursts. Process owners in FIFO order; publish completion after each callback or once after all callbacks, depending on the existing completion-burst switch. Reading/reclaiming a slot cannot make the tick barrier complete. The remaining local owners unwind normally if a callback panics; no double-drop of reclaimed slots. Existing failure/closed-receiver behavior is retained. A full quantum with completion bursting changes four read releases plus one completion release into one read release plus one completion release. With completion bursting disabled, the four completion releases are unchanged. Snapshotting the prefix rather than refilling during the quantum may change scheduling/latency, but not delivery semantics.
- Registered six profiles tx-ring-sparse, tx-ring-sparse-gate, tx-ring-read-burst, tx-ring-double-burst, tx-ring-sparse-burst, tx-ring-sparse-reverse and tune groups tx-ring-sparse / tx-ring-read-burst. Source regressions exercise marks arriving after exchange, bounded carry and lane order, arm/notify, exact wrap and early slot reuse without early completion. Native compilation, concurrency tests, conformance and benchmarks remain deferred. These are optional source-level operation reductions, not verified throughput gains.

## V1 continuation: coalesced ready epochs and producer publication bursts

- `TIDE_TX_RING_COALESCE=on` applies to the sparse ready mask (<=64 lanes). Every publication still performs the AcqRel fetch_or; only a transition from zero to nonzero invokes the existing notification. An exchange acquires all earlier ready RMWs; later marks start or join the next epoch. The first notifier of a pending epoch will deliver the wake or observe the worker active; the gated worker arms and rechecks pending bits before sleeping. New marks are never erased individually. Ungated mode also retains an unpark token. Direct barrier notifications remain unchanged. A delayed first notifier can delay its entire epoch, and the shared ready RMW remains; this is an optional latency/contention experiment.
- `TIDE_TX_RING_PUBLISH=2..4` stages at most that many full/partial socket batch owners per producer/sender lane in a lazily allocated small VecDeque. The threshold triggers immediate publication; every flush_all unconditionally drains all partial staging tails before returning (including dirty-mask-empty and affine caller flushes). Producer::try_push_prefix acquires the reusable frontier, transfers only the fitting FIFO prefix, publishes written once after every selected slot is initialized, and leaves the rest staged for immediate retry. It can make progress even with a two-slot forward ring. Full retries never discard data. If the receiver closes, send all still-unpublished owners inline in staging order with normal accounting and recycle only into vacant queues; already-published owners are not replayed. The joined forward completion barrier therefore still covers all successfully published batches. Within-tick sends may be delayed until the small staging threshold or the normal flush, and additional per-lane memory is retained; compare p99 latency as well as throughput. One remains the default immediate path.
- `TIDE_TX_RING_RETRY_NOTIFY=1..1024` notifies on the first full retry and every Nth full retry after that, without reducing the actual capacity-check/retry frequency or adding waits. The original first-32 spin then yield policy remains. On partial publication reset retry notification countdown and notify immediately. This avoids repeated RMW/unpark requests while a sender is already making progress; the default 1 preserves notification on every retry.
- Registered eight profiles (tx-ring-coalesce, tx-ring-coalesce-gate, tx-ring-publish-2/4, tx-ring-retry-8/64, tx-ring-publish-sparse, tx-ring-publish-reverse) and three tuning groups. Source regressions cover coalesced ready epochs, retry cadence, partial publication including two-slot rings, cursor wrap, FIFO and ownership on full/closed. Native compilation, concurrency/model checking, conformance and benchmarking remain deferred. Compare with the original immediate publication at the same worker/sender counts; reductions in atomic publications do not establish measured throughput or tail latency.

## V1 continuation: fused sender wake state and boundary-preserving syscall groups

- `TIDE_TX_RING_FUSED_WAKE=on` uses bit 63 of the existing atomic ready word as the sleep arm; requires sparse scheduling, gated wakeups and <=63 producer lanes. A successful publication performs one AcqRel fetch_or of its lane bit and checks the prior arm and empty-ready state in the returned word. The first mark in an armed empty epoch unparks; subsequent marks need no separate arm RMW. The receiver arms with fetch_or, acquire-checks ready bits and disarms with fetch_and, never erasing pending marks. The round exchange clears only lane bits. Explicit tick-barrier notifications can atomically clear arm and supply a retained token without changing readiness. Publication before arm is acquired by the arm RMW; publication after arm either produces the first token or joins a pending epoch. Coalescing is inherent in the fused mode. At 64 lanes the existing two-word sparse path remains; larger lane counts use full scan. No new lane cap. Native concurrency validation is required; no measured gain claimed.
- `TIDE_TX_RING_GROUP_SEND=on` requires Linux and both forward read/completion burst settings. Within the same bounded four-owner quantum, group adjacent nonempty contiguous batches only if their socket indices match and total <=BATCH (32 messages). Full batches, different sockets, or scatter groups fall back to original processing. The grouped descriptor builder borrows each Out by reference into a fixed-size array, sharing the existing const-specialized contiguous sendmmsg path (including native destination/GSO settings); no payload or Out ownership copy, no larger syscall descriptor stack, and no extra heap allocation. A u32 end-bit mask preserves the original batch boundaries: if a syscall reports no progress (other than EINTR), count and skip only the rest of the current original batch, then attempt the following original batches. Actual successful byte counts still come from kernel msg_len. Grouping changes syscall timing and therefore may change which datagrams encounter congestion; it does not widen the original failure scope. Each original vector is recycled independently after group transmission, and completion is released only after the entire owned quantum finishes. This can reduce syscall/descriptor setup count from up to four to one when eligible, but full-batch traffic has little opportunity and reference grouping may have less indirection. No cross-lane or cross-socket grouping.
- Registered four runtime profiles tx-ring-fused-wake, tx-ring-group-send, tx-ring-group-gso and tx-ring-fused-group; tuning groups tx-ring-fused-wake and tx-ring-group-send. Source regressions cover arm/mark/exchange ordering, bounded two-thread wake handshakes, group ownership completion, same-socket limits, loopback FIFO and recovery after an oversized datagram in an earlier batch. Native compilation, concurrency tests, conformance and benchmarks remain deferred.

## V1 continuation: bounded adaptive sender service and isolated wake metadata

- `TIDE_TX_RING_QUANTUM=4/8/16/adaptive` keeps the default four-batch service, or permits up to 8/16 batches using the same four-owner subgroups and completion publications. Adaptive sparse service selects 16 for one ready lane, 8 for two, and 4 otherwise, using the acquired round snapshot including carry. Non-sparse adaptive mode falls back to four. Before extending an adaptive quantum, check the ready word for newly marked other lanes and yield after the current subgroup when present. A full last subgroup always carries its lane into the next sparse round, even when yielding early. No waiting to fill subgroups or changes to per-lane FIFO, accounting, completion or wake protocol. This trades fewer scheduling rounds for longer potential cross-lane service delay; compare p99 latency and throughput at dense and sparse loads. Fixed 8/16 variants intentionally do not adapt or yield early.
- Cargo feature `udp-wake-isolated` puts the mutable ready and armed atomics into separate 128-byte-aligned fields, away from immutable thread handle and flags. Nonfeatured wrappers are transparent and retain compact atomic storage. The actual RingWake stride, alignment and offsets are logged at startup. Fused wake mode continues to use only the ready word, so isolation may not help that mode; the extra padding increases sender metadata footprint. This is a physical-layout A/B rather than a proven reduction in coherence traffic.
- Registered four runtime profiles tx-ring-quantum-8/16, tx-ring-quantum-adaptive and tx-ring-adaptive-fused, two build variants udp-wake-isolated and udp-layout-wake-isolated, and tune group tx-ring-quantum. Source regressions cover adaptive selection/yield/carry, cursor completion and physical atomic alignment. Native compilation, concurrency validation, conformance and benchmarking remain deferred. The fixed remaining scope at the top of this file supersedes open-ended suggestions for further pre-benchmark experiments.

## V1 continuation: persistent transmit descriptor banks (remaining package 1)

- `TIDE_TX_DESC=stack/rearm/template` retains the original fresh stack storage by default. Rearm lazily allocates one bounded TxDescriptors bank per sending thread, initializes its mmsghdr rows once and rewrites every submitted row's address, name length, iovec pointer/count, control pointer/count, flags and output msg_len. Address and iovec backing storage is rebuilt from current owners, including scatter ranges and native destinations. Only the current prefix is submitted; stale pointers in inactive rows are never read/dereferenced and no payload is retained. The shared send/retry/accounting body is specialized for initialized persistent vs uninitialized stack headers. The stack bank lives in a separate non-inlined wrapper. Nested scatter error retries use the stack fallback when the TLS bank is borrowed, so live outer descriptors cannot be overwritten.
- Template mode additionally retains immutable UDP_SEGMENT ancillary bytes (constant DGRAM_MAX segment size) in each control slot or the shared control slot. Track initialization with a u32 bitmap plus shared flag; Linux sendmmsg reads these bytes without modifying them. Every GSO call still attaches the current correct storage pointer and length; plain UDP explicitly clears both, and output lengths/flags are reset. No pointers are cached in ancillary bytes. Shared GSO mode retains its within-call reuse; template reuse extends across calls. No change to kernel byte accounting, EINTR retry, scatter materialization fallback, boundary-preserving grouped-send failure scope or tick completion. The persistent bank does add per-thread memory and a TLS borrow; compare stack versus rearm versus template, especially when stack descriptor creation is already optimized.
- Registered five profiles tx-desc-rearm, tx-desc-template, tx-desc-template-gso, tx-desc-template-scatter and tx-desc-template-group and two tuning groups tx-desc / tx-desc-scatter. Startup logs selected mode and actual bank size. Source regressions alternate widths, destinations, plain and segmented payloads, shared/independent controls, mixed/contiguous specialization and poisoned output fields; verify byte/order parity, untouched inactive rows and original grouped failure scope. No native build, tests, conformance or benchmark execution here. Package 1 is implemented; three fixed pre-benchmark packages remain.

## V1 continuation: compact outgoing metadata and allocation-free staging (remaining package 2)

- Cargo feature `udp-compact-out` replaces two usize Out fields with u16 socket index and u8 segment count. The UDP socket directory is constructed from a Range<u16> (at most 65,535 entries); both scatter admission and contiguous/sliced packing already bound segments by MAX_SEGS=40. All Out construction now goes through one inline constructor with checked conversions in the featured build. All indexing and drop/byte accounting widen back to usize before use. No narrower protocol field, packet-size change, socket count limit or unchecked truncation is introduced; out-of-invariant future constructors fail rather than silently misroute. Reference retains original field types. On the 64-bit target the two fields' nominal payload falls from 16 bytes to 3, before alignment/padding. Actual Out stride depends on native-address and Rust enum layout; startup reports compiled stride and field widths. Reverse-slot capacity accounting already uses size_of::<Out>(), so the same byte budget applies to either layout.
- Cargo feature `udp-inline-stage` replaces the producer endpoint's lazy VecDeque<SendBatch> with four inline Option<SendBatch> slots plus a u8 head and length. Existing publication thresholds 1..4, FIFO prefix transfer, full/closed retry and flush-tail behavior are unchanged. Safe Option take/drop, circular index modulo 4, no additional unsafe ring ownership code. No heap allocation for staging descriptors; the four packet vectors retain their existing allocations. Endpoints have a larger fixed stride even when publication staging is disabled, so measure dense and sparse cases. The unfeatured build keeps the lazy deque. Both features are independent and require separate Cargo builds.
- Registered four build variants udp-compact-out, udp-inline-stage, udp-compact-tx and udp-layout-compact-tx. Use the same existing runtime profile (e.g. tx-ring-publish-4) across builds; no new runtime toggle. Startup reports actual stage and endpoint size. Added source regressions for exact metadata roundtrip, checked narrowing, wrap/partial staging/drop ownership, and adapted the existing prefix publication regression to exercise either staging representation. Native compilation, tests, conformance and benchmark execution deferred. Package 2 is implemented; two fixed packages remain: whole-system source audit and cloud handoff.

## V1 continuation: bounded whole-system source audit (remaining package 3)

- Reviewed the simulation-to-grid-to-view-to-transport tick path, affine plan ownership and worker flushes, shared/grouped AOI geometry application and departure order, fishery worker reply/deadline flow, RX split prefixes/descriptor rearming/GRO fallback, ingress event handoff, TX forward/reverse cache ownership and completion, and bench/tune settings wiring. This is a targeted source audit, not compilation, exhaustive formal verification or a guarantee that all prior experiments are correct. No protocol/tick/radius/fishing rules changed. Existing SIMD and exact shared geometry alternatives already cover the substantial candidate-scan cost; avoid adding further unmeasured kernels before profiling.
- `TIDE_FAN_AFFINE_JOBS=indexed` replaces the per-tick vector of worker mutex/job vectors with direct broadcast traversal of the existing immutable tile-owner directory. Each worker scans tile indices, visits only tiles assigned to its unique Rayon broadcast index, and flushes its own TLS exactly once. The exclusive source borrow is scoped across synchronous broadcast; the private unsafe pointer-to-slice operation is bounded to one tile, with distinct tile index ranges and one worker per owner. View: Send is statically required; no mutable references escape. Owner counts and workers are checked, and the same directory drives both implementations (no stale duplicate schedule after rebalance or churn). This removes per-tick job-vector allocation and worker mutex acquisition at the cost of W*T simple owner comparisons and a narrowly scoped unsafe disjointness invariant. Borrowed is the default safe reference. Source differential tests cover 1/2/4/8 workers, empty/tail tiles, growth, shrink, rebalance, exact visits and flush count; native testing remains required.
- `TIDE_FISH_EVENT_MOVE=on` swaps an already encoded fish reply frame into an empty viewer event vector only when length >=128 and capacity <=2*length. Otherwise append exactly as before. Earlier events are never replaced; subsequent frames stay ordered, and the old empty buffer is eligible for the existing fish reply recycling path. This removes one payload copy in eligible cases, including before the optional reliable event owner transfer. Cache ownership and retention may differ; default off. Source test covers first-frame allocation identity, append, small and over-capacity fallback.
- The owned ingress Inbox now stores an exact spare-event capacity total, debits it on pop and credits only admitted vectors. Original retained-count and capacity limits, mutex boundaries, FIFO and saturation append remain. This replaces a full spare-descriptor sum on each tick with constant-time maintained accounting (debug assertions independently sum the descriptors). Source tests cover churn, cap rejection and exact pop debit. No new knob for this algebraically equivalent bookkeeping.
- Registered fanout-affine-indexed, fanout-affine-balanced-indexed, fish-event-move and fish-event-recycle, with tune groups fanout-affine-jobs and fish-event-move. Registry source inspection found no missing direct runtime env keys in the reviewed game/view/fish/net/RX/UDP paths; worker/sender counts are separate CLI dimensions. Only the cloud handoff package remains before native compilation/conformance/profiling. No native build, test or official performance result claimed.

## Validation

Run `sh tools/check-release.sh` and `./build.sh`, then the unmodified official conformance and 300-second hold on the actual V1 baseline and this branch. Run differential AOI/movement and UDP tests in both ordinary and devtools builds. Recheck exact chat, reconnect, ferry and combat behavior. Compare multiple independent seeds and measure p99 jitter and bandwidth before selecting defaults.

---

# Optimization branch — phase 1

Baseline: `d961e46` (gameplay and optimization start here). All changes stay
inside this submission. Keep the protocol, 20 Hz tick, layer-independent AOI,
50/150/155-unit radii and four stable subject phases unchanged.

## This change

- Stage timers: input, simulation, grid, fan-out (including inline sends and
  worker flush), IO wake, total work and start lateness. Every 100 ticks report
  work p95/p99, stage p99 and count of work exceeding 50 ms. Logging itself,
  async sends and client arrival jitter are not included in work time.
- Grid rebuild keeps the existing comparison sort and wire ordering, then
  produces contiguous coordinate and identity arrays. No per-viewer copies.
- The 16-lane scalar reference kernel produces inclusive outer/entry masks,
  with explicit multiply then add. Tail lanes are never read.
- Membership uses permanent-ID bitsets (8 KiB maximum dense storage per viewer,
  lazily grown) plus a sparse set for IDs >= 65536. Per-phase ID lists support
  due-phase departure detection and are reused. Never key identity by a recycled
  player slot. Due-phase accepted IDs are temporarily unmarked; old IDs still
  marked at the end leave, then the accepted IDs are restored. Near visits of
  non-due phases are additive; their departure waits until their due phase.
- Existing encode-once 13-byte records, reliable INFO/LEAVE, and GSO remain.

## Verification and measurement

From this submission directory:

    cargo test --release --locked
    node tools/check-parity.mjs
    node tools/check-art.mjs
    ./build.sh

Run the official bot check and the 300 s hold as described in README.md and
the repository core contract. Compare against the baseline commit on the same
hardware, same seed, same bot workload, same flags. Repeat with fresh servers
and several seeds. Record total work p95/p99, fan-out p99, grid p99, jitter,
latency, visibility, bandwidth, drops, CPU and memory. Never infer capacity
from microbenchmarks alone. Use perf stat/record on Linux when available.
This commit contains regression tests but has not been benchmarked.

## Next steps (gated by measurements)

1. Compare scalar SoA vs baseline; benchmark radix or incremental grid indexing.
2. Batch incoming Linux UDP datagrams; preserve scalar fallback and limits.
3. Freeze core rules in Lean, prove integer/membership/packet invariants and
   define a verified or differentially tested emitter. No proof claims yet.
4. Add AVX2/AVX-512 kernels with runtime feature dispatch, exact arithmetic and
   scalar parity. Benchmark both on the scoring box.
5. Tune thread ownership and syscalls; only use assembly where justified.

## Receive batching

Linux receives up to 16 datagrams per `recvmmsg` call with reusable 64 KiB slots. Source addresses, packet boundaries, ordering and existing per-session limits are retained. The original `recv_from` path remains on other platforms and can be selected on Linux using `TIDE_RX_BATCH=0` for A/B comparisons (also used if the kernel reports ENOSYS). GRO is intentionally not enabled. Regression tests compare visibility with a naive reference over movement, layers and ID churn, and exercise receive batching on loopback. All tests still require a Rust toolchain to execute.

## Phase 2: x86 SIMD and grid sorting experiments

- TIDE_AOI=auto (default): AVX2 on supported x86-64 hosts, otherwise scalar.
  TIDE_AOI=scalar, avx2, avx512 selects a specific backend. Unsupported
  explicit requests fail instead of executing unsupported instructions.
  The AVX-512 path requires AVX-512F and AVX2 for the short-range fallback.
  Both kernels use subtract, multiply, add, inclusive ordered compare;
  no FMA, no approximate math, and no full-width load on a partial slice.
- TIDE_GRID_SORT=comparison (default) or radix. The 640,000 possible keys
  fit in 20 bits. Two 10-bit stable radix passes reuse a scratch vector and
  need 1024 counters per pass. Equal-key order can differ from the old
  unstable comparison sort; record identity and wire semantics do not.
- Startup logs identify both backends. Existing receive batching can still
  be disabled with TIDE_RX_BATCH=0.
- Run isolated benchmarks (release, repeat on the same machine):
  
      cargo test --release --locked benchmark_aoi_kernels -- --ignored --nocapture
      cargo test --release --locked benchmark_grid_sort -- --ignored --nocapture

  Then run the real bot tests on fresh processes with each configuration:
  scalar/comparison, avx2/comparison, avx512/comparison, avx2/radix.
  Compare total tick work, grid p99, fanout p99, client jitter and score.
  The microbenchmarks include tail lanes and crowded/spread keys, but not
  membership, packet I/O or the entire tick; they do not predict capacity.
- Regression coverage exercises every supported SIMD backend and every
  tail size, exact boundaries, random coordinates, both spatial sort paths
  and stable radix payload association. No measured speedup is claimed.

## Upstream benchmark audit (80d274a)

The new benchmark workflow changes orchestration, not the frozen core or
protocol. It checks 200 bots for 120 seconds, ramps by 1,000/minute (last 45
seconds judged, 500 half-step), then starts fresh processes for 300-second
holds. It uses new HOTSPOT_SEED and bot seeds, the upstream bot binary, the
submitted terrain file, a clean Ubuntu 24.04 c6in.2xlarge, 16 UDP ports,
and the organizer's Linux tuning. Build must finish within 600 seconds;
install within 1800 seconds; optional setup within 600 seconds (sysctl
only). All code and build inputs must live inside this submission.
Runtime defaults must work with only PORT and HOTSPOT_SEED set. Do not
special-case the load generator, rely on fixed seeds, modify upstream files,
or require a previous run's state. The official workflow captures recent
server logs, so keep the stage timing line compact.

## Lean and generated C prototype

See verified/README.md and tools/verify-core.sh. The Lean specification models integer constants, Boolean visibility, phase scheduling and frame capacity; its emitter includes scalar, AVX2 and AVX-512 C kernels with explicit intrinsics. The checked-in C header is the expected emitter output. The development-only verification script checks proof elaboration, generated output, JSON constants and C parity. The production build remains Rust-only; no runtime Lean dependency or native C FFI claim. Proofs and generated parity must be run before describing this as verified.

## Phase 3: phase-local bitsets and cell prefix ranges

- Four permanent-ID membership sets are indexed by ID/4 within their own
  stable phase, plus a reused next-due set. Dense storage is at most 10 KiB
  of logical bitset words per viewer, plus bounded active-word lists and
  sparse sets for IDs >= 65536. Only occupied words are cleared or compared;
  departures are enumerated from old AND-NOT next. This removes clearing
  and restoring every due-phase ID and eliminates per-phase ID lists.
  Non-due near updates remain additive; due scans replace only that phase.
- TIDE_GRID_LOOKUP=direct (default) builds prefix offsets only between the
  first and last occupied column of each nonempty phase/row. Row bounds
  now require two direct reads instead of two binary searches. Empty rows
  allocate no offsets. TIDE_GRID_LOOKUP=binary retains the prior path.
  This uses bounded additional rebuild work/memory; benchmark both.
- The submission build now runs its own release workspace regressions
  by default, because upstream CI builds the entry but previously did
  not execute its unit tests. TIDE_BUILD_TESTS=0 skips this for repeated
  local iteration. Ignored microbenchmarks are not part of the build.
- The preceding efad80d submission passed clean Ubuntu compilation and
  the 200-bot conformance check (run 47867297161). Phase 3 needs its own
  conformance and capacity results.
- Upstream 6df619e only fixes benchmark label dispatch and documents the
  immutable OIDC subject; rules, referee, hardware and scoring unchanged.

## Phase 3 continued: allocation-free Linux send descriptors and movement

- Linux sendmmsg batches now prepare fixed-size stack descriptor arrays,
  initializing only used entries. This removes five descriptor Vec
  allocations per nonempty batch; packet payload buffers still use the
  existing worker pools. Both IPv4 and IPv6 destinations are represented
  correctly (the old Linux sender skipped IPv6). GSO sizes, partial-send
  accounting and retransmission rules are unchanged. Loopback regression
  tests cover address families and the maximum descriptor batch boundary.
- TIDE_MOVEMENT=specialized (default) folds frozen movement/grid constants,
  computes destination coordinates/cells once, and reuses them during
  collision sliding. It uses exact f32 division, multiplication and
  addition, with the same clamp and X-before-Y priority. Startup asserts
  constants match core.json. TIDE_MOVEMENT=reference restores common
  step_terrain. A 200,000-case bitwise differential test exercises exact
  terrain edges, adjacent f32 values, random masks and directions, all
  layers and the open map.
- These changes remain subject to the release test gate and real bot
  conformance/capacity runs. The fixed descriptor path removes allocations
  by construction, but no wall-clock improvement has been established.

Phase 3 validation note: f0a3d08 compiled on the clean Ubuntu CI box in
19.85 seconds; release unit compilation took 12.84 seconds. All 22 unit
regressions passed (10 common, 12 server; 3 microbenchmarks ignored).
The job then failed because the minimal install does not expose rustdoc.
The build gate explicitly selects --lib --bins, so it exercises the same
unit regressions without running unrelated documentation tests. Subsequent
changes still need their own clean-box test/conformance results.

## Phase 3 validation and performance handoff

Run 47869448148 on 3483f9b passed both CI jobs, including the clean Ubuntu
24.04 submission build and referee check. The release build took 16.11 s
and release test compilation 11.20 s; 25 unit tests passed, 3 ignored
microbenchmarks. At 200 players the 120-second check reported 100% visibility
(222,900 checks), 0 wrong movements (481,147), 1 ms tick-jitter p95/p99,
45/46 ms input p95/p99, and zero missed ticks/drops. This is conformance,
not capacity or proof of speedup.

Use tools/bench.py on Linux or WSL2 to compare actual server backends.
Build the organizer's referee once from the repository root and build this
submission:

    cargo build --release --locked -p tide-bot
    cd submissions/million-pound-fish-Kashumir-Kaiser
    bash build.sh
    python3 tools/bench.py --self-test
    python3 tools/bench.py --count 2000 --profiles default reference --seeds 42 617

To isolate individual switches:

    python3 tools/bench.py --count 2000 --profiles default scalar avx512 radix binary rx-single movement-reference --seeds 42 617

Each trial starts a new server, uses the same terrain and paired hotspot/bot
seeds, requests a 300 s hold after standard warmup, and records the unmodified
referee JSON, server/bot logs, executable hashes, exact arguments and
summary.csv under results/optimization. Trial order reverses on alternating
seeds. Use --warmup instant only for deliberately harsher stress tests, not
for official-style comparisons. The default 2000-player load is a starting
point, not a capacity estimate; reduce it if the local load generator voids.
A passing exit code alone is insufficient: check report validity and score.
A void is not a server failure. The stage statistics summarize per-window
percentiles; they are not whole-run percentiles. Same-host CPU/network
contention means local results cannot establish the official AWS score.
The server's internal game RNG is not forced deterministic.

The reference profile disables the newer SIMD/direct-lookup/movement/RX
switches, but still has the redesigned membership and send path. To compare
against the original branch architecture, build the old d961e46 submission
in a separate worktree and pass its executable as --baseline-server PATH
with --profiles default baseline. Use the same current upstream referee
and terrain. Only compare equivalent game rules. The harness is development
tooling, not called by the official build or server. It has not yet been
run end-to-end.

Before investing in assembly, generated-C FFI or further memory-layout
changes, run the above comparisons and a real 300 s load hold; select
defaults from measured results on target-like hardware. Lean proofs still
need a Lean toolchain (tools/verify-core.sh). Keep gameplay moving on its
own branch while performance validation proceeds independently.

## Phase 4: gameplay integration and fishing hot paths

Merged gameplay e548d3d into optimization without conflicting files.
- 64-unit layer-specific cast bins check a 3x3 stencil using the original
  exact hypot predicate. Active casts enter at creation, leave at every
  terminal path, and persist between rounds. No global cast scan.
- Reverse invitation sets make disconnect proportional to actual invites
  rather than all fights. Join and terminal paths unlink reservations.
- Five-member ranking uses stable insertion sort on stack storage, and
  winner ties preserve owner priority and original join order.
- Invalid check lengths reject before scanning timestamps. Existing
  minigame timing, seeds, scoring and rewards remain unchanged.
- Fishing extension frames serialize once at emission; party broadcast
  copies framed bytes rather than cloning and reserializing JSON trees.
  Reuse changed-ID allocation and random file, format the same 128-bit
  OS-random account token as lowercase hexadecimal.
- Index, scoring and invitation lifecycle regressions added. This targets
  actual human gameplay; no bot-specific behavior.

## Phase 4 continued: browser hot paths

- Stream decoder takes complete WebSocket buffers directly and copies only
  fragmented frames; zero length is rejected rather than retained forever.
  STATE decodes each coordinate once and shares one arrival timestamp per
  packet; known peers no longer repeat Map.set.
- Terrain is decoded once into a 160,000-byte typed array; all cell reads
  retain clamping and fallback behavior.
- Crowd layout uses numeric nested buckets, a fast path for sorted IDs, and
  exact monotonic blocked-origin caching. Once every candidate position at
  an origin is occupied, subsequent identical origins can overflow without
  retesting. Placement still respects stable ID order, layer, pure terrain
  predicate, all existing offsets and stack counts.
- Occlusion reuses two maps and avoids redundant alpha writes; offscreen
  actors retain motion history without unneeded mooring reads. Hidden social
  panel performs no sort, serialization or DOM work. Stable HUD properties
  avoid repeated mutation.
- Run node tools/check-render-hotpaths.mjs plus all gameplay browser checks.
  No art, animation timing, visible range, actor limits, or server rules
  deliberately reduced.

## Phase 4 continued: compiled fishing board and typed hot messages

- The 96 knotwork boards (12 templates x 8 symmetries) are materialized
  at compile time as endpoint-color and opposite-endpoint tables. A
  16-entry neighbor bitmask table checks adjacency with one bit test.
  Every seed's board and all adjacency pairs are checked against the
  old transformations, alongside the existing gameplay vector tests.
- Fight, inventory and bag messages serialize typed borrowed/fixed arrays
  directly to the framed JSON stream; no intermediate JSON object graph,
  heap ranks or bag-page vector. The last party recipient takes ownership
  of the encoded frame. Wire JSON keys/value types and item order tested.

### Browser measurement (753992f)

Fetched committed JS functions and compared against gameplay e548d3d in
an isolated V8 runtime. The fragmentation, terrain and exact placement
parity tests passed. Three warmed trials, 100 layouts each, alternating
order; all 200,000 actors accounted for in each trial. Median time for
2,000 coincident anglers: 5,747 ms old / 110 ms new (52.2x). Spread
2,000-angler synthetic grid: 6,104 ms old / 4,640 ms new (1.32x).
These are isolated layout timings, not browser FPS or server scores.
The combined merge 84bf8d9 passed 28 unit tests and the 200-player
referee check (100% visibility, 285,026 checks; 0 movement errors,
481,050 checks). New revisions require their own conformance results.

## Phase 5: allocation-free incoming DATA and shorter session lock

- The server now validates the complete reliable prefix of incoming DATA
  before touching session state, then iterates borrowed payload slices.
  No descriptor Vec or parse of unused unreliable client data. A malicious
  message count cannot trigger a large allocation. The shared parser is
  unchanged and used as the differential reference (truncated/random data).
- CHALLENGE/ACCEPT encode on the stack; cookie and wire fields are unchanged.
- After reliable bookkeeping and packet construction, release the session
  mutex before queuing/transmitting owned GSO data. The RX thread no longer
  waits on sendmmsg while that same session's lock is held.
- Phase 4 final f50d728 passed CI (47968850048); no upstream or gameplay
  changes since integration. New changes require their own validation.

## Phase 5 continued: mask runs and experimental BMI2 membership

- TIDE_MEMBERSHIP=mask (default) classifies accepted/new lanes separately,
  writes INFO for fresh identities only, and coalesces runs with bit
  scans rather than branching on every output record.
- TIDE_MEMBERSHIP=lanes retains the original per-record loop for A/B.
- TIDE_MEMBERSHIP=word is an experimental x86-64 BMI2 backend. Grid
  metadata marks aligned 16-lane blocks whose permanent IDs are strictly
  increasing, dense, in one stable phase and one membership word. On
  eligible blocks PDEP deposits candidate bits into the identity word;
  AND/OR/AND-NOT select known/entry/self and insert membership in bulk;
  PEXT maps the result back to ordered lanes. All other blocks use lane
  membership, including sparse IDs, mixed words and tails. Comparison
  sort uses an ID tie-break only in word mode; radix retains stable order.
  No feature-specific instruction executes without runtime detection.
- Exhaustive 65,536 mask-run cases; 20,000 randomized word/lane cases
  where BMI2 is available; 260-player visibility oracle through crowded
  and dispersed states, identity churn and every supported mode.
- Compare `python3 tools/bench.py --profiles default membership-lanes
  membership-word --count 2000 --seeds 42 617` on compatible Linux.
  Word mode is intentionally opt-in until measured; it may not help when
  subject IDs are dispersed across membership words.

## Phase 5 continued: optional CPU scheduling controls

Linux affinity can be configured for individual thread roles without root,
RT scheduling, or bypassing normal sockets. By default no thread is pinned.
TIDE_PIN_FAN, TIDE_PIN_IO, TIDE_PIN_SEND take comma-separated CPU IDs or
ranges; workers round-robin across the requested ordered list. TIDE_PIN_SIM
and TIDE_PIN_FISH accept one CPU each. Every ID must be allowed by the
inherited affinity mask. An explicit invalid configuration or failed
syscall fails startup rather than silently misrepresenting a benchmark.
TIDE_WORKERS and TIDE_SENDERS are environment alternatives to the existing
command flags (flags take precedence).

The A/B runner accepts --server-cpus/--bot-cpus (taskset) and --pin-fan,
--pin-io, --pin-send, --pin-sim, --pin-fish. Record these along with workers
and senders. To compare scheduling, choose real CPU IDs from the machine's
allowed set (taskset -pc $$), keep the same seed, load and backends, and
run each configuration in a separate output directory. The official
defaults remain unpinned: 8 fan-out workers on the scoring host and inline
sends. Do not assume logical CPU IDs correspond to physical cores, or that
pinning wins over Linux scheduling. Use measured p99 and referee validity.

## Phase 6: exact packet construction and shared large GSO payloads

- Build the 21-byte DATA header once per tick/client and patch the segment
  index before appending; emit STATE headers with precomputed frame lengths
  instead of patching them after copying. Record order and packet contents
  are unchanged; differential tests compare entire packed buffers against
  the previous STATE writer over varied reliable traffic and run lengths.
- Large snapshots previously copied every chunk after packing. They now
  share an immutable Vec through Arc and pass non-overlapping slices to
  sendmmsg (or portable send_to). The common single-message case remains
  uniquely owned, without reference counting. The last owner can return
  the original allocation to the buffer pool. Existing GSO segmentation
  limits, header numbering, resend behavior and wire format are retained.
- Tests cover byte-identical STATE packing and shared buffer lifetime,
  pointer identity and recycling. No capacity or wall-clock gain is claimed.
- c9d2e8f and both preceding phase-5 commits passed conformance CI.

## Phase 6 continued: reproducible profile-guided optimization (local only)

LLVM PGO now has a development pipeline, `tools/pgo.py`. It builds
baseline, instrumented and profile-use executables from the same source,
compiler and CPU target in separate directories. The instrumented server
receives normal UDP traffic on varied seeds, exits normally on SIGTERM
only with TIDE_PGO_TRAIN=1, and writes raw profiles at process exit.
The harness verifies the normal exit and profile files, uses the LLVM
profdata executable bundled with the exact Rust toolchain, and evaluates
the optimized build on disjoint seeds against an equivalently compiled
non-PGO executable. The profile runtime may sample/update counters across
threads; the data is a training signal, not an exact event count.

Development prerequisites: Linux/WSL2, rustup with the current entry's
Rust toolchain, matching LLVM tools, Python 3, unmodified upstream referee.
From the repository root:

    cargo build --release --locked -p tide-bot
    cd submissions/million-pound-fish-Kashumir-Kaiser
    rustup component add llvm-tools-preview
    python3 tools/pgo.py --self-test
    python3 tools/pgo.py --train-count 500 --eval-count 2000

Use a smaller workload if the local referee voids or the instrumented
binary cannot sustain the training load. On the actual target or a
compatible machine, compare `--target-cpu icelake-server` to generic
compilation; do not run a CPU-specific executable on an unsupported host.
The output directory records build configuration, raw/merged profiles,
all logs and comparable referee results. Use independent evaluation
seeds and realistic workloads. No special-case runtime rules, fixed seed
assumptions, profile data or precompiled binary enter the official build.
Normal build.sh/run.sh remain unchanged; no scoring-box PGO or performance
gain is claimed. The PGO pipeline has not yet been executed end-to-end.

## Phase 6 continued: narrower near-radius SIMD and masked tails

The AVX2 distance kernel broadcasts viewer coordinates and radii once
for a full 16-lane block instead of dispatching two separate 8-lane
calls. A compile-time Boolean specialization removes the redundant
entry-radius comparison whenever outer radius <= entry radius. The
AVX-512 backend uses hardware-masked loads for 8..15 lanes, with a valid
lane mask on the result; 16 lanes use ordinary loads. Small tails still
use scalar arithmetic. Existing CPU dispatch and exact rounded
multiply/add comparisons are unchanged. All kernels continue to be
checked against the scalar reference; added exact-size tail cases and
the entry-radius boundary itself. No measured speedup is claimed.
