# Fan-out delivery experiments after official run 48703904616

Research only; no result claimed. Official 10k hold failed latency (433 ms p99); zero ENA allowance exceedances and zero dropped connections. Preserve referee, protocol, gameplay, terrain and competition operations. The existing threshold default remains the control.

## Implemented

- Runtime TIDE_TX_BATCH_WIDTH (1..64, default 32); descriptor control and grouped failure boundaries use u64. Storage/recycling ceiling is now 64, including for the 32-entry control. This is not an identical historical binary control.
- TIDE_TX_BATCH_BYTES (0 disables, up to 4 MiB): flush FIFO prefix before exceeding byte budget, or immediately at count/byte limit. Oversized indivisible message is transmitted alone; no truncation or new drop policy. Scatter bytes initially used a conservative segment-count bound; the follow-up below uses exact packed lengths for every representation. Grouped async sends honor both limits.
- TIDE_TX_INLINE_SNAPSHOT=on with TIDE_TX_QUEUED_SCATTER=on allows existing immutable snapshot ownership and batched scatter in inline mode instead of requiring asynchronous senders. Shared record ownership and fallback remain unchanged.
- Port flush tolerates an unallocated socket queue (immediate-only send or no queued output).
- TIDE_PORT_COST=elapsed sorts ports by the previous same-phase measured duration, including synchronous flush, scaled for current population. Cold ports use a 2us/viewer estimate; this is a heuristic, not an optimal schedule theorem. Default work mode remains available.
- Lean model covers byte budget admission and FIFO partition, and conditional job membership under permutation. Native tests cover upper-half descriptor bits, failure boundary bit 63, and budget grouping. Proof/native checks are intentionally left to the user.

## Isolated profiles

| Profile | Change |
|---|---|
| threshold | existing 4 workers, 2 senders control |
| threshold-inline | port-phase, inline sends, unpinned, 32 messages |
| threshold-inline-wide | inline + 64 messages |
| threshold-inline-bounded | wide + 256 KiB budget |
| threshold-inline-measured | bounded + elapsed same-phase sorting |
| threshold-inline-history | measured + existing historical survey |
| threshold-inline-snapshot | measured + owned batched scatter |
| threshold-inline-copy | measured + contiguous shared body copy |
| threshold-async-wide | control + 64 messages |
| threshold-async-bounded | async wide + 256 KiB budget |

Historical survey uses a different visibility scheduling/retention implementation; do not promote without referee conformance and human-client checks. It is not proven equivalent to the default hysteretic path. The byte target is an experimental choice, not a measured cache optimum.

## Local user commands

From submission directory (build with your usual procedure first):

~~~sh
git switch optimization
git pull --ff-only origin optimization
cargo check --locked -p tide-server
(cd verified && lean Fanout.lean)
cargo test --release -p tide-server byte_limited_batches
cargo test --release -p tide-server grouped_failure_boundary
cargo test --release -p tide-server elapsed_cost_scales
python3 tools/bench.py --list-profiles
~~~

Use your existing referee binary. A/B on a separate server/load-generator pair when possible. On a shared machine generator voids are inconclusive. Example local diagnostic, with worker counts explicitly matched:

~~~sh
python3 tools/bench.py --mode check --count 200 --secs 120 --seeds 739538577 --profiles threshold-inline threshold-inline-wide threshold-inline-bounded threshold-inline-measured threshold-inline-history threshold-inline-snapshot threshold-inline-copy --workers 6 --senders 0
python3 tools/bench.py --mode ramp --ramp-start 8000 --count 12000 --step-secs 60 --judgment-window 45 --seeds 739538577 42 --profiles threshold-inline threshold-inline-wide threshold-inline-bounded threshold-inline-measured --workers 6 --senders 0
~~~

Compare inline vs async using their respective default sender counts (omit --senders), and repeat with workers 4, 6, 8 as host capacity permits. Separate diagnostic runs with TIDE_FANOUT_COUNTERS=1 from uninstrumented scoring runs. Compare 128/256/512 KiB budget with --setting TIDE_TX_BATCH_BYTES=...; record send service, fan-out, work overrun and referee p99. No change to organizer ops. Full five-minute holds and independent seeds required for promotion.

## Mathematical scope

For count c>0, byte sum b, next size s, enabled budget L: a non-flushed prefix satisfies b+s <= L. A first item exceeding L is sent alone. Flush partitions the original ordered list; concatenating those partitions yields exactly the original list. Kernel failures follow existing per-batch accounting and reliable retransmission. For port jobs with costs w_i and m workers, max(sum(w_i)/m,max(w_i)) is a lower bound, not a guarantee that historical weights achieve it. Real elapsed costs include kernel and scheduling variability. No global optimality or speedup is claimed.

## Pending

No terrain/spawn redesign, new kernel mechanism, or removal of protocol-required work was performed. Inspect measured worker/service breakdown before larger refactors. Validate the Lean additions and Rust checks locally; neither was run by the editing agent.

## Follow-up: exact weighted cuts and nonconsecutive packet-plan reuse

Both candidates are disabled by default. The threshold control is unchanged.

### Minimax spatial partition

`TIDE_FAN_SPATIAL_PARTITION=minimax` replaces the nearest-prefix heuristic only in the spatial-owned fanout scheduler. It retains Morton order and exclusive viewer ownership. On each configured rebalance interval, it minimizes the maximum contiguous range weight for the current represented prefix costs. A previously valid partition bounds the search from above; the largest individual weight and ceiling average bound it from below.

