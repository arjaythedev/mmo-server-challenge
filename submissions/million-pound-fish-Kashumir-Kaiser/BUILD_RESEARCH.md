# Compiler and hardware optimization

The certified five-unit visibility lookup is enabled in main's threshold
profile. The existing native scoring build, run entrypoint and official referee
are unchanged. The compiler and hardware optimization tools below are
owner-run and do not automatically replace the official release binary.
Their build defaults use main's release features; choose `--features ''` for a
feature-free comparison. Native correctness checks passed on the research branch;
PGO, BOLT and full-load performance still require actual measurements.

Run from `submissions/million-pound-fish-Kashumir-Kaiser`. Use the unmodified
upstream tide-bot binary (the default path is the repository root target).
Specify the same `--features`, `--terrain`, worker/sender counts, CPU lists,
role pins, bot threads and `--setting KEY=VALUE` for each paired experiment.

## Compiler pair

```sh
python3 tools/build_matrix.py --variants generic-fat native-fat native-thin \
  --profile threshold --run --count 10000 --secs 300 --seeds 84 9182 \
  --out results/compiler-hotspot
```

Binaries: results/compiler-hotspot/bin/<variant>/tide-server.
manifest.json records flags, features, host CPU, SHA-256, sizes and wall time.
New target directories do not guarantee cold OS/dependency/compiler caches.
The generic-fat binary is the same-source compiler control. Keep any older
branch-tip binary separately if comparing source changes.

## LLVM PGO

```sh
rustup component add llvm-tools-preview
python3 tools/pgo.py --target-cpu native --lto fat --runtime-profile threshold \
  --mix smoke --skip-eval --out results/pgo-smoke
python3 tools/pgo.py --target-cpu native --lto fat --runtime-profile threshold \
  --mix hotspot --train-seeds 42 617 2027 --eval-count 10000 --eval-secs 300 \
  --eval-seeds 84 9182 --out results/pgo-hotspot
```

The smoke requests 500 bots for 60 seconds. The hotspot mix requests sparse
500/60s instant, dense 4000/130s instant, and redistribution 6000/190s
ramped; weights 1,2,2 respectively. These are planning defaults, not capacity
estimates; all use the ordinary upstream bot. A dense run must demonstrate
sampled records per viewer, UDP pack/sender work and observed hotspot periods.
Override scenes explicitly, e.g.:
```sh
python3 tools/pgo.py --target-cpu native --runtime-profile threshold \
  --train-scene sparse:500:60:instant:1:0:0 \
  --train-scene crowd:2500:150:instant:2:1:32 \
  --train-seeds 42 617 --eval-count 10000 --eval-seeds 84 9182 \
  --out results/pgo-custom
```
Scene format: name:population:seconds:warmup:integer_weight:min_hotspot_periods:min_sampled_records_per_viewer.
The latter two fields are conservative evidence gates, not gameplay settings.
Training counters are enabled by default to document actual sampled work;
this is an explicit exception to matched settings. Set --train-counters 0
for a counters-off smoke or custom scene without dense-record gates.
Evaluation defaults to counters off; use --setting for a deliberate matched
diagnostic evaluation. Training and evaluation seeds must be disjoint.

Each scene/seed receives an isolated raw directory. build-config.json records
the unchanged referee verdict, independent training status, raw hashes, actual
runner configuration hash, logs, observed crowd/jump evidence and sampled
STATE/UDP work. Missing reports, failed shutdowns, generator voids, insufficient
coverage, odds failures and non-timing failures are rejected. Completed
timing-only misses and odds-inconclusive short runs may train; neither is
reported as a capacity pass. If a dense scene is rejected, reduce population
or extend duration and select a new output directory; do not reuse its profiles.
A failed run preserves existing outputs for inspection. Each scene is merged
once, then weighted explicitly in merged.profdata. Keep profdata-show.txt and
build-config.json with the profile. The baseline and optimized executables
remain in separate target directories; their exact paths and hashes are in
the manifest. A/B evaluation preserves the referee exit status.

## Post-link BOLT

After the PGO comparison, start with one layout. The unstripped ELF is built
with relocations; its own instrumented run supplies its own BOLT profile.
```sh
python3 tools/bolt.py --target-cpu native --lto fat --runtime-profile threshold \
  --pgo-profile results/pgo-hotspot/merged.profdata --layouts functions \
  --train-count 2500 --train-secs 150 --min-periods 1 --min-records 32 \
  --train-seeds 42 617 --eval-count 10000 --eval-seeds 84 9182 \
  --out results/bolt-pgo
```
Use matching llvm-bolt, merge-fdata, and readelf. Supply the same compiler
flags and feature set as the PGO build; the PGO profile must correspond to
the source/toolchain/flags. BOLT checks symbol and relocation sections, hashes
the exact linked baseline and its training profile, and compares only with
that baseline. Retain the pre-rewrite executable in baseline/tide-server if
instrumentation or rewriting fails. Use --input with an already linked
relocatable ELF instead if desired. No ordinary submission artifact changes. To run an evaluated candidate locally,
pass its absolute binary path to tools/bench.py; to install a chosen build for
local play, copy it into target/release/tide-server after stopping the server.
Do not commit compiled binaries or profile data.

## Budgeted build replay

The ordinary build.sh is unchanged. The local budget driver reserves a
compatible same-recipe control first, then optionally attempts a PGO build.
Default planning budget: 600s; target 510s; publication reserve 5s; final
candidate reserve 150s. Each external stage uses the remaining deadline and
kills its whole process group on timeout. No evaluation hold is inside this
timer. Actual stage times and target/budget compliance are recorded; OS,
filesystem and process termination delays can still cause overrun.

