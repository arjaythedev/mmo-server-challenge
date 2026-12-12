# Formal rule prototype

Lean 4 models fixed integer constants, Boolean visibility selection, the
four-tick phase schedule, and frame capacity. It emits a self-contained C
header with scalar and explicit AVX2/AVX-512 intrinsics. The checked-in
header is the expected output of the emitter; run the verification script
to confirm byte-for-byte reproduction.

With elan (Lean version pinned in lean-toolchain), Python 3 and a C compiler:
from the submission root, run `sh tools/verify-core.sh`.

This is a development-only experiment. The production Rust server uses its
own native SIMD dispatch; it does not link this header or require Lean.
The Lean proofs do not establish f32 equivalence, correctness of the C
emitter/compiler, or correctness of the complete server. C tests compare
supported SIMD kernels to scalar results; Rust conformance remains required.

The rectangle acceptance/rejection lemmas establish the squared-distance
inequalities given valid nonnegative component bounds. They do not prove the
Rust f32 cell assignment or IEEE-754 monotonicity assumptions; the native
boundary and end-to-end visibility differential tests cover those separately.

## Static capability and sleeping proofs

`InteractionSleep.lean` models closed-cell overlap, distance-label path
bounds, conservative wake times and deterministic fixed points. The build
script generates the 16-bit capability map and capped eight-neighbor distance
fields directly from the same JSON catalogs as gameplay. It checks the
zero-source and neighbor-label certificate before writing the artifacts.
Lean is not invoked during server execution or required to build the server.
The proofs are integer abstractions; they do not formally refine the native
f32 code or prove the completeness of all gameplay catalogs. Native boundary
checks and differential tests remain necessary. Run the same verify script.


## Native arithmetic boundary audit

NativeBounds.lean states conditional midpoint order, a two-rounding
movement envelope with an explicit direction gate, clamp/slide
preservation, accumulated displacement, padded cell intervals and
monotone rounded rectangle bounds. It is deliberately not an IEEE-754
semantics library, compiler proof, or complete Rust refinement. The
integer unit represents exact dyadic coordinates; the model requires
rounding and monotonicity hypotheses at the native interface.

The startup AxisTable validates every actual binary32 cell threshold
against its predecessor and a padded nominal interval. The certified
movement code issues horizons only for finite directions with each
component in [-9/8,9/8] and in-world coordinates. The MOVE hook clears
a collision horizon on an out-of-envelope turn. The authoritative
direction and reference movement are never altered by this gate.
Spatial horizons are also refused outside that envelope.

Run without Lean or Rust:

    sh tools/verify-native.sh
    sh tools/verify-native.sh --exhaustive

The latter checks every nonnegative binary32 bit pattern from zero to
10000 inclusive, the threshold locator, padded cell intervals and both
extreme certified movement components; it additionally tests all 81
padded table extrema. It uses an independent C implementation, assumes
round-to-nearest and non-contracted operations, and asserts the native
float environment. It does not enumerate all pairs of float operands
or prove Rust/LLVM, SIMD, or normalization correctness.

The Rust counterparts are included in the test suite. Run the expensive
direct Rust audit separately:

    cargo test --release -p tide-server native_binary32_exhaustive -- --ignored

The default verify-core.sh includes the sampled C audit and all three
Lean theorem files; passing --exhaustive selects the exhaustive coordinate
C audit.

## Optimization-branch visibility research

The `optimization` branch contains bounded A/B candidates for dense
hotspot visibility; these changes are **not** a complete proof of Rust/IEEE
equivalence, and neither Cargo/Lean verification nor organizer benchmarking
is implied by checking in the source.

The runtime can compare the representative-cache work without editing the
launcher or the default competition settings:

- `TIDE_TILE_REPRESENTATIVES=off|exact|grouped|both` (default `both`).
  Exact plans require identical **f32 bit-pattern** viewer coordinates.
  Grouped plans share only conservative full/shell/outside predicates;
  uncertain lanes use the native exact kernel.