For nonnegative weights, the longest feasible prefix under a candidate capacity reaches at least as far after each worker as any alternative feasible partition. Binary search therefore finds the minimum feasible integer capacity. Empty owner ranges are valid. The old partition is retained on ties. The implementation uses saturating u64 prefix totals; the claim concerns represented prefix weights, not an unbounded total or actual CPU time. It does not optimize arbitrary noncontiguous assignments, guarantee lower measured latency, or change the authoritative grid.

The added exhaustive small oracle enumerates all contiguous cuts for sequences of up to six weights, and the boundary test covers saturated prefixes and an existing upper bound. Lean models greedy dominance and the minimality postcondition; it does not yet formally refine the native binary search or its cost measurements.

### Publication-local exact plan memo

`TIDE_TX_PLAN_MEMO=on` (shared-state scatter mode only) remembers complete owned packet-body plans in a producer-local 256-slot table, with at most 128 ordered runs per entry. On an exact hit, the worker bypasses frame-boundary reconstruction, block key hashing, and block-bank lookup. It still generates each recipient's own DATA headers and TICK_END. Hash equality is only an index/filter; ordered runs and record count must match. The table is invalidated at publication boundaries even when persistent block reuse is enabled. Existing body ownership, frame admission and allocation limits are preserved, and a miss follows the normal planner. The memo may retain otherwise evicted frame owners until the publication ends. It is an experimental time/memory tradeoff and can lose when views are mostly unique.

The added test exercises nonconsecutive reuse, run-order mismatch, a forced hash collision, fresh tick/changed bytes, queued-owner lifetime, and reference packer equality. The Lean model requires identical runs and immutable publication, not a hash collision assumption. With TIDE_FANOUT_COUNTERS=1, existing udp_plan_sample lines include memo_hit=true/false; use separate diagnostic runs rather than scoring with instrumentation enabled.

### A/B matrix

| Profile | Change relative to matched baseline |
|---|---|
| threshold-minimax | exact spatial partition |
| threshold-memo | publication-local complete-plan memo |
| threshold-minimax-memo | both |
| threshold-inline-memo | memo on the previous measured inline candidate |
| threshold-inline-snapshot-memo | memo on the previous inline snapshot candidate |

Run from the submission directory after pulling and building. Do not mix port-phase inline and spatial-owned asynchronous profiles in a run with a forced --senders value.

~~~sh
cargo test --release -p tide-server minimax_spatial_partition
cargo test --release -p tide-server nonconsecutive_plan_memo
(cd verified && lean Fanout.lean)
python3 tools/bench.py --mode ramp --ramp-start 8000 --count 12000 --step-secs 60 --judgment-window 45 --seeds 739538577 42 --profiles threshold threshold-minimax threshold-memo threshold-minimax-memo
~~~

The agent did not run Cargo, Lean, or benchmark commands. No measured performance improvement is claimed.

## Follow-up: retained header banks, shared frame allocation reuse, and dense membership fast paths

All new mode selectors default to the historical path.

- `TIDE_TX_HEADER_REUSE=on`: retain initialized compact-plan header arrays in sender-local scratch. Rebuild only live segment rows, copy one full STATE template, patch the per-segment index and partial count, and explicitly rebuild a tail-only row. Existing session/ACK/tick/frontier and reliable fields remain fresh. There are no new unsafe operations or borrowed packet pointers retained across calls. Pair with `TIDE_TX_IOV_REUSE=on` for cross-call retention. At most 64 banks per scratch instance.
- Byte-budget accounting now reads exact packed length from each scatter representation's existing layout/total, rather than rounding up its last segment. This is an unconditional correction to the opt-in byte-budget path, not a change to the default disabled budget.
- `TIDE_TX_FRAME_POOL=on`: retain at most 1024 uniquely owned frame allocations per producer, roughly 1.4 MiB of frame payload storage plus owner/metadata overhead. After clearing producer-owned plans, use Arc::get_mut to admit frames to the free pool; any outstanding strong or weak observer prevents recycling. Evicted or invalidated resident frames can also be recycled when exclusively owned. Rewriting replaces the entire meaningful prefix and explicitly zeroes the padding. Original two-hit admission and frame creation bounds still apply. Partial private frames still use the original allocation path. If asynchronous ownership prevents reclamation, allocate normally rather than wait.
- `TIDE_MEM_CLEAR=adaptive`: for dense membership only, use contiguous zero-fill when at least half the backing words are active; otherwise clear the original active list. The invariant that inactive dense words are already zero gives equivalence. The half-density crossover is an unmeasured heuristic.
- `TIDE_MEM_DEPARTURES=equal`: for dense sets with at least 16 words and at least half the span active, skip the dense departure walk only on exact full-vector equality. Continue to process sparse IDs. On mismatch or another storage layout, use the existing direct ordered departure path. This is not a change to AOI membership, hysteresis, visibility radius or update cadence.

New tests cover every admitted compact header count with multiple tail sizes and changing header fields, reuse of previously longer headers, unique/shared/weak frame ownership, zero padding, outstanding queued plan lifetime, and dense membership reset/departure equivalence. The added Lean lemmas model the active header byte selection, prefix/padding rewrite, equivalence of sparse and dense reset, and exact dense equality. Rust ownership and the native implementation remain validation obligations.