From the submission directory:
```sh
python3 tools/budget_build.py --recipe plain --variant generic-fat \
  --out results/budget-control
python3 tools/budget_build.py --recipe bounded-pgo --variant native-fat \
  --train-count 500 --train-secs 30 --train-limit-secs 100 \
  --out results/budget-fresh
```

For compatible saved-profile replay, first collect PGO **at the current clean
commit** with matching flags, features, host and runtime settings, using the
updated PGO driver. Profiles from older scripts lack the compatibility key.
```sh
python3 tools/budget_build.py --recipe saved-pgo --variant native-fat \
  --saved-manifest results/pgo-hotspot/build-config.json \
  --out results/budget-saved
```
The default profile path is merged.profdata next to the saved manifest.
An explicit --saved-profile may locate a relocated copy with the same hash.
The key is intentionally strict, including exact clean source commit,
rustc/Cargo version, target cfg, host CPU, flags, feature string, build
environment, runtime settings, explicit worker/sender/affinity requests
and terrain hash. If the bot exists locally its hash must also match;
otherwise the manifest explicitly records that it was not verified.
It does not attest external Cargo config or linker/sysroot content;
use identical toolchain and environment.
The bounded 30-second smoke is not a claim to have trained dense hotspot
phases. Set --min-periods and --min-records for a stronger evidence gate.
Specify all matching settings, CPU allocation, features and terrain
explicitly as with offline PGO. The only training-specific exception is
diagnostic counters, which default to on.

Outputs: manifest.json, per-stage logs, control/tide-server,
candidate/tide-server if completed, selected/tide-server. Selection is
atomic only after a successful build. A timeout or optional-stage failure
retains the published control and records fallback-control (exit 0);
no complete control means incomplete (exit 1). Inspect the selected recipe
rather than interpreting exit 0 as a candidate win.
Fresh isolated targets are the default. For a separate warm-target run, add
--target-cache results/budget-target-cache and a **new** --out; repeat the
same recipe and cache directory. An exclusive cache lock avoids concurrent
writers. Cache state and individual stage wall times are recorded; a new
target does not imply cold system caches. Fresh instrumented/PGO targets
remain separate. Use saved-pgo with the same profile path for meaningful
warm candidate comparisons.

Owner-run matched hold, outside build time:
```sh
python3 tools/bench.py --profiles threshold baseline --baseline-profile threshold \
  --server results/budget-saved/selected/tide-server \
  --baseline-server results/budget-saved/control/tide-server \
  --count 10000 --secs 300 --seeds 84 9182 --out results/budget-hold
```
If manifest says fallback-control, this is not a candidate comparison.

## Hardware kernel screen and full sender load

The exact release server can run an explicit, non-networked
--research-kernel-probe. It calls the existing validated scalar, AVX2,
AVX2-asm and AVX-512 dispatch paths, tests every fixed sparse/dense block
against scalar before timing, rotates the repeated timings, and checks
checksums. No normal server startup or dispatch changes. The Python wrapper
caps process time, retains the control on incomplete/noisy results, and
writes a proposal usable by tune.py. It requires both sparse and dense
median gains beyond a configurable minimum (default 3%) and the observed
IQR, with separated middle quartiles. This is deliberately conservative.

Use the exact compiled binary you wish to evaluate, e.g.:
```sh
BIN="$PWD/results/budget-saved/selected/tide-server"
python3 tools/kernel_probe.py --server "$BIN" --profile threshold \
  --rounds 7 --passes 32 --timeout-secs 20 \
  --cache-dir results/kernel-cache --out results/kernel-screen
```
Use --reuse-cache with the same binary/host/CPU set/config/parameters and
a fresh output directory to reuse a prior complete sample. Optional --cpus
pins this probe. Cache keys include CPU signatures, kernel, affinity,
binary hash, runtime configuration and probe parameters. The probe measures
isolated geometry kernels, not all-core sustained frequency, membership,
or network cost; do not deploy the proposal without full-load evidence.
control.json and candidate.json retain matching worker/sender settings.

```sh
MODE=$(python3 -c 'import json; print(json.load(open("results/kernel-screen/report.json"))["selected"])')
python3 tools/bench.py --config results/kernel-screen/control.json \
  --profiles default baseline --baseline-profile default \
  --server "$BIN" --baseline-server "$BIN" --setting TIDE_AOI="$MODE" \
  --count 10000 --secs 300 --seeds 84 9182 --out results/kernel-hold

python3 tools/tune.py --config results/kernel-screen/candidate.json \
  --start-profile default --server "$BIN" --groups tx-shared-layout \
  --count 10000 --secs 90 --seeds 84 --final-seeds 9182 2029 \
  --final-secs 300 --max-configs 3 --out results/sender-layout
```

The latter screens copy and queued scatter as complete sender paths.
Use the same bot, terrain, CPU allocation and role pins for every side.
If the selected kernel does not beat control under load, retain control
instead of feeding it to subsequent tuning. Increase population toward
12k, 16k and 20k only when independent five-minute holds justify it.
No kernel or compiler speedup is claimed until the owner runs these checks.

The standalone research helper tests, generated C checks, and additional Rust
regressions remain on `optimization`. The arithmetic certificate source is in
`verified/NativeBounds.lean` and can be checked using the pinned Lean toolchain.
