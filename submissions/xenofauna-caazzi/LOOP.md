# Xenofauna loop operating manual

This is the operating manual for the local performance loop in
`submissions/xenofauna-caazzi/`. It is development tooling only: build, run,
CI, and the browser client do not use it. The challenge rules in
`docs/CORE.md` and `AGENTS.md` still override this file.

## 1. Purpose and two-layer model

The loop exists to raise the official 5-minute hold before the 2026-12-26
deadline. It has two layers:

- **Local proxy (inner verifier)**: many runs per day on this host using
  deterministic gates and paired A/B runs. Local results are evidence for
  gates, never an official score.
- **Official GitHub benchmark (scarce oracle)**: at most one request per day,
  human-gated end to end. Each official run uses fresh AWS boxes and a random
  seed, so it is a sample, not a repeatable measurement.

Banked official state from `PROGRESS.md` (2026-12-19):

- Best official score: **10,000 players** on `f407340` (run `49804678844`),
  matched on `73f05a9` (run `50335031045`, ramp best 11,000; the 11,000 hold
  failed tick p95/p99 328/540 ms during send/fanout bursts, and the 10,000
  hold passed p95/p99 25/34 ms at 31,295 bytes/player/s).
- Latest official score: **10,000 players** on `73f05a9` (run `50335031045`).
  Candidate D (`8b66f66`) was rejected locally by its promotion gate
  (send-path ratio 1.0126, 2/5 pairs). Candidate D2 (`8e02104`) was rejected
  by its promotion gate (`ab.sendpath11k.ratio` 1.0645, 2/5 pairs; 12k p99
  guards 143/163 ms). Spawn spread (`4a20751`) passed its full gate
  `2026-12-19-cand-spawn-wide-4a20751` on a quiet host after a load-generator
  VOID and host CPU contention invalidated earlier attempts (ledger
  correction), and is promoted locally. UDP GSO (`04fb3ea`, on top of spawn)
  passed screen, full, and promotion gates as `2026-12-20-cand-gso-04fb3ea`
  and is promoted locally as the next official candidate.
- Active target: push the hold above 10,500 players, then climb toward the
  public top-5 bar (about 19,000 at the 2026-12-16 snapshot).

Never describe a local gate or local hold as an official score. Only an
`official_result` parsed from the workflow comment is a score.

## 2. Files and tooling

| Path | Role |
|---|---|
| `scripts/loop/gate.py` | Deterministic local gate runner and ledger writer |
| `scripts/loop/telemetry.py` | Decode and summarize compact telemetry logs |
| `scripts/loop/official.py` | Parse official result comments and record them |
| `scripts/loop/headlock.py` | Read-only pre-benchmark SHA and CI readiness checks |
| `scripts/loop/common.py` | Canonical JSON, SHA helpers, append-only ledger I/O |
| `scripts/bench.sh` | Local server plus official bot benchmark harness |
| `LOOP_LEDGER.jsonl` | Append-only JSONL ledger (sealed preregs, results, day state) |
| `bench-results/loop/<id>/` | Raw logs and artifacts, gitignored |
| `PROGRESS.md` | Human evidence log (measured numbers, commands, diagnosis) |

### `scripts/loop/gate.py`

```text
python3 scripts/loop/gate.py --base <sha> --candidate <sha> --id <id> \
    --profile {baseline,screen,full,promotion} --prereg <file.json> [more flags]
```

Use the script's `--help` for the full flag list. Profiles:

- `baseline`: record a baseline experiment and its measurements without an
  accept/reject decision against a candidate.
- `screen`: fast prereg screen (about 2-4 minutes): preflight, scope and frozen
  checks, `make check`, `build.sh`, only the percentile telemetry modes named
  in the prereg (`pct.off.*` and/or `pct.obs.*`), paired A/B benchmarks, and
  the prereg accept/guard conditions. It skips conformance and the 1k hold, so
  it is only a reject filter: a screen accept still needs a `full` gate.
- `full`: the full local gate set for a candidate against the base and apply
  the preregistered accept and guard rules.
- `promotion`: the full gate set plus held-out-seed conformance, used only for
  a candidate proposed for an official run. With `--reuse-full <verdict.json
  or run dir>`, an accepted `full` verdict for the same id, base SHA, candidate
  SHA, and prereg SHA is validated and reused; promotion then reruns only
  `make check`, `build.sh`, held-out conformance, and the prereg conditions.
  Without `--reuse-full`, promotion runs every stage.