The sampled udp_plan_sample line includes cumulative per-producer frame_reused_total, frame_allocated_total and frame_free. Do not sum cumulative samples as if they were per-tick deltas. Use separate diagnostic runs; none of these counters establish performance improvement on their own.

### Isolated candidates

| Profile | Change |
|---|---|
| threshold-header-reuse | sender header bank |
| threshold-frame-pool | exclusive frame recycling |
| threshold-buffer-reuse | both |
| threshold-mem-clear | adaptive dense reset |
| threshold-mem-direct-control | direct departures without equality |
| threshold-mem-equal | direct departures plus equality fast path |
| threshold-mem-bulk | dense reset and equality |
| threshold-buffer-memo | both buffer modes and previous memo |
| threshold-inline-buffer-reuse | both buffer modes on measured inline |

From the submission directory, after pulling and building:

~~~sh
cargo test --release -p tide-server retained_header_bank
cargo test --release -p tide-server frame_pool_
cargo test --release -p tide-server adaptive_dense_clear
(cd verified && lean Fanout.lean)
python3 tools/bench.py --mode ramp --ramp-start 8000 --count 12000 --step-secs 60 --judgment-window 45 --seeds 739538577 42 --profiles threshold threshold-header-reuse threshold-frame-pool threshold-buffer-reuse
python3 tools/bench.py --mode ramp --ramp-start 8000 --count 12000 --step-secs 60 --judgment-window 45 --seeds 739538577 42 --profiles threshold threshold-mem-direct-control threshold-mem-equal threshold-mem-clear threshold-mem-bulk
~~~

No Cargo, Lean or benchmark execution by the editing agent. No terrain, OPS, deployment profile or referee changes. The new code must be compiled and measured locally before any promotion.

## Follow-up: reliable metadata recycling and exact cache-slot resolution

All three experiments are disabled by default.

### Reliable scatter metadata

`TIDE_TX_REL_META_POOL=on` retains the run/segment descriptor vectors separately from the reliable prefix recycler. A reliable scatter plan owns its metadata until it is dropped or its prefix is recovered after send completion. The metadata destructor may return only cleared descriptor vectors to a bounded bin; no grid Arc, payload buffer, sequence state, raw iovec, or packet owner enters the bin. Failed admission also releases only the metadata and leaves the packer unchanged. The sixteen socket-index shards hold at most 32 entries each. Each retained vector has an independent capacity guard (2*MAX_IOVS run slots and 2*(MAX_SEGS+2) segment slots); the total retained descriptor capacity is bounded by the product of those limits and the native element sizes, plus bin metadata. A busy or full bin uses ordinary allocation/drop, not blocking, retries or delivery delay. The plan box and reliable prefix still have their existing allocation paths. This mode is a potential allocation/lock tradeoff and needs measurement; it is not a claim of zero allocation.

### Resolve frame-bank slots once

`TIDE_TX_RESOLVE_ONCE=on` validates each exact block key **after** all observations/insertions for the viewer. Same-view direct-map collisions therefore still cause misses. The result stores a slot index or miss, hit count, and complete plan hash (only when all blocks are present). Plan construction, shared-body pointer comparisons, sampled diagnostics and copy fallback consume this resolution without comparing the full key again. No raw pointers or extra Arc owners are held by the resolution table. The producer bank is unchanged between preparation and consumption; any new preparation or publication reset discards the table, except an already-certified consecutive repeat of the same view. Whole-plan memo hits use their owned immutable bodies independently. Persistent mode still performs the original payload revalidation at each publication.

### Dirty cleanup

`TIDE_TX_CACHE_DIRTY=on` marks ephemeral frame (1024), plan (128) and memo (256) slots upon the transition from empty to occupied. A fixed bitmap uses 22 u64 words in total. Clearing visits the set bits in ascending order; duplicate marks are idempotent. Producer-owned plans and memo owners are released before frame recycling. Persistent block and plan entries are not cleared or marked; memo slots remain publication-local in every mode. At low occupancy, cleanup is proportional to occupied slots plus a fixed scan of 22 bitmap words, instead of a full walk across all 1408 allocated entries. At high occupancy, marking and set-bit traversal can cost more. No visibility or reliable protocol change.

### Isolated and combined profiles

| Profile | Change |
|---|---|
| threshold-rel-meta-pool | nonblocking reliable metadata cache |
| threshold-resolve-once | single block resolution per prepared view |
| threshold-cache-dirty | bitmap-based ephemeral cleanup |
| threshold-cache-resolved-dirty | both cache optimizations |
| threshold-cache-full | both plus prior memo and frame pool |
| threshold-tx-reuse-all | all above plus header reuse and reliable metadata pool |
| threshold-inline-tx-reuse-all | same reuse modes on measured inline + owned snapshot |

From the submission directory after pull/build:

~~~sh
cargo test --release -p tide-server reliable_metadata_pool
cargo test --release -p tide-server resolved_slots_match
cargo test --release -p tide-server dirty_slot_bitmap
cargo test --release -p tide-server dirty_cache_cleanup
(cd verified && lean Fanout.lean)
python3 tools/bench.py --mode ramp --ramp-start 8000 --count 12000 --step-secs 60 --judgment-window 45 --seeds 739538577 42 --profiles threshold threshold-rel-meta-pool threshold-resolve-once threshold-cache-dirty threshold-cache-resolved-dirty
~~~

