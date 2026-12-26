# Local optimization handoff

The candidate specializes the default dense visibility membership loop in `crates/server/src/view.rs`. It retains the generic layout path and includes a randomized differential test for visibility masks, membership state and departure order. The control is commit `8c3e670d527743d701d673e9b6424a280ca4084c`. **The candidate has no verified A/B result yet.** An attempted control run launched the repository's Tidepool reference server and was discarded.

## Local evidence

The fastest verified 8,000-player screen recorded 30 ms tick p95, 39 ms p99 and 100% visibility with four UDP I/O threads, two fan-out workers, one sender and two bot threads. The load generator shared the four-CPU quota. Control results varied across repeats. The competitor reference is 7 ms at 8,000 on a minute-per-step ramp. The local 8,000-player screen starts at 8,000, runs for 45 seconds and judges the final 25 seconds. A passing screen and a five-minute hold are separate measurements.

A scratch profiler sampled 25,001 player views across four steady 100-tick windows. Building the visible-player list averaged 4.365 microseconds per sample. Preparing and queueing output averaged 1.061 microseconds. Those figures measure per-view work and exclude asynchronous sender service. The profiling changes were removed.

[Recorded local steps](local-ramp-results.csv) include voids and diagnostic runs. Use the referee verdict for each step. Runs named diagnostic include exploratory measurements and should be kept apart from matched performance comparisons. The clean candidate A/B is pending.

## Resume the comparison

Run these commands on Linux from the repository root on the optimization branch. Build the server from the submission manifest. The root workspace also has a binary called tide-server which runs Tidepool.

```bash
set -eu
repo=$(pwd)
entry=submissions/million-pound-fish-Kashumir-Kaiser
artifacts=$(mktemp -d)
git worktree add --detach "$artifacts/control" 8c3e670d527743d701d673e9b6424a280ca4084c
cargo build --release --locked -p tide-bot
cargo build --release --locked --manifest-path "$artifacts/control/$entry/Cargo.toml" -p tide-server --target-dir "$artifacts/build-control"
cargo build --release --locked --manifest-path "$entry/Cargo.toml" -p tide-server --target-dir "$artifacts/build-candidate"
cargo test --release --locked --manifest-path "$entry/Cargo.toml" -p tide-server --bins --target-dir "$artifacts/build-candidate"
cd "$entry"

for order in control-candidate candidate-control; do
  for variant in ${order%-*} ${order#*-}; do
    python3 tools/bench.py --mode ramp --ramp-start 8000 --count 8000 \
      --step-secs 45 --judgment-window 25 --seeds 42 --profiles default \
      --workers 2 --senders 1 --bot-threads 2 --setting TIDE_UDP_IO=4 \
      --server "$artifacts/build-$variant/release/tide-server" \
      --bot "$repo/target/release/tide-bot" --out "$artifacts/$order-$variant" || true
    grep -F 'Million-Pound Fish on' "$artifacts/$order-$variant/42-default/server.log"
    cat "$artifacts/$order-$variant/42-default/summary.json"
  done
done
```

Check both run orders and a fresh seed before promoting the change. Check conformance on the winning binary. For capacity screening start at 1,000 and add 1,000 every 45 seconds. Log and stop a path after a valid failure below 10,000. Treat generator voids as inconclusive. The previous local host had a hard file-descriptor limit of 16,384, with one UDP socket per bot. The 20,000-bot, 300-second hold remains unverified.
