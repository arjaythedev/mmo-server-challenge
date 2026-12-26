# Predictive subsystem exclusion — optimization branch experiment

The official core referee exercises MOVE, USE, LAYER and visibility, not
extended fishing/equipment commands. The existing Fishery worker processes
only input batches and active-round deadlines; its existing deadline wheel
is sufficient for those active rounds. Idle inventories, shops, equipment,
quests and commissions already require no per-player tick. Do not add
distance polling or wake timers for them.

## A/B switches

- TIDE_INTERACTION_MAP=off (reference), on (conservative static rejection).
- TIDE_SIM_ITER=sleeping (new alternative to adaptive/active). The authoritative
  direction and sequence remain intact; a bit-identical position after a
  movement step removes the slot from the active mover set. A changed
  direction or layer wakes it, and disconnect/reuse clears membership.
  Compiled devtools builds select ordinary active iteration instead.
- The existing threshold profile remains unchanged. Use explicit overrides
  in run.sh or tools/bench.py; test each independently and then together.

The map contains 640,000 16-bit masks (1,280,000 bytes). Four bits represent
potential fishing, market, starter head and ferry port, rather than
duplicating the same market gate into many action bits. Boundary cells
are over-included. Water/depth fishing remains conservatively possible
and existing dynamic checks still run. Exact market, shore, port, quest,
account and inventory rules decide all positive candidates. Unknown or
out-of-range coordinates fall back to reference checks.

The optional distance certificate uses four capped byte fields, 2,560,000
additional bytes before linker elimination. A cell at Chebyshev distance
d has at least max(0,d-1)*25 units of separation along an axis from a
possible cell. With a conservative six-unit/axis/tick envelope, the floor
of that distance divided by six is an early wake horizon. The generator
validates source zeros and local adjacency bounds. The runtime helper is
not attached to per-player timers: doing so would create work for idle
systems that already sleep. A future polling consumer must invalidate on
layer, teleport, speed and catalog changes; never trust the client position.
A real pathfinder is not required for a lower bound; obstacles only lengthen
travel. A percent of an approximate route is not a valid proof.

Movement sleeping is a fixed-point optimization for immutable terrain,
not a speed/teleport detector. Server-owned movement already uses normalized
directions and authoritative positions. Future discontinuous movement must
explicitly rearm the affected slot. The floating-point movement proof
obligation and the native/catalog refinement are not discharged by Lean.

Also skip global shoal distance computation for actions that cannot use it.
No game response, RNG draw, authorization, visibility, tick rate or wire
contract is intentionally changed.

## Verification

From the submission directory:

    sh tools/verify-core.sh
    cargo test --release --locked -p tide-server
    TIDE_INTERACTION_MAP=on cargo test --release --locked -p tide-server

Run the official-equivalent private hold with threshold overrides:

    python3 tools/bench.py --mode hold --count 16000 --secs 300 --profiles threshold --setting TIDE_SIM_ITER=sleeping
    python3 tools/bench.py --mode hold --count 16000 --secs 300 --profiles threshold --setting TIDE_INTERACTION_MAP=on

Compare identical counts/seeds/server resources, including total tick and
input p99, fanout p99, TX drops, visibility, movement compliance and
actual wire traffic. This is unbenchmarked; no 16k/20k capacity claim.
The spatial gate is expected to help extension workload, not official
core-only load. No new per-player state or timer is allocated.


## Phase 2: collision clearance and persistent tile preparation

- TIDE_MOVEMENT=certified: compute a capped distance-to-forbidden-cell
  certificate for all four layers of the actual startup TerrainMap.
  This includes custom terrain files. Validate source-zero and neighbor
  bounds once. Keep the safe-step countdown in the existing u32 terrain
  cache, with a layer tag. On a positive countdown, execute the original
  clamped additions without cell indexing or terrain reads; decrement
  only on movement. Turning does not invalidate the speed envelope.
  Join/slot reuse, layer changes and developer jumps/speed changes reset
  it. Near blocked terrain use the original full/X/Y slide priority.
  The 640,000-byte label array is shared. No extra player allocation.
  The runtime relies on finite normalized authoritative inputs and the
  conservative six-unit per-axis envelope; Lean covers integer bounds,
  not the native float refinement. No new anti-cheat claim.