New Lean lemmas model stable slot reads, dirty clear completeness, idempotent marking, bounded metadata admission, and reconstruction independence. Native ownership, concurrent bin behavior, exact wire bytes and compilation remain user validation obligations. No Cargo, Lean or benchmark commands were run by the editing agent. No kernel transmit API or terrain changes were made.

## Activated hyper-optimization stack (supersedes earlier opt-in/default descriptions)

The optimization branch now launches with six spatial-owned workers, zero asynchronous TX senders, two grouped receive threads, and unpinned scheduling. The same default is selected by bench.py's threshold profile. This is an experimental CPU allocation, not a measured optimum. On a smaller host override worker count explicitly. The port-phase scheduler is threshold-inline-active (6/0), and threshold-async-active retains the 4/2 physical layout, bounded rings and overlap. threshold-legacy preserves the preceding legacy config, not the historical binary. Ring-related flags are dormant when senders=0. No organizer OPS, referee, terrain or build script has been changed.

The active stack includes the earlier memo, recycling, header and cache modes plus shared full-tile membership unions, hybrid representative/temporal/partial geometry, common publication bytes, grouped scatter and sparse spatial journal merging.

### Full wire-tick grouped scatter

TIDE_TX_GROUPED_SCATTER=on allows quiet reliable-queue ticks to use scatter across up to 255 globally numbered wire datagrams, split into at most seven GSO messages of at most 40 segments (56,000 payload bytes at 1400 per segment). Intermediate groups have ordinary final-segment padding, not an extra TICK_END. The last group alone carries the real tail. Every group retains the same session, ACK, tick and reliable frontier. The complete ordered range partition is validated before any group is enqueued. Existing fallback remains for wire overflow, due reliable bytes, unsupported tail or excessive fragmentation. This does not extend the u8 protocol ceiling or eliminate the contiguous reliable-prefix fallback.

An aligned portion of the publication-owned common prefix is used directly, and the remainder is prepared by the existing frame cache and full-plan memo. On cache hits the group refers to immutable shared frame payloads rather than reconstructing the suffix. Prefix and suffix remain in exact ordinal order. A nonaligned residual prefix goes through the suffix; small unaligned prefixes can still use the earlier common-prefix path. Misses use immutable snapshot ranges. Up to 128 coalesced suffix ranges per group, versus 32 ordinary compact ranges; widened runs are retained in pooled plans, and reverse-ring byte accounting includes their capacity. Group preflight scratch is producer-local and reusable. The iovec bound is 250 per group. No packet payload copy is required on the raw or shared scatter path; the existing two-hit cache admission may copy a new shared block once and kernel fallback may materialize a group.

### Sparse journal ordering

TIDE_FAN_SPATIAL_DELTA=on merges sorted new/relocated jobs with the existing Morton order after removing stale keys. It uses the complete spatial journal only when the consumer's prior epoch agrees, worker count is unchanged, and the journal contains at most one eighth of the old live job count. Otherwise retain the complete radix rebuild. This is exact O(N + k log k) merging for sparse changes, with a heuristic crossover, not a promise that it always beats two radix passes. Minimax contiguous scheduling remains enabled.

### Local verification

~~~sh
git switch optimization
git pull --ff-only origin optimization
cargo check --locked -p tide-server
cargo test --release -p tide-server grouped_scatter_
cargo test --release -p tide-server sparse_spatial_delta
cargo test --release -p tide-server event_indexed_schedule
cargo test --release -p tide-server common_prefix_
cargo test --release -p tide-server bulk_union_
(cd verified && lean Fanout.lean)
python3 tools/bench.py --self-test
~~~

After building, compare threshold, threshold-async-active, threshold-inline-active and threshold-legacy without forcing a common --senders value. Isolated ablations are threshold-active-no-grouped and threshold-active-no-delta. The active 6/0 worker choice is not validated against the official runner. The new proof lemmas cover ordered prefix partition, global/local wire index bounds, GSO size bound, all-known membership union and changed-slot exclusivity. They are models, not a proof of the full Rust/Lean refinement. The editing agent performed source/registry review only; no Cargo, Lean or performance tests executed.


## Adaptive spatial fanout and idle-worker assistance

The active threshold profile now enables TIDE_FAN_SPATIAL_ADAPTIVE=on and TIDE_FAN_SPATIAL_STEAL=32. The periodic minimax pass is retained; between scheduled passes the planner reads current work hints and searches again when maximum estimated load exceeds the necessary lower bound (maximum of largest represented weight and ceiling average) by more than one eighth. The threshold is a heuristic, not a measured optimum. This costs an extra linear prefix scan on intervening ticks.

Workers first claim batches of 32 contiguous Morton jobs from their home range. When that range has no unclaimed work, they claim from the range with the largest remaining job count. Each range has a cache-line-aligned atomic cursor; successful CAS advances that cursor monotonically without crossing its immutable endpoint. Each viewer remains exclusively processed once per publication; the broadcast joins before reset. The worker's existing inline output flush remains unchanged. No visibility, wire format, terrain or gameplay rule changes. More migration can reduce geometry/cache reuse and increase contention; the 32-viewer width is an experimental tradeoff.

Ablations: threshold-active-no-steal, threshold-active-no-adaptive, threshold-active-static-ranges. Widths 8,16,32,64,128 (0 disables). The benchmark runner now explicitly restores 4/2 threads for threshold-async-active rather than relying on profile-name classification.

