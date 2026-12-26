# Benchmarking the threshold profile

An [earlier official run](https://github.com/arjaythedev/mmo-server-challenge/pull/11#issuecomment-7644969920) passed the 10,000-player hold and failed at 11,000 with 144 ms p99 jitter. The 16,000–20,000 player range remains a target. Use a valid five-minute hold to assess sustained capacity and report the commit, binary, profile and hardware with each result. See [local comparisons and limitations](optimization-results.md).

## Runtime configuration

`run.sh` loads `config/threshold.env` by default. On the eight-vCPU server it configures eight fanout workers, two receive threads covering all 16 UDP ports and zero legacy asynchronous senders. The crowd controller normally uses six workers and can use eight under pressure. Inline workers send snapshots directly. The separate port pipeline can use two writers for eligible bursts. CPU pinning defaults to off.

The active profile uses survey visibility, incremental spatial indexing, adaptive port ownership, and shared STATE payloads with scatter and copy paths. The same file also contains settings for alternative tile and sender-ring experiments. Those settings alone do not activate these paths.

Explicit environment variables override `run.sh` defaults. It reduces the worker count on smaller hosts and selects mask membership when BMI2 is unavailable. `TIDE_PROFILE=reference` skips the profile. The local runner launches the server binary directly, so choose `--profiles threshold` and supply any host-specific overrides such as `--workers 4` or `--setting TIDE_MEMBERSHIP=mask`. For coordinate search, use `tools/tune.py --start-profile threshold`. Explicit thread counts take priority over a saved configuration, which takes priority over profile defaults.

## Local checks and screening

Run these commands from the repository root on Linux or WSL2. Check the hard file-descriptor limit with `ulimit -Hn` before raising the soft limit.

~~~sh
entry=submissions/million-pound-fish-Kashumir-Kaiser
cargo build --release --locked -p tide-bot
bash "$entry/build.sh"
python3 "$entry/tools/bench.py" --self-test
python3 "$entry/tools/tune.py" --self-test
python3 "$entry/tools/test_build_research.py"
ulimit -Sn 1000000  # if permitted by the hard limit

python3 "$entry/tools/bench.py" --mode check --count 200 --secs 120 \
  --seeds 739538577 --profiles threshold
~~~

`build.sh` selects the release features and attempts profile-guided optimization (PGO). Use `TIDE_BUILD_PGO=off bash "$entry/build.sh"` for a control build with the same features and no training. The referee's unscored check reports success through its exit status. Inspect the server and bot logs if startup or conformance fails.

For a local screen, adjust the example counts to the host. Separate server and bot cores with `--server-cpus` and `--bot-cpus` when possible. The local ramp skips half steps. Replace the hold count below with the highest passing ramp count.

~~~sh
python3 "$entry/tools/bench.py" --mode ramp --ramp-start 1000 --count 20000 \
  --step-secs 45 --judgment-window 25 --seeds 739538577 --profiles threshold

python3 "$entry/tools/bench.py" --mode hold --count 16000 --secs 300 \
  --warmup ramp --step-secs 60 --seeds 739538577 --profiles threshold
~~~

To compare code changes, save the earlier binary outside the build output before rebuilding. Set `BASELINE_SERVER` to that file. The runner alternates the order across seeds.

~~~sh
python3 "$entry/tools/bench.py" --mode hold --count 2000 --secs 300 \
  --baseline-server "$BASELINE_SERVER" --baseline-profile threshold \
  --profiles baseline threshold --seeds 42 617
~~~

For isolated settings comparisons, try `threshold-active-no-memo`, `threshold-active-no-grouped` or `threshold-active-spatial-only` alongside `threshold`. The `threshold-async-active` control uses four fanout workers and two asynchronous senders. Older variants such as `threshold-copy` and `threshold-no-tile` derive from `threshold-legacy` and differ from today's profile in multiple ways. Use `--list-profiles` to inspect the full registry.

Review the referee's top-level validity and score, tick and input p99, dropped packets, sustained bytes per player and server timing in `results/optimization/`. A generator void is inconclusive. Keep diagnostic counters off for timing comparisons. For a separate profiling run, `--setting TIDE_FANOUT_COUNTERS=1` records sampled visibility, packing and sender service.

## Two-machine reproduction

The official `ops/bench/drive.sh` uses Ubuntu 24.04 on a c6in.2xlarge game server and a c6in.8xlarge load generator. Use private networking in the same availability zone and allow UDP 7000–7015 from the load generator. Apply the organizer's `ops/tune-linux.sh` on both machines and set the file-descriptor limit to 1,000,000. Build the submission with `build.sh` on the server. Build the unmodified base revision's `tide-bot` on the load generator and copy the candidate's exact `terrain.txt` to the working directory there.

Start a fresh server in the submission directory for the check, ramp and every hold. Keep the same pair of seeds throughout the sequence.

~~~sh
HOTSPOT_SEED=739538577 PORT=7000 bash ./run.sh
~~~

On the load generator, set `SERVER_IP` to the private server address. Run one stage at a time, restarting the server between commands.

~~~sh
BOT=./target/release/tide-bot
SEED=739538577
BOT_SEED=123456789
"$BOT" --host "$SERVER_IP" --port 7000 --seed "$SEED" --bot-seed "$BOT_SEED" \
  --terrain ./terrain.txt --mode check --count 200 --secs 120
"$BOT" --host "$SERVER_IP" --port 7000 --seed "$SEED" --bot-seed "$BOT_SEED" \
  --terrain ./terrain.txt --mode ramp --start 1000 --step 1000 --step-secs 60 \
  --window 45 --half 500 --out ramp.json
# Replace 16000 with the ramp score.
"$BOT" --host "$SERVER_IP" --port 7000 --seed "$SEED" --bot-seed "$BOT_SEED" \
  --terrain ./terrain.txt --mode hold --count 16000 --secs 300 --out hold16000.json
~~~

The organizer retries a void ramp or hold once. If the hold misses its target, step down by 1,000 players and restart the server. Check network allowance counters before and after the run. Repeat promising holds with fresh seeds and terminate paid instances when done. Only the competition maintainers record official scores.
