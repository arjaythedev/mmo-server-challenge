# Phase 2 — shared framed STATE bodies

Official target: AWS c6in.2xlarge, 8 vCPU / 16 GB, 20 Hz. The 9,000-player official five-minute hold passed; 10,000 failed p99. Preserve exact STATE frame order, 50/150/155-unit rules, reliable retransmission, client ACK frontier, per-view TICK_END, UDP segmentation and existing fallback behavior.

## Implementation

The grid already encodes each 13-byte STATE record once per tick. Existing queued scatter shares that raw snapshot but reconstructs frame headers and splits ordered runs for each client. This candidate adds a producer-local, two-hit cache of complete framed STATE bodies (STATE header, ordered records, zero padding), keyed by canonical exact snapshot-row spans at reference packet boundaries. It shares individual frames even when the entire viewer's visibility differs. Exact key comparison prevents hash-collision aliasing. Repeated complete body plans share one immutable Arc, without retaining the original grid allocation. Per-client DATA headers and TICK_END remain separate. Queued plans own their bytes across tick rebuilds. Existing compact plan recycling also works on synchronous sends.

Two backends:
- off: old packer / raw-record scatter, unchanged default.
- copy: cached frames copied as single contiguous spans into recycled GSO buffers. Cold frames are copied straight from the grid; no extra materialization on cache miss.
- scatter: if every frame is resident, share the whole body plan and emit DATA headers, shared frame slices, and TICK_END via sendmmsg. Partial hits use the copy path. Kernel scatter rejection uses the existing contiguous materialization fallback.

Only quiet reliable lanes, at least 256 records, at most 40 datagrams, ordinary TICK_END, and no more than 24 canonical spans in any frame qualify. Total run count can exceed the old scatter limit of 32. At least half the frames must be resident. First sighting stores metadata only. On the second exact sighting, encode one shared body. Cache budget per active producer: 1,024 direct-map block slots, 128 complete-plan slots, at most 2,048 new frame blocks and 256 new complete plans per tick. The producer's cache clears at the tick flush; asynchronous queues retain only immutable Arc owners. These are experimental limits, not protocol limits. Collisions or budget exhaustion fall back without dropping or changing any record.

## Isolated A/B

Use the same server build, seed, terrain, workers, IO threads and sender count. Compare:
- default (TIDE_TX_SHARED_STATE=off)
- tx-shared-state-copy
- tx-shared-state-scatter
- tx-shared-state-scatter-pool (compare pooling separately)

The profiles are registered in tools/bench.py; Phase 1 tile profiles are also now registered. First compare with TIDE_TILE_AOI=0, then combine winning variants. For cache locality separately compare TIDE_FANOUT=affine-balanced to the control. Keep the raw queued-scatter comparison distinct from the framed cache. Conformance and five-minute hold are mandatory; record both wall-clock fan-out and sender/kernel service. The frame cache cannot reduce required protocol bytes or physical network bandwidth, and exact sharing rate depends on crowd density and ordering.

Correctness tests:
cargo test --release --locked --manifest-path submissions/million-pound-fish-Kashumir-Kaiser/Cargo.toml -p tide-server shared_state_

Tests compare contiguous and scatter bytes to the original Packer, >32 total runs, separate tail packets, partial frame matches, cache invalidation, and exact rejection of excessive fragmentation. Native compile and official benchmark not run for this candidate here.


## Align common prefixes without changing visibility

TIDE_TILE_STATE_ORDER=reference (default) or common-first. The tile plan precomputes the ordered runs of every provably full tile except the viewer's own spatial cell (all phases excluded). This prefix is identical for every viewer in that plan, regardless of identity or previous membership. Copy the shared run list once and suppress its per-view run construction; process membership and reliable INFO/LEAVE in original order. Append uncertain, retention-shell and own-cell STATE records afterward. The output record order changes intentionally, but every record, cadence, INFO-before-first-STATE requirement, departure timing, TICK_END and packet count are preserved. CORE.md does not require sorting of STATE records. Exact/group/sparse paths retain their original order.

This avoids a one-record self hole or mixed boundary changing all subsequent packet boundaries. If C records are provably common, floor(C/105) complete STATE frames have identical keys across viewers. The exact-framed cache may now reuse those blocks even when every client's suffix is unique. Remaining partial-hit views use the contiguous backend. Extra common run storage is bounded by the tile-pair plan cap; no new per-view scratch allocation. Test common-first independently from the frame cache, and compare tile-common-copy and tile-common-scatter against the matching tile-aoi control. Validate state sets and byte-identical reliable events across movement and all phases, not byte-identical STATE ordering. The common-first flag is intentionally off until the official hold and conformance verify it.