- TIDE_TILE_PREP=certified: use the grid's exact structural publication
  epoch to retain tile row spans, dense identity summaries and lookup
  rows. Recompute occupied extents, aggregate viewer groups once per
  occupied phase/cell instead of per subject, clear only previously
  published plan keys, and consult immutable near/far cell-pair class
  tables before exact occupied-extent classification. Mixed pairs still
  use exact masks; due phase, membership, self exclusion, hysteresis,
  reliable events, state rows and tick cadence are unchanged. Structural
  changes force rebuild. No individual player pair timers or stale masks.
  Sparse preparation can cost more than reference; measure independently.

Use threshold as the control, then test each override separately:

    python3 tools/bench.py --mode hold --count 16000 --secs 300 --profiles threshold --setting TIDE_MOVEMENT=certified
    python3 tools/bench.py --mode hold --count 16000 --secs 300 --profiles threshold --setting TIDE_TILE_PREP=certified

The threshold defaults are intentionally unchanged. Combine only after
valid holds at identical seeds and load. The new native differential
tests compare movement bit patterns and tile plans/events/state runs
across turns, layer changes, structural reuse and slot churn. Run
tools/verify-core.sh for integer proof checking. No native compiler,
Lean executable or performance measurement was available during editing.


## Phase 3: temporal mixed-tile visibility certificates

TIDE_TILE_HORIZON=off (control), stationary, or guarded.

The official bots stop when they reach their hotspot targets. A global
layout epoch is too coarse to exploit that quiet geometry: even one
distant mover may shift sorted row offsets. The temporal cache instead
checks the ordered stable-ID sequence and per-row authoritative positions
for each occupied phase/cell. After three snapshots within a certificate,
eligible mixed-tile pairs can publish persistent packed geometry:

- stationary: bit-identical coordinates; cache exact native masks.
- guarded: both endpoints stay within one unit per axis of their
  anchors. Use two-unit-padded closed bounds for each endpoint and the
  existing monotone rounded-f32 classifier. A definite outside/full/
  retention-shell result is valid for every position within the guard.
  Ambiguous lanes are never cached as facts. Up to two uncertain lanes
  use the exact scalar operations; larger uncertain blocks use the
  original SIMD kernel. Reject matrices with under 75% certified lanes.
- The cache is keyed by viewer cell/phase, subject cell/phase and the
  near/far radius kind, with both anchor versions. Row shifts elsewhere
  do not invalidate it; local identity changes or movement outside the
  envelope do. Phase rotation selects the correct radius every tick.
  Current row offsets are rebound before consumption. This is not a
  cached visibility membership set: INFO/LEAVE, self exclusion, all
  STATE and TICK_END packets, hysteresis and current flags remain live.

Bounds: 65,536 anchor rows, 8,192 matrix entries, 131,072 24-byte
matrix words (3 MiB), 8,192 eligible lookup attempts per preparation,
131,072 stationary or 32,768 guarded pair-lane evaluations for new
matrices per preparation. The current reference directory is bounded
by the existing tile-pair cap. Negative certificates are retained so
they do not repeatedly consume the build budget. Age-based eviction
allows both near and far variants to survive the four-tick cycle.
No per-player pair wake timer or quadratic unbounded cache. If any
capacity is exceeded, use the ordinary exact path.

When enabled, temporal mode takes priority over reciprocal symmetry;
measure independently. It is independent of TIDE_TILE_PREP=certified.
The threshold baseline remains unchanged. Compare identical workloads:

    python3 tools/bench.py --mode hold --count 16000 --secs 300 --profiles threshold --setting TIDE_TILE_HORIZON=stationary
    python3 tools/bench.py --mode hold --count 16000 --secs 300 --profiles threshold --setting TIDE_TILE_HORIZON=guarded

Also compare hotspot-transition p99, not just quiet steady-state p99.
The cache trades bounded metadata/anchor checks for fewer exact mixed
distance calculations; it can lose on rapidly changing or sparse worlds.
Native differential tests cover guard edges, cross-word slices, identity
churn, phase rotation, unrelated grid movement and exact output parity.
Integer Lean lemmas establish the conditional interval and lane merge
properties, not an executable proof of native IEEE rounding.
Rust/Lean execution and official benchmark validation remain outstanding.


## Phase 4: shared event-driven spatial publication

TIDE_SPATIAL_EVENTS=off (control), event, or horizon. Supported with
scalar scan/active/adaptive/sleeping simulation; SIMD, parallel and
devtools builds explicitly fall back to the existing scan. No defaults
changed.

The simulation thread is the single writer of one packed four-byte
word per allocated slot. The word stores the exact row-major base
cell, an optional eight-bit remaining movement horizon and a dirty
bit. Join, close and actual cell changes mark a slot once in a dense
journal; same-slot identity replacement remains dirty. Ordinary
movement hooks run only on moving players, never idle slots.