Local validation: cargo test --release -p tide-server spatial_steal_claims; cargo test --release -p tide-server adaptive_spatial_rebalances; (cd verified && lean Fanout.lean); python3 tools/bench.py --self-test. The Lean lemmas model claim bounds, disjointness and interval union, not native atomic memory semantics. No checks or benchmark runs executed by the editing agent.


## Phase-specific spatial estimates and weight-bounded claims

The active threshold profile now also selects TIDE_FAN_SPATIAL_COST=phase and TIDE_FAN_SPATIAL_STEAL_COST=weighted. The former stores four compact latest same-phase estimates (16 bytes per View); a cold phase uses the aggregate hint. The cost formula remains 64 + candidates + bytes/32, not measured wall-clock time. Samples are clamped into u32 and are cleared by View replacement. Prediction is heuristic; no authoritative state or output cadence depends on it.

For weighted claims, prepare publishes a fresh immutable monotone prefix of the current Morton jobs even on unscheduled ticks with adaptive cuts disabled. Each claim uses at most the configured viewer width and an estimated-work budget of ceil(total represented work / live viewers) * width (saturating arithmetic). The full-width fast case checks one prefix endpoint; otherwise a bounded binary search finds the largest fitting prefix. An individually oversized viewer is claimed alone. An idle worker selects the largest remaining estimated work, using remaining count to break ties and retain progress for saturated prefix differences. CAS reserves exactly the returned interval. This does not change the set of viewer jobs or per-worker inline flush obligations, and does not prove a real CPU makespan bound.

Ablations: threshold-active-count-steal, threshold-active-smoothed-cost, threshold-active-old-cost. Tests added: phase_specific_cost_, weighted_spatial_claims_, weighted_spatial_prefix_. Lean models the count/work bound, progress and modulo phase index; native concurrency and actual compilation remain local validation obligations. No Cargo, Lean or benchmark execution by editing agent. No organizer OPS, terrain, protocol or referee changes.

## Consecutive plan fast path and reusable group shapes

The active profile now enables TIDE_TX_PLAN_HOT_REUSE=on and TIDE_TX_GROUP_SHAPE_REUSE=on. The first prefers exact consecutive complete-body hits before memo hashing and does not rewrite the memo entry. Nonconsecutive memo hits seed the same exact repeat guard. Publication invalidation releases all body owners; at most 256 empty memo run vectors (each retained capacity <= 256 ranges) are recycled across publications. Sampled memo hits now also include complete consecutive hits in this mode. No payload, session header, or tail is retained by that run pool.

The grouped scatter scratch retains the last successful shape only if the ordered input contains at most 256 ranges. Exact equality of ordered ranges, count, available row count, aligned prefix count and tail length is required; the current tail frame is always validated. A hit bypasses the second range walk, segment partition and coalescing. Geometry contains only indices and lengths, so equal shape may be reused across publications with fresh snapshot, shared body, prefix owner and client header. A failed preflight invalidates the cached signature. This does not change grouped GSO numbering, reliable-queue eligibility, wire bytes, or fallback policy.

Ablations: threshold-active-no-group-shape, threshold-active-no-hot-plan, threshold-active-old-plan-metadata. Added native differential tests hot_plan_reuse_ and grouped_shape_reuse_, including changed payload, recipient fields, range order, bounds and malformed tail. Lean models exact pure grouping reuse and clearing recycled run storage, not native allocator behavior. All compilation, Lean checks and performance measurement are left to the user. No OPS, terrain, referee or main changes.

## Inline multi-port allocation footprint and shared-body ownership

The active threshold profile enables TIDE_TX_INLINE_LOCAL_POOL=on and TIDE_TX_SHARED_BODY_POOL=on. An inline producer formerly retained only BATCH=64 reset compact scatter boxes after synchronous sends, although each of 16 socket queues can contain a partial batch. At configured width 64 the new bound is max(64, min(max(observed socket-directory length,1),32) * min(batch width,64)), or 1024 boxes per producer for the official 16 ports. The absolute bound is 2048; boxes are acquired lazily, never preallocated to the bound. Reset releases snapshot, prefix, and shared-body owners before retention. Async mode retains its original 64-box producer cap. Inline allocation misses now bypass sender-return/recycler discovery that cannot produce owners in the zero-sender configuration.

The shared-body pool retains up to 256 exclusive empty Arc wrappers with block-vector capacity no larger than 80 pointers each (2*MAX_SEGS). The last cache owner releases complete bodies on publication cleanup or replacement; Arc::get_mut rejects all surviving strong or weak observers. Draining a uniquely owned wrapper also gives private/evicted frames a chance to enter the existing bounded frame pool. No block references are retained by an empty wrapper; new plans rebuild their ordered block list and fresh-header mode. Private partial-frame creation uses the frame pool when the body mode is enabled. Existing admission limits, queued owners, packet order, fallback, wire bytes and delivery are unchanged. Async completion after cache cleanup may miss the reuse opportunity; ordinary drop remains safe. The extra retained memory and exclusive-owner probes are an unmeasured tradeoff.

Ablations: threshold-active-no-body-pool, threshold-active-small-inline-pool, threshold-active-old-owner-pools. Native tests: shared_body_pool_, inline_compact_pool_. Lean models empty-storage reconstruction and numerical pool bounds; it does not verify Rust Arc internals or allocator performance. No Cargo, Lean or benchmark execution by editing agent; no main, OPS, terrain, referee, or protocol changes.

