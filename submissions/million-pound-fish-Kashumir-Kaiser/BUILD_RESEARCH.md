# Build-time research (optimization branch only)

No new branch, official build change, or referee modification is required.
All commands below are **owner-run**. Nothing is measured or validated merely
by generating these scripts.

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
relocatable ELF instead if desired. No ordinary submission artifact changes.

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

Owner-run helper tests (no compiler or server launch):
```sh
python3 tools/test_build_research.py
```

## Automatic PGO in build.sh (optimization branch)

The default build now runs tools/auto_pgo.py. This is a self-contained
native PGO recipe, not a request to alter the official scorer. It first
publishes an uninstrumented native control, then builds a loopback
instrumented server and ordinary terrain-aware UDP training client,
collects actual LLVM execution counts, merges them with the matching
llvm-profdata, and builds the final release. Only successful completed
profile-use binaries replace the control.

The client is vendored at crates/pgo-client from the pinned root bot
source. It builds against the entry's common crate; no path outside the
submission is used. It is not a scored executable. All normal server
gameplay, wire messages, account rules, terrain, and runtime entrypoints
are unchanged. There are no training-only player behaviors in the
server; the existing training shutdown hook only flushes profiles.

Owner-run cold build (ensure the matching LLVM tools are available):
```sh
TIDE_PGO_FRESH=1 ./build.sh
cat target/auto-pgo/latest.json
```

The build targets 510 of 600 seconds, leaves 8 seconds for publication,
and initially reserves the larger of 110s or 85% (server-only) /
120% (whole-target) of the observed control build time plus 10s.
After building the instrumented binary it updates that estimate using
115% of its observed build time plus 10s, retaining the cold-control
reserve for whole-target builds. The default recipe is native CPU,
-O3, ThinLTO, 8 codegen units, debug=0, and the existing main release
Cargo feature set. These are experimental build-time choices, not
measured optima. Server-crate-only instrumentation uses cargo rustc's
final-target flags so unchanged dependencies can be reused. The
whole-target alternative is TIDE_PGO_SCOPE=all; it uses standard encoded
PGO flags for all target crates and separate build directories.

The first training scene requests 1,200 clients, a 65-second hold and
seed 1011. This route starts east, within reach of the town roads during
the first period. Retries advance the seed by 1009. A missed crowd keeps
the same client count. Insufficient tick coverage or generator overload
still reduces the offered load. The target is 16 sampled STATE rows per
viewer. A completed light scene can serve as the fallback. Each accepted scene needs evidence
of UDP delivery, STATE packing and sender service.

After accepting a baseline, the builder can spend one remaining attempt
on a 5,600-client moving crowd with an independent seed. The default
95-second hold must fit at least 90 seconds plus join, shutdown, merge
and final compilation reserves. The extra profile requires a recorded
hotspot period, at least 64 sampled rows per viewer after relocation
and a post-relocation update with more than 105 rows across multiple
datagrams. The normal gameplay and transport paths serve both workloads.
The builder requests enough descriptors for the larger of the two scenes.
If the hard limit accommodates only the baseline, the builder records the
skipped moving scene and keeps the accepted profile. Set
TIDE_PGO_DENSE_COUNT=0 to disable the second scene.

```sh
# Same compiler recipe, without instrumentation or training:
TIDE_BUILD_PGO=off ./build.sh
# Fail rather than report success if PGO is unavailable:
TIDE_BUILD_PGO=required ./build.sh
# Select full-target PGO (may consume more build time):
TIDE_PGO_SCOPE=all TIDE_PGO_FRESH=1 ./build.sh
# Explicit longer offline collection (not an official 600s build):
python3 tools/auto_pgo.py --budget-secs 1500 --target-secs 1400 \
  --count 2000 --secs 130 --fresh --mode required
```

Optional TIDE_PGO_LTO, TIDE_PGO_CGU, TIDE_PGO_FEATURES, TIDE_PGO_PROFILE,
TIDE_PGO_TRAIN_COUNT, TIDE_PGO_TRAIN_SECS, TIDE_PGO_MIN_RECORDS,
TIDE_PGO_DENSE_COUNT, TIDE_PGO_DENSE_SECS,
TIDE_PGO_TRAIN_SEED, TIDE_PGO_BOT_THREADS, TIDE_PGO_FINAL_RESERVE,
TIDE_PGO_BUDGET_SECS, TIDE_PGO_TARGET_SECS are explicit build-time
controls. Match the runtime configuration used during training and
evaluation. The default is this branch's existing threshold profile,
not an automatic change to runtime selection. Manual --setting overrides
are recorded. Set TIDE_PGO_FRESH=1 to disregard prior cached profiles.

Each build keeps its manifest, control, instrumented and optimized
executables (when built), raw profiles and training logs under
target/auto-pgo/runs/. The selected executable is installed atomically
at target/release/tide-server, which the unchanged run.sh launches.
A clean-source profile cache under target/auto-pgo/profiles/ is keyed
by commit, toolchain, target CPU features, flags, Cargo features, LLVM
tools, runtime config, training request and terrain. Replays verify the
profile's SHA-256 and accepted workload evidence. An explicitly supplied
TIDE_PGO_SAVED_MANIFEST must be an auto_pgo profile.json with its
content-addressed profdata file adjacent; a textual benchmark log is
not a compiler profile. Cache reuse is not guaranteed across source
revisions, machines or toolchains. Never commit binary or profile output.

Compare the exact control and optimized binaries from the same run
using the unmodified external bot and independent seeds, outside build
time. Inspect the latest manifest first: fallback-control is successful
publication of the control, not PGO. completed-pgo is successful
profile-use compilation, not measured speedup. BOLT remains a separate
offline experiment until PGO's build-time and hold behavior are measured.

### Automatic training retries

The builder now samples all STATE output layouts, including ordinary
contiguous packing and queued/inline scatter. The old diagnostic only
sampled successful shared-cache packing, incorrectly making that particular
optimization a prerequisite for training. Detailed rejection reasons and
all attempt reports are retained in manifest.json under training_attempts.
A generator-void baseline can retry at about two thirds of its population
with more shards if available. LLVM merges a validated moving scene into
a separate candidate file. A timeout, generator overload, incomplete
evidence or a rejected optional merge leaves the accepted baseline intact.
A semantic or server failure rejects PGO. TIDE_PGO_ATTEMPTS (default 3)
bounds all attempts including the moving scene. TIDE_PGO_BOT_THREADS
overrides the initial shard count. The official bot, referee limits, gameplay and scoring are unchanged.