Event mode updates the cell after each ordinary movement step.
Horizon mode uses the precomputed exact f32 rounded-division boundary
table and the unchanged direction: a coordinate can only stay or
advance in that direction, including slides and world clamps.
The conservative six-unit/axis bound and one-unit margin determine
the number of future steps that cannot cross the relevant boundary.
Changing direction clears the horizon. Zero components and outward
world edges cannot cause a crossing. Scored builds have no teleports.
Future discontinuous movement must maintain the same journal contract.

The incremental/reuse grid and spatial-owned worker scheduler consume
the same completed journal. A checked epoch handshake ensures a
consumer that missed a publication falls back to its full scan.
On a quiet tick the grid directly refreshes current wire records and
coordinates without revalidating the old structural records. A dirty
tick retains old unmarked records, rebuilds only final dirty slots,
sorts the changed subsequence and merges; existing row delta publication
and full-snapshot fallback remain. Spatial workers skip the full key
scan and recompute Morton keys only for dirty slots; their existing
radix job rebuild is retained when the order changes, and load
rebalancing remains independent. No packet, membership, or phase
cadence changes. The journal is cleared only after both consumers finish.

For the threshold profile test independently:

    python3 tools/bench.py --mode hold --count 16000 --secs 300 --profiles threshold --setting TIDE_SPATIAL_EVENTS=event
    python3 tools/bench.py --mode hold --count 16000 --secs 300 --profiles threshold --setting TIDE_SPATIAL_EVENTS=horizon

Event mode may beat horizon when almost all movers cross frequently:
calculating a conservative horizon is itself work. The 4-byte slot
array plus sparse dirty-slot journal replace repeated global key
validation; dense movement still incurs normal merge/publication.
No claim that this removes the dominant fanout or wire bandwidth cost.
Integer Lean lemmas specify directional bound and journal completeness;
actual hook coverage, native float refinement and runtime testing remain
separate obligations. Native differential tests and Lean verification
were not executable in the editing environment.


## Phase 5: fixed-point local visibility membership

TIDE_VIEW_REUSE=off (control) or stationary. The threshold baseline
is unchanged. This is independent of spatial-event and temporal-mask
modes; it targets repeated membership, departures and run construction,
not only geometry.

The complete ordered (stable ID, exact x bits, exact y bits) sequence
of each occupied phase/cell is compared against the previous snapshot.
Changes invalidate all neighborhoods in a conservative 7x7 region of
100-unit coarse cells. The 155-unit radius, padded 25-unit cell bounds
and all four phases are covered. A distant move, offset shift, seq,
layer or role change does not invalidate local geometry. More than 128
distinct changed coarse cells trigger cheap global invalidation instead
of a large union-paint operation. Revision checks are exact counters,
not probabilistic hashes.

After four quiet snapshots, eligible dense tile viewers warm all four
due phases using the normal membership implementation. For fixed
geometry, a due refresh is K' = E union (K intersect O), where E is
entry and O is retention. This is idempotent; near is a subset of E,
so subsequent near ticks cannot introduce a new member. Once warmed,
a cached due-phase plan can skip the whole geometry scan, membership
updates, scratch clearing, set difference and swap. Still emit ALL
current STATE rows and a freshly encoded TICK_END; previously queued
INFO/gameplay events remain untouched. Local coordinate/identity
changes, missing snapshots, viewer identity/position changes or loss of
tile eligibility reset warm-up. Only dense membership without sparse
known IDs is supported; other modes retain the exact original path.
Shared/grouped geometry must be off, as in the threshold profile.

Plans retain row-relative segments and cache current absolute offsets.
If the layout epoch changes elsewhere, rebase through a shared direct
cell-start directory and merge runs in the original order. The directory
uses 2.56 MB, writes only occupied cell starts on layout changes, and
validates the current key before use. A segment never
crosses a phase row; intervening local cells are part of the same
unchanged neighborhood. No cached payload or client state. Up to 128
segments per due phase, four phases per eligible ID below 65,536,
16 bytes per segment (8 KiB max raw segments per cached viewer).
An overflowed phase falls back for the entire current revision.
Allocated vectors are retained across invalidation to avoid repeated
allocation churn. Large/mixed crowds may exceed the cap; no
performance claim for this case. Geometry comparison costs an extra
linear pass plus shared 100x100 revision arrays. Compare memory and
hotspot-transition p99 as well as steady-state p99.

    python3 tools/bench.py --mode hold --count 16000 --secs 300 --profiles threshold --setting TIDE_VIEW_REUSE=stationary