## Adaptive exclusive port ownership and bounded whole-port scheduling

The default spatial-owned inline profile now enables TIDE_FAN_PORT_ADAPTIVE=on and TIDE_PORT_PARTITION=bounded. The join/close directory tracks every live UDP viewer. When all live slots are represented, delivery is inline, and there are enough nonempty ports to occupy the workers, fanout computes per-port sums from the same phase-specific viewer cost estimates as spatial minimax. It tries indivisible port ownership only if the feasible predicted makespan is at most 9/8 of ceil(total estimated work / workers). Otherwise spatial minimax, adaptive cuts and weighted stealing remain the active fallback. This is a generic workload rule, not client/benchmark detection. TCP/mixed transport and asynchronous senders always retain spatial traversal. A skipped spatial publication is already handled by the spatial journal's epoch mismatch full rebuild.

The tiny port scheduler sorts descending estimated cost, initializes a longest-processing-time (LPT) feasible assignment, and searches strictly better assignments using symmetric-bin pruning and a 4096-node budget. At most 24 nonempty ports use this solver; larger directories retain the dynamic path or spatial fallback. The lower bound is max(largest job, ceil(sum/workers)); an exact result means this bound is reached or the improving search is exhausted without hitting its budget. A budget-limited answer is feasible and never worse than LPT in estimated makespan, not necessarily optimal. Integer totals use u128. Per-worker home masks give locality first; idle workers atomically claim entire unstarted port jobs from the pending bitmap. A single successful CAS removes each port, and that worker flushes its port before taking another. No simultaneous fanout senders on the same port in the exclusive path; other kernel/receive contention is not eliminated. Spatial ordering within ports is refreshed at least on the next selected tick after the 16-tick interval; Morton keys are computed once per viewer per sort.

Ablations: threshold-active-spatial-only (previous active scheduler), threshold-active-port-dynamic (greedy whole-port claims), threshold-inline-active (always port-owned), threshold-async-active (previous 4/2 architecture; adaptive port explicitly off). These alternatives are not cumulative. The 12.5% admission tolerance and 4096-node budget are engineering choices. Port mode can lose cross-port geometry/cache reuse and no benchmark win is claimed before measurement. Added tests bounded_port_assignment_, port_claims_, adaptive_port_admission_; Lean models claims and admission arithmetic, not the native branch-and-bound implementation or actual hardware cost. No Cargo, Lean or benchmark execution; no main, OPS, protocol, terrain or referee changes.

The spatial-specific ablation profiles explicitly disable adaptive port selection so that their intended spatial controls actually execute. Compare them to threshold-active-spatial-only, not the combined adaptive profile. The additional adaptive_port_switches_ test exercises selection, actual joined worker coverage, skew fallback, missed sort interval recovery, and slot re-registration. Port partition selection is cached once per process rather than reading the environment during each tick.

## Certified geometry delta and bulk stationary replay

The active subject-phase tile backend now enables TIDE_VIEW_DELTA=on and TIDE_VIEW_REPLAY=bulk. Survey AOI remains an alternative with its own viewer-phase/150-unit policy; no visibility-policy switch is made here. The incremental grid's successful wire-delta refresh already establishes unchanged ordered key/id/slot layout and visits every current position. Its changed wire-row list is complete for coordinate changes (and can contain flags-only updates). Each rebuild increments a checked publication generation; only a completed refresh sets the delta-valid bit. The geometry planner accepts that certificate only for the immediate successor of its last prepared generation, with matching layout epoch, reuse mode and row lengths. It updates the previous geometry record and the affected cell-relative lane-word epoch for each changed coordinate, then uses the existing coarse-neighborhood invalidation. Flags-only changes do not invalidate geometry. Empty deltas skip all previous/current row comparisons, epoch bank swapping and full snapshot copying. Dense refresh, structural churn, missed generation, or unsupported mode falls back to the full exact planner. Switching into partial mode cannot reuse old partial epochs across an intervening non-partial publication.

Stationary phase plans retain an optional coalesced absolute run list, constructed with the original append_run operation at capture/rebase. Matching layout epochs replay this list with a bulk slice copy, without per-relative-run merging. Distant changes trigger the same validated relative rebasing before replacing the absolute list. Only indices are cached; STATE payload, TICK_END, and reliable events remain fresh. Each list is bounded by the existing 128-relative-run admission limit. This adds bounded retained metadata in exchange for avoiding repeated merging. The geometry delta is O(D) changed rows rather than O(N) row comparison/copy in the preparation stage; the authoritative wire refresh still scans N rows. Both improvements are unmeasured on official hardware.

Ablations: threshold-active-no-view-delta, threshold-active-reference-replay, threshold-active-old-view-prep. Differential tests cover skipped publications, flags-only changes, sparse moves, structural churn, dense fallback, geometry epochs, and exact runs/events/tail. Lean models complete-delta substitution and word bounds, not native memory layout or the entire visibility engine. No Cargo, Lean, benchmark, main, OPS, terrain, protocol or referee changes.

## Producer-local inline snapshot and prefix ownership

