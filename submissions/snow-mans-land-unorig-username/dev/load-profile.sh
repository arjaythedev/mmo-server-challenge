#!/usr/bin/env bash
# Run inside the sml-dev container (via dev/run.sh). Server lines are prefixed "[srv]", bot lines "[bot]".
# Tee the whole thing to an evidence log on the host.
set -euo pipefail
seed=42  # bot --seed must equal the server's HOTSPOT_SEED
cd /repo
cargo build --release -p tide-server -p tide-bot
ulimit -n 524288  # container soft limit is 1024, which caps the bots at ~1015 sockets
bin=/target/release
HOTSPOT_SEED=$seed taskset -c 0-5 $bin/tide-server --port 7000 --ports 16 --transport udp --terrain none \
  2>&1 | sed -u 's/^/[srv] /' &
trap 'pkill tide-server 2>/dev/null || true' EXIT
sleep 2
taskset -c 6-11 $bin/tide-bot --port 7000 --seed $seed --transport udp --mode hold \
  --count 6000 --secs 240 --warmup instant --threads 6 2>&1 | sed -u 's/^/[bot] /'