Exit codes: `0` baseline recorded or candidate accepted, `1` candidate
rejected, `2` invalid run (bad prereg, missing artifact, host noisy, broken
setup, or a load-generator VOID). An invalid run is neither accepted nor
rejected; fix the cause and rerun, or record the miss. VOID output from the
official bot (`load generator overloaded`, `the load generator itself fell
behind`) marks conformance or hold invalid instead of rejected.

### `scripts/loop/telemetry.py`

```bash
python3 scripts/loop/telemetry.py summary <paths> [--json OUT] [--pretty]
```

Each path may be a log file or a directory of `*.log` files. Output is a
deterministic JSON summary with record counts, malformed lines, sequence gaps,
window totals/maxima, phase percentiles, slow ticks, anomalies, anchors, and
hotspot jump aggregates. Metric keys in a prereg can reference summary paths as
`telemetry.<dotted.path>`.

### `scripts/loop/official.py`

```bash
python3 scripts/loop/official.py parse --comment-file result-comment.md
python3 scripts/loop/official.py record --experiment <id> \
    --comment-file result-comment.md [--ledger PATH] [--json]
```

`parse` decodes the workflow result comment to JSON. `record` appends an
`official_result` ledger event keyed by experiment id and compares the result
with that experiment's sealed `official_prediction`. It never calls GitHub.

### `scripts/loop/headlock.py`

```bash
python3 scripts/loop/headlock.py --worktree <path> --repo <owner/repo> \
    --pr <N> [--remote fork] [--branch xenofauna] [--expected-sha <40-char sha>]
```

Read-only readiness check for the benchmark head lock in `AGENTS.md` section
8. It uses local git plus anonymous public GitHub REST GET requests; it never
runs `gh`, never sends a token, and never writes, pushes, labels, or comments.
Exit codes: `0` ready, `1` at least one check failed, `2` blocked by an
API/network error or pending merge state.

### `scripts/bench.sh`

The extended flags are `--bot-seed S` (pin the bot seed for comparisons),
`--heartbeat INTERVAL` (override the default heartbeat, or `off`), and
`--skip-build` (reuse `bin/xenofauna` instead of rebuilding). Existing flags
`--count`, `--secs`, `--threads`, `--port`, `--metrics`, `--seed`, and
`--no-telemetry` still apply. `gate.py` uses this harness for the conformance
and hold evidence.

### Automation model

Use native OpenCode automations, subagents, and git worktrees. No external
orchestrator is adopted: research found no proven general loop tool. Borrow
only the proven patterns: explicit terminal states, a breaker (stop after
repeated rejects or invalid runs), and sealed predictions. The loop never
holds credentials and never pushes, edits the PR, or labels anything itself.

## 3. Preregistration and acceptance

Write the prereg JSON before measuring. `gate.py` seals its canonical JSON
SHA-256 in the ledger; changing the prereg after measurement invalidates the
experiment. Thresholds are locked before measurement.

Compact example:

```json
{
  "id": "2026-12-18-telemetry-hotpath",
  "hypothesis": "Remove global schedMu and time.Now from hot-path observers to cut burst CPU and tick p99 with identical wire output.",
  "base_sha": "e4db7ba",
  "candidate_sha": null,
  "benchmarks": [
    {"label": "pct-off", "regex": "^pct-off-", "env": {"GOMAXPROCS": "2", "XF_OBS": "0"}},
    {"label": "pct-obs", "regex": "^pct-obs-", "env": {"GOMAXPROCS": "2", "XF_OBS": "1"}},
    {"label": "ab-tick8k", "regex": "^ab-tick8k-", "env": {"GOMAXPROCS": "2"}}
  ],
  "accept": [
    {"metric": "ab.tick8k.ratio", "op": "<=", "value": 0.97},
    {"metric": "ab.tick8k.favoring_pairs", "op": ">=", "value": 4},
    {"metric": "pct.obs.12000.allocs_per_tick", "op": "==", "value": 0}
  ],
  "guards": [
    {"metric": "pct.off.12000.p99_us", "op": "<=", "value": 55000}
  ],
  "official_prediction": {
    "expected_hold": 10000,
    "ramp_best": 11000
  },
  "notes": "Structural invariant: wire hash and frame bytes identical; no frozen-path diff."
}
```