The active threshold profile enables TIDE_TX_INLINE_OWNER_BANK=on. A synchronous producer retains one immutable Arc for the first compact-scatter snapshot and one for the first common-prefix publication. Matching compact plans hold only a checked identity token; a second distinct source receives its ordinary individual Arc instead of replacing an outstanding bank owner. No local token is selected with asynchronous senders. Complete shared bodies and reliable/legacy scatter retain their existing Arc owners. The bank is passed by shared borrow through synchronous sendmmsg, including the contiguous materialization fallback; token resolution validates identity and yields a safe reference, not a dereferenced raw pointer. Full/partial socket flushes keep the bank live. flush_all releases it after consuming all local queues, before the fanout join and next grid rebuild. Pooled compact plans reset tokens with their logical fields. Ordinary async and portable paths are unchanged.

For Q matching compact snapshot plans on W nonempty inline producers, the snapshot owner's per-plan increment/decrement pair becomes one pair per producer (Q to W); prefix ownership benefits independently. This does not remove mandatory packet bytes, per-view descriptors or complete shared-body reference counting. A larger owner remains pinned until producer completion rather than the last individual batch. The new source discriminant and identity checks trade some metadata/branches for fewer contended atomics. No performance result is claimed without a benchmark. Ablation: threshold-active-no-inline-owner-bank. Added reference-count and byte-equivalence tests, grouped shared-prefix cases, distinct owner fallback, missing-bank rejection, and mixed loopback transmission coverage. Lean models equal-source resolution and operation-count bound, not native Arc lifetimes or sendmmsg. No Cargo, Lean, benchmark, main, OPS, terrain or referee changes.

## Inline complete-body owner bank

The active profile enables TIDE_TX_INLINE_BODY_BANK=on independently of snapshot/prefix ownership. A bounded worker-local directory retains one immutable Arc for each admitted complete shared body (up to MAX_NEW_PLANS + PLAN_SLOTS = 384). Consecutive body identity hits avoid the hash directory and all per-plan Arc cloning. Nonconsecutive exact memo hits can also acquire a local index without cloning the queue owner; ordinary cache misses use the existing planner and move its returned owner into the directory. Cache admission, byte construction, and memo correctness rules are unchanged. The token includes index, allocation identity, and immutable header mode; safe resolution checks the live retained owner. Because the bank pins all admitted bodies, no cache eviction or pool reuse can recycle one while a token remains queued. Overflow and asynchronous delivery retain ordinary owned references. Full and partial port flushes borrow the bank. After every synchronous queue drains, release_inline_bodies recovers exclusively owned evicted bodies through the existing frame/body pools, before regular cache cleanup. The bank retains empty storage only between ticks. No raw-pointer dereference or unsafe lifetime extension is introduced.

This reduces per-packet shared-body ownership operations on already interned exact hits; initial body creation, frame references, memo ownership, and nonconsecutive cache preparation still have atomic operations. Retained bodies can increase peak memory and reduce mid-tick recycling opportunities; the directory's bound is an engineering choice. Added tests for repeated ownership, exact output through eviction, bounded fallback, and mixed loopback transmission. Ablations: threshold-active-no-inline-body-bank, threshold-active-per-plan-owners. Lean models append-only index preservation and capacity; Rust Arc lifetime and hardware performance are not proven by those lemmas. No Cargo, Lean, benchmark, main, OPS, protocol or referee changes.

## Fused scatter header and fragment preparation

The active threshold profile enables TIDE_TX_SCATTER_FUSED=on. No additional owner cache or worker is introduced. In the existing batch classification pass, sum conservative fragment bounds from actual plan segment/run counts instead of reserving MAX_IOVS for every scatter packet. Ordinary and reliable plans use min(MAX_IOVS, 3*segments + runs + 2); complete shared bodies use 2*segments+1, or 3*segments+1 with an aligned prefix. Existing native admission and per-packet fragment limits remain unchanged. The bound is a reservation hint, not a packet cap. Vectors can grow if required, and no descriptor points into the fragment vector until construction finishes.

Pre-size the existing header bank to the exact compact count, then rearm headers and emit fragments in a single walk. The mutable iterator supplies disjoint initialized rows; the bank is not resized or reborrowed before sendmmsg. Grouped global segment numbering is built into the rearm pass rather than patched by a second scan. Complete-body DATA-only headers skip STATE initialization. The existing final descriptor construction and synchronous error fallback are unchanged. The reference two-pass mode remains available with threshold-active-reference-fragments. Tests compare mixed loopback output, grouped bytes, retained body modes and bounds; Lean lemmas model the arithmetic fragment counts, not raw descriptor lifetimes. Existing expanded inline pool and owner bank remain independently ablatable; neither has measured speedup. No Cargo, Lean, benchmark, main, OPS, protocol or referee changes.

## Dense wire refresh without restarting the player scan

The active threshold profile enables TIDE_WIRE_DENSE_SUFFIX=on. On a structurally unchanged, sequential wire publication, the sparse path compares coordinates and flags while collecting the existing bounded delta. Previously exceeding max(N/4,128) changed rows abandoned the prefix and restarted a full encoding pass. Now the crossing row and all preceding rows, including INFO refresh, are complete; apply the collected prefix changes and encode only the unvisited suffix. If the old wire allocation is exclusive, retain it in place. If older readers remain, copy only the validated prefix into recycled writable storage, then overwrite the suffix; all old immutable owners remain unchanged. No additional cache, thread, per-player field, or larger delta budget. The dense continuation clears the incomplete journal and leaves geometry_delta_valid false: the geometry preparation still uses its full exact comparison. Structural changes and the parallel encoder keep their existing paths. A sparse or empty delta keeps existing patch and quiet-reuse behavior.