Native differential tests cover local churn, distant row shifts, phase
rotation, both STATE orders, and changing wire flags/seq. The added
Lean lemmas express the membership fixed point and relative offset
property; native refinement and compilation/proof execution remain
unverified in the editing environment.


## Phase 6: immutable wire rows and persistent shared packet bodies

Two independent A/B settings (threshold defaults unchanged):

- TIDE_WIRE_REUSE=on: on an exact incremental/reuse structural
  publication, compare authoritative bit-exact x/y and encoded flags
  against the existing snapshot. IDs/order are guaranteed by structural
  reuse. Encode and patch changed rows only, and keep the exact same
  immutable Arc on a fully unchanged snapshot. If a changed snapshot
  is still owned by queued senders, copy the old rows once into a
  recycled allocation before patching; never mutate queued bytes.
  No per-player duplicate encoding cache. Existing info checks remain.
  Structural changes, parallel snapshot publication or more than
  max(128, N/4) changed rows use the original full encoder. TICK_END, tick headers and delivery cadence are live.
- TIDE_TX_SHARED_REUSE=repeat: after successful shared STATE preparation,
  retain the most recent exact ordered run list (up to 128 runs) and
  complete shared plan. Repeated identical views in the same snapshot
  avoid rebuilding block keys, redoing admission and looking up all
  frame blocks. Different run order, snapshot or count invalidates the
  repeat path. Works with shared_state copy/scatter; ordinary packet
  paths remain unchanged.
- TIDE_TX_SHARED_REUSE=persistent: includes repeat and retains the
  worker-local bounded block/plan banks across ticks. The existing
  exact span key is not sufficient by itself: compare cached record
  payload bytes against current snapshot rows once per resident key
  per publication. If equal, reuse the old Arc; if not, rebuild that
  frame under the existing bounded admission budget. Plans are reused
  only when every currently validated block is the identical Arc.
  Fresh DATA plus STATE headers are emitted together; skip the old
  cached STATE header, keeping the same iovec count and GSO padding.
  The contiguous-copy fallback also writes fresh STATE headers.
  No cached session ID, ACK, tick, reliable frontier or TICK_END.
  All queued older plans stay immutable.

The persistent bank retains at most the original 1,024 direct-map
entries and 128 complete plans per worker, plus one repeated plan.
Each complete plan references at most MAX_SEGS blocks. Retention can
increase resident memory (worst-case distinct blocks held by plans
plus bank), and exact payload comparisons still consume bandwidth
once per observed block per tick. It is not a wire-traffic reduction.
Fragmented/over-budget/reliable paths retain original fallbacks.

    python3 tools/bench.py --mode hold --count 16000 --secs 300 --profiles threshold --setting TIDE_WIRE_REUSE=on
    python3 tools/bench.py --mode hold --count 16000 --secs 300 --profiles threshold --setting TIDE_TX_SHARED_REUSE=repeat
    python3 tools/bench.py --mode hold --count 16000 --secs 300 --profiles threshold --setting TIDE_TX_SHARED_REUSE=persistent

Compare tick and fanout p99, memory, TX drops, GSO byte parity and
hotspot transitions. The new tests exercise immutable snapshot
ownership, changed wire fields, row churn, exact repeated streams,
changed packet payloads and fresh headers across ticks. Added Lean
lemmas describe deterministic encoding, sparse patch completeness and
new-header concatenation with unchanged payload. No native compiler,
Lean proof execution or benchmark run was available during editing.


## Phase 7: predictive reliable-queue and handshake maintenance

The existing threshold profile already uses TIDE_RX_IDLE_INDEX=on,
TIDE_RX_LAZY_LIMITS=on and TIDE_TX_RESEND_HINT=on. Do not replace their
working idle deadlines, receive rate epochs or resend-prefix bound
with additional per-player timers.

TIDE_TX_QUIET=off (control), empty, or deadline:

- One 16-byte owner-local certificate in each View. Only split-reliable
  RX is eligible: it never reads/mutates the send-owned SessState.
  View is exclusively owned throughout fanout, one invocation per
  live session per tick; slot replacement resets View and certificate.
  The locked path records the reliable next sequence after publishing
  the frontier. Empty queue + no new event/broadcast/reliable bytes
  + consecutive tick implies no ACK removal or resend work at all.
  Do not lock SessState, read peer_ack, scan the queue, or republish
  an unchanged reliable frontier. Read the current recv_next for
  every header and use the original packet paths.