Schema fields: `id`, `hypothesis`, optional `base_sha` and `candidate_sha`,
`benchmarks` (each `label`, `regex`, `env`), `accept`, `guards`,
`official_prediction`, and `notes`. Metric keys include
`pct.off.12000.p99_us`, `pct.obs.12000.p99_us`,
`pct.obs.12000.allocs_per_tick`, `ab.tick8k.ratio`,
`ab.tick8k.favoring_pairs`, and `telemetry.<dotted summary path>`. Guard
thresholds are prereg-locked ceilings derived from the baseline (default
no more than 2% regression, ratio <= 1.02).

Default performance rule: paired A/B at 5 pairs, target at least 3% median
improvement (ratio <= 0.97) with at least 4 of 5 pairs favoring the candidate,
or a documented structural invariant. Guards allow no more than 2% regression
(ratio <= 1.02). Hard invariants are never traded against a speed result.

Hard gates from the active plan and `AGENTS.md`:

1. Frozen paths unchanged: `CONTRACT.md`, `internal/proto`, `internal/sim`,
   `data/core.json`, `web/proto.js`, `web/proto.test.js`, plus the wire/visibility
   guard tests (`TestVisibilityExactScenario`, `TestStateChunksExactBytesAndOrder`).
   Only `submissions/xenofauna-caazzi/` changes in the PR.
2. `make check` exits 0, and `build.sh` succeeds.
3. 200-bot, 120 s conformance: 0 violations, 100% visibility, odds PASS.
   Promotion adds a held-out bot seed.
4. Quiet-host 1,000-bot, 120 s hold with telemetry: 20+ Hz, 0 missed ticks,
   0 drops, no resend/timeout/queue errors.
5. Percentile probe at 8k, 10.5k, 11k, and 12k with production telemetry off
   and on (`XF_OBS=0` and `XF_OBS=1`), requiring 0 allocs/tick.
6. Paired A/B against the base with identical wire hash and frame bytes.
7. Noise policy: one measurement lock per experiment; preflight load threshold
   0.5; host-noisy runs are marked invalid (exit 2), not rejected.

## 4. Ledger, state, and terminal states

`LOOP_LEDGER.jsonl` is append-only JSONL, written under an exclusive flock with
canonical JSON. Event types: `baseline`, `experiment`, `official_result`,
`day_state`, and `correction`. A `correction` record marks earlier experiment
records invalid (for example a run later found to be host-noisy) without
editing the append-only history; it names the invalidated timestamps, reasons,
and verdict backups. Experiment records carry the sealed prereg SHA. Raw logs live
under the gitignored `bench-results/loop/<id>/`; the ledger points at them.
`PROGRESS.md` remains the human evidence log with commands and measured
numbers.

Experiment statuses: `accepted`, `rejected`, `invalid`. Day states:
`promoted`, `no-op`, `blocked`, `stalled`, `exhausted`. Errors and exhausted
budgets are never success. Record misses and recalibrate one proxy assumption
at a time.

## 5. Daily workflow and budgets

1. **Orient**: read the latest official result, `PROGRESS.md`, and the ledger.
2. **Choose one bottleneck** backed by measured evidence. Do not bundle
   unrelated slices.
3. **Preregister**: write the prereg JSON and lock thresholds before measuring.
4. **Isolate**: create a candidate worktree; use a maker/checker split. The
   checker reviews the diff and gate evidence and never replaces the
   deterministic `gate.py` verifier.
5. **Measure**: serialize all performance runs (no concurrent heavy jobs).
   Budget 2 to 3 candidate experiments per day. Keep each diff small.
6. **Promote**: only a candidate that passes every hard gate and its prereg is
   eligible for an official run. Skip the official request if there is no
   measured margin.

Official run sequence (human approval required at each gate):

1. Get explicit user approval for push, PR edit, and benchmark request.
2. Push with approval; freeze the branch.
3. Wait for CI to be green on the exact 40-char SHA.
4. Run `headlock.py --expected-sha <sha>` and require exit 0.
5. Append the sealed prediction keyed to that SHA in the ledger.
6. A human posts the benchmark request comment naming the 7-char SHA.
7. Keep the branch frozen until the official run completes.
8. Download the result comment, run `official.py record --experiment <id>`,
   and update `PROGRESS.md`, `README.md`, and the PR body with measured numbers.