- `TIDE_TILE_SUBGROUP=off|auto` (default `auto`).
  This partitions eligible **uncovered** viewers within one tile into
  disjoint quadrants when their combined modeled cost can beat both
  whole-cell reuse and independent exact evaluation. Lower-bound pruning,
  resident plan/offset/block limits, and preparation caps bound the search.
- Both caches retain independent viewer identity, INFO/LEAVE processing,
  reliable history, phase scheduling, and own-player exclusions. The
  snapshot is immutable during fanout, and all caches are discarded or
  refreshed at the next publication. Group preparation and resident
  memory use explicit upper bounds.

For the separate common-STATE prefix experiment,
`TIDE_TILE_STATE_ORDER=common-first` is required. The prefix contains
only immutable current-tick STATE bytes; the recipient still owns its
reliable frames and DATA/TICK_END headers.

The branch also includes regression source cases for native collision
boundary transitions, AOI grouped/quarter predicates, and owned UDP
packing across reliable-prefix and datagram boundaries. They must be
run and reviewed locally by the branch owner. No reported throughput,
p99, or organizer score is implied by these source-level changes.

## Publication-wide temporal certificate

The survey backend packs aligned surviving identities once per publication, reads the old viewer from the aligned coordinates, and hoists the measured near-only guard across every viewer of an age when shift <= 24. Larger shifts keep the existing per-viewer fallback. `history_trace_refines` models membership induction, and `shared_survey_guard` justifies hoisting the existing guard. Native f32/identity and byte-level refinement remain separate obligations. Existing presets are unchanged.

## Additional refinement and bounded runtime shortcuts

The research branch now has the following additional theorem sources
and reference tests. These are intended for local verification; a commit
does not establish a successful Lean kernel check or a passing Rust test.

- `InteractionSleep.lean`: inductive journal completeness, uniqueness
  of changed-slot membership, epoch rejection, exact retained-first
  sparse span merge, and lexicographic key/identity order.
  `view.rs` uses upper-bound searches and bulk copies for sparse mover
  sets (at most 128 movers and at least 32 retained rows per mover);
  the original linear merge handles dense changes.
- `Fanout.lean`: bit-vector (32-bit) resend age wrap and signed AVX2
  comparison equivalence; minimum-deadline soundness under ACK prefix
  removal; due suffix equivalence and monotonic, clamped cumulative ACKs.
  These are word-level and abstract queue proofs, not a proof of native
  atomics or a new protocol for wrapping reliable sequence numbers.
- `NativeBounds.lean`: finite binary32 dyadic magnitude decoding,
  normalization of a 24-bit significand, representable signed coarse
  grid witnesses, nearest-rounding monotonicity and error bounds,
  and a six-unit movement envelope derived from those bounds. The
  nearest-rounding interface remains a premise about native arithmetic.
  This does not formally verify LLVM, arbitrary floating point flags,
  normalization, or the complete Rust/SIMD implementation.
- `movement.rs` / `game/spatial_index.rs`: when a horizon is absent,
  exact validated rounded-division thresholds can certify that the
  current coordinate remains in its cached cell, without two new
  coordinate divisions. Failed checks use the original cell function.
- `check_native.c`: independent finite-format decoding and sampled
  movement rounding and temporal AOI pair checks, in addition to the
  existing coordinate pass. The extra pair audit is bounded even in
  exhaustive-coordinate mode; it is not exhaustive over operand pairs.
- `udp/scatter.rs`: reliable prefix scatter reuses the immutable
  queued STATE snapshot, with exact reference fallback for oversized
  or fragmented snapshots. The authoritative reliable prefix is still
  copied. The current admission requires the existing queued-scatter
  snapshot path, and avoids recipient-side STATE copies, not kernel
  copying or network bytes. `udp.rs` shares one quiet scan across the
  scatter candidates and retains a conservative resend deadline.

All operating presets, launchers, and deployment settings remain
unchanged. The local owner should run the ordinary and competition-feature
Cargo suites and `sh tools/verify-core.sh` before benchmarking.