- Deadline additionally permits a nonempty queue if the existing
  resend hint certifies the entire prefix and the observed cumulative
  ACK is identical to the already applied ACK. Decrement the remaining
  bound only for consecutive ticks. At a reached deadline, a new
  reliable message, a changed ACK, or a tick gap, invalidate and use
  the locked reference. This does not postpone ACK cleanup when an
  ACK advances, retransmission, or new event transmission.
- No new concurrent mutable access, unsafe code, payload caching or
  per-session atomic. In split mode the world/fanout is the only
  SessState writer; the feature depends on that ownership contract.
  Non-split mode always uses the existing mutex path. Deadline mode
  also needs the existing resend hint to certify nonempty queues.
  A quiet hit leaves the old hint conservative; wrap sentinel handling
  restores the reference at the next nonempty check.
- The wire header, state count, current snapshot and TICK_END remain
  live. Scatter, shared, owned and reliable packet paths preserve
  ordering. The owned allocation-size hint can omit the non-due
  reliable bytes; this is capacity only, never a packet length limit.

TIDE_PENDING_EXPIRY=scan (control) or indexed:
one ordered opening timestamp per pending connection, removed on HELLO,
close or replacement. At the existing 20-tick sweep, expire only the
prefix opened at least 100 ticks ago. No stale timers accumulate. Expired independent peers are marked in
opening-time/connection-ID order rather than hash iteration order.
The index falls back to wrapping age comparison when the world tick
wraps. Since normal UDP handshakes are short, this is likely a smaller
gain than reliable quiet bypass; no new expiry cadence is introduced.

    python3 tools/bench.py --mode hold --count 16000 --secs 300 --profiles threshold --setting TIDE_TX_QUIET=empty
    python3 tools/bench.py --mode hold --count 16000 --secs 300 --profiles threshold --setting TIDE_TX_QUIET=deadline
    python3 tools/bench.py --mode hold --count 16000 --secs 300 --profiles threshold --setting TIDE_PENDING_EXPIRY=indexed

Check fanout p99 during stationary crowds and ACK/loss/churn-heavy
intervals. Queue lock removal is not transmission removal. The
original defaults and threshold settings remain unchanged. Added
native differential models for ACK changes, actual emitted reliable
bytes, resend boundaries, loss, missing ticks, wrap and handshake
replacement/expiry, plus conditional integer/list Lean lemmas.
Native compilation, proof checking and benchmark results remain
unverified in the editing environment.


## Phase 8: native arithmetic refinement audit

A missing premise in the earlier integer proofs was the six-unit
per-axis bound on actual rounded movement. Keep the original game
movement exactly; explicitly require abs(dx), abs(dy) <= 9/8 before
issuing either movement certificate. 9/8 is exactly representable in
binary32; 5*(9/8)=5.625, leaving 0.375 units of margin. An out-of-range
direction invalidates an existing clearance certificate at MOVE
ingress. A direction-independent collision clearance survives ordinary
turns. Directional spatial horizons invalidate on every turn. Near the
boundary or outside the certified domain, use the exact original path.
No additional release-mode per-step direction validation on an active
clearance countdown; lifecycle hook completeness is still required.

The AxisTable validates the actual rounded-division boundary and its
previous float for every internal cell, monotone order, and the one-unit
padding assumption. The existing immutable terrain clearance checker
still validates all forbidden sources and neighboring labels. The new
Lean NativeBounds file states the conditional nearest-rounding midpoint
order, separate multiply/add error bounds, clamp/slide and directional
invariants, accumulated displacement, and rounded distance monotonicity.

An independent C checker was executed in the editing environment:
sampled PASS (4,590,042 coordinate checks) and exhaustive PASS
(1,176,269,681 coordinate checks, including repeated boundary probes;
399 internal thresholds). This is evidence about the local C execution,
not proof checking of Lean or execution of the actual Rust server. The
Rust sampled, exhaustive (ignored by default), and exceptional-direction
tests are included for the target machine.

    sh tools/verify-native.sh --exhaustive
    sh tools/verify-core.sh
    cargo test --release -p tide-server
    cargo test --release -p tide-server native_binary32_exhaustive -- --ignored

Audit obligations still open: Lean kernel execution; Rust compilation
and direct arithmetic parity; all optimization combinations including
loss/churn; catalog completeness and full native compiler/IEEE
refinement; official valid hold and p99 results. Do not claim complete
formal verification from the conditional lemmas or independent C run.
The threshold profile and all A/B defaults remain unchanged.