9. Compare the prediction with the actual result and recalibrate one proxy
   assumption at a time.

The loop never automates push, label, PR comments, or credentials.

Calendar: deadline 2026-12-26. No risky architecture rewrite after Dec 23.
Reserve Dec 24 and 25 for stability, documentation, and browser smoke. Stop
when the schedule or time budget is exhausted.

## 6. Current next candidates

- **Candidate A (promoted locally)**: `a8cc9f1` wired per-caller observer
  handles, `98a08da` moved the tick-independent histograms to per-handle
  mutexes and skipped disabled-path clock reads, and `691d917` stabilized the
  concurrent histogram test. Promotion gate
  `2026-12-17-cand-a-telemetry-691d917` accepted exit 0: paired
  `BenchmarkObserverContention` ratio 0.131 (5/5 pairs), 1k hold p50/p95/p99
  5/16/27 ms, 0 missed ticks, 0 drops, 100% visibility, 0 slow/resend/timeout/
  drop/error totals, both conformance seeds PASS, and 0 allocs/tick at
  8k/10.5k/11k/12k with telemetry off and on. Evidence is in `PROGRESS.md`.
  Not pushed or officially benchmarked.
- **Candidate B (promoted locally)**: `e2c8156` prep added
  `BenchmarkBuildSnapshot`; `8a6bd19` replaced full `cellStarts` clears and
  `cellCursors`/`farCursors` copies in `buildSnapshot` with reused touched
  lists and relative far cursors, plus a fresh-build equivalence test.
  Promotion gate `2026-12-17-cand-b-snapshot-8a6bd19` accepted exit 0: paired
  `BenchmarkBuildSnapshot/8k` ratio 0.8456 (-15.4%, 5/5 pairs), 0 allocs/op,
  1k hold p50/p95/p99 5/16/27 ms, 0 missed ticks, 0 drops, 100% visibility,
  both conformance seeds PASS, and 0 allocs/tick at 8k/10.5k/11k/12k with
  telemetry off and on. Evidence is in `PROGRESS.md`. Not pushed or officially
  benchmarked.
- **Spawn spread (promoted locally)**: base `8fb2f35`, candidate `4a20751`
  hashes deterministic spawns uniformly over the open world instead of the
  center spiral while keeping id 1 at the center and the spawn policy pure on
  `(seed, id)`. Prereg `2026-12-19-cand-spawn-wide-4a20751` measures
  `BenchmarkSpawnCohort` at 8k/11k, `BenchmarkCrowd/8k-bot` as a guard, and
  off/on 12k p99/allocation guards. Full gate accepted exit 0: conformance
  seed 42 PASS; 1k hold p50/p95/p99 5/9/19 ms, 0 missed ticks, 0 drops, 100%
  visibility, 0 slow ticks, 0 resends/timeouts/errors; paired
  `BenchmarkSpawnCohort` ratios 0.7062 at 8k and 0.7172 at 11k (5/5 pairs
  each); `BenchmarkCrowd/8k` guard ratio 1.0168 (1/5); 0 allocs/tick at
  8k/10.5k/11k/12k with telemetry off and on. The first attempt hit a
  load-generator VOID during the 1k hold (now classified invalid by the gate),
  the second hit host CPU contention during the 1k hold (invalidated by a
  ledger correction), and the third was an invalid preflight host load; all
  verdicts are backed up under `bench-results/loop/`. Evidence is in
  `PROGRESS.md`. Not pushed or officially benchmarked.