For N rows and P already visited before crossing the threshold, the previous path visited N+P player rows and the continuation visits N, eliminating P redundant visits (and up to P redundant encodes/INFO checks). The 25%/128 threshold is unchanged. If the current allocation is still externally owned, the new path additionally copies the preserved prefix; dense encodes of the entire suffix are still necessary. No wall-clock result is claimed. Ablation: threshold-active-wire-restart. Added native storage tests covering unpublished/exclusive/shared owners and edge prefixes, and differential world tests for sparse movement, dense movement, flags, quiet publication and outstanding snapshots. Lean models reconstruction and row visit arithmetic only. No Cargo, Lean, benchmark, main, OPS, protocol or referee changes.

## Exact incremental subject extents

The active threshold profile enables TIDE_TILE_EXTENT_DELTA=on. On the certified tile path, subject ranges already reuse the grid's exact ordered identity/layout epoch, but every tile's min/max extent was recomputed from all its coordinates each preparation. The new path consumes the existing ascending complete wire-change journal only when geometry_delta_valid is true and the last extent publication is the immediate predecessor. Structural rebuilds establish a fresh extent baseline; dense/incomplete refreshes and missed generations use the full extent scan. Each changed row maps to exactly one existing disjoint subject span. Jump over untouched spans and recompute each affected span once using the original extent reduction, including shrinking bounds. Flags-only changes can conservatively trigger a scan; they never change geometry. Empty journals skip all coordinate reads for this stage. No new per-player storage, scratch cache or worker; only a scalar generation handshake. Viewer-cell aggregation, pair classification, common payload preparation, membership transitions and actual wire bytes retain their existing paths.

If U is the total number of rows in affected subject tiles, the coordinate reduction visits U instead of N rows, with O(D + K log T) worst-case journal/range lookup overhead for D changed rows, K affected tiles, and T total tiles. If every tile changes, U=N and the extra lookup work may regress the stage; performance is not measured. Ablation: threshold-active-full-extents. Direct native tests compare exact bounds, multiple changes per tile, empty journal, skipped generation, dense fallback and rebuild; the existing world differential test now compares extent modes as well. Lean models unchanged list reduction and disjoint spans, not floating point execution or the entire fanout. No Cargo, Lean, benchmarks, main, OPS or protocol changes.

## Adaptive extent lookup using the existing occupied-column rank

The active threshold profile enables TIDE_TILE_EXTENT_LOOKUP=adaptive, layered on the exact extent delta certificate. No new row-to-tile array is allocated. The already built PersistentRow/BitmapRow occupancy prefix and popcount rank enumerate each occupied column in increasing order. For the changed sorted row r, key=grid.keys[r], phaseRow=key/SIDE, col=key%SIDE, tileIndex=row_tiles[phaseRow]+rank(col). The existing layout epoch and complete immediate-successor journal guard remain mandatory; rank is admitted only with a structurally ready grid and its selected initialized directory. Adjacent dirty tiles use the next span directly. Otherwise the rank path has a fixed number of array accesses and a popcount, independent of T, with no new construction/rebuild charge. No per-player fields, owner cache or threads added.

When no rank directory is eligible, the adaptive fallback chooses the smaller **worst-case logical lookup bound**, not an asserted optimum in hardware cycles. For T>0, L=bit_length(T)=floor(log2(T))+1=ceil(log2(T+1)). K is the count of distinct ordered affected tile keys. Binary has bound K*L; monotone merge has bound T. The exact integer cutoff is floor(T/L), with equality choosing binary. If D (changed rows) <= cutoff, K<=D proves binary without counting. Otherwise count distinct keys only until the cutoff is exceeded; repeated rows in one tile do not inflate K. This selection pass is an additional cost for non-rank layouts; its cost, different instruction latencies, actual search positions and cache effects are outside the simple comparison model. The active persistent backend bypasses the count entirely. Empty journals skip even path selection. All paths use the same exact extent reduction once per dirty tile; missed generations, structural changes and dense/incomplete journals retain full refresh. No overall O(1) claim: O(D+K+U) for the eligible rank path, U=rows in affected tiles.

Lean models prefix-rank decomposition, exact sorted tile ordinal, the integer crossover, min of the fallback bounds, and rank dominance in the defined logical-lookup model. It does not verify the native popcount representation or establish a universal wall-clock optimum. Native tests exercise rank versus scan over gaps/word/phase boundaries, distinct-key admission, exhaustive bounded threshold choices, and world differential comparison. Ablation: threshold-active-binary-extents. Cargo/Lean checks and benchmark execution left to the user. No main, OPS, terrain, referee or protocol changes.

## Promotion to main

The runtime and proof changes after 831b68d are promoted in one commit based on main b82dd3d. The deployed threshold candidate enables the combined inline stack (6 fanout workers, zero separate TX workers, 64-entry / 256 KiB bounded batches) while preserving main's earlier TIDE_SIM_ITER=sleeping and TIDE_INTERACTION_MAP=on settings. The existing previous.env, official OPS, scoring workflows, build/install/run scripts, Cargo workspace and unrelated gameplay/terrain/browser files are unchanged. threshold-legacy.env and bench profiles retain the research comparisons; they are not a replacement for the existing previous.env rollback. New tests include the reference helpers in shared_state.rs and reuse.rs. No new benchmark or Cargo/Lean execution was performed during promotion. The model-specific proof scripts and proposed improvements remain subject to local compilation, verification and measurement.
