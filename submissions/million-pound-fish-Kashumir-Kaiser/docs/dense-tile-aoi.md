# Dense visibility tile join — phase 1 candidate

Target: official AWS c6in.2xlarge, 8 vCPU, 16 GB, 20 Hz. Official baseline commit 01488bf, seed 739538577: 9,000-player five-minute pass (p95 27 ms, p99 57 ms); 10,000-player hold failed p99 978 ms. Maintain exact 50-unit every-tick and 150/155-unit phased entry/retention semantics. Never change gameplay, cadence, visibility radius or bot treatment.

## A/B controls

- `TIDE_TILE_AOI=0`: unchanged streaming reference (default).
- `TIDE_TILE_AOI=4`, `8`, `16`: density-adaptive tile join. Start with 8.
- Keep `TIDE_SHARED_AOI=0 TIDE_GROUP_AOI=0 TIDE_CELL_BOUNDS=off` for isolated comparisons.
- Compare `TIDE_AOI_BATCH=0` versus 64 and `TIDE_AOI=avx2` versus avx512 if supported by the actual machine. Do not assume AVX-512 wins.
- Keep identical worker/sender/socket configuration, seed, game terrain, bot binary and fresh-server hold on both sides. Do not promote by ramp alone.

The candidate builds occupied phase/cell subject extents and per-cell viewer extents once per tick. A direct indexed viewer-plan directory avoids hashing in the hot viewer scan. Union coordinate windows are conservative; AABB-to-AABB bounds classify tile pairs as rejected, accepted, retention-shell, or mixed. Fully classified tiles do not load subject coordinates during per-view fanout. Only mixed tiles use the existing exact f32 SIMD kernel. Accepted dense tiles compress stable IDs into membership words in first-touch order; steady-state all-known tiles use bulk word updates and one STATE run, while newly visible IDs, sparse IDs, self tiles, inefficient word summaries and non-dense layouts use the original membership machinery. A shell with no known IDs is skipped. The sparse viewer path and overflow path remain unchanged. Fixed caps: 16,384 plans and 1,048,576 tile pairs.

## Validation

From repository root:

```sh
entry=submissions/million-pound-fish-Kashumir-Kaiser
cargo test --release --locked --manifest-path "$entry/Cargo.toml" -p tide-server tile_
cargo build --release --locked --manifest-path "$entry/Cargo.toml" -p tide-server
```

Run matched conformance, ramp, and 300-second holds at 9k, 10k, 12k, 16k and 20k when the preceding level passes. Compare fanout and grid p99 as well as tick arrival p99, input latency, visibility, missed ticks, and actual bytes/player/s. Log actual CPU model, SMT sibling mapping and network/sender saturation. The new preparation cost belongs in the grid/tick budget; a faster viewer scan alone is not success.

No native compile or official benchmark has been run for this candidate here. Keep the default reference until a matched hold proves the candidate. Symmetric pair evaluation, shared output packet plans and further persistent CPU work remain separate phases.


## Partial dense membership A/B

TIDE_TILE_BULK=steady retains the first tile candidate; partial enables bounded minority enumeration. Full tiles with at most min(64, tile_length/4) fresh IDs update membership by word and enumerate just the new INFO records. Partially retained shells enumerate the smaller of accepted and rejected IDs, sorting only that minority to produce ordered STATE runs. Membership words are published in first-accepted-row order to retain exact LEAVE ordering. Dense stable-ID-to-snapshot-row mapping is refreshed once per eligible tick. Own tiles, sparse IDs/layouts and larger minority sets retain the original path. The scratch row vector is reused from departure processing; no extra per-tile heap allocation is introduced.

Compare TIDE_TILE_AOI=8 TIDE_TILE_BULK=steady against partial on the same fresh server configurations. Also retain TIDE_TILE_AOI=0 as the streaming control. The minority thresholds are experimental, not measured optima. Run the tile_ differential tests; no benchmark result is claimed.


## Reciprocal SIMD geometry A/B

TIDE_TILE_SYMMETRIC=off (default) or on. Only distinct reciprocal mixed phase/cell tiles of at least eight rows each and equal radii are eligible. Evaluate the rectangular matrix once with the dispatched wide SIMD kernel, then SWAR-transpose exact entry/outer bitplanes for the reverse view. Individual membership, INFO, LEAVE, and self-exclusion remain independent. Different-radius pairs retain the streaming path. Bounds: 524,288 pair evaluations and 4 MiB of packed mask words per tick, plus up to 16 MiB for pair references at the existing plan cap. Preparation is serial in this candidate: reduced arithmetic does not prove lower end-to-end latency.

Run isolated tests at TIDE_TILE_AOI=8: steady/off, partial/off, steady/on, partial/on. Include TIDE_TILE_AOI=0 as streaming control. Keep official machine, seeds, worker/sender configs, bot binary and hold duration identical. Run tile_ differential tests, including transpose and crossing-word masks. Promote only a matched conformance and five-minute hold winner.