- **UDP GSO (promoted locally)**: base `f8f6d5e` (spawn tree plus test-only
  real-syscall loopback benchmark), candidate `04fb3ea` adds UDP GSO
  coalescing in `internal/net` with plain `sendmmsg` fallback and
  `XF_SEND_GSO=0`. Prereg `2026-12-20-cand-gso-04fb3ea` sealed
  `ab.gso.ratio <= 0.97`, `ab.gso.favoring_pairs >= 4`, and off/on 12k
  p99/allocation guards. Screen accepted ratio 0.7861 (5/5 pairs); full gate
  accepted ratio 0.8327 (5/5 pairs, base 10.94 ms / candidate 9.02 ms), 1k
  hold p50/p95/p99 5/12/24 ms, 0.00% missed ticks and drops, 100% visibility,
  0 slow ticks, 0 resends/timeouts/queue evictions/drops/errors/would_block,
  and 0 allocs/tick at 8k/10.5k/11k/12k with telemetry off and on. Promotion
  reused the full verdict and passed held-out conformance seed 1337 / bot seed
  20261217. GSO zero padding raised hold `bytes_out` from 479.7 MB (spawn
  full gate) to 531.2 MB (+10.7%) while logical datagram counts stayed
  similar; the hold bot still passed every check. One server telemetry
  interval of 80.3 ms triggered the missed-tick heuristic (`missed=1`); the
  bot reported 0.00% missed ticks and 100% of expected tick slots. Two
  preflight attempts were invalid at host load 0.65-0.66 before the quiet
  run; all verdicts are under `bench-results/loop/` and
  `bench-results/promotion/`. Evidence is in `PROGRESS.md`. Not pushed or
  officially benchmarked.
- **Candidate D2 (rejected)**: `8e02104` made `stageTick` clock reads lazy,
  reset outbound structs in `newTickSegment`, and wrote DATA headers in place.
  Its promotion gate rejected it: `ab.sendpath11k.ratio` 1.0645 (2/5 pairs),
  plus 12k p99 guards 143/163 ms against the 55 ms ceiling. Do not retry it
  as-is.
- **Candidate D (rejected)**: `8b66f66` batched EndTick enqueue failed its
  promotion gate (`ab.sendpath10k5.ratio` 1.0126, 2/5 pairs favoring).
- **Next after GSO**: buffer and sysctl tuning (setup.sh), then the send-path
  de-staging/worker rewrite if profiling still justifies it. Do not add
  speculative levers without a measured reason.

No server, wire, or frozen-core change without a measured reason. AOI policy
(150/155/50, far every 4 ticks), tick rate, STATE rate, and core behavior are
fixed.

## 7. Quickstart

Run from `submissions/xenofauna-caazzi/` unless noted.

```bash
# Baseline gate (--base and --candidate are worktree paths at the same clean SHA)
python3 scripts/loop/gate.py \
    --base /path/to/base/submissions/xenofauna-caazzi \
    --candidate /path/to/candidate/submissions/xenofauna-caazzi \
    --id 2026-12-18-baseline --profile baseline

# Fast prereg screen against a candidate (A/B and percentile guards only)
python3 scripts/loop/gate.py \
    --base /path/to/base/submissions/xenofauna-caazzi \
    --candidate /path/to/candidate/submissions/xenofauna-caazzi \
    --id 2026-12-20-example --profile screen --prereg prereg.json

# Full gate against a candidate
python3 scripts/loop/gate.py \
    --base /path/to/base/submissions/xenofauna-caazzi \
    --candidate /path/to/candidate/submissions/xenofauna-caazzi \
    --id 2026-12-18-telemetry-hotpath --profile full --prereg prereg.json

# Promotion after an accepted full verdict (held-out conformance only)
python3 scripts/loop/gate.py \
    --base /path/to/base/submissions/xenofauna-caazzi \
    --candidate /path/to/candidate/submissions/xenofauna-caazzi \
    --id 2026-12-18-telemetry-hotpath --profile promotion --prereg prereg.json \
    --reuse-full bench-results/loop/<id>/verdict.json

# Telemetry summary
python3 scripts/loop/telemetry.py summary bench-results/loop/<id>/hold/server.log \
    --json bench-results/loop/<id>/summary.json --pretty

# Read-only head lock
python3 scripts/loop/headlock.py \
    --worktree /home/cazzi/code/caazzi/arjay-challenges/worktrees/xf-v2 \
    --repo arjaythedev/mmo-server-challenge --pr 12 --remote fork \
    --branch xenofauna --expected-sha <40-char-sha>

# Official comment parse and record
python3 scripts/loop/official.py parse --comment-file result-comment.md
python3 scripts/loop/official.py record --experiment <id> \
    --comment-file result-comment.md --json

# Loop tool unit tests and Python gate (uv, ruff, ty, pytest)
python3 -m unittest discover -s scripts/loop/tests -v
make -C scripts/loop check
```
